import { getOptions, searchCache, cache } from "./chrome.js";
import { DEFAULT_CACHE_PERIOD_MINS } from "./query.js";

// The logged-out .json API and /api/info are blocked; api.reddit.com/search still
// works with the user's own Reddit session. See https://github.com/AdeelH/find-on-reddit/issues/59
export const SEARCH_API =
    "https://api.reddit.com/search?sort=top&t=all&limit=100&q=url:";
export const DUPLICATES_API = "https://api.reddit.com/duplicates/";

// Third-party Reddit archive used when Reddit blocks the search.
// See https://github.com/ArthurHeitmann/arctic_shift/tree/master/api
export const ARCHIVE_SEARCH_API =
    "https://arctic-shift.photon-reddit.com/api/posts/search";
const ARCHIVE_FIELDS =
    "id,title,url,subreddit,score,num_comments,created_utc,author";

export const SOURCE_REDDIT = "reddit";
export const SOURCE_ARCHIVE = "arctic-shift";

/**
 * `ytVideoId` is the full YouTube video ID when `url` is a YouTube video ID
 * produced by processUrl(); the archive can only prefix-match full URLs.
 */
export async function findOnReddit(
    url,
    useCache = true,
    exact = true,
    ytVideoId = null,
) {
    const query = encodeURIComponent(url);
    const [key, otherKey] = exact
        ? ["exact", "nonExact"]
        : ["nonExact", "exact"];
    const data = (await searchCache(query))[query] || {};
    if (useCache && (await checkCacheValidity(data, key))) {
        return {
            posts: data[key].posts,
            fromCache: true,
            other: data[otherKey]?.posts.length,
            source: data[key].source || SOURCE_REDDIT,
        };
    }
    const results = await search(url, ytVideoId);
    try {
        await cachePosts(query, results.exact, true, results.source);
        await cachePosts(query, results.nonExact, false, results.source);
    } catch (e) {
        console.log(e);
    }
    return {
        posts: results[key],
        fromCache: false,
        other: results[otherKey].length,
        source: results.source,
    };
}

async function search(url, ytVideoId) {
    try {
        return await searchApi(url);
    } catch (e) {
        if (!e.blocked || !(await isArchiveFallbackEnabled())) {
            throw e;
        }
        console.log(e);
    }
    try {
        return await searchArchive(url, ytVideoId);
    } catch (e) {
        throw new Error(
            `Reddit blocked the search and the Arctic Shift archive failed: ${e.message}`,
        );
    }
}

async function isArchiveFallbackEnabled() {
    const opts = await getOptions({ archiveFallback: true });
    // undefined if options were saved before this setting existed
    return opts.archiveFallback !== false;
}

// One search request serves both modes: exact matches are filtered out of its results.
async function searchApi(url) {
    const query = encodeURIComponent(stripProtocol(url));
    const nonExact = await getPostsViaApi(`${SEARCH_API}${query}`);
    return splitExact(url, nonExact, SOURCE_REDDIT);
}

function splitExact(url, nonExact, source) {
    const target = normalizeUrl(url);
    const exact = nonExact.filter(
        (p) => normalizeUrl(p.data.url || "") === target,
    );
    return { exact, nonExact, source };
}

// The archive asks for no more than a couple of requests per second.
const ARCHIVE_MAX_PARALLEL_REQUESTS = 2;

async function searchArchive(url, ytVideoId) {
    const prefixes = archiveUrlPrefixes(url, ytVideoId);
    const byId = new Map();
    for (let i = 0; i < prefixes.length; i += ARCHIVE_MAX_PARALLEL_REQUESTS) {
        const batch = prefixes.slice(i, i + ARCHIVE_MAX_PARALLEL_REQUESTS);
        const results = await Promise.all(batch.map(getPostsViaArchive));
        results.flat().forEach((p) => byId.set(p.data.id, p));
    }
    return splitExact(url, [...byId.values()], SOURCE_ARCHIVE);
}

/**
 * The archive prefix-matches URLs with the scheme and host taken literally,
 * so query the http/https and www/non-www forms, most common first.
 */
export function archiveUrlPrefixes(url, ytVideoId = null) {
    if (ytVideoId) {
        return [
            `https://www.youtube.com/watch?v=${ytVideoId}`,
            `https://youtu.be/${ytVideoId}`,
            `https://m.youtube.com/watch?v=${ytVideoId}`,
            `https://youtube.com/watch?v=${ytVideoId}`,
            `http://www.youtube.com/watch?v=${ytVideoId}`,
        ];
    }
    let [, host, path] = /^(?:https?:\/\/)?(?:www\.)?([^/?#]*)(.*)$/i.exec(
        url.trim(),
    );
    // Also match submissions without the trailing slash. Not done for bare
    // domains, where "example.com" would also match "example.community".
    path = path.replace(/(.)\/$/, "$1");
    return ["https://", "https://www.", "http://", "http://www."].map(
        (prefix) => `${prefix}${host}${path}`,
    );
}

async function getPostsViaArchive(urlPrefix) {
    const params = new URLSearchParams({
        url: urlPrefix,
        limit: "100",
        sort: "desc",
        fields: ARCHIVE_FIELDS,
    });
    const res = await fetch(`${ARCHIVE_SEARCH_API}?${params}`);
    if (!res.ok) {
        let body = {};
        try {
            body = (await res.json()) ?? {};
        } catch (e) {
            // non-JSON body
        }
        throw new Error(
            [res.status, body.error || res.statusText]
                .filter(Boolean)
                .join(" "),
        );
    }
    const body = await res.json();
    return (body.data ?? []).map(archivedPostToRedditPost);
}

// Match the shape of Reddit API listings so the rest of the extension can use either.
function archivedPostToRedditPost(post) {
    return {
        kind: "t3",
        data: {
            ...post,
            permalink: `/r/${post.subreddit}/comments/${post.id}/`,
        },
    };
}

function stripProtocol(url) {
    return url.replace(/^https?:\/\//i, "");
}

function normalizeUrl(url) {
    return stripProtocol(url).replace(/\/$/, "");
}

export async function getPostsViaApi(requestUrl) {
    const res = await makeApiRequest(requestUrl);
    const posts = res.data.children;
    const posts_extended = add_duplicates(posts);
    return posts_extended;
}

export async function add_duplicates(posts) {
    /**
     * Pick the first post, get its duplicates, if there are any that are not
     * already in the results, add them.
     */
    if (posts.length == 0) {
        return posts;
    }
    let all_ids = new Set(posts.map((p) => p.data.id));
    let id = posts[0].data.id;
    let duplicates = await get_duplicates_for_id(id);
    let newPosts = duplicates.filter((p) => !all_ids.has(p.data.id));
    let expandedPosts = posts.concat(newPosts);
    return expandedPosts;
}

export async function get_duplicates_for_id(post_id) {
    const requestUrl = `${DUPLICATES_API}${post_id}`;
    // the duplicates API endpoint returns an array of 2, the 2nd element of
    // which contains the duplicate posts
    const res = await makeApiRequest(requestUrl);
    const posts = res.length > 1 ? res[1].data.children : [];
    return posts;
}

export async function makeApiRequest(url) {
    // Requests are only accepted with the user's own Reddit session.
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) {
        throw await buildResponseError(res);
    }
    return res.json();
}

async function buildResponseError(res) {
    const text = await res.text().catch(() => "");
    if (res.status === 403 || /blocked by network security/i.test(text)) {
        const error = new Error(`${res.status} Blocked by Reddit`);
        error.blocked = true;
        error.retryable = false;
        return error;
    }
    // Reddit error bodies look like {"message", "error", "reason"?, "explanation"?}
    let body = {};
    try {
        body = JSON.parse(text) ?? {};
    } catch (e) {
        // non-JSON body
    }
    const summary = body.message || res.statusText;
    const detail = body.explanation || body.reason;
    return new Error(
        [res.status, summary, detail && `(${detail})`]
            .filter(Boolean)
            .join(" "),
    );
}

export async function cachePosts(query, posts, exact, source = SOURCE_REDDIT) {
    const key = exact ? "exact" : "nonExact";
    const old_cache = await searchCache(query);

    let objectToStore = {};
    let data = old_cache[query] || {};
    data[key] = {
        posts: posts,
        time: Date.now(),
        source: source,
    };
    objectToStore[query] = data;
    await cache(objectToStore);
}

export async function checkCacheValidity(cache, key) {
    if (!cache.hasOwnProperty(key)) {
        return false;
    }
    const data = cache[key];
    if (!(data.time && data.posts)) {
        return false;
    }
    const diff = Date.now() - data.time;
    const query = { cache: { period: DEFAULT_CACHE_PERIOD_MINS } };
    const opts = await getOptions(query);
    const not_expired = diff < +opts.cache.period * 60000;
    return not_expired;
}

// Third-party Reddit archive used when Reddit blocks the search.
// See https://github.com/ArthurHeitmann/arctic_shift/tree/master/api
export const ARCHIVE_SEARCH_API =
    "https://arctic-shift.photon-reddit.com/api/posts/search";
const ARCHIVE_FIELDS =
    "id,title,url,subreddit,score,num_comments,created_utc,author";

export const SOURCE_ARCHIVE = "arctic-shift";

// The archive asks for no more than a couple of requests per second.
const ARCHIVE_MAX_PARALLEL_REQUESTS = 2;

/**
 * Returns archived posts linking to `url`, in the same shape as Reddit API
 * listings. `ytVideoId` is the full YouTube video ID when `url` is a YouTube
 * video ID produced by processUrl(); the archive can only prefix-match full URLs.
 */
export async function searchArchive(url, ytVideoId = null) {
    const prefixes = archiveUrlPrefixes(url, ytVideoId);
    const byId = new Map();
    for (let i = 0; i < prefixes.length; i += ARCHIVE_MAX_PARALLEL_REQUESTS) {
        const batch = prefixes.slice(i, i + ARCHIVE_MAX_PARALLEL_REQUESTS);
        const results = await Promise.all(batch.map(getPostsViaArchive));
        results.flat().forEach((p) => byId.set(p.data.id, p));
    }
    return [...byId.values()];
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

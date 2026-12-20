import {
    getOptions,
    getCurrentTab,
    getCurrentTabUrl,
    getCurrentTabIndex,
    navigateTo,
} from "./chrome.js";
import { processUrl, isYoutubeUrl, getYoutubeVideoId } from "./url.js";
import { findOnReddit } from "./reddit.js";
import { SOURCE_ARCHIVE } from "./arctic_shift.js";
import { popupDefaults } from "./query.js";
import { calcAge } from "./utils.js";

// DOM handles
let DOM;
let state = {
    lastResult: {
        posts: [],
        url: "",
    },
    opts: {
        orderBy: "score",
        desc: true,
    },
    oldReddit: true,
};

$(document).ready(init);

function init() {
    DOM = fetchDomHandles();
    showIncognitoNote().catch(console.log);

    getOptions(popupDefaults)
        .then((opts) => {
            registerHandlers(opts.popup);
            setSearchDefaults(opts.search);
            state.opts = opts.popup.results;
            state.oldReddit = opts.oldReddit;
        })
        .then(render)
        .catch(console.log);
}

// The extension shares the regular profile's cookies, so incognito lookups aren't anonymous.
async function showIncognitoNote() {
    const tab = await getCurrentTab();
    if (tab && tab.incognito) {
        $("#incognito-note").removeClass("hidden");
    }
}

function registerHandlers(opts) {
    // receive updated html from template.html
    window.addEventListener("message", (e) => {
        if (e.data.html) {
            DOM.resultsDiv.html(e.data.html);
        }
        $(".sort-options").change(function () {
            state.opts.orderBy = $(this).val();
            displayPosts(state.lastResult.posts, state.lastResult.url);
        });
        $(".sort-order").click((e) => {
            e.stopPropagation();
            state.opts.desc = !state.opts.desc;
            displayPosts(state.lastResult.posts, state.lastResult.url);
        });
    });

    // open links in new tab - or not
    $("body").on("click", "a", function (e) {
        let clickedUrl = $(this).attr("href");
        if (e.metaKey || e.shiftKey || e.altKey) {
            /* cmd/shift/alt + click: 
			do not modify default browser behavior */
        } else if ($(this).hasClass("open-in-bg")) {
            chrome.tabs.create({ url: clickedUrl, active: false });
            return false;
        } else if (e.ctrlKey) {
            /* Default open-in-new-tab behavior seems to have changed
			such that the popup gets closed after the click. This overwrites
			that behavior to ensure that:  */
            // (1) a new tab is created in the bg
            chrome.tabs.create({
                url: clickedUrl,
                active: false,
            });
            // (2) the popup remains open (== preventDefault & stopPropagation)
            return false;
        } else if (opts.newtab) {
            if (opts.newtabInBg && opts.newtabInBgAdjacent) {
                getCurrentTabIndex()
                    .then((idx) => {
                        chrome.tabs.create({
                            url: clickedUrl,
                            active: false,
                            index: idx + 1,
                        });
                    })
                    .catch(console.log);
            } else {
                chrome.tabs.create({
                    url: clickedUrl,
                    active: !opts.newtabInBg,
                });
            }
        } else {
            navigateTo(clickedUrl);
        }
    });

    DOM.opts.ytCheckbox.change(function (e) {
        if (this.checked) {
            setUiState("YT_VID");
        } else {
            setUiState("DEFAULT");
            DOM.ytChoice.removeClass("hidden");
        }
        render();
    });
    DOM.opts.exactCheckbox.change(render);
    DOM.opts.qsCheckbox.change(render);

    DOM.searchBtn.click(() => render(true));
}

function render(userClicked = false, isRetry = false) {
    clearTimeout(retryTimer);
    if (!isRetry) {
        retryAttempt = 0;
    }
    setUiState("SEARCH_BEGIN");
    let urlPromise = getUrl();
    let params = getSearchParams();
    let useCache = !userClicked;
    let originalUrl;
    let isYt, exactMatch;

    urlPromise
        .then((url) => {
            originalUrl = url;
            updateUiBasedOnUrl(url, params);

            isYt = isYoutubeUrl(url) && params.ytHandling;
            exactMatch = params.exactMatch && !isYt;
            let urlToSearch = processUrl(url, params.ignoreQs, isYt);
            let ytVideoId = isYt ? getYoutubeVideoId(url) : null;

            return findOnReddit(
                urlToSearch,
                useCache,
                exactMatch,
                ytVideoId,
                () => setUiState("SEARCH_ARCHIVE"),
            );
        })
        .then((searchResults) => {
            const posts = searchResults.posts;
            state.lastResult.posts = posts;
            state.lastResult.url = originalUrl;
            displayPosts(posts, originalUrl);
            setUiState("SEARCH_END", {
                name: !exactMatch ? "exact" : "non-exact",
                num: searchResults.other,
                source: searchResults.source,
            });
        })
        .catch((e) => onRequestError(e, userClicked));
}

function getSearchParams() {
    return {
        ignoreQs: DOM.opts.qsCheckbox.prop("checked"),
        exactMatch: DOM.opts.exactCheckbox.prop("checked"),
        ytHandling: DOM.opts.ytCheckbox.prop("checked"),
    };
}

function getUrl() {
    let urlInput = DOM.urlInput.val();
    if (urlInput) {
        return Promise.resolve(urlInput);
    } else {
        let urlPromise = getCurrentTabUrl();
        urlPromise.then((url) => DOM.urlInput.val(url));
        return urlPromise;
    }
}

const MAX_RETRIES = 5;
const RETRY_BASE_DELAY_SEC = 2;
let retryAttempt = 0;
let retryTimer = null;
function onRequestError(error, userClicked = false) {
    console.log(error);
    if (error.blocked) {
        setUiState("BLOCKED");
        return;
    }
    if (retryAttempt >= MAX_RETRIES) {
        setUiState("AJAX_ERROR_FINAL", { msg: error.message });
        return;
    }
    // exponential backoff: 2, 4, 8, 16, 32s
    const delay = RETRY_BASE_DELAY_SEC * 2 ** retryAttempt;
    retryAttempt += 1;
    retryCountdown(delay, error.message, userClicked);
}

function retryCountdown(secondsLeft, msg, userClicked) {
    if (secondsLeft <= 0) {
        render(userClicked, true);
        return;
    }
    setUiState("AJAX_ERROR", { msg: msg, delay: secondsLeft });
    retryTimer = setTimeout(
        () => retryCountdown(secondsLeft - 1, msg, userClicked),
        1e3,
    );
}

/* UI */
let fieldMappings = Object.freeze({
    score: "score",
    comments: "num_comments",
    age: "created_utc",
    subreddit: "subreddit",
});

function sortPosts(posts, orderBy = "score", desc = true) {
    if (orderBy == "subreddit") {
        return posts.sort(
            (a, b) =>
                a.data.subreddit.localeCompare(b.data.subreddit) *
                (2 * desc - 1),
        );
    }
    let field = fieldMappings[orderBy];
    let comparator = (a, b) => (a.data[field] - b.data[field]) * (1 - 2 * desc);
    return posts.sort(comparator);
}

function displayPosts(posts, url = "") {
    if (!posts) {
        return;
    }
    if (posts.length) {
        posts.forEach((p) => {
            try {
                p.data.age = calcAge(p.data.created_utc);
            } catch (e) {
                p.data.age = "?";
            }
        });
    }
    let sortedPosts = sortPosts(posts, state.opts.orderBy, state.opts.desc);
    let msg = {
        // context for Handlebars template
        context: {
            oldReddit: state.oldReddit,
            numPosts: posts.length,
            posts: sortedPosts,
            url: url,
            orderBy: state.opts.orderBy,
        },
    };
    messageTemplate(msg);
}

function messageTemplate(msg) {
    if (document.readyState !== "complete") {
        setTimeout(() => messageTemplate(msg), 100);
        return;
    }
    document.getElementById("tFrame").contentWindow.postMessage(msg, "*");
}

function setSearchDefaults(opts) {
    DOM.opts.exactCheckbox.prop("checked", opts.exactMatch);
    DOM.opts.qsCheckbox.prop("checked", opts.ignoreQs);
    DOM.opts.ytCheckbox.prop("checked", opts.ytHandling);
}

function setUiState(state, params = null) {
    switch (state) {
        case "SEARCH_BEGIN": {
            DOM.statusDiv.text("Searching ...");
            DOM.unavailableNotice.addClass("hidden");
            DOM.archiveNotice.addClass("hidden");
            break;
        }
        case "SEARCH_ARCHIVE": {
            DOM.statusDiv.text(
                "Reddit blocked the search. Searching the Arctic Shift archive ...",
            );
            break;
        }
        case "SEARCH_END": {
            DOM.statusDiv.text("");
            if (typeof params.num === "undefined") {
                DOM.otherResultsDiv.addClass("hidden");
            } else {
                DOM.otherResultsDiv.removeClass("hidden");
            }
            DOM.otherResultsNum.text(`${params.name} matches: ${params.num}`);
            DOM.archiveNotice.toggleClass(
                "hidden",
                params.source !== SOURCE_ARCHIVE,
            );
            break;
        }
        case "AJAX_ERROR": {
            params.msg = params.msg || "error";
            DOM.statusDiv.text(
                `${params.msg}, retrying in ${params.delay}s ...`,
            );
            break;
        }
        case "AJAX_ERROR_FINAL": {
            params.msg = params.msg || "error";
            DOM.statusDiv.text(
                `${params.msg}, giving up after ${MAX_RETRIES} retries. Click search to try again.`,
            );
            break;
        }
        case "BLOCKED": {
            DOM.statusDiv.text("");
            DOM.resultsDiv.empty();
            DOM.unavailableNotice.removeClass("hidden");
            break;
        }
        case "YT_VID": {
            DOM.qsChoice.addClass("hidden");
            DOM.exactChoice.addClass("hidden");
            DOM.ytChoice.removeClass("hidden");
            DOM.opts.qsCheckbox.prop("checked", false);
            if (params && params.id) {
                DOM.ytVidId.text(`'${params.id}'`);
            }
            break;
        }
        case "YT_VID_HANDLING_OFF": {
            DOM.qsChoice.removeClass("hidden");
            DOM.exactChoice.removeClass("hidden");
            DOM.ytChoice.removeClass("hidden");
            if (params && params.id) {
                DOM.ytVidId.text(`'${params.id}'`);
            }
            break;
        }
        default: {
            DOM.ytChoice.addClass("hidden");
            DOM.exactChoice.removeClass("hidden");
            DOM.qsChoice.removeClass("hidden");
        }
    }
}

function updateUiBasedOnUrl(url, params) {
    if (isYoutubeUrl(url)) {
        let state = params.ytHandling ? "YT_VID" : "YT_VID_HANDLING_OFF";
        setUiState(state, { id: getYoutubeVideoId(url) });
    } else {
        setUiState("DEFAULT");
    }
}

function fetchDomHandles() {
    return {
        resultsDiv: $("#results"),
        otherResultsDiv: $("#other-results"),
        otherResultsNum: $("#other-results-num"),
        statusDiv: $("#status"),
        unavailableNotice: $("#unavailable-notice"),
        archiveNotice: $("#archive-notice"),
        urlInput: $("#url"),
        searchBtn: $("#url-submit"),
        ytChoice: $("#yt-choice"),
        ytVidId: $("#yt-vid-id"),
        qsChoice: $("#qs-choice"),
        exactChoice: $("#exact-choice"),
        opts: {
            exactCheckbox: $("#exact"),
            qsCheckbox: $("#ignore-qs"),
            ytCheckbox: $("#yt"),
        },
    };
}

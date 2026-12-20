# Privacy Policy

## Consent
By using this extension, you agree to the access and use of the data as described in this policy.

## Data access
To perform its stated function, the extension must access the tab's URL. If auto-search is disabled, this will only happen when the extension popup is opened; if it is enabled, this will happen when a tab's URL is updated (on creation, reload, navigation) or when a tab is navigated to, depending on the auto-search settings.
This includes chrome:// and file:// URLs. 

## Data usage
The URLs accessed are used in the following ways
- To make an API request to Reddit to get search results. The API endpoints used are:
	- https://api.reddit.com/search.json (non-exact search)
	- https://api.reddit.com/info.json (exact search)
	- https://api.reddit.com/duplicates (for every search).
- If Reddit blocks the search and the "Archive Fallback" option is enabled (it is by default), to make an API request to the third-party Arctic Shift archive of Reddit posts (https://github.com/ArthurHeitmann/arctic_shift) to get search results. The API endpoint used is:
	- https://arctic-shift.photon-reddit.com/api/posts/search
- To store the URL and the corresponding search results locally via Chrome's Storage API, if caching is enabled.

Neither the URLs nor the search results are transmitted or stored anywhere else, or used in any other way.

## Security
- The API requests to Reddit and Arctic Shift are made over HTTPS.
- The Chrome Storage area where URLs and search results are cached is not encrypted (as stated here: https://developer.chrome.com/apps/storage).

## Changes to this policy
This Privacy Policy may be updated from time to time for any reason. You are advised to consult this Privacy Policy regularly for any changes, as continued use is deemed approval of all changes.

## Contact
Please direct any questions about this policy or this extension's compliance with this policy to adeel.hassan93@gmail.com.

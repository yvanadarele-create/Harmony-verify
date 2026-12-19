# Recorded Wikipedia API responses

Captured from the live endpoints on 2026-12-16, not written by hand:

- `search-eiffel.json` — `GET /w/rest.php/v1/search/page?q=Eiffel+Tower&limit=2`
- `summary-eiffel.json` — `GET /api/rest_v1/page/summary/Eiffel_Tower`

They exist because the parser has to be tested against the shape the API
really returns rather than the shape someone remembers it returning. Replace
them by re-running those requests, not by editing the JSON: an edited fixture
tests the editor's assumptions instead of the API.

Note `timestamp` in the summary is the page's LAST REVISION, not a
publication date, and the search `excerpt` is HTML containing
`<span class="searchmatch">` highlighting that has to be stripped.

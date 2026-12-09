# yvana.com — personal site

Static HTML, generated from `content.mjs` by `build.mjs`. No framework, no
client-side routing, no runtime dependencies. A page is a file.

## Running it

```bash
node apps/yvana/build.mjs          # regenerate every page, the sitemap and robots.txt
node scripts/check-web.mjs apps/yvana   # link, metadata and SEO integrity check
pnpm --filter @yvana/site dev      # serve on :4100
```

The dev server serves files directly, so `/about` will 404 locally while it
works in production — Vercel's `cleanUrls` maps `/about` to `about.html`. To
test links the way they will actually behave, serve with any static server
that resolves extensionless paths.

## Changing the content

Everything the site says lives in `content.mjs`. Edit it and re-run the build.

| To do this | Edit |
| --- | --- |
| Publish a journal entry | `journal.entries` — add an object, newest first |
| Add a featured video | `creator.featured` — set `youtubeId` and `title` |
| Add a social link | `creator.channels` — set `url` and `handle` |
| Change a venture's stage | `ventures[].stage` and `stageLabel` |
| Change the public email | `site.email` (and the mailto fallback in `assets/js/site.js`) |
| Point at the real domain | `SITE_URL=https://example.com node apps/yvana/build.mjs` |

### Journal entries

```js
{
  slug: "a-url-safe-slug",
  date: "March 2026",            // shown to readers
  iso: "2026-03-14",             // used in structured data
  title: "The title",
  summary: "One or two sentences for the list page.",
  body: ["First paragraph.", "Second paragraph."],
  draft: false,                  // true keeps it out of the build entirely
}
```

Adding an entry creates its page, adds it to the journal list and to the
sitemap. Nothing else needs touching.

## What is deliberately not finished

These render as visible `EDITABLE PLACEHOLDER` markers rather than as
plausible-looking filler, so they cannot be mistaken for finished copy:

- **Social links** — every channel in `creator.channels` has `url: null`.
- **Featured videos** — both slots in `creator.featured` are empty.
- **Venture sites** — only Harmony Verify has a public URL.
- **Contact form endpoint** — `ENDPOINT` in `assets/js/site.js` is `null`, so
  the form composes a `mailto:` instead of posting. Set it to a form URL
  (Formspree, Basin, an API route) and the same handler posts JSON instead.
- **Domain** — `https://yvana.com` is a placeholder confirmed with Yvana.

## Why it is built this way

The chrome lives once, in `build.mjs`. Nine hand-maintained copies of a
header drift, and the copy that drifts is the one nobody looks at.

The visual language is deliberately unlike Harmony Verify's: paper-first
rather than navy-first, Instrument Serif rather than Cinzel, vermillion
rather than gold. A personal site that inherited a company's branding would
describe the company.

`check-web.mjs` is shared with the marketing site and takes the site root as
an argument. Its consent rules fire on evidence — a tracker script or a
tracker call in the page — so this site needs no cookie banner while it sets
no cookies, and will start requiring one the moment analytics is added.

# Fonts

Self-hosted so the site makes no third-party request for typography, and subset to
`latin` and `latin-ext`. The `@font-face` rules at the top of `assets/css/main.css` carry
matching `unicode-range` declarations, so a browser downloads `latin-ext` only when a
character actually needs it.

| Family | Role | Files | Licence |
| --- | --- | --- | --- |
| Cinzel | The wordmark, page titles and closing invitations (`--font-display`) | `cinzel-var-{latin,latin-ext}.woff2` (variable, 400–700) | SIL OFL 1.1 |
| Inter | Body and interface (`--font-sans`) | `inter-var-{latin,latin-ext}.woff2` (variable, 300–700) | SIL OFL 1.1 |
| IBM Plex Mono | Labels, record IDs, timestamps (`--font-mono`) | `ibm-plex-mono-{400,500}-{latin,latin-ext}.woff2` | SIL OFL 1.1 |

All three are licensed under the SIL Open Font License 1.1, which permits redistribution and
web embedding. Full text: <https://scripts.sil.org/OFL>

## Notes

**Cinzel is for one line a screen.** It is an inscriptional Roman with no true lowercase, so its
lowercase renders as small caps. That suits a page title and tires in a paragraph: section headings,
body text and the whole signed-in product are set in Inter.

**IBM Plex Mono used to be absent.** `--font-mono` fell back to the operating system, so record
IDs, eyebrows and timestamps rendered in SF Mono on macOS, Consolas on Windows and something
else again on Linux. It is hosted now.

Only `cinzel-var-latin.woff2` and `inter-var-latin.woff2` are preloaded — the two faces that
set text above the fold.

# Design pass, November–December 2026

`before/` is the app at 1.3.2 (1320 × 900). `after/` is this pass, taken from source in the browser pane with sample jobs drawn into the page (nothing downloaded), at 1320 × 900 and, for History, the smallest window (1020 × 700). Matching numbers show the same state.

Only `web/styles.css` changed, plus the cache keys in `web/index.html` (v=29 to v=30, so WebView2 loads the new stylesheet).

## What changed

**Everywhere**
- One layer of styles: tokens, shell, components, views, written once instead of patched over. Warm near-black, Figtree, 8 px radius, flat surfaces; the coral accent marks only the one main action and where you are.
- Labels in sentence case ("Range", "87.92 GB free") instead of small capitals; numbers line up (tabular figures across the page).
- Status chips read "Downloading", "Queued", "Done", "Error" instead of all capitals.
- Firmer field borders, hover and focus colours from the same tokens.

**Queue and History cards**
- A running job is marked by a coral edge along the top, a finished one green, a failed one red; the stats line and title sit closer together.
- The site name on a card without a thumbnail is quieter.

**Preview**
- The selection tools, the count and the download buttons share one row above the gallery, so more pictures fit on the first screen.

**Header**
- On History the five header buttons drop under the title when they don't fit beside it, and the subtitle wraps instead of being cut off.

## Checked against the old version (no-worse)

Found in the unfinished pass and fixed before committing:
- Settings: the gallery-dl status chip had fallen onto its own line (`.card-head` was dropped); "Another site" was pressed against the account list (`.accounts-other` was dropped). Both rules are back.
- Chips were meant to start with a capital, but `::first-letter` does nothing on an inline-flex box; chips are inline-block now (they only hold text).
- History's subtitle was cut to "…so you …" at full size, and at 1020 wide the title was squeezed into a narrow column. The header now wraps its tools, and no longer shrinks inside the scrolling column (`flex-shrink: 0`).
- A script compared every class and id the old stylesheet styled with the new one: the only other ones dropped (`.elapsed`, `#disk-free` and the counts) only set tabular figures, which the page now sets for everything.

## Not checked

- The real WebView2 window, native dialogs, sign-in windows and a real download.
- The lightbox, the first-run terms dialog and the Sites list beyond a look.

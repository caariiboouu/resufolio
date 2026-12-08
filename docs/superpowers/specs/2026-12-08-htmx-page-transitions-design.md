# Ink page transitions with htmx — design

Date: 2026-12-08 · Status: proposed

## Intent

Moving between About, Projects and Resume does a full page load today: the
browser blanks, repaints, and the press intro replays from scratch. Joel
wants it smoother — no blink to a new page — and sees it as a good use of
htmx. The current content lifts off the paper, the new page prints in, and
the header (name, logo, nav) never leaves.

## Goals

- In-site page links swap only `<main>` (content and footer); the header
  DOM is never replaced and never re-inked by the transition.
- Sequence: on-screen content lifts to paper → new page fetched and swapped
  → scroll to top → new page prints top-down like a first visit.
- Nav state follows: `aria-current` moves, so the existing underline
  transition slides to the new item; the tab title updates.
- Back/Forward never restore a half-inked snapshot.
- Everything works with ink off: reduced motion, no `ink-math.js`, or a
  failed script gives a plain swap or a normal page load.

## Non-goals

- No hyperscript (Joel chose htmx only; the glue lives in press.js).
- No new pages or routes; no server changes (the middleware already fills
  CMS content into the full pages htmx fetches).
- No prefetch-on-hover for now. A static page costs about 0.1 s to fetch,
  so it can come later if the wait shows.

## Anti-goals

- A white flash, a layout jump, or a header flicker during a transition.
- Breaking real downloads, PDFs, mailto/tel, or external links.
- Leaking WebGL canvases, textures, filters or masks from removed content.

## Approaches considered

1. **htmx + hyperscript** — choreography in markup (`_="on htmx:confirm …"`).
   Readable, but hyperscript is 45 KB gzipped (htmx is 16 KB) for a few lines.
2. **htmx only, glue in press.js** — same behavior, one less dependency,
   all ink logic in one file. **Chosen by Joel.**
3. Browser-native cross-document view transitions — no library, but they
   animate a static snapshot (no ink lift) and Firefox lacks them. Dropped.

## Design

- **htmx 2.0.11**, self-hosted at `site/vendor/htmx-2.0.11.min.js`, with an
  immutable cache rule in `site/_headers`, loaded `defer` on all three pages
  before press.js.
- **Boost scope:** only the three page routes (`/`, `/projects/`,
  `/resume/`, with or without the trailing slash) are boosted. PDFs, `download`
  links, external links, mailto/tel and the current page's own link load
  normally (or do nothing, for the current page). Swaps use
  `hx-select="main"`, `hx-target="main"`, `outerHTML`, scroll to top.
- **Choreography (press.js):** on `htmx:confirm` for a boosted page link,
  hold the request, lift every on-screen unpinned item to blank (~600 ms
  from its current ink level, no re-ink), then `issueRequest()`. After the
  swap settles: update `aria-current`, release every old unpinned item's
  resources, rebuild items for the new `<main>` (header items, `pinned`,
  are kept as they are), wait for the new page's plates to decode (capped,
  as on first load), re-attach plate clicks and the re-ink button, then run
  the normal intro on what's on screen.
- **One at a time:** navigation clicks during a transition are ignored.
- **Back/Forward:** htmx's snapshot cache is off (`historyCacheSize: 0`), so
  history restores fetch the page fresh, and the restored `<main>` prints
  in the same way. Lifting before a history restore is nice to have, if
  htmx's history events allow it cleanly.
- **Ink off:** with reduced motion or a missing ink-math, press.js doesn't
  hook htmx, so boosted links do a plain swap. If htmx itself fails to load,
  links are ordinary links.

## Tests (browser, CDP harness)

- A nav click changes the URL, replaces `<main>`, keeps the same header
  node, moves `aria-current`, updates the title, and throws no exceptions.
- The new page's items ink in, and a plate click works after a swap. There
  are no leaked canvases, filters or masks.
- PDF and `download` links are not boosted.
- Back restores the previous page fully inked, not half-inked.
- Reduced motion gives a plain swap.

## Left to the builder

- Exact lift duration and stagger. Start at about 600 ms, near the plate
  de-ink feel; the ink tuner can expose these later.
- How boost scoping is marked (per-link attributes vs. a press.js filter),
  as long as CMS-rendered links follow the same rule.
- Whether the header re-inks when the jump to top brings it back into view
  (existing scroll behavior if the visitor had scrolled it away).

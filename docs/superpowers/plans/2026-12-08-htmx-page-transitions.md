# Ink Page Transitions with htmx — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In-site page links swap only `<main>` via htmx. The old content lifts to paper, the new page prints in, and the header never leaves.

**Architecture:**
- htmx 2.0.11 (self-hosted) boosts only links to the three pages.
- press.js owns the glue in two layers:
  - a navigation layer installed before the reduced-motion / no-ink-math early return, so it works with ink off;
  - ink hooks (`liftPage`, `enterPage`) that the ink engine registers on that layer.
- History snapshots are off. Back/Forward misses run the same lift → `htmx.ajax` swap → print.

**Tech Stack:** Static HTML/CSS/vanilla JS in `site/`, htmx 2.0.11, Cloudflare Pages (wrangler), node:test + CDP harness (`tests/browser/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-08-htmx-page-transitions-design.md`

**Execution:** native, in this session (Joel: "approve and release when done").

## Global Constraints

- htmx only, no hyperscript. The glue lives in `site/press.js`.
- htmx file: `site/vendor/htmx-2.0.11.min.js`, taken from the npm tarball `htmx.org@2.0.11` (`dist/htmx.min.js`). Loaded with `defer` before `ink-math.js`/`press.js` on all three pages.
- Boosted routes only: `/`, `/projects/`, `/resume/`, with or without the trailing slash, plus `/index.html`. Everything else (PDFs, `download`, mailto/tel, external) loads normally.
- Swap: `hx-select="main" hx-target="main" hx-swap="outerHTML show:window:top"`. Snapshots off with `hx-history="false"` on `<body>`.
- Header DOM is never replaced. Header items are `pinned` and are never lifted or rebuilt.
- Lift: on-screen unpinned items from their current level to 0.
  - Constants: `LIFT_MS = 500`; stagger `30` ms per item, capped at `150` ms.
  - The lift resolves when all unpinned items rest at 0, or after `LIFT_MAX_MS = 1500` at the latest.
- Print: the existing intro (`INTRO_MS`, stagger `90`) on on-screen new items, after the new page's images decode (cap `2500` ms, as on first load).
- Do not commit `.claude/settings.local.json` or `resufolio.code-workspace`.

## Review Focus

1. **The fetch fails or returns non-2xx after the lift.** The visitor would be left on blank paper. Expected: a full page load of the target URL. (Task 1 test: `failed boosted fetch falls back to a full page load`.)
2. **Double-clicks, or clicking another link mid-lift.** Expected: exactly one navigation, ending on the first target. (Task 2 test: `a second click during a transition is ignored`.)
3. **New content painting raw for a frame before it prints.** That is the blink this work removes. Expected: in the first frame after the swap, every new ink item is pending. (Task 2 test: `swapped content is never painted un-inked`.)
4. **Back/Forward through the first, fully loaded page.** Expected: the right page comes back, fully inked, with `aria-current` and title correct. (Task 2 test: `back restores the previous page fully inked`.)
5. **Navigating while scrolled far down.** Expected: the new page opens at the top with its on-screen items fully inked, and the header is still inked. (Task 2 test: `navigating from deep scroll lands at the top, inked`.)

---

### Task 1: Boosted navigation that works with ink off

**Files:**
- Create: `site/vendor/htmx-2.0.11.min.js`
- Modify: `site/index.html`, `site/projects/index.html`, `site/resume/index.html`:
  - `<body>` attributes;
  - `hx-boost="true"` on `<header class="site-header">` and on each in-`<main>` page link;
  - the htmx `<script defer>` before `ink-math.js`.
- Modify: `site/_headers` (`/vendor/*` immutable, one year)
- Modify: `site/press.js` (new section `5. PAGE NAVIGATION`; call `installNav(navHooks)` before the early return)
- Test: `tests/browser/page-nav.test.mjs` (new)

**Interfaces:**
- Produces, in press.js:
  - `const navHooks = { leave: null, enter: null }`;
  - `function installNav(hooks)`;
  - `function routeOf(href) -> "/" | "/projects/" | "/resume/" | null`;
  - `function syncNavCurrent()`.
- Hook contract:
  - `hooks.leave() -> Promise<void>` is awaited before any request.
  - `hooks.enter(main: HTMLElement)` is called synchronously on `htmx:afterSwap` once per navigation, with the new `<main>`.
- `__pressDebug.nav = { busy, swaps }`: `swaps` counts completed swaps. It exists even with ink off. Create a minimal `window.__pressDebug` in the nav layer if needed.

- [ ] **Step 1: Write the failing tests** in `tests/browser/page-nav.test.mjs`:
  - `nav click swaps main and keeps the header`:
    - open `/`, wait ready+idle, tag `header.__keep = 1`, remember the old `main`;
    - click the header link `a[href="/projects/"]`;
    - wait for `location.pathname === "/projects/"` and `__pressDebug.nav.swaps === 1` and idle;
    - assert `header.__keep === 1`, `main` is a new node, `document.title === "Projects — Joel Cuthriell"`;
    - assert exactly one `header nav a[aria-current="page"]` and it is `/projects/`; no exceptions.
  - `only page links are boosted`: on all three pages, every `a[href$=".pdf"]`, `a[download]` and `a[href^="mailto:"]` has `closest('[hx-boost="true"]') === null`; every `header a` and every page link inside `main` resolves `hx-boost` to `"true"`.
  - `clicking the current page does nothing`: on `/`, count `htmx:beforeRequest` events; clicking About gives 0 requests, the same `main` node, and `nav.swaps === 0`.
  - `reduced motion gives a plain swap`:
    - run `Emulation.setEmulatedMedia {features:[{name:"prefers-reduced-motion",value:"reduce"}]}`, reload, click Projects;
    - assert pathname, new main, `aria-current`, and that main's text elements have computed opacity `"1"`.
  - `failed boosted fetch falls back to a full page load`:
    - use CDP `Fetch.enable` on `*/projects/*`; answer requests carrying header `HX-Request` with `Fetch.fulfillRequest` 503 and `Fetch.continueRequest` the rest;
    - click Projects;
    - expect `location.pathname === "/projects/"`, `document.title === "Projects — Joel Cuthriell"`, and `__pressDebug.nav.swaps === 0` (a fresh document).
- [ ] **Step 2: Run** `node --test tests/browser/page-nav.test.mjs`. Expected: FAIL, because nothing is boosted yet.
- [ ] **Step 3: Vendor htmx.** Copy `dist/htmx.min.js` from `npm pack htmx.org@2.0.11` to `site/vendor/htmx-2.0.11.min.js`. Add `_headers`:
  ```
  /vendor/*
    Cache-Control: public, max-age=31536000, immutable
  ```
- [ ] **Step 4: Markup.** On each page:
  - `<body hx-history="false" hx-select="main" hx-target="main" hx-swap="outerHTML show:window:top">`;
  - `hx-boost="true"` on the header and on each page link inside `<main>` (index: hero CTAs + footer links; projects: footer Resume; resume: footer About/Projects);
  - `<script src="/vendor/htmx-2.0.11.min.js" defer></script>` before `ink-math.js`.
- [ ] **Step 5: Implement `installNav(hooks)`** in press.js. It returns early if `!window.htmx`. Body listeners:
  - `htmx:confirm`: act only when `detail.elt` is an `HTMLAnchorElement` with a non-null `routeOf(elt.href)`.
    - If busy or same route as `location`: `preventDefault()`, done.
    - Else: `preventDefault()`, set busy and `pendingPath`, await `hooks.leave?.()`, then `detail.issueRequest(true)`.
  - `htmx:historyCacheMiss`: `preventDefault()`, set busy, await `hooks.leave?.()`, then `htmx.ajax("GET", detail.path, { source: document.body, target: "main", select: "main", swap: "outerHTML show:window:top" })`.
  - `htmx:afterSwap`: if `document.querySelector("main")` is a new node: `syncNavCurrent()`, `swaps++`, `hooks.enter?.(main)`.
  - `htmx:afterSettle`: clear busy.
  - `htmx:responseError` / `htmx:sendError` / `htmx:timeout` / `htmx:swapError` while busy: `location.pathname === pendingPath ? location.reload() : location.assign(pendingPath)`.
- [ ] **Step 6: Run** `node --test tests/browser/page-nav.test.mjs`. Expected: PASS for all five.
- [ ] **Step 7: Run** `node --test tests/browser/ && node --test tests/ink-math.test.js`. Expected: all pass.
- [ ] **Step 8: Commit** with message "Boost page links with htmx; swap main, keep the header".

### Task 2: Lift the old page, print the new one

**Files:**
- Modify: `site/press.js`:
  - `buildItems(root)` and `wireContent(root)` (factored out of `startPress`);
  - new `liftPage()`, `enterPage(main)`, `liftOrder(list)`;
  - `freePlateTexture(item)`;
  - `measure()` / `stepItem()` handling for lifted items;
  - register `navHooks.leave = liftPage; navHooks.enter = enterPage;`.
- Test: `tests/browser/page-nav.test.mjs`

**Interfaces:**
- Consumes: `navHooks`, `__pressDebug.nav` (Task 1).
- Produces:
  - `liftPage() -> Promise<void>`;
  - `enterPage(main: HTMLElement) -> void`;
  - `liftOrder(list: Item[]) -> Item[]`. This is Joel's taste spot: a marked TODO comment. The default is top-down, i.e. `list` as given by `onScreenByTop()`.
  - Snapshot items gain `pinned: boolean`.

- [ ] **Step 1: Write the failing tests:**
  - `old content lifts before the request`: capture `__pressDebug.snapshot()` in a preload listener on `htmx:beforeRequest`. Every unpinned item has `vis === 0`; every pinned item has `vis === 1`.
  - `swapped content is never painted un-inked`: on `htmx:afterSwap`, schedule one `requestAnimationFrame`. In it, every `.ink-text, .ink-reveal, .ink-bg` inside the new `main` has computed opacity `"0"`, or is masked with no visible layer.
  - `new page inks in and plates still re-ink`:
    - go `/` → `/projects/` → click header About;
    - after idle, on-screen items all `vis === 1`;
    - click the first on-screen plate stage; 200 ms later its `vis < 1`; after idle `vis === 1`;
    - live canvases + filters + `.ink-masked` count equals items with `hasRes` (0 at rest).
  - `back restores the previous page fully inked`:
    - `/` → `/projects/`, then `history.back()`;
    - expect pathname `/`, `nav.swaps === 2`, the home `h1[data-cms-rich="home.hero.headline"]` present, `aria-current` on `/`;
    - at idle no item has `0 < vis < 1`, and on-screen items have `vis === 1`.
  - `a second click during a transition is ignored`: click Projects, then Resume 50 ms later. End on `/projects/` with `nav.swaps === 1` and one `htmx:beforeRequest`.
  - `navigating from deep scroll lands at the top, inked`: on `/`, scroll to max and settle, click footer Resume. `scrollY === 0`, header items `vis === 1`, on-screen items `vis === 1` at idle.
- [ ] **Step 2: Run** `node --test tests/browser/page-nav.test.mjs`. Expected: the six new tests FAIL; Task 1's five pass.
- [ ] **Step 3: Implement.**
  - **`liftPage`:**
    - `measure()`;
    - lifting list = `liftOrder(onScreenByTop().filter((i) => !i.pinned))`. Each item gets `intro = { elapsed: 0, delay: min(i*30, 150), from: vis, outDur: LIFT_MS, hold: 0, dur: 0, lift: true }`.
    - Other unpinned items snap to `vis = 0`.
    - When a `lift` intro ends, `stepItem` sets `item.lifted = true`. `measure()` keeps `target = 0` for lifted items. (Don't zero the target during the lift: `introVis` caps the out-phase at the target.)
    - Resolve from `tick` once every unpinned item has `vis === 0 && !intro`, or after `LIFT_MAX_MS`.
  - **`enterPage(main)`**, synchronous on afterSwap:
    - release and `freePlateTexture` every unpinned item (`gl.deleteTexture` + `texCache.delete`);
    - `items = pinned.concat(buildItems(main))`, each new item `setState(item, "pending")`;
    - `wireContent(main)`;
    - then await image decode (cap 2500), upload plate textures (desktop GL), `measure()`, `startIntro(onScreenByTop().filter((i) => !i.pinned), 90)`.
  - **`startPress`** uses `buildItems(document)` and `wireContent(document)`.
- [ ] **Step 4: Run** `node --test tests/browser/page-nav.test.mjs`. Expected: all 11 pass.
- [ ] **Step 5: Run** `node --test tests/browser/ && node --test tests/ink-math.test.js`. Expected: all pass.
- [ ] **Step 6: Commit** with message "Lift the old page and print the new one on navigation".

### Task 3: Verify in WebKit and release

**Files:**
- Modify: the three pages' asset versions (`press.js?v=14`, `ink-math.js?v=12` unchanged unless edited)

- [ ] **Step 1: Safari check:**
  - on the simulator (sim server on :8765), load `/`, then trigger a nav click to `/projects/` via a `?nav=1` hook in the throwaway scratch server, and record;
  - the per-frame luma of the main region has no spikes (scratch `spikes.awk`) and no un-inked full frame of the new page;
  - the header region stays constant through the transition.
- [ ] **Step 2: Bump versions, run** `node --test tests/browser/ && node --test tests/ink-math.test.js`. Expected: all pass.
- [ ] **Step 3: Commit** the version bump together with the spec and the plan.
- [ ] **Step 4: Deploy:** `npx wrangler pages deploy site --project-name resufolio --branch main`. Then check against https://cuthriell.com:
  - assets match;
  - navigating `/` → `/projects/` → Back works with no exceptions (scratch `prodcheck.mjs`).

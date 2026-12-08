# Scroll-Bound Ink Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every ink bleed/evaporate on the site a pure function of scroll position, gate a slower load intro on full readiness, and remove the illustration double fade-in.

**Architecture:** Pure math (`inkTarget`, `smoothToward`, `introClock`, `shapeBand`) lives in a new tiny classic script `site/ink-math.js` so Node can unit-test it. `site/press.js` keeps its WebGL/SVG renderers but they stop being timed animations: each animated element becomes an `InkItem` with a `vis` in [0,1] that one RAF loop eases toward a scroll-derived target, and renderers draw whatever `vis` currently is. Browser behavior is tested with a ~60-line Chrome DevTools Protocol client over Node's built-in WebSocket (no new dependencies).

**Tech Stack:** Vanilla JS (classic scripts, no build), WebGL1, SVG filters, Cloudflare Pages static hosting, Node 26 `node:test`, headless Google Chrome via CDP.

**Spec:** `docs/superpowers/specs/2026-12-07-scroll-bound-ink-design.md`

## Global Constraints

- Bands: bottom (bleed-in) = `0.20 * vh`; top (evaporate) = `0.12 * vh`.
- Smoothing time constant `tauMs = 90`; snap to target when `|target - vis| < 0.002`.
- Intro durations: text `1400` ms, block `1300` ms, plate `1700` ms; stagger `90` ms top-to-bottom; readiness cap `2500` ms.
- Re-ink stagger `65` ms, same durations as intro.
- Elements inside `header.site-header` are pinned: target is always 1.
- Shader and SVG-filter looks are unchanged; only what drives their progress changes.
- `prefers-reduced-motion: reduce` keeps today's early bail-out in `press.js` untouched.
- No new runtime or dev dependencies. Chrome path: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
- Cache-bust: `styles.css`, `press.js`, `ink-math.js` all referenced with `?v=7` on the three pages.

## Review Focus

1. Viewport height changes mid-session (mobile URL bar, window resize): targets must recompute; items at rest mid-screen stay fully inked. → Task 2 test `resize keeps resting items inked`.
2. A page shorter than the viewport (`maxScroll = 0`, big monitors): everything visible is fully inked. → Task 1 test `maxScroll 0 inks everything on screen`.
3. A fast fling or a `scrollTo` jump across the page: items skipped over must not keep canvases or SVG filters. → Task 2 test `no leaked canvases or filters after a jump`.
4. A plate image that fails to load: the readiness gate must not hang and the intro still runs. → Task 3 test `blocked plate image does not stall intro`.
5. WebGL unavailable: plates and blocks snap (shown when `vis >= 0.5`) instead of throwing. → Task 2 test `no-WebGL fallback shows content`.

---

### Task 1: Scroll math module

**Files:**
- Create: `site/ink-math.js`
- Create: `tests/ink-math.test.js`
- Modify: `site/index.html:286`, `site/projects/index.html:239`, `site/resume/index.html:194` (add `<script src="/ink-math.js?v=7" defer></script>` immediately before the `press.js` tag)

**Interfaces:**
- Produces (on `globalThis.PressInkMath`, and `module.exports` when `module` exists):
  - `BANDS: { bottom: 0.20, top: 0.12 }`
  - `shapeBand(f: number) -> number` — maps linear band fraction [0,1] to ink progress [0,1]
  - `inkTarget(top: number, bottom: number, vh: number, scrollY: number, maxScroll: number) -> { vis: number, phase: "in" | "out" }`
  - `smoothToward(current: number, target: number, dtMs: number, tauMs = 90) -> number`
  - `introClock(elapsedMs: number, durationMs: number) -> number`

- [ ] **Step 1: Write the failing tests** in `tests/ink-math.test.js` (`node:test` + `node:assert/strict`, `const M = require("../site/ink-math.js")`). With `vh = 900`, `maxScroll = 5000`, `scrollY = 1000` unless stated, `S = M.shapeBand`:
  - `mid-screen element is fully inked` — `inkTarget(300, 500, …).vis === 1`
  - `top edge at viewport bottom is uninked` — `inkTarget(900, 1100, …)` → `{ vis: 0, phase: "in" }`
  - `halfway through bottom band` — `inkTarget(810, 1010, …)` → `vis ≈ S(0.5)` (±1e-9), `phase "in"`
  - `bottom edge at viewport top is evaporated` — `inkTarget(-300, 0, …)` → `{ vis: 0, phase: "out" }`
  - `halfway through top band` — `inkTarget(-200, 54, …)` → `vis ≈ S(0.5)`, `phase "out"`
  - `max scroll inks elements stuck in the bottom band` — `scrollY = maxScroll = 4000`, `inkTarget(850, 880, …).vis === 1`
  - `bottom band compression is scroll-invariant` — same element at `scrollY 3950` (`top 900`) → `vis 0`; at `scrollY 3975` (`top 875`) → `vis ≈ S(0.5)`
  - `scroll 0 inks elements inside the top band` — `scrollY 0`, `inkTarget(10, 60, …).vis === 1`; at `scrollY 30` (`inkTarget(-20, 30, …)`) → `vis ≈ S(0.5)`, `phase "out"`
  - `tall element spanning the viewport is fully inked` — `inkTarget(-2000, 3000, …).vis === 1`
  - `maxScroll 0 inks everything on screen` — `scrollY 0, maxScroll 0`: `inkTarget(880, 899, …).vis === 1` and `inkTarget(0, 40, …).vis === 1`
  - `smoothToward` — `dt 0` returns current; `smoothToward(0, 1, 90, 90) ≈ 1 - Math.exp(-1)`; `smoothToward(0.999, 1, 16) === 1` (snap); `smoothToward(0, 1, 5000) === 1`
  - `introClock` — `(0, 1000) === 0`, `(-50, 1000) === 0`, `(1000, 1000) === 1`, `(5000, 1000) === 1`, `(500, 1000) ≈ 0.5`, monotonic over 0..1000 step 10
  - `shapeBand contract` — `S(0) === 0`, `S(1) === 1`, outputs within [0,1] and non-decreasing over 101 samples

- [ ] **Step 2: Run tests to verify they fail**
  Run: `node --test tests/ink-math.test.js`
  Expected: FAIL — `Cannot find module '../site/ink-math.js'`

- [ ] **Step 3: Implement `site/ink-math.js`**
  Classic-script IIFE taking `root = globalThis`; assign `root.PressInkMath = api` and `module.exports = api` when `typeof module === "object"`. `introClock` uses a symmetric ease-in-out (e.g. smoothstep) on `clamp(elapsed / duration, 0, 1)`. `smoothToward` = `current + (target - current) * (1 - Math.exp(-dtMs / tauMs))` with the 0.002 snap. `inkTarget` algorithm (page-end compression must stay scroll-invariant):

  ```js
  const inBand = BANDS.bottom * vh, outBand = BANDS.top * vh;
  const reach = top - (maxScroll - scrollY);          // top at max scroll (scrolling down moves elements up)
  const inEnd = Math.max(vh - inBand, Math.min(reach, vh - 1));
  const inVis = clamp01((vh - top) / (vh - inEnd));
  const bottomAtZero = bottom + scrollY;              // bottom at scroll 0
  const outStart = Math.min(outBand, Math.max(bottomAtZero, 1));
  const outVis = clamp01(bottom / outStart);
  return inVis <= outVis
    ? { vis: shapeBand(inVis), phase: "in" }
    : { vis: shapeBand(outVis), phase: "out" };
  ```
  `shapeBand` is Joel's contribution (5–10 lines, the feel of the scrub: linear vs ease); until then a placeholder `return f` keeps tests green.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `node --test tests/ink-math.test.js`
  Expected: all PASS

- [ ] **Step 5: Add the script tag to the three pages** (before `press.js`, both `defer`, so execution order is preserved).

- [ ] **Step 6: Commit**
  `git add site/ink-math.js tests/ink-math.test.js site/index.html site/projects/index.html site/resume/index.html && git commit -m "Add scroll ink math with unit tests"`

---

### Task 2: Scroll-driven engine, CDP test harness, blink fix

**Files:**
- Create: `tests/browser/cdp.mjs`
- Create: `tests/browser/ink-scroll.test.mjs`
- Modify: `site/press.js` sections 3–6 (`animateInkBlock`, `animateInkPlate`, `animateInkText`, `startPress` and the observers are replaced; sections 1, 2 and the filter pool stay)
- Modify: `site/styles.css:389` (delete `transition: opacity 0.45s ease;` from `.ink-stage img`)

**Interfaces:**
- Consumes: `PressInkMath.inkTarget`, `smoothToward` from Task 1.
- Produces (`tests/browser/cdp.mjs`):
  - `launchBrowser({ width = 1280, height = 900, args = [] } = {}) -> Promise<{ open(path: string, opts?: { preload?: string, blockUrls?: string[] }): Promise<Page>, close(): Promise<void> }>` — `preload` is injected with `Page.addScriptToEvaluateOnNewDocument` and `blockUrls` applied with `Network.setBlockedURLs`, both before navigating. Starts a static file server on `site/` (random port, `/x/` → `x/index.html`), launches Chrome `--headless=new --remote-debugging-port=0 --user-data-dir=<tmp>` plus `args`, reads `DevToolsActivePort`, connects with the global `WebSocket`.
  - `Page.eval(expr: string) -> Promise<any>` (`Runtime.evaluate`, `awaitPromise`, `returnByValue`), `Page.waitFor(expr: string, timeoutMs = 5000)`, `Page.scrollTo(y: number)`, `Page.resize(w, h)` (`Emulation.setDeviceMetricsOverride`), `Page.send(method, params)` raw CDP.
- Produces (`site/press.js`, consumed by Task 3):
  - `InkItem = { el, kind: "plate" | "block" | "text", pinned: boolean, vis: number, target: number, phase: "in" | "out", near: boolean, intro: null | { start: number, dur: number }, res: object | null, drawn: { vis: number, phase: string } }`
  - `items: InkItem[]`, `applyInk(item)`, `releaseInk(item)`, `measure()`, `wake()` (starts the RAF loop if idle), `effectiveTarget(item, now) -> number`
  - `window.__pressDebug = { ready: boolean, idle: boolean, gate: object | null, snapshot(): Array<{ kind, pinned, vis, target, phase, hasRes, top, bottom }> }` — `idle` is true while the RAF loop is asleep (every `vis` at its effective target, no intro running)

- [ ] **Step 1: Write `tests/browser/cdp.mjs`** per the interface above.

- [ ] **Step 2: Write failing browser tests** in `tests/browser/ink-scroll.test.mjs` (one `launchBrowser()` per file via `before/after`; `vh = 900`; "settle" = wait 50 ms (so the scroll event lands), then `waitFor("__pressDebug.idle")`, timeout 4000):
  - `parked element in bottom band stays partial and stable` — on `/`, pick the first `text` item with absolute top > 1800; `scrollTo(absTop - 810)`; settle; its `vis` within 0.02 of `shapeBand(0.5)` and `hasRes === true`; after 500 ms more, `vis` unchanged.
  - `max scroll inks everything visible` — `scrollTo(maxScroll)`; settle; every item with `top < 900 && bottom >= 108` has `vis === 1`.
  - `scroll back to top inks everything visible` — then `scrollTo(0)`; settle; every item with `bottom > 0 && top <= 720` has `vis === 1`; every `pinned` item has `vis === 1`.
  - `no leaked canvases or filters after a jump` — `scrollTo(0)`, settle, `scrollTo(maxScroll)`, settle; `document.querySelectorAll("canvas.ink-canvas, canvas.ink-bg-canvas").length` + count of elements with inline `style.filter` containing `url(` equals the number of snapshot items with `hasRes`; and every `hasRes` item has `0 < vis < 1`.
  - `resize keeps resting items inked` — `scrollTo(1500)`, settle; `resize(1280, 700)`; settle; every item with `bottom >= 84 && top <= 560` has `vis === 1`.
  - `plate handoff has no blank frame` — install via `open("/", { preload })` a page RAF sampler that, per frame and per plate item, records a violation when `vis > 0 && !hasRes && getComputedStyle(img).opacity !== "1"`; after intro + 2000 ms, violations `=== 0`. (Fails today because of the 0.45 s CSS transition.)
  - `no-WebGL fallback shows content` — separate `launchBrowser({ args: ["--disable-3d-apis"] })`; on `/`, after settle, every plate/block item with `vis >= 0.5` shows its content (plate img computed opacity `"1"`, block `data-ink-bg="done"`), no page errors (`Runtime.exceptionThrown` count 0).

- [ ] **Step 3: Run to verify they fail**
  Run: `node --test tests/browser/`
  Expected: FAIL — `__pressDebug` undefined.

- [ ] **Step 4: Rewrite the engine in `site/press.js`**
  - Build `items` from `.ink-bg` (block), `.ink-plate` (plate), `.ink-text, .ink-reveal` (text); `pinned = !!el.closest("header.site-header")`. Block items measure their `parentElement`'s rect; plate items measure `.ink-stage`.
  - Renderers draw the current `vis`: plate `phase "in"` → `uMode 0, uProgress vis`; `"out"` → `uMode 1, uProgress 1 - vis`. Block → `uProgress vis` (one shader). Text → `filter.update(vis, "in")` or `filter.update(1 - vis, "out")`. Reuse the existing shared GL context, sub-rect blit, and filter pool; acquire the canvas/filter when `0 < vis < 1`, release at 0 and 1; redraw only if `vis` or `phase` differs from `drawn`.
  - Attributes for existing CSS: `vis === 0` → `pending`; in between → `bleeding` (`phase in`) or `evaporating` (`phase out`); `vis === 1` → `done`. Plates set `img.style.opacity` to `"1"` only at `done`, in the same frame the canvas is removed.
  - No WebGL: plates/blocks set `done` when `vis >= 0.5`, else `pending`.
  - `IntersectionObserver` with `rootMargin: "50% 0px"` toggles `near`; leaving `near` releases resources and sets `vis = target = 0` (pinned items keep `vis = 1`).
  - Passive `scroll` + `resize` → one `measure()` per RAF → `wake()`. The loop: `dt` from the RAF timestamp, `vis = smoothToward(vis, effectiveTarget(item, now), dt)`, `applyInk`; sleeps when every near item's `vis` equals its effective target and no intro is pending.
  - Pinned items: `target = 1` always.
  - Until Task 3 lands, `startPress` runs `measure()` immediately with no intro (`effectiveTarget = target`).
  - Remove the 0.45 s opacity transition from `.ink-stage img` in `styles.css`.

- [ ] **Step 5: Run to verify they pass**
  Run: `node --test tests/ink-math.test.js tests/browser/`
  Expected: all PASS

- [ ] **Step 6: Commit**
  `git add site/press.js site/styles.css tests/browser && git commit -m "Drive ink from scroll position; fix plate handoff blink"`

---

### Task 3: Ready-gated slow intro, re-ink, plate click

**Files:**
- Modify: `site/press.js` (`boot`, `startPress`, re-ink button and plate click handlers)
- Modify: `tests/browser/ink-scroll.test.mjs`

**Interfaces:**
- Consumes: `items`, `measure()`, `wake()`, `effectiveTarget`, `getPlateTexture(ctx, img)`, `PressInkMath.introClock`.
- Produces: `whenReady(capMs = 2500) -> Promise<{ fontsLoaded: boolean, platesDecoded: number, platesTotal: number, timedOut: boolean }>`; `startIntro(list: InkItem[], staggerMs: number)`.

- [ ] **Step 1: Write failing browser tests**
  - `intro waits for fonts and decoded plates` — open `/`; `waitFor("__pressDebug.ready")`; `gate.timedOut || (gate.fontsLoaded && gate.platesDecoded === gate.platesTotal)`.
  - `nothing is inked before the gate opens` — a sampler installed via `open("/", { preload })` records the max `vis` across items while `!__pressDebug.ready`; assert it is `0`.
  - `intro inks everything on screen, slower than before` — after ready, 1000 ms later at least one on-screen non-pinned item still has `vis < 1`; after 3500 ms, every item with `bottom > 0 && top <= 720` has `vis === 1`.
  - `scrolling during intro follows scroll` — 200 ms after ready `scrollTo(1500)`; settle; items fully inside `[108, 720]` have `vis === 1`, items with `bottom < 0` have `vis === 0`.
  - `blocked plate image does not stall intro` — `open("/", { blockUrls: ["*plate-1-hero*"] })`; `__pressDebug.ready` within 3000 ms; no exceptions.
  - `re-ink replays the intro on screen` — scroll to the `[data-reink-all]` button (`scrollIntoView({ block: "center" })`), settle, click it via `eval`; 300 ms later some on-screen item has `vis < 1`; after 3000 ms all on-screen items are `1`.

- [ ] **Step 2: Run to verify they fail**
  Run: `node --test tests/browser/`
  Expected: the six new tests FAIL (no `gate`, intro is instant).

- [ ] **Step 3: Implement**
  - `whenReady`: race (`document.fonts.ready` + every plate `img.decode()` with `.catch` counting as settled) against `capMs`; record the result in `__pressDebug.gate`.
  - After the gate: `getSharedGL()`, pre-upload each decoded plate texture with `getPlateTexture`, remove `press-boot`, `measure()`, then `startIntro(on-screen items sorted by rect top, 90)` with `intro = { start: now + i * stagger, dur: 1400 | 1300 | 1700 by kind }`. `effectiveTarget = intro ? min(target, introClock(now - intro.start, intro.dur)) : target`; clear `intro` once the clock reaches 1.
  - Set `__pressDebug.ready = true` when the intro starts.
  - Re-ink button: on-screen items → `vis = 0`, `startIntro(list, 65)`. Plate click: that plate only, `startIntro([item], 0)`.

- [ ] **Step 4: Run to verify they pass**
  Run: `node --test tests/ink-math.test.js tests/browser/`
  Expected: all PASS

- [ ] **Step 5: Commit**
  `git add site/press.js tests/browser/ink-scroll.test.mjs && git commit -m "Gate a slower top-down ink intro on fonts and decoded plates"`

---

### Task 4: Performance check, cache bust, deploy

**Files:**
- Modify: `tests/browser/ink-scroll.test.mjs`
- Modify: `site/index.html`, `site/projects/index.html`, `site/resume/index.html` (`?v=6` → `?v=7` for `styles.css` and `press.js`)

- [ ] **Step 1: Add the perf test** `scripted scroll has no long animation frames` — observe `long-animation-frame` (buffered) on `/`, after ready scroll 0 → max over 2000 ms and back over 1200 ms with per-RAF `scrollTo`; assert no entry with `duration > 50`.
- [ ] **Step 2: Run the full suite** — `node --test tests/ink-math.test.js tests/browser/`; all PASS.
- [ ] **Step 3: Bump cache versions** on the three pages; `grep -c '?v=7' site/index.html site/projects/index.html site/resume/index.html` → 3 each.
- [ ] **Step 4: Commit** — `git commit -am "Bump asset versions for scroll-bound ink"`
- [ ] **Step 5: Preview deploy** — `npx wrangler pages deploy site --project-name resufolio --branch scroll-ink`; `curl -s <preview>/ink-math.js | head -3` shows the module.
- [ ] **Step 6: Hand Joel the preview URL; production deploy and push after his go-ahead** — `npx wrangler pages deploy site --project-name resufolio --branch main`, `git push origin main`.

# Scroll-bound ink — design

Date: 2026-12-07 · Scope: `site/press.js`, `site/styles.css` (small change)

## Intent

Ink should feel physically tied to the scroll, not like a timed effect that a
viewport crossing sets off. It's a whimsical brochure site: the point is that
visitors see the bleed and evaporation continuously as they move up and down.
The first screen should not rush: wait until the page is fully ready, then
ink in slower than today. The illustrations' double fade-in should go away.

## Approaches

1. **Follows position** (picked). Each element's ink is a pure function of
   where it sits on screen. A band at the bottom edge runs the bleed-in (scroll
   back and it runs backwards); a band at the top edge runs the evaporation
   (scroll back and it re-forms). Never pops on reversal.
2. Follows direction. Entering always bleeds, leaving always evaporates, from
   either edge. Matches the earlier "evaporate as they leave" ask, but
   reversing mid-transition swaps shaders and visibly jumps.
3. Keep timed animations, just retrigger on scroll. Rejected: not bound to
   scroll, which is the whole ask.

Joel picked 1.

## Behavior

- **Target ink** per element, from its rect each scroll frame:
  - `inVis` from the leading (top) edge: 0 when it's at the viewport bottom,
    1 once it's ~20% of the viewport height above the bottom.
  - `outVis` from the trailing (bottom) edge: 1 while it's ≥ ~12% of the
    viewport below the top, 0 when it reaches the top. The top band is smaller
    because people read near the top.
  - `target = min(inVis, outVis)`. The look comes from whichever band
    constrains it: bottom band → bleed shader/filter with `q = vis`; top band →
    evaporate shader/filter with `p = 1 - vis`.
  - Tall elements (the full-page résumé block) work the same way since only
    edges matter.
- **Page ends:** at max scroll and at scroll 0 everything on screen is fully
  inked. The bottom band shrinks per element to what it can still be scrolled
  (`absTop - maxScroll` is scroll-invariant, so this stays a pure function of
  scroll); the top band likewise shrinks to the element's `absBottom`.
- **Header** is exempt from scrubbing: inked by the intro and left inked.
- **Smoothing:** displayed `vis` chases `target` with an exponential ease
  (~90ms time constant) so a fling still shows the effect and nothing jitters.
- **Load intro:** start only when fonts are ready, plate images are decoded,
  and WebGL programs compile (cap ~2.5s, then go anyway). Elements on screen
  then ink in top-to-bottom, ~90ms stagger, at ~1.5× today's durations (text
  ~1.4s, blocks ~1.3s, plates ~1.7s). During the intro, an element's ink is
  `min(scroll target, intro clock)`, so scrolling during the intro still
  behaves.
- **Re-ink button / plate click:** replay the intro clock for what's on screen.
- **Blink fix:** drop the 0.45s opacity transition on `.ink-stage img`; JS swaps
  canvas → image in the same frame.

## Rendering lifecycle per element

- `vis` strictly between 0 and 1: holds a WebGL display canvas (plates, blocks)
  or a pooled SVG filter (text); redraw only when `vis` changes.
- `vis` hits 1: release canvas/filter, show the real element (crisp, zero cost).
- `vis` hits 0: release, element hidden.
- Only elements near the viewport (IntersectionObserver, generous margin) get
  rects read per scroll frame; the RAF loop sleeps when every `vis` equals its
  target.

## Goals / non-goals / anti-goals

- Goals: bound to scroll, slower ready-gated intro, no blink.
- Non-goals: changing the shader or filter looks, the admin, the CMS.
- Anti-goals: scroll jank (keep today's 0 long animation frames); a page that
  stays blank (2.5s cap); content left half-inked at rest at the top or bottom
  of the page.

## Calls I made (Joel can override)

Band sizes (20% bottom / 12% top), ~90ms smoothing, ~1.5× intro, 2.5s cap,
header exempt. Reduced-motion and no-WebGL fallbacks keep today's behavior
(show everything / snap).

## Verification

Headless Chrome against a local server: intro completes with everything
on-screen fully inked; an element parked in the bottom band stays partially
inked and stable; at max scroll everything visible is fully inked; no frame at
plate handoff where neither canvas nor image is visible; LoAF profile during a
scripted scroll stays at 0 long frames.

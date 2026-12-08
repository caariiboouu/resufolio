/* ==========================================================================
   ink-math.js — pure scroll → ink math for press.js (no DOM access).
   Loaded as a classic script before press.js; also require()-able in Node
   so the math can be unit-tested (tests/ink-math.test.js).
   ========================================================================== */

(function (root) {
  "use strict";

  // Bottom band runs the bleed-in, top band runs the evaporation, as a
  // fraction of viewport height. The top band is smaller because people read
  // near the top of the screen.
  const BANDS = { bottom: 0.2, top: 0.12 };

  const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

  // Maps how far an element's edge has travelled through a band (0 = just
  // touching the screen edge, 1 = band fully crossed) to ink progress.
  // This sets the feel of the scrub. Must satisfy: shapeBand(0) === 0,
  // shapeBand(1) === 1, stays within [0, 1], never decreases.
  function shapeBand(f) {
    // TODO(Joel): choose the scrub curve. Linear placeholder for now.
    return f;
  }

  // How inked an element should be for where it sits on screen.
  // top/bottom: its viewport rect edges; vh: viewport height;
  // scrollY / maxScroll: current and maximum page scroll.
  // At max scroll and at scroll 0, everything on screen comes out fully inked:
  // the bands shrink per element to the distance it can still travel, using
  // scroll-invariant quantities so the result stays a pure function of scroll.
  function inkTarget(top, bottom, vh, scrollY, maxScroll) {
    const inBand = BANDS.bottom * vh;
    const outBand = BANDS.top * vh;

    const reach = top - (maxScroll - scrollY); // top at max scroll
    const inEnd = Math.max(vh - inBand, Math.min(reach, vh - 1));
    const inVis = clamp01((vh - top) / (vh - inEnd));

    const bottomAtZero = bottom + scrollY; // bottom at scroll 0
    const outStart = Math.min(outBand, Math.max(bottomAtZero, 1));
    const outVis = clamp01(bottom / outStart);

    return inVis <= outVis
      ? { vis: shapeBand(inVis), phase: "in" }
      : { vis: shapeBand(outVis), phase: "out" };
  }

  // Exponential ease of `current` toward `target` over dtMs, frame-rate
  // independent; snaps once within 0.002 so the RAF loop can go idle.
  function smoothToward(current, target, dtMs, tauMs = 90) {
    if (dtMs <= 0) return current;
    const next = current + (target - current) * (1 - Math.exp(-dtMs / tauMs));
    return Math.abs(target - next) < 0.002 ? target : next;
  }

  // Intro progress for an element whose intro started elapsedMs ago.
  function introClock(elapsedMs, durationMs) {
    const t = clamp01(elapsedMs / durationMs);
    return t * t * (3 - 2 * t);
  }

  const api = { BANDS, shapeBand, inkTarget, smoothToward, introClock };
  root.PressInkMath = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

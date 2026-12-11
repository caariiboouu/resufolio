/* ==========================================================================
   ink-math.js — pure scroll → ink math for press.js (no DOM access).
   Loaded as a classic script before press.js; also require()-able in Node
   so the math can be unit-tested (tests/ink-math.test.js).
   ========================================================================== */

(function (root) {
  "use strict";

  // Bottom band runs the bleed-in, top band runs the evaporation, as a
  // fraction of viewport height. Insets begin ink-in slightly above the
  // bottom edge and finish ink-out just before the top edge.
  const BANDS = { bottom: 0.3, bottomInset: 0.05, top: 0.18, topInset: 0.02 };

  const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

  // Maps how far an element's edge has travelled through a band (0 = just
  // touching the screen edge, 1 = band fully crossed) to ink progress.
  // Quintic smootherstep (C² continuous) gives gentle ink entry & settle.
  function shapeBand(f) {
    const t = clamp01(f);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  // How inked an element should be for where it sits on screen.
  // top/bottom: its viewport rect edges; vh: viewport height;
  // scrollY / maxScroll: current and maximum page scroll.
  // At max scroll and at scroll 0, everything on screen comes out fully inked:
  // the bands shrink per element to the distance it can still travel, using
  // scroll-invariant quantities so the result stays a pure function of scroll.
  function inkTarget(top, bottom, vh, scrollY, maxScroll) {
    const inBand = BANDS.bottom * vh;
    const inInset = BANDS.bottomInset * vh;
    const outBand = BANDS.top * vh;
    const outInset = BANDS.topInset * vh;

    const reach = top - (maxScroll - scrollY); // top at max scroll
    const inEnd = Math.max(vh - inBand, Math.min(reach, vh - 1));
    const inStart = Math.max(inEnd + 1, vh - inInset);
    const inVis = clamp01((inStart - top) / (inStart - inEnd));

    const bottomAtZero = bottom + scrollY; // bottom at scroll 0
    const outStart = Math.min(outBand, Math.max(bottomAtZero, 1));
    const outEnd = Math.min(outInset, Math.max(0, outStart - 1));
    const outVis = clamp01((bottom - outEnd) / (outStart - outEnd));

    return inVis <= outVis
      ? { vis: shapeBand(inVis), phase: "in" }
      : { vis: shapeBand(outVis), phase: "out" };
  }

  // Exponential ease of `current` toward `target` over dtMs, frame-rate
  // independent; snaps once within 0.002 so the RAF loop can go idle.
  function smoothToward(current, target, dtMs, tauMs = 172) {
    if (dtMs <= 0) return current;
    const next = current + (target - current) * (1 - Math.exp(-dtMs / tauMs));
    return Math.abs(target - next) < 0.002 ? target : next;
  }

  // Intro progress for an element whose intro started elapsedMs ago.
  // Quintic smootherstep gives weighted, unhurried ink bloom & evaporation.
  function introClock(elapsedMs, durationMs) {
    const t = clamp01(elapsedMs / durationMs);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  // A late frame may only move the intro this far. Wall-clock gaps used to
  // finish the bleed in one step, which reads as a stall and then a snap.
  const INTRO_MAX_STEP_MS = 50;

  function advanceElapsed(elapsed, dtMs) {
    if (dtMs <= 0) return elapsed;
    return elapsed + Math.min(dtMs, INTRO_MAX_STEP_MS);
  }

  // Ink level for a point on an intro timeline. t < 0 is the stagger delay,
  // which holds the starting level (blank for an ink-in, full ink for a
  // staggered lift). outDur evaporates from `from`, hold rests on blank,
  // then dur bleeds in. Past the end, the level is the scroll target.
  function introVis(t, from, outDur, hold, dur, target) {
    if (t < 0) return Math.min(target, from);
    if (t < outDur) return Math.min(target, from * (1 - introClock(t, outDur)));
    if (t < outDur + hold) return 0;
    const inkT = t - outDur - hold;
    if (inkT >= dur) return target;
    return Math.min(target, introClock(inkT, dur));
  }

  // Opacity and blur for the phone ink path. Mobile Safari paints SVG
  // displacement filters late or not at all, so the rich filter reads as a
  // snap to crisp. vis is already eased; opacity tracks it directly so the
  // element is visible the whole way, and blur is gone well before vis hits 1.
  function cssInk(vis) {
    const t = clamp01(vis);
    const inv = 1 - t;
    return { opacity: t, blur: 2.75 * inv * inv };
  }

  function hash2(x, y, salt) {
    let n = Math.imul(x + salt * 131, 374761393) + Math.imul(y + salt * 71, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  // Maps an element seed to an independent 2D coordinate offset in continuous
  // shader space ([-2048, 2048] px) so no two items ever sample the same noise.
  function seedOffset(seed) {
    const s = Math.round(Math.abs(seed || 0) * 1000) + 1;
    const x = (hash2(s, 37, 11) - 0.5) * 4096;
    const y = (hash2(s, 83, 29) - 0.5) * 4096;
    return [x, y];
  }

  const api = {
    BANDS,
    shapeBand,
    inkTarget,
    smoothToward,
    introClock,
    INTRO_MAX_STEP_MS,
    advanceElapsed,
    introVis,
    cssInk,
    seedOffset,
  };
  root.PressInkMath = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

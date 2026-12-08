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

  // A late frame may only move the intro this far. Wall-clock gaps used to
  // finish the bleed in one step, which reads as a stall and then a snap.
  const INTRO_MAX_STEP_MS = 50;

  function advanceElapsed(elapsed, dtMs) {
    if (dtMs <= 0) return elapsed;
    return elapsed + Math.min(dtMs, INTRO_MAX_STEP_MS);
  }

  // Ink level for a point on an intro timeline. t < 0 is the stagger delay.
  // outDur evaporates from `from`, hold rests on blank, then dur bleeds in.
  // Past the end, the level is the scroll target.
  function introVis(t, from, outDur, hold, dur, target) {
    if (t < 0) return 0;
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

  // ---- Mask-frame ink -------------------------------------------------------
  // One tileable noise field is thresholded into K pre-rendered mask frames.
  // Frame k shows ink where the field's rank is above 1 - k/K, so coverage is
  // linear in the ink level by construction (no per-noise calibration).

  // Frame to show for an ink level. 0 and K mean "no mask" (blank / crisp);
  // any partial level keeps a real frame so the ends never pop.
  function maskFrame(vis, K) {
    if (vis <= 0) return 0;
    if (vis >= 1) return K;
    return Math.min(K - 1, Math.max(1, Math.round(vis * K)));
  }

  // Mask alpha for a texel of rank r in [0, 1] at coverage q, with a soft
  // edge `soft` wide in rank space (keeps upscaled frames from aliasing).
  function maskAlpha(r, q, soft) {
    return clamp01((r - (1 - q)) / soft + 0.5);
  }

  // Coverage for each of `layers` independent mask layers so that their
  // intersection covers q: p^layers = q. Ink only shows where every layer
  // agrees, so a blot repeats only at the tiles' common multiple, far off
  // screen, while the total ink stays exactly q.
  function layerCoverage(q, layers) {
    return Math.pow(clamp01(q), 1 / layers);
  }

  function hash2(x, y, salt) {
    let n = Math.imul(x + salt * 131, 374761393) + Math.imul(y + salt * 71, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  // Octaves as [cells per tile, weight]. Few, large cells: blots, not grain.
  // The fine octaves rough up the edges so ink starts as specks and merges.
  const MASK_OCTAVES = [
    [3, 0.42],
    [6, 0.26],
    [12, 0.16],
    [24, 0.1],
    [48, 0.06],
  ];

  const fade5 = (t) => t * t * t * (t * (t * 6 - 15) + 10);

  // Adds one octave of gradient noise whose lattice repeats every `period`
  // cells across the N×N tile, so the finished field wraps without a seam.
  function addGradientOctave(raw, N, period, weight, salt) {
    const gx = new Float32Array(period * period);
    const gy = new Float32Array(period * period);
    for (let j = 0; j < period; j++) {
      for (let i = 0; i < period; i++) {
        const a = hash2(i, j, salt) * 6.283185307;
        gx[j * period + i] = Math.cos(a);
        gy[j * period + i] = Math.sin(a);
      }
    }
    for (let y = 0; y < N; y++) {
      const cy = (y / N) * period;
      const iy = Math.floor(cy);
      const fy = cy - iy;
      const sy = fade5(fy);
      const r0 = (iy % period) * period;
      const r1 = ((iy + 1) % period) * period;
      for (let x = 0; x < N; x++) {
        const cx = (x / N) * period;
        const ix = Math.floor(cx);
        const fx = cx - ix;
        const c0 = ix % period;
        const c1 = (ix + 1) % period;
        const n00 = gx[r0 + c0] * fx + gy[r0 + c0] * fy;
        const n10 = gx[r0 + c1] * (fx - 1) + gy[r0 + c1] * fy;
        const n01 = gx[r1 + c0] * fx + gy[r1 + c0] * (fy - 1);
        const n11 = gx[r1 + c1] * (fx - 1) + gy[r1 + c1] * (fy - 1);
        const sx = fade5(fx);
        const top = n00 + (n10 - n00) * sx;
        const bot = n01 + (n11 - n01) * sx;
        raw[y * N + x] += weight * (top + (bot - top) * sy);
      }
    }
  }

  // N×N tileable field of ranks in [0, 1] (uniformly distributed). Ranks come
  // from a fine histogram rather than a sort: same result to well within the
  // mask's soft edge, at a fraction of the cost on a phone.
  function maskField(N, seed) {
    const raw = new Float32Array(N * N);
    MASK_OCTAVES.forEach(([period, weight], o) => {
      addGradientOctave(raw, N, period, weight, seed * 17 + o * 101);
    });
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] < lo) lo = raw[i];
      if (raw[i] > hi) hi = raw[i];
    }
    const BINS = 4096;
    const span = hi > lo ? hi - lo : 1;
    const bins = new Uint16Array(raw.length);
    const counts = new Uint32Array(BINS);
    for (let i = 0; i < raw.length; i++) {
      const b = Math.min(BINS - 1, Math.floor(((raw[i] - lo) / span) * BINS));
      bins[i] = b;
      counts[b]++;
    }
    const mid = new Float32Array(BINS);
    let below = 0;
    for (let b = 0; b < BINS; b++) {
      mid[b] = (below + counts[b] / 2) / raw.length;
      below += counts[b];
    }
    const ranks = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) ranks[i] = mid[bins[i]];
    return ranks;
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
    maskFrame,
    maskAlpha,
    layerCoverage,
    maskField,
  };
  root.PressInkMath = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

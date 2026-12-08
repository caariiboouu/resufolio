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

  // ---- Mask-frame ink -------------------------------------------------------
  // One tileable noise field is thresholded into K pre-rendered mask frames.
  // Frame k shows ink where the field's rank is above 1 - k/K, so coverage is
  // linear in the ink level by construction (no per-noise calibration).

  // Mask alpha for a texel of rank r in [0, 1] at coverage q, with a soft
  // edge `soft` wide in rank space (keeps upscaled frames from aliasing).
  function maskAlpha(r, q, soft) {
    return clamp01((r - (1 - q)) / soft + 0.5);
  }

  // Frames [a, b] for the two intersected mask layers at ink level vis.
  // Ink shows only where both layers agree, so coverage is (a/K)(b/K) and a
  // blot repeats only at the tiles' common multiple, far off screen. The
  // layers take turns stepping (a leads b by at most one frame): twice as
  // many visible steps as moving both, each half as big, and neither layer
  // ever goes backwards, so ink only spreads.
  function layerFrames(vis, K) {
    if (vis <= 0) return [0, 0];
    if (vis >= 1) return [K, K];
    const s = Math.min(2 * K - 2, Math.max(2, Math.round(2 * K * Math.sqrt(vis))));
    return [Math.ceil(s / 2), Math.floor(s / 2)];
  }

  // Inline mask layout for an element wearing two non-repeating layers from
  // one shared dual-field sprite atlas: cells 0..K-2 hold threshold frames
  // 1..K-1 of Field A, and cells 32..32+K-2 hold frames 1..K-1 of Field B.
  // Each cell's padded interior is scaled to cover the whole element plus
  // crop slack, so blots never tile across wide bars or tall sheets and
  // neighbouring cards crop distinct regions of both fields. Integer cell
  // dimensions keep every frame pixel-locked as `mask-position` steps.
  const ATLAS = {
    cols: 8,
    rows: 8,
    cell: 264,
    pad: 4,
    inner: 256,
    fieldBOffset: 32,
    K: 32,
    soft: 0.038,
  };

  function hash2(x, y, salt) {
    let n = Math.imul(x + salt * 131, 374761393) + Math.imul(y + salt * 71, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  function atlasLayout(width, height, kind, seed, cfg = ATLAS) {
    const w = Math.max(16, width || 320);
    const h = Math.max(16, height || 160);
    const span = Math.max(w, h);
    let sideA, sideB;
    if (kind === "mark") {
      sideA = Math.max(190, span * 1.65 + 56);
      sideB = Math.max(160, span * 1.45 + 44);
    } else if (kind === "block") {
      sideA = Math.max(740, span * 1.24 + 140);
      sideB = Math.max(660, span * 1.16 + 110);
    } else {
      sideA = Math.max(540, span * 1.32 + 100);
      sideB = Math.max(470, span * 1.22 + 84);
    }

    // Isotropic 1:1 integer square cells: blots never stretch horizontally on
    // wide bars or vertically on tall sheets, and stepping frames never jitters.
    const cellA = Math.ceil((sideA * cfg.cell) / cfg.inner);
    const cellB = Math.ceil((sideB * cfg.cell) / cfg.inner);
    const cellWA = cellA;
    const cellHA = cellA;
    const cellWB = cellB;
    const cellHB = cellB;

    const innerWA = (cellWA * cfg.inner) / cfg.cell;
    const innerHA = innerWA;
    const innerWB = (cellWB * cfg.inner) / cfg.cell;
    const innerHB = innerWB;

    const s = Math.round(Math.abs(seed || 0) * 1000) + 1;
    const rand = (salt) => hash2(s, salt * 37 + 11, salt * 19 + 7);

    const baseAx = Math.round((cellWA * cfg.pad) / cfg.cell + rand(1) * Math.max(0, innerWA - w));
    const baseAy = Math.round((cellHA * cfg.pad) / cfg.cell + rand(2) * Math.max(0, innerHA - h));
    const baseBx = Math.round((cellWB * cfg.pad) / cfg.cell + rand(3) * Math.max(0, innerWB - w));
    const baseBy = Math.round((cellHB * cfg.pad) / cfg.cell + rand(4) * Math.max(0, innerHB - h));

    return {
      coverW: w,
      coverH: h,
      innerWA,
      innerHA,
      innerWB,
      innerHB,
      cellWA,
      cellHA,
      cellWB,
      cellHB,
      baseAx,
      baseAy,
      baseBx,
      baseBy,
      size: `${cellWA * cfg.cols}px ${cellHA * cfg.rows}px, ${cellWB * cfg.cols}px ${cellHB * cfg.rows}px`,
    };
  }

  function atlasPosition(layout, a, b, cfg = ATLAS) {
    const idxA = a - 1;
    const colA = idxA % cfg.cols;
    const rowA = (idxA / cfg.cols) | 0;
    const idxB = cfg.fieldBOffset + (b - 1);
    const colB = idxB % cfg.cols;
    const rowB = (idxB / cfg.cols) | 0;
    const xA = -(colA * layout.cellWA + layout.baseAx);
    const yA = -(rowA * layout.cellHA + layout.baseAy);
    const xB = -(colB * layout.cellWB + layout.baseBx);
    const yB = -(rowB * layout.cellHB + layout.baseBy);
    return `${xA}px ${yA}px, ${xB}px ${yB}px`;
  }

  // Domain-warped octaves kept well inside Nyquist so upscaled contours stay
  // smoothly curved rather than stair-stepping on single texels.
  const WARP_OCTAVES = [
    [3, 0.055],
    [6, 0.024],
  ];
  const MASK_OCTAVES = [
    [3, 0.33, true],
    [6, 0.28, true],
    [12, 0.19, true],
    [22, 0.12, false],
    [42, 0.08, false],
  ];

  const fade5 = (t) => t * t * t * (t * (t * 6 - 15) + 10);

  function buildGradients(period, salt) {
    const gx = new Float32Array(period * period);
    const gy = new Float32Array(period * period);
    for (let j = 0; j < period; j++) {
      for (let i = 0; i < period; i++) {
        const a = hash2(i, j, salt) * 6.283185307;
        gx[j * period + i] = Math.cos(a);
        gy[j * period + i] = Math.sin(a);
      }
    }
    return { gx, gy };
  }

  // Fast 1D-precomputed periodic gradient octave (unwarped).
  function addGradientOctave(raw, N, period, weight, salt) {
    const { gx, gy } = buildGradients(period, salt);
    const c0Arr = new Int32Array(N);
    const c1Arr = new Int32Array(N);
    const fxArr = new Float32Array(N);
    const sxArr = new Float32Array(N);
    for (let x = 0; x < N; x++) {
      const cx = (x / N) * period;
      const ix = Math.floor(cx);
      const fx = cx - ix;
      c0Arr[x] = ix % period;
      c1Arr[x] = (ix + 1) % period;
      fxArr[x] = fx;
      sxArr[x] = fade5(fx);
    }
    for (let y = 0; y < N; y++) {
      const cy = (y / N) * period;
      const iy = Math.floor(cy);
      const fy = cy - iy;
      const fm1 = fy - 1;
      const sy = fade5(fy);
      const r0 = (iy % period) * period;
      const r1 = ((iy + 1) % period) * period;
      const rowOff = y * N;
      for (let x = 0; x < N; x++) {
        const c0 = c0Arr[x];
        const c1 = c1Arr[x];
        const fx = fxArr[x];
        const fxm1 = fx - 1;
        const n00 = gx[r0 + c0] * fx + gy[r0 + c0] * fy;
        const n10 = gx[r0 + c1] * fxm1 + gy[r0 + c1] * fy;
        const n01 = gx[r1 + c0] * fx + gy[r1 + c0] * fm1;
        const n11 = gx[r1 + c1] * fxm1 + gy[r1 + c1] * fm1;
        const sx = sxArr[x];
        const top = n00 + (n10 - n00) * sx;
        const bot = n01 + (n11 - n01) * sx;
        raw[rowOff + x] += weight * (top + (bot - top) * sy);
      }
    }
  }

  // Periodic gradient octave sampled through seamless domain warp (wx, wy).
  function addWarpedOctave(raw, wx, wy, N, period, weight, salt) {
    const { gx, gy } = buildGradients(period, salt);
    const invN = 1 / N;
    for (let y = 0; y < N; y++) {
      const baseV = y * invN;
      const rowOff = y * N;
      for (let x = 0; x < N; x++) {
        const idx = rowOff + x;
        let u = x * invN + wx[idx];
        let v = baseV + wy[idx];
        u -= Math.floor(u);
        v -= Math.floor(v);
        const cx = u * period;
        const cy = v * period;
        const ix = cx | 0;
        const iy = cy | 0;
        const fx = cx - ix;
        const fy = cy - iy;
        const c0 = ix % period;
        const c1 = c0 + 1 === period ? 0 : c0 + 1;
        const r0 = (iy % period) * period;
        const r1 = (iy + 1 === period ? 0 : (iy + 1) % period) * period;
        const n00 = gx[r0 + c0] * fx + gy[r0 + c0] * fy;
        const n10 = gx[r0 + c1] * (fx - 1) + gy[r0 + c1] * fy;
        const n01 = gx[r1 + c0] * fx + gy[r1 + c0] * (fy - 1);
        const n11 = gx[r1 + c1] * (fx - 1) + gy[r1 + c1] * (fy - 1);
        const sx = fade5(fx);
        const sy = fade5(fy);
        const top = n00 + (n10 - n00) * sx;
        const bot = n01 + (n11 - n01) * sx;
        raw[idx] += weight * (top + (bot - top) * sy);
      }
    }
  }

  // N×N tileable field of ranks in [0, 1] (uniformly distributed). Ranks come
  // from a fine histogram rather than a sort: same result to well within the
  // mask's soft edge, at a fraction of the cost on a phone.
  function maskField(N, seed) {
    const wx = new Float32Array(N * N);
    const wy = new Float32Array(N * N);
    WARP_OCTAVES.forEach(([period, weight], o) => {
      addGradientOctave(wx, N, period, weight, seed * 31 + o * 59 + 3);
      addGradientOctave(wy, N, period, weight, seed * 37 + o * 83 + 17);
    });
    const raw = new Float32Array(N * N);
    MASK_OCTAVES.forEach(([period, weight, warped], o) => {
      if (period * 3 > N) return;
      const salt = seed * 17 + o * 101;
      if (warped) addWarpedOctave(raw, wx, wy, N, period, weight, salt);
      else addGradientOctave(raw, N, period, weight, salt);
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
    maskAlpha,
    layerFrames,
    ATLAS,
    atlasLayout,
    atlasPosition,
    maskField,
  };
  root.PressInkMath = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

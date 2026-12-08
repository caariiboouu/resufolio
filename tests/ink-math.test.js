// Unit tests for site/ink-math.js — run with: node --test tests/ink-math.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../site/ink-math.js");

const VH = 900;
const MAX = 5000;
const Y = 1000;
const S = (f) => M.shapeBand(f);
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ≈${expected}, got ${actual}`);

test("bands are 20% bottom and 12% top", () => {
  assert.deepEqual(M.BANDS, { bottom: 0.2, top: 0.12 });
});

test("mid-screen element is fully inked", () => {
  assert.equal(M.inkTarget(300, 500, VH, Y, MAX).vis, 1);
});

test("top edge at viewport bottom is uninked", () => {
  assert.deepEqual(M.inkTarget(900, 1100, VH, Y, MAX), { vis: 0, phase: "in" });
});

test("halfway through bottom band", () => {
  const r = M.inkTarget(810, 1010, VH, Y, MAX);
  near(r.vis, S(0.5));
  assert.equal(r.phase, "in");
});

test("bottom edge at viewport top is evaporated", () => {
  assert.deepEqual(M.inkTarget(-300, 0, VH, Y, MAX), { vis: 0, phase: "out" });
});

test("halfway through top band", () => {
  const r = M.inkTarget(-200, 54, VH, Y, MAX);
  near(r.vis, S(0.5));
  assert.equal(r.phase, "out");
});

test("max scroll inks elements stuck in the bottom band", () => {
  assert.equal(M.inkTarget(850, 880, VH, 4000, 4000).vis, 1);
});

test("bottom band compression is scroll-invariant", () => {
  // Same element as above (top 850 at max scroll 4000), seen earlier in the scroll.
  assert.equal(M.inkTarget(900, 930, VH, 3950, 4000).vis, 0);
  near(M.inkTarget(875, 905, VH, 3975, 4000).vis, S(0.5));
});

test("scroll 0 inks elements inside the top band", () => {
  assert.equal(M.inkTarget(10, 60, VH, 0, MAX).vis, 1);
  const r = M.inkTarget(-20, 30, VH, 30, MAX);
  near(r.vis, S(0.5));
  assert.equal(r.phase, "out");
});

test("tall element spanning the viewport is fully inked", () => {
  assert.equal(M.inkTarget(-2000, 3000, VH, Y, MAX).vis, 1);
});

test("maxScroll 0 inks everything on screen", () => {
  assert.equal(M.inkTarget(880, 899, VH, 0, 0).vis, 1);
  assert.equal(M.inkTarget(0, 40, VH, 0, 0).vis, 1);
});

test("smoothToward eases exponentially and snaps near the target", () => {
  assert.equal(M.smoothToward(0.3, 1, 0), 0.3);
  near(M.smoothToward(0, 1, 90, 90), 1 - Math.exp(-1));
  assert.equal(M.smoothToward(0.999, 1, 16), 1);
  assert.equal(M.smoothToward(0, 1, 5000), 1);
  assert.equal(M.smoothToward(1, 0, 5000), 0);
});

test("introClock is a clamped symmetric ease-in-out", () => {
  assert.equal(M.introClock(0, 1000), 0);
  assert.equal(M.introClock(-50, 1000), 0);
  assert.equal(M.introClock(1000, 1000), 1);
  assert.equal(M.introClock(5000, 1000), 1);
  near(M.introClock(500, 1000), 0.5);
  let prev = -Infinity;
  for (let t = 0; t <= 1000; t += 10) {
    const v = M.introClock(t, 1000);
    assert.ok(v >= prev, `introClock not monotonic at ${t}`);
    prev = v;
  }
});

test("introVis plays evaporate, hold, then bleed, and ends on the target", () => {
  assert.equal(M.introVis(-20, 0, 0, 0, 1400, 1), 0);
  near(M.introVis(700, 0, 0, 0, 1400, 1), 0.5);
  assert.equal(M.introVis(1400, 0, 0, 0, 1400, 1), 1);
  assert.equal(M.introVis(4000, 0, 0, 0, 1400, 1), 1);
  near(M.introVis(450, 1, 900, 150, 1400, 1), 0.5);
  assert.equal(M.introVis(900, 1, 900, 150, 1400, 1), 0);
  assert.equal(M.introVis(1000, 1, 900, 150, 1400, 1), 0);
  assert.equal(M.introVis(900 + 150 + 1400, 1, 900, 150, 1400, 1), 1);
});

// ---- Mask-frame ink (blocks, logo, and everything on phones) ----

test("introVis holds the starting level until its delay passes", () => {
  // A staggered lift waits at full ink, not blank paper.
  assert.equal(M.introVis(-10, 0.8, 500, 0, 0, 1), 0.8);
  assert.equal(M.introVis(-10, 1, 500, 0, 0, 0.6), 0.6, "never above the scroll target");
  // An ink-in from blank still waits blank.
  assert.equal(M.introVis(-10, 0, 0, 0, 1400, 1), 0);
});

test("maskAlpha coverage tracks the ink level across the whole range", () => {
  const ranks = Array.from({ length: 2000 }, (_, i) => (i + 0.5) / 2000);
  for (const q of [0.04, 0.25, 0.5, 0.75, 0.96]) {
    const cover = ranks.reduce((s, r) => s + M.maskAlpha(r, q, 0.06), 0) / ranks.length;
    near(cover, q, 0.01);
  }
  assert.equal(M.maskAlpha(0.2, 0.5, 0.06), 0, "low ranks stay paper at half ink");
  assert.equal(M.maskAlpha(0.8, 0.5, 0.06), 1, "high ranks are solid at half ink");
  assert.ok(M.maskAlpha(0.5, 0.5, 0.06) > 0 && M.maskAlpha(0.5, 0.5, 0.06) < 1, "soft edge");
});

test("layerFrames tracks the ink level by stepping one layer at a time", () => {
  const K = 32;
  assert.deepEqual(M.layerFrames(0, K), [0, 0]);
  assert.deepEqual(M.layerFrames(1, K), [K, K]);
  let prev = [0, 0];
  const seen = new Set();
  for (let i = 1; i < 2000; i++) {
    const v = i / 2000;
    const [a, b] = M.layerFrames(v, K);
    assert.ok(a >= 1 && a <= K - 1 && b >= 1 && b <= K - 1, `frames in range at ${v}`);
    assert.ok(a >= prev[0] && b >= prev[1], `a layer went backwards at ${v}: ink may only spread`);
    assert.ok(a - b === 0 || a - b === 1, "the layers stay within one step of each other");
    if (v >= 0.05 && v <= 0.95) {
      assert.ok(Math.abs((a * b) / (K * K) - v) <= 1.2 / K, `coverage ${(a * b) / (K * K)} vs ${v}`);
    }
    prev = [a, b];
    seen.add(`${a},${b}`);
  }
  assert.ok(seen.size >= 2 * K - 4, `only ${seen.size} distinct steps`);
});

test("atlasLayout covers elements without repeating and locks frames to integer cells", () => {
  const cfg = M.ATLAS;
  for (const [w, h, kind] of [
    [72, 72, "mark"],
    [350, 120, "text"],
    [490, 240, "block"],
    [1600, 96, "block"],
    [2560, 96, "block"],
    [1004, 2200, "block"],
  ]) {
    const L = M.atlasLayout(w, h, kind, 7.1);
    assert.ok(L.innerWA > w + 40 && L.innerHA > h + 40, `Field A too small for ${w}x${h}`);
    assert.ok(L.innerWB > w + 30 && L.innerHB > h + 30, `Field B too small for ${w}x${h}`);
    assert.equal(L.cellWA, Math.trunc(L.cellWA), "integer cellWA prevents frame jitter");
    assert.equal(L.cellHA, Math.trunc(L.cellHA), "integer cellHA prevents frame jitter");
    const sizes = L.size.split(", ");
    assert.equal(sizes.length, 2, "only 2 mask layers");
    assert.equal(sizes[0], `${L.cellWA * cfg.cols}px ${L.cellHA * cfg.rows}px`);
    assert.equal(sizes[1], `${L.cellWB * cfg.cols}px ${L.cellHB * cfg.rows}px`);

    // Element [0, w] x [0, h] stays inside padded interior [pad - 1, cell - pad + 1] texels.
    const padTexAx = (L.baseAx / L.cellWA) * cfg.cell;
    const endTexAx = ((L.baseAx + w) / L.cellWA) * cfg.cell;
    assert.ok(padTexAx >= cfg.pad - 0.6 && endTexAx <= cfg.cell - cfg.pad + 0.6);

    // Stepping frames shifts strictly by whole cell multiples (zero subpixel drift).
    const p1 = M.atlasPosition(L, 1, 1).split(", ")[0].split(" ").map((s) => parseInt(s, 10));
    const p2 = M.atlasPosition(L, 2, 1).split(", ")[0].split(" ").map((s) => parseInt(s, 10));
    const p9 = M.atlasPosition(L, 9, 1).split(", ")[0].split(" ").map((s) => parseInt(s, 10));
    assert.equal(p1[0] - p2[0], L.cellWA);
    assert.equal(p1[1] - p2[1], 0);
    assert.equal(p1[0] - p9[0], 0);
    assert.equal(p1[1] - p9[1], L.cellHA);
  }

  // Distinct seeds crop distinct regions on both sheets so sibling cards differ.
  const cards = [0, 1, 2, 3].map((i) => M.atlasLayout(490, 240, "block", i * 9.1 + 7.1));
  const keysA = new Set(cards.map((c) => `${c.baseAx},${c.baseAy}`));
  const keysB = new Set(cards.map((c) => `${c.baseBx},${c.baseBy}`));
  assert.equal(keysA.size, 4);
  assert.equal(keysB.size, 4);
});

test("maskField is a uniform, deterministic rank field", () => {
  const N = 64;
  const a = M.maskField(N, 7);
  assert.equal(a.length, N * N);
  assert.deepEqual(Array.from(a), Array.from(M.maskField(N, 7)), "same seed, same field");
  assert.notDeepEqual(Array.from(a), Array.from(M.maskField(N, 8)), "seed changes the field");
  const deciles = new Array(10).fill(0);
  for (const r of a) {
    assert.ok(r >= 0 && r <= 1);
    deciles[Math.min(9, Math.floor(r * 10))]++;
  }
  for (const d of deciles) near(d / a.length, 0.1, 0.01);
});

test("maskField tiles without a seam and has large features", () => {
  const N = 96;
  const f = M.maskField(N, 3);
  const at = (x, y) => f[((y + N) % N) * N + ((x + N) % N)];
  // Mean step between neighbours: across the wrap vs everywhere inside.
  let seam = 0;
  let cut = 0;
  let inner = 0;
  for (let y = 0; y < N; y++) {
    seam += Math.abs(at(N - 1, y) - at(0, y)) + Math.abs(at(y, N - 1) - at(y, 0));
    cut += Math.abs(at(N - 1, y) - at(N / 3, y)) + Math.abs(at(y, N - 1) - at(y, N / 3));
    for (let x = 0; x < N - 1; x++) {
      inner += Math.abs(at(x, y) - at(x + 1, y)) + Math.abs(at(y, x) - at(y, x + 1));
    }
  }
  const step = inner / (2 * N * (N - 1));
  const seamStep = seam / (2 * N);
  assert.ok(cut / (2 * N) > step * 3, "control: a real cut must stand out");
  assert.ok(seamStep < step * 1.6, `wrap step ${seamStep.toFixed(3)} vs inner ${step.toFixed(3)}`);
  // Large features: texels 1/32 of a tile apart are still strongly related.
  // Uncorrelated (white-noise) ranks would average |Δ| ≈ 0.33.
  let d1 = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d1 += Math.abs(at(x, y) - at(x + 3, y));
  assert.ok(d1 / (N * N) < 0.16, `field too fine: mean |Δ3| ${(d1 / (N * N)).toFixed(3)}`);
});

test("cssInk stays visible through the bleed and is already sharp near the end", () => {
  assert.equal(M.cssInk(0).opacity, 0);
  assert.ok(M.cssInk(0).blur > 2);
  assert.equal(M.cssInk(1).opacity, 1);
  assert.equal(M.cssInk(1).blur, 0);
  const mid = M.cssInk(0.5);
  assert.equal(mid.opacity, 0.5);
  assert.ok(mid.blur > 0.4 && mid.blur < 1);
  assert.ok(M.cssInk(0.85).blur < 0.1);
});

test("a stalled frame cannot skip the rest of an intro", () => {
  assert.equal(M.advanceElapsed(200, 0), 200);
  assert.equal(M.advanceElapsed(200, 16), 216);
  const stepped = M.advanceElapsed(200, 800);
  assert.equal(stepped, 200 + M.INTRO_MAX_STEP_MS);
  const before = M.introVis(200, 0, 0, 0, 1400, 1);
  const after = M.introVis(stepped, 0, 0, 0, 1400, 1);
  assert.ok(after > before && after < 0.25, `vis jumped to ${after}`);
});

test("shapeBand contract: 0→0, 1→1, bounded, non-decreasing", () => {
  assert.equal(S(0), 0);
  assert.equal(S(1), 1);
  let prev = -Infinity;
  for (let i = 0; i <= 100; i++) {
    const v = S(i / 100);
    assert.ok(v >= 0 && v <= 1, `shapeBand(${i / 100}) = ${v} out of [0,1]`);
    assert.ok(v >= prev, `shapeBand not monotonic at ${i / 100}`);
    prev = v;
  }
});

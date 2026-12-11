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

test("bands are 30% bottom (5% inset) and 18% top (2% inset)", () => {
  assert.deepEqual(M.BANDS, { bottom: 0.3, bottomInset: 0.05, top: 0.18, topInset: 0.02 });
});

test("mid-screen element is fully inked", () => {
  assert.equal(M.inkTarget(300, 500, VH, Y, MAX).vis, 1);
});

test("top edge inside bottom inset is uninked", () => {
  assert.deepEqual(M.inkTarget(900, 1100, VH, Y, MAX), { vis: 0, phase: "in" });
  assert.deepEqual(M.inkTarget(855, 1055, VH, Y, MAX), { vis: 0, phase: "in" });
});

test("halfway through bottom band", () => {
  const r = M.inkTarget(742.5, 942.5, VH, Y, MAX);
  near(r.vis, S(0.5));
  assert.equal(r.phase, "in");
});

test("bottom edge inside top inset is evaporated", () => {
  assert.deepEqual(M.inkTarget(-300, 0, VH, Y, MAX), { vis: 0, phase: "out" });
  assert.deepEqual(M.inkTarget(-280, 18, VH, Y, MAX), { vis: 0, phase: "out" });
});

test("halfway through top band", () => {
  const r = M.inkTarget(-200, 90, VH, Y, MAX);
  near(r.vis, S(0.5));
  assert.equal(r.phase, "out");
});

test("max scroll inks elements stuck in the bottom band", () => {
  assert.equal(M.inkTarget(850, 880, VH, 4000, 4000).vis, 1);
});

test("bottom band compression is scroll-invariant", () => {
  // Same element as above (top 850 at max scroll 4000), seen earlier in the scroll.
  assert.equal(M.inkTarget(855, 885, VH, 3995, 4000).vis, 0);
  near(M.inkTarget(852.5, 882.5, VH, 3997.5, 4000).vis, S(0.5));
});

test("scroll 0 inks elements inside the top band", () => {
  assert.equal(M.inkTarget(10, 60, VH, 0, MAX).vis, 1);
  const r = M.inkTarget(-11, 39, VH, 21, MAX);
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

test("introVis holds the starting level until its delay passes", () => {
  // A staggered lift waits at full ink, not blank paper.
  assert.equal(M.introVis(-10, 0.8, 500, 0, 0, 1), 0.8);
  assert.equal(M.introVis(-10, 1, 500, 0, 0, 0.6), 0.6, "never above the scroll target");
  // An ink-in from blank still waits blank.
  assert.equal(M.introVis(-10, 0, 0, 0, 1400, 1), 0);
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

test("seedOffset maps distinct seeds to well-separated 2D shader coordinates", () => {
  const seen = new Set();
  for (let i = 0; i < 16; i++) {
    const [x, y] = M.seedOffset(i * 9.1 + 7.1);
    assert.ok(x >= -2048 && x <= 2048 && y >= -2048 && y <= 2048);
    assert.deepEqual(M.seedOffset(i * 9.1 + 7.1), [x, y]);
    seen.add(`${Math.round(x)},${Math.round(y)}`);
  }
  assert.equal(seen.size, 16);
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

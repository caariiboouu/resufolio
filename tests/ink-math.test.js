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

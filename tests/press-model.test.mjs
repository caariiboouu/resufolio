// Unit tests for XIV Press Model (mirrors OilCheckKit/Press §11 invariants)
// Run with: deno test --no-config -A tests/press-model.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAPER_STOCKS,
  buildPressRun,
  evalInkState,
  fnv1a64,
  pressHash2,
  sheetSeed24,
  sortForGlyph,
  worstCaseKeyContrast,
} from "../site/press-lab/press-model.js";

test("PCG2D pressHash2 matches PressFields.h Metal test vector", () => {
  // PressFields.h: pressHash2(uint2(1, 2)) == uint2(0x02bb3f0c, 0x0cc273a5)
  const [hx, hy] = pressHash2(1, 2);
  assert.equal(hx, 0x02bb3f0c);
  assert.equal(hy, 0x0cc273a5);
});

test("FNV-1a 64-bit known vectors and determinism", () => {
  assert.equal(fnv1a64(""), 0xcbf29ce484222325n);
  assert.equal(fnv1a64("a"), 0xaf63dc4c8601ec8cn);
  assert.equal(fnv1a64("foobar"), 0x85944171f73967e8n);
  const s1 = sheetSeed24("sheet/broadsheet/bookRag/001");
  const s2 = sheetSeed24("sheet/broadsheet/bookRag/001");
  const s3 = sheetSeed24("sheet/broadsheet/bookRag/002");
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
  assert.ok(s1 >= 1 && s1 <= 0xffffff);
});

test("SortGenerator statistical invariants over 10,000 samples (XIV §11)", () => {
  const N = 10000;
  let lowSorts = 0;
  let nicks = 0;
  let sumBase = 0;
  let sumBaseSq = 0;
  let sumTwist = 0;
  let sumTwistSq = 0;

  for (let i = 0; i < N; i++) {
    const s = sortForGlyph("test-seed", i, { sortScale: 1.0, increaseContrast: false });
    assert.ok(s.opacity <= 1.0, `impression must never exceed 1.0, got ${s.opacity}`);
    assert.ok(s.opacity >= 0.72, `impression below floor: ${s.opacity}`);
    if (s.isLowSort) lowSorts++;
    if (s.nick) nicks++;
    sumBase += s.baselineUm;
    sumBaseSq += s.baselineUm * s.baselineUm;
    sumTwist += s.twistDeg;
    sumTwistSq += s.twistDeg * s.twistDeg;
  }

  const lowRate = lowSorts / N;
  const nickRate = nicks / N;
  const baseMean = sumBase / N;
  const baseStd = Math.sqrt(sumBaseSq / N - baseMean * baseMean);
  const twistMean = sumTwist / N;
  const twistStd = Math.sqrt(sumTwistSq / N - twistMean * twistMean);

  // Target: ~3% low sorts, ~1.5% nicks, baseline σ ≈ 10 µm, twist σ ≈ 0.15°
  assert.ok(lowRate > 0.022 && lowRate < 0.038, `low sort rate ${lowRate}`);
  assert.ok(nickRate > 0.010 && nickRate < 0.022, `nick rate ${nickRate}`);
  assert.ok(baseStd > 8.0 && baseStd < 12.5, `baseline std ${baseStd}`);
  assert.ok(twistStd > 0.12 && twistStd < 0.19, `twist std ${twistStd}`);
});

test("Increase Contrast mode disables low sorts and nicks", () => {
  for (let i = 0; i < 500; i++) {
    const s = sortForGlyph("clean-seed", i, { sortScale: 1.0, increaseContrast: true });
    assert.equal(s.opacity, 1.0);
    assert.equal(s.isLowSort, false);
    assert.equal(s.nick, null);
  }
});

test("PressRun determinism, registration ranges, and ~8% sheet patch rate", () => {
  const a = buildPressRun("sheet/test/001", "card");
  const b = buildPressRun("sheet/test/001", "card");
  assert.deepEqual(a, b);
  assert.deepEqual(a.registrationsUm[0], [0, 0]);

  // Card registration is 55..235 µm, page registration is 8..42 µm
  for (let p = 1; p < 4; p++) {
    const cardMag = Math.hypot(a.registrationsUm[p][0], a.registrationsUm[p][1]);
    assert.ok(cardMag >= 54 && cardMag <= 236, `card reg ${cardMag}`);
  }
  const pg = buildPressRun("sheet/test/001", "page");
  for (let p = 1; p < 4; p++) {
    const pgMag = Math.hypot(pg.registrationsUm[p][0], pg.registrationsUm[p][1]);
    assert.ok(pgMag >= 7 && pgMag <= 43, `page reg ${pgMag}`);
  }

  let patches = 0;
  for (let i = 0; i < 1000; i++) {
    if (buildPressRun(`sheet/sample/${i}`, "page").hasPatch) patches++;
  }
  const rate = patches / 1000;
  assert.ok(rate > 0.05 && rate < 0.12, `patch rate ${rate}`);
});

test("Worst-case WCAG contrast clears 4.5:1 on every stock preset (XIV §11)", () => {
  for (const id of Object.keys(PAPER_STOCKS)) {
    const normal = worstCaseKeyContrast(id, { increaseContrast: false });
    const clean = worstCaseKeyContrast(id, { increaseContrast: true });
    assert.ok(normal >= 4.5, `${id} normal worst-case contrast ${normal.toFixed(2)} < 4.5`);
    assert.ok(clean >= normal, `${id} clean proof contrast should be >= normal`);
  }
});

test("Shared ink-state field evalInkState is deterministic and spans both heavy and starved zones", () => {
  const seed = sheetSeed24("site/cuthriell/book-rag");
  assert.equal(evalInkState(120, 340, seed), evalInkState(120, 340, seed));
  let heavy = 0;
  let starved = 0;
  const total = 1000;
  for (let i = 0; i < total; i++) {
    const v = evalInkState((i * 197) % 6000, Math.floor(i / 20) * 140, seed);
    assert.ok(v >= -1 && v <= 1);
    if (v > 0.25) heavy++;
    if (v < -0.25) starved++;
  }
  assert.ok(heavy / total > 0.10 && heavy / total < 0.35, `heavy ratio ${heavy / total}`);
  assert.ok(starved / total > 0.10 && starved / total < 0.35, `starved ratio ${starved / total}`);
});

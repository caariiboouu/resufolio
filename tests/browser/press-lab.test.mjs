// Browser integration tests for /press-lab/ Three.js WebGL2 engine
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser } from "./cdp.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => {
  browser = await launchBrowser({ width: 1360, height: 880 });
});
after(async () => {
  await browser?.close();
});

async function openLab() {
  const page = await browser.open("/press-lab/");
  await page.waitFor("window.__pressLab && __pressLab.getState().frames > 0", 12000);
  await sleep(150);
  return page;
}

test("Press Lab boots WebGL2 GLSL3 Three.js engine with zero exceptions", async () => {
  const page = await openLab();
  const state = await page.eval("__pressLab.getState()");
  assert.equal(state.webgl2, true, "Three.js should run on WebGL2");
  assert.ok(state.frames >= 1, "should have rendered at least one frame");
  assert.ok(state.sortStats.glyphs > 100, `broadsheet should draw sorted glyphs, got ${state.sortStats.glyphs}`);
  assert.ok(state.pixelUm > 10 && state.pixelUm < 1000, `pixelUm ${state.pixelUm}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("Printed sheet differs measurably from Clean Digital Proof", async () => {
  const page = await openLab();
  await page.eval("__pressLab.setUniformsOnly({ flat2D: true, cleanProof: false, fiberScale: 1.5, inkBias: -0.25 })");
  await sleep(60);
  const printed = await page.send("Page.captureScreenshot", { format: "png" });
  await page.eval("__pressLab.setUniformsOnly({ flat2D: true, cleanProof: true })");
  await sleep(60);
  const clean = await page.send("Page.captureScreenshot", { format: "png" });
  assert.notEqual(
    printed.data,
    clean.data,
    "printed sheet must differ visually from clean digital proof"
  );
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("All 3 paper stocks and 5 specimens render cleanly without errors", async () => {
  const page = await openLab();
  for (const stockId of ["bookRag", "playingCard", "blackCard"]) {
    const res = await page.eval(`__pressLab.setParams(${JSON.stringify({ stockId, specimenId: "broadsheet" })})`);
    assert.ok(res.run && res.run.seed > 0);
  }
  for (const specimenId of ["broadsheet", "typeLadder", "calibration", "woodcut", "paperOnly"]) {
    const res = await page.eval(`__pressLab.setParams(${JSON.stringify({ stockId: "bookRag", specimenId })})`);
    assert.ok(res.run && res.run.seed > 0);
  }
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("Pull Sheet steps deterministic seed, Loupe and Split Wipe toggle cleanly", async () => {
  const page = await openLab();
  const seed1 = await page.eval("__pressLab.getState().run.seed");
  await page.eval("document.getElementById('btn-pull').click()");
  await sleep(120);
  const seed2 = await page.eval("__pressLab.getState().run.seed");
  assert.notEqual(seed1, seed2, "Pull Sheet should advance deterministic seed");

  await page.eval("document.getElementById('btn-split').click()");
  await sleep(80);
  assert.equal(await page.eval("__pressLab.getState().params.splitMode"), true);

  await page.eval("document.getElementById('btn-loupe').click()");
  await sleep(80);
  assert.equal(await page.eval("__pressLab.getState().params.loupeEnabled"), true);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

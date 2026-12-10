// Browser integration tests for site-wide Three.js XIV paper & print defects
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser } from "./cdp.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => {
  browser = await launchBrowser({ width: 1280, height: 900 });
});
after(async () => {
  await browser?.close();
});

async function openWithXiv(path) {
  const page = await browser.open(path);
  await page.waitFor("window.__xivSurface && __xivSurface.getState().ready", 10000);
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await sleep(120);
  return page;
}

test("Homepage mounts Three.js WebGL2 procedural paper and dark print-defect overlay", async () => {
  const page = await openWithXiv("/");
  const state = await page.eval("__xivSurface.getState()");
  assert.equal(state.ready, true);
  assert.equal(state.webgl2, true);
  assert.ok(state.seed > 0);
  assert.ok(state.darkCount >= 4, `expected dark blocks on home, got ${state.darkCount}`);
  assert.ok(state.exclCount >= 1, `expected avatar exclusion on home, got ${state.exclCount}`);
  assert.ok(state.renderCount >= 1);

  const layers = await page.eval(`(() => {
    const d = document.querySelector("canvas.xiv-defect-gl");
    const sheet = document.querySelector(".press-sheet");
    return {
      paperBaked: document.documentElement.classList.contains("xiv-paper-baked"),
      sheetHasPaperUrl: Boolean(sheet && sheet.style.getPropertyValue("--xiv-paper-url")),
      defectBlend: d ? getComputedStyle(d).mixBlendMode : "",
      defectZ: d ? getComputedStyle(d).zIndex : "",
    };
  })()`);
  assert.equal(layers.paperBaked, true);
  assert.equal(layers.sheetHasPaperUrl, true);
  assert.equal(layers.defectBlend, "lighten");
  assert.equal(layers.defectZ, "25");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("Projects and Resume pages mount XIV surface with media exclusions and distinct seeds", async () => {
  const pHome = await openWithXiv("/");
  const homeSeed = await pHome.eval("__xivSurface.getState().seed");
  await pHome.close();

  const pProj = await openWithXiv("/projects/");
  const projState = await pProj.eval("__xivSurface.getState()");
  assert.equal(projState.ready, true);
  assert.notEqual(projState.seed, homeSeed, "projects page should have its own press-run seed");
  assert.ok(projState.exclCount >= 3, `expected videos/stills excluded on projects, got ${projState.exclCount}`);
  assert.deepEqual(pProj.exceptions, []);
  await pProj.close();

  const pRes = await openWithXiv("/resume/");
  const resState = await pRes.eval("__xivSurface.getState()");
  assert.equal(resState.ready, true);
  assert.notEqual(resState.seed, homeSeed);
  assert.deepEqual(pRes.exceptions, []);
  await pRes.close();
});

test("Scrolling steps XIV surface buffer cleanly without errors", async () => {
  const page = await openWithXiv("/");
  await page.scrollTo(1800);
  await sleep(220);
  const state = await page.eval("__xivSurface.getState()");
  assert.ok(state.stageTop > 0, `expected stageTop to advance on scroll, got ${state.stageTop}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

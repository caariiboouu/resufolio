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
  await page.waitFor("window.__xivSurface && __xivSurface.getState().paperBaked", 10000);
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

test("Projects and Resume pages preserve the same paper sheet across navigation without re-baking", async () => {
  const page = await openWithXiv("/");
  const before = await page.eval(`({
    seed: __xivSurface.getState().seed,
    bakeCount: __xivSurface.getState().bakeCount,
    paperUrl: document.querySelector(".press-sheet").style.getPropertyValue("--xiv-paper-url"),
  })`);
  assert.equal(before.bakeCount, 1);
  assert.ok(before.paperUrl.length > 0);

  // Navigate via HTMX nav link to /projects/ and verify zero re-bake & identical paper URL
  await page.eval(`document.querySelector('header nav a[href="/projects/"]').click()`);
  await page.waitFor(`location.pathname.startsWith("/projects")`, 8000);
  await sleep(300);
  const after = await page.eval(`({
    seed: __xivSurface.getState().seed,
    bakeCount: __xivSurface.getState().bakeCount,
    exclCount: __xivSurface.getState().exclCount,
    paperUrl: document.querySelector(".press-sheet").style.getPropertyValue("--xiv-paper-url"),
  })`);
  assert.equal(after.seed, before.seed, "same paper seed across HTMX navigation");
  assert.equal(after.bakeCount, 1, "paper atlas must not re-bake on navigation");
  assert.equal(after.paperUrl, before.paperUrl, "paper blob URL must stay identical (zero blink)");
  assert.ok(after.exclCount >= 3, `expected videos/stills excluded on projects, got ${after.exclCount}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();

  const pRes = await openWithXiv("/resume/");
  const resState = await pRes.eval("__xivSurface.getState()");
  assert.equal(resState.ready, true);
  assert.equal(resState.seed, before.seed, "resume page shares same consistent paper seed");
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

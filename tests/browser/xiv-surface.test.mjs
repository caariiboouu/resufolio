// Browser integration tests for site-wide one-shot Three.js XIV paper & pure-CSS print defects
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

test("Homepage bakes XIV tiles once, disposes Three.js WebGL2, and mounts pure-CSS defect layer", async () => {
  const page = await openWithXiv("/");
  const state = await page.eval("__xivSurface.getState()");
  assert.equal(state.ready, true);
  assert.equal(state.paperBaked, true);
  assert.equal(state.webgl2, true);
  assert.equal(state.liveContexts, 0, "Three.js WebGL2 context must be disposed after one-shot bake");
  assert.equal(state.bakeCount, 1);
  assert.ok(state.seed > 0);
  assert.ok(state.inkZones && state.inkZones.total > 20, `expected tagged ink runs, got ${JSON.stringify(state.inkZones)}`);
  assert.ok(state.inkZones.heavy > 0, `expected heavy-ink text sections, got ${JSON.stringify(state.inkZones)}`);
  assert.ok(state.inkZones.light > 0, `expected light-ink text sections, got ${JSON.stringify(state.inkZones)}`);
  assert.ok(state.inkZones.elements >= 8, `expected non-text dark elements classified, got ${JSON.stringify(state.inkZones)}`);

  const heroText = await page.eval(`document.querySelector(".hero h1").textContent.replace(/\\s+/g, " ").trim()`);
  assert.ok(heroText.includes("feels right in"), `expected whitespace preserved around inline <em>, got: ${heroText}`);

  const layers = await page.eval(`(() => {
    const root = document.documentElement;
    const d = document.querySelector("main > .xiv-defect-layer");
    const pillars = document.querySelector(".pillars-band");
    const header = document.querySelector("header.site-header");
    const seal = document.querySelector("main .colophon-tail .colophon-seal");
    const heroH1 = document.querySelector(".hero h1");
    return {
      paperBaked: root.classList.contains("xiv-paper-baked"),
      hasPaperUrl: Boolean(root.style.getPropertyValue("--xiv-paper-url")),
      hasDarkUrl: Boolean(root.style.getPropertyValue("--xiv-dark-ink-url")),
      hasKnockoutUrl: Boolean(root.style.getPropertyValue("--xiv-knockout-url")),
      hasDefectUrl: Boolean(root.style.getPropertyValue("--xiv-defect-url")),
      extraCanvases: document.querySelectorAll("canvas.xiv-paper-gl, canvas.xiv-defect-gl, canvas.xiv-knockout-layer").length,
      svgFilters: document.querySelectorAll("svg#xiv-ink-filters").length,
      h1Filter: heroH1 ? getComputedStyle(heroH1).filter : "",
      defectBlend: d ? getComputedStyle(d).mixBlendMode : "",
      defectZ: d ? getComputedStyle(d).zIndex : "",
      pillarsZ: pillars ? getComputedStyle(pillars).zIndex : "",
      headerAfterBlend: header ? getComputedStyle(header, "::after").mixBlendMode : "",
      headerHasAvatar: Boolean(document.querySelector("header.site-header .avatar-link")),
      hasColophonSeal: Boolean(seal),
      sealBlend: seal ? getComputedStyle(seal).mixBlendMode : "",
    };
  })()`);
  assert.equal(layers.paperBaked, true);
  assert.equal(layers.hasPaperUrl, true);
  assert.equal(layers.hasDarkUrl, true);
  assert.equal(layers.hasKnockoutUrl, true);
  assert.equal(layers.hasDefectUrl, true);
  assert.equal(layers.extraCanvases, 0, "zero live XIV canvases should remain during scroll");
  assert.equal(layers.svgFilters, 0, "zero SVG feTurbulence filters should exist");
  assert.equal(layers.h1Filter, "none", "headings must not use Safari-hostile SVG filters");
  assert.equal(layers.defectBlend, "lighten");
  assert.equal(layers.defectZ, "4");
  assert.equal(layers.pillarsZ, "6");
  assert.equal(layers.headerAfterBlend, "multiply");
  assert.equal(layers.headerHasAvatar, false, "header must no longer repeat the logo seal");
  assert.equal(layers.hasColophonSeal, true, "colophon seal must sit in main's bottom tailing space");
  assert.equal(layers.sealBlend, "multiply");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("Projects and Resume pages preserve the same paper sheet across HTMX navigation without re-baking", async () => {
  const page = await openWithXiv("/");
  const before = await page.eval(`({
    seed: __xivSurface.getState().seed,
    bakeCount: __xivSurface.getState().bakeCount,
    paperUrl: document.documentElement.style.getPropertyValue("--xiv-paper-url"),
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
    paperUrl: document.documentElement.style.getPropertyValue("--xiv-paper-url"),
    hasDefectLayer: Boolean(document.querySelector("main > .xiv-defect-layer")),
    videoZ: getComputedStyle(document.querySelector(".project > video")).zIndex,
    stillZ: getComputedStyle(document.querySelector(".project > .project-still")).zIndex,
    rdCardZ: getComputedStyle(document.querySelector(".rd-card")).zIndex,
  })`);
  assert.equal(after.seed, before.seed, "same paper seed across HTMX navigation");
  assert.equal(after.bakeCount, 1, "paper atlas must not re-bake on navigation");
  assert.equal(after.paperUrl, before.paperUrl, "paper blob URL must stay identical (zero blink)");
  assert.equal(after.hasDefectLayer, true, "HTMX swapped <main> must mount .xiv-defect-layer");
  assert.equal(after.videoZ, "6", "project videos must sit above .xiv-defect-layer");
  assert.equal(after.stillZ, "6", "project stills must sit above .xiv-defect-layer");
  assert.equal(after.rdCardZ, "6", "dark R&D cards must sit above .xiv-defect-layer");
  assert.deepEqual(page.exceptions, []);
  await page.close();

  const pRes = await openWithXiv("/resume/");
  const resState = await pRes.eval("__xivSurface.getState()");
  assert.equal(resState.ready, true);
  assert.equal(resState.liveContexts, 0);
  assert.equal(resState.seed, before.seed, "resume page shares same consistent paper seed");
  assert.deepEqual(pRes.exceptions, []);
  await pRes.close();
});

test("Local dark-block knockout ::after never paints during press-boot or on pending/un-inked dark blocks", async () => {
  const page = await openWithXiv("/");
  const bootContent = await page.eval(`(() => {
    document.documentElement.classList.add("press-boot");
    const c = getComputedStyle(document.querySelector(".pillars-band"), "::after").content;
    document.documentElement.classList.remove("press-boot");
    return c;
  })()`);
  assert.equal(bootContent, "none", "dark-block knockout ::after must not render during press-boot");

  const pendingContent = await page.eval(`(() => {
    const bg = document.querySelector(".pillars-band > .ink-bg");
    const prev = bg.getAttribute("data-ink-bg");
    bg.setAttribute("data-ink-bg", "pending");
    const cPending = getComputedStyle(document.querySelector(".pillars-band"), "::after").content;
    bg.removeAttribute("data-ink-bg");
    const cNone = getComputedStyle(document.querySelector(".pillars-band"), "::after").content;
    if (prev != null) bg.setAttribute("data-ink-bg", prev);
    return { cPending, cNone };
  })()`);
  assert.equal(pendingContent.cPending, "none", "knockout ::after must not render while data-ink-bg='pending'");
  assert.equal(pendingContent.cNone, "none", "knockout ::after must not render before data-ink-bg is set");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

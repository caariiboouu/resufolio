// Browser tests for scroll-bound ink — run with: node --test tests/browser/
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser } from "./cdp.mjs";

const VH = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => {
  browser = await launchBrowser({ width: 1280, height: VH });
});
after(async () => {
  await browser?.close();
});

async function openReady(path = "/", opts) {
  const page = await browser.open(path, opts);
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await settle(page);
  return page;
}

async function settle(page) {
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 4000);
}

const snap = (page) => page.eval("__pressDebug.snapshot()");
const maxScroll = (page) =>
  page.eval("document.documentElement.scrollHeight - window.innerHeight");

function assertAllInked(items, label) {
  const bad = items.filter((i) => i.vis !== 1);
  assert.equal(
    bad.length,
    0,
    `${label}: ${bad.length} not fully inked: ${JSON.stringify(bad.slice(0, 3))}`
  );
}

test("parked element in bottom band stays partial and stable", async () => {
  const page = await openReady();
  const items = await snap(page);
  const idx = items.findIndex((i) => i.kind === "text" && !i.pinned && i.top > 1800);
  assert.ok(idx >= 0, "need a text item below 1800px");
  await page.scrollTo(items[idx].top - 810);
  await settle(page);
  const expected = await page.eval("PressInkMath.shapeBand(0.5)");
  const parked = (await snap(page))[idx];
  assert.ok(Math.abs(parked.vis - expected) <= 0.02, `vis ${parked.vis} vs ${expected}`);
  assert.equal(parked.phase, "in");
  assert.equal(parked.hasRes, true);
  await sleep(500);
  assert.equal((await snap(page))[idx].vis, parked.vis);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("max scroll inks everything visible", async () => {
  const page = await openReady();
  await page.scrollTo(await maxScroll(page));
  await settle(page);
  const visible = (await snap(page)).filter((i) => i.top < VH && i.bottom >= 0.12 * VH);
  assert.ok(visible.length > 0);
  assertAllInked(visible, "at max scroll");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("scroll back to top inks everything visible", async () => {
  const page = await openReady();
  await page.scrollTo(await maxScroll(page));
  await settle(page);
  await page.scrollTo(0);
  await settle(page);
  const items = await snap(page);
  assertAllInked(
    items.filter((i) => i.bottom > 0 && i.top <= 0.8 * VH),
    "at scroll 0"
  );
  const pinned = items.filter((i) => i.pinned);
  assert.ok(pinned.length > 0, "header items should be pinned");
  assertAllInked(pinned, "pinned");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("desktop block inks via the procedural WebGL stage without raster masks", async () => {
  const page = await openReady();
  const items = await snap(page);
  const idx = items.findIndex((i) => i.kind === "block" && !i.pinned && i.top > 700);
  assert.ok(idx >= 0, "need a block below 700px");
  const n = items.slice(0, idx + 1).filter((i) => i.kind === "block").length - 1;
  await page.scrollTo(items[idx].top - 810);
  await settle(page);
  const parked = (await snap(page))[idx];
  assert.ok(parked.vis > 0.05 && parked.vis < 0.95, `vis ${parked.vis}`);
  assert.equal(parked.hasRes, true);
  const info = await page.eval(`(() => {
    const el = document.querySelectorAll(".ink-bg")[${n}];
    const cs = getComputedStyle(el);
    const glStage = document.querySelector("canvas.press-gl");
    return {
      filter: el.style.filter || "",
      mask: cs.maskImage || cs.webkitMaskImage || "",
      glAttr: el.getAttribute("data-ink-gl"),
      domOpacity: cs.opacity,
      bg: cs.backgroundImage,
      stageVisible: glStage ? getComputedStyle(glStage).visibility : "missing",
      stageW: glStage ? glStage.width : 0,
      standInCanvas: document.querySelectorAll("canvas.ink-bg-canvas").length,
    };
  })()`);
  assert.equal(info.glAttr, "1", "mid-ink block is unveiled on the procedural WebGL stage");
  assert.equal(info.stageVisible, "visible", "WebGL veil stage is visible while mid-ink");
  assert.ok(info.stageW >= 1280, `stage width ${info.stageW}`);
  assert.equal(info.mask, "none", "no low-res raster mask-image on blocks");
  assert.equal(info.filter, "", "no SVG filter chain on blocks");
  assert.equal(info.standInCanvas, 0, "no per-block 2D stand-in canvas");
  assert.equal(info.domOpacity, "1", "live DOM block stays intact beneath the paper veil for zero handoff shift");
  assert.ok(info.bg && info.bg !== "none", `background missing: ${info.bg}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("footer has 50vh bottom padding and animation stop shifts zero pixels", async () => {
  for (const path of ["/", "/projects/", "/resume/"]) {
    const p = await openReady(path);
    const pad = await p.eval(`parseFloat(getComputedStyle(document.querySelector("main")).paddingBottom)`);
    assert.equal(pad, VH * 0.5, `${path}: main padding-bottom should be 50vh`);
    await p.close();
  }

  const page = await openReady("/");
  const settled = (await page.send("Page.captureScreenshot", { format: "png" })).data;
  await page.eval(`
    window.__nearStop = false;
    const _r = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      if (window.__nearStop) return 0;
      return _r((now) => {
        cb(now);
        const on = window.__pressDebug.snapshot().filter((i) => i.top < innerHeight && i.bottom > 0 && i.target > 0);
        if (on.some((i) => i.hasRes) && on.every((i) => i.vis >= Math.min(i.target, 0.993))) {
          window.__nearStop = true;
        }
      });
    };
    window.__pressDebug.reinkOnScreen();
  `);
  await page.waitFor("window.__nearStop", 10000);
  const preStop = (await page.send("Page.captureScreenshot", { format: "png" })).data;
  const changed = await page.eval(`(async (b64A, b64B) => {
    async function dec(b64) {
      const bm = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bm, 0, 0);
      return ctx.getImageData(0, 0, bm.width, bm.height).data;
    }
    const a = await dec(b64A), b = await dec(b64B);
    let over2 = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i+1] - b[i+1]), Math.abs(a[i+2] - b[i+2])) > 2) over2++;
    }
    return over2;
  })(${JSON.stringify(settled)}, ${JSON.stringify(preStop)})`);
  assert.equal(changed, 0, `expected 0 shifted pixels on animation stop, saw ${changed}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("procedural WebGL stages clear cleanly once all items settle", async () => {
  const page = await openReady("/projects/");
  const state = await page.eval(`(() => {
    const holding = __pressDebug.snapshot().filter((i) => i.hasRes).length;
    const dirty = __pressDebug.stagesDirty();
    return {
      holding,
      dirty,
      activeEls: document.querySelectorAll("[data-ink-gl]").length,
    };
  })()`);
  if (state.holding === 0) {
    assert.deepEqual(state.dirty, { bg: false, fg: false });
  }
  assert.equal(state.activeEls, state.holding);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

const MARK_SAMPLER = `
  window.__mark = { canvas: 0, glFrames: 0, stageVisible: false };
  (function loop() {
    requestAnimationFrame(() => {
      const d = window.__pressDebug;
      if (d && d.ready) {
        const mark = d.snapshot().find((i) => i.kind === "mark");
        const el = document.querySelector(".ink-mark");
        const fg = document.querySelector("canvas.press-gl-fg");
        if (mark && el) {
          if (el.querySelector("canvas")) window.__mark.canvas++;
          if (mark.vis > 0.12 && mark.vis < 0.9 && el.getAttribute("data-ink-gl") === "1") {
            window.__mark.glFrames++;
            if (fg && getComputedStyle(fg).visibility === "visible") window.__mark.stageVisible = true;
          }
        }
      }
      if (!d || !d.idle || window.__mark.glFrames === 0) loop();
    });
  })();
`;

test("desktop logo inks via procedural WebGL then hands off to crisp live image", async () => {
  const page = await browser.open("/", { preload: MARK_SAMPLER });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await page.waitFor("__pressDebug.idle", 8000);
  await page.scrollTo(await maxScroll(page));
  await page.waitFor("__mark.glFrames > 0", 5000);
  await page.waitFor("__pressDebug.idle", 8000);
  const mark = await page.eval("window.__mark");
  assert.equal(mark.canvas, 0, "logo must not blit a per-element 2D canvas");
  assert.ok(mark.glFrames > 0, `expected procedural GL logo frames, saw ${mark.glFrames}`);
  assert.equal(mark.stageVisible, true, "foreground GL stage renders the mid-ink mark");
  const settled = await page.eval(`(() => {
    const el = document.querySelector(".ink-mark");
    const img = el.querySelector("img");
    return {
      filter: img.style.filter || "",
      mask: getComputedStyle(img).maskImage || "",
      glAttr: el.getAttribute("data-ink-gl"),
      canvas: document.querySelectorAll(".ink-mark canvas").length,
      opacity: getComputedStyle(img).opacity,
    };
  })()`);
  assert.equal(settled.filter, "");
  assert.equal(settled.mask, "none");
  assert.equal(settled.glAttr, null);
  assert.equal(settled.canvas, 0);
  assert.equal(settled.opacity, "1");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("colophon seal sits centered in 50vh tail and clicks ink-lift back to top", async () => {
  const page = await openReady();
  const bottom = await maxScroll(page);
  assert.ok(bottom > 800, `expected scrollable homepage, got maxScroll=${bottom}`);
  await page.scrollTo(bottom);
  await page.waitFor("__pressDebug.idle", 8000);

  const pos = await page.eval(`(() => {
    const tail = document.querySelector(".colophon-tail").getBoundingClientRect();
    const seal = document.querySelector(".colophon-seal").getBoundingClientRect();
    const main = document.querySelector("main").getBoundingClientRect();
    return {
      tailH: tail.height,
      sealCenterY: seal.top + seal.height / 2,
      tailCenterY: tail.top + tail.height / 2,
      sealCenterX: seal.left + seal.width / 2,
      mainCenterX: main.left + main.width / 2,
    };
  })()`);
  assert.ok(Math.abs(pos.tailH - VH * 0.5) < 2, `tail height ${pos.tailH} should be 50vh`);
  assert.ok(Math.abs(pos.sealCenterY - pos.tailCenterY) < 2, "seal should be vertically centered in 50vh tail");
  assert.ok(Math.abs(pos.sealCenterX - pos.mainCenterX) < 2, "seal should be horizontally centered");

  await page.eval(`document.querySelector(".colophon-seal").click()`);
  await page.waitFor("window.scrollY === 0 && !__pressDebug.blotter.active", 4000);
  await page.waitFor("__pressDebug.idle", 8000);
  assert.equal(await page.eval("__pressDebug.blotter.dir"), "up", "colophon seal must sweep blotter upward");

  const after = await snap(page);
  const topVisible = after.filter((i) => i.pinned || (i.top >= 0.12 * VH && i.bottom <= 0.8 * VH));
  assert.ok(topVisible.length >= 4, `expected top spread items inked after return, got ${topVisible.length}`);
  assertAllInked(topVisible, "top spread after ink-return-to-top");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("no leaked active ink slots after a jump", async () => {
  const page = await openReady();
  await page.scrollTo(await maxScroll(page));
  await settle(page);
  const items = await snap(page);
  const withRes = items.filter((i) => i.hasRes);
  const live = await page.eval(`document.querySelectorAll("[data-ink-gl]").length`);
  assert.equal(live, withRes.length, "active GL slots must match items holding resources");
  for (const i of withRes) assert.ok(i.vis > 0 && i.vis < 1, `hasRes item at vis ${i.vis}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("resize keeps resting items inked", async () => {
  const page = await openReady();
  await page.scrollTo(1500);
  await settle(page);
  await page.resize(1280, 700);
  await settle(page);
  const resting = (await snap(page)).filter((i) => i.bottom >= 0.12 * 700 && i.top <= 0.8 * 700);
  assert.ok(resting.length > 0);
  assertAllInked(resting, "after resize to 700");
  await page.resize(1280, VH);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

const HANDOFF_SAMPLER = `
  window.__handoff = { samples: 0, violations: [] };
  (function loop() {
    requestAnimationFrame(() => {
      const d = window.__pressDebug;
      if (d && d.ready) {
        const plates = document.querySelectorAll(".ink-plate");
        d.snapshot().filter((i) => i.kind === "plate").forEach((item, n) => {
          const img = plates[n] && plates[n].querySelector(".ink-stage img");
          if (!img) return;
          window.__handoff.samples++;
          const op = getComputedStyle(img).opacity;
          if (item.vis > 0 && !item.hasRes && op !== "1") {
            window.__handoff.violations.push({ n, vis: item.vis, op });
          }
        });
      }
      loop();
    });
  })();
`;

test("plate handoff has no blank frame", async () => {
  const page = await browser.open("/", { preload: HANDOFF_SAMPLER });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  const hasGl = await page.eval(`Boolean(document.createElement("canvas").getContext("webgl"))`);
  assert.equal(hasGl, true, "handoff test needs the WebGL path");
  await sleep(2000);
  await settle(page);
  const h = await page.eval("window.__handoff");
  assert.ok(h.samples > 0, "sampler saw no plates");
  const plates = (await snap(page)).filter((i) => i.kind === "plate" && i.vis === 1);
  assert.ok(plates.length > 0, "no plate finished inking");
  assert.deepEqual(h.violations.slice(0, 5), [], "plate went blank at handoff");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

// ---- Smooth mask ink: every painted frame, decoded ----

// Runs the page's RAF clock at `slow` x real time so the screencast sees
// every ink step.
const slowClock = (slow) => `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  let virt = 0, last = 0;
  window.requestAnimationFrame = (cb) => raf((t) => {
    if (last) virt += (t - last) * ${slow};
    last = t;
    cb(virt + 1000);
  });
})()`;

// Mean luma of rows [y0, y1) of each JPEG frame, decoded in a browser tab.
async function bandLuma(frames, y0, y1) {
  const tab = await browser.open("/content.json");
  const out = [];
  for (let i = 0; i < frames.length; i += 40) {
    const batch = JSON.stringify(frames.slice(i, i + 40));
    out.push(...(await tab.eval(`Promise.all(${batch}.map(async (b64) => {
      const blob = await (await fetch("data:image/jpeg;base64," + b64)).blob();
      const bm = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bm.width, ${y1 - y0});
      const ctx = c.getContext("2d");
      ctx.drawImage(bm, 0, -${y0});
      const d = ctx.getImageData(0, 0, bm.width, ${y1 - y0}).data;
      let sum = 0;
      for (let p = 0; p < d.length; p += 4) sum += 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
      return sum / (d.length / 4);
    }))`)));
  }
  await tab.close();
  return out;
}

test("block ink never blinks and steps finely", async () => {
  const page = await browser.open("/", { preload: slowClock(0.25) });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await page.waitFor("__pressDebug.idle", 30000);
  // Center the first tall dark card on the risen rag-paper sheet and capture its full bleed-in.
  const band = await page.eval(`(() => {
    const el = document.querySelector(".plate-dark");
    const r = el.getBoundingClientRect();
    window.scrollTo({ top: Math.round(r.top + scrollY - 180), behavior: "instant" });
    const nr = el.getBoundingClientRect();
    return { y0: Math.round((nr.top + 40) * 0.5), y1: Math.round((nr.bottom - 40) * 0.5) };
  })()`);
  await settle(page);
  const frames = [];
  page.on("Page.screencastFrame", (p) => {
    page.send("Page.screencastFrameAck", { sessionId: p.sessionId });
    frames.push(p.data);
  });
  await page.send("Page.startScreencast", {
    format: "jpeg",
    quality: 90,
    everyNthFrame: 1,
    maxWidth: 640,
    maxHeight: 450,
  });
  await page.eval("window.__pressDebug.reinkOnScreen()");
  await sleep(150);
  await page.waitFor("__pressDebug.idle", 30000);
  await sleep(200);
  await page.send("Page.stopScreencast");
  assert.deepEqual(page.exceptions, []);
  await page.close();

  const luma = await bandLuma(frames, band.y0, band.y1);
  // Start from the blank-paper peak right after re-ink begins.
  let start = 0;
  for (let i = 1; i < Math.min(15, luma.length); i++) {
    if (luma[i] > luma[start]) start = i;
  }
  const bleed = luma.slice(start);
  assert.ok(bleed[0] - bleed[bleed.length - 1] > 100, `dark plate should ink from paper to dark (${bleed[0]} -> ${bleed[bleed.length - 1]})`);
  const blinks = [];
  let steps = 0;
  for (let i = 1; i < bleed.length; i++) {
    const d = bleed[i] - bleed[i - 1];
    if (d > 3) blinks.push([i, Math.round(bleed[i - 1]), Math.round(bleed[i])]);
    if (d < -0.4) steps++;
  }
  assert.deepEqual(blinks, [], "ink must never flash back to paper mid-bleed");
  assert.ok(steps >= 30, `dark plate inked in only ${steps} visible steps`);
});

test("a missing ink-math.js leaves the page readable", async () => {
  const page = await browser.open("/", { blockUrls: ["*ink-math.js*"] });
  await page.waitFor("document.readyState === 'complete'", 8000);
  await page.eval("new Promise(r => setTimeout(r, 400))");
  const r = await page.eval(`(() => {
    const op = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).opacity : "missing"; };
    return {
      cls: document.documentElement.className,
      text: op(".ink-text"),
      block: op(".ink-bg"),
      plate: op(".ink-plate .ink-stage img"),
    };
  })()`);
  assert.doesNotMatch(r.cls, /press-(boot|ready)/, `ink classes left on: ${r.cls}`);
  assert.equal(r.text, "1");
  assert.equal(r.block, "1");
  assert.equal(r.plate, "1");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("no-WebGL fallback shows content", async () => {
  const noGl = await launchBrowser({ width: 1280, height: VH, args: ["--disable-3d-apis"] });
  try {
    const page = await noGl.open("/");
    await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
    await sleep(50);
    await page.waitFor("__pressDebug.idle", 4000);
    const hasGl = await page.eval(`Boolean(document.createElement("canvas").getContext("webgl"))`);
    assert.equal(hasGl, false, "WebGL should be disabled in this browser");
    const result = await page.eval(`(() => {
      const plates = document.querySelectorAll(".ink-plate");
      const blocks = document.querySelectorAll(".ink-bg");
      const s = __pressDebug.snapshot();
      const bad = [];
      let p = 0, b = 0, checked = 0;
      for (const i of s) {
        if (i.kind === "plate") {
          const img = plates[p++].querySelector(".ink-stage img");
          if (i.vis >= 0.5) { checked++; if (getComputedStyle(img).opacity !== "1") bad.push(["plate", i.vis]); }
        } else if (i.kind === "block") {
          const el = blocks[b++];
          if (i.vis >= 1) {
            checked++;
            if (el.getAttribute("data-ink-bg") !== "done") bad.push(["block", i.vis, el.getAttribute("data-ink-bg")]);
          } else if (i.vis >= 0.5) {
            checked++;
            const state = el.getAttribute("data-ink-bg");
            const op = getComputedStyle(el).opacity;
            if ((state !== "bleeding" && state !== "evaporating") || op === "0") {
              bad.push(["block", i.vis, state, op]);
            }
          }
        }
      }
      return { checked, bad };
    })()`);
    assert.ok(result.checked > 0, "nothing on screen to check");
    assert.deepEqual(result.bad, []);
    assert.deepEqual(page.exceptions, []);
    await page.close();
  } finally {
    await noGl.close();
  }
});

// ---- Ready-gated intro, re-ink, plate click (Task 3) ----

const onScreen = (items, vh = VH) => items.filter((i) => i.bottom > 0 && i.top <= 0.8 * vh);

test("intro waits for fonts and decoded plates", async () => {
  const page = await browser.open("/");
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  const gate = await page.eval("__pressDebug.gate");
  assert.ok(gate, "gate result should be recorded");
  assert.ok(gate.platesTotal > 0);
  assert.ok(
    gate.timedOut || (gate.fontsLoaded && gate.platesDecoded === gate.platesTotal),
    JSON.stringify(gate)
  );
  await page.close();
});

const EARLY_INK_SAMPLER = `
  window.__early = { frames: 0, violations: [] };
  (function loop() {
    requestAnimationFrame(() => {
      const d = window.__pressDebug;
      if (d) {
        window.__early.frames++;
        const imgs = Array.from(document.querySelectorAll(".ink-plate .ink-stage img"));
        const notReady =
          (document.fonts && document.fonts.status !== "loaded") ||
          imgs.some((img) => !img.complete);
        const timedOut = d.gate && d.gate.timedOut;
        if (notReady && !timedOut) {
          const maxVis = d.snapshot().reduce((m, i) => Math.max(m, i.vis), 0);
          if (maxVis > 0) window.__early.violations.push(maxVis);
        }
      }
      if (!d || !d.ready || window.__early.frames < 400) loop();
    });
  })();
`;

test("nothing is inked before fonts and plates are ready", async () => {
  const page = await browser.open("/", {
    preload: EARLY_INK_SAMPLER,
    // Plates arrive ~1.2s late; fonts/CSS/JS load normally (gate cap is 2.5s).
    delayUrls: [{ match: "/illustrations/plate-", ms: 1200 }],
  });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await sleep(500);
  const early = await page.eval("window.__early");
  assert.ok(early.frames > 0);
  assert.deepEqual(early.violations.slice(0, 5), [], "ink started before the page was ready");
  await page.close();
});

test("intro inks everything on screen, slower than before", async () => {
  const page = await browser.open("/");
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await sleep(1000);
  const mid = onScreen(await snap(page)).filter((i) => !i.pinned);
  assert.ok(mid.some((i) => i.vis < 1), "intro should still be running after 1s");
  await sleep(2500);
  await settle(page);
  assertAllInked(onScreen(await snap(page)), "after intro");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("scrolling during intro follows scroll", async () => {
  const page = await browser.open("/");
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await sleep(200);
  await page.scrollTo(1500);
  await sleep(2500);
  await settle(page);
  const items = await snap(page);
  assertAllInked(
    items.filter((i) => i.top >= 0.12 * VH && i.bottom <= 0.8 * VH),
    "inside the clear zone"
  );
  const above = items.filter((i) => !i.pinned && i.bottom < 0);
  assert.ok(above.length > 0);
  assert.deepEqual(above.filter((i) => i.vis !== 0), [], "items above the screen should be blank");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("blocked plate image does not stall intro", async () => {
  const page = await browser.open("/", { blockUrls: ["*plate-1-hero*"] });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 3000);
  const gate = await page.eval("__pressDebug.gate");
  assert.ok(gate, "gate result should be recorded");
  assert.equal(gate.platesDecoded, gate.platesTotal - 1);
  await sleep(2500);
  await settle(page);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("plate click re-inks that plate only", async () => {
  const page = await openReady();
  const before = await snap(page);
  const p = before.findIndex((i) => i.kind === "plate" && i.vis === 1 && i.top >= 0 && i.bottom <= VH);
  assert.ok(p >= 0, "need a fully visible plate");
  const n = before.slice(0, p).filter((i) => i.kind === "plate").length;
  await page.eval(`document.querySelectorAll(".ink-plate")[${n}].querySelector(".ink-stage").click()`);
  await sleep(250);
  const during = await snap(page);
  assert.ok(during[p].vis < 1, "clicked plate should re-ink");
  const others = during.filter((i, k) => k !== p && before[k].vis === 1);
  assert.deepEqual(others.filter((i) => i.vis !== 1), [], "other items should stay inked");
  await sleep(2000);
  await settle(page);
  assert.equal((await snap(page))[p].vis, 1);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

// ---- Performance (Task 4) ----

const LOAF_OBSERVER = `
  window.__loaf = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__loaf.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch (e) { window.__loaf = null; }
`;

test("intro and scripted scroll have no long animation frames", async () => {
  const page = await browser.open("/", { preload: LOAF_OBSERVER });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  const readyAt = await page.eval("performance.now()");
  assert.ok(Array.isArray(await page.eval("window.__loaf")), "LoAF API unavailable");
  await sleep(2500);
  await settle(page);
  await page.eval(`new Promise((done) => {
    const max = document.documentElement.scrollHeight - innerHeight;
    const t0 = performance.now();
    (function step(now) {
      const t = now - t0;
      if (t < 2000) scrollTo({ top: max * (t / 2000), behavior: "instant" });
      else if (t < 3200) scrollTo({ top: max * (1 - (t - 2000) / 1200), behavior: "instant" });
      else return done();
      requestAnimationFrame(step);
    })(t0);
  })`);
  await settle(page);
  const loaf = (await page.eval("window.__loaf")).filter((e) => e.start >= readyAt - 50);
  const long = loaf.filter((e) => e.dur > 50);
  assert.deepEqual(long, [], `long frames after ready: ${JSON.stringify(long.slice(0, 5))}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

// ---- Plate click: de-ink then re-ink, no tooltip ----

const JUMP_SAMPLER = `
  window.__jumps = [];
  window.__svgFilters = 0;
  window.__perItemCanvases = 0;
  window.__midOpacity = 0;
  window.__glFrames = 0;
  (function loop() {
    requestAnimationFrame(() => {
      const d = window.__pressDebug;
      if (d && d.ready) {
        const snap = d.snapshot();
        document.querySelectorAll(".ink-text, .ink-reveal, .ink-bg, .ink-mark img, .ink-plate img").forEach((el) => {
          if ((el.style.filter || "").includes("url(")) window.__svgFilters++;
          const o = parseFloat(el.style.opacity);
          if (o > 0.08 && o < 0.92) window.__midOpacity++;
        });
        if (document.querySelectorAll("[data-ink-gl]").length > 0) window.__glFrames++;
        const canvases = document.querySelectorAll("canvas.ink-canvas, canvas.ink-bg-canvas").length;
        if (canvases > window.__perItemCanvases) window.__perItemCanvases = canvases;
        if (window.__prev) {
          snap.forEach((item, i) => {
            const prev = window.__prev[i];
            if (prev && item.vis - prev.vis > 0.2) {
              window.__jumps.push({ kind: item.kind, from: prev.vis, to: item.vis });
            }
          });
        }
        window.__prev = snap;
      }
      if (!d || !d.idle || !window.__prev) loop();
    });
  })();
`;

test("phone intro inks smoothly via procedural WebGL without skipping ahead", async () => {
  const page = await browser.open("/", {
    width: 390,
    height: 844,
    dpr: 3,
    mobile: true,
    preload: JUMP_SAMPLER,
  });
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await page.waitFor("__pressDebug.idle", 12000);
  const jumps = await page.eval("window.__jumps");
  assert.deepEqual(jumps, [], `ink jumped: ${JSON.stringify(jumps.slice(0, 4))}`);
  const phoneInk = await page.eval(`({
    svg: window.__svgFilters,
    perItemCanvases: window.__perItemCanvases,
    mid: window.__midOpacity,
    glFrames: window.__glFrames,
    gate: window.__pressDebug.gate
  })`);
  assert.equal(phoneInk.svg, 0, "phone ink must not use SVG filters");
  assert.equal(phoneInk.perItemCanvases, 0, "phone ink must not blit per-item 2D canvases");
  assert.equal(phoneInk.gate.proceduralGL, true, "procedural WebGL stages compile behind the gate");
  assert.ok(phoneInk.glFrames > 8, `expected procedural GL frames, saw ${phoneInk.glFrames}`);
  assert.equal(phoneInk.mid, 0, "phone ink is procedural shader ink, not an opacity fade");
  const vh = 844;
  const items = await snap(page);
  assertAllInked(
    items.filter((i) => i.pinned || (i.top >= 0.12 * vh && i.bottom <= 0.8 * vh)),
    "phone clear zone"
  );
  const sealW = await page.eval(`document.querySelector(".colophon-seal").getBoundingClientRect().width`);
  assert.ok(sealW > 68 && sealW < 76, `phone colophon seal width ${sealW}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("plates have no tooltip", async () => {
  const page = await openReady();
  const titles = await page.eval(
    `Array.from(document.querySelectorAll(".ink-plate, .ink-plate *")).filter((e) => e.hasAttribute("title")).length`
  );
  assert.equal(titles, 0);
  await page.close();
});

test("plate click evaporates the plate, then bleeds it back in", async () => {
  const page = await openReady();
  const before = await snap(page);
  const p = before.findIndex((i) => i.kind === "plate" && i.vis === 1 && i.top >= 0 && i.bottom <= VH);
  assert.ok(p >= 0, "need a fully visible plate");
  const n = before.slice(0, p).filter((i) => i.kind === "plate").length;
  // Record the plate's ink state every frame from the click on (deduped).
  await page.eval(`(() => {
    const plate = document.querySelectorAll(".ink-plate")[${n}];
    window.__seq = [];
    (function loop() {
      const s = plate.getAttribute("data-ink-state");
      if (window.__seq[window.__seq.length - 1] !== s) window.__seq.push(s);
      if (window.__seq.length < 10) requestAnimationFrame(loop);
    })();
    plate.querySelector(".ink-stage").click();
  })()`);
  await sleep(3000);
  await settle(page);
  const seq = await page.eval("window.__seq");
  assert.deepEqual(seq, ["done", "evaporating", "pending", "bleeding", "done"]);
  assert.equal((await snap(page))[p].vis, 1);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("plate click cycles through all three section illustrations during blank hold", async () => {
  const page = await openReady("/");
  const counts = await page.eval(
    `__pressDebug.snapshot().filter((i) => i.kind === "plate").map((i) => i.variantCount)`
  );
  assert.deepEqual(counts, [3, 3, 3, 3, 3, 3], "all 6 homepage plates should have 3 illustrations");

  const initialSrc = await page.eval(`document.querySelector(".ink-plate .ink-stage img").getAttribute("src")`);
  assert.match(initialSrc, /plate-1-hero(?:-[bc])?\.webp$/);
  const seen = new Set([initialSrc]);

  for (const expectedVariant of [1, 2, 0]) {
    await page.eval(`(() => {
      const plate = document.querySelector(".ink-plate");
      const img = plate.querySelector(".ink-stage img");
      const startSrc = img.getAttribute("src");
      window.__swapCheck = { swappedDuringEvap: false, seq: [] };
      (function loop() {
        const s = plate.getAttribute("data-ink-state");
        if (window.__swapCheck.seq[window.__swapCheck.seq.length - 1] !== s) window.__swapCheck.seq.push(s);
        if (s === "evaporating" && img.getAttribute("src") !== startSrc) {
          window.__swapCheck.swappedDuringEvap = true;
        }
        if (window.__swapCheck.seq.length < 5 || s !== "done") requestAnimationFrame(loop);
      })();
      plate.querySelector(".ink-stage").click();
    })()`);
    await sleep(2900);
    await settle(page);
    const res = await page.eval(`({
      src: document.querySelector(".ink-plate .ink-stage img").getAttribute("src"),
      variantAttr: document.querySelector(".ink-plate").getAttribute("data-plate-variant"),
      check: window.__swapCheck,
    })`);
    assert.equal(res.check.swappedDuringEvap, false, "plate src must not swap before pending blank hold");
    assert.deepEqual(res.check.seq, ["done", "evaporating", "pending", "bleeding", "done"]);
    assert.equal(res.variantAttr, String(expectedVariant));
    assert.match(res.src, /plate-1-hero(?:-[bc])?\.webp$/);
    if (expectedVariant === 0) {
      assert.equal(res.src, initialSrc, "third click should wrap back to initial variant");
    } else {
      seen.add(res.src);
    }
  }
  assert.equal(seen.size, 3, `expected all 3 distinct hero plates, saw ${JSON.stringify([...seen])}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("intermittent plate swap automatically cycles an on-screen plate when idle", async () => {
  const page = await openReady("/");
  const beforeSrc = await page.eval(`document.querySelector(".ink-plate .ink-stage img").getAttribute("src")`);
  await page.eval(`__pressDebug.setSwapInterval(240)`);
  await page.waitFor(
    `document.querySelector(".ink-plate").getAttribute("data-plate-variant") === "1"`,
    6000
  );
  await page.eval(`__pressDebug.setSwapInterval(10500)`);
  await settle(page);
  const after = await page.eval(`({
    src: document.querySelector(".ink-plate .ink-stage img").getAttribute("src"),
    state: document.querySelector(".ink-plate").getAttribute("data-ink-state"),
    vis: __pressDebug.snapshot().find((i) => i.kind === "plate").vis,
  })`);
  assert.notEqual(after.src, beforeSrc, "idle swap should advance to a different variant");
  assert.match(after.src, /plate-1-hero(?:-[bc])?\.webp$/);
  assert.equal(after.state, "done");
  assert.equal(after.vis, 1);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("plate rotation order is randomized on load", async () => {
  const picks = new Set();
  for (let i = 0; i < 6; i++) {
    const page = await openReady("/");
    const srcs = await page.eval(
      `Array.from(document.querySelectorAll(".ink-plate .ink-stage img")).map((img) => img.getAttribute("src")).join(",")`
    );
    picks.add(srcs);
    await page.close();
    if (picks.size > 1) break;
  }
  assert.ok(picks.size > 1, "expected randomized starting plates across loads");
});

test("horizontal divider rules and hr elements animate with ink", async () => {
  // 1. Off-screen footer & open-spread divider rules on / start pending (opacity 0), then ink on scroll
  const home = await openReady("/");
  const initialHome = await home.eval(`({
    ruleCount: __pressDebug.snapshot().filter((i) => i.kind === "rule").length,
    footerState: document.querySelector("footer.site-footer").getAttribute("data-ink-rule"),
    footerRuleOp: getComputedStyle(document.querySelector("footer.site-footer"), "::before").opacity,
  })`);
  assert.equal(initialHome.ruleCount, 3, "home has 2 .plate-open rules + 1 footer rule");
  assert.equal(initialHome.footerState, "pending");
  assert.equal(initialHome.footerRuleOp, "0", "un-inked footer rule must be hidden");

  await home.scrollTo(await maxScroll(home));
  await settle(home);
  const bottomHome = await home.eval(`({
    footerState: document.querySelector("footer.site-footer").getAttribute("data-ink-rule"),
    footerRuleOp: getComputedStyle(document.querySelector("footer.site-footer"), "::before").opacity,
  })`);
  assert.equal(bottomHome.footerState, "done");
  assert.equal(bottomHome.footerRuleOp, "1");
  assert.deepEqual(home.exceptions, []);
  await home.close();

  // 2. Projects .page-header rule, Resume .resume-header rule, and dynamic <hr> element all animate
  const resume = await openReady("/resume/", {
    preload: `document.addEventListener("DOMContentLoaded", () => {
      const hr = document.createElement("hr");
      hr.id = "test-hr";
      document.querySelector(".resume-panel").insertBefore(hr, document.querySelector(".resume-panel section"));
    });`,
  });
  const resRules = await resume.eval(`({
    headerRule: document.querySelector(".resume-header").getAttribute("data-ink-rule"),
    headerOp: getComputedStyle(document.querySelector(".resume-header"), "::after").opacity,
    hrState: document.querySelector("#test-hr").getAttribute("data-ink-rule"),
    hrOp: getComputedStyle(document.querySelector("#test-hr")).opacity,
  })`);
  assert.equal(resRules.headerRule, "done");
  assert.equal(resRules.headerOp, "1");
  assert.equal(resRules.hrState, "done");
  assert.equal(resRules.hrOp, "1");
  assert.deepEqual(resume.exceptions, []);
  await resume.close();
});

test("WebGL stage renders in document space with >=512px overbleed above and below the viewport", async () => {
  const KEEP_BUF = `(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === "webgl" && attrs) attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
      return orig.call(this, type, attrs);
    };
  })()`;
  const page = await openReady("/", { preload: KEEP_BUF });
  const stageInit = await page.eval(`(() => {
    const c = document.querySelector("canvas.press-gl");
    const scrollH = document.documentElement.scrollHeight;
    c.style.display = "none";
    const naturalH = document.documentElement.scrollHeight;
    c.style.display = "";
    return { pos: getComputedStyle(c).position, scrollH, naturalH };
  })()`);
  assert.equal(stageInit.pos, "absolute", "stage must be document-space absolute, not viewport-clipped fixed");
  assert.equal(stageInit.scrollH, stageInit.naturalH, "document-space stage must not inflate scrollHeight");

  // 1. Park a dark plate straddling the BOTTOM edge (top = VH - 70, bottom > VH + 200)
  const items = await snap(page);
  const darkIdx = items.findIndex((i) => i.kind === "block" && !i.pinned && i.bottom - i.top > 320);
  assert.ok(darkIdx >= 0, "need a tall card block");
  await page.scrollTo(items[darkIdx].top - (VH - 70));
  await settle(page);

  const bottomBleed = await page.eval(`(() => {
    const c = document.querySelector("canvas.press-gl");
    const r = c.getBoundingClientRect();
    const dpr = c.width / c.clientWidth;
    const oc = new OffscreenCanvas(c.width, c.height);
    const ctx = oc.getContext("2d");
    ctx.drawImage(c, 0, 0);
    // Sample a row 140px BELOW window.innerHeight inside the bottom overbleed margin
    const rowY = Math.round(((window.innerHeight + 140) - r.top) * dpr);
    const d = ctx.getImageData(Math.round(c.width * 0.25), rowY, Math.round(c.width * 0.5), 1).data;
    let veiled = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 180) veiled++;
    return { top: r.top, bottom: r.bottom, vh: window.innerHeight, veiled };
  })()`);
  assert.ok(bottomBleed.bottom >= bottomBleed.vh + 512, `expected >=512px bottom bleed, saw ${bottomBleed.bottom - bottomBleed.vh}`);
  assert.ok(bottomBleed.veiled > 100, `expected active paper veil below viewport, saw ${bottomBleed.veiled} px`);

  // 2. Park the same dark plate straddling the TOP edge (bottom = +45, top < -200)
  const cur = (await snap(page))[darkIdx];
  const scrollNow = await page.eval("window.scrollY");
  await page.scrollTo(scrollNow + (cur.bottom - 45));
  await settle(page);

  const topBleed = await page.eval(`(() => {
    const c = document.querySelector("canvas.press-gl");
    const r = c.getBoundingClientRect();
    const dpr = c.width / c.clientWidth;
    const oc = new OffscreenCanvas(c.width, c.height);
    const ctx = oc.getContext("2d");
    ctx.drawImage(c, 0, 0);
    // Sample a row 140px ABOVE viewport y=0 inside the top overbleed margin
    const rowY = Math.round((-140 - r.top) * dpr);
    const d = ctx.getImageData(Math.round(c.width * 0.25), rowY, Math.round(c.width * 0.5), 1).data;
    let veiled = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 180) veiled++;
    return { top: r.top, veiled };
  })()`);
  assert.ok(topBleed.top <= -512, `expected >=512px top bleed, saw ${topBleed.top}`);
  assert.ok(topBleed.veiled > 100, `expected active paper veil above viewport, saw ${topBleed.veiled} px`);

  // 3. Scroll to maxScroll and ensure scrollHeight never grew
  await page.scrollTo(await maxScroll(page));
  await settle(page);
  const endScrollH = await page.eval("document.documentElement.scrollHeight");
  assert.equal(endScrollH, stageInit.naturalH, "stage must never add scrollable overflow at maxScroll");

  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("block shadows stay veiled until inked and never overlap neighboring cards", async () => {
  // 1. A dark card's box-shadow must not blink in when data-ink-bg flips from pending to bleeding
  const home = await openReady("/");
  await home.eval(`(() => {
    const r = document.querySelector(".plate-dark").getBoundingClientRect();
    window.scrollTo({ top: Math.round(r.top + scrollY - 200), behavior: "instant" });
  })()`);
  await settle(home);
  const rect = await home.eval(`(() => {
    const r = document.querySelector(".plate-dark").getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);

  await home.eval(`(() => {
    window.__rafCb = null;
    const orig = window.requestAnimationFrame.bind(window);
    window.__step = () => new Promise((res) => {
      const cb = window.__rafCb;
      window.__rafCb = null;
      if (!cb) return res(false);
      orig((t) => { cb(t); res(true); });
    });
    window.requestAnimationFrame = (cb) => { window.__rafCb = cb; return 1; };
    window.__pressDebug.reinkOnScreen();
  })()`);
  const pendingShot = (await home.send("Page.captureScreenshot", { format: "png" })).data;

  let bleeding = null;
  for (let i = 0; i < 120; i++) {
    await home.eval("window.__step()");
    const info = await home.eval(`(() => {
      const bg = document.querySelector(".plate-dark > .ink-bg");
      const blk = __pressDebug.snapshot().find((it) => it.kind === "block" && Math.abs(it.top - ${rect.top}) < 3);
      return { state: bg.getAttribute("data-ink-bg"), vis: blk ? blk.vis : -1 };
    })()`);
    if (info.state === "bleeding" && info.vis > 0 && info.vis < 0.05) {
      bleeding = info;
      break;
    }
  }
  assert.ok(bleeding, "expected .plate-dark to enter early bleeding state");
  const earlyShot = (await home.send("Page.captureScreenshot", { format: "png" })).data;

  const mx = Math.max(0, rect.left - 70);
  const my = Math.max(0, rect.top - 50);
  const mw = Math.min(1280 - mx, rect.width + 140);
  const mh = Math.min(VH - my, rect.height + 120);
  const leaked = await home.eval(`(async (b64A, b64B) => {
    async function dec(s) {
      const bm = await createImageBitmap(await (await fetch("data:image/png;base64," + s)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bm, 0, 0);
      return ctx.getImageData(${mx}, ${my}, ${mw}, ${mh}).data;
    }
    const a = await dec(b64A), b = await dec(b64B);
    let over2 = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i+1] - b[i+1]), Math.abs(a[i+2] - b[i+2])) > 2) over2++;
    }
    return over2;
  })(${JSON.stringify(pendingShot)}, ${JSON.stringify(earlyShot)})`);
  assert.equal(leaked, 0, `expected 0 leaked shadow pixels on early bleed, saw ${leaked}`);
  assert.deepEqual(home.exceptions, []);
  await home.close();

  // 2. Tight .rd-grid cards on /projects/ clamp their shadow veils against visible neighbors
  const proj = await openReady("/projects/");
  const row1Bottom = await proj.eval(`Math.round(document.querySelector(".rd-card").getBoundingClientRect().bottom)`);
  await proj.scrollTo(row1Bottom - 25);
  await settle(proj);
  const shot = (await proj.send("Page.captureScreenshot", { format: "png" })).data;
  const maxLum = await proj.eval(`(async (b64) => {
    const bm = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
    const c = new OffscreenCanvas(bm.width, bm.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(bm, 0, 0);
    const r = document.querySelectorAll(".rd-card")[2].getBoundingClientRect();
    const d = ctx.getImageData(Math.round(r.left + 20), Math.round(r.top + 2), Math.round(r.width - 40), 10).data;
    let m = 0;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i+1] + 0.114 * d[i+2];
      if (lum > m) m = lum;
    }
    return Math.round(m);
  })(${JSON.stringify(shot)})`);
  assert.ok(maxLum < 60, `neighbor shadow veil smudged onto dark rd-card (max luminance ${maxLum})`);
  assert.deepEqual(proj.exceptions, []);
  await proj.close();
});

test("text segments inside copy blocks and resume jobs ink individually on scroll", async () => {
  // 1. Homepage .spread-copy splits into eyebrow, heading, paragraphs, and tags/quote
  const home = await openReady("/");
  const segs = await home.eval(`(() => {
    const copy = document.querySelector(".spread-copy");
    return Array.from(copy.querySelectorAll(".ink-text")).map((el) => ({
      tag: el.tagName,
      top: Math.round(el.getBoundingClientRect().top + scrollY),
    }));
  })()`);
  assert.ok(segs.length >= 4, `expected >=4 individual segments in .spread-copy, saw ${segs.length}`);
  // Scroll so the first segment (eyebrow/h2) is well above the bottom band while the last segment is still below the viewport
  await home.scrollTo(segs[0].top - (VH - 220));
  await settle(home);
  const splitStates = await home.eval(`(() => {
    const copy = document.querySelector(".spread-copy");
    const els = Array.from(copy.querySelectorAll(".ink-text"));
    return {
      first: els[0].getAttribute("data-ink-text"),
      last: els[els.length - 1].getAttribute("data-ink-text"),
    };
  })()`);
  assert.equal(splitStates.first, "done", "leading segment should finish inking before trailing segment");
  assert.notEqual(splitStates.last, "done", "trailing segment should still be pending/bleeding independently");
  assert.deepEqual(home.exceptions, []);
  await home.close();

  // 2. Resume jobs split into job-row, place, and individual <li> bullets
  const resume = await openReady("/resume/");
  const resSegs = await resume.eval(`(() => {
    const job = document.querySelector(".resume-panel .job");
    return {
      group: job.classList.contains("ink-group"),
      rule: job.getAttribute("data-ink-rule"),
      items: Array.from(job.querySelectorAll(".ink-text")).map((el) => el.tagName),
    };
  })()`);
  assert.equal(resSegs.group, true, "expanded job container becomes .ink-group");
  assert.ok(resSegs.rule, "non-last job divider animates as a rule");
  assert.ok(resSegs.items.filter((t) => t === "LI").length >= 3, `expected individual LI segments: ${JSON.stringify(resSegs.items)}`);
  assert.deepEqual(resume.exceptions, []);
  await resume.close();
});

test("A/B ink modes switch cleanly via ?perf=a and ?perf=b", async () => {
  const pageA = await browser.open("/?perf=a", { width: 800, height: 600, dpr: 2 });
  await pageA.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await pageA.waitFor("__pressDebug.idle", 12000);
  const perfA = await pageA.eval("__pressDebug.perf()");
  assert.equal(perfA.mode, "a");
  assert.equal(perfA.useAtlas, false);
  assert.equal(perfA.canvasDpr, 2);
  assert.deepEqual(pageA.exceptions, []);
  await pageA.close();

  const pageB = await openReady("/?perf=b", { width: 800, height: 600, dpr: 2 });
  const perfB = await pageB.eval("__pressDebug.perf()");
  assert.equal(perfB.mode, "b");
  assert.equal(perfB.useAtlas, true);
  assert.equal(perfB.canvasDpr, 1);
  assert.ok(perfB.canvasMB < perfA.canvasMB * 0.4, `expected Mode B VRAM (${perfB.canvasMB}MB) << Mode A (${perfA.canvasMB}MB)`);
  assert.deepEqual(pageB.exceptions, []);
  await pageB.close();
});

test("dark overscroll canvas stays beneath static rag-paper sheet", async () => {
  // Hold a plate briefly to confirm light rag paper reaches y=0 before the dark header inks in
  const page = await browser.open("/", {
    delayUrls: [{ match: "/illustrations/plate-", ms: 400 }],
  });
  await page.waitFor("document.querySelector('.press-sheet')", 5000);
  const boot = await page.eval(`({
    isBoot: document.documentElement.classList.contains("press-boot"),
    hdrOp: getComputedStyle(document.querySelector("header.site-header > .ink-bg")).opacity,
    sheetTop: Math.round(document.querySelector(".press-sheet").getBoundingClientRect().top + scrollY),
  })`);
  assert.equal(boot.isBoot, true);
  assert.equal(boot.hdrOp, "0", "header ink-bg starts hidden so light paper reaches the top edge");
  assert.equal(boot.sheetTop, 0);

  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await settle(page);
  const state = await page.eval(`(() => {
    const sheet = document.querySelector(".press-sheet");
    const r = sheet.getBoundingClientRect();
    return {
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
      hdrOp: getComputedStyle(document.querySelector("header.site-header > .ink-bg")).opacity,
      sheetBg: getComputedStyle(sheet).backgroundColor,
      sheetTransform: getComputedStyle(sheet).transform,
      sheetTop: Math.round(r.top + scrollY),
    };
  })()`);
  assert.equal(state.htmlBg, "rgb(23, 23, 22)", "html background must be dark #171716 for Safari overscroll");
  assert.equal(state.bodyBg, "rgb(23, 23, 22)", "body background must be dark #171716");
  assert.equal(state.themeColor, "#171716", "theme-color meta should match dark header");
  assert.equal(state.hdrOp, "1", "dark header bg inks to opaque");
  assert.equal(state.sheetBg, "rgb(231, 222, 202)", "rag-paper sheet must cover the page with #E7DECA");
  assert.equal(state.sheetTransform, "none", "rag-paper sheet sits in place without intro transform");
  assert.equal(state.sheetTop, 0);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

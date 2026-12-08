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

test("no leaked canvases or filters after a jump", async () => {
  const page = await openReady();
  await page.scrollTo(await maxScroll(page));
  await settle(page);
  const items = await snap(page);
  const withRes = items.filter((i) => i.hasRes);
  const live = await page.eval(`
    document.querySelectorAll("canvas.ink-canvas, canvas.ink-bg-canvas").length +
    Array.from(document.querySelectorAll("*")).filter((e) => (e.style.filter || "").includes("url(")).length
  `);
  assert.equal(live, withRes.length, "live canvases+filters must match items holding resources");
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
          if (i.vis >= 0.5) { checked++; if (el.getAttribute("data-ink-bg") !== "done") bad.push(["block", i.vis]); }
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

test("re-ink replays the intro on screen", async () => {
  const page = await openReady();
  await page.eval(
    `document.querySelector("[data-reink-all]").scrollIntoView({ block: "center", behavior: "instant" })`
  );
  await settle(page);
  const before = await snap(page);
  await page.eval(`document.querySelector("[data-reink-all]").click()`);
  await sleep(300);
  const after = await snap(page);
  assert.ok(
    before.some((i, k) => i.vis === 1 && !i.pinned && i.bottom > 0 && i.top < VH && after[k].vis < 1),
    "re-ink should restart the bleed on items that were fully inked"
  );
  await sleep(2700);
  await settle(page);
  assertAllInked(
    (await snap(page)).filter((i) => i.top >= 0.12 * VH && i.bottom <= 0.8 * VH),
    "after re-ink"
  );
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

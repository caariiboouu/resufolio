// Browser tests for htmx page navigation — run with: node --test tests/browser/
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

async function openReady(path = "/", opts) {
  const page = await browser.open(path, opts);
  await page.waitFor("window.__pressDebug && __pressDebug.ready", 8000);
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 6000);
  return page;
}

// Clicks the first link matching `selector` the way a visitor would.
const click = (page, selector) =>
  page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);

async function waitForSwap(page, path, swaps = 1) {
  await page.waitFor(
    `location.pathname === ${JSON.stringify(path)} && __pressDebug.nav && __pressDebug.nav.swaps >= ${swaps} && !__pressDebug.nav.busy`,
    8000
  );
}

const currentNav = (page) =>
  page.eval(
    `Array.from(document.querySelectorAll('header nav a[aria-current="page"]')).map((a) => a.getAttribute("href"))`
  );

// ---- Task 1: boosted navigation that works with ink off ----

test("nav click swaps main and keeps the header", async () => {
  const page = await openReady("/");
  await page.eval(`document.querySelector("header.site-header").__keep = 1; window.__oldMain = document.querySelector("main")`);
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("__pressDebug.idle", 8000);
  const after = await page.eval(`({
    keep: document.querySelector("header.site-header").__keep,
    newMain: document.querySelector("main") !== window.__oldMain,
    title: document.title,
  })`);
  assert.equal(after.keep, 1, "the header node must survive navigation");
  assert.equal(after.newMain, true, "main must be swapped");
  assert.equal(after.title, "Projects — Joel Cuthriell");
  assert.deepEqual(await currentNav(page), ["/projects/"]);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("only page links are boosted", async () => {
  for (const path of ["/", "/projects/", "/resume/"]) {
    const page = await openReady(path);
    const r = await page.eval(`(() => {
      const boost = (a) => { const b = a.closest("[hx-boost]"); return b ? b.getAttribute("hx-boost") : null; };
      const pageLink = (a) => /^\\/(projects\\/|resume\\/)?$/.test(a.getAttribute("href") || "");
      const others = Array.from(document.querySelectorAll('a[href$=".pdf"], a[download], a[href^="mailto:"], a[href^="tel:"]'));
      const pages = Array.from(document.querySelectorAll("header a, main a")).filter(pageLink);
      return {
        othersBoosted: others.filter((a) => boost(a) === "true").map((a) => a.getAttribute("href")),
        pagesUnboosted: pages.filter((a) => boost(a) !== "true").map((a) => a.outerHTML.slice(0, 80)),
        pages: pages.length,
      };
    })()`);
    assert.deepEqual(r.othersBoosted, [], `${path}: non-page links must load normally`);
    assert.deepEqual(r.pagesUnboosted, [], `${path}: every page link should be boosted`);
    assert.ok(r.pages >= 4, `${path}: expected page links, saw ${r.pages}`);
    await page.close();
  }
});

test("clicking the current page does nothing", async () => {
  const page = await openReady("/");
  await page.eval(`window.__requests = 0; document.body.addEventListener("htmx:beforeRequest", () => window.__requests++); window.__oldMain = document.querySelector("main")`);
  await click(page, 'header nav a[href="/"]');
  await sleep(400);
  const r = await page.eval(`({ requests: window.__requests, same: document.querySelector("main") === window.__oldMain, path: location.pathname, swaps: __pressDebug.nav.swaps })`);
  assert.deepEqual(r, { requests: 0, same: true, path: "/", swaps: 0 });
  await page.close();
});

test("reduced motion gives a plain swap", async () => {
  const page = await browser.open("/");
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await page.send("Page.reload");
  await sleep(300);
  await page.waitFor(`document.readyState === "complete" && window.htmx && window.__pressDebug && __pressDebug.nav`, 8000);
  await page.eval(`window.__oldMain = document.querySelector("main")`);
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  const r = await page.eval(`({
    newMain: document.querySelector("main") !== window.__oldMain,
    hidden: Array.from(document.querySelectorAll("main .ink-text, main .ink-reveal, main .ink-bg"))
      .filter((el) => getComputedStyle(el).opacity !== "1").length,
  })`);
  assert.equal(r.newMain, true);
  assert.equal(r.hidden, 0, "with ink off, swapped content shows at once");
  assert.deepEqual(await currentNav(page), ["/projects/"]);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("failed boosted fetch falls back to a full page load", async () => {
  const page = await openReady("/");
  page.on("Fetch.requestPaused", (p) => {
    const hx = Object.keys(p.request.headers).some((k) => k.toLowerCase() === "hx-request");
    if (hx) {
      page.send("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 503, body: "" }).catch(() => {});
    } else {
      page.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
    }
  });
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/projects/*", requestStage: "Request" }] });
  await click(page, 'header nav a[href="/projects/"]');
  await sleep(300);
  await page.waitFor(
    `location.pathname === "/projects/" && document.readyState === "complete" && window.__pressDebug && __pressDebug.nav && __pressDebug.nav.swaps === 0 && __pressDebug.ready`,
    10000
  );
  assert.equal(await page.eval("document.title"), "Projects — Joel Cuthriell");
  await page.close();
});

test("media on the old page stops loading after a swap", async () => {
  const page = await openReady("/projects/");
  const n = await page.eval(`(window.__oldMedia = Array.from(document.querySelectorAll("main video, main audio"))).length`);
  assert.ok(n > 0, "the projects page should have media");
  await click(page, 'header nav a[href="/"]');
  await waitForSwap(page, "/");
  const states = await page.eval("window.__oldMedia.map((m) => m.networkState)");
  // NETWORK_EMPTY: no source left, nothing downloading or holding a socket.
  assert.deepEqual(states, new Array(n).fill(0), "detached media must stop downloading");
  await page.close();
});

// ---- Task 2: lift the old page, print the new one ----

const VH = 900;
const snap = (page) => page.eval("__pressDebug.snapshot()");
// Items resting in the middle of the viewport must be fully inked at idle.
// Page content only: header items are always inked, which would hide a page
// that never printed.
const resting = (items) =>
  items.filter((i) => !i.pinned && i.bottom >= 0.12 * VH && i.top <= 0.8 * VH);

function assertInked(items, label) {
  assert.ok(items.length > 0, `${label}: no items to check`);
  const bad = items.filter((i) => i.vis !== 1);
  assert.equal(bad.length, 0, `${label}: ${bad.length} not inked: ${JSON.stringify(bad.slice(0, 3))}`);
}

const AT_REQUEST = `document.addEventListener("htmx:beforeRequest", () => {
  window.__atRequest = window.__pressDebug.snapshot();
}, true);`;

test("old content lifts before the request", async () => {
  const page = await openReady("/", { preload: AT_REQUEST });
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  const at = await page.eval("window.__atRequest");
  assert.ok(at && at.length > 0, "no snapshot at request time");
  const unpinned = at.filter((i) => !i.pinned);
  const pinned = at.filter((i) => i.pinned);
  assert.deepEqual(unpinned.filter((i) => i.vis !== 0), [], "old content must be blank before the fetch");
  assert.ok(pinned.length > 0);
  assert.deepEqual(pinned.filter((i) => i.vis !== 1), [], "the header stays inked");
  await page.close();
});

const FIRST_FRAME = `document.addEventListener("htmx:afterSwap", () => {
  requestAnimationFrame(() => {
    const main = document.querySelector("main");
    window.__shown = Array.from(main.querySelectorAll(".ink-text, .ink-reveal, .ink-bg, .ink-plate .ink-stage img"))
      .filter((el) => getComputedStyle(el).opacity !== "0")
      .map((el) => el.className || el.tagName);
  });
}, true);`;

test("swapped content is never painted un-inked", async () => {
  const page = await openReady("/", { preload: FIRST_FRAME });
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("window.__shown", 4000);
  assert.deepEqual(await page.eval("window.__shown"), [], "new content showed before it was inked");
  await page.close();
});

test("new page inks in and plates still re-ink", async () => {
  const page = await openReady("/");
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("__pressDebug.idle", 8000);
  await click(page, 'header nav a[href="/"]');
  await waitForSwap(page, "/", 2);
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 8000);
  assertInked(resting(await snap(page)), "home after navigating back to it");

  await page.eval(`(() => {
    const s = document.querySelector(".ink-plate .ink-stage");
    const r = s.getBoundingClientRect();
    window.scrollTo({ top: r.top + scrollY - (innerHeight - r.height) / 2, behavior: "instant" });
  })()`);
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 8000);
  const plateVis = `(() => {
    const s = document.querySelector(".ink-plate .ink-stage").getBoundingClientRect();
    return __pressDebug.snapshot().find((i) => i.kind === "plate" && Math.abs(i.top - s.top) < 1).vis;
  })()`;
  assert.equal(await page.eval(plateVis), 1);
  await click(page, ".ink-plate .ink-stage");
  await sleep(200);
  assert.ok((await page.eval(plateVis)) < 1, "a plate click on the new page should lift it");
  await page.waitFor("__pressDebug.idle", 8000);
  assert.equal(await page.eval(plateVis), 1);

  const leaks = await page.eval(`(() => {
    const live = document.querySelectorAll("canvas.ink-canvas, canvas.ink-bg-canvas, .ink-masked").length +
      Array.from(document.querySelectorAll("*")).filter((e) => (e.style.filter || "").includes("url(")).length;
    return { live, holding: __pressDebug.snapshot().filter((i) => i.hasRes).length };
  })()`);
  assert.equal(leaks.live, leaks.holding, "live canvases/filters/masks must match items holding them");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("back restores the previous page fully inked", async () => {
  const page = await openReady("/");
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("__pressDebug.idle", 8000);
  await page.eval("history.back()");
  await waitForSwap(page, "/", 2);
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 8000);
  assert.equal(await page.eval(`Boolean(document.querySelector('main h1[data-cms-rich="home.hero.headline"]'))`), true);
  assert.equal(await page.eval("document.title.includes('Joel Cuthriell')"), true);
  assert.deepEqual(await currentNav(page), ["/"]);
  const items = await snap(page);
  assert.deepEqual(items.filter((i) => i.vis !== i.target), [], "every item settles at its scroll target");
  assertInked(resting(items), "home after Back");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("a second click during a transition is ignored", async () => {
  const page = await openReady("/");
  await page.eval(`window.__requests = 0; document.body.addEventListener("htmx:beforeRequest", () => window.__requests++)`);
  await click(page, 'header nav a[href="/projects/"]');
  await sleep(50);
  await click(page, 'header nav a[href="/resume/"]');
  await waitForSwap(page, "/projects/");
  await sleep(600);
  const r = await page.eval(`({ path: location.pathname, swaps: __pressDebug.nav.swaps, requests: window.__requests })`);
  assert.deepEqual(r, { path: "/projects/", swaps: 1, requests: 1 });
  await page.close();
});

test("navigating from deep scroll lands at the top, inked", async () => {
  const page = await openReady("/");
  await page.eval("window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 8000);
  await click(page, 'footer a[href="/resume/"]');
  await waitForSwap(page, "/resume/");
  await sleep(50);
  await page.waitFor("__pressDebug.idle", 8000);
  assert.equal(await page.eval("Math.round(window.scrollY)"), 0);
  const items = await snap(page);
  assertInked(items.filter((i) => i.pinned), "header");
  assertInked(resting(items), "resume after a deep-scroll navigation");
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

// Every lifting item may only lose ink until the swap; a rise means it
// flashed to paper and came back.
const LIFT_RISE = `window.__rise = [];
  (function loop() {
    requestAnimationFrame(() => {
      const d = window.__pressDebug;
      if (d && d.nav && d.nav.busy && d.nav.swaps === 0 && d.snapshot) {
        const s = d.snapshot();
        if (window.__prevVis) {
          s.forEach((it, i) => {
            const p = window.__prevVis[i];
            if (!it.pinned && p !== undefined && it.vis > p + 1e-6) window.__rise.push([i, +p.toFixed(3), +it.vis.toFixed(3)]);
          });
        }
        window.__prevVis = s.map((it) => it.vis);
      }
      loop();
    });
  })();`;

test("the lift only ever removes ink", async () => {
  const page = await openReady("/", { preload: LIFT_RISE });
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  const rise = await page.eval("window.__rise");
  assert.deepEqual(rise.slice(0, 5), [], `${rise.length} items rose during the lift`);
  await page.close();
});

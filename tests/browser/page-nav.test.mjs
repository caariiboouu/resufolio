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
  window.__atRequest = {
    snap: window.__pressDebug.snapshot(),
    blotter: { ...window.__pressDebug.blotter },
  };
}, true);`;

test("directional blotter covers page before fetch without wiping old content blank", async () => {
  const page = await openReady("/", { preload: AT_REQUEST });
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  const at = await page.eval("window.__atRequest");
  assert.ok(at && at.snap.length > 0, "no snapshot at request time");
  assert.equal(at.blotter.active, true, "rag-paper blotter must cover viewport before fetch");
  assert.equal(at.blotter.dir, "left", "forward nav About -> Projects must sweep left");
  const pinned = at.snap.filter((i) => i.pinned);
  assert.ok(pinned.length > 0);
  assert.deepEqual(pinned.filter((i) => i.vis !== 1), [], "the header stays inked");
  assert.equal(await page.eval("__pressDebug.blotter.active"), false, "blotter must hide cleanly after sweep");

  // Backward nav Projects -> About must sweep right
  await click(page, 'header nav a[href="/"]');
  await waitForSwap(page, "/", 2);
  const backAt = await page.eval("window.__atRequest");
  assert.equal(backAt.blotter.dir, "right", "backward nav Projects -> About must sweep right");
  assert.equal(await page.eval("__pressDebug.blotter.active"), false, "blotter must hide cleanly after back sweep");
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
    const live = document.querySelectorAll("canvas.ink-canvas, canvas.ink-bg-canvas, .ink-masked, [data-ink-gl]").length +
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

// ---- Final review fixes ----

// Pauses boosted (HX-Request) fetches under `pattern`; `hold(p)` decides
// what happens to each one. Everything else loads normally.
async function holdHxRequests(page, pattern, hold) {
  page.on("Fetch.requestPaused", (p) => {
    const hx = Object.keys(p.request.headers).some((k) => k.toLowerCase() === "hx-request");
    if (hx) hold(p);
    else page.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
  });
  await page.send("Fetch.enable", { patterns: [{ urlPattern: pattern, requestStage: "Request" }] });
}

test("a stalled fetch falls back to a full page load", async () => {
  const page = await openReady("/");
  await holdHxRequests(page, "*/projects/*", () => {}); // never answered
  await click(page, 'header nav a[href="/projects/"]');
  await page.waitFor(
    `location.pathname === "/projects/" && document.readyState === "complete" && window.__pressDebug && __pressDebug.nav && __pressDebug.nav.swaps === 0 && __pressDebug.ready`,
    15000
  );
  assert.equal(await page.eval("document.title"), "Projects — Joel Cuthriell");
  await page.close();
});

test("back during a slow fetch shows the page in the address bar", async () => {
  const page = await openReady("/");
  await click(page, 'header nav a[href="/resume/"]');
  await waitForSwap(page, "/resume/");
  await page.waitFor("__pressDebug.idle", 8000);
  await holdHxRequests(page, "*/projects/*", (p) =>
    setTimeout(() => page.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}), 1500)
  );
  await page.eval(`window.__req = 0; document.body.addEventListener("htmx:beforeRequest", () => window.__req++)`);
  await click(page, 'header nav a[href="/projects/"]');
  await page.waitFor("window.__req >= 1", 4000); // lifted; request in flight
  await sleep(150);
  await page.eval("history.back()");
  await sleep(3000); // past the held response
  await page.waitFor("!__pressDebug.nav.busy", 8000);
  const r = await page.eval(`({
    path: location.pathname,
    title: document.title,
    home: Boolean(document.querySelector('main [data-cms-rich="home.hero.headline"]')),
    current: Array.from(document.querySelectorAll('header nav a[aria-current="page"]')).map((a) => a.getAttribute("href")),
  })`);
  assert.deepEqual(r, { path: "/", title: "Joel Cuthriell — UI/UX Design & Engineering", home: true, current: ["/"] });
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

// When each new ink element first leaves "pending", and the scroll then.
const PRINT_TRACE = `window.__trace = [];
  document.addEventListener("htmx:afterSwap", () => {
    const t0 = performance.now();
    new MutationObserver((muts) => {
      for (const m of muts) {
        const el = m.target;
        if (el.__seen || el.getAttribute(m.attributeName) === "pending") continue;
        el.__seen = true;
        const r = el.getBoundingClientRect();
        window.__trace.push({ t: performance.now() - t0, y: Math.round(scrollY), top: r.top + scrollY, onScreen: r.top < innerHeight && r.bottom > 0 });
      }
    }).observe(document.querySelector("main"), { subtree: true, attributes: true, attributeFilter: ["data-ink-text", "data-ink-bg", "data-ink-state"] });
  }, true);`;

test("from deep scroll the new page lands settled at the top behind the blotter", async () => {
  for (const [sel, to] of [['footer a[href="/resume/"]', "/resume/"], ['header nav a[href="/projects/"]', "/projects/"]]) {
    const page = await openReady("/", { preload: PRINT_TRACE });
    await page.eval("window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })");
    await sleep(50);
    await page.waitFor("__pressDebug.idle", 8000);
    await click(page, sel);
    await waitForSwap(page, to);
    await sleep(50);
    await page.waitFor("__pressDebug.idle", 8000);
    const trace = await page.eval("window.__trace");
    const top = trace.filter((e) => e.top < 900).sort((a, b) => a.top - b.top);
    assert.ok(top.length >= 3, `${to}: expected on-screen items, saw ${top.length}`);
    assert.deepEqual(top.filter((e) => e.y !== 0).map((e) => e.y), [], `${to}: settling began before scroll to top`);
    assert.equal(await page.eval("__pressDebug.blotter.active"), false, `${to}: blotter dismissed cleanly`);
    assertInked(resting(await snap(page)), `${to}: top spread inked after blotter sweep`);
    await page.close();
  }
});

test("back does not scroll the page being left", async () => {
  const page = await openReady("/");
  await page.eval("window.scrollTo({ top: 2000, behavior: 'instant' })");
  await sleep(100);
  await page.waitFor("__pressDebug.idle", 6000);
  await click(page, 'footer a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("__pressDebug.idle", 8000);
  await page.eval(`window.__ys = [];
    (function loop() { requestAnimationFrame(() => {
      if (document.querySelector('main [data-cms-rich="projects.header.title"]')) { window.__ys.push(Math.round(scrollY)); loop(); }
    }); })();
    history.back();`);
  await waitForSwap(page, "/", 2);
  const ys = await page.eval("window.__ys");
  assert.ok(Math.max(...ys) <= 2, `the old page scrolled to ${Math.max(...ys)} while lifting`);
  await page.close();
});

test("a swap moves focus to the new page heading", async () => {
  for (const reduce of [false, true]) {
    let page;
    if (reduce) {
      page = await browser.open("/");
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await page.send("Page.reload");
      await sleep(300);
      await page.waitFor(`document.readyState === "complete" && window.htmx && window.__pressDebug && __pressDebug.nav`, 8000);
    } else {
      page = await openReady("/");
    }
    await click(page, 'header nav a[href="/projects/"]');
    await waitForSwap(page, "/projects/");
    const r = await page.eval(`({
      tag: document.activeElement.tagName,
      inMain: document.querySelector("main").contains(document.activeElement),
      y: Math.round(scrollY),
    })`);
    assert.deepEqual(r, { tag: "H1", inMain: true, y: 0 }, reduce ? "reduced motion" : "ink");
    await page.close();
  }
});

test("navigating away from resume never flashes white paper-light divs", async () => {
  const page = await openReady("/resume/");
  const frames = [];
  page.on("Page.screencastFrame", (p) => {
    page.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
    frames.push(p.data);
  });
  await page.send("Page.startScreencast", {
    format: "png",
    everyNthFrame: 1,
    maxWidth: 640,
    maxHeight: 450,
  });
  await click(page, 'header nav a[href="/"]');
  await waitForSwap(page, "/");
  await sleep(150);
  await page.send("Page.stopScreencast");

  const counts = await page.eval(`(async (b64List) => {
    const out = [];
    for (const b64 of b64List) {
      const bm = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
      const c = new OffscreenCanvas(bm.width, bm.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bm, 0, 0);
      const d = ctx.getImageData(90, 65, 460, 370).data;
      let light = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] >= 239 && d[i + 1] >= 233 && d[i + 2] >= 220) light++;
      }
      out.push(light);
    }
    return out;
  })(${JSON.stringify(frames)})`);

  assert.ok(counts.length >= 6, `expected screencast frames, saw ${counts.length}`);
  const flashes = [];
  for (let i = 1; i < counts.length; i++) {
    if (counts[i] > counts[i - 1] + 80) {
      flashes.push([i, counts[i - 1], counts[i]]);
    }
  }
  assert.deepEqual(flashes, [], `white resume div flashed during blotter sweep: ${JSON.stringify(flashes)}`);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

test("Cloudflare-obfuscated emails decode after an htmx swap", async () => {
  const page = await openReady("/");
  await holdHxRequests(page, "*/projects/*", async (p) => {
    const html = await (await fetch(p.request.url)).text();
    const obf = html
      .replaceAll('href="mailto:joel@cuthriell.com"', 'href="/cdn-cgi/l/email-protection#c5afaaa0a985a6b0b1adb7aca0a9a9eba6aaa8"')
      .replaceAll(">joel@cuthriell.com<", '><span class="__cf_email__" data-cfemail="670d08020b270412130f150e020b0b4904080a">[email&#160;protected]</span><');
    await page.send("Fetch.fulfillRequest", {
      requestId: p.requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
      body: Buffer.from(obf).toString("base64"),
    }).catch(() => {});
  });
  await click(page, 'header nav a[href="/projects/"]');
  await waitForSwap(page, "/projects/");
  await page.waitFor("__pressDebug.idle", 8000);
  const res = await page.eval(`(() => {
    const links = Array.from(document.querySelectorAll('main a[data-cms="global.email"]'));
    return {
      hrefs: links.map((a) => a.getAttribute("href")),
      texts: links.map((a) => a.textContent.trim()),
      remainingCf: document.querySelectorAll("main [data-cfemail], main a[href*='email-protection']").length,
    };
  })()`);
  assert.deepEqual(res.hrefs, ["mailto:joel@cuthriell.com"]);
  assert.deepEqual(res.texts, ["joel@cuthriell.com"]);
  assert.equal(res.remainingCf, 0);
  assert.deepEqual(page.exceptions, []);
  await page.close();
});

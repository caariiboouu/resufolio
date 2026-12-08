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

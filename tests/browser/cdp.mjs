// Minimal headless-Chrome driver over the DevTools Protocol, using Node's
// built-in WebSocket and http — no dependencies. Serves site/ statically.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CHROME =
  process.env.CHROME ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].find((p) => existsSync(p)) ||
  "google-chrome";
const SITE = resolve(fileURLToPath(new URL("../../site/", import.meta.url)));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = normalize(join(SITE, p));
    if (!file.startsWith(SITE)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      const type = TYPES[extname(file)] || "application/octet-stream";
      // Byte ranges, as Cloudflare serves them: without them Chrome can't
      // pause a preload="metadata" video and resume it later, so each one
      // pins one of the six HTTP/1.1 sockets and starves the page.
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
      if (range && (range[1] || range[2])) {
        const size = body.length;
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
          res.writeHead(416, { "content-range": `bytes */${size}` }).end();
          return;
        }
        res.writeHead(206, {
          "content-type": type,
          "accept-ranges": "bytes",
          "content-range": `bytes ${start}-${end}/${size}`,
          "content-length": end - start + 1,
        });
        res.end(body.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": body.length });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

class Page {
  constructor(ws, targetId, port) {
    this.ws = ws;
    this.targetId = targetId;
    this.port = port;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.exceptions = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        if (msg.method === "Runtime.exceptionThrown") {
          const d = msg.params.exceptionDetails;
          this.exceptions.push(d.exception?.description || d.text);
        }
        (this.listeners.get(msg.method) || []).forEach((fn) => fn(msg.params));
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    this.listeners.set(method, [...(this.listeners.get(method) || []), fn]);
  }

  once(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), timeoutMs);
      const list = this.listeners.get(method) || [];
      const fn = (params) => {
        clearTimeout(t);
        this.listeners.set(method, (this.listeners.get(method) || []).filter((f) => f !== fn));
        resolve(params);
      };
      list.push(fn);
      this.listeners.set(method, list);
    });
  }

  // Test-only: runs test-authored expressions inside the headless page via
  // CDP Runtime.evaluate (not JS eval in Node; never fed external input).
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  }

  async waitFor(expression, timeoutMs = 5000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      let ok = false;
      try {
        ok = await this.eval(`Boolean(${expression})`);
      } catch {
        ok = false;
      }
      if (ok) return;
      if (Date.now() > end) throw new Error(`waitFor timed out: ${expression}`);
      await sleep(50);
    }
  }

  scrollTo(y) {
    return this.eval(`window.scrollTo({ top: ${y}, behavior: "instant" })`);
  }

  resize(width, height, deviceScaleFactor = 1, mobile = false) {
    return this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile,
    });
  }

  async close() {
    try {
      await fetch(`http://127.0.0.1:${this.port}/json/close/${this.targetId}`);
    } catch {}
    this.ws.close();
  }
}

export async function launchBrowser({ width = 1280, height = 900, args = [] } = {}) {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userDir = await mkdtemp(join(tmpdir(), "press-cdp-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      `--window-size=${width},${height}`,
      ...args,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let port = 0;
  const portFile = join(userDir, "DevToolsActivePort");
  for (let i = 0; i < 200 && !port; i++) {
    try {
      await stat(portFile);
      port = Number((await readFile(portFile, "utf8")).split("\n")[0]);
    } catch {
      await sleep(50);
    }
  }
  if (!port) throw new Error("Chrome did not start (no DevToolsActivePort)");

  // delayUrls: [{ match: "substring", ms }] holds matching requests for ms.
  async function open(path, { preload, blockUrls, delayUrls, width: w, height: h, dpr, mobile } = {}) {
    const target = await (
      await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })
    ).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      ws.addEventListener("open", r, { once: true });
      ws.addEventListener("error", j, { once: true });
    });
    const page = new Page(ws, target.id, port);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.resize(w || width, h || height, dpr || 1, Boolean(mobile));
    if (preload) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: preload });
    if (blockUrls) {
      await page.send("Network.enable");
      await page.send("Network.setBlockedURLs", { urls: blockUrls });
    }
    if (delayUrls) {
      // Hold matching requests (e.g. plate images) for a fixed time, so the
      // rest of the page loads normally while those arrive late.
      page.on("Fetch.requestPaused", (p) => {
        const rule = delayUrls.find((d) => p.request.url.includes(d.match));
        setTimeout(
          () => page.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}),
          rule ? rule.ms : 0
        );
      });
      await page.send("Fetch.enable", {
        patterns: delayUrls.map((d) => ({ urlPattern: `*${d.match}*` })),
      });
    }
    const loaded = page.once("Page.loadEventFired");
    await page.send("Page.navigate", { url: base + path });
    await loaded;
    return page;
  }

  async function close() {
    chrome.kill("SIGTERM");
    await new Promise((r) => server.close(r));
    await sleep(200);
    await rm(userDir, { recursive: true, force: true });
  }

  return { open, close, base };
}

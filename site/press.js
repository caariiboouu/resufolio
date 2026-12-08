/* ==========================================================================
   press.js — XIV-inspired paper & ink engine, bound to scroll position.
     • Each animated element (text, dark block, woodcut plate) has an ink
       level `vis` in [0,1] that is a pure function of where it sits on
       screen (math in ink-math.js): it bleeds in across the bottom band and
       evaporates across the top band, reversing exactly when you scroll back.
     • One RAF loop eases every `vis` toward its target and sleeps when idle.
     • Plates/blocks render through one fixed-size offscreen WebGL1 canvas
       (viewport + scissor sub-rect blits); text through a recycled pool of
       pre-baked-grain SVG filters. Mid-ink elements hold a canvas/filter;
       fully inked or blank ones hold nothing.
   ========================================================================== */

(function () {
  "use strict";

  const reducedMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const docEl = document.documentElement;
  if (reducedMotion) {
    docEl.classList.remove("press-boot", "press-ready");
    return;
  }

  docEl.classList.add("press-ready");

  // =========================================================================
  // 1. SINGLE FIXED-SIZE OFFSCREEN WEBGL1 ENGINE (ZERO FRAMEBUFFER CHURN)
  // =========================================================================

  const GL_SIZE = 512;

  const VERT_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // 5-tap optimized XIV cardInkSaturate + cardInkEvaporate
  const PLATE_FRAG_SRC = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform vec2 uTexel;
    uniform float uProgress;
    uniform float uSeed;
    uniform float uIsDark;
    uniform float uMode;
    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float valueNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
    }

    // 5-tap diagonal ring (44% fewer texture fetches than 9-tap, identical thickness read)
    float localDensity(vec2 uv, float radiusPx) {
      vec2 r = uTexel * radiusPx * 0.7071;
      float sum = texture2D(uTex, uv).a;
      sum += texture2D(uTex, uv + vec2( r.x,  r.y)).a;
      sum += texture2D(uTex, uv + vec2(-r.x,  r.y)).a;
      sum += texture2D(uTex, uv + vec2( r.x, -r.y)).a;
      sum += texture2D(uTex, uv + vec2(-r.x, -r.y)).a;
      return sum * 0.2;
    }

    void main() {
      vec4 base = texture2D(uTex, vUv);
      float n1 = valueNoise(vUv * 42.0 + uSeed);
      float n2 = valueNoise(vUv * 112.0 + uSeed * 1.7) * 0.45;
      float density = localDensity(vUv, 4.2);
      float edge = 0.065;

      if (uMode > 0.5) {
        if (base.a < 0.015) { gl_FragColor = vec4(0.0); return; }
        float p = clamp(uProgress, 0.0, 1.0);
        float radial = (0.5 - length(vUv - vec2(0.5))) * 0.20;
        float t = clamp(mix(0.08, 0.80, density) + radial + 0.16 * (n1 + n2), 0.05, 0.94);
        float keep = 1.0 - smoothstep(t - edge, t + edge, p);
        float outAlpha = base.a * keep * (1.0 - 0.30 * p);
        gl_FragColor = vec4(base.rgb * outAlpha, outAlpha);
        return;
      }

      float q = clamp(uProgress, 0.0, 1.0);
      float bleedPx = 3.4 * (1.0 - q) * (1.0 - q * 0.35);
      vec3 bleedRgb = base.rgb;
      float bleedAlpha = base.a;

      // 5-tap capillary bleed blur (skipped cleanly once ink is nearly dry)
      if (bleedPx >= 0.25) {
        vec2 br = uTexel * bleedPx;
        vec3 cSum = base.rgb * base.a;
        float aSum = base.a;
        vec4 t;
        t = texture2D(uTex, vUv + vec2( br.x,  0.0)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2(-br.x,  0.0)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2( 0.0,  br.y)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2( 0.0, -br.y)); cSum += t.rgb * t.a; aSum += t.a;
        bleedAlpha = aSum * 0.2;
        bleedRgb = aSum > 0.001 ? (cSum / aSum) : base.rgb;
      }

      if (base.a < 0.015 && bleedAlpha < 0.015) { gl_FragColor = vec4(0.0); return; }

      float radial = length(vUv - vec2(0.5)) * 0.24;
      float threshold = clamp(mix(0.72, 0.09, density) + radial + 0.16 * (n1 + n2), 0.05, 0.94);
      float appear = smoothstep(threshold - edge, threshold + edge, q);

      float peak = 0.18 * 4.0 * q * (1.0 - q);
      vec3 rgb = bleedRgb;
      if (uIsDark > 0.5) {
        rgb = mix(rgb, min(rgb * 1.12 + 0.04, vec3(1.0)), peak);
      } else {
        rgb = rgb * (1.0 - peak);
      }

      float outAlpha = mix(bleedAlpha, base.a, smoothstep(0.65, 1.0, q)) * appear;
      gl_FragColor = vec4(rgb * outAlpha, outAlpha);
    }
  `;

  // Lightweight 2-octave GPU FBM cloud-mask ink soak/evaporate for solid blocks
  const BLOCK_FRAG_SRC = `
    precision mediump float;
    uniform vec2 uSize;
    uniform vec2 uCssSize;
    uniform float uRadius;
    uniform float uProgress;
    uniform float uSeed;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    uniform vec3 uBorderCol;
    uniform float uBorderAlpha;
    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
        mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    float sdRoundBox(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + vec2(r);
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    void main() {
      float q = clamp(uProgress, 0.0, 1.0);
      if (q <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec2 px = vUv * uCssSize;
      vec2 center = px - uCssSize * 0.5;
      vec2 nc = px * vec2(0.0145, 0.0185) + vec2(uSeed, uSeed * 0.63);
      float n1 = vnoise(nc);
      float n2 = vnoise(nc * 2.15 + vec2(7.1, 3.4));
      float cloud = n1 * 0.68 + n2 * 0.32;

      float inv = 1.0 - q;
      float wobble = (cloud - 0.5) * 14.0 * inv;
      float d = sdRoundBox(center, uCssSize * 0.5 - vec2(1.0), uRadius) + wobble;
      float shape = 1.0 - smoothstep(-1.0, 1.0 + 3.0 * inv, d);
      if (shape <= 0.002) { gl_FragColor = vec4(0.0); return; }

      float thresh = mix(1.02, -0.12, q);
      float feather = mix(0.22, 0.045, q);
      float mask = smoothstep(thresh - feather, thresh + feather, cloud);

      float alpha = shape * mask;
      if (alpha <= 0.003) { gl_FragColor = vec4(0.0); return; }

      vec3 col = mix(uColorA, uColorB, clamp(vUv.x * 0.55 + vUv.y * 0.45, 0.0, 1.0));
      float wet = 4.0 * q * inv;
      col *= (1.0 - 0.07 * wet);

      float border = smoothstep(-2.0, -0.4, d) * shape * uBorderAlpha * smoothstep(0.45, 0.95, q);
      col = mix(col, uBorderCol, border);

      gl_FragColor = vec4(col * alpha, alpha);
    }
  `;

  let sharedGL = null;
  let glInitDone = false;

  function getSharedGL() {
    if (glInitDone) return sharedGL;
    glInitDone = true;

    const canvas = document.createElement("canvas");
    canvas.width = GL_SIZE;
    canvas.height = GL_SIZE;

    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) return null;

    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    }

    function link(vsSrc, fsSrc) {
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
      return p;
    }

    const plateProg = link(VERT_SRC, PLATE_FRAG_SRC);
    const blockProg = link(VERT_SRC, BLOCK_FRAG_SRC);
    if (!plateProg || !blockProg) return null;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);

    const plateLoc = {
      aPos: gl.getAttribLocation(plateProg, "aPos"),
      uTexel: gl.getUniformLocation(plateProg, "uTexel"),
      uProgress: gl.getUniformLocation(plateProg, "uProgress"),
      uSeed: gl.getUniformLocation(plateProg, "uSeed"),
      uIsDark: gl.getUniformLocation(plateProg, "uIsDark"),
      uMode: gl.getUniformLocation(plateProg, "uMode"),
    };

    const blockLoc = {
      aPos: gl.getAttribLocation(blockProg, "aPos"),
      uSize: gl.getUniformLocation(blockProg, "uSize"),
      uCssSize: gl.getUniformLocation(blockProg, "uCssSize"),
      uRadius: gl.getUniformLocation(blockProg, "uRadius"),
      uProgress: gl.getUniformLocation(blockProg, "uProgress"),
      uSeed: gl.getUniformLocation(blockProg, "uSeed"),
      uColorA: gl.getUniformLocation(blockProg, "uColorA"),
      uColorB: gl.getUniformLocation(blockProg, "uColorB"),
      uBorderCol: gl.getUniformLocation(blockProg, "uBorderCol"),
      uBorderAlpha: gl.getUniformLocation(blockProg, "uBorderAlpha"),
    };

    sharedGL = {
      canvas,
      gl,
      buf,
      plateProg,
      plateLoc,
      blockProg,
      blockLoc,
      texCache: new WeakMap(),
    };
    return sharedGL;
  }

  function getPlateTexture(ctx, img) {
    let tex = ctx.texCache.get(img);
    if (tex) return tex;
    const { gl } = ctx;
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    } catch (_err) {
      gl.deleteTexture(tex);
      return null;
    }
    ctx.texCache.set(img, tex);
    return tex;
  }

  // =========================================================================
  // 2. INK ITEMS & RENDERERS — draw whatever ink level (vis) scroll dictates
  // =========================================================================
  // InkItem = { el, kind: "plate" | "block" | "text", box (element measured),
  //   pinned, seed, vis, target, phase: "in" | "out", phaseOverride, intro, res, state,
  //   drawn: { vis, phase } }
  // 0 < vis < 1 holds a display canvas (plates, blocks) or a pooled SVG filter
  // (text); vis 0 and 1 release it and show nothing / the crisp element.

  const M = window.PressInkMath;
  let items = [];

  function getBlockPalette(bgEl) {
    const parent = bgEl.parentElement;
    if (parent && parent.matches(".plate-paper, .project, .resume-panel")) {
      return {
        colA: [0.949, 0.925, 0.878],
        colB: [0.933, 0.906, 0.851],
        border: [0.098, 0.098, 0.094],
        borderAlpha: 0.24,
        radius: 10,
      };
    }
    if (parent && parent.matches("header.site-header")) {
      return {
        colA: [0.09, 0.09, 0.086],
        colB: [0.102, 0.102, 0.098],
        border: [0.929, 0.898, 0.831],
        borderAlpha: 0.12,
        radius: 0,
      };
    }
    return {
      colA: [0.102, 0.102, 0.098],
      colB: [0.133, 0.133, 0.125],
      border: [0.929, 0.898, 0.831],
      borderAlpha: 0.14,
      radius: 10,
    };
  }

  // The look being drawn: a running replay overrides the position-derived phase.
  const phaseOf = (item) => item.phaseOverride || item.phase;
  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const plateImg = (item) => item.el.querySelector(".ink-stage img");

  // Writes the data-ink-* attribute the CSS keys off (and, for plates, the
  // image's opacity) only when it actually changes.
  function setState(item, state) {
    if (item.state === state) return;
    item.state = state;
    if (item.kind === "text") {
      item.el.setAttribute("data-ink-text", state);
    } else if (item.kind === "block") {
      item.el.setAttribute("data-ink-bg", state);
    } else {
      item.el.setAttribute("data-ink-state", state);
      const img = plateImg(item);
      if (img) img.style.opacity = state === "done" ? "1" : "0";
    }
  }

  function acquireInk(item) {
    if (item.kind === "text") {
      const filter = acquireTextInkFilter();
      item.el.style.willChange = "filter";
      item.el.style.filter = `url(#${filter.id})`;
      item.res = { filter, isDark: isOnDarkStock(item.el) };
      return true;
    }

    const ctx = getSharedGL();
    if (!ctx) return false;
    const rect = item.box.getBoundingClientRect();
    let w, h, extra;
    if (item.kind === "plate") {
      const img = plateImg(item);
      const tex = img && img.complete && img.naturalWidth > 0 && getPlateTexture(ctx, img);
      if (!tex) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
      w = clampInt((rect.width || 320) * dpr, 64, GL_SIZE);
      h = clampInt((rect.height || 320) * dpr, 64, GL_SIZE);
      extra = { tex, isDark: item.el.dataset.stock === "dark" ? 1 : 0 };
    } else {
      // Compact GPU buffer (<= 360x220): ~9x fewer fragments while soaking.
      const cssW = Math.max(80, rect.width || 400);
      const cssH = Math.max(48, rect.height || 160);
      const scale = Math.min(0.4, 360 / cssW, 220 / cssH);
      w = clampInt(cssW * scale, 64, GL_SIZE);
      h = clampInt(cssH * scale, 36, GL_SIZE);
      extra = { cssW, cssH, pal: getBlockPalette(item.el) };
    }

    const canvas = document.createElement("canvas");
    canvas.className = item.kind === "plate" ? "ink-canvas" : "ink-bg-canvas";
    canvas.width = w;
    canvas.height = h;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return false;
    if (item.kind === "plate") item.box.appendChild(canvas);
    else item.box.insertBefore(canvas, item.el.nextSibling);
    item.res = Object.assign({ ctx, canvas, ctx2d, w, h }, extra);
    return true;
  }

  function releaseInk(item) {
    const res = item.res;
    if (!res) return;
    item.res = null;
    if (item.kind === "text") {
      item.el.style.filter = "";
      item.el.style.willChange = "";
      res.filter.release();
    } else if (res.canvas.parentNode) {
      res.canvas.parentNode.removeChild(res.canvas);
    }
    item.drawn.vis = -1;
    item.drawn.phase = "";
  }

  function drawInk(item) {
    const res = item.res;
    const v = item.vis;
    const out = phaseOf(item) === "out";

    if (item.kind === "text") {
      res.filter.update(out ? 1 - v : v, out ? "out" : "in", res.isDark);
      return;
    }

    // Render into the fixed-size shared WebGL canvas's bottom-left sub-rect,
    // then blit that sub-rect (top-down canvas rows GL_SIZE-h..GL_SIZE).
    const { gl, buf } = res.ctx;
    gl.viewport(0, 0, res.w, res.h);
    gl.scissor(0, 0, res.w, res.h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);

    if (item.kind === "plate") {
      const { plateProg, plateLoc: L } = res.ctx;
      gl.useProgram(plateProg);
      gl.enableVertexAttribArray(L.aPos);
      gl.vertexAttribPointer(L.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, res.tex);
      gl.uniform2f(L.uTexel, 1 / res.w, 1 / res.h);
      gl.uniform1f(L.uProgress, out ? 1 - v : v);
      gl.uniform1f(L.uSeed, item.seed);
      gl.uniform1f(L.uIsDark, res.isDark);
      gl.uniform1f(L.uMode, out ? 1 : 0);
    } else {
      const { blockProg, blockLoc: L } = res.ctx;
      const pal = res.pal;
      gl.useProgram(blockProg);
      gl.enableVertexAttribArray(L.aPos);
      gl.vertexAttribPointer(L.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uSize, res.w, res.h);
      gl.uniform2f(L.uCssSize, res.cssW, res.cssH);
      gl.uniform1f(L.uRadius, pal.radius);
      gl.uniform1f(L.uProgress, v);
      gl.uniform1f(L.uSeed, item.seed);
      gl.uniform3fv(L.uColorA, pal.colA);
      gl.uniform3fv(L.uColorB, pal.colB);
      gl.uniform3fv(L.uBorderCol, pal.border);
      gl.uniform1f(L.uBorderAlpha, pal.borderAlpha);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    res.ctx2d.clearRect(0, 0, res.w, res.h);
    res.ctx2d.drawImage(res.ctx.canvas, 0, GL_SIZE - res.h, res.w, res.h, 0, 0, res.w, res.h);
  }

  function applyInk(item) {
    const v = item.vis;
    if (v <= 0 || v >= 1) {
      // Release before setState so a plate's image appears in the same frame
      // its canvas leaves (no blank handoff).
      releaseInk(item);
      setState(item, v >= 1 ? "done" : "pending");
      return;
    }
    if (!item.res && !acquireInk(item)) {
      // No WebGL (or plate image not decoded yet): snap instead of animating.
      setState(item, v >= 0.5 ? "done" : "pending");
      return;
    }
    const phase = phaseOf(item);
    setState(item, phase === "out" ? "evaporating" : "bleeding");
    if (item.drawn.vis !== v || item.drawn.phase !== phase) {
      drawInk(item);
      item.drawn.vis = v;
      item.drawn.phase = phase;
    }
  }

  // =========================================================================
  // 3. RECYCLED POOL OF PRE-BAKED-NOISE SVG TEXT FILTERS (ZERO DOM CHURN)
  // =========================================================================

  const SVG_NS = "http://www.w3.org/2000/svg";
  let filterCounter = 0;
  let sharedSvgDefs = null;
  let grainDataUri = null;
  const freeFilterPool = [];

  function buildPrebakedGrainUri() {
    if (grainDataUri) return grainDataUri;
    const N = 128;
    const c = document.createElement("canvas");
    c.width = N;
    c.height = N;
    const ctx = c.getContext("2d");
    const imgData = ctx.createImageData(N, N);
    const d = imgData.data;

    function h2(ix, iy, p, salt) {
      const x = ((ix % p) + p) % p;
      const y = ((iy % p) + p) % p;
      let n = Math.imul(x + salt, 374761393) + Math.imul(y + salt * 3, 668265263);
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    }

    function periodicNoise(u, v, period, salt) {
      const x = u * period;
      const y = v * period;
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const a = h2(ix, iy, period, salt);
      const b = h2(ix + 1, iy, period, salt);
      const c0 = h2(ix, iy + 1, period, salt);
      const d0 = h2(ix + 1, iy + 1, period, salt);
      return a + (b - a) * sx + (c0 + (d0 - c0) * sx - (a + (b - a) * sx)) * sy;
    }

    for (let y = 0; y < N; y++) {
      const v = y / N;
      for (let x = 0; x < N; x++) {
        const u = x / N;
        const rx = periodicNoise(u, v, 8, 11) * 0.6 + periodicNoise(u, v, 16, 29) * 0.4;
        const gy = periodicNoise(u, v, 10, 47) * 0.6 + periodicNoise(u, v, 20, 71) * 0.4;
        const idx = (y * N + x) * 4;
        d[idx] = Math.round(rx * 255);
        d[idx + 1] = Math.round(gy * 255);
        d[idx + 2] = 128;
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    grainDataUri = c.toDataURL("image/png");
    return grainDataUri;
  }

  function ensureFilterDefs() {
    if (sharedSvgDefs) return sharedSvgDefs;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.style.cssText =
      "position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;";
    const defs = document.createElementNS(SVG_NS, "defs");
    svg.appendChild(defs);
    document.body.appendChild(svg);
    sharedSvgDefs = defs;
    return defs;
  }

  function acquireTextInkFilter() {
    if (freeFilterPool.length > 0) {
      return freeFilterPool.pop();
    }
    const defs = ensureFilterDefs();
    const id = `press-ink-f-${++filterCounter}`;
    const uri = buildPrebakedGrainUri();

    const filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", id);
    filter.setAttribute("x", "-3%");
    filter.setAttribute("y", "-10%");
    filter.setAttribute("width", "106%");
    filter.setAttribute("height", "120%");
    filter.setAttribute("color-interpolation-filters", "sRGB");

    const feImg = document.createElementNS(SVG_NS, "feImage");
    feImg.setAttribute("href", uri);
    feImg.setAttribute("width", "128");
    feImg.setAttribute("height", "128");
    feImg.setAttribute("result", "tileSrc");

    const tile = document.createElementNS(SVG_NS, "feTile");
    tile.setAttribute("in", "tileSrc");
    tile.setAttribute("result", "grain");

    const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
    disp.setAttribute("in", "SourceGraphic");
    disp.setAttribute("in2", "grain");
    disp.setAttribute("scale", "0");
    disp.setAttribute("xChannelSelector", "R");
    disp.setAttribute("yChannelSelector", "G");
    disp.setAttribute("result", "wicked");

    const blur = document.createElementNS(SVG_NS, "feGaussianBlur");
    blur.setAttribute("in", "wicked");
    blur.setAttribute("stdDeviation", "0");
    blur.setAttribute("result", "bled");

    const transfer = document.createElementNS(SVG_NS, "feComponentTransfer");
    transfer.setAttribute("in", "bled");

    const fR = document.createElementNS(SVG_NS, "feFuncR");
    const fG = document.createElementNS(SVG_NS, "feFuncG");
    const fB = document.createElementNS(SVG_NS, "feFuncB");
    const fA = document.createElementNS(SVG_NS, "feFuncA");

    [fR, fG, fB, fA].forEach((fn) => {
      fn.setAttribute("type", "linear");
      fn.setAttribute("slope", "1");
      fn.setAttribute("intercept", "0");
      transfer.appendChild(fn);
    });

    filter.appendChild(feImg);
    filter.appendChild(tile);
    filter.appendChild(disp);
    filter.appendChild(blur);
    filter.appendChild(transfer);
    defs.appendChild(filter);

    const last = { d: "", b: "", s: "", i: "", r: "" };

    return {
      id,
      update(progress, mode, isDark) {
        let dispScale, blurStd, alphaSlope, alphaIntercept, rgbSlope;
        if (mode === "in") {
          const q = progress;
          const inv = 1 - q;
          dispScale = 6.2 * inv * inv;
          blurStd = 2.5 * inv * (1 - q * 0.25);
          alphaSlope = 1 + 1.85 * Math.pow(inv, 0.85);
          alphaIntercept = -2.45 * Math.pow(inv, 1.35);
          const wet = 4 * q * inv;
          rgbSlope = isDark ? 1 + 0.14 * wet : 1 - 0.18 * wet;
        } else {
          const p = progress;
          dispScale = 5.4 * Math.pow(p, 0.85);
          blurStd = 1.85 * p;
          const lighten = 1 - 0.32 * p;
          alphaSlope = (1 + 2.0 * Math.pow(p, 0.75)) * lighten;
          alphaIntercept = -2.65 * Math.pow(p, 1.15);
          rgbSlope = isDark ? 1 - 0.15 * p : 1 + 0.12 * p;
        }

        const dStr = dispScale < 0.18 ? "0" : dispScale.toFixed(1);
        const bStr = blurStd < 0.12 ? "0" : blurStd.toFixed(1);
        const sStr = alphaSlope.toFixed(2);
        const iStr = alphaIntercept.toFixed(2);
        const rStr = Math.abs(rgbSlope - 1) < 0.015 ? "1" : rgbSlope.toFixed(2);

        if (dStr !== last.d) { disp.setAttribute("scale", dStr); last.d = dStr; }
        if (bStr !== last.b) { blur.setAttribute("stdDeviation", bStr); last.b = bStr; }
        if (sStr !== last.s) { fA.setAttribute("slope", sStr); last.s = sStr; }
        if (iStr !== last.i) { fA.setAttribute("intercept", iStr); last.i = iStr; }
        if (rStr !== last.r) {
          fR.setAttribute("slope", rStr);
          fG.setAttribute("slope", rStr);
          fB.setAttribute("slope", rStr);
          last.r = rStr;
        }
      },
      release() {
        freeFilterPool.push(this);
      },
    };
  }

  function isOnDarkStock(el) {
    return Boolean(
      el.closest(".plate-dark, .pillars-band, .rd-card, header.site-header")
    );
  }

  // =========================================================================
  // 4. SCROLL-BOUND ENGINE — one RAF loop eases each vis toward its target
  // =========================================================================

  const dbg = (window.__pressDebug = {
    ready: false,
    idle: true,
    gate: null,
    snapshot() {
      return items.map((item) => {
        const r = item.box.getBoundingClientRect();
        return {
          kind: item.kind,
          pinned: item.pinned,
          vis: item.vis,
          target: item.target,
          phase: item.phase,
          hasRes: Boolean(item.res),
          top: r.top,
          bottom: r.bottom,
        };
      });
    },
  });

  // Load intro: per-kind durations (~1.5x the old timed animations).
  const INTRO_MS = { text: 1400, block: 1300, plate: 1700 };
  // Plate click: evaporate from the current ink level, rest on blank paper,
  // then bleed back in with the intro duration.
  const DEINK_MS = 900;
  const BLANK_HOLD_MS = 150;

  // Resolves once fonts are loaded and every plate image is decoded (a failed
  // image counts as settled), or after capMs so a slow asset never leaves the
  // page blank.
  function whenReady(capMs = 2500) {
    const imgs = Array.from(document.querySelectorAll(".ink-plate .ink-stage img"));
    let platesDecoded = 0;
    let timedOut = false;
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    const plates = imgs.map((img) =>
      (img.decode ? img.decode() : Promise.resolve()).then(
        () => { platesDecoded += 1; },
        () => {}
      )
    );
    const cap = new Promise((resolve) =>
      setTimeout(() => { timedOut = true; resolve(); }, capMs)
    );
    return Promise.race([Promise.all([fonts, ...plates]), cap]).then(() => ({
      fontsLoaded: !document.fonts || document.fonts.status === "loaded",
      platesDecoded,
      platesTotal: imgs.length,
      timedOut,
    }));
  }

  // Inks `list` in from blank, staggered in list order; scroll position still
  // caps how far each one goes (see effectiveTarget).
  function startIntro(list, staggerMs) {
    const now = performance.now();
    list.forEach((item, i) => {
      item.vis = 0;
      applyInk(item);
      item.intro = { start: now + i * staggerMs, from: 0, outDur: 0, hold: 0, dur: INTRO_MS[item.kind] };
    });
    wake();
  }

  function replayInk(item) {
    item.intro = {
      start: performance.now(),
      from: item.vis,
      outDur: DEINK_MS,
      hold: BLANK_HOLD_MS,
      dur: INTRO_MS[item.kind],
    };
    wake();
  }

  function onScreenByTop() {
    const vh = window.innerHeight;
    return items
      .map((item) => ({ item, r: item.box.getBoundingClientRect() }))
      .filter(({ item, r }) => item.target > 0 && r.bottom > 0 && r.top < vh)
      .sort((a, b) => a.r.top - b.r.top)
      .map(({ item }) => item);
  }

  // Reads every item's rect and sets its target ink level + phase. Items more
  // than half a viewport off screen snap to 0 and drop their canvas/filter.
  function measure() {
    const vh = window.innerHeight;
    const scrollY = window.scrollY;
    const maxScroll = Math.max(0, docEl.scrollHeight - vh);
    for (const item of items) {
      if (item.pinned) {
        item.target = 1;
        continue;
      }
      const r = item.box.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        item.target = item.vis = 1; // not rendered (display: none)
        applyInk(item);
        continue;
      }
      if (r.bottom < -0.5 * vh || r.top > 1.5 * vh) {
        item.target = 0;
        if (item.vis !== 0 || item.res) {
          item.vis = 0;
          applyInk(item);
        }
        continue;
      }
      const t = M.inkTarget(r.top, r.bottom, vh, scrollY, maxScroll);
      item.target = t.vis;
      item.phase = t.phase;
    }
  }

  function effectiveTarget(item, now) {
    const intro = item.intro;
    if (!intro) return item.target;
    const t = now - intro.start;
    if (t < intro.outDur) {
      return Math.min(item.target, intro.from * (1 - M.introClock(t, intro.outDur)));
    }
    if (t < intro.outDur + intro.hold) return 0;
    return Math.min(item.target, M.introClock(t - intro.outDur - intro.hold, intro.dur));
  }

  let rafId = 0;
  let lastNow = 0;
  let measureQueued = false;

  function wake() {
    if (rafId) return;
    dbg.idle = false;
    rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    rafId = 0;
    if (measureQueued) {
      measureQueued = false;
      measure();
    }
    const dt = lastNow ? Math.min(64, now - lastNow) : 16.7;
    lastNow = now;

    let busy = false;
    for (const item of items) {
      const intro = item.intro;
      if (intro) {
        const t = now - intro.start;
        if (t >= intro.outDur + intro.hold + intro.dur) {
          item.intro = null;
          item.phaseOverride = null;
        } else {
          busy = true;
          item.phaseOverride = t < intro.outDur ? "out" : "in";
        }
      }
      const eff = effectiveTarget(item, now);
      if (item.vis !== eff) {
        item.vis = item.intro ? eff : M.smoothToward(item.vis, eff, dt);
        applyInk(item);
        if (item.vis !== eff) busy = true;
      } else if (item.res && item.drawn.phase !== phaseOf(item)) {
        applyInk(item);
      }
    }

    if (busy || measureQueued) {
      rafId = requestAnimationFrame(tick);
    } else {
      lastNow = 0;
      dbg.idle = true;
    }
  }

  function onViewportChange() {
    measureQueued = true;
    wake();
  }

  function makeItem(el, kind, box, seed) {
    return {
      el,
      kind,
      box,
      pinned: Boolean(el.closest("header.site-header")),
      seed,
      vis: 0,
      target: 0,
      phase: "in",
      phaseOverride: null,
      intro: null,
      res: null,
      state: null,
      drawn: { vis: -1, phase: "" },
    };
  }

  function buildItems() {
    const list = [];
    document.querySelectorAll(".ink-bg").forEach((el, i) => {
      if (el.parentElement) list.push(makeItem(el, "block", el.parentElement, i * 9.1 + 7.1));
    });
    document.querySelectorAll(".ink-plate").forEach((el, i) => {
      const stage = el.querySelector(".ink-stage");
      if (stage && stage.querySelector("img")) {
        list.push(makeItem(el, "plate", stage, (i + 1) * 13.7 + 7.3));
      }
    });
    document.querySelectorAll(".ink-text, .ink-reveal").forEach((el, i) => {
      list.push(makeItem(el, "text", el, i));
    });
    return list;
  }

  function startPress() {
    const ctx = getSharedGL();
    buildPrebakedGrainUri();
    items = buildItems();
    items.forEach((item) => {
      setState(item, "pending");
      // Upload decoded plate textures now so the first ink frame doesn't stall.
      if (ctx && item.kind === "plate") {
        const img = plateImg(item);
        if (img && img.complete && img.naturalWidth > 0) getPlateTexture(ctx, img);
      }
    });

    docEl.classList.remove("press-boot");

    window.addEventListener("scroll", onViewportChange, { passive: true });
    window.addEventListener("resize", onViewportChange, { passive: true });

    const reinkBtn = document.querySelector("[data-reink-all]");
    if (reinkBtn) {
      reinkBtn.addEventListener("click", () => {
        measure();
        startIntro(onScreenByTop(), 65);
      });
    }
    items.forEach((item) => {
      if (item.kind !== "plate") return;
      item.box.addEventListener("click", () => replayInk(item));
    });

    measure();
    startIntro(onScreenByTop(), 90);
    dbg.ready = true;
  }

  function boot() {
    whenReady().then((gate) => {
      dbg.gate = gate;
      requestAnimationFrame(startPress);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

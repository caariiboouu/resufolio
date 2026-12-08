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

  // Page navigation works with or without ink: htmx swaps <main>, and the
  // ink engine below registers how to lift and print around the swap.
  const navHooks = { leave: null, enter: null };
  installNav(navHooks);

  // Without the math (ink-math.js failed to load) nothing can ink, so the
  // page shows as plain print rather than staying blank.
  if (reducedMotion || !window.PressInkMath) {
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
      float n1 = valueNoise(vUv * 15.0 + uSeed);
      float n2 = valueNoise(vUv * 46.0 + uSeed * 1.7) * 0.45;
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
    if (!plateProg) return null;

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

    sharedGL = {
      canvas,
      gl,
      buf,
      plateProg,
      plateLoc,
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
  // 0 < vis < 1 holds a display canvas (desktop plates), a pooled SVG filter
  // (desktop text), or a CSS mask frame on the live element (blocks, the
  // logo, and everything on phones). vis 0 and 1 release it and show
  // nothing / the crisp element.

  const M = window.PressInkMath;
  let items = [];

  // The look being drawn: a running replay overrides the position-derived phase.
  const phaseOf = (item) => item.phaseOverride || item.phase;
  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const isPlate = (item) => item.kind === "plate" || item.kind === "mark";
  const plateImg = (item) => item.box.querySelector("img");
  // Phones. WebKit runs SVG filter chains on the CPU and WebGL readback
  // stalls, so phone ink is the pre-rendered mask frames (section 3b), with
  // opacity + blur only as a fallback if the frames could not be built.
  function useCssInk() {
    const narrow = window.innerWidth <= 640;
    const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    return narrow || coarse;
  }

  // Blocks and the logo use mask frames everywhere; phones use them for all.
  function usesMaskFrames(item) {
    return Boolean(maskFrames) && (useCssInk() || item.kind === "block" || item.kind === "mark");
  }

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
      // Plates hide the photo behind the WebGL blit. The logo stays visible
      // and is masked in place, so its opacity is left to CSS / the phone fade.
      if (img && item.kind !== "mark") img.style.opacity = state === "done" ? "1" : "0";
      else if (img) img.style.opacity = "";
    }
  }

  function cssInkEl(item) {
    return isPlate(item) ? plateImg(item) : item.el;
  }

  function clearCssInk(item) {
    const el = cssInkEl(item);
    if (!el) return;
    el.style.opacity = "";
    el.style.filter = "";
  }

  function paintCssInk(item) {
    const el = cssInkEl(item);
    if (!el) return;
    const ink = M.cssInk(item.vis);
    el.style.opacity = ink.opacity.toFixed(3);
    if (item.kind === "block" || item.kind === "mark" || ink.blur < 0.12) {
      el.style.filter = item.kind === "mark" ? "contrast(1.03) saturate(0.92)" : "";
      return;
    }
    el.style.filter = `blur(${ink.blur.toFixed(2)}px)`;
  }

  function acquireInk(item) {
    const phone = useCssInk();
    if (usesMaskFrames(item)) {
      const el = cssInkEl(item);
      if (!el) return false;
      // Masks live on the element itself, so paper, borders, and radii stay
      // crisp. Each item starts at its own spot in the tile.
      const sizes = MASK_TILE[item.kind];
      const seed = Math.abs(item.seed);
      const off = (size, mul) => `${-Math.round((seed * mul) % size)}px`;
      const pos = sizes.map((sz, i) => `${off(sz, 97 + 40 * i)} ${off(sz, 61 + 29 * i)}`);
      // The class puts on the whole frame stack (see installMaskSheet); every
      // layer starts 0x0, so the element starts blank.
      el.classList.add("ink-masked");
      el.style.webkitMaskPosition = el.style.maskPosition = [
        ...new Array(MASK_K - 1).fill(pos[0]),
        ...new Array(MASK_K - 1).fill(pos[1]),
      ].join(", ");
      item.res = { phone, maskEl: el, frame: -1, tiles: sizes };
      return true;
    }
    if (phone) {
      item.res = { phone, css: true };
      return true;
    }
    // Desktop blocks and the logo only ink through mask frames; without them
    // they snap (see applyInk).
    if (item.kind === "block" || item.kind === "mark") return false;
    if (item.kind === "text") {
      const filter = acquireTextInkFilter();
      item.el.style.willChange = "filter";
      item.el.style.filter = `url(#${filter.id})`;
      item.res = { phone, filter, isDark: isOnDarkStock(item.el) };
      return true;
    }

    const ctx = getSharedGL();
    if (!ctx) return false;
    const rect = item.box.getBoundingClientRect();
    const img = plateImg(item);
    const tex = img && img.complete && img.naturalWidth > 0 && getPlateTexture(ctx, img);
    if (!tex) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
    const w = clampInt((rect.width || 320) * dpr, 64, GL_SIZE);
    const h = clampInt((rect.height || 320) * dpr, 64, GL_SIZE);
    const extra = { tex, isDark: item.el.dataset.stock === "dark" ? 1 : 0 };

    const canvas = document.createElement("canvas");
    canvas.className = "ink-canvas";
    canvas.width = w;
    canvas.height = h;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return false;
    item.box.appendChild(canvas);
    item.res = Object.assign({ phone, ctx, canvas, ctx2d, w, h }, extra);
    return true;
  }

  function releaseInk(item) {
    const res = item.res;
    if (!res) return;
    item.res = null;
    if (res.maskEl) {
      clearMask(res.maskEl);
      if (isPlate(item)) res.maskEl.style.opacity = "";
    } else if (res.css) {
      clearCssInk(item);
    } else if (item.kind === "text") {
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

    if (res.maskEl) {
      // The two layers take turns stepping; their intersection shows v.
      const [a, b] = M.layerFrames(v, MASK_K);
      const key = a * 1000 + b;
      if (key !== res.frame) {
        res.frame = key;
        const lists = M.maskLayerLists(a, b, MASK_K, res.tiles);
        const st = res.maskEl.style;
        st.webkitMaskSize = st.maskSize = lists.size;
        // Prefixed keywords for older WebKit, then the standard ones.
        st.webkitMaskComposite = lists.webkit;
        st.maskComposite = lists.composite;
      }
      // setState hides a plate's photo behind the WebGL blit; masked, it shows.
      if (isPlate(item) && res.maskEl.style.opacity !== "1") res.maskEl.style.opacity = "1";
      return;
    }
    if (res.css) {
      paintCssInk(item);
      return;
    }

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
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    res.ctx2d.clearRect(0, 0, res.w, res.h);
    res.ctx2d.drawImage(res.ctx.canvas, 0, GL_SIZE - res.h, res.w, res.h, 0, 0, res.w, res.h);
  }

  function applyInk(item) {
    const v = item.vis;
    // Crossing the phone breakpoint (resize, rotation) swaps renderers.
    if (item.res && item.res.phone !== useCssInk()) releaseInk(item);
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


  const GRAIN_TILE_PX = 256;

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
    // Drawn at twice its baked size: bigger grain, same bake cost.
    feImg.setAttribute("width", String(GRAIN_TILE_PX));
    feImg.setAttribute("height", String(GRAIN_TILE_PX));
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

  // =========================================================================
  // 3b. PRE-RENDERED MASK FRAMES — blocks, the logo, and all ink on phones
  // =========================================================================
  // One tileable rank field (ink-math maskField) thresholded into MASK_K
  // frames, built once behind the readiness gate. A masked element wears all
  // of them at once from one stylesheet rule, and a step of ink only changes
  // which layer has a size (ink-math maskLayerLists). That costs the same
  // everywhere, unlike an SVG filter chain, which WebKit re-runs on the CPU
  // for every attribute change (the phone stall-then-snap). Swapping the
  // mask image per step instead blinks: WebKit drops a masked block for a
  // frame or two whenever its mask images change, and Chrome reloads a blob
  // frame no element is still using (both read as a blink per step).

  const MASK_N = 256;
  const MASK_K = 32;
  const MASK_SOFT = 0.04;
  // CSS px for the two intersected mask layers per kind. Their sizes share
  // no small common multiple, so blots never visibly repeat; the logo is
  // small, so it gets a few blots of its own.
  const MASK_TILE = {
    block: [720, 530],
    text: [560, 410],
    plate: [560, 410],
    mark: [150, 110],
  };

  let maskFrames = null; // blob URLs; index = frame (1..MASK_K-1), 0 unused
  const maskImages = []; // keeps the decoded frames alive

  function buildMaskFrames() {
    const canvas = document.createElement("canvas");
    canvas.width = MASK_N;
    canvas.height = MASK_N;
    const ctx = canvas.getContext("2d");
    if (!ctx || !canvas.toBlob || !window.URL || !URL.createObjectURL) {
      return Promise.resolve(null);
    }
    const field = M.maskField(MASK_N, 5);
    const image = ctx.createImageData(MASK_N, MASK_N);
    const px = image.data;
    const urls = [null];
    const encode = (k) => {
      const q = k / MASK_K;
      for (let i = 0; i < field.length; i++) {
        px[i * 4 + 3] = Math.round(255 * M.maskAlpha(field[i], q, MASK_SOFT));
      }
      ctx.putImageData(image, 0, 0);
      return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    };
    const next = (k) =>
      k >= MASK_K
        ? Promise.resolve()
        : encode(k).then((blob) => {
            if (!blob) throw new Error("mask frame encode failed");
            urls.push(URL.createObjectURL(blob));
            return next(k + 1);
          });
    return next(1)
      .then(() =>
        Promise.all(
          urls.slice(1).map((url) => {
            const img = new Image();
            img.src = url;
            maskImages.push(img);
            return img.decode ? img.decode() : Promise.resolve();
          })
        )
      )
      .then(() => urls, () => null);
  }

  // The frame stack, twice (one stack per tile size; ink-math
  // maskLayerLists sets the matching sizes and composites). One rule keeps
  // every frame referenced for the life of the page, so none is ever
  // reloaded, and inline styles carry short lists instead of 62 images.
  function installMaskSheet(urls) {
    const stack = urls.slice(1).map((u) => `url("${u}")`);
    const images = stack.concat(stack).join(", ");
    const sheet = document.createElement("style");
    sheet.textContent =
      `.ink-masked{-webkit-mask-image:${images};mask-image:${images};` +
      "-webkit-mask-repeat:repeat;mask-repeat:repeat;-webkit-mask-size:0 0;mask-size:0 0}";
    document.head.appendChild(sheet);
  }

  function clearMask(el) {
    el.classList.remove("ink-masked");
    const s = el.style;
    s.webkitMaskSize = s.maskSize = "";
    s.webkitMaskPosition = s.maskPosition = "";
    s.webkitMaskComposite = s.maskComposite = "";
  }

  function isOnDarkStock(el) {
    return Boolean(
      el.closest(".plate-dark, .pillars-band, .rd-card, header.site-header")
    );
  }

  // =========================================================================
  // 4. SCROLL-BOUND ENGINE — one RAF loop eases each vis toward its target
  // =========================================================================

  const dbg = (window.__pressDebug = Object.assign(window.__pressDebug || {}, {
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
  }));

  // Load intro: per-kind durations (~1.5x the old timed animations).
  const INTRO_MS = { text: 1400, block: 1300, plate: 1700, mark: 1700 };
  // Plate click: evaporate from the current ink level, rest on blank paper,
  // then bleed back in with the intro duration.
  const DEINK_MS = 900;
  const BLANK_HOLD_MS = 150;
  // Navigation: on-screen content lifts to paper before the next page is
  // fetched (liftPage), each item a little after the one above it.
  const LIFT_MS = 500;
  const LIFT_STAGGER_MS = 30;
  const LIFT_STAGGER_CAP_MS = 150;
  const LIFT_MAX_MS = 1500;

  // Resolves once fonts are loaded and every plate image is decoded (a failed
  // image counts as settled), or after capMs so a slow asset never leaves the
  // page blank.
  function whenReady(capMs = 2500) {
    const imgs = Array.from(
      document.querySelectorAll(".ink-plate .ink-stage img, .ink-mark img")
    );
    let platesDecoded = 0;
    let timedOut = false;
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    const plates = imgs.map((img) =>
      (img.decode ? img.decode() : Promise.resolve()).then(
        () => { platesDecoded += 1; },
        () => {}
      )
    );
    // Mask frames decode here, not in the first ink frame. If they miss the
    // cap they still land later; until then phones fade and desktop blocks snap.
    const masks = buildMaskFrames().then((urls) => {
      maskFrames = urls;
      if (urls) installMaskSheet(urls);
    });
    const cap = new Promise((resolve) =>
      setTimeout(() => { timedOut = true; resolve(); }, capMs)
    );
    return Promise.race([Promise.all([fonts, masks, ...plates]), cap]).then(() => ({
      fontsLoaded: !document.fonts || document.fonts.status === "loaded",
      platesDecoded,
      platesTotal: imgs.length,
      maskFrames: maskFrames ? maskFrames.length - 1 : 0,
      timedOut,
    }));
  }

  // Inks `list` in from blank, staggered in list order; scroll position still
  // caps how far each one goes (see introVis).
  function beginIntro(item, delay, from, outDur, hold) {
    item.intro = { elapsed: 0, delay, from, outDur, hold, dur: INTRO_MS[item.kind] };
  }

  function startIntro(list, staggerMs) {
    list.forEach((item, i) => {
      item.vis = 0;
      applyInk(item);
      beginIntro(item, i * staggerMs, 0, 0, 0);
    });
    wake();
  }

  function replayInk(item) {
    beginIntro(item, 0, item.vis, DEINK_MS, BLANK_HOLD_MS);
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
      if (item.held) {
        item.target = 0;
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

  function introLevel(item) {
    const intro = item.intro;
    if (!intro) return item.target;
    return M.introVis(
      intro.elapsed - intro.delay,
      intro.from,
      intro.outDur,
      intro.hold,
      intro.dur,
      item.target
    );
  }

  // Phones paint each SVG text filter on the CPU. Keep only a few of those
  // alive; the rest wait and then play in full instead of sharing one long
  // frame and snapping to crisp. Desktop stays uncapped, including retina.
  function textFilterLimit() {
    const narrow = window.innerWidth <= 640;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    return narrow || coarse ? 4 : 12;
  }

  function liveTextFilters() {
    let n = 0;
    for (const item of items) if (item.kind === "text" && item.res) n++;
    return n;
  }

  function textNeedsSlot(item, dt) {
    if (useCssInk()) return false;
    if (item.kind !== "text" || item.res || !item.intro) return false;
    const elapsed = M.advanceElapsed(item.intro.elapsed, dt);
    const vis = M.introVis(
      elapsed - item.intro.delay,
      item.intro.from,
      item.intro.outDur,
      item.intro.hold,
      item.intro.dur,
      item.target
    );
    return vis > 0 && vis < 1;
  }

  let rafId = 0;
  let lastNow = 0;
  let measureQueued = false;

  function wake() {
    if (rafId) return;
    dbg.idle = false;
    rafId = requestAnimationFrame(tick);
  }

  function stepItem(item, dt) {
    let busy = false;
    const waiting = textNeedsSlot(item, dt) && liveTextFilters() >= textFilterLimit();
    if (item.intro) {
      if (waiting) {
        busy = true;
      } else {
        item.intro.elapsed = M.advanceElapsed(item.intro.elapsed, dt);
        const t = item.intro.elapsed - item.intro.delay;
        const total = item.intro.outDur + item.intro.hold + item.intro.dur;
        if (t >= total) {
          if (item.intro.lift) {
            item.held = true;
            item.target = 0;
          }
          item.intro = null;
          item.phaseOverride = null;
        } else {
          busy = true;
          item.phaseOverride = t >= 0 && t < item.intro.outDur ? "out" : "in";
        }
      }
    }
    const eff = introLevel(item);
    if (item.vis !== eff) {
      item.vis = item.intro ? eff : M.smoothToward(item.vis, eff, dt);
      applyInk(item);
      if (item.vis !== eff) busy = true;
    } else if (item.res && item.drawn.phase !== phaseOf(item)) {
      applyInk(item);
    }
    return busy;
  }

  function tick(now) {
    rafId = 0;
    if (measureQueued) {
      measureQueued = false;
      measure();
    }
    const dt = lastNow ? Math.min(64, now - lastNow) : 16.7;
    lastNow = now;

    const holding = [];
    const waiting = [];
    for (const item of items) (item.res ? holding : waiting).push(item);

    let busy = false;
    for (const item of holding) if (stepItem(item, dt)) busy = true;
    for (const item of waiting) if (stepItem(item, dt)) busy = true;

    if (lifting && items.every((item) => item.pinned || (item.vis === 0 && !item.intro))) {
      lifting();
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
      held: false, // kept blank: lifted for navigation, or waiting for its intro
    };
  }

  function buildItems(root) {
    const list = [];
    root.querySelectorAll(".ink-bg").forEach((el, i) => {
      if (el.parentElement) list.push(makeItem(el, "block", el.parentElement, i * 9.1 + 7.1));
    });
    root.querySelectorAll(".ink-plate").forEach((el, i) => {
      const stage = el.querySelector(".ink-stage");
      if (stage && stage.querySelector("img")) {
        list.push(makeItem(el, "plate", stage, (i + 1) * 13.7 + 7.3));
      }
    });
    root.querySelectorAll(".ink-mark").forEach((el) => {
      if (el.querySelector("img")) list.push(makeItem(el, "mark", el, 4.2));
    });
    root.querySelectorAll(".ink-text, .ink-reveal").forEach((el, i) => {
      list.push(makeItem(el, "text", el, i));
    });
    return list;
  }

  function startPress() {
    const lite = useCssInk();
    const ctx = lite ? null : getSharedGL();
    items = buildItems(document);
    items.forEach((item) => {
      setState(item, "pending");
      // Upload decoded plate textures now so the first ink frame doesn't stall.
      if (ctx && isPlate(item)) {
        const img = plateImg(item);
        if (img && img.complete && img.naturalWidth > 0) getPlateTexture(ctx, img);
      }
    });

    docEl.classList.remove("press-boot");

    window.addEventListener("scroll", onViewportChange, { passive: true });
    window.addEventListener("resize", onViewportChange, { passive: true });

    wireContent(document);

    measure();
    startIntro(onScreenByTop(), 90);
    navHooks.leave = liftPage;
    navHooks.enter = enterPage;
    dbg.ready = true;
  }

  // Plate clicks and the re-ink button inside root (the page, or a new main).
  function wireContent(root) {
    const reinkBtn = root.querySelector("[data-reink-all]");
    if (reinkBtn) {
      reinkBtn.addEventListener("click", () => {
        measure();
        startIntro(onScreenByTop(), 65);
      });
    }
    items.forEach((item) => {
      if (item.kind !== "plate" || !root.contains(item.box)) return;
      item.box.addEventListener("click", () => replayInk(item));
    });
  }

  // ---- Lift and print around a page swap (hooks for section 5) ----

  let lifting = null; // resolves the page lift in progress
  let enterGen = 0;

  // Order the old page's on-screen ink lifts in when you navigate away.
  // `list` arrives sorted top to bottom, and each item starts lifting
  // LIFT_STAGGER_MS after the one before it (capped at LIFT_STAGGER_CAP_MS).
  // TODO(Joel): a taste call. Top-down reads like the press peeling the
  // sheet; list.reverse() drains the page upward into the header; sorting by
  // distance from the clicked link makes the ink retreat from your click.
  function liftOrder(list) {
    return list;
  }

  // Lifts every unpinned item to blank paper; resolves when the page is
  // blank, or after LIFT_MAX_MS so navigation never waits on a slow frame.
  function liftPage() {
    measure();
    const vh = window.innerHeight;
    const shown = items
      .filter((item) => !item.pinned && item.vis > 0)
      .map((item) => ({ item, r: item.box.getBoundingClientRect() }))
      .filter(({ r }) => r.bottom > 0 && r.top < vh)
      .sort((a, b) => a.r.top - b.r.top)
      .map(({ item }) => item);
    const order = liftOrder(shown);
    for (const item of items) {
      if (item.pinned || order.includes(item)) continue;
      item.intro = null;
      item.held = true;
      item.target = 0;
      if (item.vis !== 0 || item.res) {
        item.vis = 0;
        applyInk(item);
      }
    }
    order.forEach((item, i) => {
      item.intro = {
        elapsed: 0,
        delay: Math.min(i * LIFT_STAGGER_MS, LIFT_STAGGER_CAP_MS),
        from: item.vis,
        outDur: LIFT_MS,
        hold: 0,
        dur: 0,
        lift: true,
      };
    });
    return new Promise((resolve) => {
      const done = () => {
        if (lifting !== done) return;
        lifting = null;
        resolve();
      };
      lifting = done;
      setTimeout(done, LIFT_MAX_MS);
      wake();
    });
  }

  // Swaps the engine onto a new <main>. Runs in the same task as htmx's swap,
  // so the new content is pending (hidden) before it can ever be painted;
  // it prints once its images decode, like a first visit.
  function enterPage(main) {
    if (lifting) lifting();
    for (const item of items) {
      if (item.pinned) continue;
      releaseInk(item);
      if (isPlate(item)) freePlateTexture(item);
    }
    const fresh = buildItems(main);
    fresh.forEach((item) => {
      item.held = true;
      setState(item, "pending");
    });
    items = items.filter((item) => item.pinned).concat(fresh);
    wireContent(main);
    const gen = ++enterGen;
    whenDecoded(main, 2500).then(() => {
      if (gen !== enterGen) return;
      const ctx = useCssInk() ? null : getSharedGL();
      fresh.forEach((item) => {
        item.held = false;
        const img = isPlate(item) && plateImg(item);
        if (ctx && img && img.complete && img.naturalWidth > 0) getPlateTexture(ctx, img);
      });
      measure();
      startIntro(onScreenByTop().filter((item) => !item.pinned), 90);
    });
  }

  function whenDecoded(root, capMs) {
    const imgs = Array.from(root.querySelectorAll(".ink-plate .ink-stage img, .ink-mark img"));
    const decoded = Promise.all(
      imgs.map((img) => (img.decode ? img.decode() : Promise.resolve()).catch(() => {}))
    );
    return Promise.race([decoded, new Promise((resolve) => setTimeout(resolve, capMs))]);
  }

  function freePlateTexture(item) {
    const img = plateImg(item);
    const tex = sharedGL && img && sharedGL.texCache.get(img);
    if (!tex) return;
    sharedGL.gl.deleteTexture(tex);
    sharedGL.texCache.delete(img);
  }

  // =========================================================================
  // 5. PAGE NAVIGATION — htmx swaps <main>; the header never leaves
  // =========================================================================
  // Only links to the three pages carry hx-boost (in the markup), so PDFs,
  // downloads and other links load normally. The ink engine registers
  // hooks.leave (lift the old page; resolves on blank paper) and hooks.enter
  // (called with the new <main> in the same task as the swap, so it is never
  // painted un-inked). Snapshots are off (hx-history="false"): Back/Forward
  // fetch the page fresh and run the same lift-and-print.

  // Canonical route ("/", "/projects/", "/resume/") for a same-origin page
  // link, else null. Self-contained: with ink off, press.js returns before
  // any later const in this file is initialized.
  function routeOf(href) {
    let url;
    try {
      url = new URL(href, location.href);
    } catch (_err) {
      return null;
    }
    if (url.origin !== location.origin) return null;
    const path = url.pathname.replace(/index\.html$/, "").replace(/\/?$/, "/");
    return path === "/" || path === "/projects/" || path === "/resume/" ? path : null;
  }

  function syncNavCurrent() {
    const here = routeOf(location.href);
    document.querySelectorAll("header nav a").forEach((a) => {
      if (routeOf(a.href) === here) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  // Detached video keeps downloading (and holding a connection) until it is
  // garbage-collected; empty it as its page leaves.
  function stopMedia(root) {
    root.querySelectorAll("video, audio").forEach((media) => {
      media.pause();
      media.removeAttribute("src");
      media.querySelectorAll("source").forEach((source) => source.remove());
      media.load();
    });
  }

  function installNav(hooks) {
    const debug = (window.__pressDebug = window.__pressDebug || {});
    const nav = (debug.nav = { busy: false, swaps: 0 });
    if (!window.htmx || !document.body) return;
    const body = document.body;
    let main = document.querySelector("main");
    let pendingPath = null;
    let inflight = null; // the newest boosted request's XHR
    const leave = () => Promise.resolve(hooks.leave ? hooks.leave() : undefined);

    // A fetch that never answers must still end: htmx:timeout falls back
    // to a full page load below.
    window.htmx.config.timeout = 8000;
    // Every swap opens at the top, so the browser must not replay a saved
    // scroll position onto the page that is lifting away.
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";

    body.addEventListener("htmx:beforeRequest", (evt) => {
      inflight = evt.detail.xhr;
    });

    // A boosted page link: hold the request until the old page has lifted.
    body.addEventListener("htmx:confirm", (evt) => {
      const elt = evt.detail.elt;
      if (!(elt instanceof HTMLAnchorElement)) return;
      const route = routeOf(elt.href);
      if (!route) return;
      evt.preventDefault();
      // One navigation at a time; the current page's own link does nothing.
      if (nav.busy || route === routeOf(location.href)) return;
      nav.busy = true;
      pendingPath = elt.href;
      leave().then(() => evt.detail.issueRequest(true));
    });

    // Back/Forward (no snapshot to restore): lift, then fetch the page.
    body.addEventListener("htmx:historyCacheMiss", (evt) => {
      evt.preventDefault();
      // A request still in flight would land after this one and push its
      // own URL over the page Back shows; drop it.
      if (inflight && inflight.readyState !== 4) inflight.abort();
      inflight = null;
      nav.busy = true;
      pendingPath = evt.detail.path;
      leave().then(() =>
        window.htmx.ajax("GET", evt.detail.path, {
          source: body,
          target: "main",
          select: "main",
          swap: "outerHTML show:window:top",
        })
      );
    });

    body.addEventListener("htmx:afterSwap", () => {
      const next = document.querySelector("main");
      if (!next || next === main) return;
      stopMedia(main);
      main = next;
      nav.swaps += 1;
      syncNavCurrent();
      // Land at the top before the new page is measured, so it prints from
      // the top down (htmx's own show:window:top waits for settle).
      window.scrollTo({ top: 0, behavior: "instant" });
      // Move focus to the new heading so screen readers announce the page,
      // as a full load would.
      const heading = next.querySelector("h1") || next;
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
      if (hooks.enter) hooks.enter(next);
    });

    body.addEventListener("htmx:afterSettle", () => {
      nav.busy = false;
    });

    // A failed fetch must never leave the visitor on blank paper: load the
    // page the ordinary way.
    const fallback = () => {
      if (!nav.busy || !pendingPath) return;
      const url = new URL(pendingPath, location.href);
      if (url.pathname === location.pathname) location.reload();
      else location.assign(url.href);
    };
    ["htmx:responseError", "htmx:sendError", "htmx:timeout", "htmx:swapError"].forEach((name) =>
      body.addEventListener(name, fallback)
    );
  }

  function boot() {
    if (!useCssInk()) buildPrebakedGrainUri();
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

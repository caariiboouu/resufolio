/* ==========================================================================
   press.js — XIV-Inspired Paper & Ink Bleed + Evaporate Engine
   - Zero FOUT / FOUC: first paint is pure warm rag paper (#E7DECA) while
     waiting for document.fonts.ready (capped at 450ms).
   - Ink Blocks (.ink-bg): Organic cotton-fiber cloud-mask capillary soak &
     evaporation for dark masthead, pillars band, dark plates, R&D cards, and
     elevated cotton sheets—decoupled from foreground text/plates so two-pass
     printing (dark block first, cream ink & engraving second) runs cleanly.
   - Woodcut Plates (.ink-plate): WebGL1 port of XIV's `cardInkSaturate` and
     `cardInkEvaporate` shaders.
   - All Text & Logo (.ink-text): Matching SVG capillary saturate & evaporate
     filter continuously as elements scroll in and out of the viewport.
   - Zero idle GPU cost once settled or evaporated; respects reduced motion.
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

  const SVG_NS = "http://www.w3.org/2000/svg";
  let filterCounter = 0;
  let sharedSvgDefs = null;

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

  // =========================================================================
  // 1. SVG ORGANIC CLOUD-MASK INK BLEED / EVAPORATE FOR SOLID BLOCKS (.ink-bg)
  // =========================================================================

  function createBlockInkFilter(seed) {
    const defs = ensureFilterDefs();
    const id = `press-blk-f-${++filterCounter}`;

    const filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", id);
    filter.setAttribute("x", "-4%");
    filter.setAttribute("y", "-8%");
    filter.setAttribute("width", "108%");
    filter.setAttribute("height", "116%");
    filter.setAttribute("color-interpolation-filters", "sRGB");

    const turb = document.createElementNS(SVG_NS, "feTurbulence");
    turb.setAttribute("type", "fractalNoise");
    turb.setAttribute("baseFrequency", "0.016 0.021");
    turb.setAttribute("numOctaves", "3");
    turb.setAttribute("seed", String(Math.floor(seed)));
    turb.setAttribute("result", "cloud");

    const cm = document.createElementNS(SVG_NS, "feColorMatrix");
    cm.setAttribute("in", "cloud");
    cm.setAttribute("type", "matrix");
    cm.setAttribute(
      "values",
      "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0"
    );
    cm.setAttribute("result", "cloudA");

    const transfer = document.createElementNS(SVG_NS, "feComponentTransfer");
    transfer.setAttribute("in", "cloudA");
    transfer.setAttribute("result", "maskRaw");
    const fA = document.createElementNS(SVG_NS, "feFuncA");
    fA.setAttribute("type", "linear");
    fA.setAttribute("slope", "4.4");
    fA.setAttribute("intercept", "-4.0");
    transfer.appendChild(fA);

    const blur = document.createElementNS(SVG_NS, "feGaussianBlur");
    blur.setAttribute("in", "maskRaw");
    blur.setAttribute("stdDeviation", "4.5");
    blur.setAttribute("result", "softMask");

    const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
    disp.setAttribute("in", "SourceGraphic");
    disp.setAttribute("in2", "cloud");
    disp.setAttribute("scale", "8");
    disp.setAttribute("xChannelSelector", "R");
    disp.setAttribute("yChannelSelector", "G");
    disp.setAttribute("result", "wicked");

    const comp = document.createElementNS(SVG_NS, "feComposite");
    comp.setAttribute("in", "wicked");
    comp.setAttribute("in2", "softMask");
    comp.setAttribute("operator", "in");

    filter.appendChild(turb);
    filter.appendChild(cm);
    filter.appendChild(transfer);
    filter.appendChild(blur);
    filter.appendChild(disp);
    filter.appendChild(comp);
    defs.appendChild(filter);

    return {
      id,
      update(q) {
        // q = 0 (bare rag paper) -> 1 (fully saturated solid block)
        const inv = 1 - q;
        const slope = 2.8 + 1.8 * inv;
        const intercept = -3.95 + 4.95 * q;
        const blurMask = 4.5 * inv * (1 - q * 0.25);
        const edgeDisp = 8.5 * inv * inv;

        fA.setAttribute("slope", slope.toFixed(3));
        fA.setAttribute("intercept", intercept.toFixed(3));
        blur.setAttribute("stdDeviation", blurMask.toFixed(2));
        disp.setAttribute("scale", edgeDisp.toFixed(2));
      },
      destroy() {
        if (filter.parentNode) filter.parentNode.removeChild(filter);
      },
    };
  }

  function animateInkBlock(el, mode, delayMs = 0, durationMs = 960) {
    const cur = el.getAttribute("data-ink-bg");
    if (mode === "in" && (cur === "done" || cur === "bleeding")) return;
    if (mode === "out" && (cur === "pending" || cur === "evaporating")) return;

    let startFrac = 0;
    if (typeof el._inkVis === "number") {
      startFrac = mode === "in" ? el._inkVis : 1 - el._inkVis;
    }

    if (el._bgInkCancel) {
      el._bgInkCancel();
      el._bgInkCancel = null;
    }

    let rafId = 0;
    let timerId = 0;
    let filterObj = null;
    let stopped = false;

    const cleanup = (finalState) => {
      stopped = true;
      if (timerId) clearTimeout(timerId);
      if (rafId) cancelAnimationFrame(rafId);
      if (filterObj) {
        filterObj.destroy();
        filterObj = null;
      }
      el.style.filter = "";
      el.style.willChange = "";
      if (finalState) {
        el.setAttribute("data-ink-bg", finalState);
        el._inkVis = finalState === "done" ? 1 : 0;
      }
    };

    el._bgInkCancel = () => cleanup(null);
    el.setAttribute("data-ink-bg", mode === "in" ? "pending" : "evaporating");

    const startAnim = () => {
      if (stopped) return;
      filterObj = createBlockInkFilter(Math.random() * 900 + 17);
      const initQ = mode === "in" ? startFrac : 1 - startFrac;
      filterObj.update(initQ);

      el.style.willChange = "filter, opacity";
      el.style.filter = `url(#${filterObj.id})`;
      el.setAttribute("data-ink-bg", mode === "in" ? "bleeding" : "evaporating");

      const remaining = Math.max(180, durationMs * (1 - startFrac));
      const startTime = performance.now();

      function tick(now) {
        if (stopped) return;
        const raw = Math.min(1, (now - startTime) / remaining);
        const t = startFrac + (1 - startFrac) * raw;
        const eased =
          t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2.2) / 2;
        const q = mode === "in" ? eased : 1 - eased;
        el._inkVis = Math.max(0, Math.min(1, q));
        filterObj.update(el._inkVis);

        if (raw < 1) {
          rafId = requestAnimationFrame(tick);
        } else {
          cleanup(mode === "in" ? "done" : "pending");
          el._bgInkCancel = null;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    if (delayMs > 0) timerId = setTimeout(startAnim, delayMs);
    else startAnim();
  }

  // =========================================================================
  // 2. SVG CAPILLARY SATURATE & EVAPORATE FOR LIVE HTML TEXT & LOGO (.ink-text)
  // =========================================================================

  function createTextInkFilter(seed, isDark) {
    const defs = ensureFilterDefs();
    const id = `press-ink-f-${++filterCounter}`;

    const filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", id);
    filter.setAttribute("x", "-6%");
    filter.setAttribute("y", "-16%");
    filter.setAttribute("width", "112%");
    filter.setAttribute("height", "132%");
    filter.setAttribute("color-interpolation-filters", "sRGB");

    const turb = document.createElementNS(SVG_NS, "feTurbulence");
    turb.setAttribute("type", "fractalNoise");
    turb.setAttribute("baseFrequency", "0.055 0.085");
    turb.setAttribute("numOctaves", "3");
    turb.setAttribute("seed", String(Math.floor(seed)));
    turb.setAttribute("result", "grain");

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

    filter.appendChild(turb);
    filter.appendChild(disp);
    filter.appendChild(blur);
    filter.appendChild(transfer);
    defs.appendChild(filter);

    return {
      id,
      update(progress, mode) {
        if (mode === "in") {
          const q = progress;
          const inv = 1 - q;
          const dispScale = 6.2 * inv * inv;
          const blurStd = 2.6 * inv * (1 - q * 0.25);
          const alphaSlope = 1 + 1.85 * Math.pow(inv, 0.85);
          const alphaIntercept = -2.45 * Math.pow(inv, 1.35);

          const wet = 4 * q * inv;
          const rgbSlope = isDark ? 1 + 0.14 * wet : 1 - 0.18 * wet;

          disp.setAttribute("scale", dispScale.toFixed(2));
          blur.setAttribute("stdDeviation", blurStd.toFixed(2));
          fA.setAttribute("slope", alphaSlope.toFixed(3));
          fA.setAttribute("intercept", alphaIntercept.toFixed(3));

          const sStr = rgbSlope.toFixed(3);
          fR.setAttribute("slope", sStr);
          fG.setAttribute("slope", sStr);
          fB.setAttribute("slope", sStr);
        } else {
          const p = progress;
          const dispScale = 5.4 * Math.pow(p, 0.85);
          const blurStd = 1.9 * p;
          const lighten = 1 - 0.32 * p;
          const alphaSlope = (1 + 2.0 * Math.pow(p, 0.75)) * lighten;
          const alphaIntercept = -2.65 * Math.pow(p, 1.15);

          disp.setAttribute("scale", dispScale.toFixed(2));
          blur.setAttribute("stdDeviation", blurStd.toFixed(2));
          fA.setAttribute("slope", alphaSlope.toFixed(3));
          fA.setAttribute("intercept", alphaIntercept.toFixed(3));

          const rgbSlope = isDark ? 1 - 0.15 * p : 1 + 0.12 * p;
          const sStr = rgbSlope.toFixed(3);
          fR.setAttribute("slope", sStr);
          fG.setAttribute("slope", sStr);
          fB.setAttribute("slope", sStr);
        }
      },
      destroy() {
        if (filter.parentNode) filter.parentNode.removeChild(filter);
      },
    };
  }

  function isOnDarkStock(el) {
    return Boolean(
      el.closest(".plate-dark, .pillars-band, .rd-card, header.site-header")
    );
  }

  function animateInkText(el, mode, delayMs = 0, durationMs = 950) {
    const currentState = el.getAttribute("data-ink-text");
    if (mode === "in" && (currentState === "done" || currentState === "bleeding")) {
      return;
    }
    if (mode === "out" && (currentState === "pending" || currentState === "evaporating")) {
      return;
    }

    let startFrac = 0;
    if (typeof el._inkVis === "number") {
      startFrac = mode === "in" ? el._inkVis : 1 - el._inkVis;
    }

    if (el._textInkCancel) {
      el._textInkCancel();
      el._textInkCancel = null;
    }

    const isDark = isOnDarkStock(el);
    let rafId = 0;
    let timerId = 0;
    let filterObj = null;
    let stopped = false;

    const cleanup = (finalState) => {
      stopped = true;
      if (timerId) clearTimeout(timerId);
      if (rafId) cancelAnimationFrame(rafId);
      if (filterObj) {
        filterObj.destroy();
        filterObj = null;
      }
      el.style.filter = "";
      el.style.willChange = "";
      if (finalState) {
        el.setAttribute("data-ink-text", finalState);
        el._inkVis = finalState === "done" ? 1 : 0;
      }
    };

    el._textInkCancel = () => cleanup(null);
    el.setAttribute("data-ink-text", mode === "in" ? "pending" : "evaporating");

    const startAnim = () => {
      if (stopped) return;
      const seed = Math.random() * 900 + 11;
      filterObj = createTextInkFilter(seed, isDark);
      filterObj.update(startFrac, mode);

      el.style.willChange = "filter, opacity";
      el.style.filter = `url(#${filterObj.id})`;
      el.setAttribute("data-ink-text", mode === "in" ? "bleeding" : "evaporating");

      const remaining = Math.max(180, durationMs * (1 - startFrac));
      const startTime = performance.now();

      function tick(now) {
        if (stopped) return;
        const raw = Math.min(1, (now - startTime) / remaining);
        const t = startFrac + (1 - startFrac) * raw;
        let eased;
        if (mode === "in") {
          eased =
            t < 0.45
              ? 2.2 * t * t
              : 1 - (Math.pow(1 - t, 2.5) * 0.55) / Math.pow(0.55, 2.5);
        } else {
          eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        }
        const prog = Math.max(0, Math.min(1, eased));
        el._inkVis = mode === "in" ? prog : 1 - prog;
        filterObj.update(prog, mode);

        if (raw < 1) {
          rafId = requestAnimationFrame(tick);
        } else {
          cleanup(mode === "in" ? "done" : "pending");
          el._textInkCancel = null;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    if (delayMs > 0) timerId = setTimeout(startAnim, delayMs);
    else startAnim();
  }

  // =========================================================================
  // 3. WEBGL CAPILLARY SATURATE & EVAPORATE FOR WOODCUT PLATES (.ink-plate)
  // =========================================================================

  const VERT_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `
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

    float localDensity(vec2 uv, float radiusPx) {
      vec2 r = uTexel * radiusPx;
      float sum = texture2D(uTex, uv).a;
      sum += texture2D(uTex, uv + vec2( r.x,  0.0)).a;
      sum += texture2D(uTex, uv + vec2(-r.x,  0.0)).a;
      sum += texture2D(uTex, uv + vec2( 0.0,  r.y)).a;
      sum += texture2D(uTex, uv + vec2( 0.0, -r.y)).a;
      sum += texture2D(uTex, uv + vec2( r.x * 0.707,  r.y * 0.707)).a;
      sum += texture2D(uTex, uv + vec2(-r.x * 0.707,  r.y * 0.707)).a;
      sum += texture2D(uTex, uv + vec2( r.x * 0.707, -r.y * 0.707)).a;
      sum += texture2D(uTex, uv + vec2(-r.x * 0.707, -r.y * 0.707)).a;
      return sum / 9.0;
    }

    void main() {
      vec4 base = texture2D(uTex, vUv);
      float n1 = valueNoise(vUv * 42.0 + uSeed);
      float n2 = valueNoise(vUv * 115.0 + uSeed * 1.7) * 0.45;
      float density = localDensity(vUv, 4.5);
      float edge = 0.065;

      if (uMode > 0.5) {
        if (base.a < 0.015) {
          gl_FragColor = vec4(0.0);
          return;
        }
        float p = clamp(uProgress, 0.0, 1.0);
        float radial = (0.5 - length(vUv - vec2(0.5))) * 0.20;
        float t = clamp(mix(0.08, 0.80, density) + radial + 0.16 * (n1 + n2), 0.05, 0.94);
        float keep = 1.0 - smoothstep(t - edge, t + edge, p);
        float outAlpha = base.a * keep * (1.0 - 0.30 * p);
        gl_FragColor = vec4(base.rgb * outAlpha, outAlpha);
        return;
      }

      float q = clamp(uProgress, 0.0, 1.0);
      float bleedPx = 3.8 * (1.0 - q) * (1.0 - q * 0.35);
      vec3 bleedRgb = base.rgb;
      float bleedAlpha = base.a;
      if (bleedPx >= 0.05) {
        vec2 br = uTexel * bleedPx;
        vec3 cSum = base.rgb * base.a;
        float aSum = base.a;
        vec4 t;
        t = texture2D(uTex, vUv + vec2( br.x * 0.924,  br.y * 0.383)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2(-br.x * 0.924, -br.y * 0.383)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2(-br.x * 0.383,  br.y * 0.924)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2( br.x * 0.383, -br.y * 0.924)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2( br.x * 0.383,  br.y * 0.924)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2(-br.x * 0.383, -br.y * 0.924)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2(-br.x * 0.924,  br.y * 0.383)); cSum += t.rgb * t.a; aSum += t.a;
        t = texture2D(uTex, vUv + vec2( br.x * 0.924, -br.y * 0.383)); cSum += t.rgb * t.a; aSum += t.a;
        bleedAlpha = aSum / 9.0;
        bleedRgb = aSum > 0.001 ? (cSum / aSum) : base.rgb;
      }

      if (base.a < 0.015 && bleedAlpha < 0.015) {
        gl_FragColor = vec4(0.0);
        return;
      }

      float radial = length(vUv - vec2(0.5)) * 0.24;
      float threshold = clamp(
        mix(0.72, 0.09, density) + radial + 0.16 * (n1 + n2),
        0.05,
        0.94
      );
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

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function animateInkPlate(plate, mode, seedOffset, delayMs = 0) {
    const stage = plate.querySelector(".ink-stage");
    const img = stage && stage.querySelector("img");
    if (!stage || !img) return;

    const currentState = plate.getAttribute("data-ink-state");
    if (mode === "in" && (currentState === "done" || currentState === "bleeding")) {
      return;
    }
    if (mode === "out" && (currentState === "pending" || currentState === "evaporating")) {
      return;
    }

    let startFrac = 0;
    if (typeof plate._inkVis === "number") {
      startFrac = mode === "in" ? plate._inkVis : 1 - plate._inkVis;
    }

    if (plate._inkCancel) {
      plate._inkCancel();
      plate._inkCancel = null;
    }

    let delayTimer = 0;
    let rafId = 0;
    let stopped = false;

    const startPlate = () => {
      if (stopped) return;
      const rect = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(64, Math.round((rect.width || 320) * dpr));
      const h = Math.max(64, Math.round((rect.height || 320) * dpr));

      const canvas = document.createElement("canvas");
      canvas.className = "ink-canvas";
      canvas.width = w;
      canvas.height = h;

      const gl = canvas.getContext("webgl", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
      });

      if (!gl) {
        plate.setAttribute("data-ink-state", mode === "in" ? "css-done" : "css-pending");
        plate._inkVis = mode === "in" ? 1 : 0;
        return;
      }

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) {
        plate.setAttribute("data-ink-state", mode === "in" ? "done" : "pending");
        plate._inkVis = mode === "in" ? 1 : 0;
        return;
      }

      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        plate.setAttribute("data-ink-state", mode === "in" ? "done" : "pending");
        plate._inkVis = mode === "in" ? 1 : 0;
        return;
      }

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      } catch (_err) {
        plate.setAttribute("data-ink-state", mode === "in" ? "css-done" : "css-pending");
        plate._inkVis = mode === "in" ? 1 : 0;
        return;
      }

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );

      gl.useProgram(prog);
      const aPos = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.uniform2f(gl.getUniformLocation(prog, "uTexel"), 1 / w, 1 / h);
      gl.uniform1f(gl.getUniformLocation(prog, "uSeed"), (seedOffset || Math.random() * 50) + 7.3);
      gl.uniform1f(gl.getUniformLocation(prog, "uIsDark"), plate.dataset.stock === "dark" ? 1.0 : 0.0);
      gl.uniform1f(gl.getUniformLocation(prog, "uMode"), mode === "out" ? 1.0 : 0.0);

      const uProgress = gl.getUniformLocation(prog, "uProgress");
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uProgress, startFrac);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      plate.setAttribute("data-ink-state", mode === "in" ? "bleeding" : "evaporating");
      stage.appendChild(canvas);
      img.style.opacity = "0";

      const baseDuration = mode === "in" ? 1180 : 620;
      const duration = Math.max(180, baseDuration * (1 - startFrac));
      const start = performance.now();

      const cleanup = (finalState) => {
        stopped = true;
        if (delayTimer) clearTimeout(delayTimer);
        if (rafId) cancelAnimationFrame(rafId);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        const lose = gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
        if (finalState) {
          img.style.opacity = finalState === "done" ? "1" : "0";
          plate.setAttribute("data-ink-state", finalState);
          plate._inkVis = finalState === "done" ? 1 : 0;
        }
      };

      plate._inkCancel = () => cleanup(null);

      function frame(now) {
        if (stopped) return;
        const raw = Math.min(1, (now - start) / duration);
        const t = startFrac + (1 - startFrac) * raw;
        const eased =
          mode === "in"
            ? t < 0.5
              ? 2 * t * t
              : 1 - Math.pow(-2 * t + 2, 2.4) / 2
            : t < 0.5
              ? 2 * t * t
              : 1 - Math.pow(-2 * t + 2, 2) / 2;

        plate._inkVis = mode === "in" ? eased : 1 - eased;
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(uProgress, eased);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        if (raw < 1) {
          rafId = requestAnimationFrame(frame);
        } else if (mode === "in") {
          img.style.opacity = "1";
          plate.setAttribute("data-ink-state", "done");
          plate._inkVis = 1;
          setTimeout(() => {
            if (!stopped) cleanup(null);
            plate._inkCancel = null;
          }, 220);
        } else {
          cleanup("pending");
          plate._inkCancel = null;
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    plate._inkCancel = () => {
      stopped = true;
      if (delayTimer) clearTimeout(delayTimer);
      if (rafId) cancelAnimationFrame(rafId);
    };

    const launch = () => {
      if (delayMs > 0) delayTimer = setTimeout(startPlate, delayMs);
      else startPlate();
    };

    if (img.complete && img.naturalWidth > 0) {
      launch();
    } else {
      img.addEventListener("load", launch, { once: true });
      img.addEventListener("error", () => plate.setAttribute("data-ink-state", "done"), { once: true });
    }
  }

  // =========================================================================
  // 4. TWO-PASS PRESS LIFECYCLE (BLOCKS FIRST -> INK & PLATES OVER TOP)
  // =========================================================================

  function waitForFonts(maxMs) {
    if (!document.fonts || !document.fonts.ready) {
      return Promise.resolve();
    }
    return Promise.race([
      document.fonts.ready,
      new Promise((resolve) => setTimeout(resolve, maxMs)),
    ]);
  }

  function isProtectedBoundary(el) {
    if (el.closest("header.site-header") && window.scrollY < 70) {
      return true;
    }
    if (el.closest("footer.site-footer")) {
      const distBottom =
        document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      if (distBottom < 110) return true;
    }
    return false;
  }

  function isInActiveBand(el) {
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight;
    return r.bottom > vh * 0.06 && r.top < vh * 0.94;
  }

  function startPress() {
    const blocks = Array.from(document.querySelectorAll(".ink-bg"));
    const plates = Array.from(document.querySelectorAll(".ink-plate"));
    const textTargets = Array.from(document.querySelectorAll(".ink-text, .ink-reveal"));

    blocks.forEach((b) => {
      b.setAttribute("data-ink-bg", "pending");
      b._inkVis = 0;
    });

    plates.forEach((p, idx) => {
      p.setAttribute("data-ink-state", "pending");
      p._inkVis = 0;
      const stage = p.querySelector(".ink-stage");
      if (stage) {
        stage.title = "Click to re-ink plate";
        stage.addEventListener("click", () => {
          if (p._inkCancel) p._inkCancel();
          p.setAttribute("data-ink-state", "pending");
          p._inkVis = 0;
          animateInkPlate(p, "in", Math.random() * 90 + idx * 11, 0);
        });
      }
    });

    textTargets.forEach((el) => {
      el.setAttribute("data-ink-text", "pending");
      el._inkVis = 0;
    });

    // Release boot curtain now that fonts are ready & every layer is armed
    docEl.classList.remove("press-boot");

    // Pass 1: Dark/cotton ink blocks visible in initial viewport soak into the paper
    let blockStep = 0;
    blocks.forEach((b) => {
      if (isInActiveBand(b) || isProtectedBoundary(b)) {
        animateInkBlock(b, "in", blockStep * 140, 960);
        blockStep += 1;
      }
    });

    // Pass 2: Text, logo, and plates bloom cleanly on top
    let textStep = 0;
    textTargets.forEach((el) => {
      if (isInActiveBand(el) || isProtectedBoundary(el)) {
        const extra = isOnDarkStock(el) ? 140 : 40;
        animateInkText(el, "in", extra + textStep * 90, 1080);
        textStep += 1;
      }
    });

    plates.forEach((p, idx) => {
      if (isInActiveBand(p)) {
        const extra = p.dataset.stock === "dark" ? 200 : 140;
        animateInkPlate(p, "in", (idx + 1) * 13.7, extra);
      }
    });

    let observerReady = false;
    setTimeout(() => {
      observerReady = true;
    }, 200);

    // Block observer (uses slightly looser margin for tall panels like Resume)
    const blockObserver = new IntersectionObserver(
      (entries) => {
        if (!observerReady) return;
        entries.forEach((entry) => {
          const b = entry.target;
          if (entry.isIntersecting || isProtectedBoundary(b)) {
            animateInkBlock(b, "in", 0, 940);
          } else {
            // Let inner cream ink begin evaporating just before the dark block lifts
            animateInkBlock(b, "out", 90, 620);
          }
        });
      },
      { threshold: 0, rootMargin: "-5% 0px -5% 0px" }
    );
    blocks.forEach((b) => blockObserver.observe(b));

    const textObserver = new IntersectionObserver(
      (entries) => {
        if (!observerReady) return;
        let enterWave = 0;
        entries.forEach((entry) => {
          const el = entry.target;
          if (entry.isIntersecting || isProtectedBoundary(el)) {
            const delay = (isOnDarkStock(el) ? 130 : 0) + enterWave * 75;
            animateInkText(el, "in", delay, 980);
            enterWave += 1;
          } else {
            animateInkText(el, "out", 0, 560);
          }
        });
      },
      { threshold: 0, rootMargin: "-6% 0px -6% 0px" }
    );
    textTargets.forEach((el) => textObserver.observe(el));

    const plateObserver = new IntersectionObserver(
      (entries) => {
        if (!observerReady) return;
        entries.forEach((entry) => {
          const plate = entry.target;
          const idx = plates.indexOf(plate);
          if (entry.isIntersecting) {
            const delay = plate.dataset.stock === "dark" ? 150 : 40;
            animateInkPlate(plate, "in", (idx + 1) * 13.7 + Math.random() * 15, delay);
          } else {
            animateInkPlate(plate, "out", (idx + 1) * 19.3, 0);
          }
        });
      },
      { threshold: 0, rootMargin: "-6% 0px -6% 0px" }
    );
    plates.forEach((p) => plateObserver.observe(p));

    // Boundary safety listener for very top (header) & very bottom (footer)
    let scrollTicking = false;
    window.addEventListener(
      "scroll",
      () => {
        if (scrollTicking) return;
        scrollTicking = true;
        requestAnimationFrame(() => {
          scrollTicking = false;
          if (window.scrollY < 70) {
            blocks.forEach((b) => {
              if (b.closest("header.site-header")) animateInkBlock(b, "in", 0, 760);
            });
            textTargets.forEach((el) => {
              if (el.closest("header.site-header")) animateInkText(el, "in", 100, 720);
            });
          }
          const distBottom =
            document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
          if (distBottom < 110) {
            textTargets.forEach((el) => {
              if (el.closest("footer.site-footer")) animateInkText(el, "in", 0, 820);
            });
          }
        });
      },
      { passive: true }
    );

    // Colophon "Re-ink page" button replays blocks, text, logo, and plates!
    const reinkBtn = document.querySelector("[data-reink-all]");
    if (reinkBtn) {
      reinkBtn.addEventListener("click", () => {
        const visBlocks = blocks.filter((b) => isInActiveBand(b) || isProtectedBoundary(b));
        const visPlates = plates.filter(isInActiveBand);
        const visText = textTargets.filter((el) => isInActiveBand(el) || isProtectedBoundary(el));

        visBlocks.forEach((b, i) => {
          if (b._bgInkCancel) b._bgInkCancel();
          b.setAttribute("data-ink-bg", "pending");
          b._inkVis = 0;
          animateInkBlock(b, "in", i * 110, 920);
        });
        (visPlates.length ? visPlates : plates).forEach((p, i) => {
          if (p._inkCancel) p._inkCancel();
          p.setAttribute("data-ink-state", "pending");
          p._inkVis = 0;
          animateInkPlate(p, "in", Math.random() * 100, 140 + i * 140);
        });
        visText.forEach((el, i) => {
          if (el._textInkCancel) el._textInkCancel();
          el.setAttribute("data-ink-text", "pending");
          el._inkVis = 0;
          animateInkText(el, "in", 110 + i * 70, 920);
        });
      });
    }
  }

  function boot() {
    waitForFonts(450).then(() => {
      requestAnimationFrame(startPress);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

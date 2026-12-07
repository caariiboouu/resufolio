/* ==========================================================================
   press.js — Lightweight XIV-inspired Paper & Ink Bleed Reveal
   Ports the core `cardInkSaturate` shader mechanics to WebGL1:
     - Local ink density (9-tap ring): thick strokes saturate first,
       fine hatching & stipples follow along a ragged capillary front.
     - Bleed blur radius shrinks from `uBleed` -> 0 as ink dries.
     - Wet-ink darkness overshoot peaks near mid-saturation, then settles.
     - Hands off to the crisp native <img> once settled and frees WebGL.
   Falls back gracefully to CSS wet-ink settle if WebGL is unavailable,
   and respects prefers-reduced-motion.
   ========================================================================== */

(function () {
  "use strict";

  const reducedMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedMotion) {
    return;
  }

  document.documentElement.classList.add("press-ready");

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
      float q = clamp(uProgress, 0.0, 1.0);
      vec4 base = texture2D(uTex, vUv);

      // Soft capillary bleed radius shrinks from ~3.8px -> 0 as ink dries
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

      // Multi-scale organic paper-grain front + radial bleed bias from center
      float density = localDensity(vUv, 4.5);
      float n1 = valueNoise(vUv * 42.0 + uSeed);
      float n2 = valueNoise(vUv * 115.0 + uSeed * 1.7) * 0.45;
      float radial = length(vUv - vec2(0.5)) * 0.24;

      // Cores of thick strokes emerge first (low threshold), delicate hatching last
      float threshold = clamp(
        mix(0.72, 0.09, density) + radial + 0.16 * (n1 + n2),
        0.05,
        0.94
      );

      float edge = 0.065;
      float appear = smoothstep(threshold - edge, threshold + edge, q);

      // Wet-ink saturation overshoot peaking near q = 0.5, settling cleanly at q = 1
      float peak = 0.18 * 4.0 * q * (1.0 - q);
      vec3 rgb = bleedRgb;
      if (uIsDark > 0.5) {
        // Light cream ink on dark stock blooms gently then settles
        rgb = mix(rgb, min(rgb * 1.12 + 0.04, vec3(1.0)), peak);
      } else {
        // Lampblack ink on cream stock deepens briefly while wet
        rgb = rgb * (1.0 - peak);
      }

      // Gently sharpen alpha back toward native image as q approaches 1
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

  function animateInkPlate(plate, seedOffset) {
    const stage = plate.querySelector(".ink-stage");
    const img = stage && stage.querySelector("img");
    if (!stage || !img) return;

    // Cancel any existing animation on this plate
    if (plate._inkCancel) {
      plate._inkCancel();
      plate._inkCancel = null;
    }

    const run = () => {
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
        plate.setAttribute("data-ink-state", "css-pending");
        requestAnimationFrame(() => {
          plate.setAttribute("data-ink-state", "css-done");
        });
        return;
      }

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) {
        plate.setAttribute("data-ink-state", "css-done");
        return;
      }

      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        plate.setAttribute("data-ink-state", "css-done");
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
        // Cross-origin or file:// taint fallback
        plate.setAttribute("data-ink-state", "css-pending");
        requestAnimationFrame(() => {
          plate.setAttribute("data-ink-state", "css-done");
        });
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

      const uTexel = gl.getUniformLocation(prog, "uTexel");
      const uProgress = gl.getUniformLocation(prog, "uProgress");
      const uSeed = gl.getUniformLocation(prog, "uSeed");
      const uIsDark = gl.getUniformLocation(prog, "uIsDark");

      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.uniform2f(uTexel, 1 / w, 1 / h);
      gl.uniform1f(uSeed, (seedOffset || Math.random() * 50) + 7.3);
      gl.uniform1f(uIsDark, plate.dataset.stock === "dark" ? 1.0 : 0.0);

      // Hide native img while canvas draws the wet ink bleed
      plate.setAttribute("data-ink-state", "bleeding");
      img.style.opacity = "0";
      stage.appendChild(canvas);

      const duration = 1200;
      const start = performance.now();
      let rafId = 0;
      let stopped = false;

      const cleanup = () => {
        stopped = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        const lose = gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      };

      plate._inkCancel = () => {
        cleanup();
        img.style.opacity = "";
      };

      function frame(now) {
        if (stopped) return;
        const raw = Math.min(1, (now - start) / duration);
        // Smooth organic saturation curve (gentle start, fluid capillary spread, soft settle)
        const eased = raw < 0.5
          ? 2 * raw * raw
          : 1 - Math.pow(-2 * raw + 2, 2.4) / 2;

        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(uProgress, eased);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        if (raw < 1) {
          rafId = requestAnimationFrame(frame);
        } else {
          // Hand off cleanly to native crisp <img>
          img.style.opacity = "1";
          plate.setAttribute("data-ink-state", "done");
          setTimeout(() => {
            if (!stopped) cleanup();
            plate._inkCancel = null;
          }, 320);
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    if (img.complete && img.naturalWidth > 0) {
      run();
    } else {
      img.addEventListener("load", run, { once: true });
      img.addEventListener("error", () => {
        plate.setAttribute("data-ink-state", "done");
      }, { once: true });
    }
  }

  function init() {
    const plates = Array.from(document.querySelectorAll(".ink-plate"));
    const reveals = Array.from(document.querySelectorAll(".ink-reveal"));

    plates.forEach((p, idx) => {
      p.setAttribute("data-ink-state", "pending");
      const stage = p.querySelector(".ink-stage");
      if (stage) {
        stage.title = "Click to re-ink plate";
        stage.addEventListener("click", () => {
          animateInkPlate(p, Math.random() * 90 + idx * 11);
        });
      }
    });

    const plateObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const plate = entry.target;
          plateObserver.unobserve(plate);
          const idx = plates.indexOf(plate);
          animateInkPlate(plate, (idx + 1) * 13.7);
        });
      },
      { threshold: 0.16, rootMargin: "0px 0px -30px 0px" }
    );

    plates.forEach((p) => plateObserver.observe(p));

    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          revealObserver.unobserve(el);
          el.classList.add("is-inked");
          setTimeout(() => el.classList.add("is-settled"), 900);
        });
      },
      { threshold: 0.05, rootMargin: "0px 0px 100px 0px" }
    );

    reveals.forEach((el) => revealObserver.observe(el));

    // Colophon "Re-ink plates" easter egg
    const reinkBtn = document.querySelector("[data-reink-all]");
    if (reinkBtn) {
      reinkBtn.addEventListener("click", () => {
        const visible = plates.filter((p) => {
          const r = p.getBoundingClientRect();
          return r.bottom > 0 && r.top < window.innerHeight;
        });
        const targets = visible.length ? visible : plates;
        targets.forEach((p, i) => {
          setTimeout(() => animateInkPlate(p, Math.random() * 100), i * 160);
        });
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

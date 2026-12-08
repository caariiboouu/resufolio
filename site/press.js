/* ==========================================================================
   press.js — Procedural Retina WebGL paper & ink engine, bound to scroll.
     • Each animated element (text, card stock block, woodcut plate, mark) has
       an ink level `vis` in [0,1] that is a pure function of where it sits on
       screen (math in ink-math.js): it bleeds in across the bottom band and
       evaporates across the top band, reversing smoothly when you scroll back.
     • Non-raster per-pixel GLSL simplex & rag-paper fiber shaders render at
       native Retina DPR across two persistent viewport WebGL stages (`bg`
       behind <main>/<header> for card stock; `fg` above for woodcut plates,
       mark, and stock-matched type veils). Zero CSS masks, zero SVG filters,
       zero 2D canvas readbacks, and zero per-frame DOM style mutations.
     • Once an item reaches vis 0 or 1, WebGL draws nothing for it and the
       live DOM shows directly; when all items rest, both stages sleep clear.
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
  // 1. PROCEDURAL RETINA WEBGL STAGES (ANALYTICAL SIMPLEX + PAPER FIBERS)
  // =========================================================================

  const QUAD_VERT_SRC = `
    attribute vec2 aUnit;
    uniform vec4 uQuad;
    uniform vec2 uView;
    varying vec2 vUv;
    void main() {
      vUv = aUnit;
      vec2 css = uQuad.xy + aUnit * uQuad.zw;
      vec2 ndc = vec2((css.x / uView.x) * 2.0 - 1.0, 1.0 - (css.y / uView.y) * 2.0);
      gl_Position = vec4(ndc, 0.0, 1.0);
    }
  `;

  // Shared analytical 2D simplex noise
  const GLSL_NOISE = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    vec3 mod289_3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec2 mod289_2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec3 permute3(vec3 x) { return mod289_3(((x * 34.0) + 1.0) * x); }

    float snoise(vec2 v) {
      const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                         -0.577350269189626, 0.024390243902439);
      vec2 i = floor(v + dot(v, C.yy));
      vec2 x0 = v - i + dot(i, C.xx);
      vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
      vec4 x12 = x0.xyxy + C.xxzz;
      x12.xy -= i1;
      i = mod289_2(i);
      vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
      vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
      m = m * m;
      m = m * m;
      vec3 x = 2.0 * fract(p * C.www) - 1.0;
      vec3 h = abs(x) - 0.5;
      vec3 ox = floor(x + 0.5);
      vec3 a0 = x - ox;
      m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
      vec3 g;
      g.x = a0.x * x0.x + h.x * x0.y;
      g.yz = a0.yz * x12.xz + h.yz * x12.yw;
      return 130.0 * dot(m, g);
    }
  `;

  // Shared procedural block ink & stock helpers
  const GLSL_COMMON = `
    ${GLSL_NOISE}

    float sdRoundBox(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + vec2(r);
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    // Evaluates [0..1] procedural rag-paper saturation for a card/header block
    // in continuous document-locked CSS pixels (never tiles, infinite resolution).
    vec2 evalBlockField(vec2 localCss, vec2 boxSize, float vis, float isOut, vec2 seedOff, float radius) {
      float q = clamp(vis, 0.0, 1.0);
      vec2 p = localCss + seedOff;
      vec2 w = vec2(snoise(p * 0.0042), snoise(p * 0.0042 + vec2(19.7, 7.3))) * 26.0;
      float f = 0.42 * snoise((p + w) * 0.0074)
              + 0.28 * snoise((p + w * 0.55) * 0.018 + vec2(5.2, -8.4))
              + 0.18 * snoise(p * 0.048 + vec2(-13.1, 4.7))
              + 0.12 * snoise(p * 0.155 + vec2(21.3, 11.9));
      float field = clamp(0.5 + 0.52 * f, 0.04, 0.96);

      vec2 halfB = boxSize * 0.5;
      vec2 center = localCss - halfB;
      vec2 normC = center / max(halfB, vec2(1.0));
      float edgeDist = clamp(length(normC) * 0.7071, 0.0, 1.0);
      float bias = isOut > 0.5 ? (0.5 - edgeDist) * 0.11 : (edgeDist - 0.5) * 0.11;
      float thresh = clamp(field + bias, 0.03, 0.968);

      float inv = 1.0 - q;
      float wobble = f * 3.2 * inv;
      float d = sdRoundBox(center, halfB, radius) + wobble;
      float shape = 1.0 - smoothstep(-0.65, 0.65 + 1.4 * inv, d);
      float ink = shape * smoothstep(thresh - 0.025, thresh + 0.025, q);
      return vec2(ink, d);
    }

    vec3 evalCardFill(vec2 localCss, vec2 boxSize, float style, sampler2D paperDark) {
      if (style < 0.5) {
        // 0: header.site-header
        float t = clamp(localCss.y / max(boxSize.y, 1.0), 0.0, 1.0);
        return mix(vec3(0.0902, 0.0902, 0.0863), vec3(0.102, 0.102, 0.098), t);
      }
      if (style < 1.5) {
        // 1: .pillars-band, .rd-card
        vec3 base = vec3(0.102, 0.102, 0.098);
        vec4 dk = texture2D(paperDark, fract(localCss / 256.0));
        return mix(base, dk.rgb, dk.a);
      }
      if (style < 2.5) {
        // 2: .plate-dark (145deg gradient + paper-dark.webp)
        vec2 dir = vec2(0.573576, 0.819152);
        float span = max(boxSize.x * dir.x + boxSize.y * dir.y, 1.0);
        float gt = clamp(0.5 + dot(localCss - boxSize * 0.5, dir) / span, 0.0, 1.0);
        vec3 c0 = vec3(0.102, 0.102, 0.098);
        vec3 c1 = vec3(0.1333, 0.1333, 0.1255);
        vec3 c2 = vec3(0.0863, 0.0863, 0.0824);
        vec3 base = gt <= 0.55 ? mix(c0, c1, gt / 0.55) : mix(c1, c2, (gt - 0.55) / 0.45);
        vec4 dk = texture2D(paperDark, fract(localCss / 256.0));
        return mix(base, dk.rgb, dk.a);
      }
      // 3 & 4: .project, .plate-paper, .resume-panel (--paper-light #F2ECE0)
      return vec3(0.949, 0.9255, 0.8784);
    }
  `;

  const BLOCK_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform vec4 uBox;      // (left, top, width, height) in CSS viewport px
    uniform vec4 uParams;   // (vis, isOut, style, 0)
    uniform vec2 uSeedOff;
    uniform sampler2D uPaperDark;

    void main() {
      float vis = uParams.x;
      if (vis <= 0.001) { gl_FragColor = vec4(0.0); return; }

      vec2 vCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 local = vCss - uBox.xy;
      float style = uParams.z;
      float radius = style < 0.5 ? 0.0 : 10.0;

      vec2 bf = evalBlockField(local, uBox.zw, vis, uParams.y, uSeedOff, radius);
      float alpha = bf.x;
      if (alpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec3 col = evalCardFill(local, uBox.zw, style, uPaperDark);

      // Wet capillary rim pigment darkening right along the active fiber front
      float rim = 4.0 * alpha * (1.0 - alpha);
      col *= (1.0 - 0.075 * rim);

      // Crisp 1px stock borders & inner hairline as the sheet settles
      float d = bf.y;
      float borderReady = smoothstep(0.35, 0.92, vis);
      if (style < 0.5) {
        float bLine = smoothstep(uBox.w - 1.2, uBox.w - 0.2, local.y);
        col = mix(col, vec3(0.9294, 0.898, 0.8314), bLine * 0.12 * borderReady);
        float glowX = 1.0 - abs((local.x / max(uBox.z, 1.0)) * 2.0 - 1.0);
        float glowY = smoothstep(uBox.w - 3.2, uBox.w - 0.2, local.y);
        col = mix(col, vec3(0.3294, 0.6745, 0.6078), clamp(glowX, 0.0, 1.0) * glowY * 0.29 * borderReady);
      } else if (style < 2.5) {
        float bRing = smoothstep(-1.6, -0.5, d) * (1.0 - smoothstep(-0.5, 0.6, d));
        col = mix(col, vec3(0.9294, 0.898, 0.8314), bRing * 0.14 * borderReady);
      } else {
        float bAlpha = style < 3.5 ? 0.16 : 0.30;
        float bRing = smoothstep(-1.6, -0.5, d) * (1.0 - smoothstep(-0.5, 0.6, d));
        col = mix(col, vec3(0.098, 0.098, 0.094), bRing * bAlpha * borderReady);
        if (style > 3.5) {
          float dIn = sdRoundBox(local - uBox.zw * 0.5, uBox.zw * 0.5 - vec2(7.5), 6.0);
          float inRing = (1.0 - smoothstep(0.0, 1.0, abs(dIn))) * borderReady;
          col = mix(col, vec3(0.098, 0.098, 0.094), inRing * 0.08);
        }
      }

      gl_FragColor = vec4(col * alpha, alpha);
    }
  `;

  const TEXT_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uScrollY;
    uniform float uPageW;
    uniform vec4 uBox;         // text element (left, top, width, height) in CSS viewport px
    uniform vec4 uParams;      // (vis, isOut, stockStyle, hasParent)
    uniform vec2 uSeedOff;
    uniform vec4 uParentBox;   // parent block (left, top, width, height) in CSS viewport px
    uniform vec4 uParentState; // (parentVis, parentIsOut, parentSeedX, parentSeedY)
    uniform sampler2D uPaperLight;
    uniform sampler2D uPaperDark;

    vec3 sampleBodyPaper(vec2 docCss) {
      vec3 base = texture2D(uPaperLight, fract(docCss / 256.0)).rgb;
      vec2 rg = vec2((docCss.x - 0.14 * uPageW) / 1100.0, docCss.y / 760.0);
      float ra = 0.24 * clamp(1.0 - length(rg) / 0.72, 0.0, 1.0);
      return mix(base, vec3(1.0, 0.9804, 0.9333), ra);
    }

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.999) { gl_FragColor = vec4(0.0); return; }

      vec2 vCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(vCss.x, vCss.y + uScrollY);
      vec2 local = vCss - uBox.xy;

      // Soft outer feather outside the text element's glyph box [0..w, 0..h]
      float dBox = sdRoundBox(local - uBox.zw * 0.5, uBox.zw * 0.5 + vec2(3.0), 4.0);
      float feather = 1.0 - smoothstep(0.0, 4.5, dBox);
      if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }

      // Fine type-scale capillary fibers + directional press-roller sweep
      vec2 p = local + uSeedOff;
      vec2 uv = clamp(local / max(uBox.zw, vec2(1.0)), 0.0, 1.0);
      float isOut = uParams.y;
      float sweep = isOut > 0.5
        ? (0.5 - (uv.y * 0.72 + uv.x * 0.28)) * 0.17
        : (uv.x * 0.32 + uv.y * 0.68 - 0.5) * 0.17;

      vec2 w = vec2(snoise(p * 0.020), snoise(p * 0.020 + vec2(13.7, 5.9))) * 7.5;
      float f = 0.38 * snoise((p + w) * 0.031)
              + 0.30 * snoise((p + w * 0.5) * 0.078 + vec2(7.1, -3.8))
              + 0.19 * snoise(p * 0.195 + vec2(-9.4, 12.2))
              + 0.13 * snoise(p * 0.48 + vec2(17.6, -6.1));
      float thresh = clamp(0.5 + 0.52 * f + sweep, 0.032, 0.966);
      float T = vis <= 0.001 ? 0.0 : smoothstep(thresh - 0.028, thresh + 0.028, vis);

      vec3 paper = sampleBodyPaper(docCss);
      float B = 1.0;
      vec3 cover = paper;

      if (uParams.w > 0.5) {
        float pStyle = uParams.z;
        vec2 pLocal = vCss - uParentBox.xy;
        vec3 stock = evalCardFill(pLocal, uParentBox.zw, pStyle, uPaperDark);
        float pVis = uParentState.x;
        if (pVis >= 0.999) {
          B = 1.0;
        } else if (pVis <= 0.001) {
          B = 0.0;
        } else {
          float pRad = pStyle < 0.5 ? 0.0 : 10.0;
          B = evalBlockField(pLocal, uParentBox.zw, pVis, uParentState.y, uParentState.zw, pRad).x;
        }
        cover = mix(paper, stock, B);
      }

      float reveal = B * T;
      float veilAlpha = (1.0 - reveal) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      gl_FragColor = vec4(cover * veilAlpha, veilAlpha);
    }
  `;

  // Native-Retina woodcut plate & circular mark shader (5-tap local line density
  // + 5-tap capillary bleed + analytical simplex fibers, direct to swapchain).
  const PLATE_FRAG_SRC = `
    ${GLSL_NOISE}
    uniform sampler2D uTex;
    uniform vec2 uTexel;
    uniform vec4 uParams; // (progress, mode, isDark, isCircle)
    uniform vec2 uSeedOff;
    varying vec2 vUv;

    float localDensity(vec2 uv, float radiusPx) {
      vec2 r = uTexel * radiusPx * 0.7071;
      float sum = texture2D(uTex, uv).a;
      sum += texture2D(uTex, uv + vec2( r.x,  r.y)).a;
      sum += texture2D(uTex, uv + vec2(-r.x,  r.y)).a;
      sum += texture2D(uTex, uv + vec2( r.x, -r.y)).a;
      sum += texture2D(uTex, uv + vec2(-r.x, -r.y)).a;
      return sum * 0.2;
    }

    vec3 gradeMark(vec3 c) {
      float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec3 sat = mix(vec3(luma), c, 0.92);
      return clamp((sat - 0.5) * 1.03 + 0.5, 0.0, 1.0);
    }

    void main() {
      float circleMask = 1.0;
      if (uParams.w > 0.5) {
        circleMask = 1.0 - smoothstep(0.488, 0.50, length(vUv - vec2(0.5)));
        if (circleMask <= 0.002) { gl_FragColor = vec4(0.0); return; }
      }

      vec4 base = texture2D(uTex, vUv);
      vec2 np = vUv * 18.0 + uSeedOff * 0.05;
      float w = snoise(np * 0.42);
      float grain = snoise(np + vec2(w, -w) * 0.45) * 0.62
                  + snoise(vUv * 52.0 + uSeedOff * 0.11) * 0.34
                  + snoise(vUv * 128.0 - uSeedOff * 0.07) * 0.18;
      float density = localDensity(vUv, 4.2);
      float edge = 0.062;

      if (uParams.y > 0.5) {
        if (base.a < 0.015) { gl_FragColor = vec4(0.0); return; }
        float p = clamp(uParams.x, 0.0, 1.0);
        float radial = (0.5 - length(vUv - vec2(0.5))) * 0.20;
        float t = clamp(mix(0.08, 0.80, density) + radial + 0.16 * grain, 0.04, 0.95);
        float keep = 1.0 - smoothstep(t - edge, t + edge, p);
        vec3 rgb = uParams.w > 0.5 ? gradeMark(base.rgb) : base.rgb;
        float outAlpha = base.a * keep * (1.0 - 0.30 * p) * circleMask;
        gl_FragColor = vec4(rgb * outAlpha, outAlpha);
        return;
      }

      float q = clamp(uParams.x, 0.0, 1.0);
      float bleedPx = 3.4 * (1.0 - q) * (1.0 - q * 0.35);
      vec3 bleedRgb = base.rgb;
      float bleedAlpha = base.a;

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
      float threshold = clamp(mix(0.72, 0.09, density) + radial + 0.16 * grain, 0.04, 0.95);
      float appear = smoothstep(threshold - edge, threshold + edge, q);

      float peak = 0.18 * 4.0 * q * (1.0 - q);
      vec3 rgb = uParams.w > 0.5 ? gradeMark(bleedRgb) : bleedRgb;
      if (uParams.z > 0.5) {
        rgb = mix(rgb, min(rgb * 1.12 + 0.04, vec3(1.0)), peak);
      } else {
        rgb = rgb * (1.0 - peak);
      }

      float outAlpha = mix(bleedAlpha, base.a, smoothstep(0.65, 1.0, q)) * appear * circleMask;
      gl_FragColor = vec4(rgb * outAlpha, outAlpha);
    }
  `;

  let stages = null;
  let glAttempted = false;
  const paperImgs = { light: null, dark: null };

  function compileProgram(gl, vsSrc, fsSrc) {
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

  function makeFallbackTex(gl, rgba) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    return tex;
  }

  function createGlLayer(className) {
    const canvas = document.createElement("canvas");
    canvas.className = `press-gl ${className}`;
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.visibility = "hidden";
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return null;

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    return {
      canvas,
      gl,
      quadBuf,
      w: 0,
      h: 0,
      dpr: 0,
      dirty: false,
      visible: false,
      texCache: new WeakMap(),
    };
  }

  function getStages() {
    if (glAttempted) return stages;
    glAttempted = true;
    if (!document.body) return null;

    const bg = createGlLayer("press-gl-bg");
    const fg = createGlLayer("press-gl-fg");
    if (!bg || !fg) return null;

    const blockProg = compileProgram(bg.gl, QUAD_VERT_SRC, BLOCK_FRAG_SRC);
    const textProg = compileProgram(fg.gl, QUAD_VERT_SRC, TEXT_FRAG_SRC);
    const plateProg = compileProgram(fg.gl, QUAD_VERT_SRC, PLATE_FRAG_SRC);
    if (!blockProg || !textProg || !plateProg) return null;

    const loc = (gl, prog, names) => {
      const out = { aUnit: gl.getAttribLocation(prog, "aUnit") };
      for (const n of names) out[n] = gl.getUniformLocation(prog, n);
      return out;
    };

    bg.blockProg = blockProg;
    bg.blockLoc = loc(bg.gl, blockProg, [
      "uQuad", "uView", "uDpr", "uBox", "uParams", "uSeedOff", "uPaperDark",
    ]);
    bg.paperDarkTex = makeFallbackTex(bg.gl, [0, 0, 0, 0]);

    fg.textProg = textProg;
    fg.textLoc = loc(fg.gl, textProg, [
      "uQuad", "uView", "uDpr", "uScrollY", "uPageW", "uBox", "uParams",
      "uSeedOff", "uParentBox", "uParentState", "uPaperLight", "uPaperDark",
    ]);
    fg.plateProg = plateProg;
    fg.plateLoc = loc(fg.gl, plateProg, [
      "uQuad", "uView", "uTex", "uTexel", "uParams", "uSeedOff",
    ]);
    fg.paperLightTex = makeFallbackTex(fg.gl, [231, 222, 202, 255]);
    fg.paperDarkTex = makeFallbackTex(fg.gl, [0, 0, 0, 0]);

    document.body.insertBefore(bg.canvas, document.body.firstChild);
    document.body.appendChild(fg.canvas);

    stages = { bg, fg };
    syncStageSizes();
    return stages;
  }

  function syncLayerSize(layer, vw, vh, dpr) {
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    if (layer.w === pw && layer.h === ph && layer.dpr === dpr) return;
    layer.w = pw;
    layer.h = ph;
    layer.dpr = dpr;
    layer.canvas.width = pw;
    layer.canvas.height = ph;
    layer.gl.viewport(0, 0, pw, ph);
  }

  function syncStageSizes() {
    if (!stages) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 900;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    syncLayerSize(stages.bg, vw, vh, dpr);
    syncLayerSize(stages.fg, vw, vh, dpr);
  }

  function setLayerVisible(layer, show) {
    if (layer.visible === show) return;
    layer.visible = show;
    layer.canvas.style.visibility = show ? "visible" : "hidden";
  }

  function getImageTexture(layer, img, repeat) {
    if (!img || !img.complete || img.naturalWidth <= 0) return null;
    let tex = layer.texCache.get(img);
    if (tex) return tex;
    const { gl } = layer;
    const pot =
      (img.naturalWidth & (img.naturalWidth - 1)) === 0 &&
      (img.naturalHeight & (img.naturalHeight - 1)) === 0;
    const wrap = repeat && pot ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    } catch (_err) {
      gl.deleteTexture(tex);
      return null;
    }
    layer.texCache.set(img, tex);
    return tex;
  }

  // Forces Metal/ANGLE to finalize hardware render pipeline states behind the
  // readiness gate so Frame 1 of the intro never hitches on lazy compilation.
  function warmupStages() {
    if (!stages) return;
    const { bg, fg } = stages;
    {
      const { gl, blockProg, blockLoc: L } = bg;
      gl.useProgram(blockProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, bg.quadBuf);
      gl.enableVertexAttribArray(L.aUnit);
      gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uView, 128, 128);
      gl.uniform1f(L.uDpr, 1);
      gl.uniform4f(L.uQuad, 0, 0, 1, 1);
      gl.uniform4f(L.uBox, 0, 0, 1, 1);
      gl.uniform4f(L.uParams, 0.5, 0, 1, 0);
      gl.uniform2f(L.uSeedOff, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, bg.paperDarkTex);
      gl.uniform1i(L.uPaperDark, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    {
      const { gl, textProg, textLoc: L, plateProg, plateLoc: P } = fg;
      gl.bindBuffer(gl.ARRAY_BUFFER, fg.quadBuf);
      gl.useProgram(textProg);
      gl.enableVertexAttribArray(L.aUnit);
      gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uView, 128, 128);
      gl.uniform1f(L.uDpr, 1);
      gl.uniform1f(L.uScrollY, 0);
      gl.uniform1f(L.uPageW, 128);
      gl.uniform4f(L.uQuad, 0, 0, 1, 1);
      gl.uniform4f(L.uBox, 0, 0, 1, 1);
      gl.uniform4f(L.uParams, 0.5, 0, 1, 1);
      gl.uniform2f(L.uSeedOff, 0, 0);
      gl.uniform4f(L.uParentBox, 0, 0, 1, 1);
      gl.uniform4f(L.uParentState, 0.5, 0, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fg.paperLightTex);
      gl.uniform1i(L.uPaperLight, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fg.paperDarkTex);
      gl.uniform1i(L.uPaperDark, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.useProgram(plateProg);
      gl.enableVertexAttribArray(P.aUnit);
      gl.vertexAttribPointer(P.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(P.uView, 128, 128);
      gl.uniform4f(P.uQuad, 0, 0, 1, 1);
      gl.uniform2f(P.uTexel, 0.01, 0.01);
      gl.uniform4f(P.uParams, 0.5, 0, 0, 0);
      gl.uniform2f(P.uSeedOff, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fg.paperLightTex);
      gl.uniform1i(P.uTex, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  function uploadPaperTextures() {
    if (!stages) return;
    if (paperImgs.dark) {
      const bgDk = getImageTexture(stages.bg, paperImgs.dark, true);
      const fgDk = getImageTexture(stages.fg, paperImgs.dark, true);
      if (bgDk) stages.bg.paperDarkTex = bgDk;
      if (fgDk) stages.fg.paperDarkTex = fgDk;
    }
    if (paperImgs.light) {
      const fgLt = getImageTexture(stages.fg, paperImgs.light, true);
      if (fgLt) stages.fg.paperLightTex = fgLt;
    }
    warmupStages();
  }

  // =========================================================================
  // 2. INK ITEMS & LIFECYCLE — pure state handoff, zero per-frame DOM writes
  // =========================================================================

  const M = window.PressInkMath;
  let items = [];

  const phaseOf = (item) => item.phaseOverride || item.phase;
  const isPlate = (item) => item.kind === "plate" || item.kind === "mark";
  const plateImg = (item) => item.box.querySelector("img");

  function blockStyleOf(box) {
    if (!box || !box.matches) return 1;
    if (box.matches("header.site-header")) return 0;
    if (box.matches(".plate-dark")) return 2;
    if (box.matches(".pillars-band, .rd-card")) return 1;
    if (box.matches(".project")) return 3;
    if (box.matches(".plate-paper, .resume-panel")) return 4;
    return 1;
  }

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
  }

  function acquireInk(item) {
    const st = getStages();
    if (st) {
      if (isPlate(item)) {
        const img = plateImg(item);
        const tex = getImageTexture(st.fg, img, false);
        if (!tex) return false;
        item.el.setAttribute("data-ink-gl", "1");
        item.res = {
          gl: true,
          tex,
          texW: img.naturalWidth,
          texH: img.naturalHeight,
          isDark: item.el.dataset.stock === "dark" ? 1 : 0,
          isCircle: item.kind === "mark" ? 1 : 0,
        };
        return true;
      }
      item.el.setAttribute("data-ink-gl", "1");
      item.res = { gl: true };
      return true;
    }

    // No-WebGL fallback: plates snap at 0.5; blocks and text fade cleanly.
    if (isPlate(item)) return false;
    item.res = { css: true };
    return true;
  }

  function releaseInk(item) {
    const res = item.res;
    if (!res) return;
    item.res = null;
    if (res.gl) {
      item.el.removeAttribute("data-ink-gl");
    } else if (res.css) {
      clearCssInk(item);
    }
    item.drawn.vis = -1;
    item.drawn.phase = "";
  }

  function applyInk(item) {
    const v = item.vis;
    if (v <= 0 || v >= 1) {
      releaseInk(item);
      setState(item, v >= 1 ? "done" : "pending");
      return;
    }
    if (!item.res && !acquireInk(item)) {
      setState(item, v >= 0.5 ? "done" : "pending");
      return;
    }
    const phase = phaseOf(item);
    setState(item, phase === "out" ? "evaporating" : "bleeding");
    if (item.res.css && (item.drawn.vis !== v || item.drawn.phase !== phase)) {
      paintCssInk(item);
    }
    item.drawn.vis = v;
    item.drawn.phase = phase;
  }

  // =========================================================================
  // 3. BATCHED STAGE RENDERER — 0 DOM reads/writes, drawn once per RAF tick
  // =========================================================================

  const activeBlocks = [];
  const activeTexts = [];
  const activePlates = [];

  function renderStages() {
    if (!stages) return;
    activeBlocks.length = 0;
    activeTexts.length = 0;
    activePlates.length = 0;

    const vh = cachedVh || window.innerHeight;
    const vw = cachedVw || window.innerWidth;
    const scrollY = window.scrollY;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item.res || !item.res.gl) continue;
      const top = item.docTop - scrollY;
      const bottom = item.docBottom - scrollY;
      if (bottom < -32 || top > vh + 32) continue;
      if (item.kind === "block") activeBlocks.push(item);
      else if (item.kind === "text") activeTexts.push(item);
      else activePlates.push(item);
    }

    syncStageSizes();

    // ---- Background Stage: procedural card & header stock ----
    const { bg } = stages;
    if (activeBlocks.length > 0) {
      setLayerVisible(bg, true);
      const { gl, blockProg, blockLoc: L } = bg;
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(blockProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, bg.quadBuf);
      gl.enableVertexAttribArray(L.aUnit);
      gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uView, vw, vh);
      gl.uniform1f(L.uDpr, bg.dpr);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, bg.paperDarkTex);
      gl.uniform1i(L.uPaperDark, 0);

      for (let i = 0; i < activeBlocks.length; i++) {
        const it = activeBlocks[i];
        const x = it.docLeft;
        const y = it.docTop - scrollY;
        const out = phaseOf(it) === "out" ? 1 : 0;
        gl.uniform4f(L.uQuad, x - 2, y - 2, it.w + 4, it.h + 4);
        gl.uniform4f(L.uBox, x, y, it.w, it.h);
        gl.uniform4f(L.uParams, it.vis, out, it.blockStyle, 0);
        gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      bg.dirty = true;
    } else if (bg.dirty) {
      bg.gl.clear(bg.gl.COLOR_BUFFER_BIT);
      bg.dirty = false;
      setLayerVisible(bg, false);
    }

    // ---- Foreground Stage: paper-veiled type + woodcut plates + mark ----
    const { fg } = stages;
    if (activeTexts.length > 0 || activePlates.length > 0) {
      setLayerVisible(fg, true);
      const { gl } = fg;
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindBuffer(gl.ARRAY_BUFFER, fg.quadBuf);

      if (activeTexts.length > 0) {
        const L = fg.textLoc;
        gl.useProgram(fg.textProg);
        gl.enableVertexAttribArray(L.aUnit);
        gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(L.uView, vw, vh);
        gl.uniform1f(L.uDpr, fg.dpr);
        gl.uniform1f(L.uScrollY, scrollY);
        gl.uniform1f(L.uPageW, cachedPageW || vw);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fg.paperLightTex);
        gl.uniform1i(L.uPaperLight, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, fg.paperDarkTex);
        gl.uniform1i(L.uPaperDark, 1);

        for (let i = 0; i < activeTexts.length; i++) {
          const it = activeTexts[i];
          const x = it.docLeft;
          const y = it.docTop - scrollY;
          const out = phaseOf(it) === "out" ? 1 : 0;
          const pb = it.parentBlock;
          gl.uniform4f(L.uQuad, x - 8, y - 8, it.w + 16, it.h + 16);
          gl.uniform4f(L.uBox, x, y, it.w, it.h);
          gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
          if (pb) {
            const pOut = phaseOf(pb) === "out" ? 1 : 0;
            gl.uniform4f(L.uParams, it.vis, out, pb.blockStyle, 1);
            gl.uniform4f(L.uParentBox, pb.docLeft, pb.docTop - scrollY, pb.w, pb.h);
            gl.uniform4f(L.uParentState, pb.vis, pOut, pb.seedOff[0], pb.seedOff[1]);
          } else {
            gl.uniform4f(L.uParams, it.vis, out, 0, 0);
            gl.uniform4f(L.uParentBox, 0, 0, 1, 1);
            gl.uniform4f(L.uParentState, 1, 0, 0, 0);
          }
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }

      if (activePlates.length > 0) {
        const L = fg.plateLoc;
        gl.useProgram(fg.plateProg);
        gl.enableVertexAttribArray(L.aUnit);
        gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(L.uView, vw, vh);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(L.uTex, 0);

        for (let i = 0; i < activePlates.length; i++) {
          const it = activePlates[i];
          const res = it.res;
          const x = it.docLeft;
          const y = it.docTop - scrollY;
          const out = phaseOf(it) === "out";
          const pw = Math.max(64, it.w * fg.dpr);
          const ph = Math.max(64, it.h * fg.dpr);
          gl.bindTexture(gl.TEXTURE_2D, res.tex);
          gl.uniform4f(L.uQuad, x, y, it.w, it.h);
          gl.uniform2f(L.uTexel, 1 / pw, 1 / ph);
          gl.uniform4f(L.uParams, out ? 1 - it.vis : it.vis, out ? 1 : 0, res.isDark, res.isCircle);
          gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      fg.dirty = true;
    } else if (fg.dirty) {
      fg.gl.clear(fg.gl.COLOR_BUFFER_BIT);
      fg.dirty = false;
      setLayerVisible(fg, false);
    }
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

  const INTRO_MS = { text: 1400, block: 1300, plate: 1700, mark: 1700 };
  const DEINK_MS = 900;
  const BLANK_HOLD_MS = 150;
  const LIFT_MS = 500;
  const LIFT_STAGGER_MS = 30;
  const LIFT_STAGGER_CAP_MS = 150;
  const LIFT_MAX_MS = 1500;

  function loadPaperImg(src) {
    const img = new Image();
    img.src = src;
    return (img.decode ? img.decode() : Promise.resolve()).then(
      () => img,
      () => null
    );
  }

  // Resolves once fonts, paper stock textures, and plate images are decoded,
  // or after capMs so a slow asset never leaves the page blank.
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
    const papers = Promise.all([
      loadPaperImg("/textures/paper-light.webp").then((im) => { paperImgs.light = im; }),
      loadPaperImg("/textures/paper-dark.webp").then((im) => { paperImgs.dark = im; }),
    ]);
    const cap = new Promise((resolve) =>
      setTimeout(() => { timedOut = true; resolve(); }, capMs)
    );
    return Promise.race([Promise.all([fonts, papers, ...plates]), cap]).then(() => ({
      fontsLoaded: !document.fonts || document.fonts.status === "loaded",
      platesDecoded,
      platesTotal: imgs.length,
      proceduralGL: Boolean(getStages()),
      timedOut,
    }));
  }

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

  let layoutDirty = true;
  let cachedVw = 0;
  let cachedVh = 0;
  let cachedPageW = 0;
  let cachedPageH = 0;
  let resizeObs = null;

  // Batch-reads all element boxes in document space only when layout changes,
  // so scroll and animation frames never trigger forced synchronous layout.
  function cacheLayout() {
    cachedVw = window.innerWidth;
    cachedVh = window.innerHeight;
    cachedPageW = docEl.clientWidth || cachedVw;
    const sy = window.scrollY;
    cachedPageH = docEl.scrollHeight;
    for (const item of items) {
      const r = item.box.getBoundingClientRect();
      item.docLeft = r.left;
      item.docTop = r.top + sy;
      item.docBottom = r.bottom + sy;
      item.w = r.width;
      item.h = r.height;
    }
    layoutDirty = false;
  }

  function onScreenByTop() {
    if (layoutDirty) cacheLayout();
    const vh = cachedVh;
    const sy = window.scrollY;
    return items
      .map((item) => ({ item, top: item.docTop - sy, bottom: item.docBottom - sy }))
      .filter(({ item, top, bottom }) => item.target > 0 && bottom > 0 && top < vh)
      .sort((a, b) => a.top - b.top)
      .map(({ item }) => item);
  }

  function measure() {
    if (layoutDirty) cacheLayout();
    const vh = cachedVh;
    const scrollY = window.scrollY;
    const maxScroll = Math.max(0, cachedPageH - vh);
    for (const item of items) {
      if (item.pinned) {
        item.target = 1;
        continue;
      }
      if (item.held) {
        item.target = 0;
        continue;
      }
      if (item.w === 0 && item.h === 0) {
        item.target = item.vis = 1;
        applyInk(item);
        continue;
      }
      const top = item.docTop - scrollY;
      const bottom = item.docBottom - scrollY;
      if (bottom < -0.5 * vh || top > 1.5 * vh) {
        item.target = 0;
        if (item.vis !== 0 || item.res) {
          item.vis = 0;
          applyInk(item);
        }
        continue;
      }
      const t = M.inkTarget(top, bottom, vh, scrollY, maxScroll);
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
    if (item.intro) {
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
    const scrolled = measureQueued;
    if (measureQueued) {
      measureQueued = false;
      measure();
    }
    const dt = lastNow ? Math.min(64, now - lastNow) : 16.7;
    lastNow = now;

    let busy = false;
    for (let i = 0; i < items.length; i++) {
      if (stepItem(items[i], dt)) busy = true;
    }

    renderStages();

    if (lifting && items.every((item) => item.pinned || (item.vis === 0 && !item.intro))) {
      lifting();
    }

    if (busy || measureQueued) {
      rafId = requestAnimationFrame(tick);
    } else {
      if (scrolled) renderStages();
      lastNow = 0;
      dbg.idle = true;
    }
  }

  function onScroll() {
    measureQueued = true;
    wake();
  }

  function invalidateLayout() {
    layoutDirty = true;
    measureQueued = true;
    wake();
  }

  function observeLayout(mainEl) {
    if (typeof ResizeObserver !== "function") return;
    if (!resizeObs) {
      resizeObs = new ResizeObserver(() => invalidateLayout());
    } else {
      resizeObs.disconnect();
    }
    resizeObs.observe(docEl);
    if (mainEl) resizeObs.observe(mainEl);
  }

  function makeItem(el, kind, box, seed) {
    return {
      el,
      kind,
      box,
      pinned: Boolean(el.closest("header.site-header")),
      seed,
      seedOff: M.seedOffset(seed),
      blockStyle: kind === "block" ? blockStyleOf(box) : 0,
      parentBlock: null,
      docLeft: 0,
      docTop: 0,
      docBottom: 0,
      w: 0,
      h: 0,
      vis: 0,
      target: 0,
      phase: "in",
      phaseOverride: null,
      intro: null,
      res: null,
      state: null,
      drawn: { vis: -1, phase: "" },
      held: false,
    };
  }

  function linkParentBlocks(allItems) {
    const blockByBox = new Map();
    for (const item of allItems) {
      if (item.kind === "block") blockByBox.set(item.box, item);
    }
    for (const item of allItems) {
      if (item.kind !== "text") continue;
      let node = item.el.parentElement;
      item.parentBlock = null;
      while (node && node !== document.body) {
        if (blockByBox.has(node)) {
          item.parentBlock = blockByBox.get(node);
          break;
        }
        node = node.parentElement;
      }
    }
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
      list.push(makeItem(el, "text", el, i * 5.7 + 1.9));
    });
    return list;
  }

  function startPress() {
    const st = getStages();
    uploadPaperTextures();
    items = buildItems(document);
    linkParentBlocks(items);
    items.forEach((item) => {
      setState(item, "pending");
      if (st && isPlate(item)) {
        getImageTexture(st.fg, plateImg(item), false);
      }
    });

    docEl.classList.remove("press-boot");

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", invalidateLayout, { passive: true });
    observeLayout(document.querySelector("main"));

    wireContent(document);

    layoutDirty = true;
    measure();
    startIntro(onScreenByTop(), 90);
    navHooks.leave = liftPage;
    navHooks.enter = enterPage;
    dbg.ready = true;
  }

  function wireContent(root) {
    const reinkBtn = root.querySelector("[data-reink-all]");
    if (reinkBtn) {
      reinkBtn.addEventListener("click", () => {
        layoutDirty = true;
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

  let lifting = null;
  let enterGen = 0;

  function liftOrder(list) {
    return list;
  }

  function liftPage() {
    measure();
    const vh = cachedVh;
    const sy = window.scrollY;
    const shown = items
      .filter((item) => !item.pinned && item.vis > 0)
      .map((item) => ({ item, top: item.docTop - sy, bottom: item.docBottom - sy }))
      .filter(({ bottom, top }) => bottom > 0 && top < vh)
      .sort((a, b) => a.top - b.top)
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
    linkParentBlocks(items);
    layoutDirty = true;
    observeLayout(main);
    renderStages();
    wireContent(main);
    const gen = ++enterGen;
    whenDecoded(main, 2500).then(() => {
      if (gen !== enterGen) return;
      const st = getStages();
      fresh.forEach((item) => {
        item.held = false;
        if (st && isPlate(item)) getImageTexture(st.fg, plateImg(item), false);
      });
      layoutDirty = true;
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
    if (!stages) return;
    const img = plateImg(item);
    const tex = img && stages.fg.texCache.get(img);
    if (!tex) return;
    stages.fg.gl.deleteTexture(tex);
    stages.fg.texCache.delete(img);
  }

  // =========================================================================
  // 5. PAGE NAVIGATION — htmx swaps <main>; the header never leaves
  // =========================================================================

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
    let inflight = null;
    const leave = () => Promise.resolve(hooks.leave ? hooks.leave() : undefined);

    window.htmx.config.timeout = 8000;
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";

    body.addEventListener("htmx:beforeRequest", (evt) => {
      inflight = evt.detail.xhr;
    });

    body.addEventListener("htmx:confirm", (evt) => {
      const elt = evt.detail.elt;
      if (!(elt instanceof HTMLAnchorElement)) return;
      const route = routeOf(elt.href);
      if (!route) return;
      evt.preventDefault();
      if (nav.busy || route === routeOf(location.href)) return;
      nav.busy = true;
      pendingPath = elt.href;
      leave().then(() => evt.detail.issueRequest(true));
    });

    body.addEventListener("htmx:historyCacheMiss", (evt) => {
      evt.preventDefault();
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
      window.scrollTo({ top: 0, behavior: "instant" });
      const heading = next.querySelector("h1") || next;
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
      if (hooks.enter) hooks.enter(next);
    });

    body.addEventListener("htmx:afterSettle", () => {
      nav.busy = false;
    });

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

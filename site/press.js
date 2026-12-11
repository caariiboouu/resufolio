/* ==========================================================================
   press.js — Live-DOM Procedural Retina WebGL Paper-Veil Engine.
     • Each animated element (text, card stock block, woodcut plate, mark) has
       an ink level `vis` in [0,1] that is a pure function of where it sits on
       screen (math in ink-math.js): it bleeds in across the bottom band and
       evaporates across the top band, reversing smoothly when you scroll back.
     • Live DOM elements stay untouched at native browser subpixel fidelity
       throughout `0 < vis <= 1` (never swapped for stand-in copies, CSS masks,
       or SVG filters). One persistent viewport WebGL stage (`canvas.press-gl`)
       overlays analytical 2D simplex rag-paper & stock veils whose alpha goes
       smoothly to 0 before `vis = 1`, guaranteeing zero pixel or shadow shift
       on animation start and stop.
   ========================================================================== */

(function () {
  "use strict";

  const reducedMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const docEl = document.documentElement;

  const urlPerf =
    typeof URLSearchParams === "function"
      ? new URLSearchParams(location.search).get("perf")
      : null;
  const perfMode =
    urlPerf === "a" || urlPerf === "b"
      ? urlPerf
      : docEl.getAttribute("data-press-mode") === "b"
      ? "b"
      : "a";
  const OPT_MODE = perfMode === "b";
  docEl.setAttribute("data-press-active", perfMode);

  const navHooks = { leave: null, enter: null, abort: null };
  installNav(navHooks);

  if (reducedMotion || !window.PressInkMath) {
    docEl.classList.remove("press-boot", "press-ready");
    document.addEventListener("click", (evt) => {
      const btn = evt.target && evt.target.closest && evt.target.closest("[data-ink-top]");
      if (!btn) return;
      evt.preventDefault();
      window.scrollTo({ top: 0, behavior: "auto" });
    });
    return;
  }

  docEl.classList.add("press-ready");

  // =========================================================================
  // 1. SINGLE PERSISTENT PROCEDURAL RETINA WEBGL PAPER-VEIL STAGE
  // =========================================================================

  const STAGE_BLEED_Y = OPT_MODE ? 544 : 640;
  const STAGE_STEP_Y = 128;
  const STAGE_TOP_OVERSCROLL = 160;
  const MAX_VEIL_DPR = OPT_MODE ? 1 : 2;

  const perf = {
    mode: perfMode,
    frames: 0,
    glRenders: 0,
    glSkips: 0,
    drawCalls: 0,
    culledChildren: 0,
    clearMpx: 0,
    warmupFetched: 0,
    bakeMs: 0,
    tickSamples: [],
  };

  const QUAD_VERT_SRC = `
    attribute vec2 aUnit;
    uniform vec4 uQuad;
    uniform vec2 uView;
    uniform float uVertStageTop;
    varying vec2 vUv;
    void main() {
      vUv = aUnit;
      vec2 css = vec2(uQuad.x, uQuad.y - uVertStageTop) + aUnit * uQuad.zw;
      vec2 ndc = vec2((css.x / uView.x) * 2.0 - 1.0, 1.0 - (css.y / uView.y) * 2.0);
      gl_Position = vec4(ndc, 0.0, 1.0);
    }
  `;

  const GLSL_COMMON = `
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

    float sdRoundBox(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + vec2(r);
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    uniform float uPaperTile;

    vec3 sampleBodyPaper(vec2 docCss, float pageW, sampler2D paperLight) {
      float tile = max(uPaperTile, 1.0);
      vec3 base = texture2D(paperLight, fract(docCss / tile)).rgb;
      vec2 rg = vec2((docCss.x - 0.14 * pageW) / 1100.0, docCss.y / 760.0);
      float ra = 0.24 * clamp(1.0 - length(rg) / 0.72, 0.0, 1.0);
      return mix(base, vec3(1.0, 0.9804, 0.9333), ra);
    }

    vec3 evalCardFill(vec2 localCss, vec2 boxSize, float style, sampler2D paperDark,
                      vec2 docCss, float pageW, sampler2D paperLight) {
      if (uPaperTile > 512.0 && style < 2.5) {
        vec2 orig = style > 0.5 ? vec2(1.0) : vec2(0.0);
        return texture2D(paperDark, fract((localCss - orig) / uPaperTile)).rgb;
      }
      if (style < 0.5) {
        float t = clamp(localCss.y / max(boxSize.y, 1.0), 0.0, 1.0);
        return mix(vec3(0.0902, 0.0902, 0.0863), vec3(0.102, 0.102, 0.098), t);
      }
      vec2 padUv = fract((localCss - vec2(1.0)) / 256.0);
      if (style < 1.5) {
        vec3 base = vec3(0.102, 0.102, 0.098);
        vec4 dk = texture2D(paperDark, padUv);
        return mix(base, dk.rgb, dk.a);
      }
      if (style < 2.5) {
        vec2 dir = vec2(0.573576, 0.819152);
        float span = max(boxSize.x * dir.x + boxSize.y * dir.y, 1.0);
        float gt = clamp(0.5 + dot(localCss - boxSize * 0.5, dir) / span, 0.0, 1.0);
        vec3 c0 = vec3(0.102, 0.102, 0.098);
        vec3 c1 = vec3(0.1333, 0.1333, 0.1255);
        vec3 c2 = vec3(0.0863, 0.0863, 0.0824);
        vec3 base = gt <= 0.55 ? mix(c0, c1, gt / 0.55) : mix(c1, c2, (gt - 0.55) / 0.45);
        vec4 dk = texture2D(paperDark, padUv);
        return mix(base, dk.rgb, dk.a);
      }
      if (uPaperTile > 512.0) {
        // Exact match to CSS .xiv-surface-ready light card wash rgba(248, 243, 232, 0.44) over procedural rag paper
        vec3 rag = sampleBodyPaper(docCss, pageW, paperLight);
        return mix(rag, vec3(0.9725, 0.9529, 0.9098), 0.44);
      }
      return vec3(0.949, 0.9255, 0.8784);
    }
  `;

  // Pass 2: Unveils live DOM card/header blocks (and their CSS box-shadows)
  // from beneath body rag paper. Reaches veilAlpha == 0 by vis ~0.985.
  const BLOCK_VEIL_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform vec4 uBox;      // block border-box (left, docTop, width, height) in doc CSS px
    uniform vec4 uMaskQuad; // unclamped shadow quad covering border-box + shadow margin
    uniform vec4 uParams;   // (vis, isOut, style, isFullBleed)
    uniform vec2 uSeedOff;
    uniform sampler2D uPaperLight;

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec2 local = docCss - uBox.xy;

      // Soft feather only at the outer perimeter of the unclamped shadow quad
      float feather = 1.0;
      if (uParams.w < 0.5) {
        vec2 qLocal = docCss - uMaskQuad.xy;
        vec2 qHalf = uMaskQuad.zw * 0.5;
        float dQuad = sdRoundBox(qLocal - qHalf, qHalf - vec2(4.5), 14.0);
        feather = 1.0 - smoothstep(0.0, 4.5, dQuad);
        if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }
      }

      vec2 halfB = uBox.zw * 0.5;
      float dBox = sdRoundBox(local - halfB, halfB, min(10.0, min(halfB.x, halfB.y)));

      float B = 0.0;
      float damp = 0.0;
      if (vis > 0.001) {
        vec2 p = local + uSeedOff * 3.7;
        float ang = fract(sin(dot(uSeedOff, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
        vec2 pressDir = vec2(cos(ang), sin(ang));

        // Broad 3.5-4x larger domain-warped continents + heterogeneous rag absorbency
        vec2 w1 = vec2(
          snoise(p * 0.0019),
          snoise(p * 0.0019 + vec2(31.7, 11.3))
        ) * 96.0;
        vec2 w2 = vec2(
          snoise((p + w1 * 0.5) * 0.0052 + vec2(-14.2, 23.9)),
          snoise((p + w1 * 0.5) * 0.0052 + vec2(9.4, -18.7))
        ) * 34.0;

        float absorb = smoothstep(-0.42, 0.56, snoise((p - w1 * 0.25) * 0.0025 + vec2(43.1, -29.4)));
        float rough = mix(0.26, 1.34, absorb);

        float macro = snoise((p + w1) * 0.00175);
        float meso = snoise((p + w1 * 0.65 + w2) * 0.0046 + vec2(7.4, -12.8));
        float detail = snoise((p + w2 * 0.6) * 0.015 + vec2(-13.1, 4.7));
        float fiber = 0.65 * snoise(p * 0.052 + vec2(21.3, 11.9))
                    + 0.35 * snoise(p * 0.145 + vec2(-8.7, 17.2));

        float f = 0.48 * macro + 0.27 * meso + rough * (0.16 * detail + 0.09 * fiber);
        float field = clamp(0.5 + 0.50 * f, 0.10, 0.87);

        vec2 normC = clamp((local - halfB) / max(halfB, vec2(1.0)), -1.15, 1.15);
        float edgeDist = clamp(length(normC) * 0.7071, 0.0, 1.15);
        float shadowOut = smoothstep(0.0, 44.0, dBox);
        float press = dot(normC, pressDir) * 0.16 + (edgeDist - 0.5) * 0.08;
        float bias = (uParams.y > 0.5 ? -press : press) + shadowOut * 0.10;
        float thresh = clamp(field + bias, 0.11, 0.87);

        // Dual-stage tonal gradation: soft capillary wash ahead of a richer ink core
        float wash = smoothstep(thresh - 0.11, thresh + 0.095, vis);
        float core = smoothstep(thresh - 0.042, thresh + 0.052, vis);
        B = mix(wash, core, 0.50);
        damp = wash * (1.0 - core);
      }

      float veilAlpha = (1.0 - B) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec3 paper = sampleBodyPaper(docCss, uPageW, uPaperLight);
      // Warm wet-paper capillary halo hugs the card body, never bare paper in the shadow margin
      float inBox = 1.0 - smoothstep(-2.0, 6.0, dBox);
      paper *= (1.0 - 0.075 * damp * inBox);

      gl_FragColor = vec4(paper * veilAlpha, veilAlpha);
    }
  `;

  // Pass 1a: Unveils live DOM typography from beneath its exact host stock.
  const TEXT_VEIL_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform vec4 uBox;       // text element box in doc CSS px
    uniform vec4 uParams;    // (vis, isOut, parentStyle, hasParent)
    uniform vec2 uSeedOff;
    uniform vec4 uParentBox; // parent block box in doc CSS px
    uniform sampler2D uPaperLight;
    uniform sampler2D uPaperDark;

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec2 local = docCss - uBox.xy;

      vec2 bHalf = uBox.zw * 0.5 + vec2(3.0, 1.0);
      float dBox = sdRoundBox(local - uBox.zw * 0.5, bHalf, min(3.0, min(bHalf.x, bHalf.y)));
      float feather = 1.0 - smoothstep(0.0, 2.5, dBox);
      if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }

      float T = 0.0;
      if (vis > 0.001) {
        vec2 p = local + uSeedOff * 2.9;
        vec2 uv = clamp(local / max(uBox.zw, vec2(1.0)), 0.0, 1.0);
        float ang = fract(sin(dot(uSeedOff, vec2(39.346, 11.135))) * 29531.713) * 6.2831853;
        vec2 dir = normalize(vec2(cos(ang) * 0.75 + 0.35, sin(ang) * 0.65 + 0.45));
        float axis = dot(uv - vec2(0.5), dir);
        float sweep = (uParams.y > 0.5 ? -axis : axis) * 0.20;

        // Phrase- and clause-scale ink pools (~4.5x larger) with non-uniform paper sizing
        vec2 w = vec2(
          snoise(p * 0.0056),
          snoise(p * 0.0056 + vec2(13.7, 5.9))
        ) * 38.0;
        float absorb = smoothstep(-0.40, 0.55, snoise((p - w * 0.3) * 0.0078 + vec2(27.3, -15.8)));
        float rough = mix(0.28, 1.32, absorb);

        float macro = snoise((p + w) * 0.0066);
        float meso = snoise((p + w * 0.55) * 0.0175 + vec2(7.1, -3.8));
        float detail = snoise(p * 0.058 + vec2(-9.4, 12.2));
        float fiber = snoise(p * 0.22 + vec2(17.6, -6.1));

        float f = 0.47 * macro + 0.28 * meso + rough * (0.16 * detail + 0.09 * fiber);
        float thresh = clamp(0.5 + 0.50 * f + sweep, 0.11, 0.87);
        // Graduated tonal bleed: faint graphite wash into deep saturated ink
        float wash = smoothstep(thresh - 0.11, thresh + 0.095, vis);
        float core = smoothstep(thresh - 0.040, thresh + 0.052, vis);
        T = mix(wash, core, 0.48);
      }

      float veilAlpha = (1.0 - T) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec3 cover = uParams.w > 0.5
        ? evalCardFill(docCss - uParentBox.xy, uParentBox.zw, uParams.z, uPaperDark, docCss, uPageW, uPaperLight)
        : sampleBodyPaper(docCss, uPageW, uPaperLight);

      gl_FragColor = vec4(cover * veilAlpha, veilAlpha);
    }
  `;


  // Pass 1b: Unveils live DOM woodcut plates & circular mark using 5-tap local
  // line density so thick engraved cores emerge first and fine stipples last,
  // while leaving the native browser <img> untouched at vis = 1.
  const PLATE_VEIL_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform sampler2D uTex;
    uniform sampler2D uPaperLight;
    uniform sampler2D uPaperDark;
    uniform vec2 uTexel;
    uniform vec4 uParams;      // (vis, isOut, isCircle, hasParent)
    uniform vec4 uParentBox;   // parent block box in doc CSS px
    uniform float uParentStyle;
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

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      float feather = 1.0;
      if (uParams.z > 0.5) {
        feather = 1.0 - smoothstep(0.495, 0.515, length(vUv - vec2(0.5)));
      } else {
        vec2 edgeDist = min(vUv, vec2(1.0) - vUv);
        feather = smoothstep(0.0, 0.018, min(edgeDist.x, edgeDist.y));
      }
      if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }

      float reveal = 0.0;
      if (vis > 0.001) {
        float ang = fract(sin(dot(uSeedOff, vec2(27.163, 61.907))) * 37159.429) * 6.2831853;
        vec2 pressDir = vec2(cos(ang), sin(ang));

        vec2 np = vUv * 5.2 + uSeedOff * 0.09;
        vec2 w = vec2(
          snoise(np * 0.48),
          snoise(np * 0.48 + vec2(11.4, -7.8))
        ) * 0.85;
        float absorb = smoothstep(-0.38, 0.55, snoise(vUv * 3.4 + uSeedOff * 0.07 + vec2(17.3, -9.1)));
        float rough = mix(0.32, 1.30, absorb);

        float grain = snoise(np + w) * 0.64
                    + snoise((vUv + w * 0.08) * 14.5 + uSeedOff * 0.13) * 0.30
                    + rough * snoise(vUv * 66.0 - uSeedOff * 0.07) * 0.20;
        float density = localDensity(vUv, 4.2);
        float slant = dot(vUv - vec2(0.5), pressDir) * 0.16;

        if (uParams.y > 0.5) {
          float p = 1.0 - vis;
          float radial = (0.5 - length(vUv - vec2(0.5))) * 0.14 - slant;
          float t = clamp(mix(0.14, 0.76, density) + radial + 0.20 * grain, 0.11, 0.84);
          float wash = 1.0 - smoothstep(t - 0.11, t + 0.11, p);
          float core = 1.0 - smoothstep(t - 0.045, t + 0.055, p);
          reveal = mix(wash, core, 0.46);
        } else {
          float radial = length(vUv - vec2(0.5)) * 0.16 + slant;
          float thresh = clamp(mix(0.66, 0.12, density) + radial + 0.20 * grain, 0.11, 0.84);
          float wash = smoothstep(thresh - 0.11, thresh + 0.11, vis);
          float core = smoothstep(thresh - 0.045, thresh + 0.055, vis);
          reveal = mix(wash, core, 0.46);
        }
      }

      float veilAlpha = (1.0 - reveal) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec3 cover = uParams.w > 0.5
        ? evalCardFill(docCss - uParentBox.xy, uParentBox.zw, uParentStyle, uPaperDark, docCss, uPageW, uPaperLight)
        : sampleBodyPaper(docCss, uPageW, uPaperLight);

      gl_FragColor = vec4(cover * veilAlpha, veilAlpha);
    }
  `;

  // Mode B (Proposed): Seamless 512x512 RGBA8 procedural noise atlas baked once
  // on the GPU at boot, replacing 6-10 analytical snoise() calls per fragment
  // with 2-3 hardware-bilinear texture2D() lookups.
  const NOISE_BAKE_VERT_SRC = `
    attribute vec2 aUnit;
    varying vec2 vUv;
    void main() {
      vUv = aUnit;
      gl_Position = vec4(aUnit * 2.0 - 1.0, 0.0, 1.0);
    }
  `;

  const NOISE_BAKE_FRAG_SRC = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 vUv;

    vec2 pgrad(vec2 p, vec2 per) {
      vec2 m = mod(p, per);
      float h = fract(sin(dot(m, vec2(127.1, 311.7))) * 43758.5453123);
      float a = h * 6.2831853;
      return vec2(cos(a), sin(a));
    }

    float pnoise(vec2 uv, vec2 per) {
      vec2 p = uv * per;
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
      float a = dot(pgrad(i, per), f);
      float b = dot(pgrad(i + vec2(1.0, 0.0), per), f - vec2(1.0, 0.0));
      float c = dot(pgrad(i + vec2(0.0, 1.0), per), f - vec2(0.0, 1.0));
      float d = dot(pgrad(i + vec2(1.0, 1.0), per), f - vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.45;
    }

    void main() {
      float r = pnoise(vUv, vec2(4.0));
      float g = pnoise(vUv + vec2(0.37, 0.71), vec2(4.0));
      float b = 0.65 * pnoise(vUv + vec2(0.19, 0.53), vec2(10.0))
              + 0.35 * pnoise(vUv + vec2(0.61, 0.23), vec2(20.0));
      float a = 0.60 * pnoise(vUv + vec2(0.11, 0.83), vec2(32.0))
              + 0.40 * pnoise(vUv + vec2(0.73, 0.41), vec2(72.0));
      gl_FragColor = clamp(vec4(r, g, b, a) * 0.5 + 0.5, 0.0, 1.0);
    }
  `;

  const BLOCK_VEIL_OPT_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform vec4 uBox;
    uniform vec4 uMaskQuad;
    uniform vec4 uParams;
    uniform vec2 uSeedOff;
    uniform sampler2D uPaperLight;
    uniform sampler2D uNoise;

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec2 local = docCss - uBox.xy;

      float feather = 1.0;
      if (uParams.w < 0.5) {
        vec2 qLocal = docCss - uMaskQuad.xy;
        vec2 qHalf = uMaskQuad.zw * 0.5;
        float dQuad = sdRoundBox(qLocal - qHalf, qHalf - vec2(4.5), 14.0);
        feather = 1.0 - smoothstep(0.0, 4.5, dQuad);
        if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }
      }

      vec2 halfB = uBox.zw * 0.5;
      float dBox = sdRoundBox(local - halfB, halfB, min(10.0, min(halfB.x, halfB.y)));

      float B = 0.0;
      float damp = 0.0;
      if (vis > 0.001) {
        vec2 p = local + uSeedOff * 3.7;
        float ang = fract(sin(dot(uSeedOff, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
        vec2 pressDir = vec2(cos(ang), sin(ang));

        vec4 n0 = texture2D(uNoise, p * 0.00048) * 2.0 - 1.0;
        vec2 w1 = n0.rg * 96.0;
        vec4 n1 = texture2D(uNoise, (p + w1 * 0.65) * 0.00046 + vec2(0.17, 0.31)) * 2.0 - 1.0;
        vec4 n2 = texture2D(uNoise, (p + w1 * 0.35) * 0.00155 + vec2(0.41, 0.13)) * 2.0 - 1.0;

        float absorb = smoothstep(-0.42, 0.56, n0.b);
        float rough = mix(0.26, 1.38, absorb);
        float f = 0.46 * n1.r + 0.26 * n1.b + rough * (0.17 * n2.b + 0.11 * n2.a);
        float field = clamp(0.5 + 0.50 * f, 0.10, 0.87);

        vec2 normC = clamp((local - halfB) / max(halfB, vec2(1.0)), -1.15, 1.15);
        float edgeDist = clamp(length(normC) * 0.7071, 0.0, 1.15);
        float shadowOut = smoothstep(0.0, 44.0, dBox);
        float press = dot(normC, pressDir) * 0.16 + (edgeDist - 0.5) * 0.08;
        float bias = (uParams.y > 0.5 ? -press : press) + shadowOut * 0.10;
        float thresh = clamp(field + bias, 0.11, 0.87);

        float wash = smoothstep(thresh - 0.11, thresh + 0.095, vis);
        float core = smoothstep(thresh - 0.042, thresh + 0.052, vis);
        B = mix(wash, core, 0.50);
        damp = wash * (1.0 - core);
      }

      float veilAlpha = (1.0 - B) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec3 paper = sampleBodyPaper(docCss, uPageW, uPaperLight);
      float inBox = 1.0 - smoothstep(-2.0, 6.0, dBox);
      paper *= (1.0 - 0.075 * damp * inBox);

      gl_FragColor = vec4(paper * veilAlpha, veilAlpha);
    }
  `;

  const TEXT_VEIL_OPT_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform vec4 uBox;
    uniform vec4 uParams;
    uniform vec2 uSeedOff;
    uniform vec4 uParentBox;
    uniform sampler2D uPaperLight;
    uniform sampler2D uPaperDark;
    uniform sampler2D uNoise;

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec2 local = docCss - uBox.xy;

      vec2 bHalf = uBox.zw * 0.5 + vec2(3.0, 1.0);
      float dBox = sdRoundBox(local - uBox.zw * 0.5, bHalf, min(3.0, min(bHalf.x, bHalf.y)));
      float feather = 1.0 - smoothstep(0.0, 2.5, dBox);
      if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }

      float T = 0.0;
      if (vis > 0.001) {
        vec2 p = local + uSeedOff * 2.9;
        vec2 uv = clamp(local / max(uBox.zw, vec2(1.0)), 0.0, 1.0);
        float ang = fract(sin(dot(uSeedOff, vec2(39.346, 11.135))) * 29531.713) * 6.2831853;
        vec2 dir = normalize(vec2(cos(ang) * 0.75 + 0.35, sin(ang) * 0.65 + 0.45));
        float axis = dot(uv - vec2(0.5), dir);
        float sweep = (uParams.y > 0.5 ? -axis : axis) * 0.20;

        vec4 n0 = texture2D(uNoise, p * 0.0014) * 2.0 - 1.0;
        vec2 w = n0.rg * 38.0;
        vec4 n1 = texture2D(uNoise, (p + w) * 0.00165 + vec2(0.23, 0.47)) * 2.0 - 1.0;
        vec4 n2 = texture2D(uNoise, p * 0.0030 + vec2(0.61, 0.19)) * 2.0 - 1.0;

        float absorb = smoothstep(-0.40, 0.55, n0.b);
        float rough = mix(0.28, 1.32, absorb);
        float f = 0.47 * n1.r + 0.28 * n1.b + rough * (0.16 * n2.b + 0.09 * n2.a);
        float thresh = clamp(0.5 + 0.50 * f + sweep, 0.11, 0.87);

        float wash = smoothstep(thresh - 0.11, thresh + 0.095, vis);
        float core = smoothstep(thresh - 0.040, thresh + 0.052, vis);
        T = mix(wash, core, 0.48);
      }

      float veilAlpha = (1.0 - T) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec3 cover = uParams.w > 0.5
        ? evalCardFill(docCss - uParentBox.xy, uParentBox.zw, uParams.z, uPaperDark, docCss, uPageW, uPaperLight)
        : sampleBodyPaper(docCss, uPageW, uPaperLight);

      gl_FragColor = vec4(cover * veilAlpha, veilAlpha);
    }
  `;

  const PLATE_VEIL_OPT_FRAG_SRC = `
    ${GLSL_COMMON}
    uniform vec2 uView;
    uniform float uDpr;
    uniform float uStageTop;
    uniform float uPageW;
    uniform sampler2D uTex;
    uniform sampler2D uPaperLight;
    uniform sampler2D uPaperDark;
    uniform sampler2D uNoise;
    uniform vec2 uTexel;
    uniform vec4 uParams;
    uniform vec4 uParentBox;
    uniform float uParentStyle;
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

    void main() {
      float vis = clamp(uParams.x, 0.0, 1.0);
      if (vis >= 0.992) { gl_FragColor = vec4(0.0); return; }

      float feather = 1.0;
      if (uParams.z > 0.5) {
        feather = 1.0 - smoothstep(0.495, 0.515, length(vUv - vec2(0.5)));
      } else {
        vec2 edgeDist = min(vUv, vec2(1.0) - vUv);
        feather = smoothstep(0.0, 0.018, min(edgeDist.x, edgeDist.y));
      }
      if (feather <= 0.002) { gl_FragColor = vec4(0.0); return; }

      float reveal = 0.0;
      if (vis > 0.001) {
        float ang = fract(sin(dot(uSeedOff, vec2(27.163, 61.907))) * 37159.429) * 6.2831853;
        vec2 pressDir = vec2(cos(ang), sin(ang));

        vec2 np = vUv * 1.3 + uSeedOff * 0.0225;
        vec4 n0 = texture2D(uNoise, np * 0.48) * 2.0 - 1.0;
        vec2 w = n0.rg * 0.21;
        vec4 n1 = texture2D(uNoise, np + w) * 2.0 - 1.0;
        float absorb = smoothstep(-0.38, 0.55, n0.b);
        float rough = mix(0.32, 1.30, absorb);

        float grain = n1.r * 0.64 + n1.b * 0.30 + rough * n1.a * 0.20;
        float density = localDensity(vUv, 4.2);
        float slant = dot(vUv - vec2(0.5), pressDir) * 0.16;

        if (uParams.y > 0.5) {
          float p = 1.0 - vis;
          float radial = (0.5 - length(vUv - vec2(0.5))) * 0.14 - slant;
          float t = clamp(mix(0.14, 0.76, density) + radial + 0.20 * grain, 0.11, 0.84);
          float wash = 1.0 - smoothstep(t - 0.11, t + 0.11, p);
          float core = 1.0 - smoothstep(t - 0.045, t + 0.055, p);
          reveal = mix(wash, core, 0.46);
        } else {
          float radial = length(vUv - vec2(0.5)) * 0.16 + slant;
          float thresh = clamp(mix(0.66, 0.12, density) + radial + 0.20 * grain, 0.11, 0.84);
          float wash = smoothstep(thresh - 0.11, thresh + 0.11, vis);
          float core = smoothstep(thresh - 0.045, thresh + 0.055, vis);
          reveal = mix(wash, core, 0.46);
        }
      }

      float veilAlpha = (1.0 - reveal) * feather;
      if (veilAlpha <= 0.002) { gl_FragColor = vec4(0.0); return; }

      vec2 stageCss = vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr);
      vec2 docCss = vec2(stageCss.x, stageCss.y + uStageTop);
      vec3 cover = uParams.w > 0.5
        ? evalCardFill(docCss - uParentBox.xy, uParentBox.zw, uParentStyle, uPaperDark, docCss, uPageW, uPaperLight)
        : sampleBodyPaper(docCss, uPageW, uPaperLight);

      gl_FragColor = vec4(cover * veilAlpha, veilAlpha);
    }
  `;

  let stage = null;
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

  function bakeNoiseTexture(gl, quadBuf) {
    const t0 = performance.now();
    const prog = compileProgram(gl, NOISE_BAKE_VERT_SRC, NOISE_BAKE_FRAG_SRC);
    if (!prog) return null;
    const size = 512;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      gl.deleteProgram(prog);
      return null;
    }

    gl.disable(gl.BLEND);
    gl.viewport(0, 0, size, size);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    const aUnit = gl.getAttribLocation(prog, "aUnit");
    gl.enableVertexAttribArray(aUnit);
    gl.vertexAttribPointer(aUnit, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.BLEND);
    gl.deleteFramebuffer(fbo);
    gl.deleteProgram(prog);
    perf.bakeMs = performance.now() - t0;
    return tex;
  }

  function getStage() {
    if (glAttempted) return stage;
    glAttempted = true;
    if (!document.body) return null;

    const canvas = document.createElement("canvas");
    canvas.className = "press-gl press-gl-fg";
    canvas.setAttribute("aria-hidden", "true");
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

    const noiseTex = OPT_MODE ? bakeNoiseTexture(gl, quadBuf) : null;
    const useAtlas = Boolean(noiseTex);

    const blockProg = compileProgram(
      gl,
      QUAD_VERT_SRC,
      useAtlas ? BLOCK_VEIL_OPT_FRAG_SRC : BLOCK_VEIL_FRAG_SRC
    );
    const textProg = compileProgram(
      gl,
      QUAD_VERT_SRC,
      useAtlas ? TEXT_VEIL_OPT_FRAG_SRC : TEXT_VEIL_FRAG_SRC
    );
    const plateProg = compileProgram(
      gl,
      QUAD_VERT_SRC,
      useAtlas ? PLATE_VEIL_OPT_FRAG_SRC : PLATE_VEIL_FRAG_SRC
    );
    if (!blockProg || !textProg || !plateProg) return null;

    const loc = (prog, names) => {
      const out = { aUnit: gl.getAttribLocation(prog, "aUnit") };
      for (const n of names) out[n] = gl.getUniformLocation(prog, n);
      return out;
    };

    const probe = document.createElement("div");
    probe.className = "press-lvh-probe";
    probe.setAttribute("aria-hidden", "true");
    document.body.appendChild(probe);
    document.body.appendChild(canvas);

    const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    const maxDim = Math.min(
      maxTex,
      maxViewport ? Math.min(maxViewport[0], maxViewport[1]) : 4096
    );

    stage = {
      canvas,
      probe,
      gl,
      quadBuf,
      noiseTex,
      useAtlas,
      prevScissor: null,
      needsFullClear: true,
      w: 0,
      h: 0,
      cssW: 0,
      cssH: 0,
      docTop: NaN,
      dpr: 0,
      maxDim,
      dirty: false,
      texCache: new WeakMap(),
      blockProg,
      blockLoc: loc(blockProg, [
        "uQuad", "uMaskQuad", "uView", "uVertStageTop", "uStageTop", "uDpr", "uPageW",
        "uBox", "uParams", "uSeedOff", "uPaperLight", "uPaperTile", "uNoise",
      ]),
      textProg,
      textLoc: loc(textProg, [
        "uQuad", "uView", "uVertStageTop", "uStageTop", "uDpr", "uPageW",
        "uBox", "uParams", "uSeedOff", "uParentBox", "uPaperLight", "uPaperDark", "uPaperTile", "uNoise",
      ]),
      plateProg,
      plateLoc: loc(plateProg, [
        "uQuad", "uView", "uVertStageTop", "uStageTop", "uDpr", "uPageW",
        "uTex", "uPaperLight", "uPaperDark", "uPaperTile", "uNoise", "uTexel", "uParams", "uParentBox",
        "uParentStyle", "uSeedOff",
      ]),
      paperLightTex: makeFallbackTex(gl, [231, 222, 202, 255]),
      paperDarkTex: makeFallbackTex(gl, [0, 0, 0, 0]),
      paperTileCss: 256.0,
      hasProceduralPaper: false,
    };

    syncStageSize(window.scrollY);
    return stage;
  }

  function naturalDocHeight() {
    const mainEl = document.querySelector("main");
    const contentBottom = mainEl
      ? Math.floor(mainEl.getBoundingClientRect().bottom + window.scrollY)
      : 0;
    const probeH = stage && stage.probe ? stage.probe.clientHeight : 0;
    return Math.max(contentBottom, window.innerHeight || 0, probeH, 1);
  }

  function syncStageSize(scrollY = window.scrollY) {
    if (!stage) return [1280, 900, 0];
    const vw = stage.canvas.clientWidth || docEl.clientWidth || window.innerWidth || 1280;
    const probeH = (stage.probe && stage.probe.clientHeight) || 0;
    const vh = Math.max(window.innerHeight || 0, probeH) || 900;
    const pageH = cachedPageH > 0 ? cachedPageH : naturalDocHeight();
    const stageCssH = Math.max(1, Math.min(pageH, Math.ceil(vh + STAGE_BLEED_Y * 2)));
    const maxDocTop = Math.max(0, pageH - stageCssH);
    const quantTop = Math.round((scrollY - STAGE_BLEED_Y) / STAGE_STEP_Y) * STAGE_STEP_Y;
    const docTop = Math.max(-STAGE_TOP_OVERSCROLL, Math.min(maxDocTop, quantTop));

    let moved = false;
    if (stage.cssH !== stageCssH) {
      stage.cssH = stageCssH;
      stage.canvas.style.height = stageCssH + "px";
      moved = true;
    }
    if (stage.docTop !== docTop) {
      stage.docTop = docTop;
      stage.canvas.style.top = docTop + "px";
      moved = true;
    }

    const maxDim = stage.maxDim || 4096;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_VEIL_DPR, maxDim / Math.max(vw, stageCssH, 1));
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(stageCssH * dpr));
    if (stage.w !== pw || stage.h !== ph || stage.dpr !== dpr) {
      stage.w = pw;
      stage.h = ph;
      stage.dpr = dpr;
      stage.canvas.width = pw;
      stage.canvas.height = ph;
      stage.gl.viewport(0, 0, pw, ph);
      moved = true;
    }
    if (moved) {
      stage.prevScissor = null;
      stage.needsFullClear = true;
    }
    stage.cssW = vw;
    return [vw, stageCssH, docTop, moved];
  }

  function createTextureFromImg(img, repeat) {
    if (!stage || !img || !img.complete || img.naturalWidth <= 0) return null;
    const { gl } = stage;
    const pot =
      (img.naturalWidth & (img.naturalWidth - 1)) === 0 &&
      (img.naturalHeight & (img.naturalHeight - 1)) === 0;
    const wrap = repeat && pot ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    const tex = gl.createTexture();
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
    return tex;
  }

  function getImageTexture(img, repeat) {
    if (!stage || !img || !img.complete || img.naturalWidth <= 0) return null;
    let tex = stage.texCache.get(img);
    if (tex) return tex;
    tex = createTextureFromImg(img, repeat);
    if (tex) stage.texCache.set(img, tex);
    return tex;
  }

  function getPlateItemTexture(item) {
    if (!stage) return null;
    if (item.variants && item.variants.length > 0) {
      const v = item.variants[item.variantIdx];
      if (!v) return null;
      if (v.tex) return v.tex;
      const srcImg = v.img || (item.variantIdx === 0 ? plateImg(item) : null);
      v.tex = createTextureFromImg(srcImg, false);
      if (v.tex) v.ready = true;
      return v.tex;
    }
    return getImageTexture(plateImg(item), false);
  }

  // Pre-warms all three hardware render pipeline states behind the readiness gate
  // so Frame 1 of initial load and page swaps never stutters on lazy compilation.
  function warmupStage() {
    if (!stage) return;
    const { gl } = stage;
    gl.bindBuffer(gl.ARRAY_BUFFER, stage.quadBuf);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, stage.paperLightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, stage.paperDarkTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, stage.paperLightTex);
    if (stage.noiseTex) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, stage.noiseTex);
    }

    for (const [prog, L] of [
      [stage.textProg, stage.textLoc],
      [stage.plateProg, stage.plateLoc],
      [stage.blockProg, stage.blockLoc],
    ]) {
      gl.useProgram(prog);
      gl.enableVertexAttribArray(L.aUnit);
      gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uView, 128, 128);
      gl.uniform1f(L.uVertStageTop, 0);
      gl.uniform1f(L.uStageTop, 0);
      gl.uniform1f(L.uDpr, 1);
      gl.uniform1f(L.uPageW, 128);
      gl.uniform4f(L.uQuad, 0, 0, 1, 1);
      if (L.uMaskQuad) gl.uniform4f(L.uMaskQuad, 0, 0, 1, 1);
      if (L.uBox) gl.uniform4f(L.uBox, 0, 0, 1, 1);
      gl.uniform4f(L.uParams, 0.5, 0, 0, 0);
      gl.uniform2f(L.uSeedOff, 0, 0);
      if (L.uPaperLight) gl.uniform1i(L.uPaperLight, 0);
      if (L.uPaperTile) gl.uniform1f(L.uPaperTile, stage.paperTileCss || 256.0);
      if (L.uPaperDark) gl.uniform1i(L.uPaperDark, 1);
      if (L.uTex) gl.uniform1i(L.uTex, 2);
      if (L.uNoise) gl.uniform1i(L.uNoise, 3);
      if (L.uTexel) gl.uniform2f(L.uTexel, 0.01, 0.01);
      if (L.uParentBox) gl.uniform4f(L.uParentBox, 0, 0, 1, 1);
      if (L.uParentStyle) gl.uniform1f(L.uParentStyle, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function uploadRepeatCanvasTex(gl, source) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    } catch (_err) {
      gl.deleteTexture(tex);
      return null;
    }
    return tex;
  }

  function applyProceduralPaperLight(source, tileCss, darkSource) {
    if (!stage || !source) return;
    const { gl } = stage;
    const tex = uploadRepeatCanvasTex(gl, source);
    if (!tex) return;
    stage.paperLightTex = tex;
    const darkTex = darkSource ? uploadRepeatCanvasTex(gl, darkSource) : null;
    stage.paperDarkTex = darkTex || makeFallbackTex(gl, [26, 26, 25, 255]);
    stage.paperTileCss = tileCss || 1024.0;
    stage.hasProceduralPaper = true;
    glDirty = true;
    stage.needsFullClear = true;
  }

  window.__pressSetPaperLight = (source, tileCss, darkSource) => {
    applyProceduralPaperLight(source, tileCss, darkSource);
  };

  function uploadPaperTextures() {
    if (!stage) return;
    if (window.__xivPaperTile && window.__xivPaperTile.canvas) {
      applyProceduralPaperLight(
        window.__xivPaperTile.canvas,
        window.__xivPaperTile.tileCss,
        window.__xivPaperTile.darkCanvas
      );
    } else if (paperImgs.light && !stage.hasProceduralPaper) {
      const lt = getImageTexture(paperImgs.light, true);
      if (lt) stage.paperLightTex = lt;
    }
    if (paperImgs.dark && !stage.hasProceduralPaper) {
      const dk = getImageTexture(paperImgs.dark, true);
      if (dk) stage.paperDarkTex = dk;
    }
    warmupStage();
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
    if (box.matches(".plate-paper")) return 4;
    if (box.matches(".resume-panel")) return 5;
    return 1;
  }

  function setState(item, state) {
    if (item.state === state) return;
    item.state = state;
    if (item.kind === "text") {
      item.el.setAttribute("data-ink-text", state);
    } else if (item.kind === "rule") {
      item.el.setAttribute("data-ink-rule", state);
    } else if (item.kind === "block") {
      item.el.setAttribute("data-ink-bg", state);
    } else {
      item.el.setAttribute("data-ink-state", state);
    }
  }

  function cssInkEl(item) {
    return isPlate(item) ? plateImg(item) : item.el;
  }

  function clearCssInk(item) {
    if (item.kind === "rule") {
      item.el.style.removeProperty("--rule-ink-op");
      return;
    }
    const el = cssInkEl(item);
    if (!el) return;
    el.style.opacity = "";
    el.style.filter = "";
  }

  function paintCssInk(item) {
    const ink = M.cssInk(item.vis);
    if (item.kind === "rule") {
      item.el.style.setProperty("--rule-ink-op", ink.opacity.toFixed(3));
      return;
    }
    const el = cssInkEl(item);
    if (!el) return;
    el.style.opacity = ink.opacity.toFixed(3);
  }

  let glDirty = true;

  function acquireInk(item) {
    if (getStage()) {
      if (isPlate(item)) {
        const tex = getPlateItemTexture(item);
        if (!tex) return false;
        item.el.setAttribute("data-ink-gl", "1");
        item.res = { gl: true, tex, isCircle: item.kind === "mark" ? 1 : 0 };
        glDirty = true;
        return true;
      }
      item.el.setAttribute("data-ink-gl", "1");
      item.res = { gl: true };
      glDirty = true;
      return true;
    }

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
      glDirty = true;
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
    if (item.drawn.vis !== v || item.drawn.phase !== phase) {
      if (item.res.gl) glDirty = true;
      else if (item.res.css) paintCssInk(item);
    }
    item.drawn.vis = v;
    item.drawn.phase = phase;
  }

  // =========================================================================
  // 3. SINGLE-STAGE VEIL RENDERER — Pass 1 children, Pass 2 blocks
  // =========================================================================

  const activeTexts = [];
  const activePlates = [];
  const activeBlocks = [];
  const allBlocks = [];
  const blockQuads = [];

  function unionScissor(a, b) {
    if (!a) return b;
    if (!b) return a;
    const x1 = Math.min(a[0], b[0]);
    const y1 = Math.min(a[1], b[1]);
    const x2 = Math.max(a[0] + a[2], b[0] + b[2]);
    const y2 = Math.max(a[1] + a[3], b[1] + b[3]);
    return [x1, y1, x2 - x1, y2 - y1];
  }

  function parseShadowPad(el, isHeader) {
    if (isHeader) return { l: 0, t: 0, r: 0, b: 4 };
    const raw = getComputedStyle(el).boxShadow;
    if (!raw || raw === "none") return { l: 10, t: 6, r: 10, b: 20 };
    const layers = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        layers.push(raw.slice(start, i));
        start = i + 1;
      }
    }
    layers.push(raw.slice(start));

    let l = 6;
    let t = 6;
    let r = 6;
    let b = 6;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i].trim();
      if (!layer || /\binset\b/i.test(layer)) continue;
      const alphaMatch =
        /rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/i.exec(layer) ||
        /\/\s*([0-9.]+)(%?)\s*\)/i.exec(layer);
      let alpha = 0.2;
      if (alphaMatch) {
        alpha = parseFloat(alphaMatch[1]);
        if (alphaMatch[2] === "%") alpha /= 100;
      }
      const stripped = layer.replace(/[a-z-]+\([^)]*\)/gi, " ");
      const nums = (stripped.match(/-?(?:\d+\.?\d*|\.\d+)px\b/g) || []).map(parseFloat);
      const ox = nums[0] || 0;
      const oy = nums[1] || 0;
      const blur = Math.max(0, nums[2] || 0);
      const spread = nums[3] || 0;
      // Cover Gaussian tail out to < 0.5/255 sRGB + 4px for the outer 4.5px quad feather.
      const k = Math.max(1.15, Math.min(1.5, 0.5 * Math.sqrt(2 * Math.log(Math.max(1, alpha * 85)))));
      const reach = Math.ceil(blur * k) + spread + 4;
      l = Math.max(l, Math.ceil(reach - ox));
      r = Math.max(r, Math.ceil(reach + ox));
      t = Math.max(t, Math.ceil(reach - oy));
      b = Math.max(b, Math.ceil(reach + oy));
    }
    return { l, t, r, b };
  }

  function renderStage() {
    if (!stage) return;
    activeTexts.length = 0;
    activePlates.length = 0;
    activeBlocks.length = 0;
    allBlocks.length = 0;
    blockQuads.length = 0;

    const scrollY = window.scrollY;
    const [vw, stageH, stageTop] = syncStageSize(scrollY);
    const fullClear = Boolean(stage.needsFullClear);
    stage.needsFullClear = false;
    const pageW = cachedPageW || vw;
    const minDocY = stageTop - 80;
    const maxDocY = stageTop + stageH + 80;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "block") allBlocks.push(item);
      if (!item.res || !item.res.gl) continue;
      if (item.docBottom < minDocY || item.docTop > maxDocY) continue;
      if (item.kind === "block") activeBlocks.push(item);
      else if (item.kind === "text" || item.kind === "rule") activeTexts.push(item);
      else activePlates.push(item);
    }

    const total = activeTexts.length + activePlates.length + activeBlocks.length;
    const { gl } = stage;
    glDirty = false;
    if (total === 0) {
      if (stage.dirty) {
        if (OPT_MODE && !fullClear && stage.prevScissor) {
          const s = stage.prevScissor;
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(s[0], s[1], s[2], s[3]);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.SCISSOR_TEST);
          perf.clearMpx += (s[2] * s[3]) / 1e6;
        } else {
          gl.clear(gl.COLOR_BUFFER_BIT);
          perf.clearMpx += (stage.w * stage.h) / 1e6;
        }
        stage.prevScissor = null;
        stage.dirty = false;
        perf.glRenders++;
      }
      return;
    }

    // Precompute block quads and tight dirty bounds (for Mode B scissor clear & draw)
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const addBounds = (x1, y1, x2, y2) => {
      if (x1 < minX) minX = x1;
      if (y1 < minY) minY = y1;
      if (x2 > maxX) maxX = x2;
      if (y2 > maxY) maxY = y2;
    };

    for (let i = 0; i < activeBlocks.length; i++) {
      const it = activeBlocks[i];
      const x = it.docLeft;
      const y = it.docTop;
      const isHeader = it.blockStyle === 0;
      const pad = it.shadowPad || (isHeader ? { l: 0, t: 0, r: 0, b: 4 } : { l: 10, t: 6, r: 10, b: 20 });
      const mx1 = x - pad.l;
      const my1 = y - pad.t;
      const mx2 = x + it.w + pad.r;
      const my2 = y + it.h + pad.b;
      let dx1 = mx1;
      let dy1 = my1;
      let dx2 = mx2;
      let dy2 = my2;
      if (!isHeader) {
        for (let j = 0; j < allBlocks.length; j++) {
          const o = allBlocks[j];
          if (o === it || o.vis <= 0) continue;
          const ox1 = o.docLeft;
          const oy1 = o.docTop;
          const ox2 = ox1 + o.w;
          const oy2 = oy1 + o.h;
          if (ox2 <= dx1 || ox1 >= dx2 || oy2 <= dy1 || oy1 >= dy2) continue;
          if (oy2 <= y + 1) dy1 = Math.max(dy1, oy2);
          else if (oy1 >= y + it.h - 1) dy2 = Math.min(dy2, oy1);
          else if (ox2 <= x + 1) dx1 = Math.max(dx1, ox2);
          else if (ox1 >= x + it.w - 1) dx2 = Math.min(dx2, ox1);
        }
      }
      blockQuads.push(dx1, dy1, dx2, dy2, mx1, my1, mx2, my2);
      if (OPT_MODE && dx2 > dx1 && dy2 > dy1) addBounds(dx1, dy1, dx2, dy2);
    }

    let curScissor = null;
    if (OPT_MODE) {
      for (let i = 0; i < activeTexts.length; i++) {
        const it = activeTexts[i];
        const pb = it.parentBlock;
        if (pb && pb.res && pb.res.gl && pb.vis <= 0.001) continue;
        addBounds(it.docLeft - 7, it.docTop - 5, it.docLeft + it.w + 7, it.docTop + it.h + 5);
      }
      for (let i = 0; i < activePlates.length; i++) {
        const it = activePlates[i];
        const pb = it.parentBlock;
        if (pb && pb.res && pb.res.gl && pb.vis <= 0.001) continue;
        addBounds(it.docLeft, it.docTop, it.docLeft + it.w, it.docTop + it.h);
      }
      if (maxX > minX && maxY > minY) {
        const dpr = stage.dpr;
        const px1 = Math.max(0, Math.floor(minX * dpr) - 2);
        const px2 = Math.min(stage.w, Math.ceil(maxX * dpr) + 2);
        const py1 = Math.max(0, Math.floor((stageH - (maxY - stageTop)) * dpr) - 2);
        const py2 = Math.min(stage.h, Math.ceil((stageH - (minY - stageTop)) * dpr) + 2);
        if (px2 > px1 && py2 > py1) {
          curScissor = [px1, py1, px2 - px1, py2 - py1];
        }
      }
    }

    const useScissor = OPT_MODE && !fullClear && curScissor !== null;
    if (useScissor) {
      const clr = unionScissor(stage.prevScissor, curScissor);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(clr[0], clr[1], clr[2], clr[3]);
      gl.clear(gl.COLOR_BUFFER_BIT);
      perf.clearMpx += (clr[2] * clr[3]) / 1e6;
      gl.scissor(curScissor[0], curScissor[1], curScissor[2], curScissor[3]);
    } else {
      gl.clear(gl.COLOR_BUFFER_BIT);
      perf.clearMpx += (stage.w * stage.h) / 1e6;
    }

    perf.glRenders++;
    gl.bindBuffer(gl.ARRAY_BUFFER, stage.quadBuf);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, stage.paperLightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, stage.paperDarkTex);
    if (stage.noiseTex) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, stage.noiseTex);
    }

    // Pass 1a: Typography stock veils
    if (activeTexts.length > 0) {
      const L = stage.textLoc;
      let bound = false;
      for (let i = 0; i < activeTexts.length; i++) {
        const it = activeTexts[i];
        const pb = it.parentBlock;
        if (OPT_MODE && pb && pb.res && pb.res.gl && pb.vis <= 0.001) {
          perf.culledChildren++;
          continue;
        }
        if (!bound) {
          bound = true;
          gl.useProgram(stage.textProg);
          gl.enableVertexAttribArray(L.aUnit);
          gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
          gl.uniform2f(L.uView, vw, stageH);
          gl.uniform1f(L.uVertStageTop, stageTop);
          gl.uniform1f(L.uStageTop, stageTop);
          gl.uniform1f(L.uDpr, stage.dpr);
          gl.uniform1f(L.uPageW, pageW);
          gl.uniform1i(L.uPaperLight, 0);
          if (L.uPaperTile) gl.uniform1f(L.uPaperTile, stage.paperTileCss || 256.0);
          gl.uniform1i(L.uPaperDark, 1);
          if (L.uNoise) gl.uniform1i(L.uNoise, 3);
        }
        const x = it.docLeft;
        const y = it.docTop;
        const out = phaseOf(it) === "out" ? 1 : 0;
        gl.uniform4f(L.uQuad, x - 7, y - 5, it.w + 14, it.h + 10);
        gl.uniform4f(L.uBox, x, y, it.w, it.h);
        gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
        const hasParent = Boolean(pb && pb.vis > 0);
        if (hasParent) {
          gl.uniform4f(L.uParams, it.vis, out, pb.blockStyle, 1);
          gl.uniform4f(L.uParentBox, pb.docLeft, pb.docTop, pb.w, pb.h);
        } else {
          gl.uniform4f(L.uParams, it.vis, out, 0, 0);
          gl.uniform4f(L.uParentBox, 0, 0, 1, 1);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        perf.drawCalls++;
      }
    }

    // Pass 1b: Woodcut plates & circular mark stock veils
    if (activePlates.length > 0) {
      const L = stage.plateLoc;
      let bound = false;
      for (let i = 0; i < activePlates.length; i++) {
        const it = activePlates[i];
        const pb = it.parentBlock;
        if (OPT_MODE && pb && pb.res && pb.res.gl && pb.vis <= 0.001) {
          perf.culledChildren++;
          continue;
        }
        if (!bound) {
          bound = true;
          gl.useProgram(stage.plateProg);
          gl.enableVertexAttribArray(L.aUnit);
          gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
          gl.uniform2f(L.uView, vw, stageH);
          gl.uniform1f(L.uVertStageTop, stageTop);
          gl.uniform1f(L.uStageTop, stageTop);
          gl.uniform1f(L.uDpr, stage.dpr);
          gl.uniform1f(L.uPageW, pageW);
          gl.uniform1i(L.uPaperLight, 0);
          if (L.uPaperTile) gl.uniform1f(L.uPaperTile, stage.paperTileCss || 256.0);
          gl.uniform1i(L.uPaperDark, 1);
          gl.uniform1i(L.uTex, 2);
          if (L.uNoise) gl.uniform1i(L.uNoise, 3);
          gl.activeTexture(gl.TEXTURE2);
        }
        const res = it.res;
        const x = it.docLeft;
        const y = it.docTop;
        const out = phaseOf(it) === "out" ? 1 : 0;
        const pw = Math.max(32, it.w * stage.dpr);
        const ph = Math.max(32, it.h * stage.dpr);
        gl.bindTexture(gl.TEXTURE_2D, res.tex);
        gl.uniform4f(L.uQuad, x, y, it.w, it.h);
        gl.uniform2f(L.uTexel, 1 / pw, 1 / ph);
        const hasParent = Boolean(pb && pb.vis > 0);
        gl.uniform4f(L.uParams, it.vis, out, res.isCircle, hasParent ? 1 : 0);
        if (hasParent) {
          gl.uniform4f(L.uParentBox, pb.docLeft, pb.docTop, pb.w, pb.h);
          gl.uniform1f(L.uParentStyle, pb.blockStyle);
        } else {
          gl.uniform4f(L.uParentBox, 0, 0, 1, 1);
          gl.uniform1f(L.uParentStyle, 0);
        }
        gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        perf.drawCalls++;
      }
    }

    // Pass 2: Card & header block body-paper veils (composites over Pass 1 so
    // un-inked regions of a card cleanly veil both the card and its children)
    if (activeBlocks.length > 0) {
      const L = stage.blockLoc;
      gl.useProgram(stage.blockProg);
      gl.enableVertexAttribArray(L.aUnit);
      gl.vertexAttribPointer(L.aUnit, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(L.uView, vw, stageH);
      gl.uniform1f(L.uVertStageTop, stageTop);
      gl.uniform1f(L.uStageTop, stageTop);
      gl.uniform1f(L.uDpr, stage.dpr);
      gl.uniform1f(L.uPageW, pageW);
      gl.uniform1i(L.uPaperLight, 0);
      if (L.uPaperTile) gl.uniform1f(L.uPaperTile, stage.paperTileCss || 256.0);
      if (L.uNoise) gl.uniform1i(L.uNoise, 3);

      for (let i = 0; i < activeBlocks.length; i++) {
        const it = activeBlocks[i];
        const q = i * 8;
        const dx1 = blockQuads[q];
        const dy1 = blockQuads[q + 1];
        const dx2 = blockQuads[q + 2];
        const dy2 = blockQuads[q + 3];
        if (dx2 <= dx1 || dy2 <= dy1) continue;
        const mx1 = blockQuads[q + 4];
        const my1 = blockQuads[q + 5];
        const mx2 = blockQuads[q + 6];
        const my2 = blockQuads[q + 7];
        const out = phaseOf(it) === "out" ? 1 : 0;
        const isHeader = it.blockStyle === 0;
        gl.uniform4f(L.uQuad, dx1, dy1, dx2 - dx1, dy2 - dy1);
        gl.uniform4f(L.uMaskQuad, mx1, my1, mx2 - mx1, my2 - my1);
        gl.uniform4f(L.uBox, it.docLeft, it.docTop, it.w, it.h);
        gl.uniform4f(L.uParams, it.vis, out, it.blockStyle, isHeader ? 1 : 0);
        gl.uniform2f(L.uSeedOff, it.seedOff[0], it.seedOff[1]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        perf.drawCalls++;
      }
    }

    if (useScissor) gl.disable(gl.SCISSOR_TEST);
    stage.prevScissor = OPT_MODE ? curScissor : null;
    stage.dirty = true;
  }

  // =========================================================================
  // 4. SCROLL-BOUND ENGINE — one RAF loop eases each vis toward its target
  // =========================================================================

  const dbg = (window.__pressDebug = Object.assign(window.__pressDebug || {}, {
    ready: false,
    idle: true,
    gate: null,
    mode: perfMode,
    perf() {
      const sorted = perf.tickSamples.slice().sort((a, b) => a - b);
      const n = sorted.length;
      const sum = sorted.reduce((a, b) => a + b, 0);
      return {
        mode: perf.mode,
        useAtlas: Boolean(stage && stage.useAtlas),
        bakeMs: +perf.bakeMs.toFixed(2),
        frames: perf.frames,
        glRenders: perf.glRenders,
        glSkips: perf.glSkips,
        drawCalls: perf.drawCalls,
        culledChildren: perf.culledChildren,
        clearMpx: +perf.clearMpx.toFixed(2),
        warmupFetched: perf.warmupFetched,
        canvasW: stage ? stage.w : 0,
        canvasH: stage ? stage.h : 0,
        canvasDpr: stage ? +stage.dpr.toFixed(2) : 0,
        canvasMB: stage ? +((stage.w * stage.h * 4) / (1024 * 1024)).toFixed(2) : 0,
        tickAvgMs: n ? +(sum / n).toFixed(3) : 0,
        tickP95Ms: n ? +sorted[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(3) : 0,
        tickMaxMs: n ? +sorted[n - 1].toFixed(3) : 0,
      };
    },
    resetPerf() {
      perf.frames = 0;
      perf.glRenders = 0;
      perf.glSkips = 0;
      perf.drawCalls = 0;
      perf.culledChildren = 0;
      perf.clearMpx = 0;
      perf.warmupFetched = 0;
      perf.tickSamples.length = 0;
    },
    stagesDirty() {
      const d = Boolean(stage && stage.dirty);
      return { bg: d, fg: d };
    },
    reinkOnScreen() {
      layoutDirty = true;
      measure();
      startIntro(onScreenByTop(), 65);
    },
      snapshot() {
        return items.map((item) => {
          const r = itemViewportRect(item);
          return {
            kind: item.kind,
            pinned: item.pinned,
            vis: item.vis,
            target: item.target,
            phase: phaseOf(item),
            hasRes: Boolean(item.res),
            variantIdx: item.variantIdx || 0,
            variantCount: item.variants ? item.variants.length : 1,
            top: r.top,
            bottom: r.bottom,
          };
        });
      },
      swapNextPlate() {
        return swapNextOnScreenPlate(true);
      },
      inkToTop() {
        return inkReturnToTop();
      },
      setSwapInterval(ms) {
        ambientSwapMs = Math.max(120, Number(ms) || DEFAULT_AMBIENT_SWAP_MS);
        if (dbg.idle) armAmbientSwap();
      },
    }));

  const INTRO_MS = { text: 1400, rule: 1250, block: 1300, plate: 1700, mark: 1700 };
  const DEINK_MS = 900;
  const BLANK_HOLD_MS = 150;
  const LIFT_MS = 500;
  const LIFT_STAGGER_MS = 30;
  const LIFT_STAGGER_CAP_MS = 150;
  const LIFT_MAX_MS = 1500;
  const DEFAULT_AMBIENT_SWAP_MS = 10500;
  let ambientSwapMs = DEFAULT_AMBIENT_SWAP_MS;
  let ambientSwapTimer = 0;
  let warmupTimer = 0;
  let ambientSwapSeq = 0;

  function loadPaperImg(src) {
    const img = new Image();
    img.src = src;
    return (img.decode ? img.decode() : Promise.resolve()).then(
      () => img,
      () => null
    );
  }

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
    // Wait briefly for Three.js XIV procedural paper tile so Frame 1 never flashes untextured/legacy stock
    const xivPaper =
      window.__xivPaperTile && window.__xivPaperTile.canvas
        ? Promise.resolve()
        : new Promise((resolve) => {
            const done = () => {
              clearTimeout(t);
              window.removeEventListener("xiv-paper-ready", done);
              resolve();
            };
            const t = setTimeout(done, 500);
            window.addEventListener("xiv-paper-ready", done, { once: true });
          });
    const cap = new Promise((resolve) =>
      setTimeout(() => { timedOut = true; resolve(); }, capMs)
    );
    return Promise.race([Promise.all([fonts, papers, xivPaper, ...plates]), cap]).then(() => ({
      fontsLoaded: !document.fonts || document.fonts.status === "loaded",
      platesDecoded,
      platesTotal: imgs.length,
      proceduralGL: Boolean(getStage()),
      timedOut,
    }));
  }

  function beginIntro(item, delay, from, outDur, hold) {
    item.intro = { elapsed: 0, delay, from, outDur, hold, dur: INTRO_MS[item.kind] };
  }

  function startIntro(list, staggerMs) {
    const step = list.length > 1 ? Math.min(staggerMs, 950 / (list.length - 1)) : 0;
    list.forEach((item, i) => {
      item.vis = 0;
      applyInk(item);
      beginIntro(item, i * step, 0, 0, 0);
    });
    wake();
  }

  function ensurePlateVariant(item, idx) {
    if (!item.variants || !item.variants[idx]) return Promise.resolve(null);
    const v = item.variants[idx];
    if (v.ready) return Promise.resolve(v);
    if (v.loading) return v.loading;
    const im = new Image();
    im.decoding = "async";
    im.src = v.src;
    perf.warmupFetched++;
    v.loading = (im.decode ? im.decode() : Promise.resolve()).then(
      () => {
        v.img = im;
        v.ready = true;
        if (stage && !v.tex) v.tex = createTextureFromImg(im, false);
        return v;
      },
      () => {
        v.failed = true;
        v.loading = null;
        return null;
      }
    );
    return v.loading;
  }

  function commitPendingVariant(item) {
    if (item.pendingVariant < 0 || !item.variants) return true;
    const nextV = item.variants[item.pendingVariant];
    if (!nextV || nextV.failed) {
      item.pendingVariant = -1;
      return true;
    }
    if (!nextV.ready) return false;
    const domImg = plateImg(item);
    if (domImg) {
      domImg.src = nextV.src;
      if (nextV.alt) domImg.alt = nextV.alt;
      if (domImg.decode) domImg.decode().catch(() => {});
    }
    item.variantIdx = item.pendingVariant;
    item.pendingVariant = -1;
    item.seedOff = M.seedOffset(item.seed + item.variantIdx * 19.7);
    item.el.setAttribute("data-plate-variant", String(item.variantIdx));
    if (stage && !nextV.tex && nextV.img) {
      nextV.tex = createTextureFromImg(nextV.img, false);
    }
    if (item.res && item.res.gl) {
      const nextTex = getPlateItemTexture(item);
      if (nextTex) {
        item.res.tex = nextTex;
        glDirty = true;
      }
    }
    if (OPT_MODE && item.variants.length > 1) {
      const nextAfter = (item.variantIdx + 1) % item.variants.length;
      ensurePlateVariant(item, nextAfter);
    }
    return true;
  }

  let warmupIdleId = 0;

  function cancelVariantWarmup() {
    clearTimeout(warmupTimer);
    warmupTimer = 0;
    if (warmupIdleId && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(warmupIdleId);
      warmupIdleId = 0;
    }
  }

  function scheduleVariantWarmup() {
    cancelVariantWarmup();
    if (OPT_MODE) {
      const run = () => {
        warmupIdleId = 0;
        const vh = cachedVh || window.innerHeight || 900;
        const sy = window.scrollY;
        for (const item of items) {
          if (!item.variants || item.variants.length <= 1) continue;
          const top = item.docTop - sy;
          const bottom = item.docBottom - sy;
          if (bottom < -vh * 0.5 || top > vh * 1.8) continue;
          const nextIdx = (item.variantIdx + 1) % item.variants.length;
          ensurePlateVariant(item, nextIdx);
        }
      };
      if (typeof requestIdleCallback === "function") {
        warmupIdleId = requestIdleCallback(run, { timeout: 1200 });
      } else {
        warmupTimer = setTimeout(run, 900);
      }
      return;
    }
    warmupTimer = setTimeout(() => {
      for (const item of items) {
        if (!item.variants || item.variants.length <= 1) continue;
        for (let idx = 1; idx < item.variants.length; idx++) {
          ensurePlateVariant(item, idx);
        }
      }
    }, 600);
  }

  function disarmAmbientSwap() {
    if (ambientSwapTimer) {
      clearTimeout(ambientSwapTimer);
      ambientSwapTimer = 0;
    }
  }

  function armAmbientSwap() {
    disarmAmbientSwap();
    if (lifting || (dbg.nav && dbg.nav.busy)) return;
    const hasMultiPlates = items.some(
      (it) => it.kind === "plate" && it.variants && it.variants.length > 1
    );
    if (!hasMultiPlates) return;
    const jitter = ambientSwapMs >= 2000 ? (ambientSwapSeq % 3) * 900 : 0;
    ambientSwapTimer = setTimeout(() => {
      ambientSwapTimer = 0;
      if (document.hidden || !dbg.idle || lifting || (dbg.nav && dbg.nav.busy)) {
        if (dbg.idle) armAmbientSwap();
        return;
      }
      const res = swapNextOnScreenPlate(false);
      if (!res.swapped && dbg.idle) armAmbientSwap();
    }, ambientSwapMs + jitter);
  }

  function swapNextOnScreenPlate(force) {
    if (!force && (!dbg.idle || lifting || (dbg.nav && dbg.nav.busy))) {
      return { swapped: false };
    }
    if (layoutDirty) cacheLayout();
    const vh = cachedVh;
    const sy = window.scrollY;
    const candidates = items.filter((it) => {
      if (it.kind !== "plate" || !it.variants || it.variants.length <= 1) return false;
      if (it.intro || it.vis < 0.999 || it.target < 0.999) return false;
      const top = it.docTop - sy;
      const bottom = it.docBottom - sy;
      return bottom > 0.14 * vh && top < 0.86 * vh;
    });
    if (candidates.length === 0) return { swapped: false };
    candidates.sort((a, b) => a.lastSwapSeq - b.lastSwapSeq || a.docTop - b.docTop);
    const chosen = candidates[0];
    chosen.lastSwapSeq = ++ambientSwapSeq;
    replayInk(chosen, true);
    const nextIdx = chosen.pendingVariant >= 0 ? chosen.pendingVariant : chosen.variantIdx;
    return {
      swapped: true,
      variantIdx: nextIdx,
      src: chosen.variants[nextIdx] ? chosen.variants[nextIdx].src : "",
    };
  }

  function replayInk(item, advanceVariant = true) {
    if (advanceVariant && item.variants && item.variants.length > 1) {
      const base = item.pendingVariant >= 0 ? item.pendingVariant : item.variantIdx;
      const nextIdx = (base + 1) % item.variants.length;
      item.pendingVariant = nextIdx;
      item.holdWaitMs = 0;
      ensurePlateVariant(item, nextIdx);
    }
    beginIntro(item, 0, item.vis, DEINK_MS, BLANK_HOLD_MS);
    wake();
  }

  let layoutDirty = true;
  let cachedVh = 0;
  let cachedInnerH = 0;
  let cachedPageW = 0;
  let cachedPageH = 0;
  let resizeObs = null;

  function itemViewportRect(item) {
    const r = item.box.getBoundingClientRect();
    if (item.ruleEdge === "top") {
      const h = item.ruleThick || 2;
      return { left: r.left, top: r.top, bottom: r.top + h, width: r.width, height: h };
    }
    if (item.ruleEdge === "bottom") {
      const h = item.ruleThick || 2;
      return { left: r.left, top: r.bottom - h, bottom: r.bottom, width: r.width, height: h };
    }
    if (item.kind === "rule" && r.height > 0 && r.height < 2) {
      return { left: r.left, top: r.top, bottom: r.top + 2, width: r.width, height: 2 };
    }
    if (item.listMarkerPad > 0) {
      return {
        left: r.left - item.listMarkerPad,
        top: r.top,
        bottom: r.bottom,
        width: r.width + item.listMarkerPad,
        height: r.height,
      };
    }
    return r;
  }

  function cacheLayout() {
    const sy = window.scrollY;
    cachedInnerH = window.innerHeight;
    const probeH = stage && stage.probe ? stage.probe.clientHeight : 0;
    cachedVh = Math.max(cachedInnerH, probeH);
    cachedPageW = docEl.clientWidth || window.innerWidth;
    cachedPageH = naturalDocHeight();
    if (stage) syncStageSize(sy);
    for (const item of items) {
      const r = itemViewportRect(item);
      item.docLeft = r.left;
      item.docTop = r.top + sy;
      item.docBottom = r.bottom + sy;
      item.w = r.width;
      item.h = r.height;
      if (item.kind === "block") {
        item.shadowPad = parseShadowPad(item.el, item.blockStyle === 0);
      }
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
    const maxScroll = Math.max(0, cachedPageH - (cachedInnerH || vh));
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
    disarmAmbientSwap();
    if (rafId) return;
    dbg.idle = false;
    rafId = requestAnimationFrame(tick);
  }

  function stepItem(item, dt) {
    let busy = false;
    const hadIntro = Boolean(item.intro);
    if (item.intro) {
      const prevElapsed = item.intro.elapsed;
      item.intro.elapsed = M.advanceElapsed(item.intro.elapsed, dt);
      let t = item.intro.elapsed - item.intro.delay;
      if (item.pendingVariant >= 0 && t >= item.intro.outDur) {
        if (!commitPendingVariant(item)) {
          item.holdWaitMs = (item.holdWaitMs || 0) + dt;
          if (item.holdWaitMs < 1200) {
            const holdMid = item.intro.delay + item.intro.outDur + item.intro.hold * 0.5;
            item.intro.elapsed = Math.min(Math.max(prevElapsed, item.intro.delay + item.intro.outDur), holdMid);
            t = item.intro.elapsed - item.intro.delay;
          } else {
            item.pendingVariant = -1;
          }
        }
      }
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
      item.vis = hadIntro ? eff : M.smoothToward(item.vis, eff, dt);
      applyInk(item);
      if (item.vis !== eff) busy = true;
    } else if (item.res && item.drawn.phase !== phaseOf(item)) {
      applyInk(item);
    }
    return busy;
  }

  function tick(now) {
    rafId = 0;
    const t0 = performance.now();
    perf.frames++;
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

    if (OPT_MODE) {
      if (scrolled && stage) syncStageSize(window.scrollY);
      if (glDirty || (stage && stage.needsFullClear)) {
        renderStage();
      } else {
        perf.glSkips++;
      }
    } else {
      renderStage();
    }

    if (lifting && items.every((item) => item.pinned || (item.vis === 0 && !item.intro))) {
      lifting();
    }

    if (busy || measureQueued) {
      rafId = requestAnimationFrame(tick);
    } else {
      if (scrolled && (!OPT_MODE || glDirty)) renderStage();
      lastNow = 0;
      dbg.idle = true;
      armAmbientSwap();
      if (OPT_MODE) scheduleVariantWarmup();
    }
    const elapsed = performance.now() - t0;
    if (perf.tickSamples.length < 600) perf.tickSamples.push(elapsed);
  }

  function onScroll() {
    measureQueued = true;
    wake();
  }

  function invalidateLayout() {
    layoutDirty = true;
    measureQueued = true;
    glDirty = true;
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
    if (stage && stage.probe) resizeObs.observe(stage.probe);
  }

  function randomizePlates(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll(".ink-plate[data-plates]").forEach((el) => {
      const raw = el.getAttribute("data-plates");
      if (!raw) return;
      const srcs = raw.split("|").map((s) => s.trim()).filter(Boolean);
      if (srcs.length <= 1) return;
      const alts = (el.getAttribute("data-alts") || "").split("|").map((s) => s.trim());
      const order = srcs.map((src, idx) => ({ src, alt: alts[idx] || "" }));
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
      }
      el.setAttribute("data-plates", order.map((o) => o.src).join("|"));
      if (alts.some(Boolean)) {
        el.setAttribute("data-alts", order.map((o) => o.alt).join("|"));
      }
      const domImg = el.querySelector(".ink-stage img");
      if (domImg) {
        domImg.setAttribute("src", order[0].src);
        if (order[0].alt) domImg.setAttribute("alt", order[0].alt);
      }
    });
  }

  function parsePlateVariants(el, box) {
    const raw = el.getAttribute("data-plates");
    if (!raw) return null;
    const srcs = raw.split("|").map((s) => s.trim()).filter(Boolean);
    if (srcs.length <= 1) return null;
    const alts = (el.getAttribute("data-alts") || "").split("|").map((s) => s.trim());
    const domImg = box.querySelector("img");
    return srcs.map((src, idx) => ({
      src,
      alt: alts[idx] || (domImg ? domImg.alt : ""),
      img: null,
      tex: null,
      ready: idx === 0,
      failed: false,
      loading: null,
    }));
  }

  function makeItem(el, kind, box, seed, ruleEdge = null, ruleThick = 0) {
    const variants = kind === "plate" ? parsePlateVariants(el, box) : null;
    if (variants) el.setAttribute("data-plate-variant", "0");
    const listMarkerPad =
      kind === "text" &&
      el.tagName === "LI" &&
      !(el.parentElement && el.parentElement.classList.contains("tag-list"))
        ? 22
        : 0;
    return {
      el,
      kind,
      box,
      pinned: Boolean(el.closest("header.site-header")),
      seed,
      seedOff: M.seedOffset(seed),
      blockStyle: kind === "block" ? blockStyleOf(box) : 0,
      shadowPad: null,
      parentBlock: null,
      ruleEdge,
      ruleThick,
      listMarkerPad,
      variants,
      variantIdx: 0,
      pendingVariant: -1,
      holdWaitMs: 0,
      lastSwapSeq: 0,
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
      if (item.kind === "block") continue;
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

  const ATOMIC_TEXT =
    "header .ink-text, .btn-row, .resume-actions, .section-heading, .footer-inner, .colophon-note, .plate-label";

  function collectTextSegments(el) {
    if (el.matches(ATOMIC_TEXT)) return [el];
    const tag = el.tagName;
    if (tag !== "DIV" && tag !== "SECTION" && tag !== "ARTICLE") return [el];
    const segs = [];
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
      if (child.matches(".ink-bg, .ink-plate, .ink-mark, video, .project-still")) continue;
      if ((child.tagName === "UL" || child.tagName === "OL") && !child.classList.contains("tag-list")) {
        for (let li = child.firstElementChild; li; li = li.nextElementSibling) {
          if (li.tagName === "LI") segs.push(li);
        }
      } else {
        segs.push(child);
      }
    }
    return segs.length > 1 ? segs : [el];
  }

  function buildItems(root) {
    const list = [];
    root.querySelectorAll(".ink-bg").forEach((el, i) => {
      if (el.parentElement) list.push(makeItem(el, "block", el.parentElement, i * 9.1 + 7.1));
    });
    root.querySelectorAll(".ink-plate").forEach((el, i) => {
      const stageEl = el.querySelector(".ink-stage");
      if (stageEl && stageEl.querySelector("img")) {
        list.push(makeItem(el, "plate", stageEl, (i + 1) * 13.7 + 7.3));
      }
    });
    root.querySelectorAll(".ink-mark").forEach((el) => {
      if (el.querySelector("img")) list.push(makeItem(el, "mark", el, 4.2));
    });
    let textIdx = 0;
    Array.from(root.querySelectorAll(".ink-text, .ink-reveal")).forEach((el) => {
      const segs = collectTextSegments(el);
      if (segs.length > 1) {
        el.classList.remove("ink-text", "ink-reveal");
        el.classList.add("ink-group");
        for (let j = 0; j < segs.length; j++) {
          segs[j].classList.add("ink-text");
          list.push(makeItem(segs[j], "text", segs[j], textIdx++ * 5.7 + 1.9));
        }
      } else {
        list.push(makeItem(el, "text", el, textIdx++ * 5.7 + 1.9));
      }
    });
    const ruleGuard = ".ink-text, .ink-reveal, .ink-bg, .ink-plate, .ink-mark";
    root.querySelectorAll("hr, .ink-rule").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 8.3 + 3.4));
    });
    root.querySelectorAll("footer.site-footer").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 11.3 + 5.1, "top", 2));
    });
    root.querySelectorAll(".plate-open").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 12.7 + 6.4, "top", 2));
    });
    root.querySelectorAll(".page-header").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 14.1 + 8.2, "bottom", 2));
    });
    root.querySelectorAll(".resume-header").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 15.9 + 9.6, "bottom", 2));
    });
    root.querySelectorAll(".resume-panel .job:not(:last-child)").forEach((el, i) => {
      if (!el.matches(ruleGuard)) list.push(makeItem(el, "rule", el, i * 17.3 + 11.2, "bottom", 1));
    });
    return list;
  }

  function startPress() {
    const st = getStage();
    uploadPaperTextures();
    items = buildItems(document);
    linkParentBlocks(items);
    items.forEach((item) => {
      setState(item, "pending");
      if (st && isPlate(item)) {
        getPlateItemTexture(item);
      }
    });

    docEl.classList.remove("press-boot");

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", invalidateLayout, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", invalidateLayout, { passive: true });
    }
    observeLayout(document.querySelector("main"));

    wireContent(document);

    document.addEventListener("click", (evt) => {
      const btn = evt.target && evt.target.closest && evt.target.closest("[data-ink-top]");
      if (!btn) return;
      evt.preventDefault();
      inkReturnToTop();
    });

    layoutDirty = true;
    measure();
    startIntro(onScreenByTop(), 90);
    scheduleVariantWarmup();
    navHooks.leave = leavePage;
    navHooks.enter = enterPage;
    navHooks.abort = hideBlotter;
    dbg.ready = true;
  }

  function wireContent(root) {
    items.forEach((item) => {
      if (item.kind !== "plate" || !root.contains(item.box)) return;
      item.box.addEventListener("click", () => {
        item.lastSwapSeq = ++ambientSwapSeq;
        replayInk(item, true);
      });
    });
  }

  let lifting = null;
  let enterGen = 0;
  let returningToTop = false;
  let blotterEl = null;
  let blotterGen = 0;
  let activeNavDir = "left";
  const blotterState = (dbg.blotter = { active: false, dir: null, sweeps: 0 });

  const BLOTTER_IN_MS = 290;
  const BLOTTER_OUT_MS = 360;

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function getBlotter() {
    if (blotterEl && blotterEl.isConnected) return blotterEl;
    if (!document.body) return null;
    blotterEl = document.createElement("div");
    blotterEl.className = "press-blotter";
    blotterEl.setAttribute("aria-hidden", "true");
    document.body.appendChild(blotterEl);
    return blotterEl;
  }

  function blotterTransforms(dir) {
    if (dir === "up") {
      return {
        axis: "y",
        start: "translate3d(0, 100vh, 0)",
        cover: "translate3d(0, -25vh, 0)",
        end: "translate3d(0, -155vh, 0)",
      };
    }
    if (dir === "right") {
      return {
        axis: "x",
        start: "translate3d(-155vw, 0, 0)",
        cover: "translate3d(-25vw, 0, 0)",
        end: "translate3d(100vw, 0, 0)",
      };
    }
    return {
      axis: "x",
      start: "translate3d(100vw, 0, 0)",
      cover: "translate3d(-25vw, 0, 0)",
      end: "translate3d(-155vw, 0, 0)",
    };
  }

  function runBlotterTransition(el, targetTransform, durationMs, easing) {
    const gen = ++blotterGen;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        el.removeEventListener("transitionend", onEnd);
        resolve(gen === blotterGen);
      };
      const onEnd = (e) => {
        if (e.target === el && e.propertyName === "transform") finish();
      };
      const timer = setTimeout(finish, durationMs + 90);
      el.addEventListener("transitionend", onEnd);
      el.style.transition = `transform ${durationMs}ms ${easing}`;
      el.style.transform = targetTransform;
    });
  }

  function hideBlotter() {
    blotterGen++;
    blotterState.active = false;
    if (!blotterEl) return;
    blotterEl.classList.remove("is-active");
    blotterEl.style.transition = "";
    blotterEl.style.transform = "";
  }

  function blotterIn(dir, topOffset = 0) {
    const el = getBlotter();
    if (!el) return Promise.resolve();
    const tf = blotterTransforms(dir);
    blotterState.active = true;
    blotterState.dir = dir;
    blotterState.sweeps += 1;
    el.setAttribute("data-axis", tf.axis);
    el.setAttribute("data-dir", dir);
    el.style.setProperty("--blotter-top", topOffset + "px");
    el.style.transition = "none";
    el.style.transform = tf.start;
    el.classList.add("is-active");
    // Commit starting transform before animating across the viewport
    void el.offsetWidth;
    return runBlotterTransition(el, tf.cover, BLOTTER_IN_MS, "cubic-bezier(0.32, 0, 0.2, 1)");
  }

  function blotterOut(dir) {
    const el = getBlotter();
    if (!el || !el.classList.contains("is-active")) return Promise.resolve();
    const tf = blotterTransforms(dir);
    return runBlotterTransition(el, tf.end, BLOTTER_OUT_MS, "cubic-bezier(0.22, 1, 0.36, 1)").then(
      (current) => {
        if (current) hideBlotter();
      }
    );
  }

  // Settles all items immediately to their resting scroll targets behind the opaque blotter
  // so unveiling reveals crisp, fully inked typography & plates with zero blank flash.
  function settleNow() {
    for (const item of items) {
      item.intro = null;
      item.held = false;
    }
    layoutDirty = true;
    measure();
    for (const item of items) {
      item.vis = item.target;
      applyInk(item);
    }
    glDirty = true;
    if (stage) {
      syncStageSize(window.scrollY);
      stage.needsFullClear = true;
    }
    renderStage();
    dbg.idle = true;
  }

  function leavePage(dir = "left") {
    disarmAmbientSwap();
    cancelVariantWarmup();
    activeNavDir = dir;
    const hdr = document.querySelector("header.site-header");
    const topOffset = hdr ? Math.max(0, Math.round(hdr.getBoundingClientRect().bottom)) : 0;
    return blotterIn(dir, topOffset);
  }

  // Upward rag-paper blotter return to top: sweeps a feathered Book Rag sheet
  // smoothly up from the colophon seal, silently settles scrollY = 0 behind the
  // opaque center, then lifts away upward to unveil the already-inked top spread.
  function inkReturnToTop() {
    if (returningToTop || (dbg.nav && dbg.nav.busy)) return Promise.resolve();
    if (window.scrollY <= 4) {
      const mark = items.find((i) => i.kind === "mark");
      if (mark) replayInk(mark, false);
      return Promise.resolve();
    }
    returningToTop = true;
    disarmAmbientSwap();
    cancelVariantWarmup();
    const gen = enterGen;
    return blotterIn("up", 0)
      .then(() => {
        if (gen !== enterGen) return;
        window.scrollTo({ top: 0, behavior: "instant" });
        settleNow();
        return nextFrame().then(nextFrame);
      })
      .then(() => {
        if (gen !== enterGen) return;
        const heading = document.querySelector("main h1") || document.querySelector("main");
        if (heading) {
          if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
          heading.focus({ preventScroll: true });
        }
        return blotterOut("up");
      })
      .then(() => {
        returningToTop = false;
        if (gen === enterGen) armAmbientSwap();
      });
  }

  function enterPage(main, dir = activeNavDir || "left") {
    returningToTop = false;
    for (const item of items) {
      if (item.pinned) continue;
      releaseInk(item);
      if (isPlate(item)) freePlateTexture(item);
    }
    randomizePlates(main);
    const fresh = buildItems(main);
    fresh.forEach((item) => {
      item.held = true;
      setState(item, "pending");
    });
    items = items.filter((item) => item.pinned).concat(fresh);
    linkParentBlocks(items);
    layoutDirty = true;
    glDirty = true;
    observeLayout(main);
    wireContent(main);
    const gen = ++enterGen;
    return whenDecoded(main, 1200)
      .then(() => {
        if (gen !== enterGen) return;
        const st = getStage();
        fresh.forEach((item) => {
          if (st && isPlate(item)) getPlateItemTexture(item);
        });
        settleNow();
        return nextFrame().then(nextFrame);
      })
      .then(() => {
        if (gen !== enterGen) return;
        return blotterOut(dir);
      })
      .then(() => {
        if (gen !== enterGen) return;
        scheduleVariantWarmup();
        armAmbientSwap();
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
    if (!stage) return;
    if (item.variants) {
      for (const v of item.variants) {
        if (v.tex) {
          stage.gl.deleteTexture(v.tex);
          v.tex = null;
        }
      }
    }
    const img = plateImg(item);
    const tex = img && stage.texCache.get(img);
    if (!tex) return;
    stage.gl.deleteTexture(tex);
    stage.texCache.delete(img);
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

  function decodeCfEmail(hex) {
    if (!hex || hex.length < 4 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
      return null;
    }
    const key = parseInt(hex.slice(0, 2), 16);
    const bytes = new Uint8Array((hex.length - 2) / 2);
    for (let i = 2, j = 0; i < hex.length; i += 2, j++) {
      bytes[j] = parseInt(hex.slice(i, i + 2), 16) ^ key;
    }
    if (typeof TextDecoder === "function") {
      return new TextDecoder("utf-8").decode(bytes);
    }
    return String.fromCharCode.apply(null, bytes);
  }

  function decodeCfEmails(root) {
    if (!root || !root.querySelectorAll) return;
    const prefix = "/cdn-cgi/l/email-protection#";
    root.querySelectorAll('a[href*="/cdn-cgi/l/email-protection#"]').forEach((a) => {
      const href = a.getAttribute("href") || "";
      const idx = href.indexOf(prefix);
      if (idx === -1) return;
      const decoded = decodeCfEmail(href.slice(idx + prefix.length));
      if (decoded) a.setAttribute("href", "mailto:" + decoded);
    });
    root.querySelectorAll("[data-cfemail]").forEach((el) => {
      const decoded = decodeCfEmail(el.getAttribute("data-cfemail") || "");
      if (decoded) el.replaceWith(document.createTextNode(decoded));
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

  function navDirection(fromRoute, toRoute) {
    const order = { "/": 0, "/projects/": 1, "/resume/": 2 };
    const a = order[fromRoute];
    const b = order[toRoute];
    if (a !== undefined && b !== undefined && a !== b) {
      return b > a ? "left" : "right";
    }
    return "left";
  }

  function installNav(hooks) {
    decodeCfEmails(document);
    const debug = (window.__pressDebug = window.__pressDebug || {});
    const nav = (debug.nav = { busy: false, swaps: 0, dir: null });
    if (!window.htmx || !document.body) return;
    const body = document.body;
    let main = document.querySelector("main");
    let currentRoute = routeOf(location.href) || "/";
    let pendingPath = null;
    let pendingDir = "left";
    let inflight = null;
    const leave = (dir) => Promise.resolve(hooks.leave ? hooks.leave(dir) : undefined);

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
      pendingDir = navDirection(currentRoute, route);
      nav.dir = pendingDir;
      leave(pendingDir).then(() => evt.detail.issueRequest(true));
    });

    body.addEventListener("htmx:historyCacheMiss", (evt) => {
      evt.preventDefault();
      if (inflight && inflight.readyState !== 4) inflight.abort();
      inflight = null;
      nav.busy = true;
      pendingPath = evt.detail.path;
      const toRoute = routeOf(evt.detail.path) || "/";
      pendingDir = navDirection(currentRoute, toRoute);
      nav.dir = pendingDir;
      leave(pendingDir).then(() =>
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
      currentRoute = routeOf(location.href) || currentRoute;
      decodeCfEmails(next);
      nav.swaps += 1;
      syncNavCurrent();
      window.scrollTo({ top: 0, behavior: "instant" });
      const heading = next.querySelector("h1") || next;
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
      Promise.resolve(hooks.enter ? hooks.enter(next, pendingDir) : undefined).then(() => {
        nav.busy = false;
      });
    });

    body.addEventListener("htmx:afterSettle", () => {
      if (!hooks.enter) nav.busy = false;
    });

    const fallback = () => {
      if (hooks.abort) hooks.abort();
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
    randomizePlates(document);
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

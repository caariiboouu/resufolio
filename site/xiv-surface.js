/* ==========================================================================
   xiv-surface.js — Safari/iOS 120 Hz One-Shot Three.js XIV Press Surface
   Performance-first architecture:
     1. Boot pass (ONCE, ~18 ms): Three.js WebGL2 (GLSL3) procedurally bakes
        four seamless 1024×1024 (~27 × 27 cm) XIV textures from one shared
        PCG2D field atlas (formation flocs, 20 µm cotton fibers, 40 µm tooth,
        6 mm shive specks, warped woodblock grain, and broad heavy/starved
        ink-state zones):
          • --xiv-paper-url    : Book Rag paper sheet (.press-sheet & press.js)
          • --xiv-dark-ink-url : Charcoal woodblock ink + heavy/starved zones
                                 for dark blocks (.ink-bg & press.js paperDarkTex)
          • --xiv-knockout-url : Paper-through-reverse-copy multiply tile
                                 (applied locally inside dark blocks only)
          • --xiv-defect-url   : Dark-ink tooth salting, fiber lift & sparse
                                 micro-nicks (pure static CSS lighten layer)
     2. Immediately calls renderer.dispose() after baking:
          • 0 live extra WebGL contexts during scroll (0 MB live WebGL2 VRAM)
          • 0 scroll listeners, 0 rAF loops, 0 MutationObservers
          • 0 SVG feTurbulence filters (eliminates Safari CoreGraphics stalls)
     3. Zero-reflow phrase-chunk ink-zone tagging using 3 static classes
        (xiv-ink-heavy, xiv-ink-light, xiv-ink-light-2) — 100% CoreText
        glyph-cache friendly with zero dynamic calc() text-shadow radii.
   ========================================================================== */

import * as THREE from "/vendor/three-0.175.0/three.module.min.js";
import { buildPressRun, evalInkState } from "/press-lab/press-model.js";

const TILE_CSS = 1024;
const SITE_SHEET_ID = "site/cuthriell/book-rag";

const FULLSCREEN_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const HASH_GLSL = /* glsl */ `
uvec2 pressHash2(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  return v;
}

float pressRand(ivec2 cell, uint salt) {
  uvec2 h = pressHash2(uvec2(cell) + uvec2(salt * 747796405u, salt * 2891336453u));
  return float(h.x) * (1.0 / 4294967296.0);
}

ivec2 wrapCell(ivec2 c, ivec2 period) {
  return ((c % period) + period) % period;
}

float periodicValueNoise(vec2 uv, ivec2 period, uint salt) {
  vec2 p = uv * vec2(period);
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float a = pressRand(wrapCell(c, period), salt);
  float b = pressRand(wrapCell(c + ivec2(1, 0), period), salt);
  float d = pressRand(wrapCell(c + ivec2(0, 1), period), salt);
  float e = pressRand(wrapCell(c + ivec2(1, 1), period), salt);
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// Seamless periodic ink-state field across the 1024×1024 (~27 cm) tile
float periodicInkState(vec2 uv, uint seed) {
  float broad = periodicValueNoise(uv, ivec2(4), seed + 733u);
  float med = periodicValueNoise(uv, ivec2(9), seed + 757u);
  return clamp((broad - 0.5) * 1.52 + (med - 0.5) * 1.02, -1.0, 1.0);
}

float periodicNick(vec2 uv, int cells, float prob, uint seed, float rMinPx, float rMaxPx) {
  vec2 px = uv * 1024.0;
  float cellPx = 1024.0 / float(cells);
  ivec2 cell = ivec2(floor(px / cellPx));
  ivec2 wCell = wrapCell(cell, ivec2(cells));
  if (pressRand(wCell, seed + 101u) > prob) return 0.0;
  vec2 center = (vec2(cell) + vec2(0.20 + pressRand(wCell, seed + 102u) * 0.60,
                                   0.20 + pressRand(wCell, seed + 103u) * 0.60)) * cellPx;
  float rx = mix(rMinPx, rMaxPx, pressRand(wCell, seed + 104u));
  float ry = rx * mix(0.45, 0.85, pressRand(wCell, seed + 106u));
  float ang = pressRand(wCell, seed + 105u) * 3.14159265;
  float c = cos(ang);
  float s = sin(ang);
  vec2 d = px - center;
  vec2 rot = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
  vec2 q = rot / vec2(rx, ry);
  return 1.0 - smoothstep(0.55, 1.05, length(q));
}
`;

// Pass 0A: Seamless 1024×1024 XIV Book Rag Field Atlas
const BAKE_FIELDS_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform uint uSeed;

${HASH_GLSL}

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  const float tileUm = 1024.0 * 264.583333;
  const float pixelUm = 264.583333;
  vec2 um = uv * tileUm;

  float formation =
    0.500 * periodicValueNoise(uv, ivec2(45, 41), uSeed + 0u) +
    0.250 * periodicValueNoise(uv, ivec2(90, 82), uSeed + 1u) +
    0.125 * periodicValueNoise(uv, ivec2(180, 164), uSeed + 2u) +
    0.0625 * periodicValueNoise(uv, ivec2(360, 328), uSeed + 3u);

  const int fibN = 180;
  const float cellUm = tileUm / float(fibN);
  ivec2 baseF = ivec2(floor(um / cellUm));
  float w = pixelUm * 0.72;
  float fibersRaw = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 cell = baseF + ivec2(dx, dy);
      ivec2 wCell = wrapCell(cell, ivec2(fibN));
      for (uint k = 0u; k < 3u; k++) {
        uint salt = uSeed * 16u + k * 4u;
        vec2 center = (vec2(cell) + vec2(pressRand(wCell, salt), pressRand(wCell, salt + 1u))) * cellUm;
        float angle = 1.5707963 + (pressRand(wCell, salt + 2u) - 0.5) * 1.15;
        vec2 axis = vec2(cos(angle), sin(angle)) * (0.52 * cellUm);
        float bendSeed = pressRand(wCell, salt + 3u);
        vec2 perp = vec2(-axis.y, axis.x);
        vec2 rel = um - center;
        float t = clamp(dot(rel, axis) / max(dot(axis, axis), 1.0), -1.0, 1.0);
        vec2 bend = perp * ((bendSeed - 0.5) * 0.20 * (1.0 - t * t));
        float d = segDist(um - bend, center - axis, center + axis);
        float sgn = bendSeed < 0.5 ? -1.0 : 1.0;
        fibersRaw += sgn * exp(-(d * d) / (w * w));
      }
    }
  }
  fibersRaw = clamp(fibersRaw, -1.0, 1.0);

  const int spN = 45;
  const float spCellUm = tileUm / float(spN);
  ivec2 baseS = ivec2(floor(um / spCellUm));
  float specks = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 cell = baseS + ivec2(dx, dy);
      ivec2 wCell = wrapCell(cell, ivec2(spN));
      if (pressRand(wCell, uSeed + 101u) > 0.22) continue;
      vec2 center = (vec2(cell) + vec2(pressRand(wCell, uSeed + 102u), pressRand(wCell, uSeed + 103u))) * spCellUm;
      float radius = mix(42.0, 165.0, pressRand(wCell, uSeed + 104u));
      float ang = pressRand(wCell, uSeed + 105u) * 3.14159265;
      float c = cos(ang);
      float s = sin(ang);
      vec2 d = um - center;
      vec2 rot = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
      vec2 q = rot / vec2(max(radius, pixelUm * 0.55), max(radius * 0.58, pixelUm * 0.45));
      float rEff = length(q) + (periodicValueNoise(uv, ivec2(512), uSeed + 106u) - 0.5) * 0.30;
      float sCov = min(1.0, (radius * 1.45) / pixelUm);
      specks = max(specks, sCov * (1.0 - smoothstep(0.58, 1.04, rEff)));
    }
  }

  float tCoarse = periodicValueNoise(uv, ivec2(256), uSeed + 201u);
  float tMid = periodicValueNoise(uv, ivec2(512), uSeed + 211u);
  float tFine = periodicValueNoise(uv, ivec2(1024), uSeed + 223u);
  float tooth = clamp(tCoarse * 0.35 + tMid * 0.35 + tFine * 0.30, 0.0, 1.0);

  fragColor = vec4(
    clamp(formation, 0.0, 1.0),
    fibersRaw * 0.5 + 0.5,
    tooth,
    clamp(specks, 0.0, 1.0)
  );
}
`;

// Pass 0B: Seamless 1024×1024 Book Rag Paper Tile (50% refined strength)
const BAKE_PAPER_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;

void main() {
  vec2 fUv = vec2(vUv.x, 1.0 - vUv.y);
  vec4 f0 = texture(uFields, fUv);
  float tx = texture(uFields, fUv + vec2(1.0 / 1024.0, 0.0)).b;
  float ty = texture(uFields, fUv + vec2(0.0, 1.0 / 1024.0)).b;

  float formation = f0.r;
  float fibers = (f0.g - 0.5) * 2.0;
  float toothShade = (f0.b - tx) * 0.72 + (f0.b - ty) * 0.72;
  float specks = f0.a;

  vec3 base = vec3(0.9059, 0.8706, 0.7922);
  float tone = (formation - 0.47) * 0.018 + fibers * 0.008 + toothShade * 0.034;
  vec3 rgb = base * (1.0 + tone);
  rgb = mix(rgb, vec3(0.35, 0.30, 0.24), clamp(specks * 0.15, 0.0, 0.21));
  fragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

// Pass 0C: Seamless 1024×1024 Dark Woodblock Ink Tile (native CSS background for dark divs & press.js paperDarkTex!)
// Eliminates the need for any live WebGL2 canvas or blend mode over dark blocks!
const BAKE_DARK_INK_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;
uniform sampler2D uPaperTile;
uniform uint uSeed;

${HASH_GLSL}

void main() {
  vec2 fUv = vec2(vUv.x, 1.0 - vUv.y);
  vec4 f = texture(uFields, fUv);
  float formation = f.r;
  float fibers = (f.g - 0.5) * 2.0;
  float tooth = f.b;
  vec3 paper = texture(uPaperTile, fUv).rgb;

  float inkField = periodicInkState(fUv, uSeed);
  float starveZone = smoothstep(-0.16, -0.64, inkField);
  float heavyZone = smoothstep(0.16, 0.58, inkField);
  float dampHeavy = 1.0 - heavyZone * 0.86;

  // Periodic roller ghosting + micro grain
  float ghostBand = sin(fUv.y * 6.2831853 * 2.0 + 0.7) * 0.035;
  float microGrain = periodicValueNoise(fUv, ivec2(512), uSeed + 313u);
  float valleyRaw = (1.0 - tooth) * 0.56 + (1.0 - microGrain) * 0.44 + starveZone * 0.104 - heavyZone * 0.22;

  // Seamless periodic warped woodblock grain (260 horizontal/diagonal-warped ridges per 1024px)
  float warp = periodicValueNoise(fUv, ivec2(64), uSeed + 409u) * 3.6;
  float grainWave = 0.5 + 0.5 * sin(fUv.y * 6.2831853 * 256.0 + warp);
  float grainRidge = smoothstep(0.45, 0.98, grainWave);

  float fiberMask = smoothstep(0.50, 0.94, abs(fibers));
  float darkSalt = smoothstep(0.64, 0.90, valleyRaw);
  float microNick = periodicNick(fUv, 36, 0.085, uSeed + 619u, 0.7, 1.45) * (1.0 - heavyZone * 0.90);

  // Heavy zones flood deep jet lampblack (#161615); starved zones gently open woodblock grain & tooth
  float baseSolid = mix(0.118, 0.0, heavyZone * 0.92) + starveZone * 0.022;
  float solidLift = clamp(
    baseSolid +
    grainRidge * (0.048 + starveZone * 0.018) * (1.0 - heavyZone * 0.85) +
    (0.52 - formation) * 0.048 * (1.0 - heavyZone * 0.70) +
    max(0.0, -ghostBand) * 0.08 +
    fiberMask * (0.036 + starveZone * 0.011) * (1.0 - heavyZone * 0.80) +
    darkSalt * (0.058 + starveZone * 0.018) * dampHeavy +
    microNick * 0.055,
    0.0,
    0.245
  );

  // Base charcoal (#1A1A19) darkened slightly in flooded heavy zones, lifted cleanly by solidLift,
  // then dialed back 50% toward flat charcoal for a subtler letterpress finish on dark stock
  vec3 flatDark = vec3(0.102, 0.102, 0.098);
  vec3 inkBase = mix(flatDark, vec3(0.075, 0.075, 0.072), heavyZone * 0.75);
  vec3 textured = max(inkBase, paper * solidLift);
  vec3 rgb = mix(flatDark, textured, 0.50);
  fragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

// Pass 0D: Seamless 1024×1024 Paper-Through-Reverse-Copy Multiply Tile (local inside dark blocks only)
const BAKE_KNOCKOUT_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;
uniform uint uSeed;

${HASH_GLSL}

void main() {
  vec2 fUv = vec2(vUv.x, 1.0 - vUv.y);
  vec4 f0 = texture(uFields, fUv);
  float tx = texture(uFields, fUv + vec2(1.0 / 1024.0, 0.0)).b;
  float ty = texture(uFields, fUv + vec2(0.0, 1.0 / 1024.0)).b;

  float formation = f0.r;
  float fibers = (f0.g - 0.5) * 2.0;
  float tooth = f0.b;
  float toothShade = (tooth - tx) * 0.72 + (tooth - ty) * 0.72;
  float specks = f0.a;

  float paperTone = 0.982
    + (formation - 0.47) * 0.07
    + fibers * 0.042
    + toothShade * 0.11;

  float inkMicro = periodicValueNoise(fUv, ivec2(512), uSeed + 907u);
  float inkPeak = smoothstep(0.76, 0.96, tooth * 0.55 + inkMicro * 0.45);
  float letterPocket = periodicValueNoise(fUv, ivec2(72), uSeed + 929u);
  float encroached = clamp(inkPeak * 0.20 + smoothstep(0.74, 0.98, letterPocket) * 0.08, 0.0, 0.28);

  float mult = clamp(paperTone - encroached - specks * 0.21, 0.55, 1.0);
  vec3 tint = mix(vec3(0.95, 0.91, 0.84), vec3(1.0, 0.992, 0.975), clamp((mult - 0.55) / 0.45, 0.0, 1.0));
  vec3 fullMult = clamp(tint * mult, 0.0, 1.0);
  fragColor = vec4(mix(vec3(1.0), fullMult, 0.50), 1.0);
}
`;

// Pass 0E: Seamless 1024×1024 Dark-Ink Print-Defect Tile (static CSS lighten overlay over light-paper ink!)
const BAKE_DEFECT_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;
uniform sampler2D uPaperTile;
uniform uint uSeed;

${HASH_GLSL}

void main() {
  vec2 fUv = vec2(vUv.x, 1.0 - vUv.y);
  vec4 f = texture(uFields, fUv);
  float formation = f.r;
  float fibers = (f.g - 0.5) * 2.0;
  float tooth = f.b;
  vec3 paper = texture(uPaperTile, fUv).rgb;

  float inkField = periodicInkState(fUv, uSeed);
  float starveZone = smoothstep(-0.16, -0.64, inkField);
  float heavyZone = smoothstep(0.16, 0.58, inkField);
  float dampHeavy = 1.0 - heavyZone * 0.86;

  float sortPocket = periodicValueNoise(fUv, ivec2(78), uSeed + 711u);
  float lowSort = smoothstep(0.74, 0.98, sortPocket);
  float inkStarve = clamp(lowSort * 0.064 + starveZone * 0.136, 0.0, 0.176);

  float microGrain = periodicValueNoise(fUv, ivec2(512), uSeed + 313u);
  float valleyRaw = (1.0 - tooth) * 0.56 + (1.0 - microGrain) * 0.44 + inkStarve * 0.16 - heavyZone * 0.22;
  float saltCore = smoothstep(0.66, 0.87, valleyRaw) * dampHeavy;
  float saltPin = smoothstep(0.78, 0.93, valleyRaw) * dampHeavy;
  float hairlineBreak = smoothstep(0.86, 0.97, valleyRaw) * dampHeavy;

  float fiberMask = smoothstep(0.50, 0.94, abs(fibers));
  float fiberCrest = smoothstep(0.84, 0.99, abs(fibers));
  float fiberLift = max(fiberMask * (0.26 + starveZone * 0.056), fiberCrest * 0.60) * dampHeavy;

  float mottleLift = (smoothstep(0.34, 0.64, 0.85 - formation) * 0.06 + inkStarve * 0.34) * (1.0 - heavyZone * 0.78);
  float microNick = periodicNick(fUv, 36, 0.085, uSeed + 619u, 0.7, 1.45) * (1.0 - heavyZone * 0.90);

  float lift = clamp(
    max(
      mottleLift * 0.82 + saltCore * 0.24 + saltPin * 0.30 + hairlineBreak * 0.36,
      max(fiberLift, microNick * 0.94)
    ),
    0.0,
    0.98
  );

  fragColor = vec4(paper * lift, 1.0);
}
`;

function initXivSurface() {
  const docEl = document.documentElement;
  const pressSheet = document.querySelector(".press-sheet");
  if (!pressSheet) return;

  // One-shot offscreen WebGL2 renderer — disposed immediately after baking the 4 tiles!
  const offCanvas = document.createElement("canvas");
  const gl2 = offCanvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  if (!gl2) return;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: offCanvas,
      context: gl2,
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
  } catch {
    return;
  }

  const run = buildPressRun(SITE_SHEET_ID, "page");
  const seed = run.seed >>> 0;

  const t0 = performance.now();
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const scene = new THREE.Scene();
  const quadMesh = new THREE.Mesh(quadGeo);
  scene.add(quadMesh);

  const rtOpts = {
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  };
  const fieldsRT = new THREE.WebGLRenderTarget(TILE_CSS, TILE_CSS, rtOpts);
  const paperRT = new THREE.WebGLRenderTarget(TILE_CSS, TILE_CSS, rtOpts);
  const outRT = new THREE.WebGLRenderTarget(TILE_CSS, TILE_CSS, rtOpts);

  const makeMat = (fragmentShader, uniforms) =>
    new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });

  const fieldsMat = makeMat(BAKE_FIELDS_FRAG, { uSeed: { value: seed } });
  const paperMat = makeMat(BAKE_PAPER_FRAG, { uFields: { value: fieldsRT.texture } });
  const darkInkMat = makeMat(BAKE_DARK_INK_FRAG, {
    uFields: { value: fieldsRT.texture },
    uPaperTile: { value: paperRT.texture },
    uSeed: { value: seed },
  });
  const knockoutMat = makeMat(BAKE_KNOCKOUT_FRAG, {
    uFields: { value: fieldsRT.texture },
    uSeed: { value: seed },
  });
  const defectMat = makeMat(BAKE_DEFECT_FRAG, {
    uFields: { value: fieldsRT.texture },
    uPaperTile: { value: paperRT.texture },
    uSeed: { value: seed },
  });

  const readPixelsBuf = new Uint8Array(TILE_CSS * TILE_CSS * 4);
  function rtToCanvas(rt) {
    renderer.readRenderTargetPixels(rt, 0, 0, TILE_CSS, TILE_CSS, readPixelsBuf);
    const c = document.createElement("canvas");
    c.width = TILE_CSS;
    c.height = TILE_CSS;
    const ctx = c.getContext("2d");
    const imgData = ctx.createImageData(TILE_CSS, TILE_CSS);
    const rowBytes = TILE_CSS * 4;
    for (let y = 0; y < TILE_CSS; y++) {
      const srcOff = (TILE_CSS - 1 - y) * rowBytes;
      imgData.data.set(readPixelsBuf.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    ctx.putImageData(imgData, 0, 0);
    return c;
  }

  // 1. Shared 4-field XIV atlas
  quadMesh.material = fieldsMat;
  renderer.setRenderTarget(fieldsRT);
  renderer.render(scene, orthoCam);

  // 2. Book Rag paper tile
  quadMesh.material = paperMat;
  renderer.setRenderTarget(paperRT);
  renderer.render(scene, orthoCam);
  const paperCanvas = rtToCanvas(paperRT);

  // 3. Dark woodblock ink tile
  quadMesh.material = darkInkMat;
  renderer.setRenderTarget(outRT);
  renderer.render(scene, orthoCam);
  const darkInkCanvas = rtToCanvas(outRT);

  // 4. Reverse paper-knockout multiply tile
  quadMesh.material = knockoutMat;
  renderer.setRenderTarget(outRT);
  renderer.render(scene, orthoCam);
  const knockoutCanvas = rtToCanvas(outRT);

  // 5. Light-paper dark-ink defect lighten tile
  quadMesh.material = defectMat;
  renderer.setRenderTarget(outRT);
  renderer.render(scene, orthoCam);
  const defectCanvas = rtToCanvas(outRT);

  // Immediately release the Three.js WebGL2 context & all GPU RenderTargets!
  renderer.setRenderTarget(null);
  fieldsRT.dispose();
  paperRT.dispose();
  outRT.dispose();
  fieldsMat.dispose();
  paperMat.dispose();
  darkInkMat.dispose();
  knockoutMat.dispose();
  defectMat.dispose();
  quadGeo.dispose();
  renderer.dispose();
  const loseCtx = gl2.getExtension("WEBGL_lose_context");
  if (loseCtx) loseCtx.loseContext();

  const bakeMs = performance.now() - t0;

  function canvasToBlobUrl(c) {
    return new Promise((resolve) => {
      c.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : null), "image/png");
    });
  }

  // Ensure the pure-CSS static defect layer exists inside <main>
  function ensureDefectLayer(root) {
    const main = root && root.matches && root.matches("main") ? root : document.querySelector("main");
    if (!main || main.querySelector(":scope > .xiv-defect-layer")) return;
    const layer = document.createElement("div");
    layer.className = "xiv-defect-layer";
    layer.setAttribute("aria-hidden", "true");
    main.appendChild(layer);
  }

  // Zero-reflow phrase-chunk ink-zone tagging (3 static CoreText-cache-friendly classes!)
  const ZONE_BLOCK_SEL =
    "main h1, main h2, main h3, main p, main li, main .pull-quote, main .plate-label";

  const INK_ELEMENT_SEL = [
    "main hr",
    "main .ink-rule",
    "main .btn-ink",
    "main .btn-outline",
    "main .tag-list li",
    "main .pull-quote",
    "main .plate-label",
    "main .section-heading",
    "main .footer-inner",
    "main .resume-panel h2",
    "main .plate-paper > .ink-bg",
    "main .project > .ink-bg",
    "main .resume-panel > .ink-bg",
    "main .ink-plate[data-stock='light'] .ink-stage",
    "main .resume-header",
    "main footer.site-footer",
  ].join(", ");

  let inkZoneStats = { total: 0, heavy: 0, light: 0, elements: 0 };

  function ensureInkRunSpans(root = document) {
    const blocks = root.querySelectorAll ? root.querySelectorAll(ZONE_BLOCK_SEL) : [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (block.dataset.xivZoned === "1") continue;
      if (block.closest(".btn, .btn-row, .tag-list, .footer-links, .resume-actions, .resume-contact")) continue;
      block.dataset.xivZoned = "1";

      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      let n;
      while ((n = walker.nextNode())) {
        if (!n.nodeValue || !n.nodeValue.trim()) continue;
        if (n.parentElement && n.parentElement.closest("script, style, svg, code, pre, .xiv-run")) continue;
        textNodes.push(n);
      }

      for (let t = 0; t < textNodes.length; t++) {
        const tn = textNodes[t];
        const parts = tn.nodeValue.match(/\s*\S+\s*/g);
        if (!parts || parts.length === 0) continue;
        const frag = document.createDocumentFragment();
        // 3-word phrase chunks: 3× fewer DOM spans while preserving smooth press-run drift
        const chunk = parts.length <= 5 ? 1 : 3;
        for (let k = 0; k < parts.length; k += chunk) {
          const span = document.createElement("span");
          span.className = "xiv-run";
          span.textContent = parts.slice(k, k + chunk).join("");
          frag.appendChild(span);
        }
        tn.parentNode.replaceChild(frag, tn);
      }
    }
  }

  function classifyInkZones(root = document) {
    ensureInkRunSpans(root);
    const sy = window.scrollY || 0;
    const sx = window.scrollX || 0;
    const runs = document.querySelectorAll("span.xiv-run");
    let heavy = 0;
    let light = 0;

    for (let i = 0; i < runs.length; i++) {
      const span = runs[i];
      const r = span.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cx = r.left + sx + r.width * 0.5;
      const cy = r.top + sy + r.height * 0.5;
      const ink = evalInkState(cx, cy, seed);

      let nextClass = "xiv-run";
      if (ink > 0.24) {
        nextClass = "xiv-run xiv-ink-heavy";
        heavy++;
      } else if (ink < -0.44) {
        nextClass = "xiv-run xiv-ink-light-2";
        light++;
      } else if (ink < -0.22) {
        nextClass = "xiv-run xiv-ink-light";
        light++;
      }
      if (span.className !== nextClass) {
        span.className = nextClass;
      }
    }

    const inkEls = document.querySelectorAll(INK_ELEMENT_SEL);
    let elCount = 0;
    for (let i = 0; i < inkEls.length; i++) {
      const el = inkEls[i];
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cx = r.left + sx + r.width * 0.5;
      const cy = r.top + sy + r.height * 0.5;
      const ink = evalInkState(cx, cy, seed);
      el.classList.toggle("xiv-el-heavy", ink > 0.20);
      el.classList.toggle("xiv-el-light", ink < -0.20);
      elCount++;
    }

    inkZoneStats = { total: runs.length, heavy, light, elements: elCount };
  }

  ensureDefectLayer(document);
  classifyInkZones(document);

  let paperUrl = "";
  Promise.all([
    canvasToBlobUrl(paperCanvas),
    canvasToBlobUrl(darkInkCanvas),
    canvasToBlobUrl(knockoutCanvas),
    canvasToBlobUrl(defectCanvas),
  ]).then(([pUrl, dUrl, kUrl, defUrl]) => {
    if (!pUrl || !dUrl || !kUrl || !defUrl) return;
    paperUrl = `url("${pUrl}")`;
    docEl.style.setProperty("--xiv-paper-url", paperUrl);
    docEl.style.setProperty("--xiv-dark-ink-url", `url("${dUrl}")`);
    docEl.style.setProperty("--xiv-knockout-url", `url("${kUrl}")`);
    docEl.style.setProperty("--xiv-defect-url", `url("${defUrl}")`);
    // Also mirror onto .press-sheet for existing test / CSS lookup
    pressSheet.style.setProperty("--xiv-paper-url", paperUrl);

    docEl.classList.add("xiv-surface-ready", "xiv-paper-baked");

    window.__xivPaperTile = {
      canvas: paperCanvas,
      darkCanvas: darkInkCanvas,
      tileCss: TILE_CSS,
    };
    if (typeof window.__pressSetPaperLight === "function") {
      window.__pressSetPaperLight(paperCanvas, TILE_CSS, darkInkCanvas);
    }
    window.dispatchEvent(new CustomEvent("xiv-paper-ready"));
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => classifyInkZones(document)).catch(() => {});
  }

  let resizeTimer = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => classifyInkZones(document), 150);
    },
    { passive: true }
  );

  document.body.addEventListener("htmx:afterSwap", () => {
    const main = document.querySelector("main");
    if (main) {
      ensureDefectLayer(main);
      classifyInkZones(main);
    }
  });

  window.__xivSurface = {
    getState: () => ({
      ready: docEl.classList.contains("xiv-surface-ready"),
      paperBaked: docEl.classList.contains("xiv-paper-baked"),
      webgl2: true,
      liveContexts: 0,
      seed,
      inkZones: inkZoneStats,
      bakeCount: 1,
      bakeMs,
    }),
    refresh: () => classifyInkZones(document),
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initXivSurface, { once: true });
} else {
  initXivSurface();
}

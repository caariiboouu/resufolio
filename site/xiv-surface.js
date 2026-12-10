/* ==========================================================================
   xiv-surface.js — Site-Wide Three.js WebGL2 / GLSL3 XIV Paper & Print Defects
   Architecture (fast, zero-tiling-artifact, zero-jank at 120 Hz):
     1. Boot pass (once): Three.js WebGL2 (GLSL3) procedurally bakes a seamless
        1024×1024 CSS-px (~27 cm × 27 cm) XIV Book Rag Field Atlas (PCG2D
        4-octave stretched formation, 3×3 bent 20 µm cotton fibers, 40 µm
        tooth, and 6 mm shive specks) plus the matching Book Rag paper sheet.
     2. Light elements (.press-sheet, light cards, resume dossier) use that
        exact Three.js-generated 1024×1024 procedural rag paper (0 ms scroll
        cost) and hand the same canvas to press.js so scroll veils match to
        0 RGB difference.
     3. Dark elements (dark copy, dark divs, rules, borders, buttons, woodcut
        lines) get shared-field XIV print defects via a direct Three.js WebGL2
        document-anchored canvas (`mix-blend-mode: lighten`) sampling the exact
        same pre-baked field atlas + non-repeating PressRun roller ghosting,
        inking drift, letter pockets, 2 mm micro-nicks, dark-div woodblock
        grain, and ragged 45 µm relief perimeter nibble.
   ========================================================================== */

import * as THREE from "/vendor/three-0.175.0/three.module.min.js";
import { buildPressRun } from "/press-lab/press-model.js";

const TILE_CSS = 1024;
const STAGE_BLEED_Y = 512;
const STAGE_STEP_Y = 128;
const MAX_RECTS = 24;
const UM_PER_CSS_PX = 25400 / 96; // 264.583 µm / CSS px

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

float pressValueNoise(vec2 p, uint salt) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float a = pressRand(c, salt);
  float b = pressRand(c + ivec2(1, 0), salt);
  float d = pressRand(c + ivec2(0, 1), salt);
  float e = pressRand(c + ivec2(1, 1), salt);
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}
`;

// Pass 0A (once on boot): Bake seamless 1024×1024 XIV Book Rag Field Atlas
//   R = formation [0..1]
//   G = fibers mapped from [-1.5..1.5] → [0..1]
//   B = composite tooth height [0..1]
//   A = irregular shive specks [0..1]
const BAKE_FIELDS_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform uint uSeed;

${HASH_GLSL}

void main() {
  // Top-down tile UV matching CSS background-image coordinates
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  const float tileUm = 1024.0 * 264.583333; // 270,933 µm (27.1 cm)
  const float pixelUm = 264.583333;
  vec2 um = uv * tileUm;

  // 1. Seamless 4-octave stretched formation (~6 mm base wavelength, 1.1x vertical MD)
  float formation =
    0.500 * periodicValueNoise(uv, ivec2(45, 41), uSeed + 0u) +
    0.250 * periodicValueNoise(uv, ivec2(90, 82), uSeed + 1u) +
    0.125 * periodicValueNoise(uv, ivec2(180, 164), uSeed + 2u) +
    0.0625 * periodicValueNoise(uv, ivec2(360, 328), uSeed + 3u);

  // 2. Seamless 3x3 hashed 20 µm bent rag fibers (~1.5 mm cells: 180 cells across 271 mm)
  const int fibN = 180;
  const float cellUm = tileUm / float(fibN);
  const float widthUm = 20.0;
  ivec2 baseF = ivec2(floor(um / cellUm));
  float w = max(widthUm, pixelUm * 0.92);
  float cov = min(1.0, (widthUm * 1.55) / pixelUm);
  float fibers = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 cell = baseF + ivec2(dx, dy);
      ivec2 wCell = wrapCell(cell, ivec2(fibN));
      for (uint k = 0u; k < 3u; k++) {
        uint salt = uSeed * 16u + k * 4u;
        vec2 center = (vec2(cell) + vec2(pressRand(wCell, salt), pressRand(wCell, salt + 1u))) * cellUm;
        float angle = 1.5707963 + (pressRand(wCell, salt + 2u) - 0.5) * 1.15;
        vec2 axis = vec2(cos(angle), sin(angle)) * (0.5 * cellUm);
        float bendSeed = pressRand(wCell, salt + 3u);
        vec2 perp = vec2(-axis.y, axis.x);
        vec2 rel = um - center;
        float t = clamp(dot(rel, axis) / max(dot(axis, axis), 1.0), -1.0, 1.0);
        vec2 bend = perp * ((bendSeed - 0.5) * 0.18 * (1.0 - t * t));
        float d = segDist(um - bend, center - axis, center + axis);
        float sgn = bendSeed < 0.5 ? -1.0 : 1.0;
        fibers += sgn * cov * exp(-(d * d) / (w * w));
      }
    }
  }
  fibers = clamp(fibers, -1.5, 1.5);

  // 3. Seamless shive specks (~6 mm cells: 45 cells across 271 mm, ~0.6/cm²)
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
      float radius = mix(38.0, 155.0, pressRand(wCell, uSeed + 104u));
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

  // 4. Seamless multi-scale paper tooth
  float tCoarse = periodicValueNoise(uv, ivec2(512), uSeed + 201u);
  float tMid = periodicValueNoise(uv, ivec2(1024), uSeed + 211u);
  float tooth = clamp((tCoarse * 0.56 + tMid * 0.44) * 0.68 + formation * 0.24 + (fibers * 0.06 + 0.08), 0.0, 1.0);

  fragColor = vec4(
    clamp(formation, 0.0, 1.0),
    clamp(fibers / 3.0 + 0.5, 0.0, 1.0),
    tooth,
    clamp(specks, 0.0, 1.0)
  );
}
`;

// Pass 0B (once on boot): Render seamless 1024×1024 XIV Book Rag Paper Tile from fieldsRT
const BAKE_PAPER_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;

void main() {
  // vUv is bottom-up on screen; flip Y so exported 2D canvas matches top-down CSS background-image
  vec2 fUv = vec2(vUv.x, 1.0 - vUv.y);
  vec4 f0 = texture(uFields, fUv);
  float tx = texture(uFields, fUv + vec2(1.0 / 1024.0, 0.0)).b;
  float ty = texture(uFields, fUv + vec2(0.0, 1.0 / 1024.0)).b;

  float formation = f0.r;
  float fibers = (f0.g - 0.5) * 3.0;
  float toothShade = (f0.b - tx) * 0.72 + (f0.b - ty) * 0.72;
  float specks = f0.a;

  // Base warm rag paper (#E7DECA) — top-left radial glow is applied in CSS & press.js sampleBodyPaper
  vec3 base = vec3(0.9059, 0.8706, 0.7922);
  float tone = (formation - 0.47) * 0.032 + fibers * 0.026 + toothShade * 0.075;
  vec3 rgb = base * (1.0 + tone);
  rgb = mix(rgb, vec3(0.35, 0.30, 0.24), clamp(specks * 0.30, 0.0, 0.42));
  fragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

// Pass 1 (fast scroll-stepped): Shared-field XIV Print Defects for ALL dark elements
const DEFECT_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;
uniform sampler2D uPaperTile;
uniform vec2 uStageOrigin;
uniform vec2 uStageSize;
uniform float uPageW;
uniform float uPageH;
uniform float uPixelUm;
uniform uint uSeed;
uniform float uIncreaseContrast;

// Per-sheet PressRun fields (XIV §8)
uniform vec2 uInkGradDir;
uniform float uInkGradAmp;
uniform float uGhostPeriodUm;
uniform float uGhostPhase;
uniform float uGhostAmp;
uniform float uWoodGrainAngle;

// Dark block rects (x, y, w, h) in doc CSS px + corner radii
uniform int uDarkCount;
uniform vec4 uDarkRects[${MAX_RECTS}];
uniform float uDarkRadii[${MAX_RECTS}];

// Exclusion rects (videos, photos, avatar) kept 100% untouched
uniform int uExclCount;
uniform vec4 uExclRects[${MAX_RECTS}];

${HASH_GLSL}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float fastNick(vec2 um, float cellUm, float prob, uint seed, float pixelUm, float rMin, float rMax) {
  ivec2 cell = ivec2(floor(um / cellUm));
  if (pressRand(cell, seed + 101u) > prob) return 0.0;
  vec2 center = (vec2(cell) + vec2(0.18 + pressRand(cell, seed + 102u) * 0.64,
                                   0.18 + pressRand(cell, seed + 103u) * 0.64)) * cellUm;
  float radius = mix(rMin, rMax, pressRand(cell, seed + 104u));
  float ang = pressRand(cell, seed + 105u) * 3.14159265;
  float c = cos(ang);
  float s = sin(ang);
  vec2 d = um - center;
  vec2 rot = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
  vec2 q = rot / vec2(max(radius, pixelUm * 0.55), max(radius * 0.58, pixelUm * 0.45));
  float cov = min(1.0, (radius * 1.45) / max(pixelUm, 1.0));
  return cov * (1.0 - smoothstep(0.58, 1.02, length(q)));
}

void main() {
  vec2 docCss = uStageOrigin + vec2(vUv.x * uStageSize.x, (1.0 - vUv.y) * uStageSize.y);

  // Clean knockout over photos, videos, and avatar (lighten + black = no-op)
  for (int i = 0; i < ${MAX_RECTS}; i++) {
    if (i >= uExclCount) break;
    vec4 r = uExclRects[i];
    if (docCss.x >= r.x && docCss.x <= r.x + r.z &&
        docCss.y >= r.y && docCss.y <= r.y + r.w) {
      fragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
  }

  if (uIncreaseContrast > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Sample the EXACT pre-baked XIV fields & rag paper color at this document position
  // Note: GL texture origin is bottom-left while CSS background-image is top-down
  vec2 tileUv = fract(docCss / 1024.0);
  vec2 glTileUv = vec2(tileUv.x, 1.0 - tileUv.y);
  vec4 f = texture(uFields, glTileUv);
  float formation = f.r;
  float fibers = (f.g - 0.5) * 3.0;
  float tooth = f.b;

  vec3 paper = texture(uPaperTile, glTileUv).rgb;
  vec2 rg = vec2((docCss.x - 0.14 * uPageW) / 1100.0, docCss.y / 760.0);
  float ra = 0.24 * clamp(1.0 - length(rg) / 0.72, 0.0, 1.0);
  paper = mix(paper, vec3(1.0, 0.9804, 0.9333), ra);

  vec2 um = docCss * 264.583333;

  // Non-repeating PressRun fields (XIV §8): inking drift + 195 mm roller ghosting + letter pockets
  vec2 normDoc = vec2(docCss.x / max(uPageW, 1.0), docCss.y / max(uPageH, 1.0)) - 0.5;
  float runGrad = dot(normDoc, uInkGradDir) * uInkGradAmp * 2.2;
  float ghostBand = sin((um.y / max(uGhostPeriodUm, 20000.0)) * 6.2831853 + uGhostPhase) * uGhostAmp;
  float pocket = (pressValueNoise(um / 3200.0, uSeed + 711u) - 0.5) * 0.14;
  float inkState = runGrad + ghostBand + pocket;

  // 1. Paper Tooth Salting (dark ink misses tooth valleys, exposing exact rag paper beneath)
  float valley = 1.0 - smoothstep(0.18, 0.52, tooth + 0.14 + inkState * 0.55);
  float fineSalt = pressValueNoise(um / 160.0, uSeed + 313u);
  float saltPeak = smoothstep(0.56, 0.90, valley * 0.72 + (1.0 - fineSalt) * 0.36);

  // 2. Rag fiber breakthrough (20 µm cotton fibers aligned with surrounding paper)
  float fiberLift = smoothstep(0.18, 0.85, abs(fibers)) * 0.17;

  // 3. Formation mottle & subtle press-run starvation
  float mottleLift = max(0.0, (0.52 - formation) * 0.20 + max(-inkState, 0.0) * 0.38);

  // 4. Rare micro-nicks (2.4 mm cells, ~45–115 µm flecks breaking lines & glyph strokes)
  float microNick = fastNick(um, 2400.0, 0.045, uSeed + 619u, uPixelUm, 45.0, 115.0);

  // Base lift across ALL dark copy, lines, borders, rules, and woodcuts
  float lift = clamp(
    0.04 +
    saltPeak * 0.25 +
    fiberLift +
    mottleLift +
    microNick * 0.44,
    0.0,
    0.72
  );

  // 5. Dark divs: relief woodblock grain inside + ragged 45 µm perimeter nibble on edges
  float inDarkBlock = 0.0;
  float edgeNibble = 0.0;
  for (int i = 0; i < ${MAX_RECTS}; i++) {
    if (i >= uDarkCount) break;
    vec4 r = uDarkRects[i];
    if (docCss.x < r.x - 6.0 || docCss.x > r.x + r.z + 6.0 ||
        docCss.y < r.y - 6.0 || docCss.y > r.y + r.w + 6.0) continue;

    vec2 halfExt = r.zw * 0.5;
    vec2 local = docCss - (r.xy + halfExt);
    float sd = sdRoundBox(local, halfExt, uDarkRadii[i]);

    if (sd < 1.5) {
      inDarkBlock = max(inDarkBlock, smoothstep(0.5, -3.5, sd));
      if (sd > -3.2 && sd < 1.2) {
        float edgeNoise = pressValueNoise(um / 110.0, uSeed + 809u + uint(i) * 13u);
        float edgeNick = fastNick(um, 2600.0, 0.20, uSeed + 881u + uint(i) * 17u, uPixelUm, 65.0, 175.0);
        float bitePx = (edgeNoise - 0.42) * 2.1 + fibers * 0.65 + edgeNick * 2.2;
        float nibbleMask = smoothstep(-bitePx - 0.55, -bitePx + 0.55, sd);
        float insideEdge = 1.0 - smoothstep(-0.3, 0.9, sd);
        edgeNibble = max(edgeNibble, nibbleMask * insideEdge);
      }
    }
  }

  if (inDarkBlock > 0.01) {
    float ca = cos(uWoodGrainAngle);
    float sa = sin(uWoodGrainAngle);
    vec2 gUm = vec2(ca * um.x - sa * um.y, sa * um.x + ca * um.y);
    float warp = pressValueNoise(gUm / 1800.0, uSeed + 409u) * 3.4;
    float grainWave = 0.5 + 0.5 * sin((gUm.y / 680.0) * 6.2831853 + warp);
    float solidLift = (0.045 + grainWave * 0.055 + saltPeak * 0.11 + fiberLift * 0.55) * inDarkBlock;
    lift = max(lift, clamp(0.05 + solidLift + microNick * 0.36, 0.0, 0.72));
  }

  lift = max(lift, edgeNibble * 0.92);

  // Cap strictly below cream text & light paper so lighten blend never touches light elements
  vec3 outRgb = paper * min(lift, 0.92);
  fragColor = vec4(outRgb, 1.0);
}
`;

function initXivSurface() {
  const docEl = document.documentElement;
  const pressSheet = document.querySelector(".press-sheet");
  if (!pressSheet) return;

  // Direct WebGL2 Three.js canvas for dark-element print defects (also bakes paper tile once on boot)
  const defectCanvas = document.createElement("canvas");
  defectCanvas.className = "xiv-defect-gl";
  defectCanvas.setAttribute("aria-hidden", "true");

  const gl2 = defectCanvas.getContext("webgl2", {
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
      canvas: defectCanvas,
      context: gl2,
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
  } catch {
    return;
  }

  document.body.appendChild(defectCanvas);

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const scene = new THREE.Scene();
  const quadMesh = new THREE.Mesh(quadGeo);
  scene.add(quadMesh);

  // Seamless 1024×1024 RenderTargets for pre-baked XIV fields & paper tile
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

  const bakeFieldsMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uSeed: { value: 1 } },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: BAKE_FIELDS_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const bakePaperMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uFields: { value: fieldsRT.texture } },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: BAKE_PAPER_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const makeVec4Array = () =>
    Array.from({ length: MAX_RECTS }, () => new THREE.Vector4(0, 0, 0, 0));
  const makeFloatArray = () => new Float32Array(MAX_RECTS);

  const defectUniforms = {
    uFields: { value: fieldsRT.texture },
    uPaperTile: { value: paperRT.texture },
    uStageOrigin: { value: new THREE.Vector2(0, 0) },
    uStageSize: { value: new THREE.Vector2(1280, 1800) },
    uPageW: { value: 1280 },
    uPageH: { value: 3000 },
    uPixelUm: { value: UM_PER_CSS_PX },
    uSeed: { value: 1 },
    uIncreaseContrast: { value: 0 },
    uInkGradDir: { value: new THREE.Vector2(0.7, 0.7) },
    uInkGradAmp: { value: 0.03 },
    uGhostPeriodUm: { value: 195000 },
    uGhostPhase: { value: 0.4 },
    uGhostAmp: { value: 0.024 },
    uWoodGrainAngle: { value: 0.06 },
    uDarkCount: { value: 0 },
    uDarkRects: { value: makeVec4Array() },
    uDarkRadii: { value: makeFloatArray() },
    uExclCount: { value: 0 },
    uExclRects: { value: makeVec4Array() },
  };

  const defectMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: defectUniforms,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: DEFECT_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  let currentRun = null;
  let stageTop = -99999;
  let stageW = 0;
  let stageH = 0;
  let renderCount = 0;
  let lastRenderMs = 0;
  let bakeMs = 0;
  let paperBlobUrl = null;
  let pendingRaf = 0;
  let needsRectRefresh = true;

  const contrastMq =
    window.matchMedia && window.matchMedia("(prefers-contrast: more)");

  /**
   * Bake seamless 1024×1024 procedural XIV fields & Book Rag paper tile once per page seed.
   * Applies the baked rag sheet to .press-sheet and passes it to press.js so scroll veils match 1:1.
   */
  function bakePaperAtlas(seed) {
    const t0 = performance.now();
    bakeFieldsMat.uniforms.uSeed.value = seed >>> 0;

    // 1. Bake 4 procedural XIV fields into fieldsRT
    quadMesh.material = bakeFieldsMat;
    renderer.setRenderTarget(fieldsRT);
    renderer.render(scene, orthoCam);

    // 2. Bake Book Rag paper sheet into paperRT
    quadMesh.material = bakePaperMat;
    renderer.setRenderTarget(paperRT);
    renderer.render(scene, orthoCam);

    // 3. Read pixels once to export a 1024×1024 procedural paper tile for CSS .press-sheet & press.js
    const pixels = new Uint8Array(TILE_CSS * TILE_CSS * 4);
    renderer.readRenderTargetPixels(paperRT, 0, 0, TILE_CSS, TILE_CSS, pixels);
    renderer.setRenderTarget(null);

    const tileCanvas = document.createElement("canvas");
    tileCanvas.width = TILE_CSS;
    tileCanvas.height = TILE_CSS;
    const tctx = tileCanvas.getContext("2d");
    // Flip Y from GL bottom-up to standard top-down 2D canvas
    const imgData = tctx.createImageData(TILE_CSS, TILE_CSS);
    const rowBytes = TILE_CSS * 4;
    for (let y = 0; y < TILE_CSS; y++) {
      const srcOff = (TILE_CSS - 1 - y) * rowBytes;
      imgData.data.set(pixels.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    tctx.putImageData(imgData, 0, 0);

    // Apply directly to .press-sheet via blob URL (0 ms compositor scrolling!)
    // and hand the exact same canvas to press.js atomically so scroll veils match 1:1.
    tileCanvas.toBlob((blob) => {
      if (!blob) return;
      const nextUrl = URL.createObjectURL(blob);
      pressSheet.style.setProperty("--xiv-paper-url", `url("${nextUrl}")`);
      if (paperBlobUrl) URL.revokeObjectURL(paperBlobUrl);
      paperBlobUrl = nextUrl;
      docEl.classList.add("xiv-paper-baked");
      window.__xivPaperTile = { canvas: tileCanvas, tileCss: TILE_CSS };
      if (typeof window.__pressSetPaperLight === "function") {
        window.__pressSetPaperLight(tileCanvas, TILE_CSS);
      }
    }, "image/png");

    bakeMs = performance.now() - t0;
  }

  function applyPageSeed(rebake = true) {
    const path = location.pathname.replace(/\/index\.html$/, "/") || "/";
    const run = buildPressRun(`site${path}`, "page");
    const seedChanged = !currentRun || currentRun.seed !== run.seed;
    currentRun = run;

    defectUniforms.uSeed.value = run.seed >>> 0;
    defectUniforms.uInkGradDir.value.set(run.inkGradDir[0], run.inkGradDir[1]);
    defectUniforms.uInkGradAmp.value = run.inkGradAmp;
    defectUniforms.uGhostPeriodUm.value = run.ghostPeriodUm;
    defectUniforms.uGhostPhase.value = run.ghostPhase;
    defectUniforms.uGhostAmp.value = run.ghostAmp;
    defectUniforms.uWoodGrainAngle.value = run.woodGrainAngle;

    if (rebake && seedChanged) {
      bakePaperAtlas(run.seed);
    }
  }

  function collectRects() {
    const sy = window.scrollY || 0;
    const sx = window.scrollX || 0;

    const darkEls = document.querySelectorAll(
      "header.site-header > .ink-bg, .pillars-band > .ink-bg, .plate-dark > .ink-bg, .rd-card > .ink-bg, .btn-ink"
    );
    let dCount = 0;
    for (let i = 0; i < darkEls.length && dCount < MAX_RECTS; i++) {
      const el = darkEls[i];
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      let rx = r.left + sx;
      let ry = r.top + sy;
      let rw = r.width;
      let rh = r.height;
      let rad = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      // Full-bleed site header: keep top/left/right crisp into dark overscroll bed,
      // nibble ONLY the bottom edge where the header meets the rag paper!
      if (el.parentElement && el.parentElement.matches("header.site-header")) {
        rx -= 10;
        ry -= 10;
        rw += 20;
        rh += 10;
        rad = 0;
      }
      defectUniforms.uDarkRects.value[dCount].set(rx, ry, rw, rh);
      defectUniforms.uDarkRadii.value[dCount] = rad;
      dCount++;
    }
    defectUniforms.uDarkCount.value = dCount;

    const exclEls = document.querySelectorAll(
      ".project > video, .project > .project-still, header.site-header .avatar-link, [data-no-print-defect]"
    );
    let eCount = 0;
    for (let i = 0; i < exclEls.length && eCount < MAX_RECTS; i++) {
      const r = exclEls[i].getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      defectUniforms.uExclRects.value[eCount].set(r.left + sx, r.top + sy, r.width, r.height);
      eCount++;
    }
    defectUniforms.uExclCount.value = eCount;
    needsRectRefresh = false;
  }

  function computeWindow() {
    const docW = Math.max(1, docEl.clientWidth || window.innerWidth);
    const docH = Math.max(
      window.innerHeight,
      document.body.scrollHeight,
      docEl.scrollHeight
    );
    const viewH = window.innerHeight || 900;
    const sy = window.scrollY || 0;
    const desiredTop = Math.max(
      0,
      Math.floor((sy - STAGE_BLEED_Y) / STAGE_STEP_Y) * STAGE_STEP_Y
    );
    const desiredH = Math.min(docH - desiredTop, viewH + STAGE_BLEED_Y * 2);
    return {
      docW,
      docH,
      top: desiredTop,
      h: Math.max(1, Math.ceil(desiredH)),
    };
  }

  function renderDefectStage(force = false) {
    const win = computeWindow();
    const sy = window.scrollY || 0;
    const viewH = window.innerHeight || 900;

    const nearTop = stageTop > 0 && sy < stageTop + 140;
    const nearBot = stageTop + stageH < win.docH && sy + viewH > stageTop + stageH - 140;
    const sizeChanged = win.docW !== stageW || Math.abs(win.h - stageH) > 2;

    if (!force && !sizeChanged && !nearTop && !nearBot && !needsRectRefresh) {
      return;
    }

    const t0 = performance.now();
    stageTop = win.top;
    stageW = win.docW;
    stageH = win.h;

    if (defectCanvas.width !== stageW || defectCanvas.height !== stageH) {
      renderer.setPixelRatio(1);
      renderer.setSize(stageW, stageH, false);
    }

    defectCanvas.style.top = `${stageTop}px`;
    defectCanvas.style.height = `${stageH}px`;

    if (needsRectRefresh || force || sizeChanged) {
      collectRects();
    }

    defectUniforms.uStageOrigin.value.set(0, stageTop);
    defectUniforms.uStageSize.value.set(stageW, stageH);
    defectUniforms.uPageW.value = win.docW;
    defectUniforms.uPageH.value = win.docH;
    defectUniforms.uPixelUm.value = UM_PER_CSS_PX;
    defectUniforms.uIncreaseContrast.value = contrastMq && contrastMq.matches ? 1.0 : 0.0;

    quadMesh.material = defectMat;
    renderer.setRenderTarget(null);
    renderer.render(scene, orthoCam);

    lastRenderMs = performance.now() - t0;
    renderCount++;
  }

  function scheduleRender(force = false) {
    if (force) needsRectRefresh = true;
    if (pendingRaf) return;
    pendingRaf = requestAnimationFrame(() => {
      pendingRaf = 0;
      renderDefectStage(force);
    });
  }

  applyPageSeed(true);
  renderDefectStage(true);
  docEl.classList.add("xiv-surface-ready");

  window.addEventListener("scroll", () => scheduleRender(false), { passive: true });
  window.addEventListener("resize", () => scheduleRender(true), { passive: true });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleRender(true)).catch(() => {});
  }

  document.body.addEventListener("htmx:afterSwap", () => {
    applyPageSeed(true);
    stageTop = -99999;
    scheduleRender(true);
    setTimeout(() => scheduleRender(true), 180);
  });

  if (contrastMq && contrastMq.addEventListener) {
    contrastMq.addEventListener("change", () => scheduleRender(true));
  }

  if (typeof ResizeObserver === "function") {
    let lastH = document.body.scrollHeight;
    const ro = new ResizeObserver(() => {
      const h = document.body.scrollHeight;
      if (Math.abs(h - lastH) > 4) {
        lastH = h;
        scheduleRender(true);
      }
    });
    ro.observe(document.body);
  }

  window.__xivSurface = {
    getState: () => ({
      ready: docEl.classList.contains("xiv-surface-ready"),
      paperBaked: docEl.classList.contains("xiv-paper-baked"),
      webgl2: renderer.capabilities.isWebGL2,
      seed: currentRun ? currentRun.seed : 0,
      stageTop,
      stageW,
      stageH,
      darkCount: defectUniforms.uDarkCount.value,
      exclCount: defectUniforms.uExclCount.value,
      renderCount,
      bakeMs,
      lastRenderMs,
    }),
    refresh: () => renderDefectStage(true),
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initXivSurface, { once: true });
} else {
  initXivSurface();
}

/* ==========================================================================
   xiv-surface.js — Site-Wide Three.js WebGL2 / GLSL3 XIV Paper & Print Defects
   Architecture (fast, crisp, zero-jank at 120 Hz, single preserved sheet):
     1. Boot pass (once): Three.js WebGL2 (GLSL3) procedurally bakes a seamless
        1024×1024 CSS-px (~27 cm × 27 cm) XIV Book Rag Field Atlas (PCG2D
        4-octave stretched formation, 3×3 bent 20 µm cotton fibers, 40 µm
        tooth, and 6 mm shive specks), plus:
          • paperTile: Book Rag paper sheet for .press-sheet & press.js veils
          • knockoutTile: Normalized rag-paper fiber/formation/speck/tooth
            modulation + subtle dark-ink encroachment flecks so white/cream
            copy & reverse woodcuts on dark divs literally show the exact
            aligned rag paper through the absence of ink!
     2. Dark elements (dark copy, dark divs, outlines, hairlines, rules, card
        borders, buttons, woodcut strokes) get shared-field XIV print defects
        via `canvas.xiv-defect-gl` (`z-index: 25`, `mix-blend-mode: lighten`).
        Outside dark blocks, crisp tooth-valley breaks, fiber lifts, and
        micro-nicks reach `1.0 * paper`—a 100% no-op on rag paper itself
        (`max(paper, paper) = paper`) while visibly breaking & salting even
        light `--rule` / `--rule-strong` borders and `.btn-outline` frames.
     3. Reverse-printed light/cream copy & light outlines on dark divs sit
        under `canvas.xiv-knockout-layer` (`z-index: 26`, `mix-blend-mode:
        multiply`) clipped to visible dark blocks, multiplying the exact
        aligned rag-paper modulation directly onto the knocked-out cream text.
   ========================================================================== */

import * as THREE from "/vendor/three-0.175.0/three.module.min.js";
import { buildPressRun, evalInkState } from "/press-lab/press-model.js";

const TILE_CSS = 1024;
const STAGE_BLEED_Y = 512;
const STAGE_STEP_Y = 128;
const MAX_RECTS = 24;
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

// Pass 0B (once on boot): Render seamless 1024×1024 XIV Book Rag Paper Tile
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

// Pass 0C (once on boot): Render seamless 1024×1024 Paper-Knockout Multiply Tile
// Multiplied over visible dark divs (`mix-blend-mode: multiply`):
//   • Turns white/cream copy, reverse rules, and light woodcuts on dark divs into
//     the exact aligned Book Rag paper showing through the absence of ink (cotton
//     fibers, formation flocs, tooth grain, shive specks + subtle dark-ink bleed specks!)
//   • Virtually invisible on the charcoal div background itself (`0.10 * 0.90 = 0.09`)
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

  // Aligned rag paper modulation (50% softer grain matching the open rag sheet)
  float paperTone = 0.982
    + (formation - 0.47) * 0.07
    + fibers * 0.042
    + toothShade * 0.11;

  // Subtle reverse-print dark-ink encroachment (tiny ink-spread specks & roller grain
  // creeping gently into knocked-out cream letters & light lines on dark ink)
  float inkMicro = periodicValueNoise(fUv, ivec2(512), uSeed + 907u);
  float inkPeak = smoothstep(0.76, 0.96, tooth * 0.55 + inkMicro * 0.45);
  float letterPocket = periodicValueNoise(fUv, ivec2(72), uSeed + 929u);
  float encroached = clamp(inkPeak * 0.20 + smoothstep(0.74, 0.98, letterPocket) * 0.08, 0.0, 0.28);

  // Shive specks show crisply inside knocked-out cream copy just as on the open rag page
  float mult = clamp(paperTone - encroached - specks * 0.21, 0.55, 1.0);
  // Slight warm sepia bias on darker tooth/specks so paper reads unmistakably warm rag
  vec3 tint = mix(vec3(0.95, 0.91, 0.84), vec3(1.0, 0.992, 0.975), clamp((mult - 0.55) / 0.45, 0.0, 1.0));
  fragColor = vec4(clamp(tint * mult, 0.0, 1.0), 1.0);
}
`;

// Pass 1 (fast scroll-stepped): Shared-field XIV Print Defects for ALL dark elements
// Outside dark blocks (`inDarkBlock == 0`):
//   Crisp tooth-valley salt breaks, fiber lifts, and micro-nicks reach `1.0 * paper`—
//   a 100% no-op on rag paper itself (`max(paper, paper) = paper`), while cleanly
//   salting & breaking dark copy, dark rules, AND light `--rule` / `--rule-strong`
//   outlines, card borders, `.btn-outline`, and `.tag-list li`!
// Inside dark blocks (`inDarkBlock > 0`):
//   Refined warped woodblock grain, formation mottle, roller ghosting, subtle tooth
//   salting (capped safely below cream text), and a tight 1.8 px ragged perimeter nibble.
const DEFECT_FRAG = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uFields;
uniform sampler2D uPaperTile;
uniform vec2 uStageOrigin;
uniform vec2 uStageSize;
uniform float uPageW;
uniform float uPageH;
uniform uint uSeed;
uniform float uIncreaseContrast;

uniform vec2 uInkGradDir;
uniform float uInkGradAmp;
uniform float uGhostPeriodUm;
uniform float uGhostPhase;
uniform float uGhostAmp;
uniform float uWoodGrainAngle;

uniform int uDarkCount;
uniform vec4 uDarkRects[${MAX_RECTS}];
uniform float uDarkRadii[${MAX_RECTS}];

uniform int uExclCount;
uniform vec4 uExclRects[${MAX_RECTS}];

${HASH_GLSL}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float pixelNick(vec2 docCss, float cellPx, float prob, uint seed, float rMinPx, float rMaxPx) {
  ivec2 cell = ivec2(floor(docCss / cellPx));
  if (pressRand(cell, seed + 101u) > prob) return 0.0;
  vec2 center = (vec2(cell) + vec2(0.20 + pressRand(cell, seed + 102u) * 0.60,
                                   0.20 + pressRand(cell, seed + 103u) * 0.60)) * cellPx;
  float rx = mix(rMinPx, rMaxPx, pressRand(cell, seed + 104u));
  float ry = rx * mix(0.45, 0.85, pressRand(cell, seed + 106u));
  float ang = pressRand(cell, seed + 105u) * 3.14159265;
  float c = cos(ang);
  float s = sin(ang);
  vec2 d = docCss - center;
  vec2 rot = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
  vec2 q = rot / vec2(rx, ry);
  return 1.0 - smoothstep(0.55, 1.05, length(q));
}

void main() {
  vec2 docCss = uStageOrigin + vec2(vUv.x * uStageSize.x, (1.0 - vUv.y) * uStageSize.y);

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

  vec2 tileUv = fract(docCss / 1024.0);
  vec2 glTileUv = vec2(tileUv.x, 1.0 - tileUv.y);
  vec4 f = texture(uFields, glTileUv);
  float formation = f.r;
  float fibers = (f.g - 0.5) * 2.0;
  float tooth = f.b;

  vec3 paper = texture(uPaperTile, glTileUv).rgb;
  vec2 rg = vec2((docCss.x - 0.14 * uPageW) / 1100.0, docCss.y / 760.0);
  float ra = 0.24 * clamp(1.0 - length(rg) / 0.72, 0.0, 1.0);
  paper = mix(paper, vec3(1.0, 0.9804, 0.9333), ra);

  vec2 um = docCss * 264.583333;

  vec2 normDoc = vec2(docCss.x / max(uPageW, 1.0), docCss.y / max(uPageH, 1.0)) - 0.5;
  float runGrad = dot(normDoc, uInkGradDir) * uInkGradAmp * 2.6;
  float ghostBand = sin((um.y / max(uGhostPeriodUm, 20000.0)) * 6.2831853 + uGhostPhase) * uGhostAmp * 2.2;

  // Shared continuous ink-state field I(p) in [-1, +1] matching JS evalInkState() bit-for-bit:
  //   I < -0.18 → starved / too-little-ink section (lighter tone + heavier rag-paper tooth salting)
  //   I > +0.18 → heavy / too-much-ink section (solid flooded lampblack, salting suppressed)
  float broadInk = pressValueNoise(docCss / 245.0, uSeed + 733u);
  float medInk = pressValueNoise(docCss / 112.0, uSeed + 757u);
  float inkField = clamp((broadInk - 0.5) * 1.52 + (medInk - 0.5) * 1.02, -1.0, 1.0);

  float starveZone = smoothstep(-0.16, -0.64, inkField);
  float heavyZone = smoothstep(0.16, 0.58, inkField);
  float dampHeavy = 1.0 - heavyZone * 0.86;

  float sortPocket = pressValueNoise(docCss / 13.0, uSeed + 711u);
  float lowSort = smoothstep(0.74, 0.98, sortPocket);
  float inkStarve = clamp(
    max(0.0, -runGrad - ghostBand) * 1.15 + lowSort * 0.16 + starveZone * 0.34,
    0.0,
    0.44
  );

  // 1. Paper Tooth Salting — amplifies inside starved zones, drops cleanly in heavy over-inked zones
  float microGrain = pressValueNoise(docCss / 1.8, uSeed + 313u);
  float valleyRaw = (1.0 - tooth) * 0.56 + (1.0 - microGrain) * 0.44 + inkStarve * 0.28 - heavyZone * 0.22;
  float saltCore = smoothstep(0.66, 0.87, valleyRaw) * dampHeavy;
  float saltPin = smoothstep(0.78, 0.93, valleyRaw) * dampHeavy;
  float hairlineBreak = smoothstep(0.86, 0.97, valleyRaw) * dampHeavy;

  // 2. Rag Fiber Breakthrough — amplified gently in starved zones, suppressed in heavy zones
  float fiberMask = smoothstep(0.50, 0.94, abs(fibers));
  float fiberCrest = smoothstep(0.84, 0.99, abs(fibers));
  float fiberLift = max(fiberMask * (0.26 + starveZone * 0.14), fiberCrest * 0.60) * dampHeavy;

  // 3. Formation Mottle & Press-Run Starvation Lift (gives starved text sections a distinct lighter impression)
  float mottleLift = (smoothstep(0.34, 0.64, 0.85 - formation) * 0.12 + inkStarve * 0.56) * (1.0 - heavyZone * 0.78);

  // 4. Sparse Crisp Micro-Nicks & Hairline Breaks (rarely happen where ink is heavily over-flooded)
  float microNick = pixelNick(docCss, 28.0, 0.085, uSeed + 619u, 0.7, 1.45) * (1.0 - heavyZone * 0.90);

  // Combined lift for ALL elements on light paper
  float textLift = max(
    mottleLift * 0.82 + saltCore * 0.24 + saltPin * 0.30 + hairlineBreak * 0.36,
    max(fiberLift, microNick * 0.94)
  );
  textLift = clamp(textLift, 0.0, 0.98);

  // 5. Dark divs: refined woodblock grain & subtle tooth salting inside
  //    (stays strictly below cream text!) + tight 1.8 px ragged perimeter nibble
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
      inDarkBlock = max(inDarkBlock, smoothstep(0.5, -2.0, sd));
      if (sd > -1.9 && sd < 1.0) {
        float edgeNoise = pressValueNoise(docCss / 2.2, uSeed + 809u + uint(i) * 13u);
        float edgeNick = pixelNick(docCss, 18.0, 0.24, uSeed + 881u + uint(i) * 17u, 0.9, 1.8);
        float bitePx = (edgeNoise - 0.42) * 1.45 + fibers * 0.45 + edgeNick * 1.35;
        float nibbleMask = smoothstep(-bitePx - 0.35, -bitePx + 0.35, sd);
        float insideEdge = 1.0 - smoothstep(-0.2, 0.8, sd);
        edgeNibble = max(edgeNibble, nibbleMask * insideEdge);
      }
    }
  }

  float lift = textLift;
  if (inDarkBlock > 0.01) {
    float ca = cos(uWoodGrainAngle);
    float sa = sin(uWoodGrainAngle);
    vec2 gCss = vec2(ca * docCss.x - sa * docCss.y, sa * docCss.x + ca * docCss.y);
    float warp = pressValueNoise(gCss / 15.0, uSeed + 409u) * 3.6;
    float grainWave = 0.5 + 0.5 * sin((gCss.y / 3.8) * 6.2831853 + warp);
    float grainRidge = smoothstep(0.45, 0.98, grainWave);
    float darkSalt = smoothstep(0.64, 0.90, valleyRaw);
    // Heavy zones flood solid deep lampblack (lift → 0); starved zones open up
    // woodblock grain, formation mottle, cotton fibers, and uncoated rag tooth salting!
    float baseSolid = mix(0.118, 0.0, heavyZone * 0.92) + starveZone * 0.055;
    float solidLift = clamp(
      baseSolid +
      grainRidge * (0.048 + starveZone * 0.044) * (1.0 - heavyZone * 0.85) +
      (0.52 - formation) * 0.048 * (1.0 - heavyZone * 0.70) +
      max(0.0, -ghostBand) * 0.08 +
      fiberMask * (0.036 + starveZone * 0.028) * (1.0 - heavyZone * 0.80) +
      darkSalt * (0.058 + starveZone * 0.045) * dampHeavy +
      microNick * 0.055,
      0.0,
      0.245
    );
    lift = mix(textLift, solidLift, inDarkBlock);
  }

  // Tight ragged relief edge nibble softens in heavy flooded zones and opens slightly in starved zones
  lift = max(lift, edgeNibble * mix(0.92, 0.52, heavyZone));

  // Outside dark blocks, max cap is 1.0 * paper (safe 100% no-op on rag paper!);
  // inside dark blocks, solidLift stays <= 0.245 (except 1.8px outer edge nibble)
  vec3 outRgb = paper * clamp(lift, 0.0, 1.0);
  fragColor = vec4(outRgb, 1.0);
}
`;

function ensureEdgeFilterSvg() {
  if (document.getElementById("xiv-svg-filters")) return;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.id = "xiv-svg-filters";
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;";
  svg.innerHTML = `
    <defs>
      <filter id="xiv-ink-edge" x="-4%" y="-8%" width="108%" height="116%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.16 0.22" numOctaves="2" seed="14" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.15" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="xiv-ink-fine" x="-4%" y="-12%" width="108%" height="124%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.19 0.24" numOctaves="2" seed="29" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale="0.80" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  `;
  document.body.appendChild(svg);
}

function initXivSurface() {
  const docEl = document.documentElement;
  const pressSheet = document.querySelector(".press-sheet");
  if (!pressSheet) return;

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

  // Lightweight 2D multiply overlay for paper-through-cream-copy on dark divs (0 extra WebGL contexts!)
  const knockoutCanvas = document.createElement("canvas");
  knockoutCanvas.className = "xiv-knockout-layer";
  knockoutCanvas.setAttribute("aria-hidden", "true");
  const knockoutCtx = knockoutCanvas.getContext("2d", { alpha: false });

  ensureEdgeFilterSvg();
  document.body.appendChild(defectCanvas);
  if (knockoutCtx) document.body.appendChild(knockoutCanvas);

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
  const knockoutRT = new THREE.WebGLRenderTarget(TILE_CSS, TILE_CSS, rtOpts);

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

  const bakeKnockoutMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      uFields: { value: fieldsRT.texture },
      uSeed: { value: 1 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: BAKE_KNOCKOUT_FRAG,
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
  let stageDpr = 1;
  let renderCount = 0;
  let bakeCount = 0;
  let lastRenderMs = 0;
  let bakeMs = 0;
  let paperBlobUrl = null;
  let knockoutPattern = null;
  let knockoutRects = [];
  let exclRectList = [];
  let pendingRaf = 0;
  let needsRectRefresh = true;

  const contrastMq =
    window.matchMedia && window.matchMedia("(prefers-contrast: more)");

  function rtToCanvas(rt) {
    const pixels = new Uint8Array(TILE_CSS * TILE_CSS * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, TILE_CSS, TILE_CSS, pixels);
    const c = document.createElement("canvas");
    c.width = TILE_CSS;
    c.height = TILE_CSS;
    const ctx = c.getContext("2d");
    const imgData = ctx.createImageData(TILE_CSS, TILE_CSS);
    const rowBytes = TILE_CSS * 4;
    for (let y = 0; y < TILE_CSS; y++) {
      const srcOff = (TILE_CSS - 1 - y) * rowBytes;
      imgData.data.set(pixels.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    ctx.putImageData(imgData, 0, 0);
    return c;
  }

  function bakePaperAtlas(seed) {
    const t0 = performance.now();
    bakeFieldsMat.uniforms.uSeed.value = seed >>> 0;
    bakeKnockoutMat.uniforms.uSeed.value = seed >>> 0;

    quadMesh.material = bakeFieldsMat;
    renderer.setRenderTarget(fieldsRT);
    renderer.render(scene, orthoCam);

    quadMesh.material = bakePaperMat;
    renderer.setRenderTarget(paperRT);
    renderer.render(scene, orthoCam);

    quadMesh.material = bakeKnockoutMat;
    renderer.setRenderTarget(knockoutRT);
    renderer.render(scene, orthoCam);

    const tileCanvas = rtToCanvas(paperRT);
    const knockoutTileCanvas = rtToCanvas(knockoutRT);
    renderer.setRenderTarget(null);

    if (knockoutCtx) {
      knockoutPattern = knockoutCtx.createPattern(knockoutTileCanvas, "repeat");
    }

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
      window.dispatchEvent(new CustomEvent("xiv-paper-ready"));
    }, "image/png");

    bakeMs = performance.now() - t0;
    bakeCount++;
  }

  function applyPageSeed(rebake = true) {
    if (currentRun) return;
    const run = buildPressRun(SITE_SHEET_ID, "page");
    currentRun = run;

    defectUniforms.uSeed.value = run.seed >>> 0;
    defectUniforms.uInkGradDir.value.set(run.inkGradDir[0], run.inkGradDir[1]);
    defectUniforms.uInkGradAmp.value = run.inkGradAmp;
    defectUniforms.uGhostPeriodUm.value = run.ghostPeriodUm;
    defectUniforms.uGhostPhase.value = run.ghostPhase;
    defectUniforms.uGhostAmp.value = run.ghostAmp;
    defectUniforms.uWoodGrainAngle.value = run.woodGrainAngle;

    if (rebake) {
      bakePaperAtlas(run.seed);
    }
  }

  function isDarkElementVisible(el) {
    // Never paint multiply knockout while press-boot hides elements on initial load
    if (docEl.classList.contains("press-boot")) return false;
    const pressActive = docEl.classList.contains("press-ready");
    if (el.classList.contains("ink-bg")) {
      const st = el.getAttribute("data-ink-bg");
      // When press.js is active, ignore null / pending so blank rag paper never flashes dark
      if (pressActive && st !== "bleeding" && st !== "evaporating" && st !== "done") return false;
    } else {
      const inkWrap = el.closest(".ink-text, .ink-reveal");
      if (pressActive && inkWrap) {
        const st = inkWrap.getAttribute("data-ink-text");
        if (st !== "bleeding" && st !== "evaporating" && st !== "done") return false;
      }
    }
    return parseFloat(getComputedStyle(el).opacity) > 0.05;
  }

  function collectRects() {
    const sy = window.scrollY || 0;
    const sx = window.scrollX || 0;

    const darkEls = document.querySelectorAll(
      "header.site-header > .ink-bg, .pillars-band > .ink-bg, .plate-dark > .ink-bg, .rd-card > .ink-bg, .btn-ink"
    );
    let dCount = 0;
    knockoutRects = [];
    for (let i = 0; i < darkEls.length && dCount < MAX_RECTS; i++) {
      const el = darkEls[i];
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      let rx = r.left + sx;
      let ry = r.top + sy;
      let rw = r.width;
      let rh = r.height;
      let rad = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      const isHeader = Boolean(el.parentElement && el.parentElement.matches("header.site-header"));
      if (isHeader) {
        rx -= 10;
        ry -= 10;
        rw += 20;
        rh += 10;
        rad = 0;
      }
      defectUniforms.uDarkRects.value[dCount].set(rx, ry, rw, rh);
      defectUniforms.uDarkRadii.value[dCount] = rad;
      dCount++;

      // Only apply paper-knockout multiply once this dark block/button is actually visible/bleeding/done
      if (isDarkElementVisible(el)) {
        knockoutRects.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height, r: rad });
      }
    }
    defectUniforms.uDarkCount.value = dCount;

    const exclEls = document.querySelectorAll(
      ".project > video, .project > .project-still, header.site-header .avatar-link, [data-no-print-defect]"
    );
    let eCount = 0;
    exclRectList = [];
    for (let i = 0; i < exclEls.length && eCount < MAX_RECTS; i++) {
      const r = exclEls[i].getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const rectObj = { x: r.left + sx, y: r.top + sy, w: r.width, h: r.height };
      defectUniforms.uExclRects.value[eCount].set(rectObj.x, rectObj.y, rectObj.w, rectObj.h);
      exclRectList.push(rectObj);
      eCount++;
    }
    defectUniforms.uExclCount.value = eCount;
    needsRectRefresh = false;
  }

  function renderKnockoutLayer() {
    if (!knockoutCtx || !knockoutPattern) return;
    if (knockoutCanvas.width !== stageW || knockoutCanvas.height !== stageH) {
      knockoutCanvas.width = stageW;
      knockoutCanvas.height = stageH;
    }
    knockoutCanvas.style.top = `${stageTop}px`;
    knockoutCanvas.style.height = `${stageH}px`;

    // White base = 100% multiply no-op everywhere on light paper
    knockoutCtx.fillStyle = "#ffffff";
    knockoutCtx.fillRect(0, 0, stageW, stageH);

    if (contrastMq && contrastMq.matches) return;
    if (knockoutRects.length === 0) return;

    knockoutCtx.save();
    // Clip to visible dark divs inside current stage band
    knockoutCtx.beginPath();
    let anyVisible = false;
    for (let i = 0; i < knockoutRects.length; i++) {
      const b = knockoutRects[i];
      const ly = b.y - stageTop;
      if (ly + b.h < 0 || ly > stageH) continue;
      anyVisible = true;
      if (b.r > 0 && knockoutCtx.roundRect) {
        knockoutCtx.roundRect(b.x, ly, b.w, b.h, b.r);
      } else {
        knockoutCtx.rect(b.x, ly, b.w, b.h);
      }
    }
    if (anyVisible) {
      knockoutCtx.clip();
      // Translate by (0, -stageTop) so the 1024×1024 rag paper pattern aligns to the exact pixel
      // with .press-sheet's background-image across the entire document!
      knockoutCtx.translate(0, -stageTop);
      knockoutCtx.fillStyle = knockoutPattern;
      knockoutCtx.fillRect(0, stageTop, stageW, stageH);
    }
    knockoutCtx.restore();

    // Keep excluded media (avatar, videos, stills) pure white (no-op)
    knockoutCtx.fillStyle = "#ffffff";
    for (let i = 0; i < exclRectList.length; i++) {
      const ex = exclRectList[i];
      const ly = ex.y - stageTop;
      if (ly + ex.h < 0 || ly > stageH) continue;
      knockoutCtx.fillRect(ex.x, ly, ex.w, ex.h);
    }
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
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return {
      docW,
      docH,
      top: desiredTop,
      h: Math.max(1, Math.ceil(desiredH)),
      dpr,
    };
  }

  function renderDefectStage(force = false) {
    const win = computeWindow();
    const sy = window.scrollY || 0;
    const viewH = window.innerHeight || 900;

    const nearTop = stageTop > 0 && sy < stageTop + 140;
    const nearBot = stageTop + stageH < win.docH && sy + viewH > stageTop + stageH - 140;
    const sizeChanged = win.docW !== stageW || Math.abs(win.h - stageH) > 2 || win.dpr !== stageDpr;

    if (!force && !sizeChanged && !nearTop && !nearBot && !needsRectRefresh) {
      return;
    }

    const t0 = performance.now();
    stageTop = win.top;
    stageW = win.docW;
    stageH = win.h;
    stageDpr = win.dpr;

    const pxW = Math.max(1, Math.round(stageW * stageDpr));
    const pxH = Math.max(1, Math.round(stageH * stageDpr));
    if (defectCanvas.width !== pxW || defectCanvas.height !== pxH) {
      renderer.setPixelRatio(1);
      renderer.setSize(pxW, pxH, false);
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
    defectUniforms.uIncreaseContrast.value = contrastMq && contrastMq.matches ? 1.0 : 0.0;

    quadMesh.material = defectMat;
    renderer.setRenderTarget(null);
    renderer.render(scene, orthoCam);

    renderKnockoutLayer();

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

  const ZONE_BLOCK_SEL =
    "main h1, main h2, main h3, main p, main li, main .pull-quote, main .plate-label";

  // Non-text dark ink elements (buttons, outlines, tags, dividers, rules, card borders, woodcuts)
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

  /**
   * Wrap plain text nodes inside editorial copy blocks into zero-reflow 2–3 word spans
   * so sections of text within a heading or paragraph can receive heavy/over-inked or
   * starved/light-inked press variation matching the GPU's exact I(p) field.
   */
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
        // Per-word spans allow smooth continuous gradient transitions across heavy/starved zones
        for (let k = 0; k < parts.length; k++) {
          const span = document.createElement("span");
          span.className = "xiv-run";
          span.textContent = parts[k];
          frag.appendChild(span);
        }
        tn.parentNode.replaceChild(frag, tn);
      }
    }
  }

  /**
   * Assign continuous heavy/starved ink-density factors (`--xiv-h`, `--xiv-l`) to each word
   * using the EXACT same deterministic `evalInkState(cx, cy, seed)` field as `DEFECT_FRAG`.
   */
  function classifyInkZones(root = document) {
    if (!currentRun) return;
    ensureInkRunSpans(root);
    const seed = currentRun.seed;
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

      // Smooth ramp from |ink| = 0.14 → 0.65 (zero abrupt bold/gray jumps!)
      const h = ink > 0.14 ? Math.min(1, (ink - 0.14) / 0.50) : 0;
      const l = ink < -0.14 ? Math.min(1, (-ink - 0.14) / 0.50) : 0;

      let nextClass = "xiv-run";
      if (h > 0.02) {
        nextClass = "xiv-run xiv-ink-heavy";
        span.style.setProperty("--xiv-h", h.toFixed(3));
        span.style.removeProperty("--xiv-l");
        if (ink > 0.22) heavy++;
      } else if (l > 0.02) {
        nextClass = "xiv-run xiv-ink-light";
        span.style.setProperty("--xiv-l", l.toFixed(3));
        span.style.removeProperty("--xiv-h");
        if (ink < -0.22) light++;
      } else {
        span.style.removeProperty("--xiv-h");
        span.style.removeProperty("--xiv-l");
      }
      if (span.className !== nextClass) {
        span.className = nextClass;
      }
    }

    // Also classify ALL non-text dark ink elements (rules, outlines, borders, buttons, tags, woodcuts)
    // using the exact same shared continuous I(p) field!
    const inkEls = document.querySelectorAll(INK_ELEMENT_SEL);
    let elCount = 0;
    for (let i = 0; i < inkEls.length; i++) {
      const el = inkEls[i];
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cx = r.left + sx + r.width * 0.5;
      const cy = r.top + sy + r.height * 0.5;
      const ink = evalInkState(cx, cy, seed);
      const h = ink > 0.12 ? Math.min(1, (ink - 0.12) / 0.50) : 0;
      const l = ink < -0.12 ? Math.min(1, (-ink - 0.12) / 0.50) : 0;

      el.classList.toggle("xiv-el-heavy", h > 0.02);
      el.classList.toggle("xiv-el-light", l > 0.02);
      if (h > 0.02) {
        el.style.setProperty("--xiv-h", h.toFixed(3));
        el.style.removeProperty("--xiv-l");
      } else if (l > 0.02) {
        el.style.setProperty("--xiv-l", l.toFixed(3));
        el.style.removeProperty("--xiv-h");
      } else {
        el.style.removeProperty("--xiv-h");
        el.style.removeProperty("--xiv-l");
      }
      elCount++;
    }

    inkZoneStats = { total: runs.length, heavy, light, elements: elCount };
  }

  applyPageSeed(true);
  classifyInkZones(document);
  renderDefectStage(true);
  docEl.classList.add("xiv-surface-ready");

  window.addEventListener("scroll", () => scheduleRender(false), { passive: true });
  window.addEventListener("resize", () => {
    classifyInkZones(document);
    scheduleRender(true);
  }, { passive: true });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      classifyInkZones(document);
      scheduleRender(true);
    }).catch(() => {});
  }

  // Observe data-ink-bg, data-ink-text, and html.press-boot transitions so paper-knockout
  // activates strictly when dark blocks/buttons are actually visible (never flashing on blank paper)
  // and without touching requestAnimationFrame (keeps press.js scheduling isolated).
  let koQueued = false;
  function queueKnockoutSync() {
    if (koQueued) return;
    koQueued = true;
    queueMicrotask(() => {
      koQueued = false;
      collectRects();
      renderKnockoutLayer();
    });
  }

  if (typeof MutationObserver === "function") {
    const bodyMo = new MutationObserver(() => queueKnockoutSync());
    bodyMo.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-ink-bg", "data-ink-text"],
    });
    const htmlMo = new MutationObserver(() => queueKnockoutSync());
    htmlMo.observe(docEl, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  document.body.addEventListener("htmx:beforeSwap", () => {
    // Clear outgoing page's dark-block knockout rects before DOM swap so nothing flashes
    knockoutRects = [];
    renderKnockoutLayer();
  });

  document.body.addEventListener("htmx:afterSwap", () => {
    // Classify ink-density zones on the newly swapped <main> and refresh rects
    const mainEl = document.querySelector("main");
    if (mainEl) classifyInkZones(mainEl);
    collectRects();
    renderKnockoutLayer();
    stageTop = -99999;
    scheduleRender(true);
    setTimeout(() => {
      classifyInkZones(document);
      scheduleRender(true);
    }, 180);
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
      stageDpr,
      darkCount: defectUniforms.uDarkCount.value,
      knockoutCount: knockoutRects.length,
      exclCount: defectUniforms.uExclCount.value,
      inkZones: inkZoneStats,
      renderCount,
      bakeCount,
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

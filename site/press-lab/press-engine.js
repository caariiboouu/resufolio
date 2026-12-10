/* ==========================================================================
   press-engine.js — Three.js WebGL2 / GLSL 3.00 XIV Paper & Print-Defect Engine
   Ports PressFields.h + ProbeProxies.h + spec 2026-09-30-print-irregularity:
     • Exact 32-bit unsigned integer PCG2D hash (pressHash2)
     • 4-field procedural paper (formation, bent fibers, shive specks, tooth)
       with true pixel-footprint anti-aliasing via fwidth(um)
     • 5-step multi-plate ink pass (color separation, litho registration shift,
       2-ring × 8-tap soft morphology, film density ρ with tooth salting,
       formation mottle, relief wood grain in solids, letterpress squash rim,
       fiber wicking, 2 mm-cell blots & nicks, and per-sheet PressRun fields)
     • Stock-aware compositing (transparent multiply on light rag/card,
       opaque light pigment with extra salting on dark stock)
     • Subtle 3D raking-light normal shading from procedural paper tooth
     • Interactive 3D tilt, pan/zoom, split-curtain clean proof, and true
       nearest-neighbor optical pixel loupe
   ========================================================================== */

import * as THREE from "../vendor/three-0.175.0/three.module.min.js";
import {
  PAPER_STOCKS,
  SPECIMEN_DIMENSIONS_MM,
  buildPressRun,
  hexToRgb01,
} from "./press-model.js";

const SHEET_VERT_GLSL = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
out vec3 vWorldNormal;

void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SHEET_FRAG_GLSL = /* glsl */ `
in vec2 vUv;
in vec3 vWorldPos;
in vec3 vWorldNormal;
out vec4 fragColor;

uniform sampler2D uInkMap;
uniform vec2 uSheetUm;         // Physical sheet dimensions in µm (width, height)
uniform vec2 uInkTexelSize;    // 1.0 / inkCanvasSizePx
uniform uint uSeed;            // 24-bit deterministic sheet seed

// Stock colors (sRGB 0..1)
uniform vec3 uPaperColor;
uniform vec3 uPaperHiColor;
uniform vec3 uSpeckColor;
uniform float uIsDark;
uniform float uHidingPower;
uniform float uSaltBias;
uniform float uRhoMin;

// 4 ink plates: plate 0 = key (relief), plates 1..3 = color stones (litho)
uniform vec3 uPlate0;
uniform vec3 uPlate1;
uniform vec3 uPlate2;
uniform vec3 uPlate3;

// Paper physical parameters (XIV §5)
uniform float uFormWaveUm;
uniform float uFormTone;
uniform float uMdStretch;
uniform float uFiberLenUm;
uniform float uFiberWidthUm;
uniform float uFiberTone;
uniform float uSpeckCellUm;
uniform float uSpeckProb;
uniform float uSpeckOpacity;
uniform float uSpeckLight;
uniform float uToothGrainUm;
uniform float uToothShade;

// Lab tuning multipliers
uniform float uFormScale;
uniform float uFiberScale;
uniform float uSpeckScale;
uniform float uToothScale;
uniform float uInkBias;
uniform float uHaloScale;
uniform float uSaltScale;
uniform float uWoodGrainScale;
uniform float uWickingScale;
uniform float uEventScale;
uniform float uRegScale;

// Per-sheet PressRun fields (XIV §8)
uniform vec2 uInkGradDir;
uniform float uInkGradAmp;
uniform float uGhostPeriodUm;
uniform float uGhostPhase;
uniform float uGhostAmp;
uniform vec2 uTiltDir;
uniform float uTiltUm;
uniform vec2 uReg1Um;
uniform vec2 uReg2Um;
uniform vec2 uReg3Um;
uniform vec2 uPatchCenterUm;
uniform float uPatchRadiusUm;
uniform float uPatchStrength;
uniform float uWoodGrainAngle;

// Modes & lighting
uniform float uIncreaseContrast;
uniform float uCleanProof;
uniform float uSplitMode;
uniform float uSplitX;
uniform vec2 uViewportPx;
uniform float uHasInk;
uniform vec3 uLightDir;
uniform float uFlat2D;

// =========================================================================
// Shared Press Fields (exact GLSL3 port of PressFields.h + ProbeProxies.h)
// =========================================================================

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

// 1. Formation (flocs): 4-octave stretched fBm with pixel-footprint anti-aliasing.
float pressFormation(vec2 um, uint seed, float waveUm, float stretch, float pixelUm) {
  vec2 p = vec2(um.x, um.y / max(stretch, 1.0)) / max(waveUm, 100.0);
  float sum = 0.0;
  float amp = 0.5;
  float curWave = waveUm;
  for (int o = 0; o < 4; o++) {
    float aa = smoothstep(pixelUm * 1.4, pixelUm * 3.5, curWave);
    float n = mix(0.5, pressValueNoise(p, seed + uint(o)), aa);
    sum += amp * n;
    p *= 2.0;
    curWave *= 0.5;
    amp *= 0.5;
  }
  return sum; // ~[0, 0.9375], mean ~0.46875
}

float segmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 1e-6);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}

// 2. Fibers: hashed grid, 3 slightly bent segments/cell near machine direction,
//    drawn with true area coverage widthUm / pixelUm (zero shimmer).
float pressFibers(vec2 um, float pixelUm, uint seed, float lengthUm, float widthUm) {
  ivec2 base = ivec2(floor(um / lengthUm));
  float w = max(widthUm, pixelUm * 0.85);
  // Subtle visibility boost at desktop arm's length while preserving physical falloff
  float coverage = min(1.0, (widthUm * 1.25) / max(pixelUm, 1.0));
  if (coverage < 0.015) return 0.0;
  float sum = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 cell = base + ivec2(dx, dy);
      for (uint k = 0u; k < 3u; k++) {
        uint salt = seed * 16u + k * 4u;
        vec2 center = (vec2(cell) + vec2(pressRand(cell, salt), pressRand(cell, salt + 1u))) * lengthUm;
        // Machine direction is vertical (pi/2) with natural angular scatter
        float angle = 1.5707963 + (pressRand(cell, salt + 2u) - 0.5) * 1.15;
        vec2 axis = vec2(cos(angle), sin(angle)) * (0.5 * lengthUm);
        float bendSeed = pressRand(cell, salt + 3u);
        vec2 perp = vec2(-axis.y, axis.x);
        // Quadratic-like lateral bend along the fiber midpoint
        vec2 rel = um - center;
        float t = clamp(dot(rel, axis) / max(dot(axis, axis), 1.0), -1.0, 1.0);
        vec2 bend = perp * ((bendSeed - 0.5) * 0.18 * (1.0 - t * t));
        float d = segmentDistance(um - bend, center - axis, center + axis);
        float signDir = bendSeed < 0.5 ? -1.0 : 1.0;
        sum += signDir * coverage * exp(-(d * d) / (w * w));
      }
    }
  }
  return clamp(sum, -1.6, 1.6);
}

// 3. Specks (and ink events when called at 2 mm cell): sparse irregular organic shives.
float pressSpecks(vec2 um, float cellUm, float probability, uint seed, float pixelUm, float rMin, float rMax) {
  if (probability <= 0.0001) return 0.0;
  ivec2 base = ivec2(floor(um / cellUm));
  float mark = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 cell = base + ivec2(dx, dy);
      if (pressRand(cell, seed + 101u) > probability) continue;
      vec2 center = (vec2(cell) + vec2(pressRand(cell, seed + 102u), pressRand(cell, seed + 103u))) * cellUm;
      float radius = mix(rMin, rMax, pressRand(cell, seed + 104u));
      float ang = pressRand(cell, seed + 105u) * 3.14159265;
      float c = cos(ang);
      float s = sin(ang);
      vec2 d = um - center;
      vec2 rot = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
      // Irregular shive silhouette (elongated & lightly pinched)
      vec2 q = rot / vec2(max(radius, pixelUm * 0.6), max(radius * 0.55, pixelUm * 0.5));
      float rEff = length(q) + (pressValueNoise(um / max(radius * 0.65, 25.0), seed + 106u) - 0.5) * 0.35;
      float cov = min(1.0, (radius * 1.4) / max(pixelUm, 1.0));
      mark = max(mark, cov * (1.0 - smoothstep(0.62, 1.05, rEff)));
    }
  }
  return mark;
}

// 4. Tooth: composite height field (fine grain + micro roughness + formation + fibers), AA-aware.
float pressToothRaw(vec2 um, uint seed, float grainUm, float pixelUm) {
  float aa1 = smoothstep(pixelUm * 1.1, pixelUm * 3.0, grainUm * 3.2);
  float aa2 = smoothstep(pixelUm * 1.1, pixelUm * 3.0, grainUm);
  float coarse = mix(0.5, pressValueNoise(um / (grainUm * 3.2), seed + 201u), aa1);
  float fine = mix(0.5, pressValueNoise(um / grainUm, seed + 217u), aa2);
  return coarse * 0.62 + fine * 0.38;
}

// Color-keyed plate weight (XIV §6.2): assigns each pixel to nearest theme plate
// via soft Gaussian weights so colors stay faithful while separating relief vs litho.
vec4 plateWeights(vec3 rgb) {
  vec3 d0 = rgb - uPlate0;
  vec3 d1 = rgb - uPlate1;
  vec3 d2 = rgb - uPlate2;
  vec3 d3 = rgb - uPlate3;
  vec4 w = vec4(
    exp(-dot(d0, d0) * 18.0),
    exp(-dot(d1, d1) * 18.0),
    exp(-dot(d2, d2) * 18.0),
    exp(-dot(d3, d3) * 18.0)
  );
  float s = w.x + w.y + w.z + w.w;
  return s > 1e-4 ? (w / s) : vec4(1.0, 0.0, 0.0, 0.0);
}

vec4 sampleInk(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(0.0);
  }
  return texture(uInkMap, uv);
}

float plateAlpha(vec4 s, int plateIdx) {
  if (s.a <= 0.002) return 0.0;
  vec4 w = plateWeights(s.rgb);
  float wt = (plateIdx == 0) ? w.x : ((plateIdx == 1) ? w.y : ((plateIdx == 2) ? w.z : w.w));
  return s.a * wt;
}

void main() {
  // Sheet-space coordinates in µm (origin top-left matching Canvas2D & XIV spec)
  vec2 sheetUvTopDown = vec2(vUv.x, 1.0 - vUv.y);
  vec2 um = sheetUvTopDown * uSheetUm;

  // True physical screen-pixel footprint in µm (handles 3D tilt, pan, zoom, and DPR)
  vec2 duX = dFdx(um);
  vec2 duY = dFdy(um);
  float pixelUm = max(max(length(duX), length(duY)), 4.0);

  // Clean proof / split curtain test (exact screen-space alignment with DOM split handle)
  float screenX = gl_FragCoord.x / max(uViewportPx.x, 1.0);
  bool isCleanSide = (uCleanProof > 0.5) || (uSplitMode > 0.5 && screenX < uSplitX);

  // -----------------------------------------------------------------------
  // Clean Digital Proof path (for instant comparison / split curtain)
  // -----------------------------------------------------------------------
  if (isCleanSide) {
    vec3 basePaper = mix(uPaperColor, uPaperHiColor, (1.0 - sheetUvTopDown.y) * 0.16);
    vec3 outCol = basePaper;
    if (uHasInk > 0.5) {
      vec4 raw = sampleInk(vUv);
      if (uIsDark > 0.5) {
        outCol = mix(basePaper, raw.rgb, raw.a);
      } else {
        outCol = mix(basePaper, basePaper * raw.rgb, raw.a);
      }
    }
    fragColor = vec4(outCol, 1.0);
    return;
  }

  // -----------------------------------------------------------------------
  // 1. PROCEDURAL PAPER (XIV §5 — 4 shared fields, zero raster assets)
  // -----------------------------------------------------------------------
  float formation = pressFormation(um, uSeed, uFormWaveUm, uMdStretch, pixelUm);
  float fibers = pressFibers(um, pixelUm, uSeed, uFiberLenUm, uFiberWidthUm);
  float specks = pressSpecks(
    um,
    uSpeckCellUm,
    uSpeckProb * clamp(uSpeckScale, 0.0, 3.0),
    uSeed,
    pixelUm,
    25.0,
    150.0
  );

  // Finite-difference tooth slope for micro-grain lighting & 3D raking normal
  float eps = max(pixelUm, uToothGrainUm * 0.75);
  float t0 = pressToothRaw(um, uSeed, uToothGrainUm, pixelUm);
  float tx = pressToothRaw(um + vec2(eps, 0.0), uSeed, uToothGrainUm, pixelUm);
  float ty = pressToothRaw(um + vec2(0.0, eps), uSeed, uToothGrainUm, pixelUm);

  // Composite tooth height includes formation + fibers (XIV §5.4)
  float tooth = clamp(t0 * 0.65 + formation * 0.25 + (fibers * 0.08 + 0.10), 0.0, 1.0);
  float slopeX = (t0 - tx);
  float slopeY = (t0 - ty);
  float toothLight = (slopeX * 0.7 + slopeY * 0.7) * uToothScale;

  // Soft top-left parchment veil gradient (matches XIV ParchmentBackground)
  float veilGrad = clamp(1.0 - length(sheetUvTopDown - vec2(0.14, 0.04)) * 0.72, 0.0, 1.0);
  vec3 stockBase = mix(uPaperColor, uPaperHiColor, veilGrad * 0.28);

  float formDelta = (formation - 0.47) * 2.0 * uFormTone * uFormScale;
  float fiberDelta = fibers * uFiberTone * uFiberScale;
  float toothDelta = toothLight * uToothShade * 2.2;

  vec3 paperRgb;
  if (uIsDark > 0.5) {
    // Dark stock: light fibers and subtle warm-gray tooth highlights
    paperRgb = stockBase + vec3(formDelta * 0.45 + max(fiberDelta, 0.0) * 0.85 + fiberDelta * 0.25 + toothDelta * 0.55);
  } else {
    paperRgb = stockBase * (1.0 + formDelta + fiberDelta + toothDelta);
  }

  // Shive specks
  if (specks > 0.001 && uSpeckScale > 0.001) {
    float sAlpha = clamp(specks * uSpeckOpacity * min(uSpeckScale, 2.2), 0.0, 0.65);
    paperRgb = mix(paperRgb, uSpeckColor, sAlpha);
  }

  // -----------------------------------------------------------------------
  // 2. INK & PRINT DEFECTS (XIV §6–§8 — 5 steps per pixel)
  // -----------------------------------------------------------------------
  vec3 finalRgb = paperRgb;
  float totalInkAlpha = 0.0;

  if (uHasInk > 0.5) {
    // Low-frequency per-sheet PressRun fields (XIV §8)
    vec2 centeredNorm = sheetUvTopDown - 0.5;
    float runGrad = dot(centeredNorm, uInkGradDir) * uInkGradAmp * 2.0;
    float ghostBand = sin((um.y / max(uGhostPeriodUm, 10000.0)) * 6.2831853 + uGhostPhase) * uGhostAmp;
    float patchDist = length(um - uPatchCenterUm);
    float sheetPatch = uPatchStrength * exp(-(patchDist * patchDist) / max(uPatchRadiusUm * uPatchRadiusUm, 1.0));
    float tiltOffsetUm = dot(centeredNorm, uTiltDir) * uTiltUm * 2.0;

    // Unified ink state I(p) (XIV §6.4)
    float inkState = uInkBias + runGrad + ghostBand + sheetPatch;
    if (uIncreaseContrast > 0.5) {
      inkState = max(inkState, 0.0);
    }

    // Ring radius in UV space: covers up to 2 source pixels (capped per XIV §6.2)
    float srcPixelUm = uSheetUm.x * uInkTexelSize.x;
    float reachUm = 2.0 * max(srcPixelUm, 45.0);
    vec2 ringStepUv = uInkTexelSize;

    // Precompute wood grain field for relief solids (XIV §6.3)
    float ca = cos(uWoodGrainAngle);
    float sa = sin(uWoodGrainAngle);
    vec2 gUm = vec2(ca * um.x - sa * um.y, sa * um.x + ca * um.y);
    float grainWarp = pressValueNoise(gUm / 950.0, uSeed + 400u) * 3.2;
    float woodGrainWave = 0.5 + 0.5 * sin((gUm.y / 420.0) * 6.2831853 + grainWarp);

    // Paper reception / tooth salting (XIV §6.2 step 4 & §4.4 dark stock)
    float saltAmt = (uIncreaseContrast > 0.5) ? 0.0 : clamp(uSaltScale, 0.0, 2.5);
    float saltThreshLow = 0.12 + max(-inkState, 0.0) * 0.22 + uSaltBias;
    float saltThreshHigh = 0.46 + max(-inkState, 0.0) * 0.24 + uSaltBias;
    float rawReception = smoothstep(saltThreshLow, saltThreshHigh, tooth + 0.26 + inkState * 0.14);
    float reception = mix(1.0, rawReception, clamp(saltAmt * 0.85, 0.0, 1.0));

    // Loop over 4 plates: k = 0 is Relief Key plate, k = 1..3 are Litho Color stones
    vec3 plates[4];
    plates[0] = uPlate0;
    plates[1] = uPlate1;
    plates[2] = uPlate2;
    plates[3] = uPlate3;

    vec2 regShifts[4];
    regShifts[0] = vec2(0.0);
    regShifts[1] = uReg1Um * uRegScale;
    regShifts[2] = uReg2Um * uRegScale;
    regShifts[3] = uReg3Um * uRegScale;

    // Composite plates in print order: color stones first (litho), then key black/relief last
    // (Matching 1909 RWS chromolitho / broadsheet overprinting)
    for (int stepIdx = 0; stepIdx < 4; stepIdx++) {
      int k = (stepIdx < 3) ? (stepIdx + 1) : 0;
      bool isRelief = (k == 0);

      // Step 2: Registration shift (in UV space; y flips between top-down µm and GL vUv)
      vec2 shiftUv = vec2(regShifts[k].x / uSheetUm.x, -regShifts[k].y / uSheetUm.y);
      vec2 pUv = vUv - shiftUv;

      vec4 centerSample = sampleInk(pUv);
      float a0 = plateAlpha(centerSample, k);

      // Fast skip if this plate has no coverage within the 2-pixel neighborhood
      // (Check 4 cardinal outer taps first before running full 16-tap morphology)
      float probeOuter =
        plateAlpha(sampleInk(pUv + vec2(2.0 * ringStepUv.x, 0.0)), k) +
        plateAlpha(sampleInk(pUv - vec2(2.0 * ringStepUv.x, 0.0)), k) +
        plateAlpha(sampleInk(pUv + vec2(0.0, 2.0 * ringStepUv.y)), k) +
        plateAlpha(sampleInk(pUv - vec2(0.0, 2.0 * ringStepUv.y)), k);
      if (a0 < 0.002 && probeOuter < 0.002) continue;

      // Step 3: Soft morphology — 2 rings × 8 taps
      float mn = a0;
      float mx = a0;
      float sumA = a0;
      for (int ring = 1; ring <= 2; ring++) {
        vec2 rUv = ringStepUv * float(ring);
        for (int t = 0; t < 8; t++) {
          float ang = float(t) * 0.7853981634;
          vec2 off = vec2(cos(ang), sin(ang)) * rUv;
          float a = plateAlpha(sampleInk(pUv + off), k);
          mn = min(mn, a);
          mx = max(mx, a);
          sumA += a;
        }
      }
      float meanA = sumA / 17.0;

      // Edge offset e(p) in µm (XIV §6.4 & §6.5)
      float processGain = isRelief ? 8.0 : 2.0;
      float ragged = (pressValueNoise(um / 46.0, uSeed + 50u + uint(k) * 7u) - 0.5) * 18.0;
      float wicking = isRelief ? (fibers * 7.5 * uWickingScale) : (fibers * 2.0 * uWickingScale);

      // Local events on 2 mm cells: rare positive blots (+50..150 µm) & negative nicks (-45..110 µm)
      float blotEvent = 0.0;
      float nickEvent = 0.0;
      if (uEventScale > 0.001 && uIncreaseContrast < 0.5) {
        float blotProb = (isRelief ? 0.045 : 0.025) * clamp(uEventScale, 0.0, 2.5);
        float nickProb = (isRelief ? 0.030 : 0.015) * clamp(uEventScale, 0.0, 2.5);
        blotEvent = pressSpecks(um, 2000.0, blotProb, uSeed + 300u + uint(k) * 19u, pixelUm, 50.0, 150.0) * 95.0 * uEventScale;
        nickEvent = pressSpecks(um, 2000.0, nickProb, uSeed + 600u + uint(k) * 23u, pixelUm, 45.0, 110.0) * 72.0 * uEventScale;
      }

      float e = processGain + 26.0 * inkState + tiltOffsetUm + wicking + ragged + blotEvent - nickEvent;
      if (uIncreaseContrast > 0.5) {
        e = max(e, 0.0);
      }

      // Soft morphology with hairline preservation (hairlines lighten instead of vanishing)
      float coverage;
      if (e >= 0.0) {
        coverage = mix(a0, mx, clamp(e / reachUm, 0.0, 1.0));
      } else {
        // Legibility guard: cap erosion on very thin strokes so hairlines survive
        float thinGuard = mix(0.55, 0.92, smoothstep(0.15, 0.65, meanA));
        float erodeAmt = clamp((-e) / reachUm, 0.0, thinGuard);
        coverage = mix(a0, mn, erodeAmt);
      }

      if (coverage < 0.002) continue;

      // Step 4: Film density ρ (XIV §6.2 step 4)
      float inkLoad = clamp(1.0 + 0.16 * inkState, 0.72, 1.15);
      float mottle = 1.0 - 0.10 * (formation - 0.47) * 2.0 * uFormScale;
      float solidMask = smoothstep(0.82, 0.98, meanA);
      // Soften salting slightly on delicate sub-pixel serif strokes while preserving full salting in broad strokes & solids
      float plateReception = mix(mix(1.0, reception, 0.58), reception, smoothstep(0.28, 0.75, meanA));
      float grainLoss = isRelief ? (0.09 * woodGrainWave * solidMask * uWoodGrainScale) : 0.0;
      // Relief letterpress squash rim / halo at inked stroke perimeter
      float squashRim = isRelief ? (0.28 * (mx - mn) * a0 * uHaloScale) : 0.0;

      float rhoFloor = (uIncreaseContrast > 0.5) ? max(uRhoMin, 0.88) : uRhoMin;
      float rho = clamp(inkLoad * plateReception * mottle * (1.0 - grainLoss) + squashRim, rhoFloor, 1.0);

      // Step 5: Stock-aware compositing (transparent multiply vs dark opaque pigment)
      float alpha = clamp(coverage * rho, 0.0, 1.0);
      vec3 pigment = plates[k];

      // Subtle squash-rim darkening on light stock (excess ink pooling at letterpress edges)
      if (isRelief && uIsDark < 0.5 && squashRim > 0.005) {
        pigment = pigment * (1.0 - clamp(squashRim * 0.45, 0.0, 0.25));
      }

      if (uIsDark > 0.5) {
        float opaqueAlpha = alpha * uHidingPower;
        finalRgb = mix(finalRgb, pigment, opaqueAlpha);
      } else {
        // Transparent ink multiplies over paper & previously printed litho stones
        vec3 overprinted = finalRgb * mix(vec3(1.0), pigment, 0.94);
        finalRgb = mix(finalRgb, overprinted, alpha);
      }
      totalInkAlpha = max(totalInkAlpha, alpha);
    }
  }

  // -----------------------------------------------------------------------
  // 3. SUBTLE 3D RAKING LIGHT FROM PROCEDURAL PAPER TOOTH NORMAL
  // -----------------------------------------------------------------------
  if (uFlat2D < 0.5) {
    vec3 N = normalize(vWorldNormal + vec3(slopeX * 2.6 * uToothScale, -slopeY * 2.6 * uToothScale, 0.0));
    vec3 L = normalize(uLightDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotl = dot(N, L);
    // Gentle gallery lighting so flat-on color stays true to the stock hex
    float diffuse = mix(0.92, 1.06, clamp(ndotl * 0.5 + 0.5, 0.0, 1.0));
    vec3 H = normalize(L + V);
    float specPower = mix(18.0, 46.0, totalInkAlpha); // ink has slightly tighter satin sheen than matte rag
    float specAmt = mix(0.014, 0.032, totalInkAlpha) * (uIsDark > 0.5 ? 1.4 : 1.0);
    float spec = pow(max(dot(N, H), 0.0), specPower) * specAmt;
    finalRgb = finalRgb * diffuse + vec3(spec);
  }

  fragColor = vec4(clamp(finalRgb, 0.0, 1.0), 1.0);
}
`;

export class PressEngine {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   loupeCanvas?: HTMLCanvasElement,
   *   onStats?: (stats: object) => void,
   * }} opts
   */
  constructor({ canvas, loupeCanvas = null, onStats = null }) {
    this.canvas = canvas;
    this.loupeCanvas = loupeCanvas;
    this.loupeCtx = loupeCanvas ? loupeCanvas.getContext("2d") : null;
    this.onStats = onStats;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#141413");

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 40);
    this.camera.position.set(0, 0, 2.72);

    // Group for smooth 3D tilt + pan
    this.sheetRig = new THREE.Group();
    this.scene.add(this.sheetRig);

    // Subtle press-bed shadow behind sheet
    const shadowGeo = new THREE.PlaneGeometry(1.04, 1.04);
    const shadowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        void main() {
          vec2 d = abs(vUv - 0.5) * 2.0;
          float edge = max(d.x, d.y);
          float a = (1.0 - smoothstep(0.82, 1.0, edge)) * 0.52;
          gl_FragColor = vec4(0.02, 0.02, 0.018, a);
        }
      `,
    });
    this.shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowMesh.position.set(0.014, -0.022, -0.025);
    this.sheetRig.add(this.shadowMesh);

    // 1x1 transparent dummy texture until specimen uploads
    const dummyData = new Uint8Array([0, 0, 0, 0]);
    this.emptyTex = new THREE.DataTexture(dummyData, 1, 1, THREE.RGBAFormat);
    this.emptyTex.needsUpdate = true;

    this.uniforms = this._createUniforms();
    this.sheetMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.uniforms,
      vertexShader: SHEET_VERT_GLSL,
      fragmentShader: SHEET_FRAG_GLSL,
    });
    this.sheetMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.sheetMat);
    this.sheetRig.add(this.sheetMesh);

    // Camera / interaction state
    this.state = {
      zoom: 1.0,
      targetZoom: 1.0,
      panX: 0,
      panY: 0,
      targetPanX: 0,
      targetPanY: 0,
      rotX: 0.04,
      rotY: -0.05,
      targetRotX: 0.04,
      targetRotY: -0.05,
      flat2D: false,
      loupeEnabled: false,
      loupeZoom: 6,
      pointerClientX: 0,
      pointerClientY: 0,
      pointerInside: false,
      sheetWidthMm: 88,
      sheetHeightMm: 124,
    };

    this.currentRun = null;
    this.inkTexture = null;
    this.dirty = true;
    this.rafId = 0;
    this.lastRenderMs = 0;
    this.frameCount = 0;
    this.statsTimer = 0;

    this.resize();
    this._startLoop();
  }

  _createUniforms() {
    return {
      uInkMap: { value: this.emptyTex },
      uSheetUm: { value: new THREE.Vector2(88000, 124000) },
      uInkTexelSize: { value: new THREE.Vector2(1 / 1400, 1 / 1920) },
      uSeed: { value: 1 },

      uPaperColor: { value: new THREE.Vector3(0.906, 0.871, 0.792) },
      uPaperHiColor: { value: new THREE.Vector3(0.957, 0.929, 0.878) },
      uSpeckColor: { value: new THREE.Vector3(0.349, 0.302, 0.247) },
      uIsDark: { value: 0 },
      uHidingPower: { value: 1 },
      uSaltBias: { value: 0 },
      uRhoMin: { value: 0.64 },

      uPlate0: { value: new THREE.Vector3(0.098, 0.098, 0.094) },
      uPlate1: { value: new THREE.Vector3(0.0, 0.404, 0.294) },
      uPlate2: { value: new THREE.Vector3(0.545, 0.239, 0.0) },
      uPlate3: { value: new THREE.Vector3(0.588, 0.408, 0.0) },

      uFormWaveUm: { value: 6000 },
      uFormTone: { value: 0.014 },
      uMdStretch: { value: 1.1 },
      uFiberLenUm: { value: 1500 },
      uFiberWidthUm: { value: 20 },
      uFiberTone: { value: 0.022 },
      uSpeckCellUm: { value: 6000 },
      uSpeckProb: { value: 0.216 },
      uSpeckOpacity: { value: 0.36 },
      uSpeckLight: { value: 0 },
      uToothGrainUm: { value: 44 },
      uToothShade: { value: 0.026 },

      uFormScale: { value: 1.0 },
      uFiberScale: { value: 1.0 },
      uSpeckScale: { value: 1.0 },
      uToothScale: { value: 1.0 },
      uInkBias: { value: 0.0 },
      uHaloScale: { value: 1.0 },
      uSaltScale: { value: 1.0 },
      uWoodGrainScale: { value: 1.0 },
      uWickingScale: { value: 1.0 },
      uEventScale: { value: 1.0 },
      uRegScale: { value: 1.0 },

      uInkGradDir: { value: new THREE.Vector2(1, 0) },
      uInkGradAmp: { value: 0.03 },
      uGhostPeriodUm: { value: 190000 },
      uGhostPhase: { value: 0 },
      uGhostAmp: { value: 0.025 },
      uTiltDir: { value: new THREE.Vector2(1, 0) },
      uTiltUm: { value: 1.5 },
      uReg1Um: { value: new THREE.Vector2(24, -18) },
      uReg2Um: { value: new THREE.Vector2(-30, 14) },
      uReg3Um: { value: new THREE.Vector2(18, 22) },
      uPatchCenterUm: { value: new THREE.Vector2(44000, 62000) },
      uPatchRadiusUm: { value: 15000 },
      uPatchStrength: { value: 0.0 },
      uWoodGrainAngle: { value: 0.05 },

      uIncreaseContrast: { value: 0.0 },
      uCleanProof: { value: 0.0 },
      uSplitMode: { value: 0.0 },
      uSplitX: { value: 0.5 },
      uViewportPx: { value: new THREE.Vector2(1000, 800) },
      uHasInk: { value: 1.0 },
      uLightDir: { value: new THREE.Vector3(-0.45, 0.55, 0.72).normalize() },
      uFlat2D: { value: 0.0 },
    };
  }

  /**
   * Apply lab parameters, stock preset, and deterministic per-sheet PressRun.
   */
  applyParams(params) {
    const stock = PAPER_STOCKS[params.stockId] || PAPER_STOCKS.bookRag;
    const dims = SPECIMEN_DIMENSIONS_MM[params.specimenId] || SPECIMEN_DIMENSIONS_MM.broadsheet;
    const sheetId = `sheet/${params.specimenId}/${stock.id}/${String(params.seedIndex).padStart(3, "0")}`;
    const run = buildPressRun(sheetId, stock.sheetKind);
    this.currentRun = run;

    this.state.sheetWidthMm = dims.widthMm;
    this.state.sheetHeightMm = dims.heightMm;

    // Fit physical aspect ratio onto world-space sheet plane (height = 1.24 units)
    const aspect = dims.widthMm / dims.heightMm;
    const worldH = 1.26;
    const worldW = worldH * aspect;
    this.sheetMesh.scale.set(worldW, worldH, 1);
    this.shadowMesh.scale.set(worldW * 1.05, worldH * 1.04, 1);

    const u = this.uniforms;
    u.uSheetUm.value.set(dims.widthMm * 1000, dims.heightMm * 1000);
    u.uSeed.value = run.seed >>> 0;

    u.uPaperColor.value.set(...hexToRgb01(stock.paperHex));
    u.uPaperHiColor.value.set(...hexToRgb01(stock.paperHighlightHex));
    u.uSpeckColor.value.set(...hexToRgb01(stock.speckHex));
    u.uIsDark.value = stock.isDark ? 1.0 : 0.0;
    u.uHidingPower.value = stock.hidingPower;
    u.uSaltBias.value = stock.saltBias;
    u.uRhoMin.value = stock.rhoMin;

    u.uPlate0.value.set(...hexToRgb01(stock.plates[0].hex));
    u.uPlate1.value.set(...hexToRgb01(stock.plates[1].hex));
    u.uPlate2.value.set(...hexToRgb01(stock.plates[2].hex));
    u.uPlate3.value.set(...hexToRgb01(stock.plates[3].hex));

    u.uFormWaveUm.value = stock.formationWavelengthUm;
    u.uFormTone.value = stock.formationTone;
    u.uMdStretch.value = stock.mdStretch;
    u.uFiberLenUm.value = stock.fiberLengthUm;
    u.uFiberWidthUm.value = stock.fiberWidthUm;
    u.uFiberTone.value = stock.fiberTone;
    u.uSpeckCellUm.value = stock.speckCellUm;
    u.uSpeckProb.value = stock.speckProb;
    u.uSpeckOpacity.value = stock.speckOpacity;
    u.uSpeckLight.value = stock.speckLight ? 1.0 : 0.0;
    u.uToothGrainUm.value = stock.toothGrainUm;
    u.uToothShade.value = stock.toothShade;

    u.uFormScale.value = params.formationScale;
    u.uFiberScale.value = params.fiberScale;
    u.uSpeckScale.value = params.speckScale;
    u.uToothScale.value = params.toothScale;
    u.uInkBias.value = params.inkBias;
    u.uHaloScale.value = params.haloScale;
    u.uSaltScale.value = params.saltScale;
    u.uWoodGrainScale.value = params.woodGrainScale;
    u.uWickingScale.value = params.wickingScale;
    u.uEventScale.value = params.eventScale;
    u.uRegScale.value = params.registrationScale;

    u.uInkGradDir.value.set(run.inkGradDir[0], run.inkGradDir[1]);
    u.uInkGradAmp.value = run.inkGradAmp;
    u.uGhostPeriodUm.value = run.ghostPeriodUm;
    u.uGhostPhase.value = run.ghostPhase;
    u.uGhostAmp.value = run.ghostAmp;
    u.uTiltDir.value.set(run.tiltDir[0], run.tiltDir[1]);
    u.uTiltUm.value = run.tiltUm;
    u.uReg1Um.value.set(run.registrationsUm[1][0], run.registrationsUm[1][1]);
    u.uReg2Um.value.set(run.registrationsUm[2][0], run.registrationsUm[2][1]);
    u.uReg3Um.value.set(run.registrationsUm[3][0], run.registrationsUm[3][1]);
    u.uPatchCenterUm.value.set(
      run.patchCenterNorm[0] * dims.widthMm * 1000,
      run.patchCenterNorm[1] * dims.heightMm * 1000
    );
    u.uPatchRadiusUm.value = run.patchRadiusUm;
    u.uPatchStrength.value = run.patchStrength;
    u.uWoodGrainAngle.value = run.woodGrainAngle;

    u.uIncreaseContrast.value = params.increaseContrast ? 1.0 : 0.0;
    u.uCleanProof.value = params.cleanProof ? 1.0 : 0.0;
    u.uSplitMode.value = params.splitMode ? 1.0 : 0.0;
    u.uSplitX.value = params.splitX;
    u.uHasInk.value = params.specimenId === "paperOnly" ? 0.0 : 1.0;

    const elev = params.lightElevation ?? 0.62;
    u.uLightDir.value.set(-0.48, 0.56, Math.max(0.2, elev)).normalize();

    this.state.flat2D = Boolean(params.flat2D);
    u.uFlat2D.value = this.state.flat2D ? 1.0 : 0.0;
    if (this.state.flat2D) {
      this.state.targetRotX = 0;
      this.state.targetRotY = 0;
    }

    this.state.loupeEnabled = Boolean(params.loupeEnabled);
    this.state.loupeZoom = params.loupeZoom || 6;

    this.dirty = true;
    return run;
  }

  /**
   * Upload a rendered high-DPI specimen Canvas2D as the ink layer texture.
   * @param {HTMLCanvasElement | null} sourceCanvas
   */
  setInkCanvas(sourceCanvas) {
    if (!sourceCanvas) {
      this.uniforms.uInkMap.value = this.emptyTex;
      this.uniforms.uHasInk.value = 0.0;
      this.dirty = true;
      return;
    }
    if (this.inkTexture) {
      this.inkTexture.dispose();
    }
    const tex = new THREE.CanvasTexture(sourceCanvas);
    tex.colorSpace = THREE.NoColorSpace; // Keep sRGB channels 1:1 with plate uniforms
    tex.premultiplyAlpha = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;

    this.inkTexture = tex;
    this.uniforms.uInkMap.value = tex;
    this.uniforms.uInkTexelSize.value.set(1 / sourceCanvas.width, 1 / sourceCanvas.height);
    this.dirty = true;
  }

  setZoom(nextZoom) {
    this.state.targetZoom = Math.max(0.75, Math.min(12.0, nextZoom));
    this.dirty = true;
  }

  panBy(dxCss, dyCss) {
    const rect = this.canvas.getBoundingClientRect();
    const scale = 1.65 / (Math.max(rect.height, 200) * this.state.zoom);
    this.state.targetPanX = Math.max(-0.85, Math.min(0.85, this.state.targetPanX + dxCss * scale));
    this.state.targetPanY = Math.max(-0.95, Math.min(0.95, this.state.targetPanY - dyCss * scale));
    this.dirty = true;
  }

  tiltBy(dxCss, dyCss) {
    if (this.state.flat2D) return;
    this.state.targetRotY = Math.max(-0.44, Math.min(0.44, this.state.targetRotY + dxCss * 0.005));
    this.state.targetRotX = Math.max(-0.40, Math.min(0.40, this.state.targetRotX + dyCss * 0.005));
    this.dirty = true;
  }

  resetView() {
    this.state.targetZoom = 1.0;
    this.state.targetPanX = 0;
    this.state.targetPanY = 0;
    this.state.targetRotX = this.state.flat2D ? 0 : 0.04;
    this.state.targetRotY = this.state.flat2D ? 0 : -0.05;
    this.dirty = true;
  }

  setPointer(clientX, clientY, inside) {
    this.state.pointerClientX = clientX;
    this.state.pointerClientY = clientY;
    this.state.pointerInside = inside;
    if (this.state.loupeEnabled) {
      this.dirty = true;
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.uniforms.uViewportPx.value.set(this.canvas.width, this.canvas.height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Compute estimated current physical pixel footprint (µm per device pixel). */
  getCurrentPixelUm() {
    const h = Math.max(1, this.canvas.height);
    // Perspective frustum height at z = 0: 2 * tan(fov/2) * cameraZ
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const visibleWorldH = 2 * Math.tan(fovRad / 2) * this.camera.position.z;
    const sheetWorldH = this.sheetMesh.scale.y || 1.26;
    const sheetScreenPxH = (sheetWorldH / visibleWorldH) * h;
    return (this.state.sheetHeightMm * 1000) / Math.max(sheetScreenPxH, 1);
  }

  _updateLoupe() {
    if (!this.loupeCanvas || !this.loupeCtx || !this.state.loupeEnabled || !this.state.pointerInside) {
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const nx = (this.state.pointerClientX - rect.left) / Math.max(rect.width, 1);
    const ny = (this.state.pointerClientY - rect.top) / Math.max(rect.height, 1);
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

    const srcW = this.canvas.width;
    const srcH = this.canvas.height;
    const dstW = this.loupeCanvas.width;
    const dstH = this.loupeCanvas.height;
    const zoom = this.state.loupeZoom;

    const cropW = Math.max(4, Math.round(dstW / zoom));
    const cropH = Math.max(4, Math.round(dstH / zoom));
    const cx = Math.round(nx * srcW);
    const cy = Math.round(ny * srcH);
    const sx = Math.max(0, Math.min(srcW - cropW, cx - Math.floor(cropW / 2)));
    const sy = Math.max(0, Math.min(srcH - cropH, cy - Math.floor(cropH / 2)));

    const ctx = this.loupeCtx;
    ctx.save();
    ctx.clearRect(0, 0, dstW, dstH);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, sx, sy, cropW, cropH, 0, 0, dstW, dstH);

    // Subtle physical scale bar (500 µm or 1 mm) + center crosshair
    const pixelUm = this.getCurrentPixelUm();
    const targetUm = pixelUm * cropW > 2200 ? 1000 : 500;
    const barPx = (targetUm / Math.max(pixelUm, 1)) * zoom;
    const clampedBar = Math.max(18, Math.min(dstW * 0.55, barPx));

    // Crosshair
    ctx.strokeStyle = "rgba(184, 76, 0, 0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(dstW / 2 - 10, dstH / 2);
    ctx.lineTo(dstW / 2 + 10, dstH / 2);
    ctx.moveTo(dstW / 2, dstH / 2 - 10);
    ctx.lineTo(dstW / 2, dstH / 2 + 10);
    ctx.stroke();

    // Scale pill at bottom of loupe
    const pillW = Math.max(clampedBar + 16, 76);
    const pillH = 24;
    const px = (dstW - pillW) / 2;
    const py = dstH - 34;
    ctx.fillStyle = "rgba(20, 20, 19, 0.80)";
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 6);
    ctx.fill();

    ctx.strokeStyle = "#EDE5D4";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo((dstW - clampedBar) / 2, py + 7);
    ctx.lineTo((dstW + clampedBar) / 2, py + 7);
    ctx.stroke();

    ctx.fillStyle = "#EDE5D4";
    ctx.font = "500 10px 'JetBrains Mono', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const label = targetUm >= 1000 ? `${(targetUm / 1000).toFixed(0)} mm · ${zoom}×` : `${targetUm} µm · ${zoom}×`;
    ctx.fillText(label, dstW / 2, py + pillH - 3);
    ctx.restore();
  }

  _startLoop() {
    const tick = (now) => {
      this.rafId = requestAnimationFrame(tick);

      const s = this.state;
      const ease = 0.16;
      const dz = s.targetZoom - s.zoom;
      const dpx = s.targetPanX - s.panX;
      const dpy = s.targetPanY - s.panY;
      const drx = s.targetRotX - s.rotX;
      const dry = s.targetRotY - s.rotY;

      const moving =
        Math.abs(dz) > 0.0005 ||
        Math.abs(dpx) > 0.0003 ||
        Math.abs(dpy) > 0.0003 ||
        Math.abs(drx) > 0.0003 ||
        Math.abs(dry) > 0.0003;

      if (moving) {
        s.zoom += dz * ease;
        s.panX += dpx * ease;
        s.panY += dpy * ease;
        s.rotX += drx * ease;
        s.rotY += dry * ease;
        this.dirty = true;
      }

      if (!this.dirty) return;
      this.dirty = false;

      // Apply camera & sheet transform
      this.camera.position.z = 2.72 / Math.max(s.zoom, 0.5);
      this.sheetRig.position.set(s.panX, s.panY + 0.03, 0);
      this.sheetRig.rotation.set(s.rotX, s.rotY, 0);
      this.shadowMesh.visible = !s.flat2D;

      const t0 = performance.now();
      this.renderer.render(this.scene, this.camera);
      this._updateLoupe();
      const dt = performance.now() - t0;
      this.lastRenderMs = this.lastRenderMs ? this.lastRenderMs * 0.8 + dt * 0.2 : dt;
      this.frameCount++;

      if (this.onStats && now - this.statsTimer > 120) {
        this.statsTimer = now;
        this.onStats({
          renderMs: this.lastRenderMs,
          zoom: s.zoom,
          pixelUm: this.getCurrentPixelUm(),
          frames: this.frameCount,
          run: this.currentRun,
        });
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /** Force an immediate synchronous render (helpful for tests & screenshots). */
  renderNow() {
    const s = this.state;
    s.zoom = s.targetZoom;
    s.panX = s.targetPanX;
    s.panY = s.targetPanY;
    s.rotX = s.targetRotX;
    s.rotY = s.targetRotY;
    this.camera.position.z = 2.72 / Math.max(s.zoom, 0.5);
    this.sheetRig.position.set(s.panX, s.panY + 0.03, 0);
    this.sheetRig.rotation.set(s.rotX, s.rotY, 0);
    this.shadowMesh.visible = !s.flat2D;
    this.renderer.render(this.scene, this.camera);
    this._updateLoupe();
    this.dirty = false;
  }

  dispose() {
    cancelAnimationFrame(this.rafId);
    if (this.inkTexture) this.inkTexture.dispose();
    this.emptyTex.dispose();
    this.sheetMat.dispose();
    this.sheetMesh.geometry.dispose();
    this.shadowMesh.material.dispose();
    this.shadowMesh.geometry.dispose();
    this.renderer.dispose();
  }
}

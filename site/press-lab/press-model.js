/* ==========================================================================
   press-model.js — Pure Deterministic XIV Press Model (zero DOM/WebGL deps)
   Faithful JS port of OilCheckKit/Press (spec 2026-09-30-print-irregularity):
     • PressSeed: FNV-1a 64 over UTF-8 + SplitMix64 + PCG2D integer hash
     • PrintScale: physical units (mm / µm) ↔ CSS px / device px
     • PAPER_STOCKS: bookRag, playingCard, blackCard physical presets
     • PressRun: per-sheet inking gradient, roller ghosting, impression tilt,
       per-plate litho registration, rare sheet light/heavy patches
     • SortGenerator: per-glyph impression opacity, low sorts, baseline jitter,
       micro-twist, and rare glyph nicks
     • WCAG contrast verification for worst-case film density floor ρ_min
   ========================================================================== */

const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const SM_GAMMA = 0x9e3779b97f4a7c15n;
const SM_MUL1 = 0xbf58476d1ce4e5b9n;
const SM_MUL2 = 0x94d049bb133111ebn;

/**
 * FNV-1a 64-bit hash over UTF-8 bytes (matches XIV §4.1 PressSeed).
 * @param {string} str
 * @returns {bigint}
 */
export function fnv1a64(str) {
  const bytes = new TextEncoder().encode(String(str));
  let h = FNV_OFFSET;
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * FNV_PRIME) & MASK64;
  }
  return h;
}

/**
 * SplitMix64 finalizer (matches ProbeTextRenderers.swift ProbeSortRandom.mix).
 * @param {bigint} x
 * @returns {bigint}
 */
export function splitMix64Mix(x) {
  let z = x & MASK64;
  z = ((z ^ (z >> 30n)) * SM_MUL1) & MASK64;
  z = ((z ^ (z >> 27n)) * SM_MUL2) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

/**
 * Convert 64-bit unsigned integer to uniform float in [0, 1).
 * @param {bigint} z
 * @returns {number}
 */
function u64ToUnit(z) {
  // Top 53 bits for IEEE-754 double precision, matching `Double(z >> 11) * 0x1.0p-53`
  return Number(z >> 11n) / 9007199254740992;
}

/**
 * Deterministic SplitMix64 stream seeded from a string or BigInt.
 */
export class PressRng {
  constructor(seed) {
    this.state = typeof seed === "bigint" ? seed & MASK64 : fnv1a64(seed);
  }

  nextU64() {
    this.state = (this.state + SM_GAMMA) & MASK64;
    return splitMix64Mix(this.state);
  }

  unit() {
    return u64ToUnit(this.nextU64());
  }

  range(min, max) {
    return min + (max - min) * this.unit();
  }

  /** Approximate zero-mean unit-variance Gaussian via Irwin-Hall (sum of 4 uniforms). */
  gauss() {
    return (this.unit() + this.unit() + this.unit() + this.unit() - 2.0) * 1.7320508075688772;
  }
}

/**
 * 24-bit GPU seed derived deterministically from a sheet identifier string.
 * Fits losslessly in both GLSL uint and float32 uniforms.
 * @param {string} id
 * @returns {number}
 */
export function sheetSeed24(id) {
  const h = splitMix64Mix(fnv1a64(id));
  return Number(h & 0xffffffn) || 1;
}

/**
 * PCG2D integer hash (Jarzynski & Olano 2020) — bit-exact match to PressFields.h.
 * Test vector: pressHash2(1, 2) === [0x02bb3f0c, 0x0cc273a5].
 * @param {number} x
 * @param {number} y
 * @returns {[number, number]}
 */
export function pressHash2(x, y) {
  let vx = (Math.imul(x >>> 0, 1664525) + 1013904223) >>> 0;
  let vy = (Math.imul(y >>> 0, 1664525) + 1013904223) >>> 0;
  vx = (vx + Math.imul(vy, 1664525)) >>> 0;
  vy = (vy + Math.imul(vx, 1664525)) >>> 0;
  vx = (vx ^ (vx >>> 16)) >>> 0;
  vy = (vy ^ (vy >>> 16)) >>> 0;
  vx = (vx + Math.imul(vy, 1664525)) >>> 0;
  vy = (vy + Math.imul(vx, 1664525)) >>> 0;
  vx = (vx ^ (vx >>> 16)) >>> 0;
  vy = (vy ^ (vy >>> 16)) >>> 0;
  return [vx, vy];
}

/**
 * Physical paper stocks from XIV §5 (plus palette roles from PressScale & resufolio).
 */
export const PAPER_STOCKS = {
  bookRag: {
    id: "bookRag",
    name: "Book Rag",
    subtitle: "Uncoated cotton/esparto book paper (pages)",
    sheetKind: "page",
    isDark: false,
    paperHex: "#E7DECA",
    paperHighlightHex: "#F4EDE0",
    speckHex: "#594D3F",
    plates: [
      { id: "key", name: "Lampblack Key (Relief)", hex: "#191918", process: "relief" },
      { id: "good", name: "Verdigris (Litho)", hex: "#00674B", process: "litho" },
      { id: "poor", name: "Vermillion (Litho)", hex: "#8B3D00", process: "litho" },
      { id: "gold", name: "Ochre Gold (Litho)", hex: "#966800", process: "litho" },
    ],
    // XIV §5 Book Rag physical parameters
    formationWavelengthUm: 6000,
    formationTone: 0.014,
    mdStretch: 1.1,
    fiberLengthUm: 1500,
    fiberWidthUm: 20,
    fiberTone: 0.022,
    speckCellUm: 6000,
    speckProb: 0.216, // ~0.6 / cm² (6mm cell = 0.36 cm² → 0.6 * 0.36 = 0.216)
    speckOpacity: 0.36,
    speckLight: false,
    roughnessUm: 2.5,
    toothGrainUm: 44,
    toothShade: 0.026,
    rhoMin: 0.78,
    hidingPower: 1.0,
    saltBias: 0.0,
  },

  playingCard: {
    id: "playingCard",
    name: "Playing Card",
    subtitle: "1910 RWS calendered card stock (70 × 120 mm)",
    sheetKind: "card",
    isDark: false,
    paperHex: "#F3ECDC",
    paperHighlightHex: "#FAF6EB",
    speckHex: "#6A5D4D",
    plates: [
      { id: "key", name: "Stone Black Key (Relief)", hex: "#1B1815", process: "relief" },
      { id: "good", name: "Okabe-Ito Green (Litho)", hex: "#00674B", process: "litho" },
      { id: "poor", name: "Okabe-Ito Vermillion (Litho)", hex: "#B84C00", process: "litho" },
      { id: "gold", name: "Card Gold (Litho)", hex: "#B58319", process: "litho" },
    ],
    // XIV §5 Playing Card physical parameters
    formationWavelengthUm: 4000,
    formationTone: 0.008,
    mdStretch: 1.6,
    fiberLengthUm: 1200,
    fiberWidthUm: 18,
    fiberTone: 0.012,
    speckCellUm: 6000,
    speckProb: 0.072, // ~0.2 / cm²
    speckOpacity: 0.26,
    speckLight: false,
    roughnessUm: 0.8,
    toothGrainUm: 36,
    toothShade: 0.013,
    rhoMin: 0.76,
    hidingPower: 1.0,
    saltBias: -0.05,
  },

  blackCard: {
    id: "blackCard",
    name: "Black Card",
    subtitle: "Dark charcoal cotton stock with opaque light pigment",
    sheetKind: "card",
    isDark: true,
    paperHex: "#1A1A19",
    paperHighlightHex: "#262523",
    speckHex: "#6E685C",
    plates: [
      { id: "key", name: "Opaque Cream Ink (Relief)", hex: "#EDE5D4", process: "relief" },
      { id: "good", name: "Okabe-Ito Mint (Litho)", hex: "#2EB890", process: "litho" },
      { id: "poor", name: "Okabe-Ito Vermillion (Litho)", hex: "#E87A2E", process: "litho" },
      { id: "gold", name: "Warm Gold (Litho)", hex: "#E6A92E", process: "litho" },
    ],
    // XIV §5 Black Card physical parameters
    formationWavelengthUm: 4000,
    formationTone: 0.012,
    mdStretch: 1.6,
    fiberLengthUm: 1200,
    fiberWidthUm: 18,
    fiberTone: 0.032,
    speckCellUm: 6000,
    speckProb: 0.108, // ~0.3 / cm²
    speckOpacity: 0.28,
    speckLight: true,
    roughnessUm: 0.8,
    toothGrainUm: 38,
    toothShade: 0.020,
    rhoMin: 0.78,
    hidingPower: 0.92, // XIV §4.4: opaque light ink has slightly lower hiding power
    saltBias: 0.04, // XIV §4.4: dark stock exhibits subtle extra salting without eating thin serifs
  },
};

/**
 * Default Lab tuning parameters (multipliers / overrides layered over stock presets).
 */
export const DEFAULT_LAB_PARAMS = {
  stockId: "bookRag",
  specimenId: "broadsheet",
  seedIndex: 1,
  // Paper field controls (1.0 = physical spec nominal)
  formationScale: 1.0,
  fiberScale: 1.0,
  speckScale: 1.0,
  toothScale: 1.0,
  // Ink & print defect controls
  inkBias: 0.0, // [-1, +1]: negative = starved/light, positive = heavy/dark
  haloScale: 1.0, // Relief squash rim multiplier
  saltScale: 1.0, // Tooth reception / salting multiplier
  woodGrainScale: 1.0, // Wood grain inside relief solids
  wickingScale: 1.0, // Fiber wicking along paper fibers
  eventScale: 1.0, // Blots & nicks amplitude/rate
  registrationScale: 1.0, // Multiplier on per-sheet color plate registration
  sortScale: 1.0, // Per-glyph type sort variation (0 = off, 1 = physical nominal)
  // Accessibility / comparison
  increaseContrast: false, // XIV §9 clean proof floor
  cleanProof: false, // Hold-to-compare clean digital render
  splitMode: false, // Interactive wipe curtain
  splitX: 0.5, // [0, 1] curtain position
  loupeEnabled: false,
  loupeZoom: 6, // 4, 6, 8, 12
  flat2D: false,
  lightElevation: 0.62,
};

/**
 * Physical dimensions (in mm) for each specimen sheet.
 */
export const SPECIMEN_DIMENSIONS_MM = {
  broadsheet: { widthMm: 88, heightMm: 124 },
  typeLadder: { widthMm: 92, heightMm: 124 },
  calibration: { widthMm: 92, heightMm: 124 },
  woodcut: { widthMm: 92, heightMm: 124 },
  paperOnly: { widthMm: 92, heightMm: 124 },
};

/**
 * Generate a deterministic per-sheet PressRun (XIV §8).
 * @param {string} sheetId
 * @param {"page"|"card"} sheetKind
 */
export function buildPressRun(sheetId, sheetKind = "page") {
  const rng = new PressRng(`press-run/${sheetId}`);
  const seed = sheetSeed24(sheetId);

  // Inking gradient: slow drift across sheet, ±4% ink state
  const gradAngle = rng.range(0, Math.PI * 2);
  const gradAmp = rng.range(0.015, 0.045);

  // Roller ghosting: faint bands every 150–250 mm along travel direction
  const ghostPeriodUm = rng.range(150000, 250000);
  const ghostPhase = rng.range(0, Math.PI * 2);
  const ghostAmp = rng.range(0.015, 0.038);

  // Impression tilt: linear edge spread gradient side to side, ±2 µm
  const tiltAngle = rng.range(0, Math.PI * 2);
  const tiltUm = rng.range(0.6, 2.2);

  // Color plate registrations (key plate 0 is always locked at (0, 0))
  // Pages: 0–40 µm (tight broadsheet), Cards: 50–250 µm (1910 RWS chromolitho)
  const regMin = sheetKind === "card" ? 55 : 8;
  const regMax = sheetKind === "card" ? 235 : 42;
  const registrationsUm = [[0, 0]];
  for (let p = 1; p < 4; p++) {
    const mag = rng.range(regMin, regMax);
    const ang = rng.range(0, Math.PI * 2);
    registrationsUm.push([Math.cos(ang) * mag, Math.sin(ang) * mag]);
  }

  // Rare sheet event: ~8% of sheets get one soft light/heavy patch (20–40 mm wide)
  const hasPatch = rng.unit() < 0.08;
  const patchCenterNorm = [rng.range(0.2, 0.8), rng.range(0.2, 0.8)];
  const patchRadiusUm = rng.range(10000, 20000); // diameter 20–40 mm
  const patchStrength = hasPatch ? (rng.unit() < 0.5 ? -1 : 1) * rng.range(0.10, 0.22) : 0.0;

  // Per-block wood grain angle (nearly vertical or horizontal woodblock cut)
  const woodGrainAngle = rng.range(-0.14, 0.14);

  return {
    sheetId,
    sheetKind,
    seed,
    inkGradDir: [Math.cos(gradAngle), Math.sin(gradAngle)],
    inkGradAmp: gradAmp,
    ghostPeriodUm,
    ghostPhase,
    ghostAmp,
    tiltDir: [Math.cos(tiltAngle), Math.sin(tiltAngle)],
    tiltUm,
    registrationsUm,
    hasPatch,
    patchCenterNorm,
    patchRadiusUm,
    patchStrength,
    woodGrainAngle,
  };
}

/**
 * Deterministic per-glyph sort parameters (XIV §7 SortGenerator / ProbeSortRandom).
 * Impression NEVER exceeds 1.0 (worn/low sorts only print lighter).
 * @param {bigint|string} textSeed
 * @param {number} ordinal
 * @param {{ sortScale?: number, increaseContrast?: boolean }} [opts]
 */
export function sortForGlyph(textSeed, ordinal, opts = {}) {
  const scale = opts.sortScale ?? 1.0;
  const clean = Boolean(opts.increaseContrast);
  if (scale <= 0.001) {
    return { opacity: 1.0, baselineUm: 0, twistDeg: 0, isLowSort: false, nick: null };
  }

  const seed64 = typeof textSeed === "bigint" ? textSeed : fnv1a64(textSeed);
  const ord = BigInt(ordinal >>> 0);
  const base = splitMix64Mix((seed64 ^ (ord * SM_GAMMA)) + SM_GAMMA);

  const lane = (k) =>
    u64ToUnit(splitMix64Mix(base + BigInt(k + 1) * SM_GAMMA));

  // Gaussian-like zero-mean distribution (σ ≈ 1.0)
  const g1 = (lane(0) + lane(1) + lane(2) - 1.5) * 2.0; // σ ≈ 1.0
  const g2 = (lane(3) + lane(4) + lane(5) - 1.5) * 2.0;

  // Impression opacity: most sorts 0–3% lighter; ~3% are low sorts 10–20% lighter
  const isLowSort = !clean && lane(6) < 0.03;
  let opacityLoss = 0;
  if (!clean) {
    opacityLoss = isLowSort
      ? (0.10 + lane(7) * 0.10) * Math.min(scale, 1.5)
      : lane(7) * 0.03 * scale;
  }
  const opacity = Math.max(0.72, Math.min(1.0, 1.0 - opacityLoss));

  // Baseline jitter: σ ≈ 10 µm; Twist: σ ≈ 0.15°
  const baselineUm = g1 * 10.0 * scale;
  const twistDeg = g2 * 0.15 * scale;

  // Nick: ~1.5% of sorts get an irregular inverse-clipped chip (60–120 µm)
  let nick = null;
  if (!clean && lane(8) < 0.015 * Math.min(scale, 2.0)) {
    nick = {
      u: 0.15 + lane(9) * 0.70,
      v: 0.15 + lane(10) * 0.70,
      wUm: 60 + lane(11) * 60,
      hUm: 45 + lane(12) * 50,
      angle: lane(13) * Math.PI,
    };
  }

  return { opacity, baselineUm, twistDeg, isLowSort, nick };
}

/**
 * Hex string ("#RRGGBB") to normalized linear-ish sRGB [0..1] triple.
 */
export function hexToRgb01(hex) {
  const clean = hex.replace(/^#/, "");
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** WCAG 2.1 relative luminance for an sRGB [0..1] triple. */
export function relativeLuminance([r, g, b]) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.1 contrast ratio between two sRGB [0..1] triples. */
export function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Compute worst-case key-ink contrast ratio on a given stock (XIV §11 contrast floor).
 * Simulates ρ_min × lowest sort (0.80) against brightest paper tone (+formation +fiber).
 * @param {string} stockId
 * @param {{ increaseContrast?: boolean }} [opts]
 */
export function worstCaseKeyContrast(stockId, opts = {}) {
  const stock = PAPER_STOCKS[stockId] || PAPER_STOCKS.bookRag;
  const paper = hexToRgb01(stock.paperHex);
  const key = hexToRgb01(stock.plates[0].hex);

  // Worst-case paper tone shift (brighter on light stock, lighter on dark stock)
  const toneShift = stock.formationTone + stock.fiberTone;
  const worstPaper = paper.map((c) => Math.min(1, c * (1 + toneShift)));

  const lowSort = opts.increaseContrast ? 1.0 : 0.80;
  const effAlpha = Math.max(stock.rhoMin, opts.increaseContrast ? 0.88 : stock.rhoMin) * lowSort;

  const printedInk = stock.isDark
    ? worstPaper.map((p, i) => p * (1 - effAlpha * stock.hidingPower) + key[i] * effAlpha * stock.hidingPower)
    : worstPaper.map((p, i) => p * (1 - effAlpha) + p * key[i] * effAlpha);

  return contrastRatio(printedInk, worstPaper);
}

/**
 * Deterministic 2D value noise matching GLSL `pressValueNoise` bit-for-bit via PCG2D.
 * @param {number} px
 * @param {number} py
 * @param {number} salt
 * @returns {number}
 */
export function pressValueNoise2D(px, py, salt) {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const sx = Math.imul(salt >>> 0, 747796405) >>> 0;
  const sy = Math.imul(salt >>> 0, 2891336453) >>> 0;
  const rnd = (cx, cy) => {
    const [hx] = pressHash2(((cx | 0) + sx) >>> 0, ((cy | 0) + sy) >>> 0);
    return hx / 4294967296;
  };
  const a = rnd(ix, iy);
  const b = rnd(ix + 1, iy);
  const d = rnd(ix, iy + 1);
  const e = rnd(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (d + (e - d) * ux) * uy;
}

/**
 * Shared continuous ink-state field I(p) in [-1, +1] matching DEFECT_FRAG in xiv-surface.js:
 *   • I < -0.26 → starved / too-little-ink section (lighter, more paper tooth salting)
 *   • I > +0.26 → heavy / too-much-ink section (darker, slightly swollen spread, zero salting)
 * @param {number} docX
 * @param {number} docY
 * @param {number} seed
 * @returns {number}
 */
export function evalInkState(docX, docY, seed) {
  const s = seed >>> 0;
  // Broad platen/roller patches (~6.5 cm) + medium pressure drift (~3 cm) so ink density
  // swells and fades smoothly across whole sections of text rather than jumping per word
  const broad = pressValueNoise2D(docX / 245.0, docY / 245.0, (s + 733) >>> 0);
  const med = pressValueNoise2D(docX / 112.0, docY / 112.0, (s + 757) >>> 0);
  const raw = (broad - 0.5) * 1.52 + (med - 0.5) * 1.02;
  return Math.max(-1, Math.min(1, raw));
}

/* ==========================================================================
   press-lab.js — Interactive UI Controller for the XIV Three.js Press Lab
   Connects controls, pointer tilt/pan/zoom, split-curtain wipe, nearest-neighbor
   optical loupe, keyboard shortcuts, and telemetry to PressEngine & Specimens.
   ========================================================================== */

import {
  DEFAULT_LAB_PARAMS,
  PAPER_STOCKS,
  worstCaseKeyContrast,
} from "./press-model.js";
import { PressEngine } from "./press-engine.js";
import { renderSpecimenCanvas } from "./specimens.js";

const params = { ...DEFAULT_LAB_PARAMS };

const stageEl = document.getElementById("lab-stage");
const canvasEl = document.getElementById("press-canvas");
const loupeRingEl = document.getElementById("loupe-ring");
const loupeCanvasEl = document.getElementById("loupe-canvas");
const splitOverlayEl = document.getElementById("split-overlay");
const splitHandleEl = document.getElementById("split-handle");

const hudStockEl = document.getElementById("hud-stock");
const hudSeedEl = document.getElementById("hud-seed");
const hudZoomEl = document.getElementById("hud-zoom");
const hudUmEl = document.getElementById("hud-um");
const hudMsEl = document.getElementById("hud-ms");
const hudProofPillEl = document.getElementById("hud-proof-pill");

const telSeedEl = document.getElementById("tel-seed");
const telRegEl = document.getElementById("tel-reg");
const telGhostEl = document.getElementById("tel-ghost");
const telSortsEl = document.getElementById("tel-sorts");
const telContrastEl = document.getElementById("tel-contrast");

let lastSortStats = { glyphs: 0, lowSorts: 0, nicks: 0 };
let specimenVersion = 0;

const engine = new PressEngine({
  canvas: canvasEl,
  loupeCanvas: loupeCanvasEl,
  onStats(stats) {
    hudZoomEl.textContent = `${stats.zoom.toFixed(1)}×`;
    hudUmEl.textContent = `${Math.round(stats.pixelUm)} µm/px`;
    hudMsEl.textContent = `${stats.renderMs.toFixed(1)} ms`;
  },
});

function updateTelemetry(run) {
  const stock = PAPER_STOCKS[params.stockId] || PAPER_STOCKS.bookRag;
  hudStockEl.textContent = stock.name;
  hudSeedEl.textContent = `Pull #${String(params.seedIndex).padStart(3, "0")}`;
  hudProofPillEl.hidden = !params.cleanProof;

  if (run) {
    telSeedEl.textContent = `0x${run.seed.toString(16).padStart(6, "0")}`;
    const fmtReg = (v) =>
      `${Math.round(Math.hypot(v[0], v[1]) * params.registrationScale)} µm`;
    telRegEl.textContent = `${fmtReg(run.registrationsUm[1])} / ${fmtReg(run.registrationsUm[2])} / ${fmtReg(run.registrationsUm[3])}`;
    telGhostEl.textContent = `${Math.round(run.ghostPeriodUm / 1000)} mm`;
  }

  telSortsEl.textContent =
    lastSortStats.glyphs > 0
      ? `${lastSortStats.glyphs} (${lastSortStats.lowSorts} low, ${lastSortStats.nicks} nick)`
      : "—";

  const ratio = worstCaseKeyContrast(params.stockId, {
    increaseContrast: params.increaseContrast,
  });
  telContrastEl.innerHTML = `<span class="pass-badge">${ratio.toFixed(1)}:1 ${ratio >= 4.5 ? "PASS" : "LOW"}</span>`;
}

function syncUniforms() {
  const run = engine.applyParams(params);
  updateTelemetry(run);
}

async function rebuildSpecimen() {
  const v = ++specimenVersion;
  const { canvas, stats } = await renderSpecimenCanvas(params);
  if (v !== specimenVersion) return;
  lastSortStats = stats;
  engine.setInkCanvas(canvas);
  syncUniforms();
}

// =========================================================================
// Slider & Toggle Wiring
// =========================================================================

const SLIDER_SPECS = [
  { id: "sl-formation", valId: "val-formation", key: "formationScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-fibers", valId: "val-fibers", key: "fiberScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-specks", valId: "val-specks", key: "speckScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-tooth", valId: "val-tooth", key: "toothScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-ink-bias", valId: "val-ink-bias", key: "inkBias", fmt: (v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2)) },
  { id: "sl-halo", valId: "val-halo", key: "haloScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-salt", valId: "val-salt", key: "saltScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-wood", valId: "val-wood", key: "woodGrainScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-wicking", valId: "val-wicking", key: "wickingScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-events", valId: "val-events", key: "eventScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-reg", valId: "val-reg", key: "registrationScale", fmt: (v) => `${v.toFixed(2)}×` },
  { id: "sl-sorts", valId: "val-sorts", key: "sortScale", fmt: (v) => `${v.toFixed(2)}×`, rebuilds: true },
];

function syncControlsToUI() {
  for (const spec of SLIDER_SPECS) {
    const el = document.getElementById(spec.id);
    const valEl = document.getElementById(spec.valId);
    if (el) el.value = String(params[spec.key]);
    if (valEl) valEl.textContent = spec.fmt(params[spec.key]);
  }
  document.getElementById("chk-contrast").checked = params.increaseContrast;
  document.getElementById("sel-loupe-zoom").value = String(params.loupeZoom);

  document.querySelectorAll("#specimen-grid [data-specimen]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.specimen === params.specimenId);
  });
  document.querySelectorAll("#stock-grid [data-stock]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.stock === params.stockId);
  });

  const btnSplit = document.getElementById("btn-split");
  btnSplit.classList.toggle("is-active", params.splitMode);
  btnSplit.setAttribute("aria-pressed", String(params.splitMode));
  splitOverlayEl.classList.toggle("is-visible", params.splitMode);
  splitHandleEl.style.left = `${params.splitX * 100}%`;

  const btnLoupe = document.getElementById("btn-loupe");
  btnLoupe.classList.toggle("is-active", params.loupeEnabled);
  btnLoupe.setAttribute("aria-pressed", String(params.loupeEnabled));
  stageEl.classList.toggle("is-loupe", params.loupeEnabled);
  if (!params.loupeEnabled) {
    loupeRingEl.classList.remove("is-visible");
  }

  const btnFlat = document.getElementById("btn-flat");
  btnFlat.classList.toggle("is-active", params.flat2D);
  btnFlat.setAttribute("aria-pressed", String(params.flat2D));
}

let sortRebuildTimer = 0;
for (const spec of SLIDER_SPECS) {
  const el = document.getElementById(spec.id);
  const valEl = document.getElementById(spec.valId);
  el.addEventListener("input", () => {
    const num = parseFloat(el.value);
    params[spec.key] = num;
    valEl.textContent = spec.fmt(num);
    if (spec.rebuilds) {
      clearTimeout(sortRebuildTimer);
      sortRebuildTimer = setTimeout(() => rebuildSpecimen(), 45);
    } else {
      syncUniforms();
    }
  });
}

document.querySelectorAll("#specimen-grid [data-specimen]").forEach((btn) => {
  btn.addEventListener("click", () => {
    params.specimenId = btn.dataset.specimen;
    syncControlsToUI();
    rebuildSpecimen();
  });
});

document.querySelectorAll("#stock-grid [data-stock]").forEach((btn) => {
  btn.addEventListener("click", () => {
    params.stockId = btn.dataset.stock;
    syncControlsToUI();
    rebuildSpecimen();
  });
});

document.getElementById("chk-contrast").addEventListener("change", (e) => {
  params.increaseContrast = e.target.checked;
  rebuildSpecimen();
});

// Toolbar actions
document.getElementById("btn-pull").addEventListener("click", () => {
  params.seedIndex += 1;
  rebuildSpecimen();
});

const btnClean = document.getElementById("btn-clean");
function setCleanProof(active) {
  if (params.cleanProof === active) return;
  params.cleanProof = active;
  btnClean.classList.toggle("is-active", active);
  syncUniforms();
}
btnClean.addEventListener("pointerdown", () => setCleanProof(true));
btnClean.addEventListener("pointerup", () => setCleanProof(false));
btnClean.addEventListener("pointerleave", () => setCleanProof(false));
btnClean.addEventListener("pointercancel", () => setCleanProof(false));

document.getElementById("btn-split").addEventListener("click", () => {
  params.splitMode = !params.splitMode;
  if (params.splitMode) {
    params.flat2D = true;
    engine.state.targetRotX = 0;
    engine.state.targetRotY = 0;
  }
  syncControlsToUI();
  syncUniforms();
});

document.getElementById("btn-loupe").addEventListener("click", () => {
  params.loupeEnabled = !params.loupeEnabled;
  syncControlsToUI();
  syncUniforms();
});

document.getElementById("sel-loupe-zoom").addEventListener("change", (e) => {
  params.loupeZoom = parseInt(e.target.value, 10) || 6;
  syncUniforms();
});

document.getElementById("btn-flat").addEventListener("click", () => {
  params.flat2D = !params.flat2D;
  if (!params.flat2D) {
    engine.state.targetRotX = 0.04;
    engine.state.targetRotY = -0.05;
  }
  syncControlsToUI();
  syncUniforms();
});

document.getElementById("btn-zoom-in").addEventListener("click", () => {
  engine.setZoom(engine.state.targetZoom * 1.35);
});

document.getElementById("btn-zoom-out").addEventListener("click", () => {
  engine.setZoom(engine.state.targetZoom / 1.35);
});

document.getElementById("btn-reset-view").addEventListener("click", () => {
  engine.resetView();
});

document.getElementById("btn-reset-params").addEventListener("click", () => {
  Object.assign(params, DEFAULT_LAB_PARAMS);
  engine.resetView();
  syncControlsToUI();
  rebuildSpecimen();
});

const btnCopy = document.getElementById("btn-copy-preset");
btnCopy.addEventListener("click", async () => {
  const payload = {
    stock: PAPER_STOCKS[params.stockId],
    labParams: { ...params },
    pressRun: engine.currentRun,
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    btnCopy.textContent = "Copied!";
    setTimeout(() => {
      btnCopy.textContent = "Copy Preset JSON";
    }, 1500);
  } catch {
    btnCopy.textContent = "Copy Failed";
    setTimeout(() => {
      btnCopy.textContent = "Copy Preset JSON";
    }, 1500);
  }
});

// =========================================================================
// Stage Pointer Interaction (3D Tilt / Pan / Zoom / Loupe / Split Curtain)
// =========================================================================

let dragging = false;
let dragMode = "tilt";
let lastX = 0;
let lastY = 0;

stageEl.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".stage-toolbar") || e.target.closest(".split-handle")) return;
  dragging = true;
  dragMode = e.button === 2 || e.shiftKey || params.flat2D || engine.state.zoom > 1.8 ? "pan" : "tilt";
  lastX = e.clientX;
  lastY = e.clientY;
  stageEl.classList.add("is-dragging");
  stageEl.setPointerCapture(e.pointerId);
});

stageEl.addEventListener("pointermove", (e) => {
  const rect = stageEl.getBoundingClientRect();
  if (params.loupeEnabled) {
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const inside = lx >= 0 && lx <= rect.width && ly >= 0 && ly <= rect.height && !e.target.closest(".stage-toolbar");
    loupeRingEl.classList.toggle("is-visible", inside);
    if (inside) {
      loupeRingEl.style.left = `${lx}px`;
      loupeRingEl.style.top = `${ly}px`;
    }
    engine.setPointer(e.clientX, e.clientY, inside);
  }

  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  if (dragMode === "pan") {
    engine.panBy(dx, dy);
  } else {
    engine.tiltBy(dx, dy);
  }
});

function endDrag(e) {
  if (!dragging) return;
  dragging = false;
  stageEl.classList.remove("is-dragging");
  try {
    stageEl.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
}

stageEl.addEventListener("pointerup", endDrag);
stageEl.addEventListener("pointercancel", endDrag);
stageEl.addEventListener("pointerleave", () => {
  loupeRingEl.classList.remove("is-visible");
  engine.setPointer(0, 0, false);
});
stageEl.addEventListener("contextmenu", (e) => e.preventDefault());

stageEl.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0018);
    engine.setZoom(engine.state.targetZoom * factor);
  },
  { passive: false }
);

stageEl.addEventListener("dblclick", (e) => {
  if (e.target.closest(".stage-toolbar")) return;
  engine.resetView();
});

// Split curtain dragging
let draggingSplit = false;
splitHandleEl.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  draggingSplit = true;
  splitHandleEl.setPointerCapture(e.pointerId);
});

splitHandleEl.addEventListener("pointermove", (e) => {
  if (!draggingSplit) return;
  const rect = stageEl.getBoundingClientRect();
  const norm = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / Math.max(rect.width, 1)));
  params.splitX = norm;
  splitHandleEl.style.left = `${norm * 100}%`;
  splitHandleEl.setAttribute("aria-valuenow", String(Math.round(norm * 100)));
  syncUniforms();
});

splitHandleEl.addEventListener("pointerup", (e) => {
  draggingSplit = false;
  try {
    splitHandleEl.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.code === "Space") {
    e.preventDefault();
    setCleanProof(true);
  } else if (e.key === "l" || e.key === "L") {
    params.loupeEnabled = !params.loupeEnabled;
    syncControlsToUI();
    syncUniforms();
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    setCleanProof(false);
  }
});

// Resize handling
const ro = new ResizeObserver(() => engine.resize());
ro.observe(stageEl);

// Expose clean debug/test handle
window.__pressLab = {
  params,
  engine,
  setParams: async (patch) => {
    Object.assign(params, patch);
    syncControlsToUI();
    await rebuildSpecimen();
    engine.renderNow();
    return {
      run: engine.currentRun,
      sortStats: lastSortStats,
      pixelUm: engine.getCurrentPixelUm(),
    };
  },
  setUniformsOnly: (patch) => {
    Object.assign(params, patch);
    syncControlsToUI();
    syncUniforms();
    engine.renderNow();
  },
  getState: () => ({
    params: { ...params },
    run: engine.currentRun,
    sortStats: { ...lastSortStats },
    pixelUm: engine.getCurrentPixelUm(),
    zoom: engine.state.zoom,
    frames: engine.frameCount,
    webgl2: engine.renderer.capabilities.isWebGL2,
  }),
};

// Boot: wait briefly for web fonts (Newsreader & JetBrains Mono) before initial specimen render
syncControlsToUI();
(async () => {
  try {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 900)),
    ]);
  } catch {
    // proceed with fallback serif/mono
  }
  await rebuildSpecimen();
})();

/* ==========================================================================
   specimens.js — XIV Press Lab Specimen Renderer & Type Sort Engine
   Renders clean ink-only high-DPI Canvas2D plates (transparent ground,
   strictly using the stock's 4 plate colors so the GLSL ink shader separates
   relief key ink vs litho color stones cleanly):
     • drawSortedText(): Canvas2D port of PressTextRenderer / SortGenerator
       (per-glyph impression opacity, ~3% low sorts, σ=10 µm baseline jitter,
       σ=0.15° twist, and ~1.5% inverse-clipped glyph nicks)
     • 5 specimens matching XIV §12 Press Lab:
         1. broadsheet  — XIV Broadsheet Grade Card (nameplate, emblem, PressScale, stamped seal)
         2. typeLadder  — 11 / 13 / 17 / 28 / 48 pt serif ladder + 300-glyph sort paragraph
         3. calibration — Solids (wood grain & salt), hairline ladder, 4-plate registration targets
         4. woodcut     — Resufolio engraved plate separated into relief key + litho tint stones
         5. paperOnly   — Unprinted stock sheet
   ========================================================================== */

import {
  PAPER_STOCKS,
  SPECIMEN_DIMENSIONS_MM,
  fnv1a64,
  hexToRgb01,
  sortForGlyph,
} from "./press-model.js";

const CANVAS_W = 1400;
const CANVAS_H = 1920;

const imageCache = new Map();

/**
 * Load an image once and cache its HTMLImageElement.
 * @param {string} src
 * @returns {Promise<HTMLImageElement | null>}
 */
function loadImage(src) {
  if (imageCache.has(src)) return imageCache.get(src);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  imageCache.set(src, p);
  return p;
}

/**
 * Draw a string glyph-by-glyph using XIV §7 Type Sorts (PressTextRenderer port).
 * Uses true physical µm→px conversion so display type wobbles less in proportion
 * than body text, matching real hand-set metal type.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {{
 *   font: string,
 *   color: string,
 *   align?: "left" | "center" | "right",
 *   letterSpacing?: number,
 *   textSeed: string,
 *   pxPerUm: number,
 *   sortScale: number,
 *   increaseContrast: boolean,
 *   ordinalRef?: { n: number },
 *   stats?: { glyphs: number, lowSorts: number, nicks: number },
 * }} opts
 */
export function drawSortedText(ctx, text, x, y, opts) {
  const {
    font,
    color,
    align = "left",
    letterSpacing = 0,
    textSeed,
    pxPerUm,
    sortScale = 1.0,
    increaseContrast = false,
    ordinalRef = { n: 0 },
    stats = null,
  } = opts;

  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalW =
    widths.reduce((acc, w) => acc + w, 0) +
    Math.max(0, chars.length - 1) * letterSpacing;

  let cursorX = x;
  if (align === "center") cursorX = x - totalW * 0.5;
  else if (align === "right") cursorX = x - totalW;

  const seed64 = fnv1a64(`${textSeed}#${chars.length}`);

  // Estimate cap height from font size in px
  const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font);
  const fontPx = sizeMatch ? parseFloat(sizeMatch[1]) : 28;
  const glyphH = fontPx * 0.72;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const w = widths[i];
    if (ch !== " " && ch !== "\t") {
      const ord = ordinalRef.n++;
      const sort = sortForGlyph(seed64, ord, { sortScale, increaseContrast });
      if (stats) {
        stats.glyphs++;
        if (sort.isLowSort) stats.lowSorts++;
        if (sort.nick) stats.nicks++;
      }

      const cx = cursorX + w * 0.5;
      const cy = y - glyphH * 0.42;
      const dyPx = sort.baselineUm * pxPerUm;
      const rad = (sort.twistDeg * Math.PI) / 180;

      ctx.save();
      ctx.globalAlpha *= sort.opacity;
      ctx.translate(cx, cy + dyPx);
      ctx.rotate(rad);
      ctx.translate(-cx, -cy);

      if (sort.nick) {
        // Inverse clip of a small irregular nick ellipse (matches SortProbeRenderer)
        const nx = cursorX + w * sort.nick.u;
        const ny = y - glyphH * sort.nick.v;
        const rx = Math.max(0.8, sort.nick.wUm * 0.5 * pxPerUm);
        const ry = Math.max(0.6, sort.nick.hUm * 0.5 * pxPerUm);
        ctx.beginPath();
        // Outer bounding box clockwise, nick ellipse counter-clockwise via evenodd
        ctx.rect(cursorX - fontPx, y - fontPx * 1.5, w + fontPx * 2, fontPx * 2.2);
        ctx.ellipse(nx, ny, rx, ry, sort.nick.angle, 0, Math.PI * 2);
        ctx.clip("evenodd");
      }

      ctx.fillText(ch, cursorX, y);
      ctx.restore();
    }
    cursorX += w + letterSpacing;
  }

  ctx.restore();
  return totalW;
}

/**
 * Word-wrap and draw a multi-line paragraph with Type Sorts.
 */
function drawSortedParagraph(ctx, text, x, y, maxWidth, lineHeight, opts) {
  ctx.save();
  ctx.font = opts.font;
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  ctx.restore();

  let curY = y;
  for (let i = 0; i < lines.length; i++) {
    drawSortedText(ctx, lines[i], x, curY, {
      ...opts,
      textSeed: `${opts.textSeed}/line-${i}`,
    });
    curY += lineHeight;
  }
  return curY;
}

/** Draw double-ruled frame in key ink (XIV Broadsheet PressChrome idiom). */
function drawDoubleFrame(ctx, x, y, w, h, color, outerW = 4.5, innerW = 2.0, gap = 11) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = outerW;
  ctx.strokeRect(x, y, w, h);
  ctx.lineWidth = innerW;
  ctx.strokeRect(x + gap, y + gap, w - gap * 2, h - gap * 2);
  ctx.restore();
}

/** Draw cartouche section heading (hairline — SMALL CAPS — hairline). */
function drawCartouche(ctx, title, cx, y, totalW, color, textOpts) {
  ctx.save();
  ctx.font = textOpts.font;
  const chars = Array.from(title);
  const ls = textOpts.letterSpacing || 0;
  const textW =
    chars.reduce((a, c) => a + ctx.measureText(c).width, 0) +
    Math.max(0, chars.length - 1) * ls;
  const pad = 26;
  const lineW = Math.max(20, (totalW - textW) * 0.5 - pad);
  const midY = y - 8;

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - totalW * 0.5, midY);
  ctx.lineTo(cx - totalW * 0.5 + lineW, midY);
  ctx.moveTo(cx + totalW * 0.5 - lineW, midY);
  ctx.lineTo(cx + totalW * 0.5, midY);
  ctx.stroke();
  ctx.restore();

  drawSortedText(ctx, title, cx, y, { ...textOpts, align: "center", color });
}

/**
 * Draw a crisp XIV-style woodcut tarot/broadsheet emblem ("Just Weight")
 * separated cleanly into key relief black + gold litho + verdigris + vermillion.
 */
function drawWoodcutEmblem(ctx, cx, cy, r, colors) {
  const { key, good, poor, gold } = colors;
  ctx.save();

  // Litho color stones underneath key line (1909 RWS chromolitho style!)
  // Warm gold radiant disc
  ctx.fillStyle = gold;
  ctx.beginPath();
  ctx.arc(cx, cy - r * 0.14, r * 0.34, 0, Math.PI * 2);
  ctx.fill();

  // Verdigris lower arch / meadow band
  ctx.fillStyle = good;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.84, 0.18 * Math.PI, 0.82 * Math.PI);
  ctx.closePath();
  ctx.fill();

  // Vermillion banner ribbon across lower third
  ctx.fillStyle = poor;
  ctx.fillRect(cx - r * 0.56, cy + r * 0.44, r * 1.12, r * 0.17);

  // Key-ink woodcut linework & solid fills on top (relief process!)
  ctx.strokeStyle = key;
  ctx.fillStyle = key;

  // Outer medallion rings
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.90, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.83, 0, Math.PI * 2);
  ctx.stroke();

  // Sun rays (alternating long woodcut wedges & thin hairlines)
  const rays = 24;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2;
    const inner = r * 0.36;
    const outer = i % 2 === 0 ? r * 0.77 : r * 0.62;
    if (i % 2 === 0) {
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a - 0.045) * inner, cy - r * 0.14 + Math.sin(a - 0.045) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy - r * 0.14 + Math.sin(a) * outer);
      ctx.lineTo(cx + Math.cos(a + 0.045) * inner, cy - r * 0.14 + Math.sin(a + 0.045) * inner);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy - r * 0.14 + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy - r * 0.14 + Math.sin(a) * outer);
      ctx.stroke();
    }
  }

  // Balance scales pillar & beam (solid key silhouette for wood grain + squash rim inspection!)
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 0.56);
  ctx.lineTo(cx, cy + r * 0.34);
  ctx.stroke();

  // Crossbar
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.56, cy - r * 0.24);
  ctx.lineTo(cx + r * 0.56, cy - r * 0.24);
  ctx.stroke();

  // Left and right scale pans
  for (const side of [-1, 1]) {
    const px = cx + side * r * 0.50;
    const topY = cy - r * 0.24;
    const panY = cy + r * 0.14;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(px, topY);
    ctx.lineTo(px - r * 0.16, panY);
    ctx.moveTo(px, topY);
    ctx.lineTo(px + r * 0.16, panY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(px, panY, r * 0.16, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
  }

  // Heavy solid pedestal base (shows off wood grain in relief solids!)
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.30, cy + r * 0.38);
  ctx.lineTo(cx + r * 0.30, cy + r * 0.38);
  ctx.lineTo(cx + r * 0.18, cy + r * 0.24);
  ctx.lineTo(cx - r * 0.18, cy + r * 0.24);
  ctx.closePath();
  ctx.fill();

  // Key border around vermillion banner
  ctx.lineWidth = 3;
  ctx.strokeRect(cx - r * 0.56, cy + r * 0.44, r * 1.12, r * 0.17);

  // Engraved woodcut hatching lines in the sky corners
  ctx.lineWidth = 1.6;
  for (let h = -4; h <= 4; h++) {
    const yy = cy - r * 0.60 + h * 11;
    const span = Math.sqrt(Math.max(0, (r * 0.80) ** 2 - (yy - cy) ** 2));
    if (span > 50) {
      ctx.beginPath();
      ctx.moveTo(cx - span, yy);
      ctx.lineTo(cx - span * 0.62, yy);
      ctx.moveTo(cx + span * 0.62, yy);
      ctx.lineTo(cx + span, yy);
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Draw XIV's stamped dashed-ring grade seal (PressChrome.swift StampSeal).
 */
function drawStampSeal(ctx, cx, cy, r, letter, color, textOpts) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-2.4 * Math.PI) / 180);

  ctx.strokeStyle = color;
  ctx.lineWidth = 4.2;
  ctx.setLineDash([14, 7]);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 2.2;
  ctx.setLineDash([7, 7]);
  ctx.beginPath();
  ctx.arc(0, 0, r - 9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  drawSortedText(ctx, letter, 0, 18, {
    ...textOpts,
    font: "600 54px 'Newsreader', Georgia, serif",
    color,
    align: "center",
    textSeed: `${textOpts.textSeed}/seal`,
  });
  ctx.restore();
}

/**
 * Specimen 1: XIV Broadsheet Grade Card (default hero specimen).
 */
function renderBroadsheetSpecimen(ctx, w, h, stock, opts, stats) {
  const key = stock.plates[0].hex;
  const good = stock.plates[1].hex;
  const poor = stock.plates[2].hex;
  const gold = stock.plates[3].hex;
  const colors = { key, good, poor, gold };
  const ordinalRef = { n: 0 };

  const baseText = {
    pxPerUm: opts.pxPerUm,
    sortScale: opts.sortScale,
    increaseContrast: opts.increaseContrast,
    ordinalRef,
    stats,
  };

  // Double-ruled broadsheet frame
  drawDoubleFrame(ctx, 64, 64, w - 128, h - 128, key, 5, 2.2, 13);

  // Corner registration florets
  for (const [fx, fy] of [
    [98, 98],
    [w - 98, 98],
    [98, h - 98],
    [w - 98, h - 98],
  ]) {
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(fx, fy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = key;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(fx, fy, 11, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Nameplate crown (thick/thin rules above & below "XIV")
  const crownW = w - 280;
  const crownX = 140;
  ctx.fillStyle = key;
  ctx.fillRect(crownX, 118, crownW, 5);
  ctx.fillRect(crownX, 128, crownW, 2);

  drawSortedText(ctx, "X I V", w * 0.5, 206, {
    ...baseText,
    font: "500 84px 'Newsreader', Georgia, serif",
    color: key,
    align: "center",
    letterSpacing: 16,
    textSeed: `${opts.sheetSeed}/crown`,
  });

  drawSortedText(ctx, "PRESS  SPECIMEN  ·  NO. " + String(opts.seedIndex).padStart(3, "0"), w * 0.5, 244, {
    ...baseText,
    font: "500 20px 'JetBrains Mono', monospace",
    color: key,
    align: "center",
    letterSpacing: 4,
    textSeed: `${opts.sheetSeed}/sub`,
  });

  ctx.fillStyle = key;
  ctx.fillRect(crownX, 266, crownW, 2);
  ctx.fillRect(crownX, 273, crownW, 5);

  // Central woodcut & chromolitho emblem
  drawWoodcutEmblem(ctx, w * 0.5, 590, 275, colors);

  // Cartouche title
  drawCartouche(ctx, "THE JUST WEIGHT", w * 0.5, 940, w - 240, key, {
    ...baseText,
    font: "500 32px 'Newsreader', Georgia, serif",
    letterSpacing: 7,
    textSeed: `${opts.sheetSeed}/cartouche`,
  });

  // Okabe-Ito PressScale three-stop bar (verdigris / gold / vermillion)
  const barX = 150;
  const barY = 995;
  const barW = w - 300;
  const barH = 34;
  const segW = barW / 3;

  ctx.fillStyle = good;
  ctx.fillRect(barX, barY, segW - 6, barH);
  ctx.fillStyle = gold;
  ctx.fillRect(barX + segW + 3, barY, segW - 6, barH);
  ctx.fillStyle = poor;
  ctx.fillRect(barX + segW * 2 + 6, barY, segW - 6, barH);

  ctx.strokeStyle = key;
  ctx.lineWidth = 2.6;
  ctx.strokeRect(barX - 4, barY - 4, barW + 8, barH + 8);

  // Marker triangle ▼ above "good" stop
  const mkX = barX + segW * 0.42;
  ctx.fillStyle = key;
  ctx.beginPath();
  ctx.moveTo(mkX, barY - 8);
  ctx.lineTo(mkX - 13, barY - 26);
  ctx.lineTo(mkX + 13, barY - 26);
  ctx.closePath();
  ctx.fill();

  drawSortedText(ctx, "PURE  ·  0.4 g LA", barX, barY + 68, {
    ...baseText,
    font: "600 22px 'JetBrains Mono', monospace",
    color: good,
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/scale-l`,
  });
  drawSortedText(ctx, "MOD.", barX + barW * 0.5, barY + 68, {
    ...baseText,
    font: "600 22px 'JetBrains Mono', monospace",
    color: gold,
    align: "center",
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/scale-m`,
  });
  drawSortedText(ctx, "HEAVY  ·  > 4 g", barX + barW, barY + 68, {
    ...baseText,
    font: "600 22px 'JetBrains Mono', monospace",
    color: poor,
    align: "right",
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/scale-r`,
  });

  // Lead headline + sorted editorial paragraph
  drawSortedText(ctx, "Ink on uncoated rag, struck at true scale.", 150, 1164, {
    ...baseText,
    font: "500 52px 'Newsreader', Georgia, serif",
    color: key,
    textSeed: `${opts.sheetSeed}/lead`,
  });

  const bodyCopy =
    "Every surface of the press register is struck onto procedural paper. Formation flocs, twenty-micron cotton fibers, shive specks, and surface tooth share one deterministic sheet coordinate space with the ink pass above them. Relief key lines carry a subtle letterpress squash rim and wood grain in solids, while litho color stones shift independently in register.";

  drawSortedParagraph(ctx, bodyCopy, 150, 1236, w - 300, 48, {
    ...baseText,
    font: "400 32px 'Newsreader', Georgia, serif",
    color: key,
    textSeed: `${opts.sheetSeed}/body`,
  });

  // Footer hairline + colophon + stamped seal
  ctx.strokeStyle = key;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(150, 1610);
  ctx.lineTo(w - 150, 1610);
  ctx.stroke();

  drawSortedText(ctx, `STOCK: ${stock.name.toUpperCase()}`, 150, 1666, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    color: key,
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/foot1`,
  });
  drawSortedText(ctx, "SPRAGUE & CO. · RELIEF + 3-STONE LITHO", 150, 1704, {
    ...baseText,
    font: "400 20px 'JetBrains Mono', monospace",
    color: key,
    letterSpacing: 1.5,
    textSeed: `${opts.sheetSeed}/foot2`,
  });
  drawSortedText(ctx, "PCG2D HASH · SPLITMIX64 SORTS", 150, 1742, {
    ...baseText,
    font: "400 20px 'JetBrains Mono', monospace",
    color: key,
    letterSpacing: 1.5,
    textSeed: `${opts.sheetSeed}/foot3`,
  });

  drawStampSeal(ctx, w - 235, 1700, 62, "S", good, {
    ...baseText,
    textSeed: `${opts.sheetSeed}/stamp`,
  });
}

/**
 * Specimen 2: Type Ladder (11 / 13 / 17 / 28 / 48 pt) & 300-glyph Type Sort Paragraph (XIV §12).
 */
function renderTypeLadderSpecimen(ctx, w, h, stock, opts, stats) {
  const key = stock.plates[0].hex;
  const good = stock.plates[1].hex;
  const poor = stock.plates[2].hex;
  const gold = stock.plates[3].hex;
  const ordinalRef = { n: 0 };

  const baseText = {
    pxPerUm: opts.pxPerUm,
    sortScale: opts.sortScale,
    increaseContrast: opts.increaseContrast,
    ordinalRef,
    stats,
  };

  drawDoubleFrame(ctx, 56, 56, w - 112, h - 112, key, 4, 2, 12);

  drawCartouche(ctx, "TYPE LADDER & HAND-SET SORTS", w * 0.5, 138, w - 220, key, {
    ...baseText,
    font: "500 24px 'JetBrains Mono', monospace",
    letterSpacing: 4,
    textSeed: `${opts.sheetSeed}/tl-head`,
  });

  // Physical pt → canvas px (1 pt = 352.778 µm)
  const ptToPx = (pt) => pt * 352.778 * opts.pxPerUm;

  const ladder = [
    { pt: 48, sample: "Hamburgefontsiv 1909", color: key },
    { pt: 28, sample: "Quick zephyrs blow, vexing daft Jim.", color: key },
    { pt: 17, sample: "A job font holds sixty-seven lowercase e’s and five capital Q’s.", color: key },
    { pt: 13, sample: "Worn and low sorts print ten to twenty percent lighter; metal bodies never jitter spacing.", color: key },
    { pt: 11, sample: "Hairlines narrow below one pixel lighten smoothly under starvation without vanishing from the sheet.", color: key },
  ];

  let y = 215;
  for (let i = 0; i < ladder.length; i++) {
    const row = ladder[i];
    const px = Math.round(ptToPx(row.pt));
    y += Math.max(px * 0.95, 36);

    drawSortedText(ctx, `${row.pt} PT`, 110, y - Math.min(px * 0.12, 8), {
      ...baseText,
      font: "600 20px 'JetBrains Mono', monospace",
      color: i % 2 === 0 ? poor : good,
      textSeed: `${opts.sheetSeed}/tl-lbl-${i}`,
    });

    drawSortedParagraph(ctx, row.sample, 215, y, w - 325, Math.round(px * 1.24), {
      ...baseText,
      font: `400 ${px}px 'Newsreader', Georgia, serif`,
      color: row.color,
      textSeed: `${opts.sheetSeed}/tl-row-${i}`,
    });

    y += row.pt <= 17 ? px * 1.65 : px * 0.55;
    ctx.strokeStyle = key;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(110, y);
    ctx.lineTo(w - 110, y);
    ctx.stroke();
    y += 18;
  }

  // Dense 300-glyph specimen paragraph
  drawCartouche(ctx, "300-GLYPH SPECIMEN PARAGRAPH", w * 0.5, y + 44, w - 220, gold, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    letterSpacing: 4,
    textSeed: `${opts.sheetSeed}/tl-phead`,
  });

  const specimenPara =
    "At arm’s length, a person sees printed paper, not a filter. The ink varies across the forme: it prints light where the roller starves or a sort sits low in the chase, it prints dark where excess pigment pools along a relief edge into a fine squash rim, and rare blots kiss small counters closed. Because every sort is keyed deterministically to its reading-order ordinal and text seed, a reflow keeps each letter’s exact impression, micro-twist, baseline offset, and nick without boiling across frames.";

  drawSortedParagraph(ctx, specimenPara, 110, y + 106, w - 220, 48, {
    ...baseText,
    font: "400 32px 'Newsreader', Georgia, serif",
    color: key,
    textSeed: `${opts.sheetSeed}/tl-para`,
  });

  // Repeated lowercase "eeeeeeee" inspection strip (shows per-glyph sort independence)
  drawSortedText(ctx, "SORT INDEPENDENCE  ·  eeeeeeeeeeee  MMMMMMMM  0123456789", 110, h - 138, {
    ...baseText,
    font: "400 34px 'Newsreader', Georgia, serif",
    color: key,
    textSeed: `${opts.sheetSeed}/tl-repeat`,
  });
}

/**
 * Specimen 3: Calibration Chart — Solids (wood grain & salt), Hairlines, Registration Targets (XIV §12).
 */
function renderCalibrationSpecimen(ctx, w, h, stock, opts, stats) {
  const key = stock.plates[0].hex;
  const good = stock.plates[1].hex;
  const poor = stock.plates[2].hex;
  const gold = stock.plates[3].hex;
  const ordinalRef = { n: 0 };

  const baseText = {
    pxPerUm: opts.pxPerUm,
    sortScale: opts.sortScale,
    increaseContrast: opts.increaseContrast,
    ordinalRef,
    stats,
  };

  drawDoubleFrame(ctx, 56, 56, w - 112, h - 112, key, 4, 2, 12);

  drawCartouche(ctx, "CALIBRATION · SOLIDS · HAIRLINES · REGISTER", w * 0.5, 138, w - 200, key, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    letterSpacing: 3,
    textSeed: `${opts.sheetSeed}/cal-h`,
  });

  // 1. Large relief solid block (wood grain + salting + squash rim)
  drawSortedText(ctx, "1. RELIEF KEY SOLID (WOOD GRAIN + TOOTH SALTING + SQUASH RIM)", 110, 215, {
    ...baseText,
    font: "600 20px 'JetBrains Mono', monospace",
    color: key,
    textSeed: `${opts.sheetSeed}/cal-1`,
  });

  ctx.fillStyle = key;
  ctx.fillRect(110, 236, w - 220, 250);

  // Knockout circle & bars inside solid to inspect counter-closing & perimeter halo!
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(285, 361, 68, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(420, 290, 22, 142);
  ctx.fillRect(464, 290, 12, 142);
  ctx.fillRect(496, 290, 6, 142);
  ctx.fillRect(520, 290, 3, 142);
  ctx.font = "600 92px 'Newsreader', Georgia, serif";
  ctx.fillText("XIV", 610, 392);
  ctx.restore();

  // 2. Litho color stones (flat film, mottle, NO squash rim, NO wood grain)
  drawSortedText(ctx, "2. LITHO COLOR STONES (FLAT FILM · MOTTLE · INDEPENDENT REGISTER)", 110, 560, {
    ...baseText,
    font: "600 20px 'JetBrains Mono', monospace",
    color: key,
    textSeed: `${opts.sheetSeed}/cal-2`,
  });

  const swW = (w - 260) / 3;
  const swY = 584;
  const swH = 175;
  const swatches = [
    { color: good, label: "PLATE 1 · VERDIGRIS" },
    { color: poor, label: "PLATE 2 · VERMILLION" },
    { color: gold, label: "PLATE 3 · OCHRE GOLD" },
  ];
  swatches.forEach((sw, i) => {
    const sx = 110 + i * (swW + 20);
    ctx.fillStyle = sw.color;
    ctx.fillRect(sx, swY, swW, swH);
    ctx.strokeStyle = key;
    ctx.lineWidth = 3;
    ctx.strokeRect(sx, swY, swW, swH);
    drawSortedText(ctx, sw.label, sx, swY + swH + 34, {
      ...baseText,
      font: "500 18px 'JetBrains Mono', monospace",
      color: sw.color,
      textSeed: `${opts.sheetSeed}/cal-sw-${i}`,
    });
  });

  // 3. Hairline survival ladder (0.5 px → 8 px)
  drawSortedText(ctx, "3. HAIRLINE SURVIVAL LADDER (STARVATION GUARD)", 110, 868, {
    ...baseText,
    font: "600 20px 'JetBrains Mono', monospace",
    color: key,
    textSeed: `${opts.sheetSeed}/cal-3`,
  });

  const weights = [0.6, 1.0, 1.5, 2.2, 3.5, 5.5, 9.0];
  let ly = 918;
  for (let i = 0; i < weights.length; i++) {
    const lw = weights[i];
    const umW = Math.round(lw / opts.pxPerUm);
    drawSortedText(ctx, `${lw.toFixed(1)} px (${umW} µm)`, 110, ly + 7, {
      ...baseText,
      font: "500 19px 'JetBrains Mono', monospace",
      color: key,
      textSeed: `${opts.sheetSeed}/cal-hl-${i}`,
    });
    ctx.strokeStyle = key;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(395, ly);
    ctx.lineTo(w - 110, ly);
    ctx.stroke();
    ly += 44;
  }

  // 4. Chromolitho 4-plate registration targets (superimposed crosshairs + rings)
  drawSortedText(ctx, "4. MULTI-PLATE REGISTRATION TARGETS (DIAL REGISTRATION SLIDER)", 110, 1278, {
    ...baseText,
    font: "600 20px 'JetBrains Mono', monospace",
    color: key,
    textSeed: `${opts.sheetSeed}/cal-4`,
  });

  const targetPlates = [
    { name: "KEY + VERDIGRIS", c1: good, c2: key },
    { name: "KEY + VERMILLION", c1: poor, c2: key },
    { name: "KEY + GOLD", c1: gold, c2: key },
  ];
  const tSpacing = (w - 220) / 3;
  targetPlates.forEach((tp, idx) => {
    const cx = 110 + tSpacing * (idx + 0.5);
    const cy = 1480;
    const tr = 128;

    // Color stone disc + cross
    ctx.fillStyle = tp.c1;
    ctx.beginPath();
    ctx.arc(cx, cy, tr * 0.72, 0, Math.PI * 2);
    ctx.fill();

    // Key plate precision ring + crosshairs on top (when registration > 0, stone shifts off-center!)
    ctx.strokeStyle = tp.c2;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, tr * 0.72, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, tr, 0, Math.PI * 2);
    ctx.moveTo(cx - tr - 18, cy);
    ctx.lineTo(cx + tr + 18, cy);
    ctx.moveTo(cx, cy - tr - 18);
    ctx.lineTo(cx, cy + tr + 18);
    ctx.stroke();

    drawSortedText(ctx, tp.name, cx, cy + tr + 52, {
      ...baseText,
      font: "500 18px 'JetBrains Mono', monospace",
      color: key,
      align: "center",
      textSeed: `${opts.sheetSeed}/cal-tg-${idx}`,
    });
  });

  // Bottom fine-print micro check
  drawSortedText(
    ctx,
    "USE THE LOUPE (L) OR SCROLL-WHEEL ZOOM TO INSPECT 20 µM FIBERS, HALO RIMS & REGISTRATION SHIFT.",
    w * 0.5,
    h - 115,
    {
      ...baseText,
      font: "500 18px 'JetBrains Mono', monospace",
      color: key,
      align: "center",
      textSeed: `${opts.sheetSeed}/cal-foot`,
    }
  );
}

/**
 * Specimen 4: Woodcut Engraved Plate (Resufolio's own plate-1-hero.webp tinted into
 * key relief ink + gold litho frame + verdigris & vermillion colophon accents).
 */
async function renderWoodcutSpecimen(ctx, w, h, stock, opts, stats) {
  const key = stock.plates[0].hex;
  const good = stock.plates[1].hex;
  const poor = stock.plates[2].hex;
  const gold = stock.plates[3].hex;
  const ordinalRef = { n: 0 };

  const baseText = {
    pxPerUm: opts.pxPerUm,
    sortScale: opts.sortScale,
    increaseContrast: opts.increaseContrast,
    ordinalRef,
    stats,
  };

  drawDoubleFrame(ctx, 56, 56, w - 112, h - 112, key, 5, 2, 13);

  drawCartouche(ctx, "PLATE I · WOODCUT RELIEF + LITHO TINT", w * 0.5, 144, w - 220, key, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    letterSpacing: 3.5,
    textSeed: `${opts.sheetSeed}/wc-head`,
  });

  // Soft gold litho tint panel behind the woodcut engraving (shifts with litho register!)
  const boxX = 110;
  const boxY = 195;
  const boxW = w - 220;
  const boxH = 1040;

  ctx.fillStyle = gold;
  ctx.fillRect(boxX + 18, boxY + 18, boxW - 36, boxH - 36);

  // Inner knockout so central plate sits on clean rag paper while gold border frames it
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillRect(boxX + 54, boxY + 54, boxW - 108, boxH - 108);
  ctx.restore();

  // Load Resufolio's woodcut plate and extract its dark engraving lines as key-plate ink!
  const img = await loadImage("/illustrations/plate-1-hero.webp");
  if (img) {
    const tmp = document.createElement("canvas");
    const tw = 900;
    const th = Math.round((img.height / Math.max(img.width, 1)) * tw);
    tmp.width = tw;
    tmp.height = th;
    const tctx = tmp.getContext("2d");
    tctx.drawImage(img, 0, 0, tw, th);
    const idata = tctx.getImageData(0, 0, tw, th);
    const d = idata.data;
    const [kr, kg, kb] = hexToRgb01(key).map((c) => Math.round(c * 255));

    // Convert transparent woodcut scan into pure key-ink alpha mask
    for (let i = 0; i < d.length; i += 4) {
      const srcA = d[i + 3] / 255;
      if (srcA < 0.04) {
        d[i + 3] = 0;
        continue;
      }
      const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      const inkA = Math.max(0, Math.min(1, ((0.82 - lum) / 0.62) * srcA));
      d[i] = kr;
      d[i + 1] = kg;
      d[i + 2] = kb;
      d[i + 3] = Math.round(inkA * 255);
    }
    tctx.putImageData(idata, 0, 0);

    // Center inside plate frame preserving aspect ratio
    const pad = 76;
    const availW = boxW - pad * 2;
    const availH = boxH - pad * 2;
    const scale = Math.min(availW / tw, availH / th);
    const drawW = tw * scale;
    const drawH = th * scale;
    ctx.drawImage(tmp, boxX + (boxW - drawW) * 0.5, boxY + (boxH - drawH) * 0.5, drawW, drawH);
  } else {
    drawWoodcutEmblem(ctx, w * 0.5, boxY + boxH * 0.5, 340, { key, good, poor, gold });
  }

  // Crisp key-ink frame around woodcut plate
  ctx.strokeStyle = key;
  ctx.lineWidth = 4;
  ctx.strokeRect(boxX + 18, boxY + 18, boxW - 36, boxH - 36);
  ctx.lineWidth = 2;
  ctx.strokeRect(boxX + 54, boxY + 54, boxW - 108, boxH - 108);

  // Caption & colophon
  drawSortedText(ctx, "The Composing Room & Hand Press", w * 0.5, 1345, {
    ...baseText,
    font: "500 54px 'Newsreader', Georgia, serif",
    color: key,
    align: "center",
    textSeed: `${opts.sheetSeed}/wc-title`,
  });

  drawSortedParagraph(
    ctx,
    "Woodcut illustrations rasterize directly onto the key relief plate as pure ink coverage—inheriting the exact same paper fibers, tooth salting, squash rim halo, and woodblock grain as the hand-set serif type printed beside them.",
    140,
    1422,
    w - 280,
    48,
    {
      ...baseText,
      font: "400 32px 'Newsreader', Georgia, serif",
      color: key,
      textSeed: `${opts.sheetSeed}/wc-body`,
    }
  );

  // Small litho accent badges
  ctx.fillStyle = good;
  ctx.fillRect(140, 1690, 26, 26);
  drawSortedText(ctx, "RELIEF KEY + GOLD LITHO FRAME", 184, 1712, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    color: key,
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/wc-f1`,
  });

  ctx.fillStyle = poor;
  ctx.fillRect(140, 1736, 26, 26);
  drawSortedText(ctx, "ZERO RASTER TEXTURES · PROCEDURAL PAPER", 184, 1758, {
    ...baseText,
    font: "500 22px 'JetBrains Mono', monospace",
    color: key,
    letterSpacing: 2,
    textSeed: `${opts.sheetSeed}/wc-f2`,
  });
}

/**
 * Render the chosen specimen onto an offscreen Canvas2D and return the canvas + sort stats.
 * @param {object} params
 * @returns {Promise<{ canvas: HTMLCanvasElement | null, stats: { glyphs: number, lowSorts: number, nicks: number } }>}
 */
export async function renderSpecimenCanvas(params) {
  const stats = { glyphs: 0, lowSorts: 0, nicks: 0 };
  if (params.specimenId === "paperOnly") {
    return { canvas: null, stats };
  }

  const stock = PAPER_STOCKS[params.stockId] || PAPER_STOCKS.bookRag;
  const dims = SPECIMEN_DIMENSIONS_MM[params.specimenId] || SPECIMEN_DIMENSIONS_MM.broadsheet;

  const canvas = document.createElement("canvas");
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  // Physical conversion: canvas pixels per micrometer
  const pxPerUm = CANVAS_W / (dims.widthMm * 1000);
  const opts = {
    pxPerUm,
    sortScale: params.cleanProof ? 0 : params.sortScale,
    increaseContrast: params.increaseContrast,
    seedIndex: params.seedIndex,
    sheetSeed: `specimen/${params.specimenId}/${stock.id}/${params.seedIndex}`,
  };

  switch (params.specimenId) {
    case "typeLadder":
      renderTypeLadderSpecimen(ctx, CANVAS_W, CANVAS_H, stock, opts, stats);
      break;
    case "calibration":
      renderCalibrationSpecimen(ctx, CANVAS_W, CANVAS_H, stock, opts, stats);
      break;
    case "woodcut":
      await renderWoodcutSpecimen(ctx, CANVAS_W, CANVAS_H, stock, opts, stats);
      break;
    case "broadsheet":
    default:
      renderBroadsheetSpecimen(ctx, CANVAS_W, CANVAS_H, stock, opts, stats);
      break;
  }

  return { canvas, stats };
}

#!/usr/bin/env node
// Generates every application icon from one vector design: the Terminal "Window" mark (#315).
//
//   node scripts/generate-icons.mjs
//
// Writes public/icon.svg, favicon.ico, apple-touch-icon.png, icon-192.png, icon-512.png and
// icon-maskable-512.png, and the Open Graph image og-image.png (#317). The `$` is Geist Mono Bold's
// own outline, read from the `geist` package's TTF, so the SVG needs no font. Rasters are drawn by
// Playwright's Chromium (already a dev dependency) and encoded here, so the opaque images carry no
// alpha channel at all.
//
// Run it after changing anything below, and commit the regenerated files.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Dark Terminal tokens from app/globals.css, as sRGB hex because raster tools mishandle oklch():
// --bg, --panel, --fg, --mute, --dim and --a-green (oklch(0.8 0.15 155)). The edge is 14% white
// over the panel, a little stronger than --line2 so it survives downscaling. Only the Open Graph
// image uses --mute, the colour of the hero terminal's output lines.
export const COLORS = {
  bg: "#0b0c0e",
  panel: "#111317",
  fg: "#e9eaec",
  mute: "#a0a6af",
  dim: "#7d838c",
  green: "#61da92",
  edge: "#323438",
};

// ---------------------------------------------------------------------------------------------
// TrueType: just enough of the format to read one simple glyph's outline.

function tableOffsets(font) {
  const count = font.readUInt16BE(4);
  const out = {};
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    out[font.toString("latin1", at, at + 4)] = font.readUInt32BE(at + 8);
  }
  return out;
}

function glyphIndex(font, t, char) {
  const code = char.codePointAt(0);
  const cmap = t.cmap;
  const subtables = font.readUInt16BE(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const rec = cmap + 4 + i * 8;
    const platform = font.readUInt16BE(rec);
    const encoding = font.readUInt16BE(rec + 2);
    const sub = cmap + font.readUInt32BE(rec + 4);
    if (platform !== 3 || encoding !== 1 || font.readUInt16BE(sub) !== 4) continue;
    const segs = font.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const offsets = deltas + segs * 2;
    for (let s = 0; s < segs; s++) {
      if (code > font.readUInt16BE(ends + s * 2)) continue;
      if (code < font.readUInt16BE(starts + s * 2)) break;
      const delta = font.readInt16BE(deltas + s * 2);
      const rangeOffset = font.readUInt16BE(offsets + s * 2);
      if (rangeOffset === 0) return (code + delta) & 0xffff;
      const at = offsets + s * 2 + rangeOffset + (code - font.readUInt16BE(starts + s * 2)) * 2;
      const glyph = font.readUInt16BE(at);
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    }
  }
  throw new Error(`no glyph for ${char}`);
}

/** The glyph's contours in font units (y up), each a list of {x, y, on} points. */
function readGlyph(font, char) {
  const t = tableOffsets(font);
  const index = glyphIndex(font, t, char);
  const longLoca = font.readInt16BE(t.head + 50) === 1;
  const loca = (i) =>
    longLoca ? font.readUInt32BE(t.loca + i * 4) : font.readUInt16BE(t.loca + i * 2) * 2;
  const at = t.glyf + loca(index);
  const contourCount = font.readInt16BE(at);
  if (contourCount < 0) throw new Error(`${char} is a composite glyph`);
  const bounds = {
    xMin: font.readInt16BE(at + 2),
    yMin: font.readInt16BE(at + 4),
    xMax: font.readInt16BE(at + 6),
    yMax: font.readInt16BE(at + 8),
  };
  let p = at + 10;
  const ends = [];
  for (let i = 0; i < contourCount; i++, p += 2) ends.push(font.readUInt16BE(p));
  const pointCount = ends.at(-1) + 1;
  p += 2 + font.readUInt16BE(p); // skip instructions
  const flags = [];
  while (flags.length < pointCount) {
    const flag = font[p++];
    flags.push(flag);
    if (flag & 8) for (let r = font[p++]; r > 0; r--) flags.push(flag);
  }
  const coords = (shortBit, sameBit) => {
    let value = 0;
    return flags.map((flag) => {
      if (flag & shortBit) value += flag & sameBit ? font[p++] : -font[p++];
      else if (!(flag & sameBit)) ((value += font.readInt16BE(p)), (p += 2));
      return value;
    });
  };
  const xs = coords(2, 16);
  const ys = coords(4, 32);
  const contours = [];
  let start = 0;
  for (const end of ends) {
    const contour = [];
    for (let i = start; i <= end; i++)
      contour.push({ x: xs[i], y: ys[i], on: (flags[i] & 1) === 1 });
    contours.push(contour);
    start = end + 1;
  }
  return { contours, bounds, unitsPerEm: font.readUInt16BE(t.head + 18) };
}

/** A TTF from the `geist` package: `geist-mono/GeistMono-Bold.ttf`, `geist-sans/Geist-Bold.ttf`. */
function loadGeistFont(file) {
  return readFileSync(join(repoRoot, "node_modules", "geist", "dist", "fonts", file));
}

function loadGeistMonoBold() {
  return loadGeistFont("geist-mono/GeistMono-Bold.ttf");
}

/** Throws unless the font maps every character of the text, so nothing falls back to a system font. */
export function assertCovers(font, text, label) {
  const t = tableOffsets(font);
  for (const char of new Set(text)) {
    let index = 0;
    try {
      index = glyphIndex(font, t, char);
    } catch {
      // no segment holds it
    }
    if (index === 0) throw new Error(`${label} has no glyph for ${JSON.stringify(char)}`);
  }
}

const round2 = (n) => String(Math.round(n * 100) / 100);

/** SVG path data for TrueType quadratic contours, with an implied on-curve point between two off-curve ones. */
function contoursToPath(contours, map) {
  return contours
    .map((contour) => {
      const pts = contour.map((pt) => ({ ...map(pt), on: pt.on }));
      const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
      // Start from an on-curve point; a contour of off-curve points starts at an implied midpoint.
      let first = pts.findIndex((pt) => pt.on);
      const ring =
        first === -1
          ? [mid(pts.at(-1), pts[0]), ...pts]
          : [...pts.slice(first), ...pts.slice(0, first)];
      let d = `M${round2(ring[0].x)} ${round2(ring[0].y)}`;
      for (let i = 1; i <= ring.length; i++) {
        const pt = ring[i % ring.length];
        if (pt.on) {
          d += `L${round2(pt.x)} ${round2(pt.y)}`;
          continue;
        }
        const next = ring[(i + 1) % ring.length];
        const end = next.on ? next : mid(pt, next);
        d += `Q${round2(pt.x)} ${round2(pt.y)} ${round2(end.x)} ${round2(end.y)}`;
        if (next.on) i++;
      }
      return `${d}Z`;
    })
    .join("");
}

// ---------------------------------------------------------------------------------------------
// The mark, on a 64-unit grid.
//
//   window   the full mark: a rounded panel tile with an edge, a title bar of three dots over a
//            divider, and the prompt `$_` in the bottom half. For 32px and up.
//   small    the same tile without the title bar, the prompt grown to fill it. Browsers draw the
//            SVG at 16px in a tab, so this is icon.svg and the ICO's 16px image.
//   touch    the window run full-bleed and opaque; iOS rounds the corners itself.
//   maskable the touch layout scaled into the central 80% safe-zone circle, the panel and the
//            divider still running to every edge, so any platform mask cuts only background.

export const GRID = 64;

/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} Box */

const PROMPT = {
  window: { left: 11, top: 24, height: 30, cursorGap: 3.5, cursorWidth: 16, cursorHeight: 5 },
  small: { left: 9, top: 11, height: 42, cursorGap: 3.3, cursorWidth: 19, cursorHeight: 6.5 },
};
const TITLE_BAR = { divider: 19, dots: [13, 23, 33], dotY: 10.5, dotRadius: 3.2 };

/** Each variant's layout: its prompt size, whether it has a title bar and bleeds, and its scale. */
const VARIANTS = {
  window: { prompt: PROMPT.window, titleBar: true, fullBleed: false, scale: 1 },
  small: { prompt: PROMPT.small, titleBar: false, fullBleed: false, scale: 1 },
  touch: { prompt: PROMPT.window, titleBar: true, fullBleed: true, scale: 1 },
  maskable: { prompt: PROMPT.window, titleBar: true, fullBleed: true, scale: 0.8 },
};

/** The mark's parts for a variant, in grid units, each with its bounding box. */
function markParts(variant, font = loadGeistMonoBold()) {
  const { prompt, titleBar, fullBleed, scale } = VARIANTS[variant];
  const glyph = readGlyph(font, "$");
  const s = prompt.height / (glyph.bounds.yMax - glyph.bounds.yMin);
  const glyphWidth = (glyph.bounds.xMax - glyph.bounds.xMin) * s;
  const baseline = prompt.top + glyph.bounds.yMax * s;
  const cursorLeft = prompt.left + glyphWidth + prompt.cursorGap;

  const parts = [];
  if (titleBar) {
    for (const cx of TITLE_BAR.dots) {
      const r = TITLE_BAR.dotRadius;
      parts.push({
        kind: "circle",
        cx,
        cy: TITLE_BAR.dotY,
        r,
        fill: COLORS.dim,
        box: { x0: cx - r, y0: TITLE_BAR.dotY - r, x1: cx + r, y1: TITLE_BAR.dotY + r },
      });
    }
  }
  parts.push({
    kind: "path",
    fill: COLORS.green,
    map: (pt) => ({
      x: prompt.left + (pt.x - glyph.bounds.xMin) * s,
      y: prompt.top + (glyph.bounds.yMax - pt.y) * s,
    }),
    contours: glyph.contours,
    box: {
      x0: prompt.left,
      y0: prompt.top,
      x1: prompt.left + glyphWidth,
      y1: prompt.top + prompt.height,
    },
  });
  parts.push({
    kind: "rect",
    fill: COLORS.fg,
    box: {
      x0: cursorLeft,
      y0: baseline - prompt.cursorHeight,
      x1: cursorLeft + prompt.cursorWidth,
      y1: baseline,
    },
  });

  if (scale === 1) return { titleBar, fullBleed, dividerY: TITLE_BAR.divider, parts };
  // Scale the mark about its own centre into the middle of the grid.
  const box = unionBox(parts.map((part) => part.box));
  const k = scale;
  const dx = GRID / 2 - (k * (box.x0 + box.x1)) / 2;
  const dy = GRID / 2 - (k * (box.y0 + box.y1)) / 2;
  const at = (x, y) => ({ x: dx + k * x, y: dy + k * y });
  return {
    titleBar,
    fullBleed,
    dividerY: dy + k * TITLE_BAR.divider,
    transform: `matrix(${k} 0 0 ${k} ${round2(dx)} ${round2(dy)})`,
    parts: parts.map((part) => {
      const a = at(part.box.x0, part.box.y0);
      const b = at(part.box.x1, part.box.y1);
      return { ...part, placed: { x0: a.x, y0: a.y, x1: b.x, y1: b.y } };
    }),
  };
}

function unionBox(boxes) {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

/**
 * Where each part of the mark lands on the 64-unit grid, after any maskable scaling.
 * @param {"window" | "small" | "touch" | "maskable"} variant
 * @param {Buffer} [font]
 * @returns {Box[]}
 */
export function markBounds(variant, font) {
  return markParts(variant, font).parts.map((part) => part.placed ?? part.box);
}

function partSvg(part) {
  if (part.kind === "circle")
    return `<circle cx="${round2(part.cx)}" cy="${round2(part.cy)}" r="${round2(part.r)}" fill="${part.fill}"/>`;
  if (part.kind === "path")
    return `<path d="${contoursToPath(part.contours, part.map)}" fill="${part.fill}"/>`;
  const { x0, y0, x1, y1 } = part.box;
  return `<rect x="${round2(x0)}" y="${round2(y0)}" width="${round2(x1 - x0)}" height="${round2(y1 - y0)}" rx="1" fill="${part.fill}"/>`;
}

/** The variant as a standalone SVG document. */
function markSvg(variant, font) {
  const mark = markParts(variant, font);
  const edge = `stroke="${COLORS.edge}" stroke-width="2"`;
  const body = [];
  // A full-bleed tile has no edge of its own: the platform's mask or rounding draws it, and the
  // divider runs to the tile's sides as a title bar does.
  const inset = mark.fullBleed ? 0 : 1;
  body.push(
    mark.fullBleed
      ? `<rect width="${GRID}" height="${GRID}" fill="${COLORS.panel}"/>`
      : `<rect x="1" y="1" width="${GRID - 2}" height="${GRID - 2}" rx="14" fill="${COLORS.panel}" ${edge}/>`
  );
  if (mark.titleBar) {
    body.push(`<path d="M${inset} ${round2(mark.dividerY)}H${GRID - inset}" ${edge}/>`);
  }
  const parts = mark.parts.map(partSvg).join("");
  body.push(mark.transform ? `<g transform="${mark.transform}">${parts}</g>` : parts);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}">${body.join("")}</svg>\n`;
}

// ---------------------------------------------------------------------------------------------
// Encoding.

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An 8-bit PNG from RGBA pixels: RGBA (colour type 6) or, with `opaque`, RGB with no alpha (2). */
function encodePng(rgba, width, height, { opaque = false } = {}) {
  const channels = opaque ? 3 : 4;
  const rows = Buffer.alloc(height * (1 + width * channels));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * channels); // filter byte 0: none
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      if (opaque && rgba[src + 3] !== 255) throw new Error(`pixel ${x},${y} is not opaque`);
      for (let c = 0; c < channels; c++) rows[row + 1 + x * channels + c] = rgba[src + c];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** An ICO holding each PNG as is (supported by every browser that reads favicon.ico today). */
function encodeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header[at] = size % 256;
    header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4); // colour planes
    header.writeUInt16LE(32, at + 6); // bits per pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

/** Draws each job's variant at its pixel size in Chromium and encodes it as a PNG. */
async function rasterize(page, jobs, font) {
  const rendered = [];
  for (const job of jobs) {
    const { size } = job;
    const svg = markSvg(job.variant, font);
    const pixels = await page.evaluate(
      async ({ svg, size }) => {
        const img = new Image(size, size);
        img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
        await img.decode();
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, size, size);
        return Array.from(ctx.getImageData(0, 0, size, size).data);
      },
      { svg, size }
    );
    rendered.push({ ...job, png: encodePng(Uint8Array.from(pixels), size, size, job) });
  }
  return rendered;
}

// ---------------------------------------------------------------------------------------------
// The Open Graph image (#317): the link-share preview, in the same mark, tokens and rasteriser.
//
//   ┌──────────────────────────────────────────────┐
//   │  ┌─────┐                                     │   the window mark, then the hero's name
//   │  │ ··· │  Jerry Holland_                     │   (with its green `_`) and the role
//   │  │ $_  │  senior software engineer / tech…   │
//   │  └─────┘                                     │
//   │  ┌─ ··· ──────────────────────────────────┐  │   a terminal panel typing the hero
//   │  │ $ whoami                               │  │   script's `whoami` command and its
//   │  │ jerry holland — senior software …      │  │   output, then a prompt and cursor
//   │  │ $ █                                    │  │
//   │  └────────────────────────────────────────┘  │
//   └──────────────────────────────────────────────┘
//
// Text is set in the `geist` package's own TTFs, loaded into the page as web fonts, so no system
// font is involved; the generator fails if a font lacks a glyph the text needs. Everything stays
// inside `safeMargin` of bare background, which a preview's crop may cut.

export const OG_IMAGE = { width: 1200, height: 630, safeMargin: 60 };

// Copied from content/hero.ts, which bare Node cannot import through its `@/` alias; icons.test.ts
// fails when these drift from it. The image has no years of experience: it cannot follow the
// build-time count.
const ROLE = "senior software engineer / tech lead";
export const OG_TEXT = {
  name: "Jerry Holland",
  role: ROLE,
  command: "$ whoami",
  output: `jerry holland — ${ROLE}`,
};

/** Every element's place in pixels. Text positions are baselines. */
const OG_LAYOUT = {
  mark: { x: 96, y: 92, size: 220 },
  name: { x: 356, y: 200, size: 84, tracking: -0.04 },
  role: { x: 360, y: 258, size: 30 },
  panel: { x: 96, y: 362, width: 1008, height: 176, radius: 14, edge: 2 },
  titleBar: { height: 40, dots: [24, 44, 64], dotRadius: 6 },
  lines: { x: 124, y: 446, step: 38, size: 26 },
  cursor: { width: 14, height: 26 },
};

/**
 * Throws, naming each one, when any drawn box crosses the safe margin on any side.
 * @param {{ name: string, x0: number, y0: number, x1: number, y1: number }[]} boxes
 */
export function assertInsideMargin(boxes, { width, height, safeMargin } = OG_IMAGE) {
  const overflow = boxes.filter(
    (b) =>
      b.x0 < safeMargin ||
      b.y0 < safeMargin ||
      b.x1 > width - safeMargin ||
      b.y1 > height - safeMargin
  );
  if (overflow.length > 0) {
    throw new Error(`the Open Graph image runs into its margin: ${JSON.stringify(overflow)}`);
  }
}

/** Draws the Open Graph image in Chromium and encodes it as an opaque PNG. */
async function renderOgImage(page, markFont) {
  const fonts = {
    sans: loadGeistFont("geist-sans/Geist-Bold.ttf"),
    mono: loadGeistFont("geist-mono/GeistMono-Regular.ttf"),
  };
  assertCovers(fonts.sans, `${OG_TEXT.name}_`, "Geist Bold");
  assertCovers(fonts.mono, `${OG_TEXT.role}${OG_TEXT.command}${OG_TEXT.output}`, "Geist Mono");

  const result = await page.evaluate(
    async ({ image, markSvg, fonts, strings, layout, colors }) => {
      const load = async (family, base64) => {
        const face = new FontFace(family, `url(data:font/ttf;base64,${base64})`);
        document.fonts.add(await face.load());
      };
      await load("OgSans", fonts.sans);
      await load("OgMono", fonts.mono);

      const mark = new Image(layout.mark.size, layout.mark.size);
      mark.src = `data:image/svg+xml;base64,${btoa(markSvg)}`;
      await mark.decode();

      const { width, height } = image;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      const drawn = []; // every element's box, checked against the margin on all four sides
      const box = (name, x0, y0, x1, y1) => drawn.push({ name, x0, y0, x1, y1 });
      const text = (string, x, y, font, color, tracking = "0px") => {
        ctx.font = font;
        ctx.letterSpacing = tracking;
        ctx.fillStyle = color;
        ctx.fillText(string, x, y);
        const m = ctx.measureText(string);
        box(
          string,
          x - m.actualBoundingBoxLeft,
          y - m.actualBoundingBoxAscent,
          x + Math.max(m.width, m.actualBoundingBoxRight),
          y + m.actualBoundingBoxDescent
        );
        return x + m.width;
      };

      ctx.fillStyle = colors.bg;
      ctx.fillRect(0, 0, width, height);

      const { x, y, size } = layout.mark;
      ctx.drawImage(mark, x, y, size, size);
      box("mark", x, y, x + size, y + size);

      const { name, role } = layout;
      const nameFont = `${name.size}px OgSans`;
      const tracking = `${name.tracking * name.size}px`;
      const nameEnd = text(strings.name, name.x, name.y, nameFont, colors.fg, tracking);
      text("_", nameEnd, name.y, nameFont, colors.green, tracking);
      text(strings.role, role.x, role.y, `${role.size}px OgMono`, colors.mute);

      const { panel, titleBar } = layout;
      const half = panel.edge / 2;
      ctx.beginPath();
      ctx.roundRect(panel.x, panel.y, panel.width, panel.height, panel.radius);
      ctx.fillStyle = colors.panel;
      ctx.fill();
      ctx.lineWidth = panel.edge;
      ctx.strokeStyle = colors.edge;
      ctx.stroke();
      box(
        "panel",
        panel.x - half,
        panel.y - half,
        panel.x + panel.width + half,
        panel.y + panel.height + half
      );
      ctx.beginPath();
      ctx.moveTo(panel.x, panel.y + titleBar.height);
      ctx.lineTo(panel.x + panel.width, panel.y + titleBar.height);
      ctx.stroke();
      ctx.fillStyle = colors.dim;
      for (const dx of titleBar.dots) {
        ctx.beginPath();
        ctx.arc(panel.x + dx, panel.y + titleBar.height / 2, titleBar.dotRadius, 0, 2 * Math.PI);
        ctx.fill();
      }

      const { lines, cursor } = layout;
      const mono = `${lines.size}px OgMono`;
      const baseline = (row) => lines.y + row * lines.step;
      text(strings.command, lines.x, baseline(0), mono, colors.fg);
      text(strings.output, lines.x, baseline(1), mono, colors.mute);
      const promptEnd = text("$ ", lines.x, baseline(2), mono, colors.fg);
      const cursorTop = baseline(2) - cursor.height + 5;
      ctx.fillStyle = colors.green;
      ctx.fillRect(promptEnd, cursorTop, cursor.width, cursor.height);
      box("cursor", promptEnd, cursorTop, promptEnd + cursor.width, cursorTop + cursor.height);

      return { drawn, pixels: Array.from(ctx.getImageData(0, 0, width, height).data) };
    },
    {
      image: OG_IMAGE,
      markSvg: markSvg("window", markFont),
      fonts: { sans: fonts.sans.toString("base64"), mono: fonts.mono.toString("base64") },
      strings: OG_TEXT,
      layout: OG_LAYOUT,
      colors: COLORS,
    }
  );
  assertInsideMargin(result.drawn);
  return encodePng(Uint8Array.from(result.pixels), OG_IMAGE.width, OG_IMAGE.height, {
    opaque: true,
  });
}

async function main() {
  const font = loadGeistMonoBold();
  const publicPath = (name) => join(repoRoot, "public", name);

  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  let pngs, icoImages, ogImage;
  try {
    const page = await browser.newPage();
    pngs = await rasterize(
      page,
      [
        { name: "apple-touch-icon.png", variant: "touch", size: 180, opaque: true },
        { name: "icon-192.png", variant: "window", size: 192 },
        { name: "icon-512.png", variant: "window", size: 512 },
        { name: "icon-maskable-512.png", variant: "maskable", size: 512, opaque: true },
      ],
      font
    );
    icoImages = await rasterize(
      page,
      [
        { variant: "small", size: 16 },
        { variant: "window", size: 32 },
        { variant: "window", size: 48 },
      ],
      font
    );
    ogImage = await renderOgImage(page, font);
  } finally {
    await browser.close();
  }

  writeFileSync(publicPath("icon.svg"), markSvg("small", font));
  for (const { name, png } of pngs) writeFileSync(publicPath(name), png);
  writeFileSync(publicPath("favicon.ico"), encodeIco(icoImages));
  writeFileSync(publicPath("og-image.png"), ogImage);
  console.log(
    `wrote icon.svg, favicon.ico, ${pngs.map((job) => job.name).join(", ")} and og-image.png`
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

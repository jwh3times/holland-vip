import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { metadata, viewport } from "@/app/layout";
import { hero } from "@/content/hero";
import {
  COLORS,
  GRID,
  OG_IMAGE,
  OG_TEXT,
  assertCovers,
  assertInsideMargin,
  markBounds,
} from "@/scripts/generate-icons.mjs";

// Vitest runs from the repository root; jsdom gives import.meta.url an http: scheme.
const root = process.cwd();
const publicFile = (name: string) => join(root, "public", name);

/** A token from the `.dark` block of app/globals.css, as written there. */
function darkToken(name: string) {
  const css = readFileSync(join(root, "app", "globals.css"), "utf8");
  const dark = /^ {2}\.dark\s*\{([^}]*)\}/m.exec(css)?.[1] ?? "";
  return new RegExp(`--${name}:\\s*([^;]+);`).exec(dark)?.[1];
}

describe("vector icon", () => {
  const svg = readFileSync(publicFile("icon.svg"), "utf8");

  it("draws its glyphs as outlines, so it renders the same without Geist Mono installed", () => {
    expect(svg).not.toMatch(/<text\b/);
    expect(svg).not.toMatch(/font-family|@font-face|<style\b/);
    expect(svg).not.toMatch(/\b(href|url)\s*[=(]/);
  });

  it("paints the dark Terminal panel and the dark green accent as sRGB hex", () => {
    expect(svg).not.toMatch(/oklch\(/);
    expect(svg).toContain('fill="#111317"');
    expect(svg).toContain('fill="#61da92"');
    expect(svg).not.toMatch(/#667eea|#764ba2/i);
  });

  it("goes stale loudly: it still paints the dark tokens globals.css holds today", () => {
    // The generator holds these as hex copies; changing a token means regenerating the icons.
    expect(svg).toContain(`fill="${darkToken("panel")}"`);
    expect(svg).toContain(`fill="${darkToken("fg")}"`);
    // Copied by hand: --a-green as sRGB hex (#61da92), and --dim, which only the title bar uses.
    expect(darkToken("a-green")).toBe("oklch(0.8 0.15 155)");
    expect(darkToken("dim")).toBe("#7d838c");
  });
});

describe("maskable icon geometry", () => {
  it("keeps every part of the mark inside the central 80% safe-zone circle, so no mask crops it", () => {
    // The maskable-icon spec: a platform mask may cut anything outside a circle of 40% radius.
    const centre = GRID / 2;
    const radius = 0.4 * GRID;
    const corners = markBounds("maskable").flatMap((box) => [
      [box.x0, box.y0],
      [box.x1, box.y0],
      [box.x0, box.y1],
      [box.x1, box.y1],
    ]);
    expect(corners.length).toBeGreaterThanOrEqual(5 * 4); // three dots, the `$`, the cursor
    for (const [x, y] of corners) expect(Math.hypot(x - centre, y - centre)).toBeLessThan(radius);
  });

  it("would not fit unscaled: the full-bleed touch layout puts the title-bar dots outside it", () => {
    const centre = GRID / 2;
    const farthest = Math.max(
      ...markBounds("touch").map((box) => Math.hypot(box.x0 - centre, box.y0 - centre))
    );
    expect(farthest).toBeGreaterThan(0.4 * GRID);
  });
});

/** A PNG's IHDR: size and colour type (2 is RGB with no alpha channel, 6 is RGBA). */
function pngHeader(bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(bytes.toString("latin1", 12, 16)).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] };
}

/** Decodes an 8-bit RGB or RGBA PNG to RGBA pixels, undoing every row filter the format allows. */
function decodePng(bytes: Buffer) {
  const { width, height, colorType } = pngHeader(bytes);
  const channels = colorType === 6 ? 4 : 3;
  const idat: Buffer[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") {
      idat.push(bytes.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    const up = rows[y - 1] ?? new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = up[i];
      const c = i >= channels ? up[i - channels] : 0;
      const paeth = () => {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      };
      const predictor = [0, a, b, (a + b) >> 1, filter === 4 ? paeth() : 0][filter];
      row[i] = (row[i] + predictor) & 0xff;
    }
    rows.push(row);
  }
  const pixel = (x: number, y: number) => {
    const p = rows[y].subarray(x * channels, x * channels + channels);
    return { r: p[0], g: p[1], b: p[2], a: channels === 4 ? p[3] : 255 };
  };
  return { width, height, pixel };
}

const hex = (color: string) => ({
  r: parseInt(color.slice(1, 3), 16),
  g: parseInt(color.slice(3, 5), 16),
  b: parseInt(color.slice(5, 7), 16),
});

/** Whether a pixel is within `tolerance` of a hex colour on every channel. */
const near = (p: { r: number; g: number; b: number }, color: string, tolerance: number) => {
  const c = hex(color);
  return (
    Math.abs(p.r - c.r) <= tolerance &&
    Math.abs(p.g - c.g) <= tolerance &&
    Math.abs(p.b - c.b) <= tolerance
  );
};

describe("raster icons", () => {
  const png = (name: string) => pngHeader(readFileSync(publicFile(name)));
  const panel = hex("#111317");
  const edge = hex("#323438"); // 14% white over the panel: the tile edge and title-bar divider

  it("gives iOS an opaque 180px square, since it rounds the corners itself", () => {
    expect(png("apple-touch-icon.png")).toEqual({ width: 180, height: 180, colorType: 2 });
  });

  it("gives the maskable icon an opaque full-bleed square for the platform mask to cut", () => {
    expect(png("icon-maskable-512.png")).toEqual({ width: 512, height: 512, colorType: 2 });
  });

  it("paints the maskable icon's outer ring with only the panel and its divider, so a mask crops nothing else", () => {
    // The maskable-icon spec: a platform mask may cut anything outside a circle of 40% radius.
    const { width, pixel } = decodePng(readFileSync(publicFile("icon-maskable-512.png")));
    const centre = width / 2;
    const between = (v: number, lo: number, hi: number) => v >= lo - 1 && v <= hi + 1;
    let outside = 0;
    const foreign: string[] = [];
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.hypot(x + 0.5 - centre, y + 0.5 - centre) <= 0.4 * width) continue;
        outside++;
        const { r, g, b } = pixel(x, y);
        const ok =
          between(r, panel.r, edge.r) && between(g, panel.g, edge.g) && between(b, panel.b, edge.b);
        if (!ok) foreign.push(`${x},${y} rgb(${r} ${g} ${b})`);
      }
    }
    expect(outside).toBeGreaterThan(width * width * 0.4);
    expect(foreign.slice(0, 5)).toEqual([]);
  });

  it("runs the full-bleed icons' title-bar divider to both sides, as a window's title bar does", () => {
    for (const name of ["icon-maskable-512.png", "apple-touch-icon.png"]) {
      const { width, pixel } = decodePng(readFileSync(publicFile(name)));
      const isEdge = (x: number, y: number) => near(pixel(x, y), "#323438", 2);
      const rows = Array.from({ length: width }, (_, y) => y).filter(
        (y) => isEdge(0, y) && isEdge(width - 1, y)
      );
      expect(rows.length, `${name} has no divider row touching both sides`).toBeGreaterThan(0);
    }
  });

  it("draws the any-purpose manifest icons as the dark panel tile inside transparent corners", () => {
    for (const [name, size] of [
      ["icon-192.png", 192],
      ["icon-512.png", 512],
    ] as const) {
      const icon = decodePng(readFileSync(publicFile(name)));
      expect([icon.width, icon.height]).toEqual([size, size]);
      expect(icon.pixel(0, 0).a).toBe(0);
      expect(icon.pixel(size - 1, size - 1).a).toBe(0);
      // Below the prompt and clear of the edge, the tile is bare panel.
      expect(icon.pixel(Math.round(size / 2), Math.round(size * 0.9))).toEqual({
        ...panel,
        a: 255,
      });
    }
  });

  it("packs PNG images of at least 16px and 32px into favicon.ico, each its declared size", () => {
    const ico = readFileSync(publicFile("favicon.ico"));
    expect(ico.readUInt16BE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1); // icon, not cursor
    const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
      const at = 6 + i * 16;
      const size = ico.readUInt32LE(at + 8);
      const offset = ico.readUInt32LE(at + 12);
      return { declared: ico[at] || 256, image: pngHeader(ico.subarray(offset, offset + size)) };
    });
    const sizes = entries.map((entry) => entry.declared);
    expect(sizes).toEqual(expect.arrayContaining([16, 32]));
    for (const entry of entries) {
      expect(entry.image.width).toBe(entry.declared);
      expect(entry.image.height).toBe(entry.declared);
    }
  });
});

describe("Open Graph image", () => {
  const bytes = readFileSync(publicFile("og-image.png"));
  const bg = "#0b0c0e"; // --bg, which no icon paints

  it("is an opaque 1200×630 PNG, the size the metadata declares", () => {
    expect(pngHeader(bytes)).toEqual({ width: 1200, height: 630, colorType: 2 });
    expect(OG_IMAGE).toMatchObject({ width: 1200, height: 630 });
  });

  it("paints the dark background, the panel and the green accent, and none of the old purple", () => {
    const { width, height, pixel } = decodePng(bytes);
    let background = 0;
    let panel = 0;
    let green = 0;
    const purple: string[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = pixel(x, y);
        if (near(p, bg, 0)) background++;
        if (near(p, "#111317", 0)) panel++;
        if (near(p, "#61da92", 2)) green++;
        if (near(p, "#667eea", 12) || near(p, "#764ba2", 12)) purple.push(`${x},${y}`);
      }
    }
    expect(background).toBeGreaterThan(width * height * 0.3);
    expect(panel).toBeGreaterThan(width * height * 0.1);
    expect(green).toBeGreaterThan(500);
    expect(purple.slice(0, 5)).toEqual([]);
  });

  it("keeps a margin of bare background at every edge, so a preview's crop cuts nothing", () => {
    const { width, height, pixel } = decodePng(bytes);
    const margin = OG_IMAGE.safeMargin;
    expect(margin).toBeGreaterThanOrEqual(60);
    const foreign: string[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const inside = x >= margin && x < width - margin && y >= margin && y < height - margin;
        if (!inside && !near(pixel(x, y), bg, 0)) foreign.push(`${x},${y}`);
      }
    }
    expect(foreign.slice(0, 5)).toEqual([]);
  });

  it("draws from the hero's name and `whoami` lines, so a copy edit there goes stale loudly", () => {
    const whoami = hero.terminal.script.findIndex((line) => line.text === OG_TEXT.command);
    expect(whoami, "the hero script has no `$ whoami` line").toBeGreaterThanOrEqual(0);
    expect(hero.terminal.script[whoami]).toEqual({ text: OG_TEXT.command, kind: "command" });
    expect(hero.terminal.script[whoami + 1]).toEqual({ text: OG_TEXT.output, kind: "output" });
    expect(OG_TEXT.name).toBe(hero.name);
  });

  it("is what the metadata points at, with an alt text naming what the image shows", () => {
    const og = metadata.openGraph as {
      images: { url: string; width: number; height: number; alt: string }[];
    };
    expect(og.images[0]).toMatchObject({
      url: "/og-image.png",
      width: OG_IMAGE.width,
      height: OG_IMAGE.height,
    });
    expect(og.images[0].alt).toContain(OG_TEXT.name);
    expect(og.images[0].alt).toContain(OG_TEXT.role);
    expect((metadata.twitter as { images: string[] }).images).toEqual(["/og-image.png"]);
  });

  it("goes stale loudly: it still copies the --bg and --mute tokens, which the icons do not use", () => {
    expect(darkToken("bg")).toBe(bg);
    expect(darkToken("mute")).toBe(COLORS.mute);
  });
});

describe("Open Graph image guards", () => {
  const font = (file: string) =>
    readFileSync(join(root, "node_modules", "geist", "dist", "fonts", file));

  it("finds a glyph for every character the image sets, in the font it sets it in", () => {
    expect(() =>
      assertCovers(font("geist-sans/Geist-Bold.ttf"), `${OG_TEXT.name}_`, "Geist Bold")
    ).not.toThrow();
    const mono = font("geist-mono/GeistMono-Regular.ttf");
    expect(() =>
      assertCovers(mono, `${OG_TEXT.command}${OG_TEXT.output}`, "Geist Mono")
    ).not.toThrow();
  });

  it("refuses text a font cannot set, rather than let Chromium fall back to a system font", () => {
    const mono = font("geist-mono/GeistMono-Regular.ttf");
    expect(() => assertCovers(mono, "ok \u{1F600}", "Geist Mono")).toThrow(
      /Geist Mono has no glyph for "\u{1F600}"/u
    );
  });

  it("accepts boxes that only touch the margin, and names each box that crosses it on any side", () => {
    const { width, height, safeMargin: m } = OG_IMAGE;
    const inside = { name: "inside", x0: m, y0: m, x1: width - m, y1: height - m };
    expect(() => assertInsideMargin([inside])).not.toThrow();
    for (const [side, box] of [
      ["left", { ...inside, x0: m - 1 }],
      ["top", { ...inside, y0: m - 1 }],
      ["right", { ...inside, x1: width - m + 1 }],
      ["bottom", { ...inside, y1: height - m + 1 }],
    ] as const) {
      expect(() => assertInsideMargin([inside, { ...box, name: side }]), side).toThrow(
        new RegExp(`runs into its margin: \\[\\{"name":"${side}"`)
      );
    }
  });
});

describe("web manifest", () => {
  it("paints the installed app in the viewport's dark theme colour, as the always-dark icon does", () => {
    const manifest = JSON.parse(readFileSync(publicFile("manifest.json"), "utf8")) as {
      theme_color: string;
      background_color: string;
    };
    const dark = (viewport.themeColor as { media: string; color: string }[]).find(
      (entry) => entry.media === "(prefers-color-scheme: dark)"
    )?.color;
    expect(dark).toBe("#0b0c0e");
    expect(manifest.theme_color).toBe(dark);
    expect(manifest.background_color).toBe(dark);
  });
});

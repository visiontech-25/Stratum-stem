import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Authored, NOT RUN. Source and binary-container assertions are not browser,
// image-decoding, accessibility, CSP or deployed asset evidence.
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));
const css = read("src/app/globals.css").toString("utf8");
const colours = [
  "bg",
  "surface",
  "surface-soft",
  "text",
  "muted",
  "primary",
  "primary-hover",
  "primary-ink",
  "primary-action",
  "on-primary",
  "accent",
  "border",
  "panel",
  "panel-text",
  "panel-muted",
  "focus",
  "disabled-bg",
  "disabled-text",
  "drawing",
  "drawing-secondary",
] as const;
const light = [
  "#fbfdfe",
  "#ffffff",
  "#edf6f7",
  "#24373d",
  "#506870",
  "#0991a0",
  "#096976",
  "#087e8b",
  "#087e8b",
  "#ffffff",
  "#1988bf",
  "#d3e3e7",
  "#146d80",
  "#f4fbfc",
  "#d8f2f0",
  "#086ea0",
  "#edf2f3",
  "#586b70",
  "#1676a6",
  "#087e8b",
];
const dark = [
  "#121e24",
  "#1a2b32",
  "#182a32",
  "#ecf5f7",
  "#b2cbd0",
  "#90f6f4",
  "#c7ffff",
  "#90f6f4",
  "#90f6f4",
  "#123d43",
  "#9ae7ff",
  "#35515c",
  "#1d6b81",
  "#f4fbfc",
  "#d8f2f0",
  "#86c9ed",
  "#273b44",
  "#b4cbd0",
  "#86c9ed",
  "#7dd6d4",
];
function palette(selector: string) {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start + selector.length, css.indexOf("}", start));
}
function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
function png(bytes: Buffer) {
  expect(bytes.length).toBeGreaterThan(33);
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(bytes.readUInt32BE(8)).toBe(13);
  expect(bytes.toString("ascii", 12, 16)).toBe("IHDR");
  expect(bytes.readUInt32BE(16)).toBeGreaterThan(0);
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(0);
  return bytes[25];
}

describe("private app-local organisation design", () => {
  it.each([
    [":root {", light, "light"],
    [':root:not([data-theme="light"]) {', dark, "dark"],
    [':root[data-theme="dark"] {', dark, "dark"],
  ] as const)("authors the complete %s palette", (selector, values, scheme) => {
    const block = palette(selector);
    colours.forEach((name, index) => {
      expect(block).toContain(`--color-${name}: ${values[index]};`);
    });
    expect(block).toContain(`color-scheme: ${scheme};`);
  });

  it("guards system dark and retains independent immutable-token imports", () => {
    expect(css).toContain(
      '@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"])',
    );
    expect(css).toContain('@import "../../contracts/v0.1.0/tokens.css";');
    expect(css).not.toMatch(/stratum-stem|https?:\/\//);
    expect(css).toContain("font-family: var(--font-body)");
    expect(css).toContain("font-family: var(--font-display)");
    expect(css).toContain("background: var(--color-primary-action)");
    expect(css).toContain("color: var(--color-primary-ink)");
    expect(css).toContain("--watermark-opacity: 0.1");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("env(safe-area-inset-left, 0px)");
    expect(css).toContain("env(safe-area-inset-right, 0px)");
  });

  it.each([{ values: light }, { values: dark }])(
    "defines readable text/action/focus colour pairs",
    ({ values }) => {
      const p = Object.fromEntries(colours.map((name, index) => [name, values[index]]));
      for (const surface of [p.bg, p.surface, p["surface-soft"]]) {
        expect(contrast(p.text, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.muted, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.focus, surface)).toBeGreaterThanOrEqual(3);
      }
      expect(contrast(p["primary-ink"], p.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p["primary-hover"], p["surface-soft"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p["on-primary"], p["primary-action"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p["on-primary"], p["primary-hover"])).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("uses only the independently served supplied symbol and textual organisation name", () => {
    const brand = read("src/components/brand.tsx").toString("utf8");
    expect(brand).toMatch(/<picture>\s*<img\b/);
    expect(brand).not.toContain('from "next/image"');
    expect(brand).toContain('src="/brand/stratum-symbol.png"');
    expect(brand).toContain('alt=""');
    expect(brand).toContain("width={56}");
    expect(brand).toContain("height={56}");
    expect(brand).toContain("Engineering Studio & Academy");
    expect(brand).toContain("Stratum");
    expect(brand).toContain(">Stem</span>");
    expect(brand).not.toMatch(/<svg|https?:\/\/|\.\.\//);
  });

  it.each(["public/brand/stratum-symbol.png", "src/app/icon.png", "src/app/apple-icon.png"])(
    "has a local PNG container at %s",
    (path) => {
      expect([2, 6]).toContain(png(read(path)));
    },
  );

  it("has bounded ICO image entries and guards embedded PNG alpha format", () => {
    const bytes = read("src/app/favicon.ico");
    expect(bytes.readUInt16LE(0)).toBe(0);
    expect(bytes.readUInt16LE(2)).toBe(1);
    const count = bytes.readUInt16LE(4);
    expect(count).toBeGreaterThan(0);
    expect(bytes.length).toBeGreaterThanOrEqual(6 + count * 16);
    for (let index = 0; index < count; index += 1) {
      const entry = 6 + index * 16;
      const size = bytes.readUInt32LE(entry + 8);
      const offset = bytes.readUInt32LE(entry + 12);
      expect(size).toBeGreaterThan(0);
      expect(offset).toBeGreaterThanOrEqual(6 + count * 16);
      expect(offset + size).toBeLessThanOrEqual(bytes.length);
      const image = bytes.subarray(offset, offset + size);
      if (image[0] === 137) expect(png(image)).toBe(6);
      else {
        expect(image.length).toBeGreaterThanOrEqual(40);
        expect(image.readUInt32LE(0)).toBeGreaterThanOrEqual(40);
      }
    }
  });
});

// A fallback face for every weight and style a family declares, each fitted
// to its own file; a family of one face keeps the rule 1.x wrote, byte for byte.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FALLBACK_FACES, FALLBACK_VARIANTS, fallbackOverrides, fallbackVariant, readFontMetrics } from "../src/font-metrics";
import { fontStack } from "../src/fonts";
import { fallbackFaces, planFonts } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const bytesOf = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const REGULAR = bytesOf("inter-latin-400-normal.woff2");
const BOLD = bytesOf("inter-latin-700-normal.woff2");
const ITALIC = bytesOf("literata-latin-400-italic.woff2");
const VARIABLE = bytesOf("newsreader-latin-wght-normal.woff2");
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

const app = (files: Record<string, Uint8Array>) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-fit-"));
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return dir;
};
const fallbackRules = (css: string) => css.split("\n").filter((line) => line.includes(" Fallback';"));

describe("the fallback faces of a family", () => {
  test("one face: the one rule of 1.x, with no weight and no style", async () => {
    const dir = app({ "a.woff2": REGULAR, "v.woff2": VARIABLE });
    try {
      const o = fallbackOverrides(readFontMetrics(REGULAR), "Arial");
      const plan = await planFonts([{ family: "Inter", src: [{ path: "a.woff2", weight: 400 }] }], dir);
      expect(fallbackRules(plan.css)).toEqual([
        `@font-face{font-family:'Inter Fallback';src:local('Arial'),local('ArialMT'),local('Liberation Sans'),local('Arimo');ascent-override:${pct(o.ascent)};descent-override:${pct(o.descent)};line-gap-override:${pct(o.lineGap)};size-adjust:${pct(o.sizeAdjust)}}`,
      ]);
      // one variable file is one face, and so are its subsets
      const variable = await planFonts([{ family: "News", src: [{ path: "v.woff2", weight: "200 800", unicodeRange: "U+0000-00FF" }, { path: "a.woff2", weight: "200 800", unicodeRange: "U+0100-017F" }], fallback: ["serif"] }], dir);
      expect(fallbackRules(variable.css)).toHaveLength(1);
      expect(fallbackRules(variable.css)[0]).not.toContain("font-weight");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("several faces: one fallback each, fitted to its own file, in the system face's own bold and italic", async () => {
    const dir = app({ "r.woff2": REGULAR, "b.woff2": BOLD, "i.woff2": ITALIC });
    try {
      const plan = await planFonts(
        [{ family: "Text", src: [{ path: "r.woff2", weight: 400 }, { path: "b.woff2", weight: 700 }, { path: "i.woff2", weight: 400, style: "italic" }, { path: "i.woff2", weight: 700, style: "italic" }] }],
        dir,
      );
      const rules = fallbackRules(plan.css);
      expect(rules).toHaveLength(4);
      const r = fallbackOverrides(readFontMetrics(REGULAR), "Arial");
      const b = fallbackOverrides(readFontMetrics(BOLD), "Arial", "bold");
      const i = fallbackOverrides(readFontMetrics(ITALIC), "Arial", "italic");
      const bi = fallbackOverrides(readFontMetrics(ITALIC), "Arial", "boldItalic");
      expect(rules[0]).toBe(`@font-face{font-family:'Text Fallback';font-style:normal;font-weight:400;src:local('Arial'),local('ArialMT'),local('Liberation Sans'),local('Arimo');ascent-override:${pct(r.ascent)};descent-override:${pct(r.descent)};line-gap-override:${pct(r.lineGap)};size-adjust:${pct(r.sizeAdjust)}}`);
      expect(rules[1]).toContain(`font-style:normal;font-weight:700;src:local('Arial Bold'),local('Arial-BoldMT'),local('Liberation Sans Bold'),local('Arimo Bold');`);
      expect(rules[1]).toContain(`size-adjust:${pct(b.sizeAdjust)}`);
      expect(rules[2]).toContain(`font-style:italic;font-weight:400;src:local('Arial Italic'),`);
      expect(rules[2]).toContain(`size-adjust:${pct(i.sizeAdjust)}`);
      expect(rules[3]).toContain(`font-style:italic;font-weight:700;src:local('Arial Bold Italic'),`);
      expect(rules[3]).toContain(`size-adjust:${pct(bi.sizeAdjust)}`);
      // the bold is fitted to the bold file: wider letters against a wider system bold
      expect(b.sizeAdjust).not.toBe(r.sizeAdjust);
      // the names an app wrote against 1.x are the ones it still has: one family in the stack, one class, one variable
      expect(fontStack({ family: "Text", src: [] })).toBe("'Text', 'Text Fallback', sans-serif");
      expect(plan.css).toContain(":root{--font-text:'Text', 'Text Fallback', sans-serif}");
      expect(plan.css).toContain(".font-text{font-family:var(--font-text)}");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a weight range is a variable font, fitted in the regular cut; 600 and up is the bold", () => {
    const m = readFontMetrics(REGULAR);
    const faces = fallbackFaces(
      { family: "X", fallback: ["serif"], src: [{ path: "a", weight: "600 900" }, { path: "b", weight: 600 }, { path: "c", weight: 500 }] },
      [m, m, m],
    );
    expect(faces[0]).toContain("font-weight:600 900;src:local('Times New Roman'),");
    expect(faces[1]).toContain("font-weight:600;src:local('Times New Roman Bold'),");
    expect(faces[2]).toContain("font-weight:500;src:local('Times New Roman'),");
    expect(fallbackFaces({ family: "X", adjustFallback: false, src: [{ path: "a" }, { path: "b", weight: 700 }] }, [m, m])).toEqual([]);
  });

  test("every cut of every system face has a width and four names", () => {
    for (const face of Object.keys(FALLBACK_FACES) as (keyof typeof FALLBACK_FACES)[]) {
      for (const variant of ["regular", "bold", "italic", "boldItalic"] as const) {
        const v = fallbackVariant(face, variant);
        expect(v.avgWidth).toBeGreaterThan(700);
        expect(v.unitsPerEm).toBe(2048);
        expect(v.local).toHaveLength(4);
        for (const name of v.local) expect(name).toMatch(/^[A-Za-z -]+$/);
      }
      expect(Object.keys(FALLBACK_VARIANTS[face])).toEqual(["bold", "italic", "boldItalic"]);
    }
    // a monospace is as wide in every cut
    expect(fallbackVariant("Courier New", "bold").avgWidth).toBe(FALLBACK_FACES["Courier New"].avgWidth);
  });
});

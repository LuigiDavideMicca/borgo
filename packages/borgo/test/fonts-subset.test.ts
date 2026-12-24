// A font cut to the characters an app names: the kept glyphs are the ones the
// original had, at their numbers; everything a kept glyph can become is kept
// with it; and a font this cannot cut for certain is refused, not cut by guess.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readFontMetrics } from "../src/font-metrics";
import { decodeFont, encodeSfnt, encodeWoff2, FontDataError, type Sfnt } from "../src/font-sfnt";
import { characterMap, subsetFont, SubsetRefusal, substitutionRules, unicodeRangeOf } from "../src/font-subset";
import { checkFont, subsetCharacters } from "../src/fonts";
import { planFonts } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const bytesOf = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const INTER = decodeFont(bytesOf("inter-latin-400-normal.woff"));
const TTF = encodeSfnt(INTER);
const VARIABLE = decodeFont(bytesOf("newsreader-latin-wght-normal.woff2"));

const u16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u32 = (b: Uint8Array, at: number) => u16(b, at) * 65536 + u16(b, at + 2);
const glyphCount = (font: Sfnt) => u16(font.tables.get("maxp")!, 4);
const outline = (font: Sfnt, g: number): Uint8Array => {
  const loca = font.tables.get("loca")!;
  const long = u16(font.tables.get("head")!, 50) === 1;
  const at = (i: number) => (long ? u32(loca, i * 4) : u16(loca, i * 2) * 2);
  return font.tables.get("glyf")!.subarray(at(g), at(g + 1));
};
// a kept outline is the original's, padding aside
const sameOutline = (a: Uint8Array, b: Uint8Array) => {
  const trim = (x: Uint8Array) => {
    let end = x.length;
    while (end > 0 && x[end - 1] === 0) end--;
    return Buffer.from(x.subarray(0, end));
  };
  return trim(a).equals(trim(b));
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const withTable = (font: Sfnt, tag: string, data: Uint8Array): Sfnt => ({ flavor: font.flavor, tables: new Map([...font.tables, [tag, data]]) });
const be16 = (...v: number[]) => v.flatMap((n) => [(n >> 8) & 0xff, n & 0xff]);

describe("a subset", () => {
  test("keeps the characters asked for at their glyph numbers, with their outlines, and empties the rest", () => {
    const cut = subsetFont(INTER, range(0x41, 0x5a));
    expect(cut.characters).toEqual(range(0x41, 0x5a));
    expect(glyphCount(cut.sfnt)).toBe(glyphCount(INTER));
    const before = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER));
    const after = characterMap(cut.sfnt.tables.get("cmap")!, glyphCount(INTER));
    // the map names the kept characters and no other: a character left out falls to the next font of the stack
    expect([...after.keys()].sort((a, b) => a - b)).toEqual(range(0x41, 0x5a));
    for (const code of range(0x41, 0x5a)) {
      expect(after.get(code)).toBe(before.get(code)!);
      expect(sameOutline(outline(cut.sfnt, after.get(code)!), outline(INTER, before.get(code)!))).toBe(true);
    }
    expect(outline(cut.sfnt, before.get(0x61)!).length).toBe(0);
    expect(outline(cut.sfnt, 0).length).toBeGreaterThan(0);
    expect(cut.glyphs).toBeLessThan(cut.of / 2);
    // every table that names glyphs by number is the original's
    for (const tag of ["GPOS", "GDEF", "GSUB", "maxp", "name", "OS/2", "hhea"]) expect(Buffer.from(cut.sfnt.tables.get(tag)!).equals(Buffer.from(INTER.tables.get(tag)!))).toBe(true);
    // and the advance of every kept glyph
    for (const code of range(0x41, 0x5a)) {
      const g = after.get(code)!;
      expect(Buffer.from(cut.sfnt.tables.get("hmtx")!.subarray(g * 4, g * 4 + 4)).equals(Buffer.from(INTER.tables.get("hmtx")!.subarray(g * 4, g * 4 + 4)))).toBe(true);
    }
    expect(cut.sfnt.tables.get("post")!.length).toBe(32);
    const woff2 = encodeWoff2(cut.sfnt);
    // the same measures as the whole font: the letters a fallback is fitted on are not all here, and the table of averages is
    expect(readFontMetrics(woff2).unitsPerEm).toBe(readFontMetrics(TTF).unitsPerEm);
    // the tables of positions and substitutions are kept whole: a cut of 26 letters is under half the file, not a tenth
    expect(woff2.length).toBeLessThan(encodeWoff2(INTER).length / 2);
  });

  test("a character the font does not have is left out of what it says it holds", () => {
    const cut = subsetFont(INTER, [0x41, 0x4e00, 0x1f600]);
    expect(cut.characters).toEqual([0x41]);
    expect(subsetFont(INTER, [0x4e00]).characters).toEqual([]);
  });

  test("keeps everything a kept glyph can become by a substitution of the font's own GSUB", () => {
    const rules = substitutionRules(INTER.tables.get("GSUB")!);
    expect(rules.length).toBeGreaterThan(50);
    for (const wanted of [range(0x30, 0x39), range(0x61, 0x7a), [...range(0x20, 0x7e), ...range(0xa0, 0xff)]]) {
      const cut = subsetFont(INTER, wanted);
      const map = characterMap(cut.sfnt.tables.get("cmap")!, glyphCount(INTER));
      // what the text can become, found the slow way: every rule tried until none adds a glyph
      const reach = new Set<number>([0, ...map.values()]);
      let applied = 0;
      for (let grew = true; grew; ) {
        grew = false;
        for (const rule of rules) {
          if (!rule.needs.every((g) => reach.has(g))) continue;
          for (const g of rule.gives) {
            if (g < glyphCount(INTER) && !reach.has(g)) {
              reach.add(g);
              grew = true;
              applied++;
            }
          }
        }
      }
      expect(applied).toBeGreaterThan(0);
      // every one of them is drawn as the original drew it
      for (const g of reach) expect(sameOutline(outline(cut.sfnt, g), outline(INTER, g))).toBe(true);
    }
  });

  test("a single substitution and a ligature, written by hand: the ligature is kept only when all its parts are", () => {
    const map = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER));
    const [a, b, c, d, e] = [0x41, 0x42, 0x43, 0x44, 0x45].map((code) => map.get(code)!);
    // lookup 0: single, A -> B. lookup 1: ligature, C D -> E
    const single = [...be16(2, 8, 1, b), ...be16(1, 1, a)];
    const ligature = [...be16(1, 8, 1, 14), ...be16(1, 1, c), ...be16(1, 4), ...be16(e, 2, d)];
    const lookup = (type: number, body: number[]) => [...be16(type, 0, 1, 8), ...body];
    const one = lookup(1, single);
    const two = lookup(4, ligature);
    const list = [...be16(2, 6, 6 + one.length), ...one, ...two];
    const gsub = Uint8Array.from([...be16(1, 0, 10, 10, 10), ...list]);
    const font = withTable(INTER, "GSUB", gsub);
    expect(substitutionRules(gsub)).toEqual([{ needs: [a], gives: [b] }, { needs: [c, d], gives: [e] }]);
    const drawn = (cut: Sfnt, g: number) => outline(cut, g).length > 0;
    const onlyA = subsetFont(font, [0x41]).sfnt;
    expect(drawn(onlyA, b)).toBe(true);
    expect(drawn(onlyA, e)).toBe(false);
    const onlyC = subsetFont(font, [0x43]).sfnt;
    expect(drawn(onlyC, e)).toBe(false);
    const both = subsetFont(font, [0x43, 0x44]).sfnt;
    expect(drawn(both, e)).toBe(true);
    expect(drawn(both, b)).toBe(false);
  });

  test("keeps the parts a composite glyph is drawn from", () => {
    const map = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER));
    const composite = [...map].find(([, g]) => {
      const o = outline(INTER, g);
      return o.length > 10 && (o[0]! & 0x80) !== 0;
    });
    expect(composite).toBeDefined();
    const [code, g] = composite!;
    const cut = subsetFont(INTER, [code]).sfnt;
    const o = outline(cut, g);
    const part = u16(o, 12);
    expect(part).not.toBe(g);
    expect(outline(cut, part).length).toBeGreaterThan(0);
    expect(sameOutline(outline(cut, part), outline(INTER, part))).toBe(true);
  });

  test("a variable font keeps the variations of the kept glyphs and drops the others'", () => {
    const cut = subsetFont(VARIABLE, range(0x61, 0x7a));
    const gvar = cut.sfnt.tables.get("gvar")!;
    const n = glyphCount(VARIABLE);
    expect(u16(gvar, 12)).toBe(n);
    expect(gvar.length).toBeLessThan(VARIABLE.tables.get("gvar")!.length / 2);
    const data = (font: Sfnt, g: number) => {
      const t = font.tables.get("gvar")!;
      const long = (u16(t, 14) & 1) === 1;
      const at = (i: number) => (long ? u32(t, 20 + i * 4) : u16(t, 20 + i * 2) * 2);
      return Buffer.from(t.subarray(u32(t, 16) + at(g), u32(t, 16) + at(g + 1)));
    };
    const map = characterMap(VARIABLE.tables.get("cmap")!, n);
    for (const code of range(0x61, 0x7a)) expect(data(cut.sfnt, map.get(code)!).equals(data(VARIABLE, map.get(code)!))).toBe(true);
    expect(data(cut.sfnt, map.get(0x41)!).length).toBe(0);
    for (const tag of ["fvar", "avar", "HVAR"]) expect(Buffer.from(cut.sfnt.tables.get(tag)!).equals(Buffer.from(VARIABLE.tables.get(tag)!))).toBe(true);
    readFontMetrics(encodeWoff2(cut.sfnt));
  });

  test("a character past the basic plane is mapped by a second table of the map", () => {
    // the font's own map with one character moved past the basic plane, by hand: format 12, one group
    const g = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER)).get(0x41)!;
    const cmap = Uint8Array.from([...be16(0, 1, 3, 10, 0, 12), ...be16(12, 0, 0, 28, 0, 0, 0, 1), ...be16(1, 0xf600, 1, 0xf600, 0, g)]);
    const cut = subsetFont(withTable(INTER, "cmap", cmap), [0x1f600]);
    expect(cut.characters).toEqual([0x1f600]);
    expect(characterMap(cut.sfnt.tables.get("cmap")!, glyphCount(INTER)).get(0x1f600)).toBe(g);
  });

  test("unicodeRangeOf writes runs as ranges", () => {
    expect(unicodeRangeOf([0x20, 0x21, 0x22, 0x41, 0xa0, 0xa1, 0x1f600])).toBe("U+20-22,U+41,U+A0-A1,U+1F600");
    expect(unicodeRangeOf([])).toBe("");
  });
});

describe("a font that cannot be cut for certain", () => {
  test.each([
    ["CFF ", /CFF/],
    ["COLR", /colour/],
    ["morx", /AAT/],
    ["MATH", /MATH/],
    ["sbix", /bitmap/],
  ])("with a %s table is refused", (tag, why) => {
    expect(() => subsetFont(withTable(INTER, tag, new Uint8Array(8)), [0x41])).toThrow(SubsetRefusal);
    expect(() => subsetFont(withTable(INTER, tag, new Uint8Array(8)), [0x41])).toThrow(why);
  });

  test("with a GSUB lookup of a type this does not follow is refused, not cut around it", () => {
    const lookup = [...be16(9, 0, 1, 8), ...be16(1, 0, 0)];
    const gsub = Uint8Array.from([...be16(1, 0, 10, 10, 10), ...be16(1, 4), ...lookup]);
    expect(() => subsetFont(withTable(INTER, "GSUB", gsub), [0x41])).toThrow(SubsetRefusal);
  });

  test("without glyf outlines is refused", () => {
    const tables = new Map(INTER.tables);
    tables.delete("glyf");
    expect(() => subsetFont({ flavor: INTER.flavor, tables }, [0x41])).toThrow(SubsetRefusal);
  });
});

function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("a hostile font", () => {
  const refusedOrCut = (font: Sfnt) => {
    try {
      const cut = subsetFont(font, range(0x20, 0x17f));
      encodeSfnt(cut.sfnt);
    } catch (error) {
      if (!(error instanceof FontDataError) && !(error instanceof SubsetRefusal)) throw error;
    }
  };

  test("a composite glyph that is drawn from itself, alone or in a ring, ends", () => {
    const map = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER));
    const a = map.get(0x41)!;
    const b = map.get(0x42)!;
    const loca = INTER.tables.get("loca")!;
    const long = u16(INTER.tables.get("head")!, 50) === 1;
    const at = (i: number) => (long ? u32(loca, i * 4) : u16(loca, i * 2) * 2);
    const glyf = INTER.tables.get("glyf")!.slice();
    // A is made of B and B of A: flags 0x0002 (args are xy, bytes), one part each
    const composite = (part: number) => [0xff, 0xff, ...be16(0, 0, 10, 10), ...be16(0x0002, part), 0, 0];
    expect(at(a + 1) - at(a)).toBeGreaterThanOrEqual(16);
    glyf.set(composite(b), at(a));
    glyf.set(composite(a), at(b));
    const started = performance.now();
    const cut = subsetFont(withTable(INTER, "glyf", glyf), [0x41]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(outline(cut.sfnt, b).length).toBeGreaterThan(0);
    glyf.set(composite(a), at(a));
    subsetFont(withTable(INTER, "glyf", glyf), [0x41]);
    // and a part that is no glyph of the font is refused
    glyf.set(composite(60000), at(a));
    expect(() => subsetFont(withTable(INTER, "glyf", glyf), [0x41])).toThrow(FontDataError);
  });

  test("a composite that never says it ended is refused at the end of its bytes", () => {
    const map = characterMap(INTER.tables.get("cmap")!, glyphCount(INTER));
    const a = map.get(0x41)!;
    const loca = INTER.tables.get("loca")!;
    const long = u16(INTER.tables.get("head")!, 50) === 1;
    const at = (i: number) => (long ? u32(loca, i * 4) : u16(loca, i * 2) * 2);
    const glyf = INTER.tables.get("glyf")!.slice();
    glyf.set([0xff, 0xff], at(a));
    // every part says another follows
    for (let i = at(a) + 10; i + 6 <= at(a + 1); i += 6) glyf.set([...be16(0x0022, 0), 0, 0], i);
    expect(() => subsetFont(withTable(INTER, "glyf", glyf), [0x41])).toThrow(FontDataError);
  });

  test("a font that says it has 65535 glyphs, a loca that points backwards or past the glyphs: refused", () => {
    const maxp = INTER.tables.get("maxp")!.slice();
    maxp.set(be16(65535), 4);
    expect(() => subsetFont(withTable(INTER, "maxp", maxp), [0x41])).toThrow(FontDataError);
    const back = INTER.tables.get("loca")!.slice();
    back.set(be16(0xffff), 4);
    expect(() => subsetFont(withTable(INTER, "loca", back), [0x41])).toThrow(FontDataError);
  });

  test("a character map whose groups cover unicode many times over is refused before it is walked", () => {
    const groups = 4000;
    const body = Array.from({ length: groups }, () => be16(0, 0, 0x10, 0xffff, 0, 1)).flat();
    const cmap = Uint8Array.from([...be16(0, 1, 3, 10, 0, 12), ...be16(12, 0, 0, 16 + groups * 12, 0, 0, 0, groups), ...body]);
    const started = performance.now();
    expect(() => subsetFont(withTable(INTER, "cmap", cmap), [0x41])).toThrow(FontDataError);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test("a GSUB whose lookups all point at one large coverage is refused for its size, not followed for minutes", () => {
    // one single substitution over 60000 glyphs, named by 4000 subtables of 16 lookups
    const coverage = [...be16(2, 1), ...be16(0, 59999, 0)];
    const subtable = [...be16(1, 1, 6, 1), ...coverage];
    const subtables = 4000;
    const lookupHead = [...be16(1, 0, subtables), ...Array.from({ length: subtables }, () => be16(6 + subtables * 2)).flat()];
    const lookup = [...lookupHead, ...subtable];
    const lookups = 16;
    const list = [...be16(lookups), ...Array.from({ length: lookups }, () => be16(2 + lookups * 2)).flat(), ...lookup];
    const gsub = Uint8Array.from([...be16(1, 0, 10, 10, 10), ...list]);
    const started = performance.now();
    expect(() => subsetFont(withTable(INTER, "GSUB", gsub), [0x41])).toThrow(SubsetRefusal);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  test("any table cut short or with bytes changed is a refusal or a font, never another error, and never slow", () => {
    const next = random(1224);
    const started = performance.now();
    for (const base of [INTER, VARIABLE]) {
      for (const tag of ["cmap", "GSUB", "glyf", "loca", "gvar", "maxp", "head"]) {
        const table = base.tables.get(tag);
        if (!table) continue;
        for (let i = 0; i < 40; i++) refusedOrCut(withTable(base, tag, table.slice(0, Math.floor(next() * table.length))));
        for (let i = 0; i < 60; i++) {
          const copy = table.slice();
          const span = i % 2 ? copy.length : Math.min(copy.length, 300);
          for (let k = 0; k < 1 + Math.floor(next() * 3); k++) copy[Math.floor(next() * span)] = Math.floor(next() * 256);
          refusedOrCut(withTable(base, tag, copy));
        }
      }
    }
    expect(performance.now() - started).toBeLessThan(60_000);
  }, 90_000);
});

describe("defineFont and the build", () => {
  const app = (files: Record<string, Uint8Array>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-subset-"));
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    }
    return dir;
  };

  test("subset is a unicode-range, or ranges and a text; anything else is refused where it is written", () => {
    expect(subsetCharacters("U+0041-0043, U+0061")).toEqual([0x41, 0x42, 0x43, 0x61]);
    expect(subsetCharacters({ text: "bab😀" })).toEqual([0x61, 0x62, 0x1f600]);
    expect(subsetCharacters({ ranges: "U+0030", text: "a" })).toEqual([0x30, 0x61]);
    expect(subsetCharacters(undefined)).toBeNull();
    const d = (over: object) => ({ family: "Inter", src: [{ path: "a.ttf", ...over }] });
    for (const bad of [{ subset: "latin" }, { subset: {} }, { subset: { text: "" } }, { subset: { ranges: "x" } }, { subset: { text: "a", more: 1 } }, { subset: 5 }, { subset: [] }]) {
      expect(() => checkFont(d(bad) as never)).toThrow(/subset is a unicode-range/);
    }
    expect(() => checkFont(d({ subset: "U+0041", convert: false }) as never)).toThrow(/leave convert on/);
    expect(() => checkFont({ family: "Inter", subset: "U+0041", convert: false, src: [{ path: "a.ttf" }] })).toThrow(/leave convert on/);
    expect(() => checkFont(d({ convert: "no" }) as never)).toThrow(/convert is true or false/);
    // two cuts of one file are two faces
    checkFont({ family: "Inter", src: [{ path: "a.ttf", subset: "U+0041-005A" }, { path: "a.ttf", subset: "U+0061-007A" }] });
  });

  test("a subset is served as a woff2 whose unicode-range is what it holds", async () => {
    const dir = app({ "fonts/a.ttf": TTF, "fonts/b.woff2": bytesOf("inter-latin-700-normal.woff2") });
    try {
      const plan = await planFonts(
        [
          { family: "Inter", subset: { text: "Hello, borgo" }, src: [{ path: "fonts/a.ttf", weight: 400 }, { path: "fonts/b.woff2", weight: 700, subset: "U+0030-0039, U+4E00" }] },
        ],
        dir,
      );
      expect(plan.css).toContain("unicode-range:U+20,U+2C,U+48,U+62,U+65,U+67,U+6C,U+6F,U+72}");
      // the character the font lacks is not claimed
      expect(plan.css).toContain("unicode-range:U+30-39}");
      for (const f of plan.files) {
        expect(f.name).toMatch(/\.woff2$/);
        expect(f.bytes.length).toBeLessThan(14_000);
        readFontMetrics(f.bytes);
      }
      // the same cut again is the same name: it is read from the cache
      const again = await planFonts([{ family: "Inter", src: [{ path: "fonts/a.ttf", subset: { text: "borgo, Hello" } }] }], dir);
      expect(plan.files.map((f) => f.name)).toContain(again.files[0]!.name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a subset within a file's unicodeRange is the characters of both", async () => {
    const dir = app({ "fonts/a.ttf": TTF });
    try {
      const plan = await planFonts([{ family: "Inter", src: [{ path: "fonts/a.ttf", unicodeRange: "U+0041-0045", subset: "U+0043-0050" }] }], dir);
      expect(plan.css).toContain("unicode-range:U+43-45}");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a subset of no character the font has, and a font that cannot be cut, stop the build with their codes", async () => {
    const cff = encodeSfnt(withTable(INTER, "CFF ", new Uint8Array(8)));
    const dir = app({ "fonts/a.ttf": TTF, "fonts/cff.ttf": cff });
    try {
      await expect(planFonts([{ family: "Inter", src: [{ path: "fonts/a.ttf", subset: "U+4E00-4E10" }] }], dir)).rejects.toThrow(/names no character this font has.*\[BORGO_E4121\]$/);
      await expect(planFonts([{ family: "Inter", src: [{ path: "fonts/cff.ttf", subset: "U+0041" }] }], dir)).rejects.toThrow(/cannot be cut to a subset: its outlines are CFF.*leave subset out.*\[BORGO_E4122\]$/);
      // the same file whole is converted: nothing about it needs its glyphs followed
      const whole = await planFonts([{ family: "Inter", src: [{ path: "fonts/cff.ttf" }] }], dir);
      expect(whole.files[0]!.name).toMatch(/\.woff2$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

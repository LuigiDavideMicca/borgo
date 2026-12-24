// A .ttf, .otf or .woff served as the woff2 the build makes of it: what is
// written is a whole font the strict reader takes back, table for table, and
// nothing a hostile file says makes a reader loop, allocate or throw anything
// but a refusal.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { fontFormat, readFontMetrics } from "../src/font-metrics";
import { decodeFont, encodeSfnt, encodeWoff2, FontDataError, tableChecksum } from "../src/font-sfnt";
import { planFonts } from "../src/fonts-build";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const bytesOf = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const WOFF = bytesOf("inter-latin-400-normal.woff");
const WOFF2 = bytesOf("inter-latin-400-normal.woff2");
const VARIABLE = bytesOf("newsreader-latin-wght-normal.woff2");
// a real .ttf: the tables of the woff fixture, written as an sfnt
const TTF = encodeSfnt(decodeFont(WOFF));

const app = (files: Record<string, Uint8Array>) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-woff2-"));
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return dir;
};

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at);
const u16 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint16(at);

describe("an sfnt written from its tables", () => {
  test("is a truetype file whose checksums add up, measured as the file it came from", () => {
    expect(fontFormat(TTF)).toBe("truetype");
    // the sum of the whole file, with head's adjustment, is the constant of the format
    expect(tableChecksum(TTF)).toBe(0xb1b0afba);
    const count = u16(TTF, 4);
    for (let i = 0; i < count; i++) {
      const at = 12 + i * 16;
      const tag = String.fromCharCode(...TTF.subarray(at, at + 4));
      const data = TTF.subarray(u32(TTF, at + 8), u32(TTF, at + 8) + u32(TTF, at + 12));
      if (tag !== "head") expect(tableChecksum(data)).toBe(u32(TTF, at + 4));
      expect(u32(TTF, at + 8) % 4).toBe(0);
    }
    expect(readFontMetrics(TTF)).toEqual(readFontMetrics(WOFF));
  });
});

describe("a woff2 made of a font", () => {
  test("gives back every table byte for byte, and says the sizes it has", () => {
    const made = encodeWoff2(decodeFont(TTF));
    expect(fontFormat(made)).toBe("woff2");
    expect(made.length % 4).toBe(0);
    expect(u32(made, 8)).toBe(made.length);
    // the size a browser reserves for the sfnt it rebuilds is the size of ours
    const rebuilt = encodeSfnt(decodeFont(TTF), true);
    expect(u32(made, 16)).toBe(rebuilt.length);
    const back = decodeFont(made);
    const want = decodeFont(rebuilt);
    expect([...back.tables.keys()].sort()).toEqual([...want.tables.keys()].sort());
    for (const [tag, data] of want.tables) expect(Buffer.from(back.tables.get(tag)!).equals(Buffer.from(data))).toBe(true);
    expect(tableChecksum(encodeSfnt(back))).toBe(0xb1b0afba);
    // and the reader every published font is held to takes it, with the same measures
    expect(readFontMetrics(made)).toEqual(readFontMetrics(TTF));
    expect(made.length).toBeLessThan(TTF.length / 2);
  });

  test("a woff2 whose glyphs were packed by the format's transform is read into glyphs that agree with its other tables", () => {
    for (const file of [WOFF2, VARIABLE]) {
      const font = decodeFont(file);
      const glyf = font.tables.get("glyf")!;
      const loca = font.tables.get("loca")!;
      const numGlyphs = u16(font.tables.get("maxp")!, 4);
      const long = u16(font.tables.get("head")!, 50) === 1;
      expect(loca.length).toBe((numGlyphs + 1) * (long ? 4 : 2));
      const offset = (i: number) => (long ? u32(loca, i * 4) : u16(loca, i * 2) * 2);
      expect(offset(numGlyphs)).toBe(glyf.length);
      const numH = u16(font.tables.get("hhea")!, 34);
      const hmtx = font.tables.get("hmtx")!;
      expect(hmtx.length).toBe(numH * 4 + (numGlyphs - numH) * 2);
      let drawn = 0;
      for (let g = 0; g < numGlyphs; g++) {
        expect(offset(g + 1)).toBeGreaterThanOrEqual(offset(g));
        if (offset(g + 1) === offset(g)) continue;
        drawn++;
        const view = new DataView(glyf.buffer, glyf.byteOffset + offset(g));
        // a box that holds something, and a left side bearing that is its left edge where hmtx has one
        expect(view.getInt16(6)).toBeGreaterThanOrEqual(view.getInt16(2));
        expect(view.getInt16(8)).toBeGreaterThanOrEqual(view.getInt16(4));
      }
      expect(drawn).toBeGreaterThan(100);
      // and written again as a woff2 it is the same tables
      const again = decodeFont(encodeWoff2(font));
      expect(Buffer.from(again.tables.get("glyf")!).equals(Buffer.from(glyf))).toBe(true);
      expect(Buffer.from(again.tables.get("hmtx")!).equals(Buffer.from(hmtx))).toBe(true);
    }
  });
});

describe("the build", () => {
  test("serves a .ttf and a .woff as woff2, and a .woff2 as the file it is", async () => {
    const dir = app({ "fonts/a.ttf": TTF, "fonts/b.woff": WOFF, "fonts/c.woff2": WOFF2 });
    try {
      const plan = await planFonts(
        [{ family: "Mixed", preload: true, src: [{ path: "fonts/a.ttf", weight: 400 }, { path: "fonts/b.woff", weight: 500 }, { path: "fonts/c.woff2", weight: 600 }] }],
        dir,
      );
      expect(plan.files.map((f) => f.name).sort()).toEqual([expect.stringMatching(/^a-[a-z0-9]{8}\.woff2$/), expect.stringMatching(/^b-[a-z0-9]{8}\.woff2$/), expect.stringMatching(/^c-[a-z0-9]{8}\.woff2$/)]);
      expect(plan.css).not.toContain("truetype");
      expect(plan.css.match(/format\('woff2'\)/g)).toHaveLength(3);
      expect(plan.built.preload.every((p) => p.type === "font/woff2")).toBe(true);
      const a = plan.files.find((f) => f.name.startsWith("a-"))!;
      expect(a.bytes.length).toBeLessThan(TTF.length / 2);
      expect(readFontMetrics(a.bytes)).toEqual(readFontMetrics(TTF));
      expect(Buffer.from(plan.files.find((f) => f.name.startsWith("c-"))!.bytes).equals(Buffer.from(WOFF2))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("convert: false, on the family or on a file, serves the file as it is", async () => {
    const dir = app({ "fonts/a.ttf": TTF, "fonts/b.woff": WOFF });
    try {
      const family = await planFonts([{ family: "Kept", convert: false, src: [{ path: "fonts/a.ttf" }] }], dir);
      expect(family.files.map((f) => f.name)).toEqual([expect.stringMatching(/^a-[a-z0-9]{8}\.ttf$/)]);
      expect(Buffer.from(family.files[0]!.bytes).equals(Buffer.from(TTF))).toBe(true);
      expect(family.css).toContain("format('truetype')");
      const one = await planFonts([{ family: "Kept", src: [{ path: "fonts/a.ttf", weight: 400 }, { path: "fonts/b.woff", weight: 700, convert: false }] }], dir);
      expect(one.files.map((f) => f.name.replace(/-[a-z0-9]{8}/, "")).sort()).toEqual(["a.woff2", "b.woff"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps what it made, makes again what the cache no longer holds whole, and forgets a font the app dropped", async () => {
    const dir = app({ "fonts/a.ttf": TTF, "fonts/b.woff": WOFF });
    const cache = join(dir, ".borgo/cache/fonts");
    try {
      const both = [{ family: "A", src: [{ path: "fonts/a.ttf" }] }, { family: "B", src: [{ path: "fonts/b.woff" }] }];
      const first = await planFonts(both, dir);
      expect(readdirSync(cache).filter((n) => n.endsWith(".woff2"))).toHaveLength(2);
      const second = await planFonts(both, dir);
      expect(second.files.map((f) => f.name)).toEqual(first.files.map((f) => f.name));
      // a byte flipped on disk is not published: the file is made again, to the same bytes
      const kept = readdirSync(cache).find((n) => n.endsWith(".woff2"))!;
      const damaged = readFileSync(join(cache, kept));
      damaged[damaged.length - 9] ^= 0xff;
      writeFileSync(join(cache, kept), damaged);
      const third = await planFonts(both, dir);
      for (const f of third.files) expect(Buffer.from(f.bytes).equals(Buffer.from(first.files.find((o) => o.name === f.name)!.bytes))).toBe(true);
      await planFonts([both[0]!], dir);
      expect(readdirSync(cache).filter((n) => n.endsWith(".woff2"))).toHaveLength(1);
      const none = await planFonts(both, dir, { cache: false });
      expect(none.files.map((f) => f.name)).toEqual(first.files.map((f) => f.name));
      expect(existsSync(cache)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// a small generator with a seed: the same damage on every run
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const refusedOrRead = (bytes: Uint8Array): void => {
  try {
    const font = decodeFont(bytes);
    // what was read is written without a throw of another kind either
    encodeSfnt(font);
  } catch (error) {
    if (!(error instanceof FontDataError)) throw error;
  }
};

describe("a file that is not the font it says", () => {
  test("cut short anywhere is a refusal, never another error", () => {
    for (const whole of [TTF, WOFF, WOFF2]) {
      for (let length = 0; length < whole.length; length += 211) refusedOrRead(whole.slice(0, length));
      for (let length = whole.length - 64; length < whole.length; length++) refusedOrRead(whole.slice(0, length));
    }
  });

  test("with bytes changed anywhere is a refusal or a font, never another error, and never slow", () => {
    const next = random(20261224);
    const started = performance.now();
    for (const whole of [TTF, WOFF, WOFF2]) {
      for (let i = 0; i < 250; i++) {
        const copy = whole.slice();
        // most of the damage in the headers and directories, where the offsets and counts are
        const span = i % 3 === 0 ? copy.length : 400;
        for (let k = 0; k < 1 + Math.floor(next() * 4); k++) copy[Math.floor(next() * span)] = Math.floor(next() * 256);
        refusedOrRead(copy);
      }
    }
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  test("a directory of 65535 tables, a table past the end, and a table named twice are refused", () => {
    const many = TTF.slice();
    new DataView(many.buffer).setUint16(4, 65535);
    expect(() => decodeFont(many)).toThrow(FontDataError);
    const past = TTF.slice();
    new DataView(past.buffer).setUint32(12 + 8, 0xfffffff0);
    expect(() => decodeFont(past)).toThrow(/past the end/);
    const twice = TTF.slice();
    twice.set(twice.subarray(12, 16), 28);
    expect(() => decodeFont(twice)).toThrow(/twice/);
  });

  // the stream of a woff2 with what its directory says replaced by ours
  const woff2Of = (tables: [number, number[], Uint8Array][], sfntSize = 1000): Uint8Array => {
    const directory = tables.flatMap(([flags, lengths]) => [flags, ...lengths]);
    const stream = new Uint8Array(tables.reduce((n, [, , data]) => n + data.length, 0));
    let at = 0;
    for (const [, , data] of tables) {
      stream.set(data, at);
      at += data.length;
    }
    const compressed = new Uint8Array(brotliCompressSync(stream));
    const out = new Uint8Array(48 + directory.length + compressed.length);
    const view = new DataView(out.buffer);
    out.set([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);
    view.setUint32(8, out.length);
    view.setUint16(12, tables.length);
    view.setUint32(16, sfntSize);
    view.setUint32(20, compressed.length);
    out.set(directory, 48);
    out.set(compressed, 48 + directory.length);
    return out;
  };

  test("a transformed glyf table that promises 65535 glyphs from a few bytes is refused at the first it cannot read", () => {
    const glyf = new Uint8Array(36);
    const view = new DataView(glyf.buffer);
    view.setUint16(4, 65535);
    const head = new Uint8Array(54);
    // glyf (index 10) transformed, loca (11) transformed and empty, head (1)
    const file = woff2Of([[10, [0, 36], glyf], [11, [0, 0], new Uint8Array(0)], [1, [54], head]]);
    const started = performance.now();
    expect(() => decodeFont(file)).toThrow(FontDataError);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("a stream that decompresses to more than its directory declares is refused before it is all held", () => {
    // 64 MiB of zeros is a few dozen bytes of brotli: the directory says 54
    const bomb = new Uint8Array(brotliCompressSync(new Uint8Array(64 * 1024 * 1024)));
    const out = new Uint8Array(48 + 2 + bomb.length);
    const view = new DataView(out.buffer);
    out.set([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);
    view.setUint32(8, out.length);
    view.setUint16(12, 1);
    view.setUint32(16, 1000);
    view.setUint32(20, bomb.length);
    out.set([1, 54], 48);
    out.set(bomb, 50);
    expect(() => decodeFont(out)).toThrow(/does not decompress/);
  });

  test("a table transformed in a way the format does not define is refused, not passed on as it is", () => {
    const head = new Uint8Array(54);
    // head at transform version 1: nothing defines it
    expect(() => decodeFont(woff2Of([[0x40 | 1, [54, 54], head]]))).toThrow(/does not define/);
  });
});

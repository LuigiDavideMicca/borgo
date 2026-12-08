import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, inflateSync } from "node:zlib";
import { FALLBACK_FACES, fallbackOverrides, fontFormat, readFontMetrics } from "../src/font-metrics";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
const bytesOf = (path: string) => new Uint8Array(readFileSync(path));
const INTER_WOFF2 = bytesOf(join(FIXTURES, "inter-latin-400-normal.woff2"));
const INTER_WOFF = bytesOf(join(FIXTURES, "inter-latin-400-normal.woff"));
const LITERATA_ITALIC = bytesOf(join(FIXTURES, "literata-latin-400-italic.woff2"));

// every table of a woff, inflated
function woffTables(woff: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < v.getUint16(12); i++) {
    const at = 44 + i * 20;
    const tag = String.fromCharCode(...woff.subarray(at, at + 4));
    const offset = v.getUint32(at + 4);
    const compressed = v.getUint32(at + 8);
    const original = v.getUint32(at + 12);
    const raw = woff.subarray(offset, offset + compressed);
    tables.set(tag, compressed < original ? new Uint8Array(inflateSync(raw)) : raw.slice());
  }
  return tables;
}

// the same tables as a plain ttf
function sfnt(tables: Map<string, Uint8Array>, flavor = 0x00010000): Uint8Array {
  const entries = [...tables];
  let offset = 12 + entries.length * 16;
  const placed = entries.map(([tag, data]) => {
    const at = offset;
    offset += (data.length + 3) & ~3;
    return { tag, data, at };
  });
  const out = new Uint8Array(offset);
  const v = new DataView(out.buffer);
  v.setUint32(0, flavor);
  v.setUint16(4, entries.length);
  placed.forEach(({ tag, data, at }, i) => {
    for (let k = 0; k < 4; k++) out[12 + i * 16 + k] = tag.charCodeAt(k);
    v.setUint32(12 + i * 16 + 8, at);
    v.setUint32(12 + i * 16 + 12, data.length);
    out.set(data, at);
  });
  return out;
}

const base128 = (n: number): number[] => {
  const bytes = [n & 0x7f];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
};

// a woff2 written here, so the branches no real file in the fixtures takes are
// taken: a transformed hmtx, and a tag spelled out instead of indexed
function woff2(tables: Map<string, Uint8Array>, options: { transformHmtx?: boolean; spellOut?: string; sfntSize?: number; flavor?: string; tail?: Uint8Array } = {}) {
  const KNOWN: Record<string, number> = { cmap: 0, head: 1, hhea: 2, hmtx: 3, maxp: 4, "OS/2": 6, glyf: 10, loca: 11 };
  const numberOfHMetrics = new DataView(tables.get("hhea")!.buffer).getUint16(34);
  const directory: number[] = [];
  const stream: Uint8Array[] = [];
  for (const [tag, data] of tables) {
    let body = data;
    // glyf and loca as they are: version 3 is their null transform
    let version = tag === "glyf" || tag === "loca" ? 3 : 0;
    if (tag === "hmtx" && options.transformHmtx) {
      const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
      body = new Uint8Array(1 + numberOfHMetrics * 2);
      body[0] = 0x03;
      const out = new DataView(body.buffer);
      for (let i = 0; i < numberOfHMetrics; i++) out.setUint16(1 + i * 2, v.getUint16(i * 4));
      version = 1;
    }
    const index = tag === options.spellOut ? 63 : KNOWN[tag];
    if (index === undefined) continue;
    directory.push(index | (version << 6));
    if (index === 63) directory.push(...[...tag].map((c) => c.charCodeAt(0)));
    directory.push(...base128(data.length));
    if (version === 1) directory.push(...base128(body.length));
    stream.push(body);
  }
  const joined = Buffer.concat([...stream, options.tail ?? new Uint8Array(0)]);
  const compressed = brotliCompressSync(joined);
  const header = new Uint8Array(48);
  const h = new DataView(header.buffer);
  header.set([..."wOF2"].map((c) => c.charCodeAt(0)), 0);
  header.set([...(options.flavor ?? "\0\u0001\0\0")].map((c) => c.charCodeAt(0)), 4);
  h.setUint16(12, stream.length);
  h.setUint32(16, options.sfntSize ?? joined.length);
  h.setUint32(20, compressed.length);
  const out = new Uint8Array(Buffer.concat([header, Uint8Array.from(directory), compressed]));
  new DataView(out.buffer).setUint32(8, out.length);
  return out;
}

const INTER = { unitsPerEm: 2048, ascent: 1984, descent: -494, lineGap: 0 };

describe("readFontMetrics", () => {
  test("knows a font by its bytes, whatever the file is called", () => {
    expect(fontFormat(INTER_WOFF2)).toBe("woff2");
    expect(fontFormat(INTER_WOFF)).toBe("woff");
    expect(fontFormat(sfnt(woffTables(INTER_WOFF)))).toBe("truetype");
    expect(fontFormat(sfnt(woffTables(INTER_WOFF), 0x4f54544f))).toBe("opentype");
    expect(fontFormat(new TextEncoder().encode("SESSION_SECRET=abc"))).toBeNull();
    expect(fontFormat(new Uint8Array([0, 1, 0]))).toBeNull();
  });

  test("a woff2, a woff and a ttf of one font read the same metrics", () => {
    const fromWoff2 = readFontMetrics(INTER_WOFF2);
    expect(fromWoff2).toMatchObject(INTER);
    expect(fromWoff2.avgWidth).toBeCloseTo(43849 / 44, 9);
    expect(readFontMetrics(INTER_WOFF)).toEqual(fromWoff2);
    expect(readFontMetrics(sfnt(woffTables(INTER_WOFF)))).toEqual(fromWoff2);
  });

  test("a font of another em reads its own", () => {
    const m = readFontMetrics(LITERATA_ITALIC);
    expect(m).toMatchObject({ unitsPerEm: 1000, ascent: 1177, descent: -308, lineGap: 0 });
    expect(m.avgWidth).toBeCloseTo(20261 / 44, 9);
  });

  test("a woff2 with a transformed hmtx and a spelled-out tag reads the same advances", () => {
    const tables = woffTables(INTER_WOFF);
    const plain = readFontMetrics(INTER_WOFF2);
    expect(readFontMetrics(woff2(tables))).toEqual(plain);
    expect(readFontMetrics(woff2(tables, { transformHmtx: true }))).toEqual(plain);
    expect(readFontMetrics(woff2(tables, { transformHmtx: true, spellOut: "hhea" }))).toEqual(plain);
  });

  test("a font that cannot give a line of latin falls back to its average width", () => {
    const tables = woffTables(INTER_WOFF);
    tables.delete("cmap");
    const os2 = new DataView(tables.get("OS/2")!.buffer).getInt16(2);
    expect(readFontMetrics(sfnt(tables)).avgWidth).toBe(os2);
    // a cmap cut short reads as none, not as a crash
    const short = woffTables(INTER_WOFF);
    short.set("cmap", short.get("cmap")!.subarray(0, 30));
    expect(readFontMetrics(sfnt(short)).avgWidth).toBe(os2);
  });

  test("what is not one font is refused with a reason, never a hang or a guess", () => {
    expect(() => readFontMetrics(new TextEncoder().encode("SESSION_SECRET=abc"))).toThrow(/not a font/);
    for (const cut of [8, 60, 200, INTER_WOFF2.length - 100]) {
      expect(() => readFontMetrics(INTER_WOFF2.subarray(0, cut)), String(cut)).toThrow();
      expect(() => readFontMetrics(INTER_WOFF.subarray(0, cut)), String(cut)).toThrow();
    }
    const tables = woffTables(INTER_WOFF);
    tables.delete("hhea");
    expect(() => readFontMetrics(sfnt(tables))).toThrow(/no hhea table/);
    expect(() => readFontMetrics(woff2(woffTables(INTER_WOFF), { flavor: "ttcf" }))).toThrow(/collection/);
    expect(() => readFontMetrics(woff2(woffTables(INTER_WOFF), { sfntSize: 0x7fffffff }))).toThrow(/declares/);
    // a stream that inflates past what the header declares stops at the declared size
    expect(() => readFontMetrics(woff2(woffTables(INTER_WOFF), { sfntSize: 100 }))).toThrow();
  });

  test.skipIf(!existsSync("C:/Windows/Fonts/arial.ttf"))("the fallback faces' widths are what the system files measure", () => {
    for (const [file, face] of [["arial.ttf", "Arial"], ["times.ttf", "Times New Roman"], ["cour.ttf", "Courier New"]] as const) {
      const m = readFontMetrics(bytesOf(`C:/Windows/Fonts/${file}`));
      expect(m.avgWidth, face).toBe(FALLBACK_FACES[face].avgWidth);
      expect(m.unitsPerEm, face).toBe(FALLBACK_FACES[face].unitsPerEm);
    }
  });

  test("the overrides scale the fallback to the font's width and give it the font's line box", () => {
    const same = { unitsPerEm: 2048, ascent: 1854, descent: -434, lineGap: 67, avgWidth: FALLBACK_FACES.Arial.avgWidth };
    expect(fallbackOverrides(same, "Arial")).toEqual({ sizeAdjust: 1, ascent: 1854 / 2048, descent: 434 / 2048, lineGap: 67 / 2048 });
    const wide = { unitsPerEm: 1000, ascent: 900, descent: -300, lineGap: 100, avgWidth: (FALLBACK_FACES.Arial.avgWidth / 2048) * 1000 * 1.25 };
    const o = fallbackOverrides(wide, "Arial");
    expect(o.sizeAdjust).toBeCloseTo(1.25, 12);
    expect(o.ascent).toBeCloseTo(900 / 1250, 12);
    expect(o.descent).toBeCloseTo(300 / 1250, 12);
    expect(o.lineGap).toBeCloseTo(100 / 1250, 12);
  });
});

// a woff whose directory is written by hand: entries may share bytes and lie about their size
function woffOf(entries: { tag: string; data: Uint8Array; original: number }[]): Uint8Array {
  const dirEnd = 44 + entries.length * 20;
  const blobs = new Map<Uint8Array, number>();
  let offset = dirEnd;
  for (const e of entries) {
    if (blobs.has(e.data)) continue;
    blobs.set(e.data, offset);
    offset += (e.data.length + 3) & ~3;
  }
  const out = new Uint8Array(offset);
  const v = new DataView(out.buffer);
  out.set([..."wOFF"].map((c) => c.charCodeAt(0)), 0);
  v.setUint32(4, 0x00010000);
  v.setUint32(8, offset);
  v.setUint16(12, entries.length);
  entries.forEach((e, i) => {
    const at = 44 + i * 20;
    out.set([...e.tag].map((c) => c.charCodeAt(0)), at);
    v.setUint32(at + 4, blobs.get(e.data)!);
    v.setUint32(at + 8, e.data.length);
    v.setUint32(at + 12, e.original);
  });
  for (const [data, at] of blobs) out.set(data, at);
  return out;
}

describe("a font that asks for more than it is", () => {
  test("a woff's tables are bounded in total before anything is inflated", () => {
    const { deflateSync } = require("node:zlib") as typeof import("node:zlib");
    const zeros = new Uint8Array(deflateSync(new Uint8Array(64 * 1024 * 1024)));
    const bomb = woffOf(["head", "hhea", "OS/2"].map((tag) => ({ tag, data: zeros, original: 64 * 1024 * 1024 })));
    const started = performance.now();
    expect(() => readFontMetrics(bomb)).toThrow(/more than 134217728 bytes once inflated/);
    // refused from the directory: nothing inflated, so no machine is slow enough to miss this
    expect(performance.now() - started).toBeLessThan(200);
    // asked of the directory before the first table: tables that would not even
    // inflate are refused for their declared total, not for their bytes
    const junk = new Uint8Array(64).fill(7);
    const declared = woffOf(["head", "hhea", "OS/2"].map((tag) => ({ tag, data: junk, original: 64 * 1024 * 1024 })));
    expect(() => readFontMetrics(declared)).toThrow(/more than 134217728 bytes once inflated/);
    const huge = woffOf([{ tag: "head", data: zeros, original: 0xffffffff }]);
    expect(() => readFontMetrics(huge)).toThrow(/once inflated/);
  });

  test("a table named twice is refused, in every container", () => {
    const tables = woffTables(INTER_WOFF);
    const twice = sfnt(tables);
    const v = new DataView(twice.buffer);
    // the second directory entry renamed to the first's tag
    twice.set(twice.subarray(12, 16), 28);
    expect(() => readFontMetrics(twice)).toThrow(/table twice/);
    const cmap = tables.get("cmap")!;
    const doubled = woffOf([{ tag: "cmap", data: cmap, original: cmap.length }, { tag: "cmap", data: cmap, original: cmap.length }]);
    expect(() => readFontMetrics(doubled)).toThrow(/names the cmap table twice/);
    expect(v.getUint16(4)).toBeGreaterThan(1);
  });
});

describe("a font file holds the font and nothing else", () => {
  const secret = new TextEncoder().encode("\nSESSION_SECRET=hunter2-hunter2-hunter2\n");
  const glued = (font: Uint8Array) => new Uint8Array(Buffer.concat([font, secret]));

  test("bytes appended to a font are refused, in every container", () => {
    expect(() => readFontMetrics(glued(INTER_WOFF2))).toThrow(/bytes long/);
    expect(() => readFontMetrics(glued(INTER_WOFF))).toThrow(/bytes long/);
    expect(() => readFontMetrics(glued(sfnt(woffTables(INTER_WOFF))))).toThrow(/in none of its tables/);
    // inside the compressed stream, after the last table
    expect(() => readFontMetrics(woff2(woffTables(INTER_WOFF), { tail: secret }))).toThrow(/its tables take [0-9]+ bytes of a stream of/);
    // the length fields rewritten to match: the bytes are still nobody's
    for (const font of [INTER_WOFF, woff2(woffTables(INTER_WOFF))]) {
      const out = glued(font);
      new DataView(out.buffer).setUint32(8, out.length);
      expect(() => readFontMetrics(out)).toThrow(/in none of its tables/);
    }
  });

  test("bytes between two tables are refused unless they are padding", () => {
    const tables = woffTables(INTER_WOFF);
    const ttf = sfnt(tables);
    const v = new DataView(ttf.buffer);
    const count = v.getUint16(4);
    // the first table moved four bytes on, into a file four bytes longer
    const moved = new Uint8Array(ttf.length + 4);
    const first = v.getUint32(12 + 8);
    moved.set(ttf.subarray(0, first), 0);
    moved.set(ttf.subarray(first), first + 4);
    const m = new DataView(moved.buffer);
    for (let i = 0; i < count; i++) m.setUint32(12 + i * 16 + 8, v.getUint32(12 + i * 16 + 8) + 4);
    expect(readFontMetrics(moved)).toEqual(readFontMetrics(ttf));
    moved.set(secret.subarray(0, 4), first);
    expect(() => readFontMetrics(moved)).toThrow(/byte \d+ is in none of its tables/);
  });

  test("a font without glyphs is not a font, however well its metrics read", () => {
    for (const drop of ["maxp", "glyf", "loca"]) {
      const tables = woffTables(INTER_WOFF);
      tables.delete(drop);
      expect(() => readFontMetrics(sfnt(tables)), drop).toThrow(/no glyphs/);
    }
    const cff = woffTables(INTER_WOFF);
    cff.set("CFF ", cff.get("glyf")!);
    cff.delete("glyf");
    cff.delete("loca");
    expect(() => readFontMetrics(sfnt(cff, 0x4f54544f))).not.toThrow();
  });
});

describe("what a font's own blocks and streams may hold", () => {
  const secret = new TextEncoder().encode("SESSION_SECRET=hunter2-hunter2-hunter2");
  const { deflateSync, brotliCompressSync: brotli } = require("node:zlib") as typeof import("node:zlib");
  // a woff of Inter's tables, each deflated, with a block or a tail of our choosing
  const woffWith = (options: { tail?: string; meta?: Uint8Array; metaOriginal?: number; priv?: Uint8Array }) => {
    const entries = [...woffTables(INTER_WOFF)].map(([tag, data]) => {
      const deflated = new Uint8Array(deflateSync(data));
      // stored as it is where deflating does not make it smaller, as the format says
      const z = deflated.length < data.length ? deflated : data;
      return { tag, data: tag === options.tail ? new Uint8Array(Buffer.concat([z, secret])) : z, original: data.length };
    });
    const font = woffOf(entries);
    const blocks = [options.meta, options.priv].filter(Boolean) as Uint8Array[];
    const out = new Uint8Array(Buffer.concat([font, ...blocks]));
    const v = new DataView(out.buffer);
    v.setUint32(8, out.length);
    let at = font.length;
    if (options.meta) {
      v.setUint32(24, at);
      v.setUint32(28, options.meta.length);
      v.setUint32(32, options.metaOriginal ?? options.meta.length);
      at += options.meta.length;
    }
    if (options.priv) {
      v.setUint32(36, at);
      v.setUint32(40, options.priv.length);
    }
    return out;
  };

  test("the same woff, rebuilt here, reads as the fixture does", () => {
    expect(readFontMetrics(woffWith({}))).toEqual(readFontMetrics(INTER_WOFF));
  });

  test("a private block is refused", () => {
    expect(() => readFontMetrics(woffWith({ priv: secret }))).toThrow(/private data block/);
  });

  test("metadata is a compressed stream of the size it declares, and nothing else", () => {
    const xml = new TextEncoder().encode('<?xml version="1.0"?><metadata version="1.0"></metadata>');
    expect(() => readFontMetrics(woffWith({ meta: new Uint8Array(deflateSync(xml)), metaOriginal: xml.length }))).not.toThrow();
    expect(() => readFontMetrics(woffWith({ meta: secret }))).toThrow(/metadata/);
    const tailed = new Uint8Array(Buffer.concat([deflateSync(xml), secret]));
    expect(() => readFontMetrics(woffWith({ meta: tailed, metaOriginal: xml.length }))).toThrow(/its metadata has bytes after its compressed stream/);
  });

  test("bytes after a table's compressed stream are refused, a table read or not", () => {
    for (const tag of ["cmap", "glyf", "name"]) {
      expect(() => readFontMetrics(woffWith({ tail: tag })), tag).toThrow(new RegExp(`the ${tag} table has bytes after its compressed stream`));
    }
  });

  test("bytes after a woff2's brotli stream are refused", () => {
    const font = woff2(woffTables(INTER_WOFF));
    const v = new DataView(font.buffer);
    const compressed = v.getUint32(20);
    const out = new Uint8Array(Buffer.concat([font, secret]));
    const o = new DataView(out.buffer);
    o.setUint32(8, out.length);
    o.setUint32(20, compressed + secret.length);
    expect(() => readFontMetrics(out)).toThrow(/the font has bytes after its compressed stream/);
    const priv = new Uint8Array(Buffer.concat([font, secret]));
    const p = new DataView(priv.buffer);
    p.setUint32(8, priv.length);
    p.setUint32(40, font.length);
    p.setUint32(44, secret.length);
    expect(() => readFontMetrics(priv)).toThrow(/private data block/);
    expect(brotli).toBeDefined();
  });

  test("a directory of many tables over the same bytes is read in one pass", () => {
    const ttf = sfnt(woffTables(INTER_WOFF));
    const v = new DataView(ttf.buffer);
    const count = 4000;
    const out = new Uint8Array(12 + count * 16 + ttf.length);
    const o = new DataView(out.buffer);
    o.setUint32(0, 0x00010000);
    o.setUint16(4, count);
    for (let i = 0; i < count; i++) {
      const at = 12 + i * 16;
      out.set([65 + (i % 26), 65 + ((i / 26) % 26 | 0), 65 + ((i / 676) % 26 | 0), 65], at);
      o.setUint32(at + 8, 0);
      o.setUint32(at + 12, out.length);
    }
    expect(v.getUint16(4)).toBeGreaterThan(0);
    const started = performance.now();
    expect(() => readFontMetrics(out)).toThrow();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

// The metrics a fallback face is fitted to, read from the font file itself:
// head, hhea, OS/2, cmap and hmtx of a ttf, otf, woff or woff2.
import { brotliDecompressSync, inflateSync } from "node:zlib";

export type FontFormat = "woff2" | "woff" | "truetype" | "opentype";

export type FontMetrics = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  lineGap: number;
  // the advance of a line of english, per character: see AVG_WIDTH_TEXT
  avgWidth: number;
};

// a font is fitted on what a fallback shows most: lowercase prose
export const AVG_WIDTH_TEXT = "aaabcdeeeefghiiijklmnnoopqrrssttuvwxyz      ";

// a decompressed font past this is refused: no font the web serves is near it
const MAX_SFNT = 128 * 1024 * 1024;

export function fontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 4) return null;
  const tag = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (tag === "wOF2") return "woff2";
  if (tag === "wOFF") return "woff";
  if (tag === "OTTO") return "opentype";
  if (tag === "true" || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return "truetype";
  return null;
}

type Tables = Map<string, { data: DataView; transformed: boolean }>;

// where each part of the file sits, and every table the font names
type Layout = { ranges: [number, number][]; tags: Set<string> };

const WANTED = ["head", "hhea", "OS/2", "cmap", "hmtx"];

const view = (bytes: Uint8Array, offset: number, length: number): DataView => {
  if (offset < 0 || length < 0 || offset + length > bytes.length) throw new Error("a table runs past the end of the file");
  return new DataView(bytes.buffer, bytes.byteOffset + offset, length);
};

// a tag twice is read twice: one deflate stream named forty times was inflated forty times
const once = (seen: Set<string>, tag: string) => {
  if (seen.has(tag)) throw new Error(`it names the ${tag} table twice`);
  seen.add(tag);
};

// A compressed stream is its declared bytes and no more: the decoders stop at
// the stream's end and drop what follows, which is where bytes that are not
// the font would ride. Every real stream, cut by its last byte, fails to decode
function decodeWhole(raw: Uint8Array, decode: (raw: Uint8Array) => Uint8Array, what: string): Uint8Array {
  let out: Uint8Array;
  try {
    out = decode(raw);
  } catch (error) {
    throw new Error(`${what} does not decompress: ${(error as Error).message}`);
  }
  let tail = false;
  try {
    decode(raw.subarray(0, raw.length - 1));
    tail = raw.length > 0;
  } catch {}
  if (tail) throw new Error(`${what} has bytes after its compressed stream`);
  return out;
}

const tagAt = (v: DataView, at: number) =>
  String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

function sfntTables(bytes: Uint8Array, layout: Layout): Tables {
  const v = view(bytes, 0, bytes.length);
  const count = v.getUint16(4);
  const tables: Tables = new Map();
  layout.ranges.push([0, 12 + count * 16]);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = tagAt(v, at);
    once(layout.tags, tag);
    const data = view(bytes, v.getUint32(at + 8), v.getUint32(at + 12));
    layout.ranges.push([v.getUint32(at + 8), v.getUint32(at + 12)]);
    if (WANTED.includes(tag)) tables.set(tag, { data, transformed: false });
  }
  return tables;
}

function woffTables(bytes: Uint8Array, layout: Layout): Tables {
  const v = view(bytes, 0, bytes.length);
  if (tagAt(v, 4) === "ttcf") throw new Error("a font collection is not one font");
  const count = v.getUint16(12);
  const tables: Tables = new Map();
  if (v.getUint32(8) !== bytes.length) throw new Error(`it says it is ${v.getUint32(8)} bytes long and is ${bytes.length}`);
  layout.ranges.push([0, 44 + count * 20]);
  // a private block is anything at all, and a font served on the web has none
  if (v.getUint32(40) !== 0) throw new Error("it has a private data block");
  // bounded in total, like woff2: each table declares its own size, up to 4 GiB
  let inflated = 0;
  const inflate = (offset: number, compressed: number, original: number, what: string, stored = compressed >= original): Uint8Array => {
    inflated += original;
    if (inflated > MAX_SFNT) throw new Error(`its tables declare more than ${MAX_SFNT} bytes once inflated`);
    const raw = view(bytes, offset, compressed);
    layout.ranges.push([offset, compressed]);
    const bytesOf = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const data = !stored
      ? decodeWhole(bytesOf, (r) => new Uint8Array(inflateSync(r, { maxOutputLength: original })), what) : bytesOf;
    if (data.length !== original) throw new Error(`${what} inflates to ${data.length} bytes, not the ${original} it declares`);
    return data;
  };
  // and the total is asked of the directory first: summed as each table was
  // inflated, a bomb of three 64 MiB tables had two of them inflated - 128 MiB,
  // seconds of work - before the third was refused
  let declared = v.getUint32(28) !== 0 ? v.getUint32(32) : 0;
  for (let i = 0; i < count && 44 + i * 20 + 16 <= bytes.length; i++) declared += v.getUint32(44 + i * 20 + 12);
  if (declared > MAX_SFNT) throw new Error(`its tables declare more than ${MAX_SFNT} bytes once inflated`);
  // metadata is always compressed, whatever its sizes say
  if (v.getUint32(28) !== 0) inflate(v.getUint32(24), v.getUint32(28), v.getUint32(32), "its metadata", false);
  for (let i = 0; i < count; i++) {
    const at = 44 + i * 20;
    const tag = tagAt(v, at);
    once(layout.tags, tag);
    const data = inflate(v.getUint32(at + 4), v.getUint32(at + 8), v.getUint32(at + 12), `the ${tag} table`);
    if (WANTED.includes(tag)) tables.set(tag, { data: view(data, 0, data.length), transformed: false });
  }
  return tables;
}

// woff2's table directory names the common tables by index
const KNOWN_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep",
  "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE",
  "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt",
  "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar",
  "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

function woff2Tables(bytes: Uint8Array, layout: Layout): Tables {
  const v = view(bytes, 0, bytes.length);
  if (tagAt(v, 4) === "ttcf") throw new Error("a font collection is not one font");
  const count = v.getUint16(12);
  if (v.getUint32(8) !== bytes.length) throw new Error(`it says it is ${v.getUint32(8)} bytes long and is ${bytes.length}`);
  const sfntSize = v.getUint32(16);
  const compressedSize = v.getUint32(20);
  if (v.getUint32(44) !== 0) throw new Error("it has a private data block");
  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = v.getUint8(at++);
      if (i === 0 && byte === 0x80) throw new Error("a malformed table length");
      if (value > 0x01ffffff) throw new Error("a table length past 32 bits");
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("a table length longer than five bytes");
  };
  const entries: { tag: string; length: number; transformed: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    const flags = v.getUint8(at++);
    const index = flags & 0x3f;
    let tag: string;
    if (index === 63) {
      tag = tagAt(v, at);
      at += 4;
    } else {
      tag = KNOWN_TAGS[index] ?? "";
      if (!tag) throw new Error(`table index ${index} names no table`);
    }
    once(layout.tags, tag);
    const version = flags >> 6;
    const original = base128();
    // glyf and loca are transformed at version 0, every other table at any version but 0
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    const length = transformed ? base128() : original;
    entries.push({ tag, length, transformed });
  }
  if (sfntSize > MAX_SFNT) throw new Error(`it declares ${sfntSize} bytes once decompressed`);
  layout.ranges.push([0, at + compressedSize]);
  const brotli = (raw: DataView, limit: number, what: string) =>
    decodeWhole(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), (r) => new Uint8Array(brotliDecompressSync(r, { maxOutputLength: Math.max(limit, 1) })), what);
  const stream = brotli(view(bytes, at, compressedSize), sfntSize, "the font");
  const metaLength = v.getUint32(32);
  if (metaLength !== 0) {
    if (v.getUint32(36) > MAX_SFNT) throw new Error("its metadata declares more than it may hold");
    layout.ranges.push([v.getUint32(28), metaLength]);
    if (brotli(view(bytes, v.getUint32(28), metaLength), v.getUint32(36), "its metadata").length !== v.getUint32(36)) {
      throw new Error("its metadata is not the size it declares");
    }
  }
  const tables: Tables = new Map();
  let offset = 0;
  for (const e of entries) {
    if (WANTED.includes(e.tag)) tables.set(e.tag, { data: view(stream, offset, e.length), transformed: e.transformed });
    offset += e.length;
  }
  if (offset !== stream.length) throw new Error(`its tables take ${offset} bytes of a stream of ${stream.length}`);
  return tables;
}

// the glyph each character maps to: cmap format 4 or 12, unicode subtables
function glyphLookup(cmap: DataView): (code: number) => number {
  const count = cmap.getUint16(2);
  let best: { format: number; offset: number } | null = null;
  for (let i = 0; i < count; i++) {
    const platform = cmap.getUint16(4 + i * 8);
    const encoding = cmap.getUint16(6 + i * 8);
    const offset = cmap.getUint32(8 + i * 8);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!unicode || offset + 2 > cmap.byteLength) continue;
    const format = cmap.getUint16(offset);
    if (format === 12 && best?.format !== 12) best = { format, offset };
    else if (format === 4 && !best) best = { format, offset };
  }
  if (!best) throw new Error("no unicode character map");
  const at = best.offset;
  if (best.format === 12) {
    const groups = cmap.getUint32(at + 12);
    if (at + 16 + groups * 12 > cmap.byteLength) throw new Error("the character map runs past its table");
    return (code) => {
      for (let g = 0; g < groups; g++) {
        const start = cmap.getUint32(at + 16 + g * 12);
        const end = cmap.getUint32(at + 20 + g * 12);
        if (code >= start && code <= end) return cmap.getUint32(at + 24 + g * 12) + (code - start);
      }
      return 0;
    };
  }
  const segments = cmap.getUint16(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  if (ranges + segments * 2 > cmap.byteLength) throw new Error("the character map runs past its table");
  return (code) => {
    for (let s = 0; s < segments; s++) {
      if (code > cmap.getUint16(ends + s * 2)) continue;
      const start = cmap.getUint16(starts + s * 2);
      if (code < start) return 0;
      const delta = cmap.getInt16(deltas + s * 2);
      const range = cmap.getUint16(ranges + s * 2);
      if (range === 0) return (code + delta) & 0xffff;
      const glyphAt = ranges + s * 2 + range + (code - start) * 2;
      if (glyphAt + 2 > cmap.byteLength) return 0;
      const glyph = cmap.getUint16(glyphAt);
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    }
    return 0;
  };
}

// Every byte of the file is the font's: a byte that no table, header or
// block holds is padding, and padding is zero. A font is copied whole into
// public/assets, so a key appended to one would be served with it
function checkLayout(bytes: Uint8Array, layout: Layout): void {
  // sorted and swept once: a fill per range was tables times bytes, a minute for 65535 tables
  const ranges = layout.ranges.filter(([, length]) => length > 0).sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  const padding = (to: number) => {
    for (let i = cursor; i < to; i++) {
      if (bytes[i] !== 0) throw new Error(`byte ${i} is in none of its tables - a font file holds the font and nothing else`);
    }
  };
  for (const [offset, length] of ranges) {
    view(bytes, offset, length);
    if (offset > cursor) padding(offset);
    cursor = Math.max(cursor, offset + length);
  }
  padding(bytes.length);
  const has = (tag: string) => layout.tags.has(tag);
  if (!has("maxp") || !((has("glyf") && has("loca")) || has("CFF ") || has("CFF2"))) {
    throw new Error("it has no glyphs: a font names maxp, and glyf and loca or CFF");
  }
}

function readTables(bytes: Uint8Array, format: FontFormat): Tables {
  const layout: Layout = { ranges: [], tags: new Set() };
  const tables = format === "woff2" ? woff2Tables(bytes, layout) : format === "woff" ? woffTables(bytes, layout) : sfntTables(bytes, layout);
  checkLayout(bytes, layout);
  return tables;
}

// whether the font has variation axes: a card draws such a file at its
// default instance only, whatever weight it asks for
export function isVariableFont(bytes: Uint8Array): boolean {
  const format = fontFormat(bytes);
  if (!format) throw new Error("it is not a font: no ttf, otf, woff or woff2 signature");
  const layout: Layout = { ranges: [], tags: new Set() };
  if (format === "woff2") woff2Tables(bytes, layout);
  else if (format === "woff") woffTables(bytes, layout);
  else sfntTables(bytes, layout);
  return layout.tags.has("fvar");
}

// null when the font cannot say: a symbol cmap, a missing letter, a table cut short
function textWidth(tables: Tables, advances: number): number | null {
  const hmtx = tables.get("hmtx");
  const cmap = tables.get("cmap");
  if (!hmtx || !cmap || advances === 0) return null;
  // a transformed hmtx keeps the advances, after one byte of flags
  const first = hmtx.transformed ? 1 : 0;
  const stride = hmtx.transformed ? 2 : 4;
  try {
    const glyphOf = glyphLookup(cmap.data);
    let total = 0;
    for (const ch of AVG_WIDTH_TEXT) {
      const glyph = glyphOf(ch.codePointAt(0)!);
      if (glyph === 0) return null;
      total += hmtx.data.getUint16(first + Math.min(glyph, advances - 1) * stride);
    }
    return total / AVG_WIDTH_TEXT.length;
  } catch {
    return null;
  }
}

export function readFontMetrics(bytes: Uint8Array): FontMetrics {
  const format = fontFormat(bytes);
  if (!format) throw new Error("it is not a font: no ttf, otf, woff or woff2 signature");
  const tables = readTables(bytes, format);
  const table = (tag: string) => {
    const t = tables.get(tag);
    if (!t) throw new Error(`it has no ${tag} table`);
    return t;
  };
  const head = table("head").data;
  const hhea = table("hhea").data;
  const unitsPerEm = head.getUint16(18);
  if (unitsPerEm < 16 || unitsPerEm > 16384) throw new Error(`unitsPerEm is ${unitsPerEm}`);
  const ascent = hhea.getInt16(4);
  const descent = hhea.getInt16(6);
  const lineGap = hhea.getInt16(8);
  const advances = hhea.getUint16(34);

  const os2 = tables.get("OS/2")?.data;
  const avgWidth = textWidth(tables, advances) ?? (os2 ? os2.getInt16(2) : 0);
  if (!(avgWidth > 0)) throw new Error("it gives no character width: no advances for latin letters and no xAvgCharWidth");
  return { unitsPerEm, ascent, descent, lineGap, avgWidth };
}

// the system faces a fallback is fitted on, measured with readFontMetrics on
// the windows 11 files, and the faces metric-compatible with each, which
// linux ships in their place
export const FALLBACK_FACES = {
  Arial: { avgWidth: 40639 / 44, unitsPerEm: 2048, local: ["Arial", "ArialMT", "Liberation Sans", "Arimo"], generic: "sans-serif" },
  "Times New Roman": {
    avgWidth: 37308 / 44,
    unitsPerEm: 2048,
    local: ["Times New Roman", "TimesNewRomanPSMT", "Liberation Serif", "Tinos"],
    generic: "serif",
  },
  "Courier New": { avgWidth: 1229, unitsPerEm: 2048, local: ["Courier New", "CourierNewPSMT", "Liberation Mono", "Cousine"], generic: "monospace" },
} as const;

export type FallbackFace = keyof typeof FALLBACK_FACES;

// the bold and the italic of each system face, measured the same way on the
// same files, with the names their metric twins go by: a family that declares
// a bold or an italic has a fallback fitted to that file, drawn in these
export type FallbackVariant = "regular" | "bold" | "italic" | "boldItalic";

export const FALLBACK_VARIANTS: Record<FallbackFace, Record<Exclude<FallbackVariant, "regular">, { avgWidth: number; local: readonly string[] }>> = {
  Arial: {
    bold: { avgWidth: 44044 / 44, local: ["Arial Bold", "Arial-BoldMT", "Liberation Sans Bold", "Arimo Bold"] },
    italic: { avgWidth: 40639 / 44, local: ["Arial Italic", "Arial-ItalicMT", "Liberation Sans Italic", "Arimo Italic"] },
    boldItalic: { avgWidth: 44044 / 44, local: ["Arial Bold Italic", "Arial-BoldItalicMT", "Liberation Sans Bold Italic", "Arimo Bold Italic"] },
  },
  "Times New Roman": {
    bold: { avgWidth: 39594 / 44, local: ["Times New Roman Bold", "TimesNewRomanPS-BoldMT", "Liberation Serif Bold", "Tinos Bold"] },
    italic: { avgWidth: 36971 / 44, local: ["Times New Roman Italic", "TimesNewRomanPS-ItalicMT", "Liberation Serif Italic", "Tinos Italic"] },
    boldItalic: { avgWidth: 37888 / 44, local: ["Times New Roman Bold Italic", "TimesNewRomanPS-BoldItalicMT", "Liberation Serif Bold Italic", "Tinos Bold Italic"] },
  },
  "Courier New": {
    bold: { avgWidth: 1229, local: ["Courier New Bold", "CourierNewPS-BoldMT", "Liberation Mono Bold", "Cousine Bold"] },
    italic: { avgWidth: 1229, local: ["Courier New Italic", "CourierNewPS-ItalicMT", "Liberation Mono Italic", "Cousine Italic"] },
    boldItalic: { avgWidth: 1229, local: ["Courier New Bold Italic", "CourierNewPS-BoldItalicMT", "Liberation Mono Bold Italic", "Cousine Bold Italic"] },
  },
};

// the width and the names of a system face in one of its four cuts
export function fallbackVariant(face: FallbackFace, variant: FallbackVariant): { avgWidth: number; unitsPerEm: number; local: readonly string[] } {
  const regular = FALLBACK_FACES[face];
  if (variant === "regular") return regular;
  return { ...FALLBACK_VARIANTS[face][variant], unitsPerEm: regular.unitsPerEm };
}

export type FallbackOverrides = { sizeAdjust: number; ascent: number; descent: number; lineGap: number };

// as fractions: the fallback scaled to the font's width, and its line box
// set to the font's own, in the scaled em
export function fallbackOverrides(font: FontMetrics, face: FallbackFace, variant: FallbackVariant = "regular"): FallbackOverrides {
  const fallback = fallbackVariant(face, variant);
  const sizeAdjust = font.avgWidth / font.unitsPerEm / (fallback.avgWidth / fallback.unitsPerEm);
  const em = font.unitsPerEm * sizeAdjust;
  return {
    sizeAdjust,
    ascent: Math.abs(font.ascent) / em,
    descent: Math.abs(font.descent) / em,
    lineGap: Math.abs(font.lineGap) / em,
  };
}

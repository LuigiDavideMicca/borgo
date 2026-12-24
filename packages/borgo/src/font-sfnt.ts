// A font as its tables: read from a ttf, otf, woff or woff2, and written as an
// sfnt or as a woff2. The build converts what is not woff2 and cuts subsets
// with it; nothing here is read by a server.
import { brotliCompressSync, brotliDecompressSync, constants, inflateSync } from "node:zlib";
import { fontFormat } from "./font-metrics";

// what a font file says that cannot be: every reader below ends here, never
// in a RangeError, a loop or an allocation the file asked for
export class FontDataError extends Error {}

export type Sfnt = {
  // 0x00010000 or "true" for glyf outlines, "OTTO" for CFF
  flavor: number;
  tables: Map<string, Uint8Array>;
};

const MAX_SFNT = 128 * 1024 * 1024;
const MAX_TABLES = 512;

const refuse = (message: string): never => {
  throw new FontDataError(message);
};

// a cursor that never reads past its bytes
export class Reader {
  at: number;
  private readonly view: DataView;
  constructor(
    readonly bytes: Uint8Array,
    at = 0,
    private readonly what = "the font",
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = at;
    if (at < 0 || at > bytes.length) refuse(`${what} is read past its end`);
  }
  private need(n: number): number {
    const at = this.at;
    if (n < 0 || at + n > this.bytes.length) refuse(`${this.what} is read past its end`);
    this.at = at + n;
    return at;
  }
  get left(): number {
    return this.bytes.length - this.at;
  }
  u8 = (): number => this.view.getUint8(this.need(1));
  u16 = (): number => this.view.getUint16(this.need(2));
  i16 = (): number => this.view.getInt16(this.need(2));
  u32 = (): number => this.view.getUint32(this.need(4));
  take = (n: number): Uint8Array => {
    const at = this.need(n);
    return this.bytes.subarray(at, at + n);
  };
  skip = (n: number): void => void this.need(n);
  tag = (): string => String.fromCharCode(...this.take(4));
  // woff2's 255UInt16
  u255 = (): number => {
    const code = this.u8();
    if (code === 253) return this.u16();
    if (code === 255) return this.u8() + 253;
    if (code === 254) return this.u8() + 506;
    return code;
  };
}

export const sliceOf = (bytes: Uint8Array, offset: number, length: number, what: string): Uint8Array => {
  if (offset < 0 || length < 0 || offset + length > bytes.length) refuse(`${what} runs past the end of its table`);
  return bytes.subarray(offset, offset + length);
};

const tagBytes = (tag: string): number[] => [tag.charCodeAt(0), tag.charCodeAt(1), tag.charCodeAt(2), tag.charCodeAt(3)];
const validTag = (tag: string) => /^[\x20-\x7e]{4}$/.test(tag);

function addTable(tables: Map<string, Uint8Array>, tag: string, data: Uint8Array): void {
  if (!validTag(tag)) refuse("a table has a name that is not four printable characters");
  if (tables.has(tag)) refuse(`it names the ${tag} table twice`);
  tables.set(tag, data);
}

// the byte ranges a directory names: none may lie over the directory or over
// another. A file that names one megabyte 512 times is a megabyte to read
// and half a gigabyte to write back, and no real font shares bytes
function refuseShared(ranges: { tag: string; offset: number; length: number }[], directoryEnd: number): void {
  const taken = ranges.filter((r) => r.length > 0).sort((a, b) => a.offset - b.offset);
  let end = directoryEnd;
  let last = "";
  for (const r of taken) {
    if (r.offset < end) refuse(last === "" ? `the ${r.tag} table lies over the directory of the file` : `the ${r.tag} and ${last} tables name the same bytes`);
    end = r.offset + r.length;
    last = r.tag;
  }
}

function readSfnt(bytes: Uint8Array): Sfnt {
  const r = new Reader(bytes);
  const flavor = r.u32();
  const count = r.u16();
  if (count === 0 || count > MAX_TABLES) refuse(`it names ${count} tables`);
  r.skip(6);
  const tables = new Map<string, Uint8Array>();
  const ranges: { tag: string; offset: number; length: number }[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const tag = r.tag();
    r.skip(4);
    const offset = r.u32();
    const length = r.u32();
    total += length;
    if (total > MAX_SFNT) refuse(`its tables declare more than ${MAX_SFNT} bytes`);
    ranges.push({ tag, offset, length });
    addTable(tables, tag, sliceOf(bytes, offset, length, `the ${tag} table`));
  }
  refuseShared(ranges, 12 + count * 16);
  return { flavor, tables };
}

function readWoff(bytes: Uint8Array): Sfnt {
  const r = new Reader(bytes, 4);
  const flavor = r.u32();
  r.skip(4);
  const count = r.u16();
  if (count === 0 || count > MAX_TABLES) refuse(`it names ${count} tables`);
  r.at = 44;
  const tables = new Map<string, Uint8Array>();
  // asked of the whole directory before a table is inflated
  const ranges: { tag: string; offset: number; length: number }[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const tag = r.tag();
    const offset = r.u32();
    const length = r.u32();
    total += r.u32();
    r.skip(4);
    if (total > MAX_SFNT) refuse(`its tables declare more than ${MAX_SFNT} bytes once inflated`);
    ranges.push({ tag, offset, length });
  }
  refuseShared(ranges, 44 + count * 20);
  r.at = 44;
  for (let i = 0; i < count; i++) {
    const tag = r.tag();
    const offset = r.u32();
    const compressed = r.u32();
    const original = r.u32();
    r.skip(4);
    const raw = sliceOf(bytes, offset, compressed, `the ${tag} table`);
    let data = raw;
    if (compressed < original) {
      try {
        data = new Uint8Array(inflateSync(raw, { maxOutputLength: original }));
      } catch (error) {
        refuse(`the ${tag} table does not inflate: ${(error as Error).message}`);
      }
    }
    if (data.length !== original) refuse(`the ${tag} table inflates to ${data.length} bytes, not the ${original} it declares`);
    addTable(tables, tag, data);
  }
  return { flavor, tables };
}

// woff2's table directory names the common tables by index
const KNOWN_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep",
  "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE",
  "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt",
  "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar",
  "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

function readBase128(r: Reader): number {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = r.u8();
    if (i === 0 && byte === 0x80) refuse("a malformed table length");
    if (value > 0x01ffffff) refuse("a table length past 32 bits");
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  return refuse("a table length longer than five bytes");
}

function readWoff2(bytes: Uint8Array): Sfnt {
  const r = new Reader(bytes, 4);
  const flavor = r.u32();
  r.skip(4);
  const count = r.u16();
  if (count === 0 || count > MAX_TABLES) refuse(`it names ${count} tables`);
  r.skip(2);
  const sfntSize = r.u32();
  const compressedSize = r.u32();
  if (sfntSize > MAX_SFNT) refuse(`it declares ${sfntSize} bytes once decompressed`);
  r.at = 48;
  const entries: { tag: string; original: number; length: number; transformed: boolean }[] = [];
  let declared = 0;
  for (let i = 0; i < count; i++) {
    const flags = r.u8();
    const index = flags & 0x3f;
    const tag = index === 63 ? r.tag() : (KNOWN_TAGS[index] ?? refuse(`table index ${index} names no table`));
    const version = flags >> 6;
    const original = readBase128(r);
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    const length = transformed ? readBase128(r) : original;
    declared += length;
    if (declared > MAX_SFNT || original > MAX_SFNT) refuse(`its tables declare more than ${MAX_SFNT} bytes`);
    entries.push({ tag, original, length, transformed });
  }
  let stream: Uint8Array;
  try {
    stream = new Uint8Array(brotliDecompressSync(sliceOf(bytes, r.at, compressedSize, "the compressed font"), { maxOutputLength: Math.max(declared, 1) }));
  } catch (error) {
    return refuse(`the font does not decompress: ${(error as Error).message}`);
  }
  if (stream.length !== declared) refuse(`its tables take ${declared} bytes of a stream of ${stream.length}`);
  const raw = new Map<string, { data: Uint8Array; transformed: boolean; original: number }>();
  let offset = 0;
  for (const e of entries) {
    if (!validTag(e.tag)) refuse("a table has a name that is not four printable characters");
    if (raw.has(e.tag)) refuse(`it names the ${e.tag} table twice`);
    raw.set(e.tag, { data: stream.subarray(offset, offset + e.length), transformed: e.transformed, original: e.original });
    offset += e.length;
  }
  const tables = new Map<string, Uint8Array>();
  for (const [tag, t] of raw) {
    if (!t.transformed) tables.set(tag, t.data);
    else if (tag !== "glyf" && tag !== "loca" && tag !== "hmtx") refuse(`the ${tag} table is transformed in a way woff2 does not define`);
  }
  const glyf = raw.get("glyf");
  const loca = raw.get("loca");
  let xMins: Int16Array | null = null;
  if (glyf?.transformed) {
    if (!loca?.transformed) refuse("its glyf table is transformed and its loca table is not");
    if (loca!.data.length !== 0) refuse("a transformed loca table holds bytes");
    const rebuilt = rebuildGlyf(glyf.data);
    tables.set("glyf", rebuilt.glyf);
    tables.set("loca", rebuilt.loca);
    xMins = rebuilt.xMins;
    const head = tables.get("head");
    if (!head || head.length < 54) refuse("it has no head table");
    // the copy is the file's own bytes: the format of loca goes into one of ours
    const copy = head!.slice();
    new DataView(copy.buffer, copy.byteOffset).setUint16(50, rebuilt.long ? 1 : 0);
    tables.set("head", copy);
  } else if (loca?.transformed) refuse("its loca table is transformed and its glyf table is not");
  const hmtx = raw.get("hmtx");
  if (hmtx?.transformed) tables.set("hmtx", rebuildHmtx(hmtx.data, tables, xMins));
  return { flavor, tables };
}

// one point of a simple glyph, as woff2 packs it: a flag byte and one to four more
function triplet(flag: number, r: Reader): { dx: number; dy: number } {
  const sign = (f: number, v: number) => (f & 1 ? v : -v);
  if (flag < 10) return { dx: 0, dy: sign(flag, ((flag & 14) << 7) + r.u8()) };
  if (flag < 20) return { dx: sign(flag, (((flag - 10) & 14) << 7) + r.u8()), dy: 0 };
  if (flag < 84) {
    const b0 = flag - 20;
    const b1 = r.u8();
    return { dx: sign(flag, 1 + (b0 & 0x30) + (b1 >> 4)), dy: sign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f)) };
  }
  if (flag < 120) {
    const b0 = flag - 84;
    return { dx: sign(flag, 1 + (Math.floor(b0 / 12) << 8) + r.u8()), dy: sign(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + r.u8()) };
  }
  if (flag < 124) {
    const a = r.u8();
    const b = r.u8();
    const c = r.u8();
    return { dx: sign(flag, (a << 4) + (b >> 4)), dy: sign(flag >> 1, ((b & 0x0f) << 8) + c) };
  }
  const a = r.u16();
  const b = r.u16();
  return { dx: sign(flag, a), dy: sign(flag >> 1, b) };
}

class Writer {
  private chunks: Uint8Array[] = [];
  length = 0;
  bytes(b: Uint8Array | number[]): void {
    const chunk = b instanceof Uint8Array ? b : Uint8Array.from(b);
    this.chunks.push(chunk);
    this.length += chunk.length;
  }
  u16(v: number): void {
    this.bytes([(v >> 8) & 0xff, v & 0xff]);
  }
  pad(to: number): void {
    const rest = this.length % to;
    if (rest) this.bytes(new Uint8Array(to - rest));
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

const i16Bytes = (v: number): number[] => {
  if (v < -32768 || v > 32767) refuse("a glyph's coordinate does not fit sixteen bits");
  return [(v >> 8) & 0xff, v & 0xff];
};

// a simple glyph in the form glyf keeps it: flags, then the xs, then the ys
function simpleGlyph(ends: number[], points: { dx: number; dy: number; on: boolean }[], instructions: Uint8Array, bbox: number[] | null, overlap: boolean): Uint8Array {
  const flags: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  let x = 0;
  let y = 0;
  let xMin = 0;
  let yMin = 0;
  let xMax = 0;
  let yMax = 0;
  points.forEach((p, i) => {
    let flag = p.on ? 1 : 0;
    if (i === 0 && overlap) flag |= 0x40;
    if (p.dx === 0) flag |= 0x10;
    else if (p.dx > -256 && p.dx < 256) {
      flag |= 0x02 | (p.dx > 0 ? 0x10 : 0);
      xs.push(Math.abs(p.dx));
    } else xs.push(...i16Bytes(p.dx));
    if (p.dy === 0) flag |= 0x20;
    else if (p.dy > -256 && p.dy < 256) {
      flag |= 0x04 | (p.dy > 0 ? 0x20 : 0);
      ys.push(Math.abs(p.dy));
    } else ys.push(...i16Bytes(p.dy));
    flags.push(flag);
    x += p.dx;
    y += p.dy;
    if (i === 0) {
      xMin = xMax = x;
      yMin = yMax = y;
    } else {
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  });
  // a run of one flag is the flag, the repeat bit and how many more
  const packed: number[] = [];
  for (let i = 0; i < flags.length; ) {
    let run = 1;
    while (i + run < flags.length && flags[i + run] === flags[i] && run < 256) run++;
    if (run > 1) packed.push(flags[i]! | 0x08, run - 1);
    else packed.push(flags[i]!);
    i += run;
  }
  const w = new Writer();
  w.bytes(i16Bytes(ends.length));
  for (const v of bbox ?? [xMin, yMin, xMax, yMax]) w.bytes(i16Bytes(v));
  for (const end of ends) w.u16(end);
  w.u16(instructions.length);
  w.bytes(instructions);
  w.bytes(packed);
  w.bytes(xs);
  w.bytes(ys);
  return w.done();
}

const MAX_GLYPH_POINTS = 1 << 20;

// glyf and loca from woff2's transformed glyf: seven streams, a glyph at a time
function rebuildGlyf(data: Uint8Array): { glyf: Uint8Array; loca: Uint8Array; long: boolean; xMins: Int16Array } {
  const h = new Reader(data, 0, "the transformed glyf table");
  h.skip(2);
  const options = h.u16();
  const numGlyphs = h.u16();
  const indexFormat = h.u16();
  if (indexFormat > 1) refuse("the glyf table names a loca format that is neither short nor long");
  const sizes = [h.u32(), h.u32(), h.u32(), h.u32(), h.u32(), h.u32(), h.u32()];
  let at = h.at;
  const streams = sizes.map((size) => {
    const part = sliceOf(data, at, size, "a stream of the glyf table");
    at += size;
    return part;
  });
  const [contours, nPoints, flagStream, glyphStream, composites, bboxes, instructionStream] = streams.map((s) => new Reader(s, 0, "a stream of the glyf table")) as [Reader, Reader, Reader, Reader, Reader, Reader, Reader];
  const bitmapLength = ((numGlyphs + 31) >> 5) << 2;
  const bitmap = bboxes.take(bitmapLength);
  let overlaps: Uint8Array | null = null;
  if (options & 1) overlaps = sliceOf(data, at, (numGlyphs + 7) >> 3, "the overlap bitmap of the glyf table");
  const out = new Writer();
  const offsets: number[] = [];
  const xMins = new Int16Array(numGlyphs);
  const pad = indexFormat === 0 ? 2 : 4;
  for (let g = 0; g < numGlyphs; g++) {
    offsets.push(out.length);
    const n = contours.i16();
    const explicit = (bitmap[g >> 3]! & (0x80 >> (g & 7))) !== 0;
    if (n === 0) {
      if (explicit) refuse("an empty glyph has a bounding box");
      continue;
    }
    if (n === -1) {
      if (!explicit) refuse("a composite glyph has no bounding box");
      const start = composites.at;
      let instructions = false;
      for (let parts = 0; ; parts++) {
        if (parts > 4096) refuse("a composite glyph has more parts than any font");
        const flags = composites.u16();
        composites.skip(2);
        composites.skip(flags & 0x0001 ? 4 : 2);
        if (flags & 0x0008) composites.skip(2);
        else if (flags & 0x0040) composites.skip(4);
        else if (flags & 0x0080) composites.skip(8);
        if (flags & 0x0100) instructions = true;
        if (!(flags & 0x0020)) break;
      }
      const body = composites.bytes.subarray(start, composites.at);
      const box = [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()];
      xMins[g] = box[0]!;
      out.bytes([0xff, 0xff]);
      for (const v of box) out.bytes(i16Bytes(v));
      out.bytes(body);
      if (instructions) {
        const length = glyphStream.u255();
        out.u16(length);
        out.bytes(instructionStream.take(length));
      }
      out.pad(pad);
      continue;
    }
    if (n < -1) refuse("a glyph has a negative number of contours");
    const ends: number[] = [];
    let total = 0;
    for (let c = 0; c < n; c++) {
      total += nPoints.u255();
      if (total > MAX_GLYPH_POINTS) refuse("a glyph has more points than any font");
      ends.push(total - 1);
    }
    if (total === 0 || ends.some((end, i) => end < (i ? ends[i - 1]! + 1 : 0) || end > 0xffff)) refuse("a glyph has a contour of no point");
    const flags = flagStream.take(total);
    const points: { dx: number; dy: number; on: boolean }[] = [];
    for (let p = 0; p < total; p++) {
      const flag = flags[p]!;
      points.push({ ...triplet(flag & 0x7f, glyphStream), on: !(flag >> 7) });
    }
    const instructionLength = glyphStream.u255();
    const instructions = instructionStream.take(instructionLength);
    const box = explicit ? [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()] : null;
    const glyph = simpleGlyph(ends, points, instructions, box, overlaps ? (overlaps[g >> 3]! & (0x80 >> (g & 7))) !== 0 : false);
    xMins[g] = new DataView(glyph.buffer, glyph.byteOffset).getInt16(2);
    out.bytes(glyph);
    out.pad(pad);
    if (out.length > MAX_SFNT) refuse("its glyphs are larger than any font");
  }
  offsets.push(out.length);
  if (indexFormat === 0 && out.length > 0x1fffe) refuse("its glyphs do not fit the short loca table it names");
  const loca = new Uint8Array(offsets.length * (indexFormat === 0 ? 2 : 4));
  const view = new DataView(loca.buffer);
  offsets.forEach((offset, i) => (indexFormat === 0 ? view.setUint16(i * 2, offset / 2) : view.setUint32(i * 4, offset)));
  return { glyf: out.done(), loca, long: indexFormat === 1, xMins };
}

// hmtx with the left side bearings woff2 left out: each is its glyph's xMin
function rebuildHmtx(data: Uint8Array, tables: Map<string, Uint8Array>, xMins: Int16Array | null): Uint8Array {
  const hhea = tables.get("hhea");
  const maxp = tables.get("maxp");
  if (!hhea || hhea.length < 36 || !maxp || maxp.length < 6) refuse("a transformed hmtx table needs hhea and maxp");
  if (!xMins) refuse("a transformed hmtx table needs a transformed glyf table");
  const numGlyphs = new DataView(maxp!.buffer, maxp!.byteOffset).getUint16(4);
  const numH = new DataView(hhea!.buffer, hhea!.byteOffset).getUint16(34);
  if (numH === 0 || numH > numGlyphs || xMins!.length !== numGlyphs) refuse("hhea counts more advances than the font has glyphs");
  const r = new Reader(data, 0, "the transformed hmtx table");
  const flags = r.u8();
  if (flags & 0xfc || !(flags & 3)) refuse("the hmtx table is transformed in a way woff2 does not define");
  const advances: number[] = [];
  for (let i = 0; i < numH; i++) advances.push(r.u16());
  const lsb: number[] = [];
  for (let i = 0; i < numH; i++) lsb.push(flags & 1 ? xMins![i]! : r.i16());
  for (let i = numH; i < numGlyphs; i++) lsb.push(flags & 2 ? xMins![i]! : r.i16());
  const out = new Uint8Array(numH * 4 + (numGlyphs - numH) * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < numH; i++) {
    view.setUint16(i * 4, advances[i]!);
    view.setInt16(i * 4 + 2, lsb[i]!);
  }
  for (let i = numH; i < numGlyphs; i++) view.setInt16(numH * 4 + (i - numH) * 2, lsb[i]!);
  return out;
}

// The tables of a font file, whatever it is packed as. A table is the file's
// own bytes where they were not compressed: copy one before writing into it
export function decodeFont(bytes: Uint8Array): Sfnt {
  const format = fontFormat(bytes);
  if (!format) refuse("it is not a font: no ttf, otf, woff or woff2 signature");
  try {
    const sfnt = format === "woff2" ? readWoff2(bytes) : format === "woff" ? readWoff(bytes) : readSfnt(bytes);
    for (const tag of ["head", "hhea", "maxp"]) if (!sfnt.tables.has(tag)) refuse(`it has no ${tag} table`);
    if (sfnt.tables.get("head")!.length < 54) refuse("its head table is cut short");
    return sfnt;
  } catch (error) {
    if (error instanceof FontDataError) throw error;
    // a DataView read past a table, a stack too deep: the file's doing, said as one
    throw new FontDataError(`it cannot be read as a font: ${(error as Error).message}`);
  }
}

const pad4 = (n: number) => (n + 3) & ~3;

export function tableChecksum(data: Uint8Array): number {
  let sum = 0;
  const whole = data.length & ~3;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < whole; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
  let last = 0;
  for (let i = whole; i < data.length; i++) last |= data[i]! << (24 - (i - whole) * 8);
  return (sum + (last >>> 0)) >>> 0;
}

// the tables in the order an sfnt lists them, with a head that says nothing of a checksum yet
function prepared(sfnt: Sfnt, lossless: boolean): [string, Uint8Array][] {
  const tables = [...sfnt.tables].filter(([tag]) => tag !== "DSIG").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // the bound of the readers, held again where a font is written
  let total = 0;
  for (const [, data] of tables) total += data.length;
  if (total > MAX_SFNT) refuse(`its tables are more than ${MAX_SFNT} bytes together`);
  return tables.map(([tag, data]): [string, Uint8Array] => {
    if (tag !== "head") return [tag, data];
    const head = data.slice();
    const view = new DataView(head.buffer);
    view.setUint32(8, 0);
    // bit 11: the font went through a lossless repacking, as woff2 asks to be told
    if (lossless) view.setUint16(16, view.getUint16(16) | 0x0800);
    return [tag, head];
  });
}

// An sfnt: the directory, the tables padded to four bytes, every checksum
// and head's adjustment of the whole. A signature is left out: it signed other bytes
export function encodeSfnt(sfnt: Sfnt, lossless = false): Uint8Array {
  const tables = prepared(sfnt, lossless);
  const count = tables.length;
  let size = 12 + count * 16;
  for (const [, data] of tables) size += pad4(data.length);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, sfnt.flavor);
  view.setUint16(4, count);
  const log = Math.floor(Math.log2(count));
  view.setUint16(6, (1 << log) * 16);
  view.setUint16(8, log);
  view.setUint16(10, count * 16 - (1 << log) * 16);
  let offset = 12 + count * 16;
  let headAt = -1;
  tables.forEach(([tag, data], i) => {
    const at = 12 + i * 16;
    out.set(tagBytes(tag), at);
    view.setUint32(at + 4, tableChecksum(data));
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, data.length);
    out.set(data, offset);
    if (tag === "head") headAt = offset;
    offset += pad4(data.length);
  });
  if (headAt >= 0) view.setUint32(headAt + 8, (0xb1b0afba - tableChecksum(out)) >>> 0);
  return out;
}

function base128(value: number): number[] {
  const out = [value & 0x7f];
  for (let v = Math.floor(value / 128); v > 0; v = Math.floor(v / 128)) out.unshift((v & 0x7f) | 0x80);
  return out;
}

// A woff2 of the tables as they are: glyf and loca kept whole (the null
// transform the format allows), everything in one brotli stream
export function encodeWoff2(sfnt: Sfnt): Uint8Array {
  // head's checksum adjustment is of the sfnt a reader rebuilds: the one encodeSfnt writes
  const whole = encodeSfnt(sfnt, true);
  const tables = [...decodeFont(whole).tables].sort(([a], [b]) => {
    // loca follows glyf, as the format asks; the rest by name
    const key = (tag: string) => (tag === "loca" ? "glyf\u0001" : tag);
    return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
  });
  const directory: number[] = [];
  let total = 0;
  for (const [tag, data] of tables) {
    const index = KNOWN_TAGS.indexOf(tag);
    const version = tag === "glyf" || tag === "loca" ? 3 : 0;
    directory.push((version << 6) | (index < 0 ? 63 : index));
    if (index < 0) directory.push(...tagBytes(tag));
    directory.push(...base128(data.length));
    total += data.length;
  }
  const stream = new Uint8Array(total);
  let at = 0;
  for (const [, data] of tables) {
    stream.set(data, at);
    at += data.length;
  }
  const compressed = brotliCompressSync(stream, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT,
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: stream.length,
    },
  });
  const length = pad4(48 + directory.length + compressed.length);
  const out = new Uint8Array(length);
  const view = new DataView(out.buffer);
  out.set(tagBytes("wOF2"), 0);
  view.setUint32(4, sfnt.flavor);
  view.setUint32(8, length);
  view.setUint16(12, tables.length);
  view.setUint32(16, whole.length);
  view.setUint32(20, compressed.length);
  out.set(directory, 48);
  out.set(compressed, 48 + directory.length);
  return out;
}

// A font whose directory names the same bytes more than once: a small file
// that would be written out many times its size. Refused where it is read.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFont, encodeSfnt, FontDataError } from "../src/font-sfnt";

const WOFF = new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/fonts", "inter-latin-400-normal.woff")));
const TTF = encodeSfnt(decodeFont(WOFF));

// an sfnt of `count` tables, each naming [offset, offset+length) of a body of `body` bytes
function sfntOf(entries: { tag: string; offset: number; length: number }[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x00010000);
  v.setUint16(4, entries.length);
  entries.forEach((e, i) => {
    const at = 12 + i * 16;
    for (let c = 0; c < 4; c++) bytes[at + c] = e.tag.charCodeAt(c);
    v.setUint32(at + 8, e.offset);
    v.setUint32(at + 12, e.length);
  });
  return bytes;
}

// what a toy file is refused for once its directory is taken: it has no tables of a font
const NOT_A_FONT = "it has no head table";

const refusal = (bytes: Uint8Array): string => {
  try {
    decodeFont(bytes);
  } catch (error) {
    expect(error).toBeInstanceOf(FontDataError);
    return (error as Error).message;
  }
  return "";
};

describe("tables that share bytes", () => {
  test("512 tables naming the same megabyte are refused, not read as 512 MiB", () => {
    const head = 12 + 512 * 16;
    const body = 1024 * 1024;
    const entries = Array.from({ length: 512 }, (_, i) => ({ tag: `T${String(i).padStart(3, "0")}`, offset: head, length: body }));
    const before = process.memoryUsage().rss;
    const started = performance.now();
    expect(refusal(sfntOf(entries, head + body))).toMatch(/the same bytes|more than/);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(process.memoryUsage().rss - before).toBeLessThan(64 * 1024 * 1024);
  });
  test("two tables that overlap by one byte are refused; two that touch are not", () => {
    const head = 12 + 2 * 16;
    expect(refusal(sfntOf([{ tag: "aaaa", offset: head, length: 8 }, { tag: "bbbb", offset: head + 7, length: 8 }], head + 16))).toContain("the same bytes");
    expect(refusal(sfntOf([{ tag: "aaaa", offset: head, length: 8 }, { tag: "bbbb", offset: head + 8, length: 8 }], head + 16))).toBe(NOT_A_FONT);
    // an empty table shares nothing
    expect(refusal(sfntOf([{ tag: "aaaa", offset: head, length: 8 }, { tag: "bbbb", offset: head + 4, length: 0 }], head + 16))).toBe(NOT_A_FONT);
  });
  test("a table that lies over the directory is refused", () => {
    const head = 12 + 2 * 16;
    expect(refusal(sfntOf([{ tag: "aaaa", offset: 0, length: 20 }, { tag: "bbbb", offset: head, length: 8 }], head + 16))).toContain("directory");
  });
  test("a woff whose tables are stored over each other is refused", () => {
    const woff = WOFF.slice();
    const v = new DataView(woff.buffer);
    const count = v.getUint16(12);
    // the second table is given the offset, the sizes and so the bytes of the first
    for (const field of [4, 8, 12]) v.setUint32(44 + 20 + field, v.getUint32(44 + field));
    expect(count).toBeGreaterThan(1);
    expect(refusal(woff)).toContain("the same bytes");
  });
  test("a real font is still read, and written back the same", () => {
    expect(encodeSfnt(decodeFont(TTF))).toEqual(TTF);
    expect(decodeFont(WOFF).tables.size).toBeGreaterThan(8);
  });
});

// A font cut to the characters an app names. Every glyph keeps its number -
// the ones left out are emptied, not removed - so every table that names
// glyphs by number (GPOS, GDEF, hmtx, kern, HVAR, post) stays true as it is.
// Kept: the glyphs of the characters, the parts of a composite, and whatever a
// kept glyph can become by a substitution of GSUB. What cannot be cut for
// certain is refused, never cut by guess.
import { FontDataError, Reader, sliceOf, type Sfnt } from "./font-sfnt";

// a font this cannot cut, said so the build can name the way out
export class SubsetRefusal extends Error {}

// tables that name glyphs in ways this does not follow: a subset that kept
// them as they are would show a hole where one of their glyphs was emptied
const NOT_FOLLOWED: Record<string, string> = {
  "CFF ": "its outlines are CFF (PostScript), which this build cannot cut",
  CFF2: "its outlines are CFF2, which this build cannot cut",
  COLR: "it is a colour font (COLR), whose layers this build does not follow",
  "SVG ": "it is a colour font (SVG), whose glyphs this build does not follow",
  sbix: "it is a bitmap font (sbix)",
  CBDT: "it is a bitmap font (CBDT)",
  EBDT: "it has embedded bitmaps (EBDT)",
  bdat: "it has embedded bitmaps (bdat)",
  morx: "it substitutes glyphs with AAT tables (morx), which this build does not follow",
  mort: "it substitutes glyphs with AAT tables (mort), which this build does not follow",
  Silf: "it is shaped by Graphite tables, which this build does not follow",
  MATH: "it has a MATH table, whose glyph variants this build does not follow",
  JSTF: "it has a JSTF table, whose substitutions this build does not follow",
  just: "it has an AAT justification table, which this build does not follow",
};

const MAX_WORK = 20_000_000;

const u16At = (t: Uint8Array, at: number): number => {
  if (at < 0 || at + 2 > t.length) throw new FontDataError("a table is read past its end");
  return (t[at]! << 8) | t[at + 1]!;
};
const u32At = (t: Uint8Array, at: number): number => u16At(t, at) * 65536 + u16At(t, at + 2);

// every character the font maps, with its glyph: the widest unicode subtable
export function characterMap(cmap: Uint8Array, numGlyphs: number): Map<number, number> {
  const count = u16At(cmap, 2);
  let best: { format: number; offset: number } | null = null;
  for (let i = 0; i < count; i++) {
    const platform = u16At(cmap, 4 + i * 8);
    const encoding = u16At(cmap, 6 + i * 8);
    const offset = u32At(cmap, 8 + i * 8);
    const unicode = platform === 0 ? encoding !== 5 : platform === 3 && (encoding === 1 || encoding === 10);
    if (!unicode) continue;
    const format = u16At(cmap, offset);
    if (format === 12 && best?.format !== 12) best = { format, offset };
    else if (format === 4 && !best) best = { format, offset };
  }
  if (!best) throw new SubsetRefusal("it has no unicode character map of format 4 or 12");
  const map = new Map<number, number>();
  const put = (code: number, glyph: number) => {
    if (glyph > 0 && glyph < numGlyphs && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) map.set(code, glyph);
  };
  const at = best.offset;
  if (best.format === 12) {
    const groups = u32At(cmap, at + 12);
    let total = 0;
    for (let g = 0; g < groups; g++) {
      const start = u32At(cmap, at + 16 + g * 12);
      const end = u32At(cmap, at + 20 + g * 12);
      const glyph = u32At(cmap, at + 24 + g * 12);
      if (end < start || end > 0x10ffff) throw new FontDataError("the character map has a group out of order or past unicode");
      total += end - start + 1;
      if (total > 0x110000) throw new FontDataError("the character map maps more characters than unicode has");
      for (let code = start; code <= end; code++) put(code, glyph + (code - start));
    }
    return map;
  }
  const segments = u16At(cmap, at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  let total = 0;
  for (let s = 0; s < segments; s++) {
    const end = u16At(cmap, ends + s * 2);
    const start = u16At(cmap, starts + s * 2);
    if (end < start) throw new FontDataError("the character map has a segment out of order");
    total += end - start + 1;
    if (total > 0x20000) throw new FontDataError("the character map maps a character twice over");
    const delta = u16At(cmap, deltas + s * 2);
    const range = u16At(cmap, ranges + s * 2);
    for (let code = start; code <= end && code < 0xffff; code++) {
      if (range === 0) put(code, (code + delta) & 0xffff);
      else {
        const glyphAt = ranges + s * 2 + range + (code - start) * 2;
        if (glyphAt + 2 > cmap.length) continue;
        const glyph = u16At(cmap, glyphAt);
        if (glyph !== 0) put(code, (glyph + delta) & 0xffff);
      }
    }
  }
  return map;
}

// one way a glyph becomes another: every glyph of needs kept makes the glyphs of gives kept
type Rule = { needs: number[]; gives: number[] };

function coverage(t: Uint8Array, at: number, spend: (n: number) => void): number[] {
  const format = u16At(t, at);
  const count = u16At(t, at + 2);
  const glyphs: number[] = [];
  if (format === 1) {
    spend(count);
    for (let i = 0; i < count; i++) glyphs.push(u16At(t, at + 4 + i * 2));
    return glyphs;
  }
  if (format !== 2) throw new SubsetRefusal("its GSUB table has a coverage of a format this build does not read");
  for (let i = 0; i < count; i++) {
    const start = u16At(t, at + 4 + i * 6);
    const end = u16At(t, at + 6 + i * 6);
    const index = u16At(t, at + 8 + i * 6);
    if (end < start || index !== glyphs.length) throw new FontDataError("a coverage of GSUB is out of order");
    spend(end - start + 1);
    for (let g = start; g <= end; g++) glyphs.push(g);
  }
  return glyphs;
}

// every substitution of GSUB as a rule, whatever script or feature asks for
// it: more than a page can reach, and so never less
export function substitutionRules(gsub: Uint8Array): Rule[] {
  let work = 0;
  const spend = (n: number) => {
    work += n;
    if (work > MAX_WORK) throw new SubsetRefusal("its GSUB table is larger than this build follows");
  };
  const rules: Rule[] = [];
  if (u16At(gsub, 0) !== 1) throw new SubsetRefusal("its GSUB table is of a version this build does not read");
  const list = u16At(gsub, 8);
  const lookups = u16At(gsub, list);
  for (let l = 0; l < lookups; l++) {
    const lookup = list + u16At(gsub, list + 2 + l * 2);
    const type = u16At(gsub, lookup);
    const subtables = u16At(gsub, lookup + 4);
    for (let s = 0; s < subtables; s++) {
      spend(1);
      let at = lookup + u16At(gsub, lookup + 6 + s * 2);
      let kind = type;
      if (kind === 7) {
        if (u16At(gsub, at) !== 1) throw new SubsetRefusal("its GSUB table has an extension of a format this build does not read");
        kind = u16At(gsub, at + 2);
        at += u32At(gsub, at + 4);
        if (kind === 7) throw new FontDataError("an extension of GSUB names an extension");
      }
      const format = u16At(gsub, at);
      // a rule in context substitutes nothing itself: it sends glyphs to other lookups of this list, each read here as if it always ran
      if (kind === 5 || kind === 6) continue;
      const covered = () => coverage(gsub, at + u16At(gsub, at + 2), spend);
      if (kind === 1 && format === 1) {
        const delta = u16At(gsub, at + 4);
        for (const g of covered()) rules.push({ needs: [g], gives: [(g + delta) & 0xffff] });
      } else if (kind === 1 && format === 2) {
        const glyphs = covered();
        if (u16At(gsub, at + 4) < glyphs.length) throw new FontDataError("a substitution of GSUB covers more glyphs than it replaces");
        glyphs.forEach((g, i) => rules.push({ needs: [g], gives: [u16At(gsub, at + 6 + i * 2)] }));
      } else if ((kind === 2 || kind === 3) && format === 1) {
        const glyphs = covered();
        if (u16At(gsub, at + 4) < glyphs.length) throw new FontDataError("a substitution of GSUB covers more glyphs than it replaces");
        glyphs.forEach((g, i) => {
          const set = at + u16At(gsub, at + 6 + i * 2);
          const n = u16At(gsub, set);
          spend(n);
          const gives: number[] = [];
          for (let k = 0; k < n; k++) gives.push(u16At(gsub, set + 2 + k * 2));
          rules.push({ needs: [g], gives });
        });
      } else if (kind === 4 && format === 1) {
        const glyphs = covered();
        if (u16At(gsub, at + 4) < glyphs.length) throw new FontDataError("a substitution of GSUB covers more glyphs than it replaces");
        glyphs.forEach((g, i) => {
          const set = at + u16At(gsub, at + 6 + i * 2);
          const ligatures = u16At(gsub, set);
          for (let k = 0; k < ligatures; k++) {
            const lig = set + u16At(gsub, set + 2 + k * 2);
            const parts = u16At(gsub, lig + 2);
            if (parts === 0) throw new FontDataError("a ligature of GSUB is made of no glyph");
            spend(parts);
            const needs = [g];
            for (let p = 0; p < parts - 1; p++) needs.push(u16At(gsub, lig + 4 + p * 2));
            rules.push({ needs, gives: [u16At(gsub, lig)] });
          }
        });
      } else if (kind === 8 && format === 1) {
        const glyphs = covered();
        const back = u16At(gsub, at + 4);
        const ahead = u16At(gsub, at + 6 + back * 2);
        const countAt = at + 8 + back * 2 + ahead * 2;
        if (u16At(gsub, countAt) < glyphs.length) throw new FontDataError("a substitution of GSUB covers more glyphs than it replaces");
        glyphs.forEach((g, i) => rules.push({ needs: [g], gives: [u16At(gsub, countAt + 2 + i * 2)] }));
      } else {
        throw new SubsetRefusal(`its GSUB table has a lookup of type ${kind}, format ${format}, which this build does not follow`);
      }
    }
  }
  return rules;
}

function closeOverSubstitutions(kept: Set<number>, rules: Rule[], numGlyphs: number): void {
  // a rule waits on its first glyph that is not kept yet, and is asked again when that one comes
  const waiting = new Map<number, Rule[]>();
  const queue: Rule[] = [...rules];
  let work = 0;
  while (queue.length) {
    const rule = queue.pop()!;
    if (++work > MAX_WORK) throw new SubsetRefusal("its GSUB table is larger than this build follows");
    const missing = rule.needs.find((g) => !kept.has(g));
    if (missing !== undefined) {
      const list = waiting.get(missing);
      if (list) list.push(rule);
      else waiting.set(missing, [rule]);
      continue;
    }
    for (const g of rule.gives) {
      if (g >= numGlyphs || kept.has(g)) continue;
      kept.add(g);
      const woken = waiting.get(g);
      if (woken) {
        waiting.delete(g);
        queue.push(...woken);
      }
    }
  }
}

// where each glyph's outline sits in glyf
function glyphOffsets(loca: Uint8Array, long: boolean, numGlyphs: number, glyfLength: number): number[] {
  const offsets: number[] = [];
  for (let i = 0; i <= numGlyphs; i++) {
    const offset = long ? u32At(loca, i * 4) : u16At(loca, i * 2) * 2;
    if (offset > glyfLength || (i > 0 && offset < offsets[i - 1]!)) throw new FontDataError("the loca table points past the glyphs, or backwards");
    offsets.push(offset);
  }
  return offsets;
}

// the glyphs a composite is drawn from, added until none is new. A glyph that
// names itself, by any way round, is added once and ends there
function closeOverComposites(kept: Set<number>, glyf: Uint8Array, offsets: number[], numGlyphs: number): void {
  const queue = [...kept];
  while (queue.length) {
    const g = queue.pop()!;
    const start = offsets[g]!;
    const end = offsets[g + 1]!;
    if (end - start < 10) continue;
    const r = new Reader(glyf.subarray(start, end), 0, "a glyph");
    if (r.i16() >= 0) continue;
    r.skip(8);
    for (let parts = 0; ; parts++) {
      if (parts > 4096) throw new FontDataError("a composite glyph has more parts than any font");
      const flags = r.u16();
      const part = r.u16();
      if (part >= numGlyphs) throw new FontDataError("a composite glyph names a glyph the font does not have");
      if (!kept.has(part)) {
        kept.add(part);
        queue.push(part);
      }
      r.skip(flags & 0x0001 ? 4 : 2);
      if (flags & 0x0008) r.skip(2);
      else if (flags & 0x0040) r.skip(4);
      else if (flags & 0x0080) r.skip(8);
      if (!(flags & 0x0020)) break;
    }
  }
}

const be16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const be32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];

// a character map of the kept characters alone: format 4 for the basic
// plane, and format 12 beside it when a character lies past it
function writeCharacterMap(pairs: [number, number][]): Uint8Array {
  type Run = { start: number; end: number; glyph: number };
  const runsOf = (list: [number, number][]): Run[] => {
    const runs: Run[] = [];
    for (const [code, glyph] of list) {
      const last = runs[runs.length - 1];
      if (last && code === last.end + 1 && glyph === last.glyph + (code - last.start)) last.end = code;
      else runs.push({ start: code, end: code, glyph });
    }
    return runs;
  };
  const basic = runsOf(pairs.filter(([code]) => code < 0xffff));
  const segments = [...basic, { start: 0xffff, end: 0xffff, glyph: 0 }];
  const n = segments.length;
  const log = Math.floor(Math.log2(n));
  const four: number[] = [
    ...be16(4), ...be16(16 + n * 8), ...be16(0), ...be16(n * 2), ...be16((1 << log) * 2), ...be16(log), ...be16(n * 2 - (1 << log) * 2),
    ...segments.flatMap((s) => be16(s.end)), ...be16(0), ...segments.flatMap((s) => be16(s.start)),
    ...segments.flatMap((s) => be16(s.start === 0xffff ? 1 : (s.glyph - s.start) & 0xffff)), ...segments.flatMap(() => be16(0)),
  ];
  if (four.length > 0xffff) throw new SubsetRefusal("the subset names more scattered characters than a character map of format 4 holds - name ranges");
  const beyond = pairs.some(([code]) => code >= 0xffff);
  if (!beyond) return Uint8Array.from([...be16(0), ...be16(1), ...be16(3), ...be16(1), ...be32(12), ...four]);
  const groups = runsOf(pairs);
  const twelve = [...be16(12), ...be16(0), ...be32(16 + groups.length * 12), ...be32(0), ...be32(groups.length), ...groups.flatMap((g) => [...be32(g.start), ...be32(g.end), ...be32(g.glyph)])];
  const padded = four.length % 2 ? [...four, 0] : four;
  return Uint8Array.from([...be16(0), ...be16(2), ...be16(3), ...be16(1), ...be32(20), ...be16(3), ...be16(10), ...be32(20 + padded.length), ...padded, ...twelve]);
}

// gvar with the variations of the emptied glyphs taken out, each glyph still at its number
function cutVariations(gvar: Uint8Array, kept: Set<number>, numGlyphs: number): Uint8Array {
  const r = new Reader(gvar, 0, "the gvar table");
  r.skip(4);
  const axes = r.u16();
  const tuples = r.u16();
  const tuplesAt = r.u32();
  const count = r.u16();
  const flags = r.u16();
  const dataAt = r.u32();
  if (count !== numGlyphs) throw new FontDataError("the gvar table counts other glyphs than the font has");
  const long = (flags & 1) === 1;
  const offsets: number[] = [];
  for (let i = 0; i <= count; i++) offsets.push(long ? r.u32() : r.u16() * 2);
  const shared = sliceOf(gvar, tuplesAt, axes * 2 * tuples, "the shared tuples of gvar");
  const parts: Uint8Array[] = [];
  const next: number[] = [0];
  let length = 0;
  for (let g = 0; g < count; g++) {
    if (offsets[g + 1]! < offsets[g]!) throw new FontDataError("the gvar table points backwards");
    if (kept.has(g)) {
      const data = sliceOf(gvar, dataAt + offsets[g]!, offsets[g + 1]! - offsets[g]!, "a glyph's variations");
      parts.push(data);
      length += data.length;
    }
    next.push(length);
  }
  const head = 20 + (count + 1) * 4;
  const out = new Uint8Array(head + shared.length + length);
  out.set(gvar.subarray(0, 8), 0);
  out.set([...be32(head), ...be16(count), ...be16(flags | 1), ...be32(head + shared.length)], 8);
  next.forEach((offset, i) => out.set(be32(offset), 20 + i * 4));
  out.set(shared, head);
  let at = head + shared.length;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export type Subset = {
  sfnt: Sfnt;
  // the characters of the request the font has, in order: what its unicode-range says
  characters: number[];
  glyphs: number;
  of: number;
};

// The font with the outlines of the wanted characters and nothing else drawn.
// wanted: code points; the ones the font does not map are left out of the answer
export function subsetFont(font: Sfnt, wanted: Iterable<number>): Subset {
  for (const [tag, why] of Object.entries(NOT_FOLLOWED)) if (font.tables.has(tag)) throw new SubsetRefusal(why);
  const table = (tag: string): Uint8Array => font.tables.get(tag) ?? (() => { throw new SubsetRefusal(`it has no ${tag} table`); })();
  try {
    const glyf = table("glyf");
    const loca = table("loca");
    const head = table("head");
    const maxp = table("maxp");
    const numGlyphs = u16At(maxp, 4);
    if (numGlyphs === 0) throw new FontDataError("it has no glyph");
    const map = characterMap(table("cmap"), numGlyphs);
    const pairs: [number, number][] = [];
    for (const code of [...new Set(wanted)].sort((a, b) => a - b)) {
      const glyph = map.get(code);
      if (glyph !== undefined) pairs.push([code, glyph]);
    }
    const kept = new Set<number>([0, ...pairs.map(([, g]) => g)]);
    const gsub = font.tables.get("GSUB");
    if (gsub) closeOverSubstitutions(kept, substitutionRules(gsub), numGlyphs);
    const offsets = glyphOffsets(loca, u16At(head, 50) === 1, numGlyphs, glyf.length);
    closeOverComposites(kept, glyf, offsets, numGlyphs);

    const parts: Uint8Array[] = [];
    const next: number[] = [0];
    let length = 0;
    for (let g = 0; g < numGlyphs; g++) {
      if (kept.has(g) && offsets[g + 1]! > offsets[g]!) {
        const data = glyf.subarray(offsets[g]!, offsets[g + 1]!);
        parts.push(data);
        length += data.length;
        if (length % 4) {
          parts.push(new Uint8Array(4 - (length % 4)));
          length += 4 - (length % 4);
        }
      }
      next.push(length);
    }
    const long = length > 0x1fffe;
    const newGlyf = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      newGlyf.set(part, at);
      at += part.length;
    }
    const newLoca = new Uint8Array((numGlyphs + 1) * (long ? 4 : 2));
    next.forEach((offset, i) => newLoca.set(long ? be32(offset) : be16(offset / 2), i * (long ? 4 : 2)));
    const newHead = head.slice();
    newHead.set(be16(long ? 1 : 0), 50);

    const tables = new Map(font.tables);
    tables.set("glyf", newGlyf);
    tables.set("loca", newLoca);
    tables.set("head", newHead);
    tables.set("cmap", writeCharacterMap(pairs));
    // the advances of the emptied glyphs say nothing any more: zeroed, they
    // compress to nothing. The last advance is also every later glyph's, and stays
    const hhea = font.tables.get("hhea");
    const hmtx = font.tables.get("hmtx");
    if (hhea && hmtx && hhea.length >= 36) {
      const advances = u16At(hhea, 34);
      if (advances > 0 && advances <= numGlyphs && hmtx.length >= advances * 4 + (numGlyphs - advances) * 2) {
        const cut = hmtx.slice();
        for (let g = 0; g < numGlyphs; g++) {
          if (kept.has(g)) continue;
          if (g < advances - 1) cut.fill(0, g * 4, g * 4 + 4);
          else if (g >= advances) cut.fill(0, advances * 4 + (g - advances) * 2, advances * 4 + (g - advances) * 2 + 2);
        }
        tables.set("hmtx", cut);
      }
    }
    // the names of the glyphs are for tools that print a font, and a browser reads none: version 3 is the table without them
    const post = font.tables.get("post");
    if (post && post.length > 32 && u32At(post, 0) === 0x00020000) {
      const bare = post.slice(0, 32);
      bare.set(be32(0x00030000), 0);
      tables.set("post", bare);
    }
    const gvar = font.tables.get("gvar");
    if (gvar) tables.set("gvar", cutVariations(gvar, kept, numGlyphs));
    tables.delete("DSIG");
    return { sfnt: { flavor: font.flavor, tables }, characters: pairs.map(([code]) => code), glyphs: kept.size, of: numGlyphs };
  } catch (error) {
    if (error instanceof SubsetRefusal || error instanceof FontDataError) throw error;
    throw new FontDataError(`it cannot be read as a font: ${(error as Error).message}`);
  }
}

// code points as the unicode-range of a face: U+20-7E,U+A0
export function unicodeRangeOf(characters: readonly number[]): string {
  const hex = (n: number) => n.toString(16).toUpperCase();
  const parts: string[] = [];
  for (let i = 0; i < characters.length; ) {
    let j = i;
    while (j + 1 < characters.length && characters[j + 1] === characters[j]! + 1) j++;
    parts.push(j > i ? `U+${hex(characters[i]!)}-${hex(characters[j]!)}` : `U+${hex(characters[i]!)}`);
    i = j + 1;
  }
  return parts.join(",");
}

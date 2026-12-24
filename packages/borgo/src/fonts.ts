// fonts.ts at the app root: each defineFont there is a family the app serves
// itself. The build copies its files under content-hashed names, writes the
// @font-face rules and a fallback face fitted to the font's metrics, and puts
// the preloads and the stylesheet in the head of every document.

export type FontDisplay = "auto" | "block" | "swap" | "fallback" | "optional";
export type FontStyle = "normal" | "italic";
export type FallbackFont = "Arial" | "Times New Roman" | "Courier New";

// the characters a file is cut to at build: a unicode-range ("U+0020-007E, U+00A0"),
// or the ranges and the characters of a text together
export type FontSubset = string | { ranges?: string; text?: string };

export type FontSource = {
  // a font file of the app, relative to the app root: fonts/inter-400.woff2
  path: string;
  // 400, or "100 900" for a variable font
  weight?: number | string;
  style?: FontStyle;
  // the characters this file covers, for a family split in subsets: "U+0000-00FF, U+0131"
  unicodeRange?: string;
  // overrides the font's preload for this file
  preload?: boolean;
  // new in 2.0: the file cut to these characters at build, over the family's
  subset?: FontSubset;
  // new in 2.0: false serves a .ttf, .otf or .woff as it is; the build makes a woff2 of it otherwise
  convert?: boolean;
};

// a static file a social card draws the family with, at one weight and style:
// a card cannot draw a variable font at any instance but its default
export type FontCardSource = {
  path: string;
  weight: number;
  style?: FontStyle;
};

export type FontDeclaration = {
  family: string;
  src: FontSource[];
  // the files a card draws the family with, in place of src: one per weight
  // and style (and subset) it asks for. Never served to a browser
  card?: FontCardSource[];
  display?: FontDisplay;
  // a <link rel="preload"> for every file, unless the file says otherwise
  preload?: boolean;
  // after the fitted fallback in the stack: system-ui, sans-serif
  fallback?: string[];
  // the system face fitted to the font so the swap moves nothing, or false
  adjustFallback?: FallbackFont | false;
  // the custom property holding the stack; the class is its name without the dashes
  variable?: string;
  // new in 2.0: every file of the family cut to these characters at build
  subset?: FontSubset;
  // new in 2.0: false serves every .ttf, .otf and .woff of the family as it is
  convert?: boolean;
};

export type Font = {
  family: string;
  // a class setting font-family, in the build's stylesheet
  className: string;
  // a custom property on :root holding the same stack
  variable: string;
  style: { fontFamily: string };
  declaration: FontDeclaration;
};

const DISPLAYS: readonly string[] = ["auto", "block", "swap", "fallback", "optional"];
const FALLBACKS: readonly string[] = ["Arial", "Times New Roman", "Courier New"];
const GENERIC = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif",
  "ui-monospace", "ui-rounded", "math", "emoji", "fangsong", "-apple-system", "BlinkMacSystemFont",
]);
// written into css and html unescaped: nothing that can close a string, a rule or a tag
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;
// one range: U+0041, U+0000-00FF, or a wildcard U+4?? on its own - a wildcard
// with a range, U+4??-4FF, is css the browser drops
const RANGE_PART = /^U\+(?:([0-9A-F]{1,6})(?:-([0-9A-F]{1,6}))?|([0-9A-F]{0,5}\?{1,6}))$/i;
const VARIABLE = /^--[A-Za-z][A-Za-z0-9-]*$/;

// each range inside unicode and in order, as code points: null where the browser would drop it
export function unicodeRanges(range: string): [number, number][] | null {
  const ranges: [number, number][] = [];
  for (const part of range.split(",")) {
    const m = RANGE_PART.exec(part.trim());
    if (!m) return null;
    const [, low, high, wild] = m;
    if (wild && wild.length > 6) return null;
    const from = parseInt(wild ? wild.replaceAll("?", "0") : low!, 16);
    const to = parseInt(wild ? wild.replaceAll("?", "F") : (high ?? low)!, 16);
    if (to > 0x10ffff || from > to) return null;
    ranges.push([from, to]);
  }
  return ranges;
}

const MAX_SUBSET_TEXT = 100_000;

function checkSubset(subset: unknown, at: string): void {
  if (subset === undefined) return;
  const bad = () => new Error(`${at}: subset is a unicode-range, "U+0020-007E, U+00A0", or { ranges, text } - the characters the file is cut to`);
  if (typeof subset === "string") {
    if (!unicodeRanges(subset)) throw bad();
    return;
  }
  if (!subset || typeof subset !== "object" || Array.isArray(subset)) throw bad();
  const { ranges, text, ...rest } = subset as { ranges?: unknown; text?: unknown };
  if (Object.keys(rest).length || (ranges === undefined && text === undefined)) throw bad();
  if (ranges !== undefined && (typeof ranges !== "string" || !unicodeRanges(ranges))) throw bad();
  if (text !== undefined && (typeof text !== "string" || text === "" || text.length > MAX_SUBSET_TEXT)) throw bad();
}

// the code points a subset names, in order, each once; null when there is no subset
export function subsetCharacters(subset: FontSubset | undefined): number[] | null {
  if (subset === undefined) return null;
  const ranges = typeof subset === "string" ? subset : subset.ranges;
  const text = typeof subset === "string" ? undefined : subset.text;
  const points = new Set<number>();
  for (const [from, to] of ranges ? (unicodeRanges(ranges) ?? []) : []) for (let c = from; c <= to; c++) points.add(c);
  for (const ch of text ?? "") points.add(ch.codePointAt(0)!);
  return [...points].sort((a, b) => a - b);
}

export const slugOf = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const quoted = (name: string) => (GENERIC.has(name) ? name : `'${name}'`);

export const fallbackFamily = (family: string) => `${family} Fallback`;

function checkWeight(weight: unknown, at: string): void {
  const one = (w: number) => Number.isInteger(w) && w >= 1 && w <= 1000;
  if (weight === undefined) return;
  if (typeof weight === "number" && one(weight)) return;
  if (typeof weight === "string") {
    // digits only: Number() also reads 0x64 and 4e2, which css does not
    const words = weight.trim().split(/\s+/);
    const parts = words.every((w) => /^[1-9][0-9]{0,3}$/.test(w)) ? words.map(Number) : [NaN];
    if (parts.length === 1 && one(parts[0]!)) return;
    if (parts.length === 2 && one(parts[0]!) && one(parts[1]!) && parts[0]! <= parts[1]!) return;
  }
  throw new Error(`${at}: weight is a number from 1 to 1000, or a range "100 900" for a variable font`);
}

export function fallbackFor(d: FontDeclaration): FallbackFont | false {
  if (d.adjustFallback !== undefined) return d.adjustFallback;
  const stack = d.fallback ?? [];
  if (stack.some((f) => f === "monospace" || f === "ui-monospace")) return "Courier New";
  if (stack.some((f) => f === "serif" || f === "ui-serif")) return "Times New Roman";
  return "Arial";
}

const GENERIC_OF: Record<FallbackFont, string> = { Arial: "sans-serif", "Times New Roman": "serif", "Courier New": "monospace" };

export function fontStack(d: FontDeclaration): string {
  const adjust = fallbackFor(d);
  const rest = d.fallback ?? [adjust ? GENERIC_OF[adjust] : "sans-serif"];
  return [d.family, ...(adjust ? [fallbackFamily(d.family)] : []), ...rest].map(quoted).join(", ");
}

export const variableOf = (d: FontDeclaration): string => d.variable ?? `--font-${slugOf(d.family)}`;

// the shape of a declaration, where fonts.ts is written; what needs the files is checked at build
export function checkFont(d: FontDeclaration): void {
  if (!d || typeof d !== "object") throw new Error("defineFont: pass { family, src: [{ path, weight, style }] }");
  const { family, src, display, preload, fallback, adjustFallback, variable, card, subset, convert } = d;
  if (typeof family !== "string" || !SAFE_NAME.test(family) || family.trim() !== family) {
    throw new Error(`defineFont: family ${JSON.stringify(family)} is a name of letters, digits, spaces, - and _`);
  }
  const at = `defineFont(${JSON.stringify(family)})`;
  if (GENERIC.has(family.toLowerCase())) throw new Error(`${at}: ${family} is a generic family, which a font cannot be named`);
  if (!Array.isArray(src) || src.length === 0) throw new Error(`${at}: src lists the font's files, at least one`);
  src.forEach((s, i) => {
    const where = `${at} src[${i}]`;
    if (!s || typeof s !== "object") throw new Error(`${where}: an entry is { path, weight, style }`);
    if (typeof s.path !== "string" || s.path === "") throw new Error(`${where}: path is the file, relative to the app root`);
    checkWeight(s.weight, where);
    if (s.style !== undefined && s.style !== "normal" && s.style !== "italic") throw new Error(`${where}: style is "normal" or "italic"`);
    if (s.unicodeRange !== undefined && (typeof s.unicodeRange !== "string" || !unicodeRanges(s.unicodeRange))) {
      throw new Error(`${where}: unicodeRange is a list like "U+0000-00FF, U+0131"`);
    }
    if (s.preload !== undefined && typeof s.preload !== "boolean") throw new Error(`${where}: preload is true or false`);
    checkSubset(s.subset, where);
    if (s.convert !== undefined && typeof s.convert !== "boolean") throw new Error(`${where}: convert is true or false`);
    if ((s.subset ?? subset) !== undefined && (s.convert ?? convert) === false) {
      throw new Error(`${where}: a subset is written as a woff2 - leave convert on for a file that has a subset`);
    }
  });
  checkSubset(subset, at);
  if (convert !== undefined && typeof convert !== "boolean") throw new Error(`${at}: convert is true or false`);
  const faces = src.map((s) => `${String(s.weight ?? 400).trim().replace(/\s+/g, " ")}/${s.style ?? "normal"}/${s.unicodeRange ? JSON.stringify(unicodeRanges(s.unicodeRange)) : ""}/${JSON.stringify(s.subset ?? subset ?? "")}`);
  const twice = faces.findIndex((f, i) => faces.indexOf(f) !== i);
  if (twice >= 0) throw new Error(`${at} src[${twice}]: the same weight, style, unicodeRange and subset as src[${faces.indexOf(faces[twice]!)}] - one file per face`);
  if (card !== undefined) {
    if (!Array.isArray(card) || card.length === 0) throw new Error(`${at}: card lists static files a social card draws the family with, at least one - or leave it out`);
    card.forEach((s, i) => {
      const where = `${at} card[${i}]`;
      if (!s || typeof s !== "object") throw new Error(`${where}: an entry is { path, weight, style? }`);
      if (typeof s.path !== "string" || s.path === "") throw new Error(`${where}: path is the file, relative to the app root`);
      if (typeof s.weight !== "number" || !Number.isInteger(s.weight) || s.weight < 1 || s.weight > 1000) {
        throw new Error(`${where}: weight is one number from 1 to 1000 - a card file is a static face of one weight, not a range`);
      }
      if (s.style !== undefined && s.style !== "normal" && s.style !== "italic") throw new Error(`${where}: style is "normal" or "italic"`);
    });
    const paths = card.map((s) => s.path);
    const again = paths.findIndex((p, i) => paths.indexOf(p) !== i);
    if (again >= 0) throw new Error(`${at} card[${again}]: ${JSON.stringify(paths[again])} is listed twice`);
  }
  if (display !== undefined && !DISPLAYS.includes(display)) throw new Error(`${at}: display is one of ${DISPLAYS.join(", ")}`);
  if (preload !== undefined && typeof preload !== "boolean") throw new Error(`${at}: preload is true or false`);
  if (fallback !== undefined) {
    if (!Array.isArray(fallback) || fallback.some((f) => typeof f !== "string" || (!GENERIC.has(f) && (!SAFE_NAME.test(f) || f.trim() !== f)))) {
      throw new Error(`${at}: fallback is a list of family names, like ["system-ui", "sans-serif"]`);
    }
  }
  if (adjustFallback !== undefined && adjustFallback !== false && !FALLBACKS.includes(adjustFallback)) {
    throw new Error(`${at}: adjustFallback is "Arial", "Times New Roman", "Courier New" or false`);
  }
  if (variable !== undefined && (typeof variable !== "string" || !VARIABLE.test(variable))) {
    throw new Error(`${at}: variable is a custom property name, like --font-sans`);
  }
  if (variable === undefined && !slugOf(family)) throw new Error(`${at}: the family has no latin letter to name its variable after - give one, like variable: "--font-sans"`);
}

// A family the app serves itself. Import it where it is used: className and
// style set the family, and variable is a custom property for stylesheets
export function defineFont(declaration: FontDeclaration): Font {
  checkFont(declaration);
  const variable = variableOf(declaration);
  const fontFamily = fontStack(declaration);
  return { family: declaration.family, className: variable.slice(2), variable, style: { fontFamily }, declaration };
}

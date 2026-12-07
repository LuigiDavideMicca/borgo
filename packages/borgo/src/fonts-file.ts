// fonts.ts edited by `borgo font`: a declaration added at the end, or one it
// can find whole taken out. Anything it cannot edit for certain is left as it
// is, and the caller prints what to paste instead.
import type { FontDeclaration } from "./fonts";

export type Edit = { ok: true; text: string } | { ok: false; reason: string };

const IMPORT_LINE = 'import { defineFont } from "borgo-framework";';
const IMPORTED = /^import\s*\{[^}]*\bdefineFont\b(?!\s+as\b)[^}]*\}\s*from\s*["']borgo-framework["'];?[ \t]*$/m;

const RESERVED = new Set(
  ("break case catch class const continue debugger default delete do else enum export extends false finally for function if " +
    "import in instanceof new null return super switch this throw true try typeof var void while with yield let static " +
    "implements interface package private protected public await async of arguments eval undefined NaN Infinity defineFont")
    .split(" "),
);

export const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

export const usableExportName = (name: string) => IDENTIFIER.test(name) && !RESERVED.has(name);

// ibm-plex-sans is ibmPlexSans; a name a const cannot take gets a prefix
export function exportNameFor(id: string): string {
  const camel = id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9_$]/g, "");
  if (!camel || /^[0-9]/.test(camel) || RESERVED.has(camel)) return `font${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
  return camel;
}

// the code as the transpiler prints it: comments, spacing and semicolons the parser inferred made one form
const printed = (text: string): string | null => {
  try {
    return new Bun.Transpiler({ loader: "ts" }).transformSync(text);
  } catch {
    return null;
  }
};

const parses = (text: string): boolean => printed(text) !== null;

// the code as printed, comments gone, with strings that can only be paths emptied:
// a name is looked for here, including inside any other string, since self["inter"] is a use
const references = (text: string): string | null => printed(text)?.replace(/"[A-Za-z0-9/._ -]*"/g, '""') ?? null;

// a file whose names can be reached other than by plain identifier is not edited: a
// name built at runtime, a star export a declaration shadows, the file importing itself
const reachesAround = (text: string): string | null => {
  const code = references(text);
  if (code === null) return "fonts.ts does not parse as it is";
  if (/\bexport\s*\*/.test(code)) return "fonts.ts re-exports another module with export *, whose names a declaration of its own can shadow";
  if (/\b(?:eval|Function|globalThis|window|global|require)\b|\bimport\s*\(/.test(code)) return "fonts.ts reaches names at runtime (eval, globalThis, a dynamic import)";
  let imports: { path: string }[] = [];
  try {
    imports = new Bun.Transpiler({ loader: "ts" }).scan(text).imports;
  } catch {
    return "fonts.ts does not parse as it is";
  }
  if (imports.some((i) => /^(?:\.{1,2}\/|@\/)(?:.*\/)?fonts(?:\.[cm]?[jt]sx?)?$/.test(i.path))) return "fonts.ts imports itself";
  return null;
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function declarationSource(name: string, d: FontDeclaration, comment: string): string {
  const files = d.src.map((s) => {
    const parts = [`path: ${JSON.stringify(s.path)}`];
    if (s.weight !== undefined) parts.push(`weight: ${JSON.stringify(s.weight)}`);
    if (s.style && s.style !== "normal") parts.push(`style: ${JSON.stringify(s.style)}`);
    if (s.unicodeRange) parts.push(`unicodeRange: ${JSON.stringify(s.unicodeRange)}`);
    if (s.preload) parts.push("preload: true");
    return `    { ${parts.join(", ")} },`;
  });
  return [
    // u+2028 ends a line comment as a newline does
    `// ${comment.replace(/[\r\n\p{Zl}\p{Zp}]+/gu, " ")}`,
    `export const ${name} = defineFont({`,
    `  family: ${JSON.stringify(d.family)},`,
    ...(d.variable ? [`  variable: ${JSON.stringify(d.variable)},`] : []),
    "  src: [",
    ...files,
    "  ],",
    ...(d.fallback ? [`  fallback: ${JSON.stringify(d.fallback).replace(/,/g, ", ")},`] : []),
    "});",
    "",
  ].join("\n");
}

export const declaresFamily = (text: string, family: string): boolean =>
  new RegExp(`\\bfamily\\s*:\\s*(["'])${escapeRegExp(family)}\\1`, "i").test(text);

// null text is a fonts.ts that does not exist yet
export function addDeclaration(text: string | null, name: string, family: string, block: string): Edit {
  if (text === null) return { ok: true, text: `${IMPORT_LINE}\n\n${block}` };
  if (!parses(text)) return { ok: false, reason: "fonts.ts does not parse as it is" };
  if (declaresFamily(text, family)) return { ok: false, reason: `fonts.ts already declares ${family} - borgo font remove "${family}" first` };
  if (usesName(text, name)) {
    return { ok: false, reason: `fonts.ts already has a ${name} - give the export another name with --name` };
  }
  const around = reachesAround(text);
  if (around) return { ok: false, reason: around };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let head = text;
  const bom = text.startsWith(BOM) ? BOM : "";
  if (!IMPORTED.test(text.slice(bom.length))) {
    if (/\bdefineFont\b/.test(text)) return { ok: false, reason: "fonts.ts names defineFont other than by importing it from borgo-framework" };
    // under a hashbang, which must stay the first line
    const body = text.slice(bom.length);
    const bang = body.startsWith("#!") ? body.slice(0, body.indexOf("\n") + 1 || body.length) : "";
    head = `${bom}${bang}${bang && !bang.endsWith("\n") ? eol : ""}${IMPORT_LINE}${eol}${body.slice(bang.length)}`;
  }
  const next = `${head.replace(/\s*$/, "")}${eol}${eol}${block.replaceAll("\n", eol)}`;
  return { ok: true, text: next };
}

// the text with every string and comment blanked: a name inside a path is not a use of it
function codeOnly(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && text[j] !== "\n") j += text[j] === BACKSLASH ? 2 : 1;
      j = Math.min(j, text.length);
      out += ch + " ".repeat(j - i - 1) + (text[j] ?? "");
      i = j;
      continue;
    }
    if (ch === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      // a line comment ends at cr, u+2028 and u+2029 as well as at a newline
      const end = text[i + 1] === "/" ? text.slice(i).search(/[\r\n\p{Zl}\p{Zp}]/u) + i : text.indexOf("*/", i + 2) + 2;
      const stop = end <= i ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

const BACKSLASH = String.fromCharCode(92);
const BOM = String.fromCharCode(0xfeff);
// on codeOnly's output, where every string is its quotes around blanks
// a bare import "./setup" runs code, so it is not one of these
const IMPORT_STATEMENT = /\bimport\s+(?:type\s+)?(?:(?:[A-Za-z_$][\w$]*\s*,\s*)?(?:\{[^}]*\}|\*\s*as\s+[A-Za-z_$][\w$]*)|[A-Za-z_$][\w$]*)\s*from\s*(["'])\s*\1\s*;?/g;

// on the printed code, where comments are gone and escapes in names are decoded
const usesName = (text: string, name: string) => {
  const code = references(text);
  return code === null || new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(code);
};

// the end of the call that opens at `open`, skipping strings and comments; -1
// where the text has what this scanner does not read: a template literal
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      for (i++; i < text.length && text[i] !== ch; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "\n") return -1;
      }
      continue;
    }
    if (ch === "`") return -1;
    if (ch === "/" && text[i + 1] === "/") {
      const stop = text.slice(i).search(/[\r\n\p{Zl}\p{Zp}]/u);
      if (stop < 0) return -1;
      i += stop;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) return -1;
      i++;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")" && --depth === 0) return i;
  }
  return -1;
}

// what is left holds no code: imports and comments at most
export type Removal = { ok: true; text: string; name: string; empty: boolean } | { ok: false; reason: string };

const START = /^(?:\/\/[^\n]*\n)?export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*defineFont\s*\(/gm;
const FAMILY = /\bfamily\s*:\s*(["'])((?:(?!\1)[^\\\n])*)\1/g;
// the comment declarationSource writes, and no comment of the user's that happens to name Fontsource
const OWN_COMMENT = /^\/\/ .+ from Fontsource \(@fontsource(?:-variable)?\/[a-z0-9-]+\), [^:\r\n\p{Zl}\p{Zp}]+: \S+\/LICENSE\.txt\r?$/u;

// The text with the declaration cut out, for the caller to check by reading it
// as the build would: this scanner does not know every corner of the language
export function removeDeclaration(text: string, family: string): Removal {
  if (!parses(text)) return { ok: false, reason: "fonts.ts does not parse as it is" };
  const found: { start: number; declStart: number; end: number; name: string; families: string[] }[] = [];
  for (const m of text.matchAll(START)) {
    const open = m.index! + m[0].length - 1;
    const close = closingParen(text, open);
    if (close < 0) continue;
    let end = close + 1;
    if (text[end] === ";") end++;
    while (text[end] === " " || text[end] === "\t") end++;
    if (text[end] === "\r") end++;
    if (text[end] === "\n") end++;
    const body = text.slice(open, close + 1);
    const families = [...body.matchAll(FAMILY)].map((f) => f[2]!);
    found.push({ start: m.index!, declStart: m.index! + m[0].search(/export\s+const/), end, name: m[1]!, families });
  }
  const mine = found.filter((f) => f.families.some((name) => name.toLowerCase() === family.toLowerCase()));
  if (mine.length !== 1 || mine[0]!.families.length !== 1) {
    return {
      ok: false,
      reason: declaresFamily(text, family)
        ? `borgo cannot find the declaration of ${family} whole in fonts.ts - take it out by hand`
        : `fonts.ts does not declare ${family}`,
    };
  }
  const block = mine[0]!;
  // a comment line above it is borgo's own only when it says so
  let start = block.start;
  const first = text.slice(start, text.indexOf("\n", start));
  if (first.startsWith("//") && !OWN_COMMENT.test(first)) start = text.indexOf("\n", start) + 1;
  // blank lines closed up at the cut only: a template literal elsewhere keeps its own
  const left = text.slice(0, start);
  let right = text.slice(block.end);
  while (/(?:\r?\n){2}$/.test(left) && /^\r?\n/.test(right)) right = right.replace(/^\r?\n/, "");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const next = right === "" ? left.replace(/(?:\r?\n)+$/, eol) : left + right;
  const byHand = { ok: false as const, reason: `borgo cannot take ${family} out of fonts.ts for certain - take it out by hand` };
  if (!parses(next)) return { ok: false, reason: "fonts.ts would not parse with the declaration taken out - take it out by hand" };
  if (usesName(next, block.name)) {
    return { ok: false, reason: `fonts.ts uses ${block.name} elsewhere - take the declaration out by hand` };
  }
  const around = reachesAround(text);
  if (around) return { ok: false, reason: `${around} - take ${family} out by hand` };
  // what the parser makes of it, not what this scanner made of it: the cut is the
  // declaration and nothing else, it falls where statements meet, and closing the
  // gap joins no statement to another, as a line without a semicolon would
  const cut = text.slice(start, block.end);
  const declaration = printed(text.slice(block.declStart, block.end));
  if (declaration === null || printed(cut) !== declaration) return byHand;
  if (printed(text) !== printed(`${left}\n;\n${cut}\n;\n${right}`)) return byHand;
  if (printed(next) !== printed(`${left}\n;\n${right}`)) return byHand;
  // whole import statements only: a pattern that runs to the next ; swallows code written without them
  const rest = codeOnly(next.replace(BOM, ""))
    .replace(IMPORT_STATEMENT, "")
    .trim();
  return { ok: true, text: next, name: block.name, empty: rest === "" };
}

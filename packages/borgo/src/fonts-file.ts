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
    ...(d.card?.length
      ? [
          "  card: [",
          ...d.card.map((s) => `    { path: ${JSON.stringify(s.path)}, weight: ${s.weight}${s.style && s.style !== "normal" ? `, style: ${JSON.stringify(s.style)}` : ""} },`),
          "  ],",
        ]
      : []),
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
  const shape = readShape(text);
  if ("reason" in shape) return { ok: false, reason: shape.reason };
  if (shape.blocks.some((b) => b.family.toLowerCase() === family.toLowerCase())) {
    return { ok: false, reason: `fonts.ts already declares ${family} - borgo font remove "${family}" first` };
  }
  const imported = codeOnly(text).match(IMPORT_STATEMENT) ?? [];
  if (shape.blocks.some((b) => b.name === name) || imported.some((i) => new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(i))) {
    return { ok: false, reason: `fonts.ts already has a ${name} - give the export another name with --name` };
  }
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
  const after = readShape(next);
  if ("reason" in after) return { ok: false, reason: "fonts.ts would not read as it should with the declaration added" };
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
// the comment declarationSource writes, and no comment of the user's that happens to name Fontsource
const OWN_COMMENT = /^\/\/ [^\r\n\p{Zl}\p{Zp}]+ from Fontsource \(@fontsource(?:-variable)?\/[a-z0-9-]+\), [^:\r\n\p{Zl}\p{Zp}]+: \S+\/LICENSE\.txt\r?$/u;
const PRINTED_DECLARATION = /^export const ([A-Za-z_$][\w$]*) = defineFont\(([\s\S]*)\);\n$/;

// a literal of plain data as the transpiler prints it: objects, arrays, strings,
// numbers, true, false, null - nothing that runs or names a binding. The family
// is the top-level `family` key, when it is a plain string
export function readData(code: string): { family: string | null } | null {
  let i = 0;
  let family: string | null = null;
  let families = 0;
  const space = () => {
    while (i < code.length && /\s/.test(code[i]!)) i++;
  };
  const string = (): string | null => {
    const quote = code[i];
    const from = i;
    if (quote !== '"' && quote !== "'") return null;
    for (i++; i < code.length && code[i] !== quote; i++) {
      if (code[i] === BACKSLASH) i++;
      else if (code[i] === "\n") return null;
    }
    if (code[i++] !== quote) return null;
    return code.slice(from, i);
  };
  const value = (depth: number): boolean => {
    space();
    const ch = code[i];
    if (ch === '"' || ch === "'") return string() !== null;
    if (ch === "{" || ch === "[") {
      const close = ch === "{" ? "}" : "]";
      i++;
      for (;;) {
        space();
        if (code[i] === close) return i++, true;
        let key = "";
        if (ch === "{") {
          if (code[i] === '"' || code[i] === "'") {
            const quoted = string();
            if (quoted === null) return false;
            key = quoted.slice(1, -1);
          } else {
            const word = /^[A-Za-z_$][\w$]*/.exec(code.slice(i));
            if (!word) return false;
            key = word[0];
            i += key.length;
          }
          space();
          if (code[i++] !== ":") return false;
        }
        if (ch === "{" && depth === 0 && key === "family") {
          families++;
          space();
          const literal = /^"([^"\\\n]*)"/.exec(code.slice(i));
          family = literal ? literal[1]! : null;
        }
        if (!value(depth + 1)) return false;
        space();
        if (code[i] === ",") i++;
        else if (code[i] !== close) return false;
      }
    }
    const word = /^(?:-?[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?|true|false|null)(?![\w$])/.exec(code.slice(i));
    if (!word) return false;
    i += word[0].length;
    return true;
  };
  const ok = value(0);
  space();
  if (!ok || i !== code.length) return null;
  return { family: families === 1 ? family : null };
}

export const isData = (code: string): boolean => readData(code) !== null;

type Block = { start: number; declStart: number; end: number; name: string; family: string };

// what a gap between declarations may print as: an import of borgo-framework
// that binds defineFont to itself, if it names it at all
const IMPORT_PRINTED = /^import (?:type )?\{([^}]*)\} from "borgo-framework";$/;

function gapImports(printedGap: string): string[] | null {
  const names: string[] = [];
  for (const line of printedGap.split("\n")) {
    if (line === "") continue;
    const m = IMPORT_PRINTED.exec(line);
    if (!m) return null;
    for (const spec of m[1]!.split(",").map((s) => s.trim()).filter(Boolean)) {
      const [imported, local = imported] = spec.replace(/^type\s+/, "").split(/\s+as\s+/);
      if ((local === "defineFont" || imported === "defineFont") && local !== imported) return null;
      names.push(local!);
    }
  }
  return names;
}

// A fonts.ts borgo edits is one it can read whole: imports from borgo-framework,
// comments, and `export const name = defineFont({ ... })` whose argument is data.
// Any other code and nothing is edited - a guess at what code means was each time
// one more way to change it unseen. Every piece is printed on its own and the pieces
// must print the whole file: a comment opened in one piece and closed in another fails
export function readShape(text: string): { blocks: Block[]; imports: string[] } | { reason: string } {
  const other = { reason: "fonts.ts has code besides its font declarations" };
  const whole = printed(text);
  if (whole === null) return { reason: "fonts.ts does not parse as it is" };
  const blocks: Block[] = [];
  const imports: string[] = [];
  let expected = "";
  let at = 0;
  const gap = (piece: string): boolean => {
    const p = printed(piece);
    if (p === null) return false;
    const names = gapImports(p);
    if (!names) return false;
    // type-only imports print as nothing: every import statement written must be of borgo-framework
    // the hashbang blanked, not cut: a match's index must still point into the piece
    const code = codeOnly(piece.replace(BOM, "")).replace(/^#![^\n]*/, (bang) => " ".repeat(bang.length));
    let rest = code;
    for (const m of code.matchAll(IMPORT_STATEMENT)) {
      const written = piece.replace(BOM, "").slice(m.index!, m.index! + m[0].length);
      if (!/["']borgo-framework["']/.test(written)) return false;
      rest = rest.replace(m[0], "");
    }
    if (rest.trim() !== "") return false;
    imports.push(...names);
    expected += p;
    return true;
  };
  for (const m of text.matchAll(START)) {
    const declStart = m.index! + m[0].search(/export\s+const/);
    if (declStart < at) return other;
    const close = closingParen(text, m.index! + m[0].length - 1);
    if (close < 0) return other;
    let end = close + 1;
    if (text[end] === ";") end++;
    while (text[end] === " " || text[end] === "\t") end++;
    if (text[end] === "\r") end++;
    if (text[end] === "\n") end++;
    if (!gap(text.slice(at, declStart))) return other;
    const p = printed(text.slice(declStart, end)) ?? "";
    const decl = PRINTED_DECLARATION.exec(p);
    const data = decl && decl[1] === m[1] ? readData(decl[2]!) : null;
    if (!data?.family) return other;
    blocks.push({ start: m.index!, declStart, end, name: m[1]!, family: data.family });
    expected += p;
    at = end;
  }
  if (!gap(text.slice(at))) return other;
  if (whole !== expected) return other;
  if (blocks.length && !imports.includes("defineFont")) return other;
  return { blocks, imports };
}

export function removeDeclaration(text: string, family: string): Removal {
  const shape = readShape(text);
  if ("reason" in shape) {
    return { ok: false, reason: declaresFamily(text, family) ? `${shape.reason} - take ${family} out by hand` : `fonts.ts does not declare ${family}` };
  }
  const mine = shape.blocks.filter((b) => b.family.toLowerCase() === family.toLowerCase());
  if (mine.length !== 1) return { ok: false, reason: mine.length ? `fonts.ts declares ${family} more than once - take it out by hand` : `fonts.ts does not declare ${family}` };
  const block = mine[0]!;
  // a comment line above it is borgo's own only when it says so
  let start = block.start;
  const first = text.slice(start, block.declStart);
  if (start < block.declStart && !OWN_COMMENT.test(first.replace(/\n$/, ""))) start = block.declStart;
  // blank lines closed up at the cut only
  const left = text.slice(0, start);
  let right = text.slice(block.end);
  while (/(?:\r?\n){2}$/.test(left) && /^\r?\n/.test(right)) right = right.replace(/^\r?\n/, "");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const next = right === "" ? left.replace(/(?:\r?\n)+$/, eol) : left + right;
  const after = readShape(next);
  if ("reason" in after) {
    return { ok: false, reason: `borgo cannot take ${family} out of fonts.ts for certain - take it out by hand` };
  }
  return { ok: true, text: next, name: block.name, empty: after.blocks.length === 0 };
}

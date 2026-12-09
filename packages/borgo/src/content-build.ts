// content.ts at build: every Markdown file of every collection read once,
// its frontmatter checked against the collection's schema, rendered to HTML
// with marked, its code coloured by highlight.js when the app has it, its
// images replaced by the sizes the image build made of them, and every link
// it makes inside the site checked - a link to an entry that is not there, or
// to a heading the entry does not have, fails the build at its file and line.
// Runs in a process of its own (content-worker.ts): the schemas are code.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Marked, Renderer, type Token, type Tokens } from "marked";
import { CONTENT_DATE_KEY, NEVER_KEPT, fillPattern, type BuiltContent, type CollectionConfig, type ContentConfig, type ContentEntry, type StandardSchemaV1, type TocEntry } from "./content";
import { contentHash } from "./fonts-build";
import { fallbackSrc, srcsetFor } from "./images";
import { slashed, type TrailingSlash } from "./redirects";
import type { StaticImage } from "./image-types";

export const CONTENT_FILE = "content.ts";
export { BUILT_CONTENT_PATH as BUILT_CONTENT } from "./content-runtime";
const MARKDOWN = /\.md$/i;
// the kinds the image build makes sizes of, as images-build.ts reads them
export const CONTENT_IMAGE = /\.(jpe?g|png|webp|avif)$/i;
const DEFAULT_IMAGE_SIZES = "(min-width: 48rem) 48rem, 100vw";
const WORDS_PER_MINUTE = 220;
// every number of a frontmatter or a heading lives in these few kilobytes; a
// file larger than this is not prose someone wrote by hand
const MAX_FILE_BYTES = 4 * 1024 * 1024;

// the tags `html: true` keeps: text-level and structure, nothing that loads or runs
export const DEFAULT_HTML_TAGS: readonly string[] = [
  "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div",
  "dl", "dt", "em", "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark",
  "ol", "p", "pre", "q", "s", "samp", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
  "th", "thead", "time", "tr", "u", "ul", "var", "wbr",
];
const GLOBAL_ATTRIBUTES = new Set(["class", "id", "title", "lang", "dir", "role"]);
const TAG_ATTRIBUTES: Record<string, readonly string[]> = {
  a: ["href", "name", "rel", "hreflang"],
  img: ["src", "alt", "width", "height", "loading", "decoding"],
  td: ["colspan", "rowspan", "align", "headers"],
  th: ["colspan", "rowspan", "align", "scope", "headers"],
  col: ["span"],
  colgroup: ["span"],
  ol: ["start", "reversed", "type"],
  li: ["value"],
  details: ["open"],
  time: ["datetime"],
  q: ["cite"],
  blockquote: ["cite"],
  del: ["cite", "datetime"],
  ins: ["cite", "datetime"],
};
const URL_ATTRIBUTES = new Set(["href", "src", "cite"]);
const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

export class ContentRefused extends Error {
  constructor(readonly problems: string[]) {
    const shown = problems.slice(0, 50);
    super(
      `content.ts: ${problems.length} problem${problems.length === 1 ? "" : "s"} in the content\n` +
        shown.map((p) => `  ${p}`).join("\n") +
        (problems.length > shown.length ? `\n  and ${problems.length - shown.length} more` : ""),
    );
    this.name = "ContentRefused";
  }
}

export type ContentI18n = {
  languages: readonly string[];
  defaultLanguage: string;
  href(lang: string, key: string, params?: Record<string, string | string[]>): string;
};

export type Highlighter = {
  // the html of the code, coloured; null for a language it does not know
  highlight(code: string, lang: string): string | null;
};

export type CompileOptions = {
  // the app root, absolute
  root: string;
  // what the image build made of the collections' images, by their path from the root
  images?: Record<string, StaticImage>;
  i18n?: ContentI18n | null;
  highlighter?: Highlighter | null;
  // redirects.ts's: "always" spells every address of an entry with its slash,
  // or each one a page links to costs a 308
  trailingSlash?: TrailingSlash | null;
};

export type SearchEntry = { url: string; slug: string; title: string; heading: string; id: string; text: string };

export type CompileResult = {
  content: BuiltContent;
  // name -> text of each search index, written to /assets under its name
  search: { name: string; text: string }[];
  notes: string[];
};

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const posix = (path: string) => path.split(sep).join("/");
const fromRoot = (root: string, path: string) => posix(relative(root, path)) || ".";

// highlight.js, from the app: an optional peer, as sharp is. null when the app has none
export function loadHighlighter(root: string): Highlighter | null {
  const require = createRequire(join(root, "package.json"));
  let hljs: { getLanguage(name: string): unknown; highlight(code: string, options: { language: string; ignoreIllegals: boolean }): { value: string } };
  try {
    const loaded = require("highlight.js") as typeof hljs & { default?: typeof hljs };
    hljs = loaded.default ?? loaded;
  } catch {
    return null;
  }
  return {
    highlight: (code, lang) => (lang && hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : null),
  };
}

/** github-slugger: the ids GitHub gives headings, so a link written for GitHub works here too */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /g, "-");
    let id = base;
    let n = seen.get(base) ?? 0;
    while (seen.has(id)) id = `${base}-${++n}`;
    seen.set(base, n);
    seen.set(id, seen.get(id) ?? 0);
    return id;
  };
}

/** accents stripped, every run of anything but a-z and 0-9 a -, "section" for none; a second one -2 */
export function asciiSlugger(): (text: string) => string {
  const used = new Map<string, number>();
  return (text) => {
    const base =
      text
        .normalize("NFKD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "section";
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };
}

// a glob of exclude, matched against a path from the collection's folder
const globMatches = (glob: string, path: string) => new Bun.Glob(glob).match(path);

// the Markdown files of a collection and the images beside them, as absolute
// paths. A name starting with _ or . is left out - drafts, notes - and a
// symbolic link is refused: whatever it points at would be published
export function listCollection(root: string, dir: string, exclude: readonly string[] = []): { markdown: string[]; images: string[] } {
  const top = resolve(root, dir);
  if (!existsSync(top) || !statSync(top).isDirectory()) throw new ContentRefused([`content.ts: the folder ${JSON.stringify(dir)} is not there`]);
  const markdown: string[] = [];
  const images: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const full = join(at, entry.name);
      const rel = posix(relative(top, full));
      if (exclude.some((g) => globMatches(g, rel) || (entry.isDirectory() && globMatches(g, `${rel}/`)))) continue;
      if (entry.isSymbolicLink() || lstatSync(full).isSymbolicLink()) {
        throw new ContentRefused([`${fromRoot(root, full)} is a symbolic link - put the file itself in ${dir}`]);
      }
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && MARKDOWN.test(entry.name)) markdown.push(full);
      else if (entry.isFile() && CONTENT_IMAGE.test(entry.name)) images.push(full);
    }
  };
  walk(top);
  return { markdown, images };
}

// the images of every collection, from the app root, for the image build
export function contentImagePaths(root: string, config: ContentConfig): string[] {
  const out: string[] = [];
  for (const col of Object.values(config.collections)) {
    out.push(...listCollection(root, col.dir, col.exclude).images.map((p) => fromRoot(root, p)));
  }
  return out;
}

type Frontmatter = { data: Record<string, unknown>; body: string; bodyLine: number; keyLines: Map<string, number> };

// --- at the top, closed by --- or ..., YAML between. Lines count from 1
export function splitFrontmatter(source: string, file: string): Frontmatter {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const keyLines = new Map<string, number>();
  if (!/^---[ \t]*\n/.test(text)) return { data: {}, body: text, bodyLine: 1, keyLines };
  const lines = text.split("\n");
  const close = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
  if (close < 0) throw new ContentRefused([`${file}:1: the frontmatter opened here is never closed with ---`]);
  const yaml = lines.slice(1, close).join("\n");
  let data: unknown;
  try {
    data = yaml.trim() === "" ? {} : Bun.YAML.parse(yaml);
  } catch (error) {
    const line = (error as { line?: number }).line;
    const message = ((error as Error).message || "is not YAML").replace(/^YAML Parse error:\s*/, "");
    throw new ContentRefused([`${file}:${typeof line === "number" ? line + 1 : 2}: the frontmatter is not YAML: ${message}`]);
  }
  if (data === null || data === undefined) data = {};
  if (typeof data !== "object" || Array.isArray(data)) throw new ContentRefused([`${file}:2: the frontmatter is a list of key: value lines`]);
  const why = yamlRefusal(data);
  if (why) throw new ContentRefused([`${file}:2: the frontmatter ${why}`]);
  lines.slice(1, close).forEach((line, i) => {
    const key = line.match(/^(?:"([^"]+)"|'([^']+)'|([^\s:#][^:#]*?))\s*:(?:\s|$)/);
    const name = key?.[1] ?? key?.[2] ?? key?.[3];
    if (name !== undefined && !keyLines.has(name)) keyLines.set(name, i + 2);
  });
  return { data: data as Record<string, unknown>, body: lines.slice(close + 1).join("\n"), bodyLine: close + 2, keyLines };
}

// a frontmatter's values are a tree: an alias (*name) that repeats a value,
// one that names its own parent, a key that would set a prototype, and more
// nodes than a page's frontmatter has are refused before any schema sees them
export const MAX_FRONTMATTER_NODES = 10_000;
const REFUSED_KEYS = new Set(["__proto__", CONTENT_DATE_KEY]);

export function yamlRefusal(value: unknown): string | null {
  const seen = new Set<object>();
  let nodes = 0;
  const walk = (v: unknown, at: string): string | null => {
    if (++nodes > MAX_FRONTMATTER_NODES) return `has more than ${MAX_FRONTMATTER_NODES} values - aliases that repeat one another, or not a frontmatter`;
    if (!v || typeof v !== "object") return null;
    if (seen.has(v)) return `repeats a value at ${at} through an alias (*name) - write each value where it is used`;
    seen.add(v);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const why = walk(v[i], `${at}[${i}]`);
        if (why) return why;
      }
      return null;
    }
    for (const key of Object.keys(v)) {
      if (REFUSED_KEYS.has(key)) return `has the key ${JSON.stringify(key)} at ${at || "the top"}, which the build does not take`;
      const why = walk((v as Record<string, unknown>)[key], at ? `${at}.${key}` : key);
      if (why) return why;
    }
    return null;
  };
  return walk(value, "");
}

const issuePath = (issue: StandardSchemaV1.Issue): PropertyKey[] =>
  (issue.path ?? []).map((p) => (typeof p === "object" && p !== null && "key" in p ? p.key : (p as PropertyKey)));

// the values .borgo/content.json carries: what JSON does, and a Date
function jsonRefusal(value: unknown, at: string, path: object[] = []): string | null {
  if (value && typeof value === "object" && path.includes(value)) return `${at} holds itself, which JSON cannot carry`;
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isFinite(value) ? null : `${at} is ${value}, which JSON cannot carry`;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? `${at} is an invalid date` : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const why = jsonRefusal(value[i], `${at}[${i}]`, [...path, value]);
      if (why) return why;
    }
    return null;
  }
  if (typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    for (const [k, v] of Object.entries(value)) {
      if (REFUSED_KEYS.has(k)) return `${at} has the key ${JSON.stringify(k)}, which the build does not take`;
      const why = jsonRefusal(v, `${at}.${k}`, [...path, value]);
      if (why) return why;
    }
    return null;
  }
  return `${at} is a ${typeof value === "object" ? (value as object).constructor?.name ?? "object" : typeof value}, which the build cannot keep - return strings, numbers, booleans, lists, objects or dates from the schema`;
}

export function serializeContent(content: BuiltContent): string {
  return JSON.stringify(content, function (this: Record<string, unknown>, key, value) {
    const raw = this[key];
    return raw instanceof Date ? { [CONTENT_DATE_KEY]: raw.toISOString() } : value;
  });
}

// what a reader sees of some tokens: no markup, no code blocks
function plain(tokens: readonly Token[] | undefined): string {
  let out = "";
  for (const token of tokens ?? []) {
    const t = token as Tokens.Generic;
    if (t.type === "code" || t.type === "html" || t.type === "hr" || t.type === "def") continue;
    if (t.type === "br" || t.type === "space") out += " ";
    else if (t.type === "list") out += (t.items as Tokens.ListItem[]).map((item) => plain(item.tokens)).join(" ") + " ";
    else if (t.type === "table") {
      const table = t as Tokens.Table;
      out += [table.header, ...table.rows].map((row) => row.map((cell) => plain(cell.tokens)).join(" ")).join(" ") + " ";
    } else if (t.tokens) out += plain(t.tokens) + (t.type === "paragraph" || t.type === "heading" ? " " : "");
    else if (typeof t.text === "string") out += t.text;
  }
  return out;
}

const unescapeHtml = (text: string) =>
  text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

export const plainText = (tokens: readonly Token[] | undefined) => unescapeHtml(plain(tokens)).replace(/\s+/g, " ").trim();

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return cut.slice(0, at > max / 2 ? at : max).replace(/[\s,;:(—-]+$/, "") + "…";
}

// the line of each token: the top level's raws are the source in order, and a
// child's raw is found inside its parent's from where the last one ended
function assignLines(tokens: readonly Token[], body: string, firstLine: number): WeakMap<object, number> {
  const starts: number[] = [0];
  for (let i = 0; i < body.length; i++) if (body[i] === "\n") starts.push(i + 1);
  const lineAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return firstLine + lo;
  };
  const lines = new WeakMap<object, number>();
  const children = (t: Tokens.Generic): Token[] => {
    if (t.type === "list") return t.items as Token[];
    if (t.type === "table") {
      const table = t as unknown as Tokens.Table;
      return [...table.header, ...table.rows.flat()].flatMap((cell) => cell.tokens);
    }
    return (t.tokens as Token[] | undefined) ?? [];
  };
  const visit = (list: readonly Token[], parentRaw: string, parentOffset: number, sequential: boolean) => {
    let cursor = 0;
    for (const token of list) {
      const raw = (token as { raw?: string }).raw ?? "";
      let at = sequential ? cursor : parentRaw.indexOf(raw, cursor);
      if (at < 0) at = cursor;
      lines.set(token, lineAt(parentOffset + at));
      visit(children(token as Tokens.Generic), raw, parentOffset + at, false);
      if (raw) cursor = at + raw.length;
    }
  };
  visit(tokens, body, 0, true);
  return lines;
}

const hasScheme = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href);

// what a browser reads an address as: entities decoded, the blanks and
// controls it skips dropped, so jav&#x61;script: and java\tscript: are what they are
function decodedUrl(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16))))
    .replace(/&#(\d+);?/g, (_, dec) => String.fromCodePoint(Math.min(0x10ffff, parseInt(dec, 10))))
    .replace(/&colon;/gi, ":")
    .replace(/&tab;|&newline;/gi, "")
    .replace(/&amp;/gi, "&")
    .replace(/[\x00-\x20\x7f-\x9f]/g, "");
}

// an address a document may carry: relative, or of a scheme that loads no code
export function safeUrl(value: string): boolean {
  const url = decodedUrl(value);
  const colon = url.indexOf(":");
  if (colon < 0) return true;
  const before = url.slice(0, colon);
  // a colon after a / ? or # is in the path, the query or the fragment
  if (/[/?#]/.test(before)) return true;
  return SAFE_SCHEMES.has(before.toLowerCase());
}

const VOID_TAGS = new Set(["br", "col", "hr", "img", "wbr"]);

// raw HTML of a Markdown file, kept as far as the collection allows: a tag of
// the list with its safe attributes, rewritten; any other tag, and any < or >
// that opens none, as text; comments dropped. `open` is the tags this entry
// opened and has not closed, shared by every block of raw HTML in it: a
// closer that names none of them is dropped, one that names an outer one
// closes the inner ones first, and the entry closes what is left at its end
// (closeAll), so its HTML cannot close the page's elements around it nor
// leave one open over what follows. Without `open`, the block is balanced alone.
// Attribute names never hold a <, so a scan from one < stops at the next:
// linear on any input
export function sanitizeHtml(html: string, allowed: ReadonlySet<string>, open?: string[]): string {
  const stack = open ?? [];
  const tag = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|[<>]/g;
  const out = html.replace(tag, (match, closing: string | undefined, name: string | undefined, attrs: string | undefined) => {
    if (match === "<") return "&lt;";
    if (match === ">") return "&gt;";
    if (match.startsWith("<!--")) return "";
    const lower = name!.toLowerCase();
    if (!allowed.has(lower) || NEVER_KEPT.has(lower)) return escapeHtml(match);
    if (closing) {
      if (VOID_TAGS.has(lower)) return "";
      const at = stack.lastIndexOf(lower);
      if (at < 0) return "";
      return stack.splice(at).reverse().map((t) => `</${t}>`).join("");
    }
    const kept: string[] = [];
    const perTag = TAG_ATTRIBUTES[lower] ?? [];
    for (const m of (attrs ?? "").matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const attr = m[1]!.toLowerCase();
      // no data-*: the runtime reads data-borgo-island and its siblings off the page, and content must not mount an island
      if (!GLOBAL_ATTRIBUTES.has(attr) && !perTag.includes(attr) && !/^aria-[a-z0-9-]+$/.test(attr)) continue;
      const value = m[2] ?? m[3] ?? m[4];
      if (value === undefined) {
        kept.push(attr);
        continue;
      }
      const decoded = unescapeHtml(value);
      if (URL_ATTRIBUTES.has(attr) && !safeUrl(decoded)) continue;
      kept.push(`${attr}="${escapeHtml(decoded)}"`);
    }
    if (lower === "a" && kept.some((a) => a.startsWith("href=")) && !kept.some((a) => a.startsWith("rel="))) kept.push('rel="noopener"');
    if (!VOID_TAGS.has(lower)) stack.push(lower);
    return `<${lower}${kept.length ? " " + kept.join(" ") : ""}>`;
  });
  return open ? out : out + closeAll(stack);
}

// the closers of what an entry's raw HTML left open, innermost first
export const closeAll = (open: string[]): string => open.splice(0).reverse().map((t) => `</${t}>`).join("");

// the markup of an image the build made sizes of: <Image> as html, lazy, its box reserved
export function pictureHtml(image: StaticImage, alt: string, sizes: string, title?: string): string {
  const fallback = image.sources[image.sources.length - 1]!;
  const sources = image.sources
    .slice(0, -1)
    .map((s) => `<source type="${s.type}" srcset="${escapeHtml(srcsetFor(s.candidates, image.width, true))}" sizes="${escapeHtml(sizes)}">`)
    .join("");
  const titled = title ? ` title="${escapeHtml(title)}"` : "";
  return (
    `<picture>${sources}<img alt="${escapeHtml(alt)}"${titled} loading="lazy" decoding="async" width="${image.width}" height="${image.height}" ` +
    `sizes="${escapeHtml(sizes)}" srcset="${escapeHtml(srcsetFor(fallback.candidates, image.width, true))}" ` +
    `src="${escapeHtml(fallbackSrc(fallback.candidates, image.width, true))}" style="aspect-ratio:${image.width} / ${image.height}"></picture>`
  );
}

// `ts title="app.ts"`, `ts file=app.ts`: the language and a caption
export function fenceInfo(info: string): { lang: string; title?: string } {
  const [first = ""] = info.trim().split(/\s+/);
  const lang = first.includes("=") ? "" : first.toLowerCase();
  const attr = info.match(/\b(?:title|file|filename)=(?:"([^"]*)"|'([^']*)'|(\S+))/);
  const title = attr?.[1] ?? attr?.[2] ?? attr?.[3];
  return { lang, ...(title ? { title } : {}) };
}

type Parsed = {
  name: string;
  config: CollectionConfig;
  abs: string;
  file: string;
  slug: string;
  lang?: string;
  data: Record<string, unknown>;
  markdown: string;
  tokens: Token[];
  lines: WeakMap<object, number>;
  ids: WeakMap<object, string>;
  idSet: Set<string>;
  toc: TocEntry[];
  title: string;
  excerpt: string;
  url?: string;
};

type Ctx = {
  entry: Parsed;
  byFile: Map<string, Parsed>;
  byUrl: Map<string, Parsed>;
  prefixes: { prefix: string; name: string }[];
  problems: string[];
  allowed: ReadonlySet<string> | null;
  // the tags the entry's raw HTML opened and has not closed
  open: string[];
  // what the build says without stopping
  warnings: string[];
  images: Record<string, StaticImage>;
  root: string;
  highlighter: Highlighter | null;
  coloured: { missed: boolean };
};

let ctx: Ctx;

const lineOf = (token: object) => `${ctx.entry.file}:${ctx.entry.lines.get(token) ?? 1}`;

function checkFragment(token: object, target: Parsed, fragment: string, href: string) {
  if (!fragment) return;
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {}
  if (!target.idSet.has(id)) ctx.problems.push(`${lineOf(token)}: link ${href} names #${fragment}, and ${target.file} has no heading with that id`);
}

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

function resolveHref(token: object, href: string): string {
  const entry = ctx.entry;
  if (href.startsWith("#")) {
    checkFragment(token, entry, href.slice(1), href);
    return href;
  }
  // asked of the address as a browser reads it, before anything else is: a
  // blank or a tab inside the scheme, an entity, a leading space are what they hide
  if (!safeUrl(href)) {
    ctx.problems.push(`${lineOf(token)}: link ${JSON.stringify(href)} is refused - an address of that scheme runs code or loads what the page does not show`);
    return "";
  }
  const read = decodedUrl(href);
  if (read.startsWith("//") || read.startsWith("/\\") || read.startsWith("\\") || hasScheme(read)) return href;
  const hash = href.indexOf("#");
  const beforeHash = hash < 0 ? href : href.slice(0, hash);
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  const query = beforeHash.indexOf("?");
  const pathPart = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let decoded = pathPart;
  try {
    decoded = decodeURI(pathPart);
  } catch {}
  const suffix = fragment ? `#${fragment}` : "";
  if (pathPart.startsWith("/")) {
    const target = ctx.byUrl.get(trimSlash(decoded));
    if (target) {
      checkFragment(token, target, fragment, href);
      return href;
    }
    const owner = ctx.prefixes.find((p) => decoded.startsWith(p.prefix));
    if (owner) ctx.problems.push(`${lineOf(token)}: link ${href} is under the addresses of the collection ${owner.name}, and none of its entries is at ${decoded}`);
    return href;
  }
  if (pathPart === "") return href;
  const abs = resolve(dirname(entry.abs), decoded);
  const path = fromRoot(ctx.root, abs);
  if (MARKDOWN.test(abs)) {
    const target = ctx.byFile.get(abs);
    if (target) {
      if (!target.url) {
        ctx.problems.push(`${lineOf(token)}: link ${href} is to ${target.file}, of the collection ${target.name}, which has no url in content.ts`);
        return href;
      }
      checkFragment(token, target, fragment, href);
      return target.url + suffix;
    }
  }
  const rewritten = entry.config.link?.({ href, path, file: entry.file });
  if (typeof rewritten === "string") {
    if (safeUrl(rewritten)) return rewritten;
    ctx.problems.push(`${lineOf(token)}: link ${href}: link() returned ${JSON.stringify(rewritten)}, which is refused - an address of that scheme runs code`);
    return "";
  }
  if (MARKDOWN.test(abs) && existsSync(abs)) {
    ctx.problems.push(`${lineOf(token)}: link ${href} is to ${path}, which is no entry of a collection - left out by exclude, or by a name starting with _ or .`);
  } else if (!existsSync(abs)) {
    ctx.problems.push(`${lineOf(token)}: link ${href} is to ${path}, and there is no such file`);
  } else {
    ctx.problems.push(`${lineOf(token)}: link ${href} is to ${path}, a file no collection publishes - link to its address, or give the collection a link() that names one`);
  }
  return href;
}

function imageHtml(token: Tokens.Image): string {
  const { href, title, text } = token;
  const titled = title ? ` title="${escapeHtml(title)}"` : "";
  const read = decodedUrl(href);
  if (/[\\\s\x00-\x1f\x7f-\x9f]|&(#|colon;|tab;|newline;)/i.test(href)) {
    ctx.problems.push(`${lineOf(token)}: image ${JSON.stringify(href)} is refused - write its address with / and without blanks or entities`);
    return "";
  }
  if (read.startsWith("//") || hasScheme(read) || read.startsWith("/")) {
    const remote = !/^\/(?!\/)/.test(read);
    if (remote && !/^https?:\/\//i.test(read)) {
      ctx.problems.push(`${lineOf(token)}: image ${JSON.stringify(href)} is refused - an image is a file beside the Markdown, a path of the site or an http(s) address`);
      return "";
    }
    if (remote) {
      const policy = ctx.entry.config.remoteImages ?? "warn";
      const said = `${lineOf(token)}: image ${href} is loaded from another site, which learns who reads the page and can change the picture`;
      if (policy === "refuse") {
        ctx.problems.push(`${said} - remoteImages is "refuse": put the file beside the Markdown`);
        return "";
      }
      if (policy === "warn") ctx.warnings.push(`${said} - put the file beside the Markdown, or set remoteImages: "allow"`);
    }
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titled} loading="lazy" decoding="async">`;
  }
  let decoded = href;
  try {
    decoded = decodeURI(href.split(/[?#]/)[0]!);
  } catch {}
  const abs = resolve(dirname(ctx.entry.abs), decoded);
  const dir = resolve(ctx.root, ctx.entry.config.dir);
  const path = fromRoot(ctx.root, abs);
  if (!abs.startsWith(dir + sep)) {
    ctx.problems.push(`${lineOf(token)}: image ${href} is ${path}, outside ${ctx.entry.config.dir} - an image of the content lives in its collection's folder`);
    return "";
  }
  if (!CONTENT_IMAGE.test(abs)) {
    ctx.problems.push(`${lineOf(token)}: image ${href} is not a .jpg, .jpeg, .png, .webp or .avif - an svg or a gif goes in public/ and is named by its address, /logo.svg`);
    return "";
  }
  if (!existsSync(abs)) {
    ctx.problems.push(`${lineOf(token)}: image ${href} is ${path}, and there is no such file`);
    return "";
  }
  const image = ctx.images[path];
  if (!image) {
    ctx.problems.push(`${lineOf(token)}: image ${href} has no sizes - the build makes them with sharp, which this app does not have: bun add -d sharp`);
    return "";
  }
  return pictureHtml(image, text, ctx.entry.config.imageSizes ?? DEFAULT_IMAGE_SIZES, title ?? undefined);
}

const markdown = new Marked({
  gfm: true,
  renderer: {
    heading(token) {
      const { depth } = token;
      const inner = this.parser.parseInline(token.tokens);
      const id = ctx.entry.ids.get(token);
      if (id === undefined) return `<h${depth}>${inner}</h${depth}>\n`;
      const said = inner.replace(/<[^>]+>/g, "").replace(/"/g, "&quot;");
      return `<h${depth} id="${escapeHtml(id)}">${inner}<a class="anchor" href="#${escapeHtml(encodeURIComponent(id))}" aria-label="Link to the section ${said}">#</a></h${depth}>\n`;
    },
    link(token) {
      const href = resolveHref(token, token.href);
      const inner = this.parser.parseInline(token.tokens);
      if (!href) return inner;
      const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : "";
      return `<a href="${escapeHtml(href.replace(/ /g, "%20"))}"${titleAttr}>${inner}</a>`;
    },
    image(token) {
      return imageHtml(token);
    },
    code({ text, lang }) {
      const info = fenceInfo(lang ?? "");
      const body = text.replace(/\n$/, "");
      let coloured: string | null = null;
      if (info.lang && ctx.highlighter) coloured = ctx.highlighter.highlight(body, info.lang);
      else if (info.lang && !["text", "txt", "plain", "plaintext"].includes(info.lang)) ctx.coloured.missed = true;
      const name = info.lang || "text";
      const pre = `<pre class="code" data-lang="${escapeHtml(name)}"><code class="${coloured !== null ? "hljs " : ""}language-${escapeHtml(name)}">${coloured ?? escapeHtml(body)}</code></pre>`;
      return info.title ? `<figure class="code"><figcaption>${escapeHtml(info.title)}</figcaption>${pre}</figure>\n` : `${pre}\n`;
    },
    // a table scrolls inside its own box on a narrow screen, reachable by the keyboard
    table(token) {
      return `<div class="table-wrap" tabindex="0">${Renderer.prototype.table.call(this, token)}</div>
`;
    },
    html({ text }) {
      const withoutComments = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
      return ctx.allowed ? sanitizeHtml(withoutComments, ctx.allowed, ctx.open) : escapeHtml(withoutComments);
    },
  },
});

const SLUG_SEGMENT = /^[\p{L}\p{M}\p{N}._~-]+$/u;

function urlOf(entry: Parsed, i18n: ContentI18n | null | undefined): string | undefined {
  const url = entry.config.url;
  if (url === undefined) return undefined;
  if (typeof url === "function") {
    const out = url({ slug: entry.slug, ...(entry.lang ? { lang: entry.lang } : {}), data: entry.data });
    if (typeof out !== "string" || !out.startsWith("/") || out.startsWith("//") || /[\s?#\\]/.test(out)) {
      throw new ContentRefused([`${entry.file}: url() returned ${JSON.stringify(out)} - an address is a path starting with /, no query or fragment`]);
    }
    return trimSlash(out);
  }
  if (entry.lang && i18n) {
    const rest = url.includes("[...slug]");
    return trimSlash(i18n.href(entry.lang, url, { slug: rest ? entry.slug.split("/") : entry.slug }));
  }
  return trimSlash(fillPattern(url, entry.slug));
}

async function parseFile(name: string, config: CollectionConfig, abs: string, root: string, i18n: ContentI18n | null | undefined, problems: string[]): Promise<Parsed | null> {
  const file = fromRoot(root, abs);
  const size = statSync(abs).size;
  if (size > MAX_FILE_BYTES) {
    problems.push(`${file}: is ${size} bytes - a Markdown file of a collection is at most ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
    return null;
  }
  let front: Frontmatter;
  try {
    front = splitFrontmatter(readFileSync(abs, "utf8"), file);
  } catch (error) {
    if (error instanceof ContentRefused) problems.push(...error.problems);
    else throw error;
    return null;
  }
  let data: unknown = front.data;
  if (config.schema) {
    let result = config.schema["~standard"].validate(front.data);
    if (result instanceof Promise) result = await result;
    if (result.issues) {
      for (const issue of result.issues) {
        const path = issuePath(issue);
        const key = path.length ? String(path[0]) : "";
        const line = front.keyLines.get(key) ?? 1;
        problems.push(`${file}:${line}: ${path.length ? `${path.map(String).join(".")}: ` : ""}${issue.message}`);
      }
      return null;
    }
    data = result.value;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    problems.push(`${file}:1: the schema returned ${Array.isArray(data) ? "a list" : typeof data}, and an entry's data is an object`);
    return null;
  }
  const refusal = jsonRefusal(data, "data");
  if (refusal) {
    problems.push(`${file}:1: ${refusal}`);
    return null;
  }
  const record = data as Record<string, unknown>;

  // the language: the first folder, or the lang of the frontmatter
  const rel = posix(relative(resolve(root, config.dir), abs)).replace(MARKDOWN, "");
  let parts = rel.split("/");
  let lang: string | undefined;
  if (config.languages) {
    if (!i18n) {
      problems.push(`${file}: the collection ${name} has languages, and the app has no i18n.ts to name them`);
      return null;
    }
    const folder = parts.length > 1 && i18n.languages.includes(parts[0]!) ? parts[0] : undefined;
    const field = typeof front.data.lang === "string" ? front.data.lang : undefined;
    if (field !== undefined && !i18n.languages.includes(field)) {
      problems.push(`${file}:${front.keyLines.get("lang") ?? 1}: lang ${JSON.stringify(field)} is not one of the languages of i18n.ts, ${i18n.languages.join(", ")}`);
      return null;
    }
    if (folder && field && folder !== field) {
      problems.push(`${file}:${front.keyLines.get("lang") ?? 1}: lang is ${JSON.stringify(field)}, and the file is in the folder of ${JSON.stringify(folder)}`);
      return null;
    }
    lang = folder ?? field;
    if (!lang) {
      problems.push(`${file}: is in no language - put it in a folder named after one, ${i18n.languages.map((l) => `${config.dir}/${l}/`).join(", ")}, or give it lang in its frontmatter`);
      return null;
    }
    if (folder) parts = parts.slice(1);
  }
  const bad = parts.find((p) => !SLUG_SEGMENT.test(p));
  if (bad !== undefined) {
    problems.push(`${file}: the name ${JSON.stringify(bad)} becomes part of an address - use letters, digits, - _ . and ~, no spaces`);
    return null;
  }
  const slug = parts.join("/");

  const tokens = markdown.lexer(front.body) as Token[];
  const lines = assignLines(tokens, front.body, front.bodyLine);
  // the title: the frontmatter's, or the first heading when it is a # one, then left out of the html
  let title = typeof record.title === "string" && record.title.trim() !== "" ? record.title : "";
  const first = tokens.findIndex((t) => t.type !== "space");
  const firstToken = tokens[first] as Tokens.Heading | undefined;
  let body = tokens;
  if (!title && firstToken?.type === "heading" && firstToken.depth === 1) {
    title = plainText(firstToken.tokens);
    body = Object.assign(
      tokens.filter((_, i) => i !== first),
      { links: (tokens as unknown as { links: unknown }).links },
    );
  }
  if (!title) {
    problems.push(`${file}:1: has no title - give it title in the frontmatter, or open it with a # heading`);
    return null;
  }
  const ids = new WeakMap<object, string>();
  const idSet = new Set<string>();
  const toc: TocEntry[] = [];
  const headings: Tokens.Heading[] = [];
  markdown.walkTokens(body, (token) => {
    if (token.type === "heading") headings.push(token as Tokens.Heading);
  });
  if (config.headingIds === "ascii") {
    // the ## and ### first, numbered among themselves as the slugify this
    // reproduces numbered them; then the rest, around the ids they took
    const main = asciiSlugger();
    const rest = asciiSlugger();
    for (const h of headings) if (h.depth === 2 || h.depth === 3) ids.set(h, main(plainText(h.tokens)));
    const taken = new Set(headings.filter((h) => h.depth === 2 || h.depth === 3).map((h) => ids.get(h)!));
    for (const h of headings) {
      if (h.depth === 2 || h.depth === 3) continue;
      let id = rest(plainText(h.tokens));
      while (taken.has(id)) id = `${id}-h${h.depth}`;
      taken.add(id);
      ids.set(h, id);
    }
  } else {
    const slugOf = slugger();
    for (const h of headings) {
      const id = slugOf(plainText(h.tokens));
      if (id) ids.set(h, id);
    }
  }
  for (const h of headings) {
    const id = ids.get(h);
    if (!id) {
      ids.delete(h);
      continue;
    }
    idSet.add(id);
    if (h.depth === 2 || h.depth === 3) toc.push({ id, text: plainText(h.tokens), depth: h.depth });
  }
  const description = typeof record.description === "string" ? record.description : undefined;
  const paragraph = body.find((t) => t.type === "paragraph");
  const excerpt = description ?? clip(plainText(paragraph ? [paragraph] : []), 160);
  const parsed: Parsed = { name, config, abs, file, slug, ...(lang ? { lang } : {}), data: record, markdown: front.body, tokens: body, lines, ids, idSet, toc, title, excerpt };
  return parsed;
}

function codeWords(tokens: Token[]): number {
  let words = 0;
  markdown.walkTokens(tokens, (token) => {
    if (token.type === "code") words += (token as Tokens.Code).text.split(/\s+/).filter(Boolean).length;
  });
  return words;
}

// the search index's sections: the opening of the entry, then one per ## and ###
function sections(entry: Parsed): { heading: string; id: string; text: string }[] {
  const out = [{ heading: "", id: "", text: "" }];
  for (const token of entry.tokens) {
    if (token.type === "heading" && ((token as Tokens.Heading).depth === 2 || (token as Tokens.Heading).depth === 3) && entry.ids.has(token)) {
      out.push({ heading: plainText((token as Tokens.Heading).tokens), id: entry.ids.get(token)!, text: "" });
    } else {
      const section = out.at(-1)!;
      if (section.text.length < 400) section.text = `${section.text} ${plainText([token])}`.trim();
    }
  }
  for (const section of out) section.text = clip(section.text, 140);
  return out.filter((s, i) => i > 0 || s.text !== "");
}

const fileSafe = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "x";

export async function compileContent(config: ContentConfig, options: CompileOptions): Promise<CompileResult> {
  const { root, i18n = null, highlighter = null } = options;
  const images = options.images ?? {};
  const problems: string[] = [];
  const parsed: Parsed[] = [];
  const perCollection = new Map<string, Parsed[]>();
  for (const [name, col] of Object.entries(config.collections)) {
    const { markdown: files } = listCollection(root, col.dir, col.exclude);
    const list: Parsed[] = [];
    for (const abs of files) {
      const entry = await parseFile(name, col, abs, root, i18n, problems);
      if (entry) list.push(entry);
    }
    const seen = new Map<string, Parsed>();
    for (const entry of list) {
      const key = `${entry.lang ?? ""} ${entry.slug}`;
      const other = seen.get(key);
      if (other) problems.push(`${entry.file}: has the slug ${JSON.stringify(entry.slug)}${entry.lang ? ` in ${entry.lang}` : ""}, as ${other.file} does - an address names one entry`);
      seen.set(key, entry);
    }
    perCollection.set(name, list);
    parsed.push(...list);
  }
  if (problems.length) throw new ContentRefused(problems);

  // every entry's address, before any link is followed
  const byUrl = new Map<string, Parsed>();
  for (const entry of parsed) {
    let key: string | undefined;
    try {
      key = urlOf(entry, i18n);
    } catch (error) {
      if (error instanceof ContentRefused) problems.push(...error.problems);
      else problems.push(`${entry.file}: its address could not be computed: ${(error as Error).message}`);
      continue;
    }
    if (key === undefined) continue;
    // found by its address without the slash, as a link is; spelled as the site spells it
    entry.url = slashed(key, options.trailingSlash);
    const other = byUrl.get(key);
    // under localePrefix "never" an address is in no language, so an entry and
    // its translation - one slug of one collection, two languages - share it:
    // the visitor's language picks which. Anything else at one address is two
    // pages fighting over it
    const translation =
      other && other.name === entry.name && other.slug === entry.slug && other.lang && entry.lang && other.lang !== entry.lang;
    if (other && !translation) problems.push(`${entry.file}: is at ${entry.url}, as ${other.file} is`);
    if (!other) byUrl.set(key, entry);
  }
  if (problems.length) throw new ContentRefused(problems);
  const prefixes = Object.entries(config.collections).flatMap(([name, col]) => {
    if (typeof col.url !== "string" || col.languages) return [];
    const prefix = col.url.slice(0, col.url.indexOf("[")).replace(/\/?$/, "/");
    return prefix === "/" ? [] : [{ prefix, name }];
  });
  const byFile = new Map(parsed.map((e) => [e.abs, e]));

  const coloured = { missed: false };
  const warnings: string[] = [];
  const out: BuiltContent = { collections: {} };
  const search: CompileResult["search"] = [];
  for (const [name, col] of Object.entries(config.collections)) {
    const list = perCollection.get(name)!;
    const allowed = col.html === true ? new Set(DEFAULT_HTML_TAGS) : Array.isArray(col.html) ? new Set(col.html as string[]) : null;
    const entries: ContentEntry[] = [];
    const rendered = new Map<ContentEntry, Parsed>();
    for (const entry of list) {
      ctx = { entry, byFile, byUrl, prefixes, problems, allowed, images, root, highlighter, coloured, open: [], warnings };
      const html = (markdown.parser(entry.tokens) + closeAll(ctx.open)).trim();
      const words = plainText(entry.tokens).split(" ").filter(Boolean).length + codeWords(entry.tokens);
      const built: ContentEntry = {
        collection: name,
        slug: entry.slug,
        ...(entry.lang ? { lang: entry.lang } : {}),
        file: entry.file,
        ...(entry.url !== undefined ? { url: entry.url } : {}),
        data: entry.data,
        title: entry.title,
        excerpt: entry.excerpt,
        html,
        toc: entry.toc,
        words,
        minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)),
        markdown: entry.markdown,
        alternates: {},
      };
      entries.push(built);
      rendered.set(built, entry);
    }
    for (const entry of entries) {
      if (!entry.lang) continue;
      for (const other of entries) if (other.slug === entry.slug && other.lang && other.url) entry.alternates[other.lang] = other.url;
    }
    if (col.sort) entries.sort(col.sort as (a: ContentEntry, b: ContentEntry) => number);
    const index: Record<string, string> = {};
    if (col.search) {
      const languages = col.languages ? [...new Set(entries.map((e) => e.lang!))] : [""];
      for (const lang of languages) {
        const rows: SearchEntry[] = [];
        for (const entry of entries) {
          if (lang && entry.lang !== lang) continue;
          for (const s of sections(rendered.get(entry)!)) rows.push({ url: entry.url ?? "", slug: entry.slug, title: entry.title, ...s });
        }
        const text = JSON.stringify(rows);
        const fileName = `search-${fileSafe(name)}${lang ? `-${fileSafe(lang)}` : ""}-${contentHash(text)}.json`;
        search.push({ name: fileName, text });
        index[lang] = `/assets/${fileName}`;
      }
    }
    out.collections[name] = {
      entries,
      search: index,
      url: col.url !== undefined,
      ...(typeof col.url === "string" ? { pattern: col.url } : {}),
      languages: !!col.languages,
    };
  }
  if (problems.length) throw new ContentRefused([...new Set(problems)]);
  const notes: string[] = [...warnings];
  if (coloured.missed && !highlighter) notes.push("code blocks are not coloured: the build colours them with highlight.js, which this app does not have - bun add -d highlight.js");
  return { content: out, search, notes };
}

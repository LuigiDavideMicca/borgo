// The types packages write (.borgo/packages/<name>/*.d.ts) and the app's
// tsconfig.json: a folder whose name starts with a dot is in no "**/*", so
// the include names it - in the templates, by `borgo upgrade` for an app
// that has a tsconfig of its own, and checked by `borgo doctor`.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { folderOf } from "./linked-packages";

export const PACKAGE_TYPES_INCLUDE = ".borgo/packages/**/*.d.ts";

// a tsconfig.json as JSON: its comments and trailing commas taken out, a
// string left as it is whatever it holds
export function stripJsonc(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out.replace(/,(\s*[\]}])/g, "$1");
}

// a tsconfig.json as tsc takes it: a mark at its start passed over, and of a
// key written twice the last. null: no config
type Config = { include?: unknown; exclude?: unknown; files?: unknown; extends?: unknown; references?: unknown };
function configOf(text: string): Config | null {
  try {
    const config = JSON.parse(stripJsonc(text.replace(/^\ufeff/, ""))) as Config;
    return config !== null && typeof config === "object" && !Array.isArray(config) ? config : null;
  } catch {
    return null;
  }
}
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);

// the include of a tsconfig.json: its patterns, null when it has none (or cannot be read)
export function tsconfigInclude(text: string): string[] | null {
  const include = configOf(text)?.include;
  return Array.isArray(include) ? strings(include) : null;
}

// the types borgo writes for every app, by the files that hold them
export const API_TYPES = ".borgo/api-types.d.ts";
export const PAGE_TYPES = ".borgo/page-routes.d.ts";

// The files tsc reads for the app's tsconfig.json, asked of the tsc the app
// has: what its include, its exclude, the config it extends and the ones it
// refers to come to is tsc's to say. By their paths from the app, lowercase
// (a pattern of tsc meets a file as the disk does). `include`: asked as if
// the config's own were this. null: no tsc here, or no config it takes
export function filesOfTsc(root: string, include?: readonly string[]): Set<string> | null {
  const home = resolve(root);
  // looked for as a folder and not resolved: with no node_modules anywhere bun
  // resolves by installing, and what only asks a question would run a package
  // it has just taken from the registry
  const typescript = folderOf("typescript", home);
  const tsc = typescript === null ? "" : join(typescript, "bin", "tsc");
  if (!existsSync(tsc)) return null;
  // for all the configs together: a workspace refers to many
  const until = Date.now() + 20_000;
  const show = (config: string): { files?: unknown; references?: unknown } | null => {
    // away from the app: bun reads the tsconfig.json of the folder it starts in
    const ran = Bun.spawnSync({ windowsHide: true, cmd: [process.execPath, tsc, "-p", config, "--showConfig"], cwd: dirname(tsc), stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: Math.max(1, until - Date.now()) });
    try {
      return ran.exitCode === 0 ? (JSON.parse(ran.stdout.toString()) as { files?: unknown; references?: unknown }) : null;
    } catch {
      return null;
    }
  };
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (config: string, as = config): boolean => {
    if (seen.has(config) || seen.size > 40) return true;
    seen.add(config);
    const shown = show(as);
    if (!shown) return false;
    for (const file of strings(shown.files)) found.add(relative(home, resolve(dirname(as), file)).replaceAll("\\", "/").toLowerCase());
    for (const one of Array.isArray(shown.references) ? (shown.references as { path?: unknown }[]) : []) {
      if (typeof one?.path !== "string") continue;
      const at = resolve(dirname(config), one.path);
      visit(at.endsWith(".json") ? at : join(at, "tsconfig.json"));
    }
    return true;
  };
  const config = join(home, "tsconfig.json");
  if (!include) return visit(config) && Date.now() < until ? found : null;
  // a config of our own that extends the app's, in a folder of our own: the
  // app's file is not written to ask what writing it would do
  const aside = mkdtempSync(join(tmpdir(), "borgo-tsconfig-"));
  try {
    const at = join(aside, "tsconfig.json");
    const from = (pattern: string) => (/^(?:\$\{configDir\}|\/|[A-Za-z]:)/.test(pattern) ? pattern.replace("${configDir}", home.replaceAll("\\", "/")) : `${home.replaceAll("\\", "/")}/${pattern.replace(/^\.\//, "")}`);
    writeFileSync(at, JSON.stringify({ extends: config.replaceAll("\\", "/"), include: include.map(from) }));
    return visit(config, at) && Date.now() < until ? found : null;
  } finally {
    rmSync(aside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

// which of these files a tsconfig leaves unread: as tsc says (`read`,
// filesOfTsc), else as far as the text says it. null: it cannot be said
// here - what is included is another config's to say, or the text is no config
export function missingGeneratedTypes(text: string, files: readonly string[], read: Set<string> | null = null): string[] | null {
  if (read) return files.filter((file) => !read.has(file.toLowerCase()));
  const config = configOf(text);
  if (!config) return null;
  if (config.include === undefined && (config.extends !== undefined || config.references !== undefined)) return null;
  const named = strings(config.files).map((one) => one.replace(/^\.\//, ""));
  return files.filter((file) => !named.includes(file) && !(reaches(strings(config.include), file) && !excludes(strings(config.exclude), file)));
}

const PROBE = ".borgo/packages/a-package/types.d.ts";

// whether a pattern of the include reaches a package's .d.ts
export const coversPackageTypes = (include: readonly string[]): boolean => reaches(include, PROBE);
// the .d.ts files the packages wrote, or before any build one they might
const packageTypesOf = (root: string): string[] => {
  try {
    const found = [...new Bun.Glob("**/*.d.ts").scanSync({ cwd: join(root, ".borgo/packages"), dot: true })].map((file) => `.borgo/packages/${file.replaceAll("\\", "/")}`);
    if (found.length) return found.sort();
  } catch {}
  return [PROBE];
};
// `text`: the app's tsconfig.json. One nothing can be said of is unread, so that a person is told
export function packageTypesUnread(root: string, text: string): boolean {
  const files = packageTypesOf(root);
  const missing = missingGeneratedTypes(text, files, files[0] === PROBE ? null : filesOfTsc(root));
  return missing === null || missing.length > 0;
}
export const tsconfigWithPackageTypes = (root: string, text: string): string | null => tsconfigWith(root, text, [PACKAGE_TYPES_INCLUDE], packageTypesOf(root));

// tsc's patterns: * and ? in one name, a segment ** for any folders. In an
// include neither takes a name that starts with a dot, unless the pattern
// spells it; and what has no wildcard, no dot and no star at its end is a
// folder, and all of it. ".borgo" has a dot: a file, to tsc
const segmentsOf = (pattern: string) => pattern.replace(/^\$\{configDir\}\//, "").replace(/^\.\//, "").replace(/\/+$/, "").split("/");
const nameRe = (segment: string) => segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]");

function reaches(include: readonly string[], file: string): boolean {
  // one pattern tsc refuses is a config tsc refuses
  if (include.some((one) => segmentsOf(one).at(-1) === "**")) return false;
  return include.some((one) => {
    const segments = segmentsOf(one);
    if (!/[.*?]/.test(segments.at(-1)!)) segments.push("**", "*");
    const source = segments.map((segment, at) => (segment === "**" ? "(?:(?!\\.|node_modules/)[^/]+/)*" : (/^[*?]/.test(segment) ? "(?!\\.)" : "") + nameRe(segment) + (at < segments.length - 1 ? "/" : "")));
    return new RegExp(`^${source.join("")}$`).test(file);
  });
}
const excludes = (exclude: readonly string[], file: string): boolean =>
  exclude.some((one) => {
    const segments = segmentsOf(one);
    const source = segments.map((segment, at) => (segment === "**" ? "(?:[^/]+/)*" : nameRe(segment) + (at < segments.length - 1 ? "/" : "")));
    return new RegExp(`^${source.join("")}(?:$|/)`).test(file);
  });

// The tsconfig.json with these patterns in its include, or null where that
// is a person's to write: read again as tsc reads it, the text says all it
// said and the patterns, and nothing else moved; and tsc, where the app has
// one and the files are there, reads the files
export function tsconfigWith(root: string, text: string, patterns: readonly string[], files: readonly string[]): string | null {
  const before = configOf(text);
  const width = lineWidth(root);
  const next = patterns.reduce<string | null>((now, one) => (now === null ? null : withIncluded(now, one, width)), text);
  const after = next === null ? null : configOf(next);
  if (!before || !after || !Array.isArray(before.include)) return null;
  if (!isDeepStrictEqual(after, { ...before, include: [...before.include, ...patterns] })) return null;
  if (missingGeneratedTypes(next!, files)?.length !== 0) return null;
  const there = files.filter((file) => existsSync(join(root, file)));
  const read = there.length ? filesOfTsc(root, strings(after.include)) : null;
  return read && missingGeneratedTypes(next!, there, read)!.length ? null : next;
}

// how long a line of the app's files may be, where its formatter says: what
// prettier is told, its own 80 where it is told nothing of it, and no end in an
// app that has none
const FORMATTER = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.toml", ...["js", "mjs", "cjs", "ts", "mts", "cts"].flatMap((end) => [`.prettierrc.${end}`, `prettier.config.${end}`])];
function lineWidth(root: string): number {
  const read = (file: string): string => {
    try {
      return readFileSync(join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  const pkg = read("package.json");
  const config = FORMATTER.map(read).find(Boolean) ?? "";
  if (!config && !pkg.includes('"prettier"')) return Infinity;
  const said = /\bprintWidth\b["']?\s*[:=]\s*(\d+)/.exec(config || pkg) ?? /^\s*max_line_length\s*=\s*(\d+)/m.exec(read(".editorconfig"));
  return said ? Number(said[1]) : 80;
}

// the text with the pattern added at the end of its include, in the file's
// own hand: on a line of its own where the list is written so, after the last
// one otherwise - unless that line is then longer than `width`, where each has
// a line of its own. null when the include is not a list this can add to
export const withPackageTypes = (text: string): string | null => withIncluded(text, PACKAGE_TYPES_INCLUDE);

export function withIncluded(text: string, pattern: string, width = Infinity): string | null {
  // the include of the file itself: a key of its root, past its comments and
  // strings, and of two the last, which is the one that is read
  let at = -1;
  let depth = 0;
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const list = depth === 1 && text.slice(i, j + 1) === '"include"' ? /^\s*:(\s*\[)?/.exec(text.slice(j + 1)) : null;
      if (list) at = list[1] === undefined ? -1 : j + 1 + list[0].length;
      i = j + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      i++;
    }
  }
  if (at < 0) return null;
  // the last string of the list, and the bracket that closes it
  let last = -1;
  let close = -1;
  for (let i = at; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      last = j + 1;
      i = j + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (ch === "]") {
      close = i;
      break;
    } else i++;
  }
  if (close < 0) return null;
  const entry = JSON.stringify(pattern);
  if (last < 0) return `${text.slice(0, at)}${entry}${text.slice(close)}`;
  // one a line: the indentation of the last one
  const lineStart = text.lastIndexOf("\n", last - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
  const ownLine = text.slice(lineStart, last).trimStart().startsWith('"') && text.slice(at, lineStart).includes("\n");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  if (ownLine) return `${text.slice(0, last)},${eol}${indent}${entry}${text.slice(last)}`;
  const inline = `${text.slice(0, last)}, ${entry}${text.slice(last)}`;
  const list = text.slice(at, close);
  const strings = list.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  // a list that is not alone on its line, or has more in it than its strings, is left on it
  if (inline.slice(lineStart).split(/\r?\n/, 1)[0]!.length <= width || !indent || !/^\s*"include"\s*:\s*\[$/.test(text.slice(lineStart, at)) || list.replace(/"(?:[^"\\]|\\.)*"/g, "").replace(/[\s,]/g, "")) return inline;
  return `${text.slice(0, at)}${eol}${[...strings, entry].map((one) => `${indent}${indent}${one}`).join(`,${eol}`)}${eol}${indent}${text.slice(close)}`;
}

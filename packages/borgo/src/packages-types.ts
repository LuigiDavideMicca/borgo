// The types packages write (.borgo/packages/<name>/*.d.ts) and the app's
// tsconfig.json: a folder whose name starts with a dot is in no "**/*", so
// the include names it - in the templates, by `borgo upgrade` for an app
// that has a tsconfig of its own, and checked by `borgo doctor`.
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

// the include of a tsconfig.json: its patterns, null when it has none (or cannot be read)
export function tsconfigInclude(text: string): string[] | null {
  try {
    const include = (JSON.parse(stripJsonc(text)) as { include?: unknown }).include;
    return Array.isArray(include) ? include.filter((one): one is string => typeof one === "string") : null;
  } catch {
    return null;
  }
}

// the types borgo writes for every app, by the files that hold them
export const API_TYPES = ".borgo/api-types.d.ts";
export const PAGE_TYPES = ".borgo/page-routes.d.ts";

// which of these files a tsconfig leaves unread. null: it cannot be said
// here - what is included is another config's to say, or the text is no config
export function missingGeneratedTypes(text: string, files: readonly string[]): string[] | null {
  let config: { include?: unknown; files?: unknown; extends?: unknown; references?: unknown };
  try {
    config = JSON.parse(stripJsonc(text)) as typeof config;
  } catch {
    return null;
  }
  if (config === null || typeof config !== "object") return null;
  if (config.include === undefined && (config.extends !== undefined || config.references !== undefined)) return null;
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);
  const named = strings(config.files).map((one) => one.replace(/^\.\//, ""));
  return files.filter((file) => !named.includes(file) && !reaches(strings(config.include), file));
}

const PROBE = ".borgo/packages/a-package/types.d.ts";

// whether a pattern of the include reaches a package's .d.ts
export const coversPackageTypes = (include: readonly string[]): boolean => reaches(include, PROBE);

function reaches(include: readonly string[], file: string): boolean {
  return include.some((raw) => {
    const pattern = raw.replace(/^\.\//, "").replace(/\/+$/, "");
    // a folder, which is every file under it
    if (pattern === ".borgo" || (/^\.borgo\/[^*]+$/.test(pattern) && file.startsWith(`${pattern}/`))) return true;
    // a wildcard of tsc never matches a name that starts with a dot: the folder is named, or it is not reached
    if (!pattern.startsWith(".borgo/")) return false;
    try {
      return new Bun.Glob(pattern).match(file);
    } catch {
      return false;
    }
  });
}

// the text with the pattern added at the end of its include, in the file's
// own hand: on a line of its own where the list is written so, after the last
// one otherwise. null when the include is not a list this can add to
export const withPackageTypes = (text: string): string | null => withIncluded(text, PACKAGE_TYPES_INCLUDE);

export function withIncluded(text: string, pattern: string): string | null {
  // the include of the file itself, found past its comments and strings
  let at = -1;
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (text.slice(i, j + 1) === '"include"' && /^\s*:\s*\[/.test(text.slice(j + 1))) {
        at = j + 1 + /^\s*:\s*\[/.exec(text.slice(j + 1))![0].length;
        break;
      }
      i = j + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else i++;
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
  return ownLine ? `${text.slice(0, last)},${eol}${indent}${entry}${text.slice(last)}` : `${text.slice(0, last)}, ${entry}${text.slice(last)}`;
}

// fonts.ts at build: every file checked and copied under its content hash,
// one stylesheet of @font-face rules, and the head that links them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { readAppModule } from "./app-module";
import { fallbackOverrides, fallbackVariant, fontFormat, isVariableFont, readFontMetrics, type FallbackVariant, type FontFormat, type FontMetrics } from "./font-metrics";
import { decodeFont, encodeWoff2 } from "./font-sfnt";
import { subsetFont, SubsetRefusal, unicodeRangeOf } from "./font-subset";
import { checkFont, fallbackFamily, fallbackFor, fontStack, slugOf, subsetCharacters, unicodeRanges, variableOf, type FontDeclaration } from "./fonts";

const MAX_FONT_FILE = 32 * 1024 * 1024;

const TYPES: Record<string, { type: string; formats: FontFormat[]; css: string }> = {
  ".woff2": { type: "font/woff2", formats: ["woff2"], css: "woff2" },
  ".woff": { type: "font/woff", formats: ["woff"], css: "woff" },
  ".ttf": { type: "font/ttf", formats: ["truetype", "opentype"], css: "truetype" },
  ".otf": { type: "font/otf", formats: ["truetype", "opentype"], css: "opentype" },
};

// what the head links, as the build recorded it
export type BuiltFonts = { stylesheet: string; preload: { file: string; type: string }[] };

type PlannedFile = { name: string; bytes: Uint8Array };
export type FontPlan = { files: PlannedFile[]; css: string; built: BuiltFonts };

// the same shape bun gives a chunk; the images and the stylesheet are named by it too
export const contentHash = (bytes: Uint8Array | ArrayBuffer | string): string => Bun.hash(bytes).toString(36).padStart(8, "0").slice(-8);

// fonts.ts in a process of its own, like redirects.ts: every export defineFont made
// name: a copy beside fonts.ts, read as the build would read it if it were fonts.ts
export async function readFonts(dir = process.cwd(), timeout = 30_000, name = "fonts.ts"): Promise<FontDeclaration[] | null> {
  const read = await readAppModule(
    dir,
    name,
    `Object.values(m).filter((v) => v && typeof v === "object" && v.declaration && typeof v.className === "string").map((v) => v.declaration)`,
    timeout,
  );
  if (!read) return null;
  const fonts = read.value as FontDeclaration[];
  if (!fonts.length) throw new Error('fonts.ts exports no font - export const sans = defineFont({ ... }) from "borgo-framework"');
  return fonts;
}

// con.woff2 opens the console on windows, not a file: the stem before the first dot decides
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i;

// A path of the app's own tree, as written: whatever it names is copied into
// public/assets and served to anyone, so it never climbs out, never names a
// hidden file, and never names the build's own output
export function fontSourceRefusal(path: string): string | null {
  if (/[\u0000-\u001f\u007f]/.test(path)) return "has a control character";
  if (path.includes("\\")) return "has a backslash - write it with /";
  if (path.includes(":")) return "has a colon";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "is absolute - write it relative to the app root";
  const segments = path.split("/");
  if (segments.some((s) => s === "")) return "has an empty segment";
  if (segments.some((s) => s === "." || s === "..")) return "has a . or .. segment - name the file from the app root";
  if (segments.some((s) => s.startsWith("."))) return "names a hidden file or directory";
  // windows reads both as another name: PRIVAT~1 is .private, fonts. is fonts
  if (segments.some((s) => /~[0-9]/.test(s))) return "has a ~ and a digit, which windows reads as a short name for another";
  if (segments.some((s) => s.endsWith(".") || s.endsWith(" "))) return "has a segment ending in a dot or a space, which windows drops";
  if (segments.some((s) => WINDOWS_DEVICE.test(s))) return "names a windows device, like con or nul, whatever its extension";
  if (segments.length > 1 && segments[0]!.toLowerCase() === "public" && segments[1]!.toLowerCase() === "assets") {
    return "is in public/assets, which the build writes and sweeps";
  }
  if (!TYPES[extname(path).toLowerCase()]) return "is not a .woff2, .woff, .ttf or .otf file";
  return null;
}

// the face a fallback is fitted on: the upright closest to 400
function metricSource(d: FontDeclaration): number {
  const score = (s: FontDeclaration["src"][number]) => {
    const [low, high = low] = String(s.weight ?? 400).trim().split(/\s+/).map(Number) as [number, number?];
    const distance = 400 < low! ? low! - 400 : 400 > high! ? 400 - high! : 0;
    return (s.style === "italic" ? 10_000 : 0) + distance;
  };
  let best = 0;
  d.src.forEach((s, i) => {
    if (score(s) < score(d.src[best]!)) best = i;
  });
  return best;
}

const percent = (value: number) => `${(value * 100).toFixed(2)}%`;

// descriptors: the weight and style of the face a fallback stands in for, when the family has more than one
export function fallbackFace(d: FontDeclaration, metrics: FontMetrics, variant: FallbackVariant = "regular", descriptors = ""): string {
  const face = fallbackFor(d);
  if (!face) return "";
  const o = fallbackOverrides(metrics, face, variant);
  const local = fallbackVariant(face, variant).local.map((name) => `local('${name}')`).join(",");
  return (
    `@font-face{font-family:'${fallbackFamily(d.family)}';${descriptors}src:${local};` +
    `ascent-override:${percent(o.ascent)};descent-override:${percent(o.descent)};` +
    `line-gap-override:${percent(o.lineGap)};size-adjust:${percent(o.sizeAdjust)}}`
  );
}

const weightOf = (weight: number | string | undefined) => String(weight ?? 400).trim().replace(/\s+/g, " ");

// The fallback faces of a family. One face - one weight and style - gets the
// one rule 1.x wrote, with no descriptor. A family of several gets a face per
// weight and style it declares, each fitted to its own file and drawn in the
// system face's own bold or italic, so a bold heading moves as little as the text
export function fallbackFaces(d: FontDeclaration, measured: FontMetrics[]): string[] {
  if (!fallbackFor(d)) return [];
  const faces = new Map<string, { weight: string; style: string; metrics: FontMetrics }>();
  d.src.forEach((s, i) => {
    const weight = weightOf(s.weight);
    const style = s.style ?? "normal";
    if (!faces.has(`${weight}/${style}`)) faces.set(`${weight}/${style}`, { weight, style, metrics: measured[i]! });
  });
  if (faces.size === 1) return [fallbackFace(d, measured[metricSource(d)]!)];
  return [...faces.values()].map(({ weight, style, metrics }) => {
    // a range is a variable font, measured at its default instance: the regular cut
    const bold = !weight.includes(" ") && Number(weight) >= 600;
    const italic = style === "italic";
    const variant: FallbackVariant = bold && italic ? "boldItalic" : bold ? "bold" : italic ? "italic" : "regular";
    return fallbackFace(d, metrics, variant, `font-style:${style};font-weight:${weight};`);
  });
}

// a file borgo font add --url wrote is the bytes it pinned, or the build stops
export const FONT_LOCK = "fonts.lock.json";
export type FontLock = { version: 1; files: Record<string, { url: string; sha256: string; size: number }> };

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export function readFontLock(root: string): FontLock | null {
  const path = join(root, FONT_LOCK);
  if (!existsSync(path)) return null;
  const refuse = (why: string): never => {
    throw new Error(`${FONT_LOCK} ${why} - it is written by borgo font add --url; restore it from the repository, or delete it and add the fonts again [BORGO_E4124]`);
  };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return refuse("is not JSON");
  }
  const lock = value as { version?: unknown; files?: unknown };
  if (!lock || typeof lock !== "object" || lock.version !== 1 || !lock.files || typeof lock.files !== "object" || Array.isArray(lock.files)) {
    return refuse("is not a lock of version 1: { version: 1, files: { ... } }");
  }
  for (const [file, entry] of Object.entries(lock.files as Record<string, unknown>)) {
    const e = entry as { url?: unknown; sha256?: unknown; size?: unknown } | null;
    if (!e || typeof e !== "object" || typeof e.url !== "string" || typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256) || !Number.isInteger(e.size)) {
      return refuse(`has an entry for ${JSON.stringify(file)} that is not { url, sha256, size }`);
    }
  }
  return lock as FontLock;
}

function checkPinned(lock: FontLock | null, path: string, bytes: Uint8Array, where: string): void {
  const pinned = lock && Object.hasOwn(lock.files, path) ? lock.files[path]! : null;
  if (!pinned) return;
  const sum = sha256Hex(bytes);
  if (sum !== pinned.sha256) {
    throw new Error(
      `${where} is not the file ${FONT_LOCK} pins: its sha256 is ${sum}, and the one downloaded from ${pinned.url} was ${pinned.sha256} - ` +
        `restore the file, or run borgo font add --url again with --force if the change is meant [BORGO_E4123]`,
    );
  }
}

const FONT_CACHE = join(".borgo", "cache", "fonts");
// part of every key: raised when what the build makes of a font changes
const MAKER = "1";

type MadeFont = { bytes: Uint8Array; range?: string };

// The woff2 the build makes of a file: the whole font, or cut to characters.
// Kept in .borgo/cache/fonts under the file's bytes and the characters, and
// reused only when the kept bytes still hash to what was recorded
function makeFont(bytes: Uint8Array, characters: number[] | null, where: string, cacheDir: string | null, used: Set<string>): MadeFont {
  const key = sha256Hex(new TextEncoder().encode(`${MAKER}\0${sha256Hex(bytes)}\0${characters ? unicodeRangeOf(characters) : "whole"}`)).slice(0, 32);
  if (cacheDir) {
    used.add(`${key}.woff2`).add(`${key}.json`);
    try {
      const kept = new Uint8Array(readFileSync(join(cacheDir, `${key}.woff2`)));
      const record = JSON.parse(readFileSync(join(cacheDir, `${key}.json`), "utf8")) as { sha256?: unknown; range?: unknown };
      if (record.sha256 === sha256Hex(kept) && fontFormat(kept) === "woff2" && (record.range === undefined || (typeof record.range === "string" && unicodeRanges(record.range)))) {
        return { bytes: kept, ...(typeof record.range === "string" ? { range: record.range } : {}) };
      }
    } catch {
      // not there, or not whole: made again
    }
  }
  let made: MadeFont;
  try {
    const font = decodeFont(bytes);
    if (characters) {
      const cut = subsetFont(font, characters);
      if (cut.characters.length === 0) {
        throw new Error(`${where}: the subset names no character this font has - a subset is cut from what the file covers [BORGO_E4121]`);
      }
      made = { bytes: encodeWoff2(cut.sfnt), range: unicodeRangeOf(cut.characters) };
    } else made = { bytes: encodeWoff2(font) };
    // what is published is read back by the reader every font file is held to
    readFontMetrics(made.bytes);
  } catch (error) {
    if (/\[BORGO_E\d{4}\]$/.test((error as Error).message)) throw error;
    if (error instanceof SubsetRefusal) {
      throw new Error(`${where} cannot be cut to a subset: ${error.message} - leave subset out for this file, or give a file cut already, with its unicodeRange [BORGO_E4122]`);
    }
    throw new Error(
      `${where} cannot be made into a woff2: ${(error as Error).message} - ` +
        `${characters ? "leave subset out for this file" : "add convert: false to serve the file as it is"}, or give its .woff2 [BORGO_E4120]`,
    );
  }
  if (cacheDir) {
    try {
      mkdirSync(cacheDir, { recursive: true });
      const tmp = join(cacheDir, `${key}.${process.pid}.tmp`);
      writeFileSync(tmp, made.bytes);
      renameSync(tmp, join(cacheDir, `${key}.woff2`));
      writeFileSync(join(cacheDir, `${key}.json`), JSON.stringify({ sha256: sha256Hex(made.bytes), ...(made.range ? { range: made.range } : {}) }));
    } catch {
      // a cache that cannot be written costs the next build its time, nothing else
    }
  }
  return made;
}

async function readFontFile(full: string, where: string): Promise<Uint8Array> {
  let size: number;
  try {
    const stat = statSync(full);
    if (!stat.isFile()) throw new Error(`${where} is not a file`);
    size = stat.size;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new Error(`${where} does not exist`);
    throw error;
  }
  if (size === 0 || size > MAX_FONT_FILE) throw new Error(`${where} is ${size} bytes - a font file is between 1 byte and 32 MiB`);
  const bytes = new Uint8Array(await Bun.file(full).arrayBuffer());
  if (bytes.length !== size) throw new Error(`${where} changed while it was read`);
  return bytes;
}

// the declarations as the build reads them, every file read once: checked,
// measured and named, and nothing written yet
// cache: false makes every file again and keeps nothing in .borgo/cache/fonts
export async function planFonts(declarations: FontDeclaration[], root = process.cwd(), options: { cache?: boolean } = {}): Promise<FontPlan> {
  const cacheDir = options.cache === false ? null : join(root, FONT_CACHE);
  const usedCache = new Set<string>();
  const lock = readFontLock(root);
  const made = new Map<string, { name: string; ext: string; range?: string }>();
  const files = new Map<string, PlannedFile>();
  const preload: BuiltFonts["preload"] = [];
  const rules: string[] = [];
  const families = new Map<string, number>();
  const variables = new Map<string, number>();
  const read = new Map<string, { bytes: Uint8Array; metrics: FontMetrics; ext: string }>();

  for (const [i, d] of declarations.entries()) {
    checkFont(d);
    const at = `fonts.ts, defineFont(${JSON.stringify(d.family)})`;
    const family = d.family.toLowerCase();
    if (families.has(family)) throw new Error(`${at}: the family is declared twice - every file of a family goes in one defineFont`);
    families.set(family, i);
    const variable = variableOf(d);
    if (variables.has(variable)) throw new Error(`${at}: ${variable} is the variable of another font too - give one a variable of its own`);
    variables.set(variable, i);

    const faces: string[] = [];
    const measured: FontMetrics[] = [];
    for (const [j, s] of d.src.entries()) {
      const where = `${at} src[${j}]: ${JSON.stringify(s.path)}`;
      const refusal = fontSourceRefusal(s.path);
      if (refusal) throw new Error(`${where} ${refusal}`);
      const ext = extname(s.path).toLowerCase();
      let file = read.get(s.path);
      if (!file) {
        const full = join(root, s.path);
        let size: number;
        try {
          const stat = statSync(full);
          if (!stat.isFile()) throw new Error(`${where} is not a file`);
          size = stat.size;
        } catch (error) {
          if ((error as { code?: string }).code === "ENOENT") throw new Error(`${where} does not exist`);
          throw error;
        }
        if (size === 0 || size > MAX_FONT_FILE) throw new Error(`${where} is ${size} bytes - a font file is between 1 byte and 32 MiB`);
        const bytes = new Uint8Array(await Bun.file(full).arrayBuffer());
        // stat and read are two moments: the size checked is the size read
        if (bytes.length !== size) throw new Error(`${where} changed while it was read`);
        const format = fontFormat(bytes);
        if (!format || !TYPES[ext]!.formats.includes(format)) {
          throw new Error(`${where} is not a ${ext.slice(1)} font${format ? ` - its bytes are ${format}` : ""}`);
        }
        let metrics: FontMetrics;
        try {
          metrics = readFontMetrics(bytes);
        } catch (error) {
          throw new Error(`${where} cannot be read as a font: ${(error as Error).message}`);
        }
        checkPinned(lock, s.path, bytes, where);
        file = { bytes, metrics, ext };
        read.set(s.path, file);
      }
      measured.push(file.metrics);
      // what is served: the file as it is, or the woff2 the build makes of it -
      // every .ttf, .otf and .woff unless convert is false, and any file with a subset
      const wanted = subsetCharacters(s.subset ?? d.subset);
      const within = wanted && s.unicodeRange ? unicodeRanges(s.unicodeRange)! : null;
      const characters = wanted && within ? wanted.filter((c) => within.some(([from, to]) => c >= from && c <= to)) : wanted;
      const convert = characters !== null || ((s.convert ?? d.convert ?? true) && ext !== ".woff2");
      const madeKey = `${s.path}\0${convert ? (characters ? unicodeRangeOf(characters) : "whole") : "as it is"}`;
      let out = made.get(madeKey);
      if (!out) {
        const stem = slugOf(basename(s.path, extname(s.path))) || "font";
        if (convert) {
          const woff2 = makeFont(file.bytes, characters, where, cacheDir, usedCache);
          out = { name: `${stem}-${contentHash(woff2.bytes)}.woff2`, ext: ".woff2", ...(woff2.range ? { range: woff2.range } : {}) };
          files.set(out.name, { name: out.name, bytes: woff2.bytes });
        } else {
          out = { name: `${stem}-${contentHash(file.bytes)}${ext}`, ext };
          files.set(out.name, { name: out.name, bytes: file.bytes });
        }
        made.set(madeKey, out);
      }
      const url = `/assets/${out.name}`;
      if ((s.preload ?? d.preload ?? false) && !preload.some((p) => p.file === out!.name)) {
        preload.push({ file: out.name, type: TYPES[out.ext]!.type });
      }
      const weight = weightOf(s.weight);
      // a subset says what it holds: the characters asked for that the font has
      const range = out.range ?? (s.unicodeRange ? s.unicodeRange.trim().replace(/\s*,\s*/g, ",") : "");
      faces.push(
        `@font-face{font-family:'${d.family}';font-style:${s.style ?? "normal"};font-weight:${weight};` +
          `font-display:${d.display ?? "swap"};src:url(${url}) format('${TYPES[out.ext]!.css}')` +
          `${range ? `;unicode-range:${range}` : ""}}`,
      );
    }
    rules.push(...faces);
    // the card's files: read by the render service from the app, never copied
    // into public/assets, and held to what a card can draw at the weight named
    for (const [j, s] of (d.card ?? []).entries()) {
      const where = `${at} card[${j}]: ${JSON.stringify(s.path)}`;
      const refusal = fontSourceRefusal(s.path);
      if (refusal) throw new Error(`${where} ${refusal}`);
      const bytes = await readFontFile(join(root, s.path), where);
      checkPinned(lock, s.path, bytes, where);
      const format = fontFormat(bytes);
      const ext = extname(s.path).toLowerCase();
      if (!format || !TYPES[ext]!.formats.includes(format)) throw new Error(`${where} is not a ${ext.slice(1)} font${format ? ` - its bytes are ${format}` : ""}`);
      let variable: boolean;
      try {
        variable = isVariableFont(bytes);
      } catch (error) {
        throw new Error(`${where} cannot be read as a font: ${(error as Error).message}`);
      }
      if (variable) {
        throw new Error(`${where} is a variable font, which a card draws at its default instance whatever weight it asks - name the static file of weight ${s.weight} (borgo font add takes --card-weights)`);
      }
    }
    rules.push(...fallbackFaces(d, measured));
    rules.push(`:root{${variable}:${fontStack(d)}}`, `.${variable.slice(2)}{font-family:var(${variable})}`);
  }

  // what this build did not ask for is a file of a font, or a subset, the app no longer has
  if (cacheDir && existsSync(cacheDir)) {
    for (const name of readdirSync(cacheDir)) if (!usedCache.has(name)) rmSync(join(cacheDir, name), { force: true, recursive: true });
  }
  const css = rules.join("\n") + "\n";
  const stylesheet = `fonts-${contentHash(css)}.css`;
  return { files: [...files.values()], css, built: { stylesheet, preload } };
}

export async function writeFonts(plan: FontPlan, dir: string): Promise<string[]> {
  for (const file of plan.files) await Bun.write(join(dir, file.name), file.bytes);
  await Bun.write(join(dir, plan.built.stylesheet), plan.css);
  return [...plan.files.map((f) => f.name), plan.built.stylesheet];
}

const SAFE_FILE = /^[a-z0-9][a-z0-9-]*\.(woff2|woff|ttf|otf|css)$/;
const FONT_TYPES = new Set(Object.values(TYPES).map((t) => t.type));

// the record as the build wrote it, or null: a name that is not one this build
// could have written is not put in every document's head
export function readBuiltFonts(value: unknown): BuiltFonts | null {
  if (!value || typeof value !== "object") return null;
  const { stylesheet, preload } = value as { stylesheet?: unknown; preload?: unknown };
  if (typeof stylesheet !== "string" || !SAFE_FILE.test(stylesheet) || !stylesheet.endsWith(".css")) return null;
  if (!Array.isArray(preload)) return null;
  const links: BuiltFonts["preload"] = [];
  for (const p of preload) {
    if (!p || typeof p !== "object") return null;
    const { file, type } = p as { file?: unknown; type?: unknown };
    if (typeof file !== "string" || !SAFE_FILE.test(file) || file.endsWith(".css")) return null;
    if (typeof type !== "string" || !FONT_TYPES.has(type)) return null;
    links.push({ file, type });
  }
  return { stylesheet, preload: links };
}

// names and types as readBuiltFonts passed them: nothing to escape. crossorigin
// even on the same origin: a font is fetched in cors mode, and a preload
// without it is a second download the font never uses
export function fontHeadHtml(fonts: BuiltFonts | null): string {
  if (!fonts) return "";
  const preloads = fonts.preload
    .map((p) => `<link rel="preload" href="/assets/${p.file}" as="font" type="${p.type}" crossorigin>`)
    .join("");
  return `${preloads}<link rel="stylesheet" href="/assets/${fonts.stylesheet}">`;
}

// at the shell's </head>, found as prepareShell finds it; null when there is none
export function withFontHead(shell: string, head: string): string | null {
  if (!head) return shell;
  const at = shell.indexOf("</head>");
  return at < 0 ? null : shell.slice(0, at) + head + shell.slice(at);
}

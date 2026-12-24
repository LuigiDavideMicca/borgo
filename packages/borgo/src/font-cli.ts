// `borgo font`: a family downloaded into the app once, at development time,
// and declared in fonts.ts. Nothing here runs in a build or a server.
import { existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { banner, c, g } from "./colors";
import { FONT_LOCK, fontSourceRefusal, planFonts, readFontLock, readFonts, sha256Hex, type FontLock } from "./fonts-build";
import { EXTENSION_OF, fetchFontUrl, fontUrlRefusal, printableUrl, type Lookup } from "./font-url";
import { checkFont, slugOf, unicodeRanges, variableOf, type FontDeclaration, type FontSource, type FontStyle } from "./fonts";
import { addDeclaration, declarationSource, exportNameFor, removeDeclaration, usableExportName, type Edit } from "./fonts-file";
import {
  fetchCatalogue,
  fetchFont,
  fetchLimited,
  fetchPackageVersion,
  fetchWeightAxis,
  fileUrl,
  FontSourceError,
  fontOrigins,
  ID,
  licenceUrl,
  LIMITS,
  packageOf,
  readLicence,
  type CatalogueFont,
  type FontOrigins,
} from "./font-source";

export type AddOptions = {
  family: string;
  weights?: number[] | "variable";
  // static files a social card draws the family with, one per weight
  cardWeights?: number[];
  styles?: FontStyle[];
  subsets?: string[];
  preload: boolean;
  variable?: string;
  dir: string;
  name?: string;
  force: boolean;
  // new in 2.0: one file from an address, in place of the catalogue
  url?: string;
  weight?: number | string;
  style?: FontStyle;
  allowLoopback?: boolean;
};

export type FontArgv =
  | { ok: true; command: "add"; options: AddOptions }
  | { ok: true; command: "search"; query: string }
  | { ok: true; command: "list" }
  | { ok: true; command: "remove"; family: string; keepFiles: boolean }
  | { ok: true; command: "help" }
  | { ok: false; reason: string };

export const FONT_USAGE = [
  "borgo font add <family> [--weights 400,700|variable] [--card-weights 400,700] [--styles normal,italic]",
  "                        [--subsets latin,latin-ext] [--preload] [--variable --font-sans]",
  "                        [--name sans] [--dir fonts] [--force]",
  "borgo font add <family> --url https://host/font.woff2 [--weight 400|100-900] [--style italic]",
  "                        [--preload] [--variable --font-sans] [--name sans] [--dir fonts] [--force] [--allow-loopback]",
  "borgo font search <query>",
  "borgo font list",
  "borgo font remove <family> [--keep-files]",
];

const VALUED = ["--weights", "--card-weights", "--styles", "--subsets", "--variable", "--dir", "--name", "--url", "--weight", "--style"] as const;
const SWITCHES: Record<string, readonly string[]> = { add: ["--preload", "--force", "--allow-loopback"], remove: ["--keep-files"], search: [], list: [] };
// read off the whole argv by cli.ts, legal after any command
const GLOBAL = new Set(["--tailwind", "--debug"]);

const list = (value: string) => value.split(",").map((v) => v.trim()).filter(Boolean);

export function parseFontArgv(argv: readonly string[]): FontArgv {
  const [sub, ...rest] = argv;
  if (sub === undefined || sub === "help" || sub === "--help" || sub === "-h") return { ok: true, command: "help" };
  if (!Object.hasOwn(SWITCHES, sub)) return { ok: false, reason: `unknown subcommand "${sub}"` };
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (GLOBAL.has(arg)) continue;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    if (sub === "add" && (VALUED as readonly string[]).includes(flag)) {
      // the value is the next word even when it starts with dashes: --variable --font-sans
      const value = eq > 0 ? arg.slice(eq + 1) : rest[++i];
      if (value === undefined || value === "") return { ok: false, reason: `${flag} needs a value` };
      if (values.has(flag)) return { ok: false, reason: `${flag} is given twice` };
      values.set(flag, value);
      continue;
    }
    if (eq < 0 && SWITCHES[sub]!.includes(arg)) {
      switches.add(arg);
      continue;
    }
    return { ok: false, reason: `unknown option "${arg}"` };
  }
  const words = positionals.join(" ").trim();
  if (sub === "list") return positionals.length ? { ok: false, reason: `unexpected argument "${positionals[0]}"` } : { ok: true, command: "list" };
  if (sub === "search") return words ? { ok: true, command: "search", query: words } : { ok: false, reason: "search needs a query: borgo font search serif" };
  if (!words) return { ok: false, reason: `${sub} needs a family: borgo font ${sub} Inter` };
  if (sub === "remove") return { ok: true, command: "remove", family: words, keepFiles: switches.has("--keep-files") };

  const options: AddOptions = { family: words, preload: switches.has("--preload"), force: switches.has("--force"), dir: values.get("--dir") ?? "fonts" };
  const weights = values.get("--weights");
  if (weights !== undefined) {
    if (weights === "variable") options.weights = "variable";
    else {
      const parts = list(weights);
      if (!parts.length || parts.some((w) => !/^[1-9][0-9]{0,3}$/.test(w) || Number(w) > 1000)) {
        return { ok: false, reason: `--weights is a list like 400,700, or variable` };
      }
      options.weights = [...new Set(parts.map(Number))].sort((a, b) => a - b);
    }
  }
  const cardWeights = values.get("--card-weights");
  if (cardWeights !== undefined) {
    const parts = list(cardWeights);
    if (!parts.length || parts.some((w) => !/^[1-9][0-9]{0,3}$/.test(w) || Number(w) > 1000)) {
      return { ok: false, reason: "--card-weights is a list like 400,700: the weights a social card draws the family at" };
    }
    options.cardWeights = [...new Set(parts.map(Number))].sort((a, b) => a - b);
  }
  const styles = values.get("--styles");
  if (styles !== undefined) {
    const parts = list(styles);
    if (!parts.length || parts.some((s) => s !== "normal" && s !== "italic")) return { ok: false, reason: "--styles is normal, italic or normal,italic" };
    options.styles = [...new Set(parts)] as FontStyle[];
  }
  const subsets = values.get("--subsets");
  if (subsets !== undefined) {
    const parts = list(subsets);
    if (!parts.length || parts.some((s) => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(s))) return { ok: false, reason: "--subsets is a list like latin,latin-ext" };
    options.subsets = [...new Set(parts)];
  }
  const variable = values.get("--variable");
  if (variable !== undefined) {
    if (!/^--[A-Za-z][A-Za-z0-9-]*$/.test(variable)) return { ok: false, reason: "--variable is a custom property name, like --font-sans" };
    options.variable = variable;
  }
  const name = values.get("--name");
  if (name !== undefined) {
    if (!usableExportName(name)) return { ok: false, reason: `--name is the name of the export, an identifier like sans` };
    options.name = name;
  }
  const url = values.get("--url");
  if (url !== undefined) {
    for (const flag of ["--weights", "--card-weights", "--styles", "--subsets"]) {
      if (values.has(flag)) return { ok: false, reason: `${flag} picks files of the catalogue: with --url the file is the one at the address, and --weight and --style say what it is` };
    }
    options.allowLoopback = switches.has("--allow-loopback");
    const refusal = fontUrlRefusal(url, options.allowLoopback);
    if (refusal) return { ok: false, reason: `--url ${printableUrl(url)} ${refusal} [BORGO_E4125]` };
    options.url = url;
    const weight = values.get("--weight");
    if (weight !== undefined) {
      const m = /^([1-9][0-9]{0,3})(?:[- ]([1-9][0-9]{0,3}))?$/.exec(weight.trim());
      if (!m || Number(m[1]) > 1000 || (m[2] !== undefined && (Number(m[2]) > 1000 || Number(m[2]) < Number(m[1])))) {
        return { ok: false, reason: "--weight is a number from 1 to 1000, or a range like 100-900 for a variable font" };
      }
      options.weight = m[2] !== undefined ? `${m[1]} ${m[2]}` : Number(m[1]);
    }
    const style = values.get("--style");
    if (style !== undefined) {
      if (style !== "normal" && style !== "italic") return { ok: false, reason: "--style is normal or italic" };
      options.style = style;
    }
  } else {
    for (const flag of ["--weight", "--style"]) if (values.has(flag)) return { ok: false, reason: `${flag} says what the file of --url is: without --url, --weights and --styles pick the files` };
    if (switches.has("--allow-loopback")) return { ok: false, reason: "--allow-loopback is for --url" };
  }
  const dirRefusal = fontDirRefusal(options.dir);
  if (dirRefusal) return { ok: false, reason: `--dir ${JSON.stringify(options.dir)} ${dirRefusal}` };
  options.dir = options.dir.replace(/\/+$/, "");
  return { ok: true, command: "add", options };
}

// the folder the files go in, held to what the build takes for a path
export function fontDirRefusal(dir: string): string | null {
  const trimmed = dir.replace(/\/+$/, "");
  if (!trimmed) return "is empty";
  const refusal = fontSourceRefusal(`${trimmed}/font.woff2`);
  if (refusal) return refusal.replace(/ - name the file from the app root$/, "");
  if (trimmed.split("/").some((s) => s.toLowerCase() === "node_modules")) return "is in node_modules, which an install replaces";
  if (trimmed.split("/")[0]!.toLowerCase() === "dist") return "is in dist, which the build writes";
  // no invisible character or lookalike dot in a folder the user will look for
  if (trimmed.split("/").some((s) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s))) return "is a name of letters, digits, ., _ and - per folder";
  return null;
}

// card: a static file a social card draws with; "only" when src does not name it too
export type PlannedFile = { path: string; url: string; weight: number | string; style: FontStyle; subset: string; unicodeRange?: string; preload: boolean; card?: "also" | "only" };

export type AddPlan = {
  font: CatalogueFont;
  pkg: string;
  version: string;
  variable: boolean;
  files: PlannedFile[];
  licencePath: string;
  licenceUrl: string;
  declaration: FontDeclaration;
  exportName: string;
};

const FALLBACK_OF: Record<string, string[]> = { serif: ["serif"], "slab-serif": ["serif"], monospace: ["monospace"] };

const nearest400 = (weights: number[]) => [...weights].sort((a, b) => Math.abs(a - 400) - Math.abs(b - 400) || a - b)[0]!;

// what to download and declare, from the options and the catalogue; nothing fetched but the weight axis and a version
export async function planAdd(options: AddOptions, font: CatalogueFont, origins: FontOrigins): Promise<AddPlan> {
  const has = (what: string, wanted: string[], available: string[]) => {
    const missing = wanted.filter((w) => !available.includes(w));
    if (missing.length) throw new FontSourceError(`${font.family} has no ${what} ${missing.join(", ")} - it has ${available.join(", ")}`);
  };
  let axis: [number, number] | null = null;
  if (options.weights === "variable" || (options.weights === undefined && font.variable)) {
    axis = font.variable ? await fetchWeightAxis(font.id, origins) : null;
    if (!axis && options.weights === "variable") {
      throw new FontSourceError(`${font.family} has no variable weight axis - pick weights from ${font.weights.join(", ")}: --weights ${nearest400(font.weights)}`);
    }
  }
  let weights: number[] = [];
  if (!axis) {
    if (Array.isArray(options.weights)) {
      has("weight", options.weights.map(String), font.weights.map(String));
      weights = options.weights;
    } else {
      weights = [nearest400(font.weights)];
    }
  }
  const styles = options.styles ?? [font.styles.includes("normal") ? "normal" : font.styles[0]!];
  has("style", styles, font.styles);
  const subsets = options.subsets ?? [font.subsets.includes(font.defSubset) ? font.defSubset : font.subsets[0]!];
  has("subset", subsets, font.subsets);

  const variable = axis !== null;
  const pkg = packageOf(font.id, variable);
  const version = variable ? await fetchPackageVersion(pkg, origins) : font.version!;
  const folder = `${options.dir}/${font.id}`;
  const preloadAt = { subset: subsets[0]!, style: styles.includes("normal") ? "normal" : styles[0]!, weight: variable ? "wght" : nearest400(weights) };

  const files: PlannedFile[] = [];
  for (const subset of subsets) {
    const range = font.unicodeRange[subset];
    for (const style of styles) {
      for (const w of variable ? (["wght"] as const) : weights) {
        const name = `${font.id}-${subset}-${w}-${style}.woff2`;
        const path = `${folder}/${name}`;
        const refusal = fontSourceRefusal(path);
        if (refusal) throw new FontSourceError(`${path} ${refusal}`);
        files.push({
          path,
          url: fileUrl(origins, pkg, version, name),
          weight: variable ? `${axis![0]} ${axis![1]}` : w,
          style,
          subset,
          ...(range && unicodeRanges(range) ? { unicodeRange: range } : {}),
          preload: options.preload && subset === preloadAt.subset && style === preloadAt.style && w === preloadAt.weight,
        });
      }
    }
  }

  // the card's static files: @fontsource/<id>, one per weight, style and
  // subset, the same file as src's where src is static at that weight
  if (options.cardWeights) {
    has("card weight", options.cardWeights.map(String), font.weights.map(String));
    if (!font.version) throw new FontSourceError(`${font.family} has no static files on Fontsource for a card to draw with`);
    const staticPkg = packageOf(font.id, false);
    for (const subset of subsets) {
      for (const style of styles) {
        for (const w of options.cardWeights) {
          const name = `${font.id}-${subset}-${w}-${style}.woff2`;
          const path = `${folder}/${name}`;
          const same = files.find((f) => f.path === path);
          if (same) {
            same.card = "also";
            continue;
          }
          const refusal = fontSourceRefusal(path);
          if (refusal) throw new FontSourceError(`${path} ${refusal}`);
          files.push({ path, url: fileUrl(origins, staticPkg, font.version, name), weight: w, style, subset, preload: false, card: "only" });
        }
      }
    }
  }

  const cardFiles = files.filter((f) => f.card);
  const declaration: FontDeclaration = {
    family: font.family,
    ...(options.variable ? { variable: options.variable } : {}),
    src: files.filter((f) => f.card !== "only").map((f): FontSource => ({
      path: f.path,
      weight: f.weight,
      ...(f.style !== "normal" ? { style: f.style } : {}),
      ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}),
      ...(f.preload ? { preload: true } : {}),
    })),
    fallback: FALLBACK_OF[font.category] ?? ["sans-serif"],
    ...(cardFiles.length ? { card: cardFiles.map((f) => ({ path: f.path, weight: Number(f.weight), ...(f.style !== "normal" ? { style: f.style } : {}) })) } : {}),
  };
  try {
    checkFont(declaration);
  } catch (error) {
    throw new FontSourceError(`${JSON.stringify(font.family)} cannot be declared as it is named: ${(error as Error).message}`);
  }
  return {
    font,
    pkg,
    version,
    variable,
    files,
    licencePath: `${folder}/LICENSE.txt`,
    licenceUrl: licenceUrl(origins, pkg, version),
    declaration,
    exportName: options.name ?? exportNameFor(font.id),
  };
}

const LICENCE_WORDS: Record<string, RegExp> = { "OFL-1.1": /Open Font License/i, "Apache-2.0": /Apache License/i, "UFL-1.0": /Ubuntu Font Licen[cs]e/i };

export function licenceMismatch(licence: string, text: string): string | null {
  const words = LICENCE_WORDS[licence];
  return words && !words.test(text) ? `the licence file does not read as ${licence}, which Fontsource lists - read it before you ship the font` : null;
}

type Downloaded = { file: PlannedFile; bytes: Uint8Array };

async function download(plan: AddPlan, origins: FontOrigins, progress: (done: number, of: number) => void) {
  const fonts: Downloaded[] = [];
  let total = 0;
  let done = 0;
  const queue = [...plan.files];
  // the first failure stops the others: nothing goes on downloading for an add that has failed
  const stop = new AbortController();
  let first: unknown;
  const fail = (error: unknown) => {
    if (!stop.signal.aborted) {
      first = error;
      stop.abort();
    }
    return error;
  };
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      let bytes: Uint8Array;
      try {
        bytes = await fetchLimited(file.url, origins, LIMITS.font, stop.signal);
      } catch (error) {
        throw fail(error);
      }
      total += bytes.length;
      if (total > LIMITS.total) {
        throw fail(new FontSourceError(`the files of ${plan.font.family} are past the ${LIMITS.total} bytes borgo downloads at once - ask for fewer weights or subsets`));
      }
      fonts.push({ file, bytes });
      progress(++done, plan.files.length);
    }
  };
  const workers = Array.from({ length: Math.min(4, queue.length) }, worker);
  await Promise.allSettled(workers);
  if (stop.signal.aborted) throw first;
  fonts.sort((a, b) => plan.files.indexOf(a.file) - plan.files.indexOf(b.file));
  const licenceBytes = await fetchLimited(plan.licenceUrl, origins, LIMITS.licence);
  const licence = readLicence(licenceBytes);
  if (licence === null) throw new FontSourceError(`${plan.licenceUrl} is not a licence borgo can read as text`);
  return { fonts, licence };
}

// a file written whole or not at all: a reader never sees half of it
function writeAtomic(path: string, bytes: Uint8Array | string) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}-${Date.now().toString(36)}.borgo-tmp`;
  try {
    writeFileSync(tmp, bytes, { flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const sameBytes = (path: string, bytes: Uint8Array | string) => {
  try {
    return Buffer.from(readFileSync(path)).equals(Buffer.from(bytes));
  } catch {
    return false;
  }
};

const isFile = (path: string) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

// lowercase real path, links resolved, or "" when there is none
const realOf = (path: string): string => {
  try {
    return realpathSync(path).toLowerCase();
  } catch {
    return "";
  }
};

// the path, or the part of it that exists, resolves inside the app: a link in it may not lead out
const insideApp = (root: string, path: string): boolean => {
  let at = path;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  const real = realOf(at);
  const home = realOf(root);
  return real === home || real.startsWith(home + sep.toLowerCase());
};

const failure = (what: string, error: unknown) => new FontSourceError(`could not write ${what}: ${(error as { code?: string }).code ?? (error as Error).message}`);

// every file staged beside its place, then put in place: a failure on any of
// them puts back what was there and takes away what was new, folders too
export function writeAll(root: string, writes: { path: string; bytes: Uint8Array | string }[]) {
  const tag = `${process.pid}-${Date.now().toString(36)}`;
  const made: string[] = [];
  const staged: { full: string; tmp: string; backup?: string }[] = [];
  const placed: { full: string; backup?: string }[] = [];
  const mkdirs = (dir: string) => {
    if (existsSync(dir)) return;
    mkdirs(dirname(dir));
    mkdirSync(dir);
    made.push(dir);
  };
  try {
    for (const { path, bytes } of writes) {
      const full = join(root, path);
      if (existsSync(full) && !isFile(full)) throw new FontSourceError(`${path} is there and is not a file - move it`);
      if (!insideApp(root, full)) throw new FontSourceError(`${path} leads out of the app through a link - give --dir a folder of the app`);
      try {
        mkdirs(dirname(full));
        writeFileSync(`${full}.${tag}.borgo-tmp`, bytes, { flag: "wx" });
      } catch (error) {
        throw failure(path, error);
      }
      staged.push({ full, tmp: `${full}.${tag}.borgo-tmp` });
    }
    for (const s of staged) {
      const backup = existsSync(s.full) && basename(s.full) !== "fonts.ts" ? `${s.full}.${tag}.borgo-bak` : undefined;
      try {
        if (backup) renameSync(s.full, backup);
        renameSync(s.tmp, s.full);
      } catch (error) {
        if (backup && existsSync(backup) && !existsSync(s.full)) renameSync(backup, s.full);
        throw failure(s.full.slice(root.length + 1).replaceAll("\\", "/"), error);
      }
      placed.push({ full: s.full, backup });
    }
  } catch (error) {
    for (const p of placed.reverse()) {
      rmSync(p.full, { force: true });
      if (p.backup) renameSync(p.backup, p.full);
    }
    for (const s of staged) rmSync(s.tmp, { force: true });
    for (const dir of made.reverse()) {
      try {
        rmdirSync(dir);
      } catch {
        // something else is in it now
      }
    }
    throw error;
  }
  for (const p of placed) if (p.backup) rmSync(p.backup, { force: true });
}

// fonts.ts as the build reads it; text, when given, read in its place from a copy beside it
export async function readDeclarations(root: string, text?: string): Promise<FontDeclaration[]> {
  const name = text === undefined ? "fonts.ts" : `.fonts-${process.pid}-${Date.now().toString(36)}.borgo-check.ts`;
  const clean = () => {
    if (text !== undefined) rmSync(join(root, name), { force: true });
  };
  // a ctrl-c while the copy is read must not leave it in the app
  const interrupted = () => {
    clean();
    process.exit(130);
  };
  if (text !== undefined) {
    writeFileSync(join(root, name), text, { flag: "wx" });
    process.once("SIGINT", interrupted);
  }
  try {
    return (await readFonts(root, 30_000, name)) ?? [];
  } catch (error) {
    if (/exports no font/.test((error as Error).message)) return [];
    throw error;
  } finally {
    process.off("SIGINT", interrupted);
    clean();
  }
}

// the declarations whatever their order: a module's exports come back sorted by name
const canonical = (declarations: FontDeclaration[]): string =>
  JSON.stringify(
    [...declarations].sort((a, b) => a.family.localeCompare(b.family)),
    (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v),
  );

// the line that says what broke, out of a child's stack dump
const firstLine = (error: unknown) => {
  const lines = (error as Error).message.split("\n");
  const said = lines.find((l) => l.startsWith("error: "));
  return said ? said.replace(/^error: /, "") : lines.map((l) => l.trim()).filter(Boolean).slice(0, 2).join(" ");
};

const decodeUtf8 = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} kB`);

export type AddResult = { plan: AddPlan; written: Downloaded[]; licence: string; fontsTs: "created" | "updated" | { snippet: string; reason: string }; warnings: string[] };

export async function fontAdd(options: AddOptions, root = process.cwd(), origins = fontOrigins(), progress: (done: number, of: number) => void = () => {}): Promise<AddResult> {
  if (!existsSync(join(root, "index.html")) || !existsSync(join(root, "package.json"))) {
    throw new FontSourceError("this is not the root of a borgo app - run it beside index.html and package.json");
  }
  const id = slugOf(options.family);
  const font = ID.test(id) ? await fetchFont(id, origins) : null;
  if (!font) throw new FontSourceError(await notFound(options.family, origins));
  const plan = await planAdd(options, font, origins);

  const fontsPath = join(root, "fonts.ts");
  const raw = existsSync(fontsPath) ? new Uint8Array(readFileSync(fontsPath)) : null;
  const before = raw && decodeUtf8(raw);
  const block = declarationSource(plan.exportName, plan.declaration, `${font.family} ${plan.version} from Fontsource (${plan.pkg}), ${font.license}: ${plan.licencePath}`);
  let edit: Edit = raw && before === null ? { ok: false, reason: "fonts.ts is not utf-8" } : addDeclaration(before ?? null, plan.exportName, font.family, block);
  if (!edit.ok && /already (declares|has a)/.test(edit.reason)) throw new FontSourceError(edit.reason);
  // the family as the build would read it, however fonts.ts spells it
  let current: FontDeclaration[] = [];
  if (raw && before !== null) {
    try {
      current = await readDeclarations(root);
    } catch (error) {
      if (edit.ok) edit = { ok: false, reason: `fonts.ts does not load as it is: ${firstLine(error)}` };
    }
    if (current.some((d) => d.family.toLowerCase() === font.family.toLowerCase())) {
      throw new FontSourceError(`fonts.ts already declares ${font.family} - borgo font remove "${font.family}" first`);
    }
    const variable = variableOf(plan.declaration);
    const taken = current.find((d) => variableOf(d) === variable);
    if (taken) throw new FontSourceError(`${variable} is already the variable of ${taken.family} - give this one another with --variable, or remove ${taken.family} first`);
  }

  const { fonts, licence } = await download(plan, origins, progress);
  const warnings: string[] = [];
  const mismatch = licenceMismatch(font.license, licence);
  if (mismatch) warnings.push(mismatch);

  // every file read by the build's own reader before one is written into the app
  const staging = mkdtempSync(join(tmpdir(), "borgo-font-"));
  try {
    for (const { file, bytes } of fonts) {
      mkdirSync(dirname(join(staging, file.path)), { recursive: true });
      writeFileSync(join(staging, file.path), bytes);
    }
    try {
      await planFonts([plan.declaration], staging);
    } catch (error) {
      throw new FontSourceError(`a file Fontsource sent is not one the build would serve: ${(error as Error).message.replace(/^fonts\.ts, /, "")}`);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const targets = [...fonts.map(({ file, bytes }) => ({ path: file.path, bytes: bytes as Uint8Array | string })), { path: plan.licencePath, bytes: licence }];
  if (!options.force) {
    const clash = targets.find(({ path, bytes }) => existsSync(join(root, path)) && !sameBytes(join(root, path), bytes));
    if (clash) throw new FontSourceError(`${clash.path} is already there, with other bytes - move it, or add --force to replace it`);
  }

  // the edit is kept only if the build reads from it what it read before, and the new family
  if (edit.ok) {
    try {
      const after = await readDeclarations(root, edit.text);
      if (canonical(after) !== canonical([...current, plan.declaration])) edit = { ok: false, reason: "the build would not read fonts.ts as it should with the declaration added" };
    } catch (error) {
      edit = { ok: false, reason: `fonts.ts would not load with the declaration added: ${firstLine(error)}` };
    }
  }
  const now = existsSync(fontsPath) ? new Uint8Array(readFileSync(fontsPath)) : null;
  if (edit.ok && (now === null ? raw !== null : raw === null || !Buffer.from(now).equals(Buffer.from(raw)))) {
    edit = { ok: false, reason: "fonts.ts changed while the files were downloaded" };
  }
  writeAll(root, edit.ok ? [...targets, { path: "fonts.ts", bytes: edit.text }] : targets);
  const fontsTs: AddResult["fontsTs"] = edit.ok ? (raw === null ? "created" : "updated") : { snippet: block, reason: edit.reason };
  return { plan, written: fonts, licence, fontsTs, warnings };
}

export type AddUrlResult = {
  family: string;
  path: string;
  url: string;
  size: number;
  sha256: string;
  exportName: string;
  variable: string;
  fontsTs: "created" | "updated" | { snippet: string; reason: string };
};

// the lock as it is written: its files in order, so two adds in either order are one file
const lockText = (lock: FontLock): string =>
  JSON.stringify({ version: 1, files: Object.fromEntries(Object.entries(lock.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) }, null, 2) + "\n";

// One font file from an address, into fonts/<family>/, pinned by its sha256 in
// fonts.lock.json and declared in fonts.ts. Fetched now, once: the build reads
// the file and the lock, and asks nobody
export async function fontAddUrl(options: AddOptions, root = process.cwd(), lookup?: Lookup): Promise<AddUrlResult> {
  if (!existsSync(join(root, "index.html")) || !existsSync(join(root, "package.json"))) {
    throw new FontSourceError("this is not the root of a borgo app - run it beside index.html and package.json");
  }
  const family = options.family;
  const id = slugOf(family);
  if (!ID.test(id)) throw new FontSourceError(`${JSON.stringify(family)} gives no folder name - a family is a name with a latin letter or a digit in it`);
  const fetched = await fetchFontUrl(options.url!, { loopback: options.allowLoopback === true, lookup });
  // named after the address's last segment, held to letters, digits and dashes; the extension is what the bytes are
  let stem = id;
  try {
    stem = slugOf(decodeURIComponent(basename(new URL(fetched.url).pathname)).replace(/\.[A-Za-z0-9]{1,5}$/, "")).slice(0, 80) || id;
  } catch {
    // a name that does not decode: the family's
  }
  const path = `${options.dir}/${id}/${stem}${EXTENSION_OF[fetched.format]}`;
  const pathRefusal = fontSourceRefusal(path);
  if (pathRefusal) throw new FontSourceError(`${path} ${pathRefusal}`);
  const source: FontSource = { path, ...(options.weight !== undefined ? { weight: options.weight } : {}), ...(options.style === "italic" ? { style: "italic" as const } : {}), ...(options.preload ? { preload: true } : {}) };
  const declaration: FontDeclaration = { family, ...(options.variable ? { variable: options.variable } : {}), src: [source] };
  try {
    checkFont(declaration);
  } catch (error) {
    throw new FontSourceError((error as Error).message.replace(/^defineFont[^:]*: /, ""));
  }
  // read by the build's own reader before it is written into the app
  const staging = mkdtempSync(join(tmpdir(), "borgo-font-"));
  try {
    mkdirSync(dirname(join(staging, path)), { recursive: true });
    writeFileSync(join(staging, path), fetched.bytes);
    try {
      await planFonts([{ ...declaration, convert: false }], staging, { cache: false });
    } catch (error) {
      throw new FontSourceError(`what ${printableUrl(fetched.url)} sent is not a font the build would serve: ${(error as Error).message.replace(/^fonts\.ts, /, "").replace(/ \[BORGO_E\d{4}\]$/, "")} [BORGO_E4126]`);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (!options.force && existsSync(join(root, path)) && !sameBytes(join(root, path), fetched.bytes)) {
    throw new FontSourceError(`${path} is already there, with other bytes - move it, or add --force to replace it and pin the new ones`);
  }

  const exportName = options.name ?? exportNameFor(id);
  const fontsPath = join(root, "fonts.ts");
  const raw = existsSync(fontsPath) ? new Uint8Array(readFileSync(fontsPath)) : null;
  const before = raw && decodeUtf8(raw);
  const block = declarationSource(exportName, declaration, `${family}, from ${printableUrl(options.url!)} - pinned in ${FONT_LOCK}; its licence is yours to read and to keep beside the file`);
  let edit: Edit = raw && before === null ? { ok: false, reason: "fonts.ts is not utf-8" } : addDeclaration(before ?? null, exportName, family, block);
  if (!edit.ok && /already declares/.test(edit.reason)) edit = { ok: false, reason: `fonts.ts already declares ${family}: add the line to its src` };
  let current: FontDeclaration[] = [];
  if (raw && before !== null) {
    try {
      current = await readDeclarations(root);
    } catch (error) {
      if (edit.ok) edit = { ok: false, reason: `fonts.ts does not load as it is: ${firstLine(error)}` };
    }
    // a second file of a family already there - its bold, its italic - is downloaded and pinned, and its line is the developer's to add
    if (current.some((d) => d.family.toLowerCase() === family.toLowerCase())) edit = { ok: false, reason: `fonts.ts already declares ${family}: add the line to its src` };
    const variable = variableOf(declaration);
    const taken = current.find((d) => variableOf(d) === variable && d.family.toLowerCase() !== family.toLowerCase());
    if (taken) throw new FontSourceError(`${variable} is already the variable of ${taken.family} - give this one another with --variable`);
  }
  if (edit.ok) {
    try {
      const after = await readDeclarations(root, edit.text);
      if (canonical(after) !== canonical([...current, declaration])) edit = { ok: false, reason: "the build would not read fonts.ts as it should with the declaration added" };
    } catch (error) {
      edit = { ok: false, reason: `fonts.ts would not load with the declaration added: ${firstLine(error)}` };
    }
  }
  const lock: FontLock = readFontLock(root) ?? { version: 1, files: {} };
  const sum = sha256Hex(fetched.bytes);
  // the address as it is printed: a query may hold a token, and the lock is committed
  lock.files[path] = { url: printableUrl(fetched.url), sha256: sum, size: fetched.bytes.length };
  const targets: { path: string; bytes: Uint8Array | string }[] = [{ path, bytes: fetched.bytes }, { path: FONT_LOCK, bytes: lockText(lock) }];
  writeAll(root, edit.ok ? [...targets, { path: "fonts.ts", bytes: edit.text }] : targets);
  const snippet = edit.ok ? "" : current.some((d) => d.family.toLowerCase() === family.toLowerCase()) ? `{ ${Object.entries(source).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")} },` : block;
  return {
    family,
    path,
    url: printableUrl(fetched.url),
    size: fetched.bytes.length,
    sha256: sum,
    exportName,
    variable: variableOf(declaration),
    fontsTs: edit.ok ? (raw === null ? "created" : "updated") : { snippet, reason: edit.reason },
  };
}

function printAddUrl(result: AddUrlResult) {
  const width = Math.max(result.path.length, FONT_LOCK.length) + 2;
  out(`${c.bold(result.family)} ${c.dim(`from ${result.url}`)}`);
  out();
  out(`${c.sage(g.ok)} ${result.path.padEnd(width)}${size(result.size).padStart(9)}`);
  out(`${c.sage(g.ok)} ${FONT_LOCK.padEnd(width)}${"".padStart(9)}  ${c.dim(`sha256 ${result.sha256.slice(0, 16)}… pinned: the build stops if the file is ever other bytes`)}`);
  if (typeof result.fontsTs === "string") {
    out(`${c.sage(g.ok)} ${"fonts.ts".padEnd(width)}${"".padStart(9)}  ${c.dim(`${result.fontsTs}: export const ${result.exportName}`)}`);
  } else {
    out(`${c.yellow("!")} ${"fonts.ts".padEnd(width)}${"".padStart(9)}  ${c.dim(`left as it is: ${result.fontsTs.reason}`)}`);
    out();
    out("add this to fonts.ts yourself:");
    out();
    for (const line of result.fontsTs.snippet.trimEnd().split("\n")) out(`  ${line}`);
  }
  out(`${c.yellow("!")} no licence came with it: a font is software with a licence - read the one this file is under, and keep its text beside the file`);
  out();
  out(c.dim("downloaded once, now: the file and the lock are the app's, commit them. The build serves the file and fetches nothing."));
  out();
}

async function notFound(family: string, origins: FontOrigins): Promise<string> {
  let near: CatalogueFont[] = [];
  try {
    near = nearFonts(await fetchCatalogue(origins), family);
  } catch {
    // the suggestion is a courtesy; the answer is still that the font is not there
  }
  const hint = near.length ? ` - did you mean ${near.map((f) => JSON.stringify(f.family)).join(", ")}?` : " - borgo font search <query> lists what there is";
  return `Fontsource has no font called ${JSON.stringify(family)}${hint}`;
}

// edits from one to the other, two swapped letters counting as one
function distance(a: string, b: string): number {
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length]!;
}

// the names a typo was meant to be: one that holds it, or a slip of a letter or two
export function nearFonts(all: CatalogueFont[], family: string): CatalogueFont[] {
  const fonts = all.filter(addable);
  const slug = slugOf(family);
  const ranked = rankFonts(fonts, family);
  const slips = fonts
    .map((f) => ({ f, d: distance(slug, f.id) }))
    .filter(({ d }) => d > 0 && d <= Math.max(1, Math.floor(slug.length / 4)))
    .sort((a, b) => a.d - b.d || a.f.family.localeCompare(b.f.family))
    .map(({ f }) => f);
  return [...new Set([...ranked, ...slips])].slice(0, 3);
}

// exact name first, then names that start with the query, then names or ids that hold it
// a name defineFont takes; any other is printed to no one, since it would land in a shell
const addable = (f: CatalogueFont) => /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(f.family) && f.family.trim() === f.family;

export function rankFonts(all: CatalogueFont[], query: string): CatalogueFont[] {
  const fonts = all.filter(addable);
  const q = query.toLowerCase().trim();
  const slug = slugOf(query);
  const score = (f: CatalogueFont) => {
    const name = f.family.toLowerCase();
    if (name === q || f.id === slug) return 0;
    if (name.startsWith(q) || (slug && f.id.startsWith(slug))) return 1;
    if (name.includes(q) || (slug && f.id.includes(slug))) return 2;
    if (f.category === q) return 3;
    return -1;
  };
  return fonts
    .map((f) => ({ f, s: score(f) }))
    .filter(({ s }) => s >= 0)
    .sort((a, b) => a.s - b.s || (a.f.type === b.f.type ? 0 : a.f.type === "google" ? -1 : 1) || a.f.family.localeCompare(b.f.family))
    .map(({ f }) => f);
}

const weightsLabel = (f: CatalogueFont) =>
  f.weights.length > 2 && f.weights.every((w, i) => i === 0 || w - f.weights[i - 1]! === 100)
    ? `${f.weights[0]}-${f.weights.at(-1)}`
    : f.weights.join(",");

export async function fontSearch(query: string, origins = fontOrigins()): Promise<{ matches: CatalogueFont[] }> {
  return { matches: rankFonts(await fetchCatalogue(origins), query) };
}

// every file a declaration names: its src, and the files its card draws with
const filesOf = (d: FontDeclaration): Array<{ path: string }> => [...d.src, ...(d.card ?? []).filter((c) => !d.src.some((s) => s.path === c.path))];

export type ListedFont = { family: string; variable: string; files: { path: string; size: number | null }[]; licences: string[] };

export async function fontList(root = process.cwd()): Promise<ListedFont[] | null> {
  const declarations = await readFonts(root);
  if (!declarations) return null;
  return declarations.map((d) => {
    const files = filesOf(d).map((s) => {
      const refusal = fontSourceRefusal(s.path);
      let bytes: number | null = null;
      if (!refusal) {
        try {
          bytes = statSync(join(root, s.path)).size;
        } catch {
          bytes = null;
        }
      }
      return { path: s.path, size: bytes };
    });
    const dirs = [...new Set(filesOf(d).map((s) => dirname(s.path)))];
    const licences = dirs.flatMap((dir) => {
      try {
        return readdirSync(join(root, dir))
          .filter((name) => /^(licen[cs]e|ofl|copying)/i.test(name))
          .map((name) => `${dir}/${name}`);
      } catch {
        return [];
      }
    });
    return { family: d.family, variable: d.variable ?? `--font-${slugOf(d.family)}`, files, licences };
  });
}

export type RemoveResult = { name: string; removed: string[]; kept: string[]; fontsTs: "updated" | "deleted" };

export async function fontRemove(family: string, keepFiles: boolean, root = process.cwd()): Promise<RemoveResult> {
  const fontsPath = join(root, "fonts.ts");
  if (!existsSync(fontsPath)) throw new FontSourceError("there is no fonts.ts here");
  if (!isFile(fontsPath)) throw new FontSourceError("fonts.ts is not a file");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(fontsPath));
  } catch (error) {
    throw new FontSourceError(`could not read fonts.ts: ${(error as { code?: string }).code ?? (error as Error).message}`);
  }
  const text = decodeUtf8(bytes);
  if (text === null) throw new FontSourceError("fonts.ts is not utf-8 - take the declaration out by hand");
  let current: FontDeclaration[];
  try {
    current = await readDeclarations(root);
  } catch (error) {
    throw new FontSourceError(`fonts.ts does not load as it is: ${firstLine(error)}`);
  }
  const gone = current.filter((d) => d.family.toLowerCase() === family.toLowerCase());
  if (!gone.length) throw new FontSourceError(`fonts.ts does not declare ${family}`);
  const rest = current.filter((d) => !gone.includes(d));
  const removal = removeDeclaration(text, family);
  if (!removal.ok) throw new FontSourceError(removal.reason);
  const byHand = `borgo cannot take ${family} out of fonts.ts for certain - take it out by hand`;
  // the file's own reading and the build's must agree on whether a font is left
  if (removal.empty !== (rest.length === 0)) throw new FontSourceError(byHand);
  if (rest.length) {
    try {
      if (canonical(await readDeclarations(root, removal.text)) !== canonical(rest)) throw new Error(byHand);
    } catch {
      throw new FontSourceError(byHand);
    }
  }

  // the files as the build reads them; a file another family names, in any spelling or through a link, stays
  const others = new Set(rest.flatMap((d) => filesOf(d).flatMap((s) => [s.path.toLowerCase(), realOf(join(root, s.path))])));
  others.delete("");
  const doomed: string[] = [];
  const kept: string[] = [];
  if (!keepFiles) {
    for (const path of new Set(gone.flatMap((d) => filesOf(d).map((s) => s.path)))) {
      const full = join(root, path);
      if (fontSourceRefusal(path) || others.has(path.toLowerCase()) || (existsSync(full) && (others.has(realOf(full)) || !insideApp(root, full)))) kept.push(path);
      else if (existsSync(full)) {
        if (!isFile(full)) throw new FontSourceError(`${path} is not a file - take ${family} out by hand`);
        doomed.push(path);
      }
    }
    // a folder left with nothing but its licence goes with it, in the same move
    for (const dir of new Set(doomed.map((p) => dirname(p)))) {
      let names: string[];
      try {
        names = readdirSync(join(root, dir));
      } catch {
        continue;
      }
      const left = names.filter((name) => !doomed.includes(`${dir}/${name}`));
      if (left.length && left.every((name) => /^(licen[cs]e|ofl)[^/]*\.txt$/i.test(name) && isFile(join(root, dir, name)))) {
        doomed.push(...left.map((name) => `${dir}/${name}`));
      }
    }
  }
  // every file moved aside before fonts.ts changes: one held open by another program stops it all, nothing changed
  const tag = `${process.pid}-${Date.now().toString(36)}`;
  const aside: { path: string; full: string; bak: string }[] = [];
  let step = "";
  try {
    for (const path of doomed) {
      step = path;
      const full = join(root, path);
      renameSync(full, `${full}.${tag}.borgo-bak`);
      aside.push({ path, full, bak: `${full}.${tag}.borgo-bak` });
    }
    step = "fonts.ts";
    if (removal.empty && !rest.length) rmSync(fontsPath);
    else writeAtomic(fontsPath, removal.text);
  } catch (error) {
    for (const a of aside.reverse()) renameSync(a.bak, a.full);
    throw new FontSourceError(`could not remove ${step}: ${(error as { code?: string }).code ?? (error as Error).message} - nothing was changed`);
  }

  const removed: string[] = [];
  for (const a of aside) {
    rmSync(a.bak, { force: true });
    removed.push(a.path);
  }
  // a file that is gone is pinned no longer: its line of the lock goes with it
  try {
    const lock = readFontLock(root);
    if (lock && removed.some((path) => Object.hasOwn(lock.files, path))) {
      for (const path of removed) delete lock.files[path];
      if (Object.keys(lock.files).length) writeAtomic(join(root, FONT_LOCK), lockText(lock));
      else rmSync(join(root, FONT_LOCK), { force: true });
    }
  } catch {
    // a lock that does not read is the next build's to name
  }
  for (const dir of new Set(doomed.map((p) => dirname(p)))) {
    const full = join(root, dir);
    try {
      rmdirSync(full);
      // and the fonts folder above it, when that was all it held
      if (dir.includes("/") && readdirSync(dirname(full)).length === 0) rmdirSync(dirname(full));
    } catch {
      // not empty after all: left as it is
    }
  }
  return { name: removal.name, removed, kept, fontsTs: removal.empty && !rest.length ? "deleted" : "updated" };
}

// --- the terminal

const out = (line = "") => console.log(line ? `  ${line}` : "");

function usage(error?: string): number {
  if (error) out(`${c.red(g.err)} ${error}`);
  out(error ? "usage:" : "download a font into the app, once, and declare it in fonts.ts");
  if (!error) out();
  for (const line of FONT_USAGE) out(`  ${line}`);
  if (!error) {
    out();
    out(c.dim("the files and their licence come from Fontsource (api.fontsource.org, cdn.jsdelivr.net);"));
    out(c.dim("the build serves them from the app and never fetches a font itself - docs/fonts.md"));
  }
  out();
  return error ? 1 : 0;
}

function interactiveProgress(): (done: number, of: number) => void {
  if (process.stdout.isTTY !== true) return () => {};
  return (done, of) => {
    process.stdout.write(`\r  ${c.dim(`downloading ${done}/${of}`)}`);
    if (done === of) process.stdout.write("\r\x1b[2K");
  };
}

function printAdd(result: AddResult) {
  const { plan, written, licence, fontsTs, warnings } = result;
  const width = Math.max(...[...written.map((w) => w.file.path), plan.licencePath, "fonts.ts"].map((p) => p.length)) + 2;
  out(`${c.bold(plan.font.family)} ${c.dim(`${plan.version} ${g.dot} ${plan.font.category} ${g.dot} ${plan.font.license} ${g.dot} ${plan.pkg}`)}`);
  out();
  for (const { file, bytes } of written) {
    const weight = plan.variable && file.card !== "only" ? `${String(file.weight).replace(" ", "-")} variable` : String(file.weight);
    const note = [weight, file.style, file.subset, file.preload ? "preload" : "", file.card ? "card" : ""].filter(Boolean).join(" ");
    out(`${c.sage(g.ok)} ${file.path.padEnd(width)}${size(bytes.length).padStart(9)}  ${c.dim(note)}`);
  }
  out(`${c.sage(g.ok)} ${plan.licencePath.padEnd(width)}${size(Buffer.byteLength(licence)).padStart(9)}  ${c.dim(`${plan.font.license}, keep it beside the files`)}`);
  if (typeof fontsTs === "string") {
    out(`${c.sage(g.ok)} ${"fonts.ts".padEnd(width)}${"".padStart(9)}  ${c.dim(`${fontsTs}: export const ${plan.exportName}`)}`);
  } else {
    out(`${c.yellow("!")} ${"fonts.ts".padEnd(width)}${"".padStart(9)}  ${c.dim(`left as it is: ${fontsTs.reason}`)}`);
    out();
    out("add this to fonts.ts yourself:");
    out();
    for (const line of fontsTs.snippet.trimEnd().split("\n")) out(`  ${line}`);
  }
  for (const warning of warnings) out(`${c.yellow("!")} ${warning}`);
  const variable = plan.declaration.variable ?? `--font-${slugOf(plan.font.family)}`;
  out();
  out("use it");
  out(`  ${c.cream(`import { ${plan.exportName} } from "@/fonts";`)}   ${c.dim(`className={${plan.exportName}.className}`)}`);
  out(`  ${c.cream(`body { font-family: var(${variable}); }`)}`);
  out();
  out(c.dim("downloaded once, now: the files are the app's, commit them. The build serves them and fetches nothing."));
  out();
}

function printSearch(query: string, matches: CatalogueFont[]) {
  if (!matches.length) {
    out(`${c.red(g.err)} no font matches ${JSON.stringify(query)}`);
    out();
    return;
  }
  const shown = matches.slice(0, 15);
  const width = Math.max(...shown.map((f) => f.family.length)) + 2;
  for (const f of shown) {
    const detail = [f.category, f.variable ? `${weightsLabel(f)} variable` : weightsLabel(f), f.styles.includes("italic") ? "italic" : "", `${f.subsets.length} subset${f.subsets.length === 1 ? "" : "s"}`, f.license];
    out(`${f.family.padEnd(width)}${c.dim(detail.filter(Boolean).join(` ${g.dot} `))}`);
  }
  if (matches.length > shown.length) out(c.dim(`and ${matches.length - shown.length} more`));
  out();
  out(c.dim(`borgo font add ${shown[0]!.family.includes(" ") ? JSON.stringify(shown[0]!.family) : shown[0]!.family}`));
  out();
}

function printList(fonts: ListedFont[] | null) {
  if (!fonts) {
    out(`no fonts.ts here ${c.dim("- borgo font add <family> makes one")}`);
    out();
    return;
  }
  for (const f of fonts) {
    out(`${c.bold(f.family)} ${c.dim(`${g.dot} ${f.variable}`)}`);
    for (const file of f.files) {
      out(file.size === null ? `  ${c.red(g.err)} ${file.path} ${c.dim("missing")}` : `  ${c.sage(g.ok)} ${file.path} ${c.dim(size(file.size))}`);
    }
    out(f.licences.length ? `  ${c.dim(`licence: ${f.licences.join(", ")}`)}` : `  ${c.yellow("!")} ${c.dim("no licence file beside the files")}`);
    out();
  }
}

export async function fontCommand(argv: readonly string[]): Promise<number> {
  out();
  out(banner("font"));
  out();
  const parsed = parseFontArgv(argv);
  if (!parsed.ok) return usage(parsed.reason);
  try {
    switch (parsed.command) {
      case "help":
        return usage();
      case "add":
        if (parsed.options.url !== undefined) {
          printAddUrl(await fontAddUrl(parsed.options));
          return 0;
        }
        printAdd(await fontAdd(parsed.options, process.cwd(), fontOrigins(), interactiveProgress()));
        return 0;
      case "search": {
        const { matches } = await fontSearch(parsed.query);
        printSearch(parsed.query, matches);
        return matches.length ? 0 : 1;
      }
      case "list":
        try {
          printList(await fontList());
        } catch (error) {
          throw new FontSourceError(firstLine(error));
        }
        return 0;
      case "remove": {
        const result = await fontRemove(parsed.family, parsed.keepFiles);
        out(`${c.sage(g.ok)} fonts.ts ${c.dim(result.fontsTs === "deleted" ? "deleted: it declared no other font" : `export const ${result.name} taken out`)}`);
        for (const path of result.removed) out(`${c.sage(g.ok)} ${path} ${c.dim("deleted")}`);
        for (const path of result.kept) out(`${c.dim(`${g.dot} ${path} kept: another declaration names it, or it is outside what borgo deletes`)}`);
        out(c.dim(`an import of ${result.name} left in a page fails the typecheck: grep -rn "${result.name}" pages`));
        out();
        return 0;
      }
    }
  } catch (error) {
    out(`${c.red(g.err)} ${(error as Error).message}`);
    out();
    return 1;
  }
}

// fonts.ts at build: every file checked and copied under its content hash,
// one stylesheet of @font-face rules, and the head that links them.
import { statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { readAppModule } from "./app-module";
import { FALLBACK_FACES, fallbackOverrides, fontFormat, isVariableFont, readFontMetrics, type FontFormat, type FontMetrics } from "./font-metrics";
import { checkFont, fallbackFamily, fallbackFor, fontStack, slugOf, variableOf, type FontDeclaration } from "./fonts";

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

export function fallbackFace(d: FontDeclaration, metrics: FontMetrics): string {
  const face = fallbackFor(d);
  if (!face) return "";
  const o = fallbackOverrides(metrics, face);
  const local = FALLBACK_FACES[face].local.map((name) => `local('${name}')`).join(",");
  return (
    `@font-face{font-family:'${fallbackFamily(d.family)}';src:${local};` +
    `ascent-override:${percent(o.ascent)};descent-override:${percent(o.descent)};` +
    `line-gap-override:${percent(o.lineGap)};size-adjust:${percent(o.sizeAdjust)}}`
  );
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
export async function planFonts(declarations: FontDeclaration[], root = process.cwd()): Promise<FontPlan> {
  const files = new Map<string, PlannedFile>();
  const preload: BuiltFonts["preload"] = [];
  const rules: string[] = [];
  const families = new Map<string, number>();
  const variables = new Map<string, number>();
  const read = new Map<string, { name: string; metrics: FontMetrics; ext: string }>();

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
        const name = `${slugOf(basename(s.path, extname(s.path))) || "font"}-${contentHash(bytes)}${ext}`;
        files.set(name, { name, bytes });
        file = { name, metrics, ext };
        read.set(s.path, file);
      }
      measured.push(file.metrics);
      const url = `/assets/${file.name}`;
      if ((s.preload ?? d.preload ?? false) && !preload.some((p) => p.file === file!.name)) {
        preload.push({ file: file.name, type: TYPES[file.ext]!.type });
      }
      const weight = String(s.weight ?? 400).trim().replace(/\s+/g, " ");
      faces.push(
        `@font-face{font-family:'${d.family}';font-style:${s.style ?? "normal"};font-weight:${weight};` +
          `font-display:${d.display ?? "swap"};src:url(${url}) format('${TYPES[file.ext]!.css}')` +
          `${s.unicodeRange ? `;unicode-range:${s.unicodeRange.trim().replace(/\s*,\s*/g, ",")}` : ""}}`,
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
    const fallback = fallbackFace(d, measured[metricSource(d)]!);
    if (fallback) rules.push(fallback);
    rules.push(`:root{${variable}:${fontStack(d)}}`, `.${variable.slice(2)}{font-family:var(${variable})}`);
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

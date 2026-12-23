// images/ at build: every image read once, refused before decoding when it is
// too large, and written in AVIF, WebP and its own kind at a ladder of widths,
// under content-hashed names. The encoder is sharp, the app's own dev
// dependency, or bun's own (images-bun.ts) in an app without it: it is loaded
// here and nowhere a production server runs.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, extname, join, relative, sep } from "node:path";
import type { BunPlugin } from "bun";
import { c, fmtMs, g } from "./colors";
import { slugOf } from "./fonts";
import { contentHash } from "./fonts-build";
import { blurBox, isStaticImage, type ImageCandidate, type ImageSource, type StaticImage } from "./images";
import { bunEncoder } from "./images-bun";
import { DEFAULT_IMAGE_SETTINGS, settingsFor, type ImagesConfig, type ResolvedImageSettings } from "./images-config";

export const IMAGE_DIR = "images";
// a 12000 x 8000 photograph is 96 million; a few bytes of png can claim billions
export const MAX_IMAGE_PIXELS = 100_000_000;
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
// raised when what an encoder is asked changes beyond the settings: the cache key carries it
const ENCODER_VERSION = 1;
const encoderOptions = (s: ResolvedImageSettings) => ({
  avif: s.avif,
  webp: s.webp,
  jpeg: { ...s.jpeg, mozjpeg: true },
  png: { ...s.png, adaptiveFiltering: true },
  blur: { quality: 40 },
});

type Kind = "jpeg" | "png" | "webp" | "avif";
const KINDS: Record<string, { kind: Kind; formats: string[] }> = {
  ".jpg": { kind: "jpeg", formats: ["jpeg"] },
  ".jpeg": { kind: "jpeg", formats: ["jpeg"] },
  ".png": { kind: "png", formats: ["png"] },
  ".webp": { kind: "webp", formats: ["webp"] },
  ".avif": { kind: "avif", formats: ["heif"] },
};
const EXT_OF: Record<Kind, string> = { jpeg: "jpg", png: "png", webp: "webp", avif: "avif" };
const TYPE_OF: Record<Kind, ImageSource["type"]> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif" };

// every import of a file of these kinds goes through the build: the first five are made into sizes
export const IMAGE_IMPORT = /\.(jpe?g|png|webp|avif|gif|svg|bmp|tiff?|ico|heic)$/i;
const RESIZED = /\.(jpe?g|png|webp|avif)$/i;

// path relative to the app root, with /: images/hero.jpg
export type BuiltImages = Record<string, StaticImage>;
type PlannedFile = { name: string; from: string };
// images: those of images/, which a page imports; extra: those the build was
// handed besides - the images beside content.ts's Markdown - by their path from the root
export type ImagePlan = { files: PlannedFile[]; images: BuiltImages; extra: BuiltImages };

export type SharpMeta = { width?: number; height?: number; format?: string; orientation?: number; pages?: number; hasAlpha?: boolean };
type SharpPipeline = {
  rotate(): SharpPipeline;
  resize(options: { width?: number; height?: number; fit?: string; withoutEnlargement?: boolean }): SharpPipeline;
  avif(o: object): SharpPipeline;
  webp(o: object): SharpPipeline;
  jpeg(o: object): SharpPipeline;
  png(o: object): SharpPipeline;
  metadata(): Promise<SharpMeta>;
  toBuffer(): Promise<Uint8Array>;
};
export type Sharp = (input: Uint8Array, options?: { limitInputPixels?: number | false }) => SharpPipeline;
// avif: false for an encoder that writes none
export type Encoder = { sharp: Sharp; version: string; avif?: boolean };

// the widths a file is made at: the ladder below its own width, and its own
export function variantWidths(width: number, ladder: readonly number[] = DEFAULT_IMAGE_SETTINGS.widths): number[] {
  const max = ladder[ladder.length - 1]!;
  if (width > max) return [...ladder];
  return [...ladder.filter((w) => w < width), width];
}

// the size an image is seen at: orientations 5 to 8 turn it a quarter
export function orientedSize(meta: SharpMeta): { width: number; height: number } {
  const turned = (meta.orientation ?? 1) >= 5;
  return turned ? { width: meta.height!, height: meta.width! } : { width: meta.width!, height: meta.height! };
}

// the fallback the <img> carries: the original's kind, and for an avif or webp
// one a browser that takes neither can read
export function fallbackKind(kind: Kind, hasAlpha: boolean): Kind {
  if (kind === "jpeg" || kind === "png") return kind;
  return hasAlpha ? "png" : "jpeg";
}

// images/ and everything under it, as paths from the app root. A hidden file
// is skipped; a link is refused, because whatever it points at would be
// published as one of the app's images
export function listImages(root = process.cwd()): string[] {
  const top = join(root, IMAGE_DIR);
  if (!existsSync(top)) return [];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join("/");
      if (entry.isSymbolicLink() || lstatSync(full).isSymbolicLink()) {
        throw new Error(`${rel} is a symbolic link - put the file itself in images/`);
      }
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && RESIZED.test(entry.name)) found.push(rel);
    }
  };
  walk(top);
  return found;
}

export class NoEncoder extends Error {
  constructor() {
    super("sharp is not installed in this app - bun add -d sharp");
    this.name = "NoEncoder";
  }
}

export function loadEncoder(root = process.cwd()): Encoder {
  const require = createRequire(join(root, "package.json"));
  try {
    const sharp = require("sharp") as Sharp;
    let version = "?";
    try {
      version = (require("sharp/package.json") as { version: string }).version;
    } catch {}
    return { sharp, version };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND") {
      throw new NoEncoder();
    }
    throw new Error(`sharp could not be loaded: ${(error as Error).message}`);
  }
}

// the name carries the hash of the bytes, and immutable is a promise about the bytes: a length is not enough
function holdsItsHash(path: string, name: string): boolean {
  try {
    const bytes = new Uint8Array(readFileSync(path));
    return name.split("-").pop()!.split(".")[0] === contentHash(bytes) && isKindOf(bytes, extname(name).slice(1));
  } catch {
    return false;
  }
}

// the first bytes of each kind the build writes: a file in the cache that is not one is not published as one
export function isKindOf(bytes: Uint8Array, ext: string): boolean {
  const at = (offset: number, text: string) => [...text].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));
  if (ext === "jpg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (ext === "png") return bytes[0] === 0x89 && at(1, "PNG");
  if (ext === "webp") return at(0, "RIFF") && at(8, "WEBP");
  if (ext === "avif") return at(4, "ftyp") && (at(8, "avif") || at(8, "avis"));
  return false;
}

// key: the entry's own directory name, so an entry copied under another image's key is not that image
type Cached = { key: string; image: StaticImage; files: { name: string; size: number }[] };

function readCached(dir: string, key: string): Cached | null {
  try {
    const cached = JSON.parse(readFileSync(join(dir, "image.json"), "utf8")) as Cached;
    if (cached.key !== key || !isStaticImage(cached.image) || !Array.isArray(cached.files) || cached.files.length === 0) return null;
    for (const f of cached.files) {
      if (typeof f.name !== "string" || !SAFE_FILE.test(f.name) || !holdsItsHash(join(dir, f.name), f.name)) return null;
    }
    const listed = new Set(cached.files.map((f) => `/assets/${f.name}`));
    const named = [cached.image.src, ...cached.image.sources.flatMap((s) => s.candidates.map(([url]) => url))];
    if (!named.every((url) => listed.has(url))) return null;
    return cached;
  } catch {
    return null;
  }
}

async function encodeImage(encoder: Encoder, path: string, bytes: Uint8Array, at: string, settings: ResolvedImageSettings): Promise<{ image: StaticImage; files: { name: string; bytes: Uint8Array }[] }> {
  const { sharp } = encoder;
  const open = () => sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS });
  let meta: SharpMeta;
  try {
    // the header alone, unlimited so the refusal below can name the size
    meta = await sharp(bytes, { limitInputPixels: false }).metadata();
  } catch (error) {
    throw new Error(`${at} cannot be read as an image: ${(error as Error).message}`);
  }
  const ext = extname(path).toLowerCase();
  if (!meta.format || !KINDS[ext]!.formats.includes(meta.format)) {
    throw new Error(`${at} is not a ${ext.slice(1)} image${meta.format ? ` - its bytes are ${meta.format}` : ""}`);
  }
  if (!meta.width || !meta.height) throw new Error(`${at} has no width and height`);
  if (meta.width * meta.height > MAX_IMAGE_PIXELS) {
    throw new Error(`${at} is ${meta.width} x ${meta.height}, ${meta.width * meta.height} pixels - an image is at most ${MAX_IMAGE_PIXELS}`);
  }
  if ((meta.pages ?? 1) > 1) throw new Error(`${at} is animated, and the build makes still images - an animation goes in public/`);

  const kind = KINDS[ext]!.kind;
  const size = orientedSize(meta);
  const fallback = fallbackKind(kind, meta.hasAlpha ?? false);
  const kinds: Kind[] = encoder.avif === false ? ["webp", fallback] : ["avif", "webp", fallback];
  const widths = variantWidths(size.width, settings.widths);
  const options = encoderOptions(settings);
  const slug = slugOf(basename(path, extname(path))) || "image";
  const files: { name: string; bytes: Uint8Array }[] = [];
  const encode = async (k: Kind, width: number): Promise<ImageCandidate> => {
    // rotate() with no angle is the exif orientation; every encoder drops the metadata unless asked to keep it
    const p = open().rotate().resize({ width });
    const out = new Uint8Array(await (k === "avif" ? p.avif(options.avif) : k === "webp" ? p.webp(options.webp) : k === "jpeg" ? p.jpeg(options.jpeg) : p.png(options.png)).toBuffer());
    const name = `${slug}-${width}-${contentHash(out)}.${EXT_OF[k]}`;
    files.push({ name, bytes: out });
    return [`/assets/${name}`, width];
  };
  let sources: ImageSource[];
  try {
    sources = await Promise.all(kinds.map(async (k) => ({ type: TYPE_OF[k], candidates: await Promise.all(widths.map((w) => encode(k, w))) })));
  } catch (error) {
    throw new Error(`${at} could not be encoded: ${(error as Error).message}`);
  }
  let blurDataURL: string | undefined;
  if (!meta.hasAlpha) {
    const box = blurBox(size.width, size.height);
    const tiny = await open().rotate().resize({ width: box.width, height: box.height, fit: "fill" }).webp(options.blur).toBuffer();
    blurDataURL = `data:image/webp;base64,${Buffer.from(tiny).toString("base64")}`;
  }
  const last = sources[sources.length - 1]!.candidates;
  const image: StaticImage = { src: last[last.length - 1]![0], width: size.width, height: size.height, sources, ...(blurDataURL ? { blurDataURL } : {}) };
  return { image, files };
}

// every image of images/, from the cache when its bytes and the settings are
// the ones it was made with. Entries this build did not use are removed
export async function planImages(
  root = process.cwd(),
  cacheDir = join(root, ".borgo", "cache", "images"),
  load: (root: string) => Encoder = loadEncoder,
  config: ImagesConfig | null = null,
  extraPaths: readonly string[] = [],
): Promise<ImagePlan | null> {
  const own = listImages(root);
  for (const folder of Object.keys(config?.folders ?? {})) {
    // a folder named with a typo, or in another case, would leave its images at the defaults in silence
    if (!own.some((p) => p.startsWith(`${IMAGE_DIR}/${folder}/`))) {
      throw new Error(`images.ts: folders[${JSON.stringify(folder)}] names no folder of images/ holding an image`);
    }
  }
  const extra = new Set(extraPaths.filter((p) => !own.includes(p)));
  const paths = [...own, ...extra];
  if (paths.length === 0) return null;
  let encoder: Encoder;
  let lenient = false;
  try {
    encoder = load(root);
  } catch (error) {
    if (!(error instanceof NoEncoder)) throw error;
    // an app that never asked for sizes may keep an images/ for something
    // else: a file bun cannot read does not stop its build, importing it does
    encoder = bunEncoder();
    lenient = true;
  }
  const images: BuiltImages = {};
  const extraImages: BuiltImages = {};
  const files = new Map<string, PlannedFile>();
  const used = new Set<string>();
  let made = 0;
  const started = performance.now();
  for (const path of paths) {
    const at = `images: ${JSON.stringify(path)}`;
    const full = join(root, path);
    const { size } = statSync(full);
    if (size === 0 || size > MAX_IMAGE_BYTES) {
      const refusal = `${at} is ${size} bytes - an image is between 1 byte and ${MAX_IMAGE_BYTES / 1024 / 1024} MiB`;
      if (!lenient) throw new Error(refusal);
      console.warn(`  ${c.yellow("!")} ${refusal} ${c.dim(`${g.dot} no sizes were made of it: importing it fails`)}`);
      continue;
    }
    const bytes = new Uint8Array(await Bun.file(full).arrayBuffer());
    if (bytes.length !== size) throw new Error(`${at} changed while it was read`);
    // the folders of images.ts are folders of images/: an image elsewhere takes the settings of the top
    const settings = settingsFor(extra.has(path) ? (config ? { ...config, folders: undefined } : null) : config, path);
    const settingsKey = contentHash(JSON.stringify({ version: ENCODER_VERSION, ...encoderOptions(settings), widths: settings.widths, sharp: encoder.version }));
    const key = `${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}-${settingsKey}`;
    used.add(key);
    const dir = join(cacheDir, key);
    let cached = readCached(dir, key);
    if (!cached) {
      let made1: Awaited<ReturnType<typeof encodeImage>>;
      try {
        made1 = await encodeImage(encoder, path, bytes, at, settings);
      } catch (error) {
        if (!lenient) throw error;
        console.warn(`  ${c.yellow("!")} ${(error as Error).message} ${c.dim(`${g.dot} no sizes were made of it: importing it fails. sharp reads more kinds: bun add -d sharp`)}`);
        continue;
      }
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      for (const f of made1.files) writeFileSync(join(dir, f.name), f.bytes);
      cached = { key, image: made1.image, files: made1.files.map((f) => ({ name: f.name, size: f.bytes.length })) };
      writeFileSync(join(dir, "image.json"), JSON.stringify(cached));
      made++;
    }
    (extra.has(path) ? extraImages : images)[path] = cached.image;
    for (const f of cached.files) files.set(f.name, { name: f.name, from: join(dir, f.name) });
  }
  try {
    for (const entry of readdirSync(cacheDir)) if (!used.has(entry)) rmSync(join(cacheDir, entry), { recursive: true, force: true });
  } catch {}
  if (made > 0) {
    console.log(`  ${c.sage(g.ok)} made the sizes of ${made} image${made === 1 ? "" : "s"} in ${c.bold(fmtMs(performance.now() - started))} ${c.dim(`${g.dot} kept in .borgo/cache/images for the next build`)}`);
    if (lenient) console.log(`    ${c.dim("by bun, in webp and the image's own kind: with sharp the build adds avif, and smaller jpeg and png - bun add -d sharp")}`);
  }
  return { files: [...files.values()], images, extra: extraImages };
}

export function writeImages(plan: ImagePlan, dir: string): string[] {
  for (const file of plan.files) {
    const to = join(dir, file.name);
    if (holdsItsHash(to, file.name)) continue;
    copyFileSync(file.from, to);
  }
  return plan.files.map((f) => f.name);
}

const SAFE_FILE = /^[a-z0-9][a-z0-9-]*\.(avif|webp|jpg|png)$/;
const SAFE_URL = /^\/assets\/[a-z0-9][a-z0-9-]*\.(avif|webp|jpg|png)$/;
const SAFE_KEY = /^images\/[^\u0000-\u001f\u007f\\]+$/;

// the record as the build wrote it, or null: a url that is not one this build
// could have written is put in no document
export function readBuiltImages(value: unknown): BuiltImages | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const images: BuiltImages = {};
  for (const [key, image] of Object.entries(value as Record<string, unknown>)) {
    if (!SAFE_KEY.test(key) || key.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
    if (!isStaticImage(image) || !SAFE_URL.test(image.src)) return null;
    if (!image.sources.every((s) => s.candidates.every(([url]) => SAFE_URL.test(url)))) return null;
    images[key] = image;
  }
  return images;
}

// the image an import names, or the reason it is refused
export function importedImage(images: BuiltImages | null, path: string, root = process.cwd()): StaticImage {
  const rel = relative(root, path).split(sep).join("/");
  const inside = rel.startsWith(`${IMAGE_DIR}/`);
  if (!inside || !RESIZED.test(rel)) {
    const where = inside ? rel : rel.startsWith("..") ? path : rel;
    if (!RESIZED.test(rel)) {
      throw new Error(`${where} is imported, and the build makes sizes of .jpg, .jpeg, .png, .webp and .avif - an svg, a gif or an icon goes in public/ and is named by its url`);
    }
    throw new Error(`${where} is imported from outside images/ - an image the build makes sizes of lives in images/ at the app root`);
  }
  const found = images?.[rel];
  if (found) return found;
  const other = Object.keys(images ?? {}).find((k) => k.toLowerCase() === rel.toLowerCase());
  if (other) throw new Error(`${rel} is imported, and images/ holds ${other} - linux tells the two apart`);
  if (!images) throw new Error(`${rel} is imported, and the build left no readable record of images/ - run borgo build`);
  throw new Error(`${rel} is imported, and the last build made no sizes of it - run borgo build again, and read what it says of this file`);
}

export const imageModule = (image: StaticImage): string => `export default ${JSON.stringify(image)};\n`;

// for Bun.build: an import of an image is its record, never an emitted file
export function imageImportPlugin(images: BuiltImages | null, root = process.cwd()): BunPlugin {
  return {
    name: "borgo-images",
    setup(build) {
      build.onLoad({ filter: IMAGE_IMPORT }, (args) => ({ contents: imageModule(importedImage(images, args.path, root)), loader: "js" }));
    },
  };
}

let registered = false;

// the render service imports pages from source: the same record, read from the
// build's inventory when a page first imports the image
export function registerImageImports(read: () => BuiltImages | null, root = process.cwd()): void {
  if (registered) return;
  registered = true;
  Bun.plugin({
    name: "borgo-images",
    target: "bun",
    setup(build) {
      build.onLoad({ filter: IMAGE_IMPORT }, (args) => ({ exports: { default: importedImage(read(), args.path, root) }, loader: "object" }));
    },
  });
}

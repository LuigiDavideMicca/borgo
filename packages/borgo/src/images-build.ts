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
import { BorgoError } from "./errors";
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

// an animation of more frames, more pixels over all its frames or more seconds
// than these is refused from its header, before a frame is decoded: a few
// kilobytes of gif can claim a canvas of 65535 x 65535 and thousands of frames
export const MAX_ANIMATION_FRAMES = 1000;
export const MAX_ANIMATION_PIXELS = MAX_IMAGE_PIXELS;
export const MAX_ANIMATION_SECONDS = 300;
// and together: the pixels, over all their frames, of the animations one
// build makes. Each within its own limits, a folder of a thousand of them is
// still hours of an encoder; twenty of the largest is what a build does
// unasked, and animationBudget of images.ts says another number. What the
// cache holds is not made again and costs nothing
export const DEFAULT_ANIMATION_BUDGET = 20 * MAX_ANIMATION_PIXELS;

type Kind = "jpeg" | "png" | "webp" | "avif" | "gif";
const KINDS: Record<string, { kind: Kind; formats: string[] }> = {
  ".jpg": { kind: "jpeg", formats: ["jpeg"] },
  ".jpeg": { kind: "jpeg", formats: ["jpeg"] },
  ".png": { kind: "png", formats: ["png"] },
  ".webp": { kind: "webp", formats: ["webp"] },
  ".avif": { kind: "avif", formats: ["heif"] },
  ".gif": { kind: "gif", formats: ["gif"] },
};
const EXT_OF: Record<Kind, string> = { jpeg: "jpg", png: "png", webp: "webp", avif: "avif", gif: "gif" };
const TYPE_OF: Record<Kind, ImageSource["type"]> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif" };

// every import of a file of these kinds goes through the build: the first five are made into sizes
export const IMAGE_IMPORT = /\.(jpe?g|png|webp|avif|gif|svg|bmp|tiff?|ico|heic)$/i;
const RESIZED = /\.(jpe?g|png|webp|avif|gif)$/i;

// path relative to the app root, with /: images/hero.jpg
export type BuiltImages = Record<string, StaticImage>;
type PlannedFile = { name: string; from: string };
// images: those of images/, which a page imports; extra: those the build was
// handed besides - the images beside content.ts's Markdown - by their path from the root
export type ImagePlan = { files: PlannedFile[]; images: BuiltImages; extra: BuiltImages };

export type SharpMeta = { width?: number; height?: number; format?: string; orientation?: number; pages?: number; pageHeight?: number; hasAlpha?: boolean };
type SharpPipeline = {
  rotate(): SharpPipeline;
  extract(box: { left: number; top: number; width: number; height: number }): SharpPipeline;
  gif(o: object): SharpPipeline;
  resize(options: { width?: number; height?: number; fit?: string; withoutEnlargement?: boolean }): SharpPipeline;
  avif(o: object): SharpPipeline;
  webp(o: object): SharpPipeline;
  jpeg(o: object): SharpPipeline;
  png(o: object): SharpPipeline;
  metadata(): Promise<SharpMeta>;
  toBuffer(): Promise<Uint8Array>;
};
export type Sharp = (input: Uint8Array, options?: { limitInputPixels?: number | false; animated?: boolean }) => SharpPipeline;
// avif: false for an encoder that writes none; whole: true for one that cuts
// no image and writes no animation - bun's
export type Encoder = { sharp: Sharp; version: string; avif?: boolean; whole?: boolean };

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
  // a still gif is a palette of flat colours, which a jpeg smears
  if (kind === "gif") return "png";
  return hasAlpha ? "png" : "jpeg";
}

// the part of an image a crop keeps: the largest box of the crop's
// proportions, placed around its focus and held inside the image
export function cropBox(size: { width: number; height: number }, crop: NonNullable<ResolvedImageSettings["crop"]>): { left: number; top: number; width: number; height: number } {
  const ratio = crop.aspect[0] / crop.aspect[1];
  const wide = size.width / size.height > ratio;
  const width = wide ? Math.min(size.width, Math.max(1, Math.round(size.height * ratio))) : size.width;
  const height = wide ? size.height : Math.min(size.height, Math.max(1, Math.round(size.width / ratio)));
  const place = (focus: number, whole: number, part: number) => Math.min(whole - part, Math.max(0, Math.round(focus * whole - part / 2)));
  return { left: place(crop.focus.x, size.width, width), top: place(crop.focus.y, size.height, height), width, height };
}

const asciiAt = (b: Uint8Array, at: number, text: string) => [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));

// what a gif or a webp says of itself, read from its blocks without decoding
// one: the canvas, how many frames, and how long they last. null for a file
// that is neither. A file cut short says what was read of it
export function animationFacts(b: Uint8Array): { width: number; height: number; frames: number; ms: number } | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (asciiAt(b, 0, "GIF87a") || asciiAt(b, 0, "GIF89a")) {
    if (b.length < 13) return null;
    const facts = { width: view.getUint16(6, true), height: view.getUint16(8, true), frames: 0, ms: 0 };
    const table = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
    let at = 13 + table(b[10]!);
    let delay = 0;
    const blocks = () => {
      while (at < b.length && b[at] !== 0) at += 1 + b[at]!;
      at++;
    };
    while (at < b.length) {
      const block = b[at++];
      if (block === 0x21) {
        // the graphic control extension holds the delay of the frame after it, in hundredths
        if (b[at] === 0xf9 && at + 5 < b.length) delay = view.getUint16(at + 3, true);
        at++;
        blocks();
      } else if (block === 0x2c) {
        if (at + 9 > b.length) break;
        at += 9 + table(b[at + 8]!) + 1;
        blocks();
        facts.frames++;
        // a browser shows a frame of no delay for a tenth of a second
        facts.ms += delay < 2 ? 100 : delay * 10;
        delay = 0;
      } else break;
    }
    return facts;
  }
  if (asciiAt(b, 0, "RIFF") && asciiAt(b, 8, "WEBP")) {
    if (!asciiAt(b, 12, "VP8X") || b.length < 30) return { width: 0, height: 0, frames: 1, ms: 0 };
    const u24 = (at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
    const facts = { width: 1 + u24(24), height: 1 + u24(27), frames: 0, ms: 0 };
    for (let at = 12; at + 8 <= b.length; ) {
      const size = view.getUint32(at + 4, true);
      if (asciiAt(b, at, "ANMF") && at + 24 <= b.length) {
        facts.frames++;
        facts.ms += u24(at + 20);
      }
      at += 8 + size + (size % 2);
    }
    if (facts.frames === 0) facts.frames = 1;
    return facts;
  }
  return null;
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
  if (ext === "gif") return at(0, "GIF87a") || at(0, "GIF89a");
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
    const named = [cached.image.src, ...[...cached.image.sources, ...(cached.image.still ?? [])].flatMap((s) => s.candidates.map(([url]) => url))];
    if (!named.every((url) => listed.has(url))) return null;
    return cached;
  } catch {
    return null;
  }
}

async function encodeImage(encoder: Encoder, path: string, bytes: Uint8Array, at: string, settings: ResolvedImageSettings): Promise<{ image: StaticImage; files: { name: string; bytes: Uint8Array }[] }> {
  const { sharp } = encoder;
  // what moves is refused by what its own blocks say, before the encoder opens it
  const motion = animationFacts(bytes);
  const moves = motion !== null && motion.frames > 1;
  // the canvas a gif or a webp claims, whatever a decoder would make of it
  if (motion && motion.width * motion.height > MAX_IMAGE_PIXELS) {
    throw new Error(`${at} is ${motion.width} x ${motion.height}, ${motion.width * motion.height} pixels - an image is at most ${MAX_IMAGE_PIXELS}`);
  }
  if (motion && moves) {
    const pixels = motion.width * motion.height * motion.frames;
    if (motion.frames > MAX_ANIMATION_FRAMES) throw new BorgoError("BORGO_E4141", `${at} has ${motion.frames} frames - an animation is at most ${MAX_ANIMATION_FRAMES}: a video goes in public/ [BORGO_E4141]`);
    if (pixels > MAX_ANIMATION_PIXELS) {
      throw new BorgoError("BORGO_E4141", `${at} is ${motion.width} x ${motion.height} over ${motion.frames} frames, ${pixels} pixels - an animation is at most ${MAX_ANIMATION_PIXELS} over all its frames [BORGO_E4141]`);
    }
    if (motion.ms > MAX_ANIMATION_SECONDS * 1000) {
      throw new BorgoError("BORGO_E4141", `${at} lasts ${Math.round(motion.ms / 1000)} seconds - an animation is at most ${MAX_ANIMATION_SECONDS}: a video goes in public/ [BORGO_E4141]`);
    }
    if (encoder.whole) {
      throw new BorgoError("BORGO_E4142", `${at} is animated, and bun writes no animation - sharp does: bun add -d sharp [BORGO_E4142]`);
    }
  }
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
  const kind = KINDS[ext]!.kind;
  const pages = meta.pages ?? 1;
  if (pages > 1 && (!moves || (kind !== "gif" && kind !== "webp"))) {
    throw new Error(`${at} is animated, and the build makes still images - an animation goes in public/`);
  }
  // the encoder is held to what the blocks said: a file read as longer than it claimed is not opened whole
  if (moves && (pages > MAX_ANIMATION_FRAMES || meta.width * meta.height * pages > MAX_ANIMATION_PIXELS)) {
    throw new BorgoError("BORGO_E4141", `${at} holds ${pages} frames of ${meta.width} x ${meta.height} - more than an animation may be [BORGO_E4141]`);
  }

  const whole = orientedSize(meta);
  const box = settings.crop ? cropBox(whole, settings.crop) : null;
  const cut = box !== null && (box.width !== whole.width || box.height !== whole.height) ? box : null;
  const size = cut ? { width: cut.width, height: cut.height } : whole;
  // rotate() with no angle is the exif orientation; the crop is of the image as it is seen
  const still = () => (cut ? open().rotate().extract(cut) : open().rotate());
  const moving = () => {
    const p = sharp(bytes, { limitInputPixels: MAX_ANIMATION_PIXELS, animated: true }).rotate();
    return cut ? p.extract(cut) : p;
  };
  const fallback = fallbackKind(kind, meta.hasAlpha ?? false);
  const kinds: Kind[] = encoder.avif === false ? ["webp", fallback] : ["avif", "webp", fallback];
  const widths = variantWidths(size.width, settings.widths);
  const options = encoderOptions(settings);
  const slug = slugOf(basename(path, extname(path))) || "image";
  const files: { name: string; bytes: Uint8Array }[] = [];
  const encode = async (k: Kind, width: number, from: () => SharpPipeline = still): Promise<ImageCandidate> => {
    // every encoder drops the metadata unless asked to keep it
    const p = from().resize({ width });
    const out = new Uint8Array(await (k === "avif" ? p.avif(options.avif) : k === "webp" ? p.webp(options.webp) : k === "jpeg" ? p.jpeg(options.jpeg) : k === "gif" ? p.gif({}) : p.png(options.png)).toBuffer());
    const name = `${slug}-${width}-${contentHash(out)}.${EXT_OF[k]}`;
    files.push({ name, bytes: out });
    return [`/assets/${name}`, width];
  };
  const ladder = (list: Kind[], from?: () => SharpPipeline) => Promise.all(list.map(async (k) => ({ type: TYPE_OF[k], candidates: await Promise.all(widths.map((w) => encode(k, w, from))) })));
  let sources: ImageSource[];
  let stillSources: ImageSource[] | undefined;
  try {
    if (moves) {
      // an animated webp, and the gif every browser plays; no avif, which the encoder writes as one still frame
      sources = await ladder(["webp", "gif"], moving);
      stillSources = await ladder(kinds);
    } else {
      sources = await ladder(kinds);
    }
  } catch (error) {
    throw new Error(`${at} could not be encoded: ${(error as Error).message}`);
  }
  let blurDataURL: string | undefined;
  if (!meta.hasAlpha) {
    const box = blurBox(size.width, size.height);
    const tiny = await still().resize({ width: box.width, height: box.height, fit: "fill" }).webp(options.blur).toBuffer();
    blurDataURL = `data:image/webp;base64,${Buffer.from(tiny).toString("base64")}`;
  }
  const last = sources[sources.length - 1]!.candidates;
  const image: StaticImage = {
    src: last[last.length - 1]![0],
    width: size.width,
    height: size.height,
    sources,
    ...(blurDataURL ? { blurDataURL } : {}),
    ...(stillSources ? { still: stillSources } : {}),
  };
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
  const budget = config?.animationBudget ?? DEFAULT_ANIMATION_BUDGET;
  let animated = 0;
  const started = performance.now();
  for (const path of paths) {
    const at = `images: ${JSON.stringify(path)}`;
    const full = join(root, path);
    const { size } = statSync(full);
    if (size === 0 || size > MAX_IMAGE_BYTES) {
      const refusal = `${at} is ${size} bytes - an image is between 1 byte and ${MAX_IMAGE_BYTES / 1024 / 1024} MiB`;
      if (!lenient && !/\.gif$/i.test(path)) throw new Error(refusal);
      console.warn(`  ${c.yellow("!")} ${refusal} ${c.dim(`${g.dot} no sizes were made of it: importing it fails`)}`);
      continue;
    }
    const bytes = new Uint8Array(await Bun.file(full).arrayBuffer());
    if (bytes.length !== size) throw new Error(`${at} changed while it was read`);
    // the folders of images.ts are folders of images/: an image elsewhere takes the settings of the top
    const settings = settingsFor(extra.has(path) ? (config ? { ...config, folders: undefined } : null) : config, path);
    if (settings.crop && encoder.whole) {
      // asked for by name in images.ts: an image left whole in silence would be published in other proportions than the page reserved
      throw new BorgoError("BORGO_E4140", `images.ts sets crop for ${JSON.stringify(path)}, and bun cuts no image - sharp does: bun add -d sharp [BORGO_E4140]`);
    }
    // crop is in the key only where one is set: every other image keeps the key 1.7 cached it under
    const settingsKey = contentHash(JSON.stringify({ version: ENCODER_VERSION, ...encoderOptions(settings), widths: settings.widths, sharp: encoder.version, ...(settings.crop ? { crop: settings.crop } : {}) }));
    const key = `${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}-${settingsKey}`;
    used.add(key);
    const dir = join(cacheDir, key);
    let cached = readCached(dir, key);
    if (!cached) {
      let made1: Awaited<ReturnType<typeof encodeImage>>;
      try {
        // an animation within its own limits - one past them is refused for that, below - is held to what is left of the build's
        const motion = animationFacts(bytes);
        const pixels = motion && motion.frames > 1 ? motion.width * motion.height * motion.frames : 0;
        if (pixels > 0 && pixels <= MAX_ANIMATION_PIXELS && motion!.frames <= MAX_ANIMATION_FRAMES && !encoder.whole) {
          if (animated + pixels > budget) {
            throw new BorgoError(
              "BORGO_E4143",
              `${at} is ${pixels} pixels over its frames, and the animations of this build are ${animated} already - a build makes at most ${budget} (animationBudget of images.ts): ` +
                `build again and the ones made so far come from the cache, raise the number, or keep the file in public/ [BORGO_E4143]`,
            );
          }
          animated += pixels;
        }
        made1 = await encodeImage(encoder, path, bytes, at, settings);
      } catch (error) {
        // a .gif was no image of the build before 2.0: one it cannot make is said, and stops nothing
        const wasIgnored = /\.gif$/i.test(path);
        if (!lenient && !wasIgnored) throw error;
        const hint = lenient ? "no sizes were made of it: importing it fails. sharp reads more kinds: bun add -d sharp" : "no sizes were made of it: importing it fails";
        console.warn(`  ${c.yellow("!")} ${(error as Error).message} ${c.dim(`${g.dot} ${hint}`)}`);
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

const SAFE_FILE = /^[a-z0-9][a-z0-9-]*\.(avif|webp|jpg|png|gif)$/;
const SAFE_URL = /^\/assets\/[a-z0-9][a-z0-9-]*\.(avif|webp|jpg|png|gif)$/;
const SAFE_KEY = /^images\/[^\u0000-\u001f\u007f\\]+$/;

// the record as the build wrote it, or null: a url that is not one this build
// could have written is put in no document
export function readBuiltImages(value: unknown): BuiltImages | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const images: BuiltImages = {};
  for (const [key, image] of Object.entries(value as Record<string, unknown>)) {
    if (!SAFE_KEY.test(key) || key.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
    if (!isStaticImage(image) || !SAFE_URL.test(image.src)) return null;
    if (![...image.sources, ...(image.still ?? [])].every((s) => s.candidates.every(([url]) => SAFE_URL.test(url)))) return null;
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
      throw new Error(`${where} is imported, and the build makes sizes of .jpg, .jpeg, .png, .webp, .avif and .gif - an svg or an icon goes in public/ and is named by its url`);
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

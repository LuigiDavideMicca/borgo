// images.ts at the app root: the widths and the encoder settings the build
// makes the files of images/ with, for the whole folder and per subfolder.
import { resolveRemoteImages, type RemoteImagePattern, type RemoteImages, type ResolvedRemoteImages } from "./images-remote";
export type { RemoteImagePattern, RemoteImages };

export type ImageSettings = {
  // the ladder of widths in pixels, narrowest first
  widths?: readonly number[];
  avif?: { quality?: number; effort?: number };
  webp?: { quality?: number; effort?: number };
  jpeg?: { quality?: number };
  png?: { compressionLevel?: number };
  // every image cut to these proportions before its sizes are made, around focus
  // false in a folder: its images are left whole, whatever the top says
  crop?: ImageCrop | false;
};

// a crop of the build: the proportions as [width, height], and the point of
// the picture kept in it, from 0 to 1 across and down - the centre when left out
export type ImageCrop = {
  aspect: readonly [number, number];
  focus?: { readonly x: number; readonly y: number };
};

export type RuntimeImageFormat = "avif" | "webp";

// what /_image makes at request time, of a picture of public/, of images/ or
// of the Go side's store: the widths and formats it may be asked for, and the
// disk it keeps them on
export type RuntimeImages = {
  // the widths /_image may be asked for; the build's ladder when left out
  widths?: readonly number[];
  // offered in this order before the fallback (a JPEG, or a PNG where something is see-through)
  formats?: readonly RuntimeImageFormat[];
  // the encoders at request time: quality as the build's, effort lower, since a visitor waits
  avif?: { quality?: number; effort?: number };
  webp?: { quality?: number; effort?: number };
  jpeg?: { quality?: number };
  png?: { compressionLevel?: number };
  // the most pixels a picture may have to be decoded
  maxPixels?: number;
  // bytes of disk the made pictures are kept in, the least recently used dropped past it
  cacheSize?: number;
  // seconds a browser keeps a picture
  maxAge?: number;
  // the other sites pictures may be fetched from: a list of addresses or
  // patterns, or { patterns, maxBytes, timeout, revalidate }. Left out,
  // /_image fetches from nowhere
  remote?: readonly (string | RemoteImagePattern)[] | RemoteImages;
};

export type ImagesConfig = ImageSettings & {
  // a folder of images/, as "diagrams" or "team/portraits": its images take these over the rest
  folders?: Readonly<Record<string, ImageSettings>>;
  // /_image: pictures resized when they are asked for; off when left out
  runtime?: boolean | RuntimeImages;
  // the pixels, over all their frames, of the animations one build makes: past it the rest are left for the next
  animationBudget?: number;
};

// what the build writes to .borgo/images.json for the go front, and what
// <Image> reads of it: every value filled
export type ResolvedRuntimeImages = {
  widths: number[];
  formats: RuntimeImageFormat[];
  encoding: Record<"avif" | "webp" | "jpeg" | "png", { quality: number; effort: number }>;
  maxPixels: number;
  cacheSize: number;
  maxAge: number;
  // the other sites pictures may be fetched from; absent where images.ts lists none
  remote?: ResolvedRemoteImages;
};

export const RUNTIME_IMAGE_DEFAULTS = {
  formats: ["avif", "webp"] as RuntimeImageFormat[],
  // aom at speed 8, libwebp at method 4: a 1280-pixel picture in seconds, not tens of them
  avifEffort: 2,
  webpEffort: 4,
  maxPixels: 40_000_000,
  cacheSize: 512 * 1024 * 1024,
  maxAge: 3600,
};
const RUNTIME_KEYS = ["widths", "formats", "avif", "webp", "jpeg", "png", "maxPixels", "cacheSize", "maxAge", "remote"];
const RUNTIME_NUMBERS: Record<string, readonly [number, number]> = {
  maxPixels: [1_000_000, 100_000_000],
  cacheSize: [1024 * 1024, 1024 ** 4],
  maxAge: [0, 31_536_000],
};

export type ResolvedImageSettings = {
  widths: number[];
  avif: { quality: number; effort: number };
  webp: { quality: number; effort: number };
  jpeg: { quality: number };
  png: { compressionLevel: number };
  // absent where nothing is cut: the key an image is cached under is then the one 1.7 wrote
  crop?: { aspect: [number, number]; focus: { x: number; y: number } };
};

export const DEFAULT_IMAGE_SETTINGS: ResolvedImageSettings = {
  widths: [64, 128, 256, 384, 640, 828, 1080, 1280, 1920, 2560],
  avif: { quality: 50, effort: 4 },
  webp: { quality: 75, effort: 4 },
  jpeg: { quality: 75 },
  png: { compressionLevel: 9 },
};

// the most animationBudget may say: a thousand of the largest animation
export const MAX_ANIMATION_BUDGET = 100_000_000_000;

export const MIN_IMAGE_WIDTH = 16;
// a 4k screen at full width is 3840: past that a file is bytes no screen shows
export const MAX_IMAGE_WIDTH = 4096;
// each width is three files per image
export const MAX_IMAGE_WIDTHS = 16;

const RANGES: Record<string, Record<string, readonly [number, number]>> = {
  avif: { quality: [1, 100], effort: [0, 9] },
  webp: { quality: [1, 100], effort: [0, 6] },
  jpeg: { quality: [1, 100] },
  png: { compressionLevel: [0, 9] },
};
const SETTING_KEYS = ["widths", ...Object.keys(RANGES)];
// what the build takes besides: /_image cuts nothing, so its settings have no crop
const BUILD_KEYS = [...SETTING_KEYS, "crop"];
export const MAX_CROP_ASPECT = 100;

function checkCrop(crop: unknown, at: string): void {
  if (!isPlainObject(crop)) throw new Error(`${at} is an object: { aspect: [16, 9], focus: { x, y } }`);
  for (const key of Object.keys(crop)) {
    if (key !== "aspect" && key !== "focus") throw new Error(`${at} has "${key}", which is none of "aspect", "focus"`);
  }
  const { aspect, focus } = crop;
  const side = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 100_000;
  if (!Array.isArray(aspect) || aspect.length !== 2 || !side(aspect[0]) || !side(aspect[1])) {
    throw new Error(`${at}.aspect is the proportions as [width, height], two numbers above 0: [16, 9]`);
  }
  const ratio = (aspect[0] as number) / (aspect[1] as number);
  if (ratio > MAX_CROP_ASPECT || ratio < 1 / MAX_CROP_ASPECT) throw new Error(`${at}.aspect is ${aspect[0]} to ${aspect[1]} - at most ${MAX_CROP_ASPECT} to 1, either way`);
  if (focus !== undefined) {
    const part = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;
    if (!isPlainObject(focus) || Object.keys(focus).some((k) => k !== "x" && k !== "y") || !part(focus.x) || !part(focus.y)) {
      throw new Error(`${at}.focus is a point { x, y }, each from 0 to 1 across and down the picture`);
    }
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const list = (names: readonly string[]) => names.map((n) => `"${n}"`).join(", ");

function checkSettings(value: unknown, at: string, keys: readonly string[]): void {
  if (!isPlainObject(value)) throw new Error(`${at} is an object of settings`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${at} has "${key}", which is none of ${list(keys)}`);
  }
  if (value.widths !== undefined) checkWidths(value.widths, `${at}.widths`);
  if (value.crop !== undefined && value.crop !== false) checkCrop(value.crop, `${at}.crop`);
  for (const [format, ranges] of Object.entries(RANGES)) {
    const given = value[format];
    if (given === undefined) continue;
    const here = `${at}.${format}`;
    if (!isPlainObject(given)) throw new Error(`${here} is an object: { ${Object.keys(ranges).join(", ")} }`);
    for (const [name, n] of Object.entries(given)) {
      const range = ranges[name];
      if (!range) throw new Error(`${here} has "${name}", which is none of ${list(Object.keys(ranges))}`);
      if (typeof n !== "number" || !Number.isInteger(n) || n < range[0] || n > range[1]) {
        throw new Error(`${here}.${name} is ${JSON.stringify(n) ?? String(n)} - a whole number from ${range[0]} to ${range[1]}`);
      }
    }
  }
}

function checkWidths(widths: unknown, at: string): void {
  if (!Array.isArray(widths) || widths.length === 0 || widths.length > MAX_IMAGE_WIDTHS) {
    throw new Error(`${at} is a list of 1 to ${MAX_IMAGE_WIDTHS} widths in pixels`);
  }
  widths.forEach((w: unknown, i) => {
    if (typeof w !== "number" || !Number.isInteger(w) || w < MIN_IMAGE_WIDTH || w > MAX_IMAGE_WIDTH) {
      throw new Error(`${at}[${i}] is ${JSON.stringify(w) ?? String(w)} - a width is a whole number of pixels from ${MIN_IMAGE_WIDTH} to ${MAX_IMAGE_WIDTH}`);
    }
    if (i > 0 && w <= (widths[i - 1] as number)) throw new Error(`${at} goes from ${widths[i - 1]} to ${w} - list the widths narrowest first, each once`);
  });
}

// a folder of images/ as written: what it names is matched against the paths the build lists
export function folderRefusal(folder: string): string | null {
  if (folder === "") return "is empty - the settings of all of images/ go at the top of the object";
  if (/[\u0000-\u001f\u007f\\]/.test(folder)) return "has a backslash or a control character - write it with /";
  if (folder.startsWith("images/") || folder === "images") return "starts with images/ - name the folder from inside images/, as \"diagrams\"";
  const segments = folder.split("/");
  if (segments.some((s) => s === "")) return "has an empty segment - no leading, trailing or doubled /";
  if (segments.some((s) => s === "." || s === "..")) return "has a . or .. segment";
  if (segments.some((s) => s.startsWith("."))) return "names a hidden folder, whose images the build skips";
  return null;
}

function checkRuntime(value: unknown, at: string): void {
  if (value === true || value === false) return;
  if (!isPlainObject(value)) throw new Error(`${at} is true, or an object of settings: { widths, formats, cacheSize, maxAge }`);
  for (const key of Object.keys(value)) {
    if (!RUNTIME_KEYS.includes(key)) throw new Error(`${at} has "${key}", which is none of ${list(RUNTIME_KEYS)}`);
  }
  const { formats, widths, ...rest } = value;
  checkSettings({ ...(widths !== undefined ? { widths } : {}), avif: rest.avif, webp: rest.webp, jpeg: rest.jpeg, png: rest.png }, at, SETTING_KEYS);
  if (formats !== undefined) {
    if (!Array.isArray(formats) || formats.some((f) => f !== "avif" && f !== "webp") || new Set(formats).size !== formats.length) {
      throw new Error(`${at}.formats is a list of "avif" and "webp", each once, in the order they are offered - the fallback is always made`);
    }
  }
  for (const [name, [low, high]] of Object.entries(RUNTIME_NUMBERS)) {
    const n = (value as Record<string, unknown>)[name];
    if (n === undefined) continue;
    if (typeof n !== "number" || !Number.isInteger(n) || n < low || n > high) {
      throw new Error(`${at}.${name} is ${JSON.stringify(n) ?? String(n)} - a whole number from ${low} to ${high}`);
    }
  }
  if (value.remote !== undefined) remoteOf(value.remote, `${at}.remote`);
}

// runtime.remote, checked: a list that is not one stops the build by its code
function remoteOf(value: unknown, at: string): ResolvedRemoteImages | null {
  try {
    return resolveRemoteImages(value, at);
  } catch (e) {
    throw Object.assign(new Error(`${(e as Error).message} [BORGO_E4100]`), { code: "BORGO_E4100" });
  }
}

// the runtime settings with every value filled: the build's widths and
// qualities where runtime says nothing, and a lower effort
export function resolveRuntimeImages(config: ImagesConfig | null): ResolvedRuntimeImages | null {
  const runtime = config?.runtime;
  if (!runtime) return null;
  const r: RuntimeImages = runtime === true ? {} : runtime;
  const build = settingsFor(config, "images/x");
  return {
    widths: [...(r.widths ?? build.widths)],
    formats: [...(r.formats ?? RUNTIME_IMAGE_DEFAULTS.formats)],
    encoding: {
      avif: { quality: r.avif?.quality ?? build.avif.quality, effort: r.avif?.effort ?? RUNTIME_IMAGE_DEFAULTS.avifEffort },
      webp: { quality: r.webp?.quality ?? build.webp.quality, effort: r.webp?.effort ?? RUNTIME_IMAGE_DEFAULTS.webpEffort },
      jpeg: { quality: r.jpeg?.quality ?? build.jpeg.quality, effort: 0 },
      png: { quality: 100, effort: r.png?.compressionLevel ?? build.png.compressionLevel },
    },
    maxPixels: r.maxPixels ?? RUNTIME_IMAGE_DEFAULTS.maxPixels,
    cacheSize: r.cacheSize ?? RUNTIME_IMAGE_DEFAULTS.cacheSize,
    maxAge: r.maxAge ?? RUNTIME_IMAGE_DEFAULTS.maxAge,
    ...(r.remote !== undefined ? { remote: remoteOf(r.remote, "runtime.remote")! } : {}),
  };
}

export function checkImagesConfig(value: unknown, at = "images"): ImagesConfig {
  if (!isPlainObject(value)) throw new Error(`${at} is an object of settings`);
  checkSettings({ ...value, runtime: undefined, animationBudget: undefined }, at, [...SETTING_KEYS, "folders", "runtime", "crop", "animationBudget"]);
  const budget = (value as { animationBudget?: unknown }).animationBudget;
  if (budget !== undefined && (typeof budget !== "number" || !Number.isInteger(budget) || budget < 1 || budget > MAX_ANIMATION_BUDGET)) {
    throw new Error(`${at}.animationBudget is a whole number of pixels from 1 to ${MAX_ANIMATION_BUDGET}: the frames of every animation a build makes, width by height by frames, added up`);
  }
  if (isPlainObject(value) && value.runtime !== undefined) checkRuntime(value.runtime, `${at}.runtime`);
  const folders = (value as ImagesConfig).folders;
  if (folders !== undefined) {
    if (!isPlainObject(folders)) throw new Error(`${at}.folders is an object: { "diagrams": { ... } }`);
    const seen = new Map<string, string>();
    for (const [folder, settings] of Object.entries(folders)) {
      const here = `${at}.folders[${JSON.stringify(folder)}]`;
      const refusal = folderRefusal(folder);
      if (refusal) throw new Error(`${here} ${refusal}`);
      // windows and macos read the two as one folder, linux as two
      const twin = seen.get(folder.toLowerCase());
      if (twin) throw new Error(`${here} and ${JSON.stringify(twin)} differ only in case`);
      seen.set(folder.toLowerCase(), folder);
      checkSettings(settings, here, BUILD_KEYS);
    }
  }
  return value as ImagesConfig;
}

// Declares, in images.ts, how the build makes the files of images/:
//
//   export const images = defineImages({ widths: [320, 640, 1280, 1920], avif: { quality: 60 }, folders: { diagrams: { avif: { quality: 85 } } } });
export function defineImages(config: ImagesConfig): ImagesConfig {
  checkImagesConfig(config, "defineImages");
  return config;
}

// the settings an image is made with: the defaults, what images.ts says for
// the whole folder, and over both the deepest folder of folders it lies in
export function settingsFor(config: ImagesConfig | null, path: string): ResolvedImageSettings {
  const rel = path.replace(/^images\//, "");
  const folder = Object.keys(config?.folders ?? {})
    .filter((f) => rel.startsWith(`${f}/`))
    .sort((a, b) => b.length - a.length)[0];
  const layers = [config ?? {}, folder ? config!.folders![folder]! : {}];
  const out: ResolvedImageSettings = structuredClone(DEFAULT_IMAGE_SETTINGS);
  for (const layer of layers) {
    if (layer.widths) out.widths = [...layer.widths];
    for (const format of ["avif", "webp", "jpeg", "png"] as const) Object.assign(out[format], layer[format]);
    if (layer.crop === false) delete out.crop;
    else if (layer.crop) out.crop = { aspect: [layer.crop.aspect[0], layer.crop.aspect[1]], focus: { x: layer.crop.focus?.x ?? 0.5, y: layer.crop.focus?.y ?? 0.5 } };
  }
  return out;
}

// .borgo/images.json as the go front reads it. A dev build alone writes
// loopback: the leave to fetch pictures from this machine, for a cms on the
// developer's own, which the front honours only where its process is borgo
// dev's too. A production build writes no such line, so nothing a production
// process is told - BORGO_DEV in its environment - opens this machine to it
export function runtimeImagesFile(runtime: ResolvedRuntimeImages, dev: boolean): ResolvedRuntimeImages | (ResolvedRuntimeImages & { remote: { loopback: true } }) {
  if (!dev || !runtime.remote) return runtime;
  return { ...runtime, remote: { ...runtime.remote, loopback: true } };
}

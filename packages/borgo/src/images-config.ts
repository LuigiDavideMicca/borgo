// images.ts at the app root: the widths and the encoder settings the build
// makes the files of images/ with, for the whole folder and per subfolder.

export type ImageSettings = {
  // the ladder of widths in pixels, narrowest first
  widths?: readonly number[];
  avif?: { quality?: number; effort?: number };
  webp?: { quality?: number; effort?: number };
  jpeg?: { quality?: number };
  png?: { compressionLevel?: number };
};

export type ImagesConfig = ImageSettings & {
  // a folder of images/, as "diagrams" or "team/portraits": its images take these over the rest
  folders?: Readonly<Record<string, ImageSettings>>;
};

export type ResolvedImageSettings = {
  widths: number[];
  avif: { quality: number; effort: number };
  webp: { quality: number; effort: number };
  jpeg: { quality: number };
  png: { compressionLevel: number };
};

export const DEFAULT_IMAGE_SETTINGS: ResolvedImageSettings = {
  widths: [64, 128, 256, 384, 640, 828, 1080, 1280, 1920, 2560],
  avif: { quality: 50, effort: 4 },
  webp: { quality: 75, effort: 4 },
  jpeg: { quality: 75 },
  png: { compressionLevel: 9 },
};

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

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const list = (names: readonly string[]) => names.map((n) => `"${n}"`).join(", ");

function checkSettings(value: unknown, at: string, keys: readonly string[]): void {
  if (!isPlainObject(value)) throw new Error(`${at} is an object of settings`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${at} has "${key}", which is none of ${list(keys)}`);
  }
  if (value.widths !== undefined) checkWidths(value.widths, `${at}.widths`);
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

export function checkImagesConfig(value: unknown, at = "images"): ImagesConfig {
  checkSettings(value, at, [...SETTING_KEYS, "folders"]);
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
      checkSettings(settings, here, SETTING_KEYS);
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
  }
  return out;
}

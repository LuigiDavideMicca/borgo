// An image of the app's images/ folder, imported where it is shown: the build
// made its sizes in AVIF, WebP and the original's kind, and <Image> renders
// them as one <picture> the browser picks from.
import type { CSSProperties, ImgHTMLAttributes, ReactNode } from "react";
import type { ImageCandidate, ImageSource, StaticImage } from "./image-types";
import { csrfRuntime, imageRuntime, type ImageRuntime } from "./internal";
import { assetUrl } from "./asset-origin";
import { NO_REMOTE_SITE, remoteSourceRefusal, type ResolvedRemotePattern } from "./images-remote";
export type { ImageCandidate, ImageSource, StaticImage };

export type ImageProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  "src" | "srcSet" | "width" | "height" | "alt" | "sizes" | "loading" | "fetchPriority" | "placeholder"
> & {
  // an image imported from images/, or a picture named at run time and resized by /_image:
  // "/photos/a.jpg" of public/, "images/team/a.jpg" of images/, "store:avatars/0f3a" of the Go side's store
  src: StaticImage | string;
  alt: string;
  // the size it is shown at, in css pixels; one alone keeps the image's proportions
  width?: number;
  height?: number;
  // how wide it is shown, as <img sizes>: without it the image is fixed at width
  sizes?: string;
  // above the fold: preloaded, fetched first and never lazy
  priority?: boolean;
  loading?: "lazy" | "eager";
  placeholder?: "blur" | "empty";
  // other pictures for other screens, the first whose media matches shown in place of src
  art?: readonly ImageArt[];
  // the point of the picture the box keeps when their proportions differ: object-fit: cover around it
  focus?: ImageFocus;
};

// one picture of art: shown where media matches, in its own box
export type ImageArt = {
  // a media condition in parentheses: "(max-width: 40rem)", "(orientation: portrait) and (max-width: 60rem)"
  media: string;
  src: StaticImage | string;
  width?: number;
  height?: number;
  // how wide it is shown where it is; the <Image>'s own sizes when left out
  sizes?: string;
};

export type ImageFocus =
  | "center"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "top left"
  | "top right"
  | "bottom left"
  | "bottom right"
  | { readonly x: number; readonly y: number };

const TYPES: readonly string[] = ["image/avif", "image/webp", "image/jpeg", "image/png", "image/gif"];

export function isStaticImage(value: unknown): value is StaticImage {
  if (!value || typeof value !== "object") return false;
  const v = value as { src?: unknown; width?: unknown; height?: unknown; sources?: unknown; blurDataURL?: unknown; still?: unknown };
  // a side of the largest image the build accepts is under a million pixels
  const dimension = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 1_000_000;
  const list = (a: unknown): a is unknown[] => Array.isArray(a) && a.length > 0;
  if (typeof v.src !== "string" || !dimension(v.width) || !dimension(v.height)) return false;
  if (v.blurDataURL !== undefined && typeof v.blurDataURL !== "string") return false;
  if (!list(v.sources)) return false;
  const sources = (all: unknown[]) =>
    all.every((source) => {
      const s = source as { type?: unknown; candidates?: unknown } | null;
      if (!s || typeof s.type !== "string" || !TYPES.includes(s.type) || !list(s.candidates)) return false;
      return s.candidates.every((c) => Array.isArray(c) && c.length === 2 && typeof c[0] === "string" && dimension(c[1]));
    });
  // the first frame of an image that moves: sources as the others are
  if (v.still !== undefined && (!list(v.still) || !sources(v.still))) return false;
  return sources(v.sources);
}

// a visitor who asked their system for less motion is shown the first frame
export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const MOTION = "(prefers-reduced-motion: no-preference)";
const both = (a: string | undefined, b: string) => (a ? `${a} and ${b}` : b);

// the size it is laid out at: what the author gave, the rest from the image's proportions
export function displaySize(image: StaticImage, width?: number, height?: number): { width: number; height: number } {
  const given = (n: number | undefined, name: string) => {
    if (n === undefined) return;
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) throw new Error(`<Image ${name}> is a number of css pixels above 0`);
  };
  given(width, "width");
  given(height, "height");
  if (width !== undefined && height !== undefined) return { width, height };
  if (width !== undefined) return { width, height: Math.max(1, Math.round((width * image.height) / image.width)) };
  if (height !== undefined) return { width: Math.max(1, Math.round((height * image.width) / image.height)), height };
  return { width: image.width, height: image.height };
}

// with sizes, every file and its width; without, the file for 1x and 2x of a fixed width
export function srcsetFor(candidates: readonly ImageCandidate[], width: number, responsive: boolean): string {
  if (responsive) return candidates.map(([url, w]) => `${url} ${w}w`).join(", ");
  const pick = (density: number) => (candidates.find(([, w]) => w >= width * density) ?? candidates[candidates.length - 1]!)[0];
  const one = pick(1);
  const two = pick(2);
  return two === one ? `${one} 1x` : `${one} 1x, ${two} 2x`;
}

// the <img src> for a browser that reads no srcset
export function fallbackSrc(candidates: readonly ImageCandidate[], width: number, responsive: boolean): string {
  const at = responsive ? Math.min(1080, candidates[candidates.length - 1]![1]) : width;
  return (candidates.find(([, w]) => w >= at) ?? candidates[candidates.length - 1]!)[0];
}

// the blurred placeholder's box: the image's proportions, 16 across its longer side
export function blurBox(width: number, height: number): { width: number; height: number } {
  return width >= height
    ? { width: 16, height: Math.max(1, Math.round((16 * height) / width)) }
    : { width: Math.max(1, Math.round((16 * width) / height)), height: 16 };
}

const BLUR_URL = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;

// an svg that blurs the few pixels across the whole box, its edges kept opaque
export function blurBackground(image: StaticImage): string | null {
  if (!image.blurDataURL || !BLUR_URL.test(image.blurDataURL)) return null;
  const box = blurBox(image.width, image.height);
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${box.width} ${box.height}'>` +
    `<filter id='b' color-interpolation-filters='sRGB'><feGaussianBlur stdDeviation='1'/>` +
    `<feComponentTransfer><feFuncA type='discrete' tableValues='1 1'/></feComponentTransfer></filter>` +
    `<image width='100%' height='100%' preserveAspectRatio='none' filter='url(#b)' href='${image.blurDataURL}'/></svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

const FOCUS_NAMES: Record<string, string> = {
  center: "50% 50%",
  top: "50% 0%",
  bottom: "50% 100%",
  left: "0% 50%",
  right: "100% 50%",
  "top left": "0% 0%",
  "top right": "100% 0%",
  "bottom left": "0% 100%",
  "bottom right": "100% 100%",
};

// a focus as css object-position: a name, or a point from 0 to 1 across and down the picture
export function focusPosition(focus: ImageFocus): string {
  if (typeof focus === "string" && Object.hasOwn(FOCUS_NAMES, focus)) return FOCUS_NAMES[focus]!;
  const point = focus as { x?: unknown; y?: unknown } | null;
  const part = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  if (point && typeof point === "object" && part(point.x) && part(point.y)) {
    const percent = (n: number) => `${Math.round(n * 10000) / 100}%`;
    return `${percent(point.x)} ${percent(point.y)}`;
  }
  throw new Error(globalThis.__BORGO_BROWSER__ === true ? "<Image focus> is not one" : `<Image focus> is one of ${Object.keys(FOCUS_NAMES).map((n) => `"${n}"`).join(", ")}, or a point { x, y } from 0 to 1 across and down the picture`);
}

const focusStyle = (focus: ImageFocus | undefined): CSSProperties => (globalThis.__BORGO_IMAGE_ART__ === false || focus === undefined ? {} : { objectFit: "cover", objectPosition: focusPosition(focus) });

export const MAX_IMAGE_ART = 8;
const ART_KEYS = ["media", "src", "width", "height", "sizes"];

// whether the whole of media is one group in parentheses
function oneGroup(media: string): boolean {
  let depth = 0;
  for (let i = 0; i < media.length; i++) {
    if (media[i] === "(") depth++;
    else if (media[i] === ")" && --depth === 0) return i === media.length - 1;
  }
  return false;
}
const grouped = (media: string) => (oneGroup(media) ? media : `(${media})`);

// what the browser of a production build says of a prop it refuses: the prop and no more. The server, which renders the
// same page, and borgo dev say the whole of it (build.ts, buildDefine)
const NOT_ONE = "is not one";
const NO_SIZE = "needs width and height";

// a media of art: a condition in parentheses, which a preload can negate for
// the screens the entry does not win, and nothing a query list or a rule is made of
export function artMediaRefusal(media: unknown): string | null {
  if (typeof media !== "string" || media.trim() === "") return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : 'is a media condition: "(max-width: 40rem)"';
  if (media !== media.trim() || media.length > 200) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "is a media condition of at most 200 characters, with no space around it";
  if (/[\u0000-\u001f\u007f"'`;{}\\]/.test(media) || /[<>]/.test(media.replace(/[<>]=?(?=\s*[\w.-])/g, ""))) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "is a media condition, with no quote, brace, semicolon or control character";
  if (media.includes(",")) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "is one condition - a list with commas cannot be told apart for the preload: join two with `or`, or write two entries";
  if (!media.startsWith("(")) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : 'is a condition in parentheses, "(max-width: 40rem)" - not a media type, and not a `not` outside them';
  let depth = 0;
  for (const ch of media) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) break;
  }
  if (depth !== 0) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "has parentheses that do not close";
  return null;
}

type PictureSource = { type: string; candidates: ImageCandidate[] };
// still: the first frame of a picture that moves, for reduced motion
type Picture = { sources: PictureSource[]; size: { width: number; height: number }; still?: PictureSource[] };
type Runtime = NonNullable<ReturnType<typeof csrfRuntime>>;

const served = (sources: readonly ImageSource[]): PictureSource[] =>
  sources.map((s) => ({ type: s.type, candidates: s.candidates.map(([url, w]): ImageCandidate => [assetUrl(url), w]) }));

// the build wrote /assets: under BORGO_ASSET_ORIGIN the files are the cdn's
const staticPicture = (image: StaticImage, width?: number, height?: number): Picture => ({
  sources: served(image.sources),
  size: displaySize(image, width, height),
  ...(image.still ? { still: served(image.still) } : {}),
});

// sizes as it is written, or undefined where it says nothing: the picture is then fixed at its width
const fluid = (sizes: unknown): string | undefined => (typeof sizes === "string" && sizes.trim() !== "" ? sizes : undefined);
const given = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

// one <source>. boxed: beside art the box is the source's, since the <img>'s is one of several
const sourceTag = (h: Runtime["react"]["createElement"], key: string, { type, candidates }: PictureSource, { width, height }: Picture["size"], sizes: string | undefined, boxed: boolean, media?: string): ReactNode =>
  h("source", {
    key,
    ...(media ? { media } : {}),
    ...(type ? { type } : {}),
    srcSet: srcsetFor(candidates, width, !!sizes),
    ...(sizes ? { sizes } : {}),
    ...(boxed ? { width, height } : {}),
  });

// the first format of a picture, where media holds. One that moves is two
// pictures: each is preloaded for the visitor it is shown to
function preloadPicture(runtime: Runtime, { sources, still, size }: Picture, sizes: string | undefined, where: string | undefined) {
  const offered = still ? [{ first: still[0]!, media: both(where, REDUCED_MOTION) }, { first: sources[0]!, media: both(where, MOTION) }] : [{ first: sources[0]!, media: where }];
  for (const { first, media } of offered) {
    runtime.react.preload?.(fallbackSrc(first.candidates, size.width, !!sizes), {
      as: "image",
      ...(first.type ? { type: first.type } : {}),
      imageSrcSet: srcsetFor(first.candidates, size.width, !!sizes),
      ...(sizes ? { imageSizes: sizes } : {}),
      fetchPriority: "high",
      ...(media ? { media } : {}),
    });
  }
}

// the files and the box of one entry of art: an imported image, or a picture named at run time
function artPicture(entry: ImageArt, at: string): Picture {
  const { src, width, height } = entry;
  if (isStaticImage(src)) return staticPicture(src, width, height);
  if (typeof src !== "string") throw new Error(globalThis.__BORGO_BROWSER__ === true ? `${at}.src ${NOT_ONE}` : `${at}.src is an image imported from images/, or a string naming a picture resized at run time`);
  const sources = runtimeSources(src, `${at}.src`);
  if (!given(width) || !given(height)) throw new Error(globalThis.__BORGO_BROWSER__ === true ? `${at} ${NO_SIZE}` : `${at} needs width and height: a picture named at run time has no size the build knows`);
  return { sources, size: { width, height } };
}

type ArtRendered = {
  // the <source>s of every entry, in order, ahead of the default's
  elements: ReactNode[];
  // where no entry matches: the media the default's preload is held to
  rest: string | undefined;
};

// art as <source media>: every format of every entry, each with the box it is
// shown in. With priority each entry is preloaded where it is the one shown -
// its media and not those before it - so a screen fetches one picture first
function renderArt(runtime: Runtime, art: readonly ImageArt[] | undefined, sizes: string | undefined, priority: boolean): ArtRendered {
  const elements: ReactNode[] = [];
  if (art === undefined) return { elements, rest: undefined };
  if (!Array.isArray(art)) throw new Error(globalThis.__BORGO_BROWSER__ === true ? "<Image art> is not a list" : "<Image art> is a list of { media, src }: other pictures for other screens");
  if (art.length > MAX_IMAGE_ART) throw new Error(`<Image art> has ${art.length} entries - at most ${MAX_IMAGE_ART}`);
  const before: string[] = [];
  art.forEach((entry: ImageArt, i) => {
    const at = `<Image art[${i}]>`;
    if (!entry || typeof entry !== "object") throw new Error(globalThis.__BORGO_BROWSER__ === true ? `${at} ${NOT_ONE}` : `${at} is { media, src }`);
    for (const key of Object.keys(entry)) {
      if (!ART_KEYS.includes(key)) throw new Error(globalThis.__BORGO_BROWSER__ === true ? `${at} has "${key}"` : `${at} has "${key}", which is none of ${ART_KEYS.map((k) => `"${k}"`).join(", ")}`);
    }
    const refusal = artMediaRefusal(entry.media);
    if (refusal) throw new Error(`${at}.media ${refusal}`);
    const picture = artPicture(entry, at);
    const wide = fluid(entry.sizes ?? sizes);
    const tag = (source: PictureSource, key: string, media: string) => elements.push(sourceTag(runtime.react.createElement, `${i}:${key}${source.type}`, source, picture.size, wide, true, media));
    for (const source of picture.still ?? []) tag(source, "still:", both(grouped(entry.media), REDUCED_MOTION));
    for (const source of picture.sources) tag(source, "", entry.media);
    if (priority) preloadPicture(runtime, picture, wide, before.length === 0 && !picture.still ? entry.media : [...before, grouped(entry.media)].join(" and "));
    before.push(`(not ${grouped(entry.media)})`);
  });
  return { elements, rest: before.join(" and ") || undefined };
}

// a picture as it is shown, whichever way it was named: its art, the first
// frame for who asked for less motion, its formats, and the <img> under them
function render(runtime: Runtime, picture: Picture, props: ImageProps, look: CSSProperties) {
  const { src: _src, alt, width: _width, height: _height, sizes: _sizes, priority = false, loading, placeholder: _placeholder, style, art, focus, ...rest } = props;
  const { sources, still, size } = picture;
  const sizes = fluid(_sizes);
  const h = runtime.react.createElement;
  // written nowhere, as far as the build read: left out in silence it would be another picture than the server's
  if (globalThis.__BORGO_IMAGE_ART__ === false && (art || focus)) throw new Error("<Image art> and <Image focus> must be written on the tag");
  const directed = globalThis.__BORGO_IMAGE_ART__ !== false ? renderArt(runtime, art, sizes, priority) : null;
  if (priority) preloadPicture(runtime, picture, sizes, directed?.rest);
  const boxed = !!directed?.elements.length;
  const fallback = sources[sources.length - 1]!.candidates;
  return h(
    "picture",
    null,
    ...(directed?.elements ?? []),
    // every format of the first frame, its fallback too: the <img> below carries the one that moves
    ...(still ?? []).map((source) => sourceTag(h, `still:${source.type}`, source, size, sizes, boxed, REDUCED_MOTION)),
    ...sources.slice(0, -1).map((source) => sourceTag(h, source.type, source, size, sizes, boxed)),
    // loading, sizes and srcset ahead of src: a browser that starts the fetch at src would not wait for them
    h("img", {
      ...rest,
      alt,
      loading: priority ? "eager" : (loading ?? "lazy"),
      decoding: rest.decoding ?? (priority ? undefined : "async"),
      ...(priority ? { fetchPriority: "high" } : {}),
      width: size.width,
      height: size.height,
      ...(sizes ? { sizes } : {}),
      srcSet: srcsetFor(fallback, size.width, !!sizes),
      src: fallbackSrc(fallback, size.width, !!sizes),
      // each file's height is rounded to whole pixels, so its own ratio is a fraction of a pixel off: the box keeps the one it reserved
      style: { aspectRatio: `${size.width} / ${size.height}`, ...look, ...style },
    }),
  );
}

// One image of images/, as a <picture>: AVIF and WebP for the browsers that
// take them, the original's kind for the rest, at the widths the build made.
// width and height are always written, so the box is reserved before a byte
// arrives. Lazy and decoded off the main thread unless priority.
//
//   import hero from "@/images/hero.jpg";
//   <Image src={hero} alt="The harbour at dawn" sizes="(min-width: 60rem) 50vw, 100vw" priority />
export function Image(props: ImageProps) {
  const runtime = csrfRuntime();
  if (!runtime) throw new Error(globalThis.__BORGO_BROWSER__ === true ? "<Image>: no react" : "<Image> needs the react the app registers - run borgo build or borgo dev again");
  const { src, alt, width, height, placeholder, focus } = props;
  const named = typeof src === "string" ? `<Image src="${src.slice(0, 80)}">` : "";
  // a picture named at run time, or one the build made
  const sources = typeof src === "string" ? runtimeSources(src, named) : null;
  if (!sources && !isStaticImage(src)) {
    throw new Error(
      globalThis.__BORGO_BROWSER__ === true
        ? `<Image src> ${NOT_ONE}`
        : '<Image src> is an image imported from images/: import hero from "@/images/hero.jpg" - ' +
          "an image from public/ or another site is an <img> with its own width and height",
    );
  }
  if (typeof alt !== "string") throw new Error(globalThis.__BORGO_BROWSER__ === true ? "<Image alt> is required" : '<Image alt> is required: the text that stands for the image, or "" for one that is decoration');
  if (sources) {
    if (!given(width) || !given(height)) {
      throw new Error(
        globalThis.__BORGO_BROWSER__ === true
          ? `${named} ${NO_SIZE}`
          : `${named} needs width and height: a picture named at run time has no size the build knows, ` +
            "and the box is reserved from them - the proportions are kept, the picture is never stretched",
      );
    }
    if (placeholder === "blur") throw new Error(globalThis.__BORGO_BROWSER__ === true ? `<Image placeholder> ${NOT_ONE}` : '<Image placeholder="blur"> is for an image of images/: a picture named at run time has no blurred pixels the build made');
    return render(runtime, { sources, size: { width, height } }, props, { objectFit: "cover", ...focusStyle(focus) });
  }
  const picture = staticPicture(src as StaticImage, width, height);
  const blur = placeholder === "blur" ? blurBackground(src as StaticImage) : null;
  return render(runtime, picture, props, {
    ...focusStyle(focus),
    ...(blur ? { backgroundImage: blur, backgroundSize: "cover", backgroundPosition: "50% 50%", backgroundRepeat: "no-repeat", color: "transparent" } : {}),
  });
}

// a src naming a picture known only at run time: of public/, of images/, a key
// of the store, or the address of a picture of another site that
// runtime.remote of images.ts lists
export function runtimeSourceRefusal(src: string, remote: readonly ResolvedRemotePattern[] | undefined = imageRuntime()?.remote): string | null {
  // (an app that lists no other site ships nothing that reads an address of one: the build answers, build.ts)
  if (/^https?:\/\//i.test(src)) return globalThis.__BORGO_IMAGE_REMOTE__ === false ? NO_REMOTE_SITE : remoteSourceRefusal(src, remote);
  if (src.startsWith("store:")) {
    const key = src.slice("store:".length);
    const segment = /^(?!\.)[A-Za-z0-9._-]{1,255}(?<!\.)$/;
    // storage.ValidKey, rule for rule: a key taken here and refused there is
    // a picture in the page that answers 400
    const device = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
    const segments = key.split("/");
    return key.length > 0 &&
      key.length <= 1024 &&
      segments.length <= 16 &&
      segments.every((s) => segment.test(s) && !device.test(s.toLowerCase().split(".")[0]!))
      ? null
      : globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "is not a key a store reads: at most 16 segments of letters, digits, '.', '_' and '-' separated by /, none beginning or ending with a dot, none a name Windows keeps for a device";
  }
  const rel = src.startsWith("/") ? src.slice(1) : src.startsWith("images/") ? src.slice("images/".length) : null;
  if (rel === null) {
    return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : 'is a path of public/ ("/photos/a.jpg"), of images/ ("images/team/a.jpg"), a key of the store ("store:avatars/0f3a") or an https address runtime.remote of images.ts lists';
  }
  if (/[\\\u0000-\u001f\u007f:*?"<>|%]/.test(rel) || rel.split("/").some((s) => s === "" || s.startsWith(".") || s.endsWith(".") || s.endsWith(" "))) {
    return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "is not a path of the app's own: no empty, hidden or climbing segment";
  }
  if (!/\.(jpe?g|png|gif|webp|avif)$/i.test(rel)) return globalThis.__BORGO_BROWSER__ === true ? NOT_ONE : "names no picture: a .jpg, .jpeg, .png, .gif, .webp or .avif";
  return null;
}

// the address /_image answers one size of src at, in one format ("" for the fallback)
export function runtimeImageUrl(src: string, width: number, format: string): string {
  return `/_image?src=${encodeURIComponent(src)}&w=${width}${format ? `&f=${format}` : ""}`;
}

// the widths of the list as candidates, every one of them: /_image draws no
// picture wider than it is, so a width past the picture's is its own width again
function runtimeCandidates(settings: ImageRuntime, src: string, format: string): ImageCandidate[] {
  return settings.widths.map((w): ImageCandidate => [runtimeImageUrl(src, w, format), w]);
}

const RUNTIME_TYPES = { avif: "image/avif", webp: "image/webp" } as const;

// the formats of a picture named at run time, the fallback last; `named` is who asks for it, in what is refused
function runtimeSources(src: string, named: string): PictureSource[] {
  const settings = imageRuntime();
  if (!settings) {
    throw new Error(
      globalThis.__BORGO_BROWSER__ === true
        ? `${named}: no runtime images`
        : `${named} names a picture resized at run time, and images.ts turns no runtime images on: ` +
          "add runtime: {} to defineImages, or import the image from images/",
    );
  }
  const refusal = runtimeSourceRefusal(src);
  if (refusal) throw new Error(`${named} ${refusal}`);
  return [...settings.formats, "" as const].map((f) => ({ type: f && RUNTIME_TYPES[f], candidates: runtimeCandidates(settings, src, f) }));
}

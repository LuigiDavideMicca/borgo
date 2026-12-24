// An image of the app's images/ folder, imported where it is shown: the build
// made its sizes in AVIF, WebP and the original's kind, and <Image> renders
// them as one <picture> the browser picks from.
import type { CSSProperties, ImgHTMLAttributes, ReactNode } from "react";
import type { ImageCandidate, ImageSource, StaticImage } from "./image-types";
import { csrfRuntime, imageRuntime, type ImageRuntime } from "./internal";
import { assetUrl } from "./asset-origin";
import { remoteSourceRefusal, type ResolvedRemotePattern } from "./images-remote";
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
  throw new Error(`<Image focus> is one of ${Object.keys(FOCUS_NAMES).map((n) => `"${n}"`).join(", ")}, or a point { x, y } from 0 to 1 across and down the picture`);
}

const focusStyle = (focus: ImageFocus | undefined): CSSProperties => (focus === undefined ? {} : { objectFit: "cover", objectPosition: focusPosition(focus) });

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

// a media of art: a condition in parentheses, which a preload can negate for
// the screens the entry does not win, and nothing a query list or a rule is made of
export function artMediaRefusal(media: unknown): string | null {
  if (typeof media !== "string" || media.trim() === "") return 'is a media condition: "(max-width: 40rem)"';
  if (media !== media.trim() || media.length > 200) return "is a media condition of at most 200 characters, with no space around it";
  if (/[\u0000-\u001f\u007f"'`;{}\\]/.test(media) || /[<>]/.test(media.replace(/[<>]=?(?=\s*[\w.-])/g, ""))) return "is a media condition, with no quote, brace, semicolon or control character";
  if (media.includes(",")) return "is one condition - a list with commas cannot be told apart for the preload: join two with `or`, or write two entries";
  if (!media.startsWith("(")) return 'is a condition in parentheses, "(max-width: 40rem)" - not a media type, and not a `not` outside them';
  let depth = 0;
  for (const ch of media) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) break;
  }
  if (depth !== 0) return "has parentheses that do not close";
  return null;
}

type PictureSource = { type: string; candidates: ImageCandidate[] };
// still: the first frame of a picture that moves, for reduced motion
type Picture = { sources: PictureSource[]; size: { width: number; height: number }; still?: PictureSource[] };

const served = (sources: readonly ImageSource[]): PictureSource[] =>
  sources.map((s) => ({ type: s.type, candidates: s.candidates.map(([url, w]): ImageCandidate => [assetUrl(url), w]) }));

// the files and the box of one entry of art: an imported image, or a picture named at run time
function artPicture(entry: ImageArt, at: string): Picture {
  if (isStaticImage(entry.src)) {
    return {
      sources: served(entry.src.sources),
      size: displaySize(entry.src, entry.width, entry.height),
      ...(entry.src.still ? { still: served(entry.src.still) } : {}),
    };
  }
  if (typeof entry.src !== "string") throw new Error(`${at}.src is an image imported from images/, or a string naming a picture resized at run time`);
  const settings = imageRuntime();
  const src = entry.src;
  if (!settings) throw new Error(`${at}.src names a picture resized at run time, and images.ts turns no runtime images on: add runtime: {} to defineImages`);
  const refusal = runtimeSourceRefusal(src);
  if (refusal) throw new Error(`${at}.src ${refusal}`);
  const given = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!given(entry.width) || !given(entry.height)) throw new Error(`${at} needs width and height: a picture named at run time has no size the build knows`);
  return {
    sources: [...settings.formats.map((f) => ({ type: RUNTIME_TYPES[f] as string, candidates: runtimeCandidates(settings, src, f) })), { type: "", candidates: runtimeCandidates(settings, src, "") }],
    size: { width: entry.width, height: entry.height },
  };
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
function renderArt(runtime: NonNullable<ReturnType<typeof csrfRuntime>>, art: readonly ImageArt[] | undefined, sizes: string | undefined, priority: boolean): ArtRendered {
  if (art === undefined) return { elements: [], rest: undefined };
  if (!Array.isArray(art)) throw new Error("<Image art> is a list of { media, src }: other pictures for other screens");
  if (art.length > MAX_IMAGE_ART) throw new Error(`<Image art> has ${art.length} entries - at most ${MAX_IMAGE_ART}`);
  const h = runtime.react.createElement;
  const elements: ReactNode[] = [];
  const before: string[] = [];
  art.forEach((entry: ImageArt, i) => {
    const at = `<Image art[${i}]>`;
    if (!entry || typeof entry !== "object") throw new Error(`${at} is { media, src }`);
    for (const key of Object.keys(entry)) {
      if (!ART_KEYS.includes(key)) throw new Error(`${at} has "${key}", which is none of ${ART_KEYS.map((k) => `"${k}"`).join(", ")}`);
    }
    const refusal = artMediaRefusal(entry.media);
    if (refusal) throw new Error(`${at}.media ${refusal}`);
    const picture = artPicture(entry, at);
    const entrySizes = entry.sizes ?? sizes;
    const responsive = typeof entrySizes === "string" && entrySizes.trim() !== "";
    const offered = [
      ...(picture.still ?? []).map((source) => ({ source, media: `${grouped(entry.media)} and ${REDUCED_MOTION}`, key: `${i}:still:${source.type}` })),
      ...picture.sources.map((source) => ({ source, media: entry.media, key: `${i}:${source.type}` })),
    ];
    for (const { source, media, key } of offered) {
      elements.push(
        h("source", {
          key,
          media,
          ...(source.type ? { type: source.type } : {}),
          srcSet: srcsetFor(source.candidates, picture.size.width, responsive),
          ...(responsive ? { sizes: entrySizes } : {}),
          width: picture.size.width,
          height: picture.size.height,
        }),
      );
    }
    if (priority) {
      const where = before.length === 0 && !picture.still ? entry.media : [...before, grouped(entry.media)].join(" and ");
      const preloaded = picture.still ? [{ first: picture.still[0]!, media: `${where} and ${REDUCED_MOTION}` }, { first: picture.sources[0]!, media: `${where} and ${MOTION}` }] : [{ first: picture.sources[0]!, media: where }];
      for (const { first, media } of preloaded) {
        runtime.react.preload?.(fallbackSrc(first.candidates, picture.size.width, responsive), {
          as: "image",
          ...(first.type ? { type: first.type } : {}),
          imageSrcSet: srcsetFor(first.candidates, picture.size.width, responsive),
          ...(responsive ? { imageSizes: entrySizes } : {}),
          fetchPriority: "high",
          media,
        });
      }
    }
    before.push(`(not ${grouped(entry.media)})`);
  });
  return { elements, rest: before.length > 0 ? before.join(" and ") : undefined };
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
  if (!runtime) throw new Error("<Image> needs the react the app registers - run borgo build or borgo dev again");
  const { src, alt, width, height, sizes, priority = false, loading, placeholder = "empty", style, art, focus, ...rest } = props;
  if (typeof src === "string") {
    return runtimeImage(runtime, props, src);
  }
  if (!isStaticImage(src)) {
    throw new Error(
      '<Image src> is an image imported from images/: import hero from "@/images/hero.jpg" - ' +
        "an image from public/ or another site is an <img> with its own width and height",
    );
  }
  if (typeof alt !== "string") throw new Error('<Image alt> is required: the text that stands for the image, or "" for one that is decoration');
  const size = displaySize(src, width, height);
  // the build wrote /assets: under BORGO_ASSET_ORIGIN the files are the cdn's
  const sources = served(src.sources);
  const still = src.still ? served(src.still) : [];
  const responsive = typeof sizes === "string" && sizes.trim() !== "";
  const h = runtime.react.createElement;
  const fallback = sources[sources.length - 1]!;
  const blur = placeholder === "blur" ? blurBackground(src) : null;
  // each file's height is rounded to whole pixels, so its own ratio is a fraction of a pixel off: the box keeps the one it reserved
  const ratio: CSSProperties = { aspectRatio: `${size.width} / ${size.height}`, ...focusStyle(focus) };
  const imgStyle: CSSProperties = blur
    ? { ...ratio, backgroundImage: blur, backgroundSize: "cover", backgroundPosition: "50% 50%", backgroundRepeat: "no-repeat", color: "transparent", ...style }
    : { ...ratio, ...style };

  const directed = renderArt(runtime, art, sizes, priority);
  if (priority) {
    // an image that moves is two pictures: each is preloaded for the visitor it is shown to
    const preloaded = still.length > 0 ? [{ first: still[0]!, media: both(directed.rest, REDUCED_MOTION) }, { first: sources[0]!, media: both(directed.rest, MOTION) }] : [{ first: sources[0]!, media: directed.rest }];
    for (const { first, media } of preloaded) {
      runtime.react.preload?.(fallbackSrc(first.candidates, size.width, responsive), {
        as: "image",
        type: first.type,
        imageSrcSet: srcsetFor(first.candidates, size.width, responsive),
        ...(responsive ? { imageSizes: sizes } : {}),
        fetchPriority: "high",
        ...(media ? { media } : {}),
      });
    }
  }

  return h(
    "picture",
    null,
    ...directed.elements,
    // every format of the first frame, its fallback too: the <img> below carries the one that moves
    ...still.map((source) =>
      h("source", {
        key: `still:${source.type}`,
        media: REDUCED_MOTION,
        type: source.type,
        srcSet: srcsetFor(source.candidates, size.width, responsive),
        ...(responsive ? { sizes } : {}),
        ...(directed.elements.length > 0 ? { width: size.width, height: size.height } : {}),
      }),
    ),
    ...sources.slice(0, -1).map((source) =>
      h("source", {
        key: source.type,
        type: source.type,
        srcSet: srcsetFor(source.candidates, size.width, responsive),
        ...(responsive ? { sizes } : {}),
        // beside art the box is the source's: the <img>'s is one of several
        ...(directed.elements.length > 0 ? { width: size.width, height: size.height } : {}),
      }),
    ),
    // loading, sizes and srcset ahead of src: a browser that starts the fetch at src would not wait for them
    h("img", {
      ...rest,
      alt,
      loading: priority ? "eager" : (loading ?? "lazy"),
      decoding: rest.decoding ?? (priority ? undefined : "async"),
      ...(priority ? { fetchPriority: "high" } : {}),
      width: size.width,
      height: size.height,
      ...(responsive ? { sizes } : {}),
      srcSet: srcsetFor(fallback.candidates, size.width, responsive),
      src: fallbackSrc(fallback.candidates, size.width, responsive),
      style: imgStyle,
    }),
  );
}

// a src naming a picture known only at run time: of public/, of images/, a key
// of the store, or the address of a picture of another site that
// runtime.remote of images.ts lists
export function runtimeSourceRefusal(src: string, remote: readonly ResolvedRemotePattern[] | undefined = imageRuntime()?.remote): string | null {
  if (/^https?:\/\//i.test(src)) return remoteSourceRefusal(src, remote);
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
      : "is not a key a store reads: at most 16 segments of letters, digits, '.', '_' and '-' separated by /, none beginning or ending with a dot, none a name Windows keeps for a device";
  }
  const rel = src.startsWith("/") ? src.slice(1) : src.startsWith("images/") ? src.slice("images/".length) : null;
  if (rel === null) {
    return 'is a path of public/ ("/photos/a.jpg"), of images/ ("images/team/a.jpg"), a key of the store ("store:avatars/0f3a") or an https address runtime.remote of images.ts lists';
  }
  if (/[\\\u0000-\u001f\u007f:*?"<>|%]/.test(rel) || rel.split("/").some((s) => s === "" || s.startsWith(".") || s.endsWith(".") || s.endsWith(" "))) {
    return "is not a path of the app's own: no empty, hidden or climbing segment";
  }
  if (!/\.(jpe?g|png|gif|webp|avif)$/i.test(rel)) return "names no picture: a .jpg, .jpeg, .png, .gif, .webp or .avif";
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

function runtimeImage(runtime: NonNullable<ReturnType<typeof csrfRuntime>>, props: ImageProps, src: string) {
  const { alt, width, height, sizes, priority = false, loading, placeholder, style, src: _src, art, focus, ...rest } = props;
  const settings = imageRuntime();
  if (!settings) {
    throw new Error(
      `<Image src="${src.slice(0, 80)}"> names a picture resized at run time, and images.ts turns no runtime images on: ` +
        "add runtime: {} to defineImages, or import the image from images/",
    );
  }
  const refusal = runtimeSourceRefusal(src);
  if (refusal) throw new Error(`<Image src="${src.slice(0, 80)}"> ${refusal}`);
  if (typeof alt !== "string") throw new Error('<Image alt> is required: the text that stands for the image, or "" for one that is decoration');
  const given = (n: number | undefined) => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!given(width) || !given(height)) {
    throw new Error(
      `<Image src="${src.slice(0, 80)}"> needs width and height: a picture named at run time has no size the build knows, ` +
        "and the box is reserved from them - the proportions are kept, the picture is never stretched",
    );
  }
  if (placeholder === "blur") throw new Error('<Image placeholder="blur"> is for an image of images/: a picture named at run time has no blurred pixels the build made');
  const size = { width: width!, height: height! };
  const responsive = typeof sizes === "string" && sizes.trim() !== "";
  const sources = [
    ...settings.formats.map((f) => ({ type: RUNTIME_TYPES[f], candidates: runtimeCandidates(settings, src, f) })),
    { type: "", candidates: runtimeCandidates(settings, src, "") },
  ];
  const h = runtime.react.createElement;
  const fallback = sources[sources.length - 1]!;
  const ratio: CSSProperties = { aspectRatio: `${size.width} / ${size.height}`, objectFit: "cover", ...focusStyle(focus) };
  const directed = renderArt(runtime, art, sizes, priority);
  if (priority) {
    const first = sources[0]!;
    runtime.react.preload?.(fallbackSrc(first.candidates, size.width, responsive), {
      as: "image",
      ...(first.type ? { type: first.type } : {}),
      imageSrcSet: srcsetFor(first.candidates, size.width, responsive),
      ...(responsive ? { imageSizes: sizes } : {}),
      fetchPriority: "high",
      ...(directed.rest ? { media: directed.rest } : {}),
    });
  }
  return h(
    "picture",
    null,
    ...directed.elements,
    ...sources.slice(0, -1).map((source) =>
      h("source", {
        key: source.type,
        type: source.type,
        srcSet: srcsetFor(source.candidates, size.width, responsive),
        ...(responsive ? { sizes } : {}),
        ...(directed.elements.length > 0 ? { width: size.width, height: size.height } : {}),
      }),
    ),
    h("img", {
      ...rest,
      alt,
      loading: priority ? "eager" : (loading ?? "lazy"),
      decoding: rest.decoding ?? (priority ? undefined : "async"),
      ...(priority ? { fetchPriority: "high" } : {}),
      width: size.width,
      height: size.height,
      ...(responsive ? { sizes } : {}),
      srcSet: srcsetFor(fallback.candidates, size.width, responsive),
      src: fallbackSrc(fallback.candidates, size.width, responsive),
      style: { ...ratio, ...style },
    }),
  );
}

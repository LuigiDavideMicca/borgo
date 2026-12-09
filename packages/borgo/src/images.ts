// An image of the app's images/ folder, imported where it is shown: the build
// made its sizes in AVIF, WebP and the original's kind, and <Image> renders
// them as one <picture> the browser picks from.
import type { CSSProperties, ImgHTMLAttributes } from "react";
import type { ImageCandidate, ImageSource, StaticImage } from "./image-types";
import { csrfRuntime, imageRuntime, type ImageRuntime } from "./internal";
import { assetUrl } from "./asset-origin";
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
};

const TYPES: readonly string[] = ["image/avif", "image/webp", "image/jpeg", "image/png"];

export function isStaticImage(value: unknown): value is StaticImage {
  if (!value || typeof value !== "object") return false;
  const v = value as { src?: unknown; width?: unknown; height?: unknown; sources?: unknown; blurDataURL?: unknown };
  // a side of the largest image the build accepts is under a million pixels
  const dimension = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 1_000_000;
  const list = (a: unknown): a is unknown[] => Array.isArray(a) && a.length > 0;
  if (typeof v.src !== "string" || !dimension(v.width) || !dimension(v.height)) return false;
  if (v.blurDataURL !== undefined && typeof v.blurDataURL !== "string") return false;
  if (!list(v.sources)) return false;
  return v.sources.every((source) => {
    const s = source as { type?: unknown; candidates?: unknown } | null;
    if (!s || typeof s.type !== "string" || !TYPES.includes(s.type) || !list(s.candidates)) return false;
    return s.candidates.every((c) => Array.isArray(c) && c.length === 2 && typeof c[0] === "string" && dimension(c[1]));
  });
}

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
  const { src, alt, width, height, sizes, priority = false, loading, placeholder = "empty", style, ...rest } = props;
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
  const sources = src.sources.map((source) => ({
    type: source.type,
    candidates: source.candidates.map(([url, w]): ImageCandidate => [assetUrl(url), w]),
  }));
  const responsive = typeof sizes === "string" && sizes.trim() !== "";
  const h = runtime.react.createElement;
  const fallback = sources[sources.length - 1]!;
  const blur = placeholder === "blur" ? blurBackground(src) : null;
  // each file's height is rounded to whole pixels, so its own ratio is a fraction of a pixel off: the box keeps the one it reserved
  const ratio: CSSProperties = { aspectRatio: `${size.width} / ${size.height}` };
  const imgStyle: CSSProperties = blur
    ? { ...ratio, backgroundImage: blur, backgroundSize: "cover", backgroundPosition: "50% 50%", backgroundRepeat: "no-repeat", color: "transparent", ...style }
    : { ...ratio, ...style };

  if (priority) {
    const first = sources[0]!;
    runtime.react.preload?.(fallbackSrc(first.candidates, size.width, responsive), {
      as: "image",
      type: first.type,
      imageSrcSet: srcsetFor(first.candidates, size.width, responsive),
      ...(responsive ? { imageSizes: sizes } : {}),
      fetchPriority: "high",
    });
  }

  return h(
    "picture",
    null,
    ...sources.slice(0, -1).map((source) =>
      h("source", {
        key: source.type,
        type: source.type,
        srcSet: srcsetFor(source.candidates, size.width, responsive),
        ...(responsive ? { sizes } : {}),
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

// a src naming a picture known only at run time: of public/, of images/, or a key of the store
export function runtimeSourceRefusal(src: string): string | null {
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
    return 'is a path of public/ ("/photos/a.jpg"), of images/ ("images/team/a.jpg") or a key of the store ("store:avatars/0f3a") - never an address of another site';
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
  const { alt, width, height, sizes, priority = false, loading, placeholder, style, src: _src, ...rest } = props;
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
  const ratio: CSSProperties = { aspectRatio: `${size.width} / ${size.height}`, objectFit: "cover" };
  if (priority) {
    const first = sources[0]!;
    runtime.react.preload?.(fallbackSrc(first.candidates, size.width, responsive), {
      as: "image",
      ...(first.type ? { type: first.type } : {}),
      imageSrcSet: srcsetFor(first.candidates, size.width, responsive),
      ...(responsive ? { imageSizes: sizes } : {}),
      fetchPriority: "high",
    });
  }
  return h(
    "picture",
    null,
    ...sources.slice(0, -1).map((source) =>
      h("source", {
        key: source.type,
        type: source.type,
        srcSet: srcsetFor(source.candidates, size.width, responsive),
        ...(responsive ? { sizes } : {}),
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

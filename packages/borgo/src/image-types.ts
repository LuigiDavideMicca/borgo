// what an import of an image of images/ is: written by the build, read by <Image>
// [url, width in pixels], narrowest first
export type ImageCandidate = readonly [url: string, width: number];

export type ImageSource = {
  readonly type: "image/avif" | "image/webp" | "image/jpeg" | "image/png";
  readonly candidates: readonly ImageCandidate[];
};

export type StaticImage = {
  // the widest file of the fallback, for what is not a <picture>: og:image, a link
  readonly src: string;
  // the image as it is seen, after its orientation
  readonly width: number;
  readonly height: number;
  // avif, then webp, then the fallback the <img> itself carries
  readonly sources: readonly ImageSource[];
  // a few pixels of the image, for placeholder="blur"; absent where the image has transparency
  readonly blurDataURL?: string;
};

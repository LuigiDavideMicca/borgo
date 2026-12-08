import { defineImages } from "borgo-framework";

// the build's ladder and qualities as they are, and /_image on: the photos of
// the media page, and a picture of images/ named at run time, are resized when
// a browser asks, at these widths, in AVIF and WebP and a fallback
export const images = defineImages({
  runtime: { widths: [128, 256, 640, 1080], cacheSize: 64 * 1024 * 1024 },
});

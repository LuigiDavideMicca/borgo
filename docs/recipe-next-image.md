# Images from next/image

A page that shows its photographs with `next/image` - sizes made for each screen, AVIF and WebP where the browser takes them, lazy below the fold - and the same page in borgo, where the sizes are made when the app is built instead of when a visitor first asks. The mechanisms are [images](images.md).

**Move the files.** An image `next/image` was given as a path of `public/` moves to `images/`, and the page imports it:

```bash
bun add -d sharp
mkdir -p images
git mv public/team/portrait.jpg images/portrait.jpg
```

**Change the element.** In Next.js:

```tsx no-check
import Image from "next/image";

<Image src="/team/portrait.jpg" alt="The founder" width={640} height={800} sizes="(min-width: 48rem) 20rem, 100vw" className="portrait" />
```

In borgo, the import carries the size, and the component is a named export:

```tsx
import { Image } from "borgo-framework";
import portrait from "@/images/portrait.jpg";

export const Portrait = () => <Image src={portrait} alt="The founder" sizes="(min-width: 48rem) 20rem, 100vw" className="portrait" />;
```

| `next/image` | `<Image>` |
| --- | --- |
| `src="/x.jpg"` with `width` and `height`, or a static import | a static import of `images/` only; `width` and `height` come with it, and either one given sets the size shown |
| `src` of another host, `remotePatterns`, a `loader` | never fetched: an `<img>` with `width` and `height` ([a picture from another site](images.md#a-picture-from-another-site)); a picture of `public/`, of `images/` or of the store resized on request is [`<Image>` with a string `src`](images.md#a-picture-named-at-run-time) |
| `sizes` | `sizes`, the same attribute |
| `priority`, or `preload` and `fetchPriority` | `priority`: eager, `fetchpriority="high"` and preloaded |
| `loading`, `placeholder="blur"`, `blurDataURL` | `loading`, `placeholder="blur"`; the blurred pixels are made by the build for every opaque image |
| `deviceSizes` and `imageSizes`, the default `quality` | `widths`, and `avif`, `webp` and `jpeg` qualities in [`images.ts`](images.md#the-widths-and-the-qualities), for all of `images/` or one folder; AVIF 50, WebP and JPEG 75, widths 64 to 2560 by default |
| `quality` on one `<Image>`, `formats` | not in 1.3: the settings are the build's, by folder, and the formats are always AVIF and WebP |
| `fill` | `width: 100%; height: 100%; object-fit: cover` on the image, in a box of your own |
| `unoptimized` | an `<img>` with the file in `public/` |
| `onLoad`, `className`, `style` | the same, passed to the `<img>` |

**Check it.** View the source: a `<picture>` with a `<source type="image/avif">` and a `<source type="image/webp">`, each `srcset` naming files in `/assets/`, and an `<img>` with `width`, `height` and `loading`. In the browser's network panel, filtered to images, Chrome downloads one `.avif` of the width the screen needs, with `Cache-Control: public, max-age=31536000, immutable`.

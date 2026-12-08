# Images

What this covers: the photographs and pictures an app shows. You put them in `images/` at the app root and import them where they are shown; the build makes each one at a ladder of widths in AVIF, WebP and its own kind, under content-hashed names, and `<Image>` renders them as one `<picture>` the browser picks from - with the box reserved so nothing moves when the bytes arrive, lazy below the fold, and fetched first when it is the page's main image. Rendered, zero-JS and `borgo export` pages alike. New in 1.3 and [provisional](api-stability.md#what-the-promise-does-not-cover): the job `next/image` does in Next.js, done when the app is built rather than when a visitor asks.

## Showing an image

The files live in a folder at the app root, beside `pages/`:

```
images/
  harbour.jpg
  team/
    portrait.png
```

A page imports the file and hands it to `<Image>`:

```tsx
import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";

export default function Home() {
  return (
    <main>
      <Image src={harbour} alt="Hills over a harbour at dusk" sizes="(min-width: 48rem) 42rem, 100vw" priority placeholder="blur" />
    </main>
  );
}
```

The import is not the file. It is what the build made of it, typed as `StaticImage`: the image's `width` and `height` as it is seen, every file of every format with its width, a few blurred pixels for a placeholder, and `src`, the widest file of the fallback, for a place that wants one plain URL - `<meta property="og:image">`, a link to the full picture.

| Prop | What it does | Default |
| --- | --- | --- |
| `src` | An image imported from `images/`. A string is refused: see [an image from elsewhere](#an-image-from-elsewhere). | required |
| `alt` | The text that stands for the image; `""` for one that is decoration. | required |
| `sizes` | How wide the image is shown, as `<img sizes>`: `"100vw"`, `"(min-width: 48rem) 42rem, 100vw"`. With it every file is offered by its width and the browser picks for the screen; without it the image is shown at a fixed width. | none |
| `width`, `height` | The size it is laid out at, in CSS pixels. One alone keeps the image's proportions; neither is the image's own size. | the image's |
| `priority` | The image the page is about, above the fold: preloaded, `fetchpriority="high"`, never lazy. One or two per page. | `false` |
| `placeholder` | `"blur"` shows the image's colours, blurred, until it arrives. | `"empty"` |
| `loading` | `"lazy"` or `"eager"`, for an image that is not `priority`. | `"lazy"` |

Anything else - `className`, `style`, `id`, `onLoad`, a `data-` attribute - goes to the `<img>`.

## What it renders

```html
<picture>
  <source type="image/avif" srcset="/assets/harbour-64-x30v04wh.avif 64w, …, /assets/harbour-1600-j1qcm7d3.avif 1600w" sizes="(min-width: 48rem) 42rem, 100vw">
  <source type="image/webp" srcset="/assets/harbour-64-1jg242oz.webp 64w, …" sizes="(min-width: 48rem) 42rem, 100vw">
  <img alt="Hills over a harbour at dusk" loading="eager" fetchpriority="high" width="1600" height="1067"
       sizes="(min-width: 48rem) 42rem, 100vw" srcset="/assets/harbour-64-gsvggbwq.jpg 64w, …" src="/assets/harbour-1080-5lpgbcvv.jpg"
       style="aspect-ratio:1600 / 1067">
</picture>
```

A browser takes the first `<source>` whose type it reads - AVIF in every current Chrome, Firefox and Safari, WebP in the few that lack it - and from it the narrowest file that covers the width `sizes` says, times the screen's density. One that reads neither takes the `<img>`'s own files. With `sizes`, on a laptop showing the image 672 pixels wide, Chrome takes the 828-pixel AVIF.

Without `sizes` the image is a fixed size, and the files offered are the narrowest that covers its width once and twice, for ordinary and high-density screens:

```tsx
import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";

export const Thumbnail = () => <Image src={harbour} alt="" width={320} />;
// <source type="image/avif" srcset="/assets/harbour-384-….avif 1x, /assets/harbour-640-….avif 2x">
```

**Nothing jumps.** `width` and `height` are always written, and the same two numbers as the `<img>`'s `aspect-ratio`. A browser reserves the box from them before a byte of the image has arrived, and keeps it when the file lands - each file's height is rounded to whole pixels, so its own proportions are a fraction of a pixel off, which Chrome counts as a layout shift without the style - so the text below it is where it will stay - as long as the stylesheet does not fix the height: give a responsive image `width: 100%; height: auto` (or `max-width: 100%; height: auto`), and the box keeps the image's proportions at any width.

**Lazy below the fold.** Every image is `loading="lazy"` and `decoding="async"` unless it is `priority`: the browser fetches it when it comes near the viewport, and decodes it off the main thread.

**Priority.** The page's main image - a hero, the photograph an article opens with - should be in the browser's first requests. `priority` makes it `loading="eager"` with `fetchpriority="high"`, and preloads its AVIF files with their type, so a browser that does not read AVIF skips the preload rather than downloading a file it cannot show. The preload is written at the top of the page's markup, before the layout, where the browser's preload scanner finds it. Mark the image that is the [largest contentful paint](https://web.dev/articles/lcp) of the page, and no other: every image fetched first makes the others wait.

**Blur.** `placeholder="blur"` sets the image's background to its own 16-pixel version, blurred by an SVG filter and stretched across the box, so the space shows the picture's colours until it is decoded. It is a few hundred bytes inside the `style` attribute: no request, and nothing the default [Content-Security-Policy](security.md#content-security-policy) has to allow besides the `img-src data:` it already has. An image with transparency gets no blur, since it would show through the picture once it arrived.

## What the build does

`borgo build`, `borgo dev` and `borgo export` read every file of `images/` and its subfolders, and for each one:

- **Check it.** A `.jpg`, `.jpeg`, `.png`, `.webp` or `.avif` whose bytes are that kind, still - one frame - at most 100 million pixels and 50 MiB. The size is read from the file's header and refused there, before a pixel is decoded: a few hundred bytes of PNG can claim 20000 × 20000 pixels and ask for gigabytes when decoded. Each refusal stops the build and names the file.
- **Turn it.** A photo from a phone or a camera is often stored sideways with an EXIF tag saying how to hold it. The build turns the pixels and drops the tag, so `width` and `height` are the picture as it is seen.
- **Strip it.** No output keeps the original's metadata: no EXIF, so no GPS position, camera or date; no XMP; no colour profile - the pixels are converted to sRGB.
- **Make the sizes.** The ladder of widths is 64, 128, 256, 384, 640, 828, 1080, 1280, 1920 and 2560, the steps below the image's own width and then that width itself; an image wider than 2560 stops there. Each width is written in AVIF (quality 50), WebP (quality 75) and the fallback: a JPEG (quality 75, mozjpeg) for a JPEG, a PNG for a PNG, and for an AVIF or a WebP source a JPEG, or a PNG if it has transparency. Those are the defaults; [`images.ts`](#the-widths-and-the-qualities) changes them.
- **Name them by their bytes.** `harbour-1080-5lpgbcvv.jpg`, in `public/assets`. A changed image is new addresses, so every file is served `public, max-age=31536000, immutable` with its type, like every other output of the build, as long as the bytes on disk are the ones it recorded.

A page's import becomes the record of those files, in the client bundle and in the render service alike, so the HTML the server writes and the one React hydrates are the same. Nothing of the image itself goes into a script.

**What it costs.** Measured on a development laptop with eight threads: a 3936 × 2216 camera JPEG of 1.7 MB became 30 files, 780 KB in all, in 5.8 seconds; the 1920-pixel version is 41 KB in AVIF, 53 KB in WebP and 91 KB in JPEG. The files are kept in `.borgo/cache/images`, under the hash of the image's bytes and of the settings, so the next build copies them in 25 milliseconds and only a new or changed image is made again. An image removed from `images/` is removed from the cache by the next build. A cached file is reused only if its bytes still hash to its name and begin as its kind's do, and an entry only under the image it was made from, so a disk that flips a byte or a copied folder makes the image again instead of publishing the damage. The cache is part of the working tree, like `images/` and the pages: it guards against accidents, not against someone who writes into it on purpose, who could as well change the image itself. `rm -rf .borgo/cache/images` makes every image again.

The build's record of its outputs lists every file, so what holds for a chunk holds for them: a `borgo start` that finds one missing or of another length builds before it serves, and the next build deletes the files of an image you removed. They are not in the service worker's [precache list](pwa.md): a visitor's first page does not download every image of the app.

## The widths and the qualities

An `images.ts` at the app root, beside `images/`, sets the ladder and the encoders' settings for every image, and for the images of a folder:

```ts
import { defineImages } from "borgo-framework";

export const images = defineImages({
  widths: [320, 640, 960, 1280, 1920],
  avif: { quality: 55 },
  webp: { quality: 80 },
  folders: {
    // screenshots and diagrams: fine text that a low quality blurs
    diagrams: { avif: { quality: 85 }, webp: { quality: 90 }, widths: [640, 1280] },
  },
});
```

| Setting | What it is | Default | Accepted |
| --- | --- | --- | --- |
| `widths` | The ladder, in pixels, narrowest first. An image is made at the steps below its own width and at its own width; one wider than the last step stops there. | `[64, 128, 256, 384, 640, 828, 1080, 1280, 1920, 2560]` | 1 to 16 whole numbers from 16 to 4096, each larger than the one before |
| `avif.quality`, `avif.effort` | The AVIF encoder: quality, and how long it searches for a smaller file. | 50, 4 | 1 to 100, 0 to 9 |
| `webp.quality`, `webp.effort` | The WebP encoder, the same two. | 75, 4 | 1 to 100, 0 to 6 |
| `jpeg.quality` | The JPEG fallback, encoded with mozjpeg. | 75 | 1 to 100 |
| `png.compressionLevel` | The PNG fallback, which is lossless: only its size and the time it takes change. | 9 | 0 to 9 |
| `folders` | Settings for the images of a folder of `images/`, named from inside it - `"diagrams"`, `"team/portraits"` - over the ones above. | none | the settings above, one object per folder |

Each setting left out keeps the one above it: an image of a folder takes the defaults, then what the top of `images.ts` sets, then what its folder sets, one value at a time. Only the deepest folder an image lies in applies: an image of `team/portraits/` takes the settings of `"team/portraits"` and not those of `"team"`.

The file is checked where `defineImages` is called, and again by the build, which reads `images.ts` in a process of its own like [`redirects.ts`](pages-and-routing.md#redirects). A setting that is not one of these, a number out of its range or not whole, a ladder out of order or with a width twice, and a folder that holds no image of `images/` - a typo, or the same name in another case, which Linux tells apart - each stop the build and name the setting:

```
images.ts: images.widths goes from 1280 to 960 - list the widths narrowest first, each once
images.ts: folders["Diagrams"] names no folder of images/ holding an image
```

The settings are part of the key each image is cached under, with the image's bytes and sharp's version: changing a quality makes again the images it applies to on the next build, and only those. Each width is three files per image, and a smaller ladder is fewer files and a faster first build; a width between two steps is served the next one up, so a ladder with wide gaps sends a screen more pixels than it shows.

The settings are the build's, for every image they reach. There is no setting per import and none per request: a page that needs one image at another quality puts it in a folder of its own.

## The encoder

The sizes are made by [sharp](https://sharp.pixelplumbing.com), which wraps libvips, as a dev dependency of the app:

```sh
bun add -d sharp
```

It is loaded by the build alone. The render service never needs it - it reads the record the build wrote - and the scaffolded Dockerfile installs the runtime image with `--production`, so a production container has no image codec in it at all. sharp ships prebuilt binaries for Linux (glibc and musl), macOS and Windows, x64 and arm64; nothing is compiled when it installs. Its licence is Apache-2.0, and the libvips binaries it downloads are LGPL-3.0, used as a separate library.

An `images/` folder without sharp installed does not stop a build - an app may keep a folder by that name for something else - but the build warns, and importing one of its images fails, with the command above.

Why sharp: measured on the 3936 × 2216 JPEG, three widths in AVIF, WebP and JPEG took sharp 3.3 seconds and 87 MB of memory; the WebAssembly codecs (`@jsquash`) took 8.9 seconds and 546 MB for AVIF and WebP alone, without the JPEG, and read no EXIF orientation. Pure Go has a resizer but no AVIF encoder.

## What may be imported

Only a file of `images/`. An image imported from anywhere else - beside its page, from `public/`, from a package - stops the build, naming the file and where it goes, as does an `.svg`, a `.gif` or an icon: those are served as they are from `public/` and named by their URL, `<img src="/logo.svg" width={28} height={28} alt="">`. A hidden file in `images/` is skipped. A symbolic link there stops the build: whatever it points at would be published as one of the app's images.

## An image from elsewhere

`<Image>` takes only an image of `images/`. One that is not known when the app is built - a photo a user uploaded, a picture on another site, a file of `public/` - is an `<img>` with its own `width` and `height`, which is enough for it not to move the page, and `loading="lazy"` below the fold:

```tsx
export const Avatar = ({ url }: { url: string }) => <img src={url} width={48} height={48} alt="" loading="lazy" decoding="async" />;
```

There is no endpoint that resizes an image on request in 1.3, on purpose. Such an endpoint fetches and decodes what a request names: without an allowlist it is an open proxy and a way into the app's network, and with one it is still a decoder of hostile files running in the production server, a cache on its disk to bound, and an encoder - the native dependency the runtime image is kept free of - in every container. When the images come from users, resize them once when they are uploaded, in the handler that stores them, or put an image CDN in front of `/uploads`.

## Security and export

Every file is served from the app's own origin under `img-src 'self'`, and the blur is a `data:` URL under `img-src data:`, both in the default [Content-Security-Policy](security.md#content-security-policy). A policy of your own keeps working if it allows both; without `data:`, the blur is not drawn and the image still is.

`borgo export` writes the same pictures into every page and copies the files with the rest of `public/assets` into `dist/site`: a static host can serve all of `/assets/` with a year of `Cache-Control`.

Behind a CDN, [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) writes every file `<Image>` names under the CDN's origin, on the server and in the browser alike.

## In development

`borgo dev` rebuilds when a file of `images/` changes, and a page showing it reloads with the new sizes; the first build after adding a large photo takes the seconds above, and every one after it reads the cache. A server started with `borgo start` reads the build once at boot: rebuild and restart it.

## Limits

- **Sizes for every image of the folder.** The build does not know which ones a page uses; an image nobody imports is still made and published. Keep in `images/` what the app shows.
- **Settings by folder, not by image.** The ladder and the qualities are set for all of `images/` and for each folder of it in [`images.ts`](#the-widths-and-the-qualities); an image that needs its own goes in a folder of its own.
- **Still images.** An animated GIF or WebP is refused: serve it from `public/`, or as a video.
- **No art direction.** One image per `<Image>`; a different crop for a phone is a second image and a `<picture>` of your own.
- **No crop, no focal point.** The files keep the image's proportions; `object-fit` and `object-position` in CSS crop the box.
- **The front holds up to 64 MiB of the build's hashed outputs in memory**: the chunks, stylesheets and fonts first, then the images in the order of their names. Past that, files are served from disk, still for a year, so an app with many large images serves some of them from disk - never its code.

# Images

What this covers: the photographs and pictures an app shows. You put them in `images/` at the app root and import them where they are shown; the build makes each one at a ladder of widths in AVIF, WebP and its own kind, under content-hashed names, and `<Image>` renders them as one `<picture>` the browser picks from - with the box reserved so nothing moves when the bytes arrive, lazy below the fold, and fetched first when it is the page's main image. Rendered, zero-JS and `borgo export` pages alike. New in 1.3: the job `next/image` does in Next.js, done when the app is built rather than when a visitor asks - and, from 1.4, for a picture known only at run time, by the go front when it is first asked for; from 2.0 that includes [a picture of another site](#a-picture-from-another-site) the app lists.

## Showing an image

The files live in a folder at the app root, beside `pages/`:

```
images/
  harbour.jpg
  team/
    portrait.png
```

A page imports the file and hands it to `<Image>`. Neither needs code in the browser, so this is a [server page](pages-and-routing.md#server-pages) that sends none; `<Image>` is the same in a client component and on a page that hydrates whole:

```tsx
import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";

export const hydrate = false;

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
| `src` | An image imported from `images/`, or a string naming a picture resized at run time: see [a picture named at run time](#a-picture-named-at-run-time). | required |
| `alt` | The text that stands for the image; `""` for one that is decoration. | required |
| `sizes` | How wide the image is shown, as `<img sizes>`: `"100vw"`, `"(min-width: 48rem) 42rem, 100vw"`. With it every file is offered by its width and the browser picks for the screen; without it the image is shown at a fixed width. | none |
| `width`, `height` | The size it is laid out at, in CSS pixels. One alone keeps the image's proportions; neither is the image's own size. | the image's |
| `priority` | The image the page is about, above the fold: preloaded, `fetchpriority="high"`, never lazy. One or two per page. | `false` |
| `placeholder` | `"blur"` shows the image's colours, blurred, until it arrives. | `"empty"` |
| `loading` | `"lazy"` or `"eager"`, for an image that is not `priority`. | `"lazy"` |
| `art` | Other pictures for other screens, new in 2.0: a list of `{ media, src, width?, height?, sizes? }`, the first whose `media` matches shown in place of `src`. See [another picture for another screen](#another-picture-for-another-screen). | none |
| `focus` | The point of the picture kept in a box of other proportions, new in 2.0: `"center"`, `"top"`, `"bottom left"`…, or `{ x, y }` from 0 to 1. See [a focal point](#a-focal-point). | none |

Anything else - `className`, `style`, `id`, `onLoad`, a `data-` attribute - goes to the `<img>`. A handler such as `onLoad` runs only where the browser has the component: in a `"use client"` module, or on a page that hydrates.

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

- **Check it.** A `.jpg`, `.jpeg`, `.png`, `.webp`, `.avif` or, since 2.0, `.gif` whose bytes are that kind, at most 100 million pixels and 50 MiB; a GIF or a WebP may [move](#an-image-that-moves), the others are one frame. The size is read from the file's header and refused there, before a pixel is decoded: a few hundred bytes of PNG can claim 20000 × 20000 pixels and ask for gigabytes when decoded. Each refusal stops the build and names the file.
- **Turn it.** A photo from a phone or a camera is often stored sideways with an EXIF tag saying how to hold it. The build turns the pixels and drops the tag, so `width` and `height` are the picture as it is seen.
- **Strip it.** No output keeps the original's metadata: no EXIF, so no GPS position, camera or date; no XMP; no colour profile - the pixels are converted to sRGB. (Made [without sharp](#the-encoder), a file keeps its colour profile, and its colours with it.)
- **Make the sizes.** The ladder of widths is 64, 128, 256, 384, 640, 828, 1080, 1280, 1920 and 2560, the steps below the image's own width and then that width itself; an image wider than 2560 stops there. Each width is written in AVIF (quality 50), WebP (quality 75) and the fallback: a JPEG (quality 75, mozjpeg) for a JPEG, a PNG for a PNG, and for an AVIF or a WebP source a JPEG, or a PNG if it has transparency. Those are the defaults; [`images.ts`](#the-widths-and-the-qualities) changes them.
- **Name them by their bytes.** `harbour-1080-5lpgbcvv.jpg`, in `public/assets`. A changed image is new addresses, so every file is served `public, max-age=31536000, immutable` with its type, like every other output of the build, as long as the bytes on disk are the ones it recorded.

A page's import becomes the record of those files, in the client bundle and in the render service alike, so where React hydrates an image, the HTML is the one the server wrote. Nothing of the image itself goes into a script.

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

The settings are part of the key each image is cached under, with the image's bytes and the encoder's version: changing a quality makes again the images it applies to on the next build, and only those. Each width is three files per image, and a smaller ladder is fewer files and a faster first build; a width between two steps is served the next one up, so a ladder with wide gaps sends a screen more pixels than it shows.

The settings are the build's, for every image they reach. There is no setting per import and none per request: a page that needs one image at another quality puts it in a folder of its own.

## Another picture for another screen

A wide photograph shown across a desktop is a strip on a phone: the phone wants another picture, cut taller. `art`, new in 2.0, names the pictures and the screens they are for:

```tsx
import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";
import harbourTall from "@/images/harbour-tall.jpg";

export const Hero = () => (
  <Image
    src={harbour}
    alt="Hills over a harbour at dusk"
    sizes="100vw"
    priority
    art={[{ media: "(max-width: 40rem)", src: harbourTall }]}
  />
);
```

Each entry is written as a `<source media>` for every format of its picture, ahead of the sources of `src`; a browser takes the first that matches, so list the narrowest screen first. `src` is the picture where none does, and the one a browser without `<picture>` shows.

| Of an entry | What it is |
| --- | --- |
| `media` | A media condition in parentheses: `"(max-width: 40rem)"`, `"(orientation: portrait) and (max-width: 60rem)"`. One condition - no list with commas, no media type, no `not` outside the parentheses - because the preloads below have to say "and not this one". |
| `src` | An image imported from `images/`, or a string naming [a picture at run time](#a-picture-named-at-run-time), which then needs `width` and `height`. |
| `width`, `height` | The size it is laid out at, as on `<Image>`; its own when left out. |
| `sizes` | How wide it is shown on its screens; the `<Image>`'s own `sizes` when left out. |

**Each picture has its own box.** The pictures have other proportions, which is the point, so every `<source>` carries the `width` and `height` of its entry, and beside `art` the sources of `src` carry theirs: a browser reserves the box of the picture it picked. The `aspect-ratio` in the `<img>`'s style is `src`'s; a stylesheet that sets the image's size itself sets `aspect-ratio: auto` with it.

**`priority` preloads one picture per screen.** Each entry is preloaded under its `media` and not the ones before it - `(not (max-width: 40rem)) and (max-width: 60rem)` for the second - and `src` where none matches, so a phone does not fetch the desktop's hero first. A browser that does not read `not` inside a media query (Safari before 16.4) skips the preloads that need it, and fetches the picture when it reaches the `<picture>`.

At most 8 entries. An entry that is not `{ media, src }`, a `media` that is not one condition, and a `src` that is no image are refused where `<Image>` is rendered, by the entry's index.

## A focal point

When the box has other proportions than the picture - a square avatar from a portrait, a banner from a photograph - `focus`, new in 2.0, says which point of the picture stays in it:

```tsx
import { Image } from "borgo-framework";
import ada from "@/images/team/ada.jpg";

export const Avatar = () => <Image src={ada} alt="Ada" width={96} height={96} focus={{ x: 0.5, y: 0.2 }} />;
```

It is `object-fit: cover` and `object-position` in the `<img>`'s style, and costs no file: `"center"`, `"top"`, `"bottom"`, `"left"`, `"right"` and the four corners (`"top left"`), or a point `{ x, y }`, each from 0 to 1 across and down the picture. A `style` of your own with `objectFit` or `objectPosition` wins over it. For an imported image and for [a picture named at run time](#a-picture-named-at-run-time) alike. The browser still downloads the whole picture and hides what falls outside the box; [a crop](#a-crop) cuts the file.

## A crop

`crop` in [`images.ts`](#the-widths-and-the-qualities), new in 2.0, cuts every image it applies to before the sizes are made - for all of `images/`, or for a folder:

```ts
import { defineImages } from "borgo-framework";

export const images = defineImages({
  folders: {
    // every portrait a square, around the face
    "team/portraits": { crop: { aspect: [1, 1], focus: { x: 0.5, y: 0.3 } } },
    banners: { crop: { aspect: [21, 9] } },
  },
});
```

| Setting | What it is | Accepted |
| --- | --- | --- |
| `crop.aspect` | The proportions kept, as `[width, height]`. | two numbers above 0, at most 100 to 1 either way |
| `crop.focus` | The point of the image the cut is placed around; the centre when left out. | `{ x, y }`, each from 0 to 1 |
| `crop: false` | In a folder: its images are left whole, whatever the top of the file says. | |

The cut is the largest box of those proportions that fits in the image, placed around the focus and held inside it; it is taken from the image as it is seen, after its EXIF orientation. An image that already has the proportions is left as it is. The import's `width` and `height`, the ladder and the blur are those of the cut image, and nothing of what was cut off is published. The crop is part of the key the image is cached under: changing it makes the image again, and an image no crop applies to keeps the key it had.

A crop is a setting of the build, by folder, like the widths: there is none per import and none per request, and `/_image` takes no crop - what it may be asked for stays a width and a format of the list. For a picture named at run time, [`focus`](#a-focal-point) places it in its box. A top-level `crop` also cuts the images beside [`content.ts`](content.md)'s Markdown, which take the top-level settings.

A crop needs [sharp](#the-encoder). Bun's own encoder cuts no image, so a build without sharp whose `images.ts` sets a crop stops with [`BORGO_E4140`](errors.md#borgo_e4140) rather than publish the image whole in proportions the page did not reserve.

## An image that moves

An animated `.gif` or `.webp` in `images/` is made into sizes too, since 2.0 - in 1.x an animated WebP stopped the build and a `.gif` was not an image of the build at all. Import it and show it like any other:

```tsx
import { Image } from "borgo-framework";
import spinner from "@/images/loading.gif";

export const Loading = () => <Image src={spinner} alt="Loading" width={64} />;
```

For each width of the ladder the build writes the animation as an **animated WebP**, which every current browser plays and is a fraction of the GIF's size, and as a **GIF**, the fallback in the `<img>`. There is no animated AVIF: sharp writes the frames of one as a single still picture, so none is made. The frame times and the loop count are the original's.

**Reduced motion.** The build also writes the first frame as a still image, in AVIF, WebP and a PNG or JPEG, and `<Image>` puts those first under `media="(prefers-reduced-motion: reduce)"`: a visitor who asked their system for less motion is shown the still frame, and downloads no animation. With `priority`, each of the two is preloaded for the visitor it is shown to. The import carries them as `still`, beside `sources`.

```html
<picture>
  <source media="(prefers-reduced-motion: reduce)" type="image/avif" srcset="/assets/loading-64-….avif 1x">
  <source media="(prefers-reduced-motion: reduce)" type="image/webp" srcset="…">
  <source media="(prefers-reduced-motion: reduce)" type="image/png" srcset="…">
  <source type="image/webp" srcset="/assets/loading-64-….webp 1x">
  <img alt="Loading" width="64" height="64" srcset="/assets/loading-64-….gif 1x" src="/assets/loading-64-….gif" …>
</picture>
```

**What an animation may be.** At most 1000 frames, 100 million pixels over all its frames - width by height by frames, which is what decoding it holds in memory - and 300 seconds. The three are read from the file's own blocks before a frame is decoded, and so is the canvas a GIF or a WebP claims: a few kilobytes can claim 65535 × 65535 pixels and a thousand frames. Past a limit the refusal is [`BORGO_E4141`](errors.md#borgo_e4141) and names the file. An animation longer or larger than that is a video: serve it from `public/` in a `<video>`.

**And all of them together.** One build makes animations up to 2 billion pixels over their frames - twenty of the largest one - added up over the files it has to make; `animationBudget` of `images.ts` says another number, a whole one, at the top and not per folder: `defineImages({ animationBudget: 500_000_000 })`. Each animation within its own limits, a folder of a thousand is still hours of an encoder, and a build that never ends is how that is found out. Past the budget a file is refused like one past its own limits ([`BORGO_E4143`](errors.md#borgo_e4143)): a `.gif` is a warning and is left, a `.webp` stops the build. What a build made is in the cache and is not counted again, so building once more makes the next ones; a still image is never counted.

A `.gif` of one frame is a still image, made in AVIF, WebP and PNG. A GIF gets no [blur](#what-it-renders), since it may have a colour that is see-through.

**A `.gif` the build cannot make does not stop it.** An app written for 1.x may keep GIFs in `images/` that the build never read; one that is over a limit, broken or too large is said as a warning, no sizes are made of it, and importing it fails with the build's own words. An animated `.webp` over a limit stops the build, as it did in 1.x for moving at all.

**Without sharp** the animation is not made: Bun's encoder writes none. The build says so with [`BORGO_E4142`](errors.md#borgo_e4142) and goes on, and importing the file fails; a still GIF is made, in WebP and PNG.

Art direction, `focus` and a `crop` apply to an image that moves as to any other; a crop cuts every frame. [`/_image`](#a-picture-named-at-run-time) is unchanged: of a GIF named at run time it draws the first frame.

## The encoder

The sizes are made by [sharp](https://sharp.pixelplumbing.com), which wraps libvips, as a dev dependency of the app. Every scaffold has it:

```sh
bun add -d sharp
```

It is loaded by the build alone. The render service never needs it - it reads the record the build wrote - and the scaffolded Dockerfile installs the runtime image with `--production`, so a production container has no image codec in it at all. sharp ships prebuilt binaries for Linux (glibc and musl), macOS and Windows, x64 and arm64; nothing is compiled when it installs. Its licence is Apache-2.0, and the libvips binaries it downloads are LGPL-3.0, used as a separate library.

**Without sharp** the sizes are made by Bun itself, new in 1.7, with nothing to install: the same widths, in WebP and the image's own kind. There is no AVIF, because Bun has an encoder for it on macOS and Windows alone and a build makes the same files everywhere. On the photograph of `examples/tasks`, 1200 pixels wide, Bun's WebP weighs what sharp's does (53 kB), its JPEG 91 kB against 54, and sharp's AVIF 20: a site that shows photographs is lighter with sharp. `effort` is a setting of sharp's; Bun has none. An `.avif` in `images/` needs sharp to be read.

Without sharp, a file of `images/` that cannot be made into sizes does not stop the build - an app may keep a folder by that name for something else. The build says which and why, and importing that file fails.

Why sharp: measured on the 3936 × 2216 JPEG, three widths in AVIF, WebP and JPEG took sharp 3.3 seconds and 87 MB of memory; the WebAssembly codecs (`@jsquash`) took 8.9 seconds and 546 MB for AVIF and WebP alone, without the JPEG, and read no EXIF orientation. Pure Go has a resizer but no AVIF encoder.

## What may be imported

Only a file of `images/`. An image imported from anywhere else - beside its page, from `public/`, from a package - stops the build, naming the file and where it goes, as does an `.svg` or an icon: those are served as they are from `public/` and named by their URL, `<img src="/logo.svg" width={28} height={28} alt="">`. A hidden file in `images/` is skipped. A symbolic link there stops the build: whatever it points at would be published as one of the app's images.

## A picture named at run time

An image of `images/` imported where it is shown is made at build. A picture known only when the app runs - a photo a user uploaded, a file of `public/`, an image of `images/` whose name comes from the database - is shown by `<Image>` too, from 1.4, once `images.ts` turns runtime images on: the go front answers `/_image` with the picture at a width of the list, in the format asked for, made when it is first asked for and kept on its disk.

```ts no-check
// images.ts
import { defineImages } from "borgo-framework";

export const images = defineImages({ runtime: {} });
```

```tsx
import { Image } from "borgo-framework";

export const Avatar = ({ userKey }: { userKey: string }) => (
  <Image src={`store:avatars/${userKey}`} alt="" width={48} height={48} />
);

export const Pier = () => <Image src="/photos/pier.jpg" alt="The pier at low tide" width={1200} height={800} sizes="100vw" />;
```

`src` is a string of one of four shapes, and nothing else:

| `src` | The picture |
| --- | --- |
| `"/photos/pier.jpg"` | a file of `public/`, by its address, that the front serves as itself |
| `"images/team/ada.jpg"` | a file of the app's `images/` folder, by its path from the app root |
| `"store:avatars/0f3a"` | a key of the store the Go side hands to [`borgo.ServeImagesFrom`](storage.md#pictures-of-the-store) |
| `"https://media.example.com/uploads/pier.jpg"` | new in 2.0: [a picture from another site](#a-picture-from-another-site), at an address `runtime.remote` lists |

An address of another site that `images.ts` does not list is refused where `<Image>` is written, and by `/_image`: the endpoint fetches from the addresses the app listed and from nowhere else, so it is no proxy. An app that lists none fetches nothing from anywhere, as in 1.x.

`width` and `height` are required: the build never saw the picture, and the box is reserved from them. The picture keeps its proportions; one whose proportions differ fills the box as `object-fit: cover` does, which a `style` of your own changes. `placeholder="blur"` is for an image of `images/`, which the build made a blur of. Everything else - `sizes`, `priority`, `loading`, the attributes that go to the `<img>` - is as above.

It renders a `<picture>` of `/_image` addresses, a `<source>` for each format of the list and the fallback in the `<img>`:

```html
<picture>
  <source type="image/avif" srcset="/_image?src=%2Fphotos%2Fpier.jpg&w=640&f=avif 640w, … 1920w" sizes="100vw">
  <source type="image/webp" srcset="/_image?src=%2Fphotos%2Fpier.jpg&w=640&f=webp 640w, …" sizes="100vw">
  <img alt="The pier at low tide" width="1200" height="800" sizes="100vw" srcset="/_image?src=%2Fphotos%2Fpier.jpg&w=640 640w, …" src="…" loading="lazy" decoding="async">
</picture>
```

### The settings

`runtime` is `true` for the defaults, or an object:

| Setting | What it is | Default | Accepted |
| --- | --- | --- | --- |
| `widths` | The widths `/_image` may be asked for. | the build's ladder | as `widths` above |
| `formats` | Offered in this order, before the fallback. | `["avif", "webp"]` | `"avif"` and `"webp"`, each once; `[]` for the fallback alone |
| `avif`, `webp`, `jpeg`, `png` | The encoders, as above. The qualities default to the build's; the effort to 2 for AVIF and 4 for WebP, since a visitor waits. | | as above |
| `maxPixels` | The most pixels a picture may have to be decoded. | 40 000 000 | 1 000 000 to 100 000 000 |
| `cacheSize` | Bytes of disk the made pictures are kept in. | 512 MiB | 1 MiB to 1 TiB |
| `maxAge` | Seconds a browser keeps a picture. | 3600 | 0 to 31 536 000 |
| `remote` | New in 2.0. The other sites pictures may be fetched from: see [a picture from another site](#a-picture-from-another-site). | none: nothing is fetched | 1 to 64 addresses or patterns, or `{ patterns, maxBytes, timeout, revalidate }` |

The build writes them to `.borgo/images.json`, which the front reads at boot, and into the pages' bundle, so the server and the browser write the same addresses. Changing them is a build and a restart, in `borgo dev` too.

### What /_image answers

`/_image?src=<src>&w=<width>&f=<format>` - `f` left out for the fallback, which is a JPEG, or a PNG for a picture with anything see-through in it. A file is shown under the name it has on disk and no other - `harbour.jpg` is a `404` for `Harbour.JPG`, on Windows and macOS too, where the disk would answer for both. Only that shape, spelled as `<Image>` spells it - the parameters in that order, `src` percent-encoded as `encodeURIComponent` does, the path `/_image` and no other that cleans to it: a width not in the list, a format not in the list, another parameter, one given twice, another order or another escaping, a `src` of no allowed shape, a path with an empty, hidden or climbing segment or a name Windows reads as another file, or an extension that is not `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp` or `.avif`, is a `400` before any file is looked for; so a cache in front never keeps one picture under two addresses. A file that is not there, a link, a file of `public/` the front would not serve as itself, a key the store does not hold or `Allow` refuses, is a `404`; a store that does not answer is a `503` with `Retry-After: 2`, since 1.6. Only `GET` and `HEAD`.

A picture is read whole, up to 50 MiB, and its size is read from its header before a pixel is decoded: more than `maxPixels`, or a side longer than 16384 pixels, is a `413` there - a few hundred bytes of PNG can say they are 60000 pixels square. Bytes that are none of the formats read - an SVG among them, never decoded - or that do not decode are a `415`; a decoder that panics on a hostile file is a refusal, not a dead process. A picture is never drawn wider than it is. A JPEG is turned as its EXIF orientation says, and the answer carries none of the original's metadata: it is drawn again from the pixels alone, so no place, camera or time leaves with it. A GIF is its first frame, in its place on the canvas.

Each size is made once: a second request for one being made waits for it, and the made files are kept in `.borgo/cache/served-images` (`BORGO_IMAGE_CACHE` names another directory), one folder per picture, the least recently used removed past `cacheSize`. A changed file of `public/` or `images/` is a new picture on the next request: its size and time are part of the key. At most half the machine's threads, up to four, make pictures at once; past 64 waiting, a request is answered `503` with `Retry-After: 2` rather than held.

Every answer is `nosniff` with `Content-Security-Policy: default-src 'none'; sandbox`, an `ETag` that answers a conditional request `304`, and `X-Borgo-Cache: HIT` or `MISS`. A picture of `public/` or `images/`, and one of the store that `Shared` says is everybody's, is `Cache-Control: public, max-age=<maxAge>, stale-while-revalidate=<maxAge>`, with `Surrogate-Key`, `Cache-Tag` and `CDN-Tag` of `borgo-image:<tag>`; [behind a CDN](cdn.md) (`BORGO_CDN`) it adds `s-maxage`: a year for a picture of the store where a purge by tag reaches the CDN, and `maxAge` for every other - a file of `public/` or `images/`, which a deploy replaces without telling anybody, and any picture where no purge reaches. `borgo.RevalidateImage(src)` forgets every size of one picture and purges its tag: call it after replacing the file under a key. A file of `public/` is asked of [`api/middleware.go`](middleware-and-authorization.md) by its own address, `/photos/pier.jpg`, not as `/_image` - once, with the request's own method, headers and cookies, wherever the `Matcher` covers the file or `/_image` - so a middleware that decides by path decides about the file; what it lets through is `private`, with no tag. A picture of `images/` or of the store has no address of its own, and is asked as `/_image`. A picture of the store that is not shared is `private, max-age=<maxAge>`, with no tag, and `Allow` is asked on every request, before the disk cache. Refusals are `no-store`.

`/_image` sits behind [`api/middleware.go`](middleware-and-authorization.md) like every file of `public/`: a site the middleware keeps private keeps its pictures private. It is never a page, has one spelling whatever `trailingSlash` says, and is a `404` where runtime images are off. The access log names it `asset`.

### The encoders

JPEG and PNG are written by Go's own encoders, and JPEG, PNG, GIF and WebP read by Go and `golang.org/x/image`, inside the front. AVIF and WebP are written - and AVIF read - by `borgo/imagecodec`, a Go module of its own, required beside borgo and imported once in `main.go`:

```sh
go get github.com/LuigiDavideMicca/borgo/imagecodec/v2@latest
```

```go no-check
import _ "github.com/LuigiDavideMicca/borgo/imagecodec/v2"
```

It runs libavif with aom, and libwebp, compiled to WebAssembly inside the Go binary (by way of `github.com/gen2brain/avif` and `github.com/gen2brain/webp` on wazero): no cgo, no shared library, nothing installed in the container, and the binary is still one static file. That is the trade-off it was chosen for over sharp or libvips in the runtime image, and it costs time and memory: measured on a laptop, a 640-pixel AVIF takes under a second, a 1280-pixel one 2 to 4 seconds and a WebP about 2, and an encode holds up to a few hundred megabytes while it runs; the binary grows by about 12 MB. Each size is made once and kept, so a visitor waits once. In a small container list `formats: ["webp"]`, or `[]` for the fallback alone, and the codec package need not be imported. The libraries would otherwise use a libavif or libwebp of the host when one is installed, which links the binary to the C library: `borgo build`, `borgo dev` and `borgo export` compile with `-tags nodynamic`, added to the tags `GOFLAGS` names, and a binary built otherwise says so in a line at boot.

**What it brings into the app.** borgo's own module requires nothing outside the standard library but `golang.org/x/image`. The codecs are third-party code, and live in their own module for that reason: `imagecodec` requires `github.com/gen2brain/avif` and `github.com/gen2brain/webp` (MIT, one maintainer), which embed WebAssembly builds of libavif, aom, dav1d and libwebp (BSD), and `github.com/tetratelabs/wazero` (Apache-2.0) to run them, with `github.com/ebitengine/purego` and `golang.org/x/sys` behind. An app that does not import it has none of that in its module graph. Each is pinned to an exact version in `imagecodec/go.mod`, a bump is a release of borgo's and not a range that moves, the sums are verified (`go mod verify`), and CI runs `govulncheck` on the module every week beside borgo's own. A hostile picture is decoded inside the WebAssembly sandbox, where a fault in the C code reaches the module's memory and not the process's - but the WebAssembly is a binary built by the libraries' maintainer, and taking the module is trusting that build. An app that would rather not lists no `formats` and serves the fallback, or registers encoders of its own with `borgo.RegisterImageEncoder`.

A format of `formats` with no encoder in the binary refuses the boot, naming the import; so does `ServeImagesFrom` in an app whose `images.ts` turns runtime images off. `borgo.RegisterImageEncoder` registers an encoder of the app's own instead.

### A picture from another site

New in 2.0. The media of a CMS, the product photos of a shop's own storage, the avatars of an identity provider: pictures the app shows and does not hold. `images.ts` lists where they may come from, and `/_image` fetches, resizes and answers them like every other picture named at run time:

```ts no-check
// images.ts
import { defineImages } from "borgo-framework";

export const images = defineImages({
  runtime: {
    remote: ["https://media.example.com/uploads/", { hostname: "*.cdn.example.org", query: true }],
  },
});
```

```tsx
import { Image } from "borgo-framework";

export const Cover = ({ url }: { url: string }) => <Image src={url} alt="" width={1200} height={630} sizes="100vw" />;
// url is "https://media.example.com/uploads/2026/cover.jpg"
```

The page names no address of the other site: every `srcset` entry is `/_image?src=https%3A%2F%2Fmedia.example.com%2F…&w=640&f=avif`, on the app's own origin, under the `img-src 'self'` of the default policy. The visitor's browser never talks to the other site, which learns nothing of the visitor - no address, no cookie, no `Referer`.

A line of the list is an address or a pattern:

| Line | What it allows |
| --- | --- |
| `"https://media.example.com"` | every picture of that origin |
| `"https://media.example.com/uploads/"` | the pictures under that path, and no other path of the site |
| `"https://*.example.org"` | every name under `example.org`, at any depth; never `example.org` itself |
| `{ hostname, protocol?, port?, pathname?, query? }` | the same, a part at a time: `protocol` is `"https"` unless it says `"http"`; `port` the protocol's own unless given; `pathname` `"/"`; `query: true` lets an address carry a query, which a signed address needs and which is otherwise refused |

`"/uploads"` without the slash is `/uploads` and what lies under it, not `/uploads-private`. A wildcard is for the names of one site: `"*.com"`, a bare `"*"` and a wildcard in the middle of a name stop the build ([`BORGO_E4100`](errors.md#borgo_e4100)). Keep the list as narrow as the pictures: anybody can ask `/_image` for any address the list allows, so a line that allows a whole site lets a visitor have the server fetch any picture of that site.

`remote` as an object takes the list as `patterns` and three limits:

| Setting | What it is | Default | Accepted |
| --- | --- | --- | --- |
| `maxBytes` | The most bytes a picture of another site may be. | 10 MiB | 1024 to 50 MiB |
| `timeout` | Seconds one fetch may take, redirects included. | 10 | 1 to 60 |
| `revalidate` | Seconds a fetched picture is taken as current before its site is asked again. | 3600 | 0 to 31 536 000 |

**What the address may be.** `/_image` takes the address of a picture in one spelling, the one a URL is written in: `https://` or `http://` in lower case, the host in lower case (an international name in its `xn--` form), no user or password, no fragment, the port only when it is not the scheme's own, a path percent-encoded with upper-case hex and with no `.` or `..` segment - nor one a servlet container reads as such, `..;` - and no encoded slash, backslash, dot or percent sign (`%2F`, `%5C`, `%2E`, `%25`), so that a server which decodes once more than this one reads no other path; and a query only where the pattern allows one. Anything else is a `400` before a name is resolved - and fails the render where `<Image>` is written, by [`BORGO_E4101`](errors.md#borgo_e4101), so that a picture off the list is found on the developer's machine and not as a broken image in production. One spelling is also one copy: a cache in front never holds the same picture under two addresses, and nobody fills the disk with spellings of one picture. A host that some resolvers read as an address - `127.1`, `0x7f.0.0.1`, `2130706433` - is no name.

**What is fetched from.** The list says which names; the addresses those names resolve to are checked as well, because a name on the list can be pointed anywhere by whoever holds its DNS. The front resolves the name itself, refuses it if any address it answers with is not a public one, and connects to the address it checked, by its number: the resolver is not asked a second time, so a name that answers `93.184.216.34` to the check and `127.0.0.1` a moment later ([DNS rebinding](https://en.wikipedia.org/wiki/DNS_rebinding)) is connected to the first or not at all. Never fetched from, whatever the list says: this machine (`127.0.0.0/8`, `::1`), private networks (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), link-local addresses - the metadata service of a cloud, `169.254.169.254`, among them - carrier-grade NAT (`100.64/10`), the unspecified, multicast, documentation and reserved ranges, the wire server of a cloud (`168.63.129.16`), the IPv6 forms that carry an IPv4 address inside (IPv4-compatible, IPv4-mapped, IPv4-translated, NAT64, 6to4, Teredo), and the addresses of this machine's own interfaces, the public one included: a name that leads back to the server is the server. **The port** is the pattern's: a line that names none is `443` for `https` and `80` for `http` and no other, in the address asked for and in every redirect. No proxy of the environment is used (`HTTP_PROXY` is not read): a proxy would be handed the name, and the check would be of the proxy's address.

A **redirect** is a new address and goes through all of it again: it is followed only to an address the list allows, in the one spelling, resolved and checked the same way, three times at most. An `https` address that redirects to `http` is followed only if the list has that `http` line. A certificate is verified as every client verifies one, and there is no setting that turns it off.

**What is sent.** A `GET` with `Accept`, `Accept-Encoding: identity` and `User-Agent: borgo-image/<version>`, and nothing of the visitor who asked: no cookie, no `Authorization`, no forwarded address. A picture behind a sign-in is not reachable this way; give it a signed address and `query: true`.

**What is taken.** An answer of status `200`, as it is - one with a `Content-Encoding` is refused, since a compressed body is a size nobody stated - read up to `maxBytes` (an answer that states more is refused before a byte of it; one that states nothing is cut there) within `timeout`. Then it is a picture or nothing: the bytes must begin as a JPEG, PNG, GIF, WebP or AVIF does, whatever `Content-Type` the site states, and the size is read from the header and refused past `maxPixels` before a pixel is decoded, as for every other picture. A JPEG of more than 100 scans is no picture either, from another site or from the app's own folders: a decoder goes through the whole picture for each scan however few bytes it is, and a megabyte of thirteen-byte scans measured ten minutes of one core; an encoder writes about ten.

**What decodes it.** The bytes of another site are handed only to a decoder that cannot reach outside itself: Go's own code for JPEG, PNG, GIF and WebP, and for AVIF the [codec package](#the-encoders)'s libavif compiled to WebAssembly. A binary built without `-tags nodynamic` on a host that has a libavif installed would decode with that C library instead; there, a remote AVIF is refused `415` before the library sees a byte of it, header included, and the log says to build with the tag - `borgo build` does. An app's own decoder registered with `RegisterImageDecoder` says `Sandboxed: true` to be handed them. An SVG is never fetched into a picture, never rasterised and never answered. What the visitor receives is the front's own encoding of the pixels, with the front's own headers - `Content-Type` from the encoder, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` - and no header and no byte of the other site's answer: no `Set-Cookie`, no metadata of the original.

| The other site | `/_image` answers |
| --- | --- |
| is not on the list, or the address is in another spelling | `400`, nothing resolved or fetched |
| resolves to an address pictures are not fetched from; redirects off the list or more than three times; answers a status other than `200`, `404` or `410`; a certificate that does not verify; a compressed body | `502` |
| answers `404` or `410` | `404` |
| answers `401`, `403` or `451` | `502`, and what was had of the picture is dropped |
| sends more than `maxBytes`, or a picture of more pixels than `maxPixels` | `413` |
| sends bytes that are no picture | `415` |
| does not answer within `timeout` | `504` |
| has four fetches running and sixteen waiting; or sixteen run and sixty-four wait in all; or no turn came within `timeout` | `503` with `Retry-After: 2` |
| is asked for more new pictures by one visitor than a visitor gets in a minute | `429` with `Retry-After` |

The refusals say which of these it was and nothing of the other site's words or addresses; the reason is in the server's log, with the address without its query - a query may be a signature, and no failure names it: not the log, not the answer, not a header, not `/metrics`.

**How often.** A picture is fetched once, kept on the disk with the sizes made of it - inside `cacheSize`, least recently used first out - and believed for `revalidate` seconds; every width and format asked in that time is made from the kept bytes with no request to the other site. After that the next request asks again, with `If-None-Match` when the site gave an `ETag`: an unchanged picture keeps its files and its own `ETag`, a changed one is new files. A site that stops answering does not take its pictures with it: one already had is kept current a minute at a time while the site is down - no connection, a timeout, a `5xx` or a `429` - and for a day at most past its `revalidate`, counted from the last time the site sent it or said it had not changed. A site that says no is not a site that is down: on `401`, `403`, `404`, `410` or `451` the picture and every size made of it are dropped at once. A fetch that failed is not tried again for 30 seconds, so a missing picture in a busy page is one request to the other site and not one per visitor. `borgo.RevalidateImage("https://media.example.com/uploads/2026/cover.jpg")` forgets a picture at once - call it from the webhook a CMS sends when a file is replaced. Several visitors asking for one new picture are one fetch.

**How many at once, and on whose word.** At most four fetches run per host with sixteen waiting, and sixteen run in all with sixty-four waiting; past either line the answer is `503` at once. `timeout` is the time from the moment a picture is asked for, the wait for a turn included, so nothing stands in a line longer than a fetch may take. A picture that is had never stands in it: while it is believed it is answered from the disk, and when it is due to be asked about it takes a turn that is free or is shown as it is. Three more bounds are for somebody asking `/_image` for addresses on purpose. One visitor - by the address [`ClientIP`](deploy.md#reverse-proxy) reads, so `BORGO_TRUSTED_PROXIES` has to be right behind a CDN, or every visitor is the CDN - gets 120 fetches of pictures not had yet in a minute and 30 that lead nowhere, then `429`; pictures that are had are theirs as they are anybody's. A host whose addresses led nowhere 32 times in half a minute, whoever asked, has its new addresses fetched one at a time for that while, the rest answered `503`; its pictures that are had are still asked about. And what is remembered is bounded: 4096 pictures, 1024 failures, 256 hosts.

Like every picture named at run time it is `Cache-Control: public, max-age=<maxAge>, stale-while-revalidate=<maxAge>` with its tag, and behind a CDN `s-maxage=<maxAge>`: the other site can change the picture without telling anybody. `/metrics` counts the fetches by how they ended and the bytes they brought ([deploy](deploy.md#health-and-metrics)).

**Under `borgo dev`**, and only there, a line that names this machine - `"http://localhost:1337"`, `127.0.0.1`, `[::1]` - is honoured, for a CMS running beside the app. "Under `borgo dev`" is two facts together: the process was started by `borgo dev`, and the build it reads was a dev build, which alone writes the leave into `.borgo/images.json`. `BORGO_DEV=1` in the environment of a production build opens nothing. A production server does not fetch from itself: the line is not honoured, with a line in the log at boot saying so, and a name that merely resolves to this machine is refused in both.

A picture of a site the app does not list is still an `<img>` with its own `width` and `height`, which is enough for it not to move the page; the page's [Content-Security-Policy](security.md#a-pages-own-sources) has to allow its origin:

```tsx
export const Avatar = ({ url }: { url: string }) => <img src={url} width={48} height={48} alt="" loading="lazy" decoding="async" />;
```

`borgo export` writes no `/_image` address a static host could answer: a page with a picture named at run time is for a served app.

## Security and export

Every file is served from the app's own origin under `img-src 'self'`, and the blur is a `data:` URL under `img-src data:`, both in the default [Content-Security-Policy](security.md#content-security-policy). A policy of your own keeps working if it allows both; without `data:`, the blur is not drawn and the image still is.

`borgo export` writes the same pictures into every page and copies the files with the rest of `public/assets` into `dist/site`: a static host can serve all of `/assets/` with a year of `Cache-Control`.

Behind a CDN, [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) writes every file `<Image>` names under the CDN's origin, on the server and in the browser alike.

## In development

`borgo dev` rebuilds when a file of `images/` changes, and a page showing it reloads with the new sizes; the first build after adding a large photo takes the seconds above, and every one after it reads the cache. A server started with `borgo start` reads the build once at boot: rebuild and restart it.

## Limits

- **Sizes for every image of the folder.** The build does not know which ones a page uses; an image nobody imports is still made and published. Keep in `images/` what the app shows.
- **Settings by folder, not by image.** The ladder and the qualities are set for all of `images/` and for each folder of it in [`images.ts`](#the-widths-and-the-qualities); an image that needs its own goes in a folder of its own.
- **An animation is a GIF or a WebP, within limits.** At most 1000 frames, 100 million pixels over its frames and 300 seconds, and only with sharp; there is no animated AVIF and no animated PNG. Past that it is a video, served from `public/`. The animations one build makes are 2 billion pixels over their frames together, or `animationBudget`.
- **Art direction is by media condition.** One condition per entry, at most 8 entries; there is no choice by the container's width, which a `<picture>` cannot make.
- **A picture of another site is fetched by the list, not by a signature.** Whoever can reach `/_image` can ask for any address `runtime.remote` allows; there is no per-address signature, so the list is the whole of the permission. Nothing is fetched with the visitor's credentials or the app's, through a proxy, or from a private network - a CMS on the same private network as the app is not reachable by `/_image`; serve its pictures from a [store](storage.md#pictures-of-the-store). An animated picture of another site is its first frame.
- **A crop is the build's, by folder.** There is none per import, and `/_image` cuts nothing: a picture named at run time is placed in its box by `focus`, and downloaded whole.
- **The front holds up to 64 MiB of the build's hashed outputs in memory**: the chunks, stylesheets and fonts first, then the images in the order of their names. Past that, files are served from disk, still for a year, so an app with many large images serves some of them from disk - never its code.

# Images

What this covers: the photographs and pictures an app shows. You put them in `images/` at the app root and import them where they are shown; the build makes each one at a ladder of widths in AVIF, WebP and its own kind, under content-hashed names, and `<Image>` renders them as one `<picture>` the browser picks from - with the box reserved so nothing moves when the bytes arrive, lazy below the fold, and fetched first when it is the page's main image. Rendered, zero-JS and `borgo export` pages alike. New in 1.3: the job `next/image` does in Next.js, done when the app is built rather than when a visitor asks - and, from 1.4, for a picture known only at run time, by the go front when it is first asked for.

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
| `src` | An image imported from `images/`, or a string naming a picture resized at run time: see [a picture named at run time](#a-picture-named-at-run-time). | required |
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
- **Strip it.** No output keeps the original's metadata: no EXIF, so no GPS position, camera or date; no XMP; no colour profile - the pixels are converted to sRGB. (Made [without sharp](#the-encoder), a file keeps its colour profile, and its colours with it.)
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

The settings are part of the key each image is cached under, with the image's bytes and the encoder's version: changing a quality makes again the images it applies to on the next build, and only those. Each width is three files per image, and a smaller ladder is fewer files and a faster first build; a width between two steps is served the next one up, so a ladder with wide gaps sends a screen more pixels than it shows.

The settings are the build's, for every image they reach. There is no setting per import and none per request: a page that needs one image at another quality puts it in a folder of its own.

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

Only a file of `images/`. An image imported from anywhere else - beside its page, from `public/`, from a package - stops the build, naming the file and where it goes, as does an `.svg`, a `.gif` or an icon: those are served as they are from `public/` and named by their URL, `<img src="/logo.svg" width={28} height={28} alt="">`. A hidden file in `images/` is skipped. A symbolic link there stops the build: whatever it points at would be published as one of the app's images.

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

`src` is a string of one of three shapes, and nothing else:

| `src` | The picture |
| --- | --- |
| `"/photos/pier.jpg"` | a file of `public/`, by its address, that the front serves as itself |
| `"images/team/ada.jpg"` | a file of the app's `images/` folder, by its path from the app root |
| `"store:avatars/0f3a"` | a key of the store the Go side hands to [`borgo.ServeImagesFrom`](storage.md#pictures-of-the-store) |

An address of another site is refused where `<Image>` is written, and by `/_image`: the endpoint fetches nothing from anywhere, so it is no proxy and reaches nothing the app did not put there.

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
go get github.com/LuigiDavideMicca/borgo/imagecodec@latest
```

```go no-check
import _ "github.com/LuigiDavideMicca/borgo/imagecodec"
```

It runs libavif with aom, and libwebp, compiled to WebAssembly inside the Go binary (by way of `github.com/gen2brain/avif` and `github.com/gen2brain/webp` on wazero): no cgo, no shared library, nothing installed in the container, and the binary is still one static file. That is the trade-off it was chosen for over sharp or libvips in the runtime image, and it costs time and memory: measured on a laptop, a 640-pixel AVIF takes under a second, a 1280-pixel one 2 to 4 seconds and a WebP about 2, and an encode holds up to a few hundred megabytes while it runs; the binary grows by about 12 MB. Each size is made once and kept, so a visitor waits once. In a small container list `formats: ["webp"]`, or `[]` for the fallback alone, and the codec package need not be imported. The libraries would otherwise use a libavif or libwebp of the host when one is installed, which links the binary to the C library: `borgo build`, `borgo dev` and `borgo export` compile with `-tags nodynamic`, added to the tags `GOFLAGS` names, and a binary built otherwise says so in a line at boot.

**What it brings into the app.** borgo's own module requires nothing outside the standard library but `golang.org/x/image`. The codecs are third-party code, and live in their own module for that reason: `imagecodec` requires `github.com/gen2brain/avif` and `github.com/gen2brain/webp` (MIT, one maintainer), which embed WebAssembly builds of libavif, aom, dav1d and libwebp (BSD), and `github.com/tetratelabs/wazero` (Apache-2.0) to run them, with `github.com/ebitengine/purego` and `golang.org/x/sys` behind. An app that does not import it has none of that in its module graph. Each is pinned to an exact version in `imagecodec/go.mod`, a bump is a release of borgo's and not a range that moves, the sums are verified (`go mod verify`), and CI runs `govulncheck` on the module every week beside borgo's own. A hostile picture is decoded inside the WebAssembly sandbox, where a fault in the C code reaches the module's memory and not the process's - but the WebAssembly is a binary built by the libraries' maintainer, and taking the module is trusting that build. An app that would rather not lists no `formats` and serves the fallback, or registers encoders of its own with `borgo.RegisterImageEncoder`.

A format of `formats` with no encoder in the binary refuses the boot, naming the import; so does `ServeImagesFrom` in an app whose `images.ts` turns runtime images off. `borgo.RegisterImageEncoder` registers an encoder of the app's own instead.

### A picture from another site

`/_image` never fetches one. A picture of another site is an `<img>` with its own `width` and `height`, which is enough for it not to move the page:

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
- **Still images.** An animated GIF or WebP is refused: serve it from `public/`, or as a video.
- **No art direction.** One image per `<Image>`; a different crop for a phone is a second image and a `<picture>` of your own.
- **No crop, no focal point.** The files keep the image's proportions; `object-fit` and `object-position` in CSS crop the box.
- **The front holds up to 64 MiB of the build's hashed outputs in memory**: the chunks, stylesheets and fonts first, then the images in the order of their names. Past that, files are served from disk, still for a year, so an app with many large images serves some of them from disk - never its code.

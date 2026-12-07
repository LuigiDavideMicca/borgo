# Fonts

What this covers: the typefaces an app serves itself. You put the font files in the app and declare each family once in `fonts.ts`; the build copies the files under content-hashed names, writes their `@font-face` rules, fits a fallback face to each font so the page does not move when the font arrives, and puts the preloads and the stylesheet in the head of every document - rendered, zero-JS, error page and `borgo export` alike. No request leaves for Google or any other host when the page loads. New in 1.3 and [provisional](api-stability.md#what-the-promise-does-not-cover): the job `next/font` does in Next.js.

## Declaring a family

A file at the app root, beside `index.html`:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

export const sans = defineFont({
  family: "Inter",
  variable: "--font-sans",
  src: [
    { path: "fonts/inter-latin-400-normal.woff2", weight: 400, preload: true },
    { path: "fonts/inter-latin-700-normal.woff2", weight: 700 },
  ],
  fallback: ["system-ui", "sans-serif"],
});
```

Every export that `defineFont` returned is a family the app serves; anything else the file exports is ignored. A declaration takes:

| Field | What it is | Default |
| --- | --- | --- |
| `family` | The name the rules give the font: letters, digits, spaces, `-` and `_`. | required |
| `src` | One entry per file: `path`, relative to the app root; `weight`, `400` or a range `"100 900"` for a variable font; `style`, `"normal"` or `"italic"`; `unicodeRange`, for a family split in subsets; `preload`, overriding the family's. | at least one |
| `display` | `font-display`: `auto`, `block`, `swap`, `fallback` or `optional`. | `"swap"` |
| `preload` | A `<link rel="preload">` for every file of the family that does not say otherwise. | `false` |
| `fallback` | What follows the fitted face in the stack: system families and the generic one. | the generic family of `adjustFallback` |
| `adjustFallback` | The system face [fitted to the font](#the-fallback-face): `"Arial"`, `"Times New Roman"`, `"Courier New"`, or `false` for none. | `"Courier New"` if `fallback` names `monospace`, `"Times New Roman"` if it names `serif`, else `"Arial"` |
| `variable` | The custom property that holds the stack. | `--font-` and the family in lowercase, `--font-inter` |

`defineFont` refuses a malformed declaration where it is written - a family with a quote in it, a weight of `450.5`, two files for the same weight, style and range - since each of these names is written into a stylesheet and the head of every page. The build refuses the rest, naming the export and the file: a path that does not exist, and [a path or a file that is not a font](#what-a-path-may-name).

## Using it

`defineFont` returns what a page needs to use the family, and nothing it would have to fetch:

```tsx
import { sans } from "@/fonts";

export default function About() {
  return <main className={sans.className}>set in Inter</main>;
}
```

- `className` sets `font-family` to the stack: `font-sans` here, the variable's name without its dashes.
- `style` is `{ fontFamily }`, the same stack, for an element's `style`.
- `variable` is the custom property the build sets on `:root`, so a stylesheet uses it by name, with no import: `body { font-family: var(--font-sans); }`.

The stack is the family, then its fitted fallback, then `fallback`: `'Inter', 'Inter Fallback', system-ui, sans-serif`.

**With Tailwind.** Tailwind v4 reads its font utilities from theme variables of the same names. Call the variable `--font-sans` (or `--font-serif`, `--font-mono`, or a name of your own declared in `@theme`) and `font-sans` uses the font: the build's `:root` rule is outside any cascade layer, so it wins over the default Tailwind writes in its `theme` layer, whatever order the two stylesheets load in.

## What the build does

`borgo build`, `borgo dev` and `borgo export` read `fonts.ts` in a process of their own, like `redirects.ts`, and for each family:

- **Copy the files.** Each is read, checked to be the font its extension says, and written to `public/assets` as its name and the hash of its bytes: `inter-latin-400-normal-qg9609ia.woff2`. A changed file is a new address, so the old one can be cached forever: like every other output of the build, it is served `public, max-age=31536000, immutable` for as long as the bytes on disk are the ones the build recorded, with its type, `font/woff2`, `font/woff`, `font/ttf` or `font/otf`.
- **Write the rules.** One stylesheet for all the families, `fonts-<hash>.css`: an `@font-face` per file, the fallback face, the custom property on `:root` and the class.
- **Link them.** Before the `</head>` of `index.html`, in every document the server renders and every file `borgo export` writes: a preload per file marked `preload`, then the stylesheet.

```html
<link rel="preload" href="/assets/inter-latin-400-normal-qg9609ia.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/fonts-h32iy5uu.css">
```

`crossorigin` is there on the same origin too: a browser fetches a font in CORS mode, and a preload made without it is a download the font then makes again.

The build's own record of its outputs lists the fonts, so what holds for a chunk holds for them: a `borgo start` that finds one missing from `public/assets`, or of another length than recorded, builds before it serves; the next build deletes the files of a font you removed; and the service worker's [precache list](pwa.md) carries them. Without a `fonts.ts`, none of this happens and nothing is added to a page.

## The fallback face

With `font-display: swap` the text is shown at once in a fallback, and redrawn in the font when it arrives. The two do not take the same room: a line of Inter at 20px is about 7% wider than the same line in Arial, and its line box is a pixel or more taller, so when the font lands the lines rewrap, the paragraphs grow, and everything below them moves. That is a layout shift, and it counts against the page's [CLS](https://web.dev/articles/cls).

The build closes the gap. Beside the font it writes a second face that is a system font made to measure like it:

```css
@font-face {
  font-family: 'Inter Fallback';
  src: local('Arial'), local('ArialMT'), local('Liberation Sans'), local('Arimo');
  ascent-override: 89.78%;
  descent-override: 22.36%;
  line-gap-override: 0.00%;
  size-adjust: 107.90%;
}
```

The numbers come from the font file itself. The build reads its `head`, `hhea`, `OS/2`, `cmap` and `hmtx` tables - from a `.ttf` or `.otf`, a `.woff` after inflating them, a `.woff2` after decompressing its brotli stream - and takes:

- the units per em, and the ascent, descent and line gap of `hhea`, the metrics the browser lays a line out with;
- the average advance of a line of lowercase English, `aaabcdeeeefghiiijklmnnoopqrrssttuvwxyz` with six spaces, each glyph looked up in the font's character map. A font that does not cover those letters is measured by the `xAvgCharWidth` of its `OS/2` table instead.

Then `size-adjust` is the ratio of the font's average width per em to the system face's, measured the same way, so a line of the fallback is as long as a line of the font; and each override is the font's own value over its em scaled by that ratio, so the line box is the font's. The system faces are measured once, from the files Windows ships: Arial, Times New Roman and Courier New. A Linux desktop has none of them and has their metric twins, Liberation and the Croscore fonts, which take the same room glyph for glyph, so the face names those too. A browser that finds none of them skips the fitted face, and the stack goes on to `fallback`, unfitted.

The face is fitted to one file of the family: the upright whose weight is nearest 400, which is what most of a page is set in. A bold heading or an italic line still moves a little when its own file arrives. A variable font is measured at its default instance.

`adjustFallback: false` writes no fitted face; `display: "optional"` with a preload is the other way to never see a swap, at the price of the font not being used on a first visit that loads it too slowly.

## Preload

A preload makes the browser fetch the file with the document instead of after the stylesheet that names it has been read and a node has been found that uses it. It is worth it for the one or two files the first screen is set in, and a waste for the rest: every preloaded file is downloaded on every page, used or not, and competes with the page for the connection. So `preload` is off unless you ask, and a family that preloads can turn it off file by file:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

export const serif = defineFont({
  family: "Literata",
  preload: true,
  src: [
    { path: "fonts/literata-latin-400-normal.woff2", weight: 400 },
    { path: "fonts/literata-latin-400-italic.woff2", weight: 400, style: "italic", preload: false },
  ],
  fallback: ["Georgia", "serif"],
});
```

## Subsets

A font that covers many scripts is often published in one file per subset, each with the range of characters it holds. Declare each file with its `unicodeRange` - these two are the ranges Fontsource publishes for Inter - and the browser downloads only the subsets a page's text uses:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

export const sans = defineFont({
  family: "Inter",
  src: [
    { path: "fonts/inter-latin-400-normal.woff2", unicodeRange: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD", preload: true },
    { path: "fonts/inter-latin-ext-400-normal.woff2", unicodeRange: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF" },
  ],
});
```

borgo does not cut a font into subsets itself: that takes a font toolchain, and the files you get from the sources below already come cut, with their ranges in the CSS that ships beside them.

## Where the files come from

A font is software with a licence, and the ones Google Fonts serves are almost all under the [SIL Open Font License](https://openfontlicense.org), which lets you copy the files into your app and serve them, as long as the licence travels with them. Keep its text beside the files - `fonts/OFL.txt` - and do not sell the font on its own.

- **Fontsource.** Every Google font, and some others, as an npm package: `bun add -d @fontsource/inter`, then copy `node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2` and its `LICENSE` into `fonts/`. The package's `400.css` lists each subset's file with its `unicode-range`. A `path` may also point into `node_modules` directly, if the package is in `dependencies` where your production build runs.
- **The font's own repository.** Most Google fonts are developed on GitHub, and [google/fonts](https://github.com/google/fonts) has every one, with its licence, under `ofl/<name>/` - variable `.ttf` files, which you can serve as they are or convert to `.woff2`, a third of the size, with `woff2_compress` from [google/woff2](https://github.com/google/woff2).
- **google-webfonts-helper.** A site that packs the `.woff2` files of a Google font in the weights and subsets you pick, with the CSS for them.

Once, at development time, by you: nothing in borgo fetches a font. [Recipes](recipes.md#fonts-from-google-fonts-served-by-the-app) has the whole move from `next/font/google`.

## What a path may name

Whatever `path` names is copied into `public/assets` and served to anyone, so the build refuses a path that is absolute, that has a `.` or `..` segment, a backslash, a colon or a control character, that names a hidden file or directory, that has a spelling Windows reads as another name - a short name like `PRIVAT~1`, a segment ending in a dot or a space, a device name like `con` or `nul` - or that points into `public/assets`, which is the build's own output; and it refuses a file that is not a `.woff2`, `.woff`, `.ttf` or `.otf`, that is empty or larger than 32 MiB, or that is not a whole font: of the format its extension says, with glyphs, with every byte of it inside a table, a header or its metadata, padding aside, every compressed stream in it exactly as long as it says, and no private data block - so a key pasted at the end of a font file is refused, not published with it. A symbolic link is followed, since a package manager links packages into `node_modules`; what it points at still has to be a font, so a link to a key or an `.env` is refused like the file itself would be. The check is of the file's structure, not of what its parts say: a font someone built on purpose to carry other bytes - in a table of its own, in its metadata, in a block of its compressed stream that decoders skip - is a font. It stops the mistake, a key pasted into the wrong file, not a file crafted to get past it; `fonts.ts` is code you run at build anyway.

## Security and export

The fonts come from the app's own origin, which the default [Content-Security-Policy](security.md#content-security-policy) already allows: `font-src 'self'` for the files, `style-src 'self'` for their stylesheet. The links carry no nonce and need none. A policy of your own keeps working as long as it allows `'self'` for both.

`borgo export` writes the same links into every file and copies the fonts with the rest of `public/assets` into `dist/site`. A static host serves them with whatever caching you configure there: their names change with their bytes, so `/assets/*` can be cached for a year.

## In development

`borgo dev` restarts the render service when `fonts.ts` or a font file changes, and the page reloads with the new rules. A server started with `borgo start` reads the build once at boot, as with every other asset: rebuild and restart it.

## Limits

- **One fitted face per family**, measured on the upright nearest 400: the other weights and the italics are not fitted to their own files.
- **The metrics are `hhea`'s.** A font whose `OS/2` typographic metrics differ and that asks for them (`USE_TYPO_METRICS`) is laid out by some browsers with those, and its fitted face is then off by the difference.
- **No subsetting, no conversion.** The build serves the files you give it; a `.ttf` is served as it is, uncompressed, where its `.woff2` would be a third of the size.
- **No font from a URL.** `path` is a file of the app. A family loaded from a CSS URL of another host is a request at runtime, which is what this exists to avoid.
- **The class is the variable's name.** `variable: "--font-sans"` is also the class `font-sans`; a class of your own of the same name meets it in the cascade.
- **`index.html` needs a `</head>`.** The links go in before it; a shell without one gets no fonts, and the server says so when it boots.

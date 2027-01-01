# Fonts

What this covers: the typefaces an app serves itself. You put the font files in the app and declare each family once in `fonts.ts`; the build copies the files under content-hashed names, writes their `@font-face` rules, fits a fallback face to each font so the page does not move when the font arrives, and puts the preloads and the stylesheet in the head of every document - rendered, zero-JS, error page and `borgo export` alike. No request leaves for Google or any other host when the page loads. New in 1.3: the job `next/font` does in Next.js.

## Downloading a font

`borgo font add` gets a family from [Fontsource](https://fontsource.org) - every Google font and a few hundred others - and does what the rest of this page describes by hand: the files into `fonts/<family>/`, the licence beside them, and a `defineFont` export at the end of `fonts.ts`, which it creates if there is none.

```bash
bunx borgo font add Inter --variable --font-sans --preload
```

```text
  ⌂ borgo v1.3.0 font

  Inter 5.3.1 · sans-serif · OFL-1.1 · @fontsource-variable/inter

  ✓ fonts/inter/inter-latin-wght-normal.woff2    47.1 kB  100-900 variable normal latin preload
  ✓ fonts/inter/LICENSE.txt                       4.4 kB  OFL-1.1, keep it beside the files
  ✓ fonts.ts                                              created: export const inter

  use it
    import { inter } from "@/fonts";   className={inter.className}
    body { font-family: var(--font-sans); }

  downloaded once, now: the files are the app's, commit them. The build serves them and fetches nothing.
```

and `fonts.ts` holds:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

// Inter 5.3.1 from Fontsource (@fontsource-variable/inter), OFL-1.1: fonts/inter/LICENSE.txt
export const inter = defineFont({
  family: "Inter",
  variable: "--font-sans",
  src: [
    { path: "fonts/inter/inter-latin-wght-normal.woff2", weight: "100 900", unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", preload: true },
  ],
  fallback: ["sans-serif"],
});
```

The family is its name as Fontsource lists it, quoted or not: `borgo font add IBM Plex Sans` works, and a name it does not know is answered with the ones it might have been - `Interr` with `Inter`.

| Option | What it picks | Default |
| --- | --- | --- |
| `--weights 400,700` | One file per weight. `variable` is the variable font: one file per style and subset for every weight, declared with the range of its weight axis. | the variable font when the family has one, else the weight nearest 400 |
| `--card-weights 400,700` | New in 1.4. The static files a [social card](social-cards.md) draws the family with, one per weight, style and subset, from `@fontsource/<id>`, declared as [`card`](#the-files-of-a-card). A card cannot draw a variable font at any weight but its default: name the weights its cards ask for. | none |
| `--styles normal,italic` | One file per style. | `normal` |
| `--subsets latin,latin-ext` | One file per subset, each declared with its [`unicodeRange`](#subsets). | the family's own default, `latin` for most |
| `--preload` | Marks one file [`preload`](#preload): the upright nearest 400 of the first subset, the one most of a first screen is set in. | none |
| `--variable --font-sans` | The custom property, and so the class. | `--font-` and the family |
| `--name sans` | The name of the export. | the family in camelCase, `ibmPlexSans` |
| `--dir fonts` | The folder; each family goes in a folder of its own inside it. Not in `node_modules`, `dist` or `public/assets`, which an install or a build replaces. | `fonts` |
| `--force` | Replaces a file already there with other bytes, which is refused otherwise. | off |

`fonts.ts` is edited only when borgo can read all of it: imports from `borgo-framework`, comments, and declarations written `export const name = defineFont({ ... })` whose argument is plain data - strings, numbers, `true` and `false`, arrays and objects of them - which is what the command writes and what the examples on this page are. Such a file has nothing that could use a name, run when it loads or change meaning when a declaration comes or goes. The declaration goes at the end, with an import of `defineFont` at the top if the file has none, and the rest stays as it was, its line endings included, but for blank lines at its end; before it is written, the new file is read the way the build reads it, and it must give the families it gave before and the new one. A `fonts.ts` with anything else in it - other code, other imports, a type, a value computed rather than written - is not edited: the files are still downloaded, `fonts.ts` is left untouched, and the declaration is printed to paste where you want it. So is one that does not parse, does not load or is not UTF-8. A family `fonts.ts` already declares, however it spells it, a name it already uses for something else, or a custom property another family has, is refused before anything is downloaded: `--name` gives the export another name, `--variable` the font another property. The files and `fonts.ts` are written together: if one cannot be, none is, and what was there before is put back.

The other three:

- `borgo font search <query>` lists the families whose name holds the query, or of a category - `borgo font search mono`, `borgo font search serif` - with their weights, whether they come variable, their subsets and their licence.
- `borgo font list` lists the families of `fonts.ts`, each file with its size or as missing, and the licence beside them, or a warning that there is none.
- `borgo font remove <family>` takes the family's export out of `fonts.ts` and deletes its files, and its folder when only the licence is left in it. It reads `fonts.ts` as the build does, so the files are the ones the declaration names however it names them, and a file another family names, in any spelling, is kept; so are the files with `--keep-files`. It edits the same `fonts.ts` that `add` does, one of imports, comments and declarations of data, and keeps the edit only if the build reads every other family from the result as before; any other file it leaves to you, saying so. A `fonts.ts` that exports no font fails the build, so taking out the last one deletes the file, which has only imports and comments left in it. A file it cannot delete - held open by another program - stops the removal with nothing changed.

### A font from an address

New in 2.0. A font that is not on Fontsource - a foundry's file, a typeface your company licensed - is downloaded the same way, once, by you, from the address of the file:

```bash
bunx borgo font add "Acme Sans" --url https://fonts.acme.example/acme-sans-variable.woff2 --weight 100-900 --variable --font-sans --preload
```

It writes the file to `fonts/acme-sans/acme-sans-variable.woff2`, a `defineFont` export at the end of `fonts.ts` under the same rules as above, and a line in `fonts.lock.json` at the app root:

```json
{
  "version": 1,
  "files": {
    "fonts/acme-sans/acme-sans-variable.woff2": {
      "url": "https://fonts.acme.example/acme-sans-variable.woff2",
      "sha256": "9f2c…",
      "size": 48212
    }
  }
}
```

Commit all three. From then on the font is a file of the app like any other: `borgo build`, `borgo dev` and `borgo export` read it from the disk and ask nobody. What the lock adds is that **every build checks the file against the sum**: a file that is no longer the bytes that were downloaded stops the build, with both sums and the address ([BORGO_E4123](errors.md#borgo_e4123)); `--force` downloads again and pins the new bytes when the change is meant. `borgo font remove` takes the line out with the file.

| Option | What it says | Default |
| --- | --- | --- |
| `--url https://…` | The address of one font file: a `.woff2`, `.woff`, `.ttf` or `.otf`. Not a stylesheet: the address a font service gives for a `<link>` is CSS, and is refused as one. | required |
| `--weight 400`, `--weight 100-900` | The weight the file is, or the range of a variable font. | `400` |
| `--style italic` | The style the file is. | `normal` |
| `--preload`, `--variable`, `--name`, `--dir`, `--force` | As above. | |
| `--allow-loopback` | Lets the address be this machine, and plain `http` there: for a file served by a tool of your own, and for tests. | off |

One file per command. A second file of a family that `fonts.ts` already declares - its bold, its italic - is downloaded and pinned, and the line to add to the family's `src` is printed. No licence comes with a file fetched this way: read the one it is under, and keep its text beside the file.

**What it trusts.** Nothing but the address being the one you typed. Only `https`. An address with a name and a password in it is refused, and so is the query when the address is written down: the lock and `fonts.ts` keep the address without it, since a query is where a download token goes and both files are committed. The host is held to the public internet **by the addresses its name resolves to**, every one of them, not by how it is spelled: this machine, a private network (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), a carrier's shared range, link-local addresses - `169.254.169.254`, where a cloud keeps its credentials - and an IPv4 address wrapped in an IPv6 one are each refused before a request is made ([BORGO_E4125](errors.md#borgo_e4125)). At most three redirects are followed, each held to the same rules as the first address. The answer is dropped past 8 MiB and after 30 seconds, is taken for what its bytes are and never for what its address ends in or its `Content-Type` says, and is read by the build's own check of a font file before a byte is written: a page, a stylesheet, half a font, a font with bytes after its last table, a collection - nothing is written, no file, no lock, no `fonts.ts` ([BORGO_E4126](errors.md#borgo_e4126)). Nothing downloaded is run.

**The connection goes to the address that was checked.** The name is resolved once for each address in the chain, by the command itself, and the socket is opened to the first of the addresses it checked - every one of them was - with the name sent as the host and, over HTTPS, as the name the certificate must carry. Nothing resolves the name a second time, so a name server that answers a public address to the check and a private one a moment later (DNS rebinding) is never asked the second question.

**No proxy of the environment is used.** `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY` are not read by this command: a proxy would resolve the name itself, where the check of the address does not reach, and would see the address with its token. On a network that reaches the outside through a proxy alone the download fails with `could not reach` ([`BORGO_E4126`](errors.md#borgo_e4126)): fetch the file with a tool of yours and copy it into `fonts/`, where the build checks it like any other. The catalogue download of `borgo font add <family>`, to its two fixed hosts, is made by `fetch` and does follow those variables.

**When it runs.** Only when you run it. `borgo build`, `borgo dev`, `borgo export` and the server never fetch a font, or anything else: the files are the app's from then on, committed with it, and a build on a machine with no network gives the same output.

**What it trusts.** Two hosts, over HTTPS, and no other: `api.fontsource.org` for the catalogue, and `cdn.jsdelivr.net` for the files and the licence of the npm packages `@fontsource/<family>` and `@fontsource-variable/<family>` at one version, the same for all of them. It follows no redirect, takes at most 8 MiB a file, 64 MiB a family and 256 KiB a licence, and gives each request 30 seconds. Every name that becomes part of a path is held to letters, digits and dashes, and the path to [the rules of the build](#what-a-path-may-name); every file is read by the same check as the build before any is written, and if one fails nothing is written - no file, no licence, no `fonts.ts`. Nothing it downloads is run. Behind a proxy, set `HTTPS_PROXY`; offline, the command says so, and the files can still be [had by hand](#where-the-files-come-from).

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
| `subset` | New in 2.0. The characters every file of the family is [cut to](#cutting-a-font-to-its-characters) at build: a unicode-range, `"U+0020-007E, U+00A0"`, or `{ ranges, text }`. An entry of `src` may set its own. | none: the whole file |
| `convert` | New in 2.0. `false` serves a `.ttf`, `.otf` or `.woff` [as it is](#conversion) rather than as the woff2 the build makes of it. An entry of `src` may set its own. | `true` |
| `card` | New in 1.4. The files a [social card](social-cards.md) draws the family with, in place of `src`: one entry per file, `path`, `weight` - one number, never a range - and `style`. Never served to a browser. | `src` |

`defineFont` refuses a malformed declaration where it is written - a family with a quote in it, a weight of `450.5`, two files for the same weight, style and range - since each of these names is written into a stylesheet and the head of every page. The build refuses the rest, naming the export and the file: a path that does not exist, and [a path or a file that is not a font](#what-a-path-may-name).

### The files of a card

A [social card](social-cards.md) is drawn by satori, which reads a variable font at its default instance only: Newsreader's is its regular, so a title asked at `fontWeight: 700` comes out regular made heavier, and Fraunces's is a heavy one, so the same title comes out heavier than asked. `card` names static files for the card instead, each at its weight, and the card is drawn in the one nearest the weight it asks for, by the rule a browser applies to `@font-face`: past 500 the heavier first, under 400 the lighter first.

```ts no-check
// fonts.ts
import { defineFont } from "borgo-framework";

export const serif = defineFont({
  family: "Newsreader",
  src: [{ path: "fonts/newsreader/newsreader-latin-wght-normal.woff2", weight: "200 800" }],
  card: [
    { path: "fonts/newsreader/newsreader-latin-400-normal.woff2", weight: 400 },
    { path: "fonts/newsreader/newsreader-latin-700-normal.woff2", weight: 700 },
  ],
  fallback: ["serif"],
});
```

`borgo font add Newsreader --card-weights 400,700` downloads them and writes the lines. The pages still get `src`: the card files are read by the render service from the app, never copied into `public/assets`. The build refuses a card file that does not exist, is not a font, or is a variable one - which is the mistake `card` is there to undo. A family without `card` is drawn from `src`, as in 1.3: right for static files, and for a variable one only at its default weight.

## Using it

`defineFont` returns what a page needs to use the family, and nothing it would have to fetch:

```tsx
import { sans } from "@/fonts";

export const hydrate = false; // a font needs no code in the browser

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

- **Copy the files.** Each is read, checked to be the font its extension says, and written to `public/assets` as its name and the hash of its bytes: `inter-latin-400-normal-qg9609ia.woff2`. A `.woff2` is copied as it is; since 2.0 a `.ttf`, `.otf` or `.woff` is [written as a woff2](#conversion), and a file with a `subset` is [cut to it](#cutting-a-font-to-its-characters). A changed file is a new address, so the old one can be cached forever: like every other output of the build, it is served `public, max-age=31536000, immutable` for as long as the bytes on disk are the ones the build recorded, with its type, `font/woff2`, `font/woff`, `font/ttf` or `font/otf`.
- **Write the rules.** One stylesheet for all the families, `fonts-<hash>.css`: an `@font-face` per file, the fallback face, the custom property on `:root` and the class.
- **Link them.** Before the `</head>` of `index.html`, in every document the server renders and every file `borgo export` writes: a preload per file marked `preload`, then the stylesheet.

```html
<link rel="preload" href="/assets/inter-latin-400-normal-qg9609ia.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/fonts-h32iy5uu.css">
```

`crossorigin` is there on the same origin too: a browser fetches a font in CORS mode, and a preload made without it is a download the font then makes again.

The build's own record of its outputs lists the fonts, so what holds for a chunk holds for them: a `borgo start` that finds one missing from `public/assets`, or of another length than recorded, builds before it serves; the next build deletes the files of a font you removed; and the service worker's [precache list](pwa.md) carries them. Without a `fonts.ts`, none of this happens and nothing is added to a page.

## Conversion

New in 2.0. A `.woff2` is a third of the size of the `.ttf` it was made from, and every browser that reads `@font-face` at all reads it. So the build no longer serves a `.ttf`, an `.otf` or a `.woff` as it found it: it writes the same font as a woff2 and names that in the stylesheet and the preload.

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

export const brand = defineFont({
  family: "Acme Sans",
  src: [
    { path: "fonts/acme/AcmeSans-Regular.ttf", weight: 400 },
    // served as the file it is
    { path: "fonts/acme/AcmeSans-Bold.ttf", weight: 700, convert: false },
  ],
});
```

```css
@font-face{font-family:'Acme Sans';font-style:normal;font-weight:400;font-display:swap;src:url(/assets/acmesans-regular-1k2m9x0c.woff2) format('woff2')}
@font-face{font-family:'Acme Sans';font-style:normal;font-weight:700;font-display:swap;src:url(/assets/acmesans-bold-8d3hq0zp.ttf) format('truetype')}
```

**What it is.** The font's own tables, byte for byte, in the woff2 container: one brotli stream at its highest setting, with the glyphs stored whole - the format's optional repacking of the glyph table is not applied, which costs about a tenth against a file made by `woff2_compress`: Inter's Latin regular is 68 kB as a `.ttf` and 26.9 kB as the build writes it, and the tables of the 23.7 kB `.woff2` Fontsource publishes come to 26.3 kB written by the build. No hint, no glyph, no feature and no name is dropped. A signature table (`DSIG`) is left out, since it signed other bytes. Nothing is installed for it: the compressor is Bun's.

**What checks it.** Every woff2 the build makes is read back by the same reader every font file is held to before it is published, and a file that does not read back stops the build ([BORGO_E4120](errors.md#borgo_e4120)). The tests decode what was encoded and compare every table, and the outputs for the fonts of the test suite were loaded in Chromium beside their originals and drawn to the same pixels.

**What it costs.** Tens of milliseconds for a file of one script, the first time; the result is kept in `.borgo/cache/fonts` under the hash of the file's bytes, read again only if it still hashes to what was recorded, and removed when the app no longer names the font. `rm -rf .borgo/cache/fonts` makes every one again.

**When to turn it off.** `convert: false`, on a family or on one entry, when something of yours names the file by its type or extension: a preload you wrote by hand, a rule of a proxy. A [card's files](#the-files-of-a-card) are never converted: they are read by the card renderer, not served.

## Cutting a font to its characters

New in 2.0. `subset` cuts a file to the characters you name, at build, and writes the `unicode-range` of what is left:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

// the whole family in basic Latin, and the display face in the letters of the logo alone
export const sans = defineFont({
  family: "Inter",
  subset: "U+0020-007E, U+00A0-00FF, U+2010-2027",
  src: [{ path: "fonts/inter/inter-latin-wght-normal.woff2", weight: "100 900" }],
});

export const logo = defineFont({
  family: "Fraunces",
  variable: "--font-logo",
  src: [{ path: "fonts/fraunces/fraunces-latin-900-normal.woff2", weight: 900, subset: { text: "borgo" } }],
  fallback: ["serif"],
});
```

A subset is a unicode-range as CSS writes it, or an object of `ranges` and `text` together; an entry's own replaces the family's. With a `unicodeRange` on the same entry, the file is cut to the characters of both. The face's `unicode-range` is then exactly the characters asked for **that the font has** - one it lacks is not claimed, so the browser asks the next font of the stack for it - and a subset that names none of the font's characters stops the build ([BORGO_E4121](errors.md#borgo_e4121)). The result is always a woff2.

**How it cuts.** Every glyph keeps its number. The glyphs that are not kept are emptied rather than removed, so every table that names glyphs by number - kerning and positioning, the classes, the widths of a variable font - stays true without being rewritten. Kept: the glyph of each character; the parts a composite glyph is drawn from; and every glyph a kept one can turn into by a substitution of the font, whatever script, language or feature asks for it - ligatures whose letters are all kept, alternates, small capitals, the figures of `tnum`. That last set is wider than a page will reach, on purpose: the build keeps a glyph it could have dropped rather than drop one a `font-feature-settings` of yours would ask for. In a variable font the variations of the emptied glyphs go with them. The character map is written again with the kept characters alone, and the names of the glyphs, which a browser never reads, are left out.

**What to expect.** Because the positioning and substitution tables are kept whole, a subset saves the outlines and not the rest. Measured on Inter's Latin regular, 23.7 kB as published: cut to the five letters of `borgo` it is 10.3 kB, to the 26 capitals 11.7 kB, and to printable ASCII 19.1 kB - a small saving on a file that was already cut to one script, and a large one on a file that came whole, with every script in it. A tool that rewrites those tables (`pyftsubset`, `hb-subset`) cuts deeper; the files it writes are declared as they are, with their `unicodeRange`. The same cut for the same file is read from `.borgo/cache/fonts`.

**What it refuses.** A font is cut only when every way one of its glyphs can reach the screen is followed. A file with CFF outlines (most `.otf`), a colour or bitmap font, one that substitutes through AAT or Graphite tables, one with a `MATH` table, or a substitution of a kind the build does not read stops the build and says which ([BORGO_E4122](errors.md#borgo_e4122)): leave `subset` out for that file, which is then served whole. Unicode variation sequences are not carried into a subset: a character followed by a variation selector is drawn in its default form.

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

**A face for each.** A family of one face - one weight and style, in however many subset files - gets the one rule above, fitted to it. Since 2.0 a family that declares several gets a fallback face for each weight and style it declares, under the same name, each fitted to its own file and drawn in the system face's own cut: `local('Arial Bold')` for a weight of 600 and up, `local('Arial Italic')` for an italic, with the widths of those cuts measured from the same files. A bold heading is then held in place by a face measured on the bold file, and no longer by the regular's numbers on a bold the browser made up:

```css
@font-face{font-family:'Inter Fallback';font-style:normal;font-weight:400;src:local('Arial'),local('ArialMT'),local('Liberation Sans'),local('Arimo');ascent-override:89.78%;descent-override:22.36%;line-gap-override:0.00%;size-adjust:107.90%}
@font-face{font-family:'Inter Fallback';font-style:normal;font-weight:700;src:local('Arial Bold'),local('Arial-BoldMT'),local('Liberation Sans Bold'),local('Arimo Bold');ascent-override:94.18%;descent-override:23.45%;line-gap-override:0.00%;size-adjust:102.86%}
```

The stack, the class and the variable do not change: the name is one, and the browser picks among its faces as it does among the font's. A variable font is one face, measured at its default instance and fitted in the regular cut; a weight the family does not declare takes the nearest face, as with any family.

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

The files you get from the sources below already come cut this way, with their ranges in the CSS that ships beside them. To cut a file further, or one that came whole, see [cutting a font to its characters](#cutting-a-font-to-its-characters).

## Where the files come from

A font is software with a licence, and the ones Google Fonts serves are almost all under the [SIL Open Font License](https://openfontlicense.org), which lets you copy the files into your app and serve them, as long as the licence travels with them. Keep its text beside the files - `fonts/OFL.txt` - and do not sell the font on its own.

- **`borgo font add`.** [Above](#downloading-a-font): the files, the licence and the declaration in one command.
- **Fontsource, by hand.** Every Google font, and some others, as an npm package: `bun add -d @fontsource/inter`, then copy `node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2` and its `LICENSE` into `fonts/`. The package's `400.css` lists each subset's file with its `unicode-range`. A `path` may also point into `node_modules` directly, if the package is in `dependencies` where your production build runs.
- **The font's own repository.** Most Google fonts are developed on GitHub, and [google/fonts](https://github.com/google/fonts) has every one, with its licence, under `ofl/<name>/` - variable `.ttf` files, which the build [serves as woff2](#conversion).
- **Any address.** [`borgo font add --url`](#a-font-from-an-address) downloads one file from an `https` address and pins its bytes.
- **google-webfonts-helper.** A site that packs the `.woff2` files of a Google font in the weights and subsets you pick, with the CSS for them.

Once, at development time, by you: nothing in borgo fetches a font but `borgo font add`, when you run it - from Fontsource, or from the address you give it. [Recipes](recipe-google-fonts.md) has the whole move from `next/font/google`.

## What a path may name

Whatever `path` names is copied into `public/assets` and served to anyone, so the build refuses a path that is absolute, that has a `.` or `..` segment, a backslash, a colon or a control character, that names a hidden file or directory, that has a spelling Windows reads as another name - a short name like `PRIVAT~1`, a segment ending in a dot or a space, a device name like `con` or `nul` - or that points into `public/assets`, which is the build's own output; and it refuses a file that is not a `.woff2`, `.woff`, `.ttf` or `.otf`, that is empty or larger than 32 MiB, or that is not a whole font: of the format its extension says, with glyphs, with every byte of it inside a table, a header or its metadata, padding aside, every compressed stream in it exactly as long as it says, and no private data block - so a key pasted at the end of a font file is refused, not published with it. A symbolic link is followed, since a package manager links packages into `node_modules`; what it points at still has to be a font, so a link to a key or an `.env` is refused like the file itself would be. The check is of the file's structure, not of what its parts say: a font someone built on purpose to carry other bytes - in a table of its own, in its metadata, in a block of its compressed stream that decoders skip - is a font. It stops the mistake, a key pasted into the wrong file, not a file crafted to get past it; `fonts.ts` is code you run at build anyway.

## Security and export

The fonts come from the app's own origin, which the default [Content-Security-Policy](security.md#content-security-policy) already allows: `font-src 'self'` for the files, `style-src 'self'` for their stylesheet. The links carry no nonce and need none. A policy of your own keeps working as long as it allows `'self'` for both.

`borgo export` writes the same links into every file and copies the fonts with the rest of `public/assets` into `dist/site`. A static host serves them with whatever caching you configure there: their names change with their bytes, so `/assets/*` can be cached for a year.

Behind a CDN, [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) moves the font stylesheet and the preloads to the CDN's origin; the fonts inside the stylesheet follow it, since their URLs are read against the stylesheet's.

## In development

`borgo dev` restarts the render service when `fonts.ts` or a font file changes, and the page reloads with the new rules. A server started with `borgo start` reads the build once at boot, as with every other asset: rebuild and restart it.

## Limits

- **A fitted face per declared weight and style, not per instance.** A variable font is fitted once, at its default instance: its heaviest and lightest weights are a little off. The system face has a regular and a bold and nothing between: a declared 500 is fitted in the regular, a 600 in the bold.
- **The metrics are `hhea`'s.** A font whose `OS/2` typographic metrics differ and that asks for them (`USE_TYPO_METRICS`) is laid out by some browsers with those, and its fitted face is then off by the difference.
- **A subset keeps the tables it does not follow whole.** Positioning and substitution are not rewritten, so a cut of a few letters of a Latin file is about half of it, not a tenth; and a CFF, colour, bitmap, AAT, Graphite or MATH font is [not cut at all](#cutting-a-font-to-its-characters).
- **The woff2 the build makes is about a tenth larger** than one from `woff2_compress`, which repacks the glyphs first. A `.woff2` you give is served as it is.
- **No font at runtime, and no stylesheet of another host.** `path` is a file of the app; [`borgo font add --url`](#a-font-from-an-address) fetches a font file once, when you run it, and never a CSS address. A family loaded from another host when the page loads is a request at runtime, which is what this exists to avoid.
- **The class is the variable's name.** `variable: "--font-sans"` is also the class `font-sans`; a class of your own of the same name meets it in the cascade.
- **`index.html` needs a `</head>`.** The links go in before it; a shell without one gets no fonts, and the server says so when it boots.

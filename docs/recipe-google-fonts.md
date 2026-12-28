# Fonts from Google Fonts, served by the app

A site set in a Google font, with the files in the app and no request to Google when a page loads - what `next/font/google` does in Next.js, which downloads the files at build. Here you download them once, with one command, and the mechanisms are [fonts](fonts.md).

A declaration of `next/font/google`:

```ts no-check
// app/fonts.ts, in Next.js
import { Inter } from "next/font/google";

export const sans = Inter({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-sans", display: "swap" });
```

**Get the files and declare the family.** The same choices, as [`borgo font add`](fonts.md#downloading-a-font) takes them:

```bash
bunx borgo font add Inter --weights 400,700 --subsets latin --variable --font-sans --name sans --preload
```

It downloads the two files and the font's licence from [Fontsource](https://fontsource.org), which publishes every Google font with its licence, into `fonts/inter/`, and writes the declaration into `fonts.ts` - one `src` entry per weight of each subset, each with the subset's `unicodeRange`:

```ts
// fonts.ts
import { defineFont } from "borgo-framework";

// Inter 5.3.1 from Fontsource (@fontsource/inter), OFL-1.1: fonts/inter/LICENSE.txt
export const sans = defineFont({
  family: "Inter",
  variable: "--font-sans",
  src: [
    { path: "fonts/inter/inter-latin-400-normal.woff2", weight: 400, unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", preload: true },
    { path: "fonts/inter/inter-latin-700-normal.woff2", weight: 700, unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" },
  ],
  fallback: ["sans-serif"],
});
```

The files are yours now, committed with the app: the build serves them and fetches nothing, on your machine or in CI. Under the [SIL Open Font License](https://openfontlicense.org), which nearly every Google font is under, the licence has to travel with the files, which is what `fonts/inter/LICENSE.txt` is for. Without the command, the same files are in the npm package: `bun add -d @fontsource/inter`, then copy `node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2` and the rest, and its `LICENSE`, into `fonts/`, and write the declaration yourself.

| `next/font` | `borgo font add` | `defineFont` |
| --- | --- | --- |
| `subsets: ["latin", "latin-ext"]` | `--subsets latin,latin-ext` | a file per subset, each with its `unicodeRange` ([subsets](fonts.md#subsets)) |
| `weight`, `style` | `--weights 400,700`, or `variable`, the default when the font has one; `--styles normal,italic` | a `src` entry per file, with its `weight` and `style`; for a variable font, one entry per style and subset with `weight: "100 900"` |
| `display` | - | `display`, `"swap"` by default in both |
| `preload` | `--preload`, on the one file most of the first screen is set in | `preload`, which is `true` by default in Next.js and `false` here: say which files the first screen needs |
| `fallback`, `adjustFontFallback` | - | `fallback`, which the command sets to the generic family of the font's kind, and `adjustFallback`, which names the system face to fit - `"Arial"`, `"Times New Roman"` or `"Courier New"` - or is `false`; left out, it follows the generic family `fallback` names |
| `variable` | `--variable --font-sans` | `variable`, set on `:root` by the build: there is no class to put on `<html>` for it |
| `.className`, `.style` | - | `.className`, `.style` |

**Use it.** In a stylesheet by its variable, the whole site at once:

```scss
body {
  font-family: var(--font-sans);
}
```

or on one element, from a page or a layout:

```tsx
import type { LayoutProps } from "borgo-framework";
import { sans } from "@/fonts";

export default function Layout({ children }: LayoutProps) {
  return <div className={sans.className}>{children}</div>;
}
```

With Tailwind v4, a variable called `--font-sans` is the one the `font-sans` utility reads, so the utility uses the font with nothing else to write ([with Tailwind](fonts.md#using-it)).

**Check it.** View the source of a page: in the head, a `<link rel="preload" … as="font" crossorigin>` for the 400 file and the `fonts-<hash>.css` stylesheet. In the browser's network panel, filtered to fonts, the files come from your own origin, once each, and nothing goes to `fonts.googleapis.com` or `fonts.gstatic.com`.

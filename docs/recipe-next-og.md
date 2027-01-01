# Social cards from next/og

The image a shared link shows, made from JSX - what `opengraph-image.tsx` and `ImageResponse` from `next/og` do in Next.js, and what a page's [`card`](social-cards.md) does here, with the same renderer underneath: satori lays the JSX out in both.

A card of `next/og`, one per post, its font read from a file:

```tsx no-check
// app/[locale]/blog/[slug]/opengraph-image.tsx, in Next.js
import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { getPost } from "@/lib/blog";

export const alt = "The blog";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const post = getPost(locale, slug);
  const font = await readFile("assets/fonts/InstrumentSans-SemiBold.ttf");
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", padding: 80, fontSize: 68, fontFamily: "Instrument Sans" }}>{post.title}</div>,
    { ...size, fonts: [{ name: "Instrument Sans", data: font, weight: 600, style: "normal" }] },
  );
}
```

**Install the renderer**: `bun add satori @resvg/resvg-wasm`. `next/og` carries its own copy; here the app has it.

**Declare the font** in `fonts.ts`, where the page's fonts are. A `.ttf` is read as it is, and a `.woff2` too - the files `borgo font add` downloads serve the page and the card alike. `ImageResponse`'s `fonts` named a weight per file; here a static file's weight is its `src` entry's, and a variable font the pages use gets [`card` files](fonts.md#the-files-of-a-card), static, one per weight the card asks for - `borgo font add --card-weights 600` - since a card draws a variable file at its default weight only:

```ts no-check
// fonts.ts
import { defineFont } from "borgo-framework";

export const display = defineFont({
  family: "Instrument Sans",
  src: [{ path: "assets/fonts/InstrumentSans-SemiBold.ttf", weight: 600 }],
});
```

**Move the card into the page**, as its `card` export. The parameters and the post are the page's props already - the loader fetched them - so the card fetches nothing, and `alt` can name the post:

```tsx no-check
// pages/[lang]/blog/[slug].tsx
import { defineCard } from "borgo-framework";
import { display } from "@/fonts";

export const card = defineCard<{ post: { title: string } }>({
  render: ({ post }) => (
    <div style={{ width: "100%", height: "100%", display: "flex", padding: 80, boxSizing: "border-box", fontSize: 68, fontFamily: display.family }}>
      {post.title}
    </div>
  ),
  alt: ({ post }) => `${post.title} - the blog`,
  fonts: [display],
});
```

| `next/og` | here |
| --- | --- |
| `opengraph-image.tsx` beside `page.tsx`, the parent's for the pages below it | `card` exported by each page; a card shared by many is a module they import it from, `export { card } from "@/cards/site"` |
| `params`, fetching the data again | the page's props and `{ params, lang, t, layouts }` |
| `alt`, `size`, `contentType` | `alt` - also a function of the props - and `size`; always a PNG |
| `fonts: [{ name, data, weight, style }]` | `fonts: [display]`, families of `fonts.ts` |
| `metadataBase` for the absolute address | `origin` of `i18n.ts` or `sitemap.ts`, or the card's own |
| `/blog/hello/opengraph-image?<hash>` | `/og/blog/hello.png`, cached by the front under the page's `revalidate` |
| `<img src="https://...">`, fetched while drawing | a file of `public/` or a `data:` PNG or JPEG: a card fetches nothing |

**One difference in the drawing.** The satori inside `next/og` sizes a box with its padding inside its width; the one `bun add` installs sizes it as a browser does, the padding added. A frame of `width: "100%"` with a `padding` runs past the card's edge - its second half off the image - until it says `boxSizing: "border-box"`, as above.

**Check it.** View the source of a post: `og:image` names `https://<origin>/og/<lang>/blog/<slug>.png` and `og:image:alt` the post. Open that address: the card, `image/png`, 1200 by 630. A second request says `X-Borgo-Cache: hit`. Then paste the address of the post into a platform's preview tool.

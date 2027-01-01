# Social cards

What this covers: the image a link to a page shows where it is shared - a chat, a social network, a search result - drawn from JSX with the page's own props, rendered to a PNG by the app, and named in the page's head with `og:image` and `twitter:card`. One per page, per language and per address: each blog post its own, each in its own language. New in 1.3: the job of `opengraph-image.tsx` and `ImageResponse` from `next/og` in Next.js ([the move from it](recipe-next-og.md)).

## Installing the renderer

A card is drawn by [satori](https://github.com/vercel/satori), which lays the JSX out and writes an SVG, and by [resvg](https://github.com/yisibl/resvg-js) compiled to WebAssembly, which turns the SVG into a PNG. Both are the app's dependencies, not borgo's, so an app without cards carries neither:

```bash
bun add satori @resvg/resvg-wasm
```

`dependencies`, not `devDependencies`: a card is drawn by the running server, and `bun install --production` in the image the templates build has to keep them. Both are MPL-2.0, a licence that binds their own files and nothing of the app that uses them unmodified. A page that exports a card in an app without them refuses the boot, saying this.

## A card

A page exports `card`, made with `defineCard`:

```tsx
// pages/tasks/[id].tsx
import { defineCard, notFound, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";
import { sans } from "@/fonts";

export const hydrate = false;

// the card is drawn with the page's props: what it shows comes from here
export async function loader({ params, api }: LoaderContext) {
  const { task } = await api("GET /api/tasks/{id}", { params: { id: String(params.id) } }).catch(() => ({ task: null }));
  return task ? { task } : notFound();
}

export const card = defineCard<{ task: Task }>({
  render: ({ task }) => (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        padding: 72,
        boxSizing: "border-box",
        backgroundColor: "#f3e9d7",
        fontFamily: sans.family,
        fontSize: 72,
      }}
    >
      {task.title}
    </div>
  ),
  alt: ({ task }) => `The task ${task.title}`,
  fonts: [sans],
});

export default function TaskPage({ task }: { task: Task }) {
  return <h1>{task.title}</h1>;
}
```

Every document of `/tasks/7` then carries, in its head:

```html
<meta property="og:image" content="https://example.com/og/tasks/7.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The task Write the docs">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://example.com/og/tasks/7.png">
<meta name="twitter:image:alt" content="The task Write the docs">
```

and `/og/tasks/7.png` is the card. `render` and `alt` are called with the page's props - what its loader returned, the card needing no fetch of its own; what a component asks for with `useApi()` is no prop, and a card does not see it - and with `{ params, lang, t, layouts }`, what a [`head` function](pages-and-routing.md#the-page-head) is handed, `params` added. `card` is taken out of the browser's bundle with `loader`, so what it imports ships nowhere.

| Field | What it is | Default |
| --- | --- | --- |
| `render` | `(props, context) => JSX`: the card. | required |
| `alt` | What the card shows, for whoever cannot see it: a string or `(props, context) => string`. | required |
| `size` | `{ width, height }`, whole pixels from 1 to 4096. | `1200 x 630` |
| `fonts` | Families of [`fonts.ts`](fonts.md) the text is drawn in. | none: a card with text needs one |
| `origin` | `https://example.com`, what the address in the head is written under. | `origin` of `i18n.ts`, then of `sitemap.ts`, then [`BORGO_ORIGIN`](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs) |
| `revalidate`, `tags` | How long the front keeps a card, and the tags that drop it, as a [cached page](pages-and-routing.md#cached-pages)'s. | the page's, else an hour |

`defineCard` refuses a malformed card where it is written. A page with a card and no origin anywhere - not in the card, `i18n.ts`, `sitemap.ts` or `BORGO_ORIGIN` - refuses the boot, naming the page and what to set: the address in `og:image` is absolute - a crawler has no page to resolve a path against - and it is never built from the `Host` a request carried, which is a client's word.

### A layout's card

A `_layout.tsx` can export `card` too, and every page under it that exports none has it: one card for a whole section, as Next's `opengraph-image` in a folder. A page's own card wins, and between two layouts the inner one. A layout's card is drawn with that layout's props - what its loader returned, as the layout is rendered with them - and the same context, so `params` still names the page:

```tsx
// pages/blog/_layout.tsx
import { defineCard, type LayoutProps } from "borgo-framework";
import type { ReactNode } from "react";
import { sans } from "@/fonts";

export async function loader() {
  return { section: "The blog" };
}

export const card = defineCard<{ section: string }>({
  render: ({ section }) => (
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: sans.family, fontSize: 96 }}>
      {section}
    </div>
  ),
  alt: ({ section }) => section,
  fonts: [sans],
  origin: "https://example.com",
});

export default function Blog({ children }: LayoutProps<typeof loader>): ReactNode {
  return <section>{children}</section>;
}
```

Each page still has a card of its own address, `/og/blog/hello.png`, cached on its own. A page under the layout that a guard covers has no card, as below, and the boot says nothing of it: the card was a default, not something the page asked for.

## What a card can draw

The JSX is satori's: a subset of HTML and CSS - flexbox and grid, borders, gradients, shadows, transforms, `<img>`, inline `<svg>` - [listed in its documentation](https://github.com/vercel/satori#css). An element is a box: give a `<div>` with more than one child `display: "flex"`. Boxes are sized as a browser sizes them, `content-box`, so a frame with `width: "100%"` and a padding wants `boxSizing: "border-box"`, or it runs off the card. Function components are called; hooks, context and classes are not drawn.

**Text** is the data's, as text: a title holding `<b>` draws the characters `<b>`, never markup.

**Fonts.** A card draws text in the families it names, from their files in `fonts.ts` - `woff2`, `woff`, `ttf` and `otf` alike - each `src` entry at its weight and style, the subsets of a family together. Name the family in `fontFamily`, as `sans.family`. A variable font is drawn at its default instance, whatever weight is asked: a family that declares [`card` files](fonts.md#the-files-of-a-card) - static, one per weight, `borgo font add --card-weights 400,700` downloads them - is drawn from those instead, each at its weight, and a `fontWeight` between two is drawn in the nearest, as a browser chooses among `@font-face` rules. A glyph none of the files has - an emoji, a script the subsets leave out - is drawn as nothing: add a family that has it.

**Images** are drawn from two places, and fetched from neither:

- a file of `public/`, named as the site serves it: `<img src="/logo.svg" width={96} height={96} />` - a PNG, a JPEG or an SVG;
- a PNG or a JPEG in the address itself: `data:image/png;base64,...`, for an image the loader read from somewhere.

`url()` in a style - `backgroundImage: "url(/paper.png)"` - is held to the same two, and `url(#id)` inside an inline SVG is its own. An `http(s)` address is refused: a card that fetched what its data named would make the server fetch any address a user could write into a title or an avatar field. Read such an image in the loader, check it, and pass it on as `data:`.

**Refused**, so the card is a `500` with the reason in the log and the page untouched: `<style>`, `<script>`, `<link>`, `<iframe>`, `<object>` and `dangerouslySetInnerHTML`; more than 2,000 characters of text, 2,000 elements or 64 levels of nesting; an image over 4 MiB or 4096 x 4096 pixels by its header, or images over 8 MiB or twice that many pixels together. A card is drawn in a worker of its own, so the pages the render service is rendering meanwhile do not wait for it: about 30 ms for a card of Latin text, up to a third of a second for 2,000 characters of a script its fonts do not cover. One card is drawn at a time; past 16 waiting the answer is `503` with `Retry-After: 1`, and a card not drawn in 8 seconds is stopped. A card that failed answers `500` for a minute without being drawn again.

## Where a card is served

At `/og.png` for `/`, and at `/og` and the page's path and `.png` for any other: `/og/blog/hello.png`, `/og/it/progetti/borgo.png`. `/og/` is the cards' in an app that has one - an address there names a card or is a `404` - so a page, a file of `public/` or a redirect without `override` under it refuses the boot. A query is a `404`: a card has one address, and a query would be one more copy to draw for every spelling of it.

The card is drawn **as nobody**: the page's loader runs on a request of its own, at the card's origin, with no cookie, no session, no country and nothing else of whoever asked - not even the `Host` it was asked under. A page whose loader answers that request with a redirect or a 404 - a page only a signed-in user sees - has no card: its address is a `404`.

The go front caches a card as it caches a page: under the card's `revalidate` and `tags`, the page's when the card has none, and an hour when neither has. Unlike a page's, a card's copy is one for every `Host` it is asked under, since nothing of the `Host` reaches the drawing. `borgo.RevalidateTag` and `borgo.Revalidate("/og/blog/*")` drop them. In development every card is drawn on every request.

## Guards

A page [`middleware.ts`](middleware-and-authorization.md) can reach has no card, and the boot says so once: a card is drawn and cached at `/og/...`, an address the guard does not cover, and serving it would show anyone what the page says. The same holds for `api/middleware.go`: a page path its `Matcher` covers has no card, and an `api/middleware.go` with no `Matcher` borgo can read - which may guard every page - leaves no page with one. The failure direction is a document without a card, never a card past a guard. The same holds, since 2.0, for a page behind [`export const guard`](middleware-and-authorization.md#guards-export-const-guard), its own or a layout's.

## Languages

A page of `pages/[lang]/` has a card per language at its address in that language, drawn with `lang` and `t` of that language: `/og/en/about.png` and `/og/it/chi-siamo.png`. A page negotiated by `Accept-Language` - a cached page with `languages` - has one card, in its first language: the language of a card is in its address.

## borgo export

`borgo export` writes the card of every page it writes, at the file its `og:image` names: `dist/site/og/tasks/7.png` beside `dist/site/tasks/7/index.html`. A card that does not draw fails the export, as a page that does not render does.

## Limits

- **After a client navigation** the head the runtime writes has no card: the card is the server's. A crawler reads the document it fetched, which has it.
- **A card's address does not change with its content.** Platforms keep a card they fetched for days, by its address; a card redrawn after `RevalidateTag` reaches them when their copy expires, or when they are asked to fetch it again.
- **One card per page.** `twitter:image` is the same image; a page that wants another writes `og:image`, `twitter:card` or `twitter:image` in its own `head`, and borgo's metas step aside for each it finds.
- **A card draws what its loader accepts.** A `[slug]` or catch-all page whose loader answers any address - echoing the slug into a title - has a card for any address too, drawn with that text on the site's own domain. Answer `notFound()` for what the page does not know. A loader that reads `07`, `7.0` and `7` as one id has a card at each, each a copy of its own in the cache: refuse the other spellings.
- **The cache holds 512 copies**, cards and pages together; a site with more cards than that draws the least recent again.
- **No animated images, no video**; an SVG of `public/` is drawn as resvg draws it, external references left out.

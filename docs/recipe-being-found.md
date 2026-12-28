# Being found: canonical addresses, robots, a sitemap, a feed

Four things a public site owes search engines and readers. The canonical address is a page's own `head`; the other three are files at the app root, on [their own page](sitemaps-and-feeds.md).

**The canonical address** of a page, and the same page in other languages, are [`links` in its `head`](pages-and-routing.md#the-page-head): written on the server, kept in step by client navigation.

```tsx
import type { Head } from "borgo-framework";

export const head = (props: { post: { slug: string; title: string } }): Head => ({
  title: props.post.title,
  lang: "en",
  links: [
    { rel: "canonical", href: `https://example.com/blog/${props.post.slug}` },
    { rel: "alternate", hreflang: "it", href: `https://example.com/it/blog/${props.post.slug}` },
  ],
});
```

Write the canonical address in full, with the scheme and the host people should arrive at: a path would be resolved against whichever host the page was reached by, which is the thing a canonical address exists to settle.

**`robots.txt`** is `robots.ts`, and it names the sitemap by itself:

```ts
// robots.ts
import { defineRobots } from "borgo-framework";

export const robots = defineRobots({ rules: { userAgent: "*", allow: "/", disallow: ["/account", "/api/"] } });
```

A `robots.txt` in `public/` still works, and is what a site without `robots.ts` serves; the build refuses the two together.

**A sitemap** is `sitemap.ts`: the pages without params are in it already, and `entries()` adds what is in the database, through the api, as a loader would. With `revalidate`, the go front keeps it, and the `RevalidateTag` that a new post fires drops it with the pages that list posts:

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  origin: "https://example.com",
  exclude: ["/login", "/register", "/account"],
  entries: async ({ api }) => {
    const { tasks } = await api("GET /api/tasks");
    return (tasks ?? []).map((task) => ({ path: `/tasks/${task.ID}` }));
  },
  revalidate: 3600,
  tags: ["tasks"],
});
```

With `indexNow: { key }` in it, `borgo indexnow` run after a deploy tells the engines that take part in [IndexNow](sitemaps-and-feeds.md#indexnow) which addresses changed.

On a site in several languages, every page of `pages/[lang]/` is listed once per language with its `hreflang` alternates, and an entry says which languages a post exists in - [in several languages](sitemaps-and-feeds.md#in-several-languages).

**A feed** is `feeds.ts`, RSS or Atom, linked from the head of every page: [feeds](sitemaps-and-feeds.md#feeds).

**`llms.txt`**, the index a language model reads, is `llms.ts`: a title, a summary and sections of links, from the api like the sitemap's entries - [llms.txt](sitemaps-and-feeds.md#llmstxt).

**From Next.js.** `app/sitemap.ts` returns `MetadataRoute.Sitemap`; its entries become `entries()` with `url` written as `path` - the origin is said once - and `alternates.languages` replaced by `languages`, since the addresses of each language are borgo's to compute from `i18n.ts`. A list of the static pages written by hand is not needed: they are listed already, and an entry for one replaces it with its `priority`. `app/robots.ts` moves as it is: the same `rules`, `sitemap` and `host`, and the same output. A route handler that writes RSS by hand - `app/[locale]/blog/rss.xml/route.ts` - becomes a declaration of `feeds.ts` with `path: "/[lang]/blog/rss.xml"`, its escaping and its CDATA borgo's; `export const dynamic = "force-static"` is `revalidate: "manual"`, computed once per build. A link the layout wrote to the feed is no longer needed. Next.js has no file for `llms.txt`: a route handler that writes it by hand, `app/llms.txt/route.ts`, becomes `llms.ts`, its sections what the handler listed and its markdown borgo's to escape.

# A Markdown blog from Next.js

A blog of Markdown files in Next.js - `content/blog/{locale}/{slug}.md`, frontmatter read with `gray-matter`, rendered with `marked` or MDX, next-intl for the languages, `generateStaticParams` for the pages - and the same blog with [`content.ts`](content.md).

**The files stay where they are.** `content/blog/en/hello.md`, `content/blog/it/hello.md`: the folder is the language, and the same file name in two folders is the same post translated - the rule a next-intl blog already follows for its `hreflang`. A folder starting with `_`, `_drafts/`, is left out.

**The frontmatter gets a schema.** What `lib/blog.ts` checked by hand - a title, a description, a date, a topic of a list - is a schema, and a post that fails it stops the build at its line instead of vanishing from the list:

```ts alone
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";
import { z } from "zod";

export const content = defineContent({
  collections: {
    blog: {
      dir: "content/blog",
      languages: true,
      url: "/blog/[slug]",
      // the ids lib/blog.ts gave the headings: #perche, not #perché
      headingIds: "ascii",
      schema: z.object({
        title: z.string(),
        seoTitle: z.string().optional(),
        description: z.string(),
        date: z.iso.date(),
        updated: z.iso.date().optional(),
        tags: z.array(z.string()).default([]),
        topic: z.enum(["frontend-architecture", "security", "regulation"]),
      }),
      sort: (a, b) => b.data.date.localeCompare(a.data.date),
    },
  },
});
```

```ts continues
// content.ts, below: the entries' data, typed for every loader
declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

**The pages read the collection.** `generateStaticParams` and `getPost(locale, slug)` become a loader; the page lives under `pages/[lang]/`, and [`i18n.ts`](i18n.md) translates its address - `"/blog/[slug]": { it: "/diario/[slug]" }` - for the links between posts too:

```tsx no-check
// pages/[lang]/blog/[slug].tsx
import { content, notFound, type Head, type LoaderContext } from "borgo-framework";

export async function loader({ params, lang }: LoaderContext<"/[lang]/blog/[slug]">) {
  const post = content.getEntry("blog", params.slug, { lang });
  if (!post) return notFound();
  const related = content.getCollection("blog", { lang }).filter((p) => p.slug !== post.slug && p.data.topic === post.data.topic).slice(0, 3);
  return { post: { title: post.title, date: post.data.date, html: post.html, toc: post.toc, minutes: post.minutes }, related: related.map((p) => ({ url: p.url!, title: p.title })) };
}
```

| Next.js | here |
| --- | --- |
| `gray-matter`, and a check of each field in `lib/blog.ts` | `schema`, any Standard Schema: zod, valibot, arktype |
| `marked` with a renderer for heading ids and code figures | the build's renderer: `headingIds: "ascii"` for the ids a `slugify` that strips accents gave (`normalize("NFKD")`, every other run a `-`, a second heading `-2`), `toc`, `ts title="app.ts"` as a `<figure class="code">` with its caption |
| `readingMinutes` from a word count | `minutes` |
| `getPostLocales(slug)` for `hreflang` | `alternates`, and `content.sitemap("blog")`, which lists each post in the languages it is written in |
| `app/[locale]/blog/rss.xml/route.ts` | one feed in `feeds.ts`: `items: ({ lang }) => content.feed("blog", { lang, origin: "https://example.com" })` |
| `generateStaticParams` | `prerenderPaths` for `borgo export`, from `content.getCollection("blog", { lang })`; under `borgo start`, a `revalidate` |
| `next/image` for a post's picture | `![](./picture.jpg)` beside the Markdown, made by the image build |
| MDX's components inside the prose | not in Markdown: the page renders `html` and puts its components beside it |
| the `mtime` cache of parsed posts | nothing to cache: the build renders each post once |

**Check it.** `borgo build` prints `content · blog 44`. Open a post in each language: with `headingIds: "ascii"` its `<h2 id>` and `<h3 id>` are the ones the Next.js site wrote, so a link to a section from a search result or another site still lands; leave it out and the ids are GitHub's, `#perché` where the old site had `#perche`. A `####` heading has an id too, which the old site gave none, numbered apart so it moves none of theirs. The translation is in `alternates`.

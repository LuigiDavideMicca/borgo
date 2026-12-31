# A blog or docs from scripts/content.ts

A site that carries its own `scripts/content.ts` - read the Markdown with `marked`, colour the code with highlight.js, give the headings GitHub's ids, collect a table of contents, check the links, write a search index, print it all into a `content.gen.ts` the pages import, run before `borgo dev` and `borgo build` - and the same site with a [`content.ts`](content.md), where the build does all of it.

**Before.** The script, the generated module, and the package scripts that run it first:

```json
"scripts": {
  "dev": "bun scripts/content.ts && borgo dev",
  "build": "bun scripts/content.ts && borgo build"
}
```

```tsx no-check
export async function loader({ params }: LoaderContext) {
  const { docs } = await import("@/content.gen");
  const doc = docs.find((d) => d.slug === params.slug);
  if (!doc) return notFound();
  return { doc };
}
```

**After.** One file at the root:

```ts no-check
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";

const REPO = "https://github.com/me/project";

export const content = defineContent({
  collections: {
    docs: {
      dir: "../docs",
      exclude: ["README.md"],
      url: "/docs/[slug]",
      search: true,
      // a link to a file of the repository that is no page of the docs goes to GitHub
      link: ({ path }) => `${REPO}/blob/main/${path.replace(/^\.\.\//, "")}`,
    },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

```tsx no-check
// pages/docs/[slug].tsx
import { content, notFound, type LoaderContext } from "borgo-framework";

export const hydrate = false;

export function loader({ params }: LoaderContext<"/docs/[slug]">) {
  const doc = content.getEntry("docs", params.slug);
  return doc ? { doc } : notFound();
}
```

The entry goes no further than the server: the browser gets what the page draws of it. The search is a `"use client"` component, given its index by the page, `<Search index={content.searchIndex("docs")} />` ([the component](content.md#a-search-index)).

The package scripts go back to `borgo dev` and `borgo build`, and `content.gen.ts`, the script and its dependencies on `marked` go; `highlight.js` stays, as a dev dependency the build loads.

| `scripts/content.ts` | `content.ts` |
| --- | --- |
| `readdirSync` of the folder, a `.md` filter | `dir`, and `exclude` for what is not a page |
| the title from the `#` heading, the description from the first paragraph | `title` and `excerpt`, the frontmatter's when it has them |
| github-slugger ids, an anchor in each heading, a `toc` of `##` and `###` | the same ids and anchor, and `toc` |
| `hljs.registerLanguage` per language, `<pre class="code" data-lang>` | every language of highlight.js, the same `<pre class="code" data-lang>` |
| a list of the links to check, a `throw` at the end | every link inside the site checked, all the problems listed at their file and line |
| a relative link to a file of the repository, rewritten to GitHub | `link`, called for every relative link that names no entry |
| a raw-HTML allowlist in the `html` renderer | `html: ["details", "summary", "kbd"]`, attributes checked too |
| `<div class="table-wrap">` around a table | the same class, with `tabindex="0"` |
| `minutes` at 220 words | `minutes` at 220 words, code included |
| a `searchIndex` array served from `/search.json` | `search: true`: one file under `/assets` per language, named by its hash - the page gives the search its address instead of a fixed path |
| the reading order and the groups of the sidebar | the order is `sort`'s; a grouping of the app's own stays in the app, over `getCollection` |

What a site keeps: data that is not Markdown - a version read from a `package.json`, a benchmark's JSON - is not content, and stays in the code that reads it. A changelog of one file, cut into releases by its `##` headings, is one entry: its `toc` is the releases.

**Check it.** `borgo build` prints `content · docs 30`; break a link in a page, build again, and the build stops at that file and line. View the source of a page: the headings carry their ids and anchors, the code its `hljs-` classes.

# Content in Markdown

What this covers: the pages of an app that are written rather than computed - a blog, the docs, a changelog - kept as Markdown files beside the code. A `content.ts` at the app root names the folders, each a collection; the build reads every file once, checks its frontmatter against a schema the app chooses, renders it to HTML, colours its code, makes its images into sizes, checks every link it makes inside the site, and writes the result where the pages read it on the server, through `content`. Nothing is parsed at request time. New in 1.4: the job of the hand-written `scripts/content.ts` a site carried until now, and of `gray-matter` with `marked` or MDX in Next.js.

## A collection

```ts
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";
import { z } from "zod";

export const content = defineContent({
  collections: {
    blog: {
      dir: "content/blog",
      schema: z.object({
        title: z.string(),
        description: z.string().optional(),
        date: z.iso.date(),
        tags: z.array(z.string()).default([]),
      }),
      url: "/blog/[slug]",
      sort: (a, b) => b.data.date.localeCompare(a.data.date),
    },
  },
});
```

And in the same file, the line that types the entries' data wherever they are read - `CollectionsOf` is the type imported above:

```ts continues
declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

```text
content/blog/
  hello.md
  harbour.jpg
  _draft.md        left out: a name starting with _ or .
```

```md
---
title: Hello
date: 2026-12-08
tags: [borgo]
---

The first paragraph is the excerpt when the frontmatter has no description.

## A heading

![The harbour at dawn](./harbour.jpg)
```

| Setting | What it is | Default |
| --- | --- | --- |
| `dir` | The folder, from the app root, written with `/`: `"content/blog"`, or `"../docs"` for the docs of a repository the app lives in. Every `.md` file under it is an entry; two collections may not share a folder. | required, or `file` |
| `file` | New in 1.4.1. One Markdown file as a collection of its own, in place of `dir`: `"../CHANGELOG.md"`. See [one file](#one-file-and-one-file-as-many-entries). | none |
| `split` | New in 1.4.1. One file, several entries: `2` starts an entry at every `##`, `{ level, entry }` names each one. See [one file](#one-file-and-one-file-as-many-entries). | none |
| `site` | New in 1.4.1. In an app with [`sites.ts`](sites.md): the id of the site the collection is on, or a list of them. See [several sites](#several-sites). | every site |
| `kind` | New in 1.4.1. `"data"`: the files are `.json`, `.jsonc`, `.yaml`, `.yml` and `.toml`, each an entry that is its data alone, with `items` for a file that is a list. See [data](#data-json-yaml-and-toml). | `"markdown"` |
| `references` | New in 1.4.1. `{ field: "collection" }`: fields of the data that name entries of another collection by slug, checked at build. See [references](#references). | none |
| `schema` | A [Standard Schema](https://standardschema.dev) - a schema of zod, valibot or arktype - that checks the frontmatter and whose output is the entry's `data`. | none: `data` is the frontmatter as written |
| `url` | The entry's address: a pattern with `[slug]` or `[...slug]`, `"/blog/[slug]"`, or a function of `{ slug, lang?, data }`. | none: the entries have no address, and a link to one is refused |
| `languages` | `true`: each entry is in one language of [`i18n.ts`](i18n.md). See [in several languages](#in-several-languages). | `false` |
| `exclude` | Globs of files left out, from `dir`: `["README.md", "drafts/**"]`. | none |
| `html` | Raw HTML in the Markdown: `false` shows it as text, `true` keeps a short list of tags, a list of tag names keeps those. See [raw HTML](#raw-html). | `false` |
| `search` | `true` writes a [search index](#a-search-index) of the collection. | `false` |
| `headingIds` | `"github"`: the ids GitHub gives headings. `"ascii"`: accents stripped, every other run of characters a `-`, a second heading of the same text `-2` - the ids of the slugify a Next.js blog often carries, kept so links to its sections still land. See [headings](#the-markdown). | `"github"` |
| `remoteImages` | An image of another site, `![](https://...)`: `"allow"` it, `"warn"` at build with its file and line, or `"refuse"` it. A page that loads one tells that site who reads it, and the site can change the picture. | `"warn"` |
| `imageSizes` | The `<img sizes>` of the collection's images: how wide its prose shows them. | `"(min-width: 48rem) 48rem, 100vw"` |
| `sort` | `(a, b) => number` over two entries: the order `getCollection` returns. | by file path |
| `link` | `({ href, path, file }) => string \| undefined`: the address of a relative link to a file that is no entry. See [links](#links). | none |
| `externalLinks` | New in 1.4.1. `{ rel?, target? }`: what a link to another site carries. See [links](#links). | none: written as any other link |
| `code` | New in 1.4.1. `(fence) => string \| undefined`: the html of a fenced block, or `undefined` for borgo's own. See [code](#code). | none |

`defineContent` refuses a setting it does not know, a name that is not lower case letters, digits and `-`, a folder that overlaps another collection's or holds its `file`, a `dir` and a `file` together, a `url` with a param other than `slug`, and a schema that is not a Standard Schema, where `content.ts` is written. The schema library is the app's own dependency - `bun add -d zod` - and nothing of it reaches a browser: `content.ts` is run by the build, and the `declare module` block is a type.

## Reading it in a page

A component of a [server page](pages-and-routing.md#server-pages) reads the entries where it draws them. The list of a blog:

```tsx
// pages/blog/index.tsx
import { content } from "borgo-framework";

export const hydrate = false;
export const head = { title: "Blog" };

export default function Blog() {
  return (
    <main>
      <h1>Blog</h1>
      <ul>
        {content.getCollection("blog").map((post) => (
          <li key={post.slug}>
            <a href={post.url}>{post.title}</a> <time>{post.data.date}</time>
            <p>{post.excerpt}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
```

One entry has an address of its own, which may name nothing, and a title. Both have to be known before the page is drawn, so there [a loader](pages-and-routing.md#loaders) finds it:

```tsx
// pages/blog/[slug].tsx
import { content, notFound, type Head, type LoaderContext } from "borgo-framework";

export const hydrate = false;

export function loader({ params }: LoaderContext<"/blog/[slug]">) {
  const post = content.getEntry("blog", params.slug);
  return post ? { post } : notFound();
}

type Props = Exclude<ReturnType<typeof loader>, Response>;

export const head = ({ post }: Props): Head => ({ title: post.title, meta: [{ name: "description", content: post.excerpt }] });

export default function Post({ post }: Props) {
  return (
    <main>
      <h1>{post.title}</h1>
      <time>{post.data.date}</time>
      <nav>
        {post.toc.map((t) => (
          <a key={t.id} href={`#${t.id}`}>
            {t.text}
          </a>
        ))}
      </nav>
      <article dangerouslySetInnerHTML={{ __html: post.html }} />
    </main>
  );
}
```

The whole entry stays on the server: the browser gets what is drawn of it. That is so on a page with `hydrate = false`. On [a page that hydrates whole](pages-and-routing.md#the-page-that-hydrates-whole), and in the props of a `"use client"` component, hand over the fields that are shown and not the entry: those props travel to the browser, `markdown` and all.

| Call | What it returns |
| --- | --- |
| `content.getCollection(name, { lang?, site? })` | The entries of a collection in its order; of one language when `lang` is given. |
| `content.getEntry(name, slug, { lang?, site? })` | One entry, or `undefined`. |
| `content.searchIndex(name, { lang?, site? })` | The address of the collection's search index, `/assets/search-blog-en-<hash>.json`. |
| `content.sitemap(name, { site? })` | The collection's addresses as [sitemap entries](#the-sitemap-and-a-feed). |
| `content.llms(name, { lang?, site? })` | The collection's entries as [`llms.txt` links](#the-sitemap-and-a-feed): title, address, excerpt and Markdown. |
| `content.feed(name, { lang?, limit?, origin?, site? })` | The collection's entries as [feed items](#the-sitemap-and-a-feed), newest first. |

`site`, new in 1.4.1, is for an app with [several sites](#several-sites): asked for a site the collection is not on, each of these answers with no entry - an empty list, `undefined` - and `searchIndex` throws.

An entry is:

| Field | What it is |
| --- | --- |
| `collection`, `slug` | Its collection, and its path from the collection's folder without the extension (and without the language's folder): `hello`, `guide/install`. Of a file [split into entries](#one-file-and-one-file-as-many-entries), the slug its heading gave it. |
| `lang` | Its language, in a collection with `languages`. |
| `file` | The file, from the app root. |
| `url` | Its address, in a collection with `url`, spelled as the site spells its pages: with the slash at the end under [`trailingSlash = "always"`](pages-and-routing.md#the-trailing-slash), `/blog/hello/`, and without it otherwise, whether or not the pattern ends in one. |
| `data` | The frontmatter, as the schema returned it: typed by `ContentCollections`. |
| `title` | `title` of the frontmatter; without one, the `#` heading the file opens with, which is then left out of `html`. A file with neither is refused. |
| `excerpt` | `description` of the frontmatter; without one, the first paragraph as plain text, cut at 160 characters. |
| `html` | The body, rendered. |
| `toc` | The `##` and `###` headings: `{ id, text, depth }`. |
| `words`, `minutes` | The words, code included, and the minutes of reading at 220 a minute, at least 1. |
| `markdown` | The body as written, without the frontmatter, its lines ending in `\n` whatever the checkout wrote - a Windows checkout's `\r\n` never reaches an entry: for an `llms.txt`, or a page that shows the source. It holds what the HTML drops - comments, raw HTML shown as text - so it stays on the server unless the page means to publish the source. |
| `alternates` | Language -> address of the same entry in every language it is written in, itself included. `{}` without `languages`. A page of an entry not written in every language writes its head's `hreflang` links from these ([the alternates](i18n.md#the-alternates)): borgo's own name every language of the route, the missing one's 404 included. |

`content` reads `.borgo/content.json`, which the build writes, the first time it is asked, and keeps it for the life of the process: a lookup is a search of an array in memory, and nothing touches a Markdown file or a disk after that. It is read on the server only - a component of a server page, a loader, an action, `sitemap.ts`, `feeds.ts`, a card's `render` - and a call from the browser throws, so not in a component of a page that hydrates.

## The Markdown

[GitHub Flavored Markdown](https://github.github.com/gfm/): tables, task lists, strikethrough, autolinks. Each file may open with YAML frontmatter between two `---` lines. The rest, as the build renders it:

- **Headings.** Every heading gets the id GitHub gives it - `## Install it` is `#install-it`, the second one `#install-it-1`, `## Perché` is `#perché` - so a link written for GitHub works here too; with `headingIds: "ascii"`, the id a hand-written slugify gave it - `#perche`, the second one `#install-it-2`, a heading of no Latin letter `#section` - the `##` and `###` numbered among themselves, as such a slugify numbered the only headings it gave ids to, and the others apart. Then an anchor after its text: `<h2 id="install-it">Install it<a class="anchor" href="#install-it" aria-label="Link to the section Install it">#</a></h2>`. Style `.anchor` to show it on hover.
- **Code.** A fenced block is `<pre class="code" data-lang="ts"><code class="hljs language-ts">`, coloured by [highlight.js](https://highlightjs.org) at build when the app has it (`bun add -d highlight.js`), and escaped without it: any highlight.js theme, as a stylesheet of the app, colours it, and no script runs in the browser. `ts title="app.ts"` - or `file=app.ts` - wraps it in a `<figure class="code">` with the name as its `<figcaption>`. An unknown language is escaped and not coloured. The rest of the info string is kept too, and a collection may write the block itself: see [code](#code).
- **Tables** are wrapped in `<div class="table-wrap" tabindex="0">`, to scroll inside their own box on a narrow screen and be reachable by the keyboard.
- **Images** beside the Markdown, `![The harbour](./harbour.jpg)`, are made by the [image build](images.md) - the same ladder of widths in AVIF, WebP and the image's own kind, the same cache - and written as the `<picture>` `<Image>` renders, lazy, its box reserved, with the collection's `imageSizes`. The file lives in the collection's folder; one outside it, one that is not a `.jpg`, `.jpeg`, `.png`, `.webp` or `.avif`, or one that is not there stops the build, as does an app without `sharp`. An image of `public/`, `![](/logo.svg)`, and one on another site, `![](https://...)`, are an `<img loading="lazy">` as written; one of another site warns at build unless the collection says otherwise (`remoteImages`). An address with a `\`, a blank or an entity in it is refused. **Every image of a collection's folder is published** with the build, used or not, as every image of `images/` is: a draft's picture goes in a folder whose name starts with `_`, which the build leaves out with its Markdown.

### Links

Every link a file makes inside the site is checked, and one that leads nowhere fails the build with the file and the line:

```text
content.ts: 2 problems in the content
  content/blog/hello.md:14: link ./gone.md is to content/blog/gone.md, and there is no such file
  content/blog/hello.md:21: link second.md#the-end names #the-end, and content/blog/second.md has no heading with that id
```

- A relative link to the file of an entry, `[next](./second.md#the-end)`, becomes the entry's address, `/blog/second#the-end` (`/blog/second/#the-end` under `trailingSlash = "always"`); the entry must exist, have a `url`, and have the heading. It may be of another collection.
- `#the-end` names a heading of the same file.
- A path of the site, `/blog/second#the-end`, is left as written; when it is the address of an entry its heading is checked, and when it is under a collection's addresses (`/blog/` of `/blog/[slug]`) and no entry is there, it is refused.
- A relative link to a file that is no entry - an example folder, a file of the repository - is refused unless the collection's `link` names its address. `path` is the file from the app root:

  ```ts no-check
  docs: { dir: "../docs", url: "/docs/[slug]", link: ({ path }) => `https://github.com/me/repo/blob/main/${path.replace(/^\.\.\//, "")}` },
  ```

- An address with a scheme is left alone when it is `http`, `https`, `mailto` or `tel`, and refused otherwise: `javascript:`, `data:`, `vbscript:`, however they are spelled - in any case, with entities, with a blank before it or a tab inside it. What `link` returns is asked the same, and refused rather than rewritten.

**Links to other sites.** New in 1.4.1. A link out is written like any other, `<a href="https://example.com">`: in the same tab, with no `rel`, which hands the other site nothing but the `Referer` borgo's [`Referrer-Policy`](security.md) already cuts to the origin. A collection that wants more says so:

```ts no-check
docs: { dir: "../docs", url: "/docs/[slug]", externalLinks: { rel: "noreferrer", target: "_blank" } },
```

- `rel` is link types in lower case, separated by a space - `"noopener noreferrer"`, `"nofollow"` for a collection whose links are not the site's own word - and `target` is `"_blank"`, a new tab, or left out. Anything else is refused where it is written, so nothing of the setting can reach an attribute it is not.
- **With `target: "_blank"` the `rel` always says `noopener`**, whether it was written or not: the page that opens must never be reachable through `window.opener` by the one it opened. Browsers do this by themselves today; the attribute says it to the ones that do not.
- A link out is one whose address has a host in it: `https://…`, `http://…` or `//…`. A page of this site written with its full address is one too - write the site's own pages as paths, which are also the links the build checks. `mailto:`, `tel:`, paths and `#fragments` are never touched, and neither is a link in [raw HTML](#raw-html), whose `<a>` gets `rel="noopener"` when it names no `rel`.

### Code

New in 1.4.1. The info string of a fence is kept whole. Every `key=value` after the language is its `meta`, and the ones that can be a `data-*` name are written on the `<pre>`, for a stylesheet or a script of the app to read:

````md
```tsx fw=react title="Theme.tsx"
export function Theme() {}
```
````

```html
<figure class="code"><figcaption>Theme.tsx</figcaption><pre class="code" data-lang="tsx" data-fw="react"><code class="language-tsx">…</code></pre></figure>
```

A name is lower case letters, digits and single hyphens; `title`, `file`, `filename` and `lang` are not repeated, a name starting with `borgo` is never written - the runtime finds its islands by `data-borgo-*`, and a fence must not make one - and eight at most are. The value is escaped like any attribute. A fence with nothing but a language is written as it always was.

A collection that wants more than an attribute - a set of tabs out of a run of fences, a copy button in the html, a diagram drawn at build - writes the block itself with `code`:

```ts no-check
docs: {
  dir: "../docs",
  url: "/docs/[slug]",
  // ```tsx fw=react, ```ts fw=vue, one after the other: one set, a pane per framework
  code: ({ meta, html, group, index }) => {
    if (!meta.fw) return undefined; // borgo's own html
    const open = index === 0 ? `<div class="code-set" data-frameworks="${group.map((f) => f.meta.fw).join(" ")}">` : "";
    const close = index === group.length - 1 ? "</div>" : "";
    return `${open}<div class="pane" data-fw="${meta.fw}">${html}</div>${close}`;
  },
},
```

| Field of the fence | What it is |
| --- | --- |
| `lang` | The first word of the info string, in lower case; `""` for none. |
| `title` | `title=`, `file=` or `filename=`, when there is one. |
| `meta` | Every `key=value` of the info string, `{ fw: "react", title: "Theme.tsx" }`; a bare word such as `no-check` is in `info` alone. |
| `info` | The info string as written. |
| `code` | The code as written, without its last line break. |
| `html` | What borgo writes for the block - escaped, coloured, captioned: wrap it, or leave it out. |
| `group`, `index` | The fences that follow one another with nothing but blank lines between them, this one included, each as `{ lang, title?, meta, info }`, and this one's place among them. A fence alone is a group of one; so is a fence inside a list or a quote. |
| `file`, `line` | Where the fence opens, for a message of your own. |

`undefined` keeps borgo's html. A function that throws, or returns anything but a string or `undefined`, fails the build at the fence's file and line. **What `code` returns is written as it is.** It is code of the app, run by the build, like `link` and the schema - not something a Markdown file can supply - and it is trusted the way a component is: `html` is already escaped, and anything the function takes from `code`, `meta` or `title` itself is its own to escape before it writes it. The [Content-Security-Policy](security.md#content-security-policy) still stands over the page: a `<script>` or an `onclick` returned here is refused by the browser as anywhere else.

### Raw HTML

Off by default: a tag written in the Markdown is shown as text, `<details>` and all, and an HTML comment is dropped. A collection that wants some opts in:

- `html: true` keeps the tags of a short list - text-level and structure: `details`, `summary`, `kbd`, `sub`, `sup`, `mark`, `abbr`, `div`, `span`, `figure`, the tables, the lists, `a`, `img` and the like - with the attributes that carry no behaviour: `class`, `id`, `title`, `lang`, `dir`, `role`, `aria-*`, and per tag `href`, `src`, `alt`, `width`, `height`, `colspan`, `open`, `datetime` and a few more.
- `html: ["details", "summary"]` keeps those tags alone, with the same attributes.

No `data-*` attribute is kept: borgo's runtime reads `data-borgo-island` and its siblings off the page, and a tag of the Markdown must not mount an island of the app. The tags are balanced over the entry: a closer that names no tag the entry opened is dropped, one that names an outer tag closes the inner ones first, and what is still open at the end of the entry is closed there - so a `<details>` may wrap Markdown, and no tag of the content closes an element of the page around it or swallows what follows. `id` is among the attributes kept, so a tag of the Markdown can be a link's target; an author can also give it an id the page itself uses, which is the author's to avoid. Either way, an event handler (`onclick`), `style`, an address of any scheme but `http`, `https`, `mailto` and `tel`, and any tag not kept are dropped or shown as text, and `script`, `style`, `iframe`, `object`, `embed`, `form`, `input`, `svg`, `math`, `template`, `base`, `link` and `meta` cannot be asked for. There is no setting that keeps HTML as it is: an embed is a component of the page, not a line of the Markdown.

## One file, and one file as many entries

New in 1.4.1. A collection is usually a folder, and sometimes one file: a `CHANGELOG.md`, a `ROADMAP.md`, the README of a package. `file` names it, in place of `dir`:

```ts no-check
changelog: { file: "../packages/borgo/CHANGELOG.md", url: () => "/changelog" },
```

The file is the collection's only entry, its slug the file's name, `CHANGELOG`. Nothing else of its folder is read, so two collections may each be a file of the same folder, which two `dir`s cannot; a file inside another collection's `dir` is refused, as a file belongs to one collection. Such a collection keeps no images: an image beside the file is refused with where to put it, since the folder - a package, the repository's root - is not the collection's to publish. `exclude` is for a `dir`, and `["!CHANGELOG.md"]`, the way to say this before `file`, is no longer needed. Under `borgo dev` an edit to the file rebuilds; another Markdown file beside it does not.

A file that is many things under many headings - a changelog is a release per `##` - is cut into entries with `split`:

```ts
// content.ts
import { defineContent } from "borgo-framework";
import { z } from "zod";

export const content = defineContent({
  collections: {
    releases: {
      file: "CHANGELOG.md",
      url: "/changelog/[slug]",
      schema: z.object({ date: z.iso.date(), compare: z.string().optional() }),
      split: {
        level: 2,
        // "## [1.4.0](https://github.com/me/app/compare/v1.3.0...v1.4.0) (2026-12-09)", as release-please writes it
        entry: ({ text, raw }) => {
          const release = text.match(/^(\d+\.\d+\.\d+\S*) \((\d{4}-\d{2}-\d{2})\)$/);
          if (!release) return null; // not a release: left out
          return { slug: release[1], title: release[1], data: { date: release[2], compare: raw.match(/\]\(([^)]+)\)/)?.[1] } };
        },
      },
    },
  },
});
```

- **An entry starts at each heading of `level`** and runs to the next heading of that level or of one above it. The heading is the entry's title and is left out of its `html`, as the `#` a file opens with is; what the file says before the first such heading - `# Changelog`, a line of introduction - belongs to no entry.
- **`split: 2`** alone is enough when the headings are the names: the title is the heading's text and the slug the id it would have had, `march-2026`, a second heading of the same text `march-2026-1`. In a collection that is one `file` that is the whole slug; in a `dir`, it follows the file's own, `2026/march-2026`, which a `url` with `[...slug]` takes.
- **`entry`** names each one: it is handed `{ text, raw, id, index, slug, data }` - the heading as a reader sees it, as it is written, its id, its place among the file's entries, and the file's slug and frontmatter - and returns `{ slug?, title?, data? }`, or `null` to leave the section out. `data` is added to the file's frontmatter, and the collection's `schema` reads the two together, once per entry: a release with no date is refused at its heading's line.
- **Each entry is an entry like any other**: its own `html`, `markdown`, `toc`, `excerpt`, `words` and address, in `content.feed`, `content.sitemap`, `content.llms` and the search index. Its headings are numbered by themselves, so the fifteen `### Features` of fifteen releases are each `#features` on their own page; on one page that draws them all, give each release's section an id of its own and leave the headings' aside.
- **A link to the file** from another collection - `[the changelog](../CHANGELOG.md)` - names no one entry, and is refused unless that collection's [`link`](#links) says where the file is shown. A link inside the file to another section's heading, `#section`, is asked of the entry it is in.

## Data: JSON, YAML and TOML

New in 1.4.1. Not everything a site is written from is prose: the runs of a benchmark, the people of a team, a price list. They are files of data beside the code, and a site used to turn them into a generated module with a script of its own. A collection with `kind: "data"` reads them as `content.ts` reads Markdown - once, at build, through the app's schema:

```ts alone
// content.ts
import { defineContent, type CollectionsOf } from "borgo-framework";
import { z } from "zod";

export const content = defineContent({
  collections: {
    // bench/results/run-2026-12-05.json, one entry per run: the schema keeps the figures a page draws
    runs: {
      dir: "bench/results",
      kind: "data",
      schema: z
        .object({ capturedAt: z.iso.datetime(), results: z.array(z.object({ app: z.string(), requestsPerSec: z.number() })) })
        .transform((run) => ({ captured: run.capturedAt, fastest: run.results.toSorted((a, b) => b.requestsPerSec - a.requestsPerSec)[0]?.app })),
      sort: (a, b) => (a.slug < b.slug ? 1 : -1),
    },
    // data/people.yaml, a list: one entry per person
    people: { file: "data/people.yaml", kind: "data", items: true, schema: z.object({ id: z.string(), name: z.string() }) },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
```

```tsx no-check
// pages/benchmarks.tsx, a server page
export default function Benchmarks() {
  const [latest] = content.getCollection("runs");
  return (
    <main>
      <p>The fastest: {latest?.data.fastest}</p>
      <ul>{content.getCollection("people").map((p) => <li key={p.id}>{p.data.name}</li>)}</ul>
    </main>
  );
}
```

- **The files** are every `.json`, `.jsonc`, `.yaml`, `.yml` and `.toml` under `dir`, or the one `file`; a name starting with `_` or `.` and what `exclude` names are left out, a symbolic link is refused, and a Markdown file or an image in the same folder is not the collection's - a run's report beside its JSON is simply not read.
- **An entry** is `{ collection, slug, id, file, data }` and nothing else: no `html`, no `title`, no `url`. `slug` is the file's path from the folder without its extension, `people/ada`; `id` its last part. `data` is what the schema returned, an object - or, without a schema, the file as written, which must then be an object.
- **The schema is where a large file becomes small.** It reads the whole file and its output is what the build keeps, so a 200 kB run reduced to the forty figures a page shows is forty figures in `.borgo/content.json` and in the render service's memory. A `Date` comes back a `Date`, as in a Markdown entry.
- **`items: true`** is for a file that is a list: each element is an entry, named by its `id` field, or its `slug`, or its place in the list from 1. In a collection that is one `file` that name is the whole slug, `ada`; in a `dir` it follows the file's, `teams/core/lead`. A file that is a list without `items` is refused, saying so.
- **`content.getCollection` and `content.getEntry`** read it as they read any collection, `site` included; `sort` orders it. `content.sitemap`, `content.feed`, `content.llms` and `content.searchIndex` throw for a data collection, which has no pages to list. With the `declare module` line, an entry is typed `ContentDataEntry` of the schema's output, and `entry.html` does not compile.
- **Checked like a frontmatter, at a file's size**: a key `__proto__` or `$borgoDate` anywhere in it, a YAML alias (`*name`) that repeats a value, more than a million values, nesting deeper than 64 and a file over 4 MiB are refused before the schema sees the file; so is a file that does not parse, with the parser's own first line, two files of one slug (`people.json` beside `people.yaml`), and a name that could not be a slug. A YAML tag is read as the plain value it tags.
- **The settings of prose** - `url`, `languages`, `split`, `html`, `search`, `link`, `code` and the rest - are refused on a data collection, and `items` on a Markdown one, where `content.ts` is written. `site` works as for any collection: two sites may each have a `pricing` entry in a collection of their own.
- **Under `borgo dev`** an edit to a file of data in the collection's folder rebuilds, as an edit to a Markdown file does; `borgo export` and `borgo start` read what the build wrote.

### References

A field that names an entry of another collection - a post's author, a project's owner - is declared, and the build checks it:

```ts no-check
people: { file: "data/people.yaml", kind: "data", items: true },
blog: { dir: "content/blog", url: "/blog/[slug]", references: { author: "people", reviewers: "people" } },
```

`author: ada` in a post's frontmatter must then be the slug of an entry of `people`, and `reviewers: [ada, grace]` every one of them; a name nobody has fails the build at the file, as a link that leads nowhere does. A field that is absent or null is no reference. It works from Markdown to data, from data to Markdown, and between two of a kind; the field is one of the data as the schema returned it, and the page reads the other entry itself, `content.getEntry("people", post.data.author)`.

## Several sites

New in 1.4.1. In an app with [`sites.ts`](sites.md) every site routes the same `pages/`, so `/docs/getting-started` is a page of each of them - and each has its own guide to show there. A collection says which site it is on with `site`, and two collections on different sites may hold the same addresses:

```ts no-check
// content.ts
const guide = (site: string, dir: string) => ({ dir, url: "/docs/[slug]", site, search: true });

export const content = defineContent({
  collections: {
    "docs-family": guide("family", "docs"),
    "docs-react": guide("react", "sites/react/docs"),
    "docs-vue": guide("vue", "sites/vue/docs"),
    // no site: on every one of them
    legal: { dir: "legal", url: "/legal/[slug]" },
  },
});
```

```tsx no-check
// pages/docs/[slug].tsx
export const hydrate = false;

export function loader({ params, site }: LoaderContext<"/docs/[slug]">) {
  const doc = content.getEntry(`docs-${site!.id}`, params.slug);
  return doc ? { doc } : notFound();
}
```

- **`site`** is an id of `sites.ts`, or a list of ids for a collection several sites share. One that `sites.ts` does not have, or a `site` in an app without `sites.ts`, fails the build by name.
- **An address is one entry per site.** Two entries at one address is still an error when a site has both - two collections of the site `vue`, or a collection of every site and one of a site - and the message says which site.
- **A link is checked against its own site.** `/docs/hooks` in a file of the site `vue` is asked of the entries on `vue`: that the site `react` has a page there does not make it one. A relative link to the file of an entry of another site is refused, since the path it would become is read under the site the page is on; a link from one site to another is that site's full address.
- **A collection is still one name.** Each has its own entries, its own search index, and its own answer to `content.sitemap`, `content.llms` and `content.feed`, so the files of each site read the collection of their site - `entries: ({ site }) => content.sitemap(`docs-${site.id}`)` in `sitemap.ts`. The `site` of a query is the guard for a name that is not computed: `content.sitemap("docs-react", { site: site.id })` is empty on every site but `react`.
- **The types** follow the names: `CollectionsOf<typeof content>` has a key per collection, and a name built from the site's id is checked when the id is typed.

## In several languages

On a site with [`i18n.ts`](i18n.md), a collection with `languages: true` takes each entry's language from its first folder, `content/blog/it/ciao.md`, or from `lang` in its frontmatter; a file in neither, a `lang` that is not a language of `i18n.ts`, and a folder and a `lang` that disagree are refused. The same slug in two languages is the same entry translated: `en/hello.md` and `it/hello.md`, each with the other in its `alternates`. An entry may exist in some languages and not in others. Under [`localePrefix: "never"`](i18n.md) an address is in no language, so an entry and its translations share one - `/blog/hello` - and the visitor's language picks which the page reads; `content.sitemap` lists that address once, and every `alternates` of the entry names it.

The `url` is then written without the language, as [`i18n.href`](i18n.md) names a page of `pages/[lang]/`, and each entry's address is the one `i18n.ts` gives it, translated path and all:

```ts
// i18n.ts: pathnames: { "/blog/[slug]": { it: "/diario/[slug]" } }
// content.ts: blog: { dir: "content/blog", url: "/blog/[slug]", languages: true }
// content/blog/it/ciao.md is at /it/diario/ciao, content/blog/en/hello.md at /en/blog/hello
```

```tsx
// pages/[lang]/blog/[slug].tsx
import { content, notFound, type LoaderContext } from "borgo-framework";

export const hydrate = false;

export function loader({ params, lang }: LoaderContext<"/[lang]/blog/[slug]">) {
  const post = content.getEntry("blog", params.slug, { lang });
  return post ? { title: post.title, html: post.html } : notFound();
}

export default function Post({ title, html }: { title: string; html: string }) {
  return <article><h1>{title}</h1><div dangerouslySetInnerHTML={{ __html: html }} /></article>;
}
```

A link between translations is a link between files, `[in Italian](../it/hello.md)`, and becomes the Italian address.

## A search index

`search: true` writes one JSON file per language - one in all, without `languages` - into `/assets` under a name that carries its hash, served for a year like every output of the build. Each row is a section: the opening of an entry, then one per `##` and `###`:

```json
{ "url": "/blog/hello", "slug": "hello", "title": "Hello", "heading": "A heading", "id": "a-heading", "text": "The first 140 characters of the section…" }
```

The page hands its address to a `"use client"` component, which fetches it when the reader goes to the search and not before:

```tsx
// components/search.tsx
"use client";

import { useState } from "react";

type Row = { url: string; title: string; heading?: string; id?: string; text: string };

export function Search({ index }: { index: string }) {
  const [rows, setRows] = useState<Row[]>();
  const [asked, setAsked] = useState("");
  const load = async () => rows ?? setRows(await (await fetch(index)).json());
  const found = asked && rows ? rows.filter((r) => `${r.title} ${r.heading ?? ""} ${r.text}`.toLowerCase().includes(asked.toLowerCase())) : [];
  return (
    <search>
      <input type="search" aria-label="Search the blog" value={asked} onFocus={load} onChange={(e) => setAsked(e.target.value)} />
      <ul>
        {found.slice(0, 8).map((r) => (
          <li key={r.url + (r.id ?? "")}>
            <a href={r.id ? `${r.url}#${r.id}` : r.url}>{r.heading ?? r.title}</a>
          </li>
        ))}
      </ul>
    </search>
  );
}
```

```tsx no-check
// pages/blog/index.tsx, above the list
<Search index={content.searchIndex("blog")} />
```

The scoring is the app's: the index is the data, and a component searches it as it likes. In an app without Intarsio the component is an [island](client-navigation.md#islands), `<Island name="Search" props={{ index: content.searchIndex("blog") }} />`.

## The sitemap and a feed

One line each:

```ts
// sitemap.ts
import { content, defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  entries: () => content.sitemap("blog"),
});
```

```ts
// feeds.ts
import { content, defineFeeds } from "borgo-framework";

export const feeds = defineFeeds({
  feeds: [{ path: "/[lang]/blog/feed.xml", title: "The blog", items: ({ lang }) => content.feed("blog", { lang }) }],
});
```

`content.sitemap` lists each entry's address, once per slug with its languages under `languages: true` (the address written without the language, as the sitemap wants it, which needs a `url` pattern rather than a function), its `lastModified` the `updated` or the `date` of the frontmatter when there is one. `content.feed` gives `{ title, url, date, updated?, summary, content }` per entry, newest first: `date` and `updated` from the frontmatter - an entry without a `date` makes the feed a `500` with the file named - `summary` the excerpt and `content` the HTML. A reader has no page to resolve a path against, so `origin` - `content.feed("blog", { lang, origin: "https://example.com" })` - writes every `href`, `src` and `srcset` of the HTML that is a path of the site under it; without it they stay paths.

And [`llms.ts`](sitemaps-and-feeds.md#llmstxt), the index a language model reads:

```ts
// llms.ts
import { content, defineLlms } from "borgo-framework";

export const llms = defineLlms({
  title: "The blog",
  sections: () => [{ title: "Posts", links: content.llms("blog", { lang: "en" }) }],
  full: true,
});
```

`content.llms` gives a link per entry, in the collection's order: its title and its address, its excerpt as the description, and its Markdown - HTML comments taken out - as the text `/llms-full.txt` carries.

## What the build does

`borgo build`, `borgo dev` and `borgo export` read `content.ts` in a process of their own, after the images are made and before the bundle, so a refused file stops the build before anything is bundled:

```text
  ✓ content · blog 12, docs 30 · 1.3 s
```

Every problem of every file is listed at once, with its file and line, up to fifty: a frontmatter that is not YAML or that the schema refuses (the line of the key the schema names), a file with no title, two files with one slug or one address, a name that would make an address with a space in it, a link that leads nowhere, an image the build cannot make. A frontmatter whose aliases (`*name`) repeat a value or name their own parent, with more than 10,000 values, or with a `__proto__` or `$borgoDate` key is refused before the schema sees it; a YAML tag, `!!binary`, is read as the plain value it tags. A file of more than 4 MiB is refused; a symbolic link in a collection's folder is refused, since whatever it points at would be published.

What it writes: `.borgo/content.json`, every entry of every collection, which the render service reads; the search indexes in `public/assets`; the images' sizes with those of `images/`. The schema's output must be what JSON carries, or a `Date`, which comes back a `Date`: a `Map`, a class or a `BigInt` is refused. The data of every entry is on the server, in memory, once: the borgo docs, 30 files and 824 KiB of Markdown, are 2.1 MiB of `content.json`, built in 1.2 seconds on a development laptop, code coloured.

Why these two libraries:

- **[marked](https://marked.js.org)** renders the Markdown: a dependency of `borgo-framework`, with no dependency of its own, GFM built in, and a renderer whose every element - a heading, a link, an image, a block of HTML - borgo replaces. Measured on the borgo docs: 440 ms; markdown-it, which needs five packages, 344 ms; remark with rehype, which needs a hundred, 7.4 s. markdown-it was faster by a quarter of a second on the whole docs and is safe by default too, but every site borgo replaces already used marked, and its tokens carry the raw text the line numbers are read from.
- **[highlight.js](https://highlightjs.org)** colours the code: an optional peer dependency, loaded by the build alone, like `sharp`. Its output is classes a theme styles. Measured on the 229 code blocks of the docs: 221 ms; Shiki, whose themes are those of VS Code and finer, took 712 ms after 590 ms of setup, wrote five times the bytes per block - every token carries its colour inline, twice for a light and a dark theme - and installs 12 MB against highlight.js's 5.

Neither runs at request time, and nothing of either reaches a browser.

## In development

`borgo dev` renders the content again when a Markdown file or an image of a collection's folder changes, or the one `file` of a collection, or `content.ts`, and restarts the render service with it, as for a page; the browser reloads. A link broken by the edit is a build error like any other: the terminal lists the problems with their lines, and the pages show it until a save fixes it. A collection whose folder is outside the app, `../docs`, is watched as well. `borgo start` reads what `borgo build` wrote.

## Security

- **Raw HTML is off.** A collection opts in, and even then only tags and attributes that carry no behaviour are kept; see [raw HTML](#raw-html).
- **Addresses are checked.** A link or an image with a scheme that can run code - `javascript:`, `data:`, `vbscript:` - stops the build, spelled in any case, with entities or with blanks inside it, and in raw HTML its attribute is dropped.
- **What is text is text.** `title`, `excerpt`, the `text` of `toc` and every field of a search row are plain text, entities decoded: put them in the page as text - `{entry.title}` in JSX, `textContent` in a client component - never as HTML. Only `html` is markup, and only `html` the build sanitised.
- **No new request path.** The content is rendered at build; a request reads an entry from memory. The [Content-Security-Policy](security.md#content-security-policy) is unchanged: the HTML carries no script and no event handler, the images are served from `/assets` and the anchors are plain links.
- **The frontmatter is checked by the app's schema**, and what it returns is what pages see; the build writes nothing it has not checked into `content.json`.

## Limits

- **Markdown, not MDX.** A component inside the prose is a page's job: render the entry's `html` and put the component beside it. MDX's JSX in a file is code, compiled with the app, and that is a different feature.
- **One folder per collection, one collection per folder**; or one [file](#one-file-and-one-file-as-many-entries) per collection.
- **A data entry is its data.** A [data collection](#data-json-yaml-and-toml) renders nothing and has no address: a page of its own reads it. CSV is not read.
- **Ids come from the headings**, by one of the two rules of `headingIds`; there is no `{#custom-id}`.
- **Link checking covers the site's own addresses.** An address on another host is not fetched.
- **The whole content is in the render service's memory.** Thousands of long articles are megabytes; a site with far more content than that wants a database and a page of its own.
- **Raw HTML is never kept as it is**, even on request.

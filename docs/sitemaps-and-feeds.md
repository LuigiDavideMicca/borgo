# Sitemap, robots.txt, feeds and llms.txt

What this covers: the files a site hands to crawlers and to feed readers. `sitemap.ts` lists the site's addresses, from the pages it has and the entries it adds, with the `hreflang` alternates of every language filled in; `robots.ts` writes `/robots.txt`; `feeds.ts` writes RSS 2.0, Atom and, from 2.0, JSON Feed feeds, one per language if the site has several, and links them from the head of every page; `llms.ts`, new in 1.4, writes `/llms.txt` for language models. From 2.0 a sitemap entry also names the page's images and videos, and the page as a news article. The render service answers them, the go front caches them as it caches a page, and `borgo export` writes them as files. New in 1.3: the job of `app/sitemap.ts`, `app/robots.ts` and a hand-written feed route in Next.js.

Each is a file at the app root, beside `index.html`, and each is optional: without it nothing changes, and a `robots.txt` of `public/` is served as it was.

## The sitemap

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  origin: "https://example.com",
  exclude: ["/login", "/account/[[...rest]]"],
  entries: async ({ api }) => {
    const { tasks } = await api("GET /api/tasks");
    return (tasks ?? []).map((task) => ({ path: `/tasks/${task.ID}`, changeFrequency: "weekly" as const }));
  },
  revalidate: 3600,
});
```

`/sitemap.xml` then lists, under the origin:

- **every page without a param**, in the order of the route table - `/`, `/about`, `/contact` - less those `exclude` names and less an address [`redirects.ts`](pages-and-routing.md#redirects) answers. `exclude` takes addresses as page files name them: `/login`, `/docs/[...path]`, `/account/[[...rest]]` for `/account` and everything under it. `routes: false` turns the list off.
- **what `entries()` returns**, after them. An entry is `{ path, lastModified?, changeFrequency?, priority? }`: `path` a path of the site, written as you would type it (`/blog/città` and `/blog/citt%C3%A0` are the same address), `lastModified` a `Date`, a day as `2026-12-07` or an ISO time with its zone, `2026-12-07T10:00:00Z` (a day of the calendar, years 1 to 9999; any other spelling is refused, since `Date` would read it in the server's zone), `changeFrequency` one of `always`, `hourly`, `daily`, `weekly`, `monthly`, `yearly`, `never`, `priority` from `0.0` to `1.0`. An entry for an address the first list already has replaces it in place, which is how a page without params gets a `priority`.

`entries()` is called with `{ api, apiUrl }`: the typed api client a loader has, calling as nobody - no cookie, no session. Nothing of the request that asked for the sitemap reaches it.

| Field | What it is | Default |
| --- | --- | --- |
| `origin` | `https://example.com`, what every address is written under: a scheme and a host, nothing else. | `origin` of `i18n.ts`, then [`BORGO_ORIGIN`](#an-origin-known-only-where-the-app-runs) |
| `routes` | The pages without a param, listed on their own. | `true` |
| `exclude` | Addresses left out of that list. | none |
| `entries` | `(context) => entries`, async or not. | none |
| `revalidate`, `tags` | As a [cached page](pages-and-routing.md#cached-pages)'s: how long the front keeps the answer, and the tags that drop it. | computed on every request |
| `indexNow` | `{ key }`: the key served at `/<key>.txt`, for [`borgo indexnow`](#indexnow). | none |

The build refuses, naming the entry: an `origin` that is not a scheme and a host, a malformed `exclude`. With no origin here or in `i18n.ts` the build passes and says so, and the app boots only where [`BORGO_ORIGIN`](#an-origin-known-only-where-the-app-runs) is set. `entries()` is checked each time it runs, and a bad entry is a `500` for the sitemap with the reason in the log, never a sitemap with the entry quietly dropped: a path with a query, a fragment or a dot segment, a path no page answers, the same address twice, a date that is not one, a `priority` out of range. Behind the front's cache, a regeneration that fails keeps the last good copy serving; with no copy yet, every request computes the sitemap afresh and the front tries again for one to share every five seconds, under `"manual"` too. One hostile title or slug in the data is enough for that, by design: check what users write before it reaches `entries()`.

### In several languages

On a site with [`i18n.ts`](i18n.md), a page of `pages/[lang]/` is listed once per language, each at its translated address, each naming all of them and `x-default`:

```xml
<url><loc>https://example.com/it/chi-siamo</loc>
  <xhtml:link rel="alternate" hreflang="en" href="https://example.com/en/about"/>
  <xhtml:link rel="alternate" hreflang="it" href="https://example.com/it/chi-siamo"/>
  <xhtml:link rel="alternate" hreflang="x-default" href="https://example.com/en/about"/>
</url>
```

An entry names such a page without its language, as `i18n.href` names it, and says which languages it exists in. An article written in two of three languages is listed in those two, each pointing at the other:

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

const posts = [
  { slug: "hello", languages: ["en", "it"] as const, updated: "2026-11-30" },
  { slug: "solo", languages: ["it"] as const, updated: "2026-12-02" },
];

export const sitemap = defineSitemap({
  entries: () =>
    posts.map((post) => ({ path: `/guide/${post.slug}`, languages: [...post.languages], lastModified: post.updated })),
});

```

The rules, which are Google's:

- `languages` absent is every language of `i18n.ts`; a language outside it is refused.
- `x-default` is the address in the default language, and only when the page exists in it.
- A page in one language has no alternates: there is nothing to point to.
- An entry written with its language, `/en/guide/hello`, is refused: it would come out as `/en/en/guide/hello`. A page outside `pages/[lang]/` is written as itself, and takes `alternates: { de: "https://example.de/..." }` by hand if it has versions somewhere else.
- When a path could be a page of `pages/[lang]/` and a page outside it, the more specific route names it; a tie is the localized one.

### Large sites

The protocol allows 50,000 addresses or 50 MiB to a file. Past either, `/sitemap.xml` is a sitemap index naming `/sitemaps/1.xml`, `/sitemaps/2.xml` and so on - every address of one segment under `/sitemaps/` is the sitemap's, a part or a `404`, and the build refuses a page or a file there - each a part of the list, each with the newest `lastModified` of its addresses. Every part comes from the same `entries()`, called again: an index read under one revalidation and a part under the next can disagree for that window, as two pages of any list can.

### Images, videos and news

New in 2.0. An entry of `entries()` may say what the page shows, in the three extensions of the protocol search engines read: the images on it, the videos on it, and the page as a news article.

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  origin: "https://example.com",
  entries: () => [
    {
      path: "/tasks/7",
      images: ["/photos/harbour.jpg", { url: "https://cdn.example.com/pier.jpg" }],
      videos: [
        {
          thumbnail: "/photos/mooring.jpg",
          title: "Mooring a boat",
          description: "How a boat is tied to the pier, knot by knot.",
          content: "https://media.example.com/mooring.mp4",
          duration: 312,
          published: "2026-12-07",
        },
      ],
      news: { publication: { name: "The Harbour Gazette", language: "en" }, date: "2026-12-23T08:00:00+01:00", title: "The pier reopens" },
    },
  ],
});
```

```xml
<url><loc>https://example.com/tasks/7</loc>
  <image:image><image:loc>https://example.com/photos/harbour.jpg</image:loc></image:image>
  <image:image><image:loc>https://cdn.example.com/pier.jpg</image:loc></image:image>
  <video:video><video:thumbnail_loc>https://example.com/photos/mooring.jpg</video:thumbnail_loc><video:title>Mooring a boat</video:title>…</video:video>
  <news:news><news:publication><news:name>The Harbour Gazette</news:name><news:language>en</news:language></news:publication>
    <news:publication_date>2026-12-23T07:00:00.000Z</news:publication_date><news:title>The pier reopens</news:title></news:news>
</url>
```

Every address among them is a path of the site, written under the origin, or an `http(s)` address as it is - a picture on a CDN's host is fine. A path takes no query: an address with one, such as a picture of [`/_image`](images.md#a-picture-named-at-run-time), is written whole, `https://example.com/_image?src=…`. A file declares the namespace of an extension when one of its own entries uses it, and not otherwise: a sitemap with none of this is byte for byte the file it was.

**`images`** - a list of 1 to 1000 addresses, each a string or `{ url }`. The protocol's image extension is the address alone since 2022, when the caption, the title, the place and the licence were retired; an object with any of them is refused rather than written to be ignored.

**`videos`** - a list of:

| Field | What it is |
| --- | --- |
| `thumbnail`, `title`, `description` | Required: the picture a result shows, a title of at most 100 characters, a description of at most 2048. |
| `content`, `player` | The media file itself, and a player of it. One of the two is required. |
| `duration` | Seconds, a whole number from 1 to 28800. |
| `published`, `expires` | When it was first published, and when it stops being available: dates as `lastModified` takes them. |
| `rating`, `views` | From `0.0` to `5.0`; a whole number. |
| `tags` | At most 32 texts. |
| `familyFriendly` | `false` for a video shown only with safe search off. |
| `restriction` | `{ relationship: "allow" \| "deny", countries: ["IT", "FR"] }`, ISO 3166 codes. |
| `platform` | `{ relationship: "allow" \| "deny", platforms: ["web", "mobile", "tv"] }`. |
| `requiresSubscription`, `live` | `true` or `false`. |
| `uploader` | A name, or `{ name, info? }` with the page about them. |

They are written in the order the extension's schema lists them, `true` and `false` as `yes` and `no`.

**`news`** - `{ publication: { name, language }, date, title }`: the publication as its own site names it, the article's language as two or three letters (`en`, `it`) or `zh-cn` or `zh-tw`, when it was first published, and its title. For a page of `pages/[lang]/`, leave `language` out: the article is listed once per language, each in the language of its address (`pt-br` is written `pt`), and a language given for an entry listed in several is refused. A news crawler reads the articles of the last two days and at most 1000 of them: give `news` to those entries and to no older one - a sitemap whose entries name more than 1000 articles is refused, and borgo does not drop an old article's `news` for you, since the date an article counts from is yours to say.

Each is checked when `entries()` is, and a bad one is the same `500` with the entry named in the log - [`BORGO_E4110`](errors.md#borgo_e4110) for `images`, [`BORGO_E4111`](errors.md#borgo_e4111) for a video, [`BORGO_E4112`](errors.md#borgo_e4112) for `news`: a field that is none of the above (`thumbnail_loc` for `thumbnail`), a missing required one, a number out of its range, an address that is not one. Every text is escaped as XML, as the rest of the file is. The extensions count toward the 50 MiB of a file, namespaces included, and [`content.sitemap`](content.md#the-sitemap-and-a-feed) writes none: map over its entries to add them.

### IndexNow

[IndexNow](https://www.indexnow.org) is how a site tells Bing, Yandex, Seznam, Naver and the other engines that take part that an address changed, instead of waiting to be crawled. New in 1.4. It takes two things: a key the site serves, and a request naming the addresses.

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  origin: "https://example.com",
  indexNow: { key: "1f0e4bd4c3a24c8b9d7e6f5a4b3c2d1e" },
});
```

With `indexNow`, the render service answers `/<key>.txt` with the key, cached until the next build and written by `borgo export`, where IndexNow looks for it. The key is 8 to 128 letters, digits and dashes - `openssl rand -hex 16` writes one - and it is no secret: anyone can read it at that address, and it proves only that whoever sends addresses of the site can put a file on it.

Then, after a deploy:

```bash
borgo indexnow             # the addresses new or changed since the last run
borgo indexnow --dry-run   # what would be sent, sending nothing
borgo indexnow --all       # every address of the sitemap
```

The command reads `sitemap.ts` for the key, and the origin as the sitemap is written under it - `sitemap.ts`'s, then `i18n.ts`'s, then `BORGO_ORIGIN` of the shell it runs in - checks that `<origin>/<key>.txt` answers the key - a key the site does not serve yet makes every address sent with it refused, so the command stops instead - and reads the sitemap the site serves now, `<origin>/sitemap.xml` and its parts, keeping only addresses of the origin and following no redirect. What changed is an address it has not sent before, or one whose `lastModified` moved since: it remembers what it sent, with the `lastModified` it had, in `.borgo/indexnow.json`, so the machine that runs it after each deploy is the one that remembers. The addresses go to `https://api.indexnow.org/indexnow` in batches of 10,000, one `POST` each; `--endpoint https://www.bing.com/indexnow` names another engine's, which shares them all the same. A batch the endpoint refuses stops the rest, saying why, and is sent again next time.

Nothing runs it for you: not a build, not `borgo start`, not an export. A step after the deploy in CI that runs `borgo indexnow` is the usual place, and the only network calls are the ones that command makes, to the origin and to the endpoint.

## robots.txt

```ts
// robots.ts
import { defineRobots } from "borgo-framework";

export const robots = defineRobots({
  rules: [
    { userAgent: "*", allow: "/", disallow: ["/account", "/api/"] },
    { userAgent: ["GPTBot", "CCBot"], disallow: "/" },
  ],
});
```

```text
User-Agent: *
Allow: /
Disallow: /account
Disallow: /api/

User-Agent: GPTBot
User-Agent: CCBot
Disallow: /

Sitemap: https://example.com/sitemap.xml
```

Next's shape and output, line for line: `rules` one group or a list of them, each `{ userAgent?, allow?, disallow?, crawlDelay? }`; `sitemap`, absolute addresses, or `false`; `host`. The sitemap of `sitemap.ts` is named under its origin unless `sitemap` says otherwise. A user agent is a crawler's name - letters, digits, `-`, `_` - or `*`; a path starts with `/` or `*`; a space, a `#` or a control character in either is refused where the file is written, since it would end a line or start a comment.

The file is read once per boot and the front keeps the answer until the next build. **`BORGO_NOINDEX` comes first**: on a [staging copy](recipes.md#a-staging-copy-of-the-app) the front answers `/robots.txt` with `Disallow: /` before the render service is asked, whatever `robots.ts` says.

## Feeds

```ts
// feeds.ts
import { defineFeeds } from "borgo-framework";

export const feeds = defineFeeds({
  origin: "https://example.com",
  feeds: [
    {
      path: "/blog/feed.xml",
      title: "The blog",
      description: "Notes on building things",
      link: "/blog",
      items: async ({ api }) => {
        const { tasks } = await api("GET /api/tasks");
        return (tasks ?? []).map((task) => ({ title: task.title, url: `/tasks/${task.ID}`, date: task.CreatedAt }));
      },
      revalidate: 600,
    },
  ],
});
```

A feed is RSS 2.0 unless it says `format: "atom"`, or `format: "json"` for [JSON Feed](#json-feed). It takes `title` and `description`, strings or functions of `{ lang }`; `link`, the page it is the feed of, `/` when absent; `author`, a name or `{ name, email?, url? }`, for every item that names none; `items`, called as `entries()` is; `head`; `revalidate` and `tags`. An item is:

| Field | What it is |
| --- | --- |
| `title` | Plain text, required. |
| `url` | A path of the site, written under the origin, or an `http(s)` address. |
| `date` | When it was published: a `Date`, `2026-12-07` or an ISO time with its zone, as `lastModified` is. |
| `updated` | When it last changed; Atom's `<updated>`, `date` when absent. |
| `summary` | Plain text: RSS's `<description>`, Atom's `<summary>`. |
| `content` | The whole item as HTML: RSS's `<content:encoded>`, Atom's `<content type="html">`. Write its links and images with absolute addresses: a reader has no page to resolve a path against, and borgo does not rewrite your HTML. |
| `author` | A name, or `{ name, email?, url? }`. RSS's `<author>` is an email address, so a name alone goes in `<dc:creator>`. |
| `id` | Stable across a change of `url`: the RSS `<guid>`, the Atom `<id>`, which Atom wants as a URI - `tag:example.com,2026:post-1`. The `url` when absent. |

Every text is escaped as XML, a character XML 1.0 cannot carry - a control character, a lone surrogate - is replaced with `U+FFFD`, and HTML content goes in a CDATA section that a `]]>` in it cannot end. An Atom feed needs an author for every entry, on the feed or on each item, and the feed is refused without one.

### JSON Feed

New in 2.0. `format: "json"` writes the feed as [JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/), the same declaration and the same items:

```ts
// feeds.ts
import { defineFeeds } from "borgo-framework";

export const feeds = defineFeeds({
  origin: "https://example.com",
  feeds: [
    {
      path: "/blog/feed.json",
      format: "json",
      title: "The blog",
      link: "/blog",
      items: () => [{ title: "Hello", url: "/blog/hello", date: "2026-12-07", summary: "A first post", content: "<p>Hello.</p>" }],
    },
  ],
});
```

```json
{
  "version": "https://jsonfeed.org/version/1.1",
  "title": "The blog",
  "home_page_url": "https://example.com/blog",
  "feed_url": "https://example.com/blog/feed.json",
  "items": [
    {
      "id": "https://example.com/blog/hello",
      "url": "https://example.com/blog/hello",
      "title": "Hello",
      "content_html": "<p>Hello.</p>",
      "summary": "A first post",
      "date_published": "2026-12-07T00:00:00.000Z"
    }
  ]
}
```

| Of the declaration or the item | In the feed |
| --- | --- |
| `title`, `description`, `link`, the feed's own address | `title`, `description`, `home_page_url`, `feed_url` |
| the language of a `/[lang]` feed | `language` |
| `author` | `authors`, one of `{ name, url? }`. The format has no field for an email, so an `email` is not written. |
| `id`, `url`, `title`, `summary` | `id` (any text: it need not be a URI, as Atom's must), `url`, `title`, `summary` |
| `content` | `content_html`. The format wants a content in every item: one without `content` gets `content_text`, its `summary`, or its `title` when it has neither. |
| `date`, `updated` | `date_published`, `date_modified`, in UTC |

It is answered as `application/feed+json; charset=utf-8`, linked from the head with that type, cached and exported like the other two. The whole document is written by `JSON.stringify`: a quote, a control character or half a surrogate pair in a title is an escape inside its string, never a way out of it. No author is required. The format's other fields - `icon`, `favicon`, `next_url`, attachments, an item's `image` and `tags` - are not written: there is nothing in a declaration to write them from. Give the path the extension `.json`: a static host then serves it as `application/json`, which readers take.

**One feed per language.** A `path` that starts with `/[lang]` is a feed in each language of `i18n.ts`, `items` called with `lang`:

```ts
// feeds.ts
import { defineFeeds } from "borgo-framework";
import { i18n } from "@/i18n";

const guide = [{ slug: "start", date: "2026-12-07", title: { en: "Getting started", it: "Per cominciare" } }];

export const feeds = defineFeeds({
  feeds: [
    {
      path: "/[lang]/guide/feed.xml",
      title: ({ lang }) => (lang === "it" ? "La guida" : "The guide"),
      items: ({ lang }) => {
        const language = (lang ?? i18n.defaultLanguage) as (typeof i18n.languages)[number];
        return guide.map((page) => ({
          title: page.title[language],
          url: i18n.href(language, "/guide/[...slug]", { slug: [page.slug] }),
          date: page.date,
        }));
      },
    },
  ],
});
```

**In the head.** Every document links the feeds of its language - `<link rel="alternate" type="application/rss+xml" title="La guida" href="https://example.com/it/guide/feed.xml">` - and a client navigation to a page in another language swaps them; a feed of no language is linked from every page. `head: false` leaves a feed out of the head.

A feed's path is a fixed address - `[lang]` as its first segment is the one param it takes - outside borgo's own prefixes (`/api`, `/__borgo`, `/assets`, `/healthz`, `/readyz`, `/metrics`, `/ws`) and other than the sitemap's and `robots.txt`'s. Give it an extension, `.xml`: on a static host the extension is what decides the content type.

## llms.txt

```ts
// llms.ts
import { defineLlms } from "borgo-framework";

export const llms = defineLlms({
  title: "Tasks",
  summary: "A task list with a Go api and pages rendered by React.",
  details: "Every task has an address of its own, and the api is documented at /docs/api.",
  sections: async ({ api }) => {
    const { tasks } = await api("GET /api/tasks");
    return [
      { title: "Docs", links: [{ title: "Getting started", url: "/docs/start", description: "install and run it" }] },
      { title: "Tasks", links: (tasks ?? []).map((task) => ({ title: task.title, url: `/tasks/${task.ID}` })) },
      { title: "Optional", links: [{ title: "Source", url: "https://github.com/example/tasks" }] },
    ];
  },
  revalidate: 3600,
});
```

`/llms.txt` is then the markdown index [llmstxt.org](https://llmstxt.org) describes, for a language model that reads the site: the title as the one `#` heading, the summary as a `>` line under it, the details, and a `##` section per entry of `sections` with a list of links.

```text
# Tasks

> A task list with a Go api and pages rendered by React.

Every task has an address of its own, and the api is documented at /docs/api.

## Docs

- [Getting started](https://example.com/docs/start): install and run it
```

| Field | What it is | Default |
| --- | --- | --- |
| `title` | The name of the site: one line. A function of `{ api, apiUrl, site? }` too, new in 1.4, for an app with [several sites](sites.md#the-files-of-each-site), checked on what it returns; async or not since 1.4.1, as `sections` is. | required |
| `summary` | The site in a sentence: one line. A function too, as `title`. | none |
| `details` | More prose before the sections: paragraphs and lists, no heading. A function too, as `title`. | none |
| `sections` | A list of `{ title, links }`, or a function of `{ api, apiUrl }` returning one, async or not. A link is `{ title, url, description?, content? }`. | required |
| `full` | Also `/llms-full.txt`: every link of every section as a `###` heading, its address, its description and its `content`, the text it leads to, as markdown. | `false` |
| `origin` | `https://example.com`, what a path is written under. | `origin` of `sitemap.ts`, then of `i18n.ts`, then [`BORGO_ORIGIN`](#an-origin-known-only-where-the-app-runs) |
| `revalidate`, `tags` | As a [cached page](pages-and-routing.md#cached-pages)'s. | computed on every request |

A link's `url` is a path of the site, written under the origin, or an `http(s)` address; a section named `Optional` is llmstxt.org's for the links a reader with little room may skip. The sections are not the pages: a page has no title borgo could read without rendering it, so what is listed, and in what words, is what `sections` returns - the pages the site wants read first, from the api as `entries()` reads them for the sitemap.

`defineLlms` refuses, where it is written, a title, a summary, a section title, a link's title or description that is empty or runs over a line, and a line of `details` that starts with `#` or is underlined with `=` or `-`: each would start a heading or a link of its own. The title, the summary, a section's title and a link's title and description are text: every character markdown reads as markup - `` \ ` * _ [ ] < > # | `` - is escaped, and a link's address has its parentheses, spaces and angle brackets encoded, so what the data holds cannot close a link early, write another, or slip in emphasis, code or HTML. A link's `content` is markdown and stays markdown, with its headings moved three levels down - `#` is `####`, and none goes past `######` - so that nothing in it can start a `##` section or a `###` link of `/llms-full.txt`; fenced code is left as it is. `details` is the one text written as it is: it comes from `llms.ts` itself, and is refused a heading. A function's sections are checked each time it runs, and a bad one is a `500` with the reason in the log, never a file with the link dropped.

## Where they are answered

The render service answers `/sitemap.xml`, `/sitemaps/<n>.xml`, `/robots.txt`, every feed, `/llms.txt` and `/llms-full.txt` after [`middleware.ts`](middleware-and-authorization.md) and before the router: a `[slug]` page or a catch-all steps aside for them, as it would for a file of `public/`. A `GET` or a `HEAD`; anything else is a `405`. The content types are `application/xml`, `text/plain` - `llms.txt` too, which is markdown a browser and a crawler both show as text -, `application/rss+xml`, `application/atom+xml` and `application/feed+json`, each with `charset=utf-8`.

Each address is declared to the go front as a page is, with the `revalidate` and `tags` of its file - `robots.txt` as `"manual"` - so with `revalidate` the front answers from its cache, a `RevalidateTag("posts")` from Go drops the sitemap and the feed that declared `posts`, and the access log names the address by its route. Without `revalidate`, the sitemap and the feeds are computed on every request, as a page without it is rendered on every request. Under `borgo dev` nothing is cached.

**The origin is declared, never read from the request.** In an app with [`sites.ts`](sites.md#the-files-of-each-site), every file answers for each site under that site's origin, and its functions are told the site; the rest of this paragraph is an app without one. Every absolute address is written under `origin` of the file, or of `i18n.ts`, or of `BORGO_ORIGIN` - `llms.ts` asks `sitemap.ts` after its own, then the same two: not the `Host` a request carried, not `X-Forwarded-Host`, not `Forwarded`. A copy of the site reached under another name - a staging host, an IP address, a header a client made up - answers the same bytes, and the front's cached copy is the same for everybody.

### An origin known only where the app runs

An app that other people host - a product each of them runs under a domain of their own - cannot write its origin into `sitemap.ts`: the build does not know it. It leaves `origin` out, and whoever runs it sets `BORGO_ORIGIN`:

```bash
BORGO_ORIGIN=https://forum.example.org bunx borgo start
```

`BORGO_ORIGIN` is read by the render service once, at boot, from its environment, and is the origin of last resort: of `sitemap.ts`, `feeds.ts`, `llms.ts`, `robots.txt`'s `Sitemap:` line, the [cards](social-cards.md) and the `hreflang` alternates of [`i18n.ts`](i18n.md), wherever none of them declares one - and the [`origin` a page's `head` is told](pages-and-routing.md#the-origin-of-a-page), for its canonical link. A declared origin wins, and when one differs from `BORGO_ORIGIN` the boot says so in one line. The value is a scheme and a host, as `origin` is - `https://example.com`, a port if it is not the default, no path, no query, no credentials, lower case - and anything else refuses the boot, naming the variable: `BORGO_ORIGIN: "https://example.com/app" must be a scheme and a host only, written as "https://example.com" - no path, query, upper case or default port`. A trailing `/` is dropped.

A build with a `sitemap.ts`, a `feeds.ts` or an `llms.ts` that names no origin, in an app whose `i18n.ts` names none either, passes and says `sitemap.ts names no origin, nor does i18n.ts - the app boots only where BORGO_ORIGIN is set`. A boot without it refuses, naming the file and what to set, as does a page with a card and no origin from any of them. Nothing of a request is consulted at any point: the variable is the deployment's word, as the declared origin is the app's. A production boot also says, in one line per origin, when `BORGO_ORIGIN` or a declared origin is plain `http` or names this machine - `localhost`, `127.0.0.1`, `[::1]`: the sitemap, the feeds and the cards would lead every reader there. It is said, not refused, since a copy on a private network may mean it. `borgo export` reads it too.

## What the build refuses

The same address answered twice is a build error, as two redirects for one address are:

- a file of `public/` at one of these addresses - `public/sitemap.xml` beside `sitemap.ts`, `public/robots.txt` beside `robots.ts`, `public/llms.txt` beside `llms.ts`, `public/<key>.txt` beside an `indexNow` key, anything in `public/sitemaps/`;
- a page written for the address, `pages/sitemap.xml.tsx`, or one of a single segment under `/sitemaps/`, `pages/sitemaps/[n].tsx` or `pages/sitemaps/about.tsx`;
- a redirect from it, unless it says `override: true`, and then the redirect wins;
- two feeds at one address, and a feed path under `/[lang]` on a site without `i18n.ts`;
- a feed at `/llms.txt` or `/llms-full.txt`, which are `llms.ts`'s;
- a file at the root named `sitemap.ts`, `robots.ts`, `feeds.ts` or `llms.ts` that exports no `sitemap`, `robots`, `feeds` or `llms`.

## borgo export

`borgo export` writes `sitemap.xml` (with its parts over the limits), `robots.txt`, the IndexNow key file, the feeds, `llms.txt` and `llms-full.txt` into `dist/site`, from the same code. A static host has nothing at an address the export did not write, so an address the sitemap lists without an exported page - a page with a loader and no `prerender`, a cached one, a guarded one - is left out of it and out of the alternates of the others, and the export says which; a sitemap written for `borgo start` exports without a second version of it. A file `middleware.ts` or `api/middleware.go` guards is skipped, as a guarded page is.

## Limits

- **A query in a sitemap address** is refused: a sitemap lists pages, and a query is a page's state. Pagination that is a path, `/blog/page/2`, is fine.
- **The extensions are what an entry says.** Nothing reads a page to find its pictures or its videos; a page gets `images`, `videos` or `news` from `entries()`, and a page listed on its own has none until an entry names it. An old article's `news` is not dropped for you.
- **A JSON Feed is the fields a declaration has.** No `icon`, no attachments, no `image` or `tags` of an item, no `next_url`: a feed is one document.
- **HTML in `content` is not rewritten**: relative links stay relative.
- **One origin per file.** A site served under two hosts lists the one it declares, or the one `BORGO_ORIGIN` names; that is the point of declaring it.

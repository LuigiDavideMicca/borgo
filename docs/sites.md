# More than one site from one process

How one borgo app serves several sites - each under its own names and origin, with its own sitemap, `robots.txt`, feeds, cards, `llms.txt`, canonical links, analytics and look - from one process: which site a request is for and who decides it, what a page and a handler read of it, what is kept apart per site in the page cache and at a CDN, and what a name no site answers under gets. New in 1.4, and stable.

Customers that sign up and leave while the app runs, each with sessions and files of its own, are [tenants](tenancy.md#tenants-or-sites) and not sites.

## sites.ts

One file at the root of the app names the sites:

```ts
// sites.ts
import { defineSites } from "borgo-framework";

export type SiteData = { brand: string; pkg: string; color: string };

export const sites = defineSites({
  default: "family",
  sites: {
    family: {
      origin: "https://smart-state.example.com",
      hosts: ["smart-state.example.com", "www.smart-state.example.com"],
      data: { brand: "smart-state", pkg: "@smart-state/core", color: "#0b7a75" },
    },
    react: {
      origin: "https://react-smart-state.example.com",
      data: { brand: "react-smart-state", pkg: "@smart-state/react", color: "#149eca" },
      analytics: {
        src: "/_u/script.js",
        attributes: { "data-website-id": "e7231413-37c7-4fc0-8067-d9c83d998686" },
      },
    },
  },
});
```

- **The key** is the site's id: a lower-case letter, then letters, digits and hyphens, at most 32. It is what the pages, `borgo.Site(r)` and the cache tags name the site by.
- **`origin`** is the scheme and host every absolute address of the site is written under: its canonical links, its sitemap, `robots.txt`'s `Sitemap:` line, its feeds, its cards, its `hreflang` alternates and its `llms.txt`. One origin is one site.
- **`hosts`** are the names the site answers under, exact and in lower case: the origin's host when absent, and when present they must include it. A name answers for one site. No wildcard, no port, and no loopback name - those are the default site's (below).
- **`data`** is anything JSON carries as it is - a name, colours, a package name, a theme - read with [`useSite()`](#what-a-page-reads) on the server and in the browser. It is sent to the browser in every document: nothing secret goes here.
- **`analytics`** is [a script every document of the site loads](#analytics-per-site): `src`, a path of the site or an `https://` address, and `attributes`, `data-*` names and `crossorigin`, `referrerpolicy`, `integrity`.
- **`default`** is the site of a request on a loopback name - a health check, `curl http://127.0.0.1:3000` - and of `borgo export`. The first of `sites` when absent.

`defineSites` refuses, where it is written, everything that would send a request to the wrong site or write an address no site answers: a name twice, an origin twice, an origin whose host is not among the site's names, data a function or a `Date` would not survive JSON as, an analytics attribute that is an event handler. The value it returns is the table, browser-safe: `sites.get("react")?.origin` is the address to link one site from another.

The build reads `sites.ts` and writes its names and origins into `.borgo/site.json`, which the go front reads at boot, before the first request.

## Which site a request is for

The go front decides, once, at the door, from the request's `Host` and the table - never from anything else the request says:

1. **`BORGO_SITE`**, when set, pins every request to that site, whatever its `Host`: a deployment that runs one site of the table, or a local run of another than the default. A value that is not a site's id refuses the boot. To read one site of a running process - `curl -H 'Host: react.example.com' http://127.0.0.1:3000/` - or to check it, [`borgo check --site react`](testing.md#the-whole-site-borgo-check) and `--all-sites`, nothing is pinned and nothing restarted.
2. **A name of a site** is that site.
3. **A loopback name** - `localhost`, `127.0.0.1`, `[::1]` - is the default site's, so a health check and a local run answer. Under `borgo dev`, `<id>.localhost` is the site of that id: `http://react.localhost:3000` is the `react` site, and browsers send every `*.localhost` name to this machine.
4. **Any other name** is answered `421 Misdirected Request`, and nothing renders - or, when `redirects.ts`'s [`hosts`](pages-and-routing.md#hosts) has a `canonical` line, it is sent there: the default site's origin when the line names no `to`, or another site's origin when it does. A site's own names are never sent there.

`redirects.ts`'s `hosts.redirects` still moves names before any of this - an old domain to a site's origin - and the build refuses a line that would move a name a site answers under, since the name would answer for its site and move at once.

The front tells the render service in `X-Borgo-Site`, a header a client cannot send: one it sends is deleted at the door. The render service believes it only behind the boot's key, as it believes the session.

A reverse proxy in front passes the browser's `Host` on - Caddy does by default; nginx needs `proxy_set_header Host $host` - or every request is on a name no site answers under.

## What a page reads

```tsx
// pages/index.tsx
import { useApi, useSite, type Head, type HeadContext } from "borgo-framework";

// what sites.ts declares as data, exported there beside the table
type SiteData = { brand: string; pkg: string; color: string };

export const hydrate = false;

export const head = (_: unknown, { site }: HeadContext): Head => ({
  title: (site!.data as SiteData).brand,
  links: [{ rel: "canonical", href: site!.origin + "/" }],
});

async function Count() {
  const api = useApi();
  const { data } = useSite<SiteData>();
  const { tasks } = await api("GET /api/tasks");
  return (
    <p>
      {data.pkg}: {tasks?.length ?? 0}
    </p>
  );
}

export default function Home() {
  const { data } = useSite<SiteData>();
  return (
    <main style={{ borderTop: `4px solid ${data.color}` }}>
      <h1>{data.brand}</h1>
      <Count />
    </main>
  );
}
```

- **`useSite<D>()`** is `{ id, origin, data }` of the site the page is served for, in a page, a layout, a component of either side and an island, on the server and in the browser. The document carries it once, as JSON; a tab stays on its host, so every page it navigates to is of the same site. Call it at the top of the component, never in a callback: `batch.then(() => useSite())` is run by whoever settles the batch, and in another visitor's page it answers with that visitor's site.
- **`site`** is the same in the context of a loader, an action, `head`, a card, `middleware.ts`, and the functions of `sitemap.ts`, `feeds.ts` and `llms.ts`. It is there in every app with `sites.ts`, and absent without one.

A page that belongs to some sites only says so in its loader: `notFound()` on the others.

```tsx
import { notFound, type LoaderContext } from "borgo-framework";

export const hydrate = false;

export async function loader({ site }: LoaderContext) {
  if (site!.id !== "family") return notFound();
  return {};
}

export default function Frameworks() {
  return <h1>Every framework</h1>;
}
```

In Go, `borgo.Site(r)` is the id and `borgo.SiteOrigin(r)` the origin, in `api/middleware.go`, in a handler of `/api`, and in a handler a loader calls, which reads the site of the loader's page. Both are `""` in an app without `sites.ts`.

```go
// api/package.go
type Package struct {
	Site string `json:"site"`
	URL  string `json:"url"`
}

//borgo:route GET /api/package
func PackageHandler(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, Package{Site: borgo.Site(r), URL: borgo.SiteOrigin(r) + "/docs"})
}
```

## The files of each site

`sitemap.ts`, `robots.ts`, `feeds.ts` and `llms.ts` are one file each and answer for every site, each under that site's origin. Their functions are told which site they write for:

```ts
// sitemap.ts
import { defineSitemap } from "borgo-framework";

export const sitemap = defineSitemap({
  routes: false,
  entries: ({ site }) => [{ path: "/" }, { path: "/docs" }, ...(site!.id === "family" ? [{ path: "/react" }] : [])],
});
```

```ts
// llms.ts
import { defineLlms } from "borgo-framework";

type SiteData = { brand: string; pkg: string; color: string };

export const llms = defineLlms({
  title: ({ site }) => (site!.data as SiteData).brand,
  summary: ({ site }) => `State that remembers, for ${(site!.data as SiteData).pkg}.`,
  sections: ({ site }) => [{ title: "Docs", links: [{ title: "Getting started", url: "/docs/start" }] }],
});
```

- A **sitemap** lists the site's pages under its origin; with `routes: false` and `entries`, each site lists its own.
- **`robots.txt`** names the site's own sitemap.
- A **feed**'s `title` and `description` may be functions of `{ lang, site }`, and its `items` are asked with `site` in the context; the `<link rel="alternate">` in the head of a document is the feed of the document's site.
- **`llms.txt`** takes `title`, `summary` and `details` as functions of the context too, async or not, checked on what they return as the strings would have been.
- **Cards** are drawn for the site they are asked for, with `site` in their context, named by `og:image` under the site's origin, and cached apart per site.
- **Markdown** is a collection per site: since 1.4.1 a collection of [`content.ts`](content.md#several-sites) says the `site` it is on, two sites may each have a `/docs/getting-started`, and a link is checked against the entries of its own site.

With `sites.ts`, an origin of a file of its own - in `i18n.ts`, `sitemap.ts`, `feeds.ts`, `llms.ts` or a `defineCard` - is refused by the build and the boot: each site has one origin, and it is the site's. `BORGO_ORIGIN` is not read, and the boot says so when it is set.

## Analytics per site

A site's `analytics` is one `<script defer>` in the head of every document of that site, its own and the cached ones, zero-JS pages included, with the document's nonce:

```html
<script nonce="…" defer src="/_u/script.js" data-website-id="e7231413-…"></script>
```

That is what a visit counter such as Umami or Plausible needs to count each site under its own id, with nothing generated per host and no script that reads `location.hostname` to pick an id. A `src` of the site's own, as above, is allowed by the default policy's `'self'`, and keeps a page a CDN may keep shareable; the counter's endpoint is then proxied there - `/_u/` in Caddy, say. An `https://` address of another host needs that host in `script-src` and `connect-src` of [`BORGO_CSP`](security.md#content-security-policy), and a page that loads it is not shared at a CDN, which would have to trade the nonce of a third-party script for nothing.

The access log names the site of every request in `site`, beside `route` and `country`, so the [visit counting from the log](recipe-counting-visits.md) is per site too.

## The page cache and a CDN

A cached page is kept in one copy per site: the copy's key is the site, the path in its one spelling and [the query](pages-and-routing.md#the-query-of-a-cached-page) - then the language and the theme, for a page kept in several - and never the `Host`, so every name of a site shares one copy, `www.` and the bare name alike. The copy is rendered under the site's origin, its `Host` and `X-Forwarded-Proto` the origin's, so whichever name asked first leaves nothing of itself in it: a loader that builds an address from the request builds the site's. A visitor's own render, never shared, keeps the name they asked under. Every shared answer of a site carries the tag `site:<id>`, beside the page's own tags, in the page cache and in the `Surrogate-Key`, `Cache-Tag` and `CDN-Tag` headers a CDN purges by:

```go no-check
borgo.RevalidateTag("site:react") // every cached copy of the react site, here and at the CDN
borgo.RevalidateTag("releases")   // the pages tagged releases, on every site
borgo.Revalidate("/docs/*")       // the docs of every site: the data changed, not one host's
```

The boot refuses a page tag that starts with `site:` - those are borgo's. A purge template that names `{url}` or `{host}` is sent once per origin of `BORGO_CDN_PURGE_ORIGIN`, and, where that names none, once per site's origin.

A [mirror](mirror.md) keeps the copies of the one site `BORGO_MIRROR_SITE` names, and sends a request for any other name on to the origin under that name, uncached, where the origin answers it as that site: run one mirror per site that needs one near its visitors. The site of a request is the origin's to decide, from the `Host` the mirror passes on; an `X-Borgo-Site` a client sends a mirror is deleted there too.

## A recipe: six containers of one image become one process

The smart-state family - a site for the family and one per framework - ran one container per site from one image, each told which site it was by `SITE` in its environment, with a hand-written `lib/site.ts` reading it, a `public/counter.js` mapping `location.hostname` to an Umami id, and a Caddy `rewrite /llms.txt /llms/{site}.txt` per host. With `sites.ts` it is one process:

1. **`lib/sites.ts` becomes `sites.ts`**: each site's host and origin as `origin`, its brand, name and package as `data`, its Umami id as `analytics`:

   ```ts no-check
   const counter = (id: string, host: string) => ({
     src: "/_u/script.js",
     attributes: { "data-website-id": id, "data-host-url": `https://${host}/_u`, "data-domains": host },
   });
   export const sites = defineSites({
     default: "family",
     sites: Object.fromEntries(SITE_IDS.map((id) => [id, { origin: SITES[id].origin, data: SITES[id], analytics: counter(SITES[id].umami, SITES[id].host) }])),
   });
   ```

2. **`lib/site.ts` stops reading `SITE`**: `IS_FAMILY`, `THIS` and `ORIGIN` become `site.id === "family"`, `site.data` and `site.origin` from the context of the loader and `head`, or `useSite()` in a component. The `seo(path, title)` helper takes the site as an argument.
3. **`sitemap.ts`, `feeds.ts` and the card** drop `origin` and read `site` from their context instead of the module-level `IS_FAMILY`; `llms.ts` replaces the six generated `public/llms/<site>.txt` and the Caddy rewrite.
4. **`public/counter.js` and its `<script>` in `index.html` go**: `analytics` writes the same tag, with the nonce, per site.
5. **Pages** that exist on some sites only - `/react` on the family's, `/examples` on a framework's - return `notFound()` from their loader on the others.
6. **Deploy**: one service in `docker-compose.yml` with one health check and one memory limit, and the six Caddy blocks point at it, `reverse_proxy smart-state-site:3000` each, keeping `import umami_counter` and dropping the `rewrite`.

[e2e/fixtures/sites](../e2e/fixtures/sites) is this family in small - three sites, their sitemaps, feeds, `llms.txt`, cards and counters, a page of one site alone - and `e2e/sites.e2e.ts` runs it.

## Honest limits

- **One route table.** Every site has every page; a page that belongs to some says so in its loader. Sites with nothing in common are better as apps of their own.
- **Under `borgo dev`, the very first request** - before the front has read the route table, when it has no site file of an earlier build - is answered `421` on a name that is no loopback one; the next is not.
- **An edit to the names of `sites.ts` under `borgo dev`** reaches the front with the route table the next time the render service starts, which an edit does; a production front reads them once, at boot.
- **One `index.html`** for every site: what differs per site in the head - a favicon, a manifest, a theme colour - is the page's `head`, read from the `site` of its context. Since 1.4.1 a `head` may name `icon`, `apple-touch-icon` and `manifest` links, as paths of the site, and they replace `index.html`'s ([the head of a page](pages-and-routing.md#the-page-head)): `links: [{ rel: "icon", href: `/favicon-${site.id}.svg`, type: "image/svg+xml" }]`, from the helper that writes the canonical link.
- **`borgo export`** writes one site, `BORGO_SITE`'s or the default's: a static host serves one name per directory.

# The limits of theme, cards, PWA, sites, CDN and mirror: which stay in 2.0, and what lifting each would cost

Design only. Nothing here is built. The 2.0 gap list names these six sections as one row - "theme, cards, PWA, sites, CDN, mirror limits" - with the verdict *keep; none is a competitor gap*. The plan for 2.0 says every row goes in. The two do not agree, and this page is where the difference is written down instead of decided in code: for each limit, what it is, whether it is a choice or a missing piece, what lifting it would cost, and what it would change about borgo. The sections it reads are [theme](../theme.md#limits), [social cards](../social-cards.md#limits), [PWA](../pwa.md#caveats-honestly), [sites](../sites.md#honest-limits), [CDN](../cdn.md#limits) and [mirror](../mirror.md#limits).

Thirty-odd lines of limits fall into three kinds:

- **A fact about the web**, which no code of borgo's lifts. Listed so nobody looks for them again.
- **A choice**: lifting it is possible and changes what borgo is. These need the owner's word before anything is written.
- **A missing piece**: nothing but work stands in the way. Sized below; none was built in this block, and that is said in the block's report rather than hidden here.

## Facts about the web

| Limit | Why it stays |
| --- | --- |
| Theme: `system` is the browser's to resolve | The server is not told what the visitor's system prefers on a first request. `Sec-CH-Prefers-Color-Scheme` exists in Chromium only and needs a round trip to ask for; the page is right without it because CSS resolves `system`. |
| Theme: a `hydrate = false` page with no island, restored from the back-forward cache, is not repainted | Repainting needs a script; the page was asked to have none. |
| Cards: a card's address does not change with its content; platforms keep their copy for days | The platforms' caches are theirs. An address that changed with the content would lose the card on every edit until each platform fetched again, which is worse. |
| Cards: after a client navigation the head has no card | A crawler reads the document it fetched. Nothing reads `og:image` of a document a script changed. |
| PWA: a service worker outlives a deploy; nothing here makes an app work offline by itself | The first is what a service worker is. The second is the app's data layer. |
| Sites: `borgo export` writes one site | A static host serves one name per directory. Several sites are several exports, which a loop over `BORGO_SITE` does today. |
| Mirror: `/ws` and event streams are passed through, not terminated near the visitor | A connection that lives on the origin's state cannot end anywhere else without the state. |
| Mirror: a visitor with a session and no csrf cookie, and every request with `Authorization`, go to the origin | Answering those from a copy is how one visitor gets another's page. |
| CDN: a page in several languages by `Accept-Language` is cached by the app alone | Neither Cloudflare nor Bunny keys a copy by a request header because of `Vary`, so a CDN would serve one language to everybody. The answer that works is the one [cdn](../cdn.md) already gives: a language with an address of its own, which `i18n.ts` writes. A page that chose no prefix chose this. |
| CDN: the tag headers go to whatever is in front | borgo cannot know whether what is in front is a CDN that strips them. |

## Choices

Each of these could be lifted. Each is a decision about what borgo is, not a job.

### Theme: a theme is light or dark in the end

A third kind of theme - sepia, high contrast as a theme and not an axis - means `color-scheme` no longer says what the theme is, and every place that reads light-or-dark (the `theme-color` meta, form controls, scrollbars, the card renderer, `useTheme().resolved`) needs a third answer or a mapping to one of two. The axes already carry a palette without any of that. **Cost**: a break of `useTheme()`'s shape and of the cookie's alphabet; about a week with the docs. **Recommendation**: keep. The axis is the better model, and it is what 1.6 built.

### Theme: up to three renders of a cached page, and three copies in the cache's 512

The page is rendered per theme because a loader may read the theme. Rendering once and letting CSS do the rest would cut the cache use to a third, and would take `ctx.theme` away from loaders - a break of a 1.6 API. **Recommendation**: keep the default; the cheap piece is under [missing pieces](#missing-pieces) (a page that says it does not read the theme).

### PWA: documents and `/api/` answers are never cached by the generated worker

Deliberate, and the reason is security: the pages are `private, no-store` and a blanket document cache is how one user is shown another's page. An opt-in "offline copy of these pages" would have to be keyed by session and emptied on sign-out, in code that runs on a device borgo cannot reach to fix. **Recommendation**: keep. The offline page is documented; a cached document is the app's own decision, written in its own worker.

### Sites: one route table, one `index.html`

Every site has every page, and one document shell. Separate tables per site is a second router, a second build graph and a second manifest per site: it is "several apps in one process", which is a different feature from `sites.ts` and would roughly double the surface of the build. **Cost**: weeks, and every later feature pays for it. **Recommendation**: keep; "sites with nothing in common are better as apps of their own" is the honest line.

### CDN: no Subresource Integrity on the build's files

The files are same-origin, or on an origin the app names itself, and are addressed by a hash of their content. SRI would add an `integrity` to every script, style and preload tag and to the import map, and a CDN that rewrites a byte - minification, a compression it decodes differently - then breaks the page for every visitor instead of serving it. **Cost**: about three days, plus a new class of support question. **Recommendation**: opt-in at most (`BORGO_SRI=1`), never default. Needs the owner's word because of what it does when a CDN is misconfigured.

### Mirror: one mirror keeps one site; adding or revoking a mirror is a restart of the origin

The list of mirrors is the list of who may ask the origin for private things, and it is read once at boot on purpose: a file re-read at runtime is a file an attacker who can write it once has won with. A reload on `SIGHUP` is the usual middle ground. **Cost**: two days with tests. **Recommendation**: `SIGHUP` reload is reasonable and small; several sites per mirror is not (the mirror's cache key would need the site in it, and a mirror is cheap to run twice).

## Missing pieces

Nothing but work. Sized as one person's, with tests and docs. None is built.

| Limit | What lifting it is | Size | Risk |
| --- | --- | --- | --- |
| CDN, mirror: purges kept in memory are lost with the process; a purge that fails for a minute of retries is lost | A purge log on disk (`.borgo/purges.log`, appended before the call, compacted when acknowledged), replayed at boot. `OnPurge` with a job queue does this today for an app that has one. | 3 days | A second place where a restart can replay an action; must be idempotent, which a purge is. |
| CDN: the query variants of a page are not purged with the page | The front already knows which query spellings it cached for a path; send each. A CDN that keys by query it never showed the origin cannot be helped. | 2 days | The list is bounded by the cache, so it is bounded. |
| Mirror: a `HEAD` with no copy is forwarded and fills nothing | Turn it into a `GET` to the origin, keep the copy, answer the `HEAD`. | half a day | The origin pays a full render for a `HEAD`; a rate limit by path is wanted with it. |
| Theme: a page that does not read the theme is still rendered per theme | `export const theme = "css"` on a page: one render, one copy, CSS does the rest; a loader of such a page is refused `ctx.theme`. | 2 days | New page export; additive. |
| Theme: a loader is told the theme, not the axes | Pass the axes cookie to loaders. Each axis multiplies the cache copies again, which is why it was left out. | 1 day | Cache use; would want the export above first. |
| Cards: one card per page | `card` accepting a list, the first as `og:image` and the rest as further `og:image` tags. Platforms show the first. | 1 day | Little use. |
| Cards: no animated images, no video | An animated card is an `og:video`, which few platforms play. Drawing frames with resvg is the image pipeline's animated path over again. | 4 days | Little use. |
| Cards, theme: the cache holds 512 copies | A setting for the count, beside `BORGO_CACHE_BYTES` which already sets the memory - the count is a constant today. | half a day | Memory is the app's to size. |
| PWA: `precache.json` lists build assets, not exported pages | `borgo export` appending its pages to the list. | 1 day | A worker that precaches a whole site on install; wants a cap. |
| PWA: a server of your own serving `public/` from disk gets an unstamped `sw.js` | Stamp the file in `public/` as well, or refuse to start when both exist and differ. | half a day | Writing into `public/`, which the build has never done. |
| Sites: under `borgo dev`, the first request before the route table is read is `421` on a non-loopback name | Hold the request until the table is read. | half a day | None worth the name. |
| Sites: an edit to the names of `sites.ts` in dev reaches the front at the next restart of the render service | Already the case on every edit; the line documents an order, not a gap. | none | - |

In all, about three weeks of missing pieces, most of them cache and purge plumbing.

## What this block did with the row

Nothing of the above was built, for two reasons that should be weighed rather than taken on trust. The row's own verdict is "keep", so there is no specification of a lifted state to build against. And the block's time went to the items that have one: remote images, the image extras, fonts, the sitemap and feed extensions, and `deploy push`. If the owner wants the row in 2.0 in full, the order that pays most is: the purge log, the query variants, the cache size setting, the `HEAD` fill, the `theme = "css"` export, the `SIGHUP` reload of mirrors - about ten days - and then a decision on SRI.

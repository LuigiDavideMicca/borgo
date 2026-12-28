# Behind a CDN

What this covers: putting a borgo app behind a content delivery network so that a visitor far from the server gets the page and its files from a cache near them, without the cache ever handing one visitor's page to another. Three settings do it, all new in 1.4: `BORGO_ASSET_ORIGIN` writes the build's files under the CDN's address, `BORGO_CDN` tells a CDN which pages it may keep, and the `BORGO_CDN_PURGE_*` templates carry `borgo.Revalidate` and `borgo.RevalidateTag` out to it. Then two ready-made setups, Bunny and Cloudflare, how to check one with `curl`, and what a CDN costs you.

None of it is needed to run borgo. An app with none of these variables set answers exactly as it did in 1.3.

## Before a CDN: where the server is

A CDN shortens the distance for what it can keep. A visitor in Madrid of a server in Helsinki waits about 80 to 90 milliseconds for each round trip, and a page that is rendered for that visitor - signed in, a form action, an `/api` call - still makes the trip whatever sits in front. If most visitors are in one region, a server in or near that region (Hetzner's Nuremberg or Falkenstein instead of Helsinki, for Spain) halves every round trip, including the ones no cache can answer, and adds no third party to the path. Measure the round trip from where the visitors are first; a CDN is the answer for what is the same for everybody, and the server's location is the answer for the rest.

## The files of the build

```bash
BORGO_ASSET_ORIGIN=https://cdn.example.com
```

Everything the build writes to `public/assets` is named after its content and served for a year as `immutable`, which is what a CDN keeps best. With the variable set, every `/assets` URL the page names is written under that origin: the client entry and the islands entry, the stylesheet, the stylesheet of [`fonts.ts`](fonts.md) and the preloads of its fonts, and every file of an [`<Image>`](images.md). The chunks a page loads later are named relative to the entry, and so are the fonts inside the font stylesheet, so they come from the same origin without being rewritten.

The app goes on serving `/assets` itself: a CDN set up as a *pull zone* asks the app for a file the first time it is asked for one, and keeps it. Point the CDN's origin at the app's public address, and `cdn.example.com` at the CDN.

What changes on the page:

- The default [Content-Security-Policy](security.md#content-security-policy) names the origin in `script-src`, `style-src`, `font-src` and `img-src`, and in nothing else: `connect-src` stays `'self'`, because a chunk loaded with `import()` is a script, not a fetch. A policy of your own, in `BORGO_CSP`, is used as you wrote it, with the origin written where it says `{asset-origin}` - `script-src 'self' {asset-origin} {nonce}` - and the placeholder dropped when no asset origin is set.
- A module script and a font are fetched in CORS mode from another origin, so the app answers a request under `/assets` for a script, a stylesheet, a font or an image with `Access-Control-Allow-Origin: *`. The files are the same bytes for anyone who asks and carry nothing a page of another site could not fetch anyway; no credentials are sent or allowed. A source map, `precache.json` and the rest of `public/` stay the page origin's and get no such header.
- The font preloads keep `crossorigin`, which they always had: a font is fetched in CORS mode even from its own origin, and a preload in another mode is a second download.
- The document carries `<meta name="borgo-asset-origin" content="https://cdn.example.com">`, from which `<Image>` in the browser writes the same URLs the server rendered.

What does not change: the pages themselves, `/api`, social cards and `og:image` (a card is drawn at its page's address, and a crawler is pointed at the page's origin), `/robots.txt`, the sitemaps and feeds, and the service worker of a [PWA](pwa.md), which precaches from the page's origin.

The variable is read at boot, by both halves, not by the build: one image of the app serves a staging copy with no CDN and production with one. It takes an origin and nothing more - `https://` or `http://`, a host, a port if it is not the default one - and refuses a path, a query or credentials at startup. `borgo dev` reads it, refuses the same values, and ignores it: dev assets are rebuilt under plain names behind the page. `borgo export` writes it into the exported pages, which then expect the CDN to pull from wherever the export is hosted.

Subresource Integrity is not added. The entry could carry an `integrity` attribute, but the chunks it imports could not - an `import()` has no place for one, and an import map's `integrity` is too recent to rely on - so a CDN that altered a chunk would still be believed. The protection that holds is the CDN you choose and the TLS between you and it; see [what a CDN sees](#what-a-cdn-costs).

Whatever the asset origin serves runs as the app's own script: the default policy allows any script from it. So it must be a hostname of its own, serving the build's files and nothing else - never a CDN hostname shared with other sites, or one where users or another system can upload files, since anyone who can put a file there can run script in the app's pages.

A host of its own for the files is the usual setup: the pull zone then serves only what is under `/assets`. If the CDN would also forward `https://cdn.example.com/` to the app, block every other path at the CDN (an edge rule on Bunny), or the app's pages answer under the CDN's name too.

## Pages a CDN may keep

```bash
BORGO_CDN=1
```

A page that exports [`revalidate`](pages-and-routing.md#cached-pages) is already rendered once, as nobody, and shared by the app's own cache. `BORGO_CDN=1` tells a cache further out that it may keep the same copy:

```http
Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=60
Surrogate-Key: posts front%20page
Cache-Tag: posts,front%20page
CDN-Tag: posts,front%20page
```

`s-maxage` is what is left of the page's `revalidate` window for the copy being answered, in whole seconds and at most a year - the full window on the render that stored it, less on a later hit - so the CDN's copy goes when the app's does; `stale-while-revalidate` is the whole window, during which the CDN may answer with its copy while it fetches the next, which is what the app's own cache does. Two answers are not marked for the CDN and go out private: a stale copy, given while the next renders, and a page that was still rendering when `Revalidate` or `RevalidateTag` dropped it - its purge has already left, so nothing would take that copy out of the CDN again. `max-age=0` keeps the page out of the browser's cache: the browser asks every time, and the nearest CDN node answers. The three tag headers are the page's `tags`, in the spelling of [Fastly](https://www.fastly.com/documentation/reference/http/http-headers/Surrogate-Key/) (space separated), of [Cloudflare](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/) (comma separated) and the one [Bunny](https://bunny.net/docs/cdn/purge-cache.md) reads; Cloudflare and Fastly take theirs off before the page reaches a visitor. A tag is written with letters, digits and `-._~:/@` as they are and every other byte as `%XX`, so `front page` is `front%20page`: a space or a comma would split it in two. A tag longer than 1024 bytes is left out.

The same holds for what shares the page cache: [social cards](social-cards.md), [sitemaps and feeds](sitemaps-and-feeds.md), [`llms.txt`](sitemaps-and-feeds.md#llmstxt), and a `robots.ts`.

A page declared shareable is still **not** kept outside the app when:

- [`api/middleware.go`](middleware-and-authorization.md) stands in front of it. The middleware runs before the app's cache, so a guard there protects a cached page; a CDN would answer without it. The page stays `private, no-store` and is cached by the app alone.
- it is written in more than one language and chosen by `Accept-Language`. The answer says `Vary: Accept-Language`, and neither Cloudflare nor Bunny puts a request header in its key because of `Vary`: one language would be served to everybody. Give each language its own address - [`i18n.ts`](i18n.md) does - and each address is shared.
- its language can come from a cookie: an [`i18n.ts`](i18n.md) with `localePrefix: "never"` and a language cookie chooses the language per visitor at one address, and no common CDN keys on `Cookie` either. Every page of such a site is cached by the app alone.
- the app has a [`theme.ts`](theme.md): every page is kept in one copy per `borgo_theme` cookie, and shared at the edge the first visitor's theme would be everybody's. Every cached page of such a site is cached by the app alone, its answers `private, no-store`.
- it is `revalidate = "manual"` and one of the ways it can be dropped does not reach the CDN (below): its path, a prefix over it, and - when it has tags - `RevalidateTag`. With all of them configured, a manual page is kept for a day: a purge that never arrived costs a day of an old page, not a year of it. With `BORGO_CDN` on, a kind of invalidation no template sends is said once at boot.
- it is the loader data of a client navigation (`?__borgo=props`). Those stay `private, no-store` whatever the page: a CDN that leaves the query out of its key would answer a visit to the page with JSON.
- the answer sets a cookie on the way - a session renewed by middleware. It is made `private` again, as `borgo.Cache` is.
- its scripts carry a nonce that cannot be traded for hashes; see the next section.

Every other response that leaves without a word about caching is given `Cache-Control: private, no-store` under `BORGO_CDN`: an `/api` answer, a 404, a redirect of `redirects.ts`. Some CDNs keep what says nothing for a default time of their own, and a 404 or a JSON answer kept for everybody is the failure this rules out. A response that says something - `borgo.Cache` on a route, a file's `immutable` - keeps what it said.

`BORGO_CDN` is off unless set, because it changes what `borgo.Revalidate` promises. Without a CDN, a page is new on the next request after the call. With one keeping it, it is new when the CDN's copy goes: at once if a purge reaches it, within `s-maxage` otherwise. That is a decision for whoever runs the app, so it is a variable and not a default.

### The csp of a page a CDN keeps

A cached page carries a fresh [nonce](security.md#csp-on-cached-pages) on every answer of the app. A CDN keeps one answer for everyone, and a nonce that everyone can read off the page allows any script that names it - the same reason `borgo export` refuses a nonce. So the answer a CDN may keep allows its scripts in another way: the nonce in the `Content-Security-Policy` header is replaced by a `'sha256-…'` of each inline script that carried it. The copy's inline scripts cannot change without a new render, so the hashes allow exactly what the nonce allowed, and nothing injected later. A `<script src>` is allowed by its origin, which the default policy allows for `'self'` and the asset origin.

That trade is made only where it is exact. The page is kept by the app alone, `private, no-store`, when the policy is your own `BORGO_CSP` (borgo cannot know what your policy meant by its nonce), when the policy says `'strict-dynamic'` (under which a script's origin no longer allows it), when a nonced `<script src>` of the page names a third-party host (it would be blocked once its nonce went), or when the page has more than 128 inline scripts. It is also refused when anything in the page carries a nonce that is not the render's - a `<script nonce=…>` that came in with content a loader passed through, which was blocked under the nonce and would run under a hash - when a script's own text holds the nonce, and when the page has markup the check does not read the way a browser does (inline `<svg>` or `<math>`, a script whose text opens `<!--`): there it cannot vouch for what the browser would run, so it does not try.

One property of hashes is worth knowing before you turn this on: a hash allows a script's text, wherever it appears. If an attacker could put markup into a page that the CDN keeps, an exact copy of one of the page's own inline scripts would run there too - which a nonce would have blocked. Keep inline scripts harmless to run twice: borgo's own (the props, React's streaming boundaries) are, and the classic theme script of `index.html` is; a script that, say, sends something every time it runs is better as a file under `/assets`.

## Invalidation out to the CDN

`borgo.Revalidate("/news")` and `borgo.RevalidateTag("posts")` drop the app's copies at once. With a purge configured, each call also sends the same invalidation to the CDN, after the call has returned: a CDN that is slow or down never slows or fails the handler that revalidated.

A purge is a request you write as a template, one per kind:

| Variable | Sent for | Placeholders |
| --- | --- | --- |
| `BORGO_CDN_PURGE_PATH` | `Revalidate("/news")` | `{url}`, `{host}`, `{path}` |
| `BORGO_CDN_PURGE_PREFIX` | `Revalidate("/blog/*")` | `{url}`, `{host}`, `{path}` |
| `BORGO_CDN_PURGE_TAG` | `RevalidateTag("posts")` | `{host}`, `{tag}` |
| `…_BODY` of each | the body of that request, if it has one | the same |
| `BORGO_CDN_PURGE_HEADER` | every purge request | - |
| `BORGO_CDN_PURGE_ORIGIN` | the public origins `{url}` and `{host}` are built on | - |

A template is a method and a URL, `POST https://api.bunny.net/purge?url={url}`. `{path}` is the path as revalidated, in its [one spelling](architecture.md#one-spelling-per-page), and for a prefix the path before the star; `{url}` is an origin of `BORGO_CDN_PURGE_ORIGIN` followed by `{path}`; `{host}` is that origin without its scheme; `{tag}` is the tag as the tag headers spell it. A template that uses `{url}` or `{host}` is sent once for each origin listed, comma separated. In the URL a value is written as a query value (`/` as `%2F`); in a body, as the inside of a JSON string. A prefix revalidation with no prefix template is sent through the path template, with `{path}` ending in `*`, which is Bunny's wildcard. `Revalidate("/blog/*")` drops `/blog` itself in the app too, so it also sends a path purge of `/blog`.

A kind with no template sends nothing. `SendPurge` says so - an error, marked permanent, naming the variable - so a job behind `OnPurge` ends dead and visible rather than done.

`BORGO_CDN_PURGE_HEADER` is the one header that carries the secret, `Name: value`. It is never written to a log, and a refusal at boot names the variable without its value. The template's URL must be `https://`, or `http://` to this machine alone, so the secret does not cross a network in the clear; a placeholder in its host is refused, so a page's path cannot choose where the secret goes; and a redirect answered by the purge API is not followed.

A purge answered with a 2xx is done. No answer within ten seconds, a 408, a 429 or a 5xx is tried again, after about a second and then twice as long each time up to a minute, six attempts in all; any other status is a refusal and is not tried again. Each failure is one log line naming the kind, the path or tag, the method, the host and the status - never the query, the body or the header - and so is each purge given up; a CDN that fails every purge is not a line per attempt, though: at most one of each of the two is written every ten seconds, and the next one written says how many were left out.

The purges wait in memory, at most 256, and a purge already waiting is not queued twice. A full queue drops the purge and says so; a process that is stopping goes on sending them, those of the requests it still serves included, until `BORGO_SHUTDOWN_TIMEOUT` runs out, and logs how many it had to leave. Either way the CDN's copy goes when its `s-maxage` runs out. To keep purges across a restart, hand them to a [job queue](jobs.md) on Postgres:

```go no-check
queue.Register(jobs.Kind{
	Name:     "cdn-purge",
	Attempts: 8,
	Run: func(ctx context.Context, j jobs.Job) error {
		var p borgo.Purge
		if err := json.Unmarshal([]byte(j.Payload), &p); err != nil {
			return jobs.Permanent(err)
		}
		// the BORGO_CDN_PURGE_* requests, once; a refusal comes back as jobs.Permanent
		return borgo.SendPurge(ctx, p)
	},
})

borgo.OnPurge(func(p borgo.Purge) {
	payload, _ := json.Marshal(p)
	// the id is new for every purge: the same tag purged twice is two jobs
	if _, err := queue.Enqueue(context.Background(), conn, "cdn-purge", p.ID, string(payload)); err != nil {
		log.Printf("cdn purge of %s %s not enqueued: %v", p.Kind, p.Value, err)
	}
})
```

`OnPurge` replaces the queue in memory: its function is given every purge, in a goroutine of its own, while `borgo start` serves (not in dev). Register it before `borgo.Serve`, like the middleware. It is also the way to a CDN the templates cannot describe: the function may call any API it likes.

A purge reaches every node of the CDN, so with [more than one instance](more-than-one-instance.md) the instance whose handler revalidated empties the CDN for all of them. The other instances' own caches still keep their copies until their `revalidate` runs out.

What a purge does not reach: the query variants of a path, which a CDN keeps as separate addresses (`Revalidate("/news")` drops `/news?page=2` in the app, and the CDN keeps it until its `s-maxage`), unless a prefix purge covers them.

## Bunny

[Bunny](https://bunny.net) is a CDN company based in the EU, which is a reason to prefer it for an app whose visitors are in Europe. One pull zone, its origin the app's public address:

- **Query strings in the cache key.** Bunny leaves the query out of its key by default; turn on *Vary Cache → URL Query String*, for every parameter. Without it, `/news?page=2` is answered with `/news`, and a client navigation's `?__borgo=props` (with its `__borgo_i18n` beside it on a translated site) with the page's HTML, which the browser then loads whole. Any CDN in front of the pages must keep the whole query in its key.
- **The origin over https, and the proxy believed.** Pull from the app over `https://`, through the reverse proxy that terminates TLS, and set [`BORGO_TRUSTED_PROXIES`](deploy.md#environment-reference) to the proxy - or to Bunny's edge addresses if Bunny reaches the app directly - so the `X-Forwarded-Proto: https` it sends is believed. A shared page is rendered with the scheme the request arrived with, and a copy rendered behind a pull over plain `http`, or a scheme nobody believed, writes `http://` into its absolute URLs - a canonical link, an `og:url` - for everyone the CDN serves it to.
- **HTML.** Bunny's *Smart Cache* does not keep `text/html`, `application/json` or `application/xml`. Leave it off for a zone that serves pages, and let the origin's `Cache-Control` decide (*Cache Expiration Time: Respect Origin Cache-Control*). Then the pages `BORGO_CDN` marks are kept, and everything else is `private` or `no-store` and is not.
- **Fonts.** The app sends `Access-Control-Allow-Origin` for `/assets` itself; if the zone's own CORS option is on, check that the two agree.

```bash
BORGO_ASSET_ORIGIN=https://cdn.example.com      # a hostname of the pull zone
BORGO_CDN=1
BORGO_CDN_PURGE_ORIGIN=https://www.example.com
BORGO_CDN_PURGE_PATH="POST https://api.bunny.net/purge?url={url}"
BORGO_CDN_PURGE_TAG="POST https://api.bunny.net/pullzone/12345/purgeCache"
BORGO_CDN_PURGE_TAG_BODY='{"CacheTag":"{tag}"}'
BORGO_CDN_PURGE_HEADER="AccessKey: <the account's api key>"
```

`12345` is the pull zone's id. A prefix revalidation goes through the path template as `https://www.example.com/blog/*`, which Bunny purges as a wildcard. Bunny reads the tags from `CDN-Tag`; its documentation purges one tag per request and does not say how it reads several in one header, which borgo writes comma separated - check a page with two tags with `curl` (below) before relying on it.

## Cloudflare

Cloudflare is a proxy for the whole site: the DNS of the domain points at Cloudflare, which terminates TLS and forwards to the app. It keeps no HTML by default. A *Cache Rule* for the site's pages, *Eligible for cache* with the edge TTL set to *use the cache-control header if present*, makes it keep what `BORGO_CDN` marks and pass the rest. Cloudflare reads `s-maxage`; it [does not combine it](https://developers.cloudflare.com/cache/concepts/cache-control/) with `stale-while-revalidate`, so a page past its window is fetched again rather than answered stale. It ignores `Vary` other than `Accept-Encoding`, which is why a negotiated page is never marked. It keeps the query in its key by default.

Purge by URL, prefix and tag is available on every plan:

```bash
BORGO_ASSET_ORIGIN=                         # Cloudflare serves /assets from the same host
BORGO_CDN=1
BORGO_CDN_PURGE_ORIGIN=https://www.example.com
BORGO_CDN_PURGE_PATH="POST https://api.cloudflare.com/client/v4/zones/<zone id>/purge_cache"
BORGO_CDN_PURGE_PATH_BODY='{"files":["{url}"]}'
BORGO_CDN_PURGE_PREFIX="POST https://api.cloudflare.com/client/v4/zones/<zone id>/purge_cache"
BORGO_CDN_PURGE_PREFIX_BODY='{"prefixes":["{host}{path}"]}'
BORGO_CDN_PURGE_TAG="POST https://api.cloudflare.com/client/v4/zones/<zone id>/purge_cache"
BORGO_CDN_PURGE_TAG_BODY='{"tags":["{tag}"]}'
BORGO_CDN_PURGE_HEADER="Authorization: Bearer <an api token with Cache Purge permission>"
```

A proxy in front of the whole site also changes who the app sees: every request comes from Cloudflare's addresses. Set [`BORGO_TRUSTED_PROXIES`](deploy.md#environment-reference) to [Cloudflare's ranges](https://www.cloudflare.com/ips/) so the client's address and scheme are read from the headers it adds, and [`BORGO_COUNTRY_HEADER=CF-IPCountry`](middleware-and-authorization.md#the-visitors-country) if the app reads the visitor's country.

## What to keep, and what never

| Response | What the app sends | Keep it? |
| --- | --- | --- |
| `/assets/*` of the build | `public, max-age=31536000, immutable` | yes, for as long as it says |
| a file of `public/` outside `/assets` | `no-cache` and a validator | only with revalidation |
| a page with `revalidate`, a card, a sitemap, a feed, `robots.ts` | `public, max-age=0, s-maxage=…` under `BORGO_CDN` | yes |
| the same page behind `api/middleware.go`, or in several languages by `Accept-Language` | `private, no-store` | never |
| a page without `revalidate` | `private, no-store` | never: it carries the session-shaped props of whoever asked |
| `?__borgo=props`, a form action, a prefetch | `private, no-store` | never |
| `/api/*` | what the handler said; `private, no-store` under `BORGO_CDN` if it said nothing | only what a handler marked with `borgo.Cache` |
| a redirect of `redirects.ts` | `private, no-store` | never |
| a 404, a 5xx | `private, no-store`, `no-store` | never |
| `/ws`, an event stream, `/healthz`, `/readyz`, `/metrics` | `no-store`, `no-cache` | never; route them past the cache |

## Checking it with curl

The first request fills the CDN, the second should come from it. The CDN says so in a header of its own: `cf-cache-status: HIT` on Cloudflare, `cdn-cache: HIT` on Bunny.

```bash
curl -sI https://www.example.com/news | grep -iE 'cache-control|x-borgo-cache|cf-cache-status|cdn-cache|content-security'
curl -sI https://www.example.com/news | grep -iE 'cache-control|x-borgo-cache|cf-cache-status|cdn-cache'
```

`X-Borgo-Cache` is the app's own cache: on a CDN hit it is whatever the copy was stored with. Then check what must not be kept:

```bash
# a signed-in page: private, no-store, and never a HIT
curl -sI -H 'Cookie: __Host-borgo_session=…' https://www.example.com/account | grep -iE 'cache-control|cf-cache-status|cdn-cache'
# the loader data of a client navigation: JSON, private
curl -s 'https://www.example.com/news?__borgo=props' -H 'Accept: application/json' | head -c 80; echo
# a file of the build, from the asset origin, with its cors header
curl -sI https://cdn.example.com/assets/client-<hash>.js | grep -iE 'cache-control|access-control-allow-origin'
```

And a purge: revalidate a tag from a handler, then ask again. The CDN's header goes back to `MISS` for one request.

## What a CDN costs

A CDN that serves the pages - Cloudflare's proxy, a Bunny zone in front of the whole site - terminates TLS: it decrypts every request and every answer, cookies and form posts included, and holds the keys of the domain. That is fine for a public site whose pages are the same for everyone anyway, and it is the wrong trade for an app whose traffic is private - a chat, anything end-to-end encrypted, anything where who talked to whom is the secret. For those, keep the CDN to the files of the build, on a host of their own (`BORGO_ASSET_ORIGIN`), where it sees which files a browser fetched and nothing a visitor typed - or have no CDN.

A CDN in front of the pages also adds a place where a page can go stale: the app forgets a page the moment it is revalidated, the CDN when the purge arrives or the window ends. And it is one more company with the visitors' addresses in its logs; say so on the privacy page.

## A mirror instead

Where a third party terminating TLS is the objection, a [mirror](mirror.md) gives the same gain for the same part of the site with a server of your own near the visitors: the app's front, started with `borgo mirror`, keeping what the origin marks with the rules above and forwarding the rest. The origin gives a mirror the decision of this page whether `BORGO_CDN` is on or not, and `borgo.Revalidate` reaches the mirrors listed in `BORGO_MIRRORS`, each with its own key, through the same queue as the purge templates. The two can be combined; with `BORGO_CDN` on, a manual page is given to a mirror only where the purges reach the CDN as well, since a CDN may sit in front of the mirror too.

## Limits

- The query variants of a page are separate addresses to a CDN and are not purged with the page.
- Purges kept in memory are lost with the process; `OnPurge` with a job queue keeps them.
- A page in several languages by `Accept-Language` is cached by the app alone.
- No Subresource Integrity on the build's files (see above).
- In an app with [`sites.ts`](sites.md#the-page-cache-and-a-cdn), every shared answer also carries `site:<id>`, and a purge template with `{url}` or `{host}` goes to every site's origin when `BORGO_CDN_PURGE_ORIGIN` names none - each tried, whichever the CDN refused before it - or to the one site's that `BORGO_SITE` pins.
- The tag headers are sent to whatever is in front; a CDN that does not take its own off passes the page's tags to the browser.

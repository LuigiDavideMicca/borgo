# borgo docs

Start with [getting started](getting-started.md) if you have not built anything yet; everything else is a deep dive on one convention the [README](../README.md) summarizes. Each page opens with what it covers, and the ones that describe a mechanism close with its honest limits — skim the index, read what you need.

CI compiles the examples on these pages against the real framework types — every `ts`/`tsx` block as a module inside the example app, every `go` block that is a whole declaration as a file in the example's module. Blocks that are deliberately partial carry `no-check` on the fence and are skipped; a block that is the next lines of the file above it carries `continues` and is compiled as part of that file, and a file that cannot share a program with the example app - a `content.ts` with a `declare module` of its own - carries `alone` and is compiled in one of its own. The rest are skipped, as are `go` fragments that are statements rather than declarations; a handful on these pages are. So: a snippet you can paste is a snippet CI compiled, and a snippet CI cannot compile is marked as such in the source.

## Start

From nothing to an app, and why borgo is the way it is.

| Page | One line |
| --- | --- |
| [Getting started](getting-started.md) | build a small app end to end: a Go route, its types, a page with a loader and a form action, a guard, an update pushed to every open page |
| [Why borgo works this way](why.md) | seven design questions — Go, Bun, codegen, file routing, typed APIs, an engine of its own, self-hosting — and what each choice costs |
| [Architecture](architecture.md) | which process answers the port and why, the watchdog between the two, what happens at boot, a request through both, what the build produces and refuses, code generation, the dev loop |
| [Porting a Next.js site](porting-from-nextjs.md) | every feature a Next.js and next-intl site uses - `proxy.ts`, `opengraph-image`, the CSP, a booking embed, the Markdown blog - and what borgo has in its place |

## Pages

What a visitor sees, and what the browser does with it.

| Page | One line |
| --- | --- |
| [Pages and routing](pages-and-routing.md) | pages and loaders, redirects (`redirects.ts`), layouts, `<head>` management, streaming SSR, form actions, cached pages, error pages |
| [The typed bridge](typed-bridge.md) | API routes in Go and [in TypeScript](typed-bridge.md#routes-in-typescript), borgogen, typed request bodies, type overrides, honest limits |
| [Intarsio](intarsio.md) | borgo's own engine for pages (2.0, opt-in): how to turn it on, what `borgo dev` does with it |
| [Client navigation and hydration](client-navigation.md) | client-side transitions, prefetching, scroll restoration, code splitting, hydration modes, islands |
| [Mutations from the browser](mutations.md) | `useMutation` and `useShown`: a change on screen before its answer, taken back when it is refused, and the pages it made old read again by tag |
| [Islands of another framework](adapter-islands.md) | an island written in Svelte, Vue or Solid: drawn by the server, hydrated, styled in the head; writing an adapter. Provisional |
| [Kept components and live parts](kept-components.md) | `keep`: a server component whose output is used again; `live`: the part of a kept page that is each visitor's, behind a guard too. New in 2.0 |
| [React Compiler](react-compiler.md) | off unless asked: which components it pays for, by measurement, `borgo compiler` and `react-compiler.json`. Provisional |
| [Client entries](client-entries.md) | `client/`: scripts that are not React - a Vue, Solid or Svelte widget, plain DOM code - bundled by borgo with the plugins of `client.config.ts`, hashed, under the nonce, on the pages that name them in `scripts` |
| [Light and dark](theme.md) | `theme.ts`: light, dark or the visitor's system, chosen by the visitor and painted from the first byte with no script in the head; `useTheme()`, `<ThemeToggle />` that works without JavaScript, and a cached page kept in one copy per theme |
| [Fonts](fonts.md) | `fonts.ts`: font files of the app, served under hashed names and preloaded, a fallback face fitted to each so the swap moves nothing, and no request to a font host; `borgo font add` to download one |
| [Images](images.md) | `images/` and `<Image>`: each image made at build into AVIF, WebP and its own kind at a ladder of widths, turned and stripped of its metadata, shown as a `<picture>` that reserves its box, lazy or fetched first; and pictures named at run time, resized by `/_image` |
| [Content in Markdown](content.md) | `content.ts`: folders of Markdown as typed collections, frontmatter checked by a schema the app chooses, rendered at build with anchors, a table of contents, coloured code and images in sizes, every link inside the site checked at its file and line, per language, a search index, the sitemap and a feed in one line |
| [A site in several languages](i18n.md) | `i18n.ts`: the languages, translated addresses under `pages/[lang]/`, the page's language, `hreflang` alternates, links and a language switcher; messages per language with `useT()`, and `borgo i18n check`; an address with no language sent to the visitor's (`detect`); an app with no language in its addresses, each request in its reader's |

## Go API

The half in Go: who may, what is kept, what happens after the request.

| Page | One line |
| --- | --- |
| [Realtime](realtime.md) | server-sent events, WebSocket topics and who may hold them (`borgo.CanSubscribe`), typed event payloads, `borgo.SSEHub` and `borgo.Push` |
| [Auth and sessions](auth-and-sessions.md) | signed-cookie sessions, password hashing, `borgo.Auth`, guards on both sides of the bridge, revoking sessions, signing in through an OpenID Connect provider with `borgo/oidc`, a SAML one with `borgo/saml`, or against a directory with `borgo/ldap` |
| [Middleware and authorization](middleware-and-authorization.md) | `api/middleware.go`, `middleware.ts`, `borgo.Forward` and `//borgo:export`: where each decision runs, what it stands in front of, rate limiting, and the visitor's country (`borgo.Country`) from a CDN header or a GeoIP file |
| [Permissions](permissions.md) | one Go function that decides who may do what, asked at every door: `permit=` on a route, `requires` on a page, `can` in a loader or a server component |
| [Password reset and confirming an address](account.md) | package `account`: the two letters an account needs, tokens hashed at rest and good once, an answer that says nothing about who has an account, limits, a new session after a reset |
| [Codes from an authenticator app](totp.md) | package `totp`: the six digits as a second step, enrolment, a code taken once, recovery codes |
| [Passkeys](passkey.md) | package `passkey`: WebAuthn's relying party - registering a passkey and signing in with one, what is checked, what to store, an authenticator for tests |
| [The database](database.md) | a driver, a migration runner the `full` template scaffolds - or [package `migrate`](migrate.md) - where it runs, several instances, tests |
| [Migrations](migrate.md) | package `migrate`: ordered SQL files from an `embed.FS` on Postgres or SQLite, what it refuses, `CONCURRENTLY` outside a transaction, several instances, `borgo migrate status` and `up`, `borgo migrate check` and `backup` (what a pending migration destroys, locks or breaks; a backup proved to restore), moving onto it from an older runner |
| [File storage](storage.md) | package `storage`: a directory or an S3-compatible bucket behind one interface, `borgo.Uploads` storing through it, a form received as it streams, addresses that expire, MinIO in tests |
| [Background jobs](jobs.md) | work done after the request, kept in Postgres or SQLite: kinds, retries with backoff, the visibility timeout, enqueueing in the transaction of the change, shutdown, several instances, a job for later, and what a jobs page asks: lists by state, a job's failed runs, retry, cancel, run now |
| [Scheduled jobs](cron.md) | `borgo.Cron`: work on a schedule, `0 3 * * *` or `@every 5m`, in a time zone, what happens to an overlap and to a missed time, one run across every instance with a store, shutdown, `/metrics` |
| [Mail](mail.md) | package `mail`: a letter through a mail server or a provider's API, sent after the request through the queue, what a visitor cannot write into its headers, `.eml` files in development, a recorder for tests |
| [Environment](environment.md) | the app's variables declared once, typed reads, boot refusal, the server/client wall |

## Site features

What a site gives search engines, readers and phones.

| Page | One line |
| --- | --- |
| [Sitemap, robots.txt, feeds and llms.txt](sitemaps-and-feeds.md) | `sitemap.ts`, `robots.ts`, `feeds.ts` and `llms.ts`: a sitemap from the routes with `hreflang` alternates, split past the protocol's limits; `robots.txt`; RSS, Atom and JSON Feed feeds per language, linked from the head; the image, video and news extensions of a sitemap entry; `llms.txt` for language models; cached by the front and written by `borgo export` |
| [Social cards](social-cards.md) | a page's `card`: the image a shared link shows, drawn from JSX with the page's props, per language and per address, named by `og:image` under the site's origin, cached by the front and written by `borgo export` |
| [More than one site](sites.md) | `sites.ts`: several sites from one process, each under its own names and origin - its sitemap, feeds, cards, `llms.txt`, analytics and data, `useSite()` and `borgo.Site(r)` - a cached copy and a CDN tag per site, and a name no site answers under |
| [Many customers from one app](tenancy.md) | `//borgo:tenant`: whose a host is, asked while the app runs - configuration and theme per tenant, `useTenant()`, everything borgo keeps separated, the patterns for your own tables, custom domains |
| [PWA](pwa.md) | the app installed on a desk and on a phone: `pwa.ts`, the title bar, launches, the install button, the service worker |

## Develop

The loop, the tools and the tests.

| Page | One line |
| --- | --- |
| [Dev experience](dev-experience.md) | fast refresh and its contract, styling and Tailwind, the error overlay, `borgo doctor`, `borgo upgrade`, `borgo mcp` |
| [Testing your app](testing.md) | handlers, loaders and actions called from a test: `borgotest` and `borgo-framework/testing`; and `borgo check`, the production build crawled for broken links, redirect chains, a missing canonical, hreflang or og tag, refusals of the policy, and pages wider than a phone |
| [In a monorepo](monorepo.md) | (2.0) an app as a member of a workspace: the install, TypeScript and Go shared between apps, what `borgo dev` watches of them, deploying one app |
| [Packages](packages.md) | provisional in 2.0: `packages.ts`, a package's pages behind the app's guards, settings, additions to the policy, head tags, the Go `Mount`, `packages.lock.json` - what the app accepts of each -, what the build prints, what a package cannot do and what the checks do not constrain |
| [Design: islands of other frameworks](design/adapter-islands.md) | the choices, what was rejected, what is guaranteed and by whom |
| [Design: packages](design/packages.md) | the decisions and the threat model behind them; the earlier note is [here](design/plugins.md) |
| [Design: navigation by data](design/navigation-format.md) | how [going between server pages without a document](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1) is built: what a navigation sends, how it is read, when a document is loaded instead, what must hold for security, the steps |

## Operate

An app on a server.

| Page | One line |
| --- | --- |
| [Security](security.md) | the default posture: headers, CSP and nonces, CSRF, cookie rules, limits and timeouts, and what borgo leaves to you |
| [Deploy](deploy.md) | Docker, compose, reverse proxy, systemd, static export, caching, health, readiness and metrics, logs, traces, Server-Timing and OpenTelemetry, shutdown, rotating the session key, environment reference |
| [Behind a CDN](cdn.md) | the build's files from a CDN (`BORGO_ASSET_ORIGIN`), the pages a CDN may keep (`BORGO_CDN`), purges by URL and by tag, Bunny and Cloudflare, what never to cache, checking with curl, what a CDN costs |
| [A mirror near the visitors](mirror.md) | a second, small server of your own that keeps what the app shares and forwards the rest: what it keeps, the key between the two, purges, GeoDNS, costs, privacy, when not to run one |
| [Design note: a mirror](design/mirror.md) | why the mirror is built as it is: the questions it answered, the alternatives left out, what was decided |
| [More than one instance](more-than-one-instance.md) | what a process keeps to itself — the relay, the page cache, limits, uploads — and what to do about each behind a load balancer; rolling deploys |
| [Performance](performance.md) | the mechanisms: work moved out of the request path, revalidation, compression, backpressure — and what borgo does not optimize |
| [Upgrading](upgrading.md) | release by release, what can change for an app or a deployment and what to check |
| [Upgrading to 0.30](migration-0.30.md) | the topology change, what it leaves alone, and the five places it can break a deployment |

## Reference

To look things up in.

| Page | One line |
| --- | --- |
| [FAQ and troubleshooting](faq-and-troubleshooting.md) | the questions people ask, and symptoms with their one-line fixes |
| [Error codes](errors.md) | every `BORGO_E####`: what it means and what to do |
| [API reference](api-reference.md) | every public Go and TypeScript export, environment variable, CLI flag and file convention, each with a stability marker |
| [API stability](api-stability.md) | what a version promises: one version across four artifacts, what counts as breaking, what is not covered, the deprecation policy |

## Recipes

What borgo does not ship, built from what it does.

| Page | One line |
| --- | --- |
| [Recipes](recipes.md) | all of them, a line each |
| [A background job](recipe-background-job.md) | a loop started from `main`, for work that is not on a schedule and needs no queue |
| [Password reset by mail](recipe-password-reset.md) | the reset built by hand from the core alone; since 2.0 [package `account`](account.md) does it |
| [A contact form](recipe-contact-form.md) | a form anyone may fill in, which sends its owner a letter through a [job](jobs.md) |
| [A route another origin may call](recipe-cross-origin-route.md) | a preflight and the headers, for one route and one origin you name |
| [File storage beyond local disk](recipe-file-storage.md) | where the files of `borgo.Uploads` go, on a mounted volume or in a store of your own |
| [Being found: canonical addresses, robots, a sitemap, a feed](recipe-being-found.md) | the canonical address, `robots.txt`, a sitemap and a feed |
| [A staging copy of the app](recipe-staging-copy.md) | a second instance with an address, a database and a password of its own, that no search engine lists |
| [Counting visits without following anyone](recipe-counting-visits.md) | the access log read by a script, Umami beside the app, or the proxy's log cut down: no cookie |
| [Moving addresses: redirects.ts](recipe-moving-addresses.md) | the old addresses of a site that moved, in one file |
| [A site in several languages](recipe-several-languages.md) | three languages, translated addresses, a visitor sent to theirs |
| [Fonts from Google Fonts, served by the app](recipe-google-fonts.md) | what `next/font/google` does, with the files in the app |
| [Every module of a folder](recipe-import-glob.md) | `import.meta.glob`, on the server and in the browser |
| [Images from next/image](recipe-next-image.md) | the same photographs in the sizes each screen takes, made at build |
| [Social cards from next/og](recipe-next-og.md) | `opengraph-image.tsx` and `ImageResponse`, as a page's `card` |
| [Widgets in Vue, Solid and Svelte](recipe-widgets.md) | the three beside React on one page, each with its own compiler, and plain DOM code |
| [A web component](recipe-web-component.md) | a custom element, on a page React hydrates and on one that ships no React |
| [A blog or docs from scripts/content.ts](recipe-content-script.md) | a site with a Markdown script of its own, moved to [`content.ts`](content.md) |
| [A Markdown blog from Next.js](recipe-next-blog.md) | `gray-matter`, `marked` or MDX and next-intl, moved to [`content.ts`](content.md) |

## Where to start

**Building your first app** — start with [getting started](getting-started.md), which takes you from `bunx create-borgo@latest` to a working feature in about half an hour. Then read in this order; each page builds on the one before:

1. [Pages and routing](pages-and-routing.md) — the page model everything else hangs off
2. [The typed bridge](typed-bridge.md) — how Go handlers, and routes in TypeScript, become typed calls
3. [Client navigation and hydration](client-navigation.md) — what happens after the first paint
4. [Auth and sessions](auth-and-sessions.md), [middleware and authorization](middleware-and-authorization.md) and [realtime](realtime.md) — when the app needs them
5. [Dev experience](dev-experience.md) — worth ten minutes once, so the dev loop never surprises you

**Running an app in production** — [deploy](deploy.md) is self-contained: pick a layout (single container, systemd), put a reverse proxy in front, wire `/healthz`, and keep the [environment reference](deploy.md#environment-reference) at hand. Before a second instance goes behind a load balancer, read [more than one instance](more-than-one-instance.md). [Static export](deploy.md#static-export) is there too, for the pages that need no server. Read [security](security.md) once before the first deploy — it ends with a checklist.

**Reviewing borgo for your team** — [security](security.md) states the default posture and, just as importantly, what borgo deliberately does not do; the [typed bridge](typed-bridge.md) and [what this is not](../README.md#what-this-is-not) cover the honest limits of the rest.

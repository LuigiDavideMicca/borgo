<h1 align="center">
  <img src="assets/logo.svg" width="200" alt=""/>
  <br/>
  borgo
</h1>

<p>
  <a href="https://www.npmjs.com/package/borgo-framework"><img src="https://img.shields.io/npm/v/borgo-framework?label=borgo-framework&amp;color=c2552b" alt="npm borgo-framework"/></a>
  <a href="https://www.npmjs.com/package/create-borgo"><img src="https://img.shields.io/npm/v/create-borgo?label=create-borgo&amp;color=c2552b" alt="npm create-borgo"/></a>
  <a href="https://github.com/LuigiDavideMicca/borgo/actions/workflows/ci.yml"><img src="https://github.com/LuigiDavideMicca/borgo/actions/workflows/ci.yml/badge.svg" alt="ci"/></a>
  <a href="https://pkg.go.dev/github.com/LuigiDavideMicca/borgo/v2"><img src="https://pkg.go.dev/badge/github.com/LuigiDavideMicca/borgo/v2.svg" alt="go reference"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-sage" alt="license MIT"/></a>
</p>

*Italian for "village": small, self-governing, self-hosted.*

**The self-hosted React framework.** Vercel developer experience. Go performance. Bun tooling.

**[borgo.luigimicca.com](https://borgo.luigimicca.com)** is the site: the docs to read in order, what is built with it, and the benchmarks. It is a borgo app, and its source is in [site/](site/).

File-based React pages drawn on the server by Bun, with code sent only for the pieces that move; API routes written in Go, or in TypeScript where you prefer it. You get the DX — `bunx create-borgo@latest my-app`, drop a file in `pages/`, drop a file in `api/`, one dev command — without the platform. Deployment is one Go binary and one Bun server on any box you control.

## Why borgo?

- **The backend is Go.** Not Node pretending to be a backend — a static binary on `net/http`, with one dependency (the Go project's own `golang.org/x/image`) and real concurrency, whose footprint you can [measure against the others yourself](#benchmarks). The process that pages you at 3 a.m. is the boring one.
- **The API types are generated from Go source.** `borgogen` reads your handlers with `go/types` and writes the TypeScript bridge — routes, response types, request bodies, WebSocket payloads. Rename a Go field and `tsc` fails on the page that read it. No OpenAPI spec to keep honest, because there is no spec: the code is the spec.
- **React, unmodified. Bun, one toolchain.** The ecosystem you already know — no fork and no component model of borgo's own — with the dev loop of a modern meta-framework and no bundler config to own.
- **An engine of its own.** [Intarsio](docs/intarsio.md), new in 2.0, draws the page on the server in place of `react-dom/server`: your components run there and are never sent to the browser, but for those that begin with `"use client"`. In the browser it is still React that runs. `create-borgo` asks `use intarsio (Y/n)`; an app that upgrades keeps `react-dom/server` until it asks, with one line of `package.json`.
- **Self-hosted, by conviction.** Any VPS, container host or bare-metal box. React, SSR, typed APIs, WebSockets, streaming and Docker — without depending on Vercel, Cloudflare or Netlify.
- **The code says why.** About 160,000 lines of TypeScript and Go, comments included, with a comment line for every four of code, giving the reason rather than the action. No part of it is minified or generated where you cannot look: `borgo-framework` ships its source, and what `borgo build` writes into your app is ordinary files.

Every position above is argued, with its bill attached, in [why borgo works this way](docs/why.md). Everything else you expect is here and is a file convention — layouts, streaming SSR, form actions that work with JavaScript off, typed SSE and WebSockets, sessions and auth, a typed environment schema, PWA plumbing, self-hosted fonts that do not move the page when they load (`borgo font add Inter` downloads one), a nonced CSP by default, health checks and metrics — each with a paragraph below and a deep-dive page in [docs/](docs/README.md).

## Quickstart

Prerequisites: [Bun](https://bun.sh) >= 1.5.0, [Go](https://go.dev) >= 1.27.5. Apps use React 19.3.1 or newer.

```bash
bunx create-borgo@latest my-app
cd my-app
bun install
go mod tidy   # fetches the borgo go module
bun run dev
```

It asks `use intarsio (Y/n)`: this README is written for a yes, and [what a no means](docs/getting-started.md#without-intarsio) is in the guide. Four templates: `base` (default — a tour of server components, actions, one live piece and SSE), `minimal` (one page, one route), `full` (notes on SQLite with migrations, auth with page and API middleware, a kept page with a live corner, typed WebSockets) and `site` (a public website: zero-JS cached pages painted in the visitor's theme, a self-served font, images, social cards, a sitemap and a feed) — pick with `--template`, or let the interactive prompt ask.

Open http://localhost:3000 — edit a page and see it change. For a guided build instead of a tour, [getting started](docs/getting-started.md) takes you from here to a working feature in about half an hour. When it's time to ship: `docker compose up -d` (the scaffold includes the Dockerfile), or see the [deploy guide](docs/deploy.md).

To poke at the full demo instead, clone this repo and run `bun install`, then `cd examples/tasks && bun run dev`.

## A page

```tsx
// pages/tasks.tsx  ->  /tasks
import { CsrfField, redirect, useApi, type ActionContext } from "borgo-framework";

export const hydrate = false; // a server page: the browser gets its HTML

// a component asks your Go API for what it draws, where it draws it. The
// route and the shape of the answer come from the Go code
async function Tasks() {
  const api = useApi();
  const { tasks } = await api("GET /api/tasks");
  return (
    <ul>
      {(tasks ?? []).map((task) => (
        <li key={task.ID}>{task.title}</li>
      ))}
    </ul>
  );
}

// the form's POST, answered on the server; it works without JavaScript
export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  await api("POST /api/tasks", { body: { title: String(form.get("title") ?? "") } });
  return redirect("/tasks");
}

export default function Page() {
  return (
    <main>
      <Tasks />
      <form method="post">
        <CsrfField />
        <input name="title" aria-label="Title" />
        <button>Add</button>
      </form>
    </main>
  );
}
```

No code of this page is sent. A piece that has to move goes in a file of its own, which begins with `"use client"`, and the page draws it like any other component. [Server pages](docs/pages-and-routing.md#server-pages) has both halves and their limits.

## Every page picks how it ships

Most frameworks make rendering strategy an application-level decision, or a different framework entirely. In borgo it is an export or two, per page, and every mode composes with the same layouts, actions and typed API client:

| You write | The page is |
| --- | --- |
| `export const hydrate = false` | **a server page** — components that run on the server; only the files that begin with `"use client"` are sent, and with none of them not one byte of JavaScript |
| …and `hydrate = "visible"` in every `"use client"` file it draws | …and [React waits](docs/client-navigation.md#react-only-when-a-component-is-near) until one of those pieces is near the screen |
| `export const revalidate = 300` | **ISR** — drawn once, kept and shared; drawn again when the clock runs out. A corner of it may still be [each visitor's](docs/kept-components.md) |
| `export const tags = ["notes"]` | …and (beside `revalidate`) also the moment Go calls `borgo.RevalidateTag("notes")` — on-demand invalidation from the handler that changed the data |
| `export const prerender = true` | **static** — baked to plain HTML by `borgo export`, servable by nginx or any CDN, no server at all (`prerenderPaths` enumerates dynamic routes) |
| no `hydrate` | **hydrated whole** — drawn on every request from its `loader`'s data, then taken over by React in the browser: [the way of 1.x](docs/pages-and-routing.md#the-page-that-hydrates-whole), for a page of which nearly all moves |
| `export const hydrate = "visible"` in the page | the same, **deferred** — hydration waits until the marked element (or the page root) scrolls into view |
| `<Island name="Counter" />` | **islands** — a component hydrated by itself on a `hydrate = false` page; how it is done without Intarsio, and for pieces in [Svelte, Vue or Solid](docs/adapter-islands.md) |

A `<Suspense>` streams its part of any of them.

Links are plain `<a>` tags: no `<Link>` component, no router config. Between server pages they load documents, unless `package.json` says `"borgo": { "engine": "intarsio", "navigation": true }`: then only [what changed](docs/client-navigation.md#going-between-server-pages-without-a-document) comes, and a layout two pages share stays where it is, with what is typed in it. Between hydrated pages they are client-side transitions by themselves, with per-route code splitting, hover and viewport prefetching and scroll restoration.

```tsx
// pages/news.tsx - one real page from the full template
export const hydrate = false;
export const revalidate = 300;      // cached and shared for five minutes...
export const tags = ["notes"];      // ...unless Go invalidates it first
```

Deep dives: [pages and routing](docs/pages-and-routing.md) for server pages and ISR, [client navigation and hydration](docs/client-navigation.md) for `"use client"`, hydration modes and islands, [static export](docs/deploy.md#static-export) for the no-server case.

## Conventions

Everything below is a file convention. Each gets one paragraph here and a deep-dive page in [docs/](docs/README.md).

### Pages

React components in `pages/`, routed by file name — `pages/tasks/[id].tsx` → `/tasks/:id`. A component of a server page is `async` when it asks for something, as [above](#a-page). A page may also export a `loader`, which runs before anything is drawn: for what the address says, for a redirect or a 404, for the title. What it returns becomes the page's props:

```tsx
import { ApiError, notFound, type Head, type LoaderContext } from "borgo-framework";
import type { Task } from "@/.borgo/api-types";

export const hydrate = false;

export async function loader({ params, api }: LoaderContext) {
  try {
    return await api("GET /api/tasks/{id}", { params: { id: params.id } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return notFound();
    throw error;
  }
}

export const head = ({ task }: { task: Task }): Head => ({ title: task.title });

export default function TaskDetail({ task }: { task: Task }) {
  return <h1>{task.title}</h1>;
}
```

Loader and action code is in no file a browser gets, so server-only imports never reach it.

Layouts (`_layout.tsx`, nested), catch-all routes (`[...slug].tsx`, `[[...slug]].tsx`), a redirect table the Go front answers before any render (`redirects.ts`), per-page `head` exports, streaming SSR through Suspense, and custom `_404.tsx`/`_500.tsx` error pages round out the page model. Deep dive: [pages and routing](docs/pages-and-routing.md). `sitemap.ts`, `robots.ts` and `feeds.ts` write `/sitemap.xml` from the routes with its `hreflang` alternates, `/robots.txt`, RSS, Atom or JSON Feed feeds linked from every page, an entry's images, videos and news in the sitemap's extensions, and `llms.ts` writes `/llms.txt` for language models: [sitemap, robots.txt, feeds and llms.txt](docs/sitemaps-and-feeds.md). A page that exports a `card` gets the image a shared link shows, drawn from JSX with its own props and named by `og:image`: [social cards](docs/social-cards.md).

A site in several languages names them in `i18n.ts`: every page under `pages/[lang]/` is served once per language at a translated address, with its `hreflang` alternates, and `useT()` reads `messages/<lang>.json` in the shape next-intl reads; an app behind a sign-in says `localePrefix: "never"` instead, and each request is in the language its reader chose. Deep dive: [a site in several languages](docs/i18n.md).

### API routes and the typed bridge

API routes are Go files in `api/`; annotate a handler with a route directive and it is mounted for you. The Go runtime imposes no database, and the `borgo` package your binary links has one dependency outside the standard library, the Go project's own `golang.org/x/image`, for resizing pictures.

```go
//borgo:route GET /api/tasks
func ListTasks(w http.ResponseWriter, r *http.Request) {
    borgo.JSON(w, http.StatusOK, TaskList{Tasks: tasks})
}
```

`borgogen` statically analyzes the `api` package — no reflection, nothing at runtime — and generates the TypeScript route map the `api` client is typed by: response types from `borgo.JSON[T]` calls (helpers followed), request types from `borgo.Bind[T]`, custom marshalers covered by `//borgo:type` overrides. A wrong body fails `tsc`, and CI proves it. Deep dive: [the typed bridge](docs/typed-bridge.md).

### Form actions

A page may export an `action`; the render service runs it for `POST` requests to that page's URL. On a server page that is the browser's own form, with JavaScript and without: `redirect(to)` gives you post/redirect/get, and any other object draws the page again with it, for a message beside the form. A change that has to show before the answer is there is a client component's, with [`useMutation`](docs/mutations.md). On a page hydrated whole the runtime does it over `fetch`, in place, and the scroll position stays put.

```tsx
import { redirect, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  const title = String(form.get("title") ?? "").trim();
  if (!title) return { error: "give the task a title" };
  await api("POST /api/tasks", { body: { title, body: String(form.get("body") ?? "") } });
  return redirect("/");
}
```

Deep dive: [pages and routing](docs/pages-and-routing.md#form-actions).

### Client navigation and hydration

What a page sends is the page's to say. A `hydrate = false` page sends the code of the `"use client"` components it draws, and theirs alone; they are one React tree, so a context crosses the finished HTML between them, and `hydrate = "visible"` in their files has React wait until one is near. [Going from one such page to another](docs/client-navigation.md#going-between-server-pages-without-a-document) can keep the layout they share. A page without the export is hydrated whole, and `<Island>` components hydrate by themselves in an app without Intarsio. Deep dive: [client navigation and hydration](docs/client-navigation.md).

### Realtime

`borgo.SSE` and `borgo.NewSSEHub` make any handler an event stream, written by the process that answers the port. The Go front is also a native WebSocket server: browsers join named topics with `subscribe`, Go publishes into them with `borgo.Push(topic, event, data)` — a call, in the same process — and borgogen types the payloads end to end, so checking `event` narrows `data` and an undeclared event name fails `tsc`. **A topic is what `borgo.CanSubscribe` says it is**: the check runs per topic at the handshake with the session verified, and a production relay with no check refuses every subscription ([who may hold a topic](docs/realtime.md#who-may-hold-a-topic)).

```go
borgo.Push("live", "task-created", task.Title)
```

Deep dive: [realtime](docs/realtime.md).

### Sessions and auth

Mechanics, not policy: signed-cookie sessions (`borgo.SetSession`/`GetSession`/`ClearSession`, HMAC with `SESSION_SECRET`, expiry signed in), stdlib PBKDF2 password hashing behind a swappable interface, and `borgo.Auth[U]` — you supply a `Lookup` (and optionally `Register`) over *your* user store, it provides the login/logout/register handlers. `borgo.Authed` guards api routes with a JSON 401; `middleware.ts` guards pages - document, client navigation and form action alike - and a loader can redirect too, though that covers the loader only; one double-submit token covers both unsafe paths for any browser that has been issued it — a hidden field on form actions (`<CsrfField />`), an `X-CSRF-Token` header on any unsafe browser request to `/api/*` (`apiFetch`), and a form-shaped post carrying a session but no token is refused outright — login included. `borgo.Signup` turns a typed form into a register handler, and `borgo.CheckSession` revokes sessions. Deep dive: [auth and sessions](docs/auth-and-sessions.md).

```go
// Principal: what the session and the login response hold - never the user
// whole, whose password hash would go to the browser
var auth = borgo.Auth[User]{
    Lookup:    lookupUser,
    Register:  createUser,
    Principal: func(u User) any { return map[string]string{"username": u.Username} },
}

func init() {
    borgo.Handle("POST /api/login", auth.LoginHandler)
    borgo.Handle("GET /api/me", borgo.Authed(currentUser))
}
```

### Static export

`borgo export` prerenders every statically exportable page into `dist/site/` — plain HTML next to the built assets, servable by nginx, a CDN, anything. Pages with a loader, or a component that asks the API, opt in with `export const prerender = true`; dynamic routes list their param sets with `prerenderPaths`. `hydrate = false` pages export with zero JavaScript, and a page `middleware.ts` guards is skipped, since a static host runs no guard. Deep dive: [static export](docs/deploy.md#static-export).

### Dev experience

`borgo dev` keeps the browser hot: a server page is drawn again at each edit, component and hook edits of a page that hydrates apply through react-refresh with state intact, styles recompile and swap in place (`style.scss` by default, Tailwind v4 for a `style.css` that begins with `@import "tailwindcss"`), Go changes rebuild the binary and reload once the new API answers, and a broken build keeps serving the error overlay instead of taking the port down. When something is off, `borgo doctor` diagnoses the environment — bun and go versions, the bun shim on `PATH`, docker, the two ports and who holds them, disk space, generated types, dependencies, write access — with a one-line fix beside each failing check. Deep dive: [dev experience](docs/dev-experience.md); stuck? [FAQ and troubleshooting](docs/faq-and-troubleshooting.md).

### Security

A locked-down default posture, not a checklist you assemble: security headers and a strict Content-Security-Policy on every document — with the server-rendered props script nonced, so no `'unsafe-inline'` is needed in production — CSRF on form actions and on browser `/api/*` mutations, signed `HttpOnly` session cookies, request bodies bounded by the bytes that actually arrive (`BORGO_MAX_BODY`, not a declared `Content-Length`), a slowloris-resistant timeout matrix, an `Origin` check on WebSocket upgrades, and duplicate cookies treated as no cookie at all. Everything is overridable by environment variable, and [the security page](docs/security.md) is equally explicit about what borgo deliberately leaves to you.

### Health checks and metrics

The Go front answers `/healthz` with `{status, uptime, render}` — `render` is `"reachable"` or `"down"`, from a probe of the render service behind it, and `status` turns `"degraded"` while it is down. It answers `200` either way, so a monitor matches `"status":"ok"` in the body. `/readyz` is the one a load balancer reads, by status alone: `200` when the render service is reachable and every check registered with `borgo.Ready` passes, `503` otherwise, and `503` from the moment the process is told to stop. Set `BORGO_METRICS=1` and `/metrics` serves Prometheus text: request counts by route pattern and status, a duration histogram by route pattern, the process uptime, gauges and counters for what the process holds and refuses (requests in flight, sockets, event streams, panics, overload and sign-in refusals) and the app's own counters, hand-rolled, zero dependencies. Deep dive: [deploy guide](docs/deploy.md#health-and-metrics).

## Architecture

Two processes, one front door:

- **Go front and API** — answers the public port: plain `net/http` with method patterns for `/api/*`, answered in the same process that owns the port; the static assets; the cache for pages that export `revalidate`; the WebSocket relay on `/ws`; and a reverse proxy to the render service for the pages.
- **Bun render service** — on loopback, behind a key minted for each boot: draws pages with [Intarsio](docs/intarsio.md), or with `react-dom/server` in an app that did not ask for it, and runs the server components, loaders and actions, which call the Go API on its internal listener. The browser gets the HTML, and for each `"use client"` component its code and its props; a page hydrated whole gets the props of its loader and hydrates the same tree.

`borgo dev` and `borgo start` launch both. Compression is built-in: `borgo build` precompresses assets to `.gz`/`.br` (hashed chunks served immutable), SSR HTML and API JSON are gzipped at runtime.

```
packages/borgo          npm: the bun/typescript core (cli, ssr server, router, build, runtime, typed api client)
packages/create-borgo   npm: project scaffolder (four templates: base, minimal, full, site)
*.go                    go module github.com/LuigiDavideMicca/borgo/v2: the public front (static files,
                        page cache, render proxy, health, metrics), route registry, sse, websocket
                        relay and push, sessions, middleware, uploads (the standard library, and
                        golang.org/x/image for pictures)
cmd/borgogen            go: static analysis codegen for the typed bridge and route mounting. same module,
                        so go.mod requires golang.org/x/tools - a build-time tool that never links into
                        your api binary
examples/tasks          demo app: tasks crud with gorm + sqlite, sse, websockets, islands, deferred hydration
docs/                   getting started, then one page per subject: pages, typed bridge, client nav,
                        realtime, auth, middleware, database, migrations, jobs, cron, storage,
                        environment, security, content, i18n, images, fonts, sitemaps and feeds,
                        social cards, theme, sites, client entries, pwa, testing, dev experience,
                        deploy, cdn, mirror, performance, faq; api reference, stability, upgrading
```

Commands (in an app): `borgo dev` (both servers, watch, fast refresh), `borgo build` (client assets in `public/assets/`, Go binary in `dist/`), `borgo start` (run from build output, supervising both processes on one host), `borgo export` (static site in `dist/site/`), `borgo mirror` (the Go binary alone, as a cache in front of another server's app), `borgo deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun>` (deploy configs), `borgo deploy push <host>` (the app to a box over ssh, a release per push, with dry run, rollback and preview copies), `borgo pwa init` (the installed app and its service worker), `borgo migrate` (the app's SQL migrations: `status` and `up`), `borgo font` (fonts downloaded into `fonts/`), `borgo i18n check` (the message files against each other), `borgo indexnow` (changed addresses told to search engines), `borgo check` (a production build read as a crawler and a phone read it), `borgo routes` (every page and API route, how it is served and what it ships), `borgo upgrade` (what a new major asks of the app, and the edits that are mechanical), `borgo mcp` (the app answering an editor or an agent over stdio), `borgo docs` (the documentation of the version installed, on disk), `borgo doctor` (environment diagnosis), `borgo audit` (the known mistakes in what the app declares, commits and ships), `borgo openapi` (an OpenAPI document of the api, and `diff` to compare two for breaks). The [CLI reference](docs/dev-experience.md#cli-reference) has the flags. Ports via `PORT` (the public port the Go binary answers, 3000) and `API_PORT` (Go's internal listener, 3501, loopback-only under `borgo start` and `borgo dev`); the render service takes a free loopback port each boot (`BORGO_RENDER_PORT` pins one).

### Deploying

Let's be honest about this up front, because it is the trade the whole framework is built on: **there is no Deploy button.** You cannot push borgo to Vercel, Netlify or Cloudflare — [by design](docs/why.md#why-containers-and-no-functions) — and no platform stands behind your uptime. What you get instead is a deployment you own end to end, on hardware that costs a fixed few euros a month, with no platform bill that scales with your success and no runtime you have to emulate locally.

Here is what that actually looks like, start to finish — a VPS with Docker and [Caddy](https://caddyserver.com) installed, and a domain pointed at it:

```bash
# on your machine: generate the reverse-proxy config, then make its two go-live
# edits - your domain in place of example.com, and the `tls internal` line deleted
bunx borgo deploy init caddy

# ship the app, then its one secret file (the `full` template's .env, which is gitignored -
# it travels by hand, once; the other templates have no .env and skip the scp)
rsync -a --exclude node_modules --exclude .env . box:/srv/my-app/
scp .env box:/srv/my-app/.env

# behind https, uncomment SESSION_SECURE="1" in the `full` template's docker-compose.yml
# first: without it the session and csrf cookies would also travel over plain http

# on the box: build and run - the scaffolded Dockerfile compiles Go static and the client assets
ssh box "cd /srv/my-app && docker compose up -d"
ssh box "cp /srv/my-app/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy"
```

That is the whole first deploy; every one after it is the same `rsync` followed by `docker compose up -d --build`. Since 2.0 one command does those lines - `bunx borgo deploy push box` - over the same ssh, with nothing new on the server: it uploads what git tracks, builds, waits for the container to be healthy, keeps each push as a release and starts the one before again when a new one does not come up; `--dry-run` prints what would change, `--rollback` goes back, `--preview pr-42` runs a copy beside the site ([deploy push](docs/deploy.md#borgo-deploy-push)). It is still your box: no platform is behind it. Caddy handles the certificate from there, the container answers `/healthz` about [400 ms after `docker run`](docs/deploy.md#cold-start-measured) — measured on 0.30, not estimated — and the `full` template's compose file *requires* `SESSION_SECRET` from that `.env`, so a forgotten key stops the deploy with a message instead of shipping an app whose every login fails.

The honest bill: backups, monitoring, OS updates and the box itself are yours now — that part no guide takes off your hands. What the [deploy guide](docs/deploy.md) does cover is everything borgo-shaped: the single-container layout (and, since 2.0, the two halves as two containers), TLS and HTTP/2 at the front without a proxy, nginx as the Caddy alternative (WebSockets and SSE included), a systemd unit for bare metal, static export hosting, and the full environment reference. `borgo deploy init <caddy|nginx|systemd|compose>` writes every one of those configs into your project, templated with your app's name and ports.

## Tests

Three layers, all run by CI on every pull request and on every push to `main`:

- **Go** (`go test ./...`) — table-driven tests for the route registry, sessions (sign/verify/tamper/expiry), password hashing and the `borgo.Auth` handlers (login/register/logout, timing-safe 401s, `Authed`), cache headers, the Go front (static files, page cache, CSRF, body limit, health), the WebSocket relay and its `CanSubscribe`/`CanPublish` checks, `api/middleware.go`, `BindMultipart` and `Uploads`, `Signup` and `CheckSession`, SSE stream framing and hub broadcast/slow-client behavior, `borgo.Push`, and borgogen against a committed fixture app: route discovery (directives + `Handle` calls), helper following, `JSON`, `Bind`, type overrides, `Push` event extraction, snapshot freshness, the middleware, `//borgo:export` and `//borgo:topic` directives, and the error paths (duplicate patterns, malformed directives) — while a computed push topic generates in silence, because a name decided at runtime is a choice, not a mistake.
- **TypeScript** (`bun run test`: `packages/borgo/test`, `packages/create-borgo/test` and the e2e helpers) — the router (patterns, matching, params), the api client (URL building, headers, `ApiError`, typed bodies plumbing), hydrate/refresh source parsing, manifest generation against a temp fixture (islands flags, client-route exclusion, precedence), every `borgo doctor` check against a fake environment, the export planner (loader/prerender/dynamic partitioning, path filling), the deploy config templates (ports, names, refuse-overwrite), page middleware, `//borgo:export` calls, the generated Go env package and its parity with `env.ts`, render-port resolution and the typed WebSocket events.
- **End-to-end** (`npx playwright test`) — against a production build of `examples/tasks`: client navigation, hover/viewport prefetching, scroll restoration, islands, hydration modes, form actions (enhanced in-place submits, crash surfacing, anonymous-post CSRF), the auth round trip (register, middleware-guarded page, logout, login, forged-post CSRF rejection), page middleware on all three doors, uploads, session revocation across devices, the precache manifest, SSE, two-tab WebSockets with Go push, streaming SSR, error pages, `/healthz` reporting the render service, the internal listener refusing a request without the boot key, `/metrics` series, a `borgo doctor` smoke — plus a dev-server project asserting fast refresh preserves component state (including five consecutive rapid edits), hook add/remove remounts without a reload, custom hook edits hot-apply, Go edits reload exactly once and only after the api answers, CSS hot-swaps, and layouts fall back to a reload — and an export project that runs `borgo export` and serves `dist/site` from a plain static file server, asserting content, hydration against exported props, and the zero-JS page — plus an isr project asserting cached pages replay one render, carry a fresh CSP nonce per response, drop on `borgo.RevalidateTag` from the Go handler that wrote the data, and come back warm from disk after a restart.

## Versioning and releases

[release-please](https://github.com/googleapis/release-please) maintains one release PR from conventional commits, which writes the version into both `package.json` files and `borgo.Version`; merging it tags `vX.Y.Z`, and both npm packages (`borgo-framework`, `create-borgo`) are published by hand from that tag. The Go module `github.com/LuigiDavideMicca/borgo/v2` lives at the repo root and resolves the **same** `vX.Y.Z` tag — one version number across all four artifacts that have to agree: the Go module, the two npm packages, and the `borgo` CLI that ships as `borgo-framework`'s `bin`. See [api stability](docs/api-stability.md#one-version-number-four-artifacts). Upgrading? [Upgrading](docs/upgrading.md) says, release by release, what can change for an app or a deployment and what to check; [upgrading to 0.30](docs/migration-0.30.md) covers the topology change; the borgo-framework README lists the earlier ones, one line each — [from 0.21](packages/borgo/README.md#upgrading-from-021) and [from 0.20](packages/borgo/README.md#upgrading-from-020) — and [the environment reference](docs/api-reference.md#environment-variables) has every variable with its grammar.

## How it compares

Honest comparison with the frameworks a borgo adopter would otherwise pick. ✓ means shipped and documented here; a — links to the reasoning in the next section. For measured numbers rather than feature rows, see [Benchmarks](#benchmarks) below.

| | borgo | Next.js | Nuxt | SolidStart |
| --- | --- | --- | --- | --- |
| Backend language | **Go** | Node | Node | Node |
| File-based routing, nested layouts | ✓ | ✓ | ✓ | ✓ |
| SSR + streaming Suspense | ✓ | ✓ | ✓ | ✓ |
| Typed server↔client bridge | ✓ generated from Go source, request bodies included | ✓ Server Actions (API routes: manual / tRPC) | ✓ Nitro `$fetch` | ✓ server functions |
| Client nav, prefetch, scroll restoration | ✓ | ✓ | ✓ | ✓ |
| Per-route code splitting | ✓ | ✓ | ✓ | ✓ |
| Hydration control | ✓ per component (`"use client"`), per page, deferred, islands | — (RSC instead) | ✓ islands (experimental) | — (fine-grained reactivity instead) |
| Form actions | ✓ | ✓ | ✓ | ✓ |
| SSE + WebSockets first-class | ✓ typed event payloads | bring your own | ✓ Nitro | bring your own |
| Static export | ✓ `borgo export` | ✓ | ✓ | ✓ |
| Translated routes and messages | ✓ `i18n.ts`, `useT()`, hreflang written for you | ✓ next-intl (library) | ✓ @nuxtjs/i18n (module) | library |
| Social cards from JSX | ✓ a page's `card`, per language and per address | ✓ `next/og` | ✓ nuxt-og-image (module) | library |
| Health endpoint + metrics | ✓ built-in, opt-in Prometheus | DIY | DIY | DIY |
| Sessions/auth | ✓ signed cookie, hashing, login helpers, CSRF | libraries | modules | libraries |
| Security headers + CSP by default | ✓ nonced, overridable | DIY | modules | DIY |
| Fast refresh | ✓ state-preserving, bun-native transform | ✓ | ✓ | ✓ |
| Server components | ✓ on `hydrate = false` pages, [by borgo's own engine](docs/why.md#why-an-engine-of-its-own); no Server Functions | ✓ React's | n/a | n/a |
| ISR (cached pages + on-demand invalidation) | ✓ `revalidate`/`tags` + `borgo.RevalidateTag` from Go | ✓ | ✓ | ✓ |
| Containers that stop when idle (Fly, Cloud Run) | ✓ generated configs | ✓ | ✓ | ✓ |
| Edge / function targets | — | ✓ | ✓ | ✓ |
| Self-hosted fonts, fallback fitted to the font | ✓ `fonts.ts` | ✓ `next/font` | ✓ `@nuxt/fonts` (module) | library |
| Image optimization | ✓ at build, `images/` + `<Image>` | ✓ | ✓ | — |
| Plugin ecosystem | [packages](docs/packages.md): a contract, no ecosystem yet | ✓ | ✓ | ✓ |
| Deploy story | one box: Docker/compose/systemd, generated configs | Vercel or DIY | many presets | many presets |
| Framework size | about 160,000 lines of Go and TypeScript, comments, codegen and cli included | large | large | medium |

## Benchmarks

There is a benchmark harness in [bench/](bench/), and it is built backwards from every benchmark you have learned to distrust: **the method is written before any result, and the biases are declared before the table.** "We wrote the harness and one of the subjects" is bias #1 on that list, stated in [bench/README.md](bench/README.md#the-biases-stated-first) before any number appears, with four more after it.

- **Five scenarios**, pinned by a [contract](bench/CONTRACT.md): JSON floor, ~9 kB serialisation, a server-rendered page, a static asset byte-identical across implementations, and memory per held SSE connection. Every implementation serves the same paths on one port, so nothing can quietly answer a cheaper route.
- **Six implementations** beside borgo's: Next.js, Astro, Hono, Elysia, Express, Fastify — plus a plain Go `net/http` floor (`go-raw`) and a Fresh stub left deliberately empty, because a competitor we could not run would be a guess wearing a number.
- **Correctness before speed**: every response is checked against the contract — exact bodies, key order on the wire, sha256 for the asset — before any load is generated. A fast wrong answer is not a result. A worst run below 99% transport success, or above 0.1% non-2xx responses, fails the scenario.
- **The machine testifies**: every result file since schema 2 records CPU idle before and after, free memory, versions, the commit, and whether the tree was dirty. A run on a busy machine opens with a contamination warning instead of hiding it.

The committed runs in [bench/results/](bench/results/) are a **single-implementation proof run of borgo alone, labelled "not a comparison"** (borgo 0.20.1), a full campaign on 0.21.0 whose own report opens with a warning that the machine was not idle, and a full campaign of 2026-12-05 on today's topology, with Go in front, which is the one the page shows. That last one started and ended on a machine the harness judged idle, and still **11 of its 27 comparisons differ between its two sweeps by more than their own run-to-run noise** (the widest by 7.6%): it was a laptop, and a gap of a few percent in it is the machine and not the framework. It does not flatter borgo everywhere either - the static file and the memory held per event stream are both rows borgo does not win. The harness runs all eight that are implemented; the numbers worth citing are the ones you make:

```bash
bun bench/run.ts --list          # implementations and scenarios, run nothing
bun bench/run.ts --apps borgo    # one implementation
bun bench/run.ts                 # the full campaign, on your machine
```

The results render as a page — **live at [luigidavidemicca.github.io/borgo](https://luigidavidemicca.github.io/borgo/)**, republished on every push to `main` — itself a borgo app ([bench/site/](bench/site/)), exported static with `borgo export`, its charts inline SVG baked at build from the committed JSON, with the biases above every number. A test suite holds the page's figures byte-equal to the JSON, so the page cannot drift from the data.

## What this is not

Everything here is a deliberate choice, with the reason attached:

- **Server components, but not React's protocol.** Until 2.0 this list opened with "no React Server Components". borgo now has [server pages](docs/client-navigation.md#server-pages), drawn by an engine of its own, which a new app is asked about and an old one turns on. It does not speak Flight, React's wire format: a library that needs it, or the `react-server` build of a package, does not work here, and there are no Server Functions - no `"use server"`. [Why, and what it costs](docs/why.md#why-an-engine-of-its-own).
- **No edge or function targets.** borgo is a process that stays up while it is used: a box of yours, or a container a platform [stops when idle](docs/deploy.md#switched-off-when-idle-fly-cloud-run), and never one invocation per request. Pages that declare `revalidate` are rendered once and shared with on-demand invalidation from Go — ISR economics without the edge — and `borgo export` covers the fully static case.
- **Images made at build, or fetched from where the app says.** The images of [`images/`](docs/images.md) are made into AVIF, WebP and their own kind at a ladder of widths and shown by `<Image>` as a `<picture>`; a picture of `public/`, of `images/` or of the app's store named at run time is resized by [`/_image`](docs/images.md#a-picture-named-at-run-time) when `images.ts` turns it on, at a width of the list and nothing else; one from another site is fetched only from the addresses [`images.ts` lists](docs/images.md#a-picture-from-another-site), never from a private network, and `/_image` is never an open proxy. Fonts get the same treatment as files of the app: [`fonts.ts`](docs/fonts.md) serves the files you give it under hashed names - a `.ttf`, `.otf` or `.woff` as the woff2 the build makes of it, and cut to the characters you name when you name some - preloads them and fits a fallback to each face; a font is fetched from another host only by `borgo font add`, once, when you run it, and never when a page loads.
- **Packages add, and never change.** There are no hooks around the app's pages, loaders, handlers or HTML, and nothing is discovered or loaded at run time. Code written elsewhere is taken through [packages](docs/packages.md), provisional in 2.0: a `packages.ts` lists them in order, each adds pages behind the app's guards, routes under a prefix, tables, jobs, settings and origins, all of it accepted by the app in `packages.lock.json` - a file `borgo packages accept` writes and every build compares, so an update that adds anything is a diff - and `borgo build` prints what each one adds. Tailwind is the first one. Bundler plugins for the browser code are still [`client.config.ts`](docs/client-entries.md#plugins-clientconfigts)'s.
- **Loader data is not streamed on client navigations** between hydrated pages — one JSON payload, fetched in parallel with the route chunk (and usually prefetched on hover). Streaming applies to initial SSR, where it matters most.
- **Auth is mechanics, not policy.** Signed cookie, hashing, login/logout/register handlers and CSRF for actions are provided; the user store and its schema stay in your hands. Sign-in through a provider is three packages beside the core — OpenID Connect ([`borgo/oidc`](docs/auth-and-sessions.md#signing-in-through-a-provider-borgooidc)), SAML ([`borgo/saml`](docs/auth-and-sessions.md#signing-in-through-a-saml-provider-borgosaml)) and LDAP ([`borgo/ldap`](docs/auth-and-sessions.md#signing-in-against-a-directory-borgoldap)); 2FA, email verification and password reset are yours.
- **The typed bridge is static analysis, no runtime reflection.** Helpers are followed across the packages of your module, inline `json.NewEncoder(w).Encode(v)` is read, and `//borgo:type` covers custom marshalers; what stays invisible is a helper *outside* your module, an encoder stored in a variable, and a dynamically chosen type — those routes type as `unknown`, so the escape hatch is visible, not silent.
- **WebSocket topics are a relay, not RPC.** The Go process forwards `{event, data}` between subscribers and `borgo.Push`; per-message business logic belongs in Go routes. The relay runs no logic of its own: who may hold a topic is `borgo.CanSubscribe`'s answer, taken once at the handshake with the session verified, and a production relay with no answer refuses every subscription.

Development happens in [issues](https://github.com/LuigiDavideMicca/borgo/issues).

## Sponsors

borgo is free and MIT-licensed. If your team builds on it, [sponsoring it](https://github.com/sponsors/LuigiDavideMicca) pays for the time that keeps it maintained.

Nobody yet: be the first, and your name goes here.

---

Built by [Luigi Micca](https://luigimicca.com). The case study, [why borgo exists and what building it taught me](https://luigimicca.com/en/work/borgo-open-source-framework), is on my site.

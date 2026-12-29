# {{name}}

A [borgo](https://github.com/LuigiDavideMicca/borgo) app: file-based React pages server-rendered by Bun, API routes written in Go.

This is the `base` template — a small tour of the framework: a loader-backed page with a form action on it (`/hello/world`), a zero-JS page with an island (`/about`), and live server-sent events from a goroutine (`/live`). Scaffold with `--template minimal` for a bare skeleton or `--template full` for auth + CRUD.

## Prerequisites

- [Bun](https://bun.sh) >= 1.5.0
- [Go](https://go.dev) >= 1.27.5

## Setup

```bash
bun install
go mod tidy   # fetches github.com/LuigiDavideMicca/borgo/v2 at the version in go.mod
bun run dev
```

Open http://localhost:3000.

`create-borgo` wrote `BORGO_ORIGIN=http://localhost:3000` into `.env`: the address people reach this app at, a scheme and a host. Every page's canonical link and a shared link's preview are written under it. Nothing to edit in the code for a deploy: the server sets its own, `BORGO_ORIGIN=https://your-domain`, in its environment, and `borgo start` says so when the one it was given is plain http or names this machine. Without it the pages still render, with no canonical link, which `bunx borgo check` reports.

If you are developing against a local borgo checkout, uncomment the `replace` directive in `go.mod` and point it at the checkout; drop it again once you depend on the published module.

> **`error: bun is not installed in %PATH%`?** Start the app with `bun run dev` — Bun resolves its own bin shims even when `bun` is not on `PATH`. The error appears when the shim is spawned by something else (`npm run dev`, or `node_modules/.bin/borgo` directly). To call the shim from anywhere, install Bun with the [official installer](https://bun.sh).

## Commands

- `bun run dev` — both servers with watch, fast refresh and css hot swap
- `bun run build` — production client assets in `public/assets/` and the Go API binary in `dist/`
- `bun run start` — run from the build output (supervises both processes)
- `bun run reload` — move the running server to a new build of its pages, without closing the site (a change in Go takes a restart)
- `bun run export` — prerender the statically exportable pages into `dist/site/`
- `bun run doctor` — diagnose the environment (bun and go versions, the bun shim on `PATH`, node, docker, the two ports and who holds them, disk space, the generated types, your dependencies, write access) with a fix beside each failing check
- `bun run typecheck` — the types of the api's routes generated afresh from `api/`, then `tsc` over the app: a `.borgo/api-types.d.ts` older than the Go it describes never hides a type error

The `borgo` CLI also has `deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun>` (write the blessed deploy configs) and `pwa init` (manifest and service worker) — run them with `bunx borgo <cmd>`. The [deploy guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/deploy.md) covers reverse proxy samples, systemd and compose.

## Deploy

`docker compose up -d` builds the multi-stage `Dockerfile` (small `oven/bun:slim` runtime, static Go binary) and serves the app on port 3000. The compose file is deliberately bare, because this app is: everything it shows off keeps its state in memory, so there is no database to mount a volume for and no sessions to sign. Both are commented into `docker-compose.yml` for the day you add one. The one thing it asks for is `BORGO_ORIGIN`, read from the `.env` beside it and declared *required*: on the server that file says `BORGO_ORIGIN=https://your-domain`, and a deploy that forgot it stops with a message instead of publishing pages with no canonical address.

## Layout

- `pages/` — React pages; the file name is the route. This template ships five: `index.tsx` → `/`, `about.tsx` → `/about`, `live.tsx` → `/live`, `now.tsx` → `/now`, and `hello/[name].tsx` → `/hello/:name`, where `[name]` matches one path segment and arrives as `params.name`. A page may export a `loader` (props fetched on the server before rendering — `hello/[name].tsx` calls the Go route from one), `head` (title and metas), `action` (form posts — `hello/[name].tsx` handles its own form's post beside its loader), and `hydrate` (`false` or `"visible"`) to ship less JavaScript. `now.tsx` exports `revalidate = 60`: in production it is rendered once, cached, and shared with every visitor for a minute at a time. `index.tsx` exports neither a loader nor an action, so `bun run export` writes `/`, `/about` and `/live` and skips `/hello/:name` and `/now`, which need `borgo start`. A file whose name starts with `_` is never routed: `_layout.tsx` wraps its directory, `_404.tsx` and `_500.tsx` are the error pages, and anything else with that prefix is simply not served.
- `islands/Counter.tsx` — an island: a component that hydrates on its own inside a page that ships no bundle of its own. `pages/about.tsx` sets `hydrate = false` and drops `<Island name="Counter" />` into the markup, so that page loads only the counter's JavaScript and nothing else. Any default-exported component in `islands/` can be used the same way, by its file name.
- `api/` — Go API routes; annotate a handler with `//borgo:route GET /api/path` (or register manually in `init()` with `borgo.Handle`). `hello.go` responds with `borgo.JSON`, and that call is what types the route: `borgogen` reads the Go type and writes `.borgo/api-types.d.ts`, so the `api` client in a loader knows the response shape. `events.go` opens a `borgo.NewSSEHub()` and a goroutine publishes into it, which is what `/live` subscribes to — server-sent events, written straight to the browser by the process that answered the port.
- `env.ts` — the app's typed environment: variables declared once, validated before the server binds, typed at every read. The template ships one client variable (`BORGO_PUBLIC_APP_NAME`, shown in the home footer); server variables go in a `server` block beside it and never reach the browser.

- `lib/head.ts` — the head of every page: its title, its canonical address and a shared link's preview (`public/preview.png`), both written under `BORGO_ORIGIN`, which borgo hands to every head as `origin` — the address set where the app runs, never the `Host` a request carried. `bunx borgo check --strict` passes on the app as it is made.
- `main.go` — imports `api` and calls `borgo.Serve()`.
- `index.html` — HTML shell. `style.scss` — global styles. `public/` — served as-is, which is where `logo.svg` comes from.

Not in this template, but one page away in the docs: two-way WebSocket topics (`subscribe` in the browser, `borgo.Push(topic, event, data)` in Go, with the payload type flowing from one to the other) and users — signed-cookie sessions, password hashing and the `borgo.Auth` login/logout/register helpers are built in. `--template full` has both wired up; the [auth guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/auth-and-sessions.md) and the [realtime guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/realtime.md) explain them.

Ports: the go binary answers `PORT` (default 3000), the only public one. Its api also listens on `API_PORT` (default 3501) and the bun render service on a free loopback port each boot (`BORGO_RENDER_PORT` pins one), both on loopback.

---

borgo is built by [Luigi Micca](https://luigimicca.com).

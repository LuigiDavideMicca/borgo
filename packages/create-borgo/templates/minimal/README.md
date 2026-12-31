# {{name}}

A [borgo](https://github.com/LuigiDavideMicca/borgo) app: file-based React pages server-rendered by Bun, API routes written in Go.

This is the `minimal` template — one page, one Go route, nothing else. Scaffold with `--template base` for a guided tour of the framework or `--template full` for auth + CRUD.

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

<!-- if intarsio -->
The pages are drawn by [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's engine: `"borgo": { "engine": "intarsio" }` in `package.json`. `"use client"` components need it.
<!-- if react -->
The pages are drawn by `react-dom/server`: `"borgo": { "engine": "react" }` in `package.json`. [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's own engine, is one word away there.
<!-- end -->

## Deploy

`docker compose up -d` builds the multi-stage `Dockerfile` (small `oven/bun:slim` runtime, static Go binary) and serves the app on port 3000. The compose file is deliberately bare, because this app is: no database, so no volume; no sessions, so no `SESSION_SECRET`. Both are commented into `docker-compose.yml` for the day you add one.

## Layout

What this template ships is the whole list:

<!-- if intarsio -->
- `pages/index.tsx` — the only page. The file name is the route, so this one is `/`; add `pages/about.tsx` and `/about` exists, add `pages/notes/[id].tsx` and `/notes/:id` does. Each page says `hydrate = false`, which makes it a server page: its components run on the server, may be `async`, and ask the Go API for what they draw with `useApi()`; the browser gets their HTML. A component that has to answer a click or keep a state goes in a file that begins with `"use client"`, and only that file is sent. A page may also export a `loader` (what is needed before the first byte), `head` (title and metas), `action` (form posts), and `prerender` (`true` lets `bun run export` ask the API once and bake the answer into `dist/site/`; a page that asks and has no `prerender` is skipped by the export). A file whose name starts with `_` is never routed: `_layout.tsx` wraps its directory, `_404.tsx` and `_500.tsx` are the error pages, and anything else with that prefix is simply not served.
<!-- if react -->
- `pages/index.tsx` — the only page. The file name is the route, so this one is `/`; add `pages/about.tsx` and `/about` exists, add `pages/notes/[id].tsx` and `/notes/:id` does. A page may export a `loader` (props fetched on the server before rendering), `head` (title and metas), `action` (form posts), `hydrate` (`false` or `"visible"`) to ship less JavaScript, and `prerender` (`true` lets `bun run export` run the loader once and bake the result into `dist/site/`; a page with a loader and no `prerender` is skipped by the export). A file whose name starts with `_` is never routed: `_layout.tsx` wraps its directory, `_404.tsx` and `_500.tsx` are the error pages, and anything else with that prefix is simply not served.
<!-- end -->
- `api/hello.go` — the only Go route, mounted by its `//borgo:route GET /api/hello` directive (you can also register one by hand in `init()` with `borgo.Handle`). It responds with `borgo.JSON`, and that call is what types the route: `borgogen` reads the Go type and writes `.borgo/api-types.d.ts`, so the `api` client in a loader knows the response shape without you declaring it twice.
- `main.go` — imports `api` and calls `borgo.Serve()`.
- `index.html` — the HTML shell every page renders into. `style.scss` — global styles. `public/` — served as-is, which is where `logo.svg` comes from.

Nothing else is wired up here on purpose. Sessions and auth, server-sent events, WebSocket topics and islands are all in the framework and none of them are in this template — `--template base` demonstrates SSE and islands, `--template full` adds auth and CRUD, and the [docs](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/README.md) cover each one on its own page.

Ports: the go binary answers `PORT` (default 3000), the only public one. Its api also listens on `API_PORT` (default 3501) and the bun render service on a free loopback port each boot (`BORGO_RENDER_PORT` pins one), both on loopback.

---

borgo is built by [Luigi Micca](https://luigimicca.com).

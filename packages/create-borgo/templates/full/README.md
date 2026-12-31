# {{name}}

A [borgo](https://github.com/LuigiDavideMicca/borgo) app: file-based React pages server-rendered by Bun, API routes written in Go.

This is the `full` template — a working app skeleton: notes CRUD through form actions, register/login/logout with signed-cookie sessions and CSRF (`/login`, `/account`), a protected page guard, SSE refresh across tabs, a typed WebSocket channel (`/live`), and a cached page the api invalidates when the data changes (`/news`). Users and notes live in SQLite (`app.db`, or `DB_PATH`), and the schema is kept current by the migrations in `db/migrations/`, applied at boot — see [the database](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/database.md).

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

`create-borgo` wrote `BORGO_ORIGIN=http://localhost:3000` into `.env`, beside the key below: the address people reach this app at, a scheme and a host. Every page's canonical link and a shared link's preview are written under it. Nothing to edit in the code for a deploy: the server sets its own, `BORGO_ORIGIN=https://your-domain`, in its environment, and `borgo start` says so when the one it was given is plain http or names this machine. Without it the pages still render, with no canonical link, which `bunx borgo check` reports.

This template signs session cookies, so it needs `SESSION_SECRET`: without one the api refuses to start in production and says so, `borgo dev` warns and then answers 500 to every login and register, and a key under 32 bytes is refused at startup. `create-borgo` generated a random one into `.env` when it scaffolded this app — nothing to fill in, and nothing to commit: `.env` is gitignored, and it is the one file worth copying to the server by hand, whichever way you deploy. Replacing the key invalidates every session it signed, so everyone logged in is logged out; regenerate it on purpose with `openssl rand -base64 48`.

If you are developing against a local borgo checkout, uncomment the `replace` directive in `go.mod` and point it at the checkout; drop it again once you depend on the published module.

> **`error: bun is not installed in %PATH%`?** Start the app with `bun run dev` — Bun resolves its own bin shims even when `bun` is not on `PATH`. The error appears when the shim is spawned by something else (`npm run dev`, or `node_modules/.bin/borgo` directly). To call the shim from anywhere, install Bun with the [official installer](https://bun.sh).

## Commands

- `bun run dev` — both servers with watch, fast refresh and css hot swap
- `bun run build` — production client assets in `public/assets/` and the Go API binary in `dist/`
- `bun run start` — run from the build output (supervises both processes)
- `bun run reload` — move the running server to a new build of its pages, without closing the site (a change in Go takes a restart)
<!-- if intarsio -->
<!-- if react -->
- `bun run export` — prerender the statically exportable pages into `dist/site/`
<!-- end -->
- `bun run doctor` — diagnose the environment (bun and go versions, the bun shim on `PATH`, node, docker, the two ports and who holds them, disk space, the generated types, your dependencies, write access) with a fix beside each failing check
- `bun run typecheck` — the types of the api's routes generated afresh from `api/`, then `tsc` over the app: a `.borgo/api-types.d.ts` older than the Go it describes never hides a type error

The `borgo` CLI also has `deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun>` (write the blessed deploy configs) and `pwa init` (manifest and service worker) — run them with `bunx borgo <cmd>`. The [deploy guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/deploy.md) covers reverse proxy samples, systemd and compose.

<!-- if intarsio -->
The pages are drawn by [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's engine: `"borgo": { "engine": "intarsio" }` in `package.json`. `"use client"` components need it.
<!-- if react -->
The pages are drawn by `react-dom/server`: `"borgo": { "engine": "react" }` in `package.json`. [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's own engine, is one word away there.
<!-- end -->

## Deploy

`docker compose up -d` builds the multi-stage `Dockerfile` (small `oven/bun:slim` runtime, static Go binary) and serves the app on port 3000.

The compose file reads `SESSION_SECRET` from the `.env` described under [Setup](#setup) and declares the variable *required*, so a missing key stops `docker compose up` with a message instead of producing an app whose every login answers 500. It asks for `BORGO_ORIGIN` the same way: on the server the `.env` beside it says `BORGO_ORIGIN=https://your-domain`, the address every canonical link is written under. Serving over https? Uncomment `SESSION_SECURE: "1"` so the session and CSRF cookies carry `Secure`.

`docker-compose.yml` keeps the database on a volume at `/data` (`DB_PATH=/data/app.db`), so it survives a new image.

## Layout

<!-- if intarsio -->
- `pages/` — React pages; the file name is the route. This template ships `index.tsx` → `/` (the notes list, with its form actions), `login.tsx` → `/login`, `register.tsx` → `/register`, `account.tsx` → `/account` (guarded by `middleware.ts`, below), `live.tsx` → `/live` and `news.tsx` → `/news` — a cached page: `revalidate = 300` with `tags = ["notes"]`, rendered once and shared until the clock runs out or `api/notes.go` writes a note and calls `borgo.RevalidateTag("notes")`, which drops the copy on the spot. Each page says `hydrate = false`, which makes it a server page: its components run on the server, may be `async`, and ask the Go API for what they draw with `useApi()`; the browser gets their HTML. A component that has to answer a click or keep a state goes in a file that begins with `"use client"`, and only that file is sent. A page may also export a `loader` (`login.tsx` decides in one, before the first byte, whether to redirect), `head` (title and metas), and `action` (form posts). A file whose name starts with `_` is never routed: `_layout.tsx` — which this template uses for the header; the name in it is `components/session.tsx`, a `live` component: left out of the kept copy of `/news` and drawn for each visitor — wraps its directory and everything below it, `_404.tsx` and `_500.tsx` are the error pages, and anything else with that prefix is simply not served.
<!-- if react -->
- `pages/` — React pages; the file name is the route. This template ships `index.tsx` → `/` (the notes list, with its form actions), `login.tsx` → `/login`, `register.tsx` → `/register`, `account.tsx` → `/account` (guarded by `middleware.ts`, below), `live.tsx` → `/live` and `news.tsx` → `/news` — a cached page: `revalidate = 300` with `tags = ["notes"]`, rendered once and shared until the clock runs out or `api/notes.go` writes a note and calls `borgo.RevalidateTag("notes")`, which drops the copy on the spot. A page may export a `loader` (props fetched on the server before rendering), `head` (title and metas), `action` (form posts), and `hydrate` (`false` or `"visible"`) to ship less JavaScript. A file whose name starts with `_` is never routed: `_layout.tsx` — which this template uses for the header and the session strip — wraps its directory and everything below it, `_404.tsx` and `_500.tsx` are the error pages, and anything else with that prefix is simply not served.
<!-- end -->
- `api/` — Go API routes; annotate a handler with `//borgo:route GET /api/path` (or register manually in `init()` with `borgo.Handle`). Respond with `borgo.JSON` and the route's TypeScript type is generated into `.borgo/api-types.d.ts`, so the `api` client in a loader is fully typed. `users.go` wires `borgo.Auth` to the users table for register / login / logout over signed-cookie sessions; `notes.go` is the CRUD behind the home page, open to every visitor on purpose so the list works logged out (`GET /api/me` in `users.go` is the route `borgo.Authed` guards, with a JSON 401); `events.go` exposes the `borgo.NewSSEHub()` that `notes.go` publishes into, which is how an open tab learns another one added a note. `notes.go` also calls `borgo.Push("live", "note-created", …)`, relaying the same fact onto the WebSocket topic `/live` subscribes to — and the type of that third argument is what makes the browser's callback typed.
- `api/realtime.go` — who may hold a websocket topic: `borgo.CanSubscribe` runs once per topic at the handshake, with the session borgo verified. The live page's topic is public here; without a `CanSubscribe`, `borgo start` refuses every subscription and says so at startup. `borgo.CanPublish` decides publishing separately when it should differ from holding.
- `api/middleware.go` — the Go middleware, in front of the paths its `Matcher` names: api routes and pages alike, before the page cache. This one forwards the signed-in username to the pages; a guard that refuses, a rate limit, a header on every response all belong here. borgogen finds it by name and wires it.
- `middleware.ts` — the page middleware: it guards `/account` with a redirect to `/login` before the loader, the props of a client navigation and the form action run, and reads what `api/middleware.go` forwarded as `locals`. A matcher here may not name `/api`. The [middleware guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/middleware-and-authorization.md) says which rule goes where.
- `ws-events.d.ts` — declares the payload of an event the *browser* publishes. Events Go pushes are generated from the `borgo.Push` calls; one going the other way has no Go source to read, so it is declared by hand here and typed just as strictly.
- `env.ts` — the app's typed environment. `SESSION_SECRET` mirrors the go half's rule (set but shorter than 32 characters refuses the boot); `BORGO_PUBLIC_APP_NAME` is a client variable, allowlisted into the bundle by its prefix and read by the layout's brand. Add your own variables here and every read is typed and validated before the server binds.

- `lib/head.ts` — the head of every page: its title, its canonical address and a shared link's preview (`public/preview.png`), both written under `BORGO_ORIGIN`, which borgo hands to every head as `origin` — the address set where the app runs, never the `Host` a request carried. `bunx borgo check --strict` passes on the app as it is made.
- `main.go` — imports `api`, answers `migrate status` and `migrate up` with `db.Command`, and calls `borgo.Serve()`.
- `index.html` — HTML shell. `style.scss` — global styles. `public/` — served as-is, which is where `logo.svg` comes from.

`env/env.gen.go` is written from `env.ts` by `borgo build` and `borgo dev`, so the Go side reads `DB_PATH` with the same rules and default as the render service — edit `env.ts`, never the generated file. A change to the schema is a new file in `db/migrations/` (`0002_what.sql`): it applies at the next boot, once, and an applied file is never edited — borgo's runner, [package `migrate`](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/migrate.md), refuses one that changed. `borgo migrate status` says where each file stands, and `borgo migrate up` applies them without serving. The [auth guide](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/auth-and-sessions.md) explains what the framework guarantees and what stays yours.

Ports: the go binary answers `PORT` (default 3000), the only public one. Its api also listens on `API_PORT` (default 3501) and the bun render service on a free loopback port each boot (`BORGO_RENDER_PORT` pins one), both on loopback.

---

borgo is built by [Luigi Micca](https://luigimicca.com).

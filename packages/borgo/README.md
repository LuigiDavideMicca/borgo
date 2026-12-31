# borgo

**The self-hosted React framework.** File-based React pages drawn on the server, with code sent only for the pieces that move; API routes written in Go (or, since 2.0, in TypeScript), with the TypeScript types for every route **generated from the Go source** — rename a Go field and `tsc` fails on the page that read it. Deploy is one static Go binary and one Bun server on any box you control: no Vercel, no platform bill, [by design](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/why.md).

```bash
bunx create-borgo@latest my-app
```

A page is a file; the route is its name; a component asks for its data where it draws it, typed against the Go handler it calls:

```tsx
// pages/tasks/[id].tsx  ->  /tasks/:id
import { useApi, type LoaderContext } from "borgo-framework";

export const hydrate = false; // a server page: the browser gets its HTML

export const loader = ({ params }: LoaderContext) => ({ id: params.id });

async function Task({ id }: { id: string }) {
  const api = useApi();
  const { task } = await api("GET /api/tasks/{id}", { params: { id } });
  return <h1>{task.title}</h1>;
}

export default ({ id }: { id: string }) => <Task id={id} />;
```

No code of that page is sent. A component that has to answer a click goes in a file that begins with `"use client"`, and the page draws it like the rest: its code, and React, are what the browser gets. The pages are drawn by [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's own engine, new in 2.0: `create-borgo` asks whether to use it, and an app that upgrades turns it on with `"borgo": { "engine": "intarsio" }` in `package.json`.

Every page picks how it ships: `revalidate`/`tags` for kept pages Go invalidates on demand, `prerender` for static export, `<Suspense>` for a part that comes later, and no `hydrate` export for [a page React takes over whole](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/pages-and-routing.md#the-page-that-hydrates-whole), with its data from a `loader`: the way of 1.x, which still works. The [repository README](https://github.com/LuigiDavideMicca/borgo#every-page-picks-how-it-ships) shows the whole menu; the [docs](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/README.md) go deep on each.

This package is the Bun/TypeScript core: SSR render service, file-based router, build pipeline, dev orchestrator and the `borgo` CLI. It ships its TypeScript source directly — Bun runs it natively, and what you read on npm is what runs. Requires Bun >= 1.5.0, Go >= 1.27.5 and React >= 19.3.1 (`bunx borgo doctor` checks all three, and most of your machine besides).

## CLI

- `borgo dev` — runs the Go front and the SSR render service behind it, with fast refresh and css hot swap
- `borgo build` — production client assets in `public/assets/` and the Go binary in `dist/`
- `borgo start` — runs both from the build output, on one host
- `borgo export` — prerenders the statically exportable pages into `dist/site/`
- `borgo deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun>` — writes the deploy guide's config for the project
- `borgo pwa init` — writes `pwa.ts`, the installed app, and a working service worker
- `borgo doctor` — diagnoses the environment, one actionable fix per failing check
- `borgo i18n check` — compares every language's `messages/<lang>.json` with the default language's, and exits 1 on a difference
- `borgo font add <family>` — downloads a font from Fontsource into the app, with its licence, and declares it in `fonts.ts`; `search`, `list` and `remove` beside it
- `borgo indexnow` — sends the addresses of the deployed sitemap that changed to IndexNow, under the key `sitemap.ts` declares; `--dry-run` sends nothing
- `borgo check` — starts the production build on this machine, crawls its sitemap and links for broken addresses, redirect chains and a missing canonical, hreflang or og tag, and with Playwright opens each page at phone widths for overflow and CSP refusals; exits 1 on a problem

`deploy init` and `pwa init` never overwrite a file that already exists; pass `--force` when you want them to.

Run the CLI through Bun (`bun run dev` in an app). If you hit `error: bun is not installed in %PATH%`, the bin shim was spawned without Bun on `PATH` (e.g. by `npm run`) — see the [troubleshooting section](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/faq-and-troubleshooting.md).

## Upgrading from 0.22

0.30 inverts the topology: the Go binary answers the public port and serves `/api` in its own process, and the Bun process is a render service behind it on loopback. App code mostly does not change; deployments can. [Upgrading to 0.30](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/migration-0.30.md) has every case. The ones most apps meet:

- **WebSocket topics need a rule.** Register `borgo.CanSubscribe` in `api/`, or `borgo start` refuses every subscription. `borgo.Push` is a call inside the Go process; `BORGO_PUSH_KEY` and `BORGO_PUSH_INSECURE` refuse the boot by name if still set.
- **One host, one container.** `--front-only` is gone (refused since 0.30, removed in 2.0), and `API_PORT` is a loopback-only listener: anything that dialed the API directly goes through the public port.
- **`BORGO_FRONT_READ_TIMEOUT` and `BORGO_API_TIMEOUT` are gone**, for `BORGO_READ_TIMEOUT` and `BORGO_RENDER_TIMEOUT`.
- **`env/env.gen.go`** is written from `env.ts` when it declares server variables: commit it.
- **A Dockerfile from a 0.2x template** does not copy `middleware.ts` into the runtime image: add it to the copy line, with `[ -e "$d" ]` in place of `[ -d "$d" ]`, before adding one.

## Upgrading from 0.21

Most of 0.22 arrives without touching existing code — cached pages (`revalidate`/`tags` + `borgo.RevalidateTag` from Go), the typed environment schema (`env.ts`), `@/` imports — but a few behaviours changed on purpose:

- **The floors move together: Bun >= 1.4 and Go >= 1.27.** One requirements change, both proven by CI rather than assumed. On an older machine `bunx borgo doctor` names the version and the one-line upgrade — and it now also catches a *second*, older Bun hiding in `~/.bun` that npm bin shims execute behind your `PATH`'s back.
- **Babel left the tree.** Dev-build fast refresh is instrumented by Bun's own native transform; the react-refresh runtime in the browser is unchanged. You should notice nothing except the install getting lighter — the [transform notes](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/dev-experience.md#the-transform-since-022) say what is pinned by tests.
- **A route now outranks an extension-less file.** An accidental `public/about` file no longer shadows `pages/about.tsx` for `/about`. Paths *with* an extension behave exactly as before.
- **`borgo start` defaults `NODE_ENV=production`** onto the launch environment when nothing set it, so production serves production React (measured +36% on SSR). Set `NODE_ENV` to a real value yourself and borgo leaves it alone; an *empty* `NODE_ENV` counts as unset, deliberately.
- **`borgo export` skips `revalidate` pages by name** — a page that asked for a server is not silently baked static.
- Scaffolded apps now declare TypeScript 7 in devDependencies; apps generated by older create-borgo keep 5.9 and keep working.

## Upgrading from 0.20

Every line below is a behaviour that changed on purpose between 0.20.1 and 0.21. The full list is in the [changelog](https://github.com/LuigiDavideMicca/borgo/blob/main/packages/borgo/CHANGELOG.md); these are the ones an existing app meets first.

- Generated request types are `<Name>$Request`, with every field `?` and `| null`. An object literal that sets every field still compiles; a variable declared with the old name does not.
- A build whose emitted bundle references a file beside its own source — `new URL("./x.png", import.meta.url)`, `import.meta.dir + "/x.png"`, `import x from "./x.png"` — **fails** instead of warning, naming the file. Put the file under `public/` and name it by absolute URL (`/x.png`).
- `registerCsrf`, `registerIslands` and `withCsrf` moved to `borgo-framework/internal`; `cookieValue` and the `borgo-framework/server` subpath are gone; `filePathToPattern`, `matchRoute` and `resolveHead` live on `borgo-framework/router` only.
- `METRICS` and `DEV` are `BORGO_METRICS` and `BORGO_DEV`. No alias.
- Every boolean switch (`BORGO_CSRF`, `BORGO_CSP`, `BORGO_SECURITY_HEADERS`, `BORGO_METRICS`, `SESSION_SECURE`, …) reads Go's `strconv.ParseBool` grammar and **refuses to boot** on anything else. `BORGO_CSRF=false` now means off in production; `BORGO_DEV=0` means off.
- `BORGO_MAX_BODY` counts the bytes that arrive, not the `Content-Length` header: a chunked body with no declared length is limited too, the answer is a `413` naming the variable, and `0` removes the limit (it used to refuse every POST).
- `borgo.Push` is generic and `PushT` is gone; `Push[any](topic, event, nil)` for an untyped nil. `DefaultHasher` is a function, not a variable. `ServeContext(ctx)` sits beside `Serve`.
- `SSEStream.Send` and `Ping` return `borgo.ErrStreamClosed` once the client has gone; `borgo.SSE` flushes a comment on open so the browser's `fetch()` resolves before the first event.
- The gzip layer reads every `Content-Encoding` value, so a handler that produced `["", "br"]` (an `Add("")` before `Add("br")`) is left alone instead of recompressed.
- A `SESSION_SECRET` under 32 bytes is refused at startup, not warned about. An unsigned cookie never authenticates.
- `subscribe(topic, handler, { onRefused })`: a WebSocket closed for its origin (code `4403`) is final — no redial — and the reason reaches `onRefused` once, or the console.
- A comma, an empty string or padding in a subscribe topic throws at the call site.
- `borgo deploy init caddy` writes `tls internal` (a local CA, no ACME order against a domain you may not own — delete the line to go live); `deploy init systemd` reads secrets from `EnvironmentFile=-/srv/<app>/.env` and carries hardening; `deploy init nginx` sets the forwarding headers a WebSocket `Origin` is judged against behind TLS.
- `borgo doctor` is new: versions, Docker, permissions, disk, the Bun shim.

## Exports

The root entry is the application-facing API: what you write by hand, and nothing else. Everything the generated code needs lives on a subpath whose name says it is not for you.

- `borgo-framework` — browser-safe: `useApi`, `api`, `redirect`, `Island`, `CsrfField`, `apiFetch`, `registerServiceWorker`, the websocket `subscribe` helper (typed against the borgogen-generated event map), `ApiError`, `csrfCookieValue`, plus the `LoaderContext`, `ActionContext`, `PrerenderContext`, `Head` and `PageModule` types
- `borgo-framework/client` — the calls behind the hooks with no React in them (`apiFetch`, `csrfToken`, `t`, `language`, `getTheme`, `setTheme`, `onTheme`, `subscribe`, `navigate`, `href`), for a custom element or an entry of `client/`
- `borgo-framework/internal` — the CSRF and island registries the generated client entries import. No stability promise
- `borgo-framework/router` — router internals shared by server and client
- `borgo-framework/runtime` — the hydration/navigation runtime and islands mounter, imported by the generated client entries
- `borgo-framework/refresh-runtime` — react-refresh re-export used by the generated dev entry

The client hydration entry is generated into the app (`.borgo/client.tsx`) so that React always resolves from the app's own `node_modules`.

---

Built by [Luigi Micca](https://luigimicca.com).

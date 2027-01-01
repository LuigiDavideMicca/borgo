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

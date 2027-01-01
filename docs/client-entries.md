# Client entries

What this covers: scripts of an app that are not React — a widget written in Vue, Solid or Svelte, or plain DOM code — bundled by borgo from `client/`, and loaded by the documents of the pages that ask for them, under the same hashing, caching and Content-Security-Policy as the rest of the build. New in 1.4.

Pages are React, and what is live in them is a [`"use client"` component](client-navigation.md#use-client-in-a-server-page) or an [island](client-navigation.md#islands). Since 2.0 an island may be written in Svelte, Vue or Solid and drawn by the server: [adapter islands](adapter-islands.md). Reach for an entry when a piece needs no drawing on the server, or no framework at all. A widget in another framework used to be bundled by a script of the app's own into `public/`, under a name that never changes, and loaded with a `<script>` in `index.html` on every page: outside the build's content hashes, so cached only as long as a file that can change; outside its nonce; and outside `borgo dev`. A client entry is the same widget handed to borgo.

## An entry

Each file directly inside `client/` is one entry, named after the file without its extension: `client/widgets.ts` is `widgets`. `.ts`, `.tsx`, `.js`, `.jsx` and `.mjs` are entries. A file whose name starts with `_` or `.`, a `.d.ts`, and everything in a folder below `client/` are not entries but modules the entries import — a `client/components/Counter.svelte`, a `client/_shared.ts`.

```ts no-check
// client/widgets.ts
for (const target of document.querySelectorAll<HTMLElement>("[data-counter]")) {
  let count = 0;
  const button = document.createElement("button");
  button.textContent = "0";
  button.addEventListener("click", () => (button.textContent = String(++count)));
  target.append(button);
}
```

A page asks for it by name, with a `scripts` export:

```tsx
// pages/index.tsx
export const hydrate = false;
export const scripts = ["widgets"];

export default function Home() {
  return (
    <main>
      <h1>Counters</h1>
      <div data-counter />
    </main>
  );
}
```

A layout may export `scripts` too, for every page under it. A document loads the entries its layouts ask for, outermost first, then its page's, each once. A page that names an entry `client/` does not hold refuses the boot, naming the page and the entries there are — a misspelt name is a widget that would never mount, with nothing said.

Names are letters, digits, `-` and `_`, starting with a letter or a digit; the build refuses any other, two files with one name (`widgets.ts` and `widgets.tsx`), and a name that starts with `client`, `islands-client`, `islands-react` (since 2.0) or `refresh`, the prefixes borgo finds its own scripts by.

## What the document gets

The head of every document of that page, `borgo export`'s included:

```html
<link rel="stylesheet" href="/assets/widgets-3k9f2a1c.css">
<link rel="modulepreload" href="/assets/shared-7c1d0e4b.js" nonce="…">
<script type="module" src="/assets/widgets-x8k2m4qp.js" data-borgo-entry="widgets" nonce="…"></script>
```

- The entry, as a module script, under a name that carries a hash of its content: served by the front as immutable for a year, pinned by the build like every other output, listed in [the precache](pwa.md) of a production build, and compressed beside it. Module scripts run after the document is parsed, so an entry finds the markup the page rendered.
- A `modulepreload` for each chunk it imports statically: two entries that import one module share one chunk, and the browser fetches it with the entry instead of discovering it after. A dynamic `import()` is left to load when it runs.
- A stylesheet for the CSS it imported, `import "./widgets.css"`.
- The nonce of the render on each script, as on the scripts of `index.html` — [the policy](security.md#content-security-policy) is the same one, unloosened. A page that asks for no entry gets none of this.

An image or a font an entry imports is named from `/assets/`, so the address resolves from every page.

With [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) set, the entries, their preloads and their stylesheets are written under that origin, as the pages' own scripts are, and a chunk an entry imports is fetched from the origin the entry came from. A page a CDN may keep is kept with its entries: they are scripts with a `src` on this origin or the asset origin, allowed by where they come from once [the copy trades its nonce for hashes](cdn.md#the-csp-of-a-page-a-cdn-keeps).

## How it is built

`client/` is a bundle of its own, made by `Bun.build` after the pages' bundle, by `borgo build`, by `borgo start` when it rebuilds, by `borgo export` and by every rebuild of `borgo dev`. Nothing of it reaches a page's bundle, and nothing of the pages' build reaches it: an entry that imports React bundles its own copy, and a JSX plugin for Solid never sees a page. A package the two must hold as one module - a store an island writes and a widget of `client/` reads - is named in [`shared`](#one-module-for-the-islands-and-the-entries-shared).

- Minified in production; in dev, not minified and with its source map inline, so the browser's tools show `client/widgets.ts`. A production build writes a map only with `borgo build --sourcemap` or `BORGO_SOURCEMAP=1`, into `dist/sourcemaps/` beside the pages', never under `public/`.
- The same `define`s as the pages: `process.env.NODE_ENV`, and the app's client values of [`env.ts`](environment.md) — an entry that imports `env.ts` gets the schema-less shim the pages get, so the server half never ships.
- An entry that does not compile fails the build, and the pages' new files are taken back: `public/assets` and `dist/sourcemaps` are left as the last build that worked left them.
- Nothing strips a loader or an action from this bundle, as the pages' bundle does. So an entry whose imports reach a page of `pages/`, `middleware.ts`, a file of `api/`, or a module of borgo that runs on the server (`borgo-framework/testing` among them) fails the build, which names the chain of imports that got there; share code through a module of its own, as `lib/format.ts`.
- A bundle that calls `eval` or `new Function` is named in one line of the build. It is not refused, since a policy of the app's own may allow it, but [the default policy](security.md#content-security-policy) does not, and the browser would refuse it there.

`borgo dev` rebuilds when a file of `client/` changes, whatever its extension, and when a `.jsx`, `.vue` or `.svelte` file or `client.config.ts` does, wherever it sits. A document that loaded an entry reloads on every rebuild, since nothing refreshes an entry in place; a page without entries is not touched by a change under `client/`.

## Plugins: client.config.ts

A framework whose components are not JavaScript needs its compiler, which borgo does not carry: the app installs it and hands it over as a [Bun bundler plugin](https://bun.com/docs/bundler/plugins), in `client.config.ts` at the app root.

```ts
// client.config.ts
import { defineClient, type ClientPlugin } from "borgo-framework";

// every .txt an entry imports, as its text
const text: ClientPlugin = {
  name: "text",
  setup(build) {
    build.onLoad({ filter: /\.txt$/ }, async ({ path }: { path: string }) => ({
      contents: `export default ${JSON.stringify(await Bun.file(path).text())};`,
      loader: "js",
    }));
  },
};

export const client = defineClient({
  plugins: [text],
  define: { __APP_FLAG__: JSON.stringify(true) },
});
```

- `plugins` run on `client/` and what its entries import, never on `pages/`; and on what the islands import only with [`islands: true`](#a-component-of-another-framework-in-an-island-islands).
- `define` replaces each identifier by the code its value spells, a JSON literal. Names starting with `__BORGO_` are borgo's, and refused here, and so is any value of the environment - `process.env.*`, `Bun.env.*`, `import.meta.env.*`: a define is frozen into a file anyone can download, so a variable the browser may read is declared as a client variable of [`env.ts`](environment.md) and imported from there.
- `shared` names the packages the entries and the pages' bundle load as one module: [below](#one-module-for-the-islands-and-the-entries-shared).
- `defineClient` refuses anything else where it is written.

The file is imported by the process that builds, at each build: the plugins are functions, and a function cannot be handed from another process. A dev edit to it restarts the render service, which builds again with a fresh copy. The [recipes](recipe-widgets.md) have the plugins for Vue single-file components, Solid and Svelte 5.

## One module for the islands and the entries: shared

New in 1.4.1. The pages' bundle - the [islands](client-navigation.md#islands) are in it - and the entries of `client/` are two bundles, and a package both import is bundled into each: two modules in the browser, each with its own state. For most packages that costs a few kilobytes. For a store it is a bug: the state an island's React hook wrote is not the state a Vue widget of `client/` reads, though both imported the same package by the same name.

```ts
// client.config.ts
import { defineClient } from "borgo-framework";

export const client = defineClient({
  // one module for islands/ and client/: the store every adapter reads and writes
  shared: ["@smart-state/core"],
});
```

A package named in `shared` is built once, before the two bundles, into a file of `/assets/` of its own, `shared-<hash>.js`; the pages' bundle and the entries' leave it out and import that file by its address. One address is one module: whichever of them the document loads first, the other gets the same instance, and so does a chunk either of them loads later. The file is named by its content, served as immutable, pinned, precached, compressed and written under [`BORGO_ASSET_ORIGIN`](cdn.md#the-files-of-the-build) like every other file of the build, a document that loads an entry preloads it, and nothing in [the policy](security.md#content-security-policy) changes: it is a module of the app's own origin, imported by a script that carries the nonce.

- **A name is a package as an import writes it**: `"@smart-state/core"`, `"nanostores"`, and a subpath on its own line, `"pkg/sub"`. Every import of that exact name is shared, from the app's own files and from the packages it installs - `@smart-state/react` in an island and `@smart-state/vue` in an entry both import `@smart-state/core`, and both get the one file.
- **Share the store, not the adapter.** A package that imports `react`, `react-dom` or `borgo-framework` is refused in `shared`, and so are those three themselves: the pages' bundle holds the one copy of React, registered with borgo's runtime, and a second one under a hook throws. The adapter stays in the bundle that has its framework; what it and the others read beneath it is what is shared.
- **Every part the bundles import is named.** With `"pkg"` shared, an import of `"pkg/sub"` that `shared` does not list fails the build, naming the file that imports it: bundled, `pkg/sub` would bring the modules of `pkg` it imports along, a second copy of the very thing that was shared.
- **ES modules.** The file re-exports what the package exports, so the package is one a browser bundle can import by name: a CommonJS package has no named exports to hand on.
- **Only with entries.** With nothing in `client/` there is nobody to share with, and nothing is built.

**A module of the app** is shared the same way, named by its file from the app root, with `./` and its extension:

```ts
// client.config.ts
import { defineClient } from "borgo-framework";

export const client = defineClient({
  shared: ["@smart-state/core", "./widgets/store.ts"],
});
```

- **It is found by the file an import leads to**, not by how the import is spelled: `../widgets/store`, `./store` and `@/widgets/store` are one module, in an island, a component and an entry alike.
- **It is built as an entry of `client/` is**: with the plugins of `client.config.ts`, with [`env.ts`](environment.md)'s shim, and refused if its imports reach a page, the api, `middleware.ts` or a module of borgo that runs on the server - or React, as a package is.
- **What it imports comes with it.** A file of the app the shared module imports is inside its file; when a page, an island or an entry imports that same file by itself, the browser has two copies of it, and the build says which in one line. For constants and pure functions that is a few bytes; a module that holds state is named in `shared` too.
- **Not a page, an island, an entry or a file of the root's conventions**: `./pages/…`, `./islands/…`, `./client/…`, `./api/…`, `env.ts` and the like are refused, since borgo bundles each its own way. Move what the two sides need into a module of its own.
- **On the server it is an ordinary module.** The render service imports the island's source as it always did, so an island that reads the store while it renders reads the server's copy, which no browser shares: state that must be the same after hydration is read in an effect, or handed down as props.

## A component of another framework in an island: islands

New in 1.4.1. An island is React, rendered on the server and hydrated. What it shows may still be a Svelte, Vue or Solid component - a demo, a chart - mounted on an element the island renders. That component is not JavaScript the pages' bundle can read, and a site compiled it ahead with a script of its own. `islands: true` hands the pages' bundle the plugins of `client.config.ts` instead:

```ts no-check
// client.config.ts
export const client = defineClient({ plugins: [svelte], islands: true });
```

```tsx no-check
// islands/Clock.tsx
import { useEffect, useRef } from "react";

export default function Clock() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stop: (() => void) | undefined;
    // compiled by the svelte plugin, into a chunk loaded when the island runs
    void import("../widgets/Clock.svelte").then(({ default: Component }) => {
      const mounted = mount(Component, { target: host.current! });
      stop = () => void unmount(mounted);
    });
    return () => stop?.();
  }, []);
  return <div ref={host} />;
}
```

- **Import it inside an effect, with `import()`.** The server renders an island from its source, where no plugin runs and nothing of another framework can render into React's tree: a static `import Clock from "./Clock.svelte"` at the top of an island is read by the server as a file it does not understand. Inside an effect the import happens in the browser alone, and the component is a chunk of its own, fetched when the island mounts.
- **The plugins see what the islands and the pages' components import** - `islands/`, `components/`, `widgets/`, packages - with the `filter` each one sets. They are never shown a file of `pages/`, of `api/`, `middleware.ts`, `env.ts` or what borgo generates: a page's loader and action are stripped by the pages' own transform, and a plugin that answered for a page first would ship them. A plugin's filter is still its own to write: one that matches every `.tsx` claims the islands' React files too.
- **Off unless set.** Without `islands: true` the pages' bundle is built as it always was, and the plugins run on `client/` alone.
- **One bundle, so one copy.** What an island loads this way is in the pages' bundle with the island: the packages it imports are the ones the island imports, with no `shared` needed. `shared` is for what the entries of `client/` hold as well.
- **No `eval`**, as for an entry: a component compiled at build runs under [the default policy](#content-security-policy); one that compiles a template in the browser does not.

## Beside React, and across navigations

On a server page an entry runs beside the client components, and is all the JavaScript there is where the page has none. What a server component drew is the entry's to change; what a client component drew is React's. On a page that hydrates whole, React owns everything; an element an entry fills must be one React leaves alone — an element whose content is `dangerouslySetInnerHTML`, which React neither hydrates nor renders into while the value stays the same:

```tsx
export const scripts = ["widgets"];

export default function Shop() {
  return (
    <main>
      <h1>Shop</h1>
      <div data-counter dangerouslySetInnerHTML={{ __html: "" }} />
    </main>
  );
}
```

An entry runs once per document, against the document the server rendered. So, unless it [says it stays](#an-entry-that-stays-onpage), [client navigation](client-navigation.md#client-side-navigation-and-code-splitting) steps aside wherever entries are involved: a link from a page that loaded one, or to a page that asks for one, is a full page load, and the entry runs against its own page; nothing is left running under a page it was not written for. Between pages that load none, navigation is client-side as before. The same page rendered again in place — `revalidate()`, a form action answering on its own address — keeps the document, and the entry's elements with it.

### An entry that stays: onPage

New in 2.0. An entry that exports `onPage` is called with each page it is on, and says by it that it outlives the page. With [navigation by data](client-navigation.md#going-between-server-pages-without-a-document), pages whose entries all have an `onPage` are gone between without a document; one entry without it, and the page is a document as before.

```ts no-check
// client/site.ts
import type { EntryPage } from "borgo-framework";

// once per document: what is every page's
document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest("[data-copy]");
  if (button) void navigator.clipboard.writeText(button.getAttribute("data-copy")!);
});

// for each page
export function onPage({ url, signal }: EntryPage) {
  const seen = new IntersectionObserver((found) => found.forEach((one) => one.target.classList.toggle("seen", one.isIntersecting)));
  for (const el of document.querySelectorAll("[data-reveal]")) seen.observe(el);
  signal.addEventListener("abort", () => seen.disconnect());
}
```

- **It is called when the page is whole**, its waiting parts included: with the page the document brought, in every app and without any switch, and then with each page that names the entry. `url` is the page's address.
- **`signal` is aborted when the page goes, and also before it is changed in place**, by `revalidate()` or a mutation; `onPage` is then called again. So what a page is given is given again: hand `signal` to `addEventListener` and `fetch`, end observers and timers on `abort`, and take away there an element the entry put in the page - or mark what is done already, as `:not([data-dressed])`.
- **The code outside it runs once per document**, and what it started stays on pages that do not name the entry: a listener on `document` there should look for its own elements, as above. A stylesheet the entry imports is there only with the pages that name it.
- **It is told of pages by data.** On a page React hydrates, an entry is still a document's: links from it and to it are page loads.
- **`onPage` that throws** is reported as an error of the page, and the other entries are called all the same.

## borgo without React: borgo-framework/client

What borgo does in the browser is not React's: the CSRF token, the typed addresses, the websocket topics, the theme. `borgo-framework/client` is those calls with no React in them, for the code of an entry — a custom element, a Vue or a Svelte component, plain DOM code:

```ts
// client/widgets.ts
import { apiFetch, csrfToken, getTheme, href, language, navigate, onTheme, setTheme, subscribe, t } from "borgo-framework/client";

const res = await apiFetch("/api/votes", { method: "POST", body: JSON.stringify({ up: true }) });
const channel = subscribe("votes", (event, data) => console.log(event, data));
const stop = onTheme(({ theme, resolved }) => console.log(theme, resolved));
```

| Name | What it is | The hook or component it stands beside |
|---|---|---|
| `apiFetch(input, init?)` | `fetch` with the CSRF header on a request that changes something, to this origin only. | the same `apiFetch` of `borgo-framework` |
| `csrfToken()` | The token itself, for a request written by hand: the `X-CSRF-Token` header, or the `__borgo_csrf` field of a form posted to a page. Issued when the page had none. | `<CsrfField />` |
| `t(key, values?)` | A message of the page's language. | `useT()` |
| `language()` | `{ lang, alternates }`. | `useLanguage()` |
| `getTheme()` | `{ theme, resolved, axes }`, or `null` in an app without `theme.ts`. | `useTheme()` |
| `setTheme(choice)` | Repaints the page and keeps the choice. | `useTheme().setTheme` |
| `onTheme(listener)` | Calls back when what the page is painted in changes; returns what stops it. | `useTheme()` |
| `subscribe(topic, onEvent, options?)` | A websocket topic, typed against the generated events. | the same `subscribe` |
| `resubscribe()` | New in 2.0. Every subscription forgets where it stood and dials again, judged with the session the browser holds now: for a page that changes who is signed in without a reload. | the same `resubscribe` |
| `navigate(to, options?)` | Goes to a page as a link would. | the same `navigate` |
| `href(route, params?, options?)` | The address of a page, checked against the pages there are. | the same `href` |

Five of the ten are the very functions the root entry exports, under the same names; the other five are the hooks' answers read from the document, which is where a hook's own value came from. The entry imports no React: a test bundles it with `react` and `react-dom` unresolvable, and all ten names together are about 15 kB minified, 6 kB gzipped, most of it the message formatter behind `t` — an entry that imports `apiFetch` alone carries a fraction of that.

What to know before using it:

- **Browser-only.** Each function reads the document; on the server it throws, or (`getTheme`, `setTheme`) does nothing. A component React renders uses the hooks, which work on both sides.
- **An entry holds its own copy.** `borgo-framework` is in the pages' bundle and, when an entry imports this, in `client/`'s too: [`shared`](#one-module-for-the-islands-and-the-entries-shared) refuses it. Nothing here depends on the two being one — each call reads the cookie, the attributes of `<html>` or the address — with what follows from it said below.
- **`navigate` from an entry is a page load**, as a link on that page is: [client navigation steps aside](#beside-react-and-across-navigations) on a page that loaded an entry - but for one [that stays](#an-entry-that-stays-onpage), whose `navigate` goes by data where a link would.
- **`onTheme` hears every change**, a `setTheme` of the pages' bundle included: it watches `<html>`, which both copies write. Under `sync: true`, a `setTheme` called from an entry repaints this tab and writes the cookie, and does not tell the other open tabs; one called from a page does.
- **`t` needs the page's messages**, which the server sends with a page React hydrates. On a `hydrate = false` page it throws, and `language()` answers with what `<html lang>` says and no alternates: render the text on the server there. `t.rich` returns React elements and stays with `useT()`.
- **Imported from a page or an island** it is the pages' own copy, the same module the hooks use: an island written for another framework ([`islands: true`](#a-component-of-another-framework-in-an-island-islands)) calls it freely, and `navigate` there is a client navigation.

A custom element built on it is [a recipe](recipe-web-component.md).

## Content Security Policy

The default policy allows a script of the app's own origin that carries the render's nonce, and no `eval`: an entry is such a script, and what it imports is fetched from `/assets/`. Code that compiles a string into a function at run time is refused by the browser.

Vue's template compiler is that code: a component with a `template` string is compiled in the browser, which needs `'unsafe-eval'`, and is therefore not supported. Write the component as a render function, or compile its single-file template at build with a plugin, and the browser compiles nothing; `vue` resolves to its runtime build, which has no compiler. Svelte and Solid compile at build by design. A style an entry inserts at run time — Svelte's scoped CSS with `css: "injected"` — is allowed by `style-src 'self' 'unsafe-inline'`, as React's `style` attributes are.

## Honest limits

- An entry is not hydrated with props: it reads what the page rendered, a `data-` attribute or a `<script type="application/json">` the page wrote, and mounts there.
- Between hydrated pages client navigation does not run entries: a page that asks for one is loaded whole, as above. Between server pages it does, for an entry [that stays](#an-entry-that-stays-onpage).
- One bundle for all of `client/`: a plugin's `filter` decides which files it compiles, so Solid's `.tsx` and a React `.tsx` in `client/` need filters that tell them apart (a folder each).
- Two bundles, the pages' and `client/`'s: a package or a module of the app both import is in each unless [`shared`](#one-module-for-the-islands-and-the-entries-shared) names it, and `shared` takes ES modules that do not import React.
- An island cannot import an entry of `client/`, nor an entry an island: what the two have in common is a module named in `shared`, or a component an island loads with [`islands: true`](#a-component-of-another-framework-in-an-island-islands).
- Only what `scripts` names is loaded: an entry no page asks for is built and never served in a document.

# Client entries

What this covers: scripts of an app that are not React — a widget written in Vue, Solid or Svelte, or plain DOM code — bundled by borgo from `client/`, and loaded by the documents of the pages that ask for them, under the same hashing, caching and Content-Security-Policy as the rest of the build. New in 1.4.

Pages are React, and so are [islands](client-navigation.md#islands). A widget in another framework used to be bundled by a script of the app's own into `public/`, under a name that never changes, and loaded with a `<script>` in `index.html` on every page: outside the build's content hashes, so cached only as long as a file that can change; outside its nonce; and outside `borgo dev`. A client entry is the same widget handed to borgo.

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

Names are letters, digits, `-` and `_`, starting with a letter or a digit; the build refuses any other, two files with one name (`widgets.ts` and `widgets.tsx`), and a name that starts with `client`, `islands-client` or `refresh`, the prefixes borgo finds its own scripts by.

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

`borgo dev` rebuilds when a file of `client/` changes, whatever its extension, and when a `.jsx`, `.vue` or `.svelte` file or `client.config.ts` does, wherever it sits. A document that loaded an entry reloads on every rebuild, since nothing refreshes an entry in place; a page React hydrates without entries is not touched by a change under `client/`.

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

The file is imported by the process that builds, at each build: the plugins are functions, and a function cannot be handed from another process. A dev edit to it restarts the render service, which builds again with a fresh copy. The [recipes](recipes.md#widgets-in-vue-solid-and-svelte) have the plugins for Vue single-file components, Solid and Svelte 5.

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

An entry on a `hydrate = false` page is all the JavaScript of that page, and runs alone. On a page React hydrates, both run; React owns the inside of `#root`, and an element an entry fills must be one React leaves alone — an element whose content is `dangerouslySetInnerHTML`, which React neither hydrates nor renders into while the value stays the same:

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

An entry runs once per document, against the document the server rendered. So [client navigation](client-navigation.md#client-side-navigation-and-code-splitting) steps aside wherever entries are involved: a link from a page that loaded one, or to a page that asks for one, is a full page load, and the entry runs against its own page; nothing is left running under a page it was not written for. Between pages that load none, navigation is client-side as before. The same page rendered again in place — `revalidate()`, a form action answering on its own address — keeps the document, and the entry's elements with it.

## Content Security Policy

The default policy allows a script of the app's own origin that carries the render's nonce, and no `eval`: an entry is such a script, and what it imports is fetched from `/assets/`. Code that compiles a string into a function at run time is refused by the browser.

Vue's template compiler is that code: a component with a `template` string is compiled in the browser, which needs `'unsafe-eval'`, and is therefore not supported. Write the component as a render function, or compile its single-file template at build with a plugin, and the browser compiles nothing; `vue` resolves to its runtime build, which has no compiler. Svelte and Solid compile at build by design. A style an entry inserts at run time — Svelte's scoped CSS with `css: "injected"` — is allowed by `style-src 'self' 'unsafe-inline'`, as React's `style` attributes are.

## Honest limits

- An entry is not hydrated with props: it reads what the page rendered, a `data-` attribute or a `<script type="application/json">` the page wrote, and mounts there.
- Client navigation does not run entries: a page that asks for one is loaded whole, as above.
- One bundle for all of `client/`: a plugin's `filter` decides which files it compiles, so Solid's `.tsx` and a React `.tsx` in `client/` need filters that tell them apart (a folder each).
- Two bundles, the pages' and `client/`'s: a package or a module of the app both import is in each unless [`shared`](#one-module-for-the-islands-and-the-entries-shared) names it, and `shared` takes ES modules that do not import React.
- An island cannot import an entry of `client/`, nor an entry an island: what the two have in common is a module named in `shared`, or a component an island loads with [`islands: true`](#a-component-of-another-framework-in-an-island-islands).
- Only what `scripts` names is loaded: an entry no page asks for is built and never served in a document.

# Design: islands of other frameworks

Status: built in 2.0, provisional. The guide is [Islands of another framework](../adapter-islands.md); this note records the choices, what was rejected, the cost and what is tested.

## The problem

An [island](../client-navigation.md#islands) is a React component. A Vue, Svelte or Solid one was a [client entry](../client-entries.md): no HTML from the server, no props, and a page that loads one is always loaded whole. This makes it an island: `islands/Chart.svelte` is `<Island name="Chart" props={...} />`, drawn by the server, hydrated in the browser, mounted and taken away by a client navigation.

## Choices

**One mechanism: `<Island>`.** The name, the props, the marker element and the place in the page are those of a React island. `client` gains two values, `"idle"` and `"only"`. The prop keeps its name: a second word for the same thing (`hydrate`, which is already a page's export) would make two islands of one page read differently. The two new values are typed for islands of an adapter alone: giving them to React's would put bytes in every app's islands entry.

**An adapter is a compiler and two short modules.** `client.config.ts` lists them, `adapters: [svelte()]`:

```ts no-check
type IslandAdapter = {
  name: string;
  extensions: readonly string[];         // the files of islands/ that are its islands, and what they import
  modules?: readonly string[];           // other files it compiles, never an island by themselves
  needs: readonly string[];              // packages the app must have, with the range it takes
  compile(source): { code, loader?, css?, state? };  // once for the browser, once for the server
  client: string;                        // module text: (el, Component, props, { id, hydrate }) => unmount
  server: string;                        // module text: (Component, props, { id }) => { html, head? }
  props?(source): string | null;         // the component's props, as TypeScript
  define?: Record<string, string>;
};
```

`client` and `server` are text, written into `.borgo/`, so that what they import is resolved from the app: the framework is the app's own version, and one copy of it. An adapter published by somebody else can make either `export { default } from "its/own/file"`.

**They live in `borgo-framework/adapters/svelte`, `/vue` and `/solid`.** Files a scaffold writes would be three compilers' glue in every app, never fixed by an upgrade. The compilers are not dependencies and not optional peers either: npm refuses an install over the range of an optional peer that happens to be there, and an app with an older svelte in `client/` would stop installing. The build checks the version, and says what to add.

**The server half is compiled by the build** into one file, `.borgo/adapter-islands.server.js`, that holds the framework's server runtime. Production imports it at boot and needs neither the compiler nor the framework installed. It is bundled by the browser's rules - the same guard, the same shim for `env.ts` - so what an island may import does not depend on which half is asked.

**The browser half is a bundle of its own**, beside that of `client/`: a small loader, React-free, and a file per island asked for when the island is due. The pages' bundle is not touched by a compiler of another framework, and holds the loader's name. A `hydrate = false` page whose islands are all of adapters downloads no React.

**CSS** is taken out at build time, one hashed stylesheet per island with those of the components it imports. An island in the first part of a page has it in `<head>`; one that arrives in a later part brings it in front of its HTML, where the browser holds back the script that shows that part until the sheet is loaded. A navigation loads it before it mounts. No inline style, so nothing of the policy is loosened.

**Props cross as data.** What JSON does not carry as it is - a function, a symbol, a `Date`, a `Map`, an element, `NaN` - is refused (`BORGO_E4161`), where a React island on a page without a bundle loses it silently. Both halves are given what was read back from the JSON.

**A marker is borgo's by a key.** On a page that does not hydrate, the loader looks for markers. Each carries a random key of that render, and the loader's own `<script>`, the last of the document, says which. HTML of the app's that copies a marker does not know it.

**The page is React's.** On a page that hydrates, the marker is an element React owns and whose inside it leaves alone (`dangerouslySetInnerHTML`): an effect mounts, a cleanup unmounts, new props are handed over without mounting again.

## Security

| guarantee | who gives it |
| --- | --- |
| text in the island's HTML is escaped | the framework's renderer. borgo writes what it returns as it is: `{@html}`, `v-html` and `innerHTML` are as dangerous as anywhere |
| props in the marker are escaped | borgo's renderers, as an attribute |
| no server code in the browser's files | the guard of `client/`: a page, `middleware.ts`, `api/`, a server module of borgo stop the build. `env.ts` is its shim in both halves |
| no secret by way of props | nobody: a prop is in the document, as a React island's is |
| no state of one request in another | the author. A module is shared by all visitors on the server: the build says which `let`, `ref()`, `writable()`, `createSignal()` stand at the top of one (`BORGO_E4163`). A warning, since it cannot be proven either way |
| a failing island costs itself | borgo: a server half that throws is logged and leaves an empty marker the browser mounts; a client half that throws leaves the server's HTML |
| markup of the app cannot start an island | the key above |

## Rejected

- **`import Chart from "./Chart.svelte"` in a page.** It reads well, and needs a compiler or a loader in the process that serves pages.
- **The islands in the pages' bundle.** One store for a React and a Vue island would come free, and so would every compiler's plugin next to pages whose loaders are being stripped. `shared` of `client.config.ts` is that store, by name.
- **One stylesheet for all of them, or CSS in the app's own.** Every page would pay for every island.
- **`<link precedence>`.** React's own way to the same end; borgo's renderer does not take it, and pages with an island would go back to react-dom/server.
- **Children across the boundary.** An island owns its element. What is inside comes as props.
- **HMR and module federation.** A save loads the page.

## Cost

An app with no adapter: its bundles hold the code they held and weigh the same to the byte (the minifier gives some names in another order, since it counts the letters of borgo's source, types included), the boot looks for one file, a render does nothing more. Measured figures are in [performance](../performance.md#islands-of-another-framework).

## What is tested

| | test |
| --- | --- |
| interface, names, version, two islands of one name; each adapter's render, escape, CSS and props' types; props that are not data; a failure costs one island; the key; renders at the same time; refused imports; an app without adapters | `packages/borgo/test/adapter-islands.test.ts` |
| react-dom/server, `BORGO_ENGINE=2`, dev; both kinds of page; streaming; navigation; CSS and policy; posed marker; export; reload | `e2e/adapter-islands.e2e.ts`, hydration also in Firefox and WebKit |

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
  rewrites?: { has: string; at?: RegExp; rewrite(code): string; may?: boolean }[];  // files of the framework changed for the server's half
  never?: RegExp[];                      // files that may not be in it: the compiler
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

**What is mounted is said once, at the end.** On a page that does not hydrate, the last thing in the body is a table - a `<script type="application/json">`, which nothing runs and no policy has a word on - of the islands the server drew: by id, the name, when it is taken over, the props. A marker carries its id and the key of that render, and the loader reads nothing else from it. The key alone was not enough: a page that is [kept](../pages-and-routing.md#cached-pages) has one key for everybody, so sanitised markup that keeps `data-*` could name any island with any props. Now it can name one the page has, with the props it has, and a second marker of an id mounts neither. The loader's own tag, the last of the document, says the key again, and a table with another is not the page's: html of the app's with an open `<script>` in it can swallow the real table and leave one of its own, and does not know the key. Two tables of that key are none, and so are two tags: borgo writes one of each. A page that comes [by data](navigation-format.md) has no document and no table: its rows are a line of the answer (decision 58 there). The document is read through `Document.prototype`, since an `<img name="querySelectorAll">` stands in front of the method; one named `createElement`, `querySelector` or `head` still stops them, since the frameworks and the bundler's own `import()` ask by name, and does no more than that. A page React hydrates has no table, and one found there is not read. The loader runs because the document asked for it, and compares no address: an origin of assets that redirects works.

**A framework is given no name or shape it reads as its own.** Props are data, and data may be a stranger's. Vue takes an undeclared key for an attribute of the root element (`.innerHTML`, `onclick`) and an object with `__v_isVNode` for a node; so a component gets its declared props, through the three-argument `h()`, and a value that holds a `__v_` key is refused. Solid's server took any object with a `t` for a node whose HTML is `t`; its own nodes are given a symbol, which JSON cannot carry, and an object without it throws. That is a rewrite of two files of solid-js as they are bundled, and the build stops when they are not written as expected: a version nobody looked at is not served. Refusing in borgo's props what Solid would take for a node was the alternative, and was wrong in both directions - `{ t: 1 }` is good data for a component that reads `row.t`, and what a component builds from its props would not have been seen. Svelte reads `$$slots`, `$$events` and `$$legacy` from the props and calls what it finds: data cannot be called, so nothing got through, and they are left out all the same. Its spread knows no `innerHTML`, drops `on*` and checks names on the server.

**No compiler is in the server's half.** `<component :is="row.kind">` takes a component, and `{ "template": "..." }` is one: Vue's server renderer compiled it while it rendered, so whoever wrote the row ran code in the process that draws the pages. The build has compiled every template by then. So `ssrCompile` throws and the `require` of the compiler goes, in each of the forms the renderer is published in; `vue` itself, which on a server is the build with a compiler, becomes the one without. Then the build reads the list of what it bundled: a file of a framework's compiler, or a file of the framework's own packages that calls `Function` or `eval`, stops it. The list and not the finished text, which a minifier has been through and which holds the app's libraries: one of those may have its reasons. The same rewrite checks the name of an element, which Vue writes as it comes and React, Svelte and Solid do not.

**A second copy of a framework is changed like the first.** A file is known by a text its code writes into a page - `<!--!$-->` for Solid, `<!--teleport start-->` for Vue - which survives a minifier and a rename. A file that has it and is not written as expected stops the build; so does a file of the server's half of `solid-js` or `@vue/server-renderer`, by the name in its `package.json`, that has it not.

**The page is React's.** On a page that hydrates, the marker is an element React owns and whose inside it leaves alone (`dangerouslySetInnerHTML`): an effect mounts, a cleanup unmounts, new props are handed over without mounting again.

## Security

| guarantee | who gives it |
| --- | --- |
| text in the island's HTML is escaped | the framework's renderer. borgo writes what it returns as it is: `{@html}`, `v-html` and `innerHTML` are as dangerous as anywhere |
| props are text in the document | borgo: `<` is written `\u003c` in the table |
| a key or a shape of the props is never the framework's own | the adapter, in both halves. Not what a component spreads or renders by itself |
| no server code in the browser's files | the guard of `client/`: a page, `middleware.ts`, `api/`, a server module of borgo stop the build, in a style and by way of a macro too. `env.ts` is its shim in both halves |
| no secret by way of props | nobody: a prop is in the document, as a React island's is |
| no state of one request in another | the author. A module is shared by all visitors on the server: the build says which `let`, `ref()`, `writable()`, `createSignal()` stand at the top of one (`BORGO_E4163`), and misses most other shapes, which [the guide](../adapter-islands.md#on-the-server) lists. A help and not a guard. Evaluating the file anew for each document would close it, at 1.7 ms a document with the three frameworks; a React island's module is shared in the same way, and is not evaluated anew |
| a failing island costs itself | borgo: a server half that throws is logged and leaves an empty marker the browser mounts; a client half that throws leaves the server's HTML |
| markup of the app cannot start an island of its choice | the table above. It can keep one it has the id and the key of from starting |

React's own islands on a page without a bundle have their rows in the same table, under the same key (`island-table.ts`, `island-server.ts`).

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
| interface, names, version, two islands of one name; each adapter's render, escape, CSS and props' types; props that are not data, and data shaped as something of a framework's, a component or the name of an element among them; no compiler, and second copies; a failure costs one island; the table; renders at the same time; refused imports; an app without adapters | `packages/borgo/test/adapter-islands.test.ts` |
| react-dom/server, `BORGO_ENGINE=2`, dev; both kinds of page; streaming; navigation; CSS and policy; posed markers, ids and tables; hostile props; files from an origin that redirects; export; reload | `e2e/adapter-islands.e2e.ts`, hydration, posed markup and hostile props also in Firefox and WebKit |

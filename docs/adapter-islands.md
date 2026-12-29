# Islands of another framework

What this covers: an [island](client-navigation.md#islands) written in Svelte, Vue or Solid - drawn by the server, hydrated in the browser, styled without a flash, mounted and taken away by a client navigation. New in 2.0, and provisional.

A widget that needs none of that - no HTML from the server, no props - can stay a [client entry](client-entries.md). A React island that shows somebody else's component inside itself is [`islands: true`](client-entries.md#a-component-of-another-framework-in-an-island-islands).

## Turning it on

The framework is the app's: install it, with its compiler where that is a package of its own, and name its adapter.

```sh
bun add -d svelte                                        # Svelte 5.7 or later
bun add -d vue                                           # Vue 3.5 or later
bun add -d solid-js babel-preset-solid @babel/core       # Solid 1.9 or later
```

```ts no-check
// client.config.ts
import { defineClient } from "borgo-framework";
import { svelte } from "borgo-framework/adapters/svelte";
import { vue } from "borgo-framework/adapters/vue";
import { solid } from "borgo-framework/adapters/solid";

export const client = defineClient({ adapters: [svelte(), vue(), solid()] });
```

A development dependency is enough: the build puts what the server needs in `.borgo/`, and `borgo start` needs neither a compiler nor the framework.

## An island

A file directly inside `islands/`, named by its ending: `Chart.svelte`, `Chart.vue`, `Chart.solid.tsx`. (`Chart.tsx` is React's, which is why a Solid file says so in its name.) Two files that would be the same island stop the build.

```svelte
<!-- islands/Votes.svelte -->
<script lang="ts">
  let { title, start = 0 }: { title: string; start?: number } = $props();
  let count = $state(start);
</script>

<button onclick={() => count++}>{title}: {count}</button>

<style>
  button { font-weight: 700; }
</style>
```

```tsx no-check
// pages/poll.tsx
import { Island } from "borgo-framework";

export const hydrate = false;

export default function Poll({ title }: { title: string }) {
  return <Island name="Votes" props={{ title, start: 3 }} client="visible" />;
}
```

`client` says when the browser takes it over:

| | |
| --- | --- |
| `"load"` | as soon as its file is there. The default |
| `"visible"` | when it scrolls into view: its file is not asked for before |
| `"idle"` | when the browser has nothing else to do, two seconds at most |
| `"only"` | the server draws nothing, the browser mounts it at once: for a component that cannot be rendered without a window |

It works where a React island does: on a page that hydrates and on one that does not, in a layout, in a part that streams in later, inside a React island, among the server children of a [client component](client-navigation.md#use-client-in-a-server-page). A [kept component](client-navigation.md#server-pages-borgo_engine2) that draws one is not kept, as with any `<Island>`.

**Props are typed** by the component: `$props()` with a type in Svelte, `defineProps<...>()` in Vue, the parameter of the function in Solid. The build writes them to `.borgo/`, through the `.borgo/page-routes.d.ts` your `tsconfig.json` already names. A component that says no type takes any props. In a Solid file, `/** @jsxImportSource solid-js */` at the top tells the editor and `tsc` whose JSX it is, and a `.css` it imports needs the `declare module "*.css"` any TypeScript project has.

**Props are data.** They are written into the document and read back by the browser: strings, finite numbers, booleans, `null`, lists and plain objects. A function, a `Date`, a `Map`, a React element or `NaN` is refused where it is drawn, by name ([BORGO_E4161](errors.md#borgo_e4161)). An `undefined` field is left out. Whoever opens the page can read them, as they can any island's.

**New props do not mount it again.** On a page React hydrates, a render with other props hands them to the component, which keeps its state.

## Styles

`<style>` of a `.svelte` or `.vue` file, scoped or not, `<style module>`, and a `.css` file the island imports become one stylesheet per island, with those of the components it imports. A page links only what it drew, in its `<head>`. An island that streams in later brings its own in front of it, and is not shown before it is there. Nothing is written inline and the [policy](security.md#content-security-policy) stays as it is.

The language is CSS: a `<style lang="scss">` stops the build. The app's stylesheet and Tailwind reach an island as they reach the rest of the page.

## On the server

- **The framework escapes text**, with its own renderer, and borgo writes what it returns as it is. `{@html}`, `v-html` and `innerHTML` are as dangerous there as anywhere.
- **A module is one for every visitor.** `export const cart = $state([])`, a `ref()` or a `createSignal()` at the top of a module, a `let` a function assigns: in a browser that is one visitor's, on the server it is everybody's, and what one page writes the next reads. The build names the ones it recognises ([BORGO_E4163](errors.md#borgo_e4163)); a `const cache = new Map()` it does not. Make state inside the component.
- **One that fails costs itself.** If the server cannot draw it, the log says why ([BORGO_E4162](errors.md#borgo_e4162)), `onServerError` is told, and the browser mounts it from nothing. If the browser cannot, the server's HTML stays.
- **No server code.** An island that imports a page, `middleware.ts`, `api/` or a server module of borgo stops the build, as an entry of `client/` does. `env.ts` holds the client variables alone, on both sides. A `process.env.X` written in an island is the server's own while it is drawn there, as in any component: what it prints is in the page.
- **borgo's React hooks and `t()` are not there.** Pass the language, the user or the theme as a prop. In the browser, [`borgo-framework/client`](client-entries.md#borgo-without-react-borgo-frameworkclient) has the calls with no React.

What the server half does not take: a resource of Solid (`createResource`) read while rendering, a Vue `<Teleport>` drawn at once, a Vue `async setup` without a `<Suspense>` of its own, Svelte's experimental `await`. Ask for the data in the page's loader and pass it. The `<title>` belongs to the page: `<svelte:head>` may add a `<meta>` or a `<link>`, in the first part of a page only.

## Stores between islands

Two islands of adapters that import one module share it, whatever their frameworks: they are one bundle. A React island or an entry of `client/` is in another, and [`shared`](client-entries.md#one-module-for-the-islands-and-the-entries-shared) makes a store one module for all.

`plugins` of `client.config.ts` are for `client/`, and are not shown these islands. `define` is.

## In development

A save of an island, or of what it imports, loads the page. There is no hot replacement for them.

## An adapter of your own

An adapter is an object: which files are its islands, how one is compiled for the browser and for the server, and two short modules, as text, that mount and render it. borgo writes the two into `.borgo/`, so that what they import is the app's.

```ts no-check
// adapters/view.ts: islands/Clock.view.ts, two functions and no framework
import { defineAdapter } from "borgo-framework/adapters";

export const view = () =>
  defineAdapter({
    name: "view",
    extensions: [".view.ts"],
    needs: {},
    compile: ({ code }) => ({ code, loader: "ts" }),
    client: `
      export default (el, view, props, { hydrate }) => {
        if (!hydrate) el.innerHTML = view.html(props);
        return view.start(el, props);
      };
    `,
    server: `
      export default (view, props) => ({ html: view.html(props) });
    `,
  });
```

```ts no-check
// islands/Clock.view.ts
export default {
  html: ({ zone }: { zone: string }) => `<time>${zone.replace(/[&<]/g, "")}</time>`,
  start(el: Element, { zone }: { zone: string }) {
    const show = () => (el.firstChild!.textContent = new Date().toLocaleTimeString("en", { timeZone: zone }));
    const timer = setInterval(show, 1000);
    return () => clearInterval(timer);
  },
};
```

- `compile({ path, code, target, dev, root, load, warn })` returns `{ code, loader?, css?, state? }`. `load("svelte/compiler")` imports a package as the app has it. `state` names what the module holds for everybody, where the compiled code no longer shows it.
- `client` hands back a function that unmounts, or `{ unmount, update? }`. Without `update`, new props mount it again. Its last argument has `id`, the island's own prefix for generated ids, the same on both sides; `hydrate`, whether there is HTML to take over; and `report(error)`, for what fails later.
- `server` returns `{ html, head? }`, or a promise of it. It must throw what it cannot draw, not print it.
- `props({ path, code, to })` returns the text of a `.d.ts` that exports `Props`.
- `modules` are other endings it compiles, `define` identifiers replaced in both halves.

The shape may still change in a minor ([what is stable](api-stability.md#what-the-promise-does-not-cover)). [The design note](design/adapter-islands.md) has the reasons and what was rejected.

## What it costs

An app without `adapters` is built and served as before: the same code, of the same size. With them, a page that draws none is unchanged too. A page that draws one downloads a loader of 2 kB, the framework's runtime and the component; on a `hydrate = false` page without a React island, no React. [Figures](performance.md#islands-of-another-framework).

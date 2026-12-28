# Widgets in Vue, Solid and Svelte

A page whose widgets are written in another framework than React: a Vue counter, a Solid one, a Svelte one, on one page, each bundled by borgo as a [client entry](client-entries.md) with the framework's own compiler. The frameworks and their compilers are the app's dependencies, never borgo's, and each recipe below is what `e2e/fixtures/client-entries` builds and its spec clicks in a browser.

**One entry per widget**, so a page loads only the ones it shows, and **a mount point the page renders**:

```tsx
// pages/widgets.tsx
export const hydrate = false;
export const scripts = ["vue", "solid", "svelte"];

export default function Widgets() {
  return (
    <main>
      <div id="vue-demo" />
      <div id="solid-demo" />
      <div id="svelte-demo" />
    </main>
  );
}
```

**The plugins** go in one `client.config.ts`; each section below adds one to `plugins`.

## Vue

`bun add -d vue`. `vue` resolves to its runtime build, which has no template compiler, and needs none for a render function:

```ts no-check
// client/vue.ts
import { createApp, defineComponent, h, ref } from "vue";

const Counter = defineComponent({
  setup() {
    const count = ref(0);
    return () => h("button", { onClick: () => count.value++ }, `vue ${count.value}`);
  },
});

const target = document.getElementById("vue-demo");
if (target) createApp(Counter).mount(target);
```

Single-file components are compiled at build by `vue/compiler-sfc`, which comes with `vue`: the template becomes the render function of `<script setup>`, so the browser compiles nothing. A component with a `template` string, compiled in the browser, needs `'unsafe-eval'`, which the [default policy](security.md#content-security-policy) refuses: it is not supported.

```ts no-check
// client.config.ts
import { defineClient, type ClientPlugin } from "borgo-framework";

// <script setup> components; their styles go in a .css file the entry imports
const vue: ClientPlugin = {
  name: "vue",
  setup(build) {
    build.onLoad({ filter: /\.vue$/ }, async ({ path }: { path: string }) => {
      const { parse, compileScript } = await import("vue/compiler-sfc");
      const { descriptor } = parse(await Bun.file(path).text(), { filename: path });
      const script = compileScript(descriptor, { id: String(Bun.hash(path)), inlineTemplate: true });
      return { contents: script.content, loader: script.lang === "ts" ? "ts" : "js" };
    });
  },
};

export const client = defineClient({
  plugins: [vue],
  // Vue's compile-time flags: no Options API, no devtools in production
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
});
```

`import Greeting from "./components/Greeting.vue"` then works in `client/vue.ts`.

## Solid

`bun add -d solid-js babel-preset-solid @babel/core @babel/preset-typescript`. Solid's JSX is not React's: babel-preset-solid turns it into DOM expressions, and the plugin's filter keeps it to Solid's own folder, so a React `.tsx` elsewhere is never handed to it. babel-preset-solid still installs `parse5` 7, which has a denial of service fixed only in 8.1.1 ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)): it parses your own source at build time, and `"overrides": { "parse5": "^8.1.1" }` in the app's `package.json` lifts it until the preset does. The plugin:

```ts no-check
import { transformAsync } from "@babel/core";
import type { ClientPlugin } from "borgo-framework";

const solid: ClientPlugin = {
  name: "solid",
  setup(build) {
    build.onLoad({ filter: /[\\/]client[\\/]solid[\\/][^\\/]+\.tsx$/ }, async ({ path }: { path: string }) => {
      const result = await transformAsync(await Bun.file(path).text(), {
        filename: path,
        presets: [["babel-preset-solid", { generate: "dom" }], ["@babel/preset-typescript", { isTSX: true, allExtensions: true }]],
      });
      return { contents: result!.code!, loader: "js" };
    });
  },
};
```

```tsx no-check
// client/solid/Counter.tsx
import { createSignal } from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>solid {count()}</button>;
}
```

```ts no-check
// client/solid.ts
import { render } from "solid-js/web";
import { Counter } from "./solid/Counter";

const target = document.getElementById("solid-demo");
if (target) render(Counter, target);
```

The filter is written with `[\\/]` for the separator: the bundler hands a plugin the path as the platform spells it, backslashes on Windows.

## Svelte 5

`bun add -d svelte`. Each `.svelte` file is compiled by Svelte's own compiler for the browser; with `css: "injected"` a component's scoped style is inserted when it mounts, which `style-src 'unsafe-inline'` allows:

```ts no-check
import type { ClientPlugin } from "borgo-framework";

const svelte: ClientPlugin = {
  name: "svelte",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, async ({ path }: { path: string }) => {
      const { compile } = await import("svelte/compiler");
      const { js } = compile(await Bun.file(path).text(), { filename: path, generate: "client", css: "injected" });
      return { contents: js.code, loader: "js" };
    });
  },
};
```

```ts no-check
// client/svelte.ts
import { mount } from "svelte";
import Counter from "./components/Counter.svelte";

const target = document.getElementById("svelte-demo");
if (target) mount(Counter, { target });
```

`svelte` resolves to its browser build, since entries are bundled for the browser. A `.svelte.ts` module of runes needs the compiler's `compileModule` in a plugin of its own.

## Plain DOM

No plugin and no dependency: a `client/widgets.ts` that finds its elements and fills them, as in [an entry](client-entries.md#an-entry).

**Check it.** View the source of the page: a `<script type="module" data-borgo-entry="…">` per entry in the head, each under `/assets/` with a hash in its name and the nonce of the `Content-Security-Policy` header, and no `/assets/client-*.js` on a `hydrate = false` page. Click each widget; the console stays empty. `borgo build` lists each entry as `client entry`, and a line naming `eval or new Function` means a bundle the default policy would refuse.

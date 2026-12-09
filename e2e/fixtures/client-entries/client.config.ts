// the plugins this fixture's client/ is bundled with: the recipes of
// docs/client-entries.md, verified by e2e/client-entries.e2e.ts
import { transformAsync } from "@babel/core";
import { defineClient, type ClientPlugin } from "borgo-framework";

// Svelte 5: each .svelte file compiled by svelte's own compiler, for the browser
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

// Solid: the .tsx of client/solid/ through babel-preset-solid, which turns
// its jsx into dom expressions - react's transform must not see them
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

// Vue single-file components with <script setup>: the template compiled at
// build into the setup's render function, so the browser compiles nothing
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
  plugins: [svelte, solid, vue],
  // Vue's compile-time flags: no Options API, no devtools in production
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
});

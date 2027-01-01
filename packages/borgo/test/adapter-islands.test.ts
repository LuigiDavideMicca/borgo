// Islands of Svelte, Vue and Solid (docs/design/adapter-islands.md): what the
// build makes of islands/ and what the server renders with it. The frameworks
// are those of e2e/fixtures/client-entries, a member of the workspace; what a
// browser does with the rest is e2e/adapter-islands.e2e.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";
import type { IslandAdapter } from "../src/adapters";
import { propsTypes, annotated } from "../src/adapters/props-types";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { markNodes, solid } from "../src/adapters/solid";
import { svelte } from "../src/adapters/svelte";
import { serverRenderer, vue, withoutCompiler } from "../src/adapters/vue";
import { buildAdapterIslands, checkAdapters, checkNeeds, forgetAdapters, listAdapterIslands, moduleState, writeIslandTypes } from "../src/adapter-build";
import { notData, readIslandTable, startAdapterIslands, type IslandWatch } from "../src/adapter-islands";
import { adapterServerElement, DocumentIslands, loadAdapters, readAdapterIndex } from "../src/adapter-server";
import { generateManifest } from "../src/build";
import { PageIslands } from "../src/island-server";
import { checkClientConfig } from "../src/client-config";
import { Island } from "../src/index";
import { registerCsrf, registerIslands, withIslandWatch } from "../src/internal";

const repo = join(import.meta.dir, "../../..");
const home = join(repo, "e2e/fixtures/client-entries/node_modules");
const adapters = [svelte(), vue(), solid()];
// a build of three frameworks on a busy machine, which moves the directory of the tests after it when it is given up on
setDefaultTimeout(60_000);
const cwd = process.cwd();
const dirs: string[] = [];

// an app under examples/tasks, whose borgo-* folders no gate reads, with the three frameworks installed
function app(files: Record<string, string>): string {
  const dir = mkdtempSync(join(repo, "examples/tasks/borgo-adapters-"));
  dirs.push(dir);
  symlinkSync(home, join(dir, "node_modules"), "junction");
  mkdirSync(join(dir, "public/assets"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

async function within<T>(dir: string, work: () => T | Promise<T>): Promise<T> {
  process.chdir(dir);
  try {
    return await work();
  } finally {
    process.chdir(cwd);
  }
}

const build = (dir: string, warn: (line: string) => void = () => {}, given: readonly IslandAdapter[] = adapters) =>
  within(dir, () =>
    buildAdapterIslands(listAdapterIslands(given), given, {
      genDir: ".borgo",
      dev: false,
      outDir: "public/assets",
      define: { "process.env.NODE_ENV": '"production"' },
      envSwap: null,
      sourceMaps: false,
      rename: async () => new Map(),
      warn,
    }),
  );

afterAll(() => {
  process.chdir(cwd);
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("the adapters of client.config.ts", () => {
  const given = (over: Partial<IslandAdapter>): IslandAdapter => ({ name: "mine", extensions: [".mine"], needs: {}, compile: () => ({ code: "" }), client: "", server: "", ...over });

  test("adapters is a key of client.config.ts, and a list", () => {
    expect(checkClientConfig({ adapters: [svelte()] }).adapters).toHaveLength(1);
    expect(() => checkClientConfig({ adapters: svelte() as never })).toThrow(/adapters is a list/);
  });

  test("each is checked before anything is built", () => {
    expect(() => checkAdapters([svelte as never])).toThrow(/adapters\[0\] is not an adapter - call it.*BORGO_E4160/);
    expect(() => checkAdapters([given({}), given({ extensions: [".other"] })])).toThrow(/second adapter named "mine"/);
    expect(() => checkAdapters([given({}), given({ name: "other" })])).toThrow(/mine and other both compile \.mine/);
    for (const taken of [".tsx", ".ts", ".css"]) expect(() => checkAdapters([given({ extensions: [taken] })])).toThrow(/the app's own/);
    expect(() => checkAdapters([given({ extensions: ["mine"] })])).toThrow(/file endings/);
    expect(() => checkAdapters([given({ client: undefined })])).toThrow(/lacks one of/);
  });

  test("a framework that is missing or older is said with what to install", async () => {
    const dir = app({});
    expect(() => checkNeeds(given({ needs: { "borgo-no-such-package": "1" } }), dir)).toThrow(/not installed - bun add -d borgo-no-such-package/);
    expect(() => checkNeeds(given({ needs: { svelte: "4" } }), dir)).toThrow(/need svelte 4 or later within 4, and it has 5\./);
    expect(() => checkNeeds(given({ needs: { svelte: "5.999" } }), dir)).toThrow(/5\.999/);
    for (const adapter of adapters) expect(() => checkNeeds(adapter, dir)).not.toThrow();
  });
});

describe("the files of islands/", () => {
  test("are islands by their ending; the others are React's or nobody's", async () => {
    const dir = app({ "islands/A.svelte": "", "islands/B.vue": "", "islands/C.solid.tsx": "", "islands/D.tsx": "", "islands/store.svelte.ts": "", "islands/x.css": "" });
    expect(await within(dir, () => listAdapterIslands(adapters).map((i) => `${i.name} ${i.adapter.name}`))).toEqual(["A svelte", "B vue", "C solid"]);
  });

  test("two of one name are refused, of two frameworks or of one and React", async () => {
    const two = app({ "islands/A.svelte": "", "islands/A.vue": "" });
    expect(within(two, () => listAdapterIslands(adapters))).rejects.toThrow(/islands\/A\.svelte and islands\/A\.vue are both the island "A"/);
    const react = app({ "islands/A.svelte": "", "islands/A.tsx": "" });
    expect(within(react, () => listAdapterIslands(adapters))).rejects.toThrow(/islands\/A\.tsx and islands\/A\.svelte are both/);
  });
});

test("a prop is what JSON gives back as it was", () => {
  class Money {}
  const cycle = { toJSON: () => 1 };
  for (const good of [{}, { a: 1, b: "x", c: null, d: undefined, e: [true, { f: 0 }] }, Object.assign(Object.create(null), { a: 1 })]) expect(notData(good)).toBeNull();
  expect(notData({ a: { b: () => 1 } })).toBe("props.a.b is a function");
  expect(notData({ a: [1, Symbol("x")] })).toBe("props.a[1] is a symbol");
  expect(notData({ a: 1n })).toBe("props.a is a bigint");
  expect(notData({ a: Number.NaN })).toBe("props.a is NaN");
  expect(notData({ a: new Date() })).toBe("props.a is a Date");
  expect(notData({ a: new Map() })).toBe("props.a is a Map");
  expect(notData({ a: new Money() })).toBe("props.a is a Money");
  expect(notData({ a: React.createElement("b") })).toBe("props.a is a React element");
  expect(notData({ a: [undefined] })).toBe("props.a[0] is undefined, in a list");
  expect(notData({ a: cycle })).toBe("props.a has a toJSON of its own");
});

describe("the state of a module", () => {
  test("is what a function of it writes, and what a framework makes to be written", async () => {
    expect(await moduleState('import { ref as r } from "vue"; const a = r(0); export const b = r(1); const c = [1];')).toEqual(["a", "b"]);
    expect(await moduleState("let n = 0; export const next = () => ++n;")).toEqual(["n"]);
    expect(await moduleState("let { a, b: [c] } = x; function f() { [c] = [1]; }")).toEqual(["c"]);
    expect(await moduleState('import { createSignal } from "solid-js"; const [n, set] = createSignal(0);')).toEqual(["n"]);
  });
  test("and not a constant, one the module fills as it loads, or one of a component", async () => {
    expect(await moduleState('import { ref } from "vue"; let n = 0; n = 2; const k = 1; export default { setup() { const a = ref(0); let m = 0; m++; } };')).toEqual([]);
  });
});

test("the props of a component are read off its script, with the types they name", () => {
  const text = propsTypes(['import { helper, type Row } from "../lib/rows";\nimport X from "./X.vue";\ninterface P { row: Row }\nconst secret = "s3cret";\nlet { row }: P = $props();'], annotated("$props"), "/app/islands/A.svelte", "/app/.borgo/island-props");
  expect(text).toContain('import type { helper, Row } from "../../lib/rows";');
  expect(text).toContain("interface P { row: Row }");
  expect(text).toContain("type Given = P;");
  expect(text).not.toContain("s3cret");
  expect(text).not.toContain("X.vue");
  expect(propsTypes(["let { a } = $props();"], annotated("$props"), "/a", "/b")).toBeNull();
});

describe("an app with one of each", () => {
  let dir = "";
  const warned: string[] = [];
  let loaded: NonNullable<Awaited<ReturnType<typeof loadAdapters>>>;
  const failures: Array<[string, unknown]> = [];
  let assets: string[] = [];

  beforeAll(async () => {
    dir = app({
      "islands/S.svelte": `<script lang="ts">\n  import Part from "../lib/Part.svelte";\n  import { total } from "../lib/total.svelte";\n  let { text }: { text: string } = $props();\n  total.n++;\n</script>\n<p class="s">{text}</p><Part />\n<style>.s { color: red; background: url("../lib/dot.png"); }</style>`,
      "lib/Part.svelte": "<i>part</i><style>i { color: blue; }</style>",
      "lib/total.svelte.ts": "export const total = $state({ n: 0 });",
      "lib/dot.png": "x".repeat(200_000),
      "islands/V.vue": `<script setup lang="ts">\nconst props = defineProps<{ text: string; wait?: number }>();\nif (props.text === "boom") throw new Error("vue boom");\n</script>\n<template><p class="v">{{ props.text }}</p></template>\n<style scoped>.v { color: green; }</style>`,
      "islands/O.vue": `<script>\nexport default { props: ["text"], data: () => ({ n: 1 }) };\n</script>\n<template><p :class="$style.o">{{ text }} {{ n }}</p></template>\n<style module>.o { color: green; }</style>`,
      "islands/D.solid.tsx": `/** @jsxImportSource solid-js */\nimport { For } from "solid-js";\nexport default (props: { text: string; rows?: string[] }) => <p title={props.text}>{props.text}<For each={props.rows}>{(r) => <b>{r}</b>}</For></p>;`,
      "islands/plain.svelte": "<p>nothing of its own</p>",
    });
    await build(dir, (line) => warned.push(line)).then((made) => within(dir, made.commit));
    assets = readdirSync(join(dir, "public/assets"));
    loaded = (await loadAdapters(join(dir, ".borgo")))!;
    registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore, Fragment: React.Fragment } as never);
    registerIslands(Object.fromEntries(Object.keys(loaded.renders).map((name) => [name, () => null])), adapterServerElement(React, loaded, { base: "/assets/", failed: (name, error) => failures.push([name, error]) }));
  });
  afterAll(() => registerIslands({}, React.createElement));

  const draw = async (element: React.ReactNode, watch: IslandWatch = () => {}) => {
    const stream = await renderToReadableStream(withIslandWatch(element, watch));
    await stream.allReady;
    return new Response(stream).text();
  };
  const h = (name: string, props: Record<string, unknown>, client?: string) => React.createElement(Island as React.FC<any>, { name, props, client });

  test("the framework escapes what it is given, in text and in an attribute", async () => {
    const text = `"><script>x</script>&`;
    for (const name of ["S", "V", "O", "D"]) {
      const html = await draw(h(name, { text }));
      let scripts = 0;
      let shown = "";
      await new HTMLRewriter().on("script", { element: () => void scripts++ }).on("p", { text: (chunk) => void (shown += chunk.text) }).transform(new Response(html)).text();
      expect(scripts, name).toBe(0);
      expect(shown, name).toMatch(/&lt;script(>|&gt;)x/);
    }
    expect(failures).toEqual([]);
  });

  test("each has the stylesheet of what it imports, and none where there is no style", () => {
    const css = (name: string) => loaded.index.islands[name]!.css.map((file) => readFileSync(join(dir, "public/assets", file), "utf8")).join("");
    expect(css("S")).toMatch(/color:red/);
    expect(css("S")).toMatch(/color:(blue|#00f)/);
    expect(css("V")).toMatch(/\.v\[data-v-\w+\]/);
    expect(css("V")).not.toContain("red");
    expect(loaded.index.islands.plain!.css).toEqual([]);
    // what a style names beside its component is a file of the build
    const dot = /url\("?(\/assets\/(dot-[a-z0-9]+\.png))/.exec(css("S"))!;
    expect(assets).toContain(dot[2]);
  });

  test("the names the index gives are files of the build", () => {
    const named = [loaded.index.js, ...loaded.index.preload, ...Object.values(loaded.index.islands).flatMap((one) => [...one.js, ...one.css])];
    for (const name of named) expect(assets).toContain(name);
  });

  test("nothing of the browser's files is of the server's compile, and the other way round", () => {
    const browser = assets.filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(dir, "public/assets", name), "utf8")).join("\n");
    expect(browser).not.toContain("ssrRenderAttrs");
    expect(readFileSync(join(dir, ".borgo/adapter-islands.server.js"), "utf8")).not.toMatch(/from\s*"(svelte|vue|solid-js)/);
  });

  // (React's useId is the place in the tree: a skeleton and the content it stands for have one)
  test("the island of a skeleton and the one of its content are two, whichever is drawn last, thrown away or not", async () => {
    const pair = (text: string, beside: React.ReactNode) => React.createElement(React.Fragment, null, h("S", { text }), beside);
    const Boom = (): never => {
      throw new Error("denied");
    };
    // the island is drawn at once and what stands beside it waits; or all of it waits, and what is beside it may throw
    for (const [first, boom] of [[false, false], [false, true], [true, false], [true, true]] as const) {
      const ready = Bun.sleep(20);
      const beside = boom ? React.createElement(Boom) : React.createElement("i", null, "ok");
      const Slow = () => (React.use(ready), beside);
      const Whole = () => (React.use(ready), pair("part", beside));
      const told = new PageIslands(() => "k3y");
      const watch: IslandWatch = () => {};
      watch.react = told;
      watch.adapter = new DocumentIslands(loaded.index, "/assets/", told);
      const page = React.createElement("main", null, React.createElement(React.Suspense, { fallback: pair("skeleton", React.createElement("b")) }, first ? pair("part", React.createElement(Slow)) : React.createElement(Whole)));
      const stream = await renderToReadableStream(withIslandWatch(page, watch), { onError() {} });
      let html = "";
      for await (const chunk of stream as never as AsyncIterable<Uint8Array>) told.see(chunk), (html += new TextDecoder().decode(chunk));
      const rows = JSON.parse(/">(.*)<\/script>$/.exec(told.tail((text) => text).table)![1]!) as Record<string, [string, string, { text: string }]>;
      // each marker sent has the props what is drawn in it was drawn with
      const sent = [...html.matchAll(/data-borgo-iid="(\w+)"[^>]*>.*?(skeleton|part)/g)].map((m) => [m[1]!, m[2]!]);
      expect([first, boom, Object.entries(rows).map(([id, row]) => [id, row[2].text]).sort()]).toEqual([first, boom, sent.sort()]);
      if (!first) expect(JSON.stringify(rows).includes("part")).toBe(!boom);
      expect(JSON.stringify(rows)).toContain("skeleton");
    }
  });

  test("one that throws is told and left empty, and the page goes on", async () => {
    failures.length = 0;
    const html = await draw(React.createElement("main", null, h("V", { text: "boom" }), h("V", { text: "after" })));
    expect(failures.map(([name, error]) => [name, String(error)])).toEqual([["V", "Error: vue boom"]]);
    expect(html).toContain("after");
    expect(html).toMatch(/^<main><div data-borgo-island="V" data-borgo-iid="\w+"><\/div>/);
  });

  test("only: the server half is not asked", async () => {
    failures.length = 0;
    expect(await draw(h("V", { text: "boom" }, "only"))).toMatch(/^<div data-borgo-island="V" data-borgo-iid="\w+"><\/div>$/);
    expect(failures).toEqual([]);
  });

  test("a prop that is not data is refused, naming it", async () => {
    const said = spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(draw(h("S", { text: () => 1 }))).rejects.toThrow(/<Island name="S">: props\.text is a function.*BORGO_E4161/);
    } finally {
      said.mockRestore();
    }
  });

  test("what the island is given is a copy: it changes nothing the page holds", async () => {
    const rows = ["a"];
    const html = await draw(h("D", { text: "t", rows }));
    expect(html).toContain("<b");
    expect(rows).toEqual(["a"]);
  });

  test("renders at the same time do not see each other", async () => {
    const pages = await Promise.all(Array.from({ length: 40 }, (_, i) => draw(React.createElement("main", null, h("V", { text: `visitor-${i}-v` }), h("S", { text: `visitor-${i}-s` }), h("D", { text: `visitor-${i}-d` })))));
    pages.forEach((html, i) => expect(new Set(html.match(/visitor-\d+/g))).toEqual(new Set([`visitor-${i}`])));
  });

  test("a store at the top of a module is said, with its file", () => {
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("lib/total.svelte.ts: total stands at the top of the module");
    expect(warned[0]).toContain("BORGO_E4163");
  });

  test("the document: a key where nothing hydrates, the sheets in <head>, and the loader last", async () => {
    const watched = (key: string | null) => {
      const told = key ? new PageIslands(() => key) : null;
      const drawn = new DocumentIslands(loaded.index, "https://cdn.test/assets/", told);
      let count = 0;
      const watch: IslandWatch = () => void count++;
      watch.adapter = drawn;
      const tail = (html: string, nonce = "") => {
        told?.see(new TextEncoder().encode(html));
        const { table, tag } = told?.tail((text) => text) ?? { table: "", tag: "" };
        return table + drawn.tail(nonce, tag);
      };
      return { drawn, watch, tail, count: () => count };
    };
    const page = watched("k3y");
    const html = await draw(h("V", { text: "x" }), page.watch);
    expect(html).toContain('data-borgo-key="k3y"');
    // counted as one of theirs: React's own entry is not asked for
    expect(page.count()).toBe(page.drawn.count);
    const head = page.drawn.headHtml(' nonce="n"', (text) => text);
    expect(head).toContain(`<link rel="stylesheet" href="https://cdn.test/assets/${loaded.index.islands.V!.css[0]}">`);
    // the marker holds an id, and what is mounted there is said at the end of the document alone
    const id = /data-borgo-iid="(\w+)"/.exec(html)![1]!;
    expect(html).not.toContain("data-borgo-props");
    expect(html).not.toContain("data-borgo-client");
    const second = await draw(h("S", { text: "</script><script>" }, "idle"), page.watch);
    const tail = page.tail(html + second, ' nonce="n"');
    expect(tail).toEndWith(`</script><script type="module" src="https://cdn.test/assets/${loaded.index.js}" data-borgo-loader="k3y" nonce="n"></script>`);
    const table = /^<script type="application\/json" data-borgo-islands="k3y">([^<]*)<\/script>/.exec(tail)![1]!;
    const rows = Object.values(JSON.parse(table) as Record<string, unknown>);
    expect(Object.keys(JSON.parse(table) as object)).toContain(id);
    expect(rows).toContainEqual(["S", "idle", { text: "</script><script>" }]);
    // drawn once <head> has left: its own sheet, in front of it - unless <head> had it already
    expect(await draw(h("V", { text: "x" }), page.watch)).not.toContain("<link");
    expect(await draw(h("S", { text: "x" }), page.watch)).toMatch(/><link rel="stylesheet" href="\/assets\/island-S-[a-z0-9]+\.css"\/?><div data-borgo-at>/);

    const hydrated = watched(null);
    expect(await draw(h("V", { text: "x" }), hydrated.watch)).not.toContain("data-borgo-key");
    expect(hydrated.tail("")).toBe("");

    const none = watched("k");
    await draw(React.createElement("p"), none.watch);
    expect(none.drawn.headHtml("", (text) => text) + none.tail("")).toBe("");
  });

  test("an index that is not a build's is refused", () => {
    const other = app({ ".borgo/adapter-islands.json": JSON.stringify({ ...loaded.index, js: '"><script>.js' }) });
    expect(() => readAdapterIndex(join(other, ".borgo"))).toThrow(/run borgo build/);
  });

  test("the types of their props", async () => {
    const lines = await within(dir, () => writeIslandTypes(listAdapterIslands(adapters), ".borgo", (path, text) => writeFileSync(path, text)));
    expect(lines).toContain('    "S": import("./island-props/S").Props;');
    expect(lines).toContain('    "D": PropsOfIsland<typeof import("../islands/D.solid").default>;');
    expect(lines).toContain('    "O": Record<string, unknown>;');
    expect(readFileSync(join(dir, ".borgo/island-props/V.d.ts"), "utf8")).toContain("type Given = { text: string; wait?: number };");
  });
});

test("the adapter of docs/adapter-islands.md, as it is written there", async () => {
  const page = readFileSync(join(repo, "docs/adapter-islands.md"), "utf8").replaceAll("\r\n", "\n");
  const block = (first: string) => new RegExp(`\`\`\`ts no-check\n// ${first}[^\n]*\n([\\s\\S]*?)\`\`\`\n`).exec(page)![1]!;
  const dir = app({ "adapters/view.ts": block("adapters/view\\.ts"), "islands/Clock.view.ts": block("islands/Clock\\.view\\.ts") });
  const { view } = (await import(join(dir, "adapters/view.ts"))) as { view: () => IslandAdapter };
  const made = await build(dir, undefined, [...checkAdapters([view()])]);
  await within(dir, made.commit);
  const { renders, index } = (await loadAdapters(join(dir, ".borgo")))!;
  expect(await renders.Clock!({ zone: "Europe/<Rome" }, { id: "a", warn: () => {} })).toEqual({ html: "<time>Europe/Rome</time>" });
  expect(index.islands.Clock!.js[0]).toMatch(/^Clock-/);
});

test("tsc holds <Island> to the props of the component it names, and leaves React's as they were", async () => {
  const dir = app({
    "islands/S.svelte": `<script lang="ts">\n  let { text, n = 0 }: { text: string; n?: number } = $props();\n</script>\n<p>{text}{n}</p>`,
    "islands/V.vue": '<script setup lang="ts">\ndefineProps<{ text: string }>();\n</script>\n<template><p>{{ text }}</p></template>',
    "islands/D.solid.tsx": "/** @jsxImportSource solid-js */\nexport default (props: { text: string }) => <p>{props.text}</p>;",
    "islands/R.tsx": "export default () => null;",
    "pages/index.tsx": "export default () => null;",
    "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { solid } from "borgo-framework/adapters/solid";\nimport { svelte } from "borgo-framework/adapters/svelte";\nimport { vue } from "borgo-framework/adapters/vue";\nexport const client = defineClient({ adapters: [svelte(), vue(), solid()] });\n',
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, jsx: "react-jsx", target: "esnext", lib: ["esnext", "dom", "dom.iterable"], module: "esnext", moduleResolution: "bundler", allowImportingTsExtensions: true, skipLibCheck: true }, files: [".borgo/page-routes.d.ts", "probe.tsx"] }),
    "probe.tsx": [
      'import { Island } from "borgo-framework";',
      'const name: string = "x";',
      'export const fine = [<Island name="S" props={{ text: "a", n: 1 }} client="idle" />, <Island name="V" props={{ text: "a" }} client="only" />, <Island name="D" props={{ text: "a" }} />, <Island name="R" props={{ any: 1 }} />, <Island name={name} />];',
      'export const a = <Island name="S" props={{ text: 1 }} />;',
      'export const b = <Island name="V" />;',
      'export const c = <Island name="D" props={{ txt: "a" }} />;',
      'export const d = <Island name="R" client="only" />;',
    ].join("\n"),
  });
  await within(dir, () => generateManifest(false));
  const run = Bun.spawnSync([process.execPath, join(repo, "node_modules/typescript/bin/tsc"), "-p", dir], { cwd: dir, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const said = run.stdout.toString() + run.stderr.toString();
  expect([...said.matchAll(/probe\.tsx\((\d+),/g)].map((m) => Number(m[1])), said).toEqual([4, 5, 6, 7]);
  expect(said.split("\n").filter((line) => /error TS/.test(line)), said).toHaveLength(4);
}, 60_000);

// What a framework reads as its own, sent as data: a JSON body, a column of a
// table, a query. Each half is asked, the server's by the page's renderer
describe("props a stranger shaped", () => {
  const X = '<img src="x"><u>x</u>';
  let dir = "";
  let loaded: NonNullable<Awaited<ReturnType<typeof loadAdapters>>>;
  const said: string[] = [];
  const draw = async (name: string, props: unknown) => (await loaded.renders[name]!(JSON.parse(JSON.stringify(props)), { id: "a", warn: (line) => said.push(line) })).html;

  beforeAll(async () => {
    const vueFile = (script: string, template = "<p>{{ text }}</p>") => `${script}\n<template>${template}</template>`;
    dir = app({
      "lib/base.ts": 'export const base = { props: { fromBase: String }, mixins: [{ props: ["in-mixin"] }] };',
      "islands/Solid.solid.tsx": `/** @jsxImportSource solid-js */\nimport { For, Show } from "solid-js";\nconst Card = (p: any) => <section>{p.children}</section>;\nexport default (p: any) => <div><p title={p.text}>{p.text}</p><Card>{p.text}</Card><Card><b>own</b></Card><For each={p.rows}>{(r) => <i>{r}</i>}</For><Show when={p.on}><em>on</em></Show><p {...p.rest} /></div>;`,
      "islands/Asks.solid.tsx": `/** @jsxImportSource solid-js */\nimport { createResource, Suspense } from "solid-js";\nexport default () => { const [r] = createResource(async () => "late"); return <Suspense fallback="...">{r()}</Suspense>; };`,
      "islands/Typed.vue": vueFile('<script setup lang="ts">\ndefineProps<{ text: string; longName?: string }>();\n</script>', '<p :title="longName">{{ text }}<slot>nothing</slot></p>'),
      "islands/List.vue": vueFile('<script>\nexport default { props: ["text", "long-name"], emits: ["pick"] };\n</script>', '<p :title="longName">{{ text }}</p>'),
      "islands/Table.vue": vueFile('<script>\nexport default { props: { text: { type: String, default: "none" }, onPick: null } };\n</script>', "<p>{{ text }} {{ onPick }}</p>"),
      "islands/Mixed.vue": vueFile('<script>\nimport { base } from "../lib/base";\nexport default { extends: base, mixins: [{ props: ["mixed"] }] };\n</script>', "<p>{{ fromBase }} {{ inMixin }} {{ mixed }}</p>"),
      "islands/Model.vue": vueFile('<script setup lang="ts">\nconst model = defineModel<string>();\nconst title = defineModel<string>("title");\n</script>', "<p>{{ model }} {{ title }}</p>"),
      "islands/Fn.vue": '<script>\nimport { h } from "vue";\nconst fn = (props) => h("p", null, props.text);\nfn.props = ["text"];\nexport default fn;\n</script>',
      "islands/Bare.vue": '<script>\nimport { h } from "vue";\nexport default (props) => h("p", null, String(props.text));\n</script>',
      "islands/Drawn.vue": '<script>\nimport { h } from "vue";\nexport default { props: ["text"], render() { return h("p", null, [this.text]); } };\n</script>',
      "islands/Is.vue": `<script setup>\nimport { defineAsyncComponent, h, resolveDynamicComponent } from "vue";\nconst p = defineProps(["how", "v"]);\nconst Late = defineAsyncComponent(async () => p.v);\nconst Drawn = () => h(p.v);\nconst Found = () => h(resolveDynamicComponent(p.v));\nconst Over = { extends: p.v, props: ["z"] };\nconst Tag = "p";\n</script>\n<template><component v-if="how === 'is'" :is="v" /><component v-else-if="how === 'bind'" v-bind="v" :is="v.is" /><Late v-else-if="how === 'async'" /><Drawn v-else-if="how === 'h'" /><Found v-else-if="how === 'found'" /><Over v-else-if="how === 'extends'" /><p v-else-if="how === 'plain'" :is="v">own</p><p v-else-if="how === 'spread'" v-bind="v">own</p><component v-else-if="how === 'spread2'" :is="Tag" v-bind="v">own</component><p v-else :[v]="'y'">own</p></template>`,
      "islands/Named.solid.tsx": `/** @jsxImportSource solid-js */\nimport { Dynamic } from "solid-js/web";\nexport default (p: any) => <div>{p.tag ? <Dynamic component={p.tag}>own</Dynamic> : <><p {...p.v}>own</p><Dynamic component="i" {...p.v} /></>}</div>;`,
      "islands/Tag.svelte": `<script lang="ts">\n  let { tag }: any = $props();\n</script>\n<svelte:element this={tag}>own</svelte:element>`,
      "islands/Reserved.vue": '<script>\nimport { h } from "vue";\nexport default { props: ["text", "key", "ref", "ref_for", "onVnodeMounted", "$slots"], render() { return h("p", null, Object.keys(this.$props).filter((name) => this.$props[name] !== undefined).join()); } };\n</script>',
      "islands/Teleports.vue": '<template><p>here</p><Teleport to="body"><b>there</b></Teleport></template>',
      "islands/Svelte.svelte": `<script lang="ts">\n  let { text, rows = [], children = undefined, ...rest }: any = $props();\n  rows.push?.("mine");\n</script>\n<p title={text}>{text}</p>{#each rows as r}<i>{r}</i>{/each}<div {...rest}></div>`,
      "islands/Slots.svelte": "<p><slot>nothing</slot><slot name=\"side\">none</slot></p>",
    });
    const made = await within(dir, () =>
      buildAdapterIslands(listAdapterIslands(adapters), adapters, { genDir: ".borgo", dev: true, outDir: "public/assets", define: { "process.env.NODE_ENV": '"development"' }, envSwap: null, sourceMaps: false, rename: async () => new Map(), warn: () => {} }),
    );
    await within(dir, made.commit);
    loaded = (await loadAdapters(join(dir, ".borgo")))!;
  });

  test("solid: an object is no node of Solid's, wherever it stands", async () => {
    for (const props of [{ text: { t: X } }, { text: [{ t: X }] }, { text: "a", rows: [{ t: X }] }, { text: "a", rows: [[{ t: X }]] }, { text: "a", rest: { children: { t: X } } }, { text: { nodeType: 1 } }]) {
      expect(() => draw("Solid", props), JSON.stringify(props)).toThrow(/an object is not something Solid can show/);
    }
    // its own are what they were
    const html = await draw("Solid", { text: "a<b", rows: ["r"], on: true, rest: { id: "x" } });
    expect(html).toMatch(/<p[^>]*title="a<b"[^>]*>a&lt;b<\/p>/);
    expect(html).toMatch(/<b[^>]*>own<\/b>/);
    expect(html).toMatch(/<i[^>]*>r<\/i>.*<em[^>]*>on<\/em>/);
  });

  test("solid: a file that is not the one known is refused", () => {
    const web = readFileSync(join(home, "solid-js/web/dist/server.js"), "utf8");
    expect(markNodes(web)).toContain("borgo.solid.node");
    for (const other of [web.replace("return node.t;", "return node.t ;"), `${web}\nexport const more = { t: "x" };`, `${web}\nexport const read = (node) => node.t;`]) expect(() => markNodes(other)).toThrow(/does not know/);
    // a version that writes the names a spread and a <Dynamic> give it as they come
    expect(() => markNodes(web.replace("  checkTag(tag);", ""))).toThrow(/does not check the names/);
  });

  test("a rewrite that meets no file stops the build", async () => {
    const one = app({ "islands/A.svelte": "<p>a</p>" });
    await expect(build(one, undefined, [{ ...svelte(), rewrites: [{ has: "no-such-text", rewrite: (code) => code }] }])).rejects.toThrow(/the svelte adapter rewrites .*no-such-text.* met no such file/);
    await expect(build(one, undefined, [{ ...svelte(), rewrites: [{ has: "REGEX_VALID_TAG_NAME.test(tag)", rewrite: () => { throw new Error("not known"); } }] }])).rejects.toThrow(/internal\/server\/index\.js: not known/);
  });

  test("vue: a component is given the props it declares, in every way it can declare them", async () => {
    expect(await draw("Typed", { text: "a", "long-name": "b" })).toContain('<p title="b">a');
    expect(await draw("List", { text: "a", longName: "b" })).toContain('<p title="b">a</p>');
    expect(await draw("List", { text: "a", "long-name": "b" })).toContain('<p title="b">a</p>');
    expect(await draw("Table", { onPick: "word" })).toContain("<p>none word</p>");
    expect(await draw("Mixed", { fromBase: "1", inMixin: "2", mixed: "3" })).toContain("<p>1 2 3</p>");
    expect(await draw("Model", { modelValue: "1", title: "2" })).toContain("<p>1 2</p>");
    expect(await draw("Fn", { text: "a" })).toContain("<p>a</p>");
  });

  test("vue: and nothing else - no attribute, no listener, no slot, no node", async () => {
    const more = { ".innerHTML": X, innerHTML: X, "^x": "1", onclick: "x()", onVnodeMounted: "x()", onPick: "x()", class: "c", id: "i", style: "s", key: "k", ref: "r", $slots: 1 };
    for (const name of ["Typed", "List", "Mixed", "Model", "Fn"]) {
      said.length = 0;
      const html = await draw(name, { text: "a", ...more });
      expect(html, name).toMatch(/^(<!--\[-->)?<p>/);
      expect(html, name).not.toMatch(/img|<u>|onclick|class=|style=|id=/);
      expect(said.join(), name).toContain(".innerHTML, innerHTML, ^x, onclick");
    }
    said.length = 0;
    expect(await draw("Bare", { text: "a" })).toBe("<p>undefined</p>");
    expect(said).toEqual(["text is not a prop the component declares, and is not given: a class, an id or a listener does not fall through to its root element"]);
    const node = { __v_isVNode: true, type: "script", props: { src: "/up/a.js" }, children: null, shapeFlag: 1 };
    expect(await draw("Typed", node)).toContain("nothing");
    await expect(draw("Drawn", { text: node })).rejects.toThrow(/a prop holds __v_isVNode/);
    await expect(draw("Typed", { text: { a: [node] } })).rejects.toThrow(/a prop holds __v_isVNode/);
  });

  test("vue: a name that is Vue's own is not given, declared or not", async () => {
    said.length = 0;
    expect(await draw("Reserved", { text: "a", key: "k", ref: "r", ref_for: true, onVnodeMounted: "x()", $slots: { default: 1 }, "": 1 })).toBe("<p>text</p>");
    expect(said.join()).toContain("key, ref, ref_for, onVnodeMounted, $slots,  are not props");
  });

  const code = "<u>{{ ({}).constructor.constructor('return 6 * 7')() }}</u>";
  test("vue: a component that comes as data has no template that runs", async () => {
    const row = { template: code };
    for (const v of [row, { name: "b", ...row }, { ...row, components: { x: row } }, { ...row, extends: row }, { ...row, mixins: [row] }, { ...row, compilerOptions: { delimiters: ["[[", "]]"] } }]) {
      for (const how of ["is", "async", "h", "found"]) await expect(draw("Is", { how, v }), `${how} ${JSON.stringify(v)}`).rejects.toThrow(/a template is compiled by the build/);
      await expect(draw("Is", { how: "bind", v: { is: v } })).rejects.toThrow(/a template is compiled by the build/);
    }
    // where it is not the component's own it is not looked at
    for (const v of [{ extends: row }, { mixins: [row] }, { components: { x: row } }, { components: { x: row }, name: "x" }]) {
      for (const how of ["is", "async", "h", "found", "extends"]) expect(await draw("Is", { how, v }).catch((e) => String(e)), `${how} ${JSON.stringify(v)}`).not.toMatch(/42|<u>/);
    }
    expect(await draw("Is", { how: "extends", v: row }).catch((e) => String(e))).not.toMatch(/42|<u>/);
    expect(await draw("Is", { how: "plain", v: row })).toBe("<p>own</p>");
    expect(await draw("Is", { how: "is", v: "h2" })).toContain("<h2></h2>");
  });

  test("the name of an element that comes as data does not end its tag", async () => {
    for (const tag of ["h2><script src=/up/a.js></script><h2", "h2 onclick=x()", "h2/onclick=x()", 'h2"', "h2\nid=x", "", "!--", "/p"]) {
      for (const how of ["is", "h", "found"]) expect(await draw("Is", { how, v: tag }).catch((e) => String(e)), `vue ${how} ${tag}`).toMatch(/^Error: not the name of an element|^<!--(?:\[-->)?(?:<!--)?/);
      expect(await draw("Is", { how: "is", v: tag }).catch(() => ""), tag).not.toMatch(/<script|onclick|id=x|<\/p>/);
      expect(await (async () => draw("Named", { tag }))().catch(() => ""), `solid ${tag}`).not.toMatch(/<script|onclick|id=x/);
      expect(await (async () => draw("Tag", { tag }))().catch(() => ""), `svelte ${tag}`).not.toMatch(/<script|onclick|id=x/);
    }
    for (const tag of ["my-card", "x-caf\u00e9", "svg:rect", "a.b"]) expect(await draw("Is", { how: "is", v: tag })).toContain(`<${tag}></${tag}>`);
  });

  test("nor does the name of an attribute", async () => {
    for (const bad of ["a b", "a><script>", 'a"', "a'", "a/onclick", "a=b", "a\nb", "a\rb", "a\tb", "a\fb"]) {
      const v = { [bad]: "BAD", ok: "1" };
      for (const how of ["spread", "spread2"]) expect(await draw("Is", { how, v }), `${how} ${bad}`).toMatch(/<p ok="1">own<\/p>/);
      expect(await draw("Is", { how: "name", v: bad }), bad).toMatch(/<p>own<\/p>/);
      const html = await draw("Named", { v });
      expect(html, `solid ${bad}`).not.toContain("BAD");
      expect(html, `solid ${bad}`).toContain('ok="1"');
    }
  });

  test("vue: a file that is not the one known is refused, and each of its four is known", () => {
    const at = join(dirname(realpathSync(join(home, "vue"))), "@vue/server-renderer/dist");
    for (const file of ["server-renderer.cjs.js", "server-renderer.cjs.prod.js", "server-renderer.esm-bundler.js", "server-renderer.esm-browser.js"]) {
      const source = readFileSync(join(at, file), "utf8");
      const made = serverRenderer(source);
      expect(made, file).not.toMatch(/compiler-ssr|\bFunction\(/);
      expect(made, file).toContain("not the name of an element");
      for (const other of [source.replace("function ssrCompile(template, instance)", "function ssrCompile(template)"), source.replace("let openTag = `<${tag}`;", "let openTag = '<' + tag;")]) expect(() => serverRenderer(other), file).toThrow(/does not know/);
    }
    for (const file of ["vue.cjs.js", "vue.cjs.prod.js"]) {
      const source = readFileSync(join(home, "vue/dist", file), "utf8");
      expect(withoutCompiler(source), file).not.toMatch(/compiler-dom|new Function|registerRuntimeCompiler\(/);
      expect(() => withoutCompiler(source.replace("compileToFunction(template, options)", "compileToFunction(t)")), file).toThrow(/does not know/);
    }
  });

  test("no compiler is in the server's file, of development or of production", async () => {
    const files = { "islands/V.vue": "<template><p>v</p></template>", "islands/D.solid.tsx": "/** @jsxImportSource solid-js */\nexport default () => <p>d</p>;", "islands/S.svelte": "<p>s</p>" };
    const one = app(files);
    await within(one, (await build(one)).commit);
    for (const at of [one, dir]) {
      // (without the map a build of dev ends with: the sources are in it)
      const text = readFileSync(join(at, ".borgo/adapter-islands.server.js"), "utf8").replace(/\/\/# sourceMappingURL=.*/g, "");
      expect([...text.matchAll(/.{0,60}(?:(?<![\w$.])Function\(|base(?:Parse|Compile)\(|registerRuntimeCompiler\((?!_compile)).{0,40}/g)].map(([said]) => said)).toEqual([]);
      expect(text).toContain("a template is compiled by the build");
    }
  });

  test("a second copy of a framework, whatever it is called and wherever it stands", async () => {
    const own = (name: string, file: string) => readFileSync(join(name === "vue-server" ? join(dirname(realpathSync(join(home, "vue"))), "@vue/server-renderer") : join(home, name), file), "utf8");
    const two = (name: string, main: string, code: string) => ({ "lib/node_modules/two/package.json": JSON.stringify({ name, version: "0.0.1", main }), [`lib/node_modules/two/${main}`]: code, "lib/use.js": 'import * as two from "two";\nexport const use = () => Object.keys(two).length;' });
    const island = { "islands/V.vue": '<script setup>\nimport { use } from "../lib/use.js";\nconst n = use();\n</script>\n<template><p>{{ n }}</p></template>' };
    const made = async (files: Record<string, string>) => {
      const at = app({ ...island, ...files });
      // what the copies import, from where the installed ones have it
      const vueAt = dirname(realpathSync(join(home, "vue")));
      const solidAt = dirname(realpathSync(join(home, "solid-js")));
      const needed = { "@vue/runtime-dom": vueAt, "@vue/shared": vueAt, "@vue/compiler-ssr": join(realpathSync(join(vueAt, "@vue/server-renderer")), "../.."), seroval: solidAt, "seroval-plugins": solidAt };
      mkdirSync(join(at, "lib/node_modules/@vue"));
      for (const [name, from] of Object.entries(needed)) symlinkSync(realpathSync(join(from, name)), join(at, "lib/node_modules", name), "junction");
      await within(at, (await build(at)).commit);
      return readFileSync(join(at, ".borgo/adapter-islands.server.js"), "utf8");
    };
    const renderer = own("vue-server", "dist/server-renderer.cjs.prod.js");
    for (const name of ["@vue/server-renderer", "renamed"]) expect((await made(two(name, "dist/server-renderer.cjs.prod.js", renderer))).split("not the name of an element").length, name).toBe(3);
    // Solid's, in an app whose own islands are Vue's alone
    expect(await made(two("renamed", "server.js", own("solid-js", "web/dist/server.js")))).toContain("borgo.solid.node");
    const refused = [
      ["another version of vue's", two("renamed", "a.js", renderer.replace("let openTag", "let open")), /two\/a\.js: this version of vue/],
      ["one without the text it is known by", two("@vue/server-renderer", "dist/x.js", "export const renderToString = (template) => template;"), /two\/dist\/x\.js: the vue adapter rewrites this file/],
      ["solid's, the same", two("solid-js", "web/dist/server.js", "export const ssr = 1;"), /the solid adapter rewrites this file/],
      ["a compiler", two("@vue/compiler-dom", "index.js", "export const compile = 1;"), /two\/index\.js: a compiler of vue's/],
      ["svelte's", two("svelte", "src/compiler/index.js", "export const compile = 1;"), /a compiler of svelte's/],
      ["code out of text", two("@vue/runtime-core", "index.js", "export const run = (text) => new Function(text)();"), /it makes code out of text/],
    ] as const;
    for (const [what, files, why] of refused) await expect(made(files), what).rejects.toThrow(why);
    // a library's own is the app's to judge, and a method or a comment is no call
    for (const [name, code] of [["templates", "export const run = (text) => new Function(text)();"], ["@vue/shared", "// Function(x)\nexport const isFunction = (x) => typeof x === 'function' && !x.Function('a');"]] as const) expect(await made(two(name, "index.js", code))).toContain("Object.keys");
  }, 60_000);

  test("svelte: its own $$ names are not given, and a spread is attributes alone", async () => {
    said.length = 0;
    const html = await draw("Slots", { $$slots: { default: true, side: {} }, $$events: { click: "x()" }, $$legacy: true, children: { t: X } });
    expect(html).toContain("nothing");
    expect(html).toContain("none");
    expect(said).toEqual(["$$slots, $$events, $$legacy: a name that begins with $$ is Svelte's own, and is not given"]);
    const spread = await draw("Svelte", { text: { t: X }, innerHTML: X, onclick: "x()", 'a"><u>': "1", $$slots: 1 });
    expect(spread).not.toMatch(/<img|<u>|onclick/);
    expect(spread).toContain('title="[object Object]"');
  });

  test("a resource of Solid's and a teleport of Vue's are refused by name", async () => {
    expect(() => draw("Asks", {})).toThrow(/asks for a resource/);
    await expect(draw("Teleports", {})).rejects.toThrow(/draws a <Teleport>/);
  });

  test("an island that changes its props changes its own copy", async () => {
    registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore, Fragment: React.Fragment } as never);
    registerIslands({ Svelte: () => null }, adapterServerElement(React, loaded, { base: "/assets/", failed: (_, error) => { throw error; } }));
    const rows = ["a"];
    const stream = await renderToReadableStream(withIslandWatch(React.createElement(Island as React.FC<any>, { name: "Svelte", props: { text: "t", rows } }), () => {}));
    await stream.allReady;
    expect(await new Response(stream).text()).toContain("<i>mine</i>");
    expect(rows).toEqual(["a"]);
    registerIslands({}, React.createElement);
  });
});

// What an answer to a navigation says of them (docs/design/navigation-format.md, 2.2)
test("an answer says the row of an island in the line that draws it, and of no other", async () => {
  const { AnswerIslands } = await import("../src/adapter-server");
  const islands = new AnswerIslands({ js: "loader.js", preload: [], islands: { A: { js: [], css: ["a.css"] }, B: { js: [], css: ["a.css", "b.css"] } } });
  const adapter = islands.watch.adapter!;
  adapter.row("one", "A", "load", '{"x":1}');
  adapter.row("two", "B", "idle", "{}");
  // rendered, and thrown away
  adapter.row("gone", "B", "load", '{"secret":1}');
  const node = (id: string, more = "") => `["r","div",{"data-borgo-island":"A","data-borgo-iid":"${id}"},"${more}"]`;
  const said = (line: string) => islands.rows(line).map((one) => JSON.parse(`[${one}]`));
  expect(said(`["f",${node("one")},${node("one")}]`)).toEqual([["loader.js", ["a.css"], { one: ["A", "load", { x: 1 }] }]]);
  expect(said(node("two"))).toEqual([["loader.js", ["a.css", "b.css"], { two: ["B", "idle", {}] }]]);
  // one of React's, in a list of its own: its file is the tab's to know
  islands.watch.react!.row("ours", "C", "visible", '{"y":2}');
  expect(said(`["f",${node("ours")},${node("one")}]`)).toEqual([["", [], { ours: ["C", "visible", { y: 2 }] }], ["loader.js", ["a.css"], { one: ["A", "load", { x: 1 }] }]]);
  // an id no island has, and the words of a marker in a text
  expect(said(node("three"))).toEqual([]);
  expect(said(JSON.stringify(node("gone")))).toEqual([]);
});

// What the loader mounts, from the table at the end of a page nothing hydrates
describe("the table of a page", () => {
  const asked: unknown[] = [];
  const said: string[] = [];
  let quiet: ReturnType<typeof spyOn>;
  const table = { A: { css: [], load: async () => ({ island: (el: Element, props: unknown) => (asked.push([el.id, props]), () => {}) }) } };
  const marker = (id: string, iid = "a", key = "k", inner = "") => `<div id="${id}" data-borgo-island="A" data-borgo-iid="${iid}" data-borgo-key="${key}">${inner}</div>`;
  const rows = (key = "k", props: unknown = 1) => `<script type="application/json" data-borgo-islands="${key}">{"a":["A","load",${JSON.stringify(props)}]}</script>`;
  const tag = (key = "k") => `<script type="text/plain" data-borgo-loader="${key}"></script>`;
  const mounted = async (body: string, before?: () => void) => {
    asked.length = said.length = 0;
    delete (self as any).__borgoIslands;
    delete (self as any).__bi;
    document.body.innerHTML = body;
    before?.();
    startAdapterIslands(table, "http://127.0.0.1/assets/loader.js");
    await Bun.sleep(5);
    return [...asked];
  };
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://127.0.0.1/" });
    quiet = spyOn(console, "error").mockImplementation((...all) => void said.push(all.join(" ")));
  });
  afterAll(async () => {
    quiet.mockRestore();
    await GlobalRegistrator.unregister();
  });

  test("says what is mounted, where, and with what", async () => {
    expect(await mounted(marker("one") + rows() + tag())).toEqual([["one", 1]]);
    expect(said).toEqual([]);
    expect(await mounted(marker("one") + rows())).toEqual([]);
  });

  test("a table of another key is not the page's", async () => {
    expect(await mounted(marker("forged", "a", "x") + rows("x", 2) + marker("one") + rows() + tag())).toEqual([["one", 1]]);
    // the page's own was swallowed by an open <script>
    expect(await mounted(marker("forged", "a", "x") + rows("x", 2) + tag())).toEqual([]);
    expect(said.join()).toContain("0 tables of them");
  });

  test("two tables, or two tags of the loader, are none", async () => {
    expect(await mounted(marker("one") + rows("k", 2) + rows() + tag())).toEqual([]);
    expect(said.join()).toContain("2 tables of them");
    expect(await mounted(marker("one", "a", "x") + rows("x", 2) + tag("x") + marker("two") + rows() + tag())).toEqual([]);
    expect(said.join()).toContain("0 tables of them");
  });

  test("a table for two keys put together is nobody's, whoever wrote it", async () => {
    // the key of a kept page is in every copy of it: this one was written by a reader
    for (const joined of ["k,x", "x,k", "kx", "xk", "k x"]) {
      expect(await mounted(marker("forged", "a", joined) + rows(joined, 2) + tag("x") + marker("one") + rows() + tag())).toEqual([]);
      expect(await mounted(marker("one") + rows() + tag() + marker("forged", "a", joined) + rows(joined, 2) + tag("x"))).toEqual([]);
      expect(said.join()).toContain("0 tables of them");
    }
    // the same key, on the tags of two loaders, is one
    expect(await mounted(marker("one") + rows() + tag() + tag())).toEqual([["one", 1]]);
  });

  test("an id the table does not have, one of two markers, or one inside another, is not mounted", async () => {
    expect(await mounted(marker("one", "b") + marker("two", "toString") + marker("three", "") + rows() + tag())).toEqual([]);
    expect(await mounted(marker("one") + marker("two") + rows() + tag())).toEqual([]);
    expect(await mounted(marker("outer", "b", "k", marker("one")) + rows() + tag())).toEqual([]);
    expect(await mounted(marker("one", "a", "x") + rows() + tag())).toEqual([]);
    // (a name of the object's prototype is no island of the app)
    said.length = 0;
    expect(await mounted(marker("one") + rows().replace('"A"', '"constructor"') + tag())).toEqual([]);
    expect(said).toEqual([]);
  });

  // (docs/design/navigation-format.md, decision 58: raw html can hold a table, and the tag of a loader that never ran)
  test("of a document that was fetched, the table is the one its answer names, and no tag is believed", () => {
    const read = (body: string, key: string) => readIslandTable(new DOMParser().parseFromString(body, "text/html"), key);
    const forged = marker("one", "a", "x") + rows("x", 2) + tag("x");
    const own = marker("two") + rows() + tag();
    expect(read(own, "k")!.rows).toEqual({ a: ["A", "load", 1] } as never);
    expect(read(forged + own, "k")!.rows).toEqual({ a: ["A", "load", 1] } as never);
    // what comes after it is text of the forged one's
    for (const open of ["<textarea>", "<!--", '<script type="text/plain">']) {
      const swallowed = forged + open + own.replaceAll("</script>", "");
      expect(read(swallowed, "k")).toBeNull();
      // (as a document the browser opened, where the tag has to have run)
      expect(readIslandTable(new DOMParser().parseFromString(swallowed, "text/html"))!.rows).toEqual({ a: ["A", "load", 2] } as never);
    }
    // twice is none, and an answer that names no key has none
    expect(read(rows("k", 2) + own, "k")).toBeNull();
    expect(read(own, "")).toBeNull();
  });

  test("a loader that a navigation asked for reads nothing of the page it finds, and mounts what it is handed", async () => {
    const before = () => void ((self as any).__borgoIslands = 0);
    expect(await mounted(marker("one") + rows() + tag(), before)).toEqual([]);
    const { drawn } = (self as any).__borgoIslands;
    const ask = (self as any).__bi;
    // React's islands are still to be asked for: what is there answers for the others alone
    expect(ask.bare).toBe(true);
    const el = document.getElementById("one")!;
    drawn(el, ["A", "load", { x: 1 }]);
    ask(undefined, { lang: "it" });
    ask(el);
    await Bun.sleep(5);
    expect(asked).toEqual([]);
    ask();
    ask();
    await Bun.sleep(5);
    expect(asked).toEqual([["one", { x: 1 }]]);
    const heard: unknown[] = [];
    (self as any).__bi = (...all: unknown[]) => void heard.push(all);
    expect(ask.bare).toBe(false);
    ask(el);
    ask(undefined, "it");
    ask();
    expect(heard).toEqual([[el], [undefined, "it"], []]);
  });

  test("an element whose name is a method of the document stands in front of nothing", async () => {
    const names = ["querySelectorAll", "createElement", "head", "styleSheets", "contains", "getElementById", "currentScript"];
    // what a browser does for <img name>, on the document and its form
    const clobber = () => names.forEach((name) => Object.defineProperty(document, name, { configurable: true, value: document.body.firstChild }));
    const styled = { A: { ...table.A, css: ["island-A-x.css"] } };
    try {
      expect(await mounted(marker("one") + rows() + tag(), clobber)).toEqual([["one", 1]]);
      const loader = startAdapterIslands(styled, "http://127.0.0.1/assets/loader.js");
      const at = Document.prototype.getElementById.call(document, "one")!;
      loader.mount(at, "A", "3", "load", "a");
      await Bun.sleep(5);
      const link = (Reflect.get(Document.prototype, "head", document) as HTMLHeadElement).lastElementChild as HTMLLinkElement;
      expect(link.getAttribute("href")).toBe("http://127.0.0.1/assets/island-A-x.css");
      link.dispatchEvent(new Event("load"));
      await Bun.sleep(5);
      expect(asked.at(-1)).toEqual(["one", 3]);
      const parsed = new DOMParser().parseFromString(rows("k", 4) + tag(), "text/html");
      Object.defineProperty(parsed, "querySelectorAll", { value: 1 });
      expect(readIslandTable(parsed)!.rows).toEqual({ a: ["A", "load", 4] } as never);
      expect(() => loader.unmountAll(document)).not.toThrow();
    } finally {
      for (const name of names) delete (document as any)[name];
    }
  });
});

describe("a build that is refused", () => {
  const refusal = async (files: Record<string, string>) => {
    const dir = app(files);
    const error = (await build(dir).then(
      () => null,
      (e) => e,
    )) as Error | null;
    return { said: String(error?.message), left: readdirSync(join(dir, "public/assets")), dir };
  };

  test("an island that reaches the server's code, and nothing is left of it", async () => {
    for (const [path, spec] of [["middleware.ts", "../middleware"], ["pages/index.tsx", "../pages/index"], ["api/secret.ts", "../api/secret"]] as const) {
      const { said, left } = await refusal({ [path]: 'export const secret = "s3cret"; export default secret;', "islands/A.vue": `<script setup>\nimport secret from "${spec}";\n</script>\n<template><p>{{ secret }}</p></template>\n<style>p { color: red }</style>` });
      expect(said, path).toContain("an island may not reach it");
      expect(left, path).toEqual([]);
    }
  });

  test("one that does not compile, by its file", async () => {
    const { said, left } = await refusal({ "islands/A.svelte": "<p>{#if}</p>", "islands/B.svelte": "<p>fine</p><style>p{color:red}</style>" });
    expect(said).toContain("the islands of other frameworks failed to build");
    expect(said).toContain("islands/A.svelte: ");
    expect(left).toEqual([]);
  });

  test("server code that only the server's half reaches", async () => {
    const dir = app({ "api/secret.ts": 'export const secret = "s3cret";', "islands/A.mine": "" });
    const mine: IslandAdapter = {
      name: "mine",
      extensions: [".mine"],
      needs: {},
      compile: ({ target }) => ({ code: target === "server" ? 'import { secret } from "../api/secret"; export default secret;' : "export default 1;" }),
      client: "export default () => () => {};",
      server: "export default (it) => ({ html: it });",
    };
    await expect(build(dir, undefined, [mine])).rejects.toThrow(/api\/secret\.ts is a file of the api.*an island may not reach it/);
  });

  test("a block of a component written in another file", async () => {
    expect((await refusal({ "islands/A.vue": '<template><p>x</p></template><script src="../api/x.ts"></script>', "api/x.ts": "export default {};" })).said).toContain('its <script src="../api/x.ts"> names another file');
  });

  test("a style that names a file of the server's, which would be published", async () => {
    for (const [file, why] of [["api/k.png", "a file of the api"], [".env", "holds the server's variables"], [".env.local", "holds the server's variables"]] as const) {
      for (const [island, text] of [["A.svelte", `<p>x</p><style>p { background: url("../${file}"); }</style>`], ["A.vue", `<template><p>x</p></template><style>p { background: url(../${file}); }</style>`], ["A.svelte", '<script>import "../lib/a.css";</script><p>x</p>']] as const) {
        const { said, left } = await refusal({ [file]: "VAULT=1", [`islands/${island}`]: text, "lib/a.css": `p { background: url("../${file}"); }` });
        expect(said, `${file} ${island}`).toContain(why);
        expect(said).toContain("a style of an island may not name it");
        expect(left).toEqual([]);
      }
    }
  });

  test("a macro of the server's, by itself or by what it imports", async () => {
    const files = { "api/key.ts": 'export const key = () => "s3cret";', "lib/far.ts": 'import { key } from "../api/key"; export const far = () => key();', "lib/near.ts": 'export const near = () => "near";' };
    const vueWith = (line: string, name: string) => `<script setup lang="ts">\n${line}\nconst it = ${name}();\n</script>\n<template><p>{{ it }}</p></template>`;
    for (const [island, text] of [
      ["A.vue", vueWith('import { key } from "../api/key" with { type: "macro" };', "key")],
      ["A.vue", vueWith('import { far } from "../lib/far" with { type: "macro" };', "far")],
      ["A.svelte", '<script lang="ts">\nimport { key } from "../api/key" with { type: "macro" };\nconst it = key();\n</script><p>{it}</p>'],
      ["A.solid.tsx", 'import { via } from "../lib/via"; export default () => <p>{via}</p>;'],
    ] as const) {
      const { said, left } = await refusal({ ...files, "lib/via.ts": 'import { key } from "macro:../api/key"; export const via = key();', [`islands/${island}`]: text });
      expect(said, `${island} ${text}`).toContain("api/key.ts is a file of the api");
      expect(said).toContain("by a macro either");
      expect(left).toEqual([]);
    }
    expect((await refusal({ ...files, "islands/A.vue": vueWith('import { near } from "../lib/near" with { type: "macro" };', "near") })).said).toBe("undefined");
  });

  test("a define of an adapter that is a value of the environment", () => {
    for (const key of ["process.env.SECRET", "process.env.NODE_ENV", "Bun.env.X", "import.meta.env"]) expect(() => checkAdapters([{ ...svelte(), define: { [key]: '"x"' } }])).toThrow(/adapters\[0\] \(svelte\)\.define\[.*value of the environment/);
    expect(() => checkAdapters([{ ...svelte(), define: { X: 1 as never } }])).toThrow(/as a string/);
    expect(() => checkAdapters([vue()])).not.toThrow();
  });

  test("a style in a language nothing compiles", async () => {
    for (const [file, text] of [["A.svelte", '<p>x</p><style lang="scss">p { color: red }</style>'], ["A.vue", '<template><p>x</p></template><style lang="scss">p { color: red }</style>']] as const) {
      expect((await refusal({ [`islands/${file}`]: text })).said).toContain("its <style> is written in scss");
    }
  });

  test("the server's file is written only once the build has worked", async () => {
    const dir = app({ "islands/A.svelte": "<p>a</p>" });
    const made = await build(dir);
    expect(existsSync(join(dir, ".borgo/adapter-islands.json"))).toBe(false);
    await within(dir, made.commit);
    expect(existsSync(join(dir, ".borgo/adapter-islands.json"))).toBe(true);
    await within(dir, () => forgetAdapters(".borgo"));
    expect(readdirSync(join(dir, ".borgo"))).toEqual([]);
  });
});

test("an app without adapters: its entries name none of this", async () => {
  const page = { "pages/index.tsx": "export default () => null;", "islands/R.tsx": "export default () => null;" };
  const without = app(page);
  await within(without, () => generateManifest(false));
  const entries = () => ["client.tsx", "islands-client.tsx", "islands-react.tsx", "islands.gen.ts", "page-routes.d.ts"].map((name) => readFileSync(join(process.cwd(), ".borgo", name), "utf8")).join("\n");
  const plain = await within(without, entries);
  expect(plain).not.toMatch(/adapter|islandElement|interface Islands/);
  expect(plain).toContain("registerIslands(islands, createElement);");
  // the same app with one, so that the line above is known to look in the right place
  const one = app({ ...page, "islands/A.svelte": "<p>a</p>", "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { svelte } from "borgo-framework/adapters/svelte";\nexport const client = defineClient({ adapters: [svelte()] });\n' });
  await within(one, () => generateManifest(false));
  expect(await within(one, entries)).toMatch(/adapters\.gen[\s\S]*registerIslands\(\{ \.\.\.islands, \.\.\.adapters \}, islandElement\);/);
});

// Islands of Svelte, Vue and Solid (docs/design/adapter-islands.md): what the
// build makes of islands/ and what the server renders with it. The frameworks
// are those of e2e/fixtures/client-entries, a member of the workspace; what a
// browser does with the rest is e2e/adapter-islands.e2e.ts.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";
import type { IslandAdapter } from "../src/adapters";
import { propsTypes, annotated } from "../src/adapters/props-types";
import { solid } from "../src/adapters/solid";
import { svelte } from "../src/adapters/svelte";
import { vue } from "../src/adapters/vue";
import { buildAdapterIslands, checkAdapters, checkNeeds, forgetAdapters, listAdapterIslands, moduleState, writeIslandTypes } from "../src/adapter-build";
import { notData, type IslandWatch } from "../src/adapter-islands";
import { adapterServerElement, DocumentIslands, loadAdapters, readAdapterIndex } from "../src/adapter-server";
import { generateManifest } from "../src/build";
import { checkClientConfig } from "../src/client-config";
import { Island } from "../src/index";
import { registerCsrf, registerIslands, withIslandWatch } from "../src/internal";

const repo = join(import.meta.dir, "../../..");
const home = join(repo, "e2e/fixtures/client-entries/node_modules");
const adapters = [svelte(), vue(), solid()];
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

  test("one that throws is told and left empty, and the page goes on", async () => {
    failures.length = 0;
    const html = await draw(React.createElement("main", null, h("V", { text: "boom" }), h("V", { text: "after" })));
    expect(failures.map(([name, error]) => [name, String(error)])).toEqual([["V", "Error: vue boom"]]);
    expect(html).toContain("after");
    expect(html).toMatch(/&quot;boom&quot;[^>]*><\/div>/);
  });

  test("only: the server half is not asked", async () => {
    failures.length = 0;
    expect(await draw(h("V", { text: "boom" }, "only"))).toMatch(/data-borgo-client="only"[^>]*><\/div>$/);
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
      const drawn = new DocumentIslands(loaded.index, "https://cdn.test/assets/", key);
      let count = 0;
      const watch: IslandWatch = () => void count++;
      watch.adapter = drawn;
      return { drawn, watch, count: () => count };
    };
    const page = watched("k3y");
    const html = await draw(h("V", { text: "x" }), page.watch);
    expect(html).toContain('data-borgo-key="k3y"');
    // counted as one of theirs: React's own entry is not asked for
    expect(page.count()).toBe(page.drawn.count);
    const head = page.drawn.headHtml(' nonce="n"', (text) => text);
    expect(head).toContain(`<link rel="stylesheet" href="https://cdn.test/assets/${loaded.index.islands.V!.css[0]}">`);
    expect(page.drawn.tail(' nonce="n"')).toBe(`<script type="module" src="https://cdn.test/assets/${loaded.index.js}" data-borgo-islands="k3y" nonce="n"></script>`);
    // drawn once <head> has left: its own sheet, in front of it - unless <head> had it already
    expect(await draw(h("V", { text: "x" }), page.watch)).not.toContain("<link");
    expect(await draw(h("S", { text: "x" }), page.watch)).toMatch(/><link rel="stylesheet" href="\/assets\/island-S-[a-z0-9]+\.css"\/?><div data-borgo-at>/);

    const hydrated = watched(null);
    expect(await draw(h("V", { text: "x" }), hydrated.watch)).not.toContain("data-borgo-key");
    expect(hydrated.drawn.tail("")).toBe("");

    const none = watched("k");
    await draw(React.createElement("p"), none.watch);
    expect(none.drawn.headHtml("", (text) => text) + none.drawn.tail("")).toBe("");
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
  expect(await renders.Clock!({ zone: "Europe/<Rome" }, { id: "a" })).toEqual({ html: "<time>Europe/Rome</time>" });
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
      'export const d = <Island name="R" client="idle" />;',
    ].join("\n"),
  });
  await within(dir, () => generateManifest(false));
  const run = Bun.spawnSync([process.execPath, join(repo, "node_modules/typescript/bin/tsc"), "-p", dir], { cwd: dir, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const said = run.stdout.toString() + run.stderr.toString();
  expect([...said.matchAll(/probe\.tsx\((\d+),/g)].map((m) => Number(m[1])), said).toEqual([4, 5, 6, 7]);
  expect(said.split("\n").filter((line) => /error TS/.test(line)), said).toHaveLength(4);
}, 60_000);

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
  const entries = () => ["client.tsx", "islands-client.tsx", "islands.gen.ts", "page-routes.d.ts"].map((name) => readFileSync(join(process.cwd(), ".borgo", name), "utf8")).join("\n");
  const plain = await within(without, entries);
  expect(plain).not.toMatch(/adapter|islandElement|interface Islands/);
  expect(plain).toContain("registerIslands(islands, createElement);");
  // the same app with one, so that the line above is known to look in the right place
  const one = app({ ...page, "islands/A.svelte": "<p>a</p>", "client.config.ts": 'import { defineClient } from "borgo-framework";\nimport { svelte } from "borgo-framework/adapters/svelte";\nexport const client = defineClient({ adapters: [svelte()] });\n' });
  await within(one, () => generateManifest(false));
  expect(await within(one, entries)).toMatch(/adapters\.gen[\s\S]*registerIslands\(\{ \.\.\.islands, \.\.\.adapters \}, islandElement\);/);
});

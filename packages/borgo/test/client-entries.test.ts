import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkClientConfig, defineClient } from "../src/client-config";
import {
  checkRouteScripts,
  clientEntryTags,
  ClientBundleFailed,
  entryIndexFromMeta,
  entryNameRefusal,
  entryStays,
  entriesStay,
  evaluatesCode,
  listClientEntries,
  readClientEntryIndex,
  BROWSER_MODULES,
  routeScripts,
  serverCodeGuard,
  serverCodeRefusal,
} from "../src/client-entries";
import { buildAssets, codeMask, readBuildClientEntries, readBuildInventory, readBuildMode, readBuildOutputs, rebuildBeforeServing } from "../src/build";
import type { PageModule, Route } from "../src/router";
import { createSecurity, prepareShell, renderPage, type RenderPageOptions } from "../src/util";

// an app with react installed, so a real bundle of its pages can resolve
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const hasReact = existsSync(join(APP_HOST, "node_modules/react"));

const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe("listClientEntries", () => {
  test("each file directly inside client/ is one entry, named after it", () => {
    const dir = scratch("borgo-client-list-");
    try {
      const client = join(dir, "client");
      mkdirSync(join(client, "widgets"), { recursive: true });
      for (const file of ["widgets.ts", "solid.tsx", "plain.js", "legacy.mjs", "_shared.ts", ".hidden.ts", "types.d.ts", "look.css", "Counter.svelte"]) {
        writeFileSync(join(client, file), "");
      }
      writeFileSync(join(client, "widgets", "inner.ts"), "");
      expect(listClientEntries(client)).toEqual([
        { name: "legacy", file: `${client}/legacy.mjs` },
        { name: "plain", file: `${client}/plain.js` },
        { name: "solid", file: `${client}/solid.tsx` },
        { name: "widgets", file: `${client}/widgets.ts` },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no client/ is no entries", () => {
    expect(listClientEntries(join(tmpdir(), `borgo-none-${crypto.randomUUID()}`))).toEqual([]);
  });

  test("two files with one name are refused, naming both", () => {
    const dir = scratch("borgo-client-twice-");
    try {
      writeFileSync(join(dir, "widgets.ts"), "");
      writeFileSync(join(dir, "widgets.tsx"), "");
      expect(() => listClientEntries(dir)).toThrow(/widgets\.ts and .*widgets\.tsx are both the client entry "widgets"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // borgo finds its own scripts by these prefixes: the runtime its build by
  // /assets/client, the exporter the islands entry by /assets/islands-client
  test.each(["client", "client-widgets", "Clients", "islands-client", "islands-react", "refresh"])("%s is refused as a name", (name) => {
    expect(entryNameRefusal(name)).toMatch(/may not start with/);
  });

  test.each(["wid gets", "-lead", "a.b", "[slug]", "ü"])("%s is not a name an entry can have", (name) => {
    expect(entryNameRefusal(name)).toMatch(/is not a name a client entry can have/);
  });

  test.each(["widgets", "vue-demo", "solid_2", "3d"])("%s is a name", (name) => {
    expect(entryNameRefusal(name)).toBeNull();
  });
});

describe("client.config.ts", () => {
  const plugin = { name: "p", setup() {} };

  test("plugins and define are taken as they are", () => {
    const config = { plugins: [plugin], define: { __VUE_OPTIONS_API__: "false" } };
    expect(defineClient(config)).toBe(config);
  });

  test.each([
    [null, /is an object/],
    [{ plugin: [] }, /has "plugin", which is neither/],
    [{ plugins: plugin }, /plugins is a list of bun plugins/],
    [{ plugins: [{ name: "x" }] }, /plugins\[0\] is not a bun plugin/],
    [{ define: { X: false } }, /define\["X"\] is the code it is replaced by, as a string/],
    [{ define: ["X"] }, /define is an object/],
    [{ define: { __BORGO_CLIENT_ENV__: "{}" } }, /is borgo's to define/],
  ])("%j is refused", (value, why) => {
    expect(() => checkClientConfig(value)).toThrow(why);
  });

  // a define is frozen into a served file: a secret named here would reach
  // every visitor past env.ts, which ships only the client variables it declares
  test.each([
    "process.env.NODE_ENV",
    "process.env.DATABASE_URL",
    'process.env["SECRET"]',
    "process.env",
    "process .env.X",
    "Bun.env.SESSION_SECRET",
    "import.meta.env.API_KEY",
    "import.meta.env",
  ])("%s is refused, pointing at env.ts", (key) => {
    expect(() => checkClientConfig({ define: { [key]: '"x"' } })).toThrow(/a value of the environment.*client variable of env\.ts/);
  });

  test("a name that only looks like one is the app's to define", () => {
    expect(() => checkClientConfig({ define: { __VUE_OPTIONS_API__: "false", "processEnv.X": "1", "myprocess.env": "1" } })).not.toThrow();
  });
});

describe("entryIndexFromMeta", () => {
  const entries = [
    { name: "a", file: "client/a.ts" },
    { name: "b", file: "client/b.ts" },
  ];
  // the shape bun 1.4.5 writes, measured: keys relative to outdir, the entry
  // point relative to the cwd, cssBundle on the entry's output
  const outputs = {
    "./a-111.js": {
      entryPoint: "client/a.ts",
      cssBundle: "./a-555.css",
      imports: [
        { path: "./a-222.js", kind: "import-statement" },
        { path: "./lazy-333.js", kind: "dynamic-import" },
      ],
    },
    "./a-222.js": { imports: [{ path: "./deep-444.js", kind: "import-statement" }] },
    "./deep-444.js": { imports: [{ path: "./a-222.js", kind: "import-statement" }] },
    "./lazy-333.js": { imports: [] },
    "./b-666.js": { entryPoint: "client/b.ts", imports: [{ path: "./a-222.js", kind: "import-statement" }] },
    "./a-555.css": { entryPoint: "client/a.ts", imports: [] },
  };

  test("the entry, every chunk it imports statically, and its stylesheet", () => {
    expect(entryIndexFromMeta(entries, outputs)).toEqual({
      a: { js: "a-111.js", preload: ["a-222.js", "deep-444.js"], css: ["a-555.css"] },
      b: { js: "b-666.js", preload: ["a-222.js", "deep-444.js"], css: [] },
    });
  });

  test("a renamed file is indexed under the name it was given", () => {
    const index = entryIndexFromMeta(entries, outputs, (f) => f.replace("deep", "kept"));
    expect(index.a!.preload).toEqual(["a-222.js", "kept-444.js"]);
  });

  test("an entry the bundler wrote nothing for is an error, not a missing tag", () => {
    expect(() => entryIndexFromMeta([{ name: "c", file: "client/c.ts" }], outputs)).toThrow(/wrote no script for client\/c\.ts/);
  });
});

describe("routeScripts and checkRouteScripts", () => {
  const route = (scripts: unknown, layouts: unknown[] = [], file = "x.tsx") =>
    ({ file, module: { default: () => null, scripts }, layouts: layouts.map((s) => ({ default: () => null, scripts: s })) }) as unknown as Route;

  test("the layouts' first, outermost first, then the page's, each once", () => {
    expect(routeScripts(route(["page", "shared"], [["outer"], undefined, ["shared", "inner"]]))).toEqual(["outer", "shared", "inner", "page"]);
    expect(routeScripts(route(undefined))).toEqual([]);
  });

  const index = { widgets: { js: "widgets-1.js", preload: [], css: [] } };

  test("a name client/ answers passes", () => {
    expect(() => checkRouteScripts([route(["widgets"], [["widgets"]])], index)).not.toThrow();
  });

  test("a name nothing answers refuses the boot, naming the page and what there is", () => {
    expect(() => checkRouteScripts([route(["widget"], [], "shop/index.tsx")], index)).toThrow(
      /pages\/shop\/index\.tsx asks for the client entry "widget", and client\/ holds "widgets"/,
    );
    expect(() => checkRouteScripts([route([], [["vue"]])], {})).toThrow(/a layout of pages\/x\.tsx asks for the client entry "vue", and client\/ holds none/);
  });

  test("scripts that is not a list of names is refused", () => {
    expect(() => checkRouteScripts([route("widgets")], index)).toThrow(/scripts is a list of the names of client entries/);
    expect(() => checkRouteScripts([route([1])], index)).toThrow(/scripts is a list/);
  });
});

describe("clientEntryTags", () => {
  const index = {
    a: { js: "a-1.js", preload: ["shared-9.js", "a-dep-2.js"], css: ["a-3.css"] },
    b: { js: "b-4.js", preload: ["shared-9.js", "a-1.js"], css: [] },
  };

  test("stylesheets, then preloads, then the scripts, in the order asked, each once", () => {
    expect(clientEntryTags(["a", "b"], index, ' nonce="n0"')).toBe(
      '<link rel="stylesheet" href="/assets/a-3.css">' +
        '<link rel="modulepreload" href="/assets/shared-9.js" nonce="n0">' +
        '<link rel="modulepreload" href="/assets/a-dep-2.js" nonce="n0">' +
        '<script type="module" src="/assets/a-1.js" data-borgo-entry="a" nonce="n0"></script>' +
        '<script type="module" src="/assets/b-4.js" data-borgo-entry="b" nonce="n0"></script>',
    );
  });

  test("nothing asked is nothing written, and the base is where the build's files are served", () => {
    expect(clientEntryTags([], index, "")).toBe("");
    expect(clientEntryTags(["b"], index, "", "https://cdn.example.com/assets/")).toContain('src="https://cdn.example.com/assets/b-4.js"');
  });

  test("an entry that stays says so in the record, and its sheets in the document; a page's entries stay when each of them does", () => {
    const read = readClientEntryIndex({ on: { js: "on-1.js", preload: [], css: ["on-2.css"], stays: true }, off: { js: "off-1.js", preload: [], css: ["off-2.css"], stays: "yes" } });
    expect([read.on!.stays, "stays" in read.off!]).toEqual([true, false]);
    expect(clientEntryTags(["off", "on"], read, "")).toStartWith('<link rel="stylesheet" href="/assets/off-2.css"><link rel="stylesheet" href="/assets/on-2.css" data-borgo-entry>');
    expect([[], ["on"], ["on", "off"], ["none"], ["toString"]].map((names) => entriesStay(names, read))).toEqual([true, true, false, false, false]);
  });

  test("an entry says that it stays by exporting onPage, in any way of writing it, and a type is no export", () => {
    const dir = scratch("borgo-stays-");
    try {
      const said = (code: string, name = "a.ts") => (writeFileSync(join(dir, name), code), entryStays(join(dir, name)));
      expect([
        said("export function onPage() {}"),
        said("export const onPage = () => {};", "a.mjs"),
        said("const go = () => <b />;\nexport { go as onPage };", "a.tsx"),
        said("function onPage() {}\nonPage();"),
        said("// export function onPage() {}\nexport default 1;"),
        said("export type onPage = string;"),
        said("export function onPage( {"),
      ]).toEqual([true, true, true, false, false, false, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the record is read back with nothing that names a path", () => {
    expect(
      readClientEntryIndex({
        ok: { js: "ok-1.js", preload: ["c-2.js", "../x.js", 4], css: ["/abs.css"] },
        "bad name": { js: "x.js" },
        nojs: { js: "a/b.js" },
        dot: { js: ".hidden.js" },
      }),
    ).toEqual({ ok: { js: "ok-1.js", preload: ["c-2.js"], css: [] } });
    expect(readClientEntryIndex(null)).toEqual({});
    expect(readClientEntryIndex([])).toEqual({});
  });

  // only a script or a stylesheet the build named: never a map, a dotfile or a bare name
  test.each(["x.map", "a.js.map", ".js", ".hidden.css", "x", "a.json", "a b.js", "a%2f.js", "a.js?x"])("%s is not read back", (file) => {
    expect(readClientEntryIndex({ e: { js: file, preload: [file], css: [file] } })).toEqual({});
    expect(readClientEntryIndex({ e: { js: "e-1.js", preload: [file], css: [file] } }).e).toEqual({ js: "e-1.js", preload: [], css: [] });
  });

  test.each(["e-1.js", "chunk_2.js", "a.b-3.js", "look-4.css"])("%s is read back", (file) => {
    expect(readClientEntryIndex({ e: { js: "e-1.js", preload: [file], css: [file] } }).e!.preload).toEqual([file]);
  });
});

// an index is a plain record of names: what Object.prototype holds is not an entry
describe("a name that Object.prototype holds", () => {
  const index = readClientEntryIndex(JSON.parse('{"widgets":{"js":"widgets-1.js","preload":[],"css":[]},"__proto__":{"js":"p-1.js"}}'));
  const route = (scripts: string[]) => ({ file: "x.tsx", module: { default: () => null, scripts }, layouts: [] }) as unknown as Route;

  test.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("%s is no entry: the boot names it, the render writes nothing", (name) => {
    expect(() => checkRouteScripts([route([name])], index)).toThrow(new RegExp(`asks for the client entry "${name}", and client/ holds "widgets"`));
    expect(clientEntryTags([name], index, "")).toBe("");
    expect(clientEntryTags([name, "widgets"], index, "")).toBe('<script type="module" src="/assets/widgets-1.js" data-borgo-entry="widgets"></script>');
  });

  test("the record's own __proto__ key is not read as an entry", () => {
    expect(Object.keys(index)).toEqual(["widgets"]);
    expect(Object.getPrototypeOf(index)).toBeNull();
  });
});

// the allowlist is what borgo's browser entry points reach, measured: a
// module added to that graph fails here before it fails an app
test("BROWSER_MODULES is what the browser entry points of borgo reach", async () => {
  const src = join(import.meta.dir, "..", "src");
  // (built as a production bundle and as a development one: what a page does under borgo dev alone - dev-report,
  // behind NODE_ENV in mount.ts - is reached by the second only, and a development build of an app reaches it)
  const reached = new Set<string>();
  for (const env of ["production", "development"]) {
    const result = await Bun.build({
      entrypoints: ["index", "client", "internal", "adapter-islands", "mutation", "runtime", "router", "refresh-runtime"].map((m) => join(src, `${m}.ts`)),
      target: "browser",
      external: ["react", "react-dom", "react-dom/client", "react-refresh", "react-refresh/runtime"],
      define: { "process.env.NODE_ENV": JSON.stringify(env) },
      metafile: true,
    } as Parameters<typeof Bun.build>[0] & { metafile: boolean });
    const inputs = Object.keys((result as unknown as { metafile: { inputs: Record<string, unknown> } }).metafile.inputs);
    for (const path of inputs) reached.add(path.replaceAll("\\", "/").split("/").pop()!.replace(/\.tsx?$/, ""));
  }
  expect([...BROWSER_MODULES].sort()).toEqual([...reached].sort());
}, 60_000);

describe("serverCodeRefusal", () => {
  const root = join(tmpdir(), "borgo-app-root");
  const borgo = join(tmpdir(), "borgo-src");
  const at = (...parts: string[]) => join(root, ...parts);

  test.each([
    [at("pages", "index.tsx"), /pages\/index\.tsx is a page/],
    [at("pages", "blog", "[slug].tsx"), /is a page/],
    [at("middleware.ts"), /middleware\.ts runs on the server alone/],
    [at("api", "types.ts"), /a file of the api/],
    [join(borgo, "server.ts"), /borgo's server\.ts runs on the server alone/],
    [join(borgo, "util.ts"), /borgo's util\.ts/],
    [join(borgo, "testing.ts"), /borgo's testing\.ts/],
    // not named anywhere: refused because no browser entry point reaches it
    [join(borgo, "colors.ts"), /borgo's colors\.ts/],
  ])("%s is refused", (file, why) => {
    expect(serverCodeRefusal(file, [root], borgo)).toMatch(why);
  });

  test.each([
    at("client", "widgets.ts"),
    at("lib", "format.ts"),
    at("islands", "Counter.tsx"),
    at("env.ts"),
    at("node_modules", "pages", "index.js"),
    join(borgo, "index.ts"),
    join(borgo, "runtime.ts"),
    join(borgo, "isr.ts"),
    join(tmpdir(), "elsewhere", "pages", "x.ts"),
  ])("%s is not", (file) => {
    expect(serverCodeRefusal(file, [root], borgo)).toBeNull();
  });
});

// the module a plugin compiles - a .vue, a .svelte - may be a virtual one, in a
// namespace of the plugin's: what it imports is watched like any other import
describe("serverCodeGuard and a plugin's virtual module", () => {
  const app = mkdtempSync(join(tmpdir(), "borgo-guard-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, "client"));
  mkdirSync(join(app, "api"));
  mkdirSync(join(app, "lib"));
  writeFileSync(join(app, "api", "secret.ts"), "export const value = 'from the api';\n");
  writeFileSync(join(app, "lib", "plain.ts"), "export const value = 'plain';\n");
  writeFileSync(join(app, "client", "entry.ts"), 'import "./widget.foo";\n');
  writeFileSync(join(app, "client", "widget.foo"), "what the plugin compiles\n");

  // `named` is the path the plugin gives its module, `resolveDir` where it says the module stands
  const build = async (contents: string, named: string, resolveDir?: string) => {
    const guard = serverCodeGuard([app]);
    const result = await Bun.build({
      entrypoints: [join(app, "client", "entry.ts")],
      plugins: [
        guard.plugin,
        {
          name: "foo",
          setup(b) {
            b.onResolve({ filter: /\.foo$/ }, () => ({ path: named, namespace: "foo" }));
            b.onLoad({ filter: /.*/, namespace: "foo" }, () => ({ loader: "ts", contents, ...(resolveDir ? { resolveDir } : {}) }) as never);
          },
        },
      ],
      throw: false,
    });
    return { success: result.success, refused: guard.refused };
  };
  const secret = join(app, "api", "secret.ts");
  const file = join(app, "client", "widget.foo");
  const importing = (from: string) => `import { value } from ${JSON.stringify(from)}; console.log(value);`;

  test("an absolute import of api/ is refused, with the chain that reached it", async () => {
    const { refused } = await build(importing(secret), file);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain("client/entry.ts -> client/widget.foo imports");
    expect(refused[0]).toContain("api/secret.ts is a file of the api");
  });

  test("so is a relative one, from the directory the plugin says", async () => {
    const { success, refused } = await build(importing("../api/secret"), "virtual:widget", join(app, "client"));
    expect(success).toBe(true);
    expect(refused).toHaveLength(1);
  });

  test("so is one from a module that has no path and says nothing", async () => {
    expect((await build(importing(secret), "virtual:widget")).refused).toHaveLength(1);
  });

  test.each(["before", "after"])("so is one an alias of a plugin leads to, standing %s the guard", async (where) => {
    writeFileSync(join(app, "client", "aliased.ts"), 'import { value } from "@srv"; console.log(value);\n');
    const guard = serverCodeGuard([app]);
    const alias = { name: "alias", setup: (b: Bun.PluginBuilder) => void b.onResolve({ filter: /^@srv$/ }, () => ({ path: secret })) };
    const result = await Bun.build({
      entrypoints: [join(app, "client", "aliased.ts")],
      plugins: where === "before" ? [alias, guard.plugin] : [guard.plugin, alias],
      metafile: true,
      throw: false,
    });
    expect(result.success).toBe(true);
    expect(guard.refused).toEqual([]);
    guard.inspect(result.metafile!.inputs);
    expect(guard.refused).toHaveLength(1);
    expect(guard.refused[0]).toContain("client/aliased.ts imports @srv: api/secret.ts is a file of the api");
    // said once, however often it is asked
    guard.inspect(result.metafile!.inputs);
    expect(guard.refused).toHaveLength(1);
  });

  test("the record adds nothing to what the hook refused, nor to a bundle a browser may have", async () => {
    for (const [from, count] of [["../api/secret", 1], ["../lib/plain", 0]] as const) {
      writeFileSync(join(app, "client", "direct.ts"), `import { value } from "${from}"; console.log(value);\n`);
      const guard = serverCodeGuard([app]);
      const result = await Bun.build({ entrypoints: [join(app, "client", "direct.ts")], plugins: [guard.plugin], metafile: true, throw: false });
      guard.inspect(result.metafile!.inputs);
      expect(guard.refused).toHaveLength(count);
    }
  });

  test("an import a browser may have is let through", async () => {
    expect(await build(importing(join(app, "lib", "plain.ts")), file)).toEqual({ success: true, refused: [] });
  });
});

describe("evaluatesCode", () => {
  test.each([
    ["eval('1+1')", true],
    ["x=new Function('a','return a')", true],
    ["x = new  Function (s)", true],
    ['const s = "eval(code)"; // new Function(', false],
    ["obj.eval(x)", false],
    ["myeval(x)", false],
    ["x=Function.prototype", false],
  ])("%s -> %p", (source, expected) => {
    expect(evaluatesCode(codeMask(source))).toBe(expected);
  });
});

describe("a page that asks for an entry", () => {
  const SHELL =
    "<!doctype html><html><head><title>Shell</title></head>" +
    '<body><div id="root"><!--app--></div><!--props-->' +
    '<script type="module" src="/assets/client.js"></script></body></html>';
  const encoder = new TextEncoder();
  const index = { widgets: { js: "widgets-1.js", preload: ["chunk-2.js"], css: [] } };
  const page = (module: Partial<PageModule>): Route =>
    ({ pattern: "/x", file: "x.tsx", module: { default: () => null, ...module }, layouts: [] }) as unknown as Route;
  const opts = (): RenderPageOptions => ({
    dev: false,
    shell: prepareShell(SHELL, false),
    security: createSecurity(false, {}),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({}),
    compose: () => null as never,
    renderToStream: async () => ({
      async *[Symbol.asyncIterator]() {
        yield encoder.encode("<h1>page</h1>");
      },
    }),
    randomToken: () => "tok",
    onError: () => {},
    entryTags: (route, nonceAttr) => clientEntryTags(routeScripts(route), index, nonceAttr),
  });

  test("gets the entry in its head, under this render's nonce", async () => {
    for (const hydrate of [true, false]) {
      const res = await renderPage(new Request("http://app.test/x"), page({ scripts: ["widgets"], hydrate }), {}, 200, opts());
      const html = await res.text();
      const head = html.slice(0, html.indexOf("</head>"));
      expect(head).toContain('<link rel="modulepreload" href="/assets/chunk-2.js" nonce="tok">');
      expect(head).toContain('<script type="module" src="/assets/widgets-1.js" data-borgo-entry="widgets" nonce="tok"></script>');
      expect(res.headers.get("Content-Security-Policy")).toContain("'nonce-tok'");
    }
  });

  test("a page that asks for none gets none", async () => {
    const html = await (await renderPage(new Request("http://app.test/x"), page({}), {}, 200, opts())).text();
    expect(html).not.toContain("data-borgo-entry");
    expect(html).not.toContain("modulepreload");
  });
});

// the real bundler: two entries sharing a module, a stylesheet, a plugin of
// client.config.ts, and the env shim. Inside examples/tasks, whose react the
// pages' bundle needs
describe.skipIf(!hasReact)("a real build of client/", () => {
  const app = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-client-entries-"));
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    return dir;
  };
  const inDir = async <T>(dir: string, body: () => Promise<T>) => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return await body();
    } finally {
      process.chdir(cwd);
    }
  };

  test(
    "bundles each entry apart from the pages, hashed, recorded and vouched for",
    async () => {
      const dir = app({
        "pages/index.tsx": "export const hydrate = false;\nexport const scripts = ['widgets'];\nexport default () => <h1>hi</h1>;\n",
        "client/widgets.ts": "import { shout } from './_shared';\nimport './look.css';\nimport text from './greeting.txt';\ndocument.body.dataset.w = shout(text);\n",
        "client/other.js": "import { shout } from './_shared';\nconsole.log(shout('other'));\n",
        "client/_shared.ts": "export const shout = (s: string) => s.toUpperCase() + '!'.repeat(3);\n",
        "client/look.css": ".w{color:red}\n",
        "client/greeting.txt": "ignored, the plugin answers",
        // a plugin of the app's own, as a svelte or solid one would be given
        "client.config.ts":
          "export const client = { plugins: [{ name: 'txt', setup(build: any) { build.onLoad({ filter: /\\.txt$/ }, () => ({ contents: 'export default \"from-the-plugin\"', loader: 'js' })); } }], define: { __FLAG__: '\"flag-value\"' } };\n",
      });
      try {
        await inDir(dir, async () => {
          const result = await buildAssets(false);
          const index = readBuildClientEntries();
          expect(Object.keys(index).sort()).toEqual(["other", "widgets"]);
          const widgets = index.widgets!;
          expect(widgets.js).toMatch(/^widgets-[a-z0-9]+\.js$/);
          expect(widgets.css).toHaveLength(1);
          expect(widgets.css[0]).toMatch(/\.css$/);
          // the shared module is one chunk both entries preload
          expect(widgets.preload).toHaveLength(1);
          expect(index.other!.preload).toEqual(widgets.preload);

          const code = readFileSync(join("public/assets", widgets.js), "utf8");
          expect(code).toContain("from-the-plugin");
          // the chunk is named from /assets/, whatever page loads the entry
          expect(code).toContain(`"/assets/${widgets.preload[0]}"`);
          // minified, and no react in an entry that never imported it
          expect(code.split("\n").length).toBeLessThan(5);
          expect(code).not.toContain("react");

          // swept and pinned with the rest of the build
          const files = readBuildInventory()!;
          const outputs = readBuildOutputs();
          for (const file of [widgets.js, ...widgets.preload, ...widgets.css, index.other!.js]) {
            expect(files).toContain(file);
            expect(outputs.sizes.has(file)).toBe(true);
          }
          const precache = JSON.parse(readFileSync("public/assets/precache.json", "utf8")) as { assets: string[] };
          expect(precache.assets).toContain(`/assets/${widgets.js}`);
          expect(result.clientAssets.map((a) => a.kind)).toContain("entry-point");
          // the pages' bundle never met the plugin or the entries
          const pageBundles = result.assets.filter((a) => a.path.endsWith(".js"));
          for (const bundle of pageBundles) expect(readFileSync(bundle.path, "utf8")).not.toContain("from-the-plugin");
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "env.ts reaches an entry as the shim, never as its schema",
    async () => {
      const dir = app({
        "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
        "env.ts":
          'import { defineEnv } from "borgo-framework";\nexport const env = defineEnv({ server: { SECRET_SENTINEL_X: { default: "server-only-default-7" } }, client: { BORGO_PUBLIC_GREETING: { default: "hello-public" } } });\n',
        "client/greet.ts": 'import { env } from "../env";\ndocument.title = env.BORGO_PUBLIC_GREETING;\n',
      });
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          const code = readFileSync(join("public/assets", readBuildClientEntries().greet!.js), "utf8");
          expect(code).toContain("hello-public");
          expect(code).not.toContain("SECRET_SENTINEL_X");
          expect(code).not.toContain("server-only-default-7");
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "a dev build maps the source inline and keeps the names hashed",
    async () => {
      const dir = app({
        "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
        "client/widgets.ts": "const answer: number = 42;\nconsole.log(answer);\n",
      });
      try {
        await inDir(dir, async () => {
          await buildAssets(true);
          const { js } = readBuildClientEntries().widgets!;
          expect(js).toMatch(/^widgets-[a-z0-9]+\.js$/);
          expect(readFileSync(join("public/assets", js), "utf8")).toContain("sourceMappingURL=data:");
          expect(readdirSync("public/assets").some((f) => f.endsWith(".map"))).toBe(false);
          // a tree that holds these is never what borgo start serves: it rebuilds
          expect(readBuildMode().mode).toBe("dev");
          expect(rebuildBeforeServing()).toBe("public/assets holds a dev build");
          const devFiles = readdirSync("public/assets");
          await buildAssets(false);
          expect(readFileSync(join("public/assets", readBuildClientEntries().widgets!.js), "utf8")).not.toContain("sourceMappingURL");
          expect(rebuildBeforeServing()).toBeNull();
          // and the dev build's own files are gone from what is served: no
          // file left under public/ carries a map - the app's source, inline -
          // whatever its name, and none of dev's scripts is still there
          const walk = (at: string): string[] => readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(at, e.name)) : [join(at, e.name)]));
          for (const file of walk("public")) {
            const text = readFileSync(file, "utf8");
            expect(`${file}: ${text.includes("sourceMappingURL=data:")}`).toBe(`${file}: false`);
            expect(`${file}: ${text.includes("const answer: number")}`).toBe(`${file}: false`);
            expect(file.endsWith(".map")).toBe(false);
          }
          const prodFiles = new Set(readdirSync("public/assets"));
          const devScripts = devFiles.filter((f) => f.endsWith(".js"));
          expect(devScripts.length).toBeGreaterThan(0);
          expect(devScripts.filter((f) => prodFiles.has(f))).toEqual([]);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "an entry with onPage is built through borgo's own file, which says nothing of itself in a refusal",
    async () => {
      const dir = app({
        "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
        "client/stay.ts": 'export const onPage = () => { document.title = "told"; };\n',
        "client/once.ts": "document.title = String(1);\n",
      });
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          const { stay, once } = readBuildClientEntries();
          expect([stay!.stays, once!.stays]).toEqual([true, undefined]);
          expect(stay!.js).toMatch(/^stay-[a-z0-9]+\.js$/);
          const code = readFileSync(join("public/assets", stay!.js), "utf8");
          expect([code.includes("told"), code.includes("__be"), /export\s*\{[^}]*\bonPage\b/.test(code)]).toEqual([true, true, true]);
          writeFileSync("client/stay.ts", 'import "../pages/index";\nexport const onPage = () => {};\n');
          const error = await buildAssets(false).then(() => "", String);
          expect(error).toContain("client/stay.ts imports ../pages/index");
          expect(error).not.toContain(".borgo/entries");
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "an entry that does not compile fails the build and leaves the last one",
    async () => {
      const dir = app({
        "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
        "client/widgets.ts": "console.log('first');\n",
      });
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          const before = readdirSync("public/assets").sort();
          const inventory = readBuildInventory();
          writeFileSync("pages/index.tsx", "export default () => <h1>changed, so its chunk is named anew</h1>;\n");
          writeFileSync("client/widgets.ts", "console.log('unterminated);\n");
          await expect(buildAssets(false)).rejects.toBeInstanceOf(ClientBundleFailed);
          // the pages' new bundle was taken back: what is served is the last build
          expect(readdirSync("public/assets").sort()).toEqual(before);
          expect(readBuildInventory()).toEqual(inventory);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
  // nothing strips a loader or an action out of client/'s bundle: an entry
  // that reaches a page, middleware.ts, the api or borgo's server code would
  // ship it whole. Refused, naming the chain, and nothing of it is served
  test(
    "an entry that reaches server code fails the build, naming the imports that got there",
    async () => {
      const dir = app({
        "pages/index.tsx": "export async function loader() { return { s: 'LOADER_SENTINEL_9' }; }\nexport default () => <h1>hi</h1>;\n",
        "middleware.ts": "export function middleware() { return new Response('MIDDLEWARE_SENTINEL'); }\n",
        "client/widgets.ts": "console.log('ok');\n",
      });
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          const before = readdirSync("public/assets").sort();
          const inventory = readBuildInventory();
          const cases: Array<[Record<string, string>, RegExp]> = [
            [
              { "client/widgets.ts": "import { helper } from './_helper';\nconsole.log(helper);\n", "client/_helper.ts": "export { loader as helper } from '../pages/index';\n" },
              /client\/widgets\.ts -> client\/_helper\.ts imports \.\.\/pages\/index: pages\/index\.tsx is a page/,
            ],
            [{ "client/widgets.ts": "import { middleware } from '../middleware';\nconsole.log(middleware);\n" }, /client\/widgets\.ts imports \.\.\/middleware: middleware\.ts runs on the server alone/],
            [{ "client/widgets.ts": "import { renderPage } from 'borgo-framework/testing';\nconsole.log(renderPage);\n" }, /imports borgo-framework\/testing: borgo-framework\/testing runs in tests alone/],
          ];
          for (const [files, why] of cases) {
            for (const [path, body] of Object.entries(files)) writeFileSync(path, body);
            const error = await buildAssets(false).then(() => null, (e: unknown) => e);
            expect(error).toBeInstanceOf(ClientBundleFailed);
            expect(String((error as Error).message)).toMatch(why);
            expect(readdirSync("public/assets").sort()).toEqual(before);
            expect(readBuildInventory()).toEqual(inventory);
            for (const file of readdirSync("public/assets")) {
              if (file.endsWith(".js")) expect(readFileSync(join("public/assets", file), "utf8")).not.toContain("LOADER_SENTINEL_9");
            }
            rmSync("client/_helper.ts", { force: true });
          }
          // borgo's browser modules are an entry's to import
          writeFileSync("client/widgets.ts", "import { navigate } from 'borgo-framework';\nconsole.log(navigate);\n");
          await buildAssets(false);
          expect(readBuildClientEntries().widgets).toBeDefined();
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test(
    "a build that fails over an entry leaves the source maps of the last one",
    async () => {
      const dir = app({
        "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
        "client/widgets.ts": "console.log('first');\n",
      });
      const was = process.env.BORGO_SOURCEMAP;
      process.env.BORGO_SOURCEMAP = "1";
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          const maps = readdirSync("dist/sourcemaps").sort();
          expect(maps.some((m) => m.startsWith("widgets-"))).toBe(true);
          expect(maps.some((m) => m.startsWith("client-"))).toBe(true);
          writeFileSync("pages/index.tsx", "export default () => <h1>changed</h1>;\n");
          writeFileSync("client/widgets.ts", "console.log('unterminated);\n");
          await expect(buildAssets(false)).rejects.toBeInstanceOf(ClientBundleFailed);
          expect(readdirSync("dist/sourcemaps").sort()).toEqual(maps);
          expect(readdirSync("public/assets").some((f) => f.endsWith(".map"))).toBe(false);
        });
      } finally {
        if (was === undefined) delete process.env.BORGO_SOURCEMAP;
        else process.env.BORGO_SOURCEMAP = was;
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

// one body with a length, or a stream: the head is written before either,
// and the entry's tags are in it the same, beside the page's own preloads
describe("an entry in a one-body document and in a streamed one", () => {
  const SHELL =
    "<!doctype html><html><head><title>Shell</title></head>" +
    '<body><div id="root"><!--app--></div><!--props-->' +
    '<script type="module" src="/assets/client.js"></script></body></html>';
  const encoder = new TextEncoder();
  const index = { widgets: { js: "widgets-1.js", preload: ["shared-2.js", "chunk-3.js"], css: [] } };
  const page = (module: Partial<PageModule>): Route =>
    ({ pattern: "/x", file: "x.tsx", module: { default: () => null, ...module }, layouts: [] }) as unknown as Route;
  const body = (whole: boolean) => {
    const bytes = encoder.encode("<h1>page</h1>");
    const iterable = {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    };
    // allReady settled: react's word that nothing is pending, which is what a one-body document waits on
    return whole ? Object.assign(iterable, { allReady: Promise.resolve(), whole: async () => bytes }) : iterable;
  };
  const opts = (whole: boolean, origin = ""): RenderPageOptions => ({
    dev: false,
    shell: prepareShell(SHELL, false),
    security: createSecurity(false, {}),
    csrfCookieAttrs: "Path=/; SameSite=Lax",
    runLoader: async () => ({}),
    compose: () => null as never,
    renderToStream: async () => body(whole) as never,
    randomToken: () => "tok",
    onError: () => {},
    // the page's own preloads, as server.ts writes them: one of them is a
    // chunk an entry needs too
    modulePreloads: () => [`${origin}/assets/client-9.js`, `${origin}/assets/chunk-3.js`],
    entryTags: (route, nonceAttr, preloaded) => clientEntryTags(routeScripts(route), index, nonceAttr, `${origin}/assets/`, preloaded),
  });

  for (const whole of [true, false]) {
    test(`${whole ? "one body" : "a stream"}: the entry, its preloads once each, every one under the nonce`, async () => {
      const res = await renderPage(new Request("http://app.test/x"), page({ scripts: ["widgets"] }), {}, 200, opts(whole));
      expect(res.headers.get("Content-Length") !== null).toBe(whole);
      const html = await res.text();
      const head = html.slice(0, html.indexOf("</head>"));
      expect(head).toContain('<script type="module" src="/assets/widgets-1.js" data-borgo-entry="widgets" nonce="tok"></script>');
      for (const chunk of ["client-9.js", "chunk-3.js", "shared-2.js"]) {
        expect(head.split(`<link rel="modulepreload" href="/assets/${chunk}" nonce="tok">`).length - 1).toBe(1);
      }
      expect(head).not.toMatch(/<link rel="modulepreload"(?![^>]*nonce="tok")/);
    });
  }

  test("under BORGO_ASSET_ORIGIN both lists name the asset origin, and still once each", async () => {
    const cdn = "https://cdn.example.com";
    const res = await renderPage(new Request("http://app.test/x"), page({ scripts: ["widgets"] }), {}, 200, opts(true, cdn));
    const head = (await res.text()).split("</head>")[0]!;
    expect(head).toContain(`src="${cdn}/assets/widgets-1.js"`);
    expect(head.split(`href="${cdn}/assets/chunk-3.js"`).length - 1).toBe(1);
    expect(head).toContain(`href="${cdn}/assets/shared-2.js"`);
    expect(head).not.toContain('href="/assets/');
  });

  test("a hydrate = false page with an entry, in one body: the entry, and none of the page's preloads", async () => {
    const res = await renderPage(new Request("http://app.test/x"), page({ scripts: ["widgets"], hydrate: false }), {}, 200, opts(true));
    expect(res.headers.get("Content-Length")).not.toBeNull();
    const html = await res.text();
    expect(html).toContain('data-borgo-entry="widgets"');
    expect(html).not.toContain("client-9.js");
    // the chunk the page would have preloaded is the entry's again
    expect(html).toContain('<link rel="modulepreload" href="/assets/chunk-3.js" nonce="tok">');
  });
});

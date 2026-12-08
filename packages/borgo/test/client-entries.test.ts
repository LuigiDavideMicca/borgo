import { describe, expect, test } from "bun:test";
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
  evaluatesCode,
  listClientEntries,
  readClientEntryIndex,
  routeScripts,
} from "../src/client-entries";
import { buildAssets, codeMask, readBuildClientEntries, readBuildInventory, readBuildOutputs } from "../src/build";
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
  test.each(["client", "client-widgets", "Clients", "islands-client", "refresh"])("%s is refused as a name", (name) => {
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
    [{ define: { "process.env.NODE_ENV": '"development"' } }, /is borgo's to define/],
    [{ define: { __BORGO_CLIENT_ENV__: "{}" } }, /is borgo's to define/],
  ])("%j is refused", (value, why) => {
    expect(() => checkClientConfig(value)).toThrow(why);
  });

  test("another process.env name is the app's to define", () => {
    expect(() => checkClientConfig({ define: { "process.env.NODE_ENV_X": '"1"', "process.env.VUE_FLAG": "1" } })).not.toThrow();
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
});

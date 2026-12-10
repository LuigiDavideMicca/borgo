import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkClientConfig, sharedRefusal } from "../src/client-config";
import { ClientBundleFailed, islandPlugins } from "../src/client-entries";
import { buildAssets, readBuildClientEntries } from "../src/build";

// Two gaps the first shared package left. A module of the APP - the store a
// site keeps in widgets/store.ts - was still a copy in each bundle; and a
// component an island loads that is not JavaScript, a .svelte file, was
// compiled by nobody, so a site compiled it ahead with a script of its own.

const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const hasReact = existsSync(join(APP_HOST, "node_modules/react"));

describe("client.config.ts: a module of the app in shared, and islands", () => {
  test("a module of the app is its file from the root, with its extension", () => {
    expect(checkClientConfig({ shared: ["./widgets/store.ts", "./lib/state/index.tsx", "@smart-state/core"], islands: true }).shared).toHaveLength(3);
    for (const ok of ["./store.ts", "./a/b/c.mjs", "./widgets/@scope/x.js"]) expect(sharedRefusal(ok)).toBeNull();
  });

  test.each([
    ["./widgets/store", "with its extension"],
    ["./widgets/../../secret.ts", "with its extension, no .. and no pattern"],
    ["./widgets/*.ts", "no .. and no pattern"],
    ["./widgets/store.svelte", "with its extension"],
    ["./pages/index.tsx", "a file borgo reads or bundles its own way"],
    ["./islands/Counter.tsx", "a file borgo reads or bundles its own way"],
    ["./client/widgets.ts", "a file borgo reads or bundles its own way"],
    ["./api/x.ts", "a file borgo reads or bundles its own way"],
    ["./env.ts", "a file borgo reads or bundles its own way"],
    ["./middleware.ts", "a file borgo reads or bundles its own way"],
    ["./node_modules/pkg/index.js", "a file borgo reads or bundles its own way"],
    ["../outside.ts", "or a module of the app as its file from the root"],
    ["@/widgets/store", "or a module of the app as its file from the root"],
  ])("%s is refused: %s", (specifier, message) => {
    expect(() => checkClientConfig({ shared: [specifier] })).toThrow(message);
  });

  test("islands is a switch", () => {
    expect(() => checkClientConfig({ islands: "yes" })).toThrow("islands is true or false");
    expect(checkClientConfig({ islands: false }).islands).toBe(false);
  });

  test("a plugin narrowed for the islands is never shown a page, the api, env.ts or what borgo generates", () => {
    const root = join(APP_HOST, "nowhere");
    const loaded: string[] = [];
    const resolved: string[] = [];
    const hooks: { load?: (args: { path: string }) => unknown; resolve?: (args: { path: string; importer: string }) => unknown } = {};
    const builder = {
      onLoad: (_: unknown, callback: (args: { path: string }) => unknown) => void (hooks.load = callback),
      onResolve: (_: unknown, callback: (args: { path: string; importer: string }) => unknown) => void (hooks.resolve = callback),
      config: { marker: true },
    };
    const [narrowed] = islandPlugins(
      [
        {
          name: "everything",
          setup(build) {
            // what a plugin reads of the builder beside its hooks is still there
            expect((build as unknown as typeof builder).config.marker).toBe(true);
            build.onLoad({ filter: /.*/ }, ((args: { path: string }) => (loaded.push(args.path), { contents: "claimed", loader: "js" })) as never);
            build.onResolve({ filter: /.*/ }, ((args: { path: string; importer: string }) => (resolved.push(args.importer), undefined)) as never);
          },
        },
      ],
      root,
    );
    expect(narrowed!.name).toBe("everything");
    narrowed!.setup(builder as never);
    const at = (path: string) => join(root, path);
    for (const path of ["pages/index.tsx", "pages/docs/[slug].tsx", "api/hello.ts", ".borgo/client.tsx", "middleware.ts", "env.ts", join("..", "..", "..", "packages", "borgo", "src", "runtime.ts")]) {
      expect(hooks.load!({ path: at(path) })).toBeUndefined();
      hooks.resolve!({ path: "./x", importer: at(path) });
    }
    expect(loaded).toEqual([]);
    expect(resolved).toEqual([]);
    for (const path of ["islands/Demo.tsx", "widgets/Counter.svelte", "components/Card.tsx", "node_modules/pkg/Thing.vue"]) {
      expect(hooks.load!({ path: at(path) })).toEqual({ contents: "claimed", loader: "js" });
      hooks.resolve!({ path: "./x", importer: at(path) });
    }
    expect(loaded).toHaveLength(4);
    expect(resolved).toHaveLength(4);
  });
});

describe.skipIf(!hasReact)("a real build", () => {
  const MARK = "one-app-store-for-every-bundle";
  const base = (config: string, extra: Record<string, string> = {}): Record<string, string> => ({
    "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", paths: { "@/*": ["./*"] } } }),
    "widgets/store.ts": `import { prefix } from "./prefix";\nconst stores = new Map<string, { key: string; value: number }>();\nexport function store(key: string) { if (!stores.has(key)) stores.set(key, { key: prefix + key, value: 0 }); return stores.get(key)!; }\n`,
    "widgets/prefix.ts": `export const prefix = "${MARK}:";\n`,
    "pages/index.tsx":
      "import { Island } from 'borgo-framework';\nexport const hydrate = false;\nexport const scripts = ['widgets'];\nexport async function loader() { return { secret: 'server-only-loader-text' }; }\nexport default () => <main><Island name=\"Counter\" /><Island name=\"Other\" /></main>;\n",
    // one island by the alias, one by a relative path: one module all the same
    "islands/Counter.tsx": "import { store } from '@/widgets/store';\nexport default function Counter() { return <button>{store('counter').value}</button>; }\n",
    "islands/Other.tsx": "import { store } from '../widgets/store';\nexport default function Other() { return <i>{store('other').key}</i>; }\n",
    "client/widgets.ts": "import { store } from '../widgets/store';\ndocument.body.dataset.count = String(store('counter').value);\n",
    "client.config.ts": config,
    ...extra,
  });
  const app = (tree: Record<string, string>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-client-shared-app-"));
    for (const [path, body] of Object.entries(tree)) {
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
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const scripts = () => readdirSync("public/assets").filter((f) => f.endsWith(".js"));
  const text = (f: string) => readFileSync(join("public/assets", f), "utf8");
  const holding = (needle: string) => scripts().filter((f) => text(f).includes(needle));

  test(
    "without shared, a module of the app is in the islands' bundle and in the entries'",
    () =>
      inDir(app(base("export const client = {};\n")), async () => {
        await buildAssets(false);
        expect(holding(MARK).length).toBe(2);
      }),
    120_000,
  );

  test(
    "with its file in shared, it is one file that both import, however each spells the import",
    () =>
      inDir(app(base("export const client = { shared: ['./widgets/store.ts'] };\n")), async () => {
        const result = await buildAssets(false);
        const holders = holding(MARK);
        expect(holders).toHaveLength(1);
        expect(holders[0]).toMatch(/^shared-[a-z0-9]+\.js$/);
        const sharedFiles = scripts().filter((f) => f.startsWith("shared-"));
        const importedBy = (code: string) => sharedFiles.filter((f) => code.includes(`"./${f}"`));
        const pages = result.assets.filter((a) => a.path.endsWith(".js")).map((a) => readFileSync(a.path, "utf8"));
        const fromPages = [...new Set(pages.flatMap(importedBy))];
        // the alias and the relative path led to one file, so to one address
        expect(fromPages).toHaveLength(1);
        expect(pages.some((code) => code.includes(MARK))).toBe(false);
        const index = readBuildClientEntries();
        expect(importedBy(text(index.widgets!.js))).toEqual(fromPages);
        expect(index.widgets!.preload).toContain(fromPages[0]!);
        // and a page's loader is as stripped as it ever was
        expect(holding("server-only-loader-text")).toEqual([]);
      }),
    180_000,
  );

  test(
    "a file a shared module brought with it, bundled elsewhere too, is said in one line and fails nothing",
    () =>
      inDir(
        app(
          base("export const client = { shared: ['./widgets/store.ts'] };\n", {
            "islands/Other.tsx": "import { store } from '../widgets/store';\nimport { prefix } from '../widgets/prefix';\nexport default function Other() { return <i>{store('other').key}{prefix}</i>; }\n",
          }),
        ),
        async () => {
          const warn = spyOn(console, "warn").mockImplementation(() => {});
          try {
            await buildAssets(false);
            const said = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("two copies in the browser"));
            expect(said).toHaveLength(1);
            expect(said[0]).toContain("widgets/prefix.ts is in a shared file and in another bundle too");
          } finally {
            warn.mockRestore();
          }
          expect(holding(MARK).length).toBe(2);
        },
      ),
    180_000,
  );

  test(
    "a shared module that reaches react, a page or a file that is not there fails the build by name",
    () =>
      inDir(
        app(
          base("export const client = { shared: ['./widgets/hooks.ts'] };\n", {
            "widgets/hooks.ts": "import { useState } from 'react';\nexport const useThing = () => useState(0);\n",
            "widgets/reaches.ts": "import Page from '../pages/index';\nexport const page = Page;\n",
          }),
        ),
        async () => {
          const failure = async () => (await buildAssets(false).then(() => null, (e: unknown) => e)) as ClientBundleFailed;
          const react = await failure();
          expect(react).toBeInstanceOf(ClientBundleFailed);
          expect(react.details[0]).toContain("a module of shared imports react (widgets/hooks.ts)");
          // the config is a module: a new one is a new file, as an edit under borgo dev restarts the process
          const again = async (shared: string) => {
            const { buildSharedModules } = await import("../src/client-entries");
            mkdirSync("public/assets", { recursive: true });
            return (await buildSharedModules([shared], { dev: false, outDir: "public/assets", define: {}, sourceMaps: false }).then(() => null, (e: unknown) => e)) as ClientBundleFailed;
          };
          expect((await again("./widgets/reaches.ts")).details.join("\n")).toContain("pages/index.tsx is a page");
          expect((await again("./widgets/reaches.ts")).details.join("\n")).toContain("a module of shared may not reach it");
          expect((await again("./widgets/gone.ts")).details).toEqual(['client.config.ts: shared names "./widgets/gone.ts", and there is no such file']);
          expect(existsSync("public/assets") ? readdirSync("public/assets").filter((f) => f.startsWith("shared-")) : []).toEqual([]);
        },
      ),
    180_000,
  );

  // a compiler of the app's own, as svelte's is given: every .widget file as a module
  const plugin = `{ name: 'widget', setup(build: any) { build.onLoad({ filter: /\\.widget$/ }, async ({ path }: { path: string }) => ({ contents: 'export const mount = (el) => { el.textContent = ' + JSON.stringify('compiled:' + (await Bun.file(path).text()).trim()) + '; };', loader: 'js' })); build.onLoad({ filter: /\\.tsx$/ }, ({ path }: { path: string }) => { (globalThis as any).__borgoSeen ??= []; (globalThis as any).__borgoSeen.push(path); return undefined; }); } }`;
  const withWidget = (islands: boolean): Record<string, string> => {
    const tree = base(`export const client = { plugins: [${plugin}]${islands ? ", islands: true" : ""} };\n// ${islands}\n`, {
      "widgets/Clock.widget": "a-clock-in-another-language\n",
      "islands/Counter.tsx":
        "import { useEffect, useRef } from 'react';\nexport default function Counter() {\n  const host = useRef<HTMLDivElement>(null);\n  useEffect(() => { void import('../widgets/Clock.widget').then((m: any) => m.mount(host.current)); }, []);\n  return <div ref={host} />;\n}\n",
    });
    delete tree["client/widgets.ts"];
    tree["pages/index.tsx"] = tree["pages/index.tsx"]!.replace("export const scripts = ['widgets'];\n", "");
    return tree;
  };

  test(
    "islands: true compiles what an island imports with the plugins of client.config.ts, and shows them no page",
    () =>
      inDir(app(withWidget(true)), async () => {
        (globalThis as { __borgoSeen?: string[] }).__borgoSeen = [];
        const warn = spyOn(console, "warn").mockImplementation(() => {});
        try {
          await buildAssets(false);
          // no client/ and nothing said of it: the plugins have the islands to compile for
          expect(warn.mock.calls.map((call) => String(call[0])).some((line) => line.includes("client/ holds none"))).toBe(false);
        } finally {
          warn.mockRestore();
        }
        // the island's widget went through the plugin, into a chunk loaded when the island asks
        expect(holding("compiled:a-clock-in-another-language")).toHaveLength(1);
        const seen = ((globalThis as { __borgoSeen?: string[] }).__borgoSeen ?? []).map((p) => p.replaceAll("\\", "/"));
        expect(seen.some((p) => p.endsWith("/islands/Counter.tsx"))).toBe(true);
        expect(seen.filter((p) => p.includes("/pages/") || p.includes("/.borgo/"))).toEqual([]);
        // the page's loader is stripped by the pages' own transform, as without the option
        expect(holding("server-only-loader-text")).toEqual([]);
      }),
    180_000,
  );

  test(
    "without islands: true the plugins never meet the islands, as before",
    () =>
      inDir(app(withWidget(false)), async () => {
        (globalThis as { __borgoSeen?: string[] }).__borgoSeen = [];
        const warn = spyOn(console, "warn").mockImplementation(() => {});
        try {
          await buildAssets(false).catch(() => {});
        } finally {
          warn.mockRestore();
        }
        expect((globalThis as { __borgoSeen?: string[] }).__borgoSeen).toEqual([]);
        expect(existsSync("public/assets") ? holding("compiled:a-clock-in-another-language") : []).toEqual([]);
      }),
    180_000,
  );
});

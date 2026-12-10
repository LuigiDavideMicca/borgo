import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkClientConfig, packageOf, sharedRefusal } from "../src/client-config";
import { ClientBundleFailed, buildSharedModules } from "../src/client-entries";
import { buildAssets, readBuildClientEntries, readBuildInventory, readBuildOutputs, readModulePreloads } from "../src/build";

// The pages' bundle - the islands in it - and the entries of client/ are two
// bundles, and a package both import was two modules in the browser: a store
// an island wrote was not the store a Vue widget of client/ read. `shared` of
// client.config.ts builds such a package once, into a file both import.

// an app with react installed, so a real bundle of its pages can resolve
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const hasReact = existsSync(join(APP_HOST, "node_modules/react"));

describe("client.config.ts: shared", () => {
  test("a package as an import names it, with or without a scope or a subpath", () => {
    expect(checkClientConfig({ shared: ["@smart-state/core", "nanostores", "pkg/sub/path", "@scope/pkg/sub"] }).shared).toHaveLength(4);
    expect(packageOf("@scope/pkg/sub")).toBe("@scope/pkg");
    expect(packageOf("pkg/sub/path")).toBe("pkg");
  });

  test.each([
    [["./lib/store"], "is a package as an import names it"],
    [["@/lib/store"], "is a package as an import names it"],
    [["../store.ts"], "is a package as an import names it"],
    [["https://esm.sh/x"], "is a package as an import names it"],
    [["pkg/*"], "is a package as an import names it"],
    [["@scope"], "is a package as an import names it"],
    [[7], "is a package as an import names it"],
    [["react"], "the pages' bundle holds one copy of"],
    [["react-dom/client"], "is react-dom, which the pages' bundle holds one copy of"],
    [["react/jsx-runtime"], "is react, which"],
    [["borgo-framework"], "is borgo-framework, which"],
    [["borgo-framework/internal"], "is borgo-framework, which"],
    [["a", "b", "a"], 'shared names "a" twice'],
  ])("%j is refused: %s", (shared, message) => {
    expect(() => checkClientConfig({ shared })).toThrow(message);
  });

  test("anything but a list is refused, and the refusal of one name stands alone", () => {
    expect(() => checkClientConfig({ shared: "@smart-state/core" })).toThrow('shared is a list of packages: ["@smart-state/core"]');
    expect(sharedRefusal("@smart-state/core")).toBeNull();
    expect(sharedRefusal("React")).not.toBeNull();
  });
});

describe.skipIf(!hasReact)("a real build with a shared package", () => {
  const MARK = "one-store-for-every-bundle";
  const files = (config: string, extra: Record<string, string> = {}): Record<string, string> => ({
    // a store: the module state every importer must see one copy of
    "node_modules/tiny-store/package.json": JSON.stringify({ name: "tiny-store", version: "1.0.0", type: "module", exports: { ".": "./index.js", "./keys": "./keys.js" } }),
    "node_modules/tiny-store/index.js": `import { prefix } from "./prefix.js";\nconst stores = new Map();\nexport function store(key) { if (!stores.has(key)) stores.set(key, { key: prefix + key, value: 0 }); return stores.get(key); }\nexport default store;\n`,
    // what every importer of the store runs, so no bundle that holds the store is without it
    "node_modules/tiny-store/prefix.js": `export const prefix = "${MARK}:";\n`,
    "node_modules/tiny-store/keys.js": `import { store } from "./index.js";\nexport const counter = () => store("counter");\n`,
    // an adapter over it, as @smart-state/vue is over @smart-state/core: not shared itself
    "node_modules/tiny-adapter/package.json": JSON.stringify({ name: "tiny-adapter", version: "1.0.0", type: "module", exports: { ".": "./index.js" } }),
    "node_modules/tiny-adapter/index.js": `import { store } from "tiny-store";\nexport const adapted = (key) => ({ adapter: "tiny-adapter-marker", state: store(key) });\n`,
    "pages/index.tsx": "import { Island } from 'borgo-framework';\nexport const hydrate = false;\nexport const scripts = ['widgets'];\nexport default () => <main><Island name=\"Counter\" /></main>;\n",
    "islands/Counter.tsx": "import store from 'tiny-store';\nexport default function Counter() { return <button>{store('counter').value}</button>; }\n",
    "client/widgets.ts": "import { adapted } from 'tiny-adapter';\nimport { counter } from 'tiny-store/keys';\ndocument.body.dataset.count = String(adapted('counter').state.value + counter().value);\n",
    "client.config.ts": config,
    ...extra,
  });
  const app = (tree: Record<string, string>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-client-shared-"));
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
    }
  };
  const scripts = () => readdirSync("public/assets").filter((f) => f.endsWith(".js"));
  const holding = (text: string) => scripts().filter((f) => readFileSync(join("public/assets", f), "utf8").includes(text));

  test(
    "without shared, the islands and the entries each hold their own copy of the package",
    async () => {
      const dir = app(files("export const client = {};\n"));
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          // the module's own state, twice in the browser: the bug this option is for
          expect(holding(MARK).length).toBe(2);
          expect(scripts().some((f) => f.startsWith("shared-"))).toBe(false);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "with shared, the package is one file that the pages' bundle and the entries both import",
    async () => {
      const dir = app(files("export const client = { shared: ['tiny-store', 'tiny-store/keys'] };\n"));
      try {
        await inDir(dir, async () => {
          const result = await buildAssets(false);
          // one module holds the store, and it is a file of its own
          const holders = holding(MARK);
          expect(holders).toHaveLength(1);
          expect(holders[0]).toMatch(/^shared-[a-z0-9]+\.js$/);
          const sharedFiles = scripts().filter((f) => f.startsWith("shared-"));
          // "tiny-store" and "tiny-store/keys" are a file each, and what the two reach is held once between them
          const text = (f: string) => readFileSync(join("public/assets", f), "utf8");
          const importedBy = (code: string) => sharedFiles.filter((f) => code.includes(`"./${f}"`));

          // the island's side: imported by address, relative to /assets/, and no copy in the pages' bundle
          const pageBundles = result.assets.filter((a) => a.path.endsWith(".js")).map((a) => readFileSync(a.path, "utf8"));
          const fromPages = [...new Set(pageBundles.flatMap(importedBy))];
          expect(fromPages).toHaveLength(1);
          const storeFile = fromPages[0]!;
          expect(pageBundles.some((code) => code.includes(MARK))).toBe(false);

          // the entry's side: the adapter is bundled into the entry, and the store it imports is the same file
          const index = readBuildClientEntries();
          const entry = text(index.widgets!.js);
          expect(entry).toContain("tiny-adapter-marker");
          const fromEntry = importedBy(entry);
          expect(fromEntry).toContain(storeFile);
          expect(fromEntry).toHaveLength(2);
          const keysFile = fromEntry.find((f) => f !== storeFile)!;
          expect(entry).not.toContain(MARK);
          // one address from both bundles: /assets/<file>, so the browser loads one module
          expect(new URL(`./${storeFile}`, "https://app.test/assets/client-x.js").href).toBe(new URL(`./${storeFile}`, `https://app.test/assets/${index.widgets!.js}`).href);

          // a document that loads the entry preloads the shared files with it
          for (const file of [storeFile, keysFile]) expect(index.widgets!.preload).toContain(file);

          // recorded, pinned and precached like every other file of the build
          const inventory = readBuildInventory()!;
          const outputs = readBuildOutputs();
          const precache = JSON.parse(readFileSync("public/assets/precache.json", "utf8")) as { assets: string[] };
          for (const file of sharedFiles) {
            expect(inventory).toContain(file);
            expect(outputs.sizes.has(file)).toBe(true);
            expect(precache.assets).toContain(`/assets/${file}`);
            expect(existsSync(join("public/assets", `${file}.br`)) || existsSync(join("public/assets", `${file}.gz`))).toBe(true);
          }
          // the page's own preloads are names of files, the shared ones among them or none
          for (const name of [...readModulePreloads().entry, ...Object.values(readModulePreloads().pages).flat()]) expect(existsSync(join("public/assets", name))).toBe(true);

          // a second build of the same sources writes the same names, and leaves nothing behind
          const before = scripts().sort();
          await buildAssets(false);
          expect(scripts().sort()).toEqual(before);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test(
    "a dev build shares it too, and an edit elsewhere writes the same file again",
    async () => {
      const dir = app(files("export const client = { shared: ['tiny-store', 'tiny-store/keys'] };\n"));
      try {
        await inDir(dir, async () => {
          await buildAssets(true);
          // not minified, and with its source inline: every file that holds the store is a shared one
          expect(holding(MARK).length).toBeGreaterThan(0);
          expect(holding(MARK).every((f) => f.startsWith("shared-"))).toBe(true);
          // the islands' side names one of them, in whichever of its files the island landed
          const others = scripts().filter((f) => !f.startsWith("shared-")).map((f) => readFileSync(join("public/assets", f), "utf8"));
          expect(scripts().filter((f) => f.startsWith("shared-")).some((f) => others.some((code) => code.includes(`"./${f}"`)))).toBe(true);
          const before = scripts().filter((f) => f.startsWith("shared-")).sort();
          writeFileSync("client/widgets.ts", readFileSync("client/widgets.ts", "utf8") + "console.log('edited');\n");
          await buildAssets(true);
          expect(scripts().filter((f) => f.startsWith("shared-")).sort()).toEqual(before);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test(
    "a package the app does not have, and one that brings react, fail the build by name and write nothing",
    async () => {
      const dir = app(
        files("export const client = { shared: ['tiny-store'] };\n", {
          "node_modules/needs-react/package.json": JSON.stringify({ name: "needs-react", version: "1.0.0", type: "module", exports: { ".": "./index.js" } }),
          "node_modules/needs-react/index.js": `import { useState } from "react";\nexport const useThing = () => useState(0);\n`,
        }),
      );
      try {
        await inDir(dir, async () => {
          mkdirSync("public/assets", { recursive: true });
          const define = { "process.env.NODE_ENV": '"production"' };
          const missing = await buildSharedModules(["not-installed/sub"], { dev: false, outDir: "public/assets", define, sourceMaps: false }).then(() => null, (e: unknown) => e);
          expect(missing).toBeInstanceOf(ClientBundleFailed);
          expect((missing as ClientBundleFailed).details).toEqual(['client.config.ts: shared names "not-installed/sub", which this app cannot import - bun add not-installed']);
          const withReact = await buildSharedModules(["needs-react"], { dev: false, outDir: "public/assets", define, sourceMaps: false }).then(() => null, (e: unknown) => e);
          expect(withReact).toBeInstanceOf(ClientBundleFailed);
          expect((withReact as ClientBundleFailed).details[0]).toContain("a package of shared imports react (needs-react/index.js)");
          expect(readdirSync("public/assets").filter((f) => f.startsWith("shared-"))).toEqual([]);
          // and through the build: refused before the pages are bundled, nothing recorded
          writeFileSync("client.config.ts", "export const client = { shared: ['needs-react'] };\n// react inside\n");
          await expect(buildAssets(false)).rejects.toBeInstanceOf(ClientBundleFailed);
          expect(readdirSync("public/assets").filter((f) => f.startsWith("shared-"))).toEqual([]);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test(
    "a part of a shared package the config does not name fails the build, naming the import",
    async () => {
      // the entry imports tiny-store/keys, which imports the store's own module: bundled, a second store
      const dir = app(files("export const client = { shared: ['tiny-store'] };\n"));
      try {
        await inDir(dir, async () => {
          const error = await buildAssets(false).then(() => null, (e: unknown) => e);
          expect(error).toBeInstanceOf(ClientBundleFailed);
          expect((error as ClientBundleFailed).details).toEqual([
            'client/widgets.ts imports tiny-store/keys, a part of the shared package tiny-store that client.config.ts does not name - add "tiny-store/keys" to shared, or it is bundled with a second copy of what tiny-store holds',
          ]);
          // nothing of the refused build is left, the pages' files and the shared ones included
          expect(existsSync("public/assets") ? scripts() : []).toEqual([]);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test(
    "shared with no entry in client/ builds nothing: there is nobody to share with",
    async () => {
      const tree = files("export const client = { shared: ['tiny-store'] };\n");
      delete tree["client/widgets.ts"];
      tree["pages/index.tsx"] = tree["pages/index.tsx"]!.replace("export const scripts = ['widgets'];\n", "");
      const dir = app(tree);
      try {
        await inDir(dir, async () => {
          await buildAssets(false);
          expect(scripts().some((f) => f.startsWith("shared-"))).toBe(false);
          expect(holding(MARK)).toHaveLength(1);
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

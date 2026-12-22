import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildAssets } from "../src/build";

// A refused build leaves public/assets as the last one that worked left it:
// what a running site serves is still there, and nothing of the refused build
// stays behind under a name no record holds and no later build removes.

// an app with react installed, so a real bundle of its pages can resolve
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const hasReact = existsSync(join(APP_HOST, "node_modules/react"));

describe.skipIf(!hasReact)("after a refused build", () => {
  const write = (dir: string, files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
  };
  const inApp = async (files: Record<string, string>, body: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(APP_HOST, "borgo-failed-build-"));
    const cwd = process.cwd();
    try {
      write(dir, files);
      process.chdir(dir);
      await body(dir);
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const served = () => readdirSync("public/assets").sort();
  const refusal = () => buildAssets(false).then(() => null, (e: unknown) => e);

  test(
    "the stylesheet and the search index it had written are gone",
    async () => {
      await inApp(
        {
          "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
          "style.scss": "body { color: red; }\n",
          "content.ts": 'import { defineContent } from "borgo-framework";\nexport const content = defineContent({ collections: { notes: { dir: "notes", search: true } } });\n',
          "notes/one.md": "# One\n\nfirst\n",
        },
        async (dir) => {
          await buildAssets(false);
          const good = served();
          expect(good.some((f) => f.startsWith("search-notes-"))).toBe(true);
          write(dir, { "style.scss": "body { color: blue; }\n", "notes/one.md": "# One\n\nsecond\n", "pages/index.tsx": "export default () => <h1>hi</h2>;\n" });
          expect(await refusal()).not.toBeNull();
          expect(served()).toEqual(good);
          // and the next build that works sweeps as if the refused one never ran
          write(dir, { "pages/index.tsx": "export default () => <h1>hi</h1>;\n" });
          await buildAssets(false);
          expect(served().filter((f) => /^style-.*\.css$/.test(f))).toHaveLength(1);
          expect(served().filter((f) => /^search-notes-.*\.json$/.test(f))).toHaveLength(1);
        },
      );
    },
    120_000,
  );

  test(
    "the shared files the last build serves are still there",
    async () => {
      const store = "const stores = new Map();\nexport const store = (key) => { if (!stores.has(key)) stores.set(key, { key }); return stores.get(key); };\n";
      await inApp(
        {
          "node_modules/tiny-store/package.json": JSON.stringify({ name: "tiny-store", version: "1.0.0", type: "module", exports: "./index.js" }),
          "node_modules/tiny-store/index.js": store,
          "node_modules/tiny-hooks/package.json": JSON.stringify({ name: "tiny-hooks", version: "1.0.0", type: "module", exports: "./index.js" }),
          "node_modules/tiny-hooks/index.js": "export const tiny = 'no react yet';\n",
          "pages/index.tsx": "export const hydrate = false;\nexport const scripts = ['widgets'];\nexport default () => <h1>hi</h1>;\n",
          "client/widgets.ts": "import { store } from 'tiny-store';\ndocument.title = store('a').key;\n",
          "client.config.ts": "export const client = { shared: ['tiny-store', 'tiny-hooks'] };\n",
        },
        async (dir) => {
          await buildAssets(false);
          const good = served();
          expect(good.some((f) => /^shared-.*\.js$/.test(f))).toBe(true);
          // refused: tiny-hooks needs react, which the pages' bundle holds
          write(dir, { "node_modules/tiny-hooks/index.js": "import { useState } from 'react';\nexport const tiny = () => useState(0);\n" });
          expect(await refusal()).not.toBeNull();
          expect(served()).toEqual(good);
        },
      );
    },
    120_000,
  );
});

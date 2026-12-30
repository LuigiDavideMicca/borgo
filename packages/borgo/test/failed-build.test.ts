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

// ctrl-c, a stopped container: no catch runs there, and what the bundler had
// written was under names no record holds, so no later build removed it
describe.skipIf(!hasReact)("after a build stopped halfway", () => {
  test.each([
    ["when the bundler has written", "now.length > had.length"],
    ["when the files are being compressed", "now.some((f) => f.endsWith('.js.gz') && !had.includes(f))"],
  ])(
    "%s, public/assets holds the files of the last one that worked, and what the app put there",
    async (_, reached) => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-stopped-build-"));
      try {
        mkdirSync(join(dir, "pages"), { recursive: true });
        const page = (text: string) => writeFileSync(join(dir, "pages/index.tsx"), `export default () => <h1>${text}</h1>;\n`);
        const run = (script: string) => {
          const build = JSON.stringify(new URL("../src/build.ts", import.meta.url).href);
          const proc = Bun.spawnSync([process.execPath, "-e", `const { buildAssets } = await import(${build}); ${script}`], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
          return proc.exitCode;
        };
        page("one");
        expect(run("await buildAssets(false);")).toBe(0);
        // precache.json is written over by every build, under the one name
        const files = () => readdirSync(join(dir, "public/assets")).filter((f) => !f.startsWith("precache.json")).sort();
        let good = files();
        // the app adds a file of its own meanwhile
        const stop = () => run(
          `const fs = await import("node:fs"); const had = fs.readdirSync("public/assets");` +
            `setInterval(() => { const now = fs.readdirSync("public/assets"); if (!(${reached})) return; fs.writeFileSync("public/assets/mine.js", ""); process.exit(130); }, 1);` +
            `await buildAssets(false); process.exit(0);`,
        );
        // a busy machine may finish the build between two looks: that one was
        // not stopped, and the next is
        let stopped: number | null = 0;
        for (let i = 0; stopped === 0 && i < 8; i++) {
          page(`two ${i}`);
          stopped = stop();
          if (stopped === 0) good = files();
        }
        expect(stopped).toBe(130);
        expect(files()).toEqual([...good, "mine.js"].sort());
        page("three");
        expect(run("await buildAssets(false);")).toBe(0);
        expect(files()).toHaveLength(good.length + 1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

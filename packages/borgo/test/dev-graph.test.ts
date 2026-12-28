import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { entryFiles, frameVendors, mixedFrames, readVendors, returningNames, vendorSource, writeVendors, type DevMeta } from "../src/dev-graph";

const dirs: string[] = [];
const folder = (files: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-dev-graph-"));
  dirs.push(dir);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const imports = (...to: [string, string?][]) => ({ imports: to.map(([path, original]) => ({ path, kind: "import-statement", original })) });
const REACT = "../../node_modules/react/index.js";
const META = (together: boolean): DevMeta => ({
  inputs: {
    ".borgo/dev-frames.ts": imports(["pages/_layout.tsx", "../pages/_layout"]),
    "pages/_layout.tsx": { imports: [...imports([REACT, "react"], ["components/Nav.tsx", "../components/Nav"], ["node_modules/clsx/index.js", "clsx"]).imports, { path: "pages/lazy.tsx", kind: "dynamic-import", original: "./lazy" }] },
    "components/Nav.tsx": imports([REACT, "react"]),
    "pages/lazy.tsx": imports(["node_modules/chart/index.js", "chart"]),
    [REACT]: imports(),
    "node_modules/clsx/index.js": imports(),
    "node_modules/chart/index.js": imports(),
  },
  outputs: together
    ? { "./client-a.js": { inputs: { "pages/_layout.tsx": {}, "components/Nav.tsx": {}, [REACT]: {} }, imports: [] } }
    : { "./client-a.js": { inputs: { "pages/_layout.tsx": {}, "components/Nav.tsx": {} }, imports: [] }, "./client-b.js": { inputs: { [REACT]: {}, "node_modules/clsx/index.js": {} }, imports: [] } },
});

describe("what the frames share a file with", () => {
  test("a module that is not the app's beside a layout is one that would run twice", () => {
    expect(mixedFrames(META(true))).toEqual(["client-a.js"]);
    expect(mixedFrames(META(false))).toEqual([]);
  });

  test("the vendors are what the app's own files take, by name - all of it for a default - and nothing behind an import()", () => {
    const root = folder({
      "pages/_layout.tsx": 'import { useState } from "react";\nimport clsx from "clsx";\nimport Nav from "../components/Nav";\nexport default () => <Nav a={useState} b={clsx} />;\n',
      "components/Nav.tsx": 'import { useMemo } from "react";\nexport default () => useMemo(() => 1, []);\n',
    });
    expect(frameVendors(META(true), root)).toEqual([
      { path: REACT, names: ["useMemo", "useState"] },
      { path: "node_modules/clsx/index.js", names: ["*"] },
    ]);
  });

  test("a file that cannot be read gives the whole module, never a name missed", () => {
    expect(frameVendors(META(true), folder()).every((one) => one.names.join() === "*")).toBe(true);
  });

  test("the entry names each by where it is, and one uninstalled since is left out", () => {
    const root = folder({ "node_modules/a/index.js": "", ".borgo/x": "" });
    writeVendors(join(root, ".borgo"), [
      { path: "node_modules/a/index.js", names: ["b", "default"] },
      { path: "node_modules/gone/index.js", names: ["*"] },
    ]);
    const held = readVendors(join(root, ".borgo"), root);
    expect(held.map((one) => one.path)).toEqual(["node_modules/a/index.js"]);
    expect(vendorSource(held, root)).toContain(`export { b as m0_0, default as m0_1 } from ${JSON.stringify(join(root, "node_modules/a/index.js").replaceAll("\\", "/"))};`);
    writeFileSync(join(root, ".borgo/dev-vendor.json"), "{ not json");
    expect(readVendors(join(root, ".borgo"), root)).toEqual([]);
    expect(vendorSource([])).toContain("export {};");
  });
});

describe("what client.js runs by itself", () => {
  test("its language table and what that imports, not the frames, nor a module only they reach", () => {
    const meta: DevMeta = {
      inputs: {
        ".borgo/client.tsx": imports([".borgo/client-routes.gen.ts"], [".borgo/islands.gen.ts"], ["i18n.ts"], [REACT]),
        ".borgo/client-routes.gen.ts": imports(["pages/_layout.tsx"], ["lib/both.ts"]),
        ".borgo/islands.gen.ts": imports(["islands/Tick.tsx"]),
        "pages/_layout.tsx": imports(["lib/both.ts"], ["lib/layout.ts"]),
        "islands/Tick.tsx": imports(),
        "i18n.ts": imports(["lib/both.ts"]),
        "lib/both.ts": imports(),
        "lib/layout.ts": imports(),
        [REACT]: imports(),
      },
      outputs: {},
    };
    expect(entryFiles(meta)).toEqual([".borgo/client.tsx", "i18n.ts", "lib/both.ts"]);
  });
});

describe("a name the session has seen", () => {
  const build = (dir: string, session: string, files: Record<string, string>, now: number) => {
    const { renames, save } = returningNames(dir, session, new Map(Object.entries(files)), now);
    save();
    return Object.fromEntries(renames);
  };

  test("comes back under another, and so does what names it - each time another", () => {
    const dir = folder();
    expect(build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"', "z-1.js": "" }, 1)).toEqual({});
    expect(build(dir, "s", { "a-2.js": "", "page-2.js": 'from "./a-2.js"', "z-1.js": "" }, 2)).toEqual({});
    const back = build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"', "z-1.js": "" }, 3);
    expect(Object.keys(back).sort()).toEqual(["a-1.js", "page-1.js"]);
    // unchanged: the same names as the build before, not new ones
    expect(build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"', "z-1.js": "" }, 4)).toEqual(back);
    build(dir, "s", { "a-2.js": "", "page-2.js": 'from "./a-2.js"', "z-1.js": "" }, 5);
    const again = build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"', "z-1.js": "" }, 6);
    expect(again["a-1.js"]).not.toBe(back["a-1.js"]);
  });

  test("a file that never left, and now names one that did, moves with it", () => {
    const dir = folder();
    build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"' }, 1);
    build(dir, "s", { "page-1.js": 'from "./a-1.js"' }, 2);
    expect(Object.keys(build(dir, "s", { "a-1.js": "", "page-1.js": 'from "./a-1.js"' }, 3)).sort()).toEqual(["a-1.js", "page-1.js"]);
  });

  test("another session starts with every name free, and a record that cannot be read is an empty one", () => {
    const dir = folder();
    build(dir, "s", { "a-1.js": "" }, 1);
    build(dir, "s", { "a-2.js": "" }, 2);
    expect(build(dir, "t", { "a-1.js": "" }, 3)).toEqual({});
    writeFileSync(join(dir, "dev-names.json"), "nope");
    expect(build(dir, "t", { "a-1.js": "" }, 4)).toEqual({});
    expect(JSON.parse(readFileSync(join(dir, "dev-names.json"), "utf8")).now).toEqual(["a-1.js"]);
  });
});

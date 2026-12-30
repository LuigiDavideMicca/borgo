import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appVendors, entryFiles, libraryEra, libraryHomes, mixedFiles, mixedFrames, readVendors, returningNames, vendorSource, vendorsAsked, writeVendors, type DevMeta } from "../src/dev-graph";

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

  test("the vendors are what the app's own files take, by name, and nothing behind an import()", () => {
    const root = folder({
      "pages/_layout.tsx": 'import { useState } from "react";\nimport clsx from "clsx";\nimport Nav from "../components/Nav";\nexport default () => <Nav a={useState} b={clsx} />;\n',
      "components/Nav.tsx": 'import { useMemo } from "react";\nexport default () => useMemo(() => 1, []);\n',
      "pages/lazy.tsx": 'import Chart, { line as l } from "chart";\nimport * as all from "chart";\nexport default [Chart, l, all];\n',
    });
    expect(appVendors(META(true), root)).toEqual([
      { path: REACT, names: ["useMemo", "useState"] },
      { path: "node_modules/chart/index.js", names: ["*"] },
      { path: "node_modules/clsx/index.js", names: ["default"] },
    ]);
  });

  test("a file of routes, which names borgo-framework/server, is one call of api() in the bundle", () => {
    const root = folder({ "api/notes.ts": 'import { route } from "borgo-framework/server";\nexport const x = route("GET /api/x", { handler: () => 1 });\n' });
    const index = "../packages/borgo/src/index.ts";
    const imports = [{ path: index, kind: "import-statement", original: "borgo-framework" }];
    expect(appVendors({ inputs: { "api/notes.ts": { imports }, [index]: { imports: [] } }, outputs: {} } as unknown as DevMeta, root)).toEqual([{ path: index, names: ["api"] }]);
  });

  test("a file that cannot be read gives the whole module, never a name missed", () => {
    expect(appVendors(META(true), folder()).every((one) => one.names.join() === "*")).toBe(true);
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

describe("a library runs once in a page", () => {
  const LIB = "node_modules/lib/index.js";
  const app = (...outputs: [string, string[], string?][]): DevMeta => ({
    inputs: { "pages/a.tsx": imports([LIB, "lib"]), [LIB]: imports() },
    outputs: Object.fromEntries(outputs.map(([name, files, entryPoint]) => [name, { inputs: Object.fromEntries(files.map((file) => [file, {}])), imports: [], entryPoint }])),
  });

  test("a page's file with a library in it is asked for again, once, and not again where no bundle took it", () => {
    const root = folder({ "pages/a.tsx": 'import { one } from "lib";\nexport default one;\n', [LIB]: "", ".borgo/x": "" });
    const gen = join(root, ".borgo");
    const mixed = app(["./a-1.js", ["pages/a.tsx", LIB], "pages/a.tsx"]);
    expect(mixedFiles(mixed)).toEqual(["a-1.js"]);
    // client.js runs once whatever is in it
    expect(mixedFiles(app(["./client.js", ["i18n.ts", LIB], ".borgo/client.tsx"]))).toEqual([]);
    const asked = vendorsAsked(mixed, gen, root)!;
    expect(asked).toEqual([{ path: LIB, names: ["one"] }]);
    writeVendors(gen, asked);
    expect(vendorsAsked(mixed, gen, root)).toBeNull();
    writeVendors(gen, [], asked);
    expect(vendorsAsked(mixed, gen, root)).toBeNull();
    expect(vendorsAsked(app(["./a-1.js", ["pages/a.tsx"]], ["./l-1.js", [LIB]]), gen, root)).toBeNull();
  });

  test("an era ends when a library is in another file, whatever came between, and not when one comes or goes", () => {
    const gen = folder();
    const first = libraryEra(gen, "s", { react: "r-1.js", lib: "l-1.js" });
    expect(libraryEra(gen, "s", { react: "r-1.js" })).toBe(first);
    expect(libraryEra(gen, "s", { react: "r-1.js", late: "x-1.js" })).toBe(first);
    expect(libraryEra(gen, "s", { react: "r-1.js", lib: "l-1.js" })).toBe(first);
    // gone, then back somewhere else: a page of this era may have run the first
    libraryEra(gen, "s", { react: "r-1.js" });
    const second = libraryEra(gen, "s", { react: "r-1.js", lib: "l-2.js" });
    expect(second).not.toBe(first);
    // taken back: neither the first era, whose pages are not all gone, nor the second
    const third = libraryEra(gen, "s", { react: "r-1.js", lib: "l-1.js" });
    expect([first, second]).not.toContain(third);
    expect(libraryEra(gen, "t", { react: "r-1.js", lib: "l-1.js" })).not.toBe(third);
    writeFileSync(join(gen, "dev-homes.json"), "nope");
    expect(libraryEra(gen, "t", {})).toBeString();
  });

  test("the homes are of libraries alone, by the names they are served under, and not of what only the bundler opens", () => {
    const meta = app(["./a-1.js", ["pages/a.tsx", ".borgo/x.ts"]], ["./l-1.js", [LIB, "node_modules/lib/style.css"]], ["./dev-vendor.js", ["node_modules/idle/index.js"]]);
    expect(libraryHomes(meta, (file) => file.replace("1", "2"))).toEqual({ [LIB]: "l-2.js" });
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

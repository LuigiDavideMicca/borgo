// What the two client entries make the browser download, asked of the bundler
// itself: a branch that stops folding, or an import that ties two modules
// together, changes nothing a page shows and is paid by every visitor.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const SRC = join(import.meta.dir, "..", "src").replaceAll("\\", "/");
const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { sideEffects?: boolean };
const react = 'import { Component, createElement } from "react"; import { flushSync } from "react-dom"; import { hydrateRoot } from "react-dom/client";';

let dir: string;
// entry name -> the text of it and of all it imports statically
let ships: Record<string, string>;

beforeAll(async () => {
  dir = mkdtempSync(join(import.meta.dir, ".bundle-"));
  writeFileSync(join(dir, "page.ts"), `${react} import { mount } from "${SRC}/runtime"; mount({ createElement, hydrateRoot, Component, flushSync, routes: [], notFound: null });`);
  writeFileSync(join(dir, "islands.ts"), `${react} import { mountIslands } from "${SRC}/runtime"; mountIslands({ createElement, hydrateRoot, islands: {} });`);
  const built = await Bun.build({
    entrypoints: [join(dir, "page.ts"), join(dir, "islands.ts")],
    splitting: true,
    minify: true,
    metafile: true,
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.BORGO_STATIC": '"0"' },
  });
  const text = new Map<string, string>();
  for (const output of built.outputs) text.set(basename(output.path), await output.text());
  const graph = new Map(Object.entries(built.metafile!.outputs).map(([path, o]) => [basename(path), o.imports]));
  const all = (name: string, seen = new Set<string>()): string => {
    if (seen.has(name)) return "";
    seen.add(name);
    const below = (graph.get(name) ?? []).filter((i) => i.kind === "import-statement").map((i) => all(basename(i.path), seen));
    return [text.get(name) ?? "", ...below].join("\n");
  };
  ships = { page: all("page.js"), islands: all("islands.js") };
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the client entries of a production build", () => {
  test("hold nothing of the dev channel", () => {
    expect(ships.page).toContain("borgo:scroll:");
    for (const said of ["borgo:devstamp", "/__borgo/dev", "unhandled rejection"]) expect(ships.page).not.toContain(said);
    // nor of the error overlay: its panel, its buttons, the doors they knock on
    for (const entry of ["page", "islands"]) {
      for (const said of ["data-borgo-open", "data-borgo-copy", "X-Borgo-Dev", "errors.json", "copy for an agent", "open in editor", ".borgo-ov"]) {
        expect(ships[entry]).not.toContain(said);
      }
    }
  });

  // the bundler follows a name through a list of exports to the module that
  // holds it only where package.json says the modules have no side effects
  test.if(pkg.sideEffects === false)("a page of islands does not ship the navigation, nor a page without messages t()", () => {
    expect(ships.islands).toContain("data-borgo-island");
    for (const said of ["borgo:scroll:", "data-borgo-native", "borgo-announcer"]) expect(ships.islands).not.toContain(said);
    for (const entry of ["page", "islands"]) expect(ships[entry]).not.toContain("PluralRules");
  });
});

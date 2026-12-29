// A second react among the packages of an app, as each way of installing
// leaves it: borgo doctor and the start say who has it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkReactCopies } from "../src/doctor";
import { copiesSaid, reactCopies } from "../src/react-copies";

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
// packages by folder, and links to them
function app(packages: string[], links: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "borgo-copies-"));
  made.push(root);
  for (const one of packages) {
    mkdirSync(join(root, "node_modules", one), { recursive: true });
    writeFileSync(join(root, "node_modules", one, "package.json"), "{}");
  }
  for (const [from, to] of Object.entries(links)) {
    mkdirSync(dirname(join(root, "node_modules", from)), { recursive: true });
    symlinkSync(join(root, "node_modules", to), join(root, "node_modules", from), "junction");
  }
  return root;
}
describe("who has a react of their own", () => {
  test("nobody", () => {
    expect(reactCopies(app(["react", "react-dom", "@mail/kit"]))).toEqual([]);
    expect(reactCopies(app([]))).toEqual([]);
    // one that was installed once and that nobody is given any more is no copy
    expect(reactCopies(app([".bun/react@19.3.1/node_modules/react", ".bun/react@18.0.0/node_modules/react", ".bun/kit@1.0.0/node_modules/kit"], { react: ".bun/react@19.3.1/node_modules/react", kit: ".bun/kit@1.0.0/node_modules/kit", ".bun/kit@1.0.0/node_modules/react": ".bun/react@19.3.1/node_modules/react" }))).toEqual([]);
  });
  test("a package with its own folder, at any depth", () => {
    expect(reactCopies(app(["react", "old", "old/node_modules/react", "@mail/kit", "@mail/kit/node_modules/inner/node_modules/react"]))).toEqual(["inner", "old"]);
  });
  test("a package of a store of bun's or pnpm's, and one it is given", () => {
    for (const store of [".bun", ".pnpm"]) {
      const at = (name: string) => `${store}/${name.replace("/", "+")}@1.0.0/node_modules`;
      const root = app([`${at("react")}/react`, `${store}/react@0.9.0/node_modules/react`, `${at("@mail/kit")}/@mail/kit`, `${at("inner")}/inner`], {
        react: `${at("react")}/react`, "@mail/kit": `${at("@mail/kit")}/@mail/kit`,
        [`${at("@mail/kit")}/react`]: `${at("react")}/react`, [`${at("@mail/kit")}/inner`]: `${at("inner")}/inner`, [`${at("inner")}/react`]: `${store}/react@0.9.0/node_modules/react`,
        // (what goes round in a circle is looked at once)
        [`${at("inner")}/@mail/kit`]: `${at("@mail/kit")}/@mail/kit`,
      });
      expect(reactCopies(root)).toEqual(["inner"]);
    }
  });
});
describe("borgo doctor", () => {
  const env = (files: Record<string, string>) => ({ exists: (path: string) => path === "package.json" || path === "node_modules" || path in files, resolve: () => "x", readFile: (path: string) => files[path] ?? null, listDir: () => ["pages", "node_modules", ".borgo"], listTree: (dir: string) => Object.keys(files).filter((file) => file.startsWith(`${dir}/`)).map((file) => file.slice(dir.length + 1)) }) as never;
  const asks = (name: string) => env({ "pages/index.tsx": `import { x } from "borgo-framework/${name}";` });
  test("says it of an app that asks about its visitor, and of no other", () => {
    for (const name of ["permissions", "keep", "cache"]) {
      const said = checkReactCopies(asks(name), () => ["old"])!;
      expect([said.ok, said.detail]).toEqual([false, copiesSaid(["old"])]);
      expect(said.fix).toContain("overrides");
      expect(checkReactCopies(asks(name), () => [])).toBeNull();
    }
    expect(checkReactCopies(asks("boundary"), () => ["old"])).toBeNull();
    expect(checkReactCopies(env({ "node_modules/x/a.ts": `"borgo-framework/keep"` }), () => ["old"])).toBeNull();
  });
  test("names five, and how many more", () => {
    expect(copiesSaid(["a"])).toStartWith("a has a react of their own");
    expect(copiesSaid(["a", "b", "c", "d", "e", "f", "g"])).toStartWith("a, b, c, d, e and 2 more have a react of their own");
  });
});

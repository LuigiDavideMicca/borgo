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
// packages by folder, each with what it depends on, and links to them
function put(packages: Record<string, string[]>, links: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "borgo-copies-"));
  made.push(root);
  for (const [one, needs] of Object.entries(packages)) {
    mkdirSync(join(root, one), { recursive: true });
    writeFileSync(join(root, one, "package.json"), JSON.stringify({ [one.length % 2 ? "dependencies" : "peerDependencies"]: Object.fromEntries(needs.map((name) => [name, "*"])) }));
  }
  for (const [from, to] of Object.entries(links)) {
    mkdirSync(dirname(join(root, from)), { recursive: true });
    symlinkSync(join(root, to), join(root, from), "junction");
  }
  return root;
}
const nm = "node_modules";
describe("who has a react of their own", () => {
  test("nobody", () => {
    expect(reactCopies(put({ "": ["react", "react-dom", "@mail/kit"], [`${nm}/react`]: [], [`${nm}/react-dom`]: ["react"], [`${nm}/@mail/kit`]: ["react"] }))).toEqual([]);
    expect(reactCopies(put({}))).toEqual([]);
    expect(reactCopies(put({ "": ["gone", "react"], [`${nm}/react`]: [] }))).toEqual([]);
    // what lies there and that the app does not depend on is no copy of its own
    expect(reactCopies(put({ "": ["react"], [`${nm}/react`]: [], [`${nm}/old`]: ["react"], [`${nm}/old/${nm}/react`]: [] }))).toEqual([]);
  });
  test("a list of packages that are not there is not gone through to its end", () => {
    const gone = Array.from({ length: 3_000 }, (_, i) => `gone-${i}`);
    const app = (missing: string[]) => put({ "": ["react", ...missing, "old"], [`${nm}/react`]: [], [`${nm}/old`]: ["react"], [`${nm}/old/${nm}/react`]: [] });
    expect(reactCopies(app(gone.slice(0, 1_000)))).toEqual(["old"]);
    expect(reactCopies(app(gone))).toEqual([]);
  });
  test("a package with its own folder, at any depth", () => {
    expect(reactCopies(put({
      "": ["react", "old", "@mail/kit"], [`${nm}/react`]: [], [`${nm}/old`]: ["react"], [`${nm}/old/${nm}/react`]: [],
      [`${nm}/@mail/kit`]: ["inner"], [`${nm}/@mail/kit/${nm}/inner`]: ["react", "@mail/kit"], [`${nm}/@mail/kit/${nm}/inner/${nm}/react`]: [],
    }))).toEqual(["inner", "old"]);
  });
  test("a package of a store of bun's or pnpm's, and one it is given", () => {
    for (const store of [".bun", ".pnpm"]) {
      const at = (name: string) => `${nm}/${store}/${name.replace("/", "+")}@1.0.0/${nm}`;
      expect(reactCopies(put({
        "": ["react", "@mail/kit"], [`${at("react")}/react`]: [], [`${nm}/${store}/react@0.9.0/${nm}/react`]: [], [`${at("@mail/kit")}/@mail/kit`]: ["react", "inner"], [`${at("inner")}/inner`]: ["react", "@mail/kit"],
      }, {
        [`${nm}/react`]: `${at("react")}/react`, [`${nm}/@mail/kit`]: `${at("@mail/kit")}/@mail/kit`,
        [`${at("@mail/kit")}/react`]: `${at("react")}/react`, [`${at("@mail/kit")}/inner`]: `${at("inner")}/inner`, [`${at("inner")}/react`]: `${nm}/${store}/react@0.9.0/${nm}/react`,
        [`${at("inner")}/@mail/kit`]: `${at("@mail/kit")}/@mail/kit`,
      }))).toEqual(["inner"]);
    }
  });
  test("an app of a workspace, whose packages are at the top of it", () => {
    const top = { [`${nm}/react`]: [], [`${nm}/kit`]: ["react"], [`${nm}/kit/${nm}/react`]: [], "packages/ui": ["react"] };
    expect(reactCopies(join(put({ ...top, "apps/web": ["react", "kit"] }), "apps/web"))).toEqual(["kit"]);
    // the app has one, and what it depends on is given the one at the top
    const own = put({ ...top, "apps/web": ["react", "kit", "@app/ui"], [`apps/web/${nm}/react`]: [], [`${nm}/plain`]: ["react"] }, { [`${nm}/@app/ui`]: "packages/ui" });
    expect(reactCopies(join(own, "apps/web"))).toEqual(["@app/ui", "kit"]);
    // the other app's are not this one's
    expect(reactCopies(join(put({ ...top, "apps/web": ["react"], "apps/mail": ["kit"] }), "apps/web"))).toEqual([]);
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

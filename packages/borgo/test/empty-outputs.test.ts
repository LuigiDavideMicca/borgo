// A script of no bytes in a bundle: gone when nothing names it, a module that says nothing when something does.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dropEmptyScripts } from "../src/empty-outputs";

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const bundle = (files: Record<string, string>, entries: string[], imports: Record<string, string[]> = {}, success = true) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-empty-out-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return {
    dir,
    success,
    outputs: Object.keys(files).map((name) => ({ path: join(dir, name), kind: name.endsWith(".map") ? "sourcemap" : entries.includes(name) ? "entry-point" : "chunk" })),
    metafile: { outputs: Object.fromEntries(Object.keys(files).filter((name) => name.endsWith(".js")).map((name) => [`./${name}`, { imports: (imports[name] ?? []).map((path) => ({ path: `./${path}`, kind: "import-statement" })) }])) },
  };
};
const names = (built: ReturnType<typeof bundle>) => built.outputs.map((one) => one.path.slice(built.dir.length + 1));

describe("a script of no bytes", () => {
  test("goes, with its map and what the graph says of it, when no script names it", async () => {
    const built = await dropEmptyScripts(bundle({ "client-a.js": "1", "client-b.js": "", "client-b.js.map": "{}", "style-c.css": "" }, ["client-a.js"], { "client-a.js": ["client-b.js", "client-z.js"] }));
    expect(names(built)).toEqual(["client-a.js", "style-c.css"]);
    expect(existsSync(join(built.dir, "client-b.js"))).toBe(false);
    expect(existsSync(join(built.dir, "client-b.js.map"))).toBe(false);
    expect(built.metafile.outputs).toEqual({ "./client-a.js": { imports: [{ path: "./client-z.js", kind: "import-statement" }] } });
  });
  test("stays, and is a module that says nothing, when one does or it is an entry", async () => {
    const built = await dropEmptyScripts(bundle({ "client-a.js": 'import"./client-b.js";', "client-b.js": "", "blank-c.js": "" }, ["client-a.js", "blank-c.js"], { "client-a.js": ["client-b.js"] }));
    expect(names(built)).toEqual(["client-a.js", "client-b.js", "blank-c.js"]);
    for (const name of ["client-b.js", "blank-c.js"]) expect(readFileSync(join(built.dir, name), "utf8")).toBe("export {};\n");
    expect(Object.keys(built.metafile.outputs)).toHaveLength(3);
  });
  test("is left where the bundle failed", async () => {
    const built = await dropEmptyScripts(bundle({ "client-b.js": "" }, [], {}, false));
    expect(names(built)).toEqual(["client-b.js"]);
  });
});

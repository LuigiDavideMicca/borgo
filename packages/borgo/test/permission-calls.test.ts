// What the build refuses in a question to borgo-framework/permissions, and
// what it lets by: a promise is truthy, and tsc says nothing of it.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSync } from "oxc-parser";
import { appPermissionMistakes, permissionMistakes } from "../src/permission-calls";
import { guardedDirective, staleGuards } from "../src/route-attributes";

const head = `import { can, canEach, denied, requires, can as may } from "borgo-framework/permissions";\nimport * as perms from "borgo-framework/permissions";\n`;
const said = (body: string, top = head) => permissionMistakes("pages/x.tsx", top + body, parseSync as never).map((m) => m.said);
const inside = (body: string) => said(`export async function loader({ rows }: any) {\n${body}\n}`);

describe("refused", () => {
  for (const [name, body] of Object.entries({
    "a condition": `if (can("a")) return secret;`,
    "a negation": `if (!can("a")) return no;`,
    "under another name": `if (!may("a")) return no;`,
    "through the namespace": `if (!perms.can("a")) return no;`,
    "a ternary's test": `return can("a") ? secret : null;`,
    "the left of an &&": `return can("a") && secret;`,
    "the left of an ||": `return can("a") || other;`,
    "a comparison": `return can("a") === true;`,
    "kept in a variable": `const ok = can("a"); if (ok) return secret;`,
    "in an object": `return { may: can("a") };`,
    "in a template": "return `${can('a')}`;",
    "handed to a function": `return show(can("a"));`,
    "in jsx": `return <p hidden={can("a")}>x</p>;`,
    "behind a cast": `if (can("a") as unknown as boolean) return secret;`,
    "behind an optional call": `if (can?.("a")) return secret;`,
    "after .then": `if (can("a").then((x) => x)) return secret;`,
    "a statement of denied": `denied("a");`,
    "a statement of denied, awaited": `await denied("a");`,
    "a statement in Promise.all": `await Promise.all([denied("a"), denied("b")]);`,
    "void": `void can("a");`,
    "a filter": `return rows.filter((r) => can("a", r.id));`,
    "a filter that awaits": `return rows.filter(async (r) => await can("a", r.id));`,
    "a filter with a body": `return rows.filter((r) => { return can("a", r.id); });`,
    "a filter, negated": `return rows.filter((r) => !can("a", r.id));`,
    "some": `return rows.some((r) => can("a", r.id));`,
    "every": `return rows.every((r) => can("a", r.id));`,
    "find": `return rows.find((r) => can("a", r.id));`,
    "forEach": `rows.forEach(async (r) => can("a", r.id));`,
    "a map nobody waits for": `const m = rows.map((r) => can("a", r.id)); return m;`,
    "a list nobody waits for": `const m = [can("a")]; return m;`,
    "a while": `while (can("a")) step();`,
    "requires inside a loader": `requires("a");`,
    "requires, awaited": `await requires("a");`,
    "canEach indexed": `return canEach("a", ids)[0];`,
    "canEach destructured": `const [a] = canEach("a", ids); return a;`,
    "canEach as one answer": `if (await canEach("a", ids)) return secret;`,
    "canEach as one answer, negated": `if (!(await canEach("a", ids))) return no;`,
    "canEach as one answer, before &&": `return (await canEach("a", ids)) && secret;`,
    "later": `setTimeout(() => can("a"), 10);`,
  }))
    test(name, () => expect(inside(body)).toHaveLength(name === "a statement in Promise.all" ? 2 : 1));

  test("as the module loads", () => {
    expect(said(`const open = await can("a");`)[0]).toContain("as the module loads");
    expect(said(`class A { static x = denied("a"); }`)).toHaveLength(1);
  });
  test("and it says where", () => {
    expect(permissionMistakes("pages/x.tsx", `${head}export const f = () => {\n  if (can("tasks.list")) x();\n};`, parseSync as never)[0]).toEqual({
      file: "pages/x.tsx",
      line: 4,
      column: 7,
      said: `can("tasks.list") is a promise here, and a promise is always truthy: write await can("tasks.list")`,
    });
  });
});

describe("let by", () => {
  for (const [name, body] of Object.entries({
    "awaited": `if (!(await can("a"))) return no;`,
    "awaited, in an object": `return { may: await can("a") };`,
    "awaited, in jsx": `return <p>{(await can("a")) ? secret : null}</p>;`,
    "awaited, cast": `return (await can("a")) as boolean;`,
    "returned": `return can("a");`,
    "returned by a branch": `return x ? can("a") : can("b");`,
    "returned after &&": `return x && can("a");`,
    "awaited after &&": `if (x && (await can("a"))) return secret;`,
    "a branch, awaited": `const ok = await (x ? can("a") : can("b")); return ok;`,
    "Promise.all": `const [a, b] = await Promise.all([can("a"), denied("b")]); return [a, b];`,
    "Promise.all of a map": `return Promise.all(rows.map((r) => can("a", r.id)));`,
    "Promise.all of a map that waits": `return Promise.all(rows.map(async (r) => ({ ...r, may: await can("a", r.id) })));`,
    "a spread": `return Promise.all([...rows.map((r) => can("a", r.id)), can("b")]);`,
    ".then, awaited": `return await can("a").then((x) => !x);`,
    "canEach": `const may = await canEach("a", ids); return rows.filter((_, i) => may[i]);`,
    "canEach, read": `if ((await canEach("a", ids)).every(Boolean)) return secret;`,
    "denied, read at once": `if (await denied("a")) return no;`,
    "a function that hands it on": `const ask = (id) => can("a", id); if (await ask(1)) return secret;`,
    "somebody else's can": `const can2 = { can: () => true }; if (can2.can("a")) return x;`,
  }))
    test(name, () => expect(inside(body)).toEqual([]));

  test("a guard, a page that names no question, and another module's can", () => {
    expect(said(`export const guard = requires("a", ({ params }) => params.id!);\nexport const both = [requires("a")];`)).toEqual([]);
    expect(said(`export default async () => { if (can("a")) x(); }`, `import { can } from "./mine";\n// borgo-framework/permissions\n`)).toEqual([]);
  });
});

const app = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "borgo-permission-calls-"));
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return root;
};

test("the app's sources are read, and not its tests, its api or what it installed", async () => {
  const wrong = `${head}export const f = async () => { if (can("a")) x(); };`;
  const root = app({ "pages/deep/x.tsx": wrong, "lib/may.ts": wrong, "test/x.ts": wrong, "pages/x.test.tsx": wrong, "node_modules/a/x.ts": wrong, "pages/node_modules/x.ts": wrong, ".borgo/x.ts": wrong, "pages/fine.tsx": "export default () => null" });
  try {
    expect((await appPermissionMistakes(root)).map((m) => m.file).sort()).toEqual(["lib/may.ts", "pages/deep/x.tsx"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a guard written since borgogen last ran is found, in the words the generated file has", () => {
  expect(guardedDirective("//borgo:route DELETE  /api/x/{id}   permit=Erase limit=5/1m on=id")).toBe("DELETE /api/x/{id} limit=5/1m on=id permit=Erase");
  for (const line of ["//borgo:route GET /api/x", "//borgo:route POST /api/x cross-site", "// borgo:route GET /api/x permit=A", "//borgo:routes GET /api/x permit=A"]) expect(guardedDirective(line)).toBe("");
  const root = app({
    "api/x.go": "package api\r\n//borgo:route DELETE /api/x/{id} permit=Erase on=id\r\n//borgo:route GET /api/y permit=List\r\n",
    "api/x_test.go": "//borgo:route GET /api/t permit=List\n",
    "api/borgo.gen.go": `borgo.ExpectAttributes("DELETE /api/x/{id} on=id permit=Erase")`,
  });
  try {
    expect(staleGuards(root)).toEqual([{ file: "api/x.go", line: 3, route: "GET /api/y permit=List" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("borgo check says both of the folder it is run in, whatever answers", async () => {
  const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><html lang=en><title>x</title><h1>x</h1></html>", { headers: { "Content-Type": "text/html" } }) });
  const run = async (files: Record<string, string>) => {
    const root = app(files);
    try {
      const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), "check", `http://127.0.0.1:${site.port}`, "--no-browser"], { cwd: root, stdout: "pipe", stderr: "pipe" });
      return { said: (await new Response(proc.stderr).text()) + (await new Response(proc.stdout).text()), code: await proc.exited };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    const wrong = await run({ "pages/x.tsx": `${head}export const loader = async () => { if (can("a")) x(); };`, "api/x.go": "//borgo:route GET /api/y permit=List\n", "api/borgo.gen.go": "" });
    expect(wrong.said).toContain("BORGO_E4158");
    expect(wrong.said).toContain("api/x.go:1 //borgo:route GET /api/y permit=List is not in api/borgo.gen.go");
    expect(wrong.said).toContain("2 errors in the sources");
    expect(wrong.code).toBe(1);
    expect((await run({ "pages/x.tsx": "export default () => null;" })).said).not.toContain("in the sources");
  } finally {
    site.stop(true);
  }
}, 60_000);

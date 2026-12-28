// What the build refuses in a question to borgo-framework/permissions, and
// what it lets by: a promise is truthy, and tsc says nothing of it.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSync } from "oxc-parser";
import { appPermissionMistakes, permissionMistakes } from "../src/permission-calls";
import { directivesOf, goTarget, guardedDirective, staleGuards } from "../src/route-attributes";
import table from "./fixtures/go-files.json";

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
    "handed to Boolean": `return Boolean(can("a"));`,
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
    "a map read as one yes": `const m = rows.map((r) => can("a", r.id)); if (m) return secret;`,
    "a list nobody reads": `const m = [can("a")]; return secret;`,
    "a while": `while (can("a")) step();`,
    "requires inside a loader": `requires("a");`,
    "requires, awaited": `await requires("a");`,
    "canEach indexed": `return canEach("a", ids)[0];`,
    "canEach destructured": `const [a] = canEach("a", ids); return a;`,
    "canEach as one answer": `if (await canEach("a", ids)) return secret;`,
    "canEach as one answer, negated": `if (!(await canEach("a", ids))) return no;`,
    "canEach as one answer, before &&": `return (await canEach("a", ids)) && secret;`,
    "later": `setTimeout(() => can("a"), 10);`,
    "Promise.all as one yes": `if (await Promise.all([can("a"), can("b")])) return secret;`,
    "Promise.all kept, as one yes": `const both = await Promise.all([can("a")]); if (!both) return no; return secret;`,
    "canEach kept, as one yes": `const all = await canEach("a", ids); return all ? secret : no;`,
    "an answer that is never read": `const no = await denied("a"); return secret;`,
    "a promise that is never read": `const no = denied("a"); return secret;`,
    "a function of its own": `const isAdmin = () => can("a"); if (!isAdmin()) return no;`,
    "a declared function of its own": `function isAdmin() { return can("a"); } if (isAdmin()) return secret;`,
    "an async function of its own": `const isAdmin = async () => { const x = 1; return await can("a"); }; if (!isAdmin()) return no;`,
    "a function that calls such a function": `const a = () => can("a"); const b = () => a(); if (b()) return secret;`,
    "a function of its own handed to filter": `const mine = (r) => can("a", r.id); return rows.filter(mine);`,
    "a filter that is no method": `return filter(rows, (r) => can("a", r.id));`,
    "a guard called in a loader, whose answer is dropped": `await requires("a")(ctx);`,
    "a guard called in a loader, read as a yes": `if (requires("a")(ctx)) return no;`,
    "forEach that throws": `rows.forEach(async (r) => { if (!(await can("a", r.id))) throw new Error("no"); });`,
    "out of the namespace": `const { can: ask } = perms; if (ask("a")) return secret;`,
    "another name for it": `const ask = can; if (ask("a")) return secret;`,
    "in brackets with a comma": `if ((0, can)("a")) return secret;`,
    "called on the spot": `if ((() => can("a"))()) return secret;`,
    "called on the spot, async": `if ((async () => await can("a"))()) return secret;`,
  }))
    test(name, () => expect(inside(body)).toHaveLength(name.startsWith("a statement in Promise.all") || name === "Promise.all as one yes" ? 2 : 1));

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

test("a generator may hand on the promise", () => {
  expect(said(`export function* rows(ids: string[]) { for (const id of ids) yield can("a", id); }`)).toEqual([]);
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
    "kept, and awaited later": `const p = can("a"); await work(); if (await p) return secret;`,
    "two kept, and awaited together": `const a = can("a"), b = can("b"); const [x, y] = await Promise.all([a, b]); return [x, y];`,
    "a list filled and awaited later": `const all = []; for (const r of rows) all.push(can("a", r.id)); return await Promise.all(all);`,
    "a map awaited later": `const m = rows.map((r) => can("a", r.id)); return Promise.all(m);`,
    "a map handed on": `const m = rows.map((r) => can("a", r.id)); return m;`,
    "use": `const may = use(can("a")); return may ? secret : null;`,
    "handed to a function": `return show(can("a"));`,
    "a promise as a prop": `return <Gate open={can("a")} />;`,
    "a promise kept, as a prop": `const open = can("a"); return <Gate open={open} />;`,
    "canEach kept, read by place": `const all = await canEach("a", ids); return all.length ? all[0] : no;`,
    "a parameter of that name": `return rows.map((can) => can("a") ? 1 : 2);`,
    "a local of that name": `const can = (x) => true; if (can("a")) return secret;`,
    "a function of that name": `function can(x) { return true; } if (can("a")) return secret;`,
    "one taken out of something else": `const { can } = rows; if (can("a")) return secret;`,
    "a guard called, and answered with": `return requires("a")(ctx);`,
    "a guard called, and read": `const no = await requires("a")(ctx); if (no) return no;`,
    "a function of its own, awaited": `const isAdmin = () => can("a"); if (!(await isAdmin())) return no;`,
    "a function that asks and answers something else": `const load = async () => { if (!(await can("a"))) return null; return secret; }; if (load) return load();`,
    "called on the spot, awaited": `if (await (async () => can("a"))()) return secret;`,
    "a for of loop": `for (const r of rows) if (!(await can("a", r.id))) throw new Error("no");`,
    "forEach of something else": `const may = await canEach("a", ids); rows.forEach((r, i) => { r.may = may[i]; }); return rows;`,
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
    "api/x.go": "package api\r\n//borgo:route DELETE /api/x/{id} permit=Erase on=id\r\nfunc x() {}\r\n//borgo:route GET /api/y permit=List\r\nfunc y() {}\r\n",
    "api/x_test.go": "//borgo:route GET /api/t permit=List\n",
    "api/borgo.gen.go": `borgo.ExpectAttributes("DELETE /api/x/{id} on=id permit=Erase")`,
  });
  try {
    expect(staleGuards(root)).toEqual([{ file: "api/x.go", line: 4, route: "GET /api/y permit=List" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// the table route_attributes_test.go reads, and holds to go/build
test("a directive is read where the go command reads it", () => {
  for (const { name, source, ...want } of table.files as Array<{ name: string; source: string; linux: string[]; windows: string[] }>) {
    const root = app({ [`api/${name}`]: source });
    try {
      for (const os of ["linux", "windows"] as const) expect([name, os, staleGuards(root, { os, arch: "amd64", tags: [] }).map((s) => s.route)]).toEqual([name, os, want[os]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const tagged = "//go:build (never || a.b) && !(cgo)\n\npackage api\n//borgo:route GET /api/x permit=A\nfunc x() {}\n";
  const target = (env: Record<string, string>) => directivesOf(tagged, goTarget(env)).length;
  expect([target({}), target({ GOFLAGS: "-mod=mod -tags=x,never", CGO_ENABLED: "0" }), target({ GOFLAGS: "-tags=never" }), target({ GOFLAGS: "-tags=a.b", CGO_ENABLED: "0" })]).toEqual([0, 1, 0, 1]);
  // one the go command cannot read either
  expect(directivesOf(tagged.replace(")", ""), { os: "linux", arch: "amd64", tags: ["never"] })).toEqual([]);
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
    const wrong = await run({ "pages/x.tsx": `${head}export const loader = async () => { if (can("a")) x(); };`, "api/x.go": "//borgo:route GET /api/y permit=List\nfunc y() {}\n", "api/borgo.gen.go": "" });
    expect(wrong.said).toContain("BORGO_E4158");
    expect(wrong.said).toContain("api/x.go:1 //borgo:route GET /api/y permit=List is not in api/borgo.gen.go");
    expect(wrong.said).toContain("2 errors in the sources");
    expect(wrong.code).toBe(1);
    expect((await run({ "pages/x.tsx": "export default () => null;" })).said).not.toContain("in the sources");
  } finally {
    site.stop(true);
  }
}, 60_000);

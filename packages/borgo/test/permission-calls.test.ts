// What the build refuses in a question to borgo-framework/permissions, and
// what it lets by: a promise is truthy, and tsc says nothing of it.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSync } from "oxc-parser";
import { appPermissionMistakes, permissionMistakes, readQuestions } from "../src/permission-calls";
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
    "a .then as a statement, that reads nothing": `can("a").then(() => work());`,
    "one whose argument nobody uses": `can("a").then((x) => work());`,
    "one that throws where nobody waits": `can("a").then((ok) => { if (!ok) throw no; }); await work();`,
    "one that answers where nobody waits": `denied("a").then((no) => { if (no) return no; }); await work();`,
    "one that hands the answer to nobody": `void denied("a").then((no) => no); await work();`,
    "one that throws past what failed before it": `can("a").catch(no).then((ok) => { if (!ok) throw no; }); await work();`,
    "one that has only what fails": `can("a").then(undefined, no);`,
    "one that reads what the .then before it made": `can("a").then(() => 1).then((x) => work(x));`,
    "a .catch as a statement": `can("a").catch(no);`,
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
    ".then as a statement": `return new Promise((done, no) => { can("a").then(done, no); });`,
    ".then with a function that reads it": `can("a").then((x) => { if (x) work(); }).catch(no);`,
    ".then of a list, taken apart": `void Promise.all([can("a"), can("b")]).then(([x, y]) => x && y && work());`,
    ".then that throws to its own catch": `can("a").then((ok) => { if (!ok) throw no; work(); }).catch(no);`,
    ".then that calls": `can("a").then((ok) => ok && work());`,
    ".then that calls with it": `can("a").then((ok) => work(ok));`,
    ".then that leaves early": `can("a").then((ok) => { if (!ok) return; rows.map((r) => { return r; }); });`,
    ".then that throws, awaited": `await can("a").then((ok) => { if (!ok) throw no; }); await work();`,
    ".then with a method": `can("a").then(this.done);`,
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

describe("one that was handed over", () => {
  const FRAME = 'import type { LoaderContext, ActionContext, Guard, Actions } from "borgo-framework";\nimport { keep } from "borgo-framework/keep";\nimport { route } from "borgo-framework/server";\n';
  // each place, with the pattern it is taken by and what is done there
  const PLACES: Record<string, (takes: string, body: string) => string> = {
    "a loader": (takes, body) => `export async function loader(${takes}) { ${body} }`,
    "a loader in a const": (takes, body) => `export const loader = async (${takes}) => { ${body} };`,
    "a loader exported below": (takes, body) => `async function load(${takes}) { ${body} }\nexport { load as loader };`,
    "a loader that is another function": (takes, body) => `const load = async (${takes}) => { ${body} };\nexport const loader = load;`,
    "a guard": (takes, body) => `export const guard = async (${takes}) => { ${body} };`,
    "an action": (takes, body) => `export async function action(${takes}) { ${body} }`,
    "one of several actions": (takes, body) => `export const actions = { async remove(${takes}) { ${body} } };`,
    "a function whose argument says so": (takes, body) => `async function helps(x, ${takes}: Pick<LoaderContext, "can"> & { more: 1 }) { ${body} }`,
    "one written to be a guard": (takes, body) => `const admin: Guard = async (${takes}) => { ${body} };`,
    "one that satisfies Actions": (takes, body) => `const all = { remove: async (${takes}) => { ${body} } } satisfies Actions;`,
    "a kept component": (takes, body) => `const Kept = keep("a", {}, async (props, ${takes}) => { ${body} });`,
    "a route's handler": (takes, body) => `export const one = route("GET /api/a", { handler: async (${takes}) => { ${body} } });`,
  };
  const WRONG = { "read as a yes": `if (!can("a")) return no;`, "in a filter": `return rows.filter((r) => can("a", r.id));`, "kept and read": `const ok = can("a"); return ok ? secret : no;`, "denied, dropped": `await denied("a");`, "a list as one yes": `if (await canEach("a", ids)) return secret;` };
  const RIGHT = `const no = await denied("a"); if (no) return no; const may = await canEach("a", ids); if (!(await can("b"))) return null; return may[0];`;
  for (const [place, at] of Object.entries(PLACES)) {
    test(`to ${place}`, () => {
      for (const [what, body] of Object.entries(WRONG)) expect([what, said(at("{ can, canEach, denied }", body), FRAME).length]).toEqual([what, 1]);
      expect(said(at("{ can, canEach, denied }", RIGHT), FRAME)).toEqual([]);
      for (const [takes, body] of [["{ can: may }", `if (may("a")) return secret;`], ["ctx", `if (ctx.can("a")) return secret;`], ["ctx", `const { can } = ctx; if (can("a")) return secret;`], ["ctx", `const { params, ...more } = ctx; if (more.can("a")) return secret;`], ["ctx", `const c = ctx; if (c.can("a")) return secret;`], ["{ params, ...rest }", `if (rest.can("a")) return secret;`], ["{ can }", `const mine = () => can("a"); if (mine()) return secret;`]]) {
        expect([takes, body, said(at(takes!, body!), FRAME).length]).toEqual([takes!, body!, 1]);
      }
    });
  }
  test("the imported one, asked where one is handed over, is said and is no mistake", () => {
    const top = `import { can, denied, requires } from "borgo-framework/permissions";\nimport * as perms from "borgo-framework/permissions";\n${FRAME}`;
    const imported = (source: string) => {
      const { mistakes, imported } = readQuestions("pages/x.tsx", top + source, parseSync as never);
      return [mistakes.length, ...imported.map((one) => `${one.line - top.split("\n").length + 1} ${one.said.split(",")[0]}`)];
    };
    const line = 'can("a") is the imported one';
    for (const at of Object.values(PLACES)) {
      expect(imported(at("ctx", `return await can("a");`))).toEqual([0, `1 ${line}`]);
      expect(imported(at("ctx", `return Promise.all(rows.map(async () => await perms.can("a")));`))).toEqual([0, `1 ${line}`]);
    }
    expect(imported(`export async function loader() { return { may: await can("a") }; }`)).toEqual([0, `1 ${line}`]);
    // a helper, a component, a guard that is made, one that takes its own
    for (const source of [`async function helper() { return await can("a"); }`, `export default async () => (await can("a")) && <p />;`, `export const guard = requires("a");`, `export async function loader({ can }) { return await can("a"); }`, `export async function loader(ctx) { return requires("a")(ctx); }`]) expect([source, imported(source)]).toEqual([source, [0]]);
  });
  test("a type of the file made of a context is one, unless it says a can of its own", () => {
    const body = `if (!can("a")) return 1;`;
    for (const [types, refused] of [
      ["type Ctx = LoaderContext & { user: string };", 1],
      ["type Mine = LoaderContext;\ntype Ctx = Readonly<Mine>;", 1],
      ["type Ctx = Mine & { a: 1 };\ninterface Mine extends LoaderContext { user: string }", 1],
      ["export interface Ctx extends LoaderContext {}", 1],
      ["type Ctx = LoaderContext & { can(a: string): boolean };", 0],
      ["interface Ctx extends LoaderContext { can(a: string): boolean }", 0],
      ['type Ctx = Omit<LoaderContext, "can"> & { can(a: string): boolean };', 0],
      ["type Ctx = { of: LoaderContext; can(a: string): boolean };", 0],
      ["type Ctx = { can(a: string): boolean };\nconst x: LoaderContext = y;", 0],
    ] as const) expect([types, said(`${types}\nasync function helps({ can }: Ctx) { ${body} }`, FRAME).length]).toEqual([types, refused]);
    // a value of the type's name is the value
    expect(said(`type mine = LoaderContext;\nexport async function loader({ can }) { const mine = can; if (mine("a")) return 1; }`, FRAME)).toHaveLength(1);
  });
  test("an assertion that takes the promise for a yes, and none of the app's own", () => {
    const loader = (line: string) => `export async function loader({ can }) { ${line} }`;
    for (const [from, line, refused] of [
      [`import invariant from "tiny-invariant";`, `invariant(can("a"), "no");`, 1],
      [`import assert from "node:assert/strict";`, `assert(can("a"));`, 1],
      [`import * as assert from "node:assert";`, `assert.ok(can("a"));`, 1],
      [`import { ok, strict } from "assert";`, `ok(can("a"));`, 1],
      [`import assert from "node:assert";`, `const may = can("a"); assert(may);`, 1],
      [`import assert from "node:assert";`, `assert(await can("a"));`, 0],
      [`import assert from "node:assert";`, `await assert.rejects(can("a"));`, 0],
      [`import invariant from "tiny-invariant";`, `invariant(x, can("a"));`, 0],
      [`import { invariant } from "../lib/mine";`, `await invariant(can("a"));`, 0],
      [`import assert from "node:assert";`, `{ const assert = async (x) => x; await assert(can("a")); }`, 0],
    ] as const) expect([from, line, said(loader(line), from).length]).toEqual([from, line, refused]);
  });
  // what docs/permissions.md says is not followed: a change of this is one of that
  test("not where nothing says what it is", () => {
    for (const source of [
      `export const loader = withUser(async ({ can }) => { if (can("a")) return 1; });`,
      `export async function loader(ctx) { return load(ctx); }\nasync function load({ can }) { if (can("a")) return 1; }`,
      `export async function loader({ can }) { return load(can); }\nasync function load(may) { if (may("a")) return 1; }`,
      `export async function loader(ctx) { const all = { ctx }; if (all.ctx.can("a")) return 1; }`,
      `export async function loader({ can }) { const my = { can }; if (my.can("a")) return 1; }`,
      `export async function loader(ctx) { let can; can = ctx.can; if (can("a")) return 1; }`,
      `export async function loader(ctx) { if (ctx["c" + "an"]("a")) return 1; }`,
    ]) expect([source, said(source, FRAME)]).toEqual([source, []]);
  });
  test("and nothing that is somebody else's", () => {
    // no place of borgo's, a name of another's, one deeper in, a context that is shadowed
    for (const [file, source] of [
      ["pages/x.tsx", `function helps({ can }) { if (can("a")) return 1; }`],
      ["lib/ability.ts", `export async function loader({ can }) { if (can("a")) return 1; }\n// borgo-framework`],
      ["pages/x.tsx", `export async function loader({ locals: { can } }) { if (can("a")) return 1; }`],
      ["pages/x.tsx", `export async function loader(ctx) { { const ctx = ability; if (ctx.can("a")) return 1; } }`],
      ["pages/x.tsx", `export async function loader({ can }) { return rows.map((can) => can("a") ? 1 : 2); }`],
      ["pages/x.tsx", `import { keep } from "./mine";\nkeep("a", {}, (props, { can }) => can("a") ? 1 : 2);`],
      ["pages/x.tsx", `import type { LoaderContext } from "./mine";\nfunction a({ can }: LoaderContext) { return can("a") ? 1 : 2; }`],
      ["pages/x.tsx", `export async function loader() { return { said: "you can, denied" }; }`],
    ] as const) expect([source, permissionMistakes(file, source, parseSync as never)]).toEqual([source, []]);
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

test("the app's sources are read, its routes in api/ among them, and not its tests or what it installed", async () => {
  const wrong = `${head}export const f = async () => { if (can("a")) x(); };`;
  const root = app({ "pages/deep/x.tsx": wrong, "lib/may.ts": wrong, "test/x.ts": wrong, "pages/x.test.tsx": wrong, "node_modules/a/x.ts": wrong, "pages/node_modules/x.ts": wrong, ".borgo/x.ts": wrong, "pages/fine.tsx": "export default () => null",
    "api/notes.ts": `import { route } from "borgo-framework/server";\nexport const x = route("GET /api/x", { handler: ({ can }) => { if (!can("a")) throw 1; } });` });
  try {
    expect((await appPermissionMistakes(root)).map((m) => m.file).sort()).toEqual(["api/notes.ts", "lib/may.ts", "pages/deep/x.tsx"]);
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

// borgo dev reads the app while somebody's scratch folder goes away: the save
// that met it left every page an error until the next one
test("a source that is gone when it is read is no source, and the others are read", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-gone-"));
  try {
    for (const dir of ["pages", "aside"]) mkdirSync(join(root, dir));
    writeFileSync(join(root, "pages/index.tsx"), `import { can } from "borgo-framework/permissions";\nexport const loader = () => { if (can("a")) return 1; };\n`);
    // listed, and nothing is there: what the reading of one that has just been removed meets
    symlinkSync(join(root, "aside/was-here"), join(root, "aside/gone.ts"), "junction");
    expect((await appPermissionMistakes(root)).map((m) => m.file)).toEqual(["pages/index.tsx"]);
  } finally {
    rmSync(join(root, "aside/gone.ts"), { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

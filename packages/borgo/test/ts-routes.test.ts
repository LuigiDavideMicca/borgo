import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { rebuildSides } from "../src/dev";
import { field, refuse, route, routeLine, shape, declarationOf } from "../src/route";
import { permissionsOf } from "../src/given-permissions";
import { ROUTE_HEADER, ROUTE_PATH, routeServer, shaped, type Served } from "../src/route-serve";
import { refusedBy, type RuleRefusal, type Rules } from "../src/rules";
import { readRoutes, serverRoutes, writeRoutes } from "../src/ts-routes";

const src = resolve(import.meta.dir, "../src");
const IMPORT = `import { route, shape, field, refuse } from "borgo-framework/server";\n`;
const read = (source: string, file = "api/notes.ts") => readRoutes(file, IMPORT + source, parseSync as never);

describe("what the build reads", () => {
  test("a route, with everything it declares", () => {
    const [one, ...more] = read(`
import { db } from "@/lib/db";
const title = field.text({ max: 200 });
/** Keeps a note. */
export const createNote = route("POST /api/projects/{id}/notes", {
  input: shape({ title, tags: field.list("text", { max: 3 }), plan: field.choice(["free", "pro"], { optional: true }), at: field.object(shape({ x: field.number({ min: -1.5 }) })) }),
  session: "required", limit: "20/1m", by: "ByUser", store: "Kept", permit: "notes.write", on: "id", maxBody: 2048,
  async handler({ input }) { return db.insert(input); },
});
export type Note = { id: number };
`);
    expect(more).toEqual([]);
    expect(one).toMatchObject({
      pattern: "POST /api/projects/{id}/notes", name: "createNote", file: "api/notes.ts", line: 6, doc: "Keeps a note.",
      declared: "POST /api/projects/{id}/notes session=required limit=20/1m by=ByUser store=Kept permit=notes.write on=id body=2048",
      request: '{ "title": string; "tags": Array<string>; "plan"?: "free" | "pro"; "at": { "x": number } }',
      session: true, limit: "20/1m", maxBody: 2048,
      rules: { title: { kind: "text", required: true, max: 200 }, tags: { kind: "list", of: "text", max: 3 }, at: { kind: "object", fields: { x: { kind: "float", min: -1.5 } } } },
    });
  });

  const ok = `handler: () => 1`;
  for (const [name, source, said] of [
    ["in a function", `export function make() { return route("GET /api/x", { ${ok} }); }`, "exports its routes and types"],
    ["in a function nobody exports", `const make = () => route("GET /api/x", { ${ok} });`, "called at the top of the file"],
    ["not exported", `const x = route("GET /api/x", { ${ok} });`, "called at the top of the file"],
    ["inside a handler", `export const x = route("GET /api/x", { handler: () => route("GET /api/y", { ${ok} }) });`, "called at the top of the file"],
    ["handed on", `export const x = route("GET /api/x", { ${ok} });\nconst r = route;`, "called at the top of the file"],
    ["in a list", `export const x = [route("GET /api/x", { ${ok} })];`, "is not one"],
    ["let", `export let x = route("GET /api/x", { ${ok} });`, "exports its routes"],
    ["another export", `export const x = route("GET /api/x", { ${ok} });\nexport const secret = "s";`, "secret is exported"],
    ["a default export", `export default route("GET /api/x", { ${ok} });`, "exports its routes"],
    ["an export of another file", `export const x = route("GET /api/x", { ${ok} });\nexport * from "../lib/db";`, "exports its routes"],
    ["a list of exports", `const x = 1;\nexport { x };`, "exports its routes"],
    ["outside /api", `export const x = route("GET /admin", { ${ok} });`, "no pattern of a route"],
    ["an internal name", `export const x = route("GET /__borgo/x", { ${ok} });`, "no pattern of a route"],
    ["OPTIONS", `export const x = route("OPTIONS /api/x", { ${ok} });`, "no pattern of a route"],
    ["a computed pattern", `export const x = route(process.env.X!, { ${ok} });`, "read and not run"],
    ["options from elsewhere", `const o = { ${ok} };\nexport const x = route("GET /api/x", o);`, "written there"],
    ["a spread", `const o = {};\nexport const x = route("GET /api/x", { ...o, ${ok} });`, "no ...spread"],
    ["a computed name", `export const x = route("GET /api/x", { ["session"]: "required", ${ok} });`, "no [computed] name"],
    ["one name twice", `export const x = route("GET /api/x", { session: "required", session: undefined, ${ok} });`, "written twice"],
    ["an option nobody knows", `export const x = route("GET /api/x", { sesion: "required", ${ok} });`, "sesion is not something"],
    ["a session said otherwise", `export const x = route("GET /api/x", { session: true, ${ok} });`, 'session is "required"'],
    ["a session decided at run time", `export const x = route("GET /api/x", { session: process.env.OPEN ? undefined : "required", ${ok} });`, "read and not run"],
    ["a schema that is no shape", `export const x = route("POST /api/x", { input: { title: "text" }, ${ok} });`, "input is a shape"],
    ["a schema of another library", `const z = { object: () => 1 };\nexport const x = route("POST /api/x", { input: z.object(), ${ok} });`, "read and not run"],
    ["a field that is none", `export const x = route("POST /api/x", { input: shape({ a: 1 }), ${ok} });`, "a is not a field"],
    ["a field named __proto__", `export const x = route("POST /api/x", { input: shape({ "__proto__": field.text() }), ${ok} });`, "no name for a field"],
    ["a field with a dot", `export const x = route("POST /api/x", { input: shape({ "a.b": field.text() }), ${ok} });`, "cannot be called"],
    ["no value fits", `export const x = route("POST /api/x", { input: shape({ a: field.text({ min: 3, max: 2 }) }), ${ok} });`, "no value is at least 3"],
    ["a body of a GET", `export const x = route("GET /api/x", { input: shape({ a: field.text() }), ${ok} });`, "a GET has no body"],
    ["a cap past the most", `export const x = route("POST /api/x", { input: shape({ a: field.text() }), maxBody: 99999999, ${ok} });`, "maxBody"],
    ["a guard with another in it", `export const x = route("GET /api/x", { limit: "5/1m by=Nobody", ${ok} });`, "no spaces"],
    ["no handler", `export const x = route("GET /api/x", {});`, "has a handler"],
    ["a circle", `const a = b;\nconst b = a;\nexport const x = route("POST /api/x", { input: a, ${ok} });`, "circle"],
    ["not TypeScript", `export const x = route("GET /api/x", {`, "does not parse"],
  ] as const) {
    test(`refused: ${name}`, () => expect(() => read(source)).toThrow(said));
  }
  test("a refusal names the file and the line", () => {
    expect(() => read(`\nexport const n = 1;`)).toThrow(/^api\/notes\.ts:3: .*\[BORGO_E7017\]$/);
  });
  test("the module by another name, and all of it at once", () => {
    for (const how of ["{ route as r }", "* as s", "s"]) expect(() => readRoutes("api/x.ts", `import ${how} from "borgo-framework/server";`, parseSync as never)).toThrow("by their own names");
  });
  test("a file that declares none is left alone", () => {
    expect(readRoutes("api/x.ts", "export const a = 1; export default a;", parseSync as never)).toEqual([]);
  });
});

const made = (pattern: string, options: object) => {
  const value = route(pattern as "GET /api/x", options as never);
  const found = declarationOf(value)!;
  return [routeLine(found.pattern, found.options), value, found.options.input?.rules] as const;
};
const quiet = (of: Partial<Served> = {}): Served => ({ dev: false, report: () => {}, say: () => {}, ...of });
const ask = (serve: ReturnType<typeof routeServer>, line: string, body?: string, more: { headers?: Record<string, string>; at?: string; params?: Record<string, string>; method?: string } = {}) => {
  const url = new URL(`http://x${ROUTE_PATH}?route=${encodeURIComponent(line)}`);
  return serve(new Request(url, { method: more.method ?? "POST", headers: more.headers, body: more.method === "GET" ? undefined : `${JSON.stringify({ at: more.at ?? "/", params: more.params ?? {} })}\n${body ?? ""}` }), url);
};

describe("what the render service runs", () => {
  const silent = () => spyOn(console, "error").mockImplementation(() => {});

  test("a call of a kept component is told whether the session was read, and no other call is", async () => {
    const session = Buffer.from('{"name":"ada"}').toString("base64url");
    const reads: [string, (c: never) => unknown, string, object?][] = [
      ["nothing", ({ params, input }: { params: object; input: unknown }) => [params, input], "-"],
      ["the session", (c: { session: unknown }) => c.session, "session"],
      ["a destructured one", ({ session: _ }: { session: unknown }) => 1, "session"],
      ["all of it", (c: object) => ({ ...c, signal: 0 }), "session"],
      ["after an await", async (c: { session: unknown }) => (await Bun.sleep(1), c.session), "session"],
      ["and then throws", (c: { session: unknown }) => { void c.session; throw new Error("x"); }, "session"],
      ["one that asks for it to be there", () => 1, "session", { session: "required" }],
    ];
    const quietly = silent();
    for (const [name, handler, says, more] of reads) {
      const [line, value, rules] = made("GET /api/x", { ...more, handler });
      const serve = routeServer([[line, value, rules]], quiet());
      for (const stated of [{ "X-Borgo-Session": session }, {}] as Record<string, string>[]) {
        const filled = await ask(serve, line, "", { headers: { ...stated, "X-Borgo-Fill": "1" } });
        expect([name, filled.headers.get("X-Borgo-Read")]).toEqual([name, says]);
        expect((await ask(serve, line, "", { headers: stated })).headers.has("X-Borgo-Read")).toBe(false);
      }
    }
    quietly.mockRestore();
  });

  test("a route is found by its whole line, and by nothing near it", async () => {
    let ran = 0;
    const [line, value, rules] = made("POST /api/x", { session: "required", handler: () => ++ran });
    const serve = routeServer([[line, value, rules]], quiet());
    for (const near of ["POST /api/x", "post /api/x session=required", `${line} `, `${line}/`, line.toUpperCase(), "", "constructor", "__proto__", "toString", "get", "size"]) {
      const res = await ask(serve, near);
      expect([near, res.status, res.headers.get(ROUTE_HEADER)]).toEqual([near, 404, null]);
    }
    expect((await ask(serve, line, "", { method: "GET" })).status).toBe(404);
    // the session is the front's to ask for, and is asked for here as well
    expect((await ask(serve, line)).status).toBe(401);
    expect(ran).toBe(0);
    expect((await ask(serve, line, "", { headers: { "X-Borgo-Session": Buffer.from('{"id":1}').toString("base64url") } })).status).toBe(200);
  });

  test("an export that is no route, or not the one the build read, is not in the table", async () => {
    let ran = 0;
    const said: string[] = [];
    const [line, value, rules] = made("POST /api/x", { handler: () => ++ran });
    const serve = routeServer([["POST /api/f", () => ++ran], ["POST /api/o", { pattern: "POST /api/o", handler: () => ++ran }], [`${line} session=required`, value]], quiet({ say: (l) => said.push(l) }));
    for (const at of ["POST /api/f", "POST /api/o", `${line} session=required`, line]) expect((await ask(serve, at)).status).toBe(404);
    expect([ran, said.length]).toEqual([0, 3]);
  });

  test("the input is the shape's names and no others", async () => {
    let got: Record<string, unknown> = {};
    const [line, value, rules] = made("POST /api/x", {
      input: shape({ title: field.text(), then: field.text({ optional: true }), constructor: field.text({ optional: true }), at: field.object(shape({ x: field.number() }), { optional: true }), rows: field.objects(shape({ n: field.number() })) }),
      handler: ({ input }: { input: Record<string, unknown> }) => ((got = input), input),
    });
    const serve = routeServer([[line, value, rules]], quiet());
    const res = await ask(serve, line, `{"title":"a","title":"b","admin":true,"then":"t","__proto__":{"polluted":1,"title":"p"},"constructor":{"prototype":{"polluted":1}},"at":{"x":1,"__proto__":{"y":2},"z":3},"rows":[{"n":1,"m":2}]}`);
    // constructor is a text here, and an object is none
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ codes: { constructor: ["pattern"] } });
    const good = await ask(serve, line, `{"title":"b","admin":true,"then":"t","__proto__":{"polluted":1},"at":{"x":1,"__proto__":{"y":2},"z":3},"rows":[{"n":1,"m":2}]}`);
    expect(await good.json()).toEqual({ title: "b", then: "t", at: { x: 1 }, rows: [{ n: 1 }] });
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(got.polluted).toBeUndefined();
    expect((got.at as Record<string, unknown>).y).toBeUndefined();
    // Object's own constructor is no value that was sent
    expect(Object.hasOwn(got, "constructor")).toBe(false);
  });

  test("a body that is not an object of JSON is refused, and nothing of it is said", async () => {
    let ran = 0;
    const [line, value, rules] = made("POST /api/x", { input: shape({ title: field.text({ max: 3 }) }), handler: () => ++ran });
    const serve = routeServer([[line, value, rules]], quiet());
    for (const body of ["", "null", "[]", '"sssecret"', "sssecret", "{sssecret", '{"title":"a"} sssecret', "[".repeat(200_000)]) {
      const res = await ask(serve, line, body);
      const text = await res.text();
      expect([body.slice(0, 20), res.status, text.includes("sssecret")]).toEqual([body.slice(0, 20), 400, false]);
    }
    const res = await ask(serve, line, `{"title":"sssecret"}`);
    expect([res.status, await res.json()]).toEqual([422, { error: "some fields are not acceptable", fields: { title: "Use at most 3 characters." }, codes: { title: ["tooLong", 3] } }]);
    expect(ran).toBe(0);
  });

  test("a list of ten thousand wrong rows names a hundred", async () => {
    const [line, value, rules] = made("POST /api/x", { input: shape({ rows: field.objects(shape({ a: field.text() }), { max: 10_000 }) }), handler: () => 1 });
    const res = await ask(routeServer([[line, value, rules]], quiet()), line, `{"rows":[${"{},".repeat(9_999)}{}]}`);
    expect(Object.keys(((await res.json()) as { codes: object }).codes)).toHaveLength(100);
  });

  test("the wildcards, and what is refused on purpose", async () => {
    const [line, value, rules] = made("GET /api/x/{id}/{rest...}", {
      handler: ({ params }: { params: Record<string, string> }) => {
        if (params.id === "0") throw refuse(404, "no such note");
        return params;
      },
    });
    const serve = routeServer([[line, value, rules]], quiet());
    expect(await (await ask(serve, line, "", { params: JSON.parse(`{"id":"7/8","rest":"a/b","other":"1","__proto__":"1"}`) })).json()).toEqual({ id: "7/8", rest: "a/b" });
    const res = await ask(serve, line, "", { params: { id: "0" } });
    expect([res.status, await res.json()]).toEqual([404, { error: "no such note" }]);
    expect(() => refuse(500, "x")).toThrow();
    expect(() => refuse(200, "x")).toThrow();
  });

  test("a handler asks about its own request, and one that nobody could decide is told to come again", async () => {
    const asked: string[] = [];
    const permissionsFor = (req: Request) => permissionsOf(() => ({ ask: async (action: string, ids: unknown[]) => {
      asked.push(`${req.headers.get("X-Borgo-Page")} ${action} ${ids}`);
      return { allowed: ids.map((id) => id !== "9"), undecided: action === "down", session: true };
    } }) as never);
    const [line, value, rules] = made("GET /api/x/{id}", { handler: async ({ can, canEach, params }: { can: Function; canEach: Function; params: { id: string } }) =>
      params.id === "0" ? can("down") : [await can("notes.edit", params.id), await canEach("notes.edit", [params.id, "9"])] });
    const serve = routeServer([[line, value, rules]], quiet({ permissionsFor }));
    const said = await Promise.all(["ada", "bob"].map(async (page) => (await ask(serve, line, "", { headers: { "X-Borgo-Page": page }, params: { id: "7" } })).json()));
    expect(said).toEqual([[true, [true, false]], [true, [true, false]]]);
    expect(asked.filter((one) => one.startsWith("ada")).length).toBe(2);
    const later = await ask(serve, line, "", { params: { id: "0" } });
    expect([later.status, later.headers.get(ROUTE_HEADER), await later.text()]).toEqual([503, "later", '{"error":"this could not be decided now; retry in a moment"}']);
    // and is handed no denied: a route refuses with refuse()
    const [bare, handler, none] = made("GET /api/y", { handler: (ctx: object) => "denied" in ctx });
    expect(await (await ask(routeServer([[bare, handler, none]], quiet()), bare)).json()).toBe(false);
  });

  test("a handler that throws: a fixed sentence, and the reporter is told", async () => {
    const told: [unknown, string, string, number][] = [];
    const log = silent();
    for (const thrown of [new Error("password of the database"), { password: "of the database" }, "password", null, new Response("password")]) {
      const [line, value, rules] = made("POST /api/x/{id}", { handler: () => Promise.reject(thrown) });
      const serve = routeServer([[line, value, rules]], quiet({ report: (error, { request } = {}) => void told.push([error, request!.method, new URL(request!.url).pathname, [...request!.headers].length]) }));
      const res = await ask(serve, line, "", { at: "/api/x/7", headers: { "X-Borgo-Session": "secret" } });
      expect([res.status, await res.text()]).toEqual([500, '{"error":"internal server error"}']);
      expect(told.at(-1)).toEqual([thrown, "POST", "/api/x/7", 0]);
    }
    // what JSON has no word for
    for (const answer of [() => 1n, () => new Response("x")]) {
      const [line, value, rules] = made("GET /api/y", { handler: answer });
      expect((await ask(routeServer([[line, value, rules]], quiet()), line)).status).toBe(500);
    }
    const [line, value, rules] = made("GET /api/y", { handler: () => { throw new Error("why"); } });
    expect(await (await ask(routeServer([[line, value, rules]], quiet({ dev: true })), line)).json()).toEqual({ error: "internal server error", dev: "why" });
    log.mockRestore();
  });

  test("what is thrown and cannot be looked at is a 500 as well", async () => {
    const log = silent();
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error("no"); }, get() { throw new Error("no"); } });
    for (const dev of [false, true])
      for (const thrown of [hostile, Object.create(null)]) {
        const [line, value, rules] = made("GET /api/y", { handler: () => { throw thrown; } });
        const res = await ask(routeServer([[line, value, rules]], quiet({ dev })), line);
        expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([500, "internal server error"]);
      }
    log.mockRestore();
  });

  test("the address that is reported is a path of this app, whatever was asked for", async () => {
    const log = silent();
    const told: string[] = [];
    const [line, value, rules] = made("GET /api/y", { handler: () => { throw new Error("why"); } });
    const serve = routeServer([[line, value, rules]], quiet({ report: (_, { request } = {}) => void told.push(request!.url) }));
    for (const at of ["//evil.example/x", "https://evil.example/", "/api/y"]) await ask(serve, line, "", { at });
    expect(told).toEqual(["http://localhost/", "http://localhost/", "http://localhost/api/y"]);
    log.mockRestore();
  });

  test("a session is whatever the app kept in it", async () => {
    const [line, value, rules] = made("GET /api/x", { session: "required", handler: ({ session }: { session: unknown }) => [session] });
    const serve = routeServer([[line, value, rules]], quiet());
    for (const kept of ["ada", 7, ["a"], { id: 1 }, null]) expect(await (await ask(serve, line, "", { headers: { "X-Borgo-Session": Buffer.from(JSON.stringify(kept)).toString("base64url") } })).json()).toEqual([kept]);
    for (const none of ["", "!!", "bm8"]) expect((await ask(serve, line, "", { headers: { "X-Borgo-Session": none } })).status).toBe(401);
  });

  test("rules the build did not read are no route's", async () => {
    const said: string[] = [];
    const kinds = ["a"];
    const input = shape({ k: field.choice(kinds) });
    kinds.push("b");
    const [line, value, rules] = made("POST /api/x", { input, handler: () => 1 });
    // the shape has its own copy
    expect((await ask(routeServer([[line, value, rules]], quiet()), line, `{"k":"b"}`)).status).toBe(422);
    const [, other] = made("POST /api/x", { input: shape({ k: field.choice(kinds) }), handler: () => 1 });
    const [, byHand] = made("POST /api/x", { input: { rules }, handler: () => 1 });
    for (const [one, of] of [[other, rules], [byHand, rules], [value, undefined]] as const) expect((await ask(routeServer([[line, one, of]], quiet({ say: (l) => said.push(l) })), line, `{"k":"a"}`)).status).toBe(404);
    expect(said).toHaveLength(3);
  });

  test("half a character is the sign for none, and a mark of the byte order no JSON, as in Go", async () => {
    const [line, value, rules] = made("POST /api/x", { input: shape({ t: field.text(), l: field.list("text") }), handler: ({ input }: { input: unknown }) => input });
    const serve = routeServer([[line, value, rules]], quiet());
    expect(await (await ask(serve, line, `{"t":"a\\ud800","l":["\\udc00"]}`)).json()).toEqual({ t: "a\ufffd", l: ["\ufffd"] });
    expect((await ask(serve, line, `\ufeff{"t":"a"}`)).status).toBe(400);
  });

  test("a list of objects has a bound unless another is said, and none past a body's", () => {
    const row = shape({ a: field.text() });
    expect([field.objects(row).rule.max, field.objects(row, { max: 5 }).rule.max, field.objects(row, { max: undefined, min: 2 }).rule.max]).toEqual([1000, 5, 1000]);
    expect(() => field.objects(row, { max: 10_001 })).toThrow("10000 objects");
    expect(readFileSync(join(import.meta.dir, "../../../typescript.go"), "utf8")).toContain("typeScriptObjects = 10_000");
  });

  test("a handler that answers nothing answers null", async () => {
    const [line, value, rules] = made("DELETE /api/x", { handler: () => {} });
    const res = await ask(routeServer([[line, value, rules]], quiet()), line);
    expect([res.status, await res.text()]).toEqual([200, "null"]);
  });

  test("called on the server, a route says where it belongs", () => {
    expect(() => (route("GET /api/x", { handler: () => 1 }) as () => unknown)()).toThrow("belongs in lib/");
  });
});

// testdata/check-vectors.json, which Go's judge and the browser's are held to
type Vector = { body: string; refused?: Record<string, RuleRefusal>; raw?: boolean };
const vectors = JSON.parse(readFileSync(join(import.meta.dir, "../../../testdata/check-vectors.json"), "utf8")) as { forms: Record<string, { rules: Rules; cases: Vector[] }> };

// a shape whose rules are the vectors' own words, Go's kinds of numbers among
// them, which field has no way to write
const ofRules = (rules: Rules) => shape(Object.fromEntries(Object.entries(rules).map(([name, rule]) => [name, { rule }])));
test("the vectors shared with Go, through a route", async () => {
  let lines = 0;
  for (const [name, form] of Object.entries(vectors.forms)) {
    const [line, value, rules] = made("POST /api/v", { input: ofRules(form.rules), handler: ({ input }: { input: unknown }) => input });
    const serve = routeServer([[line, value, rules]], quiet());
    for (const { body, refused, raw } of form.cases) {
      if (raw) continue;
      lines++;
      const res = await ask(serve, line, body);
      const said = (await res.json()) as { codes?: unknown };
      expect([name, body, res.status, said.codes ?? {}]).toEqual([name, body, refused ? 422 : 200, refused ?? {}]);
      // what is let through is let through again: nothing the shape made of it is refused
      if (!refused) expect([name, body, refusedBy(form.rules, said)]).toEqual([name, body, null]);
    }
  }
  expect(lines).toBeGreaterThan(500);
});

test("shape writes the rules of the vectors' vocabulary, every one of them", () => {
  const { rules } = shape({
    t: field.text({ min: 2, max: 5 }), o: field.text({ optional: true }), e: field.text({ format: "email" }), u: field.text({ format: "url", max: 100 }), c: field.choice(["a", "b"]),
    n: field.number({ integer: true, min: 0 }), m: field.number({ optional: true }), b: field.boolean(), l: field.list("number", { min: 1, max: 2 }), g: field.objects(shape({ t: field.text() })), h: field.object(shape({ t: field.text() })),
  });
  expect(rules).toEqual({
    t: { kind: "text", required: true, min: 2, max: 5 }, o: { kind: "text", optional: true }, e: { kind: "text", required: true, max: 254, format: "email" }, u: { kind: "text", required: true, max: 100, format: "url" }, c: { kind: "text", required: true, oneof: ["a", "b"] },
    n: { kind: "float", optional: true, required: true, integer: true, min: 0 }, m: { kind: "float", optional: true }, b: { kind: "bool", optional: true, required: true }, l: { kind: "list", of: "float", min: 1, max: 2 },
    g: { kind: "objects", max: 1000, fields: { t: { kind: "text", required: true } } }, h: { kind: "object", optional: true, required: true, fields: { t: { kind: "text", required: true } } },
  });
  const words = new Set(Object.values(vectors.forms).flatMap((form) => JSON.stringify(form.rules).match(/"(kind|optional|required|min|max|integer|oneof|format|fields|of)":/g) ?? []));
  for (const word of JSON.stringify(rules).match(/"(\w+)":/g)!) if (!/^"(t|o|e|u|c|n|m|b|l|g|h)":$/.test(word)) expect([...words]).toContain(word);
  expect(shaped(rules, {})).toEqual({ t: undefined, e: undefined, u: undefined, c: undefined, l: [], g: [] });
});

describe("what a browser is sent", () => {
  const app = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-ts-routes-"));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    return dir;
  };
  const NOTES = `${IMPORT}import { SECRET } from "../lib/db";
/** a comment of the server's */
export const createNote = route("POST /api/notes/{id}", { input: shape({ title: field.text() }), permit: "notes.write", handler: ({ input }) => ({ id: SECRET + "handler-text" + input.title }) });
export const listNotes = route("GET /api/notes", { handler: () => [SECRET] });
`;
  const DB = `export const SECRET = "the-secret-of-lib-db"; console.log("db opened");\n`;
  const COPY = Object.fromEntries(["route.ts", "rules.ts"].map((name) => [`copy/${name === "route.ts" ? "words.ts" : name}`, readFileSync(join(src, name), "utf8")]));
  const bundle = async (files: Record<string, string>, { read = true, minify = false, copy = false, link = false } = {}) => {
    const dir = app({ ...(link ? {} : { "api/notes.ts": NOTES }), "lib/db.ts": DB, ...files });
    if (link) symlinkSync(join(dir, "backend"), join(dir, "api"), "junction");
    try {
      if (read) await writeRoutes(dir);
      const built = await Bun.build({
        entrypoints: [join(dir, "page.tsx")], target: "browser", throw: false, minify, sourcemap: "external",
        plugins: [...serverRoutes(dir), { name: "alias", setup: (build) => void build.onResolve({ filter: /^(borgo-framework|@\/)/ }, ({ path }) => (path === "borgo-framework" ? { path: join(dir, "borgo.ts") } : path === "borgo-framework/server" ? { path: copy ? join(dir, "copy/words.ts") : join(src, "route.ts") } : { path: join(dir, path.slice(2)) })) }],
      }).catch((error: unknown) => ({ success: false, outputs: [], logs: [error] }));
      return { code: (await built.outputs.find((one) => one.kind === "entry-point")?.text()) ?? "", text: (await Promise.all(built.outputs.map((one) => one.text()))).join("\n"), ok: built.success, said: built.logs.map(String).join("\n") + built.logs.flatMap((one) => ((one as { errors?: unknown[] })?.errors ?? []).map(String)).join("\n") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const BORGO = { "borgo.ts": `export const api = (...a: unknown[]) => (globalThis as any).sent(...a);` };

  for (const [how, files] of Object.entries<Record<string, string>>({
    "an import": { "page.tsx": `import { createNote, listNotes } from "@/api/notes.ts"; globalThis.run = [createNote, listNotes];` },
    "everything at once": { "page.tsx": `import * as notes from "@/api/notes.ts"; globalThis.run = [notes.createNote, notes.listNotes];` },
    "through lib/": { "page.tsx": `import { createNote, listNotes } from "@/lib/calls.ts"; globalThis.run = [createNote, listNotes];`, "lib/calls.ts": `export * from "../api/notes";` },
    "when it is asked for": { "page.tsx": `import("@/api/notes.ts").then((n) => (globalThis.run = [n.createNote, n.listNotes]));` },
  })) {
    test(`${how}: the call, and nothing of the server`, async () => {
      const { text, ok, said } = await bundle({ ...BORGO, ...files });
      expect([ok, said]).toEqual([true, ""]);
      expect(text).toContain("POST /api/notes/{id}");
      for (const secret of ["the-secret-of-lib-db", "handler-text", "db opened", "notes.write", "comment of the server", "shape", "declarationOf"]) expect([secret, text.includes(secret)]).toEqual([secret, false]);
    });
  }
  for (const [how, files, code] of [
    ["another file of api/", { "page.tsx": `import { K } from "@/api/keys.ts"; console.log(K);`, "api/keys.ts": `export const K = "key-of-the-server";` }, "api/keys.ts"],
    ["another file of api/, through lib/", { "page.tsx": `import { K } from "@/lib/again.ts"; console.log(K);`, "lib/again.ts": `export { K } from "../api/keys";`, "api/keys.ts": `export const K = "key-of-the-server";` }, "api/keys.ts"],
    ["a file below api/", { "page.tsx": `import { K } from "@/api/in/keys.ts"; console.log(K);`, "api/in/keys.ts": `export const K = "key-of-the-server";` }, "api/in/keys.ts"],
    ["a Go file, as text", { "page.tsx": `import K from "@/api/keys.go" with { type: "text" }; console.log(K);`, "api/keys.go": `package api // key-of-the-server` }, "api/keys.go"],
    ["a file of api/ that is no script", { "page.tsx": `import K from "@/api/keys.json"; console.log(K);`, "api/keys.json": `{"k":"key-of-the-server"}` }, "api/keys.json"],
    // one folder where the disk does not tell the two apart, and none where it does
    ...(process.platform === "win32" ? [["api/ in capitals", { "page.tsx": `import { K } from "@/API/keys.ts"; console.log(K);`, "api/keys.ts": `export const K = "key-of-the-server";` }, "keys.ts"]] : []),
    ["borgo-framework/server", { "page.tsx": `import { shape } from "borgo-framework/server"; console.log(shape);` }, "borgo-framework/server"],
  ] as [string, Record<string, string>, string][]) {
    test(`${how} stops the build`, async () => {
      const { text, ok, said } = await bundle({ ...BORGO, ...files });
      expect([ok, text]).toEqual([false, ""]);
      expect(said).toContain(code);
      expect(said).toContain("BORGO_E4159");
    });
  }

  // every way around that a review found, beside no route the reader knows: the
  // reader stops it, and where the reader is not asked the bundler does
  const WAYS: [string, Record<string, string>][] = [
    ["route handed on by lib/", { "lib/route.ts": `export { route } from "borgo-framework/server";`, "api/n.ts": `import { route } from "../lib/route"; import { SECRET } from "../lib/db"; export const n = route("GET /api/n", { handler: () => SECRET });` }],
    ["route handed on by lib/, all of it", { "lib/route.ts": `export * from "borgo-framework/server";`, "api/n.ts": `import { route } from "../lib/route"; import { SECRET } from "../lib/db"; export const n = route("GET /api/n", { handler: () => SECRET });` }],
    ["route handed on by lib/, in two steps", { "lib/route.ts": `import { route } from "borgo-framework/server"; export { route };`, "api/n.ts": `import { route } from "../lib/route"; import { SECRET } from "../lib/db"; export const n = route("GET /api/n", { handler: () => SECRET });` }],
    ["import()", { "api/n.ts": `import { SECRET } from "../lib/db"; const { route } = await import("borgo-framework/server"); export const n = route("GET /api/n", { handler: () => SECRET });` }],
    ["require()", { "api/n.ts": `import { SECRET } from "../lib/db"; const { route } = require("borgo-framework/server"); export const n = route("GET /api/n", { handler: () => SECRET });` }],
    ["import *", { "api/n.ts": `import { SECRET } from "../lib/db"; import * as s from "borgo-framework/server"; export const n = s.route("GET /api/n", { handler: () => SECRET });` }],
    ["import * below api/", { "api/in/n.ts": `import { SECRET } from "../../lib/db"; import * as s from "borgo-framework/server"; export const n = s.route("GET /api/n", { handler: () => SECRET });`, "api/n.ts": `export * from "./in/n";` }],
    ["another name", { "api/n.ts": `import { SECRET } from "../lib/db"; import { route as r } from "borgo-framework/server"; export const n = r("GET /api/n", { handler: () => SECRET });` }],
    ["an escaped name", { "api/n.ts": `import { SECRET } from "../lib/db"; import * as s from "borgo-framework\\u002fserver"; export const n = s.route("GET /api/n", { handler: () => SECRET });` }],
    ["a name escaped otherwise", { "api/n.ts": `import { SECRET } from "../lib/db"; import * as s from "\\x62orgo\\-framework/\\u{0073}erver"; export const n = s.route("GET /api/n", { handler: () => SECRET });` }],
    ["a script that is no .ts", { "api/n.tsx": `import { SECRET } from "../lib/db"; import { route } from "borgo-framework/server"; export const n = route("GET /api/n", { handler: () => SECRET });` }],
  ];
  for (const [how, files] of WAYS) {
    const page = { "page.tsx": `import { n } from "@/api/${"api/n.tsx" in files ? "n.tsx" : "n.ts"}"; globalThis.run = n;` };
    test(`${how}: refused by the reader`, async () => {
      const dir = app({ "lib/db.ts": DB, ...files });
      await expect(writeRoutes(dir)).rejects.toThrow(/^(api|lib)\/[^:]+:1: .*BORGO_E7017/);
      rmSync(dir, { recursive: true, force: true });
    });
    for (const minify of [false, true]) {
      test(`${how}: refused by the bundler${minify ? ", minified" : ""}`, async () => {
        const { text, ok, said } = await bundle({ ...BORGO, "api/notes.ts": "", ...files, ...page }, { read: false, minify });
        expect([ok, text]).toEqual([false, ""]);
        expect(said).toContain("BORGO_E4159");
      });
      // a copy of borgo's module under another name is not the file the plugin
      // knows: what comes out is searched all the same
      test(`${how}: found in what comes out${minify ? ", minified" : ""}`, async () => {
        const { ok, said } = await bundle({ ...BORGO, "api/notes.ts": "", ...files, ...page, ...COPY }, { read: false, minify, copy: true });
        expect([ok, said.includes("BORGO_E4159"), said.includes("would hold a route of api/ as the server runs it")]).toEqual([false, true, true]);
      });
    }
  }

  for (const [how, code] of [
    ["createRequire()", `import { createRequire } from "node:module"; const { route } = createRequire(import.meta.url)("borgo-framework/server");`],
    ["require by another name", `const r = require; const { route } = r("borgo-framework/server");`],
    ["a const that has the name", `const m = \`borgo-framework/server\`; const { route } = await import(m);`],
  ] as const)
    test(`${how}: the name is a text of api/, and refused`, async () => {
      const dir = app({ "lib/db.ts": DB, "api/n.ts": `import { SECRET } from "../lib/db"; ${code} export const n = route("GET /api/n", { handler: () => SECRET });` });
      await expect(writeRoutes(dir)).rejects.toThrow(/^api\/n.ts:1: .*BORGO_E7017/);
      rmSync(dir, { recursive: true, force: true });
    });
  test("a type of the module is asked for in either way", async () => {
    const dir = app({ "api/notes.ts": `${NOTES}\nexport type A = import("borgo-framework/server").Shape<1>; export type { Shape } from "borgo-framework/server";`, "lib/db.ts": DB });
    await writeRoutes(dir);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a word of the module that is no way to take it is nobody's business", async () => {
    const dir = app({
      "api/notes.ts": NOTES,
      "lib/db.ts": DB,
      "lib/guard.ts": `import { refuse } from "borgo-framework/server"; import type { Json } from "borgo-framework/server"; export type { Shape } from "borgo-framework/server"; export const no = (x: Json<1>) => refuse(404, String(x));`,
      "pages/docs.tsx": `// import * as s from "borgo-framework/server"
export default () => <code>{"import { route } from 'borgo-framework/server'"}</code>; console.log("borgo-framework/server");`,
    });
    await writeRoutes(dir);
    expect(JSON.parse(readFileSync(join(dir, ".borgo/ts-routes.json"), "utf8")).routes).toHaveLength(2);
    rmSync(dir, { recursive: true, force: true });
  });

  test("api/ as a link to a folder of another name", async () => {
    const files = { "backend/notes.ts": NOTES, "backend/keys.ts": `export const K = "key-of-the-server";`, "lib/db.ts": DB, ...BORGO };
    for (const [page, stops] of [[`import { listNotes } from "@/api/notes.ts"; globalThis.run = listNotes;`, false], [`import { K } from "@/api/keys.ts"; console.log(K);`, true]] as const) for (const at of ["@/api/", "./api/"]) {
      const { text, ok, said } = await bundle({ ...files, "page.tsx": page.replace("@/api/", at) }, { link: true });
      expect([ok, /key-of|secret-of/.test(text), said.includes("BORGO_E4159")]).toEqual([!stops, false, stops]);
      if (!stops) expect(text).toContain("GET /api/notes");
    }
  });

  test("the stub makes the call api() would", async () => {
    const { code: text } = await bundle({ ...BORGO, "page.tsx": `import { createNote, listNotes } from "@/api/notes.ts"; globalThis.run = [createNote, listNotes];` });
    const sent: unknown[] = [];
    const world = { sent: (...a: unknown[]) => void sent.push(a) } as { sent: unknown; run?: ((...a: unknown[]) => void)[] };
    new Function("globalThis", text)(world);
    world.run![0]!({ title: "a" }, { params: { id: 7 }, body: "another" });
    world.run![1]!({ timeout: 5 });
    expect(sent).toEqual([["POST /api/notes/{id}", { params: { id: 7 }, body: { title: "a" } }], ["GET /api/notes", { timeout: 5 }]]);
  });

  test("an app without routes gets no file, and no refusal but of the module", async () => {
    const dir = app({ "api/tasks.go": "package api\n", "api/shared.ts": `export const PAGE = 20;` });
    try {
      await writeRoutes(dir);
      expect(() => readFileSync(join(dir, ".borgo", "ts-routes.json"))).toThrow();
      // and one that had them has nothing left of them
      writeFileSync(join(dir, "api", "notes.ts"), NOTES);
      await writeRoutes(dir);
      expect(readFileSync(join(dir, ".borgo", "ts-routes.gen.ts"), "utf8")).toContain(`import * as file0 from "../api/notes";`);
      rmSync(join(dir, "api", "notes.ts"));
      await writeRoutes(dir);
      expect(() => readFileSync(join(dir, ".borgo", "ts-routes.gen.ts"))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("route() anywhere but in api/*.ts stops the build", async () => {
    for (const at of ["lib/routes.ts", "pages/index.tsx", "api/in/notes.ts"]) {
      const dir = app({ [at]: NOTES });
      await expect(writeRoutes(dir)).rejects.toThrow("BORGO_E7017");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("borgo dev builds both sides for a file of routes", () => {
  expect(rebuildSides("api/notes.ts")).toEqual(["app", "api"]);
  expect(rebuildSides("lib/notes.ts")).toEqual(["app"]);
  expect(rebuildSides("api/tasks.go")).toEqual(["api"]);
});

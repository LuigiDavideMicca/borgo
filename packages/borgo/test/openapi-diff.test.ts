import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareDocuments, DIFF_LIMITS, DIFF_REPORT_VERSION, DIFF_USAGE, diffCommand, diffDocuments, diffReport, readDocument, type Change } from "../src/openapi-diff";
import { openapiCommand } from "../src/openapi";

type Json = Record<string, unknown>;

// one operation, POST /things, whose request body and 200 answer are the two schemas
const doc = (request: Json | null, response: Json | null, more: Json = {}, components: Json = {}): Json => ({
  openapi: "3.1.0",
  info: { title: "t", version: "1" },
  paths: {
    "/things": {
      post: {
        ...(request ? { requestBody: { required: true, content: { "application/json": { schema: request } } } } : {}),
        responses: { "200": { description: "OK", ...(response ? { content: { "application/json": { schema: response } } } : {}) } },
        ...more,
      },
    },
  },
  ...(Object.keys(components).length ? { components: { schemas: components } } : {}),
});

const obj = (properties: Json, required: string[] = [], more: Json = {}): Json => ({ type: "object", properties, ...(required.length ? { required } : {}), ...more });
const str = { type: "string" };
const num = { type: "number" };

const rulesOf = (changes: Change[]) => changes.map((c) => `${c.class}:${c.rule}`).sort();

// the same change of a schema, on the way in and on the way out
const BOTH: Array<{ name: string; oldVersion?: string; old: Json; new: Json; request: string[]; response: string[] }> = [
  {
    name: "a required field added",
    old: obj({ a: str }, ["a"]),
    new: obj({ a: str, b: str }, ["a", "b"]),
    request: ["breaking:request-property-required-added"],
    response: ["non-breaking:response-property-added"],
  },
  {
    name: "an optional field added",
    old: obj({ a: str }, ["a"]),
    new: obj({ a: str, b: str }, ["a"]),
    request: ["non-breaking:request-property-added"],
    response: ["non-breaking:response-property-added"],
  },
  {
    name: "a field removed",
    old: obj({ a: str, b: str }, ["a", "b"]),
    new: obj({ a: str }, ["a"]),
    request: ["non-breaking:request-property-removed"],
    response: ["breaking:response-property-removed"],
  },
  {
    name: "a field removed where the new object takes no other",
    old: obj({ a: str, b: str }, ["a"]),
    new: obj({ a: str }, ["a"], { additionalProperties: false }),
    request: ["breaking:request-additional-properties-closed", "breaking:request-property-removed"],
    response: ["breaking:response-property-removed", "non-breaking:response-additional-properties-closed"],
  },
  {
    name: "a field retyped",
    old: obj({ a: str }, ["a"]),
    new: obj({ a: num }, ["a"]),
    request: ["breaking:request-type-narrowed"],
    response: ["breaking:response-type-widened"],
  },
  {
    name: "a type widened: null allowed too",
    old: obj({ a: str }, ["a"]),
    new: obj({ a: { type: ["string", "null"] } }, ["a"]),
    request: ["non-breaking:request-type-widened"],
    response: ["breaking:response-type-widened"],
  },
  {
    name: "a type narrowed: null no longer",
    old: obj({ a: { type: ["string", "null"] } }, ["a"]),
    new: obj({ a: str }, ["a"]),
    request: ["breaking:request-type-narrowed"],
    response: ["non-breaking:response-type-narrowed"],
  },
  {
    name: "integer where number was",
    old: num,
    new: { type: "integer" },
    request: ["breaking:request-type-narrowed"],
    response: ["non-breaking:response-type-narrowed"],
  },
  {
    name: "an enum loses a value",
    old: { type: "string", enum: ["a", "b"] },
    new: { type: "string", enum: ["a"] },
    request: ["breaking:request-enum-narrowed"],
    response: ["non-breaking:response-enum-narrowed"],
  },
  {
    name: "an enum gains a value",
    old: { type: "string", enum: ["a"] },
    new: { type: "string", enum: ["a", "b"] },
    request: ["non-breaking:request-enum-widened"],
    response: ["breaking:response-enum-widened"],
  },
  {
    name: "an enum where any string was",
    old: str,
    new: { type: "string", enum: ["a"] },
    request: ["breaking:request-enum-narrowed"],
    response: ["non-breaking:response-enum-narrowed"],
  },
  {
    name: "a const is an enum of one",
    old: { const: "a" },
    new: { enum: ["a", "b"] },
    request: ["non-breaking:request-enum-widened"],
    response: ["breaking:response-enum-widened"],
  },
  {
    name: "a field becomes required",
    old: obj({ a: str }),
    new: obj({ a: str }, ["a"]),
    request: ["breaking:request-property-became-required"],
    response: ["non-breaking:response-property-became-required"],
  },
  {
    name: "a field becomes optional",
    old: obj({ a: str }, ["a"]),
    new: obj({ a: str }),
    request: ["non-breaking:request-property-became-optional"],
    response: ["breaking:response-property-became-optional"],
  },
  {
    name: "the items of a list retyped",
    old: { type: "array", items: str },
    new: { type: "array", items: num },
    request: ["breaking:request-type-narrowed"],
    response: ["breaking:response-type-widened"],
  },
  {
    name: "a union gains an alternative",
    old: { anyOf: [obj({ a: str }), str] },
    new: { anyOf: [obj({ a: str }), str, num] },
    request: ["non-breaking:request-type-widened"],
    response: ["breaking:response-type-widened"],
  },
  {
    name: "a union loses an alternative",
    old: { anyOf: [obj({ a: str }), str, num] },
    new: { anyOf: [obj({ a: str }), str] },
    request: ["breaking:request-type-narrowed"],
    response: ["non-breaking:response-type-narrowed"],
  },
  {
    name: "a bound tightened",
    old: { type: "string", maxLength: 100 },
    new: { type: "string", maxLength: 10 },
    request: ["breaking:request-constraint-tightened"],
    response: ["non-breaking:response-constraint-tightened"],
  },
  {
    name: "a bound loosened",
    old: { type: "string", maxLength: 10 },
    new: { type: "string", maxLength: 100 },
    request: ["non-breaking:request-constraint-loosened"],
    response: ["unknown:response-constraint-loosened"],
  },
  {
    name: "a pattern changed",
    old: { type: "string", pattern: "^a" },
    new: { type: "string", pattern: "^b" },
    request: ["unknown:request-pattern-changed"],
    response: ["unknown:response-pattern-changed"],
  },
  {
    name: "an allOf that differs is not judged",
    old: { allOf: [obj({ a: str }), obj({ b: str })] },
    new: { allOf: [obj({ a: str }), obj({ b: num })] },
    request: ["unknown:request-composition"],
    response: ["unknown:response-composition"],
  },
  {
    name: "a oneOf that differs is not judged",
    old: { oneOf: [str, num] },
    new: { oneOf: [str] },
    request: ["unknown:request-composition"],
    response: ["unknown:response-composition"],
  },
  {
    name: "an allOf that is the same says nothing",
    old: { allOf: [obj({ a: str }), obj({ b: str })] },
    new: { allOf: [obj({ a: str }), obj({ b: str })] },
    request: [],
    response: [],
  },
  {
    name: "nullable of 3.0 is null of 3.1",
    // the old document is one of 3.0: nullable is a keyword there, and only there
    oldVersion: "3.0.3",
    old: { type: "string", nullable: true },
    new: { type: ["string", "null"] },
    request: [],
    response: [],
  },
  {
    name: "descriptions and examples are not the contract",
    old: { type: "string", description: "a" },
    new: { type: "string", description: "b", example: "x" },
    request: [],
    response: [],
  },
];

describe("a schema is compared with its direction", () => {
  for (const row of BOTH) {
    const old = (d: Json): Json => (row.oldVersion ? { ...d, openapi: row.oldVersion } : d);
    test(`${row.name}: in a request`, () => {
      expect(rulesOf(diffDocuments(old(doc(row.old, null)), doc(row.new, null)))).toEqual(row.request);
    });
    test(`${row.name}: in a response`, () => {
      expect(rulesOf(diffDocuments(old(doc(null, row.old)), doc(null, row.new)))).toEqual(row.response);
    });
  }
});

// the changes that are of the operation, not of a schema
const op = (operation: Json, path = "/things", method = "get"): Json => ({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { [path]: { [method]: { responses: { "200": { description: "OK" } }, ...operation } } } });
const param = (name: string, where: string, required: boolean, schema: Json = str): Json => ({ name, in: where, required, schema });

const OPERATIONS: Array<{ name: string; old: Json; new: Json; want: string[] }> = [
  { name: "a path removed", old: op({}), new: { ...op({}), paths: {} }, want: ["breaking:path-removed"] },
  { name: "a path added", old: { ...op({}), paths: {} }, new: op({}), want: ["non-breaking:path-added"] },
  {
    name: "a method removed",
    old: { ...op({}), paths: { "/things": { get: { responses: {} }, post: { responses: {} } } } },
    new: { ...op({}), paths: { "/things": { get: { responses: {} } } } },
    want: ["breaking:operation-removed"],
  },
  {
    name: "a method added",
    old: { ...op({}), paths: { "/things": { get: { responses: {} } } } },
    new: { ...op({}), paths: { "/things": { get: { responses: {} }, post: { responses: {} } } } },
    want: ["non-breaking:operation-added"],
  },
  { name: "a path parameter renamed is the same path", old: op({}, "/things/{id}"), new: op({}, "/things/{thingId}"), want: [] },
  { name: "a required parameter added", old: op({}), new: op({ parameters: [param("q", "query", true)] }), want: ["breaking:parameter-required-added"] },
  { name: "an optional parameter added", old: op({}), new: op({ parameters: [param("q", "query", false)] }), want: ["non-breaking:parameter-added"] },
  { name: "a parameter removed", old: op({ parameters: [param("q", "query", false)] }), new: op({}), want: ["non-breaking:parameter-removed"] },
  {
    name: "a parameter becomes required",
    old: op({ parameters: [param("q", "query", false)] }),
    new: op({ parameters: [param("q", "query", true)] }),
    want: ["breaking:parameter-became-required"],
  },
  {
    name: "a parameter retyped is a request retyped",
    old: op({ parameters: [param("q", "query", false)] }),
    new: op({ parameters: [param("q", "query", false, { type: "integer" })] }),
    want: ["breaking:request-type-narrowed"],
  },
  {
    name: "a parameter of the path item is the operation's too",
    old: { ...op({}), paths: { "/things": { parameters: [param("q", "query", false)], get: { responses: {} } } } },
    new: { ...op({}), paths: { "/things": { get: { parameters: [param("q", "query", false)], responses: {} } } } },
    want: [],
  },
  {
    name: "a body where there was none, required",
    old: op({}, "/things", "post"),
    new: op({ requestBody: { required: true, content: { "application/json": { schema: str } } } }, "/things", "post"),
    want: ["breaking:request-body-required-added"],
  },
  {
    name: "a body where there was none, optional",
    old: op({}, "/things", "post"),
    new: op({ requestBody: { content: { "application/json": { schema: str } } } }, "/things", "post"),
    want: ["non-breaking:request-body-added"],
  },
  {
    name: "a body becomes required",
    old: op({ requestBody: { content: { "application/json": { schema: str } } } }, "/things", "post"),
    new: op({ requestBody: { required: true, content: { "application/json": { schema: str } } } }, "/things", "post"),
    want: ["breaking:request-body-became-required"],
  },
  {
    name: "a request media type removed",
    old: op({ requestBody: { content: { "application/json": { schema: str }, "multipart/form-data": { schema: str } } } }, "/things", "post"),
    new: op({ requestBody: { content: { "application/json": { schema: str } } } }, "/things", "post"),
    want: ["breaking:request-media-type-removed"],
  },
  {
    name: "a success status removed",
    old: op({ responses: { "200": { description: "" }, "201": { description: "" } } }),
    new: op({ responses: { "200": { description: "" } } }),
    want: ["breaking:response-success-removed"],
  },
  {
    name: "a success status added",
    old: op({ responses: { "200": { description: "" } } }),
    new: op({ responses: { "200": { description: "" }, "202": { description: "" } } }),
    want: ["unknown:response-success-added"],
  },
  {
    name: "an error status added",
    old: op({ responses: { "200": { description: "" } } }),
    new: op({ responses: { "200": { description: "" }, "409": { description: "" } } }),
    want: ["non-breaking:response-status-added"],
  },
  {
    name: "an error status removed",
    old: op({ responses: { "200": { description: "" }, "409": { description: "" } } }),
    new: op({ responses: { "200": { description: "" } } }),
    want: ["non-breaking:response-status-removed"],
  },
  {
    name: "a response media type removed",
    old: op({ responses: { "200": { description: "", content: { "application/json": { schema: str }, "text/plain": { schema: str } } } } }),
    new: op({ responses: { "200": { description: "", content: { "application/json": { schema: str } } } } }),
    want: ["breaking:response-media-type-removed"],
  },
  { name: "authentication asked where none was", old: op({}), new: op({ security: [{ session: [] }] }), want: ["breaking:security-tightened"] },
  {
    name: "the document's own security is the operation's",
    old: { ...op({}), security: [{ session: [] }] },
    new: op({ security: [{ session: [] }] }),
    want: [],
  },
  { name: "a limit changed", old: op({ "x-borgo-limit": { most: 10, per: "1m" } }), new: op({ "x-borgo-limit": { most: 5, per: "1m" } }), want: ["info:limit-changed"] },
];

describe("the changes of an operation", () => {
  for (const row of OPERATIONS) {
    test(row.name, () => {
      expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.want);
    });
  }
});

describe("references", () => {
  test("a local reference is followed, and a renamed component is no change", () => {
    const before = doc(null, { $ref: "#/components/schemas/Task" }, {}, { Task: obj({ id: str }, ["id"]) });
    const after = doc(null, { $ref: "#/components/schemas/TaskV1" }, {}, { TaskV1: obj({ id: str }, ["id"]) });
    expect(diffDocuments(before, after)).toEqual([]);
  });

  test("a change behind a reference is found where it is used", () => {
    const before = doc(null, { $ref: "#/components/schemas/Task" }, {}, { Task: obj({ id: str, done: { type: "boolean" } }, ["id"]) });
    const after = doc(null, { $ref: "#/components/schemas/Task" }, {}, { Task: obj({ id: str }, ["id"]) });
    const changes = diffDocuments(before, after);
    expect(rulesOf(changes)).toEqual(["breaking:response-property-removed"]);
    // said at the schema, with the place that uses it
    expect(changes[0]!.where).toBe("#/components/schemas/Task.done");
    expect(changes[0]!.operations).toEqual(["POST /things response 200 application/json"]);
    expect(changes[0]!.message).toContain("done");
  });

  test("a schema that names itself is compared once", () => {
    const tree = (leaf: Json) => ({ Node: obj({ value: leaf, children: { type: "array", items: { $ref: "#/components/schemas/Node" } } }, ["value"]) });
    const same = diffDocuments(doc(null, { $ref: "#/components/schemas/Node" }, {}, tree(str)), doc(null, { $ref: "#/components/schemas/Node" }, {}, tree(str)));
    expect(same).toEqual([]);
    const changed = diffDocuments(doc(null, { $ref: "#/components/schemas/Node" }, {}, tree(str)), doc(null, { $ref: "#/components/schemas/Node" }, {}, tree(num)));
    expect(rulesOf(changed)).toEqual(["breaking:response-type-widened"]);
  });

  test("a reference that is only itself is said, not followed for ever", () => {
    const loop = { A: { $ref: "#/components/schemas/B" }, B: { $ref: "#/components/schemas/A" } };
    const changes = diffDocuments(doc(null, str, {}, loop), doc(null, { $ref: "#/components/schemas/A" }, {}, loop));
    expect(rulesOf(changes)).toEqual(["unknown:response-reference"]);
  });

  test("a reference to another file is never opened: the same text is unchanged, another is not judged", () => {
    const same = diffDocuments(doc(null, { $ref: "../../etc/passwd#/x" }), doc(null, { $ref: "../../etc/passwd#/x" }));
    // not a change, and said: what it names was not read
    expect(rulesOf(same)).toEqual(["info:response-reference-not-opened"]);
    const other = diffDocuments(doc(null, { $ref: "a.yaml#/x" }), doc(null, { $ref: "https://example.com/b.yaml#/x" }));
    expect(rulesOf(other)).toEqual(["unknown:response-reference"]);
    expect(rulesOf(diffDocuments(doc(null, str), doc(null, { $ref: "#/components/schemas/Missing" })))).toEqual(["unknown:response-reference"]);
  });

  test("a pointer does not reach what an object inherits", () => {
    const changes = diffDocuments(doc(null, str), doc(null, { $ref: "#/__proto__/constructor" }));
    expect(rulesOf(changes)).toEqual(["unknown:response-reference"]);
  });

  test("a parameter and a response that are references are followed", () => {
    const before = { ...op({ parameters: [{ $ref: "#/components/parameters/Q" }], responses: { "200": { $ref: "#/components/responses/Ok" } } }), components: { parameters: { Q: param("q", "query", false) }, responses: { Ok: { description: "", content: { "application/json": { schema: str } } } } } };
    const after = { ...op({ parameters: [{ $ref: "#/components/parameters/Q" }], responses: { "200": { $ref: "#/components/responses/Ok" } } }), components: { parameters: { Q: param("q", "query", true) }, responses: { Ok: { description: "", content: { "application/json": { schema: num } } } } } };
    expect(rulesOf(diffDocuments(before, after))).toEqual(["breaking:parameter-became-required", "breaking:response-type-widened"]);
  });
});

describe("a hostile document costs a bounded time", () => {
  test("a schema nested past the depth is not judged", () => {
    const deep = (leaf: Json) => {
      let schema: Json = leaf;
      for (let i = 0; i < 200; i++) schema = { type: "array", items: schema };
      return schema;
    };
    const changes = diffDocuments(doc(null, deep(str)), doc(null, deep(num)));
    expect(rulesOf(changes)).toEqual(["incomplete:response-too-deep"]);
  });

  test("a document of many schemas stops at its budget, and says so", () => {
    const wide = (leaf: Json) => {
      // each level names the one below twice: 2^24 comparisons if none were bounded
      const schemas: Json = { L0: obj({ a: leaf }) };
      for (let i = 1; i <= 24; i++) schemas[`L${i}`] = obj({ a: { $ref: `#/components/schemas/L${i - 1}` }, b: { type: "array", items: { $ref: `#/components/schemas/L${i - 1}` } } });
      return schemas;
    };
    const t0 = performance.now();
    const changes = diffDocuments(doc(null, { $ref: "#/components/schemas/L24" }, {}, wide(str)), doc(null, { $ref: "#/components/schemas/L24" }, {}, wide(num)));
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(changes.length).toBeLessThan(2000);
    expect(changes.length).toBeGreaterThan(0);
  });

  test("what is not an object where one is expected is not read as nothing: the pair is not compared, and nothing is thrown", () => {
    const odd = { openapi: "3.1.0", info: {}, paths: { "/a": { get: "no", post: { parameters: "no", responses: [1, 2], requestBody: 7 } }, "/b": null } };
    expect(() => diffDocuments(odd, odd)).not.toThrow();
    expect(rulesOf(diffDocuments(odd, odd))).toEqual(["incomplete:not-a-document"]);
    expect(diffDocuments(odd, odd)[0]!.where).toBe("paths./a.get");
  });
});

describe("borgo openapi diff", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-openapi-diff-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
    return name;
  };
  const run = (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = diffCommand(argv, dir, { out: (text) => out.push(text), err: (text) => err.push(text) });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const before = write("old.json", doc(obj({ a: str }, ["a"]), obj({ id: str, name: str }, ["id"])));
  const safe = write("safe.json", doc(obj({ a: str, b: str }, ["a"]), obj({ id: str, name: str, more: str }, ["id"])));
  const broken = write("broken.json", doc(obj({ a: str, b: str }, ["a", "b"]), obj({ id: str }, ["id"])));
  const unsure = write("unsure.json", doc(obj({ a: { type: "string", pattern: "^x" } }, ["a"]), obj({ id: str, name: str }, ["id"])));

  test("no break is exit 0, a break is exit 1", () => {
    expect(run([before, before]).code).toBe(0);
    expect(run([before, safe]).code).toBe(0);
    const r = run([before, broken]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("POST /things");
    expect(r.out).toContain("2 breaking");
  });

  test("what could not be told is exit 1, and exit 0 with --allow-unknown", () => {
    const closed = run([before, unsure]);
    expect(closed.code).toBe(1);
    expect(closed.out).toContain("1 it could not judge");
    expect(run([before, unsure, "--allow-unknown"]).code).toBe(0);
    expect(JSON.parse(run([before, unsure, "--json"]).out)).toMatchObject({ ok: false, complete: true, counts: { breaking: 0, unknown: 1 } });
    expect(JSON.parse(run([before, unsure, "--json", "--allow-unknown"]).out)).toMatchObject({ ok: true, complete: true });
    // a break is a break with the flag too
    expect(run([before, broken, "--allow-unknown"]).code).toBe(1);
    // the flag of the first version is gone, not a silent no-op
    expect(run([before, unsure, "--strict"]).code).toBe(2);
  });

  test("--json is one object with its version", () => {
    const r = run([before, broken, "--json"]);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out) as ReturnType<typeof diffReport>;
    expect(report.version).toBe(DIFF_REPORT_VERSION);
    expect(DIFF_REPORT_VERSION).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.counts).toEqual({ breaking: 2, incomplete: 0, unknown: 0, "non-breaking": 0, info: 0 });
    expect(report.changes.map((c) => c.rule).sort()).toEqual(["request-property-required-added", "response-property-removed"]);
    for (const change of report.changes) expect(Object.keys(change).sort()).toEqual(["class", "message", "rule", "where"]);
  });

  test("a YAML document is read too", () => {
    const yaml = write("old.yaml", 'openapi: "3.0.3"\ninfo: { title: t, version: "1" }\npaths:\n  /things:\n    get:\n      responses:\n        "200": { description: OK }\n');
    const next = write("new.yaml", 'openapi: "3.0.3"\ninfo: { title: t, version: "2" }\npaths: {}\n');
    const r = run([yaml, next]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("/things");
    expect(r.out).toContain("with GET");
  });

  test("what is not an OpenAPI 3 document, or is not there, is exit 2 with its code", () => {
    const swagger = write("swagger.json", { swagger: "2.0", paths: {} });
    const text = write("text.json", "{ not json");
    for (const file of [swagger, text, "missing.json"]) {
      const r = run([before, file]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("BORGO_E5004");
    }
    const json = run([before, swagger, "--json"]);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out)).toMatchObject({ version: 1, ok: false, code: "BORGO_E5004" });
  });

  test("the arguments are two files at most, and the flags it knows", () => {
    expect(run([]).code).toBe(2);
    expect(run([before, safe, safe]).code).toBe(2);
    expect(run([before, safe, "--nope"]).code).toBe(2);
    expect(run(["--help"]).code).toBe(0);
  });

  test("a document over the size it reads is refused", () => {
    expect(() => readDocument(dir, "old.json", 10)).toThrow(/BORGO_E5004/);
  });

  test("with one file, the other is the app's own document as borgo openapi writes it", () => {
    const app = mkdtempSync(join(tmpdir(), "borgo-openapi-diff-app-"));
    try {
      const { mkdirSync } = require("node:fs") as typeof import("node:fs");
      mkdirSync(join(app, ".borgo"));
      const routes = (response: string) => ({ version: 1, routes: [{ method: "GET", path: "/api/tasks", pattern: "GET /api/tasks", handler: "tasks.List", response, query: null, status: [200], session: "", auth: null }] });
      writeFileSync(join(app, ".borgo/api-types.d.ts"), "export interface Task { id: string; title: string }\nexport interface Slim { id: string }\n");
      writeFileSync(join(app, ".borgo/api-routes.json"), JSON.stringify(routes("Task")));
      let kept = "";
      expect(openapiCommand([], app, (text) => (kept += text))).toBe(0);
      writeFileSync(join(app, "openapi.json"), kept);
      const io = { out: () => {}, err: () => {} };
      expect(diffCommand(["openapi.json"], app, io)).toBe(0);
      writeFileSync(join(app, ".borgo/api-routes.json"), JSON.stringify(routes("Slim")));
      expect(diffCommand(["openapi.json"], app, io)).toBe(1);
      // and `borgo openapi diff` is reached through the command itself
      expect(openapiCommand(["diff", "openapi.json", "--json"], app, () => {})).toBe(1);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// a real api: shared schemas, headers, media types, paths, and what is not judged

describe("a schema many operations share", () => {
  const api = (task: Json, user: Json): Json => ({
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    paths: Object.fromEntries(
      ["/tasks", "/tasks/{id}", "/projects/{id}/tasks", "/me/tasks"].map((path) => [
        path,
        {
          get: { responses: { "200": { description: "OK", content: { "application/json": { schema: path === "/tasks/{id}" ? { $ref: "#/components/schemas/Task" } : { type: "array", items: { $ref: "#/components/schemas/Task" } } } } } } },
          ...(path === "/tasks" ? { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Task" } } } }, responses: { "201": { description: "made" } } } } : {}),
        },
      ]),
    ),
    components: { schemas: { Task: task, User: user } },
  });
  const user = (more: Json = {}) => obj({ id: str, ...more }, ["id"]);
  const task = (more: Json = {}) => obj({ id: str, owner: { $ref: "#/components/schemas/User" }, ...more }, ["id"]);

  test("a change in it is one change, with the operations it reaches", () => {
    const changes = diffDocuments(api(task({ done: { type: "boolean" } }), user()), api(task(), user()));
    expect(changes.map((c) => `${c.class}:${c.rule} ${c.where}`).sort()).toEqual(["breaking:response-property-removed #/components/schemas/Task.done", "non-breaking:request-property-removed #/components/schemas/Task.done"]);
    const response = changes.find((c) => c.class === "breaking")!;
    expect(response.operations).toEqual(["GET /me/tasks response 200 application/json[]", "GET /projects/{id}/tasks response 200 application/json[]", "GET /tasks response 200 application/json[]", "GET /tasks/{id} response 200 application/json"]);
    expect(changes.find((c) => c.class === "non-breaking")!.operations).toEqual(["POST /tasks request application/json"]);
  });

  test("a schema inside a schema is said at the innermost one", () => {
    const changes = diffDocuments(api(task(), user({ email: str })), api(task(), user()));
    expect(changes.map((c) => `${c.rule} ${c.where} ${c.operations!.length}`).sort()).toEqual(["request-property-removed #/components/schemas/User.email 1", "response-property-removed #/components/schemas/User.email 4"]);
    expect(changes.find((c) => c.rule.startsWith("response"))!.operations![0]).toBe("GET /me/tasks response 200 application/json[].owner");
  });

  test("the report counts it once, and prints who uses it", () => {
    const changes = diffDocuments(api(task({ done: { type: "boolean" } }), user()), api(task(), user()));
    const report = diffReport(changes);
    expect(report.counts).toEqual({ breaking: 1, incomplete: 0, unknown: 0, "non-breaking": 1, info: 0 });
    expect(report.changes[0]!.operations!.length).toBe(4);
    // a change that is not behind a reference has no list
    expect(Object.keys(diffReport(diffDocuments(doc(null, obj({ a: str })), doc(null, obj({}))))!.changes[0]!)).toEqual(["class", "rule", "where", "message"]);
  });

  test("the same schema under two names is not shared: it is said where it is used", () => {
    const before = doc(null, { $ref: "#/components/schemas/Old" }, {}, { Old: obj({ a: str, b: str }) });
    const after = doc(null, { $ref: "#/components/schemas/New" }, {}, { New: obj({ a: str }) });
    const changes = diffDocuments(before, after);
    expect(changes.map((c) => c.where)).toEqual(["POST /things response 200 application/json.b"]);
    expect(changes[0]!.operations).toBeUndefined();
  });
});

describe("the headers and the media types of an answer", () => {
  const withHeaders = (headers: Json, type = "application/json"): Json => {
    const d = doc(null, null) as { paths: { "/things": { post: { responses: Record<string, Json> } } } };
    d.paths["/things"].post.responses["200"] = { description: "OK", headers, content: { [type]: { schema: str } } };
    return d as unknown as Json;
  };
  const HEADERS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "a header removed", old: { "X-Total": { schema: num, required: true } }, new: {}, rules: ["breaking:response-header-removed"] },
    { name: "an optional header removed", old: { "X-Total": { schema: num } }, new: {}, rules: ["breaking:response-header-removed"] },
    { name: "a header added", old: {}, new: { "X-Total": { schema: num } }, rules: ["non-breaking:response-header-added"] },
    { name: "a header's name in another case", old: { "X-Total": { schema: num } }, new: { "x-total": { schema: num } }, rules: [] },
    { name: "a header that may now be left out", old: { "X-Total": { schema: num, required: true } }, new: { "X-Total": { schema: num } }, rules: ["breaking:response-header-became-optional"] },
    { name: "a header that is now always sent", old: { "X-Total": { schema: num } }, new: { "X-Total": { schema: num, required: true } }, rules: ["non-breaking:response-header-became-required"] },
    { name: "a header of another type", old: { "X-Total": { schema: { type: "integer" } } }, new: { "X-Total": { schema: { type: "string" } } }, rules: ["breaking:response-type-widened"] },
    { name: "a header with one value fewer", old: { "X-Kind": { schema: { type: "string", enum: ["a", "b"] } } }, new: { "X-Kind": { schema: { type: "string", enum: ["a"] } } }, rules: ["non-breaking:response-enum-narrowed"] },
    { name: "Content-Type as a header says nothing", old: { "Content-Type": { schema: str } }, new: {}, rules: [] },
  ];
  for (const row of HEADERS) {
    test(row.name, () => {
      expect(rulesOf(diffDocuments(withHeaders(row.old), withHeaders(row.new)))).toEqual(row.rules);
    });
  }

  test("a header that is a reference is followed, and one outside the document is said", () => {
    const withRef = (header: Json): Json => ({ ...withHeaders({ "X-Rate": { $ref: "#/components/headers/Rate" } }), components: { headers: { Rate: header } } });
    expect(rulesOf(diffDocuments(withRef({ schema: { type: "integer" } }), withRef({ schema: { type: "string" } })))).toEqual(["breaking:response-type-widened"]);
    expect(rulesOf(diffDocuments(withHeaders({ "X-Rate": { $ref: "other.yaml#/Rate" } }), withHeaders({ "X-Rate": { $ref: "other.yaml#/Rate" } })))).toEqual(["unknown:response-header-reference", "unknown:response-header-reference"]);
  });

  test("a parameter of the media type that changes is not judged, in the answer and in the body", () => {
    expect(rulesOf(diffDocuments(withHeaders({}, "application/json; charset=utf-8"), withHeaders({}, "application/json; charset=iso-8859-1")))).toEqual(["unknown:response-media-type-parameters-changed"]);
    expect(rulesOf(diffDocuments(withHeaders({}, "application/json"), withHeaders({}, "application/json;profile=v2")))).toEqual(["unknown:response-media-type-parameters-changed"]);
    expect(rulesOf(diffDocuments(withHeaders({}, "application/json;charset=utf-8"), withHeaders({}, "Application/JSON; Charset = UTF-8")))).toEqual([]);
    const body = (type: string): Json => {
      const d = doc(str, null) as { paths: { "/things": { post: { requestBody: { content: Json } } } } };
      d.paths["/things"].post.requestBody.content = { [type]: { schema: str } };
      return d as unknown as Json;
    };
    expect(rulesOf(diffDocuments(body("text/csv; header=present"), body("text/csv; header=absent")))).toEqual(["unknown:request-media-type-parameters-changed"]);
  });
});

describe("the paths", () => {
  const at = (paths: Record<string, Json>): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths });
  const get = (schema: Json = str): Json => ({ get: { responses: { "200": { description: "OK", content: { "application/json": { schema } } } } } });

  test("a variable renamed in its place is no change", () => {
    expect(diffDocuments(at({ "/tasks/{id}/notes/{n}": get() }), at({ "/tasks/{taskId}/notes/{noteId}": get() }))).toEqual([]);
  });

  test("two paths that become one address are a break", () => {
    const changes = diffDocuments(at({ "/tasks/{id}": get() }), at({ "/tasks/{id}": get(), "/tasks/{slug}": get() }));
    expect(changes.map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["breaking:path-ambiguous /tasks/{id} and /tasks/{slug}", "non-breaking:path-added /tasks/{slug}"]);
    // also when the one there was is renamed into one of them
    expect(rulesOf(diffDocuments(at({ "/tasks/{id}": get() }), at({ "/tasks/{a}": get(), "/tasks/{b}": get() })))).toEqual(["breaking:path-ambiguous", "breaking:path-removed", "non-breaking:path-added", "non-breaking:path-added"]);
  });

  test("an address that already had two names is said, and each is compared with itself", () => {
    const before = at({ "/tasks/{id}": get(str), "/tasks/{slug}": get(str) });
    const after = at({ "/tasks/{id}": get(str), "/tasks/{slug}": get(num) });
    expect(diffDocuments(before, after).map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["unknown:path-ambiguous /tasks/{id} and /tasks/{slug}", "breaking:response-type-widened GET /tasks/{slug} response 200 application/json"]);
    // two that become one name again
    expect(rulesOf(diffDocuments(before, at({ "/tasks/{id}": get(str) })))).toEqual(["breaking:path-removed"]);
  });
});

describe("a document of another api, 3.1, with what this does not judge", () => {
  // the shape of a payments api: webhooks, callbacks, links, shared parameters and headers
  const payments = (v: { amount?: Json; webhook?: Json; callback?: Json; link?: Json; rate?: Json } = {}): Json => ({
    openapi: "3.1.0",
    info: { title: "Payments", version: "2026-01-01" },
    servers: [{ url: "https://api.payments.example/v1" }],
    security: [{ bearer: [] }],
    webhooks: {
      "charge.succeeded": { post: { requestBody: { content: { "application/json": { schema: v.webhook ?? { $ref: "#/components/schemas/Charge" } } } }, responses: { "200": { description: "taken" } } } },
    },
    paths: {
      "/charges": {
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        post: {
          operationId: "createCharge",
          requestBody: { required: true, content: { "application/json": { schema: obj({ amount: v.amount ?? { type: "integer", minimum: 1 }, currency: { type: "string", enum: ["eur", "usd"] }, notify: { type: "string", format: "uri" } }, ["amount", "currency"]) } } },
          callbacks: { settled: { "{$request.body#/notify}": { post: { requestBody: { content: { "application/json": { schema: v.callback ?? { $ref: "#/components/schemas/Charge" } } } }, responses: { "204": { description: "ok" } } } } } },
          responses: {
            "201": {
              description: "created",
              headers: { "X-RateLimit-Remaining": { $ref: "#/components/headers/Remaining" }, Location: { schema: { type: "string", format: "uri" }, required: true } },
              content: { "application/json": { schema: { $ref: "#/components/schemas/Charge" } } },
              links: { refund: v.link ?? { operationId: "refundCharge", parameters: { id: "$response.body#/id" } } },
            },
            "4XX": { $ref: "#/components/responses/Problem" },
          },
        },
      },
      "/charges/{id}/refunds": {
        post: { operationId: "refundCharge", parameters: [{ name: "id", in: "path", required: true, schema: str }], responses: { "201": { description: "refunded", content: { "application/json": { schema: { $ref: "#/components/schemas/Charge" } } } }, default: { $ref: "#/components/responses/Problem" } } },
      },
    },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      parameters: { IdempotencyKey: { name: "Idempotency-Key", in: "header", schema: { type: "string", maxLength: 255 } } },
      headers: { Remaining: v.rate ?? { schema: { type: "integer" } } },
      responses: { Problem: { description: "a problem", content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } } },
      schemas: {
        Charge: { type: "object", required: ["id", "amount", "status"], properties: { id: str, amount: { type: "integer" }, status: { enum: ["pending", "succeeded", "failed"] }, refunded: { type: ["boolean", "null"] }, source: { oneOf: [{ $ref: "#/components/schemas/Card" }, { type: "null" }] } } },
        Card: { type: "object", properties: { last4: { type: "string", pattern: "^[0-9]{4}$" }, parent: { allOf: [{ $ref: "#/components/schemas/Card" }] } } },
        Problem: { type: "object", properties: { type: str, title: str, status: { type: "integer" } }, additionalProperties: true },
      },
    },
  });

  test("the same document is no change, with its cycles through allOf and oneOf", () => {
    expect(diffDocuments(payments(), payments())).toEqual([]);
  });

  test("webhooks, callbacks and links that differ are said and not judged", () => {
    expect(diffDocuments(payments(), payments({ webhook: obj({ id: num }) })).map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["unknown:webhooks-not-compared webhooks"]);
    expect(diffDocuments(payments(), payments({ callback: obj({ id: num }) })).map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["unknown:callbacks-not-compared POST /charges"]);
    expect(diffDocuments(payments(), payments({ link: { operationId: "createCharge" } })).map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["unknown:links-not-compared POST /charges response 201"]);
    const gone = payments();
    delete (gone as { webhooks?: unknown }).webhooks;
    expect(rulesOf(diffDocuments(payments(), gone))).toEqual(["unknown:webhooks-not-compared"]);
  });

  test("what it does judge there: a bound of the body, a shared header", () => {
    expect(diffDocuments(payments(), payments({ amount: { type: "integer", minimum: 50 } })).map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["breaking:request-constraint-tightened POST /charges request application/json.amount"]);
    const header = diffDocuments(payments(), payments({ rate: { schema: { type: "string" } } }));
    expect(header.map((c) => `${c.class}:${c.rule} ${c.where}`)).toEqual(["breaking:response-type-widened POST /charges response 201 header x-ratelimit-remaining"]);
  });

  test("a composition that changes inside a cycle is 'could not tell', and ends", () => {
    const changed = payments();
    ((changed.components as Json).schemas as Record<string, Json>).Card = { type: "object", properties: { last4: str, parent: { allOf: [{ $ref: "#/components/schemas/Card" }, { required: ["last4"] }] } } };
    const started = performance.now();
    const changes = diffDocuments(payments(), changed);
    expect(performance.now() - started).toBeLessThan(2000);
    // the callback and the webhook carry the same schema: they differ too, and are said
    expect(rulesOf(changes)).toEqual(["unknown:callbacks-not-compared", "unknown:response-composition", "unknown:webhooks-not-compared"]);
    expect(changes.find((c) => c.rule === "response-composition")!.operations).toEqual(["POST /charges response 201 application/json", "POST /charges/{id}/refunds response 201 application/json"]);
  });
});

describe("documents made to be expensive, or to be read as something else", () => {
  const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-hostile-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const run = (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const started = performance.now();
    const code = diffCommand(argv, tmp, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out: out.join("\n"), err: err.join("\n"), ms: performance.now() - started };
  };
  writeFileSync(join(tmp, "ok.json"), JSON.stringify(doc(str, str)));

  test("JSON nested a hundred thousand deep is refused or bounded, and never a crash", () => {
    writeFileSync(join(tmp, "deep.json"), `{"openapi":"3.1.0","paths":${'{"a":'.repeat(100_000)}1${"}".repeat(100_000)}}`);
    const r = run(["deep.json", "ok.json"]);
    expect([1, 2]).toContain(r.code);
    expect(r.ms).toBeLessThan(5000);
    // and one nested deep where schemas are read
    const nest = (n: number): Json => (n === 0 ? str : { type: "array", items: nest(n - 1) });
    writeFileSync(join(tmp, "nested.json"), JSON.stringify(doc(null, nest(3000))));
    writeFileSync(join(tmp, "nested2.json"), JSON.stringify(doc(null, { ...nest(3000), maxItems: 2 })));
    // not read to the end is not "no break": exit 2, with or without the flag
    const n = run(["nested.json", "nested2.json", "--json", "--allow-unknown"]);
    expect(n.code).toBe(2);
    expect(JSON.parse(n.out)).toMatchObject({ ok: false, complete: false });
    expect(n.ms).toBeLessThan(5000);
  }, 30_000);

  test("a document of 16 MiB is read within its bound, and one byte more is refused before it is read", () => {
    const pad = "x".repeat(1024 * 1024);
    const big = { ...doc(str, str), "x-pad": Array(15).fill(pad) };
    writeFileSync(join(tmp, "big.json"), JSON.stringify(big));
    const r = run(["big.json", "ok.json"]);
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(10_000);
    writeFileSync(join(tmp, "over.json"), JSON.stringify({ ...big, "x-more": [pad, pad] }));
    const over = run(["over.json", "ok.json"]);
    expect(over.code).toBe(2);
    expect(over.err).toContain("BORGO_E5004");
    expect(over.ms).toBeLessThan(1000);
  }, 60_000);

  test("YAML that grows when it is read is refused or bounded", () => {
    const laughs = ["openapi: 3.1.0", "a: &a [x,x,x,x,x,x,x,x,x]", ...Array.from({ length: 9 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(9).fill(`*${String.fromCharCode(97 + i)}`).join(",")}]`), "paths: {}"].join("\n");
    const merges = ["openapi: 3.1.0", "base: &m0 {type: object}", ...Array.from({ length: 3000 }, (_, i) => `m${i + 1}: &m${i + 1} {<<: *m${i}, properties: {p: *m${i}}}`), "paths:", "  /a:", "    get:", "      responses:", "        '200':", "          description: ok", "          content:", "            application/json:", "              schema: *m3000"].join("\n");
    const self = ["openapi: 3.1.0", "paths:", "  /a: &a", "    get:", "      responses:", "        '200':", "          description: ok", "          content:", "            application/json:", "              schema: &s", "                type: object", "                properties:", "                  me: *s"].join("\n");
    for (const [name, text] of Object.entries({ laughs, merges, self })) {
      writeFileSync(join(tmp, `${name}.yaml`), text);
      writeFileSync(join(tmp, `${name}2.yaml`), `${text}\nx-other: 1\n`);
      const r = run([`${name}.yaml`, `${name}2.yaml`, "--json"]);
      expect([name, [0, 1, 2].includes(r.code), r.ms < 8000]).toEqual([name, true, true]);
      expect(() => JSON.parse(r.out)).not.toThrow();
    }
  }, 60_000);

  test("references that go round through allOf end, and say so or say nothing", () => {
    const round = (extra: Json): Json => doc(null, { $ref: "#/components/schemas/A" }, {}, { A: { allOf: [{ $ref: "#/components/schemas/B" }] }, B: { allOf: [{ $ref: "#/components/schemas/A" }, extra] } });
    expect(diffDocuments(round({}), round({}))).toEqual([]);
    const started = performance.now();
    expect(rulesOf(diffDocuments(round({}), round({ type: "object" })))).toEqual(["unknown:response-composition"]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("__proto__ and constructor are names of the document, and reach nothing else", () => {
    const hostile = (type: string) =>
      JSON.parse(
        `{"openapi":"3.1.0","__proto__":{"paths":{"/ghost":{"get":{"responses":{}}}}},"paths":{"/things":{"__proto__":{"delete":{"responses":{}}},"get":{"responses":{"200":{"description":"ok","content":{"application/json":{"schema":{"type":"object","properties":{"__proto__":{"type":"${type}"},"constructor":{"type":"${type}"},"toString":{"type":"string"}},"required":["__proto__"]}}}}}}}},"components":{"schemas":{"__proto__":{"type":"string"},"constructor":{"type":"string"}}}}`,
      ) as Json;
    expect(diffDocuments(hostile("string"), hostile("string"))).toEqual([]);
    const changes = diffDocuments(hostile("string"), hostile("number"));
    expect(changes.map((c) => `${c.rule} ${c.where}`).sort()).toEqual(["response-type-widened GET /things response 200 application/json.__proto__", "response-type-widened GET /things response 200 application/json.constructor"]);
    expect(({} as Record<string, unknown>).paths).toBeUndefined();
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    // a reference to what every object inherits names nothing
    const inherited = doc(null, { $ref: "#/components/schemas/constructor" }, {}, { A: str });
    expect(rulesOf(diffDocuments(inherited, doc(null, str)))).toEqual(["unknown:response-reference"]);
  });

  test("a name of the document with an escape or a direction mark in it prints as plain text", () => {
    const evil = (schema: Json): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/a\u001b[2J\u202Eb": { get: { responses: { "200": { description: "ok", content: { "application/json": { schema: obj({ "f\u001b]0;x\u0007\u202E": schema }) } } } } } } } });
    writeFileSync(join(tmp, "evil1.json"), JSON.stringify(evil(str)));
    writeFileSync(join(tmp, "evil2.json"), JSON.stringify(evil(num)));
    for (const argv of [["evil1.json", "evil2.json"], ["evil1.json", "evil2.json", "--json"], ["evil1.json", "missing\u001b[2J\u202E.json"]]) {
      const r = run(argv);
      expect(`${r.out}${r.err}`).not.toMatch(/\u001b\[2J|\u001b\]0|\u202E|\\u202[eE]|\\u001b/);
    }
  });
});

// the rules a mutation pass found no test for: each is flipped or dropped by one of these
describe("rules that had no test of their own", () => {
  const op = (operation: Json, pathMore: Json = {}): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { post: { responses: { "200": { description: "OK" } }, ...operation }, ...pathMore } } });
  const body = (content: Json, required?: boolean): Json => ({ requestBody: { ...(required === undefined ? {} : { required }), content } });
  const answer = (content: Json): Json => ({ responses: { "200": { description: "OK", content } } });
  const json = { "application/json": { schema: str } };
  const query = (required: boolean): Json => ({ parameters: [{ name: "q", in: "query", required, schema: str }] });
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "an object that opens to fields it does not name", old: doc(obj({ a: str }, [], { additionalProperties: false }), null), new: doc(obj({ a: str }, [], { additionalProperties: true }), null), rules: ["non-breaking:request-additional-properties-opened"] },
    { name: "the same in an answer is a break: fields it never sent", old: doc(null, obj({ a: str }, [], { additionalProperties: false })), new: doc(null, obj({ a: str })), rules: ["breaking:response-additional-properties-opened"] },
    { name: "a bound that is not a number", old: doc({ type: "integer", minimum: "1" }, null), new: doc({ type: "integer", minimum: 2 }, null), rules: ["unknown:request-constraint-changed"] },
    { name: "two alternatives gone and two new", old: doc(null, { anyOf: [str, num, { type: "boolean" }] }), new: doc(null, { anyOf: [str, { type: "integer", minimum: 1 }, { type: "null" }] }), rules: ["unknown:response-composition"] },
    { name: "a path that is a reference out of the document", old: { ...op({}), paths: { "/things": { $ref: "paths.yaml#/things" } } }, new: { ...op({}), paths: { "/things": { $ref: "other.yaml#/things" } } }, rules: ["unknown:path-reference", "unknown:path-reference"] },
    { name: "a parameter that may now be left out", old: op(query(true)), new: op(query(false)), rules: ["non-breaking:parameter-became-optional"] },
    { name: "a body that is no longer read", old: op(body(json)), new: op({}), rules: ["non-breaking:request-body-removed"] },
    { name: "a body that may now be left out", old: op(body(json, true)), new: op(body(json, false)), rules: ["non-breaking:request-body-became-optional"] },
    { name: "a body read in one more form", old: op(body(json)), new: op(body({ ...json, "text/csv": { schema: str } })), rules: ["non-breaking:request-media-type-added"] },
    { name: "an answer given in one more form", old: op(answer(json)), new: op(answer({ ...json, "text/csv": { schema: str } })), rules: ["non-breaking:response-media-type-added"] },
  ];
  for (const row of ROWS) {
    test(row.name, () => {
      expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules);
    });
  }

  test("alternatives larger than it reads are 'did not finish'", () => {
    const wide = (n: number) => obj(Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [`f${i}`, i === n ? num : str])));
    expect(rulesOf(diffDocuments(doc(null, { anyOf: [wide(-1), num] }), doc(null, { anyOf: [wide(0), num] })))).toEqual(["incomplete:response-too-large"]);
  });

  test("the budget of steps ends the comparison with one 'could not tell', and what was found before it stays", () => {
    const many = (type: Json): Json => ({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`/p${String(i).padStart(4, "0")}`, { get: { responses: { "200": { description: "OK", content: { "application/json": { schema: obj(Object.fromEntries(Array.from({ length: 500 }, (_, j) => [`f${j}`, i === 0 && j === 0 ? type : str]))) } } } } } }])),
    });
    const changes = diffDocuments(many(str), many(num));
    expect(rulesOf(changes)).toEqual(["breaking:response-type-widened", "incomplete:response-too-large"]);
    expect(diffReport(changes).ok).toBe(false);
    // 200,000 schemas: seconds on a machine that is doing other work too
  }, 60_000);

  test("the report puts a break first, then what it could not tell, then the rest", () => {
    const report = diffReport([
      { class: "info", rule: "a", where: "w", message: "m" },
      { class: "non-breaking", rule: "b", where: "w", message: "m" },
      { class: "unknown", rule: "c", where: "w", message: "m" },
      { class: "breaking", rule: "d", where: "w", message: "m" },
    ]);
    expect(report.changes.map((c) => c.class)).toEqual(["breaking", "unknown", "non-breaking", "info"]);
  });
});

// ---------------------------------------------------------------------------
// the table of a review: 126 pairs, each with the verdicts that are right

import { rows as PAIRS } from "./fixtures/openapi-diff/pairs";

describe("the pairs of the review", () => {
  const rank = ["breaking", "unknown", "info", "non-breaking", "none"];
  test("there are 126 of them", () => {
    expect(PAIRS.length).toBe(126);
  });
  PAIRS.forEach(([change, side, expected, before, after], i) => {
    test(`${i + 1}. ${change} (${side}): ${expected}`, () => {
      const classes = new Set(diffReport(diffDocuments(before, after)).changes.map((c) => c.class as string));
      const actual = rank.find((k) => classes.has(k)) ?? "none";
      expect(expected.split("|")).toContain(actual);
    });
  });
});

// ---------------------------------------------------------------------------
// round three: what a review found wrong, each seen failing first

describe("a comparison that did not finish is not an answer", () => {
  const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-cut-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const run = (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = diffCommand(argv, tmp, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  // the break sits in the last path, after more schemas than the budget of steps reads
  const wide = (drop: boolean): Json => {
    const p: Json = {};
    for (let i = 0; i < DIFF_LIMITS.steps + 10_000; i++) p[`p${String(i).padStart(6, "0")}`] = str;
    const get = (schema: Json): Json => ({ get: { responses: { "200": { description: "", content: { "application/json": { schema } } } } } });
    return { openapi: "3.0.3", paths: { "/a": get({ type: "object", properties: p }), "/z": get(obj(drop ? { a: str } : { a: str, gone: str })) } };
  };
  const deep = (n: number, leaf: Json): Json => {
    let s: Json = leaf;
    for (let i = 0; i < n; i++) s = obj({ x: s });
    return doc(null, s);
  };

  test("stopped by its budget of steps: exit 2, ok false, complete false, and where it stopped - whatever the flags", () => {
    writeFileSync(join(tmp, "w1.json"), JSON.stringify(wide(false)));
    writeFileSync(join(tmp, "w2.json"), JSON.stringify(wide(true)));
    for (const flags of [[], ["--allow-unknown"]]) {
      const text = run(["w1.json", "w2.json", ...flags]);
      expect(text.code).toBe(2);
      expect(text.out).toContain("could not compare");
      expect(text.out).not.toContain("ask and answer the same");
      const json = run(["w1.json", "w2.json", "--json", ...flags]);
      expect(json.code).toBe(2);
      const report = JSON.parse(json.out);
      expect(report).toMatchObject({ ok: false, complete: false, counts: { incomplete: 1 } });
      expect(report.changes[0]).toMatchObject({ class: "incomplete", rule: "response-too-large" });
      expect(report.changes[0].where).toContain("GET /a response 200");
    }
  }, 60_000);

  test("stopped by the depth it reads: the same", () => {
    writeFileSync(join(tmp, "d1.json"), JSON.stringify(deep(80, str)));
    writeFileSync(join(tmp, "d2.json"), JSON.stringify(deep(80, num)));
    const r = run(["d1.json", "d2.json", "--json", "--allow-unknown"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, complete: false });
    // one level under the bound is compared to the end
    writeFileSync(join(tmp, "s1.json"), JSON.stringify(deep(60, str)));
    writeFileSync(join(tmp, "s2.json"), JSON.stringify(deep(60, num)));
    const whole = run(["s1.json", "s2.json", "--json"]);
    expect(whole.code).toBe(1);
    expect(JSON.parse(whole.out)).toMatchObject({ ok: false, complete: true, counts: { breaking: 1, incomplete: 0 } });
  });

  test("alternatives too large to tell apart are 'did not finish', not 'could not tell'", () => {
    const big = (n: number) => obj(Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [`f${i}`, i === n ? num : str])));
    const r = diffReport(diffDocuments(doc(null, { anyOf: [big(-1), num] }), doc(null, { anyOf: [big(0), num] })));
    expect(r).toMatchObject({ ok: false, complete: false });
  });

  // what it worked, not what it waited for a processor others were using
  const worked = (since: NodeJS.CpuUsage) => {
    const { user, system } = process.cpuUsage(since);
    return (user + system) / 1000;
  };

  test("the cost is bounded: 2,000 compositions over one large shared schema, in time and in steps", () => {
    const bigS: Json = { type: "object", properties: Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`f${i}`, { type: "string" }])) };
    const cc = (v: number): Json => doc(null, obj(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`p${i}`, { oneOf: [{ $ref: "#/components/schemas/Big" }], maxLength: v }]))), {}, { Big: bigS });
    const started = process.cpuUsage();
    const result = compareDocuments(cc(1), cc(2));
    const ms = worked(started);
    expect(ms).toBeLessThan(5000);
    expect(result.complete).toBe(true);
    expect(result.steps).toBeLessThan(10_000);
    // the shared schema is written out once a document, not once a use
    expect(result.canonSteps).toBeLessThan(200_000);
    expect(rulesOf(result.changes)).toEqual(Array(2000).fill("non-breaking:response-constraint-loosened").map(() => "unknown:response-constraint-loosened"));
  }, 120_000);

  test("the work of telling schemas apart has one budget for the run", () => {
    // every property a different composition over a schema of its own: nothing to remember
    const each = (v: number): Json => doc(null, obj(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, { oneOf: [obj(Object.fromEntries(Array.from({ length: 4000 }, (_, j) => [`f${i}_${j}`, str])))], maxLength: v }]))));
    // judged by its steps, the same on every machine: seconds only say how busy this one is
    const result = compareDocuments(each(1), each(2), { timeoutMs: 110_000 });
    expect(result.canonSteps).toBeGreaterThanOrEqual(DIFF_LIMITS.canonTotal);
    expect(result.canonSteps).toBeLessThanOrEqual(DIFF_LIMITS.canonTotal + DIFF_LIMITS.canon);
    expect(result.changes.at(-1)).toMatchObject({ class: "incomplete", rule: "response-too-large" });
    expect(result.complete).toBe(false);
    expect(diffReport(result.changes).ok).toBe(false);
  }, 120_000);
});

describe("what stands beside a composition, or a reference, is compared", () => {
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "a bound beside an anyOf, tightened in a request", old: doc({ anyOf: [str, num], maxLength: 10 }, null), new: doc({ anyOf: [str, num], maxLength: 2 }, null), rules: ["breaking:request-constraint-tightened"] },
    { name: "a field removed beside an anyOf, in an answer", old: doc(null, { type: "object", properties: { a: str, b: str }, anyOf: [{ required: ["a"] }] }), new: doc(null, { type: "object", properties: { a: str }, anyOf: [{ required: ["a"] }] }), rules: ["breaking:response-property-removed"] },
    { name: "a required field beside an anyOf", old: doc({ type: "object", properties: { a: str }, anyOf: [{ required: ["a"] }] }, null), new: doc({ type: "object", properties: { a: str }, required: ["a"], anyOf: [{ required: ["a"] }] }, null), rules: ["breaking:request-property-became-required"] },
    { name: "the union and what is beside it both change", old: doc(null, { anyOf: [str, num], maxLength: 10 }), new: doc(null, { anyOf: [str, num, { type: "boolean" }], maxLength: 5 }), rules: ["breaking:response-type-widened", "non-breaking:response-constraint-tightened"] },
    { name: "the same oneOf, a field removed beside it", old: doc(null, { oneOf: [str], properties: { a: str, b: str } }), new: doc(null, { oneOf: [str], properties: { a: str } }), rules: ["breaking:response-property-removed"] },
    { name: "the same allOf, a bound beside it", old: doc({ allOf: [obj({ a: str })], maxProperties: 9 }, null), new: doc({ allOf: [obj({ a: str })], maxProperties: 3 }, null), rules: ["breaking:request-constraint-tightened"] },
    { name: "a oneOf that differs is still 'could not tell', once", old: doc(null, { oneOf: [str], maxLength: 3 }), new: doc(null, { oneOf: [num], maxLength: 3 }), rules: ["unknown:response-composition"] },
    { name: "a keyword beside a $ref (3.1)", old: doc({ $ref: "#/components/schemas/N", maxLength: 10 }, null, {}, { N: str }), new: doc({ $ref: "#/components/schemas/N", maxLength: 1 }, null, {}, { N: str }), rules: ["unknown:request-reference-siblings"] },
    { name: "a description beside a $ref says nothing", old: doc({ $ref: "#/components/schemas/N", description: "a" }, null, {}, { N: str }), new: doc({ $ref: "#/components/schemas/N", description: "b" }, null, {}, { N: str }), rules: [] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));
});

describe("a keyword this does not understand is never passed over", () => {
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "contentEncoding added", old: doc(str, null), new: doc({ type: "string", contentEncoding: "base64" }, null), rules: ["unknown:request-keyword-not-understood"] },
    { name: "items as a list", old: doc(null, { type: "array", items: [str, num] }), new: doc(null, { type: "array", items: [str, str] }), rules: ["unknown:response-keyword-not-understood"] },
    { name: "nullable with no type", old: doc(null, { enum: ["x", null] }), new: doc(null, { enum: ["x", null], nullable: true }), rules: ["unknown:response-keyword-not-understood"] },
    { name: "a keyword nobody wrote down", old: doc(str, null), new: doc({ type: "string", minContains: 2 }, null), rules: ["unknown:request-keyword-not-understood"] },
    { name: "the same unknown keyword on both sides", old: doc({ type: "string", contentEncoding: "base64" }, null), new: doc({ type: "string", contentEncoding: "base64", maxLength: 3 }, null), rules: ["breaking:request-constraint-tightened"] },
    { name: "an extension, a description, an example", old: doc({ type: "string", "x-a": 1, description: "a", example: "e" }, null), new: doc({ type: "string", "x-a": 2, description: "b", example: "f" }, null), rules: [] },
    { name: "a default of a request that changes is put to the reader", old: doc(obj({ n: { type: "integer", default: 10 } }), null), new: doc(obj({ n: { type: "integer", default: 1000 } }), null), rules: ["unknown:request-default-changed"] },
    { name: "a default taken away", old: doc(null, obj({ n: { type: "integer", default: 10 } })), new: doc(null, obj({ n: { type: "integer" } })), rules: ["info:response-default-changed"] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));

  test("the keyword is named", () => {
    const changes = diffDocuments(doc(str, null), doc({ type: "string", contentEncoding: "base64", minContains: 1 }, null));
    expect(changes[0]!.message).toContain("contentEncoding, minContains");
  });
});

describe("readOnly and writeOnly", () => {
  const ro = { type: "string", readOnly: true };
  const wo = { type: "string", writeOnly: true };
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "a required readOnly field added is not asked of a request", old: doc(obj({ a: str }), null), new: doc(obj({ a: str, id: ro }, ["id"]), null), rules: [] },
    { name: "a required field that loses readOnly must now be sent", old: doc(obj({ id: ro }, ["id"]), null), new: doc(obj({ id: str }, ["id"]), null), rules: ["breaking:request-property-required-added"] },
    { name: "a field that becomes readOnly is no longer read", old: doc(obj({ id: str }, ["id"]), null), new: doc(obj({ id: ro }, ["id"]), null), rules: ["non-breaking:request-property-removed"] },
    { name: "a field of an answer that becomes writeOnly is no longer sent", old: doc(null, obj({ p: str }, ["p"])), new: doc(null, obj({ p: wo }, ["p"])), rules: ["breaking:response-property-removed"] },
    { name: "a writeOnly field added is not part of an answer", old: doc(null, obj({ a: str })), new: doc(null, obj({ a: str, p: wo })), rules: [] },
    { name: "a field of an answer that loses writeOnly is new there", old: doc(null, obj({ p: wo })), new: doc(null, obj({ p: str })), rules: ["non-breaking:response-property-added"] },
    { name: "readOnly says nothing of an answer, writeOnly nothing of a request", old: doc(obj({ p: str }), obj({ id: str })), new: doc(obj({ p: wo }), obj({ id: ro })), rules: [] },
    { name: "behind a reference", old: doc(obj({ id: { $ref: "#/components/schemas/Id" } }, ["id"]), null, {}, { Id: ro }), new: doc(obj({ id: { $ref: "#/components/schemas/Id" } }, ["id"]), null, {}, { Id: str }), rules: ["breaking:request-property-required-added"] },
    { name: "on what is not a field: could not tell", old: doc({ type: "array", items: str }, null), new: doc({ type: "array", items: ro }, null), rules: ["unknown:request-read-write-only"] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));
});

describe("parameters: how they are written on the wire", () => {
  const op = (operation: Json, more: Json = {}): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { post: { responses: { "200": { description: "OK" } }, ...operation } } }, ...more });
  const ids = (more: Json = {}): Json => ({ parameters: [{ name: "ids", in: "query", schema: { type: "array", items: str }, ...more }] });
  const k = (where: string, required = false): Json => ({ parameters: [{ name: "k", in: where, ...(required ? { required } : {}), schema: str }] });
  const form = (encoding?: Json): Json => ({ requestBody: { content: { "multipart/form-data": { schema: obj({ file: str }), ...(encoding ? { encoding } : {}) } } } });
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "style", old: op(ids({ style: "form" })), new: op(ids({ style: "spaceDelimited" })), rules: ["unknown:parameter-serialization-changed"] },
    { name: "style written out as its default", old: op(ids()), new: op(ids({ style: "form", explode: true })), rules: [] },
    { name: "explode", old: op(ids()), new: op(ids({ explode: false })), rules: ["unknown:parameter-serialization-changed"] },
    { name: "allowReserved", old: op(ids({ allowReserved: true })), new: op(ids()), rules: ["unknown:parameter-serialization-changed"] },
    { name: "allowEmptyValue", old: op(ids({ allowEmptyValue: true })), new: op(ids()), rules: ["unknown:parameter-serialization-changed"] },
    { name: "schema to content", old: op({ parameters: [{ name: "f", in: "query", schema: obj({ a: str }) }] }), new: op({ parameters: [{ name: "f", in: "query", content: { "application/json": { schema: obj({ a: str }) } } }] }), rules: ["unknown:parameter-serialization-changed"] },
    { name: "content of another media type", old: op({ parameters: [{ name: "f", in: "query", content: { "application/json": { schema: str } } }] }), new: op({ parameters: [{ name: "f", in: "query", content: { "text/plain": { schema: str } } }] }), rules: ["unknown:parameter-serialization-changed"] },
    { name: "an optional parameter moved to another place", old: op(k("query")), new: op(k("header")), rules: ["unknown:parameter-moved"] },
    { name: "a required parameter moved to another place", old: op(k("query", true)), new: op(k("header", true)), rules: ["breaking:parameter-moved"] },
    { name: "an optional parameter moved and made required", old: op(k("query")), new: op(k("cookie", true)), rules: ["breaking:parameter-moved"] },
    { name: "the encoding of a part of a form", old: op(form({ file: { contentType: "image/png" } })), new: op(form({ file: { contentType: "image/jpeg" } })), rules: ["unknown:request-encoding-changed"] },
    { name: "the same encoding", old: op(form({ file: { contentType: "image/png" } })), new: op(form({ file: { contentType: "image/png" } })), rules: [] },
    { name: "a body of one type, now read as any", old: op({ requestBody: { content: { "application/json": { schema: str } } } }), new: op({ requestBody: { content: { "*/*": { schema: str } } } }), rules: ["non-breaking:request-media-type-widened"] },
    { name: "a body of one type, now read as any of its family, with another schema", old: op({ requestBody: { content: { "application/json": { schema: str } } } }), new: op({ requestBody: { content: { "application/*": { schema: num } } } }), rules: ["breaking:request-type-narrowed", "non-breaking:request-media-type-widened"] },
    { name: "a body read as any, now of one type", old: op({ requestBody: { content: { "*/*": { schema: str } } } }), new: op({ requestBody: { content: { "application/json": { schema: str } } } }), rules: ["breaking:request-media-type-removed", "non-breaking:request-media-type-added"] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));
});

describe("who may call", () => {
  const op = (operation: Json, more: Json = {}): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { post: { responses: { "200": { description: "OK" } }, ...operation } } }, ...more });
  const schemes = (key: Json): Json => ({ components: { securitySchemes: { key } } });
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "a credential asked where none was", old: op({}), new: op({ security: [{ key: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "the same, from an empty list", old: op({ security: [] }), new: op({ security: [{ key: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "asked by the document where no operation said", old: op({}), new: op({}, { security: [{ key: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "a scope added", old: op({ security: [{ oauth: ["read"] }] }), new: op({ security: [{ oauth: ["read", "admin"] }] }), rules: ["breaking:security-tightened"] },
    { name: "a second scheme asked together with the first", old: op({ security: [{ key: [] }] }), new: op({ security: [{ key: [], bearer: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "one of two ways taken away", old: op({ security: [{ key: [] }, { bearer: [] }] }), new: op({ security: [{ key: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "the anonymous way taken away", old: op({ security: [{ key: [] }, {}] }), new: op({ security: [{ key: [] }] }), rules: ["breaking:security-tightened"] },
    { name: "no credential asked any more", old: op({ security: [{ key: [] }] }), new: op({}), rules: ["info:security-changed"] },
    { name: "a scope dropped", old: op({ security: [{ oauth: ["read", "admin"] }] }), new: op({ security: [{ oauth: ["read"] }] }), rules: ["info:security-changed"] },
    { name: "one more way to call", old: op({ security: [{ key: [] }] }), new: op({ security: [{ key: [] }, { bearer: [] }] }), rules: ["info:security-changed"] },
    { name: "the same ways in another order", old: op({ security: [{ key: [] }, { oauth: ["a", "b"] }] }), new: op({ security: [{ oauth: ["b", "a"] }, { key: [] }] }), rules: [] },
    { name: "a key that moves from a header to the query", old: op({ security: [{ key: [] }] }, schemes({ type: "apiKey", in: "header", name: "X-Key" })), new: op({ security: [{ key: [] }] }, schemes({ type: "apiKey", in: "query", name: "X-Key" })), rules: ["breaking:security-scheme-changed"] },
    { name: "a key under another name", old: op({ security: [{ key: [] }] }, schemes({ type: "apiKey", in: "header", name: "X-Key" })), new: op({ security: [{ key: [] }] }, schemes({ type: "apiKey", in: "header", name: "X-Token" })), rules: ["breaking:security-scheme-changed"] },
    { name: "basic that becomes bearer", old: op({ security: [{ key: [] }] }, schemes({ type: "http", scheme: "basic" })), new: op({ security: [{ key: [] }] }, schemes({ type: "http", scheme: "bearer" })), rules: ["breaking:security-scheme-changed"] },
    { name: "the flows of a scheme", old: op({ security: [{ key: [] }] }, schemes({ type: "oauth2", flows: { implicit: { authorizationUrl: "https://a.example/auth", scopes: {} } } })), new: op({ security: [{ key: [] }] }, schemes({ type: "oauth2", flows: { implicit: { authorizationUrl: "https://b.example/auth", scopes: {} } } })), rules: ["unknown:security-scheme-changed"] },
    { name: "the description of a scheme", old: op({}, schemes({ type: "http", scheme: "basic", description: "a" })), new: op({}, schemes({ type: "http", scheme: "basic", description: "b" })), rules: [] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));
});

describe("what is said and not judged, and two verdicts that were too strict", () => {
  const op = (operation: Json, more: Json = {}, pathMore: Json = {}): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { post: { responses: { "200": { description: "OK" } }, ...operation }, ...pathMore } }, ...more });
  const answers = (responses: Json): Json => op({ responses });
  const J = (schema: Json): Json => ({ description: "ok", content: { "application/json": { schema } } });
  const ROWS: Array<{ name: string; old: Json; new: Json; rules: string[] }> = [
    { name: "the name of an operation", old: op({ operationId: "listTasks" }), new: op({ operationId: "getTasks" }), rules: ["info:operation-id-changed"] },
    { name: "the servers of the document", old: op({}, { servers: [{ url: "https://api.example.com/v1" }] }), new: op({}, { servers: [{ url: "https://api.example.com/v2" }] }), rules: ["info:servers-changed"] },
    { name: "the servers of a path and of an operation", old: op({ servers: [{ url: "/a" }] }, {}, { servers: [{ url: "/p" }] }), new: op({ servers: [{ url: "/b" }] }, {}, { servers: [{ url: "/q" }] }), rules: ["info:servers-changed", "info:servers-changed"] },
    { name: "a path that was a reference out of the document, gone", old: { ...op({}), paths: { "/things": { $ref: "paths.yaml#/things" } } }, new: { ...op({}), paths: {} }, rules: ["breaking:path-removed"] },
    { name: "any success, now one of them", old: answers({ "2XX": J(str) }), new: answers({ "200": J(str) }), rules: ["non-breaking:response-status-narrowed"] },
    { name: "any success, now one of them with another shape", old: answers({ "2XX": J(str) }), new: answers({ "200": J(num), "201": J(str) }), rules: ["breaking:response-type-widened", "non-breaking:response-status-narrowed"] },
    { name: "any success, gone, and an error that is new: not one of the range", old: answers({ "2XX": J(str) }), new: answers({ "404": J(str) }), rules: ["breaking:response-success-removed", "non-breaking:response-status-added"] },
    { name: "one success, now any", old: answers({ "200": J(str) }), new: answers({ "2XX": J(str) }), rules: ["breaking:response-success-removed", "unknown:response-success-added"] },
  ];
  for (const row of ROWS) test(row.name, () => expect(rulesOf(diffDocuments(row.old, row.new))).toEqual(row.rules));

  test("a YAML document that writes openapi: 3.1 without quotes is read", () => {
    const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-unq-"));
    try {
      writeFileSync(join(tmp, "a.yaml"), "openapi: 3.1\ninfo: {title: t, version: '1'}\npaths: {}\n");
      writeFileSync(join(tmp, "b.yaml"), "openapi: 3.0\ninfo: {title: t, version: '1'}\npaths: {}\n");
      writeFileSync(join(tmp, "c.yaml"), "openapi: 2.0\npaths: {}\n");
      expect(diffCommand(["a.yaml", "b.yaml"], tmp, { out: () => {}, err: () => {} })).toBe(0);
      expect(diffCommand(["a.yaml", "c.yaml"], tmp, { out: () => {}, err: () => {} })).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("round four: a union written as borgo writes it, headers on the wire, and what is inside an allOf", () => {
  const nul = { type: "null" };
  // borgo writes "string | number", nullable, as anyOf [ { type: [string, number] }, { type: null } ], and "string", nullable, as type: [string, null]
  const both = { anyOf: [{ type: ["string", "number"] }, nul] };
  const one = { type: ["string", "null"] };
  const field = (schema: Json) => obj({ priority: schema });
  const unions: { name: string; old: Json; new: Json; request: string[]; response: string[] }[] = [
    { name: "a union that loses a member, and is no longer written as a union", old: both, new: one, request: ["breaking:request-type-narrowed"], response: ["non-breaking:response-type-narrowed"] },
    { name: "a type that becomes a union of two", old: one, new: both, request: ["non-breaking:request-type-widened"], response: ["breaking:response-type-widened"] },
    { name: "the same types, as a list or as alternatives", old: { anyOf: [str, num, nul] }, new: { type: ["string", "number", "null"] }, request: [], response: [] },
    { name: "a list of types that loses one", old: { anyOf: [{ type: ["string", "number", "boolean"] }, nul] }, new: both, request: ["breaking:request-type-narrowed"], response: ["non-breaking:response-type-narrowed"] },
    { name: "one member gone and another new", old: both, new: { anyOf: [{ type: ["string", "boolean"] }, nul] }, request: ["breaking:request-type-narrowed"], response: ["breaking:response-type-widened"] },
  ];
  for (const row of unions) {
    test(`${row.name}: in a request`, () => {
      expect(rulesOf(diffDocuments(doc(field(row.old), null), doc(field(row.new), null)))).toEqual(row.request);
    });
    test(`${row.name}: in an answer`, () => {
      expect(rulesOf(diffDocuments(doc(null, field(row.old)), doc(null, field(row.new))))).toEqual(row.response);
    });
  }

  const answer = (headers: Json): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { get: { responses: { "200": { description: "OK", headers } } } } } });
  const list = { type: "array", items: str };
  const headers: { name: string; old: Json; new: Json; rules: string[] }[] = [
    { name: "explode set on a header", old: { schema: list }, new: { schema: list, explode: true }, rules: ["unknown:response-header-serialization-changed"] },
    { name: "explode taken from a header", old: { schema: list, explode: true }, new: { schema: list }, rules: ["unknown:response-header-serialization-changed"] },
    { name: "a style that is not a header's", old: { schema: list }, new: { schema: list, style: "form" }, rules: ["unknown:response-header-serialization-changed"] },
    { name: "the defaults written out", old: { schema: list }, new: { schema: list, style: "simple", explode: false }, rules: [] },
    { name: "a header carried in content, not in a schema", old: { schema: str }, new: { content: { "text/plain": { schema: str } } }, rules: ["unknown:response-header-serialization-changed"] },
  ];
  for (const row of headers) {
    test(`a response header: ${row.name}`, () => {
      expect(rulesOf(diffDocuments(answer({ "X-Tags": row.old }), answer({ "X-Tags": row.new })))).toEqual(row.rules);
    });
  }

  // what is written inside an allOf is not read as fields: where it differs, the verdict is "could not tell"
  const base = obj({ id: str, note: str });
  const inside: { name: string; old: Json; new: Json }[] = [
    { name: "a required written inside", old: { allOf: [base] }, new: { allOf: [obj({ id: str, note: str }, ["note"])] } },
    { name: "a readOnly written inside", old: { allOf: [base] }, new: { allOf: [obj({ id: { ...str, readOnly: true }, note: str })] } },
    { name: "a writeOnly written inside", old: { allOf: [base] }, new: { allOf: [obj({ id: { ...str, writeOnly: true }, note: str })] } },
    { name: "a field taken out inside", old: { allOf: [base] }, new: { allOf: [obj({ id: str })] } },
  ];
  for (const row of inside) {
    for (const [dir, make] of [["request", (s: Json) => doc(s, null)], ["response", (s: Json) => doc(null, s)]] as [string, (s: Json) => Json][]) {
      test(`inside an allOf, ${row.name}: unknown in a ${dir}, either way`, () => {
        expect(rulesOf(diffDocuments(make(row.old), make(row.new)))).toEqual([`unknown:${dir}-composition`]);
        expect(rulesOf(diffDocuments(make(row.new), make(row.old)))).toEqual([`unknown:${dir}-composition`]);
      });
    }
  }
  test("inside an allOf, through a reference written the same on both sides: the changed target is unknown", () => {
    const through = { allOf: [{ $ref: "#/components/schemas/Base" }] };
    const before = doc(through, through, {}, { Base: base });
    const after = doc(through, through, {}, { Base: obj({ id: str, note: str }, ["note"]) });
    expect(rulesOf(diffDocuments(before, after))).toEqual(["unknown:request-composition", "unknown:response-composition"]);
  });
});


describe("the example app: borgo openapi, an edit of its Go types, borgo openapi again, and the diff", () => {
  // nothing committed and nothing written into examples/tasks: a copy, generated here
  const repo = join(import.meta.dir, "..", "..", "..");
  const parent = mkdtempSync(join(tmpdir(), "borgo-openapi-e2e-"));
  afterAll(() => rmSync(parent, { recursive: true, force: true }));
  const go = Bun.which("go");

  test.skipIf(!go)(
    go ? "four edits that break a client are each said as breaking, and the two that do not are not" : "SKIPPED, go is not installed: the edits of the example app were not generated or compared",
    () => {
      const app = join(parent, "tasks");
      for (const name of ["api", "db", "env", "go.mod", "go.sum", "main.go", "package.json"]) cpSync(join(repo, "examples", "tasks", name), join(app, name), { recursive: true });
      const slash = (path: string) => path.replaceAll("\\", "/");
      // the module is replaced by the checkout, as in the example: the copy names it whole
      const mod = readFileSync(join(app, "go.mod"), "utf8");
      const moved = mod.replace("=> ../../imagecodec", `=> ${slash(join(repo, "imagecodec"))}`).replace("=> ../..", `=> ${slash(repo)}`);
      expect(moved).not.toBe(mod);
      writeFileSync(join(app, "go.mod"), moved);
      const source = join(app, "api", "tasks.go");
      writeFileSync(source, readFileSync(source, "utf8").replaceAll("\r\n", "\n"));

      let n = 0;
      const generate = (): string => {
        const made = Bun.spawnSync(["go", "tool", "borgogen"], { cwd: app, stdout: "ignore", stderr: "pipe", timeout: 280_000 });
        expect(`${made.exitCode} ${made.stderr.toString().slice(0, 600)}`).toStartWith("0 ");
        const name = `openapi-${n++}.json`;
        expect(openapiCommand(["--out", name], app)).toBe(0);
        return join(app, name);
      };
      const edit = (from: string, to: string) => {
        const text = readFileSync(source, "utf8");
        expect(text.split(from).length).toBe(2);
        writeFileSync(source, text.replace(from, () => to));
      };
      // the command itself, as CI runs it: two files, the exit code, the report
      const diff = (before: string, after: string) => {
        let out = "";
        const code = diffCommand([before, after, "--json"], parent, { out: (text) => void (out += text), err: () => {} });
        const report = JSON.parse(out) as { ok: boolean; complete: boolean; changes: Change[] };
        return { code, complete: report.complete, changes: report.changes.map((c) => `${c.class}:${c.rule} ${c.where}`).sort() };
      };

      let last = generate();
      const step = (edits: [string, string][]) => {
        for (const [from, to] of edits) edit(from, to);
        const next = generate();
        const result = diff(last, next);
        last = next;
        return result;
      };
      // the same app generated twice is no change: what follows is the edits and nothing else
      expect(diff(last, generate())).toEqual({ code: 0, complete: true, changes: [] });
      last = join(app, "openapi-0.json");

      // 1. a field no longer in the answer
      expect(step([['type Task struct {\n\tgorm.Model\n\tTitle string `json:"title"`\n\tBody  string `json:"body"`', 'type Task struct {\n\tgorm.Model\n\tTitle string `json:"title"`\n\tBody  string `json:"-"`']])).toEqual({
        code: 1,
        complete: true,
        changes: ["breaking:response-property-removed #/components/schemas/Task.body"],
      });
      // 2. a type made tighter where the client writes it: a title that was text must be a number
      expect(
        step([
          ['type TaskCreate struct {\n\tTitle string `json:"title"`', 'type TaskCreate struct {\n\tTitle int `json:"title"`'],
          ['"errors"\n', '"errors"\n\t"strconv"\n'],
          ["Title: body.Title,", "Title: strconv.Itoa(body.Title),"],
        ]),
      ).toEqual({ code: 1, complete: true, changes: ["breaking:request-type-narrowed #/components/schemas/TaskCreate.Request.title"] });
      // a field more in a request body is not a break in a document of borgo: the decoder asks for no field, and the document says so
      expect(
        step([['\tBody  string `json:"body"`\n}\n\ntype TaskList struct', '\tBody  string `json:"body"`\n\tPriority Priority `json:"priority"`\n}\n\n//borgo:type tasks/api.Priority string | number\n\ntype Priority any\n\ntype TaskList struct']]),
      ).toEqual({ code: 0, complete: true, changes: ["non-breaking:request-property-added #/components/schemas/TaskCreate.Request.priority"] });
      // 3. a union that loses a member, where the client writes it
      expect(step([["tasks/api.Priority string | number", "tasks/api.Priority string"]])).toEqual({
        code: 1,
        complete: true,
        changes: ["breaking:request-type-narrowed #/components/schemas/TaskCreate.Request.priority"],
      });
      // 4. something new the request must carry: borgo never writes a body field as required, so it is a segment of the path
      const moved2 = step([["//borgo:route GET /api/tasks\n", "//borgo:route GET /api/tasks/of/{owner}\n"]]);
      expect(moved2.code).toBe(1);
      expect(moved2.changes.filter((c) => c.startsWith("breaking:"))).toEqual(["breaking:operation-removed GET /api/tasks"]);
      // and an edit that breaks nobody: one more field in an answer
      expect(step([["type Deleted struct {\n\tDeleted bool `json:\"deleted\"`", "type Deleted struct {\n\tDeleted bool `json:\"deleted\"`\n\tAt int64 `json:\"at\"`"]])).toEqual({
        code: 0,
        complete: true,
        changes: ["non-breaking:response-property-added #/components/schemas/Deleted.at"],
      });
    },
    290_000,
  );
});

describe("round three: what a changed line of the comparison would have let through", () => {
  const op = (operation: Json, more: Json = {}): Json => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/things": { post: { responses: { "200": { description: "OK" } }, ...operation } } }, ...more });
  const mid = obj(Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`f${i}`, str])));

  test("a schema remembered costs what it cost to write: three uses of one too large together are 'did not finish'", () => {
    const thrice = (last: Json): Json => obj({ a: { $ref: "#/components/schemas/Mid" }, b: { $ref: "#/components/schemas/Mid" }, c: { $ref: "#/components/schemas/Mid" }, d: last });
    const result = compareDocuments(doc(null, { anyOf: [thrice(str), num] }, {}, { Mid: mid }), doc(null, { anyOf: [thrice(num), num] }, {}, { Mid: mid }));
    expect(rulesOf(result.changes)).toEqual(["incomplete:response-too-large"]);
    expect(result.complete).toBe(false);
    // and twice is within the bound, and judged
    const twice = (last: Json): Json => obj({ a: { $ref: "#/components/schemas/Mid" }, b: { $ref: "#/components/schemas/Mid" }, d: last });
    expect(rulesOf(diffDocuments(doc(null, { anyOf: [twice(str), num] }, {}, { Mid: mid }), doc(null, { anyOf: [twice(num), num] }, {}, { Mid: mid })))).toEqual(["breaking:response-type-widened"]);
  });

  test("an alternative that differs only in what stands beside its $ref is not the same alternative", () => {
    const one = (max: number): Json => doc({ anyOf: [{ $ref: "#/components/schemas/N", maxLength: max }, num] }, null, {}, { N: str });
    expect(rulesOf(diffDocuments(one(9), one(1)))).toEqual(["unknown:request-reference-siblings"]);
  });

  test("readOnly written beside the $ref of a field is read too", () => {
    const body = (flag: Json): Json => doc(obj({ id: { $ref: "#/components/schemas/Id", ...flag } }, ["id"]), null, {}, { Id: str });
    expect(rulesOf(diffDocuments(body({ readOnly: true }), body({})))).toEqual(["breaking:request-property-required-added"]);
  });

  test("nullable: false is the absence of nullable", () => {
    const of30 = (d: Json): Json => ({ ...d, openapi: "3.0.3" });
    expect(diffDocuments(of30(doc({ type: "string" }, { type: "string" })), of30(doc({ type: "string", nullable: false }, { type: "string", nullable: false })))).toEqual([]);
    // in a document of 3.1 it is a keyword this does not read, and it differs
    expect(rulesOf(diffDocuments(doc({ type: "string" }, null), doc({ type: "string", nullable: false }, null)))).toEqual(["unknown:request-keyword-not-understood"]);
  });

  test("a header parameter is written simple unless it says otherwise", () => {
    const h = (more: Json): Json => op({ parameters: [{ name: "X-Ids", in: "header", schema: { type: "array", items: str }, ...more }] });
    expect(diffDocuments(h({}), h({ style: "simple", explode: false }))).toEqual([]);
    expect(rulesOf(diffDocuments(h({}), h({ explode: true })))).toEqual(["unknown:parameter-serialization-changed"]);
  });

  test("a scheme no operation of the old document asks for is passed over", () => {
    const schemes = (key: Json): Json => ({ components: { securitySchemes: { key } } });
    expect(diffDocuments(op({}, schemes({ type: "http", scheme: "basic" })), op({}, schemes({ type: "apiKey", in: "query", name: "k" })))).toEqual([]);
    // asked for by the document as a whole counts
    const all = (key: Json): Json => ({ security: [{ key: [] }], ...schemes(key) });
    expect(rulesOf(diffDocuments(op({}, all({ type: "http", scheme: "basic" })), op({}, all({ type: "apiKey", in: "query", name: "k" }))))).toEqual(["breaking:security-scheme-changed"]);
  });

  test("webhooks too large to tell apart are 'did not finish', not a silence", () => {
    const hook = (n: number): Json => ({ webhooks: { made: { post: { requestBody: { content: { "application/json": { schema: obj(Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [`f${i}`, i === n ? num : str]))) } } } } } } });
    const report = diffReport(diffDocuments(op({}, hook(-1)), op({}, hook(0))));
    expect(report).toMatchObject({ ok: false, complete: false, counts: { incomplete: 1 } });
    expect(report.changes[0]).toMatchObject({ class: "incomplete", where: "webhooks" });
  });

  test("the text of a comparison that stopped names the place, and one that could not judge says why it fails", () => {
    const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-text-"));
    try {
      const deep = (leaf: Json): Json => {
        let s: Json = leaf;
        for (let i = 0; i < 70; i++) s = obj({ x: s });
        return doc(null, s);
      };
      writeFileSync(join(tmp, "a.json"), JSON.stringify(deep(str)));
      writeFileSync(join(tmp, "b.json"), JSON.stringify(deep(num)));
      writeFileSync(join(tmp, "c.json"), JSON.stringify(doc({ type: "string", pattern: "a" }, null)));
      writeFileSync(join(tmp, "d.json"), JSON.stringify(doc({ type: "string", pattern: "b" }, null)));
      const out: string[] = [];
      const io = { out: (t: string) => out.push(t), err: () => {} };
      expect(diffCommand(["a.json", "b.json"], tmp, io)).toBe(2);
      expect(out.join("\n")).toContain("could not compare the two documents to the end: it stopped at POST /things response 200 application/json.x.x");
      expect(out.join("\n")).toContain("[response-too-deep]");
      out.length = 0;
      expect(diffCommand(["c.json", "d.json"], tmp, io)).toBe(1);
      expect(out.join("\n")).toContain("--allow-unknown");
      expect(diffCommand(["--help"], tmp, io)).toBe(0);
      expect(out.join("\n")).toContain("Exit 2");
      expect(DIFF_USAGE).not.toContain("--strict");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// round five: the second review, each seen failing first

import { rows as PAIRS2 } from "./fixtures/openapi-diff/pairs2";

describe("the pairs of the second review", () => {
  const rank = ["incomplete", "breaking", "unknown", "info", "non-breaking", "none"];
  test("there are 130 of them: 90 on the rules and 40 on the direction", () => {
    expect(PAIRS2.length).toBe(130);
    expect(PAIRS2.filter(([id]) => /^[DR]\d+[qs]$/.test(id)).length).toBe(40);
  });
  PAIRS2.forEach(([id, change, side, expected, before, after]) => {
    test(`${id}. ${change} (${side}): ${expected}`, () => {
      const classes = new Set(diffReport(diffDocuments(before, after)).changes.map((c) => c.class as string));
      const actual = rank.find((k) => classes.has(k)) ?? "none";
      expect(expected.split("|")).toContain(actual);
    });
  });
  test("no widening of a request is a break, and no widening of an answer passes but the field more, which is the stated rule", () => {
    const worst = (id: string) => {
      const row = PAIRS2.find((r) => r[0] === id)!;
      const classes = new Set(diffReport(diffDocuments(row[4], row[5])).changes.map((c) => c.class as string));
      return rank.find((k) => classes.has(k)) ?? "none";
    };
    for (let i = 1; i <= 10; i++) {
      expect([`D${i}q`, ["non-breaking", "none"].includes(worst(`D${i}q`))]).toEqual([`D${i}q`, true]);
      expect([`D${i}s`, ["breaking", "unknown"].includes(worst(`D${i}s`))]).toEqual([`D${i}s`, i !== 10]);
    }
  });
});

describe("what stands beside a union, a reference or a type that one side does not write", () => {
  type J = Record<string, unknown>;
  const doc = (version: string, schema: unknown, side: "req" | "res", extra: J = {}): J => ({
    openapi: version,
    paths: { "/t": { post: side === "req" ? { requestBody: { required: true, content: { "application/json": { schema } } }, responses: { "200": { description: "" } } } : { responses: { "200": { description: "", content: { "application/json": { schema } } } } } } },
    ...extra,
  });
  const rules = (a: unknown, b: unknown) => diffDocuments(a, b).map((c) => `${c.class}:${c.rule}`).sort();
  const S = { type: "string" };
  const I = { type: "integer" };

  test("a union written on one side only, with a keyword beside it, is not passed: the keyword is not dropped", () => {
    expect(rules(doc("3.1.0", S, "req"), doc("3.1.0", { anyOf: [S, I], maxLength: 2 }, "req"))).toContain("unknown:request-union-siblings");
    expect(rules(doc("3.1.0", { type: "object", properties: { a: S } }, "req"), doc("3.1.0", { anyOf: [{ type: "object", properties: { a: S } }], required: ["a"] }, "req"))).toEqual(["unknown:request-union-siblings"]);
    expect(rules(doc("3.1.0", { anyOf: [S], maxLength: 5 }, "res"), doc("3.1.0", S, "res"))).toEqual(["unknown:response-union-siblings"]);
    // with nothing beside it, the other side is one alternative of it, as before
    expect(rules(doc("3.1.0", S, "req"), doc("3.1.0", { anyOf: [S, I] }, "req"))).toEqual(["non-breaking:request-type-widened"]);
    expect(rules(doc("3.1.0", { anyOf: [S, I], description: "a" }, "res"), doc("3.1.0", S, "res"))).toEqual(["non-breaking:response-type-narrowed"]);
  });

  test("two recursive schemas that close in different places are not the same text", () => {
    const cyc = (y: string): J => ({ components: { schemas: { A: { type: "object", properties: { x: { $ref: "#/components/schemas/B" } } }, B: { type: "object", properties: { y: { $ref: `#/components/schemas/${y}` } } } } } });
    const at = { allOf: [{ $ref: "#/components/schemas/A" }] };
    expect(rules(doc("3.1.0", at, "req", cyc("A")), doc("3.1.0", at, "req", cyc("B")))).toEqual(["unknown:request-composition"]);
    expect(rules(doc("3.1.0", at, "req", cyc("A")), doc("3.1.0", at, "req", cyc("A")))).toEqual([]);
    // the names of the schemas are not part of the text: renamed, it is the same
    const renamed: J = { components: { schemas: { A: { type: "object", properties: { x: { $ref: "#/components/schemas/Z" } } }, Z: { type: "object", properties: { y: { $ref: "#/components/schemas/A" } } } } } };
    expect(rules(doc("3.1.0", at, "req", cyc("A")), doc("3.1.0", at, "req", renamed))).toEqual([]);
  });

  test("a type is the one written: properties without it take any value, and say so in both directions", () => {
    const withType = { type: "object", properties: { a: S } };
    const without = { properties: { a: S } };
    expect(rules(doc("3.1.0", withType, "res"), doc("3.1.0", without, "res"))).toEqual(["breaking:response-type-widened"]);
    expect(rules(doc("3.1.0", without, "req"), doc("3.1.0", withType, "req"))).toEqual(["breaking:request-type-narrowed"]);
    expect(rules(doc("3.1.0", withType, "req"), doc("3.1.0", without, "req"))).toEqual(["non-breaking:request-type-widened"]);
    expect(rules(doc("3.1.0", { items: S }, "req"), doc("3.1.0", { type: "array", items: S }, "req"))).toEqual(["breaking:request-type-narrowed"]);
    expect(rules(doc("3.1.0", {}, "req"), doc("3.1.0", without, "req"))).toEqual(["non-breaking:request-property-added"]);
    // the fields under it are still compared
    expect(rules(doc("3.1.0", without, "res"), doc("3.1.0", { properties: {} }, "res"))).toEqual(["breaking:response-property-removed"]);
  });

  test("operations written beside the $ref of a path item are read with the ones it names", () => {
    const pi = (extra: J): J => ({ openapi: "3.1.0", paths: { "/t": { $ref: "#/components/pathItems/P", ...extra } }, components: { pathItems: { P: { get: { responses: { "200": { description: "" } } } } } } });
    const del = { delete: { responses: { "204": { description: "" } } } };
    expect(rules(pi(del), pi({}))).toEqual(["breaking:operation-removed"]);
    expect(rules(pi({}), pi(del))).toEqual(["non-breaking:operation-added"]);
    expect(rules(pi(del), pi(del))).toEqual([]);
    // the same operation in both places: which of the two is the path's the document does not say
    const twice = { get: { responses: { "200": { description: "" }, "201": { description: "" } } } };
    expect(rules(pi({}), pi(twice))).toContain("unknown:path-reference-siblings");
    expect(rules(pi({ description: "a" }), pi({ summary: "b" }))).toEqual([]);
  });

  test("a field that comes or goes is compared with the schema the object has for fields it does not name", () => {
    const o = (props: J, more: unknown) => ({ type: "object", properties: props, additionalProperties: more });
    expect(rules(doc("3.1.0", o({ a: S }, I), "req"), doc("3.1.0", o({}, I), "req"))).toEqual(["breaking:request-type-narrowed", "non-breaking:request-property-removed"]);
    expect(rules(doc("3.1.0", o({ a: I }, I), "req"), doc("3.1.0", o({}, I), "req"))).toEqual(["non-breaking:request-property-removed"]);
    expect(rules(doc("3.1.0", o({}, S), "req"), doc("3.1.0", o({ a: I }, S), "req"))).toEqual(["breaking:request-type-narrowed", "non-breaking:request-property-added"]);
    expect(rules(doc("3.1.0", o({}, S), "req"), doc("3.1.0", o({ a: S }, S), "req"))).toEqual(["non-breaking:request-property-added"]);
    // an answer: a field that was one of the unnamed ones, and is named now with another type
    expect(rules(doc("3.1.0", o({}, S), "res"), doc("3.1.0", o({ a: I }, S), "res"))).toEqual(["breaking:response-type-widened", "non-breaking:response-property-added"]);
    // an object that took no field it did not name: a field more in its answer is one a client was told it would not get
    expect(rules(doc("3.1.0", o({ a: S }, false), "res"), doc("3.1.0", o({ a: S, b: S }, false), "res"))).toEqual(["breaking:response-property-added"]);
    expect(rules(doc("3.1.0", { type: "object", properties: { a: S } }, "res"), doc("3.1.0", { type: "object", properties: { a: S, b: S } }, "res"))).toEqual(["non-breaking:response-property-added"]);
  });

  test("a name that is a keyword elsewhere is data where it is data: in a const, a mapping, a webhook's or a callback's name", () => {
    expect(rules(doc("3.1.0", { allOf: [{ const: { title: "a" } }] }, "req"), doc("3.1.0", { allOf: [{ const: { title: "b" } }] }, "req"))).toEqual(["unknown:request-composition"]);
    expect(rules(doc("3.1.0", { anyOf: [S, { const: { description: "a" } }] }, "res"), doc("3.1.0", { anyOf: [S, { const: { description: "b" } }] }, "res")).length).toBeGreaterThan(0);
    const mapped = (to: string) => doc("3.1.0", { oneOf: [S, I], discriminator: { propertyName: "k", mapping: { example: to } } }, "res");
    expect(rules(mapped("#/a"), mapped("#/b"))).toEqual(["unknown:response-composition"]);
    const wh = (t: string): J => ({ openapi: "3.1.0", paths: {}, webhooks: { summary: { post: { requestBody: { content: { "application/json": { schema: { type: t } } } } } } } });
    expect(rules(wh("string"), wh("integer"))).toEqual(["unknown:webhooks-not-compared"]);
    const cb = (m: string): J => ({ openapi: "3.1.0", paths: { "/t": { post: { responses: { "200": { description: "" } }, callbacks: { "x-done": { "{$request.body#/url}": { [m]: { responses: { "200": { description: "" } } } } } } } } } });
    expect(rules(cb("post"), cb("delete"))).toEqual(["unknown:callbacks-not-compared"]);
    // and a description inside one is still no change
    const described = (d: string): J => ({ openapi: "3.1.0", paths: {}, webhooks: { ping: { post: { description: d, responses: { "200": { description: d } } } } } });
    expect(rules(described("a"), described("b"))).toEqual([]);
    expect(rules(doc("3.1.0", { type: "string", description: "a", title: "x" }, "req"), doc("3.1.0", { type: "string", description: "b" }, "req"))).toEqual([]);
  });

  test("nullable is a keyword of 3.0: in a 3.1 document it is one this does not read", () => {
    const before = { type: "object", properties: { a: { type: ["string", "null"] } } };
    const after = { type: "object", properties: { a: { type: "string", nullable: true } } };
    expect(rules(doc("3.1.0", before, "req"), doc("3.1.0", after, "req"))).toEqual(["breaking:request-type-narrowed", "unknown:request-keyword-not-understood"]);
    // from a 3.0 document to a 3.1 one, each read by its own rules: the same
    expect(rules(doc("3.0.3", after, "req"), doc("3.1.0", before, "req"))).toEqual([]);
    expect(rules(doc("3.0.3", { type: "string", nullable: true }, "res"), doc("3.0.3", S, "res"))).toEqual(["non-breaking:response-type-narrowed"]);
  });

  test("scopes that are not a list are not read as none", () => {
    const sec = (scopes: unknown): J => ({ openapi: "3.1.0", paths: { "/t": { get: { security: [{ o: scopes }], responses: { "200": { description: "" } } } } }, components: { securitySchemes: { o: { type: "oauth2", flows: {} } } } });
    expect(rules(sec(["read"]), sec("read write admin"))).toEqual(["unknown:security-changed"]);
    expect(rules(sec(["read"]), sec(["read", 5]))).toEqual(["unknown:security-changed"]);
    expect(rules(sec("x"), sec("x"))).toEqual([]);
  });

  test("the same reference out of the document on both sides is said: it was not opened", () => {
    const ext = { $ref: "other.json#/S" };
    expect(rules(doc("3.1.0", ext, "req"), doc("3.1.0", ext, "req"))).toEqual(["info:request-reference-not-opened"]);
    expect(diffReport(diffDocuments(doc("3.1.0", ext, "res"), doc("3.1.0", ext, "res"))).ok).toBe(true);
  });
});

describe("a document that is not OpenAPI's shape, or says a thing twice", () => {
  const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-shape-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  let n = 0;
  const file = (text: string, ext = "json") => {
    const name = `d${n++}.${ext}`;
    writeFileSync(join(tmp, name), text);
    return name;
  };
  const run = (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = diffCommand(argv, tmp, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const ok = (paths: unknown) => JSON.stringify({ openapi: "3.1.0", paths });
  const op = (more: Record<string, unknown> = {}) => ({ get: { responses: { "200": { description: "" } }, ...more } });
  const good = ok({ "/t": op() });

  const wrong: [string, unknown, RegExp][] = [
    ["paths a list", [{ "/t": op() }], /paths is a list/],
    ["a path item a string", { "/t": "one" }, /paths\.\/t is a string/],
    ["a path item a number", { "/t": 2 }, /paths\.\/t is a number/],
    ["an operation a string", { "/t": { get: "one" } }, /paths\.\/t\.get is a string/],
    ["an operation a list", { "/t": { get: ["two"] } }, /paths\.\/t\.get is a list/],
    ["a request body a number", { "/t": op({ requestBody: 5 }) }, /requestBody is a number/],
    ["responses a list", { "/t": { get: { responses: [] } } }, /responses is a list/],
    ["a content a string", { "/t": { get: { responses: { "200": { content: "json" } } } } }, /content is a string/],
    ["a schema a string", { "/t": { get: { responses: { "200": { content: { "application/json": { schema: "garbage" } } } } } } }, /schema is a string/],
    ["properties a list", { "/t": { get: { responses: { "200": { content: { "application/json": { schema: { type: "object", properties: ["a"] } } } } } } } }, /properties is a list/],
    ["a schema under properties a number", { "/t": { get: { responses: { "200": { content: { "application/json": { schema: { properties: { a: 5 } } } } } } } } }, /properties\.a is a number/],
    ["an anyOf that is no list", { "/t": { get: { responses: { "200": { content: { "application/json": { schema: { anyOf: { type: "string" } } } } } } } } }, /anyOf is an object/],
    ["parameters an object", { "/t": op({ parameters: { q: 1 } }) }, /parameters is an object/],
  ];
  for (const [name, paths, said] of wrong) {
    test(`${name}: exit 2 naming the place, on either side, and never "the same"`, () => {
      const bad = file(ok(paths));
      for (const argv of [[file(good), bad], [bad, file(good)], [bad, bad]]) {
        const r = run(argv);
        expect([r.code, said.test(r.err), r.err.includes("BORGO_E5004")]).toEqual([2, true, true]);
        expect(r.out).toBe("");
      }
      const json = run([file(good), bad, "--json"]);
      expect([json.code, JSON.parse(json.out).ok, JSON.parse(json.out).code]).toEqual([2, false, "BORGO_E5004"]);
    });
  }

  test("a schema in components and a boolean schema are shapes too; a document with no paths is one", () => {
    const withC = (schemas: unknown) => JSON.stringify({ openapi: "3.1.0", paths: {}, components: { schemas } });
    expect(run([file(withC({ A: "x" })), file(withC({ A: { type: "string" } }))]).code).toBe(2);
    expect(run([file(withC([])), file(withC({}))]).code).toBe(2);
    expect(run([file(withC({ A: true, B: { additionalProperties: false, items: true, not: {} } })), file(withC({ A: true, B: { additionalProperties: false, items: true, not: {} } }))]).code).toBe(0);
    expect(run([file('{"openapi":"3.1.0"}'), file('{"openapi":"3.1.0"}')]).code).toBe(0);
  });

  test("the library, given such a document, says it could not compare - it does not read it as empty", () => {
    const r = compareDocuments(JSON.parse(ok({ "/t": op() })), JSON.parse(ok([{ "/t": op() }])));
    expect([r.complete, r.changes.map((c) => `${c.class}:${c.rule}`)]).toEqual([false, ["incomplete:not-a-document"]]);
    expect(diffReport(r.changes).ok).toBe(false);
  });

  test("a key written twice in a JSON document is refused: which of the two is meant it does not say", () => {
    const brk = '{"/t":{"get":{"responses":{"200":{"description":""}},"parameters":[{"name":"q","in":"query","required":true}]}}}';
    const twice = file(`{"openapi":"3.1.0","paths":${brk},"paths":${JSON.parse(JSON.stringify(ok({ "/t": op() }))).slice('{"openapi":"3.1.0","paths":'.length)}`);
    const r = run([file(good), twice]);
    expect([r.code, /"paths" is written twice/.test(r.err), r.err.includes("BORGO_E5004")]).toEqual([2, true, true]);
    expect(run([file(good), file('{"openapi":"3.1.0","paths":{"/t":{"get":{"responses":{},"responses":{}}}}}')]).code).toBe(2);
    // the same name in two objects, in a text, or escaped another way, is not twice in one
    expect(run([file('{"openapi":"3.1.0","info":{"title":"a \\"x\\": 1, \\"x\\": 2"},"paths":{"/a":{"description":"d"},"/b":{"description":"d"}}}'), file(good)]).code).toBe(1);
    const escaped = run([file('{"openapi":"3.1.0","paths":{},"p\\u0061ths":{}}'), file(good)]);
    expect([escaped.code, /written twice/.test(escaped.err)]).toEqual([2, true]);
    expect(run([file('{"openapi":"3.1.0","x":[{"a":1},{"a":2}],"paths":{}}'), file(good)]).code).toBe(0);
    // a text that is a value is not a key: the same text as a key beside it, or twice in a list, is no key twice
    const values = file('{"openapi":"3.1.0","info":{"title":"version","version":"1"},"tags":["a","a","a",{"b":"a","a":1}],"paths":{}}');
    expect(run([values, values]).code).toBe(0);
  });

  test("a name that is a keyword elsewhere is a name in a default and in a security requirement", () => {
    const withDefault = (d: unknown) => JSON.parse(ok({ "/t": { get: { responses: { "200": { description: "", content: { "application/json": { schema: { type: "object", default: d } } } } } } } }));
    expect(diffDocuments(withDefault({ title: "a" }), withDefault({ title: "b" })).map((c) => c.class)).toEqual(["info"]);
    const asked = (scopes: string[]) => ({ openapi: "3.1.0", paths: { "/t": { get: { security: [{ description: scopes }], responses: { "200": { description: "" } } } } }, components: { securitySchemes: { description: { type: "oauth2", flows: {} } } } });
    expect(diffDocuments(asked([]), asked(["write"])).map((c) => c.class)).toEqual(["breaking"]);
  });

  test("--json prints a JSON error object for arguments it cannot read", () => {
    for (const argv of [["--json", "--bogus"], ["--json"], ["--json", "a.json", "b.json", "c.json"], ["--json", "--timeout", "soon", "a.json"], ["--json", "a.json", "--timeout"]]) {
      const r = run(argv);
      const said = JSON.parse(r.out);
      expect([argv.join(" "), r.code, said.ok, typeof said.error, said.version]).toEqual([argv.join(" "), 2, false, "string", DIFF_REPORT_VERSION]);
    }
    expect(run(["--bogus"]).out).toBe("");
  });
});

describe("a comparison ends in bounded time", () => {
  test("a long schema named by reference from 3,000 fields of a schema that 32 operations use is read once, not 96,000 times", () => {
    const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
    const make = (max: number) => {
      const p: Record<string, unknown> = {};
      for (let i = 0; i < 3000; i++) p[`p${i}`] = { allOf: [{ $ref: "#/components/schemas/B" }] };
      const paths: Record<string, unknown> = {};
      const answer = { responses: { "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/W" } } } } } };
      for (let k = 0; k < 4; k++) paths[`/t${k}`] = Object.fromEntries(methods.map((m) => [m, answer]));
      return { openapi: "3.1.0", paths, components: { schemas: { W: { type: "object", properties: p, maxProperties: max }, B: { type: "object", properties: { ["n".repeat(300_000)]: {} } } } } };
    };
    const started = performance.now();
    const same = compareDocuments(make(1), make(1));
    expect([same.complete, same.changes]).toEqual([true, []]);
    expect(performance.now() - started).toBeLessThan(10_000);
    // and a change in it is still one change, said with the operations it reaches
    const changed = compareDocuments(make(1), make(2));
    expect(changed.changes.map((c) => [c.class, c.rule, c.operations?.length])).toEqual([["unknown", "response-constraint-loosened", 32]]);
    // the long schema itself changed: every field that names it is not the same
    const other = make(1);
    (other.components.schemas.B.properties as Record<string, unknown>).more = {};
    const r = compareDocuments(make(1), other);
    expect(r.complete).toBe(true);
    expect(new Set(r.changes.map((c) => `${c.class}:${c.rule}`))).toEqual(new Set(["unknown:response-composition"]));
  }, 60_000);

  const big = (reverse: boolean) => {
    const values = Array.from({ length: 95_000 }, (_, i) => `v${String(i).padStart(6, "0")}`);
    const e = { type: "string", enum: reverse ? [...values].reverse() : values };
    const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
    const item: Record<string, unknown> = {};
    for (const m of methods) item[m] = { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/E" } } } }, responses: { "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/E" } } } } } };
    return { openapi: "3.1.0", paths: { "/t": item }, components: { schemas: { E: e } } };
  };

  test("an enum of 95,000 values behind a reference, used by eight operations and reversed, is the same - in seconds", () => {
    const a = big(false);
    const b = big(true);
    expect(JSON.stringify(a).length).toBeGreaterThan(900_000);
    const started = performance.now();
    const r = compareDocuments(a, b);
    const took = performance.now() - started;
    expect([r.complete, r.changes]).toEqual([true, []]);
    expect(took).toBeLessThan(10_000);
    // one value fewer in the new one is found, and as fast
    (b.components.schemas.E.enum as string[]).pop();
    const again = performance.now();
    const cut = compareDocuments(a, b);
    expect(cut.changes.map((c) => `${c.class}:${c.rule}`).sort()).toEqual(["breaking:request-enum-narrowed", "non-breaking:response-enum-narrowed"]);
    expect(performance.now() - again).toBeLessThan(10_000);
  }, 60_000);

  test("past its time it stops and says so: could not compare, whatever was read until then", () => {
    let now = 0;
    const doc = (t: string) => ({ openapi: "3.1.0", paths: { "/a": { get: { responses: { "200": { description: "", content: { "application/json": { schema: { type: "object", properties: { a: { type: t } } } } } } } } }, "/b": { get: { responses: { "200": { description: "", content: { "application/json": { schema: { type: t } } } } } } } } });
    // the clock jumps a minute at each look after the first few
    let looks = 0;
    const r = compareDocuments(doc("string"), doc("integer"), { timeoutMs: 30_000, now: () => (++looks > 3 ? (now += 60_000) : now) });
    expect(r.complete).toBe(false);
    const stop = r.changes.filter((c) => c.class === "incomplete");
    expect(stop.map((c) => c.rule)).toEqual(["out-of-time"]);
    expect(stop[0]!.message).toContain("30 seconds");
    expect(diffReport(r.changes, { allowUnknown: true }).ok).toBe(false);
    // with the time it needs, the same pair is read to the end
    expect(compareDocuments(doc("string"), doc("integer"), { timeoutMs: 30_000, now: () => 0 }).complete).toBe(true);
  });

  test("the time that ends while one long schema is being written out is said as time, not as size", () => {
    const doc = (last: number) => ({ openapi: "3.1.0", paths: { "/a": { get: { responses: { "200": { description: "", content: { "application/json": { schema: { allOf: [{ const: [...Array.from({ length: 3000 }, (_, i) => i), last] }] } } } } } } } } });
    // the clock is at 0 for the looks before the schema is written out, and past the time at the first look inside it
    let looks = 0;
    const r = compareDocuments(doc(1), doc(2), { timeoutMs: 1000, now: () => (++looks > 2 ? 5000 : 0) });
    expect(looks).toBeGreaterThan(2);
    expect([r.complete, r.changes.map((c) => `${c.class}:${c.rule}`)]).toEqual([false, ["incomplete:out-of-time"]]);
    expect(compareDocuments(doc(1), doc(2), { timeoutMs: 1000, now: () => 0 }).changes.map((c) => c.rule)).toEqual(["response-composition"]);
  });

  test("a callback's address is a name too, whatever it is called", () => {
    const cb = (m: string) => ({ openapi: "3.1.0", paths: { "/t": { post: { responses: { "200": { description: "" } }, callbacks: { done: { "x-address": { [m]: { responses: { "200": { description: "" } } } } } } } } } });
    expect(diffDocuments(cb("post"), cb("delete")).map((c) => `${c.class}:${c.rule}`)).toEqual(["unknown:callbacks-not-compared"]);
  });

  test("--timeout takes seconds, is in the usage, and what is not a time is refused", () => {
    const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-time-"));
    try {
      writeFileSync(join(tmp, "a.json"), JSON.stringify(big(false)));
      writeFileSync(join(tmp, "b.json"), JSON.stringify(big(true)));
      const run = (argv: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        return { code: diffCommand(argv, tmp, { out: (t) => out.push(t), err: (t) => err.push(t) }), out: out.join("\n"), err: err.join("\n") };
      };
      expect(DIFF_USAGE).toContain("--timeout <seconds>");
      expect(DIFF_USAGE).toContain("30");
      for (const bad of ["0", "-1", "soon", "1e999", ""]) {
        const refused = run(["a.json", "b.json", "--timeout", bad]);
        expect([bad, refused.code, refused.err.includes("--timeout takes a number of seconds"), refused.out]).toEqual([bad, 2, true, ""]);
      }
      expect(run(["a.json", "b.json", "--timeout", "120"]).code).toBe(0);
      // a time no comparison of this size fits in
      const r = run(["a.json", "b.json", "--timeout", "0.000001", "--json"]);
      const said = JSON.parse(r.out);
      expect([r.code, said.ok, said.complete, said.changes[0].rule]).toEqual([2, false, false, "out-of-time"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("round six: a key written twice in YAML, a default that changes, an answer that is gone", () => {
  const tmp = mkdtempSync(join(tmpdir(), "borgo-diff-six-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  let n = 0;
  const file = (text: string, ext = "yaml") => {
    const name = `s${n++}.${ext}`;
    writeFileSync(join(tmp, name), text);
    return name;
  };
  const run = (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = diffCommand(argv, tmp, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const head = 'openapi: 3.0.3\ninfo: {title: t, version: "1"}\n';
  const answer = (schema: string, status = '"200"') => `  /t:\n    get:\n      responses:\n        ${status}:\n          description: ok\n          content:\n            application/json:\n              ${schema}\n`;
  const ya = `${head}paths:\n${answer("schema: {type: string}")}`;

  // the four of the review: the first of the two says a break, the last says what the old document says
  const TWICE: [string, string, RegExp][] = [
    ["paths, at the top", `${head}paths:\n${answer("schema: {type: integer}")}paths:\n${answer("schema: {type: string}")}`, /"paths" is written twice.*line 12/],
    ["schema, deep in a block", `${head}paths:\n${answer("schema: {type: integer}\n              schema: {type: string}")}`, /"schema" is written twice.*line 12/],
    ["type, in a flow mapping", `${head}paths:\n${answer("schema: {type: integer, type: string}")}`, /"type" is written twice.*line 11/],
    ["200 and \"200\"", `${head}paths:\n${answer("schema: {type: integer}", "200")}${answer("schema: {type: string}").split("\n").slice(3).join("\n")}`, /"200" is written twice.*line 12/],
    ["a quoted key and a plain one", `${head}paths: {}\n'x-a': 1\n"x-a": 2\n`, /"x-a" is written twice/],
    ["in an item of a list", `${head}paths: {}\nx-list:\n  - name: a\n    name: b\n`, /"name" is written twice/],
    ["in a list written at the key's own indent", `${head}paths: {}\nx-list:\n- name: a\n  in: query\n  name: b\n`, /"name" is written twice/],
    ["in a flow mapping over several lines", `${head}paths: {}\nx-a: {\n  b: 1, # one\n  "c": [1, {d: 1}],\n  b: 2\n}\n`, /"b" is written twice/],
    ["in a flow mapping inside a flow list", `${head}paths: {}\nx-a: [1, {b: 1, 'b': 2}]\n`, /"b" is written twice/],
    ["after a block text", `${head}paths: {}\nx-a: |\n  a: 1\n  a: 2\nx-b: 1\nx-b: 2\n`, /"x-b" is written twice/],
    ["after a quoted text over two lines", `${head}paths: {}\nx-a: "one\n  x-b: 1"\nx-b: 1\nx-b: 2\n`, /"x-b" is written twice/],
    ["under an anchor", `${head}paths: {}\nx-a: &a\n  k: 1\n  k: 2\n`, /"k" is written twice/],
    ["a key with a quote written twice in it", `${head}paths: {}\n'it''s': 1\n"it's": 2\n`, /"it's" is written twice/],
    ["a key with a tag", `${head}paths: {}\nx-a:\n  !!str k: 1\n  k: 2\n`, /"k" is written twice/],
  ];
  for (const [name, text, said] of TWICE) {
    test(`a YAML document that writes a key twice is refused: ${name}`, () => {
      const bad = file(text);
      for (const argv of [[file(ya), bad], [bad, file(ya)]]) {
        const r = run(argv);
        expect([name, r.code, said.test(r.err.replaceAll("\n", " ")), r.err.includes("BORGO_E5004")]).toEqual([name, 2, true, true]);
        expect(r.out).toBe("");
      }
    });
  }

  test("what only looks like a key twice is read", () => {
    const fine = [
      // the same name in two mappings, in two items of a list, in a text, in a comment
      `${head}paths:\n  /a:\n    get:\n      responses:\n        "200": {description: a}\n  /b:\n    get:\n      responses:\n        "200": {description: a}\n`,
      `${head}paths: {}\nx-list:\n  - name: a\n    in: query\n  - name: b\n    in: query\n  -\n    name: c\n`,
      `${head}paths: {}\nx-list:\n- name: a\n- name: b\nx-other:\n- - name: a\n  - name: a\n`,
      `${head}paths: {}\nx-a: |\n  k: 1\n  k: 2\nx-b: >-\n  k: 1\n\n  k: 2\nx-c:\n  - |\n    k: 1\n    k: 2\n  - k: 3\n`,
      `${head}paths: {}\nx-a: "k: 1\n  k: 2"\nx-b: 'it''s k: 1\n  k: 2'\nx-c: 1 # x-c: 2\n# x-c: 3\n`,
      `${head}paths: {}\nx-a: [{k: 1}, {k: 2}, [k: 1, k: 2]]\nx-b: {a: {k: 1}, b: {k: 2}, c: "k: 1, k: 2", d: [k, k]}\n`,
      `${head}paths: {}\nx-a: {url: http://a.example/x, at: 12:30, k: "}", j: '{'}\nx-b: http://a.example/x\nx-c: 12:30\n`,
      // a merge key may be written more than once; a value that is a text over several lines
      `${head}paths: {}\nx-base: &base {a: 1}\nx-more: &more {b: 2}\nx-a:\n  <<: *base\n  <<: *more\n  c: 3\n`,
      `${head}paths: {}\nx-a: one\n  two\n  three\nx-b:\n  four\n  five\n`,
      `${head}paths: {}\nx-a: "k: 1\n  k: 2\n  k: 3"\nx-b: 'k: 1\n  k: 2\n  k: 3'\n`,
      `--- # the document\n${head}paths: {}\n...\n`,
      `${head}paths: {}\nx-a:\n  "k": 1\n  K: 2\n  k : 3\n`.replace("  k : 3\n", ""),
    ];
    for (const text of fine) {
      const a = file(text);
      const r = run([a, a]);
      expect([text, r.code, r.err]).toEqual([text, 0, ""]);
    }
  });

  test("the documents this suite already reads as YAML, and the one borgo openapi writes, are not refused", () => {
    const yaml = file('openapi: "3.0.3"\ninfo: { title: t, version: "1" }\npaths:\n  /things:\n    get:\n      parameters:\n        - { name: q, in: query, schema: { type: string, enum: [a, b] } }\n        - name: r\n          in: query\n          schema:\n            type: string\n      responses:\n        "200": { description: ok }\n        "404": { description: no }\n');
    expect(run([yaml, yaml]).code).toBe(0);
    const emitted = file(JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/t": { get: { responses: { "200": { description: "" } } } } } }, null, 2), "json");
    expect(run([emitted, emitted]).code).toBe(0);
  });

  // a default is what the server does for a client that sends nothing: it is behaviour, not a note
  const str = { type: "string" };
  const obj = (properties: Json): Json => ({ type: "object", properties });
  const body = (schema: Json): Json => ({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { "/t": { post: { requestBody: { required: true, content: { "application/json": { schema } } }, responses: { "200": { description: "ok" } } } } } });
  const query = (schema: Json): Json => ({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { "/t": { post: { parameters: [{ name: "limit", in: "query", schema }], responses: { "200": { description: "ok" } } } } } });
  const answers = (responses: Json): Json => ({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { "/t": { post: { responses } } } });
  const J = (schema: Json): Json => ({ description: "ok", content: { "application/json": { schema } } });
  const rules = (a: Json, b: Json) => diffDocuments(a, b).map((c) => `${c.class}:${c.rule}`).sort();
  const int = (more: Json = {}): Json => ({ type: "integer", ...more });
  // old → new, and the same pair read the other way
  const ROWS: [string, Json, Json, string[], string[]][] = [
    ["p17: the default of a request field, 10 to 1000", body(obj({ n: int({ default: 10 }) })), body(obj({ n: int({ default: 1000 }) })), ["unknown:request-default-changed"], ["unknown:request-default-changed"]],
    ["p18: the default of a query parameter, 10 to 1000", query(int({ default: 10 })), query(int({ default: 1000 })), ["unknown:request-default-changed"], ["unknown:request-default-changed"]],
    ["a default of a request field taken away, or written where none was", body(obj({ n: int({ default: 10 }) })), body(obj({ n: int() })), ["unknown:request-default-changed"], ["unknown:request-default-changed"]],
    ["the default of a field of an answer", answers({ "200": J(obj({ n: int({ default: 10 }) })) }), answers({ "200": J(obj({ n: int({ default: 1000 }) })) }), ["info:response-default-changed"], ["info:response-default-changed"]],
    ["p8: a 404 that was written, gone", answers({ "200": J(str), "404": J(str) }), answers({ "200": J(str) }), ["non-breaking:response-status-removed"], ["non-breaking:response-status-added"]],
    ["a 500 and a 5XX gone", answers({ "200": J(str), "500": J(str), "5XX": J(str) }), answers({ "200": J(str) }), ["non-breaking:response-status-removed", "non-breaking:response-status-removed"], ["non-breaking:response-status-added", "non-breaking:response-status-added"]],
    ["a 201 gone", answers({ "200": J(str), "201": J(str) }), answers({ "200": J(str) }), ["breaking:response-success-removed"], ["unknown:response-success-added"]],
    ["a 204 gone, the only success", answers({ "204": { description: "" }, "404": J(str) }), answers({ "404": J(str) }), ["breaking:response-success-removed"], ["unknown:response-success-added"]],
    ["a redirect gone", answers({ "200": J(str), "302": { description: "" } }), answers({ "200": J(str) }), ["unknown:response-redirect-removed"], ["unknown:response-redirect-added"]],
    ["default gone, beside a success that is written", answers({ "200": J(str), default: J(str) }), answers({ "200": J(str) }), ["non-breaking:response-status-removed"], ["non-breaking:response-status-added"]],
    ["default gone, where it was the only answer written: it was the success too", answers({ default: J(str), "404": J(str) }), answers({ "404": J(str) }), ["breaking:response-success-removed"], ["unknown:response-success-added"]],
  ];
  for (const [name, a, b, forward, back] of ROWS) {
    test(`${name}`, () => {
      expect([name, rules(a, b)]).toEqual([name, forward]);
      expect([`${name}, read the other way`, rules(b, a)]).toEqual([`${name}, read the other way`, back]);
    });
  }

  test("flow collections nested deeper than this reads are refused, not passed by", () => {
    const deep = file(`${head}paths: {}\nx-a: ${"[".repeat(300)}${"]".repeat(300)}\nx-b: 1\nx-b: 2\n`);
    const r = run([deep, deep]);
    expect([r.code, /nested/.test(r.err), r.err.includes("BORGO_E5004")]).toEqual([2, true, true]);
  });

  test("a changed default fails the comparison, says behaviour, and --allow-unknown lets it by", () => {
    const a = file(JSON.stringify(query(int({ default: 10 }))), "json");
    const b = file(JSON.stringify(query(int({ default: 1000 }))), "json");
    const r = run([a, b]);
    expect([r.code, /behaviour/.test(r.out), /limit/.test(r.out)]).toEqual([1, true, true]);
    const json = JSON.parse(run([a, b, "--json"]).out) as { ok: boolean; changes: Change[] };
    expect([json.ok, json.changes.map((c) => `${c.class}:${c.rule}`)]).toEqual([false, ["unknown:request-default-changed"]]);
    expect(run([a, b, "--allow-unknown"]).code).toBe(0);
  });
});

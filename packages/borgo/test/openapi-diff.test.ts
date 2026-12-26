import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIFF_REPORT_VERSION, diffCommand, diffDocuments, diffReport, readDocument, type Change } from "../src/openapi-diff";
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
const BOTH: Array<{ name: string; old: Json; new: Json; request: string[]; response: string[] }> = [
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
    test(`${row.name}: in a request`, () => {
      expect(rulesOf(diffDocuments(doc(row.old, null), doc(row.new, null)))).toEqual(row.request);
    });
    test(`${row.name}: in a response`, () => {
      expect(rulesOf(diffDocuments(doc(null, row.old), doc(null, row.new)))).toEqual(row.response);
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
  { name: "authentication asked where none was", old: op({}), new: op({ security: [{ session: [] }] }), want: ["info:security-changed"] },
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
    expect(changes[0]!.where).toContain("POST /things");
    expect(changes[0]!.where).toContain("200");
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
    expect(same).toEqual([]);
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
    expect(rulesOf(changes)).toEqual(["unknown:response-too-deep"]);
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

  test("what is not an object where one is expected is passed by", () => {
    const odd = { openapi: "3.1.0", info: {}, paths: { "/a": { get: "no", post: { parameters: "no", responses: [1, 2], requestBody: 7 } }, "/b": null } };
    expect(() => diffDocuments(odd, odd)).not.toThrow();
    expect(diffDocuments(odd, odd)).toEqual([]);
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

  test("what could not be told is exit 0, and exit 1 with --strict", () => {
    expect(run([before, unsure]).code).toBe(0);
    expect(run([before, unsure, "--strict"]).code).toBe(1);
  });

  test("--json is one object with its version", () => {
    const r = run([before, broken, "--json"]);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out) as ReturnType<typeof diffReport>;
    expect(report.version).toBe(DIFF_REPORT_VERSION);
    expect(DIFF_REPORT_VERSION).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.counts).toEqual({ breaking: 2, unknown: 0, "non-breaking": 0, info: 0 });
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

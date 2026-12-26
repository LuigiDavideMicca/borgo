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
    expect(report.counts).toEqual({ breaking: 1, unknown: 0, "non-breaking": 1, info: 0 });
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
    const n = run(["nested.json", "nested2.json", "--json"]);
    expect(n.code).toBe(0);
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
    { name: "the same in an answer", old: doc(null, obj({ a: str }, [], { additionalProperties: false })), new: doc(null, obj({ a: str })), rules: ["non-breaking:response-additional-properties-opened"] },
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

  test("alternatives larger than it reads are 'could not tell'", () => {
    const wide = (n: number) => obj(Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [`f${i}`, i === n ? num : str])));
    expect(rulesOf(diffDocuments(doc(null, { anyOf: [wide(-1), num] }), doc(null, { anyOf: [wide(0), num] })))).toEqual(["unknown:response-composition"]);
  });

  test("the budget of steps ends the comparison with one 'could not tell', and what was found before it stays", () => {
    const many = (type: Json): Json => ({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`/p${String(i).padStart(4, "0")}`, { get: { responses: { "200": { description: "OK", content: { "application/json": { schema: obj(Object.fromEntries(Array.from({ length: 500 }, (_, j) => [`f${j}`, i === 0 && j === 0 ? type : str]))) } } } } } }])),
    });
    const changes = diffDocuments(many(str), many(num));
    expect(rulesOf(changes)).toEqual(["breaking:response-type-widened", "unknown:response-too-large"]);
    expect(diffReport(changes).ok).toBe(false);
  });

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

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareDocuments } from "../src/openapi-diff";
import { bridgeNotes, componentName, declarations, openapi, openapiCommand, type RouteFile, type Schema } from "../src/openapi";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// What an OpenAPI 3.1 document has to be, checked without a validator of
// somebody else's: the fields the specification requires, every $ref
// answered, every path variable declared and every declared one in the
// path, every security name defined, and schemas that are JSON Schema.
// Returns what is wrong, one line each.
const JSON_TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const SCHEMA_KEYS = ["type", "properties", "required", "items", "additionalProperties", "anyOf", "const", "enum", "format", "pattern", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "description", "$ref", "not"];

function schemaProblems(schema: unknown, at: string, doc: Schema, out: string[]): void {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    out.push(`${at}: not a schema`);
    return;
  }
  const s = schema as Schema;
  for (const key of Object.keys(s)) if (!SCHEMA_KEYS.includes(key)) out.push(`${at}: unknown keyword ${key}`);
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (types.length === 0 || types.some((t) => !JSON_TYPES.includes(t as string))) out.push(`${at}: type ${JSON.stringify(s.type)}`);
    if (new Set(types).size !== types.length) out.push(`${at}: a type twice`);
  }
  if (typeof s.$ref === "string") {
    const m = /^#\/components\/schemas\/([A-Za-z0-9._-]+)$/.exec(s.$ref);
    const schemas = ((doc.components as Schema | undefined)?.schemas ?? {}) as Schema;
    if (!m || !(m[1]! in schemas)) out.push(`${at}: $ref ${s.$ref} leads nowhere`);
  }
  const properties = (s.properties ?? {}) as Record<string, unknown>;
  for (const [name, prop] of Object.entries(properties)) schemaProblems(prop, `${at}.${name}`, doc, out);
  if (s.required !== undefined) {
    const required = s.required as string[];
    if (!Array.isArray(required) || required.length === 0 || new Set(required).size !== required.length) out.push(`${at}: required`);
    else for (const name of required) if (!(name in properties)) out.push(`${at}: requires ${name}, which it does not declare`);
  }
  if (s.items !== undefined) schemaProblems(s.items, `${at}[]`, doc, out);
  if (s.additionalProperties !== undefined) schemaProblems(s.additionalProperties, `${at}{}`, doc, out);
  if (s.not !== undefined) schemaProblems(s.not, `${at}!`, doc, out);
  if (s.anyOf !== undefined) {
    if (!Array.isArray(s.anyOf) || s.anyOf.length < 2) out.push(`${at}: anyOf of fewer than two`);
    else s.anyOf.forEach((one, i) => schemaProblems(one, `${at}|${i}`, doc, out));
  }
}

function problems(doc: Schema): string[] {
  const out: string[] = [];
  if (doc.openapi !== "3.1.0") out.push(`openapi ${String(doc.openapi)}`);
  const info = doc.info as Schema | undefined;
  if (typeof info?.title !== "string" || typeof info?.version !== "string") out.push("info needs a title and a version");
  const components = (doc.components ?? {}) as Schema;
  const schemes = (components.securitySchemes ?? {}) as Record<string, Schema>;
  for (const [name, scheme] of Object.entries(schemes)) {
    if (scheme.type !== "apiKey" || typeof scheme.name !== "string" || !["header", "cookie", "query"].includes(scheme.in as string)) {
      out.push(`securitySchemes.${name}`);
    }
  }
  for (const [name, schema] of Object.entries((components.schemas ?? {}) as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) out.push(`component name ${name}`);
    schemaProblems(schema, name, doc, out);
  }
  const ids = new Set<string>();
  const content = (holder: Schema, at: string) => {
    for (const [type, media] of Object.entries((holder.content ?? {}) as Record<string, Schema>)) {
      if (!/^[a-z]+\/[a-z.+-]+$/.test(type)) out.push(`${at}: media type ${type}`);
      schemaProblems(media.schema, `${at} ${type}`, doc, out);
    }
  };
  for (const [path, item] of Object.entries((doc.paths ?? {}) as Record<string, Record<string, Schema>>)) {
    if (!path.startsWith("/")) out.push(`path ${path}`);
    const inPath = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
    for (const [method, op] of Object.entries(item)) {
      const at = `${method} ${path}`;
      if (!["get", "put", "post", "delete", "options", "head", "patch", "trace"].includes(method)) out.push(`${at}: method`);
      if (typeof op.operationId !== "string" || ids.has(op.operationId)) out.push(`${at}: operationId ${String(op.operationId)}`);
      ids.add(op.operationId as string);
      const parameters = (op.parameters ?? []) as Schema[];
      const declared = parameters.filter((p) => p.in === "path").map((p) => p.name as string);
      if ([...declared].sort().join() !== [...inPath].sort().join()) out.push(`${at}: path parameters ${declared.join()} for ${inPath.join()}`);
      const seen = new Set<string>();
      for (const p of parameters) {
        if (typeof p.name !== "string" || !["path", "query", "header", "cookie"].includes(p.in as string)) out.push(`${at}: a parameter`);
        if (p.in === "path" && p.required !== true) out.push(`${at}: path parameter ${String(p.name)} is not required`);
        if (seen.has(`${String(p.in)} ${String(p.name)}`)) out.push(`${at}: parameter ${String(p.name)} twice`);
        seen.add(`${String(p.in)} ${String(p.name)}`);
        schemaProblems(p.schema, `${at} ?${String(p.name)}`, doc, out);
      }
      if (op.requestBody !== undefined) {
        const body = op.requestBody as Schema;
        if (Object.keys((body.content ?? {}) as object).length === 0) out.push(`${at}: a request body of no content`);
        content(body, `${at} body`);
      }
      const responses = (op.responses ?? {}) as Record<string, Schema>;
      if (Object.keys(responses).length === 0) out.push(`${at}: no responses`);
      for (const [status, response] of Object.entries(responses)) {
        if (!/^([1-5]\d\d|default)$/.test(status)) out.push(`${at}: status ${status}`);
        if (typeof response.description !== "string" || response.description === "") out.push(`${at} ${status}: no description`);
        content(response, `${at} ${status}`);
      }
      for (const requirement of (op.security ?? []) as Record<string, unknown>[]) {
        for (const name of Object.keys(requirement)) if (!(name in schemes)) out.push(`${at}: security ${name} is not defined`);
      }
    }
  }
  return out;
}

const TYPES = `// generated by borgogen - do not edit

export interface Task {
  id: number;
  title: string;
  tags?: Array<string> | null;
  due: string | null;
  "odd-name": { n: number; deep?: Array<Task> | null };
  meta: Record<string, unknown> | null;
  kind: "open" | "done";
}

// TaskCreate as encoding/json reads it
export interface TaskCreate$Request {
  title?: string | null;
  file?: globalThis.Blob | null;
}

export type Ring = Array<Hop> | null;

export interface Hop {
  next: Ring;
  città: Città;
}

export interface Città {
  nome: string;
}

export interface Refusal {
  error: string;
}

export interface Unused {
  x: Partial<Task>;
}

declare module "borgo-framework" {
  interface ApiRoutes {
    "GET /api/tasks": { response: Array<Task> | null };
  }
}

export {};
`;

const FILE: RouteFile = {
  version: 1,
  routes: [
    {
      method: "GET", path: "/api/tasks", pattern: "GET /api/tasks", handler: "listTasks",
      doc: "listTasks lists the tasks.\n\nA page at a time.", file: "api/tasks.go", line: 12,
      response: "Array<Task> | null", query: ["limit", "before"], status: [200], session: "optional", auth: ["session"],
    },
    {
      method: "POST", path: "/api/tasks", pattern: "POST /api/tasks", handler: "createTask",
      response: "Task", request: "TaskCreate$Request", multipart: true, query: [], status: [201], session: "required", auth: ["session"],
      errors: { "400": "undefined", "404": "Refusal", "422": "{ error: string; fields: Record<string, string> }", "500": "unknown" },
      limit: { most: 5, per: "1m0s" },
    },
    {
      method: "GET", path: "/api/files/{path...}", pattern: "GET /api/files/{path...}", handler: "", response: "unknown",
      query: [], status: [], session: "none", auth: ["authorization"],
    },
    {
      method: "DELETE", path: "/api/tasks/{id}", pattern: "DELETE /api/tasks/{id}", handler: "users.Remove", response: "unknown",
      query: [], status: [204], session: "none", auth: [],
    },
    {
      method: "GET", path: "/api/ring/{$}", pattern: "GET /api/ring/{$}", handler: "ring", response: "Ring",
      query: [], status: [200, 303], session: "none", auth: [],
    },
  ],
};

describe("borgo openapi", () => {
  const doc = openapi(FILE, TYPES, { title: "tasks", version: "1.2.3" });
  const paths = doc.paths as Record<string, Record<string, Schema>>;
  const schemas = (doc.components as Schema).schemas as Record<string, Schema>;

  test("the document is an OpenAPI 3.1 one, with nothing dangling", () => {
    expect(problems(doc)).toEqual([]);
    expect(doc.info).toEqual({ title: "tasks", version: "1.2.3" });
  });

  test("paths, methods and what each reads", () => {
    expect(Object.keys(paths)).toEqual(["/api/files/{path}", "/api/ring/", "/api/tasks", "/api/tasks/{id}"]);
    expect(Object.keys(paths["/api/tasks"]!)).toEqual(["get", "post"]);
    const list = paths["/api/tasks"]!.get!;
    expect(list.operationId).toBe("getApiTasks");
    expect(list.summary).toBe("listTasks lists the tasks.");
    expect(list.description).toBe("A page at a time.");
    expect(list.parameters).toEqual([
      { name: "before", in: "query", schema: { type: "string" } },
      { name: "limit", in: "query", schema: { type: "string" } },
    ]);
    expect(list["x-borgo-source"]).toBe("api/tasks.go:12");
    expect(paths["/api/files/{path}"]!.get!.parameters).toEqual([
      { name: "path", in: "path", required: true, schema: { type: "string" }, description: "The rest of the path: a value with slashes in it." },
    ]);
    expect(paths["/api/tasks/{id}"]!.delete!["x-borgo-handler"]).toBe("users.Remove");
  });

  test("the request body is the $Request shape: nothing required, everything nullable", () => {
    const create = paths["/api/tasks"]!.post!;
    const body = create.requestBody as Schema;
    expect(body.required).toBe(true);
    expect(Object.keys(body.content as object)).toEqual(["application/json", "multipart/form-data"]);
    expect((body.content as Record<string, Schema>)["application/json"]).toEqual({ schema: { $ref: "#/components/schemas/TaskCreate.Request" } });
    expect(schemas["TaskCreate.Request"]).toEqual({
      type: "object",
      properties: { title: { type: ["string", "null"] }, file: { anyOf: [{ type: "string", format: "binary" }, { type: "null" }] } },
    });
  });

  test("responses: the statuses borgogen saw, the refusals it could prove, and a default where it saw none", () => {
    const create = paths["/api/tasks"]!.post!.responses as Record<string, Schema>;
    expect(Object.keys(create)).toEqual(["201", "400", "401", "404", "422", "429", "500"]);
    expect(create["201"]).toEqual({ description: "Created", content: { "application/json": { schema: { $ref: "#/components/schemas/Task" } } } });
    expect(create["400"]).toEqual({ description: "Bad Request", content: { "text/plain": { schema: { type: "string" } } } });
    expect(create["404"]!.content).toEqual({ "application/json": { schema: { $ref: "#/components/schemas/Refusal" } } });
    expect(create["422"]!.content).toEqual({
      "application/json": {
        schema: { type: "object", properties: { error: { type: "string" }, fields: { type: "object", additionalProperties: { type: "string" } } }, required: ["error", "fields"] },
      },
    });
    expect(create["500"]).toEqual({ description: "Internal Server Error" });
    expect(create["429"]!.description).toContain("at most 5 in 1m0s");
    expect(paths["/api/files/{path}"]!.get!.responses).toEqual({ default: { description: "The code does not say which status this route answers with." } });
    expect(paths["/api/tasks/{id}"]!.delete!.responses).toEqual({ "204": { description: "No Content" } });
    expect(Object.keys(paths["/api/ring/"]!.get!.responses as object)).toEqual(["200", "303"]);
  });

  test("who may call: a session where Authed or the handler asks for one, optional where it only reads it", () => {
    expect(paths["/api/tasks"]!.post!.security).toEqual([{ session: [] }]);
    expect(paths["/api/tasks"]!.get!.security).toEqual([{}, { session: [] }]);
    expect(paths["/api/files/{path}"]!.get!.security).toEqual([{ authorization: [] }]);
    expect(paths["/api/tasks/{id}"]!.delete!.security).toBeUndefined();
    expect(Object.keys((doc.components as Schema).securitySchemes as object)).toEqual(["authorization", "session"]);
  });

  test("schemas are components, only the ones a route reaches, recursion and odd names included", () => {
    expect(Object.keys(schemas)).toEqual(["Citt_ue0_", "Hop", "Refusal", "Ring", "Task", "TaskCreate.Request"]);
    expect(schemas.Task).toEqual({
      type: "object",
      properties: {
        id: { type: "number" },
        title: { type: "string" },
        tags: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] },
        due: { type: ["string", "null"] },
        "odd-name": {
          type: "object",
          properties: { n: { type: "number" }, deep: { anyOf: [{ type: "array", items: { $ref: "#/components/schemas/Task" } }, { type: "null" }] } },
          required: ["n"],
        },
        meta: { anyOf: [{ type: "object", additionalProperties: {} }, { type: "null" }] },
        kind: { anyOf: [{ const: "open" }, { const: "done" }] },
      },
      required: ["id", "title", "due", "odd-name", "meta", "kind"],
    });
    expect(schemas.Ring).toEqual({ anyOf: [{ type: "array", items: { $ref: "#/components/schemas/Hop" } }, { type: "null" }] });
    expect(componentName("Città$Request")).toBe("Citt_ue0_.Request");
  });

  test("a type this does not read says so in its schema, and is still a schema", () => {
    const odd = openapi({ version: 1, routes: [{ ...FILE.routes[3]!, status: [200], response: "Unused | Missing" }] }, TYPES);
    expect(problems(odd)).toEqual([]);
    const unusedSchema = ((odd.components as Schema).schemas as Record<string, Schema>).Unused!;
    expect((unusedSchema.properties as Record<string, Schema>).x).toEqual({ description: "not read as a schema: Partial<Task>" });
  });

  test("the same two files give the same bytes, whatever order the routes are in", () => {
    const again = openapi({ version: 1, routes: [...FILE.routes].reverse() }, TYPES, { title: "tasks", version: "1.2.3" });
    expect(JSON.stringify(again, null, 2)).toBe(JSON.stringify(doc, null, 2));
  });

  test("declarations are read by name, quoted braces and all", () => {
    const d = declarations('export interface A {\n  "}": string;\n}\n\nexport type B = { a: ";" } | null;\n');
    expect([...d.keys()]).toEqual(["A", "B"]);
    expect(d.get("B")!.body.trim()).toBe('{ a: ";" } | null');
  });

  test("the command writes the document, and says what to run when borgogen has not", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-openapi-"));
    dirs.push(dir);
    const said: string[] = [];
    const error = console.error;
    console.error = (line: string) => void said.push(line);
    try {
      expect(openapiCommand([], dir)).toBe(1);
      expect(said.join("\n")).toContain("go tool borgogen");
      mkdirSync(join(dir, ".borgo"));
      writeFileSync(join(dir, ".borgo", "api-routes.json"), JSON.stringify(FILE));
      writeFileSync(join(dir, ".borgo", "api-types.d.ts"), TYPES);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shop", version: "3.1.4" }));
      let out = "";
      expect(openapiCommand([], dir, (text) => void (out += text))).toBe(0);
      expect((JSON.parse(out) as Schema).info).toEqual({ title: "shop", version: "3.1.4" });
      expect(out.endsWith("}\n")).toBe(true);
      expect(openapiCommand(["--out", "openapi.json", "--title", "Shop API", "--server", "https://shop.example"], dir)).toBe(0);
      const written = JSON.parse(readFileSync(join(dir, "openapi.json"), "utf8")) as Schema;
      expect(written.info).toEqual({ title: "Shop API", version: "3.1.4" });
      expect(written.servers).toEqual([{ url: "https://shop.example" }]);
      expect(openapiCommand(["--nope"], dir)).toBe(2);
      writeFileSync(join(dir, ".borgo", "api-routes.json"), JSON.stringify({ version: 9, routes: [] }));
      said.length = 0;
      expect(openapiCommand([], dir)).toBe(1);
      expect(said.join("\n")).toContain("version 9");
    } finally {
      console.error = error;
    }
  });

  test("the notes of api-routes.json are read for borgo check, and no file is no notes", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-notes-"));
    dirs.push(dir);
    expect(bridgeNotes(dir)).toEqual([]);
    mkdirSync(join(dir, ".borgo"));
    const routes = [{ ...FILE.routes[0]!, notes: ["api/tasks.go:20: a function value is handed the response writer here"] }, FILE.routes[1]!];
    writeFileSync(join(dir, ".borgo", "api-routes.json"), JSON.stringify({ version: 1, routes }));
    expect(bridgeNotes(dir)).toEqual([{ pattern: "GET /api/tasks", note: "api/tasks.go:20: a function value is handed the response writer here" }]);
  });

  // the example app, as borgogen writes it today: generated here, nothing committed
  test("examples/tasks: borgogen's own two files make a document with nothing dangling", async () => {
    const root = join(import.meta.dir, "..", "..", "..", "examples", "tasks");
    if (!Bun.which("go")) return;
    const proc = Bun.spawn(["go", "tool", "borgogen"], { cwd: root, stdout: "ignore", stderr: "pipe", timeout: 280_000 });
    const stderr = await new Response(proc.stderr).text();
    expect(`${await proc.exited} ${stderr}`).toStartWith("0 ");
    expect(existsSync(join(root, ".borgo", "api-routes.json"))).toBe(true);
    let out = "";
    expect(openapiCommand([], root, (text) => void (out += text))).toBe(0);
    const example = JSON.parse(out) as Schema;
    expect(problems(example)).toEqual([]);
    const examplePaths = example.paths as Record<string, Record<string, Schema>>;
    expect(Object.keys(examplePaths)).toContain("/api/tasks/{id}");
    const create = examplePaths["/api/tasks"]!.post!;
    expect(((create.requestBody as Schema).content as Record<string, Schema>)["application/json"]).toEqual({
      schema: { $ref: "#/components/schemas/TaskCreate.Request" },
    });
    expect(Object.keys((example.components as Schema).schemas as object)).toContain("TaskItem");
    let second = "";
    openapiCommand([], root, (text) => void (second += text));
    expect(second).toBe(out);
  }, 300_000);
});

describe("the check tags of a form", () => {
  const TYPES = `export interface Order$Request {
  id?: string | null;
  email?: string | null;
  nick?: string | null;
  age?: number | null;
  share?: number | null;
  plan?: string | null;
  tags?: Array<string> | null;
  lines?: Array<Line$Request> | null;
  ship?: Line$Request | null;
  free?: string | null;
}
export interface Line$Request {
  name?: string | null;
}

declare module "borgo-framework" {}
`;
  const RULES = {
    id: { kind: "text", max: 36, format: "uuid" },
    email: { kind: "text", required: true, max: 254, format: "email" },
    nick: { kind: "text", min: 3, max: 9 },
    age: { kind: "i64", min: 13 },
    share: { kind: "float", optional: true, integer: true, max: 9 },
    plan: { kind: "text", required: true, oneof: ["free", "pro"] },
    tags: { kind: "list", of: "text", required: true, max: 3 },
    lines: { kind: "objects", max: 9, fields: { name: { kind: "text", required: true } } },
    ship: { kind: "object", optional: true, fields: { name: { kind: "text", required: true } } },
  };
  const record = (rules: object) => ({ method: "POST", path: "/api/orders", pattern: "POST /api/orders", handler: "place", response: "unknown", request: "Order$Request", query: [], status: [201], session: "none", auth: [], rules }) as unknown as RouteFile["routes"][number];
  const document = (rules: object) => openapi({ version: 1, routes: [record(rules), { ...record(rules), method: "PUT", pattern: "PUT /api/orders" }] }, TYPES);

  test("are written in the words of JSON Schema, once for the type", () => {
    const doc = document(RULES);
    expect(problems(doc)).toEqual([]);
    expect((doc.components as { schemas: unknown }).schemas).toEqual({
      "Line.Request": { type: "object", properties: { name: { type: "string", minLength: 1 } }, required: ["name"] },
      "Order.Request": {
        type: "object",
        properties: {
          id: { type: ["string", "null"], maxLength: 36, format: "uuid" },
          email: { type: "string", minLength: 1, maxLength: 254, format: "email" },
          nick: { anyOf: [{ const: "" }, { type: ["string", "null"], minLength: 3, maxLength: 9 }] },
          age: { type: "number", minimum: 13 },
          share: { type: ["integer", "null"], maximum: 9 },
          plan: { type: "string", enum: ["free", "pro"] },
          tags: { anyOf: [{ type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 }, { type: "null" }] },
          lines: { anyOf: [{ type: "array", items: { $ref: "#/components/schemas/Line.Request" }, maxItems: 9 }, { type: "null" }] },
          ship: { anyOf: [{ $ref: "#/components/schemas/Line.Request" }, { type: "null" }] },
          free: { type: ["string", "null"] },
        },
        required: ["email", "age", "plan", "tags"],
      },
    });
  });

  test("tightened they break the build before, loosened they do not", () => {
    const classes = (rules: object) => {
      const report = compareDocuments(document(RULES), document({ ...RULES, ...rules }));
      return [...new Set(report.changes.map((c) => c.class))].sort();
    };
    expect(classes({})).toEqual([]);
    for (const [name, rules] of Object.entries({
      "a shorter text": { nick: { kind: "text", min: 3, max: 8 } },
      "a longer least": { nick: { kind: "text", min: 4, max: 9 } },
      "a higher least": { age: { kind: "i64", min: 14 } },
      "a field now asked for": { nick: { kind: "text", required: true, min: 3, max: 9 }, id: { kind: "text", required: true, max: 36, format: "uuid" } },
      "a choice taken away": { plan: { kind: "text", required: true, oneof: ["free"] } },
      "fewer lines": { lines: { ...RULES.lines, max: 8 } },
      "a rule inside a line": { lines: { ...RULES.lines, fields: { name: { kind: "text", required: true, max: 4 } } } },
    })) {
      expect([name, classes(rules).includes("breaking")]).toEqual([name, true]);
    }
    for (const [name, rules] of Object.entries({
      "a longer text": { nick: { kind: "text", min: 3, max: 10 } },
      "a lower least": { age: { kind: "i64", min: 1 } },
      "one choice more": { plan: { kind: "text", required: true, oneof: ["free", "pro", "team"] } },
    })) {
      expect([name, classes(rules)]).toEqual([name, ["non-breaking"]]);
    }
  });
});

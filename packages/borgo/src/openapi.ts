// `borgo openapi`: an OpenAPI 3.1 document of the app's api, for the readers
// the typed bridge was never for - a mobile client, a partner, a tool that
// draws a reference. It is written from what borgogen already wrote and from
// nothing else: .borgo/api-routes.json says what each route reads and
// answers, .borgo/api-types.d.ts holds the shapes, and this file turns the
// second into JSON Schema. Nothing runs, no handler is loaded, and the Go is
// not read again.
//
// The output is a function of the two files: keys are written in one order,
// so a document committed beside the code changes when the api does and at
// no other time.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diffCommand } from "./openapi-diff";
import { constrain } from "./openapi-rules";
import type { Rules } from "./rules";

// one route of api-routes.json, as borgogen writes it (cmd/borgogen/routefacts.go)
export type RouteRecord = {
  method: string;
  path: string;
  pattern: string;
  handler: string;
  doc?: string;
  file?: string;
  line?: number;
  response: string;
  request?: string;
  multipart?: boolean;
  // since 2.0: "ts" for a route written in api/*.ts
  runtime?: string;
  // since 2.0: the check tags of the form it binds
  rules?: Rules;
  query: string[] | null;
  status: number[] | null;
  session: string;
  auth: string[] | null;
  crossSite?: boolean;
  // since 2.0: what the route refuses with, by status, as TypeScript
  errors?: Record<string, string>;
  // since 2.0: `limit=` of its //borgo:route
  limit?: { most: number; per: string; by?: string };
  // since 2.0: what the analysis could not follow in this route
  notes?: string[];
};

export type RouteFile = { version: number; routes: RouteRecord[] };

export type Schema = { [key: string]: unknown };

export type OpenApiOptions = { title?: string; version?: string; description?: string; servers?: string[] };

// ---------------------------------------------------------------------------
// the TypeScript borgogen writes, read back

type Tok = { kind: "name" | "string" | "number" | "punct" | "template"; text: string };

// the tokens of a type expression. A template literal is one token: nothing
// below looks inside it
function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== ch) j += src[j] === "\\" ? 2 : 1;
      out.push({ kind: "string", text: src.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== "`") j += src[j] === "\\" ? 2 : 1;
      out.push({ kind: "template", text: src.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < src.length && /[0-9.eE+-]/.test(src[j]!)) j++;
      out.push({ kind: "number", text: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[\p{L}_$]/u.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\p{L}\p{Nd}_$.]/u.test(src[j]!)) j++;
      out.push({ kind: "name", text: src.slice(i, j) });
      i = j;
      continue;
    }
    out.push({ kind: "punct", text: ch });
    i++;
  }
  return out;
}

// a string literal's value, as TypeScript reads it
function unquote(text: string): string {
  if (text.startsWith('"')) {
    try {
      return JSON.parse(text) as string;
    } catch {}
  }
  return text.slice(1, -1).replace(/\\(.)/g, "$1");
}

class Unread extends Error {}

// A parser of the types borgogen writes: names, Array<T>, Record<string, T>,
// T[], unions, literals, inline objects, parentheses. What it does not read -
// the text of a //borgo:type override can be any TypeScript - is an Unread,
// and the schema of that type says nothing rather than something wrong.
class TypeParser {
  private at = 0;
  constructor(
    private toks: Tok[],
    private ref: (name: string) => Schema,
  ) {}

  static schema(src: string, ref: (name: string) => Schema): Schema {
    try {
      const p = new TypeParser(tokens(src), ref);
      const schema = p.union();
      if (p.at < p.toks.length) throw new Unread();
      return schema;
    } catch (error) {
      if (!(error instanceof Unread)) throw error;
      return { description: `not read as a schema: ${src.trim()}` };
    }
  }

  private peek(text?: string): Tok | undefined {
    const tok = this.toks[this.at];
    return text === undefined || tok?.text === text ? tok : undefined;
  }

  private take(text: string): void {
    if (this.toks[this.at]?.text !== text) throw new Unread();
    this.at++;
  }

  union(): Schema {
    if (this.peek("|")) this.at++;
    const parts = [this.postfix()];
    while (this.peek("|")) {
      this.at++;
      parts.push(this.postfix());
    }
    if (this.peek("&")) throw new Unread();
    return unionOf(parts);
  }

  private postfix(): Schema {
    let schema = this.primary();
    while (this.peek("[")) {
      this.take("[");
      this.take("]");
      schema = { type: "array", items: schema };
    }
    return schema;
  }

  private primary(): Schema {
    const tok = this.toks[this.at];
    if (!tok) throw new Unread();
    this.at++;
    switch (tok.kind) {
      case "string":
        return { const: unquote(tok.text) };
      case "number":
        return { const: Number(tok.text) };
      case "template":
        // a string of a shape JSON Schema has no word for
        return { type: "string" };
      case "punct":
        if (tok.text === "(") {
          const inner = this.union();
          this.take(")");
          return inner;
        }
        if (tok.text === "{") return this.object();
        throw new Unread();
    }
    switch (tok.text) {
      case "string":
        return { type: "string" };
      case "number":
        return { type: "number" };
      case "boolean":
        return { type: "boolean" };
      case "true":
        return { const: true };
      case "false":
        return { const: false };
      case "null":
        return { type: "null" };
      case "undefined":
      case "void":
      case "never":
        // nothing on the wire: a text answer, a body nobody reads
        return { not: {} };
      case "unknown":
      case "any":
        return {};
      case "Blob":
      case "File":
      case "globalThis.Blob":
      case "globalThis.File":
        return { type: "string", format: "binary" };
      case "Array":
      case "ReadonlyArray": {
        this.take("<");
        const items = this.union();
        this.take(">");
        return { type: "array", items };
      }
      case "Record": {
        this.take("<");
        this.union();
        this.take(",");
        const values = this.union();
        this.take(">");
        return { type: "object", additionalProperties: values };
      }
    }
    if (this.peek("<")) {
      // a generic this does not know - Partial<T>, an override's own: its
      // arguments are stepped over, and the schema says what was not read
      const from = this.at - 1;
      let depth = 0;
      do {
        const t = this.toks[this.at++];
        if (!t) throw new Unread();
        if (t.text === "<") depth++;
        else if (t.text === ">") depth--;
      } while (depth > 0);
      const text = this.toks.slice(from, this.at).map((t) => t.text).join("");
      return { description: `not read as a schema: ${text}` };
    }
    return this.ref(tok.text);
  }

  // { name: T; "odd-name"?: T; [k: string]: T }
  private object(): Schema {
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    let additional: Schema | undefined;
    while (!this.peek("}")) {
      if (this.peek("[")) {
        this.take("[");
        this.at++; // the key's name
        this.take(":");
        this.union();
        this.take("]");
        this.take(":");
        additional = this.union();
      } else {
        const key = this.toks[this.at++];
        if (!key || key.kind === "punct" || key.kind === "template") throw new Unread();
        if (key.text === "readonly" && this.toks[this.at]?.kind !== "punct") throw new Unread();
        const name = key.kind === "string" ? unquote(key.text) : key.text;
        let optional = false;
        if (this.peek("?")) {
          this.at++;
          optional = true;
        }
        this.take(":");
        properties[name] = this.union();
        if (!optional) required.push(name);
      }
      if (this.peek(";") || this.peek(",")) this.at++;
    }
    this.take("}");
    return objectOf(properties, required, additional);
  }
}

function objectOf(properties: Record<string, Schema>, required: string[], additional?: Schema): Schema {
  const out: Schema = { type: "object" };
  if (Object.keys(properties).length > 0) out.properties = properties;
  if (required.length > 0) out.required = required;
  if (additional) out.additionalProperties = additional;
  return out;
}

const plain = (s: Schema) => Object.keys(s).length === 1 && typeof s.type === "string";

// A | B | null. Plain types fold into one `type` list - "string | null" is
// {"type": ["string", "null"]}, as 3.1 writes a nullable - and anything else
// is an anyOf
function unionOf(parts: Schema[]): Schema {
  if (parts.length === 1) return parts[0]!;
  if (parts.some((p) => Object.keys(p).length === 0)) return {};
  if (parts.every(plain)) {
    const types = [...new Set(parts.map((p) => p.type as string))];
    return types.length === 1 ? { type: types[0] } : { type: types };
  }
  const seen = new Set<string>();
  const anyOf = parts.filter((p) => {
    const key = JSON.stringify(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return anyOf.length === 1 ? anyOf[0]! : { anyOf };
}

// the declarations of api-types.d.ts above its `declare module`: every
// `export interface Name {…}` and `export type Name = …;`, by name, in the
// order written
export function declarations(types: string): Map<string, { kind: "interface" | "type"; body: string }> {
  const out = new Map<string, { kind: "interface" | "type"; body: string }>();
  const end = types.indexOf("\ndeclare module ");
  const src = (end < 0 ? types : types.slice(0, end)).replaceAll("\r\n", "\n");
  const head = /^export (interface|type) ([\p{L}_$][\p{L}\p{Nd}_$]*)\s*(=|\{)/gmu;
  for (let m = head.exec(src); m; m = head.exec(src)) {
    const [, kind, name, opener] = m as unknown as [string, "interface" | "type", string, string];
    let i = head.lastIndex;
    if (opener === "{") {
      // to the brace that closes it; a quoted property name may hold one
      let depth = 1;
      const from = i - 1;
      for (; i < src.length && depth > 0; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === "`") {
          for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++;
        } else if (ch === "{") depth++;
        else if (ch === "}") depth--;
      }
      out.set(name, { kind, body: src.slice(from, i) });
    } else {
      const from = i;
      // to the `;` that ends it, outside any brace and any string
      let depth = 0;
      for (; i < src.length; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === "`") {
          for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++;
        } else if (ch === "{") depth++;
        else if (ch === "}") depth--;
        else if (ch === ";" && depth === 0) break;
      }
      out.set(name, { kind, body: src.slice(from, i) });
    }
    head.lastIndex = i;
  }
  return out;
}

// a component's name: OpenAPI takes letters, digits, ".", "-" and "_" and
// nothing else, so the `$` of TaskCreate$Request is a "." and any other
// letter Go allows and OpenAPI does not is spelled by its code point
export function componentName(name: string): string {
  return name.replaceAll("$", ".").replace(/[^A-Za-z0-9._-]/gu, (ch) => `_u${ch.codePointAt(0)!.toString(16)}_`);
}

// ---------------------------------------------------------------------------
// the document

const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const METHOD_ORDER = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

const REASONS: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  410: "Gone",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

// net/http's pattern as an OpenAPI path: {name...} is {name}, which is the
// nearest OpenAPI has - a value with slashes in it - and {$}, which only
// anchors the end, is not written
function openapiPath(path: string): { path: string; params: { name: string; rest: boolean }[] } {
  const params: { name: string; rest: boolean }[] = [];
  const out = path.replace(/\{([^}]*)\}/g, (_, inner: string) => {
    if (inner === "$") return "";
    const rest = inner.endsWith("...");
    const name = rest ? inner.slice(0, -3) : inner;
    params.push({ name, rest });
    return `{${name}}`;
  });
  return { path: out, params };
}

function operationId(record: RouteRecord): string {
  const words = `${record.method.toLowerCase()} ${record.path}`
    .replace(/\{\$\}/g, "")
    .replace(/[{}.]/g, " ")
    .split(/[^\p{L}\p{Nd}]+/u)
    .filter(Boolean);
  return words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join("");
}

/**
 * The OpenAPI 3.1 document of an api, from the two files borgogen writes:
 * the parsed `.borgo/api-routes.json` and the text of `.borgo/api-types.d.ts`.
 */
export function openapi(file: RouteFile, types: string, options: OpenApiOptions = {}): Schema {
  const decls = declarations(types);
  const used = new Set<string>();
  const queue: string[] = [];
  const ref = (name: string): Schema => {
    if (!decls.has(name)) return { description: `not read as a schema: ${name}` };
    if (!used.has(name)) {
      used.add(name);
      queue.push(name);
    }
    return { $ref: `#/components/schemas/${componentName(name)}` };
  };
  const schemaOf = (ts: string) => TypeParser.schema(ts, ref);

  // the forms with check tags, held to them once every schema is written
  const ruled: { schema: Schema; rules: Rules }[] = [];
  const paths: Record<string, Record<string, Schema>> = {};
  const schemes = new Set<string>();
  const ids = new Map<string, number>();
  for (const record of file.routes) {
    const method = record.method.toLowerCase();
    if (!METHOD_ORDER.includes(method)) continue;
    const { path, params } = openapiPath(record.path);
    const op: Schema = {};
    let id = operationId(record);
    const n = (ids.get(id) ?? 0) + 1;
    ids.set(id, n);
    if (n > 1) id += String(n);
    op.operationId = id;
    const doc = (record.doc ?? "").trim();
    if (doc) {
      const [first, ...rest] = doc.split("\n");
      op.summary = first;
      const more = rest.join("\n").trim();
      if (more) op.description = more;
    }

    const parameters: Schema[] = [];
    for (const p of params) {
      const param: Schema = { name: p.name, in: "path", required: true, schema: { type: "string" } };
      if (p.rest) param.description = "The rest of the path: a value with slashes in it.";
      parameters.push(param);
    }
    for (const name of [...(record.query ?? [])].sort()) {
      parameters.push({ name, in: "query", schema: { type: "string" } });
    }
    if (parameters.length > 0) op.parameters = parameters;

    if (record.request) {
      const schema = schemaOf(record.request);
      if (record.rules) ruled.push({ schema, rules: record.rules });
      // a BindMultipart route reads a JSON body too, every file left empty
      const content: Record<string, Schema> = record.multipart
        ? { "application/json": { schema }, "multipart/form-data": { schema } }
        : { "application/json": { schema } };
      op.requestBody = { required: true, content };
    }

    const responses: Record<string, Schema> = {};
    for (const status of [...(record.status ?? [])].sort((a, b) => a - b)) {
      const response: Schema = { description: REASONS[status] ?? `Status ${status}` };
      const bodied = status >= 200 && status < 300 && status !== 204 && status !== 205;
      if (bodied && record.response && record.response !== "unknown") {
        response.content = { "application/json": { schema: schemaOf(record.response) } };
      }
      responses[String(status)] = response;
    }
    for (const [status, body] of Object.entries(record.errors ?? {})) {
      const response: Schema = { description: REASONS[Number(status)] ?? `Status ${status}` };
      if (body === "undefined") response.content = { "text/plain": { schema: { type: "string" } } };
      else if (body !== "unknown") response.content = { "application/json": { schema: schemaOf(body) } };
      responses[status] = response;
    }
    if (record.session === "required" && !responses["401"]) {
      responses["401"] = { description: "Unauthorized: the route answers nobody without a session." };
    }
    if (record.limit && !responses["429"]) {
      responses["429"] = { description: `Too Many Requests: at most ${record.limit.most} in ${record.limit.per}.` };
    }
    if (Object.keys(responses).length === 0) {
      responses.default = { description: "The code does not say which status this route answers with." };
    }
    op.responses = sorted(responses);

    const security: Schema[] = [];
    const auth = record.auth ?? [];
    if (auth.includes("session")) {
      schemes.add("session");
      if (record.session !== "required") security.push({});
      security.push({ session: [] });
    }
    if (auth.includes("authorization")) {
      schemes.add("authorization");
      security.push({ authorization: [] });
    }
    if (security.length > 0) op.security = security;

    if (record.handler) op["x-borgo-handler"] = record.handler;
    if (record.file) op["x-borgo-source"] = record.line ? `${record.file}:${record.line}` : record.file;
    if (record.crossSite) op["x-borgo-cross-site"] = true;
    if (record.limit) op["x-borgo-limit"] = record.limit;

    (paths[path] ??= {})[method] = op;
  }

  const schemas: Record<string, Schema> = {};
  while (queue.length > 0) {
    const name = queue.shift()!;
    const decl = decls.get(name)!;
    schemas[componentName(name)] = schemaOf(decl.body);
  }
  const resolve = (schema: Schema): Schema => (typeof schema.$ref === "string" ? (schemas[schema.$ref.split("/").pop()!] ?? {}) : schema);
  const done = new Set<Schema>();
  for (const { schema, rules } of ruled) constrain(schema, rules, resolve, done);

  const securitySchemes: Record<string, Schema> = {};
  if (schemes.has("authorization")) {
    securitySchemes.authorization = {
      type: "apiKey",
      in: "header",
      name: "Authorization",
      description: "The route reads the Authorization header itself; its scheme is the handler's.",
    };
  }
  if (schemes.has("session")) {
    securitySchemes.session = {
      type: "apiKey",
      in: "cookie",
      name: "borgo_session",
      description: "borgo's signed session cookie, set by the app's sign-in route. Over https it is named __Host-borgo_session.",
    };
  }

  const doc: Schema = { openapi: "3.1.0" };
  const info: Schema = { title: options.title ?? "api", version: options.version ?? "0.0.0" };
  if (options.description) info.description = options.description;
  doc.info = info;
  if (options.servers?.length) doc.servers = options.servers.map((url) => ({ url }));
  doc.paths = Object.fromEntries(
    Object.entries(sorted(paths)).map(([path, ops]) => [
      path,
      Object.fromEntries(METHOD_ORDER.filter((m) => ops[m]).map((m) => [m, ops[m]])),
    ]),
  );
  const components: Schema = {};
  if (Object.keys(schemas).length > 0) components.schemas = sorted(schemas);
  if (Object.keys(securitySchemes).length > 0) components.securitySchemes = securitySchemes;
  if (Object.keys(components).length > 0) doc.components = components;
  return doc;
}

/**
 * What borgogen could not follow, route by route: the `notes` of
 * `.borgo/api-routes.json`, for `borgo check` to list. Empty when the file is
 * not there, or is one this borgo does not read.
 */
export function bridgeNotes(root = process.cwd()): { pattern: string; note: string }[] {
  try {
    const file = JSON.parse(readFileSync(join(root, ".borgo", "api-routes.json"), "utf8")) as RouteFile;
    if (file.version !== 1 || !Array.isArray(file.routes)) return [];
    return file.routes.flatMap((r) => (r.notes ?? []).map((note) => ({ pattern: r.pattern, note })));
  } catch {
    return [];
  }
}

const USAGE = `usage: borgo openapi [--out <file>] [--title <text>] [--version <text>] [--server <url>]...

  Writes the OpenAPI 3.1 document of the app's api, from .borgo/api-routes.json
  and .borgo/api-types.d.ts as borgogen last wrote them (bun run build, borgo dev
  and go tool borgogen all do). To standard output unless --out names a file.

       borgo openapi diff <old> [<new>] [--json] [--allow-unknown] [--timeout <seconds>]

  Compares two OpenAPI documents for a client of the first: borgo openapi diff --help.`;

/** `borgo openapi`: the exit code. Reads the two files under `root`, writes the document. */
export function openapiCommand(argv: string[], root = process.cwd(), write: (text: string) => void = (text) => process.stdout.write(text)): number {
  // `borgo openapi diff <old> [<new>]`: two documents compared (openapi-diff.ts)
  if (argv[0] === "diff") {
    return diffCommand(argv.slice(1), root, { out: (text) => write(`${text}\n`), err: (text) => console.error(text) });
  }
  const options: OpenApiOptions = {};
  let out = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) {
        console.error(`borgo openapi: ${arg} needs a value\n\n${USAGE}`);
        return null;
      }
      return v;
    };
    let v: string | null;
    switch (arg) {
      case "--debug":
      case "--tailwind":
        // every command's: read off the whole argv by cli.ts
        break;
      case "--help":
      case "-h":
        console.log(USAGE);
        return 0;
      case "--out":
      case "-o":
        if ((v = value()) === null) return 2;
        out = v;
        break;
      case "--title":
        if ((v = value()) === null) return 2;
        options.title = v;
        break;
      case "--version":
        if ((v = value()) === null) return 2;
        options.version = v;
        break;
      case "--server":
        if ((v = value()) === null) return 2;
        (options.servers ??= []).push(v);
        break;
      default:
        console.error(`borgo openapi: unknown argument ${arg}\n\n${USAGE}`);
        return 2;
    }
  }
  const routesPath = join(root, ".borgo", "api-routes.json");
  const typesPath = join(root, ".borgo", "api-types.d.ts");
  if (!existsSync(routesPath) || !existsSync(typesPath)) {
    console.error(
      "borgo openapi: .borgo/api-routes.json or .borgo/api-types.d.ts is not there; borgogen writes them - run `go tool borgogen`, or `bun run build`",
    );
    return 1;
  }
  let file: RouteFile;
  try {
    file = JSON.parse(readFileSync(routesPath, "utf8")) as RouteFile;
  } catch (error) {
    console.error(`borgo openapi: .borgo/api-routes.json does not parse: ${(error as Error).message}; run \`go tool borgogen\``);
    return 1;
  }
  if (file.version !== 1 || !Array.isArray(file.routes)) {
    console.error(
      `borgo openapi: .borgo/api-routes.json is version ${String(file.version)}, and this borgo reads version 1; borgo-framework and the Go module are upgraded together`,
    );
    return 1;
  }
  if (options.title === undefined || options.version === undefined) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: string; version?: string };
      options.title ??= pkg.name;
      options.version ??= pkg.version;
    } catch {}
  }
  const text = `${JSON.stringify(openapi(file, readFileSync(typesPath, "utf8"), options), null, 2)}\n`;
  if (out) writeFileSync(join(root, out), text);
  else write(text);
  return 0;
}

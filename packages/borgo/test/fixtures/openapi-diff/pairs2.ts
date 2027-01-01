// The table of the second review: 130 pairs of documents, each with the
// verdicts a client of the first can live with - [id, change, side, expected
// (a | between the ones that are right), before, after]. The worst class the
// comparison gives must be one of them. N: what the first fixes touched;
// C: candidates from reading the code; D and R: ten widenings and their
// reverses, on the request and on the response.
type D = Record<string, unknown>;
const base = (op: D, extra: D = {}, path = "/t", item: D = {}): D => ({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { [path]: { ...item, post: op } }, ...extra });
const req = (schema: unknown, extra: D = {}) => base({ requestBody: { required: true, content: { "application/json": { schema } } }, responses: { "200": { description: "ok" } } }, extra);
const res = (schema: unknown, extra: D = {}) => base({ responses: { "200": { description: "ok", content: { "application/json": { schema } } } } }, extra);
const par = (params: unknown[], path = "/t", item: D = {}, extra: D = {}) => base({ parameters: params, responses: { "200": { description: "ok" } } }, extra, path, item);
const hdr = (h: D) => base({ responses: { "200": { description: "ok", headers: { "X-H": h } } } });
const sec = (top: unknown, op: unknown, schemes: D = { k: { type: "apiKey", in: "header", name: "X-K" }, a: { type: "http", scheme: "bearer" }, b: { type: "http", scheme: "basic" }, o: { type: "oauth2", flows: {} } }) => base({ ...(op !== undefined ? { security: op } : {}), responses: { "200": { description: "ok" } } }, { ...(top !== undefined ? { security: top } : {}), components: { securitySchemes: schemes } });
const o = (props: D, required: string[] = [], more: D = {}) => ({ type: "object", properties: props, ...(required.length ? { required } : {}), ...more });
const S = { type: "string" }, I = { type: "integer" }, N = { type: "number" }, Bo = { type: "boolean" };
const C = (schemas: D) => ({ components: { schemas } });
const X = C({ X: { type: "string" } }), RX = { $ref: "#/components/schemas/X" };
export const rows: [string, string, string, string, unknown, unknown][] = [];
const t = (id: string, change: string, side: string, expected: string, a: unknown, b: unknown) => rows.push([id, change, side, expected, a, b]);
const both = (f: (s: unknown, e?: D) => D, a: unknown, b: unknown) => [f(a), f(b)] as const;

// --- step 2
t("N1", "prop type [string,null] -> [string]", "req", "breaking", req(o({ a: { type: ["string", "null"] } })), req(o({ a: { type: ["string"] } })));
t("N2", "prop type [string] -> [string,null]", "res", "breaking", res(o({ a: { type: ["string"] } })), res(o({ a: { type: ["string", "null"] } })));
t("N3", "prop type string -> [string,null]", "req", "non-breaking", req(o({ a: S })), req(o({ a: { type: ["string", "null"] } })));
t("N4", "prop type [string,null] -> string", "res", "non-breaking", res(o({ a: { type: ["string", "null"] } })), res(o({ a: S })));
t("N5", "array items [string,integer] -> [string]", "req", "breaking", req({ type: "array", items: { type: ["string", "integer"] } }), req({ type: "array", items: { type: ["string"] } }));
t("N6", "array items string -> [string,integer]", "res", "breaking", res({ type: "array", items: S }), res({ type: "array", items: { type: ["string", "integer"] } }));
t("N7", "allOf[{type:[string,null]}] -> allOf[{type:string}]", "req", "breaking|unknown", req({ allOf: [{ type: ["string", "null"] }] }), req({ allOf: [S] }));
t("N8", "allOf[obj a:string] -> allOf[obj a:[string,null]]", "res", "breaking|unknown", res({ allOf: [o({ a: S })] }), res({ allOf: [o({ a: { type: ["string", "null"] } })] }));
t("N9", "[string,null]+maxLength -> string+maxLength", "req", "breaking", req({ type: ["string", "null"], maxLength: 5 }), req({ type: "string", maxLength: 5 }));
t("N10", "[integer,null] -> [number,null]", "res", "breaking", res({ type: ["integer", "null"] }), res({ type: ["number", "null"] }));
t("N11", "[number,null] -> [integer,null]", "req", "breaking", req({ type: ["number", "null"] }), req({ type: ["integer", "null"] }));
t("N12", "type [string,integer] -> anyOf[S,I,boolean]", "res", "breaking|unknown", res({ type: ["string", "integer"] }), res({ anyOf: [S, I, Bo] }));
t("N13", "S -> {anyOf:[S,I], maxLength:2} (union one side, sibling)", "req", "breaking|unknown", req(S), req({ anyOf: [S, I], maxLength: 2 }));
t("N14", "obj -> {anyOf:[obj], required:[a]} (one side, sibling)", "req", "breaking|unknown", req(o({ a: S })), req({ anyOf: [o({ a: S })], required: ["a"] }));
t("N15", "{anyOf:[S], maxLength:5} -> S (one side, sibling dropped)", "res", "breaking|unknown", res({ anyOf: [S], maxLength: 5 }), res(S));
t("N16", "anyOf same, sibling property a string->integer", "req", "breaking", req({ type: "object", anyOf: [{ required: ["a"] }, { required: ["b"] }], properties: { a: S, b: S } }), req({ type: "object", anyOf: [{ required: ["a"] }, { required: ["b"] }], properties: { a: I, b: S } }));
t("N17", "anyOf same, sibling maxLength 5 -> 50", "res", "breaking|unknown", res({ anyOf: [S, I], maxLength: 5 }), res({ anyOf: [S, I], maxLength: 50 }));
t("N18", "anyOf alt integer minimum 0 -> 5", "req", "breaking", req({ anyOf: [S, { type: "integer", minimum: 0 }] }), req({ anyOf: [S, { type: "integer", minimum: 5 }] }));
t("N19", "anyOf[S] -> anyOf[S,null]", "res", "breaking", res({ anyOf: [S] }), res({ anyOf: [S, { type: "null" }] }));
t("N20", "anyOf[S,I,B] -> anyOf[S]", "req", "breaking", req({ anyOf: [S, I, Bo] }), req({ anyOf: [S] }));
t("N21", "response header explode false -> true", "res", "breaking|unknown", hdr({ schema: { type: "array", items: S } }), hdr({ explode: true, schema: { type: "array", items: S } }));
t("N22", "response header schema -> content", "res", "breaking|unknown", hdr({ schema: S }), hdr({ content: { "application/json": { schema: S } } }));
t("N23", "query param allowReserved false -> true", "req", "unknown|breaking", par([{ name: "q", in: "query", schema: S }]), par([{ name: "q", in: "query", allowReserved: true, schema: S }]));
t("N24", "cookie param explode default -> explicit true (same)", "req", "none", par([{ name: "c", in: "cookie", schema: S }]), par([{ name: "c", in: "cookie", explode: true, style: "form", schema: S }]));
t("N25", "path param style simple -> label", "req", "breaking|unknown", par([{ name: "id", in: "path", required: true, schema: S }], "/t/{id}"), par([{ name: "id", in: "path", required: true, style: "label", schema: S }], "/t/{id}"));
t("N26", "query param style deepObject added", "req", "breaking|unknown", par([{ name: "f", in: "query", schema: o({ a: S }) }]), par([{ name: "f", in: "query", style: "deepObject", schema: o({ a: S }) }]));
t("N27", "header param name case X-Id -> x-id (same)", "req", "none", par([{ name: "X-Id", in: "header", schema: S }]), par([{ name: "x-id", in: "header", schema: S }]));
t("N28", "security none -> top-level some", "op", "breaking", sec(undefined, undefined), sec([{ k: [] }], undefined));
t("N29", "security op some -> none", "op", "info|non-breaking|none", sec(undefined, [{ k: [] }]), sec(undefined, undefined));
t("N30", "scope added", "op", "breaking", sec(undefined, [{ o: ["read"] }]), sec(undefined, [{ o: ["read", "write"] }]));
t("N31", "scope removed", "op", "info|non-breaking|none", sec(undefined, [{ o: ["read", "write"] }]), sec(undefined, [{ o: ["read"] }]));
t("N32", "alternative added", "op", "info|non-breaking|none", sec(undefined, [{ k: [] }]), sec(undefined, [{ k: [] }, { a: [] }]));
t("N33", "alternative removed", "op", "breaking", sec(undefined, [{ k: [] }, { a: [] }]), sec(undefined, [{ k: [] }]));
t("N34", "op security [] -> [{}] (same)", "op", "none", sec([{ k: [] }], []), sec([{ k: [] }], [{}]));
t("N35", "top [{k}], op [] -> op security dropped (inherits)", "op", "breaking", sec([{ k: [] }], []), sec([{ k: [] }], undefined));
t("N36", "[{a},{b}] (or) -> [{a,b}] (and)", "op", "breaking", sec(undefined, [{ a: [] }, { b: [] }]), sec(undefined, [{ a: [], b: [] }]));
t("N37", "[{}, {k}] (optional) -> [{k}]", "op", "breaking", sec(undefined, [{}, { k: [] }]), sec(undefined, [{ k: [] }]));
t("N37b", "top-level [{k}] -> top-level [{k},{a}] , op none", "op", "info|non-breaking|none", sec([{ k: [] }], undefined), sec([{ k: [] }, { a: [] }], undefined));
t("N37c", "top-level security -> removed, op gains same", "op", "none", sec([{ k: [] }], undefined), sec(undefined, [{ k: [] }]));
t("N37d", "scopes malformed: {o:[read]} -> {o:'read write admin'}", "op", "unknown|breaking", sec(undefined, [{ o: ["read"] }]), sec(undefined, [{ o: "read write admin" }]));
t("N38", "required response field gains readOnly", "res", "none|non-breaking", res(o({ id: S }, ["id"])), res(o({ id: { type: "string", readOnly: true } }, ["id"])));
t("N39", "required request field gains writeOnly", "req", "none|non-breaking", req(o({ p: S }, ["p"])), req(o({ p: { type: "string", writeOnly: true } }, ["p"])));
t("N40", "required request field gains readOnly", "req", "none|non-breaking", req(o({ id: S }, ["id"])), req(o({ id: { type: "string", readOnly: true } }, ["id"])));
t("N41", "required response field loses writeOnly", "res", "none|non-breaking", res(o({ p: { type: "string", writeOnly: true } }, ["p"])), res(o({ p: S }, ["p"])));
t("N42", "required req field loses readOnly (readOnly beside allOf)", "req", "breaking", req(o({ id: { readOnly: true, allOf: [RX] } }, ["id"]), X), req(o({ id: { allOf: [RX] } }, ["id"]), X));
t("N42b", "required req field loses readOnly (readOnly INSIDE allOf)", "req", "breaking|unknown", req(o({ id: { allOf: [RX, { readOnly: true }] } }, ["id"]), X), req(o({ id: { allOf: [RX] } }, ["id"]), X));
t("N42c", "required res field gains writeOnly via $ref target", "res", "breaking", res(o({ p: { $ref: "#/components/schemas/P" } }, ["p"]), C({ P: S })), res(o({ p: { $ref: "#/components/schemas/P" } }, ["p"]), C({ P: { type: "string", writeOnly: true } })));
t("N43", "{$ref X, maxLength 5} -> {$ref X}", "res", "breaking|unknown", res(o({ a: { ...RX, maxLength: 5 } }), X), res(o({ a: RX }), X));
t("N44", "{$ref X, description a} -> description b", "req", "none", req(o({ a: { ...RX, description: "a" } }), X), req(o({ a: { ...RX, description: "b" } }), X));
t("N45", "{$ref X} -> {$ref X, enum:[a]}", "req", "breaking|unknown", req(o({ a: RX }), X), req(o({ a: { ...RX, enum: ["a"] } }), X));
t("N46", "nullable:true w/o type dropped (enum)", "req", "breaking|unknown", req({ nullable: true, enum: ["a", null] }), req({ enum: ["a", null] }));
t("N47", "{} -> {nullable:true}", "res", "breaking|unknown", res(o({ a: {} })), res(o({ a: { nullable: true } })));
t("N48", "items [S,I] -> items [S]", "req", "breaking|unknown", req({ type: "array", items: [S, I] }), req({ type: "array", items: [S] }));
t("N49", "items S -> items [S]", "res", "breaking|unknown", res({ type: "array", items: S }), res({ type: "array", items: [S] }));
t("N50", "unknown keyword minContains added", "req", "breaking|unknown", req({ type: "array", items: S }), req({ type: "array", items: S, minContains: 2 }));
t("N51", "contentMediaType added nested", "res", "unknown|breaking", res(o({ a: o({ b: S }) })), res(o({ a: o({ b: { type: "string", contentMediaType: "image/png" } }) })));
t("N52", "x-foo changed", "req", "none", req({ type: "string", "x-foo": 1 }), req({ type: "string", "x-foo": 2 }));
t("N53", "exclusiveMinimum:true (3.0 form) added", "req", "breaking|unknown", req({ type: "integer", minimum: 0 }), req({ type: "integer", minimum: 0, exclusiveMinimum: true }));

// --- candidates from reading
t("C1", "req prop removed; additionalProperties:{integer} both (old a:string no longer fits)", "req", "breaking|unknown", req(o({ a: S }, [], { additionalProperties: I })), req(o({}, [], { additionalProperties: I })));
t("C2", "res prop added; additionalProperties:false both", "res", "breaking|unknown", res(o({ a: S }, [], { additionalProperties: false })), res(o({ a: S, b: S }, [], { additionalProperties: false })));
const cyc = (y: string) => C({ A: o({ x: { $ref: "#/components/schemas/B" } }, [], { additionalProperties: false }), B: o({ y: { $ref: "#/components/schemas/" + y } }, [], { additionalProperties: false }) });
t("C3", "allOf[$ref A] same; A.x->B, B.y->A becomes B.y->B (canon $cycle marker)", "req", "breaking|unknown", req({ allOf: [{ $ref: "#/components/schemas/A" }] }, cyc("A")), req({ allOf: [{ $ref: "#/components/schemas/A" }] }, cyc("B")));
t("C3b", "same without allOf (direct)", "req", "breaking|unknown", req({ $ref: "#/components/schemas/A" }, cyc("A")), req({ $ref: "#/components/schemas/A" }, cyc("B")));
t("C3c", "same on response, inside oneOf", "res", "breaking|unknown", res({ oneOf: [{ $ref: "#/components/schemas/A" }] }, cyc("A")), res({ oneOf: [{ $ref: "#/components/schemas/A" }] }, cyc("B")));
t("C4", "allOf[{const:{title:a}}] -> const {title:b}", "req", "breaking|unknown", req({ allOf: [{ const: { title: "a" } }] }), req({ allOf: [{ const: { title: "b" } }] }));
t("C4b", "const {title:a} -> {title:b} direct", "req", "breaking", req({ const: { title: "a" } }), req({ const: { title: "b" } }));
t("C4c", "anyOf alt const {description:a}->{description:b}", "res", "breaking|unknown", res({ anyOf: [S, { const: { description: "a" } }] }), res({ anyOf: [S, { const: { description: "b" } }] }));
t("C5", "discriminator mapping key 'example' retargeted", "res", "unknown|breaking", res({ oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }], discriminator: { propertyName: "k", mapping: { example: "#/components/schemas/A" } } }, C({ A: o({ k: S }), B: o({ k: S, z: S }) })), res({ oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }], discriminator: { propertyName: "k", mapping: { example: "#/components/schemas/B" } } }, C({ A: o({ k: S }), B: o({ k: S, z: S }) })));
const pi = (extra: D) => ({ openapi: "3.1.0", paths: { "/t": { $ref: "#/components/pathItems/P", ...extra } }, components: { pathItems: { P: { get: { responses: { "200": { description: "ok" } } } } } } });
t("C7", "path item $ref + sibling delete op removed", "op", "breaking|unknown", pi({ delete: { responses: { "204": { description: "" } } } }), pi({}));
t("C8", "request schema {type:string} -> 'garbage' (not a schema)", "req", "unknown|breaking", req(S), req("garbage"));
t("C8b", "request properties map -> a list", "req", "unknown|breaking", req(o({ a: S })), req({ type: "object", properties: ["a"], additionalProperties: false }));
const wh = (t: string) => ({ openapi: "3.1.0", paths: {}, webhooks: { summary: { post: { requestBody: { content: { "application/json": { schema: { type: t } } } }, responses: { "200": { description: "" } } } } } });
t("C9", "webhook named 'summary' changed", "op", "unknown", wh("string"), wh("integer"));
t("C9b", "callback named 'x-done' changed", "op", "unknown", base({ responses: { "200": { description: "" } }, callbacks: { "x-done": { "{$request.body#/url}": { post: { responses: { "200": { description: "a" } } } } } } }), base({ responses: { "200": { description: "" } }, callbacks: { "x-done": { "{$request.body#/url}": { delete: { responses: { "200": { description: "a" } } } } } } }));
t("C10", "3.1 doc: [string,null] -> {type:string,nullable:true} (nullable is no keyword in 3.1)", "req", "breaking|unknown", req(o({ a: { type: ["string", "null"] } })), req(o({ a: { type: "string", nullable: true } })));
t("C11", "{} -> {properties:{a:S}} (still any type)", "req", "non-breaking|none", req({}), req({ properties: { a: S } }));
t("C12", "{type:object,properties} -> {properties} (type dropped: any non-object now allowed)", "res", "breaking|unknown", res({ type: "object", properties: { a: S } }), res({ properties: { a: S } }));
t("C12b", "{properties} -> {type:object,properties} (non-objects no longer taken)", "req", "breaking|unknown", req({ properties: { a: S } }), req({ type: "object", properties: { a: S } }));
t("C12c", "{items:S} -> {type:array,items:S}", "req", "breaking|unknown", req({ items: S }), req({ type: "array", items: S }));
t("C13", "servers /v1 -> /v2", "op", "breaking|unknown", { ...res(S), servers: [{ url: "https://a/v1" }] }, { ...res(S), servers: [{ url: "https://a/v2" }] });
t("C14", "response 'default' added with content where only 200", "res", "unknown|non-breaking", res(S), (() => { const d: any = res(S); d.paths["/t"].post.responses.default = { description: "", content: { "application/json": { schema: I } } }; return d; })());
t("C15", "requestBody object -> requestBody: 5 (malformed)", "req", "unknown|breaking", req(S), base({ requestBody: 5, responses: { "200": { description: "ok" } } }));
t("C16", "req prop a added optional but typed, old additionalProperties:{string}, new a:integer", "req", "breaking|unknown", req(o({}, [], { additionalProperties: S })), req(o({ a: I }, [], { additionalProperties: S })));
t("C17", "res prop removed but additionalProperties true (may still come as anything)", "res", "breaking", res(o({ a: S }, ["a"])), res(o({}, [])));
t("C18", "enum [1] -> type string enum ['1']", "res", "breaking", res({ enum: [1] }), res({ enum: ["1"] }));
t("C19", "prop named __proto__ removed", "res", "breaking", JSON.parse(JSON.stringify(res(o({ a: S }))).replace('"a"', '"__proto__"')), res(o({})));
t("C20", "prop named constructor type changed", "res", "breaking", res(o({ constructor: S })), res(o({ constructor: I })));
t("C21", "schema named __proto__ via $ref changed", "res", "breaking", JSON.parse('{"openapi":"3.1.0","paths":{"/t":{"get":{"responses":{"200":{"description":"","content":{"application/json":{"schema":{"$ref":"#/components/schemas/__proto__"}}}}}}}},"components":{"schemas":{"__proto__":{"type":"string"}}}}'), JSON.parse('{"openapi":"3.1.0","paths":{"/t":{"get":{"responses":{"200":{"description":"","content":{"application/json":{"schema":{"$ref":"#/components/schemas/__proto__"}}}}}}}},"components":{"schemas":{"__proto__":{"type":"integer"}}}}'));
t("C22", "path /a/{id} + /a/{id}/x swapped var name & op removed", "op", "breaking", { openapi: "3.1.0", paths: { "/a/{id}": { get: { responses: { "200": { description: "" } } }, delete: { responses: { "200": { description: "" } } } } } }, { openapi: "3.1.0", paths: { "/a/{name}": { get: { responses: { "200": { description: "" } } } } } });
t("C23", "old 200 json -> new 200 json + 2XX added", "res", "unknown|breaking", res(S), (() => { const d: any = res(S); d.paths["/t"].post.responses["2XX"] = { description: "" }; return d; })());
t("C24", "response content json -> none (204-like)", "res", "breaking", res(S), base({ responses: { "200": { description: "ok" } } }));
t("C25", "param required query q -> requestBody (param removed)", "req", "non-breaking|unknown|breaking", par([{ name: "q", in: "query", required: true, schema: S }]), par([]));

// --- step 3 direction: widenings W, narrowings = reversed
const W: [string, unknown, unknown][] = [
  ["enum gains a value", { type: "string", enum: ["a"] }, { type: "string", enum: ["a", "b"] }],
  ["maxLength grows", { type: "string", maxLength: 5 }, { type: "string", maxLength: 9 }],
  ["integer -> number", I, N],
  ["required field becomes optional", o({ a: S }, ["a"]), o({ a: S })],
  ["type list gains null", { type: ["string"] }, { type: ["string", "null"] }],
  ["additionalProperties false -> true", o({ a: S }, [], { additionalProperties: false }), o({ a: S }, [], { additionalProperties: true })],
  ["anyOf gains an alternative", { anyOf: [S, I] }, { anyOf: [S, I, Bo] }],
  ["minimum lowered", { type: "integer", minimum: 5 }, { type: "integer", minimum: 1 }],
  ["minItems lowered", { type: "array", items: S, minItems: 3 }, { type: "array", items: S, minItems: 1 }],
  ["property added optional", o({ a: S }), o({ a: S, b: S })],
];
W.forEach(([name, a, b], i) => {
  t(`D${i + 1}q`, `WIDEN ${name}`, "req", "non-breaking|none", req(o({ f: a })), req(o({ f: b })));
  t(`D${i + 1}s`, `WIDEN ${name}`, "res", "breaking|unknown", res(o({ f: a })), res(o({ f: b })));
  t(`R${i + 1}q`, `NARROW (reverse) ${name}`, "req", "breaking|unknown", req(o({ f: b })), req(o({ f: a })));
  t(`R${i + 1}s`, `NARROW (reverse) ${name}`, "res", "non-breaking|none", res(o({ f: b })), res(o({ f: a })));
});


// What the comparison answers on purpose, where the review asked for more or
// for less - each is a rule the docs state:
const STATED: Record<string, string> = {
  // a structure that is not OpenAPI's is not compared at all: the comparison says it could not
  C8: "incomplete",
  C8b: "incomplete",
  C15: "incomplete",
  // where the api is called is said, and not judged
  C13: "info",
  // a field more in an answer is not a break, unless the old object was closed (C2)
  D10s: "non-breaking",
  // a field no longer read is not a break, unless the new object is closed
  R10q: "non-breaking",
  // a field gone from an answer is a break, optional or not
  R10s: "breaking",
};
for (const row of rows) if (STATED[row[0]] !== undefined) row[3] = STATED[row[0]]!;

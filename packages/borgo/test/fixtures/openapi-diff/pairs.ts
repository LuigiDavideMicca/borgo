// Pairs of documents, each with the verdicts a client of the first can live with:
// [change, side, expected (a | between the ones that are right), before, after].
// The worst class the comparison gives must be one of them.
type D = Record<string, unknown>;
const base = (op: D, extra: D = {}, path = "/t", item: D = {}): D => ({ openapi: "3.0.3", info: { title: "t", version: "1" }, paths: { [path]: { ...item, post: op } }, ...extra });
const req = (schema: unknown, extra: D = {}) => base({ requestBody: { required: true, content: { "application/json": { schema } } }, responses: { "200": { description: "ok" } } }, extra);
const res = (schema: unknown, extra: D = {}) => base({ responses: { "200": { description: "ok", content: { "application/json": { schema } } } } }, extra);
const par = (params: unknown[], path = "/t", item: D = {}, extra: D = {}) => base({ parameters: params, responses: { "200": { description: "ok" } } }, extra, path, item);
const rsp = (responses: D, opx: D = {}, extra: D = {}) => base({ responses, ...opx }, extra);
const o = (props: D, required: string[] = [], more: D = {}) => ({ type: "object", properties: props, ...(required.length ? { required } : {}), ...more });
const S = { type: "string" }, I = { type: "integer" }, N = { type: "number" };
const J = (s: unknown) => ({ description: "ok", content: { "application/json": { schema: s } } });
export const rows: [string, string, string, unknown, unknown][] = [];
const t = (change: string, side: string, expected: string, a: unknown, b: unknown) => rows.push([change, side, expected, a, b]);

// required / optional
t("field added required", "req", "breaking", req(o({ a: S })), req(o({ a: S, b: S }, ["b"])));
t("field added required", "res", "non-breaking", res(o({ a: S })), res(o({ a: S, b: S }, ["b"])));
t("field becomes required", "req", "breaking", req(o({ a: S })), req(o({ a: S }, ["a"])));
t("field becomes optional", "res", "breaking", res(o({ a: S }, ["a"])), res(o({ a: S })));
t("field removed", "res", "breaking", res(o({ a: S, b: S })), res(o({ a: S })));
t("field removed, new closed", "req", "breaking", req(o({ a: S, b: S })), req(o({ a: S }, [], { additionalProperties: false })));
// nullable
t("nullable:true removed (3.0)", "req", "breaking", req(o({ a: { type: "string", nullable: true } })), req(o({ a: S })));
t("nullable:true added (3.0)", "res", "breaking", res(o({ a: S })), res(o({ a: { type: "string", nullable: true } })));
t("3.0 nullable -> 3.1 type array (same)", "req", "none", req(o({ a: { type: "string", nullable: true } })), req(o({ a: { type: ["string", "null"] } })));
t("3.1 [string,null] -> string", "req", "breaking", req(o({ a: { type: ["string", "null"] } })), req(o({ a: S })));
t("nullable added on $ref via allOf wrapper (3.0 idiom)", "res", "breaking|unknown", res(o({ a: { $ref: "#/components/schemas/X" } }), { components: { schemas: { X: o({ z: S }) } } }), res(o({ a: { nullable: true, allOf: [{ $ref: "#/components/schemas/X" }] } }), { components: { schemas: { X: o({ z: S }) } } }));
t("nullable:true added with no type (enum only)", "res", "breaking|unknown", res(o({ a: { enum: ["x", null] } })), res(o({ a: { enum: ["x", null], nullable: true } })));
t("anyOf[string,null] -> type [string,null] (same)", "req", "none|unknown", req({ anyOf: [S, { type: "null" }] }), req({ type: ["string", "null"] }));
// default
t("default removed from optional request field", "req", "unknown|info", req(o({ n: { type: "integer", default: 10 } })), req(o({ n: I })));
t("default changed on query parameter", "req", "unknown|info", par([{ name: "limit", in: "query", schema: { type: "integer", default: 10 } }]), par([{ name: "limit", in: "query", schema: { type: "integer", default: 1000 } }]));
// readOnly / writeOnly
t("required readOnly field added to request schema", "req", "non-breaking|none", req(o({ a: S })), req(o({ a: S, id: { type: "string", readOnly: true } }, ["id"])));
t("required field loses readOnly (now must be sent)", "req", "breaking", req(o({ id: { type: "string", readOnly: true } }, ["id"])), req(o({ id: S }, ["id"])));
t("required response field becomes writeOnly (no longer sent)", "res", "breaking", res(o({ p: S }, ["p"])), res(o({ p: { type: "string", writeOnly: true } }, ["p"])));
// additionalProperties
t("additionalProperties true -> schema string", "req", "breaking", req(o({}, [], { additionalProperties: true })), req(o({}, [], { additionalProperties: S })));
t("additionalProperties absent -> false", "req", "breaking", req(o({ a: S })), req(o({ a: S }, [], { additionalProperties: false })));
t("additionalProperties false -> true", "res", "breaking|unknown", res(o({ a: S }, [], { additionalProperties: false })), res(o({ a: S }, [], { additionalProperties: true })));
t("additionalProperties schema string -> integer", "res", "breaking", res(o({}, [], { additionalProperties: S })), res(o({}, [], { additionalProperties: I })));
t("additionalProperties schema -> absent (any)", "res", "breaking", res(o({}, [], { additionalProperties: S })), res(o({}, [])));
// composition
t("allOf that only adds a required field", "req", "breaking|unknown", req({ allOf: [o({ a: S })] }), req({ allOf: [o({ a: S }), { required: ["b"] }] }));
t("allOf wrapper added around same $ref", "req", "none|unknown", req({ $ref: "#/components/schemas/X" }, { components: { schemas: { X: o({ z: S }) } } }), req({ allOf: [{ $ref: "#/components/schemas/X" }] }, { components: { schemas: { X: o({ z: S }) } } }));
t("oneOf reorder", "res", "none|unknown", res({ oneOf: [S, I] }), res({ oneOf: [I, S] }));
t("anyOf reorder", "res", "none", res({ anyOf: [S, I] }), res({ anyOf: [I, S] }));
t("anyOf alternative added", "res", "breaking", res({ anyOf: [S, I] }), res({ anyOf: [S, I, { type: "boolean" }] }));
t("anyOf with sibling maxLength tightened", "req", "breaking", req({ anyOf: [S, I], maxLength: 10 }), req({ anyOf: [S, I], maxLength: 2 }));
t("anyOf with sibling required added", "req", "breaking", req({ type: "object", properties: { a: S, b: S }, anyOf: [{ required: ["a"] }, { required: ["b"] }] }), req({ type: "object", properties: { a: S, b: S }, required: ["a", "b"], anyOf: [{ required: ["a"] }, { required: ["b"] }] }));
t("anyOf with sibling property removed in response", "res", "breaking", res({ type: "object", properties: { a: S, b: S }, anyOf: [{ required: ["a"] }] }), res({ type: "object", properties: { a: S }, anyOf: [{ required: ["a"] }] }));
t("discriminator mapping changed", "res", "unknown", res({ oneOf: [S], discriminator: { propertyName: "k" } }), res({ oneOf: [S], discriminator: { propertyName: "kind" } }));
// enum / const
t("enum [a] -> const a (same)", "req", "none", req({ type: "string", enum: ["a"] }), req({ type: "string", const: "a" }));
t("enum [a,b] -> const a", "req", "breaking", req({ type: "string", enum: ["a", "b"] }), req({ type: "string", const: "a" }));
t("enum gains value", "res", "breaking", res({ type: "string", enum: ["a"] }), res({ type: "string", enum: ["a", "b"] }));
t("enum appears", "req", "breaking", req(S), req({ type: "string", enum: ["a"] }));
t("enum reorder", "res", "none", res({ enum: ["a", "b"] }), res({ enum: ["b", "a"] }));
// integer / number / format
t("integer -> number", "req", "non-breaking", req(I), req(N));
t("integer -> number", "res", "breaking", res(I), res(N));
t("number -> integer", "req", "breaking", req(N), req(I));
t("format int32 -> int64", "res", "breaking|unknown", res({ type: "integer", format: "int32" }), res({ type: "integer", format: "int64" }));
t("format date-time added", "req", "breaking|unknown", req(S), req({ type: "string", format: "date-time" }));
t("string -> object", "req", "breaking", req(S), req(o({ a: S })));
// bounds
t("maxLength 10 -> 5", "req", "breaking", req({ type: "string", maxLength: 10 }), req({ type: "string", maxLength: 5 }));
t("maxLength 10 -> 50", "res", "breaking|unknown", res({ type: "string", maxLength: 10 }), res({ type: "string", maxLength: 50 }));
t("minLength added", "req", "breaking", req(S), req({ type: "string", minLength: 1 }));
t("minItems 0 -> 1", "req", "breaking", req({ type: "array", items: S, minItems: 0 }), req({ type: "array", items: S, minItems: 1 }));
t("minItems 1 -> 0 (may be empty now)", "res", "breaking|unknown", res({ type: "array", items: S, minItems: 1 }), res({ type: "array", items: S, minItems: 0 }));
t("uniqueItems added", "req", "breaking|unknown", req({ type: "array", items: S }), req({ type: "array", items: S, uniqueItems: true }));
t("exclusiveMinimum bool (3.0) false -> true", "req", "breaking|unknown", req({ type: "integer", minimum: 0, exclusiveMinimum: false }), req({ type: "integer", minimum: 0, exclusiveMinimum: true }));
t("minimum 0 -> exclusiveMinimum 0 (3.1)", "req", "breaking", req({ type: "integer", minimum: 0 }), req({ type: "integer", exclusiveMinimum: 0 }));
t("multipleOf added", "req", "breaking|unknown", req(I), req({ type: "integer", multipleOf: 5 }));
t("prefixItems tuple changed", "res", "breaking|unknown", res({ type: "array", prefixItems: [S, I] }), res({ type: "array", prefixItems: [S, S] }));
t("items schema changed string->integer", "res", "breaking", res({ type: "array", items: S }), res({ type: "array", items: I }));
t("items 3.0 array-form tuple changed", "res", "breaking|unknown", res({ type: "array", items: [S, I] }), res({ type: "array", items: [S, S] }));
t("contentEncoding base64 added", "req", "breaking|unknown", req(S), req({ type: "string", contentEncoding: "base64" }));
// parameters
const q = (x: D = {}) => ({ name: "ids", in: "query", schema: { type: "array", items: S }, ...x });
t("parameter style form -> spaceDelimited", "req", "breaking|unknown", par([q({ style: "form" })]), par([q({ style: "spaceDelimited" })]));
t("parameter explode true -> false", "req", "breaking|unknown", par([q({ explode: true })]), par([q({ explode: false })]));
t("required parameter in: query -> header", "req", "breaking", par([{ name: "k", in: "query", required: true, schema: S }]), par([{ name: "k", in: "header", required: true, schema: S }]));
t("optional parameter in: query -> header", "req", "breaking|unknown", par([{ name: "k", in: "query", schema: S }]), par([{ name: "k", in: "header", schema: S }]));
t("parameter moved path-level -> operation-level", "req", "none", par([], "/t", { parameters: [{ name: "k", in: "query", schema: S }] }), par([{ name: "k", in: "query", schema: S }]));
t("parameter schema -> content application/json", "req", "breaking|unknown", par([{ name: "f", in: "query", schema: o({ a: S }) }]), par([{ name: "f", in: "query", content: { "application/json": { schema: o({ a: S }) } } }]));
t("new required header", "req", "breaking", par([]), par([{ name: "X-Tenant", in: "header", required: true, schema: S }]));
t("header parameter case X-Id -> x-id", "req", "none", par([{ name: "X-Id", in: "header", schema: S }]), par([{ name: "x-id", in: "header", schema: S }]));
t("query parameter renamed (optional)", "req", "non-breaking|unknown", par([{ name: "q", in: "query", schema: S }]), par([{ name: "query", in: "query", schema: S }]));
t("required query parameter removed, same name added required w/ other type", "req", "breaking", par([{ name: "q", in: "query", required: true, schema: S }]), par([{ name: "q", in: "query", required: true, schema: I }]));
t("allowReserved / allowEmptyValue removed", "req", "breaking|unknown", par([{ name: "q", in: "query", allowEmptyValue: true, schema: S }]), par([{ name: "q", in: "query", schema: S }]));
t("path /a/{id} -> /a/{name}", "req", "none", par([{ name: "id", in: "path", required: true, schema: S }], "/a/{id}"), par([{ name: "name", in: "path", required: true, schema: S }], "/a/{name}"));
t("path param type string -> integer", "req", "breaking", par([{ name: "id", in: "path", required: true, schema: S }], "/a/{id}"), par([{ name: "id", in: "path", required: true, schema: I }], "/a/{id}"));
t("trailing slash /a -> /a/", "req", "breaking", par([], "/a"), par([], "/a/"));
t("path case /Tasks -> /tasks", "req", "breaking", par([], "/Tasks"), par([], "/tasks"));
// operation-level
t("operationId changed", "op", "info|unknown|non-breaking", rsp({ "200": { description: "ok" } }, { operationId: "listTasks" }), rsp({ "200": { description: "ok" } }, { operationId: "getTasks" }));
t("security requirement added (was none)", "op", "breaking|unknown", rsp({ "200": { description: "ok" } }), rsp({ "200": { description: "ok" } }, { security: [{ key: [] }] }));
t("security requirement removed", "op", "non-breaking|info", rsp({ "200": { description: "ok" } }, { security: [{ key: [] }] }), rsp({ "200": { description: "ok" } }));
t("security scope added", "op", "breaking|unknown", rsp({ "200": { description: "ok" } }, { security: [{ oauth: ["read"] }] }), rsp({ "200": { description: "ok" } }, { security: [{ oauth: ["read", "admin"] }] }));
t("security alternative added (OR, wider)", "op", "non-breaking|info", rsp({ "200": { description: "ok" } }, { security: [{ key: [] }] }), rsp({ "200": { description: "ok" } }, { security: [{ key: [] }, { bearer: [] }] }));
const ss = (s: D) => ({ components: { securitySchemes: { key: s } } });
t("securityScheme apiKey header name changed (same requirement)", "op", "breaking|unknown|info", rsp({ "200": { description: "ok" } }, { security: [{ key: [] }] }, ss({ type: "apiKey", in: "header", name: "X-Key" })), rsp({ "200": { description: "ok" } }, { security: [{ key: [] }] }, ss({ type: "apiKey", in: "query", name: "token" })));
t("servers url changed (/v1 -> /v2)", "op", "breaking|unknown|info", rsp({ "200": { description: "ok" } }, {}, { servers: [{ url: "https://api.example.com/v1" }] }), rsp({ "200": { description: "ok" } }, {}, { servers: [{ url: "https://api.example.com/v2" }] }));
t("operation deprecated:true added", "op", "info|none", rsp({ "200": { description: "ok" } }), rsp({ "200": { description: "ok" } }, { deprecated: true }));
t("request body removed entirely", "req", "non-breaking", req(S), rsp({ "200": { description: "ok" } }));
t("request body becomes required", "req", "breaking", base({ requestBody: { content: { "application/json": { schema: S } } }, responses: { "200": { description: "ok" } } }), req(S));
// responses
t("200 -> default only", "res", "breaking", rsp({ "200": J(S) }), rsp({ default: J(S) }));
t("default -> 200 + default(error shape)", "res", "unknown|breaking", rsp({ default: J(S) }), rsp({ "200": J(S), default: J(o({ error: S })) }));
t("200 -> 2XX", "res", "unknown|breaking", rsp({ "200": J(S) }), rsp({ "2XX": J(S) }));
t("2XX -> 200 (narrower, covered)", "res", "non-breaking|none|unknown", rsp({ "2XX": J(S) }), rsp({ "200": J(S) }));
t("2xx lower-case vs 2XX (same)", "res", "none", rsp({ "2xx": J(S) }), rsp({ "2XX": J(S) }));
t("201 added beside 200", "res", "unknown", rsp({ "200": J(S) }), rsp({ "200": J(S), "201": J(S) }));
t("200 body -> 204 no content", "res", "breaking", rsp({ "200": J(S) }), rsp({ "204": { description: "none" } }));
t("302 redirect added", "res", "unknown|non-breaking", rsp({ "200": J(S) }), rsp({ "200": J(S), "302": { description: "moved" } }));
t("400 error body schema changed (field removed)", "res", "breaking", rsp({ "200": J(S), "400": J(o({ code: S, msg: S })) }), rsp({ "200": J(S), "400": J(o({ msg: S })) }));
t("response content removed (200 now empty)", "res", "breaking", rsp({ "200": J(S) }), rsp({ "200": { description: "ok" } }));
// content negotiation
const M = (type: string, s: unknown = S) => ({ description: "ok", content: { [type]: { schema: s } } });
t("application/json -> application/json; charset=utf-8", "res", "none|unknown", rsp({ "200": M("application/json") }), rsp({ "200": M("application/json; charset=utf-8") }));
t("Application/JSON case", "res", "none", rsp({ "200": M("application/json") }), rsp({ "200": M("Application/JSON") }));
t("response application/json -> */*", "res", "breaking|unknown", rsp({ "200": M("application/json") }), rsp({ "200": M("*/*") }));
t("request application/json -> */* (covers it)", "req", "non-breaking|unknown|none", base({ requestBody: { content: { "application/json": { schema: S } } }, responses: { "200": { description: "ok" } } }), base({ requestBody: { content: { "*/*": { schema: S } } }, responses: { "200": { description: "ok" } } }));
t("request */* -> application/json", "req", "breaking", base({ requestBody: { content: { "*/*": { schema: S } } }, responses: { "200": { description: "ok" } } }), base({ requestBody: { content: { "application/json": { schema: S } } }, responses: { "200": { description: "ok" } } }));
t("response json -> application/problem+json", "res", "breaking", rsp({ "200": M("application/json") }), rsp({ "200": M("application/problem+json") }));
t("multipart encoding contentType changed", "req", "breaking|unknown", base({ requestBody: { content: { "multipart/form-data": { schema: o({ f: S }), encoding: { f: { contentType: "image/png" } } } } }, responses: { "200": { description: "ok" } } }), base({ requestBody: { content: { "multipart/form-data": { schema: o({ f: S }), encoding: { f: { contentType: "application/json" } } } } }, responses: { "200": { description: "ok" } } }));
// refs
const C = (schemas: D) => ({ components: { schemas } });
t("$ref renamed, identical schema", "res", "none", res({ $ref: "#/components/schemas/Task" }, C({ Task: o({ a: S }, ["a"]) })), res({ $ref: "#/components/schemas/TaskDto" }, C({ TaskDto: o({ a: S }, ["a"]) })));
t("inline -> $ref identical", "req", "none", req(o({ a: S })), req({ $ref: "#/components/schemas/T" }, C({ T: o({ a: S }) })));
t("shared $ref schema field removed", "res", "breaking", res({ $ref: "#/components/schemas/T" }, C({ T: o({ a: S, b: S }) })), res({ $ref: "#/components/schemas/T" }, C({ T: o({ a: S }) })));
t("ref into components/parameters, becomes required", "req", "breaking", par([{ $ref: "#/components/parameters/P" }], "/t", {}, { components: { parameters: { P: { name: "p", in: "query", schema: S } } } }), par([{ $ref: "#/components/parameters/P" }], "/t", {}, { components: { parameters: { P: { name: "p", in: "query", required: true, schema: S } } } }));
t("ref into components/responses, field removed", "res", "breaking", rsp({ "200": { $ref: "#/components/responses/R" } }, {}, { components: { responses: { R: J(o({ a: S, b: S })) } } }), rsp({ "200": { $ref: "#/components/responses/R" } }, {}, { components: { responses: { R: J(o({ a: S })) } } }));
t("ref into components/requestBodies, required field added", "req", "breaking", base({ requestBody: { $ref: "#/components/requestBodies/B" }, responses: { "200": { description: "ok" } } }, { components: { requestBodies: { B: { content: { "application/json": { schema: o({ a: S }) } } } } } }), base({ requestBody: { $ref: "#/components/requestBodies/B" }, responses: { "200": { description: "ok" } } }, { components: { requestBodies: { B: { content: { "application/json": { schema: o({ a: S, b: S }, ["b"]) } } } } } }));
const H = (h: D) => ({ components: { headers: { H: h } } });
t("ref into components/headers, header type changed", "res", "breaking", rsp({ "200": { description: "ok", headers: { "X-Rate": { $ref: "#/components/headers/H" } } } }, {}, H({ schema: I })), rsp({ "200": { description: "ok", headers: { "X-Rate": { $ref: "#/components/headers/H" } } } }, {}, H({ schema: S })));
t("response header removed", "res", "breaking", rsp({ "200": { description: "ok", headers: { "X-Rate": { schema: I } } } }), rsp({ "200": { description: "ok" } }));
const PI = (schema: unknown) => ({ openapi: "3.1.0", info: {}, paths: { "/t": { $ref: "#/components/pathItems/P" } }, components: { pathItems: { P: { get: { responses: { "200": J(schema) } } } } } });
t("path item $ref, response field removed behind it", "res", "breaking", PI(o({ a: S, b: S })), PI(o({ a: S })));
t("external $ref path item removed from new doc", "op", "breaking", { openapi: "3.0.0", paths: { "/t": { $ref: "other.yaml#/p" } } }, { openapi: "3.0.0", paths: {} });
t("external $ref same text both sides", "res", "info", res({ $ref: "../../secret.yaml#/x" }), res({ $ref: "../../secret.yaml#/x" }));
t("external $ref changed target", "res", "unknown", res({ $ref: "file:///c:/Windows/win.ini" }), res({ $ref: "http://169.254.169.254/latest" }));
t("$ref with 3.1 sibling keyword: maxLength tightened beside $ref", "req", "breaking|unknown", req({ $ref: "#/components/schemas/T", maxLength: 10 }, C({ T: S })), req({ $ref: "#/components/schemas/T", maxLength: 1 }, C({ T: S })));
t("dangling $ref in new", "res", "unknown", res(S), res({ $ref: "#/components/schemas/Nope" }));
// misc
t("identical documents", "-", "none", res(o({ a: S })), res(o({ a: S })));
t("key order differs", "-", "none", { openapi: "3.0.0", paths: { "/a": { get: { responses: { "200": J(o({ a: S, b: I }, ["a", "b"])) } } }, "/b": { get: { responses: { "200": { description: "x" } } } } } }, { paths: { "/b": { get: { responses: { "200": { description: "x" } } } }, "/a": { get: { responses: { "200": J({ required: ["b", "a"], properties: { b: I, a: S }, type: "object" }) } } } }, openapi: "3.0.0" });
t("description/example only", "-", "none", res({ type: "string", description: "a", example: "x" }), res({ type: "string", description: "b", example: "y" }));
t("property named 'description' removed in response", "res", "breaking", res(o({ description: S, a: S })), res(o({ a: S })));
t("object written without type -> type object (same)", "res", "non-breaking", res({ properties: { a: S } }), res(o({ a: S })));
t("webhooks changed (3.1)", "op", "unknown", { openapi: "3.1.0", paths: {}, webhooks: { e: { post: { requestBody: { content: { "application/json": { schema: S } } } } } } }, { openapi: "3.1.0", paths: {}, webhooks: { e: { post: { requestBody: { content: { "application/json": { schema: I } } } } } } });
t("path removed", "op", "breaking", par([], "/a"), { openapi: "3.0.0", paths: {} });
t("method removed", "op", "breaking", { openapi: "3.0.0", paths: { "/a": { get: { responses: {} }, post: { responses: {} } } } }, { openapi: "3.0.0", paths: { "/a": { get: { responses: {} } } } });
t("x-borgo-limit changed", "op", "info", rsp({ "200": { description: "ok" } }, { "x-borgo-limit": "10/m" }), rsp({ "200": { description: "ok" } }, { "x-borgo-limit": "1/m" }));
t("prototype-named property __proto__ removed in response", "res", "breaking", JSON.parse('{"openapi":"3.0.0","paths":{"/t":{"get":{"responses":{"200":{"description":"","content":{"application/json":{"schema":{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"},"toString":{"type":"string"}}}}}}}}}}}'), res(o({})).paths && { openapi: "3.0.0", paths: { "/t": { get: { responses: { "200": J(o({})) } } } } });
t("path named constructor / __proto__ added", "op", "non-breaking", JSON.parse('{"openapi":"3.0.0","paths":{}}'), JSON.parse('{"openapi":"3.0.0","paths":{"__proto__":{"get":{"responses":{}}},"constructor":{"get":{"responses":{}}}}}'));
t("schema ref named __proto__ field removed", "res", "breaking", JSON.parse('{"openapi":"3.0.0","paths":{"/t":{"get":{"responses":{"200":{"description":"","content":{"application/json":{"schema":{"$ref":"#/components/schemas/__proto__"}}}}}}}},"components":{"schemas":{"__proto__":{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}}}}}'), JSON.parse('{"openapi":"3.0.0","paths":{"/t":{"get":{"responses":{"200":{"description":"","content":{"application/json":{"schema":{"$ref":"#/components/schemas/__proto__"}}}}}}}},"components":{"schemas":{"__proto__":{"type":"object","properties":{"a":{"type":"string"}}}}}}'));
t("recursive schema (cycle), field removed", "res", "breaking", res({ $ref: "#/components/schemas/N" }, C({ N: o({ v: S, next: { $ref: "#/components/schemas/N" } }) })), res({ $ref: "#/components/schemas/N" }, C({ N: o({ next: { $ref: "#/components/schemas/N" } }) })));
t("$ref self-loop A->A", "res", "unknown", res({ $ref: "#/components/schemas/A" }, C({ A: { $ref: "#/components/schemas/A" } })), res(S, C({})));

// The check tags of a form in the words JSON Schema has for them, so that a
// client that is not a page reads them in the document and `borgo openapi
// diff` says when one was tightened
import type { Schema } from "./openapi";
import { FORMATS, type Rule, type Rules } from "./rules";

const FORMAT_NAMES: Record<string, Schema> = { email: { format: "email" }, url: { format: "uri" }, date: { format: "date" }, uuid: { format: "uuid" }, slug: { pattern: FORMATS.slug!.source } };

// the alternative of a "T | null" that is T, and what of the schema it is
const valueOf = (schema: Schema): Schema => ((schema.anyOf as Schema[] | undefined) ?? [schema]).find((s) => s.type !== "null") ?? schema;

// done holds the schemas already held to their rules: a type that two routes
// bind is one schema, with the one set of tags
export function constrain(schema: Schema, rules: Rules, resolve: (schema: Schema) => Schema, done: Set<Schema>): void {
  const object = resolve(valueOf(schema));
  if (done.has(object)) return;
  done.add(object);
  const properties = (object.properties ?? {}) as Record<string, Schema>;
  const required = new Set((object.required as string[] | undefined) ?? []);
  for (const [name, rule] of Object.entries(rules)) {
    if (!Object.hasOwn(properties, name)) continue;
    // a number that is not there is a 0, and a rule may not take a 0
    const zero = !rule.optional && /^(?:[iu]\d+|float)$/.test(rule.kind) && ((rule.min ?? 0) > 0 || (rule.max ?? 0) < 0);
    if (rule.required || zero) required.add(name);
    properties[name] = property(properties[name]!, rule, rule.required || zero);
    const value = valueOf(properties[name]!);
    if (rule.fields) constrain(rule.kind === "objects" ? ((value.items as Schema | undefined) ?? {}) : value, rule.fields, resolve, done);
  }
  if (required.size > 0) object.required = [...required];
}

function property(schema: Schema, rule: Rule, needed: boolean): Schema {
  // copied: a union's parts, and nothing a $ref leads to
  const said = structuredClone(schema);
  const value = valueOf(said);
  const list = rule.kind === "list" || rule.kind === "objects";
  const [least, most] = list ? ["minItems", "maxItems"] : rule.kind === "text" ? ["minLength", "maxLength"] : ["minimum", "maximum"];
  if (needed && Array.isArray(value.type)) {
    const left = value.type.filter((type) => type !== "null");
    value.type = left.length === 1 ? left[0] : left;
  }
  if (rule.integer) value.type = Array.isArray(value.type) ? value.type.map((type) => (type === "number" ? "integer" : type)) : "integer";
  if (rule.oneof) value.enum = [...rule.oneof];
  if (rule.format) Object.assign(value, FORMAT_NAMES[rule.format]);
  if (rule.max !== undefined) value[most!] = rule.max;
  const min = needed && (list || rule.kind === "text") ? Math.max(1, rule.min ?? 1) : rule.min;
  if (min === undefined || rule.oneof) return said;
  if (rule.kind !== "text" || needed) {
    value[least!] = min;
    return said;
  }
  // "" is a text not filled in, which a rule on its length lets pass
  return { anyOf: [{ const: "" }, { ...said, minLength: min }] };
}

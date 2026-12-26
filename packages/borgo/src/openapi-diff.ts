// `borgo openapi diff <old> [<new>]`: two OpenAPI 3.x documents compared for
// a client written against the old one. A request travels from the client,
// so the new api must take everything the old one took; a response travels
// to it, so the new api must answer nothing the old one could not. Every
// schema is compared with that direction, and the same change has opposite
// verdicts on the two sides.
//
// What the comparison cannot tell it says ("unknown"), with the reason: a
// composition that differs, a reference that is not local, a pattern. It
// opens no file but the two it is given and fetches nothing, and a document
// made to be expensive costs a bounded number of steps.
// (docs/design/audit.md, part two)
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { banner, c, g } from "./colors";
import { BorgoError } from "./errors";
import { openapiCommand } from "./openapi";
import { terminalSafe } from "./packages-conventions";

export type ChangeClass = "breaking" | "unknown" | "non-breaking" | "info";
// rule: the stable name of the kind of change; where: the operation and the
// place in it - or, for a change inside a schema that operations share by
// reference, the schema and the place in it, with the operations that use it
export type Change = { class: ChangeClass; rule: string; where: string; message: string; operations?: string[] };

// a path, a name or a value of a document, as a terminal and a log may be shown it
const clean = (text: string, max = 600) => terminalSafe(text, max);

type Dict = Record<string, unknown>;
type Direction = "request" | "response";

const isObj = (v: unknown): v is Dict => v !== null && typeof v === "object" && !Array.isArray(v);
// a key an object has itself: a document is data, and "__proto__" is a name in it like any other
const own = (o: unknown, key: string): unknown => (isObj(o) && Object.hasOwn(o, key) ? o[key] : undefined);
const dictOf = (o: unknown, key: string): Dict => {
  const v = own(o, key);
  return isObj(v) ? v : {};
};

export const DIFF_LIMITS = { bytes: 16 * 1024 * 1024, steps: 200_000, depth: 64, hops: 64, canon: 20_000 };

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

// what says nothing of which values are taken
const ANNOTATIONS = new Set(["description", "title", "example", "examples", "default", "deprecated", "externalDocs", "summary", "$comment", "xml", "readOnly", "writeOnly"]);
// what this comparison does not reason about: the same on both sides, or "could not tell"
const COMPOSITION = [
  "allOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "patternProperties",
  "dependentSchemas",
  "dependentRequired",
  "discriminator",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  "prefixItems",
  "contains",
];
const LOWER_BOUNDS = ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"];
const UPPER_BOUNDS = ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"];

type Resolved = { node: unknown; pointer?: string; external?: string; problem?: string };

// "#/components/schemas/Task" in the document it is written in. Nothing that
// is not "#…" is opened: a file beside it, an address
function resolve(root: Dict, start: unknown): Resolved {
  let node = start;
  let pointer: string | undefined;
  const seen = new Set<string>();
  for (let hop = 0; ; hop++) {
    const ref = own(node, "$ref");
    if (typeof ref !== "string") return { node, pointer };
    if (!ref.startsWith("#")) return { node, external: ref };
    if (seen.has(ref) || hop >= DIFF_LIMITS.hops) return { node, problem: `${ref} leads back to itself` };
    seen.add(ref);
    let at: unknown = root;
    if (ref !== "#") {
      if (!ref.startsWith("#/")) return { node, problem: `${ref} is not a pointer into the document` };
      for (const raw of ref.slice(2).split("/")) {
        let key = raw;
        try {
          key = decodeURIComponent(raw);
        } catch {}
        key = key.replaceAll("~1", "/").replaceAll("~0", "~");
        const next = Array.isArray(at) && /^(0|[1-9][0-9]*)$/.test(key) ? at[Number(key)] : own(at, key);
        if (next === undefined) return { node, problem: `${ref} names nothing in the document` };
        at = next;
      }
    }
    node = at;
    pointer = ref;
  }
}

// a schema as one line, references followed, annotations left out, keys in
// order: two schemas with the same line take the same values. null when it
// is larger than this reads
function canon(root: Dict, schema: unknown): string | null {
  let left = DIFF_LIMITS.canon;
  const active = new Set<string>();
  const write = (value: unknown, isSchema: boolean): string => {
    if (--left < 0) throw new RangeError("too large");
    if (Array.isArray(value)) return `[${value.map((v) => write(v, isSchema)).join(",")}]`;
    if (!isObj(value)) return JSON.stringify(value) ?? "null";
    if (typeof own(value, "$ref") === "string") {
      const r = resolve(root, value);
      if (r.external !== undefined) return `{"$external":${JSON.stringify(r.external)}}`;
      if (r.problem !== undefined || r.pointer === undefined) return `{"$unresolved":${JSON.stringify(own(value, "$ref"))}}`;
      if (active.has(r.pointer)) return `{"$cycle":${active.size}}`;
      active.add(r.pointer);
      const text = write(r.node, isSchema);
      active.delete(r.pointer);
      return text;
    }
    const keys = Object.keys(value)
      .filter((k) => !(isSchema && (ANNOTATIONS.has(k) || k.startsWith("x-"))))
      .sort();
    return `{${keys
      .map((k) => {
        // the names under properties are names, not keywords: "description" there is a field
        const inner = k === "properties" || k === "patternProperties" || k === "dependentSchemas" || k === "$defs";
        const v = value[k];
        if (inner && isObj(v)) return `${JSON.stringify(k)}:{${Object.keys(v).sort().map((name) => `${JSON.stringify(name)}:${write(v[name], true)}`).join(",")}}`;
        if (k === "required" && Array.isArray(v)) return `"required":${JSON.stringify([...v].map(String).sort())}`;
        if (k === "enum" && Array.isArray(v)) return `"enum":${JSON.stringify(v.map((e) => JSON.stringify(e)).sort())}`;
        return `${JSON.stringify(k)}:${write(v, isSchema)}`;
      })
      .join(",")}}`;
  };
  try {
    return write(normal(schema), true);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

// true takes everything and false nothing, as {} and {not: {}} do; nullable
// of 3.0 is "null" among the types of 3.1
function normal(schema: unknown): unknown {
  if (schema === true || schema === undefined) return {};
  if (schema === false) return { not: {} };
  if (!isObj(schema)) return {};
  if (own(schema, "nullable") === true && own(schema, "type") !== undefined) {
    const { nullable: _nullable, ...rest } = schema;
    const type = rest.type;
    const list = Array.isArray(type) ? type : [type];
    return { ...rest, type: list.includes("null") ? type : [...list, "null"] };
  }
  if (Array.isArray(own(schema, "type")) && (schema.type as unknown[]).length === 1) return { ...schema, type: (schema.type as unknown[])[0] };
  return schema;
}

// the types a schema takes; null for any
function typesOf(schema: Dict): string[] | null {
  const type = own(schema, "type");
  if (typeof type === "string") return [type];
  if (Array.isArray(type)) return type.filter((t): t is string => typeof t === "string");
  // written without its type, as many documents write an object and a list
  if (isObj(own(schema, "properties")) || Array.isArray(own(schema, "required"))) return ["object"];
  if (own(schema, "items") !== undefined) return ["array"];
  return null;
}

const covers = (types: string[] | null, type: string) => types === null || types.includes(type) || (type === "integer" && types.includes("number"));

function enumOf(schema: Dict): string[] | null {
  if (Object.hasOwn(schema, "const")) return [JSON.stringify(schema.const) ?? "null"];
  const list = own(schema, "enum");
  return Array.isArray(list) ? list.map((v) => JSON.stringify(v) ?? "null") : null;
}

const shown = (values: string[]) => {
  const text = values.slice(0, 5).join(", ");
  return (values.length > 5 ? `${text} and ${values.length - 5} more` : text).slice(0, 200);
};

class Comparison {
  readonly changes: Change[] = [];
  private steps = DIFF_LIMITS.steps;
  private stopped = false;
  // the pairs of referenced schemas already compared in this direction of
  // this operation: a schema that names itself, or is used twice, is read once
  private seen = new Set<string>();
  // the referenced schema being compared, where both sides name the same one,
  // and the place it was entered from
  private inside: { pointer: string; base: string } | null = null;
  readonly shared = new Map<Change, { pointer: string; rel: string; base: string }>();

  constructor(
    private before: Dict,
    private after: Dict,
  ) {}

  add(cls: ChangeClass, rule: string, where: string, message: string): void {
    const change: Change = { class: cls, rule, where: clean(where), message: clean(message) };
    this.changes.push(change);
    if (this.inside && where.startsWith(this.inside.base)) this.shared.set(change, { pointer: this.inside.pointer, rel: where.slice(this.inside.base.length), base: this.inside.base });
  }

  // A change inside a schema several operations share is one change: said
  // once, at the schema, with the operations it reaches
  grouped(): Change[] {
    const out: Change[] = [];
    const groups = new Map<string, Change>();
    for (const change of this.changes) {
      const s = this.shared.get(change);
      if (!s) {
        out.push(change);
        continue;
      }
      const key = [change.class, change.rule, s.pointer, s.rel, change.message].join("\n");
      const held = groups.get(key);
      const base = clean(s.base);
      if (held) {
        if (!held.operations!.includes(base)) held.operations!.push(base);
        continue;
      }
      const one: Change = { class: change.class, rule: change.rule, where: clean(`${s.pointer}${s.rel}`), message: change.message, operations: [base] };
      groups.set(key, one);
      out.push(one);
    }
    return out;
  }

  newScope(): void {
    this.seen = new Set();
  }

  // request: breaking when narrowed; response: breaking when widened
  private verdict(dir: Direction, change: "narrowed" | "widened"): ChangeClass {
    return (dir === "request") === (change === "narrowed") ? "breaking" : "non-breaking";
  }

  schema(old: unknown, now: unknown, dir: Direction, where: string, depth = 0): void {
    if (this.stopped) return;
    if (--this.steps < 0) {
      this.stopped = true;
      this.add("unknown", `${dir}-too-large`, where, `the comparison stopped after ${DIFF_LIMITS.steps} steps: what is left of the two documents was not compared`);
      return;
    }
    if (depth > DIFF_LIMITS.depth) {
      this.add("unknown", `${dir}-too-deep`, where, `nested deeper than ${DIFF_LIMITS.depth} levels: not compared below this point`);
      return;
    }
    const a = resolve(this.before, old);
    const b = resolve(this.after, now);
    if (a.external !== undefined || b.external !== undefined) {
      if (a.external === b.external) return;
      this.add("unknown", `${dir}-reference`, where, `a reference outside the document (${String(a.external ?? b.external).slice(0, 200)}) is not opened, so what it names was not compared`);
      return;
    }
    if (a.problem !== undefined || b.problem !== undefined) {
      this.add("unknown", `${dir}-reference`, where, `a reference could not be followed: ${(a.problem ?? b.problem)!.slice(0, 200)}`);
      return;
    }
    if (a.pointer !== undefined && b.pointer !== undefined) {
      const pair = `${dir}\n${a.pointer}\n${b.pointer}`;
      if (this.seen.has(pair)) return;
      this.seen.add(pair);
    }
    const outer = this.inside;
    if (a.pointer !== undefined && a.pointer === b.pointer) this.inside = { pointer: a.pointer, base: where };
    try {
      this.compare(normal(a.node) as Dict, normal(b.node) as Dict, dir, where, depth);
    } finally {
      this.inside = outer;
    }
  }

  private compare(o: Dict, n: Dict, dir: Direction, where: string, depth: number): void {
    if (COMPOSITION.some((k) => Object.hasOwn(o, k) || Object.hasOwn(n, k))) {
      const before = canon(this.before, o);
      const after = canon(this.after, n);
      if (before !== null && before === after) return;
      const words = COMPOSITION.filter((k) => Object.hasOwn(o, k) || Object.hasOwn(n, k)).join(", ");
      this.add("unknown", `${dir}-composition`, where, `the schema is written with ${words} and is not the same on both sides: this comparison does not say whether a client still fits`);
      return;
    }

    if (Array.isArray(own(o, "anyOf")) || Array.isArray(own(n, "anyOf"))) {
      this.union(o, n, dir, where, depth);
      return;
    }

    // types
    const oldTypes = typesOf(o);
    const newTypes = typesOf(n);
    const lost = oldTypes === null ? (newTypes === null ? [] : ["any type"]) : oldTypes.filter((t) => !covers(newTypes, t));
    const gained = newTypes === null ? (oldTypes === null ? [] : ["any type"]) : newTypes.filter((t) => !covers(oldTypes, t));
    const said = (types: string[] | null) => (types === null ? "any type" : types.join(" | ") || "nothing");
    if (lost.length || gained.length) {
      const change = dir === "request" ? (lost.length ? "narrowed" : "widened") : gained.length ? "widened" : "narrowed";
      this.add(this.verdict(dir, change), `${dir}-type-${change}`, where, `the type was ${said(oldTypes)} and is ${said(newTypes)}`);
      // nothing in common: what is below is of another thing
      if (oldTypes !== null && newTypes !== null && !oldTypes.some((t) => covers(newTypes, t) || newTypes.some((u) => covers([t], u)))) return;
    }

    // the values named one by one
    const oldEnum = enumOf(o);
    const newEnum = enumOf(n);
    if (oldEnum !== null || newEnum !== null) {
      const removed = oldEnum === null ? [] : newEnum === null ? [] : oldEnum.filter((v) => !newEnum.includes(v));
      const added = newEnum === null ? [] : oldEnum === null ? [] : newEnum.filter((v) => !oldEnum.includes(v));
      const narrowed = removed.length > 0 || (oldEnum === null && newEnum !== null);
      const widened = added.length > 0 || (oldEnum !== null && newEnum === null);
      if (narrowed || widened) {
        const change = dir === "request" ? (narrowed ? "narrowed" : "widened") : widened ? "widened" : "narrowed";
        const message =
          oldEnum === null
            ? `any value was taken and now one of ${shown(newEnum!)}`
            : newEnum === null
              ? `one of ${shown(oldEnum)} was taken and now any value`
              : [removed.length ? `no longer ${shown(removed)}` : "", added.length ? `new: ${shown(added)}` : ""].filter(Boolean).join("; ");
        this.add(this.verdict(dir, change), `${dir}-enum-${change}`, where, `the values named: ${message}`);
      }
    }

    this.object(o, n, dir, where, depth);

    if (own(o, "items") !== undefined || own(n, "items") !== undefined) this.schema(own(o, "items"), own(n, "items"), dir, `${where}[]`, depth + 1);

    this.bounds(o, n, dir, where);
  }

  // anyOf as a set of alternatives: one more is wider, one fewer narrower
  private union(o: Dict, n: Dict, dir: Direction, where: string, depth: number): void {
    const variants = (s: Dict) => (Array.isArray(own(s, "anyOf")) ? (s.anyOf as unknown[]) : [s]);
    const olds = variants(o).map((v) => ({ v, key: canon(this.before, v) }));
    const news = variants(n).map((v) => ({ v, key: canon(this.after, v) }));
    if (olds.some((x) => x.key === null) || news.some((x) => x.key === null)) {
      this.add("unknown", `${dir}-composition`, where, "the alternatives of an anyOf are larger than this comparison reads");
      return;
    }
    const oldOnly = olds.filter((x) => !news.some((y) => y.key === x.key));
    const newOnly = news.filter((x) => !olds.some((y) => y.key === x.key));
    if (!oldOnly.length && !newOnly.length) return;
    if (oldOnly.length === 1 && newOnly.length === 1) {
      // one alternative changed: it is compared as itself
      this.schema(oldOnly[0]!.v, newOnly[0]!.v, dir, where, depth + 1);
      return;
    }
    if (oldOnly.length && newOnly.length) {
      this.add("unknown", `${dir}-composition`, where, `${oldOnly.length} alternatives of an anyOf are gone and ${newOnly.length} are new: which replaced which is not something the document says`);
      return;
    }
    const change = newOnly.length ? "widened" : "narrowed";
    this.add(
      this.verdict(dir, change),
      `${dir}-type-${change}`,
      where,
      newOnly.length ? `${newOnly.length === 1 ? "an alternative was" : `${newOnly.length} alternatives were`} added to the union` : `${oldOnly.length === 1 ? "an alternative was" : `${oldOnly.length} alternatives were`} taken out of the union`,
    );
  }

  private object(o: Dict, n: Dict, dir: Direction, where: string, depth: number): void {
    const oldProps = dictOf(o, "properties");
    const newProps = dictOf(n, "properties");
    const required = (s: Dict) => new Set((Array.isArray(own(s, "required")) ? (s.required as unknown[]) : []).filter((r): r is string => typeof r === "string"));
    const oldReq = required(o);
    const newReq = required(n);
    const oldNames = new Set([...Object.keys(oldProps), ...oldReq]);
    const newNames = new Set([...Object.keys(newProps), ...newReq]);
    const name = (key: string) => JSON.stringify(key.slice(0, 80));
    const newClosed = own(n, "additionalProperties") === false;
    for (const key of [...new Set([...oldNames, ...newNames])].sort()) {
      const at = `${where}.${key.slice(0, 80)}`;
      if (!newNames.has(key)) {
        if (dir === "response") this.add("breaking", "response-property-removed", at, `the field ${name(key)} is gone from the answer${oldReq.has(key) ? "" : " (it was optional)"}`);
        else this.add(newClosed ? "breaking" : "non-breaking", "request-property-removed", at, `the field ${name(key)} is no longer read${newClosed ? ", and the object takes no field it does not name" : ""}`);
        continue;
      }
      if (!oldNames.has(key)) {
        if (dir === "response") this.add("non-breaking", "response-property-added", at, `the field ${name(key)} is new in the answer`);
        else if (newReq.has(key)) this.add("breaking", "request-property-required-added", at, `the field ${name(key)} is new and required`);
        else this.add("non-breaking", "request-property-added", at, `the field ${name(key)} is new and optional`);
        continue;
      }
      if (!oldReq.has(key) && newReq.has(key)) this.add(dir === "request" ? "breaking" : "non-breaking", `${dir}-property-became-required`, at, `the field ${name(key)} was optional and is required`);
      if (oldReq.has(key) && !newReq.has(key)) this.add(dir === "request" ? "non-breaking" : "breaking", `${dir}-property-became-optional`, at, `the field ${name(key)} was required and is optional`);
      this.schema(own(oldProps, key), own(newProps, key), dir, at, depth + 1);
    }
    const oldMore = own(o, "additionalProperties");
    const newMore = own(n, "additionalProperties");
    if (oldMore === undefined && newMore === undefined) return;
    if (oldMore !== false && newMore === false) this.add(this.verdict(dir, "narrowed"), `${dir}-additional-properties-closed`, where, "the object took fields it does not name, and no longer does");
    else if (oldMore === false && newMore !== false) this.add("non-breaking", `${dir}-additional-properties-opened`, where, "the object takes fields it does not name, and did not");
    else if (oldMore !== false && newMore !== false) this.schema(oldMore, newMore, dir, `${where}.*`, depth + 1);
  }

  private bounds(o: Dict, n: Dict, dir: Direction, where: string): void {
    const bound = (key: string, lower: boolean) => {
      const before = own(o, key);
      const after = own(n, key);
      if (before === after) return;
      if ((before !== undefined && typeof before !== "number") || (after !== undefined && typeof after !== "number")) {
        this.add("unknown", `${dir}-constraint-changed`, where, `${key} changed and is not a number on both sides`);
        return;
      }
      const tightened = before === undefined || (after !== undefined && (lower ? after > before : after < before));
      const said = `${key} was ${before ?? "not set"} and is ${after ?? "not set"}`;
      if (tightened) this.add(this.verdict(dir, "narrowed"), `${dir}-constraint-tightened`, where, said);
      // a bound loosened in an answer: a client that sized a column by it, or none at all
      else this.add(dir === "request" ? "non-breaking" : "unknown", `${dir}-constraint-loosened`, where, said);
    };
    for (const key of LOWER_BOUNDS) bound(key, true);
    for (const key of UPPER_BOUNDS) bound(key, false);
    for (const key of ["pattern", "format", "multipleOf", "uniqueItems"]) {
      const before = own(o, key);
      const after = own(n, key);
      if (before === after) continue;
      const rule = key === "pattern" ? "pattern-changed" : key === "format" ? "format-changed" : "constraint-changed";
      this.add("unknown", `${dir}-${rule}`, where, `${key} was ${JSON.stringify(before)?.slice(0, 80) ?? "not set"} and is ${JSON.stringify(after)?.slice(0, 80) ?? "not set"}`);
    }
  }
}

// "/tasks/{id}" and "/tasks/{taskId}" are one address
const pathKey = (path: string) => path.replace(/\{[^}]*\}/g, "{}");
const mediaType = (text: string) => text.split(";")[0]!.trim().toLowerCase();

function parametersOf(root: Dict, path: string, item: Dict, operation: Dict, problems: (message: string) => void): Map<string, Dict> {
  const names = [...path.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!);
  const out = new Map<string, Dict>();
  for (const list of [own(item, "parameters"), own(operation, "parameters")]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const r = resolve(root, entry);
      if (r.external !== undefined || r.problem !== undefined) {
        problems(r.problem ?? `a parameter outside the document (${r.external!.slice(0, 200)}) is not opened`);
        continue;
      }
      if (!isObj(r.node) || typeof r.node.name !== "string" || typeof r.node.in !== "string") continue;
      const where = r.node.in;
      const at = where === "path" ? names.indexOf(r.node.name) : -1;
      out.set(where === "path" && at >= 0 ? `path:${at}` : `${where}:${where === "header" ? r.node.name.toLowerCase() : r.node.name}`, r.node);
    }
  }
  return out;
}

const parameterSchema = (parameter: Dict): unknown => {
  if (own(parameter, "schema") !== undefined) return parameter.schema;
  const first = Object.values(dictOf(parameter, "content"))[0];
  return own(first, "schema");
};

// the parameters of a media type - charset, a profile, a version - in one order
const mediaParameters = (text: string) =>
  text
    .split(";")
    .slice(1)
    .map((p) => p.trim().toLowerCase().replace(/\s*=\s*/, "="))
    .filter(Boolean)
    .sort()
    .join("; ");

type Content = Map<string, { schema: unknown; parameters: string }>;

// by media type without its parameters; the first of a type written twice is the one read
function contentOf(node: unknown): Content {
  const out: Content = new Map();
  for (const [type, value] of Object.entries(dictOf(node, "content"))) if (!out.has(mediaType(type))) out.set(mediaType(type), { schema: own(value, "schema"), parameters: mediaParameters(type) });
  return out;
}

function headersOf(root: Dict, response: Dict, problems: (message: string) => void): Map<string, Dict> {
  const out = new Map<string, Dict>();
  for (const [name, raw] of Object.entries(dictOf(response, "headers"))) {
    // OpenAPI: a header named Content-Type is ignored, the media types say it
    if (name.toLowerCase() === "content-type") continue;
    const r = resolve(root, raw);
    if (r.external !== undefined || r.problem !== undefined) problems(r.problem ?? `a header outside the document (${r.external!.slice(0, 200)}) is not opened`);
    else if (isObj(r.node)) out.set(name.toLowerCase(), r.node);
  }
  return out;
}

const securityOf = (root: Dict, operation: Dict): string => {
  const value = own(operation, "security") ?? own(root, "security") ?? [];
  if (!Array.isArray(value)) return "[]";
  return JSON.stringify(
    value
      .map((entry) => (isObj(entry) ? JSON.stringify(Object.keys(entry).sort().map((k) => [k, Array.isArray(entry[k]) ? [...(entry[k] as unknown[])].map(String).sort() : []])) : "?"))
      .sort(),
  );
};

/** The changes from one OpenAPI 3.x document to another, each classified for a client of the first. */
export function diffDocuments(before: unknown, after: unknown): Change[] {
  const oldDoc = isObj(before) ? before : {};
  const newDoc = isObj(after) ? after : {};
  const cmp = new Comparison(oldDoc, newDoc);
  type Path = { path: string; item: unknown };
  // by address: "/a/{id}" and "/a/{name}" are one, and a document that writes both has two paths there
  const pathsOf = (doc: Dict) => {
    const out = new Map<string, Path[]>();
    for (const [path, item] of Object.entries(dictOf(doc, "paths")).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      out.set(pathKey(path), [...(out.get(pathKey(path)) ?? []), { path, item }]);
    }
    return out;
  };
  const oldPaths = pathsOf(oldDoc);
  const newPaths = pathsOf(newDoc);
  const itemOf = (root: Dict, raw: unknown, path: string): Dict | null => {
    const r = resolve(root, raw);
    if (r.external !== undefined || r.problem !== undefined) {
      cmp.add("unknown", "path-reference", path, `the path is a reference that ${r.external !== undefined ? "leaves the document, and is not opened" : "could not be followed"}: its operations were not compared`);
      return null;
    }
    return isObj(r.node) ? r.node : {};
  };
  const operationsOf = (item: Dict) => METHODS.filter((m) => isObj(own(item, m)));

  for (const key of new Set([...oldPaths.keys(), ...newPaths.keys()])) {
    const olds = oldPaths.get(key) ?? [];
    const news = newPaths.get(key) ?? [];
    // two paths at one address: which of them answers is not something a document says
    if (news.length > 1) {
      const names = news.map((p) => p.path).join(" and ");
      if (olds.length <= 1) cmp.add("breaking", "path-ambiguous", names, "these became one address under two names for its variable: which of them answers a request the document does not say");
      else cmp.add("unknown", "path-ambiguous", names, "these are one address under more than one name, in both documents: each is compared with the path written the same way, and no further");
    }
    // the path written the same way; else, where one is left on each side, the one renamed
    const pairs: [Path, Path][] = [];
    const leftOld = olds.filter((old) => {
      const same = news.find((now) => now.path === old.path);
      if (same) pairs.push([old, same]);
      return !same;
    });
    const leftNew = news.filter((now) => !olds.some((old) => old.path === now.path));
    if (leftOld.length === 1 && leftNew.length === 1) pairs.push([leftOld.pop()!, leftNew.pop()!]);
    for (const old of leftOld) {
      const oldItem = itemOf(oldDoc, old.item, old.path);
      if (oldItem && operationsOf(oldItem).length) cmp.add("breaking", "path-removed", old.path, `the path is gone, with ${operationsOf(oldItem).map((m) => m.toUpperCase()).join(", ")}`);
      else if (oldItem) cmp.add("breaking", "path-removed", old.path, "the path is gone");
    }
    for (const now of leftNew) cmp.add("non-breaking", "path-added", now.path, "the path is new");
    for (const [old, now] of pairs) {
      const oldItem = itemOf(oldDoc, old.item, old.path);
      const newItem = itemOf(newDoc, now.item, now.path);
      if (!oldItem || !newItem) continue;
      for (const method of METHODS) {
        const a = own(oldItem, method);
        const b = own(newItem, method);
        const label = `${method.toUpperCase()} ${old.path}`;
        if (isObj(a) && !isObj(b)) cmp.add("breaking", "operation-removed", label, "the operation is gone");
        else if (!isObj(a) && isObj(b)) cmp.add("non-breaking", "operation-added", label, "the operation is new");
        else if (isObj(a) && isObj(b)) operation(cmp, oldDoc, newDoc, label, { path: old.path, item: oldItem, op: a }, { path: now.path, item: newItem, op: b });
      }
    }
  }
  // what the api sends of its own accord: said when it differs, and not judged
  if (!sameText(oldDoc, own(oldDoc, "webhooks"), newDoc, own(newDoc, "webhooks"))) cmp.add("unknown", "webhooks-not-compared", "webhooks", "the webhooks differ: what the api sends of its own accord is not compared");
  return cmp.grouped();
}

// the same once references are followed and descriptions left out; false also for what is too large to say
const sameText = (oldDoc: Dict, a: unknown, newDoc: Dict, b: unknown): boolean => {
  if (a === undefined && b === undefined) return true;
  const before = canon(oldDoc, a);
  return before !== null && before === canon(newDoc, b);
};

type Side = { path: string; item: Dict; op: Dict };

function operation(cmp: Comparison, oldDoc: Dict, newDoc: Dict, label: string, old: Side, now: Side): void {
  const notOpened = (what: string) => (message: string) => cmp.add("unknown", `${what}-reference`, label, message);

  // parameters
  cmp.newScope();
  const oldParams = parametersOf(oldDoc, old.path, old.item, old.op, notOpened("parameter"));
  const newParams = parametersOf(newDoc, now.path, now.item, now.op, notOpened("parameter"));
  const said = (p: Dict) => `${String(p.in)} parameter ${JSON.stringify(String(p.name).slice(0, 80))}`;
  for (const [key, p] of newParams) {
    if (oldParams.has(key) || key.startsWith("path:")) continue;
    if (p.required === true) cmp.add("breaking", "parameter-required-added", label, `the ${said(p)} is new and required`);
    else cmp.add("non-breaking", "parameter-added", label, `the ${said(p)} is new and optional`);
  }
  for (const [key, p] of oldParams) {
    const q = newParams.get(key);
    if (!q) {
      if (!key.startsWith("path:")) cmp.add("non-breaking", "parameter-removed", label, `the ${said(p)} is no longer read`);
      continue;
    }
    if (p.in !== "path") {
      if (p.required !== true && q.required === true) cmp.add("breaking", "parameter-became-required", label, `the ${said(p)} was optional and is required`);
      if (p.required === true && q.required !== true) cmp.add("non-breaking", "parameter-became-optional", label, `the ${said(p)} was required and is optional`);
    }
    cmp.schema(parameterSchema(p), parameterSchema(q), "request", `${label} ${String(p.in)} parameter ${String(p.name).slice(0, 80)}`);
  }

  // the body sent
  const body = (root: Dict, op: Dict): Dict | null => {
    if (own(op, "requestBody") === undefined) return null;
    const r = resolve(root, op.requestBody);
    if (r.external !== undefined || r.problem !== undefined) {
      notOpened("request-body")(r.problem ?? `a request body outside the document (${r.external!.slice(0, 200)}) is not opened`);
      return null;
    }
    return isObj(r.node) ? r.node : null;
  };
  const oldBody = body(oldDoc, old.op);
  const newBody = body(newDoc, now.op);
  if (!oldBody && newBody) {
    if (newBody.required === true) cmp.add("breaking", "request-body-required-added", label, "a body is required where none was read");
    else cmp.add("non-breaking", "request-body-added", label, "a body is read where none was, and may be left out");
  } else if (oldBody && !newBody) {
    if (own(now.op, "requestBody") === undefined) cmp.add("non-breaking", "request-body-removed", label, "the body is no longer read");
  } else if (oldBody && newBody) {
    if (oldBody.required !== true && newBody.required === true) cmp.add("breaking", "request-body-became-required", label, "the body was optional and is required");
    if (oldBody.required === true && newBody.required !== true) cmp.add("non-breaking", "request-body-became-optional", label, "the body was required and is optional");
    const before = contentOf(oldBody);
    const after = contentOf(newBody);
    for (const [type, content] of before) {
      const next = after.get(type);
      if (!next) cmp.add("breaking", "request-media-type-removed", label, `a body of ${type.slice(0, 80)} is no longer read`);
      else {
        if (content.parameters !== next.parameters) cmp.add("unknown", "request-media-type-parameters-changed", label, `a body of ${type.slice(0, 80)} was read with "${content.parameters.slice(0, 80)}" and is read with "${next.parameters.slice(0, 80)}"`);
        cmp.schema(content.schema, next.schema, "request", `${label} request ${type.slice(0, 80)}`);
      }
    }
    for (const type of after.keys()) if (!before.has(type)) cmp.add("non-breaking", "request-media-type-added", label, `a body of ${type.slice(0, 80)} is read too`);
  }

  // the answers
  cmp.newScope();
  const responses = (root: Dict, op: Dict) => {
    const out = new Map<string, Dict>();
    for (const [status, raw] of Object.entries(dictOf(op, "responses"))) {
      const r = resolve(root, raw);
      if (r.external !== undefined || r.problem !== undefined) {
        notOpened("response")(r.problem ?? `a response outside the document (${r.external!.slice(0, 200)}) is not opened`);
        continue;
      }
      if (isObj(r.node)) out.set(status.toUpperCase(), r.node);
    }
    return out;
  };
  const success = (status: string) => status.startsWith("2");
  const before = responses(oldDoc, old.op);
  const after = responses(newDoc, now.op);
  for (const [status, response] of before) {
    const next = after.get(status);
    const code = status.slice(0, 12);
    if (!next) {
      if (success(status)) cmp.add("breaking", "response-success-removed", label, `the answer ${code} is gone`);
      else cmp.add("non-breaking", "response-status-removed", label, `the answer ${code} is no longer given`);
      continue;
    }
    const oldContent = contentOf(response);
    const newContent = contentOf(next);
    for (const [type, content] of oldContent) {
      const given = newContent.get(type);
      if (!given) cmp.add("breaking", "response-media-type-removed", `${label} response ${code}`, `the answer is no longer given as ${type.slice(0, 80)}`);
      else {
        if (content.parameters !== given.parameters) cmp.add("unknown", "response-media-type-parameters-changed", `${label} response ${code}`, `the answer as ${type.slice(0, 80)} was given with "${content.parameters.slice(0, 80)}" and is given with "${given.parameters.slice(0, 80)}"`);
        cmp.schema(content.schema, given.schema, "response", `${label} response ${code} ${type.slice(0, 80)}`);
      }
    }
    for (const type of newContent.keys()) if (!oldContent.has(type)) cmp.add("non-breaking", "response-media-type-added", `${label} response ${code}`, `the answer is given as ${type.slice(0, 80)} too`);
    // the headers of the answer: read by the client, so judged as its fields are
    const oldHeaders = headersOf(oldDoc, response, notOpened("response-header"));
    const newHeaders = headersOf(newDoc, next, notOpened("response-header"));
    for (const [name, header] of oldHeaders) {
      const at = `${label} response ${code} header ${name.slice(0, 80)}`;
      const given = newHeaders.get(name);
      if (!given) {
        cmp.add("breaking", "response-header-removed", at, `the header is gone from the answer${header.required === true ? "" : " (it was optional)"}`);
        continue;
      }
      if (header.required === true && given.required !== true) cmp.add("breaking", "response-header-became-optional", at, "the header was always sent and may now be left out");
      if (header.required !== true && given.required === true) cmp.add("non-breaking", "response-header-became-required", at, "the header was optional and is always sent");
      cmp.schema(parameterSchema(header), parameterSchema(given), "response", at);
    }
    for (const name of newHeaders.keys()) if (!oldHeaders.has(name)) cmp.add("non-breaking", "response-header-added", `${label} response ${code} header ${name.slice(0, 80)}`, "the header is new in the answer");
    if (!sameText(oldDoc, own(response, "links"), newDoc, own(next, "links"))) cmp.add("unknown", "links-not-compared", `${label} response ${code}`, "the links of the answer differ: where an answer leads next is not compared");
  }
  for (const status of after.keys()) {
    if (before.has(status)) continue;
    const code = status.slice(0, 12);
    if (success(status)) cmp.add("unknown", "response-success-added", label, `the answer ${code} is new: a client that reads only the old ones meets a success it does not know`);
    else cmp.add("non-breaking", "response-status-added", label, `the answer ${code} is new`);
  }

  if (!sameText(oldDoc, own(old.op, "callbacks"), newDoc, own(now.op, "callbacks"))) cmp.add("unknown", "callbacks-not-compared", label, "the callbacks of the operation differ: what the api calls back with is not compared");

  // who may call, and how often: said, not judged
  if (securityOf(oldDoc, old.op) !== securityOf(newDoc, now.op)) cmp.add("info", "security-changed", label, "what the operation asks of the caller's credentials changed");
  if (JSON.stringify(own(old.op, "x-borgo-limit") ?? null) !== JSON.stringify(own(now.op, "x-borgo-limit") ?? null)) cmp.add("info", "limit-changed", label, "the limit on how often it may be called changed");
}

// What `borgo openapi diff --json` prints: one object, with a version
export const DIFF_REPORT_VERSION = 1;

export type DiffReport = {
  version: typeof DIFF_REPORT_VERSION;
  // no change is breaking
  ok: boolean;
  counts: Record<ChangeClass, number>;
  changes: Change[];
};

export function diffReport(changes: readonly Change[]): DiffReport {
  const counts: Record<ChangeClass, number> = { breaking: 0, unknown: 0, "non-breaking": 0, info: 0 };
  for (const change of changes) counts[change.class]++;
  const order: ChangeClass[] = ["breaking", "unknown", "non-breaking", "info"];
  return {
    version: DIFF_REPORT_VERSION,
    ok: counts.breaking === 0,
    counts,
    changes: [...changes]
      .sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class))
      .map(({ class: cls, rule, where, message, operations }) => ({ class: cls, rule, where, message, ...(operations ? { operations: [...operations] } : {}) })),
  };
}

const unread = (file: string, why: string) => new BorgoError("BORGO_E5004", `borgo openapi diff: ${clean(file, 200)} ${why} [BORGO_E5004]`);

/** An OpenAPI 3.x document read from a file, JSON or YAML. Throws BORGO_E5004 for what is not one. */
export function readDocument(root: string, file: string, maxBytes = DIFF_LIMITS.bytes): Dict {
  const path = isAbsolute(file) ? file : join(root, file);
  let text: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw unread(file, "is not a file");
    if (stat.size > maxBytes) throw unread(file, `is ${stat.size} bytes, and a document is read up to ${maxBytes}`);
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof BorgoError) throw error;
    throw unread(file, "cannot be read");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    if (text.trimStart().startsWith("{")) throw unread(file, "does not parse as JSON");
    try {
      doc = Bun.YAML.parse(text);
    } catch {
      throw unread(file, "parses neither as JSON nor as YAML");
    }
  }
  if (!isObj(doc)) throw unread(file, "is not an OpenAPI document: it is not an object");
  const version = own(doc, "openapi");
  if (typeof version !== "string" || !/^3\./.test(version)) {
    throw unread(file, own(doc, "swagger") !== undefined ? "is a Swagger 2.0 document, and this reads OpenAPI 3.x" : 'is not an OpenAPI 3.x document: it has no "openapi": "3.…"');
  }
  return doc;
}

export const DIFF_USAGE = `usage: borgo openapi diff <old> [<new>] [--json] [--strict]

  Compares two OpenAPI 3.x documents, JSON or YAML, for a client written
  against the first. Without <new>, the second is this app's own document, as
  borgo openapi writes it now. Exit 0 with no breaking change, 1 with one
  (with --strict, also for a change it could not judge), 2 when a document
  cannot be read.`;

type Io = { out: (text: string) => void; err: (text: string) => void };

/** `borgo openapi diff`: the exit code. */
export function diffCommand(argv: readonly string[], root = process.cwd(), io: Io = { out: (text) => console.log(text), err: (text) => console.error(text) }): number {
  const files: string[] = [];
  let json = false;
  let strict = false;
  for (const arg of argv) {
    if (arg === "--json") json = true;
    else if (arg === "--strict") strict = true;
    else if (arg === "--debug" || arg === "--tailwind") continue;
    else if (arg === "--help" || arg === "-h") {
      io.out(DIFF_USAGE);
      return 0;
    } else if (arg.startsWith("-")) {
      io.err(`borgo openapi diff: unknown argument ${clean(arg, 80)}\n\n${DIFF_USAGE}`);
      return 2;
    } else files.push(arg);
  }
  if (files.length < 1 || files.length > 2) {
    io.err(`borgo openapi diff: ${files.length ? "two documents at most" : "name the document to compare with"}\n\n${DIFF_USAGE}`);
    return 2;
  }
  let before: Dict, after: Dict;
  try {
    before = readDocument(root, files[0]!);
    if (files[1] !== undefined) after = readDocument(root, files[1]);
    else {
      let text = "";
      if (openapiCommand([], root, (written) => (text += written)) !== 0) throw new BorgoError("BORGO_E5004", "borgo openapi diff: this app's own document could not be written, for the reason above [BORGO_E5004]");
      after = JSON.parse(text) as Dict;
    }
  } catch (error) {
    if (!(error instanceof BorgoError)) throw error;
    if (json) io.out(JSON.stringify({ version: DIFF_REPORT_VERSION, ok: false, error: error.message, code: error.code }, null, 2));
    io.err(error.message);
    return 2;
  }
  const report = diffReport(diffDocuments(before, after));
  const failed = !report.ok || (strict && report.counts.unknown > 0);
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return failed ? 1 : 0;
  }
  const lines = [`\n  ${banner("openapi diff")} ${c.dim(`${clean(files[0]!, 200)} ${g.arrow} ${files[1] === undefined ? "this app" : clean(files[1], 200)}`)}\n`];
  const mark: Record<ChangeClass, string> = { breaking: c.red(g.err), unknown: c.yellow("?"), "non-breaking": c.sage(g.ok), info: c.blue(g.dot) };
  for (const change of report.changes) {
    lines.push(`  ${mark[change.class]} ${change.where}`);
    lines.push(`      ${change.class === "breaking" ? change.message : c.dim(change.message)} ${c.dim(`[${change.rule}]`)}`);
    if (change.operations) {
      const shown = change.operations.slice(0, 6);
      lines.push(`      ${c.dim(`used by ${change.operations.length}: ${shown.join(", ")}${change.operations.length > shown.length ? ` and ${change.operations.length - shown.length} more` : ""}`)}`);
    }
  }
  if (report.changes.length) lines.push("");
  const { breaking, unknown, info } = report.counts;
  const summary = `${breaking} breaking, ${unknown} it could not judge, ${report.counts["non-breaking"]} non-breaking, ${info} informational`;
  lines.push(report.changes.length ? `  ${failed ? c.red(g.err) : c.sage(g.ok)} ${summary}\n` : `  ${c.sage(g.ok)} the two documents ask and answer the same\n`);
  io.out(lines.join("\n"));
  return failed ? 1 : 0;
}

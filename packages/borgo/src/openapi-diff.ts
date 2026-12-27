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

// incomplete: the comparison stopped there, and says nothing of what it did not read
export type ChangeClass = "breaking" | "incomplete" | "unknown" | "non-breaking" | "info";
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

// canon: the values of one schema written out to tell it from another;
// canonTotal: the same, across the run
export const DIFF_LIMITS = { bytes: 16 * 1024 * 1024, steps: 200_000, depth: 64, hops: 64, canon: 20_000, canonTotal: 2_000_000 };
// what one comparison may take of the clock, unless --timeout says another
export const DIFF_TIMEOUT_SECONDS = 30;
/** timeoutMs: the time one comparison may take; now: its clock, in milliseconds. */
export type CompareOptions = { timeoutMs?: number; now?: () => number };

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

// what says nothing of which values are taken
const ANNOTATIONS = new Set(["description", "title", "example", "examples", "deprecated", "externalDocs", "summary", "$comment", "xml"]);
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
// the keywords this comparison reads. Any other that differs between the two
// documents is "could not tell": a keyword passed over is a verdict nobody gave
const UNDERSTOOD = new Set([
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "anyOf",
  "pattern",
  "format",
  "multipleOf",
  "uniqueItems",
  "default",
  "readOnly",
  "writeOnly",
  "$defs",
  "definitions",
  "$schema",
  ...LOWER_BOUNDS,
  ...UPPER_BOUNDS,
  ...COMPOSITION,
]);
const tells = (key: string) => !ANNOTATIONS.has(key) && !key.startsWith("x-");
// the keywords whose value is data, not a schema: a name in it is a name,
// whatever keyword it is elsewhere - "title" in a const is a field of the value
const DATA_VALUED = new Set(["const", "default", "enum", "discriminator", "required", "dependentRequired", "example", "examples"]);
// nullable is a keyword of OpenAPI 3.0: from 3.1 on it is not one
const legacyOf = (root: Dict) => !/^3\.[1-9]/.test(String(own(root, "openapi") ?? ""));
const only = (o: Dict, keep: (key: string) => boolean): Dict => Object.fromEntries(Object.entries(o).filter(([k]) => keep(k)));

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

// the work of writing schemas out, counted across the run
// late: the clock says the comparison has had its time; expired: it did
type Budget = { left: number; spent: number; out: boolean; expired: boolean; late: () => boolean };

// A schema as one line, references followed, annotations left out, keys in
// order: two schemas with the same line take the same values. null when it
// is larger than this writes out. One for each document: what a reference
// names is written once and remembered, and so is a schema asked for twice
class Canon {
  private byNode = new WeakMap<object, string | null>();
  private byPointer = new Map<string, { text: string; cost: number }>();
  readonly legacy: boolean;

  constructor(
    private root: Dict,
    private budget: Budget,
  ) {
    this.legacy = legacyOf(root);
  }

  text(schema: unknown): string | null {
    const key = schema !== null && typeof schema === "object" ? schema : null;
    const held = key ? this.byNode.get(key) : undefined;
    if (held !== undefined) return held;
    const text = canonText(this.root, schema, this.budget, this.byPointer, this.legacy);
    if (key && !this.budget.out) this.byNode.set(key, text);
    return text;
  }

  // a value that is not a schema - webhooks, callbacks, a default: its first
  // `names` levels of keys are names, and none of them is left out
  data(value: unknown, names: number): string | null {
    return canonText(this.root, { "": value }, this.budget, this.byPointer, this.legacy, names + 1);
  }
}

function canonText(root: Dict, schema: unknown, budget: Budget, known: Map<string, { text: string; cost: number }>, legacy: boolean, names = 0): string | null {
  let left = DIFF_LIMITS.canon;
  let cycles = 0;
  const active: string[] = [];
  const write = (value: unknown, isSchema: boolean, named = 0): string => {
    if (--left < 0) throw new RangeError("too large");
    if (--budget.left < 0) {
      budget.out = true;
      throw new RangeError("too large");
    }
    if ((++budget.spent & 255) === 0 && budget.late()) {
      budget.out = true;
      budget.expired = true;
      throw new RangeError("out of time");
    }
    if (Array.isArray(value)) return `[${value.map((v) => write(v, isSchema, named)).join(",")}]`;
    if (!isObj(value)) return JSON.stringify(value) ?? "null";
    // keys that are names, of a webhook or a callback: every one is kept
    if (named > 0 && typeof own(value, "$ref") !== "string") {
      return `{${Object.keys(value)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${write(value[k], isSchema, named - 1)}`)
        .join(",")}}`;
    }
    if (typeof own(value, "$ref") === "string") {
      // what is written beside a reference (3.1) is part of what the schema takes
      const beside = only(value, (k) => k !== "$ref" && !(isSchema && !tells(k)));
      const wrap = (text: string) => (Object.keys(beside).length ? `{"$beside":${write(beside, isSchema)},"$ref":${text}}` : text);
      const r = resolve(root, value);
      if (r.external !== undefined) return wrap(`{"$external":${JSON.stringify(r.external)}}`);
      if (r.problem !== undefined || r.pointer === undefined) return wrap(`{"$unresolved":${JSON.stringify(own(value, "$ref"))}}`);
      // where the cycle returns to, counted from the outermost schema being written:
      // two schemas that close in different places are different texts, whatever their names
      const back = active.indexOf(r.pointer);
      if (back >= 0) {
        cycles++;
        return wrap(`{"$cycle":${back}}`);
      }
      // written before, and nothing in it leads back: the same text wherever it is met.
      // It costs this schema what it cost to write, and the run nothing
      const name = `${isSchema}\n${r.pointer}`;
      const held = known.get(name);
      if (held) {
        left -= held.cost;
        if (left < 0) throw new RangeError("too large");
        return wrap(held.text);
      }
      const leftBefore = left;
      const cyclesBefore = cycles;
      active.push(r.pointer);
      const text = write(r.node, isSchema);
      active.pop();
      if (cycles === cyclesBefore) known.set(name, { text, cost: leftBefore - left });
      return wrap(text);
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
        return `${JSON.stringify(k)}:${write(v, isSchema && !DATA_VALUED.has(k))}`;
      })
      .join(",")}}`;
  };
  try {
    return names > 0 ? write(schema, true, names) : write(normal(schema, legacy), true);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

// true takes everything and false nothing, as {} and {not: {}} do; nullable
// of 3.0 is "null" among the types of 3.1 - in a document of 3.0 (legacy)
// only: from 3.1 on nullable is a keyword like any other this does not read
function normal(schema: unknown, legacy: boolean): unknown {
  if (schema === true || schema === undefined) return {};
  if (schema === false) return { not: {} };
  if (!isObj(schema)) return {};
  if (legacy && own(schema, "nullable") === false) return normal(only(schema, (k) => k !== "nullable"), legacy);
  if (legacy && own(schema, "nullable") === true && own(schema, "type") !== undefined) {
    const { nullable: _nullable, ...rest } = schema;
    const type = rest.type;
    const list = Array.isArray(type) ? type : [type];
    return { ...rest, type: list.includes("null") ? type : [...list, "null"] };
  }
  if (Array.isArray(own(schema, "type")) && (schema.type as unknown[]).length === 1) return { ...schema, type: (schema.type as unknown[])[0] };
  return schema;
}

// the types a schema takes, as it writes them; null for any. A schema with
// properties and no type takes a string too: the type is not guessed from
// what stands beside it, and its fields are compared either way
function typesOf(schema: Dict): string[] | null {
  const type = own(schema, "type");
  if (typeof type === "string") return [type];
  if (Array.isArray(type)) return type.filter((t): t is string => typeof t === "string");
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
  steps = 0;
  private stopped = false;
  readonly budget: Budget;
  private composed = new WeakMap<object, WeakMap<object, boolean | null>>();
  private now: () => number;
  private deadline: number;
  private seconds: number;
  private canonOld: Canon;
  private canonNew: Canon;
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
    options: CompareOptions = {},
  ) {
    const timeoutMs = options.timeoutMs ?? DIFF_TIMEOUT_SECONDS * 1000;
    this.now = options.now ?? (() => performance.now());
    this.seconds = timeoutMs / 1000;
    this.deadline = this.now() + timeoutMs;
    this.budget = { left: DIFF_LIMITS.canonTotal, spent: 0, out: false, expired: false, late: () => this.now() > this.deadline };
    this.canonOld = new Canon(before, this.budget);
    this.canonNew = new Canon(after, this.budget);
  }

  // The clock ran out: said once, at the place reached, and nothing after it is read
  private timeUp(where: string): void {
    if (!this.stopped) this.add("incomplete", "out-of-time", where, `the comparison stopped after ${this.seconds} seconds (--timeout): what is left of the two documents was not compared`);
    this.stopped = true;
  }

  // two schemas, one of each document, take the same values; null when one
  // of them is larger than this writes out
  private same(old: unknown, now: unknown): boolean | null {
    const a = this.canonOld.text(old);
    const b = this.canonNew.text(now);
    return a === null || b === null ? null : a === b;
  }

  // The comparison could not go on here. Out of its budget for the run it
  // says so once and reads no further: what follows would be guesses
  private cut(rule: string, where: string): void {
    if (this.budget.expired) return this.timeUp(where);
    if (!this.budget.out) {
      this.add("incomplete", rule, where, `a schema here is larger than the ${DIFF_LIMITS.canon} values this comparison writes out to tell one from another: not compared`);
      return;
    }
    if (!this.stopped) this.add("incomplete", rule, where, `the comparison stopped: telling the schemas of the two documents apart took more than ${DIFF_LIMITS.canonTotal} steps, and what is left was not compared`);
    this.stopped = true;
  }

  // any two values of the documents differ; false also where the comparison was cut, which it says.
  // names: how many levels of keys are names and not keywords - 1 for webhooks and links, 2 for
  // callbacks, every level for a value that is data
  differ(old: unknown, now: unknown, where: string, names = 0): boolean {
    if (this.stopped) return false;
    const a = this.canonOld.data(old, names);
    const b = this.canonNew.data(now, names);
    if (a === null || b === null) this.cut("too-large", where);
    return a !== null && b !== null && a !== b;
  }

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
    if (this.budget.late()) return this.timeUp(where);
    if (++this.steps > DIFF_LIMITS.steps) {
      this.stopped = true;
      this.add("incomplete", `${dir}-too-large`, where, `the comparison stopped after ${DIFF_LIMITS.steps} steps: what is left of the two documents was not compared`);
      return;
    }
    if (depth > DIFF_LIMITS.depth) {
      this.add("incomplete", `${dir}-too-deep`, where, `nested deeper than ${DIFF_LIMITS.depth} levels: not compared below this point`);
      return;
    }
    // what is written beside a reference (3.1) narrows what it names
    const beside = (s: unknown) => (typeof own(s, "$ref") === "string" ? only(s as Dict, (k) => k !== "$ref" && tells(k)) : {});
    const oldBeside = beside(old);
    const newBeside = beside(now);
    if (Object.keys(oldBeside).length || Object.keys(newBeside).length) {
      const same = this.same(oldBeside, newBeside);
      if (same === null) this.cut(`${dir}-too-large`, where);
      else if (!same) {
        const names = [...new Set([...Object.keys(oldBeside), ...Object.keys(newBeside)])].sort().slice(0, 8).map((k) => k.slice(0, 40));
        this.add("unknown", `${dir}-reference-siblings`, where, `what is written beside a $ref (${names.join(", ")}) differs: this comparison reads what the reference names, and not the two together`);
      }
    }
    const a = resolve(this.before, old);
    const b = resolve(this.after, now);
    if (a.external !== undefined || b.external !== undefined) {
      if (a.external === b.external) {
        // the same on both sides, and still not read: said, so that "no change" is not taken for "compared"
        this.add("info", `${dir}-reference-not-opened`, where, `both documents name ${String(a.external).slice(0, 200)} here, outside the document: it is not opened, and what it names was not compared`);
        return;
      }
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
      this.compare(normal(a.node, this.canonOld.legacy) as Dict, normal(b.node, this.canonNew.legacy) as Dict, dir, where, depth);
    } finally {
      this.inside = outer;
    }
  }

  private compare(o: Dict, n: Dict, dir: Direction, where: string, depth: number): void {
    // a request does not carry what is readOnly, an answer what is writeOnly:
    // as a field of an object that is a field more or fewer (object, below)
    const flag = dir === "request" ? "readOnly" : "writeOnly";
    if ((own(o, flag) === true) !== (own(n, flag) === true)) this.add("unknown", `${dir}-read-write-only`, where, `${flag} changed on what is not a field of an object: what that means for a client this comparison does not say`);

    // what this does not reason about: the same on both sides, or "could not
    // tell". What stands beside it is compared either way
    const words = COMPOSITION.filter((k) => Object.hasOwn(o, k) || Object.hasOwn(n, k));
    if (words.length) {
      // asked once for a pair of schemas: a schema that 32 operations reach by one
      // reference is the same two texts each time, and they can be long
      let same = this.composed.get(o)?.get(n);
      if (same === undefined) {
        same = this.same(
          only(o, (k) => words.includes(k)),
          only(n, (k) => words.includes(k)),
        );
        if (!this.budget.out) {
          if (!this.composed.has(o)) this.composed.set(o, new WeakMap());
          this.composed.get(o)!.set(n, same);
        }
      }
      if (same === null) return this.cut(`${dir}-too-large`, where);
      if (!same) {
        this.add("unknown", `${dir}-composition`, where, `the schema is written with ${words.join(", ")} and is not the same on both sides: this comparison does not say whether a client still fits`);
        return;
      }
    }
    const oldUnion = Array.isArray(own(o, "anyOf"));
    const newUnion = Array.isArray(own(n, "anyOf"));
    if (oldUnion !== newUnion) {
      // A union on one side only: the other side, whole, is one alternative of it - but only
      // where nothing is written beside the union. A keyword beside it holds for every
      // alternative, and the two are then not of one shape to be compared
      const beside = Object.keys(oldUnion ? o : n).filter((k) => k !== "anyOf" && tells(k)).sort();
      if (beside.length) {
        this.add("unknown", `${dir}-union-siblings`, where, `an anyOf is written on one side only, with ${beside.slice(0, 8).map((k) => k.slice(0, 40)).join(", ")} beside it: this comparison does not say whether a client still fits`);
        return;
      }
    }
    if (oldUnion || newUnion) {
      this.union(o, n, dir, where, depth);
      // a union on one side only: the other, whole, was one alternative of it
      if (!oldUnion || !newUnion) return;
    }
    if (words.length || oldUnion) {
      o = only(o, (k) => k !== "anyOf" && !words.includes(k));
      n = only(n, (k) => k !== "anyOf" && !words.includes(k));
    }

    // a keyword this does not read, and that differs
    const listed = (s: Dict) => Array.isArray(own(s, "items"));
    const strange = [...new Set([...Object.keys(o), ...Object.keys(n)])].filter((k) => tells(k) && (!UNDERSTOOD.has(k) || (k === "items" && (listed(o) || listed(n))))).sort();
    const differing: string[] = [];
    for (const k of strange) {
      const same = this.same(only(o, (key) => key === k), only(n, (key) => key === k));
      if (same === null) return this.cut(`${dir}-too-large`, where);
      if (!same) differing.push(k.slice(0, 40));
    }
    if (differing.length) this.add("unknown", `${dir}-keyword-not-understood`, where, `${differing.slice(0, 8).join(", ")}${differing.length > 8 ? ` and ${differing.length - 8} more` : ""}: not the same on both sides, and not ${differing.length === 1 ? "a keyword" : "keywords"} this comparison reads`);

    // The value taken when none is sent. In a request it is what the server does for a client
    // that leaves the field out: the client's bytes are the same and the outcome is not. No
    // document says whether a client relied on it, so it is not a verdict: it is put to the
    // reader, and fails the comparison until they say. In an answer it is a note, and said
    if (Object.hasOwn(o, "default") || Object.hasOwn(n, "default")) {
      if (this.differ(own(o, "default"), own(n, "default"), where, Infinity) || Object.hasOwn(o, "default") !== Object.hasOwn(n, "default")) {
        if (dir === "request") this.add("unknown", "request-default-changed", where, "behaviour change: the default value changed, so a client that leaves this out is served another way than before - whether one relied on it is not in the documents");
        else this.add("info", `${dir}-default-changed`, where, "the default value changed: a client that relied on it gets another");
      }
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
      // through sets: a list of 95,000 values scanned once for each of its values was most of a minute
      const oldSet = new Set(oldEnum ?? []);
      const newSet = new Set(newEnum ?? []);
      const removed = oldEnum === null || newEnum === null ? [] : oldEnum.filter((v) => !newSet.has(v));
      const added = newEnum === null || oldEnum === null ? [] : newEnum.filter((v) => !oldSet.has(v));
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

    if ((own(o, "items") !== undefined || own(n, "items") !== undefined) && !listed(o) && !listed(n)) this.schema(own(o, "items"), own(n, "items"), dir, `${where}[]`, depth + 1);

    this.bounds(o, n, dir, where);
  }

  // anyOf as a set of alternatives: one more is wider, one fewer narrower
  private union(o: Dict, n: Dict, dir: Direction, where: string, depth: number): void {
    // a list of types is as many alternatives: borgo writes "string | number | null" as
    // anyOf [ { type: [string, number] }, { type: null } ], and "string | null" as type: [string, null]
    const apart = (legacy: boolean) => (v: unknown): unknown[] => {
      const plain = normal(v, legacy);
      if (!isObj(plain) || !Array.isArray(own(plain, "type")) || Object.keys(plain).some((k) => k !== "type" && tells(k))) return [v];
      return (plain.type as unknown[]).map((type) => ({ type }));
    };
    const variants = (s: Dict, legacy: boolean) => (Array.isArray(own(s, "anyOf")) ? (s.anyOf as unknown[]) : [s]).flatMap(apart(legacy));
    const olds = variants(o, this.canonOld.legacy).map((v) => ({ v, key: this.canonOld.text(v) }));
    const news = variants(n, this.canonNew.legacy).map((v) => ({ v, key: this.canonNew.text(v) }));
    if (olds.some((x) => x.key === null) || news.some((x) => x.key === null)) return this.cut(`${dir}-too-large`, where);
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
    const oldAll = dictOf(o, "properties");
    const newAll = dictOf(n, "properties");
    const required = (s: Dict) => new Set((Array.isArray(own(s, "required")) ? (s.required as unknown[]) : []).filter((r): r is string => typeof r === "string"));
    const oldReq = required(o);
    const newReq = required(n);
    // not part of what travels this way: readOnly in a request, writeOnly in an answer
    const flag = dir === "request" ? "readOnly" : "writeOnly";
    const apart = (root: Dict, props: Dict, req: Set<string>) => {
      for (const key of Object.keys(props)) {
        const raw = own(props, key);
        if (own(raw, flag) === true || own(resolve(root, raw).node, flag) === true) req.delete(key);
        else continue;
        delete props[key];
      }
    };
    const oldProps = { ...oldAll };
    const newProps = { ...newAll };
    apart(this.before, oldProps, oldReq);
    apart(this.after, newProps, newReq);
    const oldNames = new Set([...Object.keys(oldProps), ...oldReq]);
    const newNames = new Set([...Object.keys(newProps), ...newReq]);
    const name = (key: string) => JSON.stringify(key.slice(0, 80));
    const newClosed = own(n, "additionalProperties") === false;
    const oldClosed = own(o, "additionalProperties") === false;
    // the schema an object has for the fields it does not name: a field that
    // stops or starts being named was, or is, one of those
    const oldRest = own(o, "additionalProperties");
    const newRest = own(n, "additionalProperties");
    for (const key of [...new Set([...oldNames, ...newNames])].sort()) {
      const at = `${where}.${key.slice(0, 80)}`;
      if (!newNames.has(key)) {
        if (dir === "response") this.add("breaking", "response-property-removed", at, `the field ${name(key)} is gone from the answer${oldReq.has(key) ? "" : " (it was optional)"}`);
        else {
          this.add(newClosed ? "breaking" : "non-breaking", "request-property-removed", at, `the field ${name(key)} is no longer read${newClosed ? ", and the object takes no field it does not name" : ""}`);
          if (isObj(newRest)) this.schema(own(oldProps, key), newRest, dir, at, depth + 1);
        }
        continue;
      }
      if (!oldNames.has(key)) {
        if (dir === "response") {
          if (oldClosed) this.add("breaking", "response-property-added", at, `the field ${name(key)} is new in the answer of an object that carried no field it did not name`);
          else this.add("non-breaking", "response-property-added", at, `the field ${name(key)} is new in the answer`);
        } else if (newReq.has(key)) this.add("breaking", "request-property-required-added", at, `the field ${name(key)} is new and required`);
        else this.add("non-breaking", "request-property-added", at, `the field ${name(key)} is new and optional`);
        if (isObj(oldRest)) this.schema(oldRest, own(newProps, key), dir, at, depth + 1);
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
    else if (oldMore === false && newMore !== false) this.add(this.verdict(dir, "widened"), `${dir}-additional-properties-opened`, where, dir === "request" ? "the object takes fields it does not name, and did not" : "the object may carry fields it does not name, and could not");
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

type Content = Map<string, { schema: unknown; parameters: string; encoding: unknown }>;

// by media type without its parameters; the first of a type written twice is the one read
function contentOf(node: unknown): Content {
  const out: Content = new Map();
  for (const [type, value] of Object.entries(dictOf(node, "content"))) if (!out.has(mediaType(type))) out.set(mediaType(type), { schema: own(value, "schema"), parameters: mediaParameters(type), encoding: own(value, "encoding") });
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

// How a parameter is written on the wire, with the defaults OpenAPI gives
// each place: a client that writes ids=a,b is not one that writes ids=a&ids=b
const wireOf = (p: Dict): string => {
  const where = String(own(p, "in"));
  const style = typeof own(p, "style") === "string" ? own(p, "style") : where === "query" || where === "cookie" ? "form" : "simple";
  const explode = typeof own(p, "explode") === "boolean" ? own(p, "explode") : style === "form";
  const content = Object.keys(dictOf(p, "content"))[0];
  const carried = own(p, "schema") === undefined && content !== undefined ? `content ${mediaType(content)}` : "schema";
  return JSON.stringify([carried, style, explode, own(p, "allowReserved") === true, own(p, "allowEmptyValue") === true]);
};

// The ways to call an operation: each a set of schemes with their scopes, any
// one of them enough. None written is one way that asks nothing
type Ways = { ways: Map<string, Set<string>>[]; text: string; odd: boolean };
const securityOf = (root: Dict, operation: Dict): Ways => {
  const value = own(operation, "security") ?? own(root, "security") ?? [];
  const list = Array.isArray(value) ? value : [];
  const ways = list.filter(isObj).map(
    (entry) =>
      new Map(
        Object.keys(entry)
          .sort()
          .map((k) => [k, new Set(Array.isArray(own(entry, k)) ? (own(entry, k) as unknown[]).map(String) : [])]),
      ),
  );
  if (!ways.length) ways.push(new Map());
  const text = JSON.stringify([...new Set(ways.map((way) => JSON.stringify([...way].map(([k, scopes]) => [k, [...scopes].sort()]))))].sort());
  // the scopes of a scheme are a list of names: anything else is not read as "none asked"
  const scopes = (entry: Dict) => Object.values(entry).every((v) => Array.isArray(v) && v.every((scope) => typeof scope === "string"));
  return { ways, text, odd: !Array.isArray(value) || list.some((entry) => !isObj(entry) || !scopes(entry)) };
};
// a caller with the credentials of one way has what another asks
const allows = (asked: Map<string, Set<string>>, held: Map<string, Set<string>>) => [...asked].every(([scheme, scopes]) => held.has(scheme) && [...scopes].every((scope) => held.get(scheme)!.has(scope)));

/** The changes from one OpenAPI 3.x document to another, each classified for a client of the first. */
export function diffDocuments(before: unknown, after: unknown, options: CompareOptions = {}): Change[] {
  return compareDocuments(before, after, options).changes;
}

const kindOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "a list" : typeof v === "object" ? "an object" : `a ${typeof v}`);

/**
 * Where a document is not of OpenAPI's shape: a `paths`, a path item, an
 * operation, a body, a response, a content or a schema that is there and is
 * of another JSON type. null when it is. Such a place is not "nothing
 * there": the document is not one this can compare.
 */
export function shapeProblem(doc: Dict): string | null {
  const fail = (at: string, value: unknown, what: string): never => {
    throw new SyntaxError(`${at} is ${kindOf(value)}, and ${what}`);
  };
  const object = (value: unknown, at: string, what: string): Dict | null => {
    if (value === undefined) return null;
    if (!isObj(value)) return fail(at, value, `${what} is an object`);
    return value;
  };
  const listOf = (value: unknown, at: string, what: string): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return fail(at, value, `${what} is a list`);
    return value;
  };
  const ONE = ["items", "additionalProperties", "not", "if", "then", "else", "contains", "propertyNames", "unevaluatedProperties", "unevaluatedItems", "additionalItems"];
  const MANY = ["allOf", "anyOf", "oneOf", "prefixItems"];
  const NAMED = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
  const schema = (value: unknown, at: string, depth: number): void => {
    if (value === undefined || typeof value === "boolean") return;
    if (!isObj(value)) return fail(at, value, "a schema is an object, or true or false");
    // deeper than this the comparison does not read either, and says so itself
    if (depth > DIFF_LIMITS.depth * 2) return;
    for (const key of NAMED) for (const [name, inner] of Object.entries(object(own(value, key), `${at}.${key}`, key) ?? {})) schema(inner, `${at}.${key}.${name}`, depth + 1);
    for (const key of MANY) listOf(own(value, key), `${at}.${key}`, key).forEach((inner, i) => schema(inner, `${at}.${key}[${i}]`, depth + 1));
    for (const key of ONE) {
      const inner = own(value, key);
      if (key === "items" && Array.isArray(inner)) inner.forEach((one, i) => schema(one, `${at}.items[${i}]`, depth + 1));
      else schema(inner, `${at}.${key}`, depth + 1);
    }
  };
  const content = (holder: Dict, at: string): void => {
    for (const [type, media] of Object.entries(object(own(holder, "content"), `${at}.content`, "the content of a body") ?? {})) {
      const m = object(media, `${at}.content.${type}`, "a media type");
      if (m) schema(own(m, "schema"), `${at}.content.${type}.schema`, 0);
    }
  };
  const carrier = (value: unknown, at: string, what: string): void => {
    const p = object(value, at, what);
    if (!p || typeof own(p, "$ref") === "string") return;
    schema(own(p, "schema"), `${at}.schema`, 0);
    content(p, at);
  };
  const response = (value: unknown, at: string): void => {
    const r = object(value, at, "a response");
    if (!r || typeof own(r, "$ref") === "string") return;
    content(r, at);
    for (const [name, header] of Object.entries(object(own(r, "headers"), `${at}.headers`, "the headers of a response") ?? {})) carrier(header, `${at}.headers.${name}`, "a header");
  };
  const body = (value: unknown, at: string): void => {
    const b = object(value, at, "a request body");
    if (b && typeof own(b, "$ref") !== "string") content(b, at);
  };
  const parameters = (value: unknown, at: string): void => listOf(value, at, "the parameters").forEach((p, i) => carrier(p, `${at}[${i}]`, "a parameter"));
  const item = (value: unknown, at: string): void => {
    const it = object(value, at, "a path item");
    if (!it) return;
    parameters(own(it, "parameters"), `${at}.parameters`);
    for (const method of METHODS) {
      const op = object(own(it, method), `${at}.${method}`, "an operation");
      if (!op) continue;
      parameters(own(op, "parameters"), `${at}.${method}.parameters`);
      body(own(op, "requestBody"), `${at}.${method}.requestBody`);
      for (const [status, r] of Object.entries(object(own(op, "responses"), `${at}.${method}.responses`, "the responses of an operation") ?? {})) response(r, `${at}.${method}.responses.${status}`);
    }
  };
  try {
    for (const [path, value] of Object.entries(object(own(doc, "paths"), "paths", "the paths of a document") ?? {})) item(value, `paths.${path}`);
    const components = object(own(doc, "components"), "components", "the components of a document") ?? {};
    const each = (key: string, read: (value: unknown, at: string) => void) => {
      for (const [name, value] of Object.entries(object(own(components, key), `components.${key}`, `components.${key}`) ?? {})) read(value, `components.${key}.${name}`);
    };
    each("schemas", (value, at) => schema(value, at, 0));
    each("responses", response);
    each("requestBodies", body);
    each("parameters", (value, at) => carrier(value, at, "a parameter"));
    each("headers", (value, at) => carrier(value, at, "a header"));
    each("pathItems", item);
    return null;
  } catch (error) {
    if (error instanceof SyntaxError) return clean(error.message, 300);
    if (error instanceof RangeError) return "is nested deeper than this reads";
    throw error;
  }
}

/**
 * The same, with whether the comparison read both documents to the end.
 * `complete: false` is not a verdict: a change of class "incomplete" says
 * where it stopped. steps and canonSteps are the work it took.
 */
export function compareDocuments(before: unknown, after: unknown, options: CompareOptions = {}): { changes: Change[]; complete: boolean; steps: number; canonSteps: number } {
  const oldDoc = isObj(before) ? before : {};
  const newDoc = isObj(after) ? after : {};
  // a document of another shape is not read as an empty one: nothing of the pair is compared
  for (const [side, doc] of [["the old document", oldDoc], ["the new document", newDoc]] as const) {
    const problem = shapeProblem(doc);
    if (problem !== null) return { changes: [{ class: "incomplete", rule: "not-a-document", where: clean(problem.split(" is ")[0]!), message: clean(`${side} is not of OpenAPI's shape: ${problem}. Nothing was compared`) }], complete: false, steps: 0, canonSteps: 0 };
  }
  const cmp = new Comparison(oldDoc, newDoc, options);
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
  // what a path item writes beside its $ref (3.1) is part of it; a field in both places is
  // one the document does not settle: kept here, and said where the two documents differ
  const twice = new WeakMap<Dict, string[]>();
  const itemOf = (root: Dict, raw: unknown, path: string, quiet = false): Dict | null => {
    const r = resolve(root, raw);
    if (r.external !== undefined || r.problem !== undefined) {
      if (!quiet) cmp.add("unknown", "path-reference", path, `the path is a reference that ${r.external !== undefined ? "leaves the document, and is not opened" : "could not be followed"}: its operations were not compared`);
      return null;
    }
    const named = isObj(r.node) ? r.node : {};
    if (!isObj(raw) || typeof own(raw, "$ref") !== "string") return named;
    const beside = only(raw, (k) => k !== "$ref" && tells(k));
    if (!Object.keys(beside).length) return named;
    const merged = { ...named, ...beside };
    twice.set(merged, Object.keys(beside).filter((k) => Object.hasOwn(named, k)).sort());
    return merged;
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
      // gone is gone, whatever it was: also a path that was a reference this could not follow
      const oldItem = itemOf(oldDoc, old.item, old.path, true);
      if (oldItem && operationsOf(oldItem).length) cmp.add("breaking", "path-removed", old.path, `the path is gone, with ${operationsOf(oldItem).map((m) => m.toUpperCase()).join(", ")}`);
      else cmp.add("breaking", "path-removed", old.path, "the path is gone");
    }
    for (const now of leftNew) cmp.add("non-breaking", "path-added", now.path, "the path is new");
    for (const [old, now] of pairs) {
      const oldItem = itemOf(oldDoc, old.item, old.path);
      const newItem = itemOf(newDoc, now.item, now.path);
      if (!oldItem || !newItem) continue;
      const both = [...new Set([...(twice.get(oldItem) ?? []), ...(twice.get(newItem) ?? [])])];
      if (both.length && cmp.differ(old.item, now.item, old.path)) {
        cmp.add("unknown", "path-reference-siblings", old.path, `the path is a $ref with ${both.slice(0, 8).map((k) => k.slice(0, 40)).join(", ")} written beside it and in what it names: which of the two is the path's the document does not say`);
      }
      if (cmp.differ(own(oldItem, "servers"), own(newItem, "servers"), old.path)) cmp.add("info", "servers-changed", old.path, "the servers of the path changed: where it is called is not compared");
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
  if (cmp.differ(own(oldDoc, "webhooks"), own(newDoc, "webhooks"), "webhooks", 1)) cmp.add("unknown", "webhooks-not-compared", "webhooks", "the webhooks differ: what the api sends of its own accord is not compared");
  if (cmp.differ(own(oldDoc, "servers"), own(newDoc, "servers"), "servers")) cmp.add("info", "servers-changed", "servers", "the servers of the document changed: where the api is called is not compared");

  // how a credential is presented, for the schemes the old document asks for
  const used = new Set<string>();
  const asks = (holder: unknown) => {
    const list = own(holder, "security");
    for (const entry of Array.isArray(list) ? list : []) for (const name of isObj(entry) ? Object.keys(entry) : []) used.add(name);
  };
  asks(oldDoc);
  for (const list of oldPaths.values()) {
    for (const { item } of list) {
      const node = resolve(oldDoc, item).node;
      for (const method of METHODS) asks(own(node, method));
    }
  }
  const oldSchemes = dictOf(own(oldDoc, "components"), "securitySchemes");
  const newSchemes = dictOf(own(newDoc, "components"), "securitySchemes");
  for (const name of Object.keys(oldSchemes).sort()) {
    if (!used.has(name) || !Object.hasOwn(newSchemes, name)) continue;
    const a = resolve(oldDoc, own(oldSchemes, name)).node;
    const b = resolve(newDoc, own(newSchemes, name)).node;
    const at = `#/components/securitySchemes/${name.slice(0, 80)}`;
    if (!cmp.differ(a, b, at)) continue;
    const word = (s: unknown, key: string) => (typeof own(s, key) === "string" ? (own(s, key) as string) : "");
    const shape = (s: unknown) => JSON.stringify([word(s, "type"), word(s, "in"), word(s, "scheme").toLowerCase(), word(s, "in") === "header" ? word(s, "name").toLowerCase() : word(s, "name")]);
    if (shape(a) !== shape(b)) cmp.add("breaking", "security-scheme-changed", at, "the credential is presented another way: its type, its place or its name changed");
    else cmp.add("unknown", "security-scheme-changed", at, "the scheme changed in what this comparison does not read: its flows, its addresses, its format");
  }
  const changes = cmp.grouped();
  return { changes, complete: !changes.some((change) => change.class === "incomplete"), steps: cmp.steps, canonSteps: cmp.budget.spent };
}

type Side = { path: string; item: Dict; op: Dict };

function operation(cmp: Comparison, oldDoc: Dict, newDoc: Dict, label: string, old: Side, now: Side): void {
  const notOpened = (what: string) => (message: string) => cmp.add("unknown", `${what}-reference`, label, message);

  // parameters
  cmp.newScope();
  const oldParams = parametersOf(oldDoc, old.path, old.item, old.op, notOpened("parameter"));
  const newParams = parametersOf(newDoc, now.path, now.item, now.op, notOpened("parameter"));
  const said = (p: Dict) => `${String(p.in)} parameter ${JSON.stringify(String(p.name).slice(0, 80))}`;
  // the same name in another place - a query parameter that became a header:
  // a client that sends it where it was is no longer heard there
  const moved = new Map<string, string>();
  const named = (p: Dict, q: Dict) => (p.in === "header" || q.in === "header" ? String(p.name).toLowerCase() === String(q.name).toLowerCase() : p.name === q.name);
  for (const [key, q] of newParams) {
    if (oldParams.has(key) || key.startsWith("path:") || q.in === "path") continue;
    const from = [...oldParams].find(([k, p]) => !newParams.has(k) && !k.startsWith("path:") && p.in !== "path" && p.in !== q.in && named(p, q) && ![...moved.values()].includes(k));
    if (from) moved.set(key, from[0]);
  }
  for (const [key, p] of newParams) {
    if (oldParams.has(key) || key.startsWith("path:") || moved.has(key)) continue;
    if (p.required === true) cmp.add("breaking", "parameter-required-added", label, `the ${said(p)} is new and required`);
    else cmp.add("non-breaking", "parameter-added", label, `the ${said(p)} is new and optional`);
  }
  for (const [key, p] of oldParams) {
    const to = [...moved].find(([, from]) => from === key)?.[0];
    const q = newParams.get(to ?? key);
    if (!q) {
      if (!key.startsWith("path:")) cmp.add("non-breaking", "parameter-removed", label, `the ${said(p)} is no longer read`);
      continue;
    }
    if (to !== undefined) {
      const must = p.required === true || q.required === true;
      cmp.add(must ? "breaking" : "unknown", "parameter-moved", label, `the ${said(p)} is now a ${String(q.in).slice(0, 20)} parameter${must ? "" : ": it was optional and is optional, and a client that sends it where it was is no longer heard"}`);
    } else if (wireOf(p) !== wireOf(q)) cmp.add("unknown", "parameter-serialization-changed", label, `the ${said(p)} is written another way on the wire (style, explode, allowReserved, allowEmptyValue, or schema against content)`);
    if (p.in !== "path" && to === undefined) {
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
    // a body of application/json is one of */*, and of application/*
    const widened = new Set<string>();
    for (const [type, content] of before) {
      let next = after.get(type);
      if (!next) {
        const wider = [type.replace(/\/.*$/, "/*"), "*/*"].find((w) => w !== type && after.has(w) && !before.has(w));
        if (wider !== undefined) {
          next = after.get(wider);
          widened.add(wider);
          cmp.add("non-breaking", "request-media-type-widened", label, `a body of ${type.slice(0, 80)} is now read as ${wider.slice(0, 80)}`);
        }
      }
      if (!next) cmp.add("breaking", "request-media-type-removed", label, `a body of ${type.slice(0, 80)} is no longer read`);
      else {
        if (cmp.differ(content.encoding, next.encoding, label, 1)) cmp.add("unknown", "request-encoding-changed", label, `how the parts of a body of ${type.slice(0, 80)} are encoded changed`);
        if (content.parameters !== next.parameters) cmp.add("unknown", "request-media-type-parameters-changed", label, `a body of ${type.slice(0, 80)} was read with "${content.parameters.slice(0, 80)}" and is read with "${next.parameters.slice(0, 80)}"`);
        cmp.schema(content.schema, next.schema, "request", `${label} request ${type.slice(0, 80)}`);
      }
    }
    for (const type of after.keys()) if (!before.has(type) && !widened.has(type)) cmp.add("non-breaking", "request-media-type-added", label, `a body of ${type.slice(0, 80)} is read too`);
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
  const redirect = (status: string) => status.startsWith("3");
  const wroteSuccess = (answers: Map<string, Dict>) => [...answers.keys()].some(success);
  const before = responses(oldDoc, old.op);
  const after = responses(newDoc, now.op);
  // 2XX that became 200 and 201: each is an answer the old document already gave
  const narrowed = new Set<string>();
  for (const [status, response] of before) {
    const code = status.slice(0, 12);
    const next = after.get(status);
    if (next) {
      answer(code, response, next);
      continue;
    }
    const range = /^([1-5])XX$/.exec(status);
    const within = range ? [...after.keys()].filter((s) => /^[1-5][0-9][0-9]$/.test(s) && s[0] === range[1] && !before.has(s)) : [];
    if (within.length) {
      cmp.add("non-breaking", "response-status-narrowed", label, `the answers ${code} are now ${within.join(", ")}`);
      for (const s of within) {
        narrowed.add(s);
        answer(s, response, after.get(s)!);
      }
    } else if (success(status)) cmp.add("breaking", "response-success-removed", label, `the answer ${code} is gone`);
    // default stands for every status not written: where no success was written, it was the success
    else if (status === "DEFAULT" && !wroteSuccess(before)) cmp.add("breaking", "response-success-removed", label, "the answer default is gone, and it was the only one written for a success");
    // a redirect is neither: a client that followed it, or read its Location, has lost a step
    else if (redirect(status)) cmp.add("unknown", "response-redirect-removed", label, `the answer ${code} is gone: a client that followed it no longer gets it`);
    // an error a client was told of and no longer meets: its handling of it is dead code, and nothing it does fails
    else cmp.add("non-breaking", "response-status-removed", label, `the answer ${code} is no longer given`);
  }
  function answer(code: string, response: Dict, next: Dict): void {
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
      // a header is written simple and not exploded unless it says otherwise: a client that splits a,b is not one that reads a=1,b=2
      if (wireOf(header) !== wireOf(given)) cmp.add("unknown", "response-header-serialization-changed", at, "the header is written another way on the wire (style, explode, or schema against content): whether a client still reads it this comparison does not say");
      cmp.schema(parameterSchema(header), parameterSchema(given), "response", at);
    }
    for (const name of newHeaders.keys()) if (!oldHeaders.has(name)) cmp.add("non-breaking", "response-header-added", `${label} response ${code} header ${name.slice(0, 80)}`, "the header is new in the answer");
    if (cmp.differ(own(response, "links"), own(next, "links"), `${label} response ${code}`, 1)) cmp.add("unknown", "links-not-compared", `${label} response ${code}`, "the links of the answer differ: where an answer leads next is not compared");
  }
  for (const status of after.keys()) {
    if (before.has(status) || narrowed.has(status)) continue;
    const code = status.slice(0, 12);
    if (success(status)) cmp.add("unknown", "response-success-added", label, `the answer ${code} is new: a client that reads only the old ones meets a success it does not know`);
    else if (status === "DEFAULT" && !wroteSuccess(after)) cmp.add("unknown", "response-success-added", label, "the answer default is new, and no success is written beside it: it stands for the success too");
    else if (redirect(status)) cmp.add("unknown", "response-redirect-added", label, `the answer ${code} is new: a client that does not follow a redirect meets an answer that is neither its success nor an error`);
    else cmp.add("non-breaking", "response-status-added", label, `the answer ${code} is new`);
  }

  if (cmp.differ(own(old.op, "callbacks"), own(now.op, "callbacks"), label, 2)) cmp.add("unknown", "callbacks-not-compared", label, "the callbacks of the operation differ: what the api calls back with is not compared");

  // who may call: a client that could call and no longer can is broken;
  // one more way in, or one fewer thing asked, is said
  const could = securityOf(oldDoc, old.op);
  const can = securityOf(newDoc, now.op);
  if (could.odd || can.odd) {
    if (cmp.differ(own(old.op, "security") ?? own(oldDoc, "security"), own(now.op, "security") ?? own(newDoc, "security"), label, Infinity)) cmp.add("unknown", "security-changed", label, "what the operation asks of the caller's credentials changed, and is not written as OpenAPI writes it");
  } else if (could.ways.some((held) => !can.ways.some((asked) => allows(asked, held)))) cmp.add("breaking", "security-tightened", label, "a caller the old document let in is no longer let in: a credential or a scope is asked that was not");
  else if (could.text !== can.text) cmp.add("info", "security-changed", label, "what the operation asks of the caller's credentials changed, and asks no more than it did");
  // the names a generated client is written with, and where it calls: said, not judged
  if (JSON.stringify(own(old.op, "operationId") ?? null) !== JSON.stringify(own(now.op, "operationId") ?? null)) cmp.add("info", "operation-id-changed", label, "the operationId changed: a generated client names its method after it");
  if (cmp.differ(own(old.op, "servers"), own(now.op, "servers"), label)) cmp.add("info", "servers-changed", label, "the servers of the operation changed: where it is called is not compared");
  if (JSON.stringify(own(old.op, "x-borgo-limit") ?? null) !== JSON.stringify(own(now.op, "x-borgo-limit") ?? null)) cmp.add("info", "limit-changed", label, "the limit on how often it may be called changed");
}

// What `borgo openapi diff --json` prints: one object, with a version
export const DIFF_REPORT_VERSION = 1;

export type DiffReport = {
  version: typeof DIFF_REPORT_VERSION;
  // the comparison read both documents to the end, no change is breaking,
  // and none is one it could not judge - unless those were allowed
  ok: boolean;
  // false: it stopped at a bound, and says where in a change of class "incomplete"
  complete: boolean;
  counts: Record<ChangeClass, number>;
  changes: Change[];
};

export function diffReport(changes: readonly Change[], { allowUnknown = false }: { allowUnknown?: boolean } = {}): DiffReport {
  const counts: Record<ChangeClass, number> = { breaking: 0, incomplete: 0, unknown: 0, "non-breaking": 0, info: 0 };
  for (const change of changes) counts[change.class]++;
  const order: ChangeClass[] = ["incomplete", "breaking", "unknown", "non-breaking", "info"];
  const complete = counts.incomplete === 0;
  return {
    version: DIFF_REPORT_VERSION,
    ok: complete && counts.breaking === 0 && (allowUnknown || counts.unknown === 0),
    complete,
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
    // JSON.parse keeps the last of two keys of one name, without a word: a contract is not read so
    const twice = duplicateKey(text);
    if (twice !== null) throw unread(file, `does not say one thing: the key ${clean(JSON.stringify(twice), 80)} is written twice in one object`);
  } catch (error) {
    if (error instanceof BorgoError) throw error;
    if (text.trimStart().startsWith("{")) throw unread(file, "does not parse as JSON");
    try {
      doc = Bun.YAML.parse(text);
    } catch {
      throw unread(file, "parses neither as JSON nor as YAML");
    }
    // the YAML reader keeps the last of two keys of one name, as the JSON one does
    const twice = yamlDuplicateKey(text);
    if (twice?.unread) throw unread(file, `holds flow collections nested more than 256 deep (line ${twice.line}): whether a key is written twice in them is not read`);
    if (twice) throw unread(file, `does not say one thing: the key ${clean(JSON.stringify(twice.key), 80)} is written twice in one mapping (the second at line ${twice.line})`);
  }
  if (!isObj(doc)) throw unread(file, "is not an OpenAPI document: it is not an object");
  // YAML reads an unquoted 3.1 as a number
  const written = own(doc, "openapi");
  const version = typeof written === "number" ? String(written) : written;
  if (typeof version !== "string" || !/^3(\.|$)/.test(version)) {
    throw unread(file, own(doc, "swagger") !== undefined ? "is a Swagger 2.0 document, and this reads OpenAPI 3.x" : 'is not an OpenAPI 3.x document: it has no "openapi": "3.…"');
  }
  const problem = shapeProblem(doc);
  if (problem !== null) throw unread(file, `is not of OpenAPI's shape: ${problem}`);
  return doc;
}

/**
 * The first key written twice in one object of a JSON text, or null. The
 * text has parsed, so this only walks it: braces, brackets and strings.
 */
export function duplicateKey(text: string): string | null {
  // one entry for each open object or list: the keys seen, or null for a list
  const open: (Set<string> | null)[] = [];
  let keyNext = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x7b) {
      open.push(new Set());
      keyNext = true;
    } else if (ch === 0x5b) {
      open.push(null);
      keyNext = false;
    } else if (ch === 0x7d || ch === 0x5d) {
      open.pop();
      keyNext = false;
    } else if (ch === 0x2c) keyNext = open.length > 0 && open[open.length - 1] !== null;
    else if (ch === 0x3a) keyNext = false;
    else if (ch === 0x22) {
      const start = i;
      for (i++; i < text.length && text.charCodeAt(i) !== 0x22; i++) if (text.charCodeAt(i) === 0x5c) i++;
      const keys = open[open.length - 1];
      if (!keyNext || !keys) continue;
      // as written and as read: "p\u0061ths" is "paths"
      const key = JSON.parse(text.slice(start, i + 1)) as string;
      if (keys.has(key)) return key;
      keys.add(key);
    }
  }
  return null;
}

/**
 * The first key written twice in one mapping of a YAML text, with its line,
 * or null. The text has parsed as YAML, so this does not judge it: it walks
 * the block mappings by their indentation and the flow ones ({ }) by their
 * braces, and passes over what is text - a block scalar, a quoted scalar,
 * a comment. A key is compared as the text it reads to, so 200 and "200"
 * are one key, as they are one name in the document that comes out. The
 * merge key << may be written more than once. Not read: a key written with
 * the ? form, and a key that is itself a mapping or a list - neither is a
 * name OpenAPI has.
 */
export function yamlDuplicateKey(text: string): { key: string; line: number; unread?: true } | null {
  const lines: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 0x0a) lines.push(i + 1);
  const lineOf = (at: number) => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const space = (ch: string | undefined) => ch === " " || ch === "\t";
  const ends = (ch: string | undefined) => ch === undefined || ch === "\n" || ch === "\r";
  // a quoted scalar from its opening quote: the text it reads to, and where it ends (after the closing quote)
  const quoted = (at: number): { value: string; end: number } => {
    const quote = text[at]!;
    let value = "";
    let i = at + 1;
    for (; i < text.length; i++) {
      const ch = text[i]!;
      if (quote === "'") {
        if (ch !== "'") value += ch;
        else if (text[i + 1] === "'") {
          value += "'";
          i++;
        } else break;
      } else if (ch === "\\") {
        const next = text[i + 1] ?? "";
        const hex = next === "x" ? 2 : next === "u" ? 4 : next === "U" ? 8 : 0;
        if (hex) {
          const code = Number.parseInt(text.slice(i + 2, i + 2 + hex), 16);
          value += Number.isNaN(code) || code > 0x10ffff ? "" : String.fromCodePoint(code);
          i += 1 + hex;
        } else {
          value += ({ n: "\n", t: "\t", r: "\r", "0": "\0", " ": " ", "/": "/" } as Record<string, string>)[next] ?? next;
          i++;
        }
      } else if (ch === '"') break;
      else value += ch;
    }
    return { value, end: i + 1 };
  };
  // the properties before a node - an anchor, a tag - are not of its text
  const properties = (at: number): number => {
    for (;;) {
      if (text[at] !== "&" && text[at] !== "!") return at;
      while (!space(text[at]) && !ends(text[at])) at++;
      while (space(text[at])) at++;
    }
  };
  const blanks = (at: number): number => {
    for (;;) {
      while (at < text.length && (space(text[at]) || text[at] === "\n" || text[at] === "\r")) at++;
      // a comment begins at a # that starts a line or follows a blank
      if (text[at] === "#" && (at === 0 || space(text[at - 1]) || text[at - 1] === "\n")) while (!ends(text[at])) at++;
      else return at;
    }
  };
  let found: { key: string; line: number; unread?: true } | null = null;
  const seen = (keys: Set<string>, key: string, at: number) => {
    if (key === "<<") return;
    if (keys.has(key)) found ??= { key, line: lineOf(at) + 1 };
    keys.add(key);
  };
  // A flow collection from its { or [: where it ends. Bounded by the text: each step moves on
  const flow = (start: number, depth = 0): number => {
    // deeper than a document is read: not looked into, and said, since a key twice may be below
    if (depth > 256) {
      found ??= { key: "", line: lineOf(start) + 1, unread: true };
      return text.length;
    }
    const map = text[start] === "{";
    const close = map ? "}" : "]";
    const keys = new Set<string>();
    // a node of a flow collection: its text when it is a scalar, null when it is a collection
    const node = (at: number): { value: string | null; end: number } => {
      at = properties(at);
      const ch = text[at];
      if (ch === "{" || ch === "[") return { value: null, end: flow(at, depth + 1) };
      if (ch === '"' || ch === "'") return quoted(at);
      let i = at;
      for (; i < text.length; i++) {
        const c = text[i]!;
        if (c === "," || c === "}" || c === "]") break;
        if (c === ":" && (space(text[i + 1]) || ends(text[i + 1]) || text[i + 1] === "," || text[i + 1] === "}" || text[i + 1] === "]")) break;
        if (c === "#" && space(text[i - 1])) break;
      }
      return { value: text.slice(at, i).trim().replace(/\s*\r?\n\s*/g, " "), end: i };
    };
    let at = start + 1;
    while (at < text.length) {
      at = blanks(at);
      if (text[at] === close) return at + 1;
      if (text[at] === ",") {
        at++;
        continue;
      }
      const from = at;
      const key = node(at);
      at = blanks(key.end);
      if (text[at] === ":") {
        at = blanks(at + 1);
        if (text[at] !== "," && text[at] !== close) at = node(at).end;
      }
      // in a list, a: 1 is a mapping of its own, of one key
      if (map && key.value !== null) seen(keys, key.value, from);
      if (at <= from) at = from + 1;
    }
    return at;
  };

  // the block mappings open at this line: the column their keys are written at, and the keys seen
  const open: { indent: number; keys: Set<string> }[] = [];
  let li = 0;
  // go on at the line after the one a text or a flow collection ended on: what follows it there is a comment
  const after = (end: number) => {
    li = lineOf(Math.max(0, Math.min(end, text.length) - 1)) + 1;
  };
  while (li < lines.length && !found) {
    const start = lines[li]!;
    const stop = li + 1 < lines.length ? lines[li + 1]! : text.length;
    let at = start;
    while (text[at] === " ") at++;
    li++;
    if (at >= stop || ends(text[at]) || text[at] === "#" || text[at] === "%") continue;
    if ((text.startsWith("---", start) || text.startsWith("...", start)) && (space(text[start + 3]) || ends(text[start + 3]))) {
      open.length = 0;
      continue;
    }
    // the items of a list: each - opens what follows it at its own column
    let parent = at - start - 1;
    while (text[at] === "-" && (space(text[at + 1]) || ends(text[at + 1]))) {
      const column = at - start;
      while (open.length && open[open.length - 1]!.indent > column) open.pop();
      parent = column;
      at++;
      while (text[at] === " ") at++;
    }
    if (ends(text[at]) || text[at] === "#") continue;
    const column = at - start;
    // what stands here: a key and its value, or a value alone
    let key: string | null = null;
    let value = at;
    const begin = properties(at);
    if (text[begin] === "{" || text[begin] === "[") {
      after(flow(begin));
      continue;
    }
    if (text[begin] === '"' || text[begin] === "'") {
      const q = quoted(begin);
      let i = q.end;
      while (space(text[i])) i++;
      if (text[i] === ":" && (space(text[i + 1]) || ends(text[i + 1])) && lineOf(q.end - 1) === li - 1) {
        key = q.value;
        value = i + 1;
      } else {
        // a text alone, perhaps over several lines
        after(q.end);
        continue;
      }
    } else if (text[begin] === "?" && (space(text[begin + 1]) || ends(text[begin + 1]))) continue;
    else if ((text[begin] === "|" || text[begin] === ">") && /^[|>][-+0-9]*\s*(#.*)?$/.test(text.slice(begin, stop).trimEnd())) {
      // a block text as an item of a list: its lines are more indented than the -
      while (li < lines.length) {
        let i = lines[li]!;
        while (text[i] === " ") i++;
        if (!ends(text[i]) && i - lines[li]! <= parent) break;
        li++;
      }
      continue;
    } else {
      for (let i = begin; i < stop; i++) {
        const c = text[i]!;
        if (c === "#" && space(text[i - 1])) break;
        if (c === ":" && (space(text[i + 1]) || ends(text[i + 1]))) {
          key = text.slice(begin, i).trim();
          value = i + 1;
          break;
        }
      }
      if (key === null) continue;
    }
    while (open.length && open[open.length - 1]!.indent > column) open.pop();
    if (!open.length || open[open.length - 1]!.indent < column) open.push({ indent: column, keys: new Set() });
    seen(open[open.length - 1]!.keys, key, begin);
    // the value, where it is written on the key's line
    while (space(text[value])) value++;
    value = properties(value);
    const ch = text[value];
    if (ch === "{" || ch === "[") after(flow(value));
    else if (ch === '"' || ch === "'") after(quoted(value).end);
    else if ((ch === "|" || ch === ">") && /^[|>][-+0-9]*\s*(#.*)?$/.test(text.slice(value, stop).trimEnd())) {
      // a block text: every line more indented than the key, and the empty ones between
      while (li < lines.length) {
        let i = lines[li]!;
        while (text[i] === " ") i++;
        if (!ends(text[i]) && i - lines[li]! <= column) break;
        li++;
      }
    }
  }
  return found;
}

export const DIFF_USAGE = `usage: borgo openapi diff <old> [<new>] [--json] [--allow-unknown] [--timeout <seconds>]

  Compares two OpenAPI 3.x documents, JSON or YAML, for a client written
  against the first. Without <new>, the second is this app's own document, as
  borgo openapi writes it now.

  Exit 0: nothing changed, or nothing a client of the first would feel.
  Exit 1: a breaking change, or a change it could not judge
          (--allow-unknown: only a breaking change).
  Exit 2: a document cannot be read or is not of OpenAPI's shape, or the
          comparison stopped at one of its bounds before the end - its steps,
          its depth, or its time (--timeout <seconds>, ${DIFF_TIMEOUT_SECONDS} unless given) - with any
          flag: that is not a verdict.`;

type Io = { out: (text: string) => void; err: (text: string) => void };

/** `borgo openapi diff`: the exit code. */
export function diffCommand(argv: readonly string[], root = process.cwd(), io: Io = { out: (text) => console.log(text), err: (text) => console.error(text) }): number {
  const files: string[] = [];
  const json = argv.includes("--json");
  let allowUnknown = false;
  let seconds = DIFF_TIMEOUT_SECONDS;
  // arguments it cannot read: said on the error stream, and with --json as an object too
  const usage = (message: string): number => {
    if (json) io.out(JSON.stringify({ version: DIFF_REPORT_VERSION, ok: false, error: `borgo openapi diff: ${message}` }, null, 2));
    io.err(`borgo openapi diff: ${message}\n\n${DIFF_USAGE}`);
    return 2;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") continue;
    else if (arg === "--allow-unknown") allowUnknown = true;
    else if (arg === "--timeout") {
      const value = argv[++i];
      seconds = value !== undefined && /^\d+(\.\d+)?$/.test(value) ? Number(value) : 0;
      if (!(seconds > 0) || !Number.isFinite(seconds)) return usage(`--timeout takes a number of seconds above 0${value === undefined ? "" : `, not ${clean(value, 40)}`}`);
    } else if (arg === "--debug" || arg === "--tailwind") continue;
    else if (arg === "--help" || arg === "-h") {
      io.out(DIFF_USAGE);
      return 0;
    } else if (arg.startsWith("-")) return usage(`unknown argument ${clean(arg, 80)}`);
    else files.push(arg);
  }
  if (files.length < 1 || files.length > 2) return usage(files.length ? "two documents at most" : "name the document to compare with");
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
  const report = diffReport(diffDocuments(before, after, { timeoutMs: seconds * 1000 }), { allowUnknown });
  const failed = !report.ok;
  const code = !report.complete ? 2 : failed ? 1 : 0;
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return code;
  }
  const lines = [`\n  ${banner("openapi diff")} ${c.dim(`${clean(files[0]!, 200)} ${g.arrow} ${files[1] === undefined ? "this app" : clean(files[1], 200)}`)}\n`];
  const mark: Record<ChangeClass, string> = { breaking: c.red(g.err), incomplete: c.red("!"), unknown: c.yellow("?"), "non-breaking": c.sage(g.ok), info: c.blue(g.dot) };
  for (const change of report.changes) {
    lines.push(`  ${mark[change.class]} ${change.where}`);
    lines.push(`      ${change.class === "breaking" || change.class === "incomplete" ? change.message : c.dim(change.message)} ${c.dim(`[${change.rule}]`)}`);
    if (change.operations) {
      const shown = change.operations.slice(0, 6);
      lines.push(`      ${c.dim(`used by ${change.operations.length}: ${shown.join(", ")}${change.operations.length > shown.length ? ` and ${change.operations.length - shown.length} more` : ""}`)}`);
    }
  }
  if (report.changes.length) lines.push("");
  const { breaking, unknown, info } = report.counts;
  const summary = `${breaking} breaking, ${unknown} it could not judge, ${report.counts["non-breaking"]} non-breaking, ${info} informational`;
  if (!report.complete) {
    const first = report.changes.find((change) => change.class === "incomplete")!;
    lines.push(`  ${c.red(g.err)} could not compare the two documents to the end: it stopped at ${first.where}`);
    lines.push(`      ${c.dim(`what it did read: ${summary}. That is not a verdict on the rest`)}\n`);
  } else if (!report.changes.length) lines.push(`  ${c.sage(g.ok)} the two documents ask and answer the same\n`);
  else {
    lines.push(`  ${failed ? c.red(g.err) : c.sage(g.ok)} ${summary}`);
    if (failed && !breaking) lines.push(`      ${c.dim("no breaking change, and what it could not judge fails the comparison: read each, then --allow-unknown")}`);
    lines.push("");
  }
  io.out(lines.join("\n"));
  return code;
}

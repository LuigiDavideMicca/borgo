// What rules("POST /api/...") of .borgo/rules.ts gives a page: the check tags
// of the route's struct, asked in the browser before anything is sent. It is a
// courtesy to the person typing. The server decides: Go enforces the same
// tags on every request (internal/check of the go module), and a page that
// checks nothing, or a request no page sent, is judged there all the same.
//
// The two say the same of every body of testdata/check-vectors.json, and of
// what the fuzz of check-fuzz.test.ts makes up.

// one rule as borgogen writes it: internal/check/check.go has the same names
export type Rule = {
  kind: string;
  of?: string;
  optional?: boolean;
  required?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  oneof?: readonly string[];
  format?: string;
  fields?: Rules;
};
export type Rules = { readonly [name: string]: Rule };

// why a field is refused: a key of FormMessages, and the limit where the rule
// has one. A 422 carries the same in its codes
export type RuleRefusal = readonly [
  code: "required" | "tooShort" | "tooLong" | "pattern" | "notNumber" | "notWhole" | "tooSmall" | "tooLarge" | "notEmail" | "notUrl" | "notDate" | "notOption" | "tooMany" | "tooFew",
  limit?: number,
];

export type RouteRules<Name extends string = string> = {
  // the whole body, as it would be sent: every refused field by its name
  // ("email", "address.city", "lines[0].name")
  check(values: unknown): { ok: true; errors?: undefined } | { ok: false; errors: Partial<Record<Name, RuleRefusal>> };
  // one field, as it is typed
  checkField(name: Name, value: unknown): RuleRefusal | null;
};

const S = "\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
// Formats of internal/check/check.go, character for character
export const FORMATS: { readonly [name: string]: RegExp } = {
  email: /* @__PURE__ */ new RegExp(`^[^${S}@]+@[^${S}@.]+(?:\\.[^${S}@.]+)+$`),
  url: /* @__PURE__ */ new RegExp(`^[hH][tT][tT][pP][sS]?:\\/\\/(?:[^\\u0000-\\u0020\\u007f${S}\\/?#@:[\\]\\\\]+|\\[[0-9a-fA-F:.]+\\])(?::[0-9]{1,5})?(?:[\\/?#][^\\u0000-\\u0020\\u007f${S}]*)?$`),
  date: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
  uuid: /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/,
  slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
};

const isDay = (s: string) => {
  const day = new Date(s + "T00:00:00Z");
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === s;
};

function limits(rule: Rule, n: number, under: RuleRefusal[0], over: RuleRefusal[0]): RuleRefusal | null {
  if (rule.max !== undefined && n > rule.max) return [over, rule.max];
  return rule.min !== undefined && n < rule.min ? [under, rule.min] : null;
}

// whether Go could read the value into the field at all
function misfit(kind: string, v: unknown): RuleRefusal | null {
  if (kind === "text") return typeof v === "string" && !v.includes("\0") ? null : ["pattern"];
  if (kind === "bool") return typeof v === "boolean" ? null : ["pattern"];
  if (kind === "list" || kind === "objects") return Array.isArray(v) ? null : ["pattern"];
  if (kind === "object") return typeof v === "object" && !Array.isArray(v) ? null : ["pattern"];
  if (typeof v !== "number" || !Number.isFinite(v)) return ["notNumber"];
  if (kind === "float") return null;
  // i8 to u64. At 64 bits the bounds are strict: the last double before them
  // is written with digits Go still reads, the bound itself is not
  const size = 2 ** (Number(kind.slice(1)) - (kind[0] === "i" ? 1 : 0));
  return Number.isInteger(v) && v < size && v > (kind[0] === "i" ? -size : 0) - 1 ? null : ["notWhole"];
}

// a field itself, and not what is inside it. null and undefined are the same
// here as they are to Go: no value for a pointer, the zero value otherwise
function one(rule: Rule, v: unknown): RuleRefusal | null {
  const { kind, required } = rule;
  if (v === undefined || v === null) {
    if (rule.optional && kind !== "objects") return required ? ["required"] : null;
    v = kind === "text" ? "" : kind === "list" || kind === "objects" ? [] : kind === "object" ? {} : 0;
  }
  const wrong = misfit(kind, v);
  if (wrong) return wrong;
  if (kind === "object" || kind === "bool") return null;
  if (Array.isArray(v)) {
    for (const item of rule.of ? v : []) {
      const wrong = item === null ? null : misfit(rule.of!, item);
      if (wrong) return wrong;
    }
    return v.length === 0 && required ? ["required"] : limits(rule, v.length, "tooFew", "tooMany");
  }
  if (typeof v !== "string") return rule.integer && !Number.isSafeInteger(v) ? ["notWhole"] : limits(rule, v as number, "tooSmall", "tooLarge");
  if (v === "") return required ? ["required"] : null;
  if (rule.oneof) return rule.oneof.includes(v) ? null : ["notOption"];
  if (rule.min !== undefined || rule.max !== undefined) {
    // characters and not code units, a line break of a textarea being one:
    // what the browser counts for maxlength
    let length = 1 - v.split("\r\n").length;
    for (const _ of v) length++;
    const wrong = limits(rule, length, "tooShort", "tooLong");
    if (wrong) return wrong;
  }
  const { format } = rule;
  if (!format || (FORMATS[format]!.test(v) && (format !== "date" || isDay(v)))) return null;
  return [format === "email" ? "notEmail" : format === "url" ? "notUrl" : format === "date" ? "notDate" : "pattern"];
}

// most: how many fields are named before the rest is left unread
// rules: as entries, read once for all the rows of a list
function every(rules: [string, Rule][], values: unknown, at: string, errors: Record<string, RuleRefusal>, room: { most: number }): void {
  for (const [name, rule] of rules) {
    if (room.most < 1) return;
    const v = values && Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined;
    const wrong = one(rule, v);
    if (wrong) {
      errors[at + name] = wrong;
      room.most--;
    } else if (rule.fields && !(rule.optional && v == null)) {
      const fields = Object.entries(rule.fields);
      if (rule.kind === "object") every(fields, v, `${at}${name}.`, errors, room);
      else
        for (const [i, item] of ((v as unknown[] | null | undefined) ?? []).entries()) {
          if (room.most < 1) return;
          const where = `${at}${name}[${i}]`;
          const wrong = item == null ? null : misfit("object", item);
          if (wrong) {
            errors[where] = wrong;
            room.most--;
          } else if (item != null || !rule.optional) every(fields, item, where + ".", errors, room);
        }
    }
  }
}

// what the rules refuse in a body, or null: for a page, and for a route
// written in TypeScript, whose own judge this is (route-serve.ts)
export function refusedBy(rules: Rules, values: unknown, most = Infinity): Record<string, RuleRefusal> | null {
  const errors: Record<string, RuleRefusal> = {};
  every(Object.entries(rules), values, "", errors, { most });
  return Object.keys(errors).length ? errors : null;
}

// for .borgo/rules.ts: a route's rules as what a page asks
export function routeRules<Name extends string>(rules: Rules | undefined, route = ""): RouteRules<Name> {
  // the build ships the rules of the routes a page names, and no others
  if (!rules) throw new Error(`rules("${route}"): no such rules in this bundle - write the route as a plain string where rules() is called, so that the build sees it`);
  return {
    check(values) {
      const wrong = values == null ? null : misfit("object", values);
      if (wrong) throw new TypeError("rules(route).check(values) takes the body as an object: { email, name }");
      const errors = refusedBy(rules, values);
      return errors ? { ok: false, errors: errors as Partial<Record<Name, RuleRefusal>> } : { ok: true };
    },
    checkField(name, value) {
      let rule: Rule | undefined;
      let inside: Rules | undefined = rules;
      for (const step of name.split(/(?:\[\d+\])?\./)) {
        rule = inside && Object.hasOwn(inside, step) ? inside[step] : undefined;
        inside = rule?.fields;
      }
      // a field without a tag has nothing to be refused for
      return rule ? one(rule, value) : null;
    },
  };
}

// The key of a kept component (docs/design/component-cache.md). One function
// makes it, and refuses to make one that does not say whose it is.

export const MAX_KEY_PROPS = 2048;
const MAX_DEPTH = 16;

// why a component is not kept: `door` tells two reasons apart in the log, and
// `fix` is the line of the error that says what to write
export class KeepRefusal extends Error {
  constructor(
    public readonly door: string,
    message: string,
    public readonly fix: string,
  ) {
    super(message);
    this.name = "KeepRefusal";
  }
}

const said = (value: unknown): string => {
  if (value === undefined) return "undefined";
  if (typeof value === "function") return "a function";
  if (typeof value !== "object" || value === null) return typeof value === "number" ? `the number ${value}` : `a ${typeof value}`;
  if (typeof (value as { then?: unknown }).then === "function") return "a promise";
  if ((value as { $$typeof?: unknown }).$$typeof !== undefined) return "an element";
  const name = (Object.getPrototypeOf(value) as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  return typeof name === "string" && name && name !== "Object" ? `a ${name}` : "an object that is not plain";
};

/**
 * The props as text, which is also what the component is given back: null,
 * booleans, finite numbers, strings, plain arrays and plain objects. The
 * names of an object are in one order whatever the caller's, and one that is
 * undefined is as if it were not there.
 */
export function encodeProps(props: unknown): string {
  return written(props, MAX_KEY_PROPS, true);
}

/**
 * The same values as text for a client component inside a kept one, which is
 * given them again on each page: no key, so in the order they were written.
 */
export function carryProps(props: unknown, most: number): string {
  return written(props, most, false);
}

function written(props: unknown, most: number, key: boolean): string {
  // counted as it is written: a page must not build a megabyte to be told no
  let left = most;
  const put = (text: string): string => {
    left -= Buffer.byteLength(text);
    if (left < 0) throw new KeepRefusal("props", `its props are over ${most} bytes${key ? ", and they are its key" : ""}`, "pass an id, and read the rest inside");
    return text;
  };
  const refuse = (path: string, value: unknown): never => {
    const what = said(value);
    throw new KeepRefusal("props", `props${path} is ${what}`, what === "a Date" ? "pass its ISO string" : "a prop is null, a boolean, a finite number, a string, or a plain array or object of those");
  };
  const read = (holder: object, name: string | number, path: string): unknown => {
    const own = Object.getOwnPropertyDescriptor(holder, name);
    // a hole of an array, or something that answers when it is read
    if (!own || !("value" in own)) throw new KeepRefusal("props", `props${path} is not a plain value`, "pass the value itself");
    return own.value;
  };
  const write = (value: unknown, path: string, depth: number): string => {
    if (value === null || value === true || value === false) return put(String(value));
    // String has one zero, and JSON.parse and a component have two
    if (typeof value === "number") return Number.isFinite(value) ? put(Object.is(value, -0) ? "-0" : String(value)) : refuse(path, value);
    if (typeof value === "string") {
      if (value.length > left) put(value);
      return put(JSON.stringify(value));
    }
    if (typeof value !== "object" || depth > MAX_DEPTH) {
      if (depth > MAX_DEPTH) throw new KeepRefusal("props", `props${path} is more than ${MAX_DEPTH} levels deep`, "pass less");
      return refuse(path, value);
    }
    const proto = Object.getPrototypeOf(value) as unknown;
    if (Array.isArray(value)) {
      // each item is a byte at least: a million are refused before they are counted
      if (value.length > left) put(" ".repeat(left + 1));
      if (proto !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) return refuse(path, value);
      let out = put("[");
      for (let i = 0; i < value.length; i++) out += (i ? put(",") : "") + write(read(value, i, `${path}[${i}]`), `${path}[${i}]`, depth + 1);
      return out + put("]");
    }
    if ((proto !== Object.prototype && proto !== null) || (value as { $$typeof?: unknown }).$$typeof !== undefined) return refuse(path, value);
    const names = Reflect.ownKeys(value);
    // (so are names)
    if (names.length > left) put(" ".repeat(left + 1));
    if (names.some((name) => typeof name !== "string")) return refuse(path, value);
    let out = put("{");
    let first = true;
    for (const name of key ? (names as string[]).sort() : (names as string[])) {
      const at = /^[A-Za-z_$][\w$]*$/.test(name) ? `${path}.${name}` : `${path}[${JSON.stringify(name).slice(0, 60)}]`;
      // what React puts on the props of an element with a key, in development, to warn who reads it
      if (depth === 0 && (Object.getOwnPropertyDescriptor(value, name)?.get as { isReactWarning?: boolean } | undefined)?.isReactWarning) continue;
      const one = read(value, name, at);
      if (one === undefined) continue;
      // JSON.parse makes it a plain property, and spreading that is harmless;
      // assigning it is not, and that is what some code does
      if (name === "__proto__") throw new KeepRefusal("props", `props${path} has a property named __proto__`, "leave it out");
      out += (first ? "" : put(",")) + put(JSON.stringify(name) + ":") + write(one, at, depth + 1);
      first = false;
    }
    return out + put("}");
  };
  return write(props, "", 0);
}

/** The props as the key has them: nothing the key does not say can be read from them. */
export const decodeProps = (text: string): Record<string, unknown> => frozen(JSON.parse(text)) as Record<string, unknown>;
function frozen(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  for (const one of Object.values(value)) frozen(one);
  return Object.freeze(value);
}

export type KeyParts = {
  name: string;
  // what the app has, and whose the request is. Said by the server for every
  // request, and not by the component: undefined where the app has them and
  // nobody said which
  tenants: boolean;
  tenant: readonly string[] | undefined;
  sites: boolean;
  site: string | undefined;
  // what the component declares, null where it does not
  language: string | null;
  theme: string | null;
  visitor: string | null;
  can: string | null;
  // where it stands: the same rows are other bytes in an <svg>
  form: string;
  props: string;
};

/**
 * The key. It throws for a request of nobody known - in an app that has
 * tenants or sites, a copy that does not say whose it is would be everybody's.
 */
export function keepKey(of: KeyParts): string {
  const whose = "no copy is read or kept without it";
  if (of.tenants && !of.tenant?.[0]) throw new KeepRefusal("tenant", `the app has tenants and nobody said whose this request is: ${whose}`, "only the front may ask the render service");
  if (of.sites && !of.site) throw new KeepRefusal("site", `the app has sites.ts and nobody said which site this request is for: ${whose}`, "only the front may ask the render service");
  return JSON.stringify([of.name, of.tenants ? of.tenant : 0, of.sites ? of.site : 0, of.language, of.theme, of.visitor, of.can, of.form]) + "\n" + of.props;
}

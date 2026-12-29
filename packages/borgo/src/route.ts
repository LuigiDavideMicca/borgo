// `import { route, shape, field, refuse } from "borgo-framework/server"`: an
// API route written in TypeScript, in a file of api/. The design is
// docs/design/typescript-routes.md.
//
// A route is declared, not called: the build reads the declaration from the
// source (ts-routes.ts), borgogen mounts it in the front beside the Go routes,
// behind the same checks, and the render service runs the handler when the
// front asks for that route by the line it was declared with (route-serve.ts).
// In a browser's bundle a file of routes is one call for each (the stub of
// ts-routes.ts) and this module is refused.
import type { ParamNames } from "./api";
import type { GivenPermissions } from "./given-permissions";
import type { PermissionAction } from "./permissions";
import { FORMATS, type Rule, type Rules } from "./rules";
import type { Session } from "./router";
import type { TenantFact } from "./tenants";

declare const VALUE: unique symbol;
/** One field of a `shape`: a rule of the `check` tags' vocabulary, and the type it leaves. */
export type Field<T, Absent extends boolean = false> = { readonly rule: Rule; readonly [VALUE]?: [T, Absent] };
// a rule each, and no more said: named Field here, its second type would be
// inferred from this and every field be optional
export type Fields = { readonly [name: string]: { readonly rule: Rule } };
type Flat<T> = { [K in keyof T]: T[K] };
/** What a handler is given for a shape, and what a caller sends. */
export type Shaped<F extends Fields> = Flat<
  { [K in keyof F as F[K] extends Field<any, false> ? K : never]: F[K] extends Field<infer T, boolean> ? T : never } & {
    [K in keyof F as F[K] extends Field<any, false> ? never : K]?: F[K] extends Field<infer T, boolean> ? T : never;
  }
>;
export type Shape<T> = { readonly rules: Rules; readonly [VALUE]?: T };

type Presence<O extends boolean> = { optional?: O };
type Limits = { min?: number; max?: number };

const made = <T, O extends boolean>(rule: Rule): Field<T, O> => Object.freeze({ rule: Object.freeze(rule) });

// what internal/check refuses of a tag, of a rule written here
function limits(kind: "length" | "number", { min, max }: Limits): Limits {
  for (const [name, n] of Object.entries({ min, max })) {
    if (n === undefined) continue;
    if (typeof n !== "number" || !(Math.abs(n) < 2 ** 53)) throw new Error(`${name} is a number under 2^53`);
    if (kind === "length" && !(Number.isInteger(n) && n >= 1)) throw new Error(`${name}: a length is a whole number of 1 or more`);
  }
  if (min !== undefined && max !== undefined && min > max) throw new Error(`no value is at least ${min} and at most ${max}`);
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}
// a value that has to be there unless it is said to be optional: what a
// pointer with check:"required" is in Go
const pointer = (optional: boolean | undefined) => (optional ? { optional: true } : { optional: true, required: true });

const FORMAT_MAX: Record<string, number> = { email: 254, url: 2048, date: 10, uuid: 36, slug: 255 };
const LISTED = { text: "text", number: "float", boolean: "bool" } as const;
type Listed = { text: string; number: number; boolean: boolean };

// how many rows a list of objects holds unless it is said, and how many
// objects a whole body may (typeScriptObjects of typescript.go): a row costs
// each field of its shape, sent or not
const ROWS = 1_000;
const OBJECTS = 10_000;

/** The fields a shape is made of. Each has to be sent, and a text not empty, unless it is `optional`. */
export const field = {
  text: <O extends boolean = false>({ optional, format, ...given }: Presence<O> & Limits & { format?: "email" | "url" | "date" | "uuid" | "slug" } = {}): Field<string, O> => {
    if (format !== undefined && !Object.hasOwn(FORMATS, format)) throw new Error(`format is one of ${Object.keys(FORMATS).join(", ")}`);
    if (optional && given.min === 1) throw new Error("min: 1 says nothing of an optional text: an empty one is no value");
    return made({ kind: "text", ...(optional ? { optional: true } : { required: true }), ...limits("length", format ? { max: FORMAT_MAX[format], ...given } : given), ...(format ? { format } : {}) });
  },
  choice: <const V extends string, O extends boolean = false>(oneof: readonly V[], { optional }: Presence<O> = {}): Field<V, O> => {
    if (!Array.isArray(oneof) || !oneof.length || new Set(oneof).size !== oneof.length || oneof.some((one) => typeof one !== "string" || one === "")) throw new Error("choice takes a list of different texts, none of them empty");
    return made({ kind: "text", ...(optional ? { optional: true } : { required: true }), oneof: Object.freeze([...oneof]) });
  },
  number: <O extends boolean = false>({ optional, integer, ...given }: Presence<O> & Limits & { integer?: boolean } = {}): Field<number, O> =>
    made({ kind: "float", ...pointer(optional), ...(integer ? { integer: true } : {}), ...limits("number", given) }),
  boolean: <O extends boolean = false>({ optional }: Presence<O> = {}): Field<boolean, O> => made({ kind: "bool", ...pointer(optional) }),
  /** A list of texts, numbers or booleans. One that is not sent is an empty one. */
  list: <K extends keyof Listed>(of: K, given: Limits = {}): Field<Listed[K][]> => {
    if (!Object.hasOwn(LISTED, of)) throw new Error('list takes what it holds: "text", "number" or "boolean"');
    return made({ kind: "list", of: LISTED[of], ...limits("length", given) });
  },
  object: <T, O extends boolean = false>(of: Shape<T>, { optional }: Presence<O> = {}): Field<T, O> => made({ kind: "object", ...pointer(optional), fields: of.rules }),
  /** A list of objects of one shape, 1,000 at most unless `max` says another. One that is not sent is an empty one. */
  objects: <T>(of: Shape<T>, { min, max = ROWS }: Limits = {}): Field<T[]> => {
    if (max > OBJECTS) throw new Error(`max: a whole body holds ${OBJECTS} objects at most, whatever its size`);
    return made({ kind: "objects", ...limits("length", { min, max }), fields: of.rules });
  },
};

const shapes = new WeakSet<object>();
/** Not for application code: whether shape() made it, and not somebody's hand. */
export const isShape = (value: unknown): value is Shape<unknown> => typeof value === "object" && value !== null && shapes.has(value);

/** What a route takes: an object of these fields. What else is sent is dropped. */
export function shape<const F extends Fields>(fields: F): Shape<Shaped<F>> {
  const rules: Record<string, Rule> = {};
  for (const [name, one] of Object.entries(fields)) {
    if (name === "" || /[.[\]]/.test(name) || name === "__proto__") throw new Error(`a field cannot be called ${JSON.stringify(name)}: an error names the way to a field with dots and brackets`);
    if (!one?.rule) throw new Error(`${name} is not a field: write it with field.text(), field.number()...`);
    rules[name] = one.rule;
  }
  const whole = Object.freeze({ rules: Object.freeze(rules) });
  shapes.add(whole);
  return whole;
}

/** What JSON carries as it is. A `Date` is a text and a `Map` nothing: say which text, and which list. */
export type Json<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends bigint | symbol | ((...args: never[]) => unknown) | { toJSON(...args: never[]): unknown } | ReadonlyMap<any, any> | ReadonlySet<any> | Promise<any> | ReadableStream | ArrayBuffer | Response
    ? never
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

export type RouteContext<P extends string, In, S extends "required" | undefined> = {
  /** The body, made field by field from the shape: nothing else that was sent is in it. */
  input: In;
  /** The wildcards of the path: `{id}` is `params.id`. */
  params: { readonly [K in ParamNames<P>]: string };
  /** What the app stored in the session, verified by the front. */
  session: S extends "required" ? Session : Session | null;
  /** Ends when the caller has gone, or the front no longer waits. */
  signal: AbortSignal;
} & Pick<GivenPermissions, "can" | "canEach"> &
  TenantFact;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RouteOptions<P extends string, In, S extends "required" | undefined, Out> = {
  /** The body it takes. A route without one takes no body. */
  input?: Shape<In>;
  /** 401 from the front to a request without a session, before the handler is asked. */
  session?: S;
  /** `limit=` of `//borgo:route`: `"20/1m"`. */
  limit?: string;
  /** With a limit: the Go function of `api/` a request is counted under, by its name. */
  by?: string;
  /** With a limit: the Go variable of `api/` that is the `borgo.LimitStore`, by its name. */
  store?: string;
  /** The action the app's `//borgo:permit` decides about, before the handler is asked. */
  permit?: PermissionAction;
  /** With `permit`: the wildcard of the path that holds the id of what the action is on. */
  on?: ParamNames<P>;
  /** The largest body it takes, in bytes: 1 MiB unless it is said. */
  maxBody?: number;
  handler: (context: RouteContext<P, In, S>) => Out | Promise<Out>;
};

// said again and not taken from ApiOptions, which looks the pattern up in
// ApiRoutes: that is made of this very type
type CallOptions<P extends string> = { headers?: Record<string, string>; timeout?: number } & ([ParamNames<P>] extends [never] ? unknown : { params: Record<ParamNames<P>, string | number> });
type Rest<P extends string> = [ParamNames<P>] extends [never] ? [options?: CallOptions<P>] : [options: CallOptions<P>];
declare const ROUTE: unique symbol;
/** A route, as the browser's code calls it: the same request `api("METHOD /path")` makes. */
export type RouteCall<P extends string, In, Out> = ((...args: [In] extends [never] ? Rest<P> : [input: In, ...rest: Rest<P>]) => Promise<Out>) & {
  readonly [ROUTE]?: { pattern: P; request: In; response: Out };
};
/** For .borgo/api-types.d.ts: a route's entry in ApiRoutes. */
export type RouteEntry<R> = R extends RouteCall<string, infer In, infer Out> ? { response: Out } & ([In] extends [never] ? unknown : { request: In }) : never;

export type Declared = { pattern: string; options: RouteOptions<string, unknown, "required" | undefined, unknown> };
const declared = new WeakMap<object, Declared>();
/** What every bundle for the browser is searched for (ts-routes.ts): a route() that is run is in it with this text, which no minifier can write otherwise. */
export const SERVER_MARK = "borgo:route:this-runs-on-the-server-alone";
/** Not for application code: what route() was told. */
export const declarationOf = (value: unknown): Declared | undefined => (typeof value === "function" ? declared.get(value) : undefined);

/**
 * An API route in TypeScript, in a file of `api/` and at its top level:
 *
 *     export const createNote = route("POST /api/notes", {
 *       input: shape({ title: field.text({ max: 200 }) }),
 *       session: "required",
 *       limit: "20/1m",
 *       handler: ({ input, session }) => db.notes.insert({ ...input, owner: session.userId }),
 *     });
 *
 * Called with `api("POST /api/notes", { body })`, or imported by the browser's
 * code and called by its name. It is the slower lane: a route that is hot, or
 * that computes, belongs in Go.
 */
export function route<const P extends `${Method} /api/${string}`, Out, In = never, S extends "required" | undefined = undefined>(
  pattern: P,
  options: RouteOptions<P, In, S, Out & Json<Out>>,
): RouteCall<P, In, Out> {
  const call = () => {
    throw new Error(`${pattern} was called on the server: the import is for the browser's code. What two callers share on the server belongs in lib/, imported by both; a loader that wants the route itself, and its checks, asks api(${JSON.stringify(pattern)})`);
  };
  Object.defineProperty(call, SERVER_MARK, { value: true });
  declared.set(call, { pattern, options: Object.freeze({ ...options }) as Declared["options"] });
  return call as unknown as RouteCall<P, In, Out>;
}

export class RouteRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RouteRefusal";
  }
}
/**
 * The answer of a handler that will not: `throw refuse(404, "no such note")`
 * answers that status with `{"error": "no such note"}`. The words are sent as
 * they are; any other error is a 500 that says nothing.
 */
export function refuse(status: number, message: string): RouteRefusal {
  if (!Number.isInteger(status) || status < 400 || status > 499) throw new Error("refuse(status, message) takes a status from 400 to 499");
  return new RouteRefusal(status, message);
}

export const MAX_BODY = 1 << 20;
/**
 * A declaration as one line: what the front was built with, and what the
 * render service looks a route up by. Every guard is in it, so a front that
 * mounts one with other guards than the source has finds no route.
 */
export function routeLine(pattern: string, { input, session, limit, by, store, permit, on, maxBody }: Partial<Omit<Declared["options"], "handler">>): string {
  const said = { session, limit, by, store, permit, on };
  return [pattern, ...Object.entries(said).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`])), ...(input ? [`body=${maxBody ?? MAX_BODY}`] : [])].join(" ");
}

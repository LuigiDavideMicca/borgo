// Typed page links. The build writes .borgo/page-routes.d.ts, which fills
// PageRoutes with every address pattern the router answers, in the brackets a
// page file names them by: "/", "/blog/[slug]", "/docs/[...slug]",
// "/en/articles/[slug]" for a page of pages/[lang]/. href() takes one of them
// and its params, and tsc refuses a route that is not one and a param that is
// missing or misspelt. The check is the compiler's alone: what runs is the
// string the address is put together from.
import type { PageRoutes } from "./index";

type Segments<R extends string> = R extends `${infer A}/${infer B}` ? A | Segments<B> : R;

// what one segment takes: a value for [name], a list of one or more for
// [...name], a list that may be empty or absent for [[...name]]
type HrefValue = string | number;
type Required<S extends string> = S extends `[[...${string}]]`
  ? never
  : S extends `[...${infer N}]`
    ? N
    : S extends `[${infer N}]`
      ? N
      : never;
type Optional<S extends string> = S extends `[[...${infer N}]]` ? N : never;
type IsList<S extends string, N extends string> = S extends `[...${N}]` | `[[...${N}]]` ? true : false;

// the params of a route as href takes them: HrefParams<"/blog/[slug]"> is { slug: string | number }
export type HrefParams<R extends string> = {
  [S in Segments<R> as Required<S>]: IsList<S, Required<S>> extends true ? readonly [HrefValue, ...HrefValue[]] : HrefValue;
} & {
  [S in Segments<R> as Optional<S>]?: readonly HrefValue[];
};

// what follows the path: the query, written by URLSearchParams, and the
// fragment, without its "#"
export type HrefOptions = {
  query?: Record<string, HrefValue | boolean | readonly HrefValue[] | null | undefined>;
  hash?: string;
};

// every route of the app, or any string in an app whose .borgo/page-routes.d.ts
// is not part of the program - tsconfig.json not naming it, a clone not yet
// built - so that href never fails to compile for want of the generated file
export type PageRoute = [keyof PageRoutes] extends [never] ? string : Extract<keyof PageRoutes, string>;

type NoParams<R extends string> = keyof HrefParams<R> extends never ? true : false;
type RequiredKeys<R extends string> = { [K in keyof HrefParams<R>]-?: {} extends Pick<HrefParams<R>, K> ? never : K }[keyof HrefParams<R>];

// the arguments after the route: none required for a route without params,
// the params required when one of them is
export type HrefArgs<R extends string> = string extends R
  ? [params?: Record<string, HrefValue | readonly HrefValue[] | undefined>, options?: HrefOptions]
  : NoParams<R> extends true
    ? [params?: Record<string, never> | null, options?: HrefOptions]
    : [RequiredKeys<R>] extends [never]
      ? [params?: HrefParams<R>, options?: HrefOptions]
      : [params: HrefParams<R>, options?: HrefOptions];

// what a value may not be once it is a segment: nothing, a dot segment, or
// anything holding a slash - the front refuses an encoded slash in a page
// path with a 400, and an address with one would name no page
const refused = (value: string) => value === "" || value === "." || value === ".." || /[\/\\\x00]/.test(value);

const segmentOf = (route: string, name: string, value: unknown): string => {
  const text = String(value);
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`href(${JSON.stringify(route)}): ${name} is ${value === undefined ? "missing" : `not a string or a number (${typeof value})`}`);
  }
  if (refused(text)) {
    throw new Error(`href(${JSON.stringify(route)}): ${name} is ${JSON.stringify(text)}, which is no segment of an address - empty, a dot segment, or holding a slash`);
  }
  return encodeURIComponent(text);
};

/**
 * The address of a page of this app, from its route as its file names it and
 * the params it takes: `href("/blog/[slug]", { slug: "hello" })` is
 * `"/blog/hello"`. With `.borgo/page-routes.d.ts` in the program, a route
 * that is no page, and a param that is missing or misspelt, fail `tsc`.
 *
 * Each value is percent-encoded as one segment; a catch-all takes a list, one
 * segment per element. A value that cannot be a segment - empty, `.`, `..`, or
 * holding a slash - throws, as does a missing one in code tsc did not check.
 */
export function href<R extends PageRoute>(route: R, ...[params, options]: HrefArgs<R>): string {
  const values = (params ?? {}) as Record<string, unknown>;
  if (typeof route !== "string" || !route.startsWith("/")) {
    throw new Error(`href(${JSON.stringify(route)}): a route starts with "/", as a page file names its address`);
  }
  const out: string[] = [];
  for (const segment of route.split("/").slice(1)) {
    const optional = /^\[\[\.\.\.(\w+)\]\]$/.exec(segment);
    const rest = optional ?? /^\[\.\.\.(\w+)\]$/.exec(segment);
    const one = rest ? null : /^\[(\w+)\]$/.exec(segment);
    if (rest) {
      const name = rest[1]!;
      const list = values[name];
      if (list === undefined && optional) continue;
      if (!Array.isArray(list) || (!optional && list.length === 0)) {
        throw new Error(`href(${JSON.stringify(route)}): ${name} is a list of ${optional ? "segments" : "one segment or more"}`);
      }
      for (const item of list) out.push(segmentOf(route, name, item));
    } else if (one) {
      out.push(segmentOf(route, one[1]!, values[one[1]!]));
    } else if (segment !== "") {
      out.push(segment);
    }
  }
  let address = "/" + out.join("/");
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(options?.query ?? {})) {
    if (value === undefined || value === null) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, String(item));
  }
  const search = query.toString();
  if (search) address += "?" + search;
  const hash = options?.hash?.replace(/^#/, "");
  if (hash) address += "#" + encodeURI(hash).replaceAll("#", "%23");
  return address;
}

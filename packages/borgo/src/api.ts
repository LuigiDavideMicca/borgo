// the typed api client handed to loaders and actions. borgogen augments the
// ApiRoutes interface (declared in index.ts so `declare module "borgo-framework"`
// merges with it) with one entry per go route pattern.
import type { ApiRoutes } from "./index";
import type { RuleRefusal } from "./rules";

// a refused connection never reached the api, so a call may be retried. The
// one copy: util.ts hands this on, and could not be the one to hold it,
// since this file ships to the browser and that one must not
export const isConnRefused = (err: unknown) => {
  const e = err as { code?: string; message?: string };
  return e?.code === "ConnectionRefused" || e?.code === "ECONNREFUSED" || /unable to connect|refused/i.test(e?.message ?? "");
};

type Registered = keyof ApiRoutes & string;
export type ApiRouteKey = [Registered] extends [never] ? string : Registered;

type Entry<K extends string> = K extends keyof ApiRoutes ? ApiRoutes[K] : unknown;
export type ApiResponse<K extends string> = Entry<K> extends { response: infer R } ? R : Entry<K>;
export type ApiRequest<K extends string> = Entry<K> extends { request: infer B } ? B : never;
// a route decoded with borgo.BindMultipart: its body goes as multipart/form-data,
// built from the object, or handed over as a FormData of the caller's own
export type ApiMultipart<K extends string> = Entry<K> extends { multipart: true } ? true : false;
// what a route refuses with, by status: the `errors` borgogen writes into its
// entry since 2.0, from the handler's own borgo.JSON, borgo.Error, http.Error
// and borgo.BindError calls. Empty for a route whose refusals the code does
// not show, and for an entry written by an older borgogen
export type ApiErrors<K extends string> = Entry<K> extends { errors: infer E } ? E : {};
// the statuses borgogen read a body for
export type ApiErrorStatus<K extends string> = keyof ApiErrors<K> & number;
// an ApiError of one route and one status, as ApiError.is narrows to it:
// json() is the body the handler wrote under that status. undefined is
// still there, and still true: a proxy between the two can answer the same
// status with a page of its own, and an error keeps 2 kB of its body
export type ApiErrorOf<K extends string, S extends ApiErrorStatus<K> = ApiErrorStatus<K>> = S extends unknown
  ? { readonly status: S; json(): ApiErrors<K>[S] | undefined } & ApiError
  : never;

// ServeMux's own wildcards: {$} anchors the end and takes no value, and
// {name...} is the param name, matching the rest of the path
type ParamName<P extends string> = P extends "$" ? never : P extends `${infer N}...` ? N : P;
export type ParamNames<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? ParamName<P> | ParamNames<Rest>
  : never;

export type ApiOptions<K extends string> = {
  query?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
  // milliseconds until the call is abandoned. off by default: a handler that
  // streams (sse, long poll, big export) must not be cut mid-response, and
  // only the caller knows which routes those are. a loader calling a plain
  // crud route wants this set - a hung go handler otherwise holds the ssr
  // render (and the browser tab) open forever
  timeout?: number;
} & ([ApiRequest<K>] extends [never]
    ? { body?: unknown }
    : ApiMultipart<K> extends true
      ? { body: ApiRequest<K> | FormData }
      : { body: ApiRequest<K> }) &
  ([ParamNames<K>] extends [never]
    ? { params?: Record<string, string | number> }
    : { params: Record<ParamNames<K>, string | number> });

// The second argument, by what the route needs of it. tsc has one sentence
// for a call that leaves it out, "Expected 2 arguments, but got 1", and the
// only words of ours it adds are a name: the rest parameter's, in the line
// under the error ("Arguments for the rest parameter
// 'paramsOrBodyTheRouteNeeds' were not provided"), and each element's, in
// what an editor shows of the call (optionsWithParams: ...). A name is no part
// of a type, so no call changes its verdict - api-params-types.test.ts holds
// both halves
export type ApiArgs<K extends string> = [ParamNames<K>] extends [never]
  ? [ApiRequest<K>] extends [never]
    ? [options?: ApiOptions<K>]
    : [optionsWithBody: ApiOptions<K>]
  : [ApiRequest<K>] extends [never]
    ? [optionsWithParams: ApiOptions<K>]
    : [optionsWithParamsAndBody: ApiOptions<K>];

export type ApiClient = <K extends ApiRouteKey>(route: K, ...paramsOrBodyTheRouteNeeds: ApiArgs<K>) => Promise<ApiResponse<K>>;

// what useApi() returns in a server component: the same client, for what reads
export type ApiReader = <K extends ApiRouteKey & (`GET ${string}` | `HEAD ${string}`)>(route: K, ...paramsOrBodyTheRouteNeeds: ApiArgs<K>) => Promise<ApiResponse<K>>;

// the multipart form for a body, or null when the body is JSON's: a FormData
// as given; an object whose values hold a Blob (a File is one) appended
// part by part, an array as repeated parts, a string, number or boolean as
// its text. A form with no file in it goes as JSON, which BindMultipart reads
// too. Anything else - a nested object, a Date - is not something a form
// part carries, so it is refused by name rather than sent as "[object
// Object]": borgo.BindMultipart has no field type it would fill
export function multipartBody(body: unknown): FormData | null {
  if (body instanceof FormData) return body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const entries = Object.entries(body as Record<string, unknown>);
  const holdsBlob = entries.some(([, v]) => v instanceof Blob || (Array.isArray(v) && v.some((x) => x instanceof Blob)));
  if (!holdsBlob) return null;
  const form = new FormData();
  for (const [key, value] of entries) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one === undefined || one === null) continue;
      if (one instanceof Blob) form.append(key, one, (one as File).name ?? "blob");
      else if (typeof one === "string" || typeof one === "number" || typeof one === "boolean") form.append(key, String(one));
      else throw new TypeError(`multipart body: "${key}" holds ${Object.prototype.toString.call(one)}, which no form part carries - send its fields, a string, or a file`);
    }
  }
  return form;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    // the response's text, its first 2 kB - 32 of a 422, which names every
    // field of a long form twice: not an object, whatever a cast
    // says - `error.body as { error?: string }` compiles, and reads undefined
    // from every field. json() is the way to what the api wrote
    public body: string,
    // the route that answered, as api() was called: "POST /api/tasks"
    public route: string,
  ) {
    super(`api ${route} responded ${status}`);
    this.name = "ApiError";
  }

  /**
   * Whether an error is this route's refusal with this status, and then what
   * its body is: `json()` is typed as what the handler writes under that
   * status. The statuses offered are the ones borgogen read from the Go;
   * for any other - a 403 from the csrf check, a 502 with the api down -
   * `error instanceof ApiError && error.status === 502` is as it was.
   *
   *     if (ApiError.is(error, "POST /api/invites", 422)) return { fields: error.json()?.fields };
   */
  static is<K extends ApiRouteKey, S extends ApiErrorStatus<K>>(error: unknown, route: K, status: S): error is ApiErrorOf<K, S> {
    return error instanceof ApiError && error.status === status && error.route === route;
  }

  /**
   * What the api answered, parsed: the `{error, field}` a handler wrote with
   * its refusal. undefined when the body is not json - a proxy's html page, a
   * plain-text http.Error, a body longer than what an error keeps - so a
   * caller narrows one value instead of catching a parse error.
   */
  json(): unknown {
    try {
      return JSON.parse(this.body);
    } catch {
      return undefined;
    }
  }

  /**
   * The fields a form was refused for, each with what is wrong with it: what
   * a handler answered with borgo.Invalid, a 422 `{error, fields}`. Empty
   * for any other refusal, so a form reads `error.fields().email` without
   * asking first what kind of error it holds.
   */
  fields(): Record<string, string> {
    return this.said("fields", (said) => typeof said === "string");
  }

  /**
   * The same fields as codes, for a page that says them in its own words:
   * `{ name: ["tooLong", 80] }`, what `rules(route).check` answers and
   * `formMessage` puts into a sentence. Filled where the struct's `check` tags
   * refused the body, empty where `Validate()` did.
   */
  codes(): Record<string, RuleRefusal> {
    return this.said("codes", (said) => Array.isArray(said) && typeof said[0] === "string" && ["undefined", "number"].includes(typeof said[1]));
  }

  private said<T>(key: "fields" | "codes", fits: (value: unknown) => boolean): Record<string, T> {
    const all = (this.json() as Record<string, unknown> | null | undefined)?.[key];
    if (typeof all !== "object" || all === null || Array.isArray(all)) return {};
    return Object.fromEntries(Object.entries(all).filter(([, value]) => fits(value))) as Record<string, T>;
  }
}

// an api that fails can answer with megabytes (a go panic dump, an html error
// page from a proxy) and ApiError.body tends to be logged whole: read only the
// useful head off the stream, then drop the rest instead of buffering it. A
// 422 has 1 MB, the most a Bind reads: it is what a form shows, and cut
// anywhere it is not JSON
async function errorBody(res: Response, max = 2048): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      parts.push(value);
      size += value.length;
    }
  } catch {}
  reader.cancel().catch(() => {});
  const joined = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return new TextDecoder().decode(joined).slice(0, max);
}

// THE SAME NUMBER AS THE PROXY, BECAUSE IT IS THE SAME GO PROCESS.
//
// This client and the /api proxy both dial the api the front server was started
// beside, and both retry a refused connection because a refused connection never
// reached it. The proxy takes 3 in production and says why on its read in
// server.ts: in production a refused connection means the api is down, and
// holding every request open while it is retried only piles connections up. This
// side took 15 - 16 attempts, at 250ms apart, so a call that should have failed
// at once hung for about four seconds, per loader, on every request. In a
// container that is longer than a readiness probe's own deadline, so the front
// server fails the probe for a reason the probe cannot see.
//
// The value is the caller's, and the caller is the one that knows whether the
// api is mid-restart (dev) or down (production). The default is the production
// number: whoever wants to wait has to say so.
export const API_RETRIES = 3;

function withoutContentType(headers: Record<string, string> | undefined) {
  if (!headers) return headers;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "content-type"));
}

declare global {
  // the bridge this side was built with: written in by the build, and set by
  // the render service when it starts (bridge.ts). Empty or absent, none is said
  var __BORGO_BRIDGE__: string | undefined;
}

// onSetCookie receives every Set-Cookie header an api response carries, so
// the front server can forward go's cookies (login, logout) to the browser
export function makeApiClient(
  base: string,
  defaults: Record<string, string> = {},
  onSetCookie?: (cookies: string[]) => void,
  retries: number = API_RETRIES,
  // what sends the request: the browser's client hands in apiFetch, which
  // attaches the csrf header the proxy demands
  send: (url: URL, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): ApiClient {
  return (async (route: string, opts: ApiOptions<string> = {}) => {
    // "@host/x" and "5/x" after the address of the api are another address, which would be sent the session and
    // the key of this boot. (A param is escaped, and cannot make one; the url standard reads /\ as //, and drops a tab.
    // Nor a "." or ".." of its own: the paths borgo answers inside, which no visitor reaches, are beside the api's.
    // The browser's client asks as any visitor may, and is spared the bytes)
    const [, method, pattern] = (globalThis.__BORGO_BROWSER__ === true ? /^(\S+) (\/(?![\s/\\])[^]*)/ : /^(\S+) (?![^?#]*[/\\](?:\.|%2e){1,2}(?:[/\\?#]|$))(\/(?![\s/\\])[^\t\r\n]*)$/i).exec(route) ?? [];
    // (whole under dev, where a key that cannot be is written)
    if (!method) throw new Error(`api ${route}: ${globalThis.__BORGO_BROWSER__ === true ? "no route" : 'expected "METHOD /path"'}`);
    // {$} and {name...} were sent literally - the handler received
    // "{rest...}" - and a param of "." or ".." was resolved away by the url,
    // so DELETE /api/tasks/{id} with id ".." was DELETE /api/ (found by
    // hunt 3). An encoded dot segment is still one to the url standard, so
    // it is refused, not escaped
    // a param name is whatever ServeMux takes between the braces - {città}
    // went unsubstituted when only word characters were (found by the
    // verifier of hunt 3's fixes)
    const segment = (name: string, value: string) => {
      if (value === "" || value === "." || value === "..") {
        // an empty value collapses its segment out of the path, and routes
        // the call somewhere else (found by the verifier of hunt 3's fixes)
        throw new Error(`api ${route}: param "${name}" is ${value === "" ? "empty" : `"${value}", a dot segment`} - it would change the path`);
      }
      return encodeURIComponent(value);
    };
    const path = pattern!.replace(/\{(\$|([^{}.]+)(\.\.\.)?)\}/g, (_, all, name, rest) => {
      if (all === "$") return "";
      // an own value, not null: {constructor} read Object's and sent its
      // source, and null went as "null" (found by the verifier of hunt 3's
      // fixes)
      const params = opts.params ?? {};
      const value = Object.hasOwn(params, name) ? params[name] : undefined;
      if (value === undefined || value === null) throw new Error(`api ${route}: missing param "${name}"`);
      // {name...} may match nothing at all, as ServeMux lets it; an empty
      // segment inside it is still refused
      if (rest && String(value) === "") return "";
      return rest
        ? String(value)
            .split("/")
            .map((part) => segment(name, part))
            .join("/")
        : segment(name, String(value));
    });

    const url = new URL(base + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      // an optional filter that came out undefined must be absent, not the
      // literal string "undefined" the api would then try to parse
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }

    // a body holding a file goes as multipart/form-data, which is how
    // borgo.BindMultipart reads it: a FormData is sent as it is, an object
    // with a Blob among its values is turned into one, and everything else
    // is JSON, as before. The route's type says which shape it takes; the
    // wire is decided by the value, since types are gone at runtime
    const form = multipartBody(opts.body);
    const init = {
      method,
      // a redirect is the api's answer, not a place to send the request on
      // to: followed, it carried the boot key to whatever host an open
      // ?next= named (found by hunt 3). It comes back as an ApiError with
      // its status; in the browser an opaque one, status 0
      redirect: "manual" as const,
      headers: {
        ...defaults,
        // which build is calling, for the front to count the calls of another
        ...(globalThis.__BORGO_BRIDGE__ ? { "X-Borgo-Bridge": globalThis.__BORGO_BRIDGE__ } : {}),
        // fetch writes the multipart boundary itself
        ...(opts.body !== undefined && !form ? { "Content-Type": "application/json" } : {}),
        // so a type of the caller's would replace it with one that has none,
        // and the server could not split the parts (found by the verifier of
        // phase 5)
        ...(form ? withoutContentType(opts.headers) : opts.headers),
      },
      body: form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    };
    // loaders and actions run while the go api may be mid-restart in dev; a
    // refused connection never reached it, so a short retry is always safe.
    // how many is API_RETRIES' argument, above
    // an explicit controller instead of AbortSignal.timeout: the timer is
    // cleared once the body is consumed, so a fast call leaves nothing behind
    const abort = opts.timeout ? new AbortController() : null;
    const deadline = abort
      ? setTimeout(
          () => abort.abort(new DOMException(`timed out after ${opts.timeout}ms`, "TimeoutError")),
          opts.timeout,
        )
      : undefined;
    const timedOut = (err: unknown) =>
      (err as Error)?.name === "TimeoutError" || abort?.signal.aborted === true;
    try {
      let res: Response;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await send(url, abort ? { ...init, signal: abort.signal } : init);
          break;
        } catch (err) {
          if (timedOut(err)) throw new Error(`api ${route}: no response within ${opts.timeout}ms`);
          // (in a page there is nothing to wait for: the browser's calls are given no retries)
          if (globalThis.__BORGO_BROWSER__ === true || attempt >= retries || !isConnRefused(err)) throw err;
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      // (a page is never shown the header)
      if (globalThis.__BORGO_BROWSER__ !== true) {
        const setCookies = res.headers.getSetCookie?.() ?? [];
        if (setCookies.length) onSetCookie?.(setCookies);
      }
      if (!res.ok) throw new ApiError(res.status, await errorBody(res, res.status === 422 ? 1 << 20 : undefined), route);
      // a handler that answered with headers only: json() would throw on ""
      if (res.status === 204 || res.headers.get("content-length") === "0") return undefined;
      try {
        return await res.json();
      } catch (err) {
        // the deadline can also land mid-body: a stalled stream is a timeout,
        // not a malformed payload
        if (timedOut(err)) throw new Error(`api ${route}: no response within ${opts.timeout}ms`);
        // without the route the caller only sees "Unexpected end of JSON input"
        throw new ApiError(res.status, "response body is not json", route);
      }
    } finally {
      clearTimeout(deadline);
    }
  }) as ApiClient;
}

/**
 * One page of a list, as the api writes a `borgo.Page[T]`: its items, and
 * the cursor of the page after it, absent on the last.
 */
export type Page<T> = { items: T[]; next?: string };

/**
 * Walks a list a page at a time. `fetchPage` is handed the cursor of the page
 * to ask for - `undefined` for the first - and what it answers is yielded,
 * until a page comes without a `next`:
 *
 *     for await (const page of pages((cursor) => api("GET /api/tasks", { query: { limit: 50, ...(cursor && { cursor }) } }))) {
 *       for (const task of page.items) console.log(task.title);
 *     }
 *
 * The cursor is opaque: it goes back as it came. `most` bounds the pages one
 * walk asks for - 1000 unless given - and a `next` that was already asked
 * for is refused, so an api that hands the same cursor back does not hold a
 * render in a loop. Stop early with `break`.
 */
export async function* pages<P extends { next?: string | null }>(
  fetchPage: (cursor: string | undefined) => Promise<P>,
  { most = 1000 }: { most?: number } = {},
): AsyncGenerator<P, void, undefined> {
  const asked = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; n < most; n++) {
    const page = await fetchPage(cursor);
    yield page;
    if (!page.next) return;
    if (asked.has(page.next)) throw new Error("pages: the api answered a cursor it had already answered; the list would never end");
    asked.add(page.next);
    cursor = page.next;
  }
  throw new Error(`pages: the list is longer than ${most} pages; pass { most } to walk further`);
}

/** Every item of a list, in order, across its pages: `pages`, flattened. */
export async function* pageItems<T>(
  fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; next?: string | null }>,
  options: { most?: number } = {},
): AsyncGenerator<T, void, undefined> {
  for await (const page of pages(fetchPage, options)) yield* page.items;
}

// The page inspector of borgo dev: what the server knows of a page and the
// browser cannot say - which file rendered it, in which layouts, whether a
// build would keep a copy and why not, and the calls its render made.
//
//   GET /__borgo/dev/inspect.json?path=/tasks/7   of the last render of that address
//
// Who is answered is who the other dev tools answer (dev-errors.ts): this
// machine, by a loopback name, from a page of this origin that has the
// session's token. Imported by borgo dev alone.
//
// What is kept of a call is its method, its route, the names of its query and
// its status. Never a header, a cookie, a body, a prop, or the value of a
// parameter: a path the app has a route for is that route's pattern, and of
// any other, as of the names of a query, only what reads as a word is said. A
// call to another origin is that origin alone.
import { AsyncLocalStorage } from "node:async_hooks";
import { timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { devCaller, devToken } from "./dev-errors";

export const DEV_INSPECT_PATH = "/__borgo/dev/inspect.json";
export const DEV_INSPECT_VERSION = 1;
const MAX_PAGES = 200;
const MAX_CALLS = 100;

export type InspectedRoute = { pattern: string; file: string; layouts: string[]; module: { hydrate?: unknown }; boundaries?: boolean };
type Policy = { seconds: number | "manual"; tags: string[]; languages?: string[]; query?: string[] };
export type InspectedCall = { method: string; path: string; query: string[]; status: number | null; ms: number; origin?: string };
export type Inspected = {
  version: number;
  path: string;
  // null: no page of the app was rendered at this address since the render service started
  route: { pattern: string; file: string; layouts: string[] } | null;
  render?: { by: "document" | "navigation"; status: number; ms: number; at: number; hydrate: "full" | "visible" | "none"; boundaries?: true };
  cache?: { kept: true; seconds: number | "manual"; tags: string[]; languages?: string[]; query?: string[] } | { kept: false; why: string };
  api?: InspectedCall[];
  // calls past the ones listed
  more?: number;
};

type Record_ = { by: "document" | "navigation"; route: InspectedRoute | null; status: number; ms: number; at: number; calls: InspectedCall[]; more: number };

const rounded = (ms: number) => Math.round(ms * 10) / 10;

// the patterns of the app's Go routes as borgogen last wrote them, read again
// when it does: a .go save that adds one is no restart of this process
export function apiPatterns(root = process.cwd()): () => string[] {
  const path = join(root, ".borgo", "api-routes.json");
  let read = -1;
  let patterns: string[] = [];
  return () => {
    try {
      const { mtimeMs } = statSync(path);
      if (mtimeMs === read) return patterns;
      read = mtimeMs;
      const file = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; routes?: { pattern?: unknown }[] };
      patterns = file.version === 1 && Array.isArray(file.routes) ? file.routes.map((r) => r.pattern).filter((one): one is string => typeof one === "string") : [];
    } catch {
      patterns = [];
    }
    return patterns;
  };
}

// An id, a code of a letter somebody was sent, an address: nothing here can
// tell which, so what is shown is what can be none of them - a short word, a
// small number
const HIDDEN = "(hidden)";
const shownPath = (path: string): string =>
  path
    .split("/")
    .map((part) => (part === "" || /^(?:[a-z][a-z_.-]{0,11}|\d{1,4})$/i.test(part) ? part : HIDDEN))
    .join("/");
const shownNames = (names: Iterable<string>): string[] => [...new Set([...names].map((name) => (/^[a-z][a-z_-]{0,15}$/i.test(name) ? name : HIDDEN)))];

// the pattern of the app's own route a call goes to ("GET /api/tasks/{id}"),
// the most precise first, as Go's mux takes them
function routeOf(routes: readonly string[], method: string, path: string): string | null {
  const parts = path.split("/");
  const plain = (pattern: string) => pattern.split("/").findIndex((part) => part.startsWith("{")) >>> 0;
  return (
    routes
      .filter((one) => one.startsWith(`${method} `) || (method === "HEAD" && one.startsWith("GET ")))
      .map((one) => one.slice(one.indexOf(" ") + 1))
      .filter((pattern) => {
        const wanted = pattern.split("/");
        const rest = wanted.at(-1)!.endsWith("...}");
        return (rest ? parts.length >= wanted.length : parts.length === wanted.length) && wanted.every((part, at) => (part.startsWith("{") ? parts[at] !== "" || rest : part === parts[at]));
      })
      .sort((a, b) => plain(b) - plain(a))[0] ?? null
  );
}

// the address of a page as its document has it: borgo's own parameters are not in it
function pageAddress(url: URL): string {
  const kept = url.search.slice(1).split("&").filter((pair) => pair && !/^__borgo/.test(pair));
  return url.pathname + (kept.length ? `?${kept.join("&")}` : "");
}

export type InspectorOptions = {
  // where the app's own api answers: a call to it is said by its path
  api: string;
  // what a store holds for the page in hand (react-contexts.ts)
  here?: <T>(store: AsyncLocalStorage<T>) => T | undefined;
  // the routes it has, "GET /api/tasks/{id}"; borgogen's record when absent
  routes?: () => readonly string[];
  // what a build would keep of the page, or null with the reason said to `why`
  policyFor: (route: InspectedRoute, why: (line: string) => void) => Policy | null;
};

export function createInspector({ api, here = (store) => store.getStore(), routes = apiPatterns(), policyFor }: InspectorOptions) {
  const inside = new AsyncLocalStorage<Record_>();
  const pages = new Map<string, Record_>();
  const own = new URL(api).origin;

  // the one place every call of a render goes through, whoever makes it: the
  // api of a loader, a server component's own fetch, middleware.ts
  const real = globalThis.fetch;
  const watched = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const record = here(inside);
    if (!record) return real(input, init);
    const call: InspectedCall = { method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(), path: "", query: [], status: null, ms: 0 };
    try {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === own) {
        call.path = routeOf(routes(), call.method, url.pathname) ?? shownPath(url.pathname);
        call.query = shownNames(url.searchParams.keys());
      } else call.origin = url.origin === "null" ? url.protocol : url.origin;
    } catch {}
    if (record.calls.length < MAX_CALLS) record.calls.push(call);
    else record.more++;
    const started = performance.now();
    try {
      const res = await real(input, init);
      call.status = res.status;
      return res;
    } finally {
      call.ms = rounded(performance.now() - started);
    }
  };
  const replaced = Object.assign(watched, real) as typeof fetch;
  globalThis.fetch = replaced;

  return {
    restore() {
      if (globalThis.fetch === replaced) globalThis.fetch = real;
    },

    // a request, for as long as it is answered
    async watch(url: URL, answer: () => Promise<Response>): Promise<Response> {
      const record: Record_ = { by: url.searchParams.get("__borgo") === "props" ? "navigation" : "document", route: null, status: 0, ms: 0, at: Date.now(), calls: [], more: 0 };
      const started = performance.now();
      const res = await inside.run(record, answer);
      if (record.route) {
        record.status = res.status;
        record.ms = rounded(performance.now() - started);
        const address = pageAddress(url);
        pages.delete(address);
        pages.set(address, record);
        if (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!);
      }
      return res;
    },

    // the page the request in hand came to
    rendering(route: InspectedRoute) {
      const record = inside.getStore();
      if (record) record.route = route;
    },

    // the door. null: another address
    answer(req: Request, url: URL, options: { behindFront?: boolean; token?: string } = {}): Response | null {
      if (url.pathname !== DEV_INSPECT_PATH) return null;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      if (!devCaller(req, options.behindFront === true)) {
        return json({ error: "the page inspector answers this machine only, by a loopback name, from the app's own pages - and through no proxy" }, 403);
      }
      if (req.method !== "GET") return json({ error: "GET" }, 405);
      const given = Buffer.from(req.headers.get("x-borgo-dev") ?? "");
      const token = Buffer.from(options.token ?? devToken);
      if (given.length !== token.length || !timingSafeEqual(given, token)) {
        return json({ error: "a page is inspected from a page of the running dev session: its token in the X-Borgo-Dev header" }, 403);
      }
      const path = (url.searchParams.get("path") ?? "").slice(0, 4096);
      const record = pages.get(path);
      if (!record?.route) return json({ version: DEV_INSPECT_VERSION, path, route: null } satisfies Inspected);
      const { route } = record;
      let why = "the page exports no revalidate, so every request is rendered";
      const policy = policyFor(route, (line) => (why = line.startsWith(`${route.pattern}: `) ? line.slice(route.pattern.length + 2) : line));
      const hydrate = route.module.hydrate;
      return json({
        version: DEV_INSPECT_VERSION,
        path,
        route: { pattern: route.pattern, file: route.file, layouts: route.layouts },
        render: {
          by: record.by,
          status: record.status,
          ms: record.ms,
          at: record.at,
          hydrate: hydrate === false ? "none" : hydrate === "visible" ? "visible" : "full",
          ...(route.boundaries ? { boundaries: true as const } : {}),
        },
        cache: policy
          ? { kept: true, seconds: policy.seconds, tags: policy.tags, ...(policy.languages ? { languages: policy.languages } : {}), ...(policy.query ? { query: policy.query } : {}) }
          : { kept: false, why },
        api: record.calls,
        ...(record.more ? { more: record.more } : {}),
      } satisfies Inspected);
    },
  };
}

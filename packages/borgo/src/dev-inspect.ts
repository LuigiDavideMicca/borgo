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
// What is kept of a call is its method, its path, the names of its query and
// its status. Never a header, a cookie, a body, a prop, or the value of a
// parameter; a segment of a path that reads as a key is cut, and a call to
// another origin is that origin alone, whose paths may hold one anywhere.
import { AsyncLocalStorage } from "node:async_hooks";
import { timingSafeEqual } from "node:crypto";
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

// a segment that is long and mixes letters and digits is an id or a key, and
// nothing here can tell which
export const shownPath = (path: string): string =>
  path
    .split("/")
    .map((part) => (part.length >= 20 && /\d/.test(part) && /[A-Za-z]/.test(part) ? `${part.slice(0, 4)}...` : part))
    .join("/");

// the address of a page as its document has it: borgo's own parameters are not in it
function pageAddress(url: URL): string {
  const kept = url.search.slice(1).split("&").filter((pair) => pair && !/^__borgo/.test(pair));
  return url.pathname + (kept.length ? `?${kept.join("&")}` : "");
}

export type InspectorOptions = {
  // where the app's own api answers: a call to it is said by its path
  api: string;
  // what a build would keep of the page, or null with the reason said to `why`
  policyFor: (route: InspectedRoute, why: (line: string) => void) => Policy | null;
};

export function createInspector({ api, policyFor }: InspectorOptions) {
  const inside = new AsyncLocalStorage<Record_>();
  const pages = new Map<string, Record_>();
  const own = new URL(api).origin;

  // the one place every call of a render goes through, whoever makes it: the
  // api of a loader, a server component's own fetch, middleware.ts
  const real = globalThis.fetch;
  const watched = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const record = inside.getStore();
    if (!record) return real(input, init);
    const call: InspectedCall = { method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(), path: "", query: [], status: null, ms: 0 };
    try {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === own) {
        call.path = shownPath(url.pathname);
        call.query = [...new Set(url.searchParams.keys())];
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

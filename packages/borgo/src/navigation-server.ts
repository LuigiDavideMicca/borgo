// The door of a navigation by data (docs/design/navigation-format.md, section 4): `?__borgo=nav` with the header
// X-Borgo-Nav. It is the props' door with another answer: the same middleware, guards, loaders and permissions have
// spoken before anything here draws, and server.ts asks it at the places where it asks for props. Open only where the
// build left what an answer is made from and BORGO_NAVIGATION=1 is set; otherwise a request for one is a request for the
// document, as it was before this existed.
//
// What leaves is always an answer in the format, or a refusal in plain text, and never a document. An answer that draws
// no page says why and nothing else: no name of a file of templates, of a component or of the page.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipStream, pickEncoding } from "./compress";
import { entriesStay, routeScripts, type ClientEntryIndex } from "./client-entries";
import { routeCsp } from "./csp";
import { Kept } from "./kept";
import { csrfRuntime, pageFrames, withCsrf, withIslandWatch } from "./internal";
import { overKey, readNavigation, type NavigationRecord } from "./navigation-build";
import type { DrawnPart, LiveAsk, LivePart, PartLines } from "./live-server";
import { goAnswer, loadAnswer, navigationAnswer, navigationPart, pageComponents, Segment, type LoadReason, type PageComponents } from "./navigation-writer";
import { jsonLdTexts, NOT_FOUND_HEADER, safeHeadAttrs, safeHeadLink, slotProps, splitLayoutData, type Head, type Intercept, type Route, type RouteParamValues } from "./router";
import { apiContexts } from "./api-context";
import { permissionsContext } from "./permission-context";
import { errorStatus } from "./undecided";
import { fulfilledNow, LIVE_HEADER, partsAnswer, SHARED_RENDER_HEADER, withCookies, type RunLoaderFn } from "./util";
import { viewTransitionOf } from "./view-transition";
import { RENDER_ERRORED_HEADER } from "./isr";

// Every context of borgo's own that something on a page may read (navigation-writer.ts, `own`): the framework provides
// them around the page, and no component of an app does. (Said here and not beside them: that file is in every browser
// bundle too)
export const borgoContexts = (): ReadonlySet<unknown> => {
  const { react: _, ...contexts } = csrfRuntime() ?? { react: null };
  return new Set([...Object.values(contexts), pageFrames(), permissionsContext(), ...apiContexts()].filter(Boolean));
};

export const NAV_HEADER = "X-Borgo-Nav";
// the names of the sets of templates the tab has
export const NAV_HELD_HEADER = "X-Borgo-Tpl";
// on a shared render: the front's page cache must not keep this one, and why (navigation.go)
export const NAV_PRIVATE_HEADER = "X-Borgo-Nav-Private";

const SAID: Record<string, string> = {
  "Content-Type": "application/x-borgo-nav; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Borgo": "nav",
  Vary: "Accept-Encoding",
};
// what the app may add to an answer (next({ headers })), and what is the format's alone: an answer that another cache
// kept, or that a browser took for something else, is what these are for
const OURS = /^(?:content-.*|cross-origin-resource-policy|cache-control|(?:.*-)?cdn-cache-control|surrogate-.*|edge-.*|expires|pragma|etag|last-modified|x-content-type-options|x-borgo.*|vary|location)$/i;

export type NavigationDeps = {
  React: typeof import("react");
  // borgo's renderer, or null where it is off in this process
  engine: () => Promise<any>;
  runLoader: RunLoaderFn;
  // the head, the language and the tree around a page, as its document has them (util.ts, pageParts)
  parts: (req: Request, route: Route, props: Record<string, unknown>, params: RouteParamValues, status: number, held: string | null) => PageSaid;
  // the files of the layouts above a page, from the outermost in
  layoutsOf: (route: Route) => readonly string[];
  // and the files that stand in the slots of each, by the slot's name
  slotsOf: (route: Route) => ReadonlyArray<Readonly<Record<string, string>>>;
  // the client components of a page: the values of its table, and its entry
  components: ReadonlyMap<string, { file: string; values: () => Promise<readonly unknown[]> }>;
  Boundary: unknown;
  // (navigation-place.ts)
  Place: unknown;
  // the scripts of client/, as the build wrote them
  entries: ClientEntryIndex;
  redact: (route: Route) => (text: string) => string;
  onError: (req: Request, error: unknown) => void;
  // whose page it is, in an app with tenants: a tab of another's, or of a configuration that is no more, loads a document
  stampFor?: (req: Request) => string;
  // in an app that has islands: those of one answer (adapter-server.ts)
  adapterIslands?: () => import("./adapter-server").AnswerIslands;
  // what usePermissions() reads, around a page
  permitted?: (req: Request, element: import("react").ReactNode) => import("react").ReactNode;
  // as a document's (util.ts, RenderPageOptions)
  page?: { left(req: Request): void; over(req: Request): void };
  // borgo-framework/keep, in an app that has it: whose the render is, and what the front is told of a shared one
  keeping?: { page(route: Route, client?: { has(type: object): boolean }): unknown; seal(headers: Headers): void; readonly watches: boolean; frame(lines: string, guarded: boolean, are: true): { head: string; html: string } | null };
  // the tree around a page alone (util.ts, pageAround), and whether a shared render left the word of its guards to the front
  around: (req: Request, route: Route, params: RouteParamValues) => PageSaid["around"];
  verdictFirst: (req: Request, route: Route) => boolean;
  slotFailure: (req: Request) => string | null;
};
// `told`: the language as the tab is told of it, without the messages it holds
export type PageSaid = { head: Head; told: unknown; around: (element: import("react").ReactNode) => import("react").ReactNode };
export type NavigationServer = ReturnType<typeof navigationServer>;

const text = (status: number, said: string, headers: Record<string, string> = {}) =>
  new Response(said, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", ...headers } });

// A layout is the same one from page to page while the parameters of its own path are (section 2.3), and so is the page in a
// slot: its file is given with a / in place of its ending
export const layoutAddress = (file: string, params: RouteParamValues): string =>
  [...file.matchAll(/\[(?:\[?\.\.\.)?(\w+)\]?\]\//g)].map(([, name]) => `${name}=${JSON.stringify((params as Record<string, unknown>)[name!] ?? null)}`).join("&");

export function openNavigation(genDir: string, outDir: string, deps: NavigationDeps): ReturnType<typeof navigationServer> | null {
  const record = readNavigation(genDir);
  if (!record) return null;
  return navigationServer(record, deps);
}

export function navigationServer(record: NavigationRecord, deps: NavigationDeps) {
  const sets = new Map(Object.entries(record.templates).map(([name, all]) => [name, new Set(Object.keys(all))]));
  const { React } = deps;
  const h = React.createElement as (...args: any[]) => any;
  const encoder = new TextEncoder();
  const kept = new Map<string, Promise<PageComponents>>();
  const stamped = new Map<string, string>();
  const idFor = (req: Request): string => {
    const stamp = deps.stampFor?.(req);
    if (stamp === undefined) return record.build;
    let id = stamped.get(stamp);
    if (!id) {
      if (stamped.size > 4096) stamped.clear();
      stamped.set(stamp, (id = createHash("sha256").update(`${record.build}#${stamp}`).digest("hex").slice(0, 16)));
    }
    return id;
  };
  const isShared = (req: Request) => req.headers.get(SHARED_RENDER_HEADER) === "1";

  const send = (req: Request, body: BodyInit, status: number, more: Record<string, string> = {}) => new Response(body, { status, headers: { ...SAID, ...more } });
  // an answer that draws nothing. (The front keeps none: what it says is of one build, or of one visitor)
  // (a status that has no body has nothing to say it with)
  const nothing = (req: Request, lines: string, status: number) => send(req, lines, status === 204 || status === 205 || status === 304 ? 200 : status, isShared(req) ? { [NAV_PRIVATE_HEADER]: "it draws no page" } : {});
  // (a request of no tenant is an error wherever it is asked, here too: then no build is named)
  const nobody = (req: Request) => {
    try {
      return { build: idFor(req), route: "" };
    } catch {
      return { build: "", route: "" };
    }
  };
  const load = (req: Request, reason: LoadReason, status = 200) => nothing(req, loadAnswer(nobody(req), reason), status);
  const go = (req: Request, location: string) => {
    const at = new URL(req.url);
    let to = location;
    // (an address written from where it stands, as a browser reads Location: from the page, not from what asked for its data)
    if (!/^(?:[a-z][\w+.-]*:|\/)/i.test(location)) {
      const from = new URL(location, `http://from.invalid${at.pathname}${withoutOurs(at.search)}`);
      to = from.pathname + from.search + from.hash;
    }
    return nothing(req, goAnswer(nobody(req), to), 200);
  };

  // the slots a page may be shown in over another one, each in the component that shows it there: here, and in the document
  const places = new Set(Object.keys(record.overs ?? {}).map((key) => key.split(" ")[0]!));
  const placed = (layout: string, shown: Record<string, unknown>) => {
    for (const slot in shown) if (places.has(`${layout}@${slot}`)) shown[slot] = h(deps.Place, { name: `${layout}@${slot}` }, shown[slot]);
  };
  // (Kept: a layout may hand its page or a slot to a client component, which places it and reads none of it, as in the
  // document. What stood there without its segment was the same place at every address)
  const segment = (said: { name: string; address: string; fallback?: unknown }, held: unknown) => h(Kept, null, h(Segment, said, held));
  // the page in its layouts, each under its name: what a document draws (server.ts, composeElement), with a segment where
  // that has a boundary
  const compose = (route: Route, props: Record<string, unknown>, params: RouteParamValues, address: string) => {
    const { page, layouts, slots, bare } = splitLayoutData(props);
    const around = deps.layoutsOf(route);
    const beside = deps.slotsOf(route);
    let element = segment({ name: route.file, address, fallback: route.module.ErrorBoundary ?? null }, h(route.module.default, page));
    for (let i = bare ? -1 : route.layouts.length - 1; i >= 0; i--) {
      const name = around[i] ?? `${i}`;
      const shown = slotProps({ createElement: h, Boundary: deps.Boundary as never, Suspense: React.Suspense }, route, i, slots, 0);
      for (const slot in shown) {
        // (a slot whose file is not known here is anew at every address)
        const file = beside[i]?.[slot];
        shown[slot] = segment({ name: file ?? `${name}@${slot}`, address: file ? layoutAddress(file.replace(/\.\w+$/, "/"), params) : address }, shown[slot]);
      }
      placed(name, shown);
      const given = route.slots?.[i] ? { ...(layouts[i] ?? {}), ...shown } : (layouts[i] ?? null);
      element = segment({ name, address: layoutAddress(name, params) }, h(route.layouts[i]!.default, given, element));
    }
    return element;
  };
  // a page shown over another: what goes in the slot. It is a page, and at another address another one
  const composeOver = ({ slot, module }: Intercept, props: Record<string, unknown>, name: string, address: string) =>
    segment({ name, address }, slotProps({ createElement: h, Boundary: deps.Boundary as never, Suspense: React.Suspense }, { slots: [{ [slot]: module }] }, 0, [{ [slot]: splitLayoutData(props).page }] as never, 0)[slot]);
  const headOf = (head: Head) => {
    const meta = (head.meta ?? []).map((one) => Object.fromEntries(safeHeadAttrs(one)));
    const links = (head.links ?? []).map((one) => safeHeadLink(one)).filter((one) => one !== null).map((one) => Object.fromEntries(one));
    const ld = jsonLdTexts(head);
    return {
      ...(head.title ? { title: String(head.title) } : {}),
      ...(head.lang ? { lang: String(head.lang) } : {}),
      ...(meta.length ? { meta } : {}),
      ...(links.length ? { links } : {}),
      ...(ld.length ? { ld } : {}),
    };
  };

  // The interceptor `hit` stands in the slot of a layout above `origin`: what draws it was asked of the route table, and
  // where it goes is that layout's file and the slot (server.ts, interceptor)
  const over = (req: Request, url: URL, route: Route, params: RouteParamValues, { hit, origin, lets }: { hit: Intercept; origin: Route; lets: (set: string[]) => Promise<boolean> }, target: Route) =>
    page(req, url, route, params, 200, [], { hit, layout: deps.layoutsOf(origin)[hit.layout] ?? "", lets, target });

  async function page(req: Request, url: URL, route: Route, params: RouteParamValues, status: number, cookies: string[] = [], shown?: { hit: Intercept; layout: string; lets: (set: string[]) => Promise<boolean>; target: Route }): Promise<Response> {
    // before a loader runs: what it would draw is not for this tab
    if (url.searchParams.get("__borgo_build") !== idFor(req)) return load(req, "build", status);
    if (route.module.hydrate !== false) return load(req, "hydrate", status);
    // (over a page, the scripts, the title and the transitions are those of the page under it)
    const entries = shown ? [] : routeScripts(route);
    if (!entriesStay(entries, deps.entries)) return load(req, "entry", status);
    const drawn = shown ? record.overs?.[overKey(shown.layout, shown.hit.slot, route.file)] : route.file;
    const tpl = drawn === undefined ? undefined : record.routes[drawn];
    const file = tpl === undefined ? undefined : sets.get(tpl);
    const engine = await deps.engine();
    // (a page the build knew no template file of, or a renderer that is off here: the document is as ever)
    if (!file || !engine) return load(req, "error", status);
    const set = [...cookies];
    // the page being left refuses: nothing is shown over it, and the page asked for is opened as any other
    if (shown && !(await shown.lets(set))) return page(req, url, shown.target, params, status, set);
    const props = await deps.runLoader(req, route, params, (c) => set.push(...c));
    if (props instanceof Response) return withCookies(respond(req, props), set);
    const said = deps.parts(req, route, props, params, status, url.searchParams.get("__borgo_i18n"));
    const table = deps.components.get(drawn!);
    let components: PageComponents | undefined;
    if (table) {
      let made = kept.get(drawn!);
      if (!made) kept.set(drawn!, (made = table.values().then((values) => pageComponents(values, table.file))));
      made.catch(() => kept.delete(drawn!));
      components = await made;
    }
    const redact = deps.redact(route);
    const head = shown ? {} : headOf(said.head);
    const csp = routeCsp(route).key;
    let failed = false;
    // (the token of a form is the tab's own, read where it is: it is in no answer, and not in the render either)
    const owner = deps.keeping?.page(route, components?.table);
    const permitted = deps.permitted ?? ((_: Request, element: import("react").ReactNode) => element);
    const drawing = shown ? composeOver(shown.hit, props, `${shown.layout}@${shown.hit.slot}`, url.pathname) : compose(route, props, params, url.pathname);
    const others = deps.adapterIslands?.();
    const { lines, facts } = navigationAnswer(engine, React as never, permitted(req, withCsrf(said.around(others ? withIslandWatch(drawing, others.watch) : drawing) as never, "") as never) as never, {
      build: idFor(req), route: route.file, tpl: tpl!, file,
      ...(components ? { components } : {}),
      header: {
        // (a copy that is kept is for tabs that have it and tabs that have not)
        ...(isShared(req) || !req.headers.get(NAV_HELD_HEADER)?.split(/, */).includes(tpl!) ? { t: record.templates[tpl!] } : {}),
        ...(csp ? { csp } : {}),
        ...(entries.length ? { js: entries.map((name) => [deps.entries[name]!.js, ...deps.entries[name]!.css]) } : {}),
        ...(Object.keys(head).length ? { head } : {}),
        ...(shown ? { over: [shown.layout, shown.hit.slot] } : viewTransitionOf(route.module as never, route.layouts as never) ? { vt: true } : {}),
        ...(said.told ? { i18n: said.told } : {}),
      },
    }, {
      own: borgoContexts(),
      owner,
      ...(others ? { rows: others.rows } : {}),
      onError(error) {
        failed = true;
        deps.onError(req, error);
      },
    });
    // whoever asked has gone: nothing more of it is drawn
    const gone = () => (deps.page?.over(req), void lines.return!());
    if (req.signal.aborted) gone();
    else req.signal.addEventListener("abort", gone, { once: true });
    const first = (await lines.next()).value as string | undefined;
    if (first === undefined) throw new Error("the visitor left before the page was drawn");
    // the page itself threw: an error like a document's, with its status, its line in the log and its report
    if (facts.thrown) {
      deps.page?.over(req);
      throw facts.thrown.error;
    }
    const gzip = !!pickEncoding(req.headers.get("accept-encoding"), ["gzip"]);
    const coded: Record<string, string> = { ...(gzip ? { "Content-Encoding": "gzip" } : {}), ...(components?.code[0] && !/^\["load"/m.test(first) ? { "X-Borgo-Code": components.code[0][1] } : {}) };
    const whole = (all: string, more: Record<string, string> = {}) => {
      deps.page?.over(req);
      const bytes = encoder.encode(all);
      const sent = gzip ? Bun.gzipSync(bytes) : bytes;
      return withCookies(send(req, sent, status, { ...coded, ...more, "Content-Length": String(sent.byteLength) }), set);
    };
    // the front's page cache asks: read to its end, since only then is it known whether everybody may have it
    if (isShared(req)) {
      let all = first;
      for await (const more of lines) all += more;
      all = redact(all);
      const slot = deps.slotFailure(req);
      const why = facts.csrf ? "it holds a form with a token, which a document that is kept may not" : /\n\["load"/.test(all) ? "it draws no page" : "";
      const kept = new Headers();
      const framed = deps.keeping?.watches && !why && !failed && !slot ? deps.keeping.frame(all, deps.verdictFirst(req, route), true) : null;
      if (framed) kept.set(LIVE_HEADER, String(Buffer.byteLength(framed.head)));
      deps.keeping?.seal(kept);
      return whole(framed ? framed.head + framed.html : all, { ...Object.fromEntries(kept), ...(failed ? { [RENDER_ERRORED_HEADER]: "a part of the answer threw" } : slot ? { [RENDER_ERRORED_HEADER]: slot } : {}), ...(why ? { [NAV_PRIVATE_HEADER]: why } : {}) });
    }
    let ahead: Promise<IteratorResult<string>> | null = lines.next();
    if ((await fulfilledNow(ahead)) && (await ahead).done) return whole(redact(first));
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(redact(first)));
      },
      async pull(c) {
        const got = await (ahead ?? lines.next());
        ahead = null;
        if (got.done) deps.page?.over(req), c.close();
        else c.enqueue(encoder.encode(redact(got.value)));
      },
      cancel: gone,
    });
    const answer = withCookies(send(req, gzip ? gzipStream(body) : body, status, coded), set);
    deps.page?.left(req);
    return answer;
  }

  // The live parts of a kept answer, for the visitor who asks: its guards let them in (server.ts, answerParts)
  function parts(req: Request, route: Route, params: RouteParamValues, ask: LiveAsk, draw: (part: LivePart, n: number, around: (element: import("react").ReactElement) => import("react").ReactNode, nonce: string, lines: PartLines) => Promise<DrawnPart>): Response {
    const { token, tpl, sent } = ask.page.lines!;
    const redact = deps.redact(route);
    const others = deps.adapterIslands?.();
    const around = deps.around(req, route, params);
    const brought = new Set(sent);
    return partsAnswer(ask.parts, async (part, n) => {
      const lines: PartLines = async (element, { number }, options) =>
        navigationPart(await deps.engine(), React as never, element, { token, number: number!, file: sets.get(tpl)!, sent: brought }, { ...options, own: borgoContexts(), ...(others ? { rows: others.rows } : {}) });
      const drawn = await draw(part, n, (element) => withCsrf(around(others ? withIslandWatch(element, others.watch) : element) as never, ""), "", lines);
      return "html" in drawn ? { html: redact(drawn.html) } : drawn;
    }, () => "", (error) => deps.onError(req, error));
  }

  // A Response of the app's in place of the page - a loader's, a guard's, middleware.ts's: sent elsewhere is said, and
  // anything else is for the document to show. Its body stays here, and so do its headers but the cookies. notFound()
  // goes on as it is: what it means is decided where the document's is (server.ts, notFound)
  const respond = (req: Request, said: Response): Response => {
    if (said.status === 404 && said.headers.has(NOT_FOUND_HEADER)) return said;
    const location = said.headers.get("Location");
    const cookies = said.headers.getSetCookie();
    void said.body?.cancel().catch(() => {});
    return withCookies(location !== null && said.status >= 300 && said.status < 400 ? go(req, location) : load(req, "error", said.status >= 300 && said.status < 400 ? 200 : said.status), cookies);
  };

  return {
    build: record.build,
    // the entry of a page that has no client component, by its file
    runtime: record.runtime,
    idFor,
    // what a document says to the tab it is opened in (tab.ts, __BORGO_NAV__)
    forTab: (req: Request, route: Route) => [idFor(req), record.client, record.pages ?? 0, record.islands ?? 0, record.runtime ?? 0, ...(viewTransitionOf(route.module as never, route.layouts as never) ? [1] : [])],
    asked: (url: URL) => url.searchParams.get("__borgo") === "nav",
    // Whoever may not ask at all, before anything of the app has run: another method; an address opened as a page, or
    // taken by a cache, which has no header; another site's page, by the browser's own word
    refused(req: Request): Response | null {
      if (req.method !== "GET" && req.method !== "HEAD") return text(405, "a navigation is asked for with GET\n", { Allow: "GET, HEAD" });
      const from = req.headers.get("sec-fetch-site");
      if (req.headers.get(NAV_HEADER) !== "1" || (from !== null && from !== "same-origin")) return text(400, "this address is asked for by borgo's own navigation, and is no page\n");
      return null;
    },
    // The request as the app is told of it - a loader, a guard, middleware.ts: for the page's own address, as its document
    // is asked for. A page that draws its address, or that sends to a sign-in with the way back in it, is the same page
    told(req: Request): Request {
      const url = new URL(req.url);
      if (url.searchParams.get("__borgo") !== "nav") return req;
      const headers = new Headers(req.headers);
      headers.delete(NAV_HEADER);
      headers.delete(NAV_HELD_HEADER);
      return new Request(url.origin + url.pathname + withoutOurs(url.search), { method: req.method, headers, signal: req.signal });
    },
    mayAdd: (name: string): boolean => !OURS.test(name),
    page,
    parts,
    over,
    placed: (route: Route, layout: number, shown: Record<string, unknown>) => placed(deps.layoutsOf(route)[layout] ?? "", shown),
    go,
    respond,
    load,
    // an error that reached nobody's catch: the document has the app's page for it
    failed: (req: Request, error: unknown) => load(req, "error", errorStatus(error)),
  };
}

// the names a navigation adds to a page's address, and nothing else of it: what is left is written as it was
export const withoutOurs = (search: string): string => {
  const kept = search.slice(1).split("&").filter((pair) => pair && !/^__borgo(?:_build|_from|_i18n)?$/.test([...new URLSearchParams(pair.split("=")[0])][0]?.[0] ?? ""));
  return kept.length ? `?${kept.join("&")}` : "";
};

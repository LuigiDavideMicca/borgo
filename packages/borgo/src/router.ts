import { cspOf, type Csp } from "./csp";
import type { GivenPermissions } from "./permission-types";
import { isUndecided } from "./undecided";
import type { Theme } from "./theme";
import type { Site } from "./sites";
import type { TenantFact } from "./tenants";
import type { ComponentType, ReactNode } from "react";
import type { ApiClient } from "./api";
import type { Translate } from "./messages";

// api is the typed client for the go routes; apiUrl is the raw base url
// (e.g. http://localhost:3501/api) for anything the client doesn't cover.
// the incoming request's cookies are forwarded on every api call, so go
// handlers see the browser's session during ssr.
// the session the go front verified for this request, or null. An app types
// it by augmenting the interface:
//
//   declare module "borgo-framework" { interface Session { userId: number } }
//
// It is a fact go established, not a credential: the render service never
// holds SESSION_SECRET and never reads the cookie to decide who is asking.
export interface Session {
  [key: string]: unknown;
}

// what api/middleware.go handed over with borgo.Forward: the decision the
// go middleware already took - a role, a workspace - so a loader does not
// take it again. Empty when nothing was forwarded. Typed like Session:
//
//   declare module "borgo-framework" { interface Locals { role: string } }
export interface Locals {
  [key: string]: unknown;
}

// what the guards of a route handed down (2.0): each `export const guard` of
// a layout above the page, and the page's own, may return an object, and
// every guard under it, every loader of the route and its actions read the
// sum as `guarded`. Typed like Session:
//
//   declare module "borgo-framework" { interface GuardData { user: User } }
export interface GuardData {
  [key: string]: unknown;
}

type Segments<R extends string> = R extends `${infer A}/${infer B}` ? A | Segments<B> : R;
type ParamName<S extends string> = S extends `[[...${infer N}]]` ? N : S extends `[...${infer N}]` ? N : S extends `[${infer N}]` ? N : never;

// the params of a page, from its route as its file names it:
// RouteParams<"/docs/[...slug]"> is { slug: string[] }
export type RouteParams<R extends string> = {
  [S in Segments<R> as ParamName<S>]: S extends `[...${string}` | `[[...${string}` ? string[] : string;
};

// LoaderContext<"/docs/[...slug]"> types params from the route; a bare
// LoaderContext keeps the 1.2 shape, every value a string
type ParamsOf<P> = P extends string ? RouteParams<P> : P;

export type LoaderContext<P extends string | RouteParamValues = Record<string, string>> = {
  request: Request;
  params: ParamsOf<P>;
  api: ApiClient;
  apiUrl: string;
  session: Session | null;
  locals: Locals;
  // what the guards of the route handed down, {} when none did (2.0)
  guarded: GuardData;
  // Asks once per request. The loaders of a route - every layout's and the
  // page's - run side by side and cannot hand each other anything, and they
  // often need the same thing: the workspace the frame shows is the one the
  // page reads a role from. The first to ask under a key starts the work;
  // whoever asks under the same key, while it runs or after, is given the
  // same promise. A failure is everybody's who asked.
  //
  //   const view = await once("workspace", () => api("GET /api/w/{slug}", { params }));
  once: <T>(key: string, load: () => T | Promise<T>) => Promise<T>;
  // in an app with i18n.ts: the language the page is rendered in, and its
  // messages - all of them, on the server
  lang?: string;
  t: Translate;
  // the visitor's country, ISO 3166-1 alpha-2 in upper case, as the go front
  // decided it (borgo.Country); "" when unknown, and in a cached page's copy
  country: string;
  // in an app with theme.ts: the theme the visitor chose, from the cookie
  // borgo_theme, or theme.ts's default. A cached page is kept in one copy
  // per theme, so a copy's loader reads the theme of the copy
  theme?: Theme;
  // in an app with sites.ts: the site the request is for, decided by the go
  // front from its Host - its id, its origin and its data
  site?: Site;
} & TenantFact &
  // can, canEach and denied, for this request (2.0)
  GivenPermissions;
export type ActionContext<P extends string | RouteParamValues = Record<string, string>> = {
  request: Request;
  params: ParamsOf<P>;
  api: ApiClient;
  apiUrl: string;
  session: Session | null;
  locals: Locals;
  // what the guards of the route handed down before the action ran (2.0)
  guarded: GuardData;
  lang?: string;
  t: Translate;
  country: string;
  // the name of the action that runs: "delete" for a post to "?/delete", "default" for one without a name
  action?: string;
  // in an app with sites.ts: the site the request is for
  site?: Site;
} & TenantFact &
  GivenPermissions;

// A guard (2.0): `export const guard` on a _layout.tsx, for every page under
// it, or on a page. The guards of a route run before anything of the route
// is loaded - outermost layout first, the page's last, one after the other -
// on a document, on a client navigation's props, on a prefetch and before a
// form action. It is told what a loader is told, and `guarded`: what the
// guards above it handed down.
//
// It returns a Response to answer in the route's place - redirect("/login"),
// a 403 - and then no loader and no action of the route runs; nothing, to
// let the request through; or an object, which is let through and added to
// `guarded` for whoever is under it.
export type GuardContext<P extends string | RouteParamValues = Record<string, string>> = LoaderContext<P>;
export type Guard<P extends string | RouteParamValues = Record<string, string>> = (
  ctx: GuardContext<P>,
) => Response | Partial<GuardData> | void | null | undefined | Promise<Response | Partial<GuardData> | void | null | undefined>;

// a page's named actions: a post to the page's address with "?/name" runs the
// one of that name, a post without one runs "default"
export type Actions = Record<string, (ctx: ActionContext<any>) => Promise<Response | Record<string, unknown>>>;

// lang is the language of this page, for the <html> element: a site in more
// than one language says which one each page is in
// links are the <link> elements that say what a page is to other pages:
// its canonical address, the same page in another language, the next page
// of a list. Not the ones that load something - see safeHeadLink.
// jsonLd is structured data about the page - an Article, a BreadcrumbList,
// an Organization - written as one <script type="application/ld+json"> per
// object. See jsonLdTexts.
export type Head = {
  title?: string;
  meta?: Array<Record<string, string>>;
  links?: Array<Record<string, string>>;
  lang?: string;
  jsonLd?: JsonLd | readonly JsonLd[];
};

// one JSON-LD object: what schema.org describes, as plain JSON
export type JsonLd = { [key: string]: unknown };

// The text of each JSON-LD block of a head, ready to be the content of a
// <script type="application/ld+json">, the one form both halves write. A
// head is often built from data, so the text must not be able to end its
// element: every <, > and & is written as its \u escape, which JSON reads as
// the same character, so neither </script> nor <!-- can appear in it - the
// second matters too, since a script's text that opens a comment is read by
// the browser's double-escaped rules and the go front then cannot vouch for
// the page at the edge. An entry that is not an object, or that JSON cannot
// write (a cycle, a bigint), is dropped, here and in the browser alike,
// rather than failing the page.
export function jsonLdTexts(head: Head): string[] {
  const given = head.jsonLd;
  if (given === undefined || given === null) return [];
  const list: readonly unknown[] = Array.isArray(given) ? given : [given];
  const texts: string[] = [];
  for (const one of list) {
    if (!one || typeof one !== "object" || Array.isArray(one)) continue;
    let text: string | undefined;
    try {
      text = JSON.stringify(one);
    } catch {
      continue;
    }
    if (typeof text !== "string") continue;
    texts.push(
      text
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
        .replaceAll("&", "\\u0026")
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029"),
    );
  }
  return texts;
}

// what a lang attribute may hold: a language tag, and nothing that could
// close the attribute it is written into
export const safeLang = (lang: unknown): string | null =>
  typeof lang === "string" && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(lang) ? lang : null;

// What a page's head function is told besides its own props: what the
// layouts around it loaded, outermost first, null for one without a loader.
// A title that names the frame - "People · Acme" - reads it here, without
// the page's loader fetching the name again for the title alone.
// lang and alternates, in an app with i18n.ts: the language the page is in,
// and its address in each language (with "x-default") when it is under
// pages/[lang]/
export type HeadContext = {
  layouts: Array<Record<string, unknown> | null>;
  lang?: string;
  alternates?: Record<string, string>;
  // the messages the page ships, so that the title read on the server is
  // the one read after a client navigation
  t: Translate;
  // in an app with sites.ts: the site the page is served for
  site?: Site;
  // the origin the app's addresses are written under, a scheme and a host
  // with no slash after it: the site's in an app with sites.ts, else
  // i18n.ts's, else BORGO_ORIGIN's where the app runs. What a canonical link
  // and an og:url are written under; left out when none of them names one.
  // Never the Host of a request, which is whatever the client wrote
  origin?: string;
} & TenantFact;

export type HydrateMode = boolean | "visible";

// context handed to prerenderPaths during `borgo export`: the api is up and
// queryable, exactly like in a loader
export type PrerenderContext = {
  api: ApiClient;
  apiUrl: string;
  // a page under pages/[lang]/ is asked once per language, and told which
  lang?: string;
};

// a prerenderPaths entry: a value per param, a list for a catch-all
export type PrerenderParams = Record<string, string | number | Array<string | number>>;

export type PageModule = {
  default: ComponentType<any>;
  // runs before the page's loader and its actions, after the guards of the layouts above (2.0)
  guard?: Guard<any>;
  loader?: (ctx: LoaderContext<any>) => Promise<Record<string, unknown> | Response>;
  action?: (ctx: ActionContext<any>) => Promise<Response | Record<string, unknown>>;
  // named actions, beside or in place of action: a post to "?/name" runs actions[name]
  actions?: Actions;
  head?: Head | ((props: any, context: HeadContext) => Head);
  // What is shown in place of the page when rendering it throws in the
  // browser: the layouts around it stay, and reset renders the page again.
  // Without one, borgo shows a plain notice with a way to reload. On the
  // server a page that throws is still _500.tsx's.
  ErrorBoundary?: ComponentType<{ error: unknown; reset: () => void }>;
  hydrate?: HydrateMode;
  // static export: a page with a loader opts in with `prerender = true`; a
  // dynamic route lists its param sets with prerenderPaths
  prerender?: boolean;
  prerenderPaths?: (ctx: PrerenderContext) => PrerenderParams[] | Promise<PrerenderParams[]>;
  // isr: seconds a shared copy stays fresh, or "manual" for a page dropped
  // only by borgo.Revalidate / borgo.RevalidateTag; tags name the data the
  // page depends on. same grammar family as prerender: a flag on the module,
  // read at serve time
  revalidate?: number | "manual";
  tags?: string[];
  // isr, for a page written in more than one language: one shared copy is
  // kept per tag, a visitor is served the one their browser asks for, and
  // each is rendered with Accept-Language set to its one tag
  languages?: string[];
  // isr: the names of the query the page reads. The shared copy is keyed on
  // those and rendered with those alone; any other parameter a client
  // appends is ignored. [] for a page that reads none. Absent, the query as
  // sent is the key, and the page keeps a few copies of its queries
  cacheQuery?: string[];
  // in an app with i18n.ts: the namespaces of messages/<lang>.json the
  // browser is sent for this page, all of them when absent
  messages?: string[];
  // sources this page's documents add to the content security policy (csp.ts)
  csp?: Csp;
  // the entries of client/ this page's document loads, by name: "widgets"
  // for client/widgets.ts. New in 1.4
  scripts?: readonly string[];
  // true: a client navigation between this page and another that says true
  // runs inside a view transition; false opts it out under a layout that
  // says true. Absent, the nearest layout that says decides, and without
  // one there is none (1.4)
  viewTransition?: boolean;
};

// a layout is a frame around the pages below it, and a frame is often data:
// which workspace, who is signed in. Its loader takes what a page's takes and
// returns the same, a Response included - a redirect here answers for every
// page under the layout, and for their form actions. What it returns is the layout's own props, beside
// children; a page never sees it.
export type LayoutModule = {
  default: ComponentType<any>;
  // runs before any loader or action of a page under the layout (2.0)
  guard?: Guard<any>;
  loader?: (ctx: LoaderContext<any>) => Promise<Record<string, unknown> | Response>;
  // sources the documents of every page under it add to the policy
  csp?: Csp;
  // the entries of client/ every page under this layout loads. New in 1.4
  scripts?: readonly string[];
  // the view transitions of every page under it that does not say (1.4):
  // pages/_layout.tsx's true turns them on for the whole app
  viewTransition?: boolean;
};

// the props of a layout whose loader is L:
//
//   export default function Frame({ children, rooms }: LayoutProps<typeof loader>)
//
// and, for a layout with slots (2.0), their names: each is a prop beside children
//
//   export default function Frame({ children, activity }: LayoutProps<typeof loader, "activity">)
export type LayoutProps<L extends (...args: any[]) => unknown = () => {}, S extends string = never> = {
  children: ReactNode;
} & { [K in S]: ReactNode } & Exclude<Awaited<ReturnType<L>>, Response>;

// A slot page (2.0): a file of a folder (@name)/ beside a _layout.tsx. The
// layout is given it as the prop `name`, beside children: the file at the
// page's own place under the layout, else the slot's default.tsx - chosen
// for each route at build. It is part of the page it is shown with, not a
// route: no address, no head, no action, no guard, nothing kept on its own.
//
// loader returns the props of the slot's component, and is started with the
// route's other loaders, after its guards. One that throws is the slot's
// failure and nobody else's: ErrorBoundary is shown in its place, or a
// plain notice. Loading is the fallback of the <Suspense> the slot is
// rendered in, for a slot page that suspends while it renders.
export type SlotModule = {
  default: ComponentType<any>;
  loader?: (ctx: LoaderContext<any>) => Promise<Record<string, unknown>>;
  ErrorBoundary?: ComponentType<{ error: unknown; reset: () => void }>;
  Loading?: ComponentType<{}>;
};

// ---------------------------------------------------------------------------
// A page that throws while rendering in the browser took the whole tree with
// it: react unmounts a root nobody caught for, and the visitor was left with
// an empty page and nothing to click. Every page is rendered inside a
// boundary - the same one on the server, so the two trees have one shape
// and useId agrees - that catches it, shows the page's ErrorBoundary export
// or a plain notice, and leaves the layouts standing.

// (in a module of its own, route-boundary.ts: the entry of a server page holds this boundary too, and is not to be
// handed the rest of this file in a chunk it shares with the hydrated pages)
export { makeRouteBoundary } from "./route-boundary";

// Where the layouts' data rides: inside the page's props, under a key no
// loader returns by accident. Everything that carries props already carries
// it - the document, a client navigation, an action's answer, an export, a
// shared copy - so there is no second channel to keep in step with the
// first. One entry per layout of the route, outermost first, null for a
// layout without a loader. Absent when no layout has one: a route without
// layout loaders renders the bytes it always did. `false` in its place says
// the route is rendered without its layouts at all, which is how _500
// answers when the frame around it is what failed.
//
// Only loadRoute writes it. What a page's loader returns under this name is
// dropped there: props are often an api's answer spread out, and a caller
// who could choose one of its keys would be choosing the props of every layout.
export const LAYOUT_DATA = "borgo:layouts";

// Where the slots' data rides (2.0), by the same reasoning: one entry per
// layout of the route, each the props of its slots by name. Only the slots
// with a loader have an entry; one whose loader failed has { [SLOT_ERROR]:
// true } in place of props. Absent when no slot of the route has a loader.
export const SLOT_DATA = "borgo:slots";
export const SLOT_ERROR = "borgo:slot-error";

export type SlotData = Array<Record<string, Record<string, unknown>>>;

const plainObject = (one: unknown): one is Record<string, unknown> => one !== null && typeof one === "object" && !Array.isArray(one);

declare global {
  // (2.0) false in the browser's bundle of an app none of whose layouts has a
  // slot: the build substitutes it (build.ts, slotsDefine), every branch that
  // asks it folds, and the slots and the intercepted navigations are no code
  // its pages download. Written out where it is asked: held in a const it is
  // not folded. Where nothing substitutes it - the server, a test, a bundle
  // made by hand - it is undefined, and the code is all there
  var __BORGO_SLOTS__: boolean | undefined;
  // the same for an app that imports borgo-framework/mutation (build.ts, mutationsDefine)
  var __BORGO_MUTATIONS__: boolean | undefined;
  // false where no source asks for a subscription's `resume` or calls resubscribe() (client-uses.ts, usesDefine)
  var __BORGO_RESUME__: boolean | undefined;
  // false where no <Image> is given art or focus (client-uses.ts, usesDefine)
  var __BORGO_IMAGE_ART__: boolean | undefined;
  // false where images.ts lists no other site (build.ts, imageRemoteDefine)
  var __BORGO_IMAGE_REMOTE__: boolean | undefined;
  // true in the browser's bundle of a production build (build.ts, buildDefine), where a message the server or the build
  // says whole is its first words, and a branch for the server is not there
  var __BORGO_BROWSER__: boolean | undefined;
  // true in the bundle of an app built with BORGO_NAVIGATION (navigation-build.ts, navigationDefine), and asked for as
  // `=== true`: everywhere else, where nothing substitutes it too, the code is not there
  var __BORGO_NAVIGATION__: boolean | undefined;
  // ...and in one that has a page shown over a page by data; in the files of that router, the name of its own (navigation-over.ts)
  var __BORGO_OVERS__: string | boolean | undefined;
}

// The layouts' part alone: all there is to take apart in an app without
// slots, and what the browser's bundle of such an app holds - the slots' part
// below is then no code any of its pages downloads.
export function splitFrames(props: Record<string, unknown>): {
  page: Record<string, unknown>;
  layouts: Array<Record<string, unknown> | null>;
  bare: boolean;
} {
  if (!Object.hasOwn(props, LAYOUT_DATA)) return { page: props, layouts: [], bare: false };
  const { [LAYOUT_DATA]: carried, ...page } = props;
  if (!Array.isArray(carried)) return { page, layouts: [], bare: carried === false };
  const layouts = carried.map((one) => (one !== null && typeof one === "object" && !Array.isArray(one) ? one : null));
  return { page, layouts: layouts as Array<Record<string, unknown> | null>, bare: false };
}

export function splitLayoutData(props: Record<string, unknown>): ReturnType<typeof splitFrames> & { slots: SlotData } {
  if (!Object.hasOwn(props, SLOT_DATA)) return { ...splitFrames(props), slots: [] };
  const { [SLOT_DATA]: held, ...framed } = props;
  const slots = (Array.isArray(held) ? held.map((one) => (plainObject(one) ? one : {})) : []) as SlotData;
  return { ...splitFrames(framed), slots };
}

// What a layout is given beside children and its own data: each of its slots
// as an element, under the slot's name. One function for the server and the
// browser, so the two trees have one shape. A slot is rendered inside a
// boundary and a <Suspense> of its own: what it throws, and what it waits
// for, stay its own.
export function slotProps(
  deps: {
    createElement: (type: any, props?: any, ...children: any[]) => any;
    // makeRouteBoundary's; null where react's Component was not handed over
    Boundary: ComponentType<any> | null;
    Suspense: unknown;
  },
  route: { slots?: Array<Record<string, SlotModule>> },
  index: number,
  data: SlotData,
  resetOn: unknown,
  report?: (error: unknown, info: unknown) => void,
  // an intercepted page, shown in one slot in place of the slot's own page
  over?: { layout: number; slot: string; module: SlotModule; props: Record<string, unknown>; framed?: (element: any) => any } | null,
): Record<string, unknown> {
  const modules = route.slots?.[index];
  if (!modules) return {};
  const { createElement, Boundary, Suspense } = deps;
  const out: Record<string, unknown> = {};
  for (const [name, slotPage] of Object.entries(modules)) {
    const covered = over && over.layout === index && over.slot === name;
    const module = covered ? over.module : slotPage;
    const own = covered ? over.props : data[index]?.[name];
    const fallback = module.ErrorBoundary ?? slotNotice(createElement);
    let element =
      own && own[SLOT_ERROR] === true
        ? createElement(fallback, { error: new Error(`the slot ${slotFolder(name)} could not be loaded`), reset: reloadPage })
        : createElement(module.default, own ?? null);
    if (Suspense) element = createElement(Suspense, { fallback: module.Loading ? createElement(module.Loading) : null }, element);
    if (Boundary) element = createElement(Boundary, { fallback, resetOn, report }, element);
    // the data of a page shown over another is of its own address
    if (globalThis.__BORGO_MUTATIONS__ !== false && covered && over.framed) element = over.framed(element);
    out[name] = element;
  }
  return out;
}

// An interceptor (2.0): a slot page shown in the slot `slot` of the layout at
// `layout` of the chain, over the page on screen, when a client navigation
// from under that layout asks for the page of the file `target`. A full load
// of that address is the page itself.
export type Intercept = { layout: number; slot: string; target: string; module: SlotModule };

// The interceptor a navigation from `origin` to `target` is shown in, or null:
// one of the layouts above the page being left, for that page, in the same
// language. The browser asks this before it fetches and the render service
// asks it again of the request, from its own table: neither takes the other's word
export function interceptFor(
  origin: { intercepts?: Intercept[]; fixed?: Record<string, string> } | null | undefined,
  target: { file: string; fixed?: Record<string, string> },
): Intercept | null {
  if (!origin?.intercepts) return null;
  if ((origin.fixed?.lang ?? null) !== (target.fixed?.lang ?? null)) return null;
  return origin.intercepts.find((one) => one.target === target.file) ?? null;
}

// The page a navigation leaves, as the address `at` says it: what an
// interceptor under one of its layouts is behind. `told` is given what its
// guards hand down
export type LeftPage = { route: Route; params: RouteParamValues; at: string; told: (handed: GuardData) => void };

// The route an intercepted request loads. It is a request for the target's
// address, and one that runs code of the folder the interceptor is in, so
// nothing that could have refused either page is skipped, and each page is
// asked as its own document asks it:
//
// - the page being left first (`left`, passLeft), by a request of its own: its
//   address and its params, every guard and every loader above it and its own,
//   with a `once` and a `guarded` that hold nothing of the target's. A rule
//   there may read the address in any of these ways, or by what a guard above
//   it made of it, and what it is told of another page is not what it judges;
// - then the target: every layout is a gate, its guard and then its loader. A
//   layout's loader that answers with a Response answers for every page under
//   it (docs/pages-and-routing.md, "A layout with data"), and that holds here;
//   what it returns otherwise is shown nowhere and is dropped;
// - then the page's guard, and the page's loader: it gives the props, or -
//   when the interceptor has a loader of its own - is a gate before that one,
//   which is code of both places: it is handed what the guards of both handed
//   down, the target's over the other's.
//
// A layout above both pages is asked twice, as it is by two documents. The
// gates of the target run one after the other, as guards do: a layout's loader
// is not started beside the others here, because a loader under a gate that
// refuses must not have run
export function interceptedRoute(target: Route, hit: Intercept, origin?: { route: Route; params: RouteParamValues; at: string }): Route {
  const gated = (layout: LayoutModule): LayoutModule => {
    const { loader: _, guard: __, ...rest } = layout;
    const gate = gateOf(layout, target.file);
    return (gate ? { ...rest, guard: gate } : rest) as LayoutModule;
  };
  let below = {} as GuardData;
  const own = hit.module.loader as ((ctx: LoaderContext<RouteParamValues>) => unknown) | undefined;
  const page = own ? gateOf(target.module, target.file) : target.module.guard;
  const loader = own && ((ctx: LoaderContext<RouteParamValues>) => own(withOwn(ctx, { guarded: Object.freeze({ ...below, ...ctx.guarded }) as GuardData })));
  return {
    ...target,
    module: { ...target.module, guard: page as PageModule["guard"], ...(loader ? { loader: loader as PageModule["loader"] } : {}) },
    layouts: target.layouts.map(gated),
    slots: undefined,
    intercepts: undefined,
    ...(origin ? { left: { ...origin, told: (handed) => void (below = handed) } } : {}),
  };
}

// Whether the page being left lets this visitor in. `ctx` is of a request for
// its address. Its guards and then its loaders, as loadRoute runs them and told
// what they are told there, but a loader after the other: none has run past one
// that refused. What they return is dropped. Its slots are not asked: one that
// fails or refuses is a corner of a page
export async function passLeft(left: LeftPage, ctx: LoaderContext<RouteParamValues>): Promise<boolean> {
  const passed = await passGuards(left.route, ctx);
  if (passed instanceof Response) return refusal(passed);
  left.told(passed.guarded);
  for (const loader of [...left.route.layouts.map((layout) => layout.loader), left.route.module.loader]) {
    const loaded = await loader?.(contextFor(passed));
    if (loaded instanceof Response) return refusal(loaded);
    unread(loaded);
  }
  return true;
}

const refusal = (said: Response): false => {
  void said.body?.cancel().catch(() => {});
  return false;
};

// a promise among data nobody is shown is what a page streams: nobody waits for it, nor for its failure. At any depth a
// page would have it at, and not through a table of a hundred thousand rows: value by value, never the list of them first,
// which for a file's bytes stops the process for seconds. No getter is run
export const unread = (data: unknown, depth = 0, seen = { left: 10_000 }): void => {
  if (data instanceof Promise) return void data.catch(() => {});
  if (typeof data !== "object" || data === null || depth > 8 || ArrayBuffer.isView(data)) return;
  const own = (key: string | number) => unread(Object.getOwnPropertyDescriptor(data, key)?.value, depth + 1, seen);
  if (Array.isArray(data)) for (let i = 0; i < data.length && --seen.left >= 0; i++) own(i);
  else
    for (const key in data) {
      if (--seen.left < 0) return;
      own(key);
    }
};

const withOwn = <T extends object>(ctx: T, change: Partial<T>): T =>
  Object.defineProperties(copyOf(ctx), Object.getOwnPropertyDescriptors(change)) as T;

// The contexts whose fields are all plain values: what the server makes for a
// visitor's own request (plainContext), and the copies of one. Never one an app
// or a test wrote, nor that of a shared copy, whose fields say when they are read
const plain = /* @__PURE__ */ new WeakSet<object>();
export const plainContext = <T extends object>(ctx: T): T => (plain.add(ctx), ctx);

// Copied by descriptor, not spread: a spread reads every getter, and reading
// country on a shared render is what warns. Where there is none a spread is the
// same copy, and this runs twice for every page there is
const copyOf = <T extends object>(ctx: T): T => (plain.has(ctx) ? plainContext({ ...ctx }) : (Object.defineProperties({}, Object.getOwnPropertyDescriptors(ctx)) as T));

// A module's guard and loader as one guard: the guard, then the loader told
// what the guard handed down; a Response from either is the answer, and what
// the loader returns is dropped. Undefined for a module with neither
function gateOf(
  module: { guard?: unknown; loader?: (ctx: any) => unknown },
  file: string,
): Guard<RouteParamValues> | undefined {
  const { guard, loader } = module;
  if ((guard === undefined || guard === null) && !loader) return undefined;
  return async (ctx) => {
    // (an app's guard has it before it is copied, and may give it a getter)
    plain.delete(ctx);
    let said: unknown;
    if (guard !== undefined && guard !== null) {
      if (typeof guard !== "function") throw new Error(`the guard export of pages/${file}, or of a layout above it, must be a function [BORGO_E4008]`);
      said = await (guard as Guard<RouteParamValues>)(ctx);
      // a Response answers; anything that is no object is the mistake passGuards names
      if (said instanceof Response || (said !== undefined && said !== null && (typeof said !== "object" || Array.isArray(said)))) return said as Response;
    }
    if (loader) {
      const handed = Object.freeze({ ...(ctx.guarded ?? {}), ...((said as object | null | undefined) ?? {}) }) as GuardData;
      const loaded = await loader(contextFor(withOwn(ctx, { guarded: handed }) as LoaderContext<RouteParamValues>));
      if (loaded instanceof Response) return loaded;
      unread(loaded);
    }
    return said as GuardData | undefined;
  };
}

const reloadPage = () => {
  if (typeof location !== "undefined") location.reload();
};

// what a slot shows when it failed and its page has no ErrorBoundary: one
// component per createElement, so that react sees the same type on every render
const notices = new WeakMap<object, ComponentType<any>>();
function slotNotice(createElement: (type: any, props?: any, ...children: any[]) => any): ComponentType<any> {
  let notice = notices.get(createElement);
  if (!notice) {
    notice = () => createElement("div", { role: "alert", "data-borgo-slot-error": "" }, "This part of the page could not be loaded.");
    notices.set(createElement, notice);
  }
  return notice;
}

type Loaded = Record<string, unknown> | Response;

// What notFound() marks its answer with. The server reads it on the way out
// and answers with the app's own 404 page in its place: the header itself
// never leaves the process.
export const NOT_FOUND_HEADER = "X-Borgo-Not-Found";

// a page's own answer, without a key of the layouts' name or of the slots'
function ownProps(loaded: Loaded | null | undefined): Loaded {
  if (loaded instanceof Response) return loaded;
  if (!loaded || (!Object.hasOwn(loaded, LAYOUT_DATA) && !Object.hasOwn(loaded, SLOT_DATA))) return loaded ?? {};
  const { [LAYOUT_DATA]: _, [SLOT_DATA]: __, ...own } = loaded;
  return own;
}

// each loader its own context: what one does to params is not what the
// next one reads
const contextFor = (ctx: LoaderContext<RouteParamValues>): LoaderContext<RouteParamValues> => {
  const own = copyOf(ctx);
  own.params = Object.fromEntries(Object.entries(ctx.params).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  return own;
};

// started now, awaited later: a rejection nobody is waiting on yet must not
// be an unhandled one, and a response nobody will read keeps its connection open
function started<T>(run: () => T | Promise<T>): Promise<T> {
  const running = Promise.resolve().then(run);
  running.catch(() => {});
  return running;
}
function dropped(running: Promise<unknown> | null) {
  running?.then(
    (value) => {
      if (value instanceof Response) void value.body?.cancel().catch(() => {});
    },
    () => {},
  );
}

// (packages) A layout as a gate alone: what a page a package mounts with its
// own layout has in place of each layout of the app above its mount. The
// layout's guard and loader run before the page's, and can answer for it, as
// they do for the app's own pages under that layout; nothing of the layout
// is rendered, and what its loader returns is dropped. In the browser, where
// neither export exists, it is the frame that renders its children
const passThrough = ({ children }: { children?: unknown }) => children ?? null;
export function gateLayout(layout: LayoutModule, _file?: string): LayoutModule {
  // the guard as a guard and the loader as a loader, each where the router
  // runs the app's own: every guard of the chain, outermost first, before
  // any loader - an outer layout's loader never starts ahead of an inner guard
  const gate: { default: typeof passThrough; guard?: unknown; csp?: unknown; loader?: (ctx: LoaderContext<RouteParamValues>) => Promise<Loaded> } = { default: passThrough };
  // each read once: what is asked about is what is kept
  const guard: unknown = layout.guard;
  if (guard !== undefined && guard !== null) gate.guard = guard;
  // and its policy: what the app's layout says of the documents below it - a
  // subtree with "frame-src": ["'none'"] - holds for a package mounted there
  // with its own layouts, as its guard does
  const csp = cspOf(layout, "a _layout.tsx above a package's mount: csp");
  if (csp !== undefined) gate.csp = csp;
  const loader = layout.loader as ((ctx: LoaderContext<RouteParamValues>) => unknown) | undefined;
  if (loader) {
    gate.loader = async (ctx) => {
      const loaded = await loader(ctx);
      return loaded instanceof Response ? loaded : {};
    };
  }
  return gate as unknown as LayoutModule;
}

// The guards of a route, in the order they run: each layout's, outermost
// first, then the page's
export function routeGuards(route: { module: { guard?: unknown }; layouts: ReadonlyArray<{ guard?: unknown }>; file?: string }): unknown[] {
  return [...route.layouts.map((layout) => layout.guard), route.module.guard].filter((guard) => guard !== undefined && guard !== null);
}

const kindOf = (value: unknown) => (Array.isArray(value) ? "an array" : `a ${typeof value}`);

// Runs them, one after the other: the next is not started until the one
// before has let the request through. The first Response is the answer.
// Otherwise the context the loaders are to be given: the caller's, with what
// the guards handed down, which nobody under them can change
async function passGuards(route: Route, ctx: LoaderContext<RouteParamValues>): Promise<Response | LoaderContext<RouteParamValues>> {
  // cast, here and below: an app that names its keys in GuardData makes {} no GuardData
  let handed = Object.freeze({ ...(ctx.guarded ?? {}) }) as GuardData;
  const withHanded = () => {
    const own = copyOf(ctx);
    own.guarded = handed;
    return own;
  };
  for (const guard of routeGuards(route)) {
    if (typeof guard !== "function") {
      throw new Error(`the guard export of pages/${route.file}, or of a layout above it, must be a function [BORGO_E4008]`);
    }
    const said = await (guard as Guard<RouteParamValues>)(contextFor(withHanded()));
    if (said instanceof Response) return said;
    if (said === undefined || said === null) continue;
    if (typeof said !== "object" || Array.isArray(said)) {
      throw new Error(
        `a guard of pages/${route.file} returned ${kindOf(said)}: a guard returns a Response to answer, nothing to let the request through, or an object to hand down`,
      );
    }
    handed = Object.freeze({ ...handed, ...said }) as GuardData;
  }
  return withHanded();
}

// Runs the loaders of a route: its layouts' and its own, started together - a
// layout level does not add a round trip. They are heard outermost first, and
// the first that throws or answers with a Response decides without waiting
// for the ones under it: a layout that redirects the signed-out does so
// whatever the page would have said, failed to say, or is still asking.
//
// The page's loader has started by then all the same. A guard in a layout
// decides what is answered, not what is asked of the api: what must not even
// be asked belongs to middleware.ts, or to the api itself.
//
// bare is for _500: the frame around the error page may be what failed, and
// an error page that needs it is no error page. A layout loader that throws
// or answers there leaves the page rendered without its layouts.
//
// (2.0) The guards come before all of it: none of the loaders is started
// until every guard of the route has let the request through, so what a
// guard refuses is not asked of the api at all.
export async function loadRoute(
  route: Route,
  given: LoaderContext<RouteParamValues>,
  { bare = false, onSlotError }: { bare?: boolean; onSlotError?: (error: unknown, slot: string) => void } = {},
): Promise<Loaded> {
  const page = route.module.loader;
  let passed: Response | LoaderContext<RouteParamValues> | null = null;
  try {
    passed = await passGuards(route, given);
  } catch (error) {
    if (!bare) throw error;
  }
  if (passed === null || passed instanceof Response) {
    if (!bare) return passed as Response;
    // the error page under a guard that answered, or failed: drawn without
    // its layouts, and from no data - its own loader is a loader of the
    // route, and no loader of a route runs past a guard that refused
    void passed?.body?.cancel().catch(() => {});
    return { [LAYOUT_DATA]: false };
  }
  const ctx = passed;
  const slotted = (route.slots ?? []).some((slots) => Object.values(slots).some((slot) => slot.loader));
  if (!slotted && !route.layouts.some((layout) => layout.loader)) return ownProps(page ? await page(ctx) : {});
  const frames = route.layouts.map((layout) => (layout.loader ? started(() => layout.loader!(contextFor(ctx))) : null));
  const own = started(() => (page ? page(contextFor(ctx)) : {}));
  // (2.0) the slots' loaders with them: a slot's answer, or its failure, is its own
  const asked = slotted
    ? (route.slots ?? []).map((slots) =>
        Object.entries(slots)
          .filter(([, slot]) => slot.loader)
          .map(([name, slot]) => ({ name, running: started(() => slot.loader!(contextFor(ctx))) })),
      )
    : [];
  const dropSlots = () => asked.forEach((slots) => slots.forEach((slot) => dropped(slot.running)));
  const data: Array<Record<string, unknown> | null> = [];
  for (let i = 0; i < frames.length; i++) {
    let loaded: Loaded | null | undefined = null;
    let failed = false;
    try {
      loaded = await frames[i];
    } catch (error) {
      if (!bare) {
        frames.slice(i + 1).forEach(dropped);
        dropped(own);
        dropSlots();
        throw error;
      }
      failed = true;
    }
    if (failed || loaded instanceof Response) {
      frames.slice(i + 1).forEach(dropped);
      dropSlots();
      if (!bare) {
        dropped(own);
        return loaded as Response;
      }
      dropped(frames[i]);
      const alone = ownProps(await own);
      return alone instanceof Response ? alone : { ...alone, [LAYOUT_DATA]: false };
    }
    // a slot is a prop of its layout: a key of the layout's data under the same name would be one of the two
    const taken = frames[i] && loaded ? Object.keys(route.slots?.[i] ?? {}).find((name) => Object.hasOwn(loaded as object, name)) : undefined;
    if (taken !== undefined) {
      frames.slice(i + 1).forEach(dropped);
      dropped(own);
      dropSlots();
      throw new Error(`a layout's loader of pages/${route.file} returned "${taken}", which is the name of its slot ${slotFolder(taken)}: rename one of the two [BORGO_E4009]`);
    }
    data.push(frames[i] ? (loaded ?? {}) : null);
  }
  const alone = ownProps(await own);
  if (alone instanceof Response) {
    dropSlots();
    return alone;
  }
  if (!slotted) return { ...alone, [LAYOUT_DATA]: data };
  const slots: SlotData = [];
  for (const layer of asked) {
    const held: Record<string, Record<string, unknown>> = {};
    for (const { name, running } of layer) {
      try {
        const loaded: unknown = await running;
        if (loaded instanceof Response) {
          void loaded.body?.cancel().catch(() => {});
          throw new Error(
            `the loader of the slot ${slotFolder(name)} of pages/${route.file} returned a Response: a slot's loader returns props - what answers for the page is its guard, or its own loader`,
          );
        }
        held[name] = plainObject(loaded) ? loaded : {};
      } catch (error) {
        // a question nobody answered is no corner of a page: the whole of it
        // is asked for again
        if (isUndecided(error) && !bare) {
          dropSlots();
          throw error;
        }
        held[name] = { [SLOT_ERROR]: true };
        onSlotError?.(error, slotFolder(name));
      }
    }
    slots.push(held);
  }
  return { ...alone, [LAYOUT_DATA]: data, [SLOT_DATA]: slots };
}

// A slot that failed to load leaves a document that is a 200 with a broken
// corner. The request is marked, for whoever is about to keep that document
// for everybody: the front's page cache, borgo export
const slotFailures = new WeakMap<Request, string>();
export const noteSlotFailure = (req: Request, slot: string): void => void slotFailures.set(req, `the slot ${slot} failed to load`);
export const slotFailureOf = (req: Request): string | null => slotFailures.get(req) ?? null;

// what the guards handed down for a request about to run an action: kept
// beside the request, for the action's context
const guardedByRequest = new WeakMap<Request, GuardData>();
export const rememberGuarded = (req: Request, guarded: GuardData): void => void guardedByRequest.set(req, guarded);
export const guardedOf = (req: Request): GuardData => guardedByRequest.get(req) ?? ({} as GuardData);

// The layouts' loaders alone, for a request that is about to change
// something: a form action runs before any loader, and a layout that turns
// the signed-out away has to turn them away from the action too. Null when
// every layout lets the request through.
//
// (2.0) And the guards before them, the page's included: an action runs
// past every guard of its route or not at all. handed is told what they
// handed down, for the action to read.
export async function guardRoute(
  route: Route,
  given: LoaderContext<RouteParamValues>,
  handed?: (guarded: GuardData) => void,
): Promise<Response | null> {
  const passed = await passGuards(route, given);
  if (passed instanceof Response) return passed;
  const ctx = passed;
  handed?.(ctx.guarded);
  const frames = route.layouts.map((layout) => (layout.loader ? started(() => layout.loader!(contextFor(ctx))) : null));
  for (let i = 0; i < frames.length; i++) {
    let loaded: Loaded | null | undefined;
    try {
      loaded = await frames[i];
    } catch (error) {
      frames.slice(i + 1).forEach(dropped);
      throw error;
    }
    if (loaded instanceof Response) {
      frames.slice(i + 1).forEach(dropped);
      return loaded;
    }
  }
  return null;
}

export type Route = {
  pattern: string;
  file: string;
  module: PageModule;
  layouts: LayoutModule[];
  // (2.0) the slot pages of each layout for this route, by slot name: one
  // entry per layout, absent when no layout of the route has a slot
  slots?: Array<Record<string, SlotModule>>;
  // an intercepted request: the page it comes from, which is asked first (passLeft)
  left?: LeftPage;
  // (2.0) the interceptors of the layouts above this page: what a client
  // navigation from it shows in a slot, in place of loading the target
  intercepts?: Intercept[];
  // a route of pages/[lang]/: its language and the key its address was made from
  i18n?: { lang: string; key: string };
  // params its address fixes rather than reads: the language, a pathnames key's
  fixed?: Record<string, string>;
};

// percent-encodings of unreserved characters are aliases of the plain
// spelling (rfc 3986: %77 IS w), and every alias the router accepted became
// its own isr cache key - /ne%77s stored a second copy of /news, and a
// flood of spellings stored one render pair each, unbounded (measured, 15
// spellings -> 12 extra stored renders). collapsed once at the door with a
// 308, so routing, caching and metrics all see one spelling. only
// unreserved octets decode - %2F stays %2F, a param carrying a slash keeps
// it - and a kept triplet gets uppercase hex, the rfc's canonical form, so
// hex-case aliases collapse too. malformed escapes pass through untouched
const UNRESERVED = /[A-Za-z0-9\-._~]/;
const HEX = /[0-9a-fA-F]/;
export function canonicalPath(pathname: string): string {
  // nearly every address is in its one spelling already
  if (!/%|\/\/|.\/$/s.test(pathname)) return pathname;
  let out = "";
  for (let i = 0; i < pathname.length; i++) {
    const c = pathname[i]!;
    if (c !== "%" || !HEX.test(pathname[i + 1] ?? "") || !HEX.test(pathname[i + 2] ?? "")) {
      out += c;
      continue;
    }
    const hex = pathname.slice(i + 1, i + 3);
    const decoded = String.fromCharCode(parseInt(hex, 16));
    out += UNRESERVED.test(decoded) ? decoded : `%${hex.toUpperCase()}`;
    i += 2;
  }
  // slash aliases are the router's own: matchRoute strips trailing slashes,
  // so /news/ and /news// reach the same page - but each spelling was its
  // own isr cache key, and worse, Revalidate("/news") dropped only the bare
  // spelling while /news/ kept serving the pre-invalidation copy, under
  // "manual" forever (measured). collapsed here with the percent aliases,
  // one door for the whole alias family
  out = out.replace(/\/{2,}/g, "/");
  if (out.length > 1 && out.endsWith("/")) out = trimTrailingSlashes(out);
  return out;
}

// a raw "%" (or any malformed escape) in a url must not take the router
// down; the segment is used as-is instead
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// [id] -> :id, [...slug] -> :slug+, [[...slug]] -> :slug*: the router's spelling
// of a file name's params
export const bracketsToParams = (path: string): string =>
  path
    .replace(/\[\[\.\.\.(\w+)\]\]/g, ":$1*")
    .replace(/\[\.\.\.(\w+)\]/g, ":$1+")
    .replace(/\[(\w+)\]/g, ":$1");

// pages/index.tsx -> /, pages/about.tsx -> /about, pages/tasks/[id].tsx -> /tasks/:id,
// pages/docs/[...slug].tsx -> /docs/:slug+, pages/docs/[[...slug]].tsx -> /docs/:slug*
//
// (2.0) A folder whose whole name is in parentheses - pages/(marketing)/ - is a
// route group: it holds pages and may hold a _layout.tsx, and is no segment
// of their addresses. pages/(marketing)/about.tsx -> /about. Only a folder:
// pages/(x).tsx is a page at /(x)
export function filePathToPattern(file: string): string {
  const cleaned = bracketsToParams(withoutGroups(file).replace(/\.tsx$/, "")).replace(/(^|\/)index$/, "");
  return "/" + cleaned.replace(/^\//, "");
}

// How a slot's folder is spelled under pages/: pages/dashboard/(@team)/. In
// parentheses, as every folder that is no part of an address, and with an @
// that says it is a slot and no group. A bare @team would be the spelling of
// an address - /@luigi, a profile - so a folder that only starts with @ is a
// folder like any other. The one place that says it: the build, borgo routes,
// borgo doctor, the dev client and every message ask here - and isRouteGroup
// below, for which a name that starts with @ is no group's.
// Whatever stands between "(@" and ")" without a parenthesis of its own is a
// slot's folder, a name that is no prop too - "(@)", "(@ side)": the build
// refuses those by name (BORGO_E4005) instead of routing them as something else
export const SLOT_FOLDER = { before: "(@", after: ")" } as const;
export const isSlotFolder = (folder: string): boolean =>
  folder.startsWith(SLOT_FOLDER.before) && folder.endsWith(SLOT_FOLDER.after) && !/[()]/.test(folder.slice(SLOT_FOLDER.before.length, -SLOT_FOLDER.after.length));
export const slotFolderName = (folder: string): string => folder.slice(SLOT_FOLDER.before.length, folder.length - SLOT_FOLDER.after.length);
export const slotFolder = (name: string): string => `${SLOT_FOLDER.before}${name}${SLOT_FOLDER.after}`;

// The same folder written without its parentheses, as Next.js writes it:
// @team. Here that is a segment of an address, and the build reads it as one;
// it asks this only to say so where the folder holds what a slot alone holds.
// The name it would have as a prop, or null
export const unwrappedSlotName = (folder: string): string | null => /^@([A-Za-z_][A-Za-z0-9_]*)$/.exec(folder)?.[1] ?? null;

// a folder name that is a route group: parentheses around a name with none
// inside, which does not start with @ - that one is a slot
export const isRouteGroup = (folder: string): boolean => /^\([^()]+\)$/.test(folder) && !isSlotFolder(folder);

// the route groups a page file is in, outermost first
export const routeGroups = (file: string): string[] => file.split("/").slice(0, -1).filter(isRouteGroup);

// a page file as its address reads it: without the folders that are groups
export function withoutGroups(file: string): string {
  if (!file.includes("(")) return file;
  const folders = file.split("/");
  const name = folders.pop()!;
  return [...folders.filter((folder) => !isRouteGroup(folder)), name].join("/");
}

// what a page receives for its segments: a string for [param], a list for
// [...rest] and [[...rest]]
export type RouteParamValues = Record<string, string | string[]>;

// the name of a catch-all segment, and whether it may match nothing
export function catchAll(segment: string | undefined): { name: string; optional: boolean } | null {
  const m = segment ? /^:(\w+)([+*])$/.exec(segment) : null;
  return m ? { name: m[1]!, optional: m[2] === "*" } : null;
}

// why a page's pattern cannot be routed, or null: a catch-all anywhere but
// last would leave the segments after it unmatchable
export function patternRefusal(pattern: string): string | null {
  const segments = pattern.split("/");
  const at = segments.findIndex((s) => /[+*]$/.test(s) && s.startsWith(":"));
  if (at >= 0 && at !== segments.length - 1) return "a [...param] or [[...param]] segment must be the last one";
  if (segments.some((s) => s.includes("[") || s.includes("]") || s.includes("..."))) {
    return "has a bracket the router does not read: [name], [...name] and [[...name]] are the three forms, and the name is letters, digits and _";
  }
  // read as a param of an odd name that takes any segment (:id.json), or as
  // plain text that no address has (u-:id)
  if (segments.some((s) => /:\w/.test(s) && !/^:\w+[+*]?$/.test(s))) {
    return "has a segment that is part text and part param: a param is a whole segment, so read the rest off its value in the loader";
  }
  return null;
}

// The order a request tries the routes in: every route without a catch-all
// first, in the order 1.2 tried them, so no app's existing routes change
// hands; then the catch-alls, compared segment by segment from the left -
// a static segment before a [param], a [param] before [...rest], [...rest]
// before [[...rest]]. Catch-alls last as a block, not ranked among the
// others: mixing the two rules makes an order with cycles in it.
const segmentRank = (s: string) => (!s.startsWith(":") ? 0 : !catchAll(s) ? 1 : catchAll(s)!.optional ? 3 : 2);

export function compareRoutes(a: string, b: string): number {
  const restA = catchAll(a.split("/").pop());
  const restB = catchAll(b.split("/").pop());
  if (!restA !== !restB) return restA ? 1 : -1;
  if (restA && restB) {
    const sa = a.split("/");
    const sb = b.split("/");
    for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
      const by = segmentRank(sa[i]!) - segmentRank(sb[i]!);
      if (by) return by;
    }
    return sb.length - sa.length || a.localeCompare(b);
  }
  const dynamic = (p: string) => p.split("/").filter((s) => s.startsWith(":")).length;
  return dynamic(a) - dynamic(b) || a.localeCompare(b);
}

// the slashes at the end of a path, gone. Read from the end, once: the
// pattern /\/+$/ tried every run of slashes from each of its starts, which
// a path of a hundred thousand slashes and a letter made seconds of work
export const trimTrailingSlashes = (s: string): string => {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return end === s.length ? s : s.slice(0, end);
};

export function matchRoute<R extends { pattern: string; fixed?: Record<string, string> }>(pathname: string, routes: R[]) {
  const path = trimTrailingSlashes(pathname) || "/";
  const segments = path.split("/");
  for (const route of routes) {
    const params = matchPattern(shapeOf(route.pattern), segments);
    if (params) return { route, params: route.fixed ? { ...route.fixed, ...params } : params };
  }
  return null;
}

// The table read once, for whoever asks it on every request: the render
// service. Which route answers is matchRoute's to say - the first in the
// table's order whose pattern the path matches - and this answers the same
// for every address, without walking the table: the property test in
// test/router-compiled.test.ts holds the two against each other.
//
// A route with no param is found by its address in a map. The others are kept
// by their number of segments and by their first segment where that is
// text - /tasks/:id is asked only by an address under /tasks - in the
// table's order, with the catch-alls that could reach that depth among
// them; they are tried up to the place of the static route found, since an
// earlier one that matches is the answer. isr.go's routeTable is the same
// idea on the Go side.
//
// The table is read when this is called: one that changes afterwards wants
// a new call.
export function compileRoutes<R extends { pattern: string; fixed?: Record<string, string> }>(
  routes: readonly R[],
): ((pathname: string) => { route: R; params: RouteParamValues } | null) & { remembered: () => number } {
  const shapesOf = routes.map((route) => shapeOf(route.pattern));
  // the address of each static route -> its place in the table, the first to claim it
  const statics = new Map<string, number>();
  // the others: fixed-length ones by their length, and the catch-alls
  const byLength = new Map<number, number[]>();
  const rests: number[] = [];
  shapesOf.forEach((shape, i) => {
    const pattern = routes[i]!.pattern;
    // a "%" in a page's name is matched as the scan matches it, not by the map:
    // the map is asked the decoded address
    const isStatic = !shape.rest && !pattern.includes("%") && shape.fixed.every((segment) => !segment.startsWith(":"));
    if (isStatic) {
      if (!statics.has(pattern)) statics.set(pattern, i);
    } else if (shape.rest) rests.push(i);
    else byLength.set(shape.fixed.length, [...(byLength.get(shape.fixed.length) ?? []), i]);
  });
  // per number of segments of an address: the routes that could match it, in
  // the table's order. The number is the visitor's to choose, and the lists
  // are kept: past the longest page that is not a catch-all's own length
  // every depth has one list - the catch-alls - and is kept as one depth,
  // so that what is remembered is bounded by the table, never by the requests
  const deepest = shapesOf.reduce((most, shape) => Math.max(most, shape.fixed.length), 0) + 1;
  const byDepth = new Map<number, number[]>();
  const all = (asked: number) => {
    const length = Math.min(asked, deepest);
    let list = byDepth.get(length);
    if (!list) {
      list = [...(byLength.get(length) ?? []), ...rests.filter((i) => shapesOf[i]!.fixed.length <= length)].sort((a, b) => a - b);
      byDepth.set(length, list);
    }
    return list;
  };
  // the first segments that are text in a route with a param: the only ones
  // a list is kept for, so that no address makes this grow
  const firsts = new Set<string>();
  shapesOf.forEach((shape, i) => {
    const first = shape.fixed[1];
    if (first !== undefined && !first.startsWith(":") && !statics.has(routes[i]!.pattern)) firsts.add(first);
  });
  // of those, the ones an address with this first segment could match: the
  // routes that start with it, and the ones that start with a param or are
  // a catch-all of the root. "" is every other first segment
  const byFirst = new Map<string, number[]>();
  const candidatesFor = (asked: number, first: string | undefined) => {
    // an encoded segment is compared decoded: asked of the whole depth
    if (first === undefined || first.includes("%")) return all(asked);
    const length = Math.min(asked, deepest);
    const known = firsts.has(first) ? first : "";
    const key = `${length}/${known}`;
    let list = byFirst.get(key);
    if (!list) {
      list = all(length).filter((i) => {
        const own = shapesOf[i]!.fixed[1];
        // a text first segment with a "%" in it is matched as the scan does: everywhere
        return own === undefined || own.startsWith(":") || own.includes("%") || own === known;
      });
      byFirst.set(key, list);
    }
    return list;
  };
  const found = (i: number, params: RouteParamValues) => {
    const route = routes[i]!;
    return { route, params: route.fixed ? { ...route.fixed, ...params } : params };
  };
  const match = (pathname: string) => {
    const path = trimTrailingSlashes(pathname) || "/";
    const segments = path.split("/");
    let at = statics.get(path);
    if (at === undefined && path.includes("%")) {
      // /citt%C3%A0 is /città's address too. A segment that decodes to one
      // with a slash in it makes a longer address, which the count refuses
      at = statics.get(segments.map((segment) => (segment.includes("%") ? safeDecode(segment) : segment)).join("/"));
      if (at !== undefined && shapesOf[at]!.fixed.length !== segments.length) at = undefined;
    }
    for (const i of candidatesFor(segments.length, segments[1])) {
      if (at !== undefined && i > at) break;
      const params = matchPattern(shapesOf[i]!, segments);
      if (params) return found(i, params);
    }
    return at === undefined ? null : found(at, {});
  };
  // how many lists are kept: what a test of the bound above reads
  return Object.assign(match, { remembered: () => byDepth.size + byFirst.size });
}

// t() of a page without messages: every key is said as itself, as t() says a
// key its messages do not have
const noMessages: Translate = Object.assign((key: string) => key, { raw: () => undefined, rich: (key: string) => key, has: () => false });

export function resolveHead(module: PageModule, props: Record<string, unknown>, context: Partial<Omit<HeadContext, "layouts">> = {}): Head {
  // the page's head is told the page's props, as its component is, and
  // beside them what the layouts loaded
  const { page, layouts } = globalThis.__BORGO_SLOTS__ !== false ? splitLayoutData(props) : splitFrames(props);
  const head = typeof module.head === "function" ? module.head(page, { t: noMessages, ...context, layouts } as HeadContext) : module.head;
  return head ?? {};
}

// a head export may be computed from loader data, so attribute names are as
// untrusted as their values: anything but a plain name - and never an event
// handler - would break out of the tag it is written into.
const safeAttrName = (name: string) => /^[a-z][a-z0-9:._-]*$/i.test(name) && !/^on/i.test(name);

// the one filter both halves use, because one head() export must not produce
// one head on the server and a different one on client navigation. the server
// refused these names already; the client's setAttribute filtered nothing, so
// the same meta that rendered as an escaped attribute during ssr either
// installed a live handler (a name starting with `on`) or threw
// InvalidCharacterError on a non-token name - inside navigate(), after
// root.render(), which leaves the page swapped in, the head half-applied and
// the rejection unhandled.
export function safeHeadAttrs(meta: Record<string, unknown>): Array<[string, string]> {
  const attrs: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(meta)) {
    // a value the page did not have is an attribute it does not write
    if (value != null && safeAttrName(name)) attrs.push([name, String(value)]);
  }
  return attrs;
}

// The rel values a page may declare from head(): relations between
// documents. A stylesheet, a preload or a modulepreload makes the browser
// fetch and run or apply something, which is the build's business and the
// content security policy's - not something a loader's data should be able
// to ask.
const HEAD_RELS = new Set(["canonical", "alternate", "prev", "next", "author", "license", "help", "me"]);

// What a site is shown as, which an app with sites.ts has one of per site and
// index.html can name once: its icon, its home-screen icon, its manifest.
// These do load a file, so they are held tighter than a relation is: a path
// of this site and nothing else, and no attribute but the ones that say what
// the file is. Nothing here runs or styles the page
const SHOWN_RELS = new Set(["icon", "apple-touch-icon", "manifest"]);
const SHOWN_ATTRS = ["type", "sizes", "media"] as const;

// One link, as the attributes to write, or null when it is not one a page
// may declare: a rel outside the two lists, an href that is not a path of
// this site or an http(s) address, or an icon or manifest of another origin.
export function safeHeadLink(link: Record<string, unknown>): Array<[string, string]> | null {
  const rel = String(link.rel ?? "").toLowerCase().trim();
  const href = String(link.href ?? "").trim();
  const shown = SHOWN_RELS.has(rel);
  if (!shown && !HEAD_RELS.has(rel)) return null;
  // no space, no control character, no backslash: an address is none of those
  if (/[\x00-\x20\x7f\\]/.test(href)) return null;
  const local = href.startsWith("/") && !href.startsWith("//");
  if (shown) {
    if (!local) return null;
    const kept: Record<string, unknown> = { rel, href };
    for (const name of SHOWN_ATTRS) if (typeof link[name] === "string") kept[name] = link[name];
    return safeHeadAttrs(kept);
  }
  if (!local && !/^https?:\/\//i.test(href)) return null;
  return safeHeadAttrs({ ...link, rel, href });
}

// The icon and manifest rels a head names with a link that is written: the
// links of index.html with the same rel step aside for them, in the document
// and after a client navigation, so a browser is never left to pick between
// the shell's icon and the page's - or to read the shell's manifest, the
// first of two being the one it reads
export function shownRels(head: Head): Set<string> {
  const rels = new Set<string>();
  for (const link of head.links ?? []) {
    const rel = String(link.rel ?? "").toLowerCase().trim();
    if (SHOWN_RELS.has(rel) && safeHeadLink(link)) rels.add(rel);
  }
  return rels;
}

// the rel tokens of a link of index.html that are an icon's or a manifest's:
// "shortcut icon" is an icon
export const shownRelOf = (rel: string | null | undefined): string | null =>
  (rel ?? "").toLowerCase().split(/\s+/).find((token) => SHOWN_RELS.has(token)) ?? null;

// index.html's text without its links of these rels
export function withoutShellLinks(html: string, rels: ReadonlySet<string>): string {
  if (rels.size === 0) return html;
  return html.replace(/(?<![ \t])[ \t]*<link\b[^>]*>(?:\r?\n)?/gi, (tag) => {
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const shown = shownRelOf(rel?.[1] ?? rel?.[2] ?? rel?.[3]);
    return shown && rels.has(shown) ? "" : tag;
  });
}

// a catch-all is a list of segments, and an element that is not one - empty,
// a dot segment, a %2F that decoded to a slash - would let ["a/b"] and
// ["a", "b"] or a "..", name the same page: the address matches no route.
// isr.go's restSegmentRefused is the same rule
export const unsafeRestSegment = (value: string) =>
  value === "" || value === "." || value === ".." || /[\/\\\x00]/.test(value);

// segments are compared without collapsing empty ones: "//foo" and "/a//b"
// are distinct urls, not aliases of "/foo" - collapsing them would give every
// page a second address (and a "//host" path is a protocol-relative url the
// moment it lands in an href). trailing slashes are stripped by the caller.
function matchPattern({ fixed, rest }: Shape, path: string[]): RouteParamValues | null {
  // "/" splits into two empty segments, and a catch-all at the root has none of them
  const tail = rest ? (path.length === 2 && path[1] === "" ? [] : path.slice(fixed.length)) : null;
  if (tail ? path.length < fixed.length || (tail.length === 0 && !rest!.optional) : path.length !== fixed.length) return null;

  // the static segments first: most of a table is refused here, with nothing allocated
  for (let i = 0; i < fixed.length; i++) {
    const want = fixed[i]!;
    const given = path[i]!;
    // an empty segment ("/a//2") is not a value for a param
    if (want.startsWith(":") ? !given : want !== given && !(given.includes("%") && want === safeDecode(given))) {
      // static segments also match percent-encoded, e.g. /città vs /citt%C3%A0
      return null;
    }
  }
  const params: RouteParamValues = {};
  for (let i = 0; i < fixed.length; i++) if (fixed[i]!.startsWith(":")) params[fixed[i]!.slice(1)] = safeDecode(path[i]!);
  if (tail) {
    const values = tail.map(safeDecode);
    if (values.some(unsafeRestSegment)) return null;
    params[rest!.name] = values;
  }
  return params;
}

// a pattern read once: every request asks the whole table, and each asked
// every pattern to be split again. As many as the app has routes.
// Only the last segment of the whole pattern is a catch-all, as in isr.go
type Shape = { fixed: string[]; rest: ReturnType<typeof catchAll> };
const shapes = new Map<string, Shape>();
function shapeOf(pattern: string): Shape {
  let shape = shapes.get(pattern);
  if (!shape) {
    const segments = pattern.split("/");
    const rest = catchAll(segments[segments.length - 1]);
    shapes.set(pattern, (shape = { fixed: rest ? segments.slice(0, -1) : segments, rest }));
  }
  return shape;
}

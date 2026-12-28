// browser runtime: react is injected by the generated client entry, from the app's own node_modules
import type { createElement as CreateElement } from "react";
import type { hydrateRoot as HydrateRoot, Root } from "react-dom/client";
import { CSRF_FIELD } from "./index";
import type { I18nPayload } from "./i18n";
import { localizeHead } from "./localize-head";
import type { createTranslator as CreateTranslator } from "./messages";
import {
  IDLE_ACTION,
  actionNameOf,
  actionPendingSnapshot,
  pageShown,
  holdPages,
  registerIslands,
  registerNavigator,
  reportClientError,
  setActionPending,
  withCsrf,
  withFrame,
  withI18n,
  withSite,
  type PageFrame,
} from "./internal";
import { adoptLanguage, csrfToken, pageLanguage, pageSite, propsPathEnabled, setPageLanguage } from "./page-state";
import type { Site } from "./sites";
import {
  jsonLdTexts,
  matchRoute,
  resolveHead,
  makeRouteBoundary,
  safeDecode,
  safeHeadAttrs,
  safeHeadLink,
  shownRelOf,
  shownRels,
  safeLang,
  interceptFor,
  slotProps,
  splitFrames,
  splitLayoutData,
  type Head,
  type Intercept,
  type LayoutModule,
  type PageModule,
  type RouteParamValues,
  type SlotModule,
} from "./router";
import { commitInTransition, transitionsAvailable, viewTransitionOf, type TransitionDirection } from "./view-transition";
import { attachDevChannel, attachDevOverlay, noteRecovered } from "./dev-client";
import { showOverlay } from "./client-overlay";

// substituted by the bundler, so that a production build drops the dev channel
// and the dev overlay with everything only they use. Written out where it is
// asked: held in a const it is not folded, and the channel ships
declare const process: { env: { NODE_ENV?: string } };

declare global {
  interface Window {
    __PROPS__?: Record<string, unknown>;
    __BORGO_ROUTE__?: string;
    // the page's additions to the policy this document was served under, when it has any
    __BORGO_CSP__?: string;
    __BORGO_TITLE__?: string;
    __BORGO_LANG__?: string;
    __BORGO_DEV__?: number | string;
  }
}

// the client-side page module: loader and action are stripped at build time
export type ClientPageModule = Omit<PageModule, "loader" | "action">;

export type ClientRoute = {
  pattern: string;
  file: string;
  hydrate: true | "visible";
  load: () => Promise<ClientPageModule>;
  layouts: LayoutModule[];
  // (2.0) the slot pages of each layout for this route, as in Route
  slots?: Array<Record<string, SlotModule>>;
  // (2.0) the interceptors of the layouts above this page, as in Route
  intercepts?: Intercept[];
  // a route of pages/[lang]/: the params its address fixes
  fixed?: Record<string, string>;
};


// The origin the server told this document's head (HeadContext.origin): the
// site's, or the one the document says for an app without sites.ts. From
// what the server wrote, never from location: the address in the bar is the
// name the visitor asked under, which is not for a canonical link to repeat
export function originSaid(said: string | null | undefined, site: Site | null): string | null {
  if (site?.origin) return site.origin;
  try {
    const parsed: unknown = said ? JSON.parse(said) : null;
    return typeof parsed === "string" && parsed ? parsed : null;
  } catch {
    return null;
  }
}

// read once, as the site is: the app's configuration, the same on every page
let origin: string | null | undefined;

export function pageOrigin(): string | null {
  if (origin === undefined) origin = originSaid(document.getElementById("borgo-origin")?.textContent, pageSite());
  return origin;
}

// t() for a head: loaded once, by an app with i18n.ts alone. A chunk of its
// own unless a component of the app reads messages, and then already here
let createTranslator: typeof CreateTranslator | null = null;
async function loadTranslator(): Promise<void> {
  if (pageLanguage()) createTranslator ??= (await import("./translator")).createTranslator;
}

const headContext = (payload: I18nPayload | null) => {
  const site = pageSite();
  const origin = pageOrigin();
  return {
    ...(payload
      ? {
          lang: payload.lang,
          ...(createTranslator ? { t: createTranslator(payload.lang, payload.messages ?? {}) } : {}),
          ...(payload.alternates ? { alternates: payload.alternates } : {}),
        }
      : {}),
    ...(site ? (globalThis.__BORGO_TENANTS__ === true ? { tenant: site } : { site }) : {}),
    ...(origin ? { origin } : {}),
  };
};

// never handed to location.assign: "javascript:" executes in the page's origin
export function redirectUrl(raw: string): URL | null {
  try {
    const dest = new URL(raw, location.origin);
    return dest.protocol === "http:" || dest.protocol === "https:" ? dest : null;
  } catch {
    return null;
  }
}

// the server is not trusted to answer with an object: a string or an array would blow up in createElement
export const asProps = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// the status is read before the markers: the body limit refuses BEFORE the
// action runs (`bodyTooLarge` in util.ts, no X-Borgo marker yet) and a proxy's
// own 413 arrives the same way; unmarked would mean "custom response" and
// reload, throwing away the one thing the server said
export type ActionOutcome = "too-large" | "raw" | "action" | "unknown";

export const actionOutcome = (res: Response): ActionOutcome => {
  if (res.status === 413) return "too-large";
  const marker = res.headers.get("X-Borgo");
  return marker === "raw" ? "raw" : marker === "action" ? "action" : "unknown";
};

const REFUSED_TOO_LARGE =
  "the server refused this submission before the action ran: the request body is over the size limit.\n" +
  "nothing was saved, and nothing you typed was lost - shrink it (a smaller file, less text) and submit again.";

// the server's text names the limit (BORGO_MAX_BODY); a proxy answers with a
// whole html page, which tells nobody anything, so only prose is passed on, capped
export async function tooLargeDetail(res: Response): Promise<string> {
  const said = (await res.text().catch(() => "")).trim();
  const prose = said && !said.startsWith("<") ? said.slice(0, 500) : "";
  return prose ? `${REFUSED_TOO_LARGE}\n\n${prose}` : REFUSED_TOO_LARGE;
}

const UNANSWERED =
  "the connection was lost before the server answered: what you submitted may have been saved, or may not.\n" +
  "it was not sent again, because that could save it twice - check whether it is there before you submit it again.";

// Whether a request of this page to its own origin can leave the browser at
// all. localhost answers a machine that is offline
const cannotLeave = () => !navigator.onLine && !/^(localhost|.*\.localhost|127\..*|\[::1\])$/.test(location.hostname);

// A policy whose connect-src has no place for the page's own origin refuses
// the request before it is sent. Read from the policy, because the event says
// the same of a request that was sent, and redirected to where it may not go
function refusesOwnOrigin(policy: string): boolean {
  const sources = (name: string) => policy.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0]!.toLowerCase() === name);
  const allowed = sources("connect-src") ?? sources("default-src");
  // a source with a wildcard is taken for one that may let it through
  return allowed !== undefined && !allowed.slice(1).some((source) => /^'self'$|^https?:$|\*/i.test(source) || source.includes(location.host));
}

export type MountOptions = {
  createElement: typeof CreateElement;
  hydrateRoot: typeof HydrateRoot;
  // react's Component, for the boundary every page is rendered in
  Component?: unknown;
  // react's Suspense, which each slot of a layout is rendered in (2.0)
  Suspense?: unknown;
  routes: ClientRoute[];
  notFound: ClientRoute | null;
  // redirects.ts says trailingSlash = "always": a page's address ends in a slash
  trailingSlash?: boolean;
  // react-dom's flushSync: a view transition's callback has to leave the new
  // page in the document when it returns. Without it, no view transitions
  flushSync?: (fn: () => void) => void;
};

// set by mount, once it knows react's Component: the boundary of server.ts
let Boundary: ReturnType<typeof makeRouteBoundary> | null = null;
// one more with each navigation: what a failed page is reset on
let shown = 0;
// react's Suspense, for the slots: set by mount, in an app that has slots
// (__BORGO_SLOTS__ of router.ts, which the build answers for an app without)
let SuspenseOf: unknown = null;
// (2.0) the page shown over the page on screen, in a slot of one of its
// layouts - an intercepted navigation - and what opens it and puts it away:
// made by mount, in an app that has slots. Here and not in mount, where a
// name nothing asks for any more would still be declared in every bundle
type Overs = {
  leaving: () => ClientRoute | null;
  from: (target: ClientRoute) => string | undefined;
  key: (to: URL, target: ClientRoute) => string;
  open: (to: URL, hit: Intercept, push: boolean | "replace", arriving: string | undefined, seq: number, said?: unknown) => Promise<boolean>;
  close: () => void;
  url: () => string | undefined;
  forget: () => void;
};
let overs: Overs | null = null;
// (2.0) what borgo-framework/mutation is told of the pages on screen, asked
// for behind __BORGO_MUTATIONS__ alone, and here for the reason above.
// Of which address the props of a page are, and when they were asked for
const frames = /* @__PURE__ */ new WeakMap<object, PageFrame>();
// when those of the page being opened were
let askedAt = 0;
// one more with each form that was answered with a redirect: a sign-out is
// one, and nothing of the page before it goes on after it, at the same address too
let visit = 0;
// when a page still being opened was said to be old: it is, if it was asked for before
let openStale = 0;
// the page shown over the page on screen, and its props read again
type OverPage = { url: string; hit: Intercept; props: Record<string, unknown> };
let overNow: { get: () => OverPage | null; put: (props: Record<string, unknown>) => void } | null = null;
let readStale: (() => Promise<boolean>) | null = null;
// how long a page read again for nobody may take
const READ_LIMIT = 15_000;

const overPage = () => (globalThis.__BORGO_SLOTS__ !== false ? (overNow?.get() ?? null) : null);

// was: the frame of the same page on screen until now. A mark later than the
// asking of these props is theirs too
function framed(props: object, url: string, readAt: number, was?: PageFrame): void {
  const stale = Math.max(openStale, was?.url === url ? was.stale : 0);
  frames.set(props, { key: `${visit} ${url}`, url, readAt, stale: stale > readAt ? stale : 0 });
}

function compose(
  createElement: MountOptions["createElement"],
  route: ClientRoute,
  module: ClientPageModule,
  props: Record<string, unknown>,
  // an intercepted page, shown in a slot over this one
  over?: { layout: number; slot: string; module: SlotModule; props: Record<string, unknown>; framed?: (element: any) => any } | null,
) {
  const slotted = globalThis.__BORGO_SLOTS__ !== false ? splitLayoutData(props) : null;
  const { page, layouts, bare } = globalThis.__BORGO_SLOTS__ !== false ? slotted! : splitFrames(props);
  let element = createElement(module.default, page);
  if (globalThis.__BORGO_MUTATIONS__ !== false && over) over.framed = (element) => withFrame(element, frames.get(over.props));
  if (Boundary) {
    element = createElement(Boundary, { fallback: module.ErrorBoundary, resetOn: shown, report: reportClientError }, element);
  }
  for (let i = bare ? -1 : route.layouts.length - 1; i >= 0; i--) {
    // the same props the server gave the layout: its data, and its slots as elements
    const given =
      globalThis.__BORGO_SLOTS__ !== false && route.slots?.[i]
        ? slotProps({ createElement: createElement as never, Boundary: Boundary as never, Suspense: SuspenseOf }, route, i, slotted!.slots, shown, reportClientError, over)
        : null;
    element = createElement(route.layouts[i].default, given ? { ...(layouts[i] ?? {}), ...given } : (layouts[i] ?? null), element);
  }
  if (globalThis.__BORGO_MUTATIONS__ !== false) element = withFrame(element, frames.get(props)) as typeof element;
  return withCsrf(withSite(withI18n(element, pageLanguage()), pageSite()), csrfToken());
}

export function mount({ createElement, hydrateRoot, Component, routes, notFound, trailingSlash = false, flushSync }: MountOptions) {
  Boundary = Component ? makeRouteBoundary(Component as never, createElement as never) : null;
  // read from the options as they were given and not taken apart above with
  // the rest: a name taken apart is in the bundle of every app, asked for or not
  if (globalThis.__BORGO_SLOTS__ !== false) SuspenseOf = (arguments[0] as MountOptions).Suspense ?? null;
  if (process.env.NODE_ENV !== "production" && window.__BORGO_DEV__) attachDevOverlay();

  // the page that a document or a props answer says it is, named by its
  // file. undefined
  // when it names none - a document from before the name was written, a
  // static export of an older build - and null when it names a page the
  // client has no entry for, _500.tsx above all: that one is not hydrated as
  // the page that failed
  const named = (file: unknown): ClientRoute | null | undefined => {
    if (typeof file !== "string") return undefined;
    return routes.find((r) => r.file === file) ?? (notFound?.file === file ? notFound : null);
  };
  // /api is go's and never a page, whatever a [...all] page would match: read
  // as one, a link there had its handler run on hover, and again on the click
  const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
  const pageAt = (path: string) => (isApi(path) ? null : matchRoute(path, routes));
  const initial = matchRoute(location.pathname, routes);
  const told = named(window.__BORGO_ROUTE__);
  const initialRoute = told === undefined ? (initial?.route ?? notFound) : told;

  const container = document.getElementById("root")!;
  // client/'s entries ran against this document: another page cannot be put
  // under them, and a page that asks for them is loaded whole, so that they
  // run against the document it renders
  const ownEntries = document.querySelector("script[data-borgo-entry]") !== null;
  const loadsEntries = (route: ClientRoute, module: ClientPageModule) =>
    ownEntries || [...route.layouts, module].some((m) => Array.isArray(m.scripts) && m.scripts.length > 0);
  let root: Root | undefined;
  let currentRoute: ClientRoute | null = null;
  // the module of the page on screen, for what it says of view transitions
  let currentModule: ClientPageModule | null = null;
  // and the props it was last shown with
  let currentProps: Record<string, unknown> | null = window.__PROPS__ ?? null;
  // what root shows, without the hash: popstate tells a route change from a fragment move by it
  let renderedUrl = location.pathname + location.search;
  // (2.0) the page shown over it, in a slot of one of its layouts: an
  // intercepted navigation. The address in the bar is that page's, `url`;
  // renderedUrl stays the address of the page under it, which is still the
  // page on screen. Any page rendered whole takes it away
  // All of it is held in overs, which nothing makes in the bundle of an app
  // without slots (__BORGO_SLOTS__ of router.ts): what is asked of it is asked
  // behind that same question, so that nothing of it is left in such a bundle
  if (globalThis.__BORGO_SLOTS__ !== false) {
    overs = (() => {
      let over: { url: string; hit: Intercept; props: Record<string, unknown> } | null = null;
      const overlay = () => (over ? { layout: over.hit.layout, slot: over.hit.slot, module: over.hit.module, props: over.props } : null);
      // the route of the page on screen as the server will find it, by its
      // address: a props answer names its page by file, which the pages of
      // pages/[lang]/ share across languages, so currentRoute may be another
      // language's entry of the same file. For an address no page of the table
      // answers - a rewrite - the page on screen is all there is to ask
      const leaving = () => pageAt(renderedUrl.split("?")[0]!)?.route ?? currentRoute;
      // the address being left, for the props of a page the page on screen has an interceptor for
      const from = (target: ClientRoute) => (currentRoute && interceptFor(leaving(), target) ? renderedUrl : undefined);
      // between an address and the one it was asked from, in the key of props fetched for an interceptor
      const overKey = "\n";
      // what props fetched ahead for a click from here are kept under
      const key = (to: URL, target: ClientRoute) => {
        const left = from(target);
        return to.pathname + to.search + (left === undefined ? "" : overKey + left);
      };

      // An intercepted navigation: the props are asked for with the address being
      // left, and what answers them is shown in the slot. True when it was, or
      // when a later navigation took over; false hands the navigation back to the
      // ordinary road - the server found no interceptor, a guard of the target
      // sent the visitor elsewhere, another build or policy answered
      async function open(to: URL, hit: Intercept, push: boolean | "replace", arriving: string | undefined, seq: number, said?: unknown): Promise<boolean> {
        const address = to.pathname + to.search;
        let props: Record<string, unknown>;
        try {
          const cacheKey = address + overKey + renderedUrl;
          const cached = propsCache.get(cacheKey);
          propsCache.delete(cacheKey);
          opening = address;
          const fresh = cached && performance.now() - cached.time < propsTtl;
          if (cached && !fresh) drainProps(cached);
          if (globalThis.__BORGO_MUTATIONS__ !== false) askedAt = fresh ? cached!.time : performance.now();
          const asked = fresh ? cached! : fetchProps(to, false, renderedUrl);
          loading = asked.abort;
          const res = await asked.promise;
          if (seq !== navSeq) {
            void res.body?.cancel().catch(() => {});
            return true;
          }
          if (!res.ok) {
            void res.body?.cancel().catch(() => {});
            return false;
          }
          const data = await res.json();
          if (seq !== navSeq) return true;
          const told = data.intercept;
          if (data.redirect || !told || told.layout !== hit.layout || told.slot !== hit.slot) return false;
          if (typeof data.build === "string" && ownBuild && data.build !== ownBuild) return false;
          if ((typeof data.csp === "string" ? data.csp : "") !== (window.__BORGO_CSP__ ?? "")) return false;
          props = asProps(data.props);
          if (said !== undefined && over?.url === address) props = { ...props, actionData: said };
          if (data.i18n && typeof data.i18n === "object") {
            const adopted = adoptLanguage(data.i18n as I18nPayload);
            if (!adopted) return false;
            setPageLanguage(adopted);
          }
          await loadTranslator();
          if (seq !== navSeq) return true;
        } catch {
          return seq !== navSeq;
        }
        const state = { __borgo_over: renderedUrl };
        if (push === true) {
          saveScroll();
          entryKey = newKey();
          entryAt++;
          history.pushState({ __borgo: entryKey, __borgo_at: entryAt, ...state }, "", address + to.hash);
        } else if (push === "replace") {
          history.replaceState({ __borgo: entryKey, __borgo_at: entryAt, ...state }, "", address + to.hash);
        } else if (arriving) {
          entryKey = arriving;
        }
        const opened = over?.url !== address;
        if (globalThis.__BORGO_MUTATIONS__ !== false) {
          const was = over ? frames.get(over.props) : undefined;
          // read again meanwhile, and asked for later than this
          if (push === false && was?.url === address && was.readAt > askedAt) return true;
          framed(props, address, askedAt, was);
        }
        over = { url: address, hit, props };
        answered = said;
        under = null;
        shown++;
        // the page under it is the page on screen: where it is scrolled stays
        show(
          () => root!.render(compose(createElement, currentRoute!, currentModule!, currentProps ?? {}, overlay())),
          () => {},
          () => observeLinks(),
          null,
          seq,
        );
        if (opened) noteView(to);
        return true;
      }

      // the intercepted page is put away and the page under it is as it was: a
      // step back to the entry it was opened from
      function close() {
        if (!over) return;
        over = null;
        shown++;
        root!.render(compose(createElement, currentRoute!, currentModule!, currentProps ?? {}));
        pageShown();
        // old, and could not be read again while it was covered
        if (globalThis.__BORGO_MUTATIONS__ !== false && currentProps && frames.get(currentProps)?.stale) void readStale?.();
      }
      if (globalThis.__BORGO_MUTATIONS__ !== false) overNow = { get: () => over, put: (props) => void (over = { ...over!, props }) };

      return {
        leaving,
        from,
        key,
        open,
        close,
        // the address of the page shown over this one, when one is
        url: () => over?.url,
        // a page was rendered whole: nothing is over it
        forget: () => void (over = null),
      };
    })();
  }

  // the page's chunk did not load, or threw on its way in: the document the
  // server rendered is still on screen and still works as a document. Said
  // once, instead of an unhandled rejection that names nothing
  const aloud = (error: unknown) => (typeof reportError === "function" ? reportError(error) : console.error(error));

  function hydrationFailed(error: unknown) {
    console.error("borgo: this page is shown as the server rendered it, and is not interactive - its script did not load:", error);
  }

  async function hydrate(route: ClientRoute) {
    const module = await route.load();
    currentRoute = route;
    currentModule = module;
    // the document's props are as old as the document
    if (globalThis.__BORGO_MUTATIONS__ !== false) framed((currentProps = window.__PROPS__ ??= {}), renderedUrl, 0);
    root = hydrateRoot(container, compose(createElement, route, module, window.__PROPS__ ?? {}), {
      // what no boundary caught, and what react recovered from by itself:
      // told to onClientError, where before only the console heard
      // and the console, and the dev overlay's listener, still hear: these
      // options replace react's own reporting, which did that
      onUncaughtError: (error: unknown, info: unknown) => (aloud(error), reportClientError(error, info)),
      // under borgo dev the overlay is told first that this one is React's own
      // account of a mismatch, before the window's listener hears it as any error
      onRecoverableError: (error: unknown, info: unknown) => (
        process.env.NODE_ENV !== "production" && window.__BORGO_DEV__ && noteRecovered(error), aloud(error), reportClientError(error, info)
      ),
    } as never);
    attachNavigation();
    // navigate() and revalidate() from the app's own code take the road a
    // clicked link takes: registered once there is a root to render into
    // the first navigation then finds it here
    loadTranslator().catch(() => {});
    registerNavigator({
      navigate: (to, replace) => go(to, replace ? "replace" : true),
      revalidate: refresh,
    });
    if (globalThis.__BORGO_MUTATIONS__ !== false) {
      // the key of an answer fetched ahead is its address, and in an app with slots the address it was asked from
      const patternOf = (key: string) => pageAt(key.split(/[?\n]/)[0]!)?.route.pattern;
      const known = (patterns: Array<string | undefined>) => patterns.filter((pattern) => pattern !== undefined);
      const onScreen = (): Array<[props: Record<string, unknown>, pattern: string | undefined, over?: OverPage]> => {
        const over = overPage();
        return [[currentProps!, currentRoute!.pattern], ...(over ? [[over.props, patternOf(over.url), over] as [Record<string, unknown>, string | undefined, OverPage]] : [])];
      };
      // One page on screen read again in place. revalidate() is the app's
      // word, and where it cannot be kept the browser loads the page; this is
      // nobody's: whatever is not simply newer data of this very page - a
      // failure, a redirect, another page - changes nothing, and the page stays
      // marked. What is typed in it is worth more. True for the data of
      // another deploy, which the page has to be loaded for
      const readAgain = async (was: Record<string, unknown>, over: OverPage | undefined, signal: AbortSignal): Promise<boolean> => {
        const { url, key } = frames.get(was)!;
        const asked = performance.now();
        // The props on screen now, if they are this page's and not asked for
        // later. Other props than there were are no reason to stop: an app's
        // revalidate() that began earlier may have landed meanwhile, and what
        // is read here is newer
        const older = () => {
          const props = over ? overPage()?.props : currentProps;
          const frame = props && frames.get(props);
          return frame && frame.key === key && frame.readAt <= asked ? props! : null;
        };
        let late: ReturnType<typeof setTimeout> | undefined;
        try {
          if (!propsPathEnabled()) throw new Error("a static export has no data to ask for");
          const one = fetchProps(new URL(url, location.origin), false, over && renderedUrl);
          signal.addEventListener("abort", one.abort);
          late = setTimeout(one.abort, READ_LIMIT);
          const res = await one.promise;
          if (!res.ok) {
            void res.body?.cancel().catch(() => {});
            throw new Error(`props fetch failed: ${res.status}`);
          }
          const data = await res.json();
          // a page with a language has it already. Nothing is waited for below:
          // what is on screen now is what the answer is put on
          await loadTranslator();
          const now = older();
          if (!now) return false;
          if (!data.redirect && ((typeof data.build === "string" && ownBuild && data.build !== ownBuild) || (typeof data.csp === "string" ? data.csp : "") !== (window.__BORGO_CSP__ ?? ""))) return true;
          const slot = data.intercept;
          if (
            data.redirect ||
            (over ? slot?.layout !== over.hit.layout || slot?.slot !== over.hit.slot : typeof data.route === "string" && data.route !== currentRoute!.file)
          ) {
            throw new Error("the server answers with something else than this page's data");
          }
          let props = asProps(data.props);
          if (data.i18n && typeof data.i18n === "object") {
            const adopted = adoptLanguage(data.i18n as I18nPayload);
            if (!adopted) throw new Error("the page's messages are not held here");
            setPageLanguage(adopted);
          }
          if ("actionData" in now) props = { ...props, actionData: now.actionData };
          const head = over ? null : headOf(currentModule!, props);
          framed(props, url, asked, frames.get(now));
          if (over) overNow!.put(props);
          else currentProps = props;
          shown++;
          show(
            () => {
              const above = overPage();
              root!.render(compose(createElement, currentRoute!, currentModule!, currentProps!, above && { layout: above.hit.layout, slot: above.hit.slot, module: above.hit.module, props: above.props }));
              if (head) applyHead(head);
            },
            () => {},
            observeLinks,
            null,
            navSeq,
          );
        } catch (error) {
          if (!signal.aborted) console.warn(`borgo: ${url} could not be read again after a mutation, and stays as it was:`, error);
        } finally {
          clearTimeout(late);
        }
        return false;
      };
      holdPages({
        patterns: () => known([...onScreen().map(([, pattern]) => pattern), going && opening ? patternOf(opening) : undefined, ...[...propsCache.keys()].map(patternOf)]),
        drop(stale) {
          const now = performance.now();
          // an address of no route here - a rewrite - is asked about as a page not known
          const isStale = (pattern: string | undefined, key?: string) => stale(pattern ?? "", key);
          for (const [key, entry] of propsCache) {
            if (!isStale(patternOf(key))) continue;
            propsCache.delete(key);
            drainProps(entry);
          }
          // the page a form will be answered with is not known yet either
          const opens = (sent.size > 0 && isStale(undefined)) || (going !== null && opening !== null && isStale(patternOf(opening)));
          if (opens) openStale = now;
          return onScreen().reduce((any, [props, pattern]) => {
            const frame = frames.get(props)!;
            if (isStale(pattern, frame.key)) frame.stale = now;
            return frame.stale > 0 || any;
          }, opens);
        },
        read: (readStale = async () => {
          for (let first; (first = going ?? sent.values().next().value); ) await first;
          const stop = new AbortController();
          const others = loading;
          const mine = (loading = () => (others?.(), stop.abort()));
          const said = await Promise.all(onScreen().map(([props, , over]) => frames.get(props)!.stale > 0 && readAgain(props, over, stop.signal)));
          if (loading === mine) loading = others;
          // given up for a link or a form: the page that left on screen is looked at again
          if (stop.signal.aborted && (going || sent.size)) return readStale!();
          return said.includes(true);
        }),
      });
    }
  }

  if (process.env.NODE_ENV !== "production" && window.__BORGO_DEV__) {
    attachDevChannel({
      routes: notFound ? [...routes, notFound] : routes,
      entries: ownEntries,
      current: () => (root ? currentRoute : null),
      seq: () => navSeq,
      fetchProps: (to) => fetchProps(to).promise,
      show: (route, module, props) => {
        currentModule = module;
        if (globalThis.__BORGO_MUTATIONS__ !== false && currentProps) frames.set(props, frames.get(currentProps)!);
        currentProps = props;
        // the edit may be the repair of a page that threw
        shown++;
        root!.render(compose(createElement, route, module, props));
        applyHead(headOf(module, props));
      },
      shown: () => ({ module: currentModule!, props: currentProps ?? {} }),
      reframe: ({ frames, islands }) => {
        // a page open over this one is drawn by the frames it was opened from
        if (globalThis.__BORGO_SLOTS__ !== false && overPage()) return false;
        // a layout's own scripts ran, or did not, against this document
        const scripts = (layouts: LayoutModule[]) => JSON.stringify(layouts.map((layout) => layout.scripts ?? null));
        const mine = currentRoute && frames[currentRoute.file];
        if (!mine || scripts(mine.layouts) !== scripts(currentRoute!.layouts)) return false;
        // two languages of a page are two routes of one file
        for (const route of notFound ? [...routes, notFound] : routes) {
          const next = frames[route.file];
          if (!next) continue;
          route.layouts = next.layouts;
          if (globalThis.__BORGO_SLOTS__ !== false) {
            route.slots = next.slots;
            route.intercepts = next.intercepts;
          }
        }
        registerIslands(islands as never, createElement);
        return true;
      },
    });
  }

  // a page with no route (and no _404) still edits like any other: the dev channel reloads it
  if (!initialRoute) return;

  if (initialRoute.hydrate === "visible") {
    const target = document.querySelector("[data-borgo-visible]") ?? container;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        hydrate(initialRoute).catch(hydrationFailed);
      }
    });
    observer.observe(target);
  } else {
    hydrate(initialRoute).catch(hydrationFailed);
  }

  // the build this tab runs: its client entry, by the name the shell loaded it
  // under - on this origin, or on BORGO_ASSET_ORIGIN's
  let ownBuild =
    document.querySelector('script[src*="/assets/client"]')?.getAttribute("src")?.split("?")[0]?.split("/").pop() ?? "";
  // and the tenant it was served for, as it was then: an answer for another is another build's
  if (globalThis.__BORGO_TENANTS__ === true) ownBuild += `#${document.getElementById("borgo-tenant")?.getAttribute("data-v")}`;
  const defaultTitle = window.__BORGO_TITLE__ || document.title;
  // the language the shell was written in: what a page with no lang of its own is in
  const defaultLang = window.__BORGO_LANG__ ?? "";

  // After a client navigation: say the new page's title to whoever cannot
  // see it change, and put the keyboard at the top of the new page - on its
  // heading, or on main - as a page load would have. tabindex -1 makes a
  // heading focusable from code without putting it in the tab order.
  function arrive() {
    let live = document.getElementById("borgo-announcer");
    if (!live) {
      live = document.createElement("div");
      live.id = "borgo-announcer";
      live.setAttribute("aria-live", "polite");
      live.setAttribute("aria-atomic", "true");
      live.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0";
      document.body.appendChild(live);
    }
    live.textContent = document.title;
    // somebody already typing in the new page is not moved
    const active = document.activeElement;
    if (active instanceof HTMLElement && container.contains(active) && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
    const target = container.querySelector<HTMLElement>("h1") ?? container.querySelector<HTMLElement>("main, [role=main]");
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }

  const headOf = (module: ClientPageModule, props: Record<string, unknown>): Head =>
    localizeHead(resolveHead(module, props, headContext(pageLanguage())), pageLanguage());

  // index.html's icon and manifest links, taken out of the document while a
  // page's head names its own and put back when one does not
  const shellShown: HTMLLinkElement[] = [];

  function applyHead(head: Head) {
    document.title = head.title ?? defaultTitle;
    const lang = safeLang(head.lang) ?? defaultLang;
    if (lang) document.documentElement.lang = lang;
    else document.documentElement.removeAttribute("lang");
    for (const el of document.querySelectorAll("[data-borgo-head]")) el.remove();
    for (const meta of head.meta ?? []) {
      const el = document.createElement("meta");
      // the server's filter, not a looser one: setAttribute throws on names the server merely dropped
      for (const [key, value] of safeHeadAttrs(meta)) el.setAttribute(key, value);
      el.setAttribute("data-borgo-head", "");
      document.head.appendChild(el);
    }
    const shown = shownRels(head);
    for (const el of document.head.querySelectorAll<HTMLLinkElement>("link[rel]:not([data-borgo-head])")) {
      const rel = shownRelOf(el.getAttribute("rel"));
      if (rel && shown.has(rel)) {
        shellShown.push(el);
        el.remove();
      }
    }
    for (const el of shellShown.filter((el) => !shown.has(shownRelOf(el.getAttribute("rel"))!))) {
      shellShown.splice(shellShown.indexOf(el), 1);
      document.head.appendChild(el);
    }
    for (const link of head.links ?? []) {
      const safe = safeHeadLink(link);
      if (!safe) continue;
      const el = document.createElement("link");
      for (const [key, value] of safe) el.setAttribute(key, value);
      el.setAttribute("data-borgo-head", "");
      document.head.appendChild(el);
    }
    // a data block: a script element of this type is never run, inserted or not
    for (const text of jsonLdTexts(head)) {
      const el = document.createElement("script");
      el.type = "application/ld+json";
      el.textContent = text;
      el.setAttribute("data-borgo-head", "");
      document.head.appendChild(el);
    }
  }

  // props prefetched on hover; the route chunk import is idempotent and needs no cache
  const propsTtl = 10_000;
  const propsMax = 16;
  type PropsEntry = { promise: Promise<Response>; abort: () => void; time: number };
  const propsCache = new Map<string, PropsEntry>();

  // a prefetch nobody navigates to keeps its body, and the socket reading it, alive until the tab closes
  const drainProps = (entry: PropsEntry) => entry.abort();

  // insertion order is age order
  function trimProps() {
    const now = performance.now();
    for (const [key, entry] of propsCache) {
      if (propsCache.size <= propsMax && now - entry.time < propsTtl) break;
      propsCache.delete(key);
      drainProps(entry);
    }
  }

  function clearProps() {
    for (const entry of propsCache.values()) drainProps(entry);
    propsCache.clear();
  }

  // from: the address being left, said when the page there has an interceptor
  // for the one asked for - the render service decides again, from its table
  function fetchProps(to: URL, ahead = false, from?: string) {
    const stop = new AbortController();
    const sep = to.search ? "&" : "?";
    const held = pageLanguage()?.version;
    let address = to.pathname + to.search + sep + "__borgo=props" + (held ? `&__borgo_i18n=${encodeURIComponent(held)}` : "");
    if (globalThis.__BORGO_SLOTS__ !== false && from !== undefined) address += `&__borgo_from=${encodeURIComponent(from)}`;
    const promise = fetch(address, {
      headers: ahead ? { Accept: "application/json", "X-Borgo-Prefetch": "1" } : { Accept: "application/json" },
      signal: stop.signal,
    });
    return { promise, abort: () => stop.abort() };
  }

  // the page view the access log counts: the props this page was rendered
  // from may have been fetched on hover and never asked for again
  function noteView(to: URL) {
    fetch(to.pathname + "?__borgo=view", { cache: "no-store", keepalive: true }).catch(() => {});
  }

  // The chunks asked for ahead. An import() of a module already here is not
  // free, and a list has one route behind hundreds of links. By the function
  // and not by the route: borgo dev gives a route another after an edit
  const loadedAhead = new WeakSet<ClientRoute["load"]>();

  function prefetch(to: URL, withProps: boolean) {
    const matched = pageAt(to.pathname);
    if (!matched) return;
    // an import failing here (offline, dev server mid-restart) must not surface
    // as an unhandled rejection, in dev the error overlay, over a healthy page
    const { load } = matched.route;
    if (!loadedAhead.has(load)) {
      loadedAhead.add(load);
      load().catch(() => loadedAhead.delete(load));
    }
    if (!withProps || !propsPathEnabled()) return;
    // what a click would be shown: the interceptor's props when the page on screen has one for it
    const cacheKey = globalThis.__BORGO_SLOTS__ !== false ? overs!.key(to, matched.route) : to.pathname + to.search;
    const hit = propsCache.get(cacheKey);
    if (hit && performance.now() - hit.time < propsTtl) return;
    if (hit) {
      propsCache.delete(cacheKey);
      drainProps(hit);
    }
    const asked = globalThis.__BORGO_SLOTS__ !== false ? fetchProps(to, true, overs!.from(matched.route)) : fetchProps(to, true);
    asked.promise.catch(() => {});
    propsCache.set(cacheKey, { ...asked, time: performance.now() });
    trimProps();
  }

  // every history entry gets a key; positions are saved to sessionStorage
  const newKey = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  let entryKey: string = history.state?.__borgo ?? newKey();
  // the position of the current entry among those this document made, one
  // more with each push: what tells a step back from a step forward when the
  // browser moves through history, for the view transition's direction
  let entryAt: number = typeof history.state?.__borgo_at === "number" ? history.state.__borgo_at : 0;

  // the commits of navigations, in the order they were decided: one that
  // waits inside a view transition's callback does not render over a later
  // one that has already rendered
  let commitsDecided = 0;
  let lastCommitted = 0;

  // whether a navigation from the page on screen to this one runs inside a
  // view transition: the browser can, the visitor has not asked for less
  // motion, and both pages - or their nearest layouts that say - asked for
  // one. Opt-in: an app that says nothing navigates as it did before 1.4
  function transitionWanted(route: ClientRoute, module: ClientPageModule): boolean {
    if (!flushSync || !transitionsAvailable()) return false;
    if (!currentRoute || !currentModule || !viewTransitionOf(currentModule, currentRoute.layouts)) return false;
    return viewTransitionOf(module, route.layouts);
  }

  // commit puts the new page on screen; scroll moves to where it is read;
  // then is what follows once it is painted. Inside a transition the commit
  // and the scroll run in its callback, so the browser's picture of the new
  // page is taken scrolled; without one the scroll waits for the render to be
  // painted, as it always did. Neither is done for a navigation a later one
  // has overtaken
  function show(commit: () => void, scroll: () => void, then: () => void, direction: TransitionDirection | null, seq: number) {
    const ticket = ++commitsDecided;
    const run = () => {
      if (ticket < lastCommitted) return;
      lastCommitted = ticket;
      commit();
      pageShown();
    };
    const settle = () => {
      if (seq !== navSeq) return;
      then();
    };
    if (direction && flushSync) {
      commitInTransition(
        () => {
          // the render alone is flushed: inside flushSync react has not
          // rendered yet, and the scroll would move the page being left
          flushSync(run);
          if (seq === navSeq) scroll();
          afterRender(settle);
        },
        (fn) => fn(),
        direction,
      );
      return;
    }
    run();
    afterRender(() => {
      if (seq !== navSeq) return;
      scroll();
      then();
    });
  }

  function saveScroll() {
    try {
      sessionStorage.setItem(`borgo:scroll:${entryKey}`, `${scrollX},${scrollY}`);
    } catch {}
  }

  function restoreScroll(key: string) {
    let saved: string | null = null;
    try {
      saved = sessionStorage.getItem(`borgo:scroll:${key}`);
    } catch {}
    if (!saved) return scrollTo(0, 0);
    const [x, y] = saved.split(",").map(Number);
    scrollTo(x, y);
  }

  // a back/forward or reload that missed bfcache arrives as a full load with
  // native restoration off (the previous visit set it to manual), so the saved
  // position is replayed; a fresh entry or a hash jump stays where the browser put it
  const [navEntry] = performance.getEntriesByType?.("navigation") ?? [];
  const navType = (navEntry as PerformanceNavigationTiming | undefined)?.type;
  if (navType === "back_forward" || navType === "reload") {
    let saved: string | null = null;
    try {
      saved = sessionStorage.getItem(`borgo:scroll:${entryKey}`);
    } catch {}
    if (saved) restoreScroll(entryKey);
  }

  const afterRender = (fn: () => void) =>
    requestAnimationFrame(() => requestAnimationFrame(fn));

  // the newest navigation wins: a slower one must not render over it
  let navSeq = 0;
  // and its props are not waited for: the loader behind them runs for nobody,
  // and holds one of the few connections the next page needs
  let loading: (() => void) | null = null;
  const newest = () => {
    loading?.();
    loading = null;
    return ++navSeq;
  };

  // What the action said to the page on screen. The props read again by
  // revalidate() do not carry it, and a form's errors went with the first
  // event of a socket
  let answered: unknown = window.__PROPS__?.actionData;

  // What the visitor is waiting for: the navigation they started last, and the
  // forms whose answer has not come. revalidate() is nobody's click - an
  // event of a socket, a timer - and, taking its turn as the newest, it threw
  // away the page a link was opening and the answer of a form. It waits for
  // them, then reads again whatever page they left on screen
  let going: Promise<unknown> | null = null;
  // the address `going` asks for, which a hover has no need to fetch again
  let opening: string | null = null;
  // Back and forward change the address at once, and the page only when it
  // comes: the address of the page still on screen meanwhile, null when the
  // two agree
  let under: string | null = null;
  const sent = new Set<Promise<unknown>>();
  let waiting: Promise<void> | null = null;

  function go(...args: Parameters<typeof navigate>): Promise<void> {
    const work = navigate(...args);
    const mine: Promise<unknown> = work
      .catch(() => {})
      .then(() => {
        if (going === mine) going = opening = null;
      });
    going = mine;
    return work;
  }

  // Something was sent or followed from the page on screen while a step back
  // or forward was loading: the visitor is staying. The step is given up and
  // the page has its address back, or a form's "?/delete" and a link's
  // "?page=2" would be read against the address of the other page
  function stay() {
    if (under === null) return;
    const address = under;
    under = null;
    newest();
    entryKey = newKey();
    entryAt++;
    history.pushState({ __borgo: entryKey, __borgo_at: entryAt }, "", address);
  }

  function refresh(): Promise<void> {
    const first = going ?? sent.values().next().value;
    if (!first) {
      // read again means read now: what was fetched ahead, of this page or of
      // another, was read before whatever revalidate() was called for
      clearProps();
      return navigate(new URL(location.href), false, true, 0, undefined, false, answered, true);
    }
    return (waiting ??= first.then(() => {
      waiting = null;
      return refresh();
    }));
  }

  // the element a fragment names, looked for as the browser does: as written,
  // then decoded - an address holds "#citt%C3%A0" for the id "città"
  const fragmentTarget = (hash: string) =>
    hash.length > 1 ? (document.getElementById(hash.slice(1)) ?? document.getElementById(safeDecode(hash.slice(1)))) : null;

  // keepScroll: an action redirecting back to its own page refreshes in place.
  // hops caps loader-redirect chains, which have no native browser limit.
  // push: true adds a history entry, "replace" rewrites it, false is a back/forward render.
  // arriving: a back/forward destination's key, which becomes the current entry
  // only when its page renders
  // back: a step back through history, for the view transition's direction
  // said: the action's answer that stays with the page, when it is the same page read again
  // quiet: revalidate(), which nobody clicked: a server that cannot be reached leaves the page as it is
  async function navigate(to: URL, push: boolean | "replace", keepScroll = false, hops = 0, arriving?: string, back = false, said?: unknown, quiet = false) {
    const seq = newest();
    let unreached = false;
    // where the client cannot take the navigation, the browser does, and a
    // replace stays a replace: assign would leave the page being replaced one
    // step back, for a destination that only happens not to hydrate
    // Handed an address that differs from this one by its fragment alone, or
    // not at all, the browser moves to the fragment and loads nothing: the
    // old page stayed under the new address
    const browserGoes = (href: string) => {
      const sameDocument = href.includes("#") && href.split("#")[0] === location.href.split("#")[0];
      if (!sameDocument || href !== location.href) {
        if (push === "replace") location.replace(href);
        else location.assign(href);
      }
      if (sameDocument) location.reload();
    };
    // An address with no page of its own that the server answers with another
    // page's document (a rewrite) matches nothing here. Asked about again -
    // revalidate(), a form posted to itself - it is the page on screen that
    // is being asked about: its props say which page they are for. Sent to
    // the browser instead, the page was loaded whole and lost what it held.
    const matched =
      pageAt(to.pathname) ?? (currentRoute && to.pathname === location.pathname ? { route: currentRoute, params: {} } : null);
    // the address as the site spells it: a link written /about in a site
    // whose pages end in a slash is pushed, and asked for, as /about/ - the
    // front would answer the other spelling with a 308
    if (trailingSlash && matched && !to.pathname.endsWith("/") && !to.pathname.split("/").pop()!.includes(".")) {
      to = new URL(to.href);
      to.pathname += "/";
    }
    // a static export has no props endpoint: the navigation goes to the browser
    // at once instead of fetching that document twice to discover it
    if (!matched || !propsPathEnabled()) {
      browserGoes(to.href);
      return;
    }

    // (2.0) the page on screen has an interceptor for this one: it is shown in
    // a slot, over the page, which stays. A click or navigate() opens it; a
    // step through history, a replace or revalidate() finds it again only on
    // the entry that was pushed for it, over the page it was opened over
    if (globalThis.__BORGO_SLOTS__ !== false) {
      const hit =
        currentRoute && currentModule && root && (push === true || history.state?.__borgo_over === renderedUrl)
          ? interceptFor(overs!.leaving(), matched.route)
          : null;
      if (hit && (await overs!.open(to, hit, push, arriving, seq, said))) return;
      if (seq !== navSeq) return;
    }

    let module: ClientPageModule;
    let props: Record<string, unknown>;
    let head: Head;
    try {
      const cacheKey = to.pathname + to.search;
      const cached = propsCache.get(cacheKey);
      propsCache.delete(cacheKey);
      opening = cacheKey;
      const fresh = cached && performance.now() - cached.time < propsTtl;
      if (cached && !fresh) drainProps(cached);
      if (globalThis.__BORGO_MUTATIONS__ !== false) askedAt = fresh ? cached!.time : performance.now();
      const asked = fresh ? cached! : fetchProps(to);
      loading = asked.abort;
      const propsPromise = asked.promise.then(
        (res) => {
          // a proxy whose server is restarting
          unreached = res.status === 502 || res.status === 503 || res.status === 504;
          return res;
        },
        (error) => {
          unreached = true;
          throw error;
        },
      );
      const [loaded, res] = await Promise.all([matched.route.load(), propsPromise]);
      if (seq !== navSeq) {
        // a later navigation owns the page: this answer is nobody's, and an
        // unread body keeps its connection from the next request
        void res.body?.cancel().catch(() => {});
        return;
      }
      if (!res.ok) throw new Error(`props fetch failed: ${res.status}`);
      module = loaded;
      const data = await res.json();
      if (seq !== navSeq) return;
      // a deploy happened under this tab: the data is the new build's, the
      // components here are the old one's. The browser loads the page whole
      if (typeof data.build === "string" && ownBuild && data.build !== ownBuild) {
        throw new Error("a newer build is deployed");
      }
      // the server rendered another page at this address: its props are that
      // page's, and so is the component. One the client has no entry for is
      // the browser's to load
      const rendered = named(data.route);
      if (rendered === null) throw new Error("the page rendered here is not one the client holds");
      if (rendered && rendered !== matched.route) {
        matched.route = rendered;
        module = await rendered.load();
        if (seq !== navSeq) return;
      }
      if (data.redirect) {
        const dest = redirectUrl(data.redirect);
        // the catch reloads `to`, and the browser follows the server's redirect natively
        if (!dest) throw new Error("unusable redirect");
        // a redirect that names no fragment keeps the one asked for
        if (!dest.hash) dest.hash = to.hash;
        if (dest.origin !== location.origin || hops >= 10) {
          browserGoes(dest.href);
          return;
        }
        if (!push) {
          // the page on screen read again, and sent elsewhere: another page,
          // which takes its entry and is read from its top
          if (!arriving && dest.pathname + dest.search !== renderedUrl) return navigate(dest, "replace", false, hops + 1);
          // a redirect followed without a push (back/forward) must still fix the address bar
          history.replaceState({ __borgo: arriving ?? entryKey, __borgo_at: entryAt }, "", dest.pathname + dest.search + dest.hash);
        }
        return navigate(dest, push, keepScroll, hops + 1, arriving, back);
      }
      // a policy is the document's, and a document cannot widen the one it
      // was served under: a page that adds to it - an embed, a widget - is
      // loaded whole, and so is a page that adds less than this one, which
      // would otherwise run under sources it never asked for
      if ((typeof data.csp === "string" ? data.csp : "") !== (window.__BORGO_CSP__ ?? "")) {
        throw new Error("the page is served under another policy");
      }
      // another address, from or to a page with client entries: the browser's
      if (to.pathname + to.search !== renderedUrl && loadsEntries(matched.route, module)) {
        browserGoes(to.href);
        return;
      }
      props = asProps(data.props);
      // a rewrite may have put another page at this address meanwhile
      if (matched.route !== currentRoute) said = undefined;
      if (said !== undefined) props = { ...props, actionData: said };
      if (data.i18n && typeof data.i18n === "object") {
        const adopted = adoptLanguage(data.i18n as I18nPayload);
        if (!adopted) throw new Error("the page's messages are not held here");
        setPageLanguage(adopted);
      }
      // here and not as it is shown: a head that throws is a 500 of the
      // server's, not a page put on screen by halves
      await loadTranslator();
      if (seq !== navSeq) return;
      head = headOf(module, props);
    } catch {
      if (seq !== navSeq) return;
      if (quiet && unreached) {
        // the browser would put its own error page here, and with this one
        // goes what is being typed in it
        console.warn("borgo: revalidate() did not reach the server, and the page stays as it was");
        return;
      }
      browserGoes(to.href);
      return;
    }

    if (globalThis.__BORGO_MUTATIONS__ !== false) {
      const was = currentProps ? frames.get(currentProps) : undefined;
      const url = to.pathname + to.search;
      // revalidate(), and the page was read again meanwhile: asked for later than this
      if (quiet && was?.url === url && was.readAt > askedAt) return;
      framed(props, url, askedAt, was);
    }
    // decided before the page on screen stops being the current one: a view
    // transition asks both pages
    const transition = !keepScroll && to.pathname + to.search !== renderedUrl && transitionWanted(matched.route, module);
    if (push === true) {
      saveScroll();
      entryKey = newKey();
      entryAt++;
      history.pushState({ __borgo: entryKey, __borgo_at: entryAt }, "", to.pathname + to.search + to.hash);
    } else if (push === "replace") {
      history.replaceState({ __borgo: entryKey, __borgo_at: entryAt }, "", to.pathname + to.search + to.hash);
    } else if (arriving) {
      // the destination becomes the current entry now, with its page. Taken at
      // popstate, while the page being left was still on screen, a scroll event
      // of that page saved its own position under this key, and the restore
      // below read it back: back from a detail at the top put the list at 0
      // (found by nav.e2e.ts, 2 runs in 3 under a busy suite)
      entryKey = arriving;
    }
    const moved = to.pathname !== location.pathname || currentRoute !== matched.route || push === true;
    const arrivedAt = renderedUrl;
    currentRoute = matched.route;
    currentModule = module;
    currentProps = props;
    answered = said;
    renderedUrl = to.pathname + to.search;
    under = null;
    if (globalThis.__BORGO_SLOTS__ !== false) overs!.forget();
    shown++;
    const key = entryKey;
    show(
      () => {
        root!.render(compose(createElement, matched.route, module, props));
        applyHead(head);
      },
      () => {
        if (keepScroll) {
          // nothing: the browser keeps the current position
        } else if (push) {
          const target = fragmentTarget(to.hash);
          target ? target.scrollIntoView() : scrollTo(0, 0);
        } else {
          restoreScroll(key);
        }
      },
      () => {
        // a new page was put on screen without the browser loading one:
        // nothing told a screen reader, and the keyboard was still on the
        // link that was clicked, in a page that is gone. Not for the same
        // page shown again
        if (moved && arrivedAt !== renderedUrl && !to.hash) arrive();
        observeLinks();
      },
      transition ? (push === "replace" ? "replace" : back ? "back" : "forward") : null,
      seq,
    );
    if (arrivedAt !== renderedUrl) noteView(to);
  }

  // post forms run the action over fetch and re-render in place; data-borgo-native
  // opts out, and get forms, cross-origin targets and non-page urls stay native
  let nativePass: HTMLFormElement | null = null;

  // a double-clicked submit must not fire the action twice; the native-resubmit path is exempt
  const inFlight = new WeakSet<HTMLFormElement>();

  function nativeResubmit(form: HTMLFormElement, submitter: HTMLElement | null) {
    nativePass = form;
    form.requestSubmit(submitter ?? undefined);
    // an onSubmit that preventDefaults would leave the latch armed
    setTimeout(() => {
      if (nativePass === form) nativePass = null;
    }, 0);
  }

  async function submitForm(
    form: HTMLFormElement,
    submitter: HTMLElement | null,
    to: URL,
    matched: { route: ClientRoute; params: RouteParamValues },
  ) {
    inFlight.add(form);
    // what useActionPending reads, and what a stylesheet can: the form says
    // it is busy until the action's answer has been handled
    form.setAttribute("aria-busy", "true");
    form.setAttribute("data-borgo-pending", "");
    try {
      await runSubmit(form, submitter, to, matched);
    } finally {
      inFlight.delete(form);
      form.removeAttribute("aria-busy");
      form.removeAttribute("data-borgo-pending");
      // another form sent meanwhile is still pending: only this one's state ends
      if (actionPendingSnapshot().form === form) setActionPending(IDLE_ACTION);
    }
  }

  // the page an action's answer is shown at: its address without the action's
  // name, so a post to "?/delete" leaves the page where it was
  function pageAddress(to: URL): URL {
    if (!to.search.startsWith("?/")) return to;
    const page = new URL(to.href);
    const rest = to.search.slice(2).split("&").slice(1).join("&");
    page.search = rest ? `?${rest}` : "";
    return page;
  }

  async function runSubmit(
    form: HTMLFormElement,
    submitter: HTMLElement | null,
    to: URL,
    matched: { route: ClientRoute; params: RouteParamValues },
  ) {
    const seq = newest();
    const data = new FormData(form, submitter ?? undefined);
    setActionPending({ pending: true, action: actionNameOf(to.search) ?? "default", formData: data, form });
    const page = pageAddress(to);
    // the cookie may have rotated since the last render (a login in another
    // tab); the server compares field to cookie, so the live cookie is echoed.
    // a form without the field is left alone: adding it would mask a missing
    // <CsrfField /> that classic no-js posts still need
    if (data.has(CSRF_FIELD)) {
      const live = csrfToken();
      if (live) data.set(CSRF_FIELD, live);
    }
    const enctype = (
      submitter?.getAttribute("formenctype") ||
      form.getAttribute("enctype") ||
      ""
    ).toLowerCase();
    // urlencoded serialization of a file input is its filename (the spec's
    // "entry list" conversion), not String(File) = "[object File]"
    const body =
      enctype === "multipart/form-data"
        ? data
        : new URLSearchParams(
            // and a line break is two characters on the wire, as in a post of the browser's own
            [...data].map((pair) => pair.map((v) => (typeof v === "string" ? v : v.name).replace(/\r\n?|\n/g, "\r\n"))),
          );

    // the mutation changes what any prefetched loader returns: dropped now, not
    // on success only, and again once it is answered - what was fetched ahead
    // meanwhile was read before the action had finished
    clearProps();
    let res: Response;
    if (globalThis.__BORGO_MUTATIONS__ !== false) askedAt = performance.now();
    let unsent = cannotLeave();
    let refused = false;
    const onRefused = (event: SecurityPolicyViolationEvent) => {
      refused ||= event.disposition === "enforce" && event.effectiveDirective === "connect-src" && refusesOwnOrigin(event.originalPolicy);
    };
    document.addEventListener("securitypolicyviolation", onRefused);
    // listened to while a post is out and no longer: a page that always
    // listens for it is one some browsers do not keep for the way back
    let leaving = false;
    const onLeave = () => void (leaving = true);
    window.addEventListener("beforeunload", onLeave);
    try {
      res = await fetch(to.pathname + to.search, {
        method: "POST",
        body,
        headers: { "X-Borgo-Action": "1", Accept: "application/json" },
      });
    } catch {
      // the violation is told in a task of its own, which may come after this
      await new Promise((resolve) => setTimeout(resolve, 0));
      unsent = refused || (unsent && cannotLeave());
      // Certain that it never left, the browser's own submit takes it. A
      // connection that broke says nothing of whether the action ran - the
      // server may have saved it and died answering - and sent again it would
      // run twice: said to whoever sent it, on whatever page they are by now
      if (unsent) {
        if (seq === navSeq) nativeResubmit(form, submitter);
        return;
      }
      // Firefox and Safari cut it off as the visitor leaves, a moment before
      // the page goes - as long as the next one takes to answer - and that is
      // no news to tell. The wait dies with the page, and goes on in one that
      // is kept and comes back. A short one where nothing said it is being
      // left: Safari on a phone does not
      await new Promise((resolve) => setTimeout(resolve, leaving ? 5_000 : 1_000));
      showOverlay("no answer from the server", UNANSWERED);
      return;
    } finally {
      document.removeEventListener("securitypolicyviolation", onRefused);
      window.removeEventListener("beforeunload", onLeave);
    }
    clearProps();
    const outcome = actionOutcome(res);
    if (seq !== navSeq) {
      void res.body?.cancel().catch(() => {});
      // Overtaken, and what overtook it is already on screen: that page was
      // read before this action had finished, so it is read again
      if (outcome === "action" && !going && sent.size === 1) void refresh();
      return;
    }
    if (outcome === "too-large") {
      // no reload: the page on screen still holds what was typed
      showOverlay("submission too large", await tooLargeDetail(res));
      return;
    }
    if (outcome === "raw") {
      // a full document (error overlay, 500 page, custom html): swapped in
      // wholesale like a native submit. a popstate while the body streamed
      // moved the document to another entry, and every url-changing navigation
      // bumps navSeq: writing the document then would show it under that url
      const html = await res.text().catch(() => "");
      if (seq !== navSeq) return;
      if (!html) return location.reload();
      document.open();
      document.write(html);
      document.close();
      return;
    }
    if (outcome === "unknown") {
      // a custom response the runtime cannot interpret: a reload shows the new state
      location.reload();
      return;
    }
    if (res.status === 403 || res.status === 405) {
      // stale csrf token, or a post to a page without an action: neither ran
      // the action, so the native submit can surface the real error
      nativeResubmit(form, submitter);
      return;
    }
    // the action ran: from here a thrown parse or a chunk that will not load
    // must never leave the form dead
    let payload: {
      redirect?: string;
      props?: Record<string, unknown>;
      actionData?: unknown;
      route?: string;
      build?: string;
    };
    try {
      payload = await res.json();
    } catch {
      return location.reload();
    }
    if (seq !== navSeq) return;
    if (payload.redirect) {
      if (globalThis.__BORGO_MUTATIONS__ !== false) visit++;
      answered = undefined;
      const dest = redirectUrl(payload.redirect);
      if (!dest) return location.reload();
      if (dest.origin !== location.origin) {
        location.assign(dest.href);
        return;
      }
      const back = dest.pathname === location.pathname && dest.search === location.search;
      // awaited: the form is on its way until the page it led to is shown.
      // Back to a fragment of this page, the address and the scroll go to it
      if (back && dest.hash) await navigate(dest, "replace");
      else await navigate(dest, !back, back);
      return;
    }

    // the form was in a page shown over another: the action was the page's,
    // and its answer is shown where the form is. The props are read again as
    // they were first - the interceptor's may not be the page's
    if (globalThis.__BORGO_SLOTS__ !== false && overs!.url() === page.pathname + page.search) {
      await navigate(page, false, true, 0, undefined, false, payload.actionData ?? null);
      return;
    }

    let module: ClientPageModule;
    let head: Head;
    let props: Record<string, unknown> = { ...asProps(payload.props), actionData: payload.actionData };
    const samePage = page.pathname === location.pathname && page.search === location.search;
    // A deploy happened under this tab, and the props are the new build's: not
    // for the component here. The page is loaded whole - unless the action
    // said something, which that would lose with what is typed in the form:
    // it is shown over the props this page already has
    if (globalThis.__BORGO_MUTATIONS__ !== false && currentProps) framed(props, page.pathname + page.search, askedAt, frames.get(currentProps));
    if (typeof payload.build === "string" && ownBuild && payload.build !== ownBuild) {
      if (!samePage) return location.assign(page.href);
      if (payload.actionData == null || !currentProps || matched.route !== currentRoute || payload.route !== matched.route.file) return location.reload();
      props = { ...currentProps, actionData: payload.actionData };
      if (globalThis.__BORGO_MUTATIONS__ !== false) frames.set(props, frames.get(currentProps)!);
    }
    try {
      // the page the action's answer is for, when a rewrite made it another one
      const rendered = named(payload.route);
      if (rendered === null) return location.reload();
      if (rendered) matched.route = rendered;
      module = await matched.route.load();
      await loadTranslator();
      head = headOf(module, props);
    } catch {
      return location.reload();
    }
    if (seq !== navSeq) return;
    // the action ran: the page it answers with is loaded whole when client entries are involved
    if (!samePage && loadsEntries(matched.route, module)) {
      location.assign(page.href);
      return;
    }
    // an action that answers with another page is a navigation to it
    const transition = !samePage && transitionWanted(matched.route, module);
    if (!samePage) {
      saveScroll();
      entryKey = newKey();
      entryAt++;
      history.pushState({ __borgo: entryKey, __borgo_at: entryAt }, "", page.pathname + page.search);
    }
    currentRoute = matched.route;
    currentModule = module;
    currentProps = props;
    answered = payload.actionData;
    const arrivedAt = renderedUrl;
    renderedUrl = page.pathname + page.search;
    under = null;
    if (globalThis.__BORGO_SLOTS__ !== false) overs!.forget();
    // a page that had failed is tried again, or left for the one answered with
    shown++;
    show(
      () => {
        root!.render(compose(createElement, matched.route, module, props));
        applyHead(head);
      },
      () => {
        if (!samePage) scrollTo(0, 0);
      },
      observeLinks,
      transition ? "forward" : null,
      seq,
    );
    if (arrivedAt !== renderedUrl) noteView(page);
  }

  function attachFormEnhancement() {
    document.addEventListener("submit", (event) => {
      const form = event.target as HTMLFormElement;
      if (nativePass === form) {
        nativePass = null;
        return;
      }
      if (event.defaultPrevented) return;
      stay();
      if (inFlight.has(form)) {
        // double-click, enter mashed twice: the first submit wins
        event.preventDefault();
        return;
      }
      const submitter = (event as SubmitEvent).submitter;
      const method = (
        submitter?.getAttribute("formmethod") ||
        form.getAttribute("method") ||
        "get"
      ).toLowerCase();
      if (method !== "post") return;
      if (form.hasAttribute("data-borgo-native")) return;
      // text/plain would be silently rewritten to urlencoded: left to the browser
      const enctype = (
        submitter?.getAttribute("formenctype") ||
        form.getAttribute("enctype") ||
        ""
      ).toLowerCase();
      if (enctype === "text/plain") return;
      // getAttribute here too: an input named "target" shadows the property
      const targetAttr = submitter?.getAttribute("formtarget") || form.getAttribute("target");
      if (targetAttr && targetAttr !== "_self") return;
      // getAttribute, not form.action: an input named "action" shadows it
      const raw = submitter?.getAttribute("formaction") || form.getAttribute("action") || "";
      const to = new URL(raw, location.href);
      if (to.origin !== location.origin) return;
      const matched = pageAt(to.pathname);
      if (!matched) return;
      event.preventDefault();
      const work: Promise<unknown> = submitForm(form, submitter, to, matched)
        .catch(aloud)
        .then(() => sent.delete(work));
      sent.add(work);
    });
  }

  function linkTarget(anchor: HTMLAnchorElement | null): URL | null {
    // an <a> without href is no link: a control, whose click asks for no page
    if (!anchor || !anchor.hasAttribute("href") || anchor.hasAttribute("download") || anchor.hasAttribute("data-borgo-native")) return null;
    if (anchor.target && anchor.target !== "_self") return null;
    try {
      const to = new URL(anchor.href, location.href);
      return to.origin === location.origin && !isApi(to.pathname) ? to : null;
    } catch {
      return null;
    }
  }

  // links scrolled into view get their route chunk prefetched
  const linkObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      linkObserver.unobserve(entry.target);
      const to = linkTarget(entry.target as HTMLAnchorElement);
      if (to) prefetch(to, false);
    }
  });

  // an observer holds its targets strongly: without the disconnect every
  // anchor of every page visited stays alive for the session
  function observeLinks() {
    linkObserver.disconnect();
    for (const anchor of document.querySelectorAll("a[href]")) linkObserver.observe(anchor);
  }

  function attachNavigation() {
    attachFormEnhancement();
    history.scrollRestoration = "manual";
    if (!history.state?.__borgo) {
      history.replaceState({ ...history.state, __borgo: entryKey, __borgo_at: entryAt }, "");
    }
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    addEventListener(
      "scroll",
      () => {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(saveScroll, 100);
      },
      { passive: true },
    );
    // leaving natively (external link, document swap, tab close) can beat the debounce
    addEventListener("pagehide", () => {
      clearTimeout(scrollTimer);
      saveScroll();
    });

    // hovering runs a loader on the server, so a pointer crossing a long list
    // must not fire one request per anchor: only a settled hover counts.
    // focus and touch are deliberate already
    let intentTimer: ReturnType<typeof setTimeout> | undefined;
    const onIntent = (delay: number) => (event: Event) => {
      clearTimeout(intentTimer);
      const anchor = (event.target as Element).closest?.("a");
      const to = anchor && linkTarget(anchor);
      // the search too, or paginated links to the current page never get their props
      if (!to || to.pathname + to.search === location.pathname + location.search || to.pathname + to.search === opening) return;
      if (delay) intentTimer = setTimeout(() => prefetch(to, true), delay);
      else prefetch(to, true);
    };
    document.addEventListener("mouseover", onIntent(60));
    document.addEventListener("focusin", onIntent(0));
    document.addEventListener("touchstart", onIntent(0), { passive: true });

    observeLinks();

    document.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = (event.target as Element).closest("a");
      if (!linkTarget(anchor)) return;
      stay();
      const to = linkTarget(anchor)!;
      const samePage = to.pathname === location.pathname && to.search === location.search;
      // a fragment of this page is the browser's to move to, the bare "#"
      // included: its resolved address has no hash to tell it by, so it read
      // as a link to the page itself, and every "#" - a menu toggle, a
      // back-to-top - fetched the page's props again
      if (samePage && (to.hash || anchor!.getAttribute("href")?.trim().startsWith("#"))) return;

      event.preventDefault();
      // a link to the current page refreshes it like the browser does: a pushed
      // identical entry only means back has to be pressed twice
      void go(to, samePage ? "replace" : true);
    });

    // the browser pushes a fragment entry with no state of ours: claim it, or
    // the scroll writes that follow land on the key of the entry just left
    window.addEventListener("hashchange", () => {
      if (history.state?.__borgo) return;
      entryKey = newKey();
      entryAt++;
      history.replaceState({ ...history.state, __borgo: entryKey, __borgo_at: entryAt }, "");
    });

    window.addEventListener("popstate", () => {
      // flush under the key of the page being left, or the pending timer saves
      // the old position under the restored entry's key
      clearTimeout(scrollTimer);
      saveScroll();
      const stamped = history.state?.__borgo;
      const arriving = stamped ?? newKey();
      // where this entry stands against the one being left: a step back or forward
      const at = history.state?.__borgo_at;
      const back = typeof at === "number" && at < entryAt;
      if (typeof at === "number") entryAt = at;
      if (location.pathname + location.search === renderedUrl) {
        // a fragment entry the browser pushed on its own: page and loader data unchanged.
        // Or a step back to the page on screen while another was on its way,
        // which must not arrive under this address
        if (stamped && going) newest();
        under = null;
        // back from an intercepted page to the page it was shown over
        if (globalThis.__BORGO_SLOTS__ !== false) overs!.close();
        entryKey = arriving;
        if (!stamped) history.replaceState({ ...history.state, __borgo: entryKey, __borgo_at: entryAt }, "");
        const target = fragmentTarget(location.hash);
        // an entry the browser has just pushed is its own to scroll: a
        // fragment that names nothing here leaves the page where it was
        if (target) target.scrollIntoView();
        else if (stamped) restoreScroll(entryKey);
        return;
      }
      // the page on screen stays the current entry until the destination
      // renders: navigate takes the key then, and a navigation superseded
      // before it renders never takes it at all
      under = renderedUrl;
      void go(new URL(location.href), false, false, 0, arriving, back);
    });
  }
}

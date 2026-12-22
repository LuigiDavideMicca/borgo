// browser runtime: react is injected by the generated client entry, from the app's own node_modules
import type { createElement as CreateElement } from "react";
import type { hydrateRoot as HydrateRoot, Root } from "react-dom/client";
import { CSRF_FIELD, csrfCookieValue } from "./index";
import { localizeHead, type I18nPayload } from "./i18n";
import { createTranslator, type Messages } from "./messages";
import {
  IDLE_ACTION,
  actionNameOf,
  actionPendingSnapshot,
  adoptChosenTheme,
  registerNavigator,
  reportClientError,
  setActionPending,
  withCsrf,
  withI18n,
  withSite,
} from "./internal";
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
  splitLayoutData,
  type Head,
  type LayoutModule,
  type PageModule,
  type RouteParamValues,
} from "./router";
import { commitInTransition, transitionsAvailable, viewTransitionOf, type TransitionDirection } from "./view-transition";

// the double-submit cookie was set by the response that carried this page
// when the page had a use for it. A page that had none holds none, and a
// field rendered here later issues one for itself (CsrfField)
const csrfToken = () => csrfCookieValue(document.cookie);

declare global {
  interface Window {
    __PROPS__?: Record<string, unknown>;
    __BORGO_ROUTE__?: string;
    // the page's additions to the policy this document was served under, when it has any
    __BORGO_CSP__?: string;
    __BORGO_TITLE__?: string;
    __BORGO_LANG__?: string;
    __BORGO_DEV__?: number;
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
  // a route of pages/[lang]/: the params its address fixes
  fixed?: Record<string, string>;
};

function showOverlay(title: string, detail: string) {
  document.getElementById("borgo-overlay")?.remove();
  const el = document.createElement("div");
  el.id = "borgo-overlay";
  el.style.cssText =
    "position:fixed;inset:0;z-index:99999;background:rgba(34,27,22,.97);color:#f5ead9;" +
    "font-family:ui-monospace,monospace;overflow:auto;padding:3rem 1.5rem";
  const pre = document.createElement("pre");
  pre.textContent = detail;
  pre.style.cssText =
    "background:#1a140f;border:1px solid #3d2f24;border-radius:8px;padding:1rem;" +
    "white-space:pre-wrap;line-height:1.5;max-width:56rem;margin:0 auto";
  const header = document.createElement("div");
  header.style.cssText = "max-width:56rem;margin:0 auto 1rem";
  header.innerHTML =
    '<div style="color:#d9825f;font-weight:bold">⌂ borgo</div>' +
    `<h1 style="font-size:1.2rem;color:#e8a07e;margin:.5rem 0">${title}</h1>` +
    '<button style="position:absolute;top:1rem;right:1.5rem;background:none;border:1px solid #3d2f24;color:#b5a08f;border-radius:6px;padding:.3rem .8rem;cursor:pointer">dismiss</button>';
  // a listener, not an onclick in the markup: the default policy runs no
  // inline script, and a notice nobody can close covers what they had typed
  header.querySelector("button")!.addEventListener("click", () => el.remove());
  el.append(header, pre);
  document.body.appendChild(el);
}

function attachDevOverlay() {
  window.addEventListener("error", (event) => {
    showOverlay("client error", event.error?.stack ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    showOverlay("unhandled rejection", reason?.stack ?? String(reason));
  });
}

export type MountIslandsOptions = {
  createElement: typeof CreateElement;
  hydrateRoot: typeof HydrateRoot;
  islands: Record<string, import("react").ComponentType<any>>;
};

// hydrates every <Island> marker on a page that ships no page bundle; client="visible" waits for the viewport
export function mountIslands({ createElement, hydrateRoot, islands }: MountIslandsOptions) {
  if (!propsPathEnabled()) adoptChosenTheme();
  for (const el of document.querySelectorAll("[data-borgo-island]")) {
    const name = el.getAttribute("data-borgo-island")!;
    const component = islands[name];
    if (!component) continue;
    // drawn by another island: a part of that one's tree, which hydrates it.
    // A root of its own would answer every event a second time
    const outer = el.parentElement?.closest("[data-borgo-island]")?.getAttribute("data-borgo-island");
    if (outer && islands[outer]) continue;
    let props: Record<string, unknown>;
    try {
      props = JSON.parse(el.getAttribute("data-borgo-props") || "{}");
    } catch {
      // one unreadable marker must not stop the rest of the page
      continue;
    }
    const hydrate = () => hydrateRoot(el, withCsrf(withSite(withI18n(createElement(component, props), pageLanguage()), pageSite()), csrfToken()));
    if (el.getAttribute("data-borgo-client") === "visible") {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          hydrate();
        }
      });
      observer.observe(el);
    } else {
      hydrate();
    }
  }
}

// The site of sites.ts the document was served for, read once from it: a
// tab stays on its host, so every page it navigates to is of the same site.
// Null in an app without sites.ts.
let site: Site | null | undefined;

export function pageSite(): Site | null {
  if (site === undefined) {
    const said = document.getElementById("borgo-site")?.textContent;
    try {
      site = said ? (JSON.parse(said) as Site) : null;
    } catch {
      site = null;
    }
  }
  return site;
}

// What the server said of the page's language, read once from the document
// and replaced by each client navigation's props. Null in an app without
// i18n.ts, and on a page that ships nothing to the browser.
let language: I18nPayload | null | undefined;
// every version of the messages this tab has been sent: a navigation back to
// a language it held is answered without them
const heldMessages = new Map<string, Messages>();

export function pageLanguage(): I18nPayload | null {
  if (language === undefined) {
    const said = document.getElementById("borgo-i18n")?.textContent;
    try {
      language = said ? (JSON.parse(said) as I18nPayload) : null;
    } catch {
      language = null;
    }
    if (language?.version && language.messages) heldMessages.set(language.version, language.messages);
  }
  return language;
}

// a props answer's language, its messages restored from what the tab holds;
// null when it names a version this tab was never sent, and the page has to load whole
export function adoptLanguage(said: I18nPayload): I18nPayload | null {
  if (said.messages) {
    if (said.version) heldMessages.set(said.version, said.messages);
    return said;
  }
  if (!said.version) return said;
  const held = heldMessages.get(said.version);
  return held ? { ...said, messages: held } : null;
}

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

const headContext = (payload: I18nPayload | null) => {
  const site = pageSite();
  const origin = pageOrigin();
  return {
    ...(payload
      ? {
          lang: payload.lang,
          t: createTranslator(payload.lang, payload.messages ?? {}),
          ...(payload.alternates ? { alternates: payload.alternates } : {}),
        }
      : {}),
    ...(site ? { site } : {}),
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

// `borgo export` sets BORGO_STATIC and the bundler substitutes it, so a static
// build compiles the props path out: a static host answers ?__borgo=props
// with the page's own html and a 200, res.ok passes, res.json() throws.
// declared here because the name never survives to the browser and the dts
// project compiles with no ambient types at all - tsc 7 stopped leaking a
// global `process` into it, which is the stricter reading, not a regression
declare const process: { env: { BORGO_STATIC?: string } };
export const propsPathEnabled = (): boolean => process.env.BORGO_STATIC !== "1";

// "reload" for what fast refresh cannot express, "apply" for a refreshable
// change touching what is rendered, "skip" for other pages. decided on the
// whole set: index.tsx and about.tsx in one rebuild while on `/` has to apply
// `entries`: the document loaded scripts of client/, which nothing refreshes
// in place - a change to anything they may import reloads it. On a page
// without them, a file of client/ is none of its business
export function devUpdatePlan(files: string[], currentFile: string | null, entries = false): "reload" | "apply" | "skip" {
  if (!files.length) return "skip";
  if (entries) return "reload";
  files = files.filter((f) => !f.startsWith("client/") && f !== "client.config.ts");
  if (!files.length) return "skip";
  // layouts, the shell, _404/_500 and anything not a module: not refreshable
  if (files.some((f) => !/\.tsx?$/.test(f) || /(^|\/)_(layout|404|500)\.tsx$/.test(f))) {
    return "reload";
  }
  if (!currentFile) return "reload";
  // a module outside pages/ (a component, a hook) can be under the page on screen
  return files.some((f) => !f.startsWith("pages/") || f === "pages/" + currentFile) ? "apply" : "skip";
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

export type MountOptions = {
  createElement: typeof CreateElement;
  hydrateRoot: typeof HydrateRoot;
  // react's Component, for the boundary every page is rendered in
  Component?: unknown;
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

function compose(
  createElement: MountOptions["createElement"],
  route: ClientRoute,
  module: ClientPageModule,
  props: Record<string, unknown>,
) {
  const { page, layouts, bare } = splitLayoutData(props);
  let element = createElement(module.default, page);
  if (Boundary) {
    element = createElement(Boundary, { fallback: module.ErrorBoundary, resetOn: shown, report: reportClientError }, element);
  }
  for (let i = bare ? -1 : route.layouts.length - 1; i >= 0; i--) {
    element = createElement(route.layouts[i].default, layouts[i] ?? null, element);
  }
  return withCsrf(withSite(withI18n(element, pageLanguage()), pageSite()), csrfToken());
}

export function mount({ createElement, hydrateRoot, Component, routes, notFound, trailingSlash = false, flushSync }: MountOptions) {
  if (Component) Boundary = makeRouteBoundary(Component as never, createElement as never);
  // an exported page was painted in the default: the visitor's choice, before it hydrates
  if (!propsPathEnabled()) adoptChosenTheme();
  if (window.__BORGO_DEV__) attachDevOverlay();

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
  let root: Root;
  let currentRoute: ClientRoute | null = null;
  // the module of the page on screen, for what it says of view transitions
  let currentModule: ClientPageModule | null = null;
  // what root shows, without the hash: popstate tells a route change from a fragment move by it
  let renderedUrl = location.pathname + location.search;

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
    root = hydrateRoot(container, compose(createElement, route, module, window.__PROPS__ ?? {}), {
      // what no boundary caught, and what react recovered from by itself:
      // told to onClientError, where before only the console heard
      // and the console, and the dev overlay's listener, still hear: these
      // options replace react's own reporting, which did that
      onUncaughtError: (error: unknown, info: unknown) => (aloud(error), reportClientError(error, info)),
      onRecoverableError: (error: unknown, info: unknown) => (aloud(error), reportClientError(error, info)),
    } as never);
    attachNavigation();
    // navigate() and revalidate() from the app's own code take the road a
    // clicked link takes: registered once there is a root to render into
    registerNavigator({
      navigate: (to, replace) => go(to, replace ? "replace" : true),
      revalidate: refresh,
    });
  }

  if (window.__BORGO_DEV__) attachDevChannel();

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
  const ownBuild =
    document.querySelector('script[src*="/assets/client"]')?.getAttribute("src")?.split("?")[0]?.split("/").pop() ?? "";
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
  type PropsEntry = { promise: Promise<Response>; time: number };
  const propsCache = new Map<string, PropsEntry>();

  // a prefetch nobody navigates to keeps its body, and the socket reading it, alive until the tab closes
  const drainProps = (entry: PropsEntry) =>
    void entry.promise.then((res) => res.body?.cancel().catch(() => {})).catch(() => {});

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

  function fetchProps(to: URL, ahead = false) {
    const sep = to.search ? "&" : "?";
    const held = pageLanguage()?.version;
    return fetch(to.pathname + to.search + sep + "__borgo=props" + (held ? `&__borgo_i18n=${encodeURIComponent(held)}` : ""), {
      headers: ahead ? { Accept: "application/json", "X-Borgo-Prefetch": "1" } : { Accept: "application/json" },
    });
  }

  // the page view the access log counts: the props this page was rendered
  // from may have been fetched on hover and never asked for again
  function noteView(to: URL) {
    fetch(to.pathname + "?__borgo=view", { cache: "no-store", keepalive: true }).catch(() => {});
  }

  function prefetch(to: URL, withProps: boolean) {
    const matched = matchRoute(to.pathname, routes);
    if (!matched) return;
    // an import failing here (offline, dev server mid-restart) must not surface
    // as an unhandled rejection, in dev the error overlay, over a healthy page
    matched.route.load().catch(() => {});
    if (!withProps || !propsPathEnabled()) return;
    const cacheKey = to.pathname + to.search;
    const hit = propsCache.get(cacheKey);
    if (hit && performance.now() - hit.time < propsTtl) return;
    if (hit) {
      propsCache.delete(cacheKey);
      drainProps(hit);
    }
    const promise = fetchProps(to, true);
    promise.catch(() => {});
    propsCache.set(cacheKey, { promise, time: performance.now() });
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

  // What the visitor is waiting for: the navigation they started last, and the
  // forms whose answer has not come. revalidate() is nobody's click - an
  // event of a socket, a timer - and, taking its turn as the newest, it threw
  // away the page a link was opening and the answer of a form. It waits for
  // them, then reads again whatever page they left on screen
  let going: Promise<unknown> | null = null;
  const sent = new Set<Promise<unknown>>();
  let waiting: Promise<void> | null = null;

  function go(...args: Parameters<typeof navigate>): Promise<void> {
    const work = navigate(...args);
    const mine: Promise<unknown> = work
      .catch(() => {})
      .then(() => {
        if (going === mine) going = null;
      });
    going = mine;
    return work;
  }

  function refresh(): Promise<void> {
    const first = going ?? sent.values().next().value;
    if (!first) return navigate(new URL(location.href), false, true);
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
  async function navigate(to: URL, push: boolean | "replace", keepScroll = false, hops = 0, arriving?: string, back = false) {
    const seq = ++navSeq;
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
      matchRoute(to.pathname, routes) ?? (currentRoute && to.pathname === location.pathname ? { route: currentRoute, params: {} } : null);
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

    let module: ClientPageModule;
    let props: Record<string, unknown>;
    let head: Head;
    try {
      const cacheKey = to.pathname + to.search;
      const cached = propsCache.get(cacheKey);
      propsCache.delete(cacheKey);
      const fresh = cached && performance.now() - cached.time < propsTtl;
      if (cached && !fresh) drainProps(cached);
      const propsPromise = fresh ? cached!.promise : fetchProps(to);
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
      if (data.i18n && typeof data.i18n === "object") {
        const adopted = adoptLanguage(data.i18n as I18nPayload);
        if (!adopted) throw new Error("the page's messages are not held here");
        language = adopted;
      }
      // here and not as it is shown: a head that throws is a 500 of the
      // server's, not a page put on screen by halves
      head = headOf(module, props);
    } catch {
      if (seq !== navSeq) return;
      browserGoes(to.href);
      return;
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
    renderedUrl = to.pathname + to.search;
    shown++;
    const key = entryKey;
    show(
      () => {
        root.render(compose(createElement, matched.route, module, props));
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
    const seq = ++navSeq;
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
            [...data].map(([k, v]) => [k, typeof v === "string" ? v : v.name]),
          );

    // the mutation changes what any prefetched loader returns: dropped now, not
    // on success only, and again once it is answered - what was fetched ahead
    // meanwhile was read before the action had finished
    clearProps();
    let res: Response;
    try {
      res = await fetch(to.pathname + to.search, {
        method: "POST",
        body,
        headers: { "X-Borgo-Action": "1", Accept: "application/json" },
      });
    } catch {
      // never reached the server: the native path can retry it
      if (seq === navSeq) nativeResubmit(form, submitter);
      return;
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
    };
    try {
      payload = await res.json();
    } catch {
      return location.reload();
    }
    if (seq !== navSeq) return;
    if (payload.redirect) {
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

    let module: ClientPageModule;
    let head: Head;
    const props = { ...asProps(payload.props), actionData: payload.actionData };
    try {
      // the page the action's answer is for, when a rewrite made it another one
      const rendered = named(payload.route);
      if (rendered === null) return location.reload();
      if (rendered) matched.route = rendered;
      module = await matched.route.load();
      head = headOf(module, props);
    } catch {
      return location.reload();
    }
    if (seq !== navSeq) return;
    const samePage = page.pathname === location.pathname && page.search === location.search;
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
    const arrivedAt = renderedUrl;
    renderedUrl = page.pathname + page.search;
    // a page that had failed is tried again, or left for the one answered with
    shown++;
    show(
      () => {
        root.render(compose(createElement, matched.route, module, props));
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
      const matched = matchRoute(to.pathname, routes);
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
    if (!anchor || !anchor.hasAttribute("href") || anchor.hasAttribute("download")) return null;
    if (anchor.target && anchor.target !== "_self") return null;
    try {
      const to = new URL(anchor.href, location.href);
      return to.origin === location.origin ? to : null;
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
      if (!to || to.pathname + to.search === location.pathname + location.search) return;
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
      const to = linkTarget(anchor);
      if (!to) return;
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
        // a fragment entry the browser pushed on its own: page and loader data unchanged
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
      void go(new URL(location.href), false, false, 0, arriving, back);
    });
  }

  function attachDevChannel() {
    // the stamp survives reloads, so a boot's welcome message is applied once
    let lastStamp = Number(sessionStorage.getItem("borgo:devstamp") ?? 0);

    async function applyUpdate(msg: {
      files?: string[];
      file?: string;
      chunks: Record<string, string>;
      stamp: number;
    }) {
      const { chunks } = msg;
      // `file` is what a server older than this runtime sends
      const files = msg.files ?? (msg.file ? [msg.file] : []);
      if (msg.stamp && msg.stamp <= lastStamp) return;
      // a page loaded after the rebuild already runs the new code
      if (msg.stamp && msg.stamp <= performance.timeOrigin) return;
      lastStamp = msg.stamp;
      try {
        sessionStorage.setItem("borgo:devstamp", String(msg.stamp));
      } catch {}
      // reverting an edit restores the previous chunk hash, which the module cache would serve stale
      const bust = msg.stamp ? `?v=${msg.stamp}` : "";
      for (const route of [...routes, ...(notFound ? [notFound] : [])]) {
        const chunk = chunks[route.file];
        if (chunk) route.load = () => import(chunk + bust);
      }
      if (!currentRoute || !root) return location.reload();
      const plan = devUpdatePlan(files, currentRoute.file, ownEntries);
      if (plan === "reload") return location.reload();
      if (plan === "skip") return;
      const chunk = chunks[currentRoute.file];
      if (!chunk) return location.reload();
      try {
        const route = currentRoute;
        const seq = navSeq;
        const fetchFresh = async () => {
          const [module, res] = await Promise.all([
            import(chunk + bust) as Promise<ClientPageModule>,
            fetchProps(new URL(location.href)),
          ]);
          if (!res.ok) throw new Error(`props fetch failed: ${res.status}`);
          return { module, props: asProps((await res.json()).props) };
        };
        // the render service that just rebuilt is told to the front's channel
        // the moment it binds, and may be a moment from answering through
        // the front: a refused fetch here is retried for a few seconds, not
        // taken for a reason to reload (the websocket that reconnected through
        // the render service used to hide that moment)
        let fresh: Awaited<ReturnType<typeof fetchFresh>> | undefined;
        for (let attempt = 0; ; attempt++) {
          try {
            fresh = await fetchFresh();
            break;
          } catch (error) {
            if (attempt >= 12 || lastStamp !== msg.stamp) throw error;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
        const { module, props } = fresh;
        // a navigation started while this was in flight already owns root
        if (seq !== navSeq) return;
        // refresh first: families must swap (and hook-signature changes remount)
        // before the new module renders against existing fibers
        (globalThis as { $RefreshRuntime$?: { performReactRefresh: () => void } }).$RefreshRuntime$?.performReactRefresh();
        currentModule = module;
        // the edit may be the repair of a page that threw
        shown++;
        root.render(compose(createElement, route, module, props));
        applyHead(headOf(module, props));
      } catch {
        // a rapid next edit restarts the server mid-apply and kills these
        // fetches: its welcome message gets a chance to take over first
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        if (lastStamp !== msg.stamp) return;
        location.reload();
      }
    }

    // the go front's event stream: the browser only receives. The stream
    // names a retry, but a stopped dev server is not probed three times a
    // second until the tab closes: the redial backs off, and opens fresh
    let attempts = 0;
    const connect = () => {
    const channel = new EventSource("/__borgo/dev");
    // edits made before the channel is open are lost: tests wait on this flag
    channel.onopen = () => {
      attempts = 0;
      (window as unknown as Record<string, unknown>).__borgoDevConnected = true;
    };
    channel.onerror = () => {
      channel.close();
      setTimeout(connect, Math.min(3_000, 300 * ++attempts));
    };
    channel.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "reload") {
        // a reconnect after our own reload re-delivers the boot's welcome message: applying it would loop
        if (msg.stamp && (msg.stamp <= performance.timeOrigin || msg.stamp <= lastStamp)) return;
        if (msg.stamp) {
          lastStamp = msg.stamp;
          try {
            sessionStorage.setItem("borgo:devstamp", String(msg.stamp));
          } catch {}
        }
        location.reload();
      }
      else if (msg.type === "css") {
        for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
          link.href = link.href.split("?")[0] + "?t=" + Date.now();
        }
      } else if (msg.type === "js") applyUpdate(msg);
    };
    };
    connect();
  }
}

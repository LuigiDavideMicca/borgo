/// <reference path="./images-modules.d.ts" />
// the application-facing api: only what an app writes by hand, and only what
// is browser-safe (pages import this into the client bundle). Anything whose
// caller is generated code belongs on "borgo-framework/internal", not here.
export type {
  ActionContext,
  Actions,
  Guard,
  GuardContext,
  GuardData,
  Head,
  HeadContext,
  HydrateMode,
  JsonLd,
  LayoutModule,
  LayoutProps,
  LoaderContext,
  Locals,
  Session,
  PageModule,
  PrerenderContext,
  Route,
  RouteParams,
  SlotModule,
} from "./router";
export { ApiError, pageItems, pages } from "./api";
import { NOT_FOUND_HEADER } from "./router";
import { makeApiClient, type ApiClient, type ApiOptions } from "./api";
import { maskCsrfToken } from "./csrf-mask";
// what a //borgo:export call throws when the Go function returned an error
export { GoError } from "./go-call";
// middleware.ts: what the page middleware returns, beside redirect below
export { next, rewrite } from "./page-middleware";
export type { MiddlewareResult, PageMiddleware, PageMiddlewareContext } from "./page-middleware";
export type { ApiClient, ApiErrorOf, ApiErrors, ApiErrorStatus, ApiOptions, ApiRequest, ApiResponse, ApiRouteKey, Page } from "./api";
export { defineEnv } from "./env";
export { defineI18n } from "./i18n";
export type { I18n, I18nConfig, Pathnames } from "./i18n";
export { defineHosts, defineRedirects } from "./redirects";
export type { HostRedirect, Hosts, Redirect, RedirectStatus, TrailingSlash } from "./redirects";
export { Image } from "./images";
export type { ImageCandidate, ImageProps, ImageSource, StaticImage } from "./images";
export { defineImages } from "./images-config";
export type { ImageSettings, ImagesConfig } from "./images-config";
export { defineSitemap } from "./sitemap";
export type { ChangeFrequency, Sitemap, SitemapConfig, SitemapContext, SitemapEntry } from "./sitemap";
export { defineRobots } from "./robots";
export type { Robots, RobotsConfig, RobotsRule } from "./robots";
export { defineFeeds } from "./feeds";
export type { FeedAuthor, FeedContext, FeedDeclaration, FeedItem, Feeds, FeedsConfig } from "./feeds";
export { content, defineContent } from "./content";
export type {
  CollectionConfig,
  CollectionsOf,
  Content,
  ContentConfig,
  ContentDataEntry,
  ContentDataOf,
  ContentEntry,
  ContentExternalLinks,
  ContentFence,
  ContentQuery,
  ContentSplit,
  ContentSplitHeading,
  ContentUrlContext,
  StandardSchemaV1,
  TocEntry,
} from "./content";
export { defineLlms } from "./llms";
export type { Llms, LlmsConfig, LlmsContext, LlmsLink, LlmsSection } from "./llms";
export { defineFont } from "./fonts";
export type { FallbackFont, Font, FontCardSource, FontDeclaration, FontDisplay, FontSource, FontStyle } from "./fonts";
export { defineCsp } from "./csp";
export type { Csp, CspDirective } from "./csp";
export { defineCard } from "./card";
export { defineClient } from "./client-config";
export type { ClientConfig, ClientPlugin } from "./client-config";
export { defineTheme } from "./theme";
export { definePwa, openLink } from "./pwa-app";
export type { InstallWay, PwaConfig } from "./pwa-app";
import { INSTALL_EVENT, installApp, installWay, pwaState, type InstallWay } from "./pwa-app";
export { DEFAULT_FORM_MESSAGES, defineForm, field } from "./forms";
export type { Field, FileOptions, Form, FormFailure, FormMessages, FormResult, FormSchema, FormValues, ListOptions, NumberOptions, TextOptions, ChoiceOptions } from "./forms";
export type { ActionPendingState as ActionPending } from "./internal";
export { defineSites } from "./sites";
export type { Site, SiteAnalytics, SiteDeclaration, SiteEntry, Sites, SitesConfig } from "./sites";
export type { Theme, ThemeConfig, ThemeSettings } from "./theme";
import { THEMES, THEME_PATH, announceTheme, documentLook, fixedScheme, lookOfChoice, paintLook, readChoice, renderedLook, resolvedScheme, settingsOf, subscribeToLook, themeCookie, type Theme, type ThemeAxes, type ThemeChoice } from "./theme";
export type { Card, CardContext, CardDeclaration, CardSize } from "./card";
export type { Messages, RichValues, Translate, TranslationValues } from "./messages";
import { createTranslator, type Translate } from "./messages";
import type { Site } from "./sites";
export type { Env, EnvSchema, EnvSpec, EnvType } from "./env";

// filled in by the generated .borgo/api-types.d.ts through declaration merging
export interface ApiRoutes {}

// every page's address pattern, "/blog/[slug]" -> true: filled in by the
// generated .borgo/page-routes.d.ts through declaration merging, for href()
export interface PageRoutes {}

// the themes and the axes theme.ts adds, filled in by the same file, for
// useTheme() and setTheme()
export interface AppTheme {}
export { href } from "./href";
export type { HrefArgs, HrefOptions, HrefParams, PageRoute } from "./href";

// content.ts's collections, name -> the data of an entry: filled in by the app
// through declaration merging, beside defineContent -
//   declare module "borgo-framework" { interface ContentCollections extends CollectionsOf<typeof content> {} }
export interface ContentCollections {}

export const redirect = (to: string, status = 303) =>
  new Response(null, { status, headers: { Location: to } });

// What a loader returns when the address matched a route and names nothing
// after all: /docs/[slug] asked for a slug there is no page for. The visitor
// gets pages/_404.tsx with a 404, as for an address no route matches; a
// client navigation is handed to the browser, which loads that page.
// Returned from a layout's loader or from middleware.ts it says the same.
export const notFound = () => new Response(null, { status: 404, headers: { [NOT_FOUND_HEADER]: "1" } });

// the go process relays {topic, event, data} between subscribers of a topic;
// go pushes into the same topics via borgo.Push. "__count" is built in.
export type Channel<T extends string = string> = {
  publish(...args: PublishArgs<T>): void;
  close(): void;
};

// how many publishes wait for a socket that is not open; past it the oldest go
const MAX_QUEUED = 100;

// onRefused fires once, for the one verdict that will not change; the channel is over.
// onOpen fires every time the socket joins the topic: the first time, and again
// after each redial, with reconnected true - whatever was published in between
// was not received, and this is where a page asks for what it missed
//
// shared puts the subscription on one socket with the page's other shared ones,
// instead of a socket of its own. Asked for and not the default, because it
// shows: the page counts once in a topic's "__count" however many components
// hold it, and the socket is dialled after the code that is running
export type SubscribeOptions = {
  onRefused?: (reason: string) => void;
  onOpen?: (info: { reconnected: boolean }) => void;
  shared?: boolean;
};

// wsCloseOriginRefused in websocket.go, pinned by subscribe.test.ts. The one
// close that may be treated as final: the only refusal whose code and reason
// reach the client intact - a 400 arrives as 1002/1006, same as a server down
const CLOSE_ORIGIN_REFUSED = 4403;

// "topic/event" -> payload. borgogen fills this in from borgo.Push calls;
// browser-published events are declared the same way in any app .d.ts. A
// computed topic named by a //borgo:topic directive lands here as a template
// literal key, `channel:${string}/message`, which EventsFor matches too
export interface WsEvents {}

// a key's topic may be a pattern: infer both halves of the key, then ask
// whether the topic subscribed is one the key's topic admits
type EventsFor<T extends string> = {
  [K in keyof WsEvents & string as K extends `${infer Topic}/${infer E}` ? (T extends Topic ? E : never) : never]: WsEvents[K];
};

type EventPairs<M> = {
  [E in Extract<keyof M, string>]: [event: E, data: M[E]];
}[Extract<keyof M, string>];

export type TopicEvents<T extends string> = [keyof EventsFor<T>] extends [never]
  ? [event: string, data: unknown]
  : EventPairs<EventsFor<T>> | [event: "__count", data: number];

export type TopicEventName<T extends string> = [keyof EventsFor<T>] extends [never]
  ? string
  : Extract<keyof EventsFor<T>, string> | "__count";

// the declared events minus the server-only "__count"
export type PublishArgs<T extends string> = string extends T
  ? [event: string, data?: unknown]
  : [keyof EventsFor<T>] extends [never]
    ? [event: string, data?: unknown]
    : EventPairs<EventsFor<T>>;

// wsMaxTopicLength in websocket.go, copied not imported (the relay is go's);
// subscribe.test.ts pins the pair
const MAX_TOPIC_LENGTH = 128;

// second overload: tsc rejects a single-parameter callback against a rest
// signature made of a tuple union
export function subscribe<T extends string>(
  topic: T,
  onEvent: (...args: TopicEvents<T>) => void,
  options?: SubscribeOptions,
): Channel<T>;
export function subscribe<T extends string>(
  topic: T,
  onEvent: (event: TopicEventName<T>) => void,
  options?: SubscribeOptions,
): Channel<T>;
export function subscribe(
  topic: string,
  onEvent: (...args: any[]) => void,
  options: SubscribeOptions = {},
): Channel {
  // refused before the first dial: the relay's refusal reaches the browser as a
  // bare "connection closed" (a 400 is indistinguishable from a server down),
  // and onclose would redial it forever. Not imported from util.ts, which is
  // server-only. The redial itself stays: it cannot tell a permanent refusal
  // from a restart, and stopping on the wrong guess is worse than retrying.
  const unusable = topic.includes(",")
    ? `contains "," which separates topics on the wire (/ws?topics=a,b), so it would subscribe to the parts and receive none of them - rename the topic`
    : !topic.trim()
      ? "is empty, so there is nothing to subscribe to - name the topic"
      : topic !== topic.trim()
        ? `is padded with whitespace the relay strips, so it would subscribe as ${JSON.stringify(topic.trim())} and receive nothing under this name - trim it`
        : topic.length > MAX_TOPIC_LENGTH
          ? `is ${topic.length} characters, over the ${MAX_TOPIC_LENGTH} the relay accepts, so the handshake would be refused and redialled forever - shorten the name`
          : "";
  if (unusable) throw new Error(`subscribe: topic ${JSON.stringify(topic)} ${unusable}`);
  if (options.shared) return shared ? shared.joinShared(topic, onEvent, options) : joinWhenLoaded(topic, onEvent, options);

  let ws: WebSocket | null = null;
  let closed = false;
  let attempts = 0;
  let opened = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const queue: string[] = [];

  const connect = () => {
    // a close() racing the reconnect timer must win, or onEvent outlives the channel
    if (closed) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${scheme}://${location.host}/ws?topics=${encodeURIComponent(topic)}`);
    ws.onopen = () => {
      attempts = 0;
      for (const pending of queue.splice(0)) ws!.send(pending);
      const reconnected = opened;
      opened = true;
      options.onOpen?.({ reconnected });
    };
    ws.onmessage = (event) => {
      // only the frame is guarded: an exception in the page's own handler is
      // the page's bug, and swallowing it here hid it from the console
      let msg: { topic?: unknown; event?: unknown; data?: unknown };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg && msg.topic === topic) onEvent(msg.event, msg.data);
    };
    ws.onclose = (event) => {
      if (closed) return;
      // reported once; a page with no handler still sees it
      if (event.code === CLOSE_ORIGIN_REFUSED) {
        closed = true;
        const reason = event.reason || "the relay refused this page's origin";
        if (options.onRefused) options.onRefused(reason);
        else console.error(`subscribe(${JSON.stringify(topic)}): ${reason}`);
        return;
      }
      // between half the step and the whole of it: a server that restarts
      // drops every socket at one instant, and clients that all wait exactly
      // one second come back as one wave, and again at two, and at four
      const step = Math.min(30_000, 1_000 * 2 ** attempts++);
      retry = setTimeout(connect, Math.round(step * (0.5 + Math.random() / 2)));
    };
  };
  connect();

  return {
    publish(event, data) {
      // a closed channel never flushes its queue
      if (closed) return;
      const msg = JSON.stringify({ topic, event, data });
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg);
      else {
        // what waits for the socket is the last of what was said: a tab left
        // offline for an hour does not hold an hour of events to replay
        queue.push(msg);
        if (queue.length > MAX_QUEUED) queue.splice(0, queue.length - MAX_QUEUED);
      }
    },
    close() {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    },
  };
}

// loaded by the first subscription that asks to share: a page that never does
// is not sent the code
let shared: typeof import("./shared-socket") | undefined;
let loading: Promise<unknown> | undefined;

function joinWhenLoaded(topic: string, onEvent: (event: any, data: any) => void, options: SubscribeOptions): Channel {
  // on the server this throws here, at the call, as a socket of its own would
  void location.host;
  let channel: Channel | undefined;
  let closed = false;
  const early: [event: string, data?: unknown][] = [];
  loading ??= import("./shared-socket").then(
    (loaded) => void (shared = loaded),
    // gone with a deploy, or the network was: the next call asks again
    () => void (loading = undefined),
  );
  loading.then(() => {
    if (closed) return;
    // without it the subscription is still owed: on a socket of its own
    channel = shared ? shared.joinShared(topic, onEvent, options) : subscribe(topic, onEvent, { ...options, shared: false });
    for (const [event, data] of early) channel.publish(event, data);
  });
  return {
    publish(event: string, data?: unknown) {
      if (closed) return;
      if (channel) channel.publish(event, data);
      else if (early.push([event, data]) > MAX_QUEUED) early.shift();
    },
    close() {
      closed = true;
      channel?.close();
    },
  };
}

import {
  CSRF_COOKIE,
  IDLE_ACTION,
  actionPendingSnapshot,
  clientNavigator,
  csrfRuntime,
  islandRegistry,
  setClientErrorHandler,
  setServerErrorHandler,
  subscribeActionPending,
  unsafeMethod,
  type ActionPendingState,
} from "./internal";

// Goes to a page from code, as a clicked link would: the loader's props are
// fetched, the route's chunk loaded, the history entry pushed - or replaced -
// and nothing is reloaded. For what no link expresses: a keyboard shortcut, a
// notification that was clicked, the end of something that was not a form.
//
// Where there is no client navigation to take - a page with hydrate = false,
// a static export, another origin - the browser goes there itself, so the call
// always arrives. Only http(s) destinations: a "javascript:" url is refused,
// here as everywhere a url is handed to the browser.
export function navigate(to: string | URL, options: { replace?: boolean } = {}): Promise<void> {
  if (typeof location === "undefined") {
    throw new Error("navigate() runs in the browser: on the server a loader or an action returns redirect(to)");
  }
  const dest = new URL(String(to), location.href);
  if (dest.protocol !== "http:" && dest.protocol !== "https:") {
    throw new Error(`navigate(): ${JSON.stringify(String(to))} is not an http(s) address`);
  }
  const navigator = clientNavigator();
  if (!navigator || dest.origin !== location.origin) {
    if (options.replace) location.replace(dest.href);
    else location.assign(dest.href);
    return Promise.resolve();
  }
  return navigator.navigate(dest, options.replace === true);
}

// Runs the current page's loader again and renders what it returns, in place:
// the scroll stays, the state of what stays mounted stays. For data that a
// page learns is stale, from somewhere other than its own form - a websocket
// event, a timer. Where there is no client navigation, the page reloads.
export function revalidate(): Promise<void> {
  if (typeof location === "undefined") {
    throw new Error("revalidate() runs in the browser: on the server the loader is already running");
  }
  const navigator = clientNavigator();
  if (!navigator) {
    location.reload();
    return Promise.resolve();
  }
  return navigator.revalidate();
}

// double-submit in two halves: a form action echoes the cookie in a hidden
// field, a proxied /api/* route in a header - the one thing a cross-site
// simple form post (no preflight) cannot set
export const CSRF_FIELD = "__borgo_csrf";
export const CSRF_HEADER = "X-CSRF-Token";

/**
 * Reads borgo's CSRF token out of a cookie header (or `document.cookie`), for
 * a hand-rolled `fetch` that posts a form body: send it as `CSRF_FIELD`.
 *
 * Conflicting duplicates read as `""`, like the Go side with two session
 * cookies: the browser cannot verify a token to break the tie, and guessing
 * may echo one an attacker planted. Identical duplicates read normally.
 */
export function csrfCookieValue(header: string | null): string {
  let value: string | null = null;
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== CSRF_COOKIE) continue;
    const found = part.slice(eq + 1).trim();
    if (value !== null && value !== found) return "";
    value = found;
  }
  return value ?? "";
}

// The token of this browser, issued here when no page has issued one yet:
// the server sets the cookie with the first document that has a use for it,
// and a page that had none - a form reached by a client navigation, a call
// to /api from a page without forms - asks here. A cookie a script can set
// is one a script could always read: the double submit compares what the
// request carries with what the browser holds, and a page of another
// origin can do neither. Duplicates that disagree stay unreadable: which
// of them to replace cannot be told from here.
function browserCsrfToken(): string {
  const held = csrfCookieValue(document.cookie);
  if (held || hasCsrfCookie(document.cookie)) return held;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  document.cookie = `${CSRF_COOKIE}=${token}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  // read back: a browser that refuses cookies holds none, and the token is
  // only worth echoing when it does
  return csrfCookieValue(document.cookie);
}

const hasCsrfCookie = (header: string) =>
  header.split(";").some((part) => part.indexOf("=") !== -1 && part.slice(0, part.indexOf("=")).trim() === CSRF_COOKIE);

/**
 * `fetch` with borgo's CSRF header attached on unsafe methods: a plain
 * `fetch("/api/x", { method: "POST" })` from a hydrated page answers 403.
 * Loaders and actions need none of this, their `api` client never crosses the
 * proxy. Browser-only: it reads `document.cookie`.
 */
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // through Request, not a merge of init: for `apiFetch(new Request(...))` the
  // method and headers live on the input, not in init
  const request = new Request(input as RequestInfo, init);
  // same-origin only: the token authenticates this app's proxy, and app
  // code passing an absolute external url - a webhook, a third-party api -
  // was shipping the csrf token to that origin (measured). Request resolved
  // the url already, so the comparison is exact
  const sameOrigin =
    typeof location === "undefined" || new URL(request.url).origin === location.origin;
  if (sameOrigin && unsafeMethod(request.method) && !request.headers.has(CSRF_HEADER)) {
    const token = typeof document === "undefined" ? "" : browserCsrfToken();
    if (token) request.headers.set(CSRF_HEADER, token);
  }
  return fetch(request);
}

let browserClient: ApiClient | null = null;

/**
 * The typed client, in the browser: the same `api("METHOD /path", options)`
 * a loader is handed, checked against the same generated route map, for the
 * calls a hydrated page makes itself - a click, a keystroke, a drop. It goes
 * through the proxy as the page's own request, with the csrf header attached
 * on unsafe methods, and throws ApiError on anything that is not 2xx.
 *
 * Browser-only. In a loader or an action use the `api` the context carries:
 * that one reaches Go without crossing the proxy, and carries the request's
 * session.
 */
export const api: ApiClient = ((route: string, options?: ApiOptions<string>) => {
  if (typeof location === "undefined") {
    throw new Error(
      'api() from "borgo-framework" runs in the browser: a loader or an action uses the api its context carries, ({ api }) => api("GET /api/...")',
    );
  }
  // no retries: a refused connection here is the visitor's network, not an
  // api restarting beside the render service
  browserClient ??= makeApiClient(location.origin, {}, undefined, 0, (url, init) => apiFetch(url, init));
  return (browserClient as (route: string, options?: ApiOptions<string>) => Promise<unknown>)(route, options);
}) as ApiClient;

// server-rendered with the cookie's token, so no-js posts pass too
export function CsrfField() {
  const runtime = csrfRuntime();
  if (!runtime) {
    throw new Error("csrf runtime not registered - is the app on a current borgo build?");
  }
  const { react, context, read } = runtime;
  const given = react.useContext(context);
  // on the server: this document has a use for the cookie
  react.useContext(read)?.();
  const onServer = typeof document === "undefined";
  // in the browser, on a page the server issued no token with - it had no
  // field, and this one was reached by a client navigation - one is issued now.
  // On the server the token is written masked, a different string in every
  // response, so a compressed page that also reflects its address cannot be
  // read a character at a time by its size (BREACH; csrf-mask.ts). The
  // browser takes the page over with the cookie's own token in the same
  // field, which is not a difference worth a hydration warning: the check
  // accepts both forms
  const token = given ? (onServer ? maskCsrfToken(given) : given) : onServer ? "" : browserCsrfToken();
  return react.createElement("input", { type: "hidden", name: CSRF_FIELD, value: token, suppressHydrationWarning: true });
}

// False while the page is rendered on the server and while the browser
// hydrates it, true from then on - and at once in a component first mounted
// after that, by a client navigation. For what the two sides cannot agree
// on: a time in the visitor's own zone, a "3 minutes ago". Render what both
// sides can, UTC, until it is true.
//
//   const hydrated = useHydrated();
//   const shown = new Intl.DateTimeFormat("en", { timeStyle: "short", timeZone: hydrated ? undefined : "UTC" }).format(at);
export function useHydrated(): boolean {
  const react = csrfRuntime()?.react;
  if (!react?.useSyncExternalStore) {
    throw new Error("useHydrated() needs the react the app registers - run borgo build or borgo dev again");
  }
  return react.useSyncExternalStore(subscribeToNothing, hydratedHere, renderedOnServer);
}
const subscribeToNothing = () => () => {};
const hydratedHere = () => true;
const renderedOnServer = () => false;

// Whether a form's action is on its way: true from the moment an enhanced
// form is sent until its answer has been shown, with the action's name and
// what the form sent. Given a name, it is pending only for that action - the
// delete button of a list reads useActionPending("delete") and the add form
// useActionPending("default"). Always idle on the server and without
// JavaScript, where the browser shows its own progress; the form itself also
// carries aria-busy="true" and data-borgo-pending while it is sent, for a
// stylesheet.
//
//   const { pending } = useActionPending("create");
//   <button disabled={pending}>{pending ? "Saving..." : "Save"}</button>
export function useActionPending(action?: string): ActionPendingState {
  const react = csrfRuntime()?.react;
  if (!react?.useSyncExternalStore) {
    throw new Error("useActionPending() needs the react the app registers - run borgo build or borgo dev again");
  }
  const state = react.useSyncExternalStore(subscribeActionPending, actionPendingSnapshot, idleOnServer);
  return action === undefined || state.action === action ? state : IDLE_ACTION;
}
const idleOnServer = () => IDLE_ACTION;

// The messages of the page's language, on the server and in the browser,
// in a page and in an island: t(key, values), t.rich, t.raw, t.has. A
// namespace scopes the keys: useT("nav")("about") reads nav.about. A key
// the messages do not have is shown as itself, and borgo dev names it.
//
//   const t = useT("tasks");
//   <p>{t("count", { count })}</p>
export function useT(namespace?: string): Translate {
  const runtime = csrfRuntime();
  if (!runtime) throw new Error("useT() needs the react the app registers - run borgo build or borgo dev again");
  const payload = runtime.react.useContext(runtime.i18n);
  if (!payload) throw new Error('useT() is for an app with i18n.ts: export const i18n = defineI18n({ languages: [...] })');
  return createTranslator(payload.lang, payload.messages ?? {}, {
    namespace,
    createElement: runtime.react.createElement,
    missing: typeof window !== "undefined" && (window as { __BORGO_DEV__?: number }).__BORGO_DEV__ ? devMissing : undefined,
  });
}
const saidMissing = new Set<string>();
const devMissing = (key: string, why: string) => {
  if (saidMissing.has(key)) return;
  saidMissing.add(key);
  console.warn(`borgo i18n: ${key}: ${why}`);
};

// The language the page is in, and its address in every language with
// "x-default" - empty for a page outside pages/[lang]/. For a language
// switcher: each link goes to the same page in another language, not to its home.
//
//   const { lang, alternates } = useLanguage();
//   <a href={alternates.it} hrefLang="it">Italiano</a>
export function useLanguage(): { lang: string; alternates: Record<string, string> } {
  const runtime = csrfRuntime();
  if (!runtime) throw new Error("useLanguage() needs the react the app registers - run borgo build or borgo dev again");
  const payload = runtime.react.useContext(runtime.i18n);
  if (!payload) throw new Error('useLanguage() is for an app with i18n.ts: export const i18n = defineI18n({ languages: [...] })');
  return { lang: payload.lang, alternates: payload.alternates ?? {} };
}

// The site of sites.ts the page is served for - its id, its origin and its
// data - on the server and in the browser, in a page and in an island. The go
// front decided it from the request's Host; a tab stays on one site.
//
//   const { id, data } = useSite<{ name: string; color: string }>();
//   <header style={{ background: data.color }}>{data.name}</header>
export function useSite<D = unknown>(): Site<D> {
  const runtime = csrfRuntime();
  if (!runtime) throw new Error("useSite() needs the react the app registers - run borgo build or borgo dev again");
  const site = runtime.react.useContext(runtime.site);
  if (!site) throw new Error("useSite() is for an app with sites.ts: export const sites = defineSites({ sites: { ... } })");
  return site as Site<D>;
}

// The theme the page is painted in, in an app with theme.ts, and the way to
// change it: on the server, the visitor's cookie as the render read it; in
// the browser, what <html> says, which is the same word. setTheme repaints
// at once, with no request: it writes the cookie the next page is rendered
// with and the attributes of <html>, and every useTheme on the page hears it.
// resolved is what that theme is drawn in, light or dark: undefined on the
// server and while hydrating when only the browser can say, for the system's
// and for a theme of the app's own. axes holds the value of each axis.
//
//   const { theme, setTheme } = useTheme();
//   <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
export function useTheme(): { theme: Theme; resolved: "light" | "dark" | undefined; axes: ThemeAxes; setTheme: (choice: ThemeChoice) => void } {
  const runtime = csrfRuntime();
  if (!runtime?.react.useSyncExternalStore) throw new Error("useTheme() needs the react the app registers - run borgo build or borgo dev again");
  const served = runtime.react.useContext(runtime.theme);
  // one string for react to compare: every part of the look and its resolved word
  const said = runtime.react.useSyncExternalStore(
    subscribeToLook,
    () => snapshot(documentLook(), true),
    // in the browser the server's snapshot is the document's, which the
    // server wrote: hydration reads the same word on both sides
    // - or, on a page the visitor's choice repainted, the look the markup was
    // rendered with, from which react then moves to the choice
    () => snapshot(typeof document === "undefined" ? served : (renderedLook() ?? documentLook()), false),
  );
  if (!said) throw new Error('useTheme() is for an app with theme.ts: export const theme = defineTheme({ default: "system" })');
  const { theme, resolved, axes } = JSON.parse(said);
  return { theme, resolved, axes, setTheme };
}

const snapshot = (look: ReturnType<typeof documentLook>, now: boolean): string =>
  look ? JSON.stringify({ ...look, resolved: now ? resolvedScheme() : fixedScheme(look.theme) }) : "";

// Paints the page in a theme and keeps the choice for the pages after it -
// and, in an app whose theme.ts says sync, repaints the visitor's other tabs.
// null takes the choice back: no cookie, and theme.ts's default. An axis of
// theme.ts is chosen by its name, { density: "compact" }, or taken back with
// null. Browser-only; on the server there is no page to paint
export function setTheme(choice: ThemeChoice): void {
  const parts = typeof document === "undefined" ? null : readChoice(choice);
  if (!parts) return;
  for (const { axis, value } of parts) document.cookie = themeCookie(value, location.protocol === "https:", axis);
  paintLook(lookOfChoice(parts));
  announceTheme(choice);
}

const THEME_LABELS: Record<string, string> = { light: "Light", dark: "Dark", system: "System" };

export type ThemeToggleProps = {
  // the words on the buttons; English when absent, and for a theme of the
  // app's own its name
  labels?: Partial<Record<Theme, string>>;
  // where the form sends a visitor without javascript back to; the page
  // they posted from (its Referer) when absent, and / when that is unknown
  back?: string;
  className?: string;
  // the accessible name of the group
  label?: string;
};

// The choices as a form, the three and the themes theme.ts adds: a page that ships no javascript posts it to
// /_theme, which sets the cookie and sends the visitor back, painted. Drawn
// in an island (or a page that hydrates), the same buttons repaint at once
// and post nothing. The button of the theme in use says aria-pressed.
//
//   // islands/ThemeToggle.tsx
//   import { ThemeToggle } from "borgo-framework";
//   export default function Toggle() { return <ThemeToggle />; }
export function ThemeToggle({ labels = {}, back, className, label = "Theme" }: ThemeToggleProps): import("react").ReactElement {
  const runtime = csrfRuntime();
  if (!runtime) throw new Error("<ThemeToggle /> needs the react the app registers - run borgo build or borgo dev again");
  const h = runtime.react.createElement;
  const { theme } = useTheme();
  const button = (choice: Theme) =>
    h(
      "button",
      {
        key: choice,
        type: "submit",
        name: "theme",
        value: choice,
        "aria-pressed": theme === choice,
        onClick: (event: { preventDefault(): void }) => {
          event.preventDefault();
          setTheme(choice);
        },
      },
      labels[choice] ?? THEME_LABELS[choice] ?? choice,
    );
  return h(
    "form",
    { method: "post", action: THEME_PATH, className, role: "group", "aria-label": label, "data-borgo-theme": "" },
    ...(back ? [h("input", { key: "back", type: "hidden", name: "back", value: back })] : []),
    ...[...THEMES, ...(Object.keys(settingsOf().themes ?? {}) as Theme[])].map(button),
  );
}

export type IslandProps = {
  name: string;
  props?: Record<string, unknown>;
  client?: "load" | "visible";
};

export function Island({ name, props = {}, client = "load" }: IslandProps) {
  const registry = islandRegistry();
  if (!registry) {
    throw new Error("no islands registered - <Island> needs a component in islands/");
  }
  const component = registry.components[name];
  if (!component) {
    throw new Error(`unknown island "${name}" - expected islands/${name}.tsx`);
  }
  // on the server: this document has an island, wherever in the tree it sits
  const runtime = csrfRuntime();
  if (runtime) runtime.react.useContext(runtime.island)?.();
  const h = registry.createElement;
  return h(
    "div",
    {
      "data-borgo-island": name,
      "data-borgo-props": JSON.stringify(props),
      "data-borgo-client": client,
    },
    h(component, props),
  );
}

// production only: a dev session held by a caching sw is how ghosts get
// debugged. __BORGO_DEV__ must reach every page that can run this, hydrate =
// false pages with islands included: DEV_INLINE_CLIENT carries it for those
export function registerServiceWorker(path = "/sw.js") {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (typeof window !== "undefined" && (window as { __BORGO_DEV__?: number }).__BORGO_DEV__) return;
  const register = () => void navigator.serviceWorker.register(path).catch(() => {});
  if (document.readyState === "complete") register();
  else addEventListener("load", register);
}

// In an app with pwa.ts: a link, a shortcut or a share that comes to the
// window already open goes to its page through navigate(), so that nothing the
// page holds is lost to a reload. Without it the browser loads the page whole.
// Called once, in the root layout. `to` may send a launch elsewhere: the
// address to go to instead, null to stay, undefined for the launch's own.
//
//   useLaunch();
export function useLaunch(to?: (url: URL) => string | URL | null | undefined): void {
  const react = csrfRuntime()?.react;
  if (!react?.useSyncExternalStore) throw new Error("useLaunch() needs the react the app registers - run borgo build or borgo dev again");
  react.useSyncExternalStore(
    () => {
      const state = pwaState();
      if (!state) return () => {};
      const go = (url: URL) => {
        const dest = to?.(url);
        if (dest !== null) void navigate(dest ?? url);
      };
      state.go = go;
      return () => {
        if (state.go === go) state.go = null;
      };
    },
    () => 0,
    () => 0,
  );
}

const subscribeToInstall = (listener: () => void) => {
  window.addEventListener(INSTALL_EVENT, listener);
  return () => window.removeEventListener(INSTALL_EVENT, listener);
};

// How this browser installs the app, and the install itself where it offered
// one: install() asks, and says whether it was accepted; call it from a click.
// "none" on the server and until the page hydrates.
//
//   const { way, install } = useInstall();
//   {way === "prompt" && <button onClick={install}>Install</button>}
export function useInstall(): { way: InstallWay; install: () => Promise<boolean> } {
  const react = csrfRuntime()?.react;
  if (!react?.useSyncExternalStore) throw new Error("useInstall() needs the react the app registers - run borgo build or borgo dev again");
  return { way: react.useSyncExternalStore(subscribeToInstall, installWay, () => "none" as const), install: installApp };
}

// Told of what fails in the browser: a page that threw while rendering -
// caught by the boundary every page is rendered in - an error react
// recovered from, and one that nothing caught. The place to send it to
// whatever collects errors; called once, from a layout or an entry module.
//
//   onClientError((error) => report(error));
//
// On the server it is never called: onServerError is the one for there.
export function onClientError(handler: (error: unknown, info: unknown) => void) {
  setClientErrorHandler(handler);
}

// Told of what fails while a page is rendered on the server: a page or a
// loader that threw, a stream that failed after its first byte. The log
// line and the 500 are as before; this is the way to whatever collects
// errors. Called once at the top of a module the server loads - the root
// layout is the usual place - and it does nothing in the browser's bundle
// beyond keeping a function nobody calls.
//
//   onServerError((error, { request }) => report(error, request?.url));
export function onServerError(handler: (error: unknown, context: { request?: Request }) => void) {
  setServerErrorHandler(handler);
}

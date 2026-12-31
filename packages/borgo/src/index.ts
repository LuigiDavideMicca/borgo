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
import { makeApiClient, type ApiClient, type ApiOptions, type ApiReader } from "./api";
import { maskCsrfToken } from "./csrf-mask";
// what a //borgo:export call throws when the Go function returned an error
export { GoError } from "./go-call";
// middleware.ts: what the page middleware returns, beside redirect below
export { next, rewrite } from "./page-middleware";
export type { MiddlewareResult, PageMiddleware, PageMiddlewareContext } from "./page-middleware";
export type { ApiClient, ApiErrorOf, ApiErrors, ApiErrorStatus, ApiOptions, ApiReader, ApiRequest, ApiResponse, ApiRouteKey, Page } from "./api";
export { defineEnv } from "./env";
export { defineI18n } from "./i18n";
export type { I18n, I18nConfig, Pathnames } from "./i18n";
export { defineHosts, defineRedirects } from "./redirects";
export type { HostRedirect, Hosts, Redirect, RedirectStatus, TrailingSlash } from "./redirects";
export { Image } from "./images";
export type { ImageArt, ImageCandidate, ImageFocus, ImageProps, ImageSource, StaticImage } from "./images";
export { defineImages } from "./images-config";
export type { ImageCrop, ImageSettings, ImagesConfig, RemoteImagePattern, RemoteImages } from "./images-config";
export { defineSitemap } from "./sitemap";
export type { ChangeFrequency, Sitemap, SitemapConfig, SitemapContext, SitemapEntry, SitemapImage, SitemapNews, SitemapVideo, SitemapVideoPlatform, SitemapVideoRestriction } from "./sitemap";
export { defineRobots } from "./robots";
export type { Robots, RobotsConfig, RobotsRule } from "./robots";
export { defineFeeds } from "./feeds";
export type { FeedAuthor, FeedContext, FeedDeclaration, FeedFormat, FeedItem, Feeds, FeedsConfig } from "./feeds";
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
export type { FallbackFont, Font, FontCardSource, FontDeclaration, FontDisplay, FontSource, FontStyle, FontSubset } from "./fonts";
export { defineCsp } from "./csp";
export type { Csp, CspDirective } from "./csp";
export { defineCard } from "./card";
// (2.0, provisional) packages.ts: the packages an app lists, and what each may add
export { definePackage, definePackages } from "./packages";
export type {
  PackageChoice,
  PackageChoices,
  PackageAdminEntry,
  PackageCommand,
  PackageCollection,
  PackageDevPanel,
  PackageFeedItem,
  PackageHeadContext,
  PackageHeadTag,
  PackageListContext,
  PackageLlmsEntry,
  PackagePages,
  PackageBundlerPlugin,
  PackageRecord,
  PackageSitemapEntry,
  PackageStyleContext,
  Packages,
} from "./packages";
export { defineClient } from "./client-config";
export type { ClientConfig, ClientPlugin } from "./client-config";
export type { EntryPage } from "./client-entries";
export { defineTheme } from "./theme";
export { definePwa, openLink } from "./pwa-app";
export type { InstallWay, PwaConfig } from "./pwa-app";
import { INSTALL_EVENT, installApp, installWay, pwaState, type InstallWay } from "./pwa-app";
export { DEFAULT_FORM_MESSAGES, defineForm, field, formMessage } from "./forms";
export type { RouteRules, RuleRefusal } from "./rules";
export type { Field, FileOptions, Form, FormFailure, FormMessages, FormResult, FormSchema, FormValues, ListOptions, NumberOptions, TextOptions, ChoiceOptions } from "./forms";
// a hook or a component of borgo's in a page whose entry an older build wrote
const noReact = (what: string) =>
  new Error(globalThis.__BORGO_BROWSER__ === true ? `${what}: no react` : `${what} needs the react the app registers - run borgo build or borgo dev again`);
export type { ActionPendingState as ActionPending } from "./internal";
export { defineSites } from "./sites";
export type { Site, SiteAnalytics, SiteDeclaration, SiteEntry, Sites, SitesConfig } from "./sites";
export type { Theme, ThemeConfig, ThemeSettings } from "./theme";
import { THEMES, THEME_PATH, documentLook, fixedScheme, renderedLook, resolvedScheme, settingsOf, subscribeToLook, type Theme, type ThemeAxes, type ThemeChoice } from "./theme";
export type { Card, CardContext, CardDeclaration, CardSize } from "./card";
export type { Messages, RichValues, Translate, TranslationValues } from "./messages";
import { createTranslator, type Translate } from "./messages";
import type { Site } from "./sites";
import type { Tenant, TenantData } from "./tenants";
export type { Tenant, TenantData, TenantFact } from "./tenants";
export type { Env, EnvSchema, EnvSpec, EnvType } from "./env";

// filled in by the generated .borgo/api-types.d.ts through declaration merging
export interface ApiRoutes {}

// the actions api/ declares with borgo.NewAction (false) and
// borgo.NewActionOn (true: it is on one thing, whose id a question names),
// filled in by the generated .borgo/api-types.d.ts, for can(), denied() and
// requires() of borgo-framework/permissions
export interface Permissions {}

// the public configuration of a tenant, as borgogen read its type off the
// function of //borgo:tenant: { data: ... } in an app that has one
export interface TenantTypes {}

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

import {
  IDLE_ACTION,
  actionPendingSnapshot,
  clientNavigator,
  csrfRuntime,
  islandRegistry,
  setClientErrorHandler,
  setServerErrorHandler,
  subscribeActionPending,
  type ActionPendingState,
} from "./internal";
// what runs in the browser with no React at all is in client-api.ts, which
// "borgo-framework/client" is made of: here it is the same code under the
// same names
export { CSRF_FIELD, CSRF_HEADER, apiFetch, csrfCookieValue, navigate, resubscribe, setTheme, subscribe } from "./client-api";
export type { Channel, SubscribeOptions } from "./client-api";
import { CSRF_FIELD, apiFetch, browserCsrfToken, navigate, setTheme } from "./client-api";

// Runs the current page's loader again and renders what it returns, in place:
// the scroll stays, the state of what stays mounted stays. For data that a
// page learns is stale, from somewhere other than its own form - a websocket
// event, a timer. Where there is no client navigation, the page reloads.
export function revalidate(): Promise<void> {
  if (globalThis.__BORGO_BROWSER__ !== true && typeof location === "undefined") {
    throw new Error("revalidate() runs in the browser: on the server the loader is already running");
  }
  const navigator = clientNavigator();
  if (!navigator) {
    location.reload();
    return Promise.resolve();
  }
  return navigator.revalidate();
}

let browserClient: ApiClient | null = null;

/**
 * The typed client, in the browser: the same `api("METHOD /path", options)`
 * a loader is handed, checked against the same generated route map, for the
 * calls a hydrated page makes itself - a click, a keystroke, a drop. It goes
 * through the proxy as the page's own request, with the csrf header attached
 * on unsafe methods, and throws ApiError on anything that is not 2xx.
 *
 * Browser-only. In a loader or an action use the `api` the context carries,
 * and in a server component the one useApi() returns: that one reaches Go
 * without crossing the proxy, and carries the request's session.
 */
export const api: ApiClient = ((route: string, options?: ApiOptions<string>) => {
  if (globalThis.__BORGO_BROWSER__ !== true && typeof location === "undefined") {
    throw new Error(
      'api() from "borgo-framework" runs in the browser: a loader or an action uses the api its context carries, ({ api }) => api("GET /api/..."), and a server component the one of its page, const api = useApi() at its top',
    );
  }
  // no retries: a refused connection here is the visitor's network, not an
  // api restarting beside the render service
  browserClient ??= makeApiClient(location.origin, {}, undefined, 0, (url, init) => apiFetch(url, init));
  return (browserClient as (route: string, options?: ApiOptions<string>) => Promise<unknown>)(route, options);
}) as ApiClient;

/**
 * The typed client in a server component: the one the page's loader is
 * handed, with the visitor's session, for what a component reads itself.
 * Called at the top of the component, before the first await, as any hook;
 * what it returns is for that page alone, and asks GET and HEAD.
 *
 *     async function Tasks() {
 *       const api = useApi();
 *       const tasks = await api("GET /api/tasks");
 *       return <ul>{tasks.map((task) => <li key={task.id}>{task.title}</li>)}</ul>;
 *     }
 *
 * A page that hydrates, a client component and an island are drawn by the
 * browser too, and it throws in them on both sides.
 */
export function useApi(): ApiReader {
  // (the server's: api-context.ts)
  const server = (globalThis as { [key: symbol]: { read: () => ApiReader } | undefined })[Symbol.for("borgo.api")];
  if (server) return server.read();
  throw new Error("useApi() is for a component of a server page (hydrate = false), which the browser does not draw: use what the loader returned, or api() from an event or an effect [BORGO_E4217]");
}

// server-rendered with the cookie's token, so no-js posts pass too
export function CsrfField() {
  const runtime = csrfRuntime();
  if (!runtime) {
    throw noReact("<CsrfField />");
  }
  const { react, context, read } = runtime;
  const given = react.useContext(context);
  // on the server: this document has a use for the cookie
  react.useContext(read)?.();
  // in the browser, on a page the server issued no token with - it had no
  // field, and this one was reached by a client navigation - one is issued now.
  // On the server the token is written masked, a different string in every
  // response, so a compressed page that also reflects its address cannot be
  // read a character at a time by its size (BREACH; csrf-mask.ts). The
  // browser takes the page over with the cookie's own token in the same
  // field, which is not a difference worth a hydration warning: the check
  // accepts both forms
  const token = globalThis.__BORGO_BROWSER__ !== true && typeof document === "undefined" ? (given ? maskCsrfToken(given) : "") : given || browserCsrfToken();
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
    throw noReact("useHydrated()");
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
    throw noReact("useActionPending()");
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
  if (!runtime) throw noReact("useT()");
  const payload = runtime.react.useContext(runtime.i18n);
  if (!payload) throw new Error(globalThis.__BORGO_BROWSER__ === true ? 'useT(): no i18n.ts' : 'useT() is for an app with i18n.ts: export const i18n = defineI18n({ languages: [...] })');
  return createTranslator(payload.lang, payload.messages ?? {}, {
    namespace,
    createElement: runtime.react.createElement,
    missing: globalThis.__BORGO_BROWSER__ !== true && typeof window !== "undefined" && (window as { __BORGO_DEV__?: number }).__BORGO_DEV__ ? devMissing : undefined,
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
  if (!runtime) throw noReact("useLanguage()");
  const payload = runtime.react.useContext(runtime.i18n);
  if (!payload) throw new Error(globalThis.__BORGO_BROWSER__ === true ? 'useLanguage(): no i18n.ts' : 'useLanguage() is for an app with i18n.ts: export const i18n = defineI18n({ languages: [...] })');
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
  if (!runtime) throw noReact("useSite()");
  const site = runtime.react.useContext(runtime.site);
  if (site && globalThis.__BORGO_TENANTS__ === true) throw new Error("useSite() is for an app with sites.ts, and this one has tenants: useTenant()");
  if (!site) throw new Error("useSite() is for an app with sites.ts: export const sites = defineSites({ sites: { ... } })");
  return site as Site<D>;
}

// The tenant the page is served for, in an app whose api says whose a host is
// (//borgo:tenant): its id, its origin and its public configuration, on the
// server and in the browser, in a page and in an island. The go front decided
// it from the request's Host. The private configuration is not here: Go reads
// it with borgo.TenantSecrets.
//
//   const { id, data } = useTenant();
//   <h1>{data.name}</h1>
export function useTenant<D = TenantData>(): Tenant<D> {
  const runtime = csrfRuntime();
  if (!runtime) throw noReact("useTenant()");
  const tenant = runtime.react.useContext(runtime.site);
  if (!tenant || globalThis.__BORGO_TENANTS__ !== true) throw new Error("useTenant() is for an app with tenants: a function of api/ with //borgo:tenant above it, that says whose a host is");
  return tenant as unknown as Tenant<D>;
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
  if (!runtime?.react.useSyncExternalStore) throw noReact("useTheme()");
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
  if (!runtime) throw noReact("<ThemeToggle />");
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

// The islands of other frameworks, each with the type of its props: written
// by the build into .borgo/page-routes.d.ts
export interface Islands {}
// the props of a component that is a function
export type PropsOfIsland<C> = C extends (props: infer P) => unknown ? (unknown extends P ? {} : P) : Record<string, unknown>;

// `client`: when the browser takes the island over, and on a page that ships
// no bundle downloads React for it. "only" (not rendered on the server) is for
// the islands of other frameworks
export type IslandProps<N extends string = string> = N extends keyof Islands
  ? { name: N; client?: "load" | "visible" | "idle" | "only" } & ({} extends Islands[N] ? { props?: Islands[N] } : { props: Islands[N] })
  : { name: N; props?: Record<string, unknown>; client?: "load" | "visible" | "idle" };

export function Island<N extends string>(props: IslandProps<N>): import("react").ReactElement;
export function Island({ name, props = {}, client = "load" }: { name: string; props?: Record<string, unknown>; client?: string }): any {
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
  if (!react?.useSyncExternalStore) throw noReact("useLaunch()");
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
  if (!react?.useSyncExternalStore) throw noReact("useInstall()");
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
// beyond keeping a function nobody calls. It may be async: when it throws or
// its promise is rejected, the log says so and it is not told of that.
//
//   onServerError((error, { request }) => report(error, request?.url));
export function onServerError(handler: (error: unknown, context: { request?: Request }) => void) {
  setServerErrorHandler(handler);
}

export type PackagesAdminEntry = { package: string; label: string; href: string; role?: string };
export type PackagesAdminProps = {
  // the list the build writes from packages.ts: import { admin } from "../.borgo/admin.gen"
  entries: readonly PackagesAdminEntry[];
  // the roles the visitor holds, as the app knows them: an entry that asks
  // for a role is drawn for a visitor who has it. Absent, only the entries
  // that ask for none are drawn
  roles?: string | readonly string[];
  className?: string;
  // the accessible name of the list
  label?: string;
};

// The entries packages add to an admin, as a list of links: where the app
// puts it is the app's - a sidebar, a menu, a page of its own. Each package
// says a label, an address and, when it wants, the role the entry is for.
//
//   import { PackagesAdmin } from "borgo-framework";
//   import { admin } from "../.borgo/admin.gen";
//   <PackagesAdmin entries={admin} roles={user.roles} />
//
// Leaving an entry out hides a link and closes nothing: the page behind it
// is closed by the guard of the layout above its address, which is the app's.
// Nothing is drawn when no entry is left
export function PackagesAdmin({ entries, roles, className, label = "Packages" }: PackagesAdminProps): import("react").ReactElement | null {
  const runtime = csrfRuntime();
  if (!runtime) throw noReact("<PackagesAdmin />");
  const h = runtime.react.createElement;
  const held = new Set(roles === undefined ? [] : typeof roles === "string" ? [roles] : roles);
  // an address of the app alone: the list is generated, and still never trusted with another site's
  const shown = entries.filter((entry) => (entry.role === undefined || held.has(entry.role)) && /^\/(?!\/)/.test(entry.href));
  if (!shown.length) return null;
  return h(
    "nav",
    { className, "aria-label": label, "data-borgo-packages-admin": "" },
    h(
      "ul",
      null,
      shown.map((entry) => h("li", { key: `${entry.package} ${entry.href}`, "data-package": entry.package }, h("a", { href: entry.href }, entry.label))),
    ),
  );
}

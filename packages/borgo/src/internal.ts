// "borgo-framework/internal" - NOT FOR APPLICATION CODE.
//
// The root entry is the application-facing api: everything an app writes by
// hand and nothing else. The registries below exist only because something
// mechanical needs them - the generated client entries (.borgo/client.tsx,
// .borgo/islands-client.tsx) emit `import { registerCsrf, registerIslands }
// from "borgo-framework/internal"`, and runtime.ts / server.ts / util.ts reach
// withCsrf across module boundaries. They are on a subpath whose name says it
// is not for you: nothing here is covered by the stability promise and it may
// change, or vanish, in any release.
import type { ComponentType, Context, ReactNode } from "react";
import type { I18nPayload } from "./i18n";
import type { Site } from "./sites";
import { documentLook, followOtherTabs, hasThemeCookie, isTheme, lookFromCookie, paintLook, storedTheme, themeCookie, type Look, type Theme, type ThemeClientSettings } from "./theme";
import { registerFragment } from "./fragment";
import type {
  createContext as CreateContext,
  createElement as CreateElement,
  useContext as UseContext,
  useSyncExternalStore as UseSyncExternalStore,
} from "react";
import type { preload as Preload } from "react-dom";

// which methods the /api csrf check covers, in one place: the browser helper
// that attaches the token and the front server that demands it have to name
// the same set, and a second copy of a security-relevant list is a second copy
// that can drift. rfc 9110 §9.2.1 - safe methods change no state, so they are
// never checked. anything not listed here (a WebDAV verb, a method of the
// app's own) is checked too: unknown is not the same as safe.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

export const unsafeMethod = (method: string): boolean => !SAFE_METHODS.has(method.toUpperCase());

export type CsrfReact = {
  createElement: typeof CreateElement;
  createContext: typeof CreateContext;
  useContext: typeof UseContext;
  // what useHydrated reads; absent from an entry generated before 1.3
  useSyncExternalStore?: typeof UseSyncExternalStore;
  // what t.rich keys the nodes of a tag with; absent from an entry generated before 1.3
  Fragment?: unknown;
  // react-dom's, for <Image priority>; absent from an entry generated before 1.3
  preload?: typeof Preload;
};

// context: the token. read: told when a <CsrfField /> reads it, so the
// server knows a document has a use for the cookie; null in the browser
// i18n: the page's language, its messages and its alternates, for useT and useLanguage
// island: told when an <Island> renders, so the server knows a page that
// ships no bundle needs the islands entry; null in the browser
// theme: the theme and the axes the document is painted in, in an app with
// theme.ts, for useTheme on the server; the browser reads them off <html>
// site: the site of sites.ts the page is served for, for useSite
let runtime: {
  react: CsrfReact;
  context: Context<string>;
  read: Context<(() => void) | null>;
  i18n: Context<I18nPayload | null>;
  island: Context<(() => void) | null>;
  theme: Context<Look | null>;
  site: Context<Site | null>;
} | null = null;

// react is injected (like islands) so this package never bundles its own copy
// null clears the registration: the server registers on every boot, so the
// only caller that needs to unregister is a test asserting the bare path
export function registerCsrf(react: CsrfReact | null) {
  runtime = react
    ? {
        react,
        context: react.createContext(""),
        read: react.createContext<(() => void) | null>(null),
        i18n: react.createContext<I18nPayload | null>(null),
        island: react.createContext<(() => void) | null>(null),
        theme: react.createContext<Look | null>(null),
        site: react.createContext<Site | null>(null),
      }
    : null;
  registerFragment(react?.Fragment ?? null);
}

// what <CsrfField /> reads. null until something registers a react.
export function csrfRuntime() {
  return runtime;
}

export function withCsrf(element: ReactNode, token: string, onRead?: () => void) {
  if (!runtime) return element;
  const { react, context, read } = runtime;
  const tree = onRead ? react.createElement(read.Provider, { value: onRead }, element) : element;
  return react.createElement(context.Provider, { value: token }, tree);
}

// the page's language for what renders under it; a page outside an i18n app passes null
export function withI18n(element: ReactNode, payload: I18nPayload | null) {
  if (!runtime || !payload) return element;
  return runtime.react.createElement(runtime.i18n.Provider, { value: payload }, element);
}

// the site the page is served for, for what renders under it; null outside an app with sites.ts
export function withSite(element: ReactNode, site: Site | null) {
  if (!runtime || !site) return element;
  return runtime.react.createElement(runtime.site.Provider, { value: site }, element);
}

export { renderedThemeOf } from "./theme";

// An exported page is rendered without a cookie, in the app's default, and a
// static host reads no cookie: the choice setTheme kept for the pages after
// it was never read again. Read before hydration: it paints <html> at once,
// and keeps the rendered look for hydration, which then moves to the choice
// without a mismatch. A page without theme.ts has no data-theme, and is left.
// again: the page was painted from the cookie once, so without one now the
// choice was taken back, and the page goes to theme.ts's defaults
export function adoptChosenTheme(again = false): void {
  const said = documentLook();
  if (!said) return;
  const chosen = lookFromCookie(document.cookie, again ? undefined : said);
  if (JSON.stringify(chosen) !== JSON.stringify(said)) paintLook(chosen);
}

// What the page does once a client navigation or a form's answer is on
// screen, set by configureTheme: the cookie may have changed under the
// document - borgo.SetTheme for somebody who just signed in, another tab -
// and the loaders have already read the new one. Null without theme.ts
let afterNavigation: (() => void) | null = null;
export const pageShown = (): void => afterNavigation?.();

// What theme.ts asks of the browser, called by the generated entries before
// anything hydrates, in an app with theme.ts. The cookie is read again when
// the page may have been left behind by it: after a navigation, and when the
// browser takes the page back from its back-forward cache as it was.
//
// migrateFrom: a site that kept the theme in localStorage before it had
// theme.ts has visitors whose choice is there and nowhere the server reads.
// The first page that loads borgo's script carries it over: with no
// borgo_theme cookie yet, the stored word becomes the cookie and the page is
// repainted in it; either way the entry is removed, so this happens once.
// The rendered word is kept for hydration, as on an exported page, which then
// moves to the choice without a mismatch. An entry that holds no theme is not
// this one's to touch.
//
// sync: see followOtherTabs
let followed: Document | undefined;
export function configureTheme(settings: ThemeClientSettings): void {
  if (typeof document === "undefined" || !settings) return;
  if (typeof settings.migrateFrom === "string" && settings.migrateFrom !== "") migrateStoredTheme(settings.migrateFrom);
  adoptChosenTheme();
  if (settings.sync) followOtherTabs();
  if (followed === document) return;
  followed = document;
  afterNavigation = () => adoptChosenTheme(true);
  addEventListener("pageshow", (event) => (event as PageTransitionEvent).persisted && adoptChosenTheme(true));
}

function migrateStoredTheme(key: string): void {
  if (!isTheme(document.documentElement.getAttribute("data-theme"))) return;
  let stored: Theme | null;
  try {
    stored = storedTheme(localStorage.getItem(key));
    if (!stored) return;
    localStorage.removeItem(key);
  } catch {
    // no storage here - a private window, a policy: nothing to carry
    return;
  }
  // a visitor who chose again since is not taken back to the older choice
  if (hasThemeCookie(document.cookie)) return;
  document.cookie = themeCookie(stored, location.protocol === "https:");
  paintLook({ theme: stored });
}

// the theme of the document for what renders under it; null outside an app with theme.ts
export function withTheme(element: ReactNode, theme: Theme | null, axes: Record<string, string> = {}) {
  if (!runtime || !theme) return element;
  return runtime.react.createElement(runtime.theme.Provider, { value: { theme, axes } }, element);
}

// told of every <Island> that renders under element. What the render
// actually drew decides whether a page that ships no bundle gets the islands
// entry: an island inside a component, a component of a component or a
// layout is found where reading the page's own source could not find it
// (with the island of another framework, what adapter-server.ts tells it besides)
export function withIslandWatch(element: ReactNode, onIsland: import("./adapter-islands").IslandWatch) {
  if (!runtime) return element;
  return runtime.react.createElement(runtime.island.Provider, { value: onIsland }, element);
}

// The double-submit cookie's name. Not on the root entry: borgo owns two
// cookies, this one and borgo_session, and their names are a wire contract
// written down in the reference, not symbols an app imports. What an app
// needs is the token, and csrfCookieValue reads it
export const CSRF_COOKIE = "borgo_csrf";

// the schema-less proxy the generated client shim of env.ts is built on
export { browserEnv } from "./env";

// what navigate() and revalidate() reach: the mounted runtime's own
// navigation, the one a clicked link takes. null on a page that does not
// hydrate, and before the first hydration has finished
export type ClientNavigator = {
  navigate(to: URL, replace: boolean): Promise<void>;
  revalidate(): Promise<void>;
};

let navigator: ClientNavigator | null = null;

// what the app asked to be told when something fails in the browser: a
// page that threw while rendering, an error react recovered from, one that
// nothing caught. onClientError in index.ts sets it; the runtime calls it
let clientErrorHandler: ((error: unknown, info: unknown) => void) | null = null;
export function setClientErrorHandler(handler: ((error: unknown, info: unknown) => void) | null) {
  clientErrorHandler = handler;
}
export function reportClientError(error: unknown, info: unknown) {
  try {
    clientErrorHandler?.(error, info);
  } catch {
    // a reporter that throws must not become the error it was told about
  }
}

// the same on the render side: a page or a loader that threw, a stream that
// failed after its first byte, whatever the server's own net caught.
// onServerError in index.ts sets it; server.ts calls it beside its log line
let serverErrorHandler: ((error: unknown, context: { request?: Request }) => void) | null = null;
export function setServerErrorHandler(handler: ((error: unknown, context: { request?: Request }) => void) | null) {
  serverErrorHandler = handler;
}
export function reportServerError(error: unknown, context: { request?: Request } = {}) {
  // a reporter that fails must not become the error it was told about: an async
  // one whose promise was rejected would be told of that, and so on for ever
  try {
    void Promise.resolve(serverErrorHandler?.(error, context)).catch(reporterFailed);
  } catch (failure) {
    reporterFailed(failure);
  }
}
let failureSaid = -Infinity;
function reporterFailed(failure: unknown) {
  if (performance.now() - failureSaid < 10_000) return;
  failureSaid = performance.now();
  let why = "";
  try {
    why = `: ${String((failure as Error)?.message ?? failure).slice(0, 300)}`;
  } catch {}
  console.error(`onServerError failed itself, and is not told of it${why}`);
}

export function registerNavigator(next: ClientNavigator | null) {
  navigator = next;
}

// (its shape is said here: an app that is type-checked reads this file, and not tab.ts)
export const dataPage = () => (globalThis as { __bt?: { r?: (ClientNavigator & HeldPages) | null; f?: PageFrame } }).__bt;
// (BORGO_NAVIGATION: while a page by data is on screen its router answers, to every copy of this module in the tab - the
// entry of a server page, the islands', the hydrated pages')
export function clientNavigator(): ClientNavigator | null {
  if (globalThis.__BORGO_NAVIGATION__ === true && dataPage()?.r) return dataPage()!.r!;
  return navigator;
}

// (2.0) what the runtime tells borgo-framework/mutation, and does for it: set
// by mount.ts in the bundle of an app that imports it, null in every other
export type HeldPages = {
  // the route of each page whose data the browser holds: the one on screen
  // and the one under a modal, the one being opened, those fetched ahead
  patterns(): string[];
  // lets go of what was fetched ahead for a stale route, marks the pages on
  // screen and the one being opened, and says whether any is marked. key: of
  // a page on screen, its frame's
  drop(stale: (pattern: string, key?: string) => boolean): boolean;
  // reads the marked pages again, once what the visitor asked for has come.
  // Never rejects and never leaves the page: one that fails, or takes longer
  // than a reading may, stays marked. True when the server is of another
  // deploy than the document: its data is not for this page, which has to be
  // loaded, and stays marked until it is. idle: nothing is typed in it, and
  // no call is out: a page by data may be drawn anew
  read(idle?: boolean): Promise<boolean>;
  // (a page by data that was not read, since another was shown over it: asks for that once it may be, as after a mutation)
  again?: () => void;
};

let pagesHeld: HeldPages | null = null;
export function holdPages(pages: HeldPages | null): void {
  pagesHeld = pages;
}
export const heldPages = (): HeldPages | null => (globalThis.__BORGO_NAVIGATION__ === true && dataPage()?.r) || pagesHeld;

// The data a page is rendered with, said to what renders under it: of which
// address, and asked for when (performance.now()). By context, so that it
// always goes with the props it is about - a render of the page on screen,
// while another page is being put there, still reads its own
export type PageFrame = {
  // the address, and which visit of it: a form that led back to it starts another
  key: string;
  url: string;
  readAt: number;
  // when an answer said it is old; 0, it is not
  stale: number;
};
let frameContext: Context<PageFrame | null> | null = null;
// null until an entry has registered its react
export const pageFrames = () => (runtime ? (frameContext ??= runtime.react.createContext<PageFrame | null>(null)) : null);
export function withFrame(element: ReactNode, frame: PageFrame | undefined) {
  const context = pageFrames();
  return context ? runtime!.react.createElement(context.Provider, { value: frame ?? null }, element) : element;
}

let registry: {
  components: Record<string, ComponentType<any>>;
  createElement: typeof CreateElement;
} | null = null;

export function registerIslands(
  components: Record<string, ComponentType<any>>,
  createElement: typeof CreateElement,
) {
  registry = { components, createElement };
}

// what <Island> reads. null until a generated entry (or the ssr server)
// installs the manifest.
export function islandRegistry() {
  return registry;
}

// what the generated .borgo/go.ts calls for each //borgo:export function
export { callExport } from "./go-call";

// images.ts's runtime widths and formats, for an <Image> of a picture named
// at run time: registered by the server at boot and by the generated client
// entries, from the one value the build wrote, so both sides write the same
// srcset. null where runtime images are off
export type ImageRuntime = {
  widths: readonly number[];
  formats: readonly ("avif" | "webp")[];
  // where pictures of other sites may be fetched from, when images.ts lists any
  remote?: readonly { protocol: "https" | "http"; hostname: string; port: number; pathname: string; query: boolean }[];
};
const IMAGE_RUNTIME = Symbol.for("borgo.imageRuntime");
type ImageRuntimeHolder = { [IMAGE_RUNTIME]?: ImageRuntime | null };

export function registerImageRuntime(value: unknown): void {
  const v = value as { widths?: unknown; formats?: unknown } | null;
  const ok =
    !!v &&
    Array.isArray(v.widths) &&
    v.widths.length > 0 &&
    v.widths.every((w) => Number.isInteger(w) && w >= 16 && w <= 4096) &&
    Array.isArray(v.formats) &&
    v.formats.every((f) => f === "avif" || f === "webp");
  (globalThis as ImageRuntimeHolder)[IMAGE_RUNTIME] = ok ? { widths: [...(v!.widths as number[])], formats: [...(v!.formats as ("avif" | "webp")[])] } : null;
}

// (2.0) the other sites of that same value, added to what registerImageRuntime
// has just registered. A call of its own, made by the server and by the
// generated entries of an app whose images.ts lists some: a page of an app
// that lists none downloads nothing that reads a list
export function registerImageRemote(value: unknown): void {
  const held = imageRuntime();
  const listed = (value as { remote?: unknown } | null)?.remote;
  if (!held || !Array.isArray(listed)) return;
  const remote = listed.filter(
    (p): p is NonNullable<ImageRuntime["remote"]>[number] =>
      !!p &&
      typeof p === "object" &&
      (p.protocol === "https" || p.protocol === "http") &&
      typeof p.hostname === "string" &&
      Number.isInteger(p.port) &&
      typeof p.pathname === "string" &&
      typeof p.query === "boolean",
  );
  if (remote.length > 0) (globalThis as ImageRuntimeHolder)[IMAGE_RUNTIME] = { ...held, remote };
}

export function imageRuntime(): ImageRuntime | null {
  return (globalThis as ImageRuntimeHolder)[IMAGE_RUNTIME] ?? null;
}

// the form action in flight, for useActionPending: set by the runtime while
// an enhanced form's post is on its way, and never on the server, where
// nothing is pending
export type ActionPendingState = {
  pending: boolean;
  // the named action, "default" for a form without one; null when idle
  action: string | null;
  // what the form sent; null when idle
  formData: FormData | null;
  // the form being sent; null when idle
  form: HTMLFormElement | null;
};
export const IDLE_ACTION: ActionPendingState = Object.freeze({ pending: false, action: null, formData: null, form: null });
const PENDING = Symbol.for("borgo.actionPending");
type PendingHolder = { [PENDING]?: { state: ActionPendingState; listeners: Set<() => void> } };

function pendingStore() {
  const holder = globalThis as PendingHolder;
  return (holder[PENDING] ??= { state: IDLE_ACTION, listeners: new Set() });
}

export function setActionPending(state: ActionPendingState): void {
  const store = pendingStore();
  store.state = state;
  for (const listener of [...store.listeners]) listener();
}

export function actionPendingSnapshot(): ActionPendingState {
  return pendingStore().state;
}

export function subscribeActionPending(listener: () => void): () => void {
  const store = pendingStore();
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}

// the name a post's address gives its action: "?/delete" is "delete", and an
// address without one is "default". null for a name no action may have
export const ACTION_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
export function actionNameOf(search: string): string | null {
  if (!search.startsWith("?/")) return "default";
  const raw = search.slice(2).split("&")[0]!;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return ACTION_NAME.test(name) ? name : null;
}

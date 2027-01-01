// What a tab does whichever kind of page is on screen: its history, where each entry was scrolled, the keyboard and the
// title of a page that arrives, what is fetched ahead, and that the newest navigation wins. mount.ts goes to hydrated
// pages with it and navigation-ts to pages by data (docs/design/navigation-format.md, 7): the code is here once, and
// so is the state (openTab), in a tab that runs both.
import type { ClientNavigator, HeldPages, PageFrame } from "./internal";
import { safeDecode, safeLang, shownRelOf } from "./router";

export type Push = boolean | "replace";
type Ahead = { promise: Promise<Response>; abort: () => void; time: number };
// what goes to the pages of one kind, and takes them away
export type Pages = {
  // to a page: push adds an entry, "replace" rewrites this one, false is a step through history. keep: the scroll stays.
  // hops: the redirects behind it. arriving: the key of the entry a step came to. back: the step was one back
  visit: (to: URL, push: Push, keep?: boolean, hops?: number, arriving?: string, back?: boolean, ...more: any[]) => Promise<unknown>;
  // it may be gone to: ask now. data: more than its code
  prefetch: (to: URL, data: boolean) => void;
  // a step back to the page on screen, from one shown over it
  close?: () => void;
  // With BORGO_NAVIGATION, of a tab that goes from one kind to the other. Whether it holds a page of that address
  has?: (path: string) => unknown;
  // its page leaves the screen: where the tab stands, and what takes the page away once that has been taken over
  quit?: () => [Stand, () => void];
  // what it is asking for is not wanted any more; and nothing it fetched ahead
  stop?: () => void;
  drop?: () => void;
};

// Bindings and not one object: what is read is read by its name, which the minifier shortens, and only this file writes.
// The entry of history on screen, and its position among those this tab made, one more with each push: what tells a step
// back from a step forward
export let key: string;
let at: number;
// the page on screen without the hash: popstate tells a route change from a fragment move by it
export let url: string;
// back and forward change the address at once, and the page only when it comes: the address of the page still on
// screen meanwhile, null when the two agree
let under: string | null = null;
// the newest navigation wins: a slower one must not render over it
export let seq = 0;
// and what it asked for is not waited for: the loader behind it runs for nobody, and holds one of the few
// connections the next page needs
export let loading: (() => void) | null = null;
// the navigation the visitor started last, and the address it asks for, which a hover has no need to fetch again
export let going: Promise<unknown> | null = null;
export let opening: string | null = null;
// fetched ahead, by what each kind of page calls it; insertion order is age order
export const ahead = new Map<string, Ahead>();
// index.html's icon and manifest links, taken out of the document while a page's head names its own
let shell: HTMLLinkElement[] = [];
// whose page is on screen
let on: Pages | null;

// (BORGO_NAVIGATION) The two kinds of page are two files of the build with this module in each. One at a time has the
// tab: it listens, and what it knows of the tab goes to the other with the page (leaveTab, enterTab). Both are found here
export type Kinds = {
  // the hydrated pages, and those by data
  h?: Pages;
  n?: Pages;
  // whose page is on screen
  on?: Pages;
  // the paths of the server pages this document has shown: the files of their components are here
  d?: Set<string>;
  // whether the page on screen asked for view transitions, where the other kind cannot read it
  v?: boolean;
  // while a page by data is on screen: what navigate(), revalidate() and a mutation reach (internal.ts), and of which
  // address its data is and since when
  r?: (ClientNavigator & HeldPages) | null;
  f?: PageFrame;
};
declare global {
  var __bt: Kinds | undefined;
  interface Window {
    // the build, and the files of it a tab may ask for: what reads an answer, the hydrated pages' entry, the islands',
    // the entry of a server page that has no client component, and whether the page asked for view transitions (util.ts, end)
    __BORGO_NAV__?: [build: string, reader: string, client: string | 0, islands: string | 0, runtime: string | 0, animates?: 1];
  }
}
// What this tab holds under a name of the window's. (An element with that id answers to the name where nothing else does, and
// what a page says of itself is often somebody else's text)
export const held = <N extends keyof typeof globalThis>(name: N): (typeof globalThis)[N] | undefined => (Object.hasOwn(globalThis, name) ? globalThis[name] : undefined);
// A form's fields are its properties, and hide its own: what is asked of an element of the page is asked through this
export const plain = <E extends Element>(el: E): E => (el instanceof HTMLFormElement ? (HTMLFormElement.prototype as never) : el);
export type Stand = [key: string, at: number, url: string, shell: HTMLLinkElement[]];
let listening = false;
export function leaveTab(): Stand {
  on = null;
  // (not newest: whoever takes the tab over is what the newest one here waits for)
  seq++;
  loading = null;
  dropAhead();
  const stand: Stand = [key, at, url, shell];
  shell = [];
  // (a write of the scroll that is still to come is of no entry)
  key = url = "";
  return stand;
}
export function enterTab(stand: Stand): void {
  [key, at, url, shell] = stand;
}

// every history entry gets a key; positions are saved to sessionStorage
const newKey = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function openTab(): void {
  key = history.state?.__borgo ?? newKey();
  at = history.state?.__borgo_at ?? 0;
  url = location.pathname + location.search;
}

export const newest = () => {
  if (globalThis.__BORGO_NAVIGATION__ === true) {
    // (let go of first: what is given up may be the other kind of page's, waiting for this one)
    const stop = loading;
    loading = null;
    stop?.();
  } else {
    loading?.();
    loading = null;
  }
  return ++seq;
};
// what the newest navigation asked for, and what gives it up
export function asking(address: string, stop: () => void): void {
  opening = address;
  loading = stop;
}
export const stopWith = (stop: (() => void) | null) => (loading = stop);
// its page is the one on screen
export function landed(address: string): void {
  url = address;
  under = null;
}

export function go(...args: Parameters<Pages["visit"]>): Promise<void> {
  const work = on!.visit(...args) as Promise<void>;
  const mine: Promise<unknown> = work
    .catch(() => {})
    .then(() => {
      if (going === mine) going = opening = null;
    });
  going = mine;
  return work;
}

const write = (how: "pushState" | "replaceState", address: string | undefined, more?: object) =>
  history[how]({ ...more, __borgo: key, __borgo_at: at }, "", address);

// the entry of a step through history whose page is somewhere else: its address is put right, before its page comes
export const readdress = (address: string, of = key) => history.replaceState({ __borgo: of, __borgo_at: at }, "", address);

// a page takes its place in history
export function takeEntry(push: Push, address: string, arriving?: string, more?: object): void {
  if (push === true) {
    saveScroll();
    key = newKey();
    at++;
    write("pushState", address, more);
  } else if (push) {
    write("replaceState", address, more);
  } else if (arriving) {
    // the destination becomes the current entry now, with its page. Taken at
    // popstate, while the page being left was still on screen, a scroll event
    // of that page saved its own position under this key, and the restore
    // read it back: back from a detail at the top put the list at 0
    // (found by nav.e2e.ts, 2 runs in 3 under a busy suite)
    key = arriving;
  }
}

// Something was sent or followed from the page on screen while a step back
// or forward was loading: the visitor is staying. The step is given up and
// the page has its address back, or a form's "?/delete" and a link's
// "?page=2" would be read against the address of the other page
export function stay() {
  if (under === null) return;
  newest();
  takeEntry(true, under);
  under = null;
}

// where the tab cannot take the navigation, the browser does, and a
// replace stays a replace: assign would leave the page being replaced one
// step back, for a destination that only happens not to hydrate
// Handed an address that differs from this one by its fragment alone, or
// not at all, the browser moves to the fragment and loads nothing: the
// old page stayed under the new address
export function browserGoes(href: string, push: Push) {
  const sameDocument = href.includes("#") && href.split("#")[0] === location.href.split("#")[0];
  if (!sameDocument || href !== location.href) {
    if (push === "replace") location.replace(href);
    else location.assign(href);
  }
  if (sameDocument) location.reload();
}

// never handed to location.assign: "javascript:" executes in the page's origin
export function redirectUrl(raw: string): URL | null {
  try {
    const dest = new URL(raw, location.origin);
    return dest.protocol === "http:" || dest.protocol === "https:" ? dest : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- scroll
export function saveScroll() {
  try {
    sessionStorage.setItem(`borgo:scroll:${key}`, `${scrollX},${scrollY}`);
  } catch {}
}

export const savedScroll = (of: string): string | null => {
  try {
    return sessionStorage.getItem(`borgo:scroll:${of}`);
  } catch {
    return null;
  }
};

export function restoreScroll(saved: string | null) {
  // (at once, as a document is, also in an app that has its scrolling animated. The two are read as numbers there)
  const [left, top] = (saved || "0,0").split(",") as unknown as number[];
  scrollTo({ left, top, behavior: "instant" });
}

// a back/forward or reload that missed bfcache arrives as a full load with
// native restoration off (the previous visit set it to manual), so the saved
// position is replayed; a fresh entry or a hash jump stays where the browser put it
export function replayScroll() {
  const type = (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  if (type && type !== "navigate" && savedScroll(key)) restoreScroll(savedScroll(key));
}

export const afterRender = (fn: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(fn));

// the element a fragment names, looked for as the browser does: as written,
// then decoded - an address holds "#citt%C3%A0" for the id "città". (Nothing has the empty id)
export const fragmentTarget = (hash: string) => document.getElementById(hash.slice(1)) ?? document.getElementById(safeDecode(hash.slice(1)));

// where a page that came is read from. (`saved`: read before the page is drawn. The browser moves a page that got shorter,
// and that is saved as this entry's place after 100 ms, which on a slow machine is before the frames this waits for)
export function scrollToPage(push: Push, hash: string, saved: string | null) {
  const target = push && fragmentTarget(hash);
  target ? target.scrollIntoView({ behavior: "instant" }) : restoreScroll(saved);
}

// ---------------------------------------------------------------- a page that came
// After a client navigation: say the new page's title to whoever cannot
// see it change, and put the keyboard at the top of the new page - on its
// heading, or on main - as a page load would have. tabindex -1 makes a
// heading focusable from code without putting it in the tab order.
// (its heading, or main)
export const headOf = (container: Element) => container.querySelector<HTMLElement>("h1") ?? container.querySelector<HTMLElement>("main, [role=main]");
export function focusOn(target: HTMLElement) {
  const { hasAttribute, setAttribute, focus } = plain(target);
  if (!hasAttribute.call(target, "tabindex")) setAttribute.call(target, "tabindex", "-1");
  focus.call(target, { preventScroll: true });
}
export function arrive(container: Element) {
  // (an app may show the text of others with their ids)
  let live = globalThis.__BORGO_NAVIGATION__ === true ? document.querySelector<HTMLElement>("#borgo-announcer[aria-live]") : document.getElementById("borgo-announcer");
  if (!live) {
    live = document.createElement("div");
    live.id = "borgo-announcer";
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    live.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0";
    document.body.appendChild(live);
  }
  live.textContent = globalThis.__BORGO_NAVIGATION__ === true ? Reflect.get(Document.prototype, "title", document) : document.title;
  // somebody already typing in the new page is not moved
  const active = document.activeElement;
  if (active instanceof HTMLElement && container.contains(active) && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
  if (globalThis.__BORGO_NAVIGATION__ === true) {
    const target = headOf(container);
    if (target) focusOn(target);
    return;
  }
  const target = container.querySelector<HTMLElement>("h1") ?? container.querySelector<HTMLElement>("main, [role=main]");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

// the page view the access log counts: what this page was rendered
// from may have been fetched on hover and never asked for again
export function noteView(to: URL) {
  fetch(to.pathname + "?__borgo=view", { cache: "no-store", keepalive: true }).catch(() => {});
}

type Pairs = Iterable<readonly [string, string]>;
// title, lang: of a page that has its own, or the shell's. The attributes are ones the server would write
export function writeHead(title: string, lang: string, tags: ReadonlyArray<readonly ["meta" | "link", Pairs]>, ld: readonly string[]) {
  // (the names of a page's pictures and forms are the document's properties, and hide its own)
  if (globalThis.__BORGO_NAVIGATION__ === true) Reflect.set(Document.prototype, "title", title, document);
  else document.title = title;
  if (lang) document.documentElement.lang = lang;
  else document.documentElement.removeAttribute("lang");
  for (const el of document.querySelectorAll("[data-borgo-head]")) el.remove();
  const append = (el: HTMLElement) => {
    el.setAttribute("data-borgo-head", "");
    document.head.appendChild(el);
  };
  const shown = new Set<string | null>();
  for (const [name, attributes] of tags) {
    const el = document.createElement(name);
    for (const [key, value] of attributes) el.setAttribute(key, value);
    if (name === "link") shown.add(shownRelOf(el.getAttribute("rel")));
    append(el);
  }
  for (const el of document.head.querySelectorAll<HTMLLinkElement>("link[rel]:not([data-borgo-head])")) {
    const rel = shownRelOf(el.getAttribute("rel"));
    if (rel && shown.has(rel)) {
      shell.push(el);
      el.remove();
    }
  }
  for (const el of shell.filter((el) => !shown.has(shownRelOf(el.getAttribute("rel"))))) {
    shell.splice(shell.indexOf(el), 1);
    document.head.appendChild(el);
  }
  // a data block: a script element of this type is never run, inserted or not
  for (const text of ld) {
    const el = document.createElement("script");
    el.type = "application/ld+json";
    el.textContent = text;
    append(el);
  }
}

export const langOf = (lang: string | undefined) => safeLang(lang) ?? (globalThis.__BORGO_NAVIGATION__ === true ? held("__BORGO_LANG__" as never) : window.__BORGO_LANG__) ?? "";

// ---------------------------------------------------------------- what is fetched ahead
export const AHEAD_TTL = 10_000;
const AHEAD_MAX = 16;

// a prefetch nobody navigates to keeps its body, and the socket reading it, alive until the tab closes
export function dropAhead(only?: string) {
  for (const [name, one] of ahead) {
    if (only === undefined || name === only) {
      ahead.delete(name);
      one.abort();
    }
  }
}

const isFresh = (one: Ahead) => performance.now() - one.time < AHEAD_TTL;

// what was fetched ahead under this name, for whoever goes there now
export function takeAhead(name: string): Ahead | undefined {
  const one = ahead.get(name);
  if (one && isFresh(one)) {
    ahead.delete(name);
    return one;
  }
  dropAhead(name);
}

export function askAhead(name: string, ask: () => Omit<Ahead, "time">) {
  const had = ahead.get(name);
  if (had && isFresh(had)) return;
  dropAhead(name);
  const asked = ask();
  asked.promise.catch(() => {});
  ahead.set(name, Object.assign(asked, { time: performance.now() }));
  for (const [old, one] of ahead) {
    if (ahead.size <= AHEAD_MAX && isFresh(one)) break;
    dropAhead(old);
  }
}

// ---------------------------------------------------------------- links
export const isApi = (path: string) => path === "/api" || path.startsWith("/api/");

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
let looking: IntersectionObserver | undefined;

// an observer holds its targets strongly: without the disconnect every
// anchor of every page visited stays alive for the session
export function observeLinks() {
  looking ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      looking!.unobserve(entry.target);
      const to = linkTarget(entry.target as HTMLAnchorElement);
      if (to) on!.prefetch(to, false);
    }
  });
  looking.disconnect();
  // (its page has left the screen)
  if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
  for (const anchor of document.querySelectorAll("a[href]")) looking.observe(anchor);
}

export function attachTab(pages: Pages) {
  on = pages;
  history.scrollRestoration = "manual";
  if (!history.state?.__borgo) write("replaceState", undefined, history.state);
  // (a tab that comes back to this kind of page: it has been listening, and answered nothing)
  if (globalThis.__BORGO_NAVIGATION__ === true) {
    if (listening) return;
    listening = true;
  }
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  addEventListener(
    "scroll",
    () => {
      if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(saveScroll, 100);
    },
    { passive: true },
  );
  // leaving natively (external link, document swap, tab close) can beat the debounce
  addEventListener("pagehide", () => {
    if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
    clearTimeout(scrollTimer);
    saveScroll();
  });

  // hovering runs a loader on the server, so a pointer crossing a long list
  // must not fire one request per anchor: only a settled hover counts.
  // focus and touch are deliberate already
  let intentTimer: ReturnType<typeof setTimeout> | undefined;
  const onIntent = (delay: number) => (event: Event) => {
    if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
    clearTimeout(intentTimer);
    const anchor = (event.target as Element).closest?.("a");
    const to = anchor && linkTarget(anchor);
    // the search too, or paginated links to the current page never get their props
    if (!to || to.pathname + to.search === location.pathname + location.search || to.pathname + to.search === opening) return;
    if (delay) intentTimer = setTimeout(() => on?.prefetch(to, true), delay);
    else on!.prefetch(to, true);
  };
  document.addEventListener("mouseover", onIntent(60));
  document.addEventListener("focusin", onIntent(0));
  document.addEventListener("touchstart", onIntent(0), { passive: true });

  document.addEventListener("click", (event) => {
    if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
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
    // Where the page stands now is this entry's: the browser moves it first and says so after
    if (samePage && (to.hash || anchor!.getAttribute("href")?.trim().startsWith("#"))) return saveScroll();

    event.preventDefault();
    // a link to the current page refreshes it like the browser does: a pushed
    // identical entry only means back has to be pressed twice
    void go(to, samePage ? "replace" : true);
  });

  // the browser pushes a fragment entry with no state of ours: claim it, or
  // the scroll writes that follow land on the key of the entry just left
  window.addEventListener("hashchange", () => {
    if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
    if (history.state?.__borgo) return;
    key = newKey();
    at++;
    write("replaceState", undefined, history.state);
  });

  window.addEventListener("popstate", () => {
    if (globalThis.__BORGO_NAVIGATION__ === true && !on) return;
    // or the pending timer saves the old position under the restored entry's key
    clearTimeout(scrollTimer);
    const stamped = history.state?.__borgo;
    const arriving = stamped ?? newKey();
    // where this entry stands against the one being left: a step back or forward
    const to = history.state?.__borgo_at;
    const back = to < at;
    at = to ?? at;
    if (location.pathname + location.search === url) {
      // a fragment entry the browser pushed on its own: page and loader data unchanged.
      // Or a step back to the page on screen while another was on its way,
      // which must not arrive under this address.
      // Where it stands now is not what the entry left is saved with: Firefox and Safari have moved the page to the
      // fragment before they say so. That was saved at the click, or when it came to rest
      if (stamped && going) newest();
      under = null;
      // back from an intercepted page to the page it was shown over
      if (globalThis.__BORGO_SLOTS__ !== false) on!.close?.();
      key = arriving;
      if (!stamped) write("replaceState", undefined, history.state);
      const target = fragmentTarget(location.hash);
      // an entry the browser has just pushed is its own to scroll: a
      // fragment that names nothing here leaves the page where it was
      if (target) target.scrollIntoView();
      else if (stamped) restoreScroll(savedScroll(key));
      return;
    }
    // flush under the key of the page being left
    saveScroll();
    // the page on screen stays the current entry until the destination
    // renders: navigate takes the key then, and a navigation superseded
    // before it renders never takes it at all
    under = url;
    void go(new URL(location.href), false, false, 0, arriving, back);
  });
}

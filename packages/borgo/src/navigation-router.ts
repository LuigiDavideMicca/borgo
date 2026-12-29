// The router of pages by data (docs/design/navigation-format.md, section 7): asks for the answer of a link, hands it to
// what reads and draws it (navigation-client.js) and does to the tab what mount.ts does for hydrated pages, with the same
// code (tab.ts). One file of the build with the reader (navigation-build.ts, navigationClient), asked for by the entry of
// a server page once it runs, or by the hydrated pages when a link is not theirs.
//
// EVERY DOUBT IS A DOCUMENT, ONCE. What cannot be answered, read or drawn is left to the browser (away), and a document
// never comes back here by itself: it asks for an answer when somebody goes somewhere. Between the two kinds of page a
// navigation counts its hops, as it does for redirects, and after the tenth it is the browser's too
import { CHANGED } from "./changed";
// @ts-expect-error no types: it is written for the browser and bundled as it is
import { asking as reading, clear, navigate, uncover } from "./navigation-client.js";
import type { Overs } from "./navigation-over";
import { safeDecode } from "./router";
import {
  arrive, askAhead, asking, attachTab, browserGoes, dropAhead, enterTab, go, headOf, held as mine, isApi, landed, langOf, leaveTab,
  newest, noteView, openTab, plain, readdress, redirectUrl, replayScroll, restoreScroll, savedScroll, scrollToPage, stopWith, takeAhead, takeEntry,
  writeHead, type Kinds, type Pages, type Push, type Stand,
} from "./tab";
import * as tab from "./tab";
import { commitInTransition, transitionsAvailable } from "./view-transition";

export { navigate };

type Language = { locale: string; version?: string; messages?: unknown };
// what an entry of a server page exports (boundaries.ts, boundaryEntrySource)
type Entry = { nav: [table: unknown, wrap: unknown, kit: () => any] };
type Head = { title?: string; lang?: string; meta?: Record<string, string>[]; links?: Record<string, string>[]; ld?: string[] };
// (`left`, `over`: of an answer that may be shown over the page - where it was asked from, and what is shown)
type Asked = AbortController & { promise: Promise<Response>; left?: string; over?: Over };

const [build, , client, islands, runtime, animates] = (mine("__BORGO_NAV__" as never) as Window["__BORGO_NAV__"]) ?? ["", "", 0, 0, 0];
const file = (name: string): string => new URL(name, import.meta.url) as never;
const link = (given: Partial<HTMLLinkElement>) => document.head.appendChild(Object.assign(document.createElement("link"), given));
const kinds: Kinds = (globalThis.__bt = mine("__bt") ?? {});
kinds.d ??= new Set();
// milliseconds: measured, with a processor four times slower (docs/design/navigation-format.md, 8)
const HEAD_START = 75;
const place = document.getElementById("root")!;
const title = mine("__BORGO_TITLE__" as never) ?? "";
// what the entry of a page exports: of the one this tab began with, or of the one that is no page's
let own: Entry["nav"] | undefined;
// the answer the page on screen is drawn from, while it may still say more; and that it broke off
let live: Asked | undefined;
let broken = "";
// the browser is loading a document
let left = false;

// (client-api.ts, csrfCookieValue, in fewer bytes: over https the cookie is the __Host- one; two that disagree are none)
export const csrf = () => {
  for (const name of [/^ *__Host-borgo_csrf *=(.*)/, /^ *borgo_csrf *=(.*)/]) {
    const held = document.cookie.split(";").flatMap((one) => name.exec(one)?.[1]!.trim() ?? []);
    if (held[0] != null) return held.some((one) => one !== held[0]) ? "" : held[0];
  }
  return "";
};

// (why: for whoever runs the app - navigation.go, countDocument. Nobody waits for it)
const away = (href: string, push: Push, why: string) => {
  left = true;
  because(why);
  browserGoes(href, push);
};
const because = (why: string) => void fetch(location.pathname + "?__borgo=nav", { headers: { "X-Borgo-Nav": why }, keepalive: true }).catch(() => {});
// (to this very address the browser goes by loading it again)
const reload = (why: string) => {
  left = true;
  because(why);
  location.reload();
};

// ---------------------------------------------------------------- the language
// Every version of the messages this tab was sent through here: an answer in one of them comes without
const held = new Map<string, unknown>();
let language: Language | null = null;
const messages = () => document.querySelector<HTMLScriptElement>("script#borgo-i18n");
function speak(said: Language | null) {
  if (said?.version) said.messages ? held.set(said.version, said.messages) : (said = { ...said, messages: held.get(said.version) });
  language = said;
}
try {
  speak(JSON.parse(messages()!.textContent!));
} catch {}

const messagesHere = () => messages() ?? document.head.appendChild(Object.assign(document.createElement("script"), { type: "application/json", id: "borgo-i18n" }));

// ---------------------------------------------------------------- the client entries that stay (client-entries.ts)
// [script, its stylesheets] of each entry the next page asks for. A sheet comes with the page, as in a document, and says
// nothing until the page is there; one of an entry the page does not ask for goes
type Js = [js: string, ...css: string[]][];
type Run = { stop: AbortController; later?: 1 };
declare global {
  var __be: Run | undefined;
  var __BORGO_ENTRIES__: boolean | undefined;
}
const sheet = "link[data-borgo-entry]";
// (a build with no such entry has none of this: navigation-build.ts. Asked where it is used, or the bundler keeps it)
const sheets = (js: Js = []) =>
  Promise.all(js.flatMap(([, ...css]) => css).map((name) => document.querySelector(`${sheet}[href$="/${name}"]`) || new Promise((done) => {
    link({ rel: "stylesheet", href: file(name), media: "not all", onload: done, onerror: done }).dataset.borgoEntry = "";
  })));
// (the page on screen goes, or is changed: what the entries do with it ends, before anything is touched)
const leave = (js: Js = []) => {
  mine("__be")?.stop.abort();
  globalThis.__be = { stop: new AbortController(), later: 1 };
  for (const el of document.querySelectorAll<HTMLLinkElement>(sheet)) js.flat().some((name) => el.href.endsWith("/" + name)) ? (el.media = "") : el.remove();
};
// (once every part of the page is there, as a document's scripts run)
const enter = async (js: Js = []) => {
  const { signal } = globalThis.__be!.stop;
  for (const [name] of js) {
    try {
      const { onPage } = await import(file(name));
      signal.aborted || onPage({ url: globalThis.__BORGO_OVERS__ ? under() : new URL(location.href), signal });
    } catch (e) {
      reportError(e);
    }
  }
};

// ---------------------------------------------------------------- a page over the page
// (in an app that has some, and nothing in any other: navigation-over.ts, and the file of it by name)
// what is shown over the page on screen, whose address is still tab.url: of which address, by which answer, read when.
// (The page a visitor landed on, which no answer drew - no `live` - can only be drawn anew, and what is over it would start
// again with it: it is read when that is closed)
type Over = { url: string; by: Asked; readAt: number; stale?: number };
let over: Over | undefined;
let overs: Overs | undefined;
// where the navigation that is asked for next would open over
let origin: string | undefined;
const coming = globalThis.__BORGO_OVERS__ && import(file(globalThis.__BORGO_OVERS__ as string)).then((it) => {
  (overs = it.default as Overs).escape(() => over, stepOut);
}).catch(() => {});
// an entry of history that was made for a page over this one, and how many steps after this one's it stands
const stands = () => history.state?.__borgo_over === tab.url && history.state;
const stepOut = () => {
  const { __borgo_up: up } = stands() || {};
  if (up) history.go(-up);
  return !!up;
};
// Where a link goes that opens over the page: from here, or nowhere. (A page read again is none)
const from = (to: URL) => (kinds.on === pages && to.pathname + to.search !== tab.url && overs?.may(tab.url, to.pathname) ? tab.url : undefined);
// (while something is over it, its address is not the one of the tab)
const under = () => new URL(tab.url, location.href);
const dropOver = () => {
  over?.by.abort();
  over = undefined;
};

// ---------------------------------------------------------------- the request
// (what the pages shown were made of: an answer whose set is here comes without it)
const templates = new Map<string, unknown>();
// (and their files)
const fetched = new Set<string>();
function ask(to: URL, ahead = false): Asked {
  const stop = new AbortController();
  return Object.assign(stop, { promise: fetch(`${to.pathname}${to.search}${to.search ? "&" : "?"}__borgo=nav&__borgo_build=${build}${language?.version ? `&__borgo_i18n=${encodeURIComponent(language.version)}` : ""}${globalThis.__BORGO_OVERS__ && origin ? `&__borgo_from=${encodeURIComponent(origin)}` : ""}`, {
    headers: { "X-Borgo-Nav": "1", "X-Borgo-Tpl": [...templates.keys()].slice(-20).join(), ...(ahead ? { "X-Borgo-Prefetch": "1" } : {}) },
    signal: stop.signal,
  }).then((res) => {
    // (the page's components, asked for without waiting for the lines that name them)
    const href = res.headers.get("x-borgo-code");
    if (href && !fetched.has(href)) fetched.add(href), link({ rel: "modulepreload", href: file(href) });
    return res;
  }) });
}
// (what was asked for with another token was asked for by another visitor)
const nameOf = (to: URL) => `${csrf()} ${to.pathname}${to.search}${globalThis.__BORGO_OVERS__ && origin ? `\n${origin}` : ""}`;
// an address with an ending is a file's; and a build that has no entry of its own for a tab that began with a hydrated
// page draws none there
const isPage = (to: URL) => !!build && (own || runtime) && !isApi(to.pathname) && !/\.[^/]*$/.test(to.pathname);

// (`client`: an address the hydrated pages hold is theirs)
const prefetch = (to: URL, data: boolean) => {
  if (kinds.h?.has!(to.pathname)) return kinds.on !== kinds.h && kinds.h.prefetch(to, data);
  if (!data || !isPage(to)) return;
  if (globalThis.__BORGO_OVERS__) origin = from(to);
  askAhead(nameOf(to), () => ask(to, true));
  ready().catch(() => {});
};
const ready = async () => (own ??= ((await import(file(runtime as string))) as Entry).nav);

// ---------------------------------------------------------------- what is on screen first
// The first layout of a page's text is most of what a page costs a slow processor, and a document pays it in pieces: what
// the parser has read is on screen while the rest is still to be laid out. So here: what is new is cut in pieces, and those
// below the screen are not laid out until the first of the page is painted; then a few at a time. All of it is in the page
// from the start, and only its layout waits. (A browser without content-visibility lays it out at once, as before)
// (in letters: a piece, and what is laid out at a time)
const PIECE = 600;
const STEP = 2000;
// (what begins with text of its own is one piece, and so is a table: its rows cannot wait)
const of = <K extends keyof HTMLElement>(el: Element, name: K): HTMLElement[K] => Reflect.get(plain(el), name, el);
const cut = (el: Element): Element[] =>
  of(el, "textContent")!.length < PIECE || !of(el, "childElementCount") || el.localName === "table" || (of(el, "firstChild") as Text).wholeText?.trim() ? [el] : [...of(el, "children")].flatMap(cut);
const wait = (el: Element, is: string, high: string) => {
  const style = of(el, "style"), { getAttribute, removeAttribute } = plain(el);
  style.contentVisibility = is;
  style.containIntrinsicHeight = high;
  getAttribute.call(el, "style") || removeAttribute.call(el, "style");
};
// (and whatever goes wrong, all of it is there and the page goes on)
async function inSteps(drawn: MutationRecord[], scroll: () => void, seen: (Element | null)[]) {
  let rest: Element[] = [];
  const show = (el?: Element) => el && wait(el, "", "");
  const all = () => rest.splice(0).forEach(show);
  // (not while a view transition runs, whoever began it: WebKit's process ends where a page is cut under one. Nor in a
  // browser that cannot say so)
  try {
    if (document.querySelector(":active-view-transition")) drawn = [];
  } catch {
    drawn = [];
  }
  try {
    // (nor what the keyboard or the visitor is taken to, which must be there; nor what says itself how it is laid out)
    rest = [...new Set(drawn.flatMap((it) => [...it.addedNodes] as Element[]).filter((el) => el.localName && of(el, "isConnected")).flatMap(cut))].filter(
      (el) => of(el, "style") && !/content-visib|contain-intr/.test(of(el, "style").cssText) && !seen.some((one) => one && plain(el).contains.call(el, one)),
    );
    for (const el of rest) wait(el, "hidden", "200px");
  } catch {
    all();
  }
  scroll();
  // (it is printed whole)
  addEventListener("beforeprint", all);
  try {
    // (each look lays out what the one before it has shown)
    for (let is = 1; is; ) {
      is = 0;
      // (what is not drawn at all has no box; what waits may have one of no width)
      const at = rest.map((el) => plain(el).getClientRects.call(el)[0]);
      rest = rest.filter((el, i) => !(at[i] && at[i].top < innerHeight && at[i].bottom >= 0 && (show(el), (is = 1))));
    }
    while (rest[0]) {
      // (a tab nobody sees has no frames)
      await new Promise((done) => (requestAnimationFrame(() => setTimeout(done)), setTimeout(done, 200)));
      for (let size = 0; rest[0] && size < STEP; show(rest.shift())) size += of(rest[0], "textContent")!.length;
    }
  } finally {
    removeEventListener("beforeprint", all);
    all();
  }
}

// ---------------------------------------------------------------- a navigation
// `say`: a reading after a mutation, which nobody asked for. It changes the page or changes nothing, and says whether the
// page has to be loaded for it. `idle`: and nothing on it is the visitor's
type Say = (load: boolean) => void;
async function visit(to: URL, push: Push, keep = false, hops = 0, arriving?: string, back = false, say?: Say, idle?: boolean): Promise<void> {
  const seq = newest();
  const current = () => seq === tab.seq;
  const browser = (why: string) => {
    if (!say && current()) away(to.href, push, why);
  };
  const hydrated = (by: Pages) => {
    asking(to.pathname + to.search, by.stop!);
    return by.visit(to, push, keep, hops + 1, arriving, back) as Promise<void>;
  };
  if (hops > 9 || !isPage(to)) return browser("address");
  // (from a hydrated page it is one that is not theirs)
  if (kinds.on !== kinds.h && kinds.h?.has!(to.pathname)) return hydrated(kinds.h);
  // A page that is shown over this one: by a click or navigate(), or by a step to the entry that was pushed for it. (Its
  // own way back to this page is that step, with all that was here)
  if (globalThis.__BORGO_OVERS__) {
    if (over && push === true && !to.hash && to.pathname + to.search === tab.url && stepOut()) return;
    await coming;
    if (!current()) return;
    origin = push === true || stands() ? from(to) : undefined;
  }
  const ahead = takeAhead(nameOf(to));
  // NO PAGE BY DATA IS THE SLOWER ONE: the file of its components may still be to come, after its answer, and a document is on
  // screen without its own. So it is a page this tab has shown, or that was come to a moment before it was clicked, or that
  // a step through history leads back to; any other is loaded
  if (!(globalThis.__BORGO_OVERS__ && origin) && !kinds.d!.has(to.pathname) && push && !keep && !(performance.now() - ahead?.time! > HEAD_START)) {
    ahead?.abort();
    return browser("cold");
  }
  const asked = (ahead as Asked | undefined) ?? ask(to);
  if (globalThis.__BORGO_OVERS__) asked.left = origin;
  const readAt = ahead?.time ?? performance.now();
  asking(to.pathname + to.search, () => asked.abort());
  let res: Response;
  const late = say && setTimeout(() => asked.abort(), 15_000);
  try {
    [res] = await Promise.all([asked.promise, ready()]);
  } catch {
    // (the page is read again, and the server is not there: it stays as it is)
    return keep ? console.warn("borgo: the page could not be read again, and stays as it was") : browser("network");
  } finally {
    clearTimeout(late);
  }
  if (!current()) return void res.body?.cancel().catch(() => {});
  if (res.redirected) {
    // (the front's own word on how the address is written: a slash more or less, and nothing else)
    const { pathname } = new URL(res.url);
    if (pathname.replace(/\/$/, "") !== to.pathname.replace(/\/$/, "")) return browser("answer");
    to = new URL(to.href);
    to.pathname = pathname;
  }
  if (!res.body || (say && !res.ok) || !res.headers.get("content-type")?.startsWith("application/x-borgo-nav")) return browser("answer");

  // the page has taken its place in history
  let taken = false;
  let entries: Js | undefined;
  let saved: string | null = null;
  let stood = "";
  let moved = false;
  let turned = false;
  let laid: Promise<void> | undefined;
  const drawn = new MutationObserver(() => {});
  const stand = () => `${scrollX},${scrollY}`;
  await new Promise<void>((done) => {
    const load = async (reason: string) => {
      if (asked.signal.aborted) return;
      if (globalThis.__BORGO_OVERS__ && asked.over && !say) {
        // (a part of what is over the page will not come: the address is its own, and so is the document of it)
        if (over === asked.over && !left) reload("over");
      } else if (say) {
        // (a part of it will not come: it is as old as before)
        if (globalThis.__BORGO_OVERS__ && asked.over) asked.over.stale = performance.now();
        else if (taken) stale = performance.now();
        say(reason !== "error");
      }
      else if (taken) {
        // a part of the page on screen will not come: the document has it. Not while the visitor is on the way to
        // another page; if they stay after all, then
        broken = reason;
        done();
        await tab.going;
        if (broken && live === asked && !left) reload(broken);
      } else if (current() && reason === "hydrate" && client) {
        // the page is hydrated: what does that is asked for the first time a tab comes to one
        try {
          if (!kinds.h) await import(file(client));
        } catch {}
        if (current()) kinds.h?.has!(to.pathname) ? await hydrated(kinds.h) : browser(reason);
      } else browser(reason);
      done();
    };
    if (globalThis.__BORGO_OVERS__) reading({ opens: asked.left, under: keep });
    void navigate(own![2](), res.body!, {
      build,
      csp: mine("__BORGO_CSP__" as never),
      held: templates,
      csrf,
      sheets: globalThis.__BORGO_ENTRIES__ !== false ? sheets : undefined,
      signal: asked.signal,
      islands: islands || undefined,
      whole: kinds.on === kinds.h,
      still: say && !idle,
      who: res.headers.get("x-borgo-who"),
      load,
      go(address: string) {
        const dest = redirectUrl(address);
        if (current() && !say) {
          if (!dest) browser("url");
          else {
            // a redirect that names no fragment keeps the one asked for
            dest.hash ||= to.hash;
            if (dest.origin !== location.origin) away(dest.href, push, "elsewhere");
            else {
              // (a step through history has its address already: it is put right)
              if (!push && arriving && !taken) readdress(dest.pathname + dest.search + dest.hash, arriving);
              // the page on screen, or one drawn already, is sent elsewhere: another page, which takes its entry
              else if (!push || taken) push = "replace";
              return void pages.visit(dest, push, keep, hops + 1, arriving, back).then(done as () => void);
            }
          }
        }
        done();
      },
      // (as between hydrated pages: both asked for it, and it is another page - mount.ts, transitionWanted)
      around: ({ vt }: { vt?: true }, put: () => void) =>
        vt && kinds.v && !keep && to.pathname + to.search !== tab.url && transitionsAvailable()
          ? new Promise<void>((done, no) => commitInTransition(() => {
              try {
                put();
                done();
              } catch (e) {
                no(e);
              }
            }, (run) => run(), push === "replace" ? push : back ? "back" : "forward"))
          : put(),
      // (the address of what stands there now, and the one it is going to have, where they are two)
      at(head: object) {
        const was = globalThis.__BORGO_OVERS__ && "over" in head ? over?.url : tab.url;
        const url = to.pathname + to.search;
        return was && was !== url && [was, url];
      },
      // the page is checked and is drawn next, in this same task: all that it reads of the tab is put in its place
      before({ head = {}, i18n = null, vt, js }: { head?: Head; i18n?: Language | null; vt?: true; js?: Js }) {
        if (globalThis.__BORGO_OVERS__ && arguments[0].over) {
          // the page under it stays: its entries, its scroll, its title, and what is still to come of it
          const url = to.pathname + to.search;
          takeEntry(push, url + to.hash, arriving, { __borgo_over: tab.url, __borgo_up: (stands()?.__borgo_up ?? 0) + +(push === true) });
          landed(tab.url);
          moved = over?.url !== url;
          if (moved) overs!.before();
          over?.by.abort();
          taken = true;
          over = asked.over = { url, by: asked, readAt };
          // (what a mutation waits for: data read since, here too)
          if (stale <= kinds.f!.readAt) kinds.f = { ...kinds.f!, readAt };
          speak(i18n);
          if (i18n) messagesHere().textContent = JSON.stringify(language);
          return own![2]();
        }
        if (globalThis.__BORGO_OVERS__ && over && !keep) dropOver(), overs!.closed();
        if (push && !keep && !to.hash && !vt) drawn.observe(place, { childList: true, subtree: true });
        if (globalThis.__BORGO_ENTRIES__ !== false) leave((entries = js));
        kinds.v = vt;
        kinds.d!.add(to.pathname);
        kinds.r = roads;
        const from = kinds.on !== pages && kinds.on!.quit!();
        if (from) enterTab(from[0]);
        const address = to.pathname + to.search;
        takeEntry(push, address + to.hash, arriving);
        moved = address !== tab.url;
        // (as mount.ts has it: a query that was replaced, or stepped back to, is the page the visitor is in)
        turned = moved && !to.hash && (push === true || to.pathname !== tab.url.split("?")[0]);
        landed(address);
        kinds.f = { key: address, url: address, readAt, stale: 0 };
        live?.abort();
        live = asked;
        // (and not before: what fails until here has no page on screen yet, and its address is loaded)
        taken = true;
        broken = "";
        document.body.style.overflowAnchor = "";
        // what the document says to every page stands in the page, and stays when it goes
        for (const el of document.querySelectorAll('script[type="application/json"][id^="borgo-"]')) document.head.appendChild(el);
        speak(i18n);
        if (i18n) messagesHere().textContent = JSON.stringify(language);
        const tags = <T extends "meta" | "link">(name: T, all: Record<string, string>[] = []) => all.map((one) => [name, Object.entries(one)] as const);
        writeHead(head.title ?? title, langOf(head.lang), [...tags("meta", head.meta), ...tags("link", head.links)], head.ld ?? []);
        if (from) {
          from[1]();
          kinds.on = pages;
        }
        // (nor has a document of islands alone the root the page is drawn in)
        if (!own![2]().tops?.r) own![2]().begin(place);
        tell();
        return own![2]();
      },
      shown() {
        // (nothing is asked for that a later one has to give up: what is still to come is this page's)
        stopWith(null);
        if (globalThis.__BORGO_OVERS__ && asked.over) {
          if (moved) overs!.opened((arguments as unknown as [unknown, Node[]])[1]), noteView(to);
          tell();
          return done();
        }
        saved = push || keep ? null : savedScroll(tab.key);
        laid = inSteps(drawn.takeRecords(), () => keep || scrollToPage(push, to.hash, tab.key), [document.activeElement, headOf(place)]).catch(reportError);
        drawn.disconnect();
        stood = stand();
        // (a part that comes above what is on screen would move the page, and pass for the visitor's doing)
        if (saved && saved !== stood) document.body.style.overflowAnchor = "none";
        if (turned) arrive(place);
        attachTab(pages);
        if (moved) noteView(to);
        done();
      },
    }).then(async () => {
      await laid;
      // every part is there: the page is as long as it was when it was left
      // (asked first: it is what lays the last part out, while nothing may be moved for it)
      const still = stood === stand();
      if (taken && live === asked && !broken) {
        document.body.style.overflowAnchor = "";
        if (globalThis.__BORGO_ENTRIES__ !== false) void enter(entries);
        if (!keep && still) push ? scrollToPage(push, to.hash, tab.key) : restoreScroll(saved);
      }
      done();
    });
  });
}

// what the files of the page know of the tab, each with a copy of its own where the build makes two of them: the entries of
// server pages (boundary.ts, tellPage) and the islands' (boundaries.ts, islandsShownLater)
const door = (name: "__bl" | "__bi") => mine(name as never) as ((...said: unknown[]) => void) | undefined;
const tell = () => {
  if (language) door("__bl")?.(language), door("__bi")?.(undefined, language);
};
const waited = async () => {
  while (tab.going) await tab.going;
};
let stale = 0;
const roads: NonNullable<Kinds["r"]> = {
  // (whoever calls it may have changed what was fetched ahead: a sign-out, above all)
  navigate(to: URL, replace: boolean) {
    dropAhead();
    return go(to, replace ? "replace" : true);
  },
  // the page on screen is read again, once what the visitor asked for has come
  async revalidate() {
    await waited();
    dropAhead();
    if (globalThis.__BORGO_OVERS__ && over) live ? await visit(under(), false, true) : (stale = performance.now());
    await visit(new URL(location.href), false, true);
  },
  // (after a mutation: HeldPages, internal.ts. The page is known by its address, as every server page is; what is on its
  // way was asked for before, and is read once more)
  patterns: () =>
    globalThis.__BORGO_OVERS__ && over
      ? [tab.url, over.url].map((one) => "=" + safeDecode(one.split("?")[0]!))
      : ["=" + safeDecode(tab.url.split("?")[0]!)],
  drop(old) {
    dropAhead();
    const now = old(roads.patterns()[0]!, kinds.f?.key) || tab.going;
    if (now) stale = performance.now();
    // (the front does not tell two addresses apart, and says of both that they are old: invalidate.go, stalePages)
    if (globalThis.__BORGO_OVERS__ && over && (now || over.stale)) return !!(over.stale = performance.now());
    return stale > (kinds.f?.readAt ?? 0);
  },
  async read(idle) {
    await waited();
    let load = false;
    if (stale > (kinds.f?.readAt ?? 0) && !(globalThis.__BORGO_OVERS__ && over && !live)) await visit(globalThis.__BORGO_OVERS__ ? under() : new URL(location.href), false, true, 0, undefined, false, (it) => (load = it), idle);
    if (globalThis.__BORGO_OVERS__ && !load && !tab.going && over?.stale) await visit(new URL(location.href), false, true, 0, undefined, false, (it) => (load = it), idle);
    return tab.going ? roads.read(idle) : load;
  },
};

const pages: Pages = {
  // (whatever goes wrong on the way, a link leads somewhere. The number is the one it has just taken)
  visit(to, push, ...more) {
    const work = visit(to, push, ...more);
    const seq = tab.seq;
    return work.catch(() => seq === tab.seq && away(to.href, push, "error"));
  },
  prefetch,
  stop: newest,
  quit(): [Stand, () => void] {
    live?.abort();
    live = undefined;
    kinds.r = null;
    if (globalThis.__BORGO_ENTRIES__ !== false) leave();
    if (globalThis.__BORGO_OVERS__ && over) dropOver(), overs!.closed();
    return [leaveTab(), () => clear(own![2]())];
  },
};

if (globalThis.__BORGO_OVERS__)
  // a step back to the page, which is as it was
  pages.close = () => {
    if (!over) return;
    dropOver();
    try {
      uncover(own![2]());
      overs!.closed(true);
      if (stale > (kinds.f?.readAt ?? 0)) roads.again ? roads.again() : void visit(under(), false, true, 0, undefined, false, () => {}, true);
    } catch {
      reload("over");
    }
  };

// `of`: what the entry of the server page this tab began with exports; none in a tab that began with a hydrated page
export function start(of?: Entry["nav"]): Pages {
  if (kinds.n) return pages;
  kinds.n = pages;
  // Another visitor, in another tab or window: nobody signs out without going there. What was fetched ahead is dropped,
  // for both kinds of page
  const drop = () => {
    dropAhead();
    kinds.h?.drop!();
  };
  addEventListener("blur", drop);
  addEventListener(CHANGED, () => dropAhead());
  document.addEventListener("visibilitychange", drop);
  // the browser goes, and may come back to this very page: what was on its way is not taken up then, and a page that had
  // broken off is loaded again
  addEventListener("pagehide", () => void (newest(), drop()));
  const stays = () => {
    left = false;
    if (broken) reload(broken);
  };
  addEventListener("pageshow", (event: PageTransitionEvent) => event.persisted && stays());
  // Firefox breaks off what is open as soon as the visitor starts to leave: the page is not loaded again over where they
  // go. A download is no leaving, and says the same: later, then
  addEventListener("beforeunload", () => {
    left = true;
    setTimeout(stays, 10_000);
  });
  if (of) {
    own = of;
    kinds.d!.add(location.pathname);
    openTab();
    kinds.on = pages;
    kinds.v = !!animates;
    kinds.r = roads;
    kinds.f = { key: "", url: tab.url, readAt: 0, stale: 0 };
    if (!scrollX && !scrollY) replayScroll();
    attachTab(pages);
    tell();
  }
  return pages;
}

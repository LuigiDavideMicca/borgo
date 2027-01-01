// The browser half of a page that ships no bundle: when its islands are taken
// over, and nothing of React, which is another file (islands-react.ts) and
// comes when the first of them wants it. runtime.ts hands it on, which is
// where the entry finds it.
import type { I18nPayload } from "./i18n";
import { eachIsland, readIslandTable, type IslandRow } from "./island-table";

// what the file with React in it says once it is here
export type IslandsReact = {
  // one island: over what the server drew in a document, or in place of what a navigation by data drew
  start: (el: Element, row: IslandRow, drawn: boolean) => { unmount: () => void };
  // the language of the page a navigation came to
  language: (said: I18nPayload) => void;
};

export type MountIslandsOptions = {
  // the app's islands of React, by name
  names: Record<string, unknown>;
  load: () => Promise<{ react: IslandsReact }>;
};

// What asks again: with nothing, for the islands shown later; and in an app that navigates by data an element an answer
// drew, with its row; which elements are about to leave; or the language of the page that comes
export type AskIslands = (el?: Element | ((at: Element) => boolean | void), language?: I18nPayload, row?: IslandRow) => void;

// Takes over every <Island> the server drew on a page that ships no page
// bundle: a marker with the page's key and a row in its table, both read here
// and now, before anything is asked for. React is downloaded with the first
// island that is to live: at once, when the browser is idle, or as one of
// client="visible" comes within half a screen of the window
export function mountIslands({ names, load }: MountIslandsOptions): AskIslands {
  const own = (name: string) => Object.hasOwn(self, name);
  // On a page React hydrates whole borgo writes no table, and what says to be one there is not read; nor is it in a
  // page this file was loaded into by a navigation, which says so (navigation-client.js). (__BORGO_ROUTE__ is a
  // variable of such a page's own script; an element with that id is not one)
  const page = own("__BORGO_ROUTE__") || own("__bq") ? null : readIslandTable(document);
  const met = new WeakSet<Element>();
  const drawn = new WeakMap<Element, IslandRow>();
  const roots = new Map<Element, { unmount: () => void }>();
  // those that are to live, and wait for React
  const wanted = new Map<Element, IslandRow>();
  let react: IslandsReact | undefined;
  let coming: Promise<void> | undefined;
  let failed = false;
  // (asked for while a download was on its way: if that one fails there is one more, or who came near then would wait for
  // something else to happen)
  let again = false;
  let spoken: I18nPayload | undefined;

  const start = () => {
    for (const [el, row] of wanted) {
      wanted.delete(el);
      if (left(el, row)) continue;
      // (thrown in here it would be a rejection, and the end of the others)
      try {
        const root = react!.start(el, row, drawn.has(el));
        if (globalThis.__BORGO_NAVIGATION__) roots.set(el, root);
      } catch (error) {
        reportError(error);
      }
    }
  };
  // One that is out of the page is taken over where it is: it was matched to its row while it was in the page. In an app
  // that navigates by data it may have gone with its page, and nobody would end it: it waits, and is taken over if it
  // comes back, once it is on the screen
  const left = (el: Element, row: IslandRow) => globalThis.__BORGO_NAVIGATION__ && !el.isConnected && (seen(el, "0%", () => mount(el, row)), met.delete(el));
  // a download that fails is said, once, and asked for again by the next island that wants it, or when the network is
  // back: what the server drew stays
  const fetch = () => {
    again = !!coming;
    coming ??= load().then(
      (file) => {
        react = file.react;
        if (spoken) react.language(spoken);
        start();
      },
      (error) => {
        coming = undefined;
        if (!failed) {
          failed = true;
          addEventListener("online", () => wanted.size && fetch());
          // (a second later: Firefox and WebKit end the downloads of a page that is being left as ones that failed)
          setTimeout(() => reportError(new Error("borgo: the islands of this page could not be loaded: no network, or a deploy took their files (docs/deploy.md)", { cause: error })), 1000);
        }
        if (again) fetch();
      },
    );
  };
  const want = (el: Element, row: IslandRow) => {
    if (left(el, row)) return;
    wanted.set(el, row);
    if (react) start();
    else fetch();
  };
  const seen = (el: Element, rootMargin: string, then: () => void) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        then();
      },
      { rootMargin },
    );
    observer.observe(el);
  };
  const mount = (el: Element, row: IslandRow) => {
    if (met.has(el) || !Object.hasOwn(names, row[0])) return;
    met.add(el);
    const now = () => want(el, row);
    if (row[1] === "visible") {
      if (!react) seen(el, "50%", fetch);
      seen(el, "0%", now);
    } else if (row[1] !== "idle") now();
    // (Safari has no requestIdleCallback)
    else if (typeof requestIdleCallback === "function") requestIdleCallback(now, { timeout: 2_000 });
    else setTimeout(now, 200);
  };
  const look = () => {
    if (page) eachIsland(document, page, names, mount);
    // (asked of the prototype: an element of the page may have the method's name)
    if (globalThis.__BORGO_NAVIGATION__) Document.prototype.querySelectorAll.call(document, "[data-borgo-island]").forEach((el) => drawn.has(el) && mount(el, drawn.get(el)!));
  };
  look();
  return (el, language, row) => {
    if (globalThis.__BORGO_NAVIGATION__) {
      if (language) return react ? react.language(language) : void (spoken = language);
      if (typeof el === "function") {
        for (const at of wanted.keys()) if (el(at)) wanted.delete(at);
        for (const [at, root] of roots) if (el(at)) roots.delete(at), root.unmount();
        return;
      }
      if (el) return void (row && drawn.set(el, row));
    }
    look();
  };
}

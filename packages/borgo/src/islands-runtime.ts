// The browser half of a page that ships no bundle: its islands, and nothing of
// the navigation. runtime.ts hands it on, which is where the entry finds it.
import type { createElement as CreateElement } from "react";
import type { hydrateRoot as HydrateRoot } from "react-dom/client";
import { withCsrf, withI18n, withSite } from "./internal";
import { islandsIn, readIslandTable, type IslandRow } from "./island-table";
import { csrfToken, pageLanguage, pageSite } from "./page-state";

export type MountIslandsOptions = {
  createElement: typeof CreateElement;
  hydrateRoot: typeof HydrateRoot;
  islands: Record<string, import("react").ComponentType<any>>;
  // hands over the elements navigations by data drew, each with its row: an answer has no document to end with a table
  given?: (mount: (el: Element, row: IslandRow) => void) => void;
};

// Hydrates every <Island> the server drew on a page that ships no page bundle:
// a marker with the page's key and a row in its table. client="visible" waits
// for the viewport. What it returns looks again, for those shown later.
export function mountIslands({ createElement, hydrateRoot, islands, given }: MountIslandsOptions): () => void {
  const own = (name: string) => Object.hasOwn(self, name);
  // On a page React hydrates whole borgo writes no table, and what says to be one there is not read; nor is it in a
  // page this file was loaded into by a navigation, which says so (navigation-client.js). (__BORGO_ROUTE__ is a
  // variable of such a page's own script; an element with that id is not one)
  const page = own("__BORGO_ROUTE__") || own("__bq") ? null : readIslandTable(document);
  const met = new WeakSet<Element>();
  const mount = (el: Element, [name, client, props]: IslandRow) => {
    if (met.has(el) || !Object.hasOwn(islands, name)) return;
    met.add(el);
    const hydrate = () => hydrateRoot(el, withCsrf(withSite(withI18n(createElement(islands[name]!, props as object), pageLanguage()), pageSite()), csrfToken()));
    if (client !== "visible") return void hydrate();
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        hydrate();
      }
    });
    observer.observe(el);
  };
  const look = () => {
    if (page) for (const [el, row] of islandsIn(document, page, islands)) mount(el, row);
    given?.(mount);
  };
  look();
  return look;
}

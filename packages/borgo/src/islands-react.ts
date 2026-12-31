// The islands of a page that ships no bundle, once React is there: the file
// .borgo/islands-react.tsx, which islands-runtime.ts downloads when the first
// island of the page wants it.
import type { ComponentType, createElement as CreateElement } from "react";
import type { createRoot as CreateRoot, hydrateRoot as HydrateRoot } from "react-dom/client";
import { withCsrf, withI18n, withSite } from "./internal";
import type { IslandsReact } from "./islands-runtime";
import { csrfToken, pageLanguage, pageSite, setPageLanguage } from "./page-state";

export type IslandsReactOptions = {
  createElement: typeof CreateElement;
  hydrateRoot: typeof HydrateRoot;
  // in an app that navigates by data
  createRoot?: typeof CreateRoot;
  islands: Record<string, ComponentType<any>>;
  // BORGO_ENGINE=2: each island a root under the id scope the server rendered it in
  scoped?: boolean;
};

export function islandsReact({ createElement, hydrateRoot, createRoot, islands, scoped }: IslandsReactOptions): IslandsReact {
  return {
    start(el, [name, , props], drawn) {
      const tree = withCsrf(withSite(withI18n(createElement(islands[name]!, props as object), pageLanguage()), pageSite()), csrfToken());
      const id = el.getAttribute("data-borgo-iid") ?? "";
      // what an answer drew has no comment between two texts, and is drawn anew
      if (globalThis.__BORGO_NAVIGATION__ && drawn) {
        const root = createRoot!(el, { identifierPrefix: id });
        root.render(tree);
        return root;
      }
      // (i0, i1: the ids of a page react-dom/server rendered, which are no scope, and then React's own default)
      return scoped ? hydrateRoot(el, tree, { identifierPrefix: id.replace(/^i\d+$/, "") }) : hydrateRoot(el, tree);
    },
    language: setPageLanguage,
  };
}

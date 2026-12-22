// The browser half of a page that ships no bundle: its islands, and nothing of
// the navigation. runtime.ts hands it on, which is where the entry finds it.
import type { createElement as CreateElement } from "react";
import type { hydrateRoot as HydrateRoot } from "react-dom/client";
import { adoptChosenTheme, withCsrf, withI18n, withSite } from "./internal";
import { csrfToken, pageLanguage, pageSite, propsPathEnabled } from "./page-state";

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

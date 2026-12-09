import type { Head, HeadContext } from "borgo-framework";

// What every page's head owes a search engine and a shared link, beside its
// title: the description, the same two for a link's preview, and the page's
// canonical address - under BORGO_ORIGIN, which the layout's loader reads,
// never under the Host a request carried. `borgo check --strict` holds the
// site to it.
export function pageHead(title: string, description: string, { layouts }: HeadContext): Head {
  const frame = layouts[0] as { here?: string; origin?: string } | null;
  return {
    title,
    meta: [
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
    ],
    links: frame?.origin ? [{ rel: "canonical", href: frame.origin + (frame.here ?? "/") }] : [],
  };
}

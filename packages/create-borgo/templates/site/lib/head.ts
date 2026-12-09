import type { Head, HeadContext } from "borgo-framework";

// What every page's head owes a search engine and a shared link, beside its
// title: the description, the same two for a link's preview, and the page's
// canonical address - under BORGO_ORIGIN, which borgo hands to every head as
// `origin`, never under the Host a request carried. `borgo check --strict`
// holds the site to it.
export function pageHead(title: string, description: string, { layouts, origin }: HeadContext): Head {
  const frame = layouts[0] as { here?: string } | null;
  return {
    title,
    meta: [
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
    ],
    links: origin ? [{ rel: "canonical", href: origin + (frame?.here ?? "/") }] : [],
  };
}

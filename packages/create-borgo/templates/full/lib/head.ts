import type { Head } from "borgo-framework";

// The address people reach this app at: a scheme and a host. A constant of
// the app, never the Host a request carried - change it before the first
// deploy, to https://your-domain.
export const ORIGIN = "http://localhost:3000";

// What every page's head owes a crawler and a shared link, beside its title:
// its canonical address, and a title and a picture for the link's preview
// (public/preview.png - replace it with your own, 1200 by 630).
// `bunx borgo check --strict` holds every page to it.
export function pageHead(title: string, path: string, description?: string): Head {
  return {
    title,
    meta: [
      ...(description ? [{ name: "description", content: description }] : []),
      { property: "og:title", content: title },
      { property: "og:image", content: `${ORIGIN}/preview.png` },
    ],
    links: [{ rel: "canonical", href: ORIGIN + path }],
  };
}

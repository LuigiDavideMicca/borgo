import type { Head, HeadContext } from "borgo-framework";

// What every page's head owes a crawler and a shared link, beside its title:
// its canonical address, and a title and a picture for the link's preview
// (public/preview.png - replace it with your own, 1200 by 630).
// `bunx borgo check --strict` holds every page to it.
//
// The two addresses are written under `origin`: BORGO_ORIGIN, a scheme and a
// host, set where the app runs - .env on this machine, the deployment's own
// environment on the server - and handed to every head by borgo. Never the
// Host a request carried, which is whatever the client wrote. With no
// BORGO_ORIGIN there is no address to write them under, and they are left out.
export function pageHead(title: string, path: string, description?: string) {
  return (_props: unknown, { origin }: HeadContext): Head => ({
    title,
    meta: [
      ...(description ? [{ name: "description", content: description }] : []),
      { property: "og:title", content: title },
      ...(origin ? [{ property: "og:image", content: `${origin}/preview.png` }] : []),
    ],
    links: origin ? [{ rel: "canonical", href: origin + path }] : [],
  });
}

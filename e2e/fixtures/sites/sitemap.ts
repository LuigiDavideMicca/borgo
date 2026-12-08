import { defineSitemap } from "borgo-framework";

// each site names its own pages, under its own origin
export const sitemap = defineSitemap({
  routes: false,
  entries: ({ site }) => [
    { path: "/" },
    ...(site!.id === "family" ? [{ path: "/react" }] : []),
    { path: "/docs/intro" },
  ],
});

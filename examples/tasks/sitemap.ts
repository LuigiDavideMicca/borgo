import { defineSitemap } from "borgo-framework";

// every page without a param but those behind a sign-in, under i18n.ts's
// origin, and the guide pages, in the languages each is written in.
// e2e/sitemap.e2e.ts reads it through the front and in the export
export const sitemap = defineSitemap({
  exclude: ["/account", "/attach", "/walk", "/where", "/where-cached", "/login", "/register"],
  entries: () => [
    { path: "/guide/start", lastModified: "2026-12-07", changeFrequency: "monthly" },
    { path: "/guide/install", languages: ["en"], lastModified: "2026-12-01" },
  ],
  revalidate: "manual",
  tags: ["guide"],
});

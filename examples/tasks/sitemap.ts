import { content, defineSitemap } from "borgo-framework";

// every page without a param but those behind a sign-in, under i18n.ts's
// origin, the guide pages, in the languages each is written in, and the
// posts of content.ts's blog in theirs.
// e2e/sitemap.e2e.ts reads it through the front and in the export
export const sitemap = defineSitemap({
  exclude: ["/account", "/attach", "/walk", "/where", "/where-cached", "/login", "/register"],
  entries: () => [
    { path: "/guide/start", lastModified: "2026-12-07", changeFrequency: "monthly" },
    { path: "/guide/install", languages: ["en"], lastModified: "2026-12-01" },
    ...content.sitemap("blog"),
  ],
  revalidate: "manual",
  tags: ["guide"],
});

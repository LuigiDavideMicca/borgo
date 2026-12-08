import { content, defineFeeds } from "borgo-framework";
import { i18n } from "./i18n";

// the guide's feed in each language, linked from the head of every page in
// that language, and a feed of changes in none. e2e/sitemap.e2e.ts reads them.
// The blog's, from content.ts, is linked from no head: e2e/content.e2e.ts reads it
const guide = [
  { slug: "start", date: "2026-12-07T09:00:00Z", title: { en: "Getting started", it: "Per cominciare" } },
  { slug: "install", date: "2026-12-01T09:00:00Z", title: { en: "Installing" } },
];

export const feeds = defineFeeds({
  feeds: [
    {
      path: "/[lang]/guide/feed.xml",
      title: ({ lang }) => (lang === "it" ? "La guida" : "The guide"),
      items: ({ lang = "en" }) =>
        guide.flatMap((page) => {
          const title = page.title[lang as keyof typeof page.title];
          return title ? [{ title, url: i18n.href(lang as "en" | "it", "/guide/[...slug]", { slug: [page.slug] }), date: page.date }] : [];
        }),
      revalidate: "manual",
      tags: ["guide"],
    },
    {
      path: "/[lang]/blog/feed.xml",
      format: "atom",
      title: ({ lang }) => (lang === "it" ? "Il blog" : "The blog"),
      author: "The tasks example",
      head: false,
      items: ({ lang }) => content.feed("blog", { lang }),
    },
    {
      path: "/changes.xml",
      format: "atom",
      title: "What changed",
      author: "The tasks example",
      items: () => [{ title: "A sitemap & feeds", url: "/en/guide/start", date: "2026-12-07T09:00:00Z", summary: "<sitemap.xml>, robots.txt and two feeds" }],
    },
  ],
});

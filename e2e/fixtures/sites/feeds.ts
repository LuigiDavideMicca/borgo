import { defineFeeds } from "borgo-framework";
import type { SiteData } from "@/sites";

export const feeds = defineFeeds({
  feeds: [
    {
      path: "/changelog/feed.xml",
      format: "atom",
      title: ({ site }) => `${(site!.data as SiteData).pkg} releases`,
      author: { name: "Luigi Micca" },
      items: ({ site }) => [{ title: `${(site!.data as SiteData).pkg} 0.5.0`, url: "/changelog", date: "2026-12-01" }],
    },
  ],
});

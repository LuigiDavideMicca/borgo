import { defineFeeds } from "borgo-framework";

export const feeds = defineFeeds({
  feeds: [
    {
      path: "/news.xml",
      revalidate: 300,
      title: ({ tenant }) => `${tenant.data.name} news`,
      description: ({ tenant }) => `of ${tenant.id}`,
      items: async ({ tenant, api }) => [{ title: `${tenant.id} ${(await api("GET /api/who")).tenant}`, url: "/news", date: "2026-12-01" }],
    },
  ],
});

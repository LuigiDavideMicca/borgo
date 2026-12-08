import { defineFeeds } from "borgo-framework";
import { SITE, posts } from "@/lib/content";

// The blog as a feed a reader can follow, linked from the head of every
// page: /feed.xml, Atom, the newest post first.
export const feeds = defineFeeds({
  feeds: [
    {
      path: "/feed.xml",
      format: "atom",
      title: SITE.name,
      description: SITE.description,
      link: "/blog",
      author: { name: SITE.author },
      items: () =>
        posts.map((post) => ({
          title: post.title,
          url: `/blog/${post.slug}`,
          date: post.date,
          summary: post.summary,
        })),
      revalidate: 3600,
    },
  ],
});

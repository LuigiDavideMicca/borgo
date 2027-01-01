import { defineFeeds } from "borgo-framework";
import { releases } from "@/lib/releases";
import { AUTHOR, AUTHOR_SITE } from "@/lib/site";

// The releases, as a feed a reader can follow: the same entries as
// /changelog, cut from packages/borgo/CHANGELOG.md by lib/releases.ts.
export const feeds = defineFeeds({
  feeds: [
    {
      path: "/releases.xml",
      format: "atom",
      title: "borgo releases",
      description: "Every release of borgo, a React framework with a Go server inside",
      link: "/changelog",
      author: { name: AUTHOR, url: AUTHOR_SITE },
      items: () =>
        releases()
          .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
          .map((r) => ({
            title: `borgo ${r.version}`,
            url: r.url,
            date: r.date,
            content: r.html,
            // the name a feed reader knows the entry by: it must never change,
            // wherever the site is served from, so it is written out
            id: `tag:borgo.luigimicca.com,${r.date.slice(0, 4)}:v${r.version}`,
          })),
      revalidate: 86400,
    },
  ],
});

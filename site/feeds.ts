import { defineFeeds } from "borgo-framework";
import { AUTHOR, AUTHOR_SITE, SITE } from "@/lib/site";

// The releases, as a feed a reader can follow: the same entries as
// /changelog, which reads them from packages/borgo/CHANGELOG.md at build time.
export const feeds = defineFeeds({
  origin: SITE,
  feeds: [
    {
      path: "/releases.xml",
      format: "atom",
      title: "borgo releases",
      description: "Every release of borgo, the self-hosted React framework",
      link: "/changelog",
      author: { name: AUTHOR, url: AUTHOR_SITE },
      items: async () => {
        const { releases } = await import("@/content.gen");
        return releases
          .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
          .map((r) => ({
            title: `borgo ${r.version}`,
            url: r.url,
            date: r.date,
            content: r.html,
            id: `tag:borgo.luigimicca.com,${r.date.slice(0, 4)}:v${r.version}`,
          }));
      },
      revalidate: 86400,
    },
  ],
});

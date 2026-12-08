import { defineSitemap } from "borgo-framework";
import { SITE } from "@/lib/site";

// Every page without a param comes from the route table on its own; what is
// added here is the docs, one address per page of ../docs, and the weight of
// each. The error pages have no address, so they are not in it.
export const sitemap = defineSitemap({
  origin: SITE,
  entries: async () => {
    const { docs } = await import("@/content.gen");
    return [
      { path: "/", priority: 1 },
      { path: "/docs", priority: 0.9 },
      ...docs.map((d) => ({ path: `/docs/${d.slug}`, priority: d.slug === "getting-started" ? 0.9 : 0.7 })),
    ];
  },
  // the content only changes with a deploy
  revalidate: 86400,
});

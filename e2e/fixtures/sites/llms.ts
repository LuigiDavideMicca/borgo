import { defineLlms } from "borgo-framework";
import type { SiteData } from "@/sites";

// one llms.txt per site, where a proxy used to rewrite /llms.txt per host
export const llms = defineLlms({
  title: ({ site }) => (site!.data as SiteData).brand,
  summary: ({ site }) => `State that remembers, for ${(site!.data as SiteData).name}.`,
  sections: ({ site }) => [{ title: "Docs", links: [{ title: `${(site!.data as SiteData).name} intro`, url: "/docs/intro" }] }],
});

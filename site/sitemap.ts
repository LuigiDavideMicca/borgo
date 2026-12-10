import { content, defineSitemap } from "borgo-framework";

// Every page without a param comes from the route table on its own; what is
// added here is the docs, one address per page of ../docs, and the weight of
// each. The error pages have no address, so they are not in it. The origin is
// BORGO_ORIGIN, set where the site runs.
export const sitemap = defineSitemap({
  entries: () => [
    { path: "/", priority: 1 },
    { path: "/docs", priority: 0.9 },
    ...content.sitemap("docs").map((entry) => ({ ...entry, priority: entry.path === "/docs/getting-started" ? 0.9 : 0.7 })),
  ],
  // the content only changes with a deploy
  revalidate: 86400,
  // served at /<key>.txt: what lets `borgo indexnow`, run after a deploy,
  // tell the search engines which addresses changed. Not a secret
  indexNow: { key: "2888e4d80c612ed46e5c05d778f101e4" },
});

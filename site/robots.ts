import { defineRobots } from "borgo-framework";

// everything is public but /_vitals, where the visitors' browsers post their
// web vitals: a crawler that reads the address in the script asks it with a
// GET and is answered 405, which Search Console lists as a page in error. The
// sitemap of sitemap.ts is named under its origin
export const robots = defineRobots({
  rules: { userAgent: "*", allow: "/", disallow: "/_vitals" },
});

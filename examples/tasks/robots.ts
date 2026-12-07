import { defineRobots } from "borgo-framework";

// /robots.txt, with the sitemap of sitemap.ts named under its origin.
// BORGO_NOINDEX still answers before it: e2e/noindex.e2e.ts
export const robots = defineRobots({
  rules: [
    { userAgent: "*", allow: "/", disallow: ["/account", "/api/"] },
    { userAgent: "GPTBot", disallow: "/" },
  ],
});

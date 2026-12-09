import { defineRobots } from "borgo-framework";

// Everything is public. The sitemap of sitemap.ts is named on its own,
// under BORGO_ORIGIN.
export const robots = defineRobots({
  rules: { userAgent: "*", allow: "/" },
});

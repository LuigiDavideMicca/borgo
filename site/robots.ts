import { defineRobots } from "borgo-framework";

// everything is public; the sitemap of sitemap.ts is named under its origin
export const robots = defineRobots({
  rules: { userAgent: "*", allow: "/" },
});

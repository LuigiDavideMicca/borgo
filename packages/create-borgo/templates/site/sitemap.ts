import { defineSitemap } from "borgo-framework";
import { posts } from "@/lib/content";

// Every page without a param is listed on its own: /, /about, /blog. What is
// added here is one address per post. Written under BORGO_ORIGIN, the
// site's address, never under the Host a request carried.
export const sitemap = defineSitemap({
  entries: () => [
    { path: "/", priority: 1 },
    ...posts.map((post) => ({ path: `/blog/${post.slug}`, lastModified: post.date, priority: 0.7 })),
  ],
  // the content changes with a deploy, and a deploy starts a new cache
  revalidate: 3600,
});

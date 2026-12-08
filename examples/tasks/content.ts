import { defineContent, type CollectionsOf } from "borgo-framework";
import { z } from "zod";

// the blog: content/blog/<lang>/<slug>.md, the frontmatter checked by zod at
// build, rendered once and read by pages/[lang]/blog. e2e/content.e2e.ts
// holds what the pages, the search index and the export make of it
export const content = defineContent({
  collections: {
    blog: {
      dir: "content/blog",
      schema: z.object({
        title: z.string(),
        description: z.string().optional(),
        date: z.iso.date(),
        tags: z.array(z.string()).default([]),
      }),
      url: "/blog/[slug]",
      languages: true,
      search: true,
      sort: (a, b) => b.data.date.localeCompare(a.data.date),
    },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}

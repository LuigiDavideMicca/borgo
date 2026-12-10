import { content } from "borgo-framework";

// docs/README.md lists the pages in reading order but as one flat table, so
// the sidebar's groups are cut here: a group starts at the named page and
// runs, in the collection's order (content.ts), until the next start.
const GROUP_STARTS: Record<string, string> = {
  "getting-started": "Start here",
  "pages-and-routing": "Pages and data",
  "auth-and-sessions": "Access and state",
  "dev-experience": "Development",
  deploy: "Production",
  "faq-and-troubleshooting": "Reference",
  "migration-0.30": "More",
};
// listed in the README, but history rather than reading: moved to the end
export const GROUPED_LAST = new Set(["migration-0.30"]);

export type DocLink = { slug: string; title: string; description: string; minutes: number };
export type DocGroup = { name: string; pages: DocLink[] };

// every page of the docs, grouped, in reading order
export function docGroups(): DocGroup[] {
  const groups: DocGroup[] = [];
  for (const doc of content.getCollection("docs")) {
    const start = GROUP_STARTS[doc.slug];
    if (start || groups.length === 0) groups.push({ name: start ?? "More", pages: [] });
    groups.at(-1)!.pages.push({ slug: doc.slug, title: doc.title, description: doc.excerpt, minutes: doc.minutes });
  }
  return groups;
}

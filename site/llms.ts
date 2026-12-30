import { content, defineLlms } from "borgo-framework";
import { docGroups } from "@/lib/docs";
import { DESCRIPTION, PIAZZA_REPO, REPO } from "@/lib/site";

// The site as a language model reads it: /llms.txt lists the docs in reading
// order, group by group, and /llms-full.txt carries the Markdown of each.
export const llms = defineLlms({
  title: "borgo",
  summary: DESCRIPTION,
  details:
    "The documentation below is the framework's own, written beside the code and checked against it. Read Getting started first, then the page for what you are building.",
  sections: () => {
    const links = new Map(content.llms("docs").map((link) => [link.url, link]));
    return [
      ...docGroups().map((group) => ({
        title: group.name,
        // the page as Markdown (scripts/docs-md.ts), which is what a model reads best
        links: group.pages.map((page) => ({ ...links.get(`/docs/${page.slug}`)!, url: `/docs/${page.slug}.md` })),
      })),
      {
        title: "Optional",
        links: [
          { title: "New in 2.0", url: "/new-in-2", description: "what 2.0 adds, what it costs and what breaks, with things to try" },
          { title: "Intarsio", url: "/intarsio", description: "how borgo's engine draws a page, what is ours and what is React's" },
          { title: "Changelog", url: "/changelog", description: "what changed in each release" },
          { title: "Benchmarks", url: "/benchmarks", description: "borgo measured beside seven other servers, the biases stated first" },
          { title: "Showcase", url: "/showcase", description: "what is built with borgo" },
          { title: "Source", url: REPO, description: "the repository, MIT-licensed" },
          { title: "piazza", url: PIAZZA_REPO, description: "a team chat built with borgo, the largest app on it" },
        ],
      },
    ];
  },
  full: true,
  revalidate: 86400,
});

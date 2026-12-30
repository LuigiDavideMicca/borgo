import { content } from "borgo-framework";

// what the pages to read in order, and those to look things up in, are for
const SAY: Record<string, string> = {
  "getting-started": "A small app from end to end: a Go route, its types, a page, a form, a guard and a live update.",
  why: "Why Go, Bun, generated types and an engine of its own, and what each choice costs.",
  "pages-and-routing": "Files become pages. Loaders, layouts, forms, cached pages and error pages.",
  "typed-bridge": "Write a handler in Go and call it from React with its types.",
  "client-navigation": "What the browser does after the first page, and how to send it less code.",
  intarsio: "borgo's own engine for pages: how to turn it on, and what it draws.",
  architecture: "The two processes, and the way of a request through both.",
  "api-reference": "Every export of Go and TypeScript, setting, command and file name.",
  environment: "The settings of your app, declared once and typed.",
  errors: "Every BORGO_E code: what it means and what to do.",
  "faq-and-troubleshooting": "Questions people ask, and symptoms with their fix.",
  performance: "Where the speed comes from, and how it was measured.",
  "api-stability": "What a version number promises.",
  upgrading: "What can change for your app, release by release.",
  "migration-0.30": "For an app older than 0.30.",
};

// The documentation as this site lays it out: what to read first, in order;
// what to open when there is a thing to do; what to look things up in. A page
// of docs/ belongs to one group, and scripts/docs-md.test.ts says which one is
// missing. The order here is also the order of "previous" and "next".
type Section = { name: string; say: string; groups: Array<{ name: string; slugs: string[] }> };

const SECTIONS: Section[] = [
  {
    name: "Learn",
    say: "In this order, from nothing to an app you understand.",
    groups: [
      { name: "Learn", slugs: ["getting-started", "why", "pages-and-routing", "typed-bridge", "client-navigation", "intarsio", "architecture"] },
    ],
  },
  {
    name: "Do one thing",
    say: "One page for each thing an app needs.",
    groups: [
      { name: "Pages", slugs: ["mutations", "kept-components", "theme", "fonts", "images", "content", "i18n", "client-entries", "adapter-islands", "react-compiler"] },
      { name: "Access", slugs: ["auth-and-sessions", "permissions", "middleware-and-authorization", "passkey", "totp", "account"] },
      { name: "Data and jobs", slugs: ["database", "migrate", "storage", "jobs", "cron", "mail", "realtime"] },
      { name: "A site to be found", slugs: ["sitemaps-and-feeds", "social-cards", "sites", "tenancy", "pwa"] },
      { name: "Going online", slugs: ["deploy", "security", "cdn", "mirror", "more-than-one-instance"] },
      { name: "Building and testing", slugs: ["dev-experience", "testing", "monorepo", "packages", "porting-from-nextjs"] },
      {
        name: "Recipes",
        slugs: [
          "recipes", "recipe-contact-form", "recipe-background-job", "recipe-password-reset", "recipe-file-storage", "recipe-cross-origin-route", "recipe-being-found",
          "recipe-moving-addresses", "recipe-several-languages", "recipe-staging-copy", "recipe-counting-visits", "recipe-google-fonts", "recipe-import-glob", "recipe-widgets",
          "recipe-web-component", "recipe-content-script", "recipe-next-image", "recipe-next-og", "recipe-next-blog",
        ],
      },
    ],
  },
  {
    name: "Look up",
    say: "Names, settings, messages and versions.",
    groups: [{ name: "Look up", slugs: ["api-reference", "environment", "errors", "faq-and-troubleshooting", "performance", "api-stability", "upgrading", "migration-0.30"] }],
  },
];

const ORDER = new Map(SECTIONS.flatMap((s) => s.groups.flatMap((g) => g.slugs)).map((slug, i) => [slug, i]));
/** where a page stands in the reading order; one no group names comes last */
export const placeOf = (slug: string) => ORDER.get(slug) ?? ORDER.size;

export type DocLink = { slug: string; title: string; description: string; minutes: number };
export type DocGroup = { name: string; pages: DocLink[] };
export type DocSection = { name: string; say: string; groups: DocGroup[] };

export function docSections(): DocSection[] {
  const left = new Map(content.getCollection("docs").map((d) => [d.slug, { slug: d.slug, title: d.title, description: SAY[d.slug] ?? d.excerpt, minutes: d.minutes }]));
  const take = (slug: string) => {
    const page = left.get(slug);
    left.delete(slug);
    return page ? [page] : [];
  };
  const out = SECTIONS.map((s) => ({ ...s, groups: s.groups.map((g) => ({ name: g.name, pages: g.slugs.flatMap(take) })) }));
  // a page written since is still to be found
  out.at(-1)!.groups[0]!.pages.push(...left.values());
  return out;
}

/** every group, in reading order */
export const docGroups = (): DocGroup[] => docSections().flatMap((s) => s.groups);

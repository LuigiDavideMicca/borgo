// The site's words, in one module: what the pages, the sitemap, the feed and
// the cards read. Placeholders - write your own here, or replace this module
// with one that reads files, a CMS or the api; whatever exports the same
// names keeps every page working.

export const SITE = {
  name: "{{name}}",
  description: "A site built with borgo: pages rendered on the server, painted in your theme, cached, and fast with no javascript at all.",
  author: "Your name",
};

export type Post = {
  slug: string;
  title: string;
  // a day of the calendar, as the sitemap and the feed want it
  date: string;
  summary: string;
  // one paragraph per string: plain text, no markup to sanitise
  body: string[];
};

// newest first
export const posts: Post[] = [
  {
    slug: "hello",
    title: "Hello, world",
    date: "2026-12-08",
    summary: "The first post of the site, and what is under it.",
    body: [
      "This site is a borgo app. Every page is rendered on the server, by React, and arrives whole: there is no page bundle, and nothing to wait for before it can be read.",
      "Each page is shared too. The first visitor's request renders it, and the go front keeps the copy for an hour, one for each theme a visitor chose, so the next visitors are answered from memory.",
    ],
  },
  {
    slug: "what-is-here",
    title: "What is in this template",
    date: "2026-12-07",
    summary: "A font served by the site, images made at build, a card per page, a sitemap and a feed.",
    body: [
      "fonts.ts declares one family, served from the site itself. images/ holds the pictures, made into AVIF and WebP at every width at build time.",
      "Every page has a social card, drawn from JSX by lib/card.tsx. sitemap.ts, robots.ts and feeds.ts write what crawlers and feed readers read, under BORGO_ORIGIN.",
    ],
  },
];

export const postBySlug = (slug: string): Post | undefined => posts.find((post) => post.slug === slug);

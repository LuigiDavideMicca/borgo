import type { Head, HeadContext } from "borgo-framework";
import { href } from "borgo-framework";

// Every address this site sends people to on another host, in one place: a
// link that moves is changed once. The site's own address is not here: it is
// BORGO_ORIGIN, set where the site runs, which borgo hands to every head, to
// the sitemap, the feed and the cards.
export const REPO = "https://github.com/LuigiDavideMicca/borgo";
export const NPM = "https://www.npmjs.com/package/borgo-framework";
export const NPM_CREATE = "https://www.npmjs.com/package/create-borgo";
export const GODOC = "https://pkg.go.dev/github.com/LuigiDavideMicca/borgo/v2";
export const RELEASES = `${REPO}/releases`;
export const ISSUES = `${REPO}/issues`;
export const SPONSOR = "https://github.com/sponsors/LuigiDavideMicca";
export const SOURCE_OF_SITE = `${REPO}/tree/main/site`;

export const PIAZZA = "https://piazza.luigimicca.com";
export const PIAZZA_REPO = "https://github.com/LuigiDavideMicca/piazza";

export const AUTHOR = "Luigi Micca";
export const AUTHOR_SITE = "https://luigimicca.com";
export const AUTHOR_GITHUB = "https://github.com/LuigiDavideMicca";
export const CASE_STUDY = "https://luigimicca.com/en/work/borgo-open-source-framework";

export const COMMAND = "bunx create-borgo@latest my-app";

export const TAGLINE = "The React framework with a Go server inside";
export const DESCRIPTION =
  "borgo is a React framework with a Go server inside. Its engine, Intarsio, draws the whole page on your own machine and sends code only for the pieces that move.";

// a page of the docs, and a section of it when one is named. The route is
// checked by tsc; scripts/links.test.ts checks that the page and the section exist
export const doc = (slug: string, section?: string) => href("/docs/[slug]", { slug }, section ? { hash: section } : undefined);

// what a page's head is made of, the same way on every page: its own title
// and words, and its canonical address under the origin borgo names. The card
// a link to it unfolds into, og:image and twitter:card, is drawn by borgo from
// the card of the page or of the root layout (lib/card.tsx), which also
// writes those metas
export function seo({ origin }: HeadContext, path: string, title: string, description: string = DESCRIPTION): Head {
  const full = title === "borgo" ? `borgo — ${TAGLINE}` : `${title} · borgo`;
  const meta: Array<Record<string, string>> = [
    { name: "description", content: description },
    { name: "author", content: AUTHOR },
    { property: "og:site_name", content: "borgo" },
    { property: "og:type", content: path.startsWith("/docs/") ? "article" : "website" },
    { property: "og:title", content: full },
    { property: "og:description", content: description },
    ...(origin ? [{ property: "og:url", content: origin + path }] : []),
    { name: "twitter:title", content: full },
    { name: "twitter:description", content: description },
  ];
  return { title: full, lang: "en", meta, links: origin ? [{ rel: "canonical", href: origin + path }] : [] };
}

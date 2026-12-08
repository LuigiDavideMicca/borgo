import type { Head } from "borgo-framework";

// Every address this site sends people to, in one place: a link that moves is
// changed once.
export const SITE = "https://borgo.luigimicca.com";
export const REPO = "https://github.com/LuigiDavideMicca/borgo";
export const NPM = "https://www.npmjs.com/package/borgo-framework";
export const NPM_CREATE = "https://www.npmjs.com/package/create-borgo";
export const GODOC = "https://pkg.go.dev/github.com/LuigiDavideMicca/borgo";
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

export const TAGLINE = "The self-hosted React framework";
export const DESCRIPTION =
  "borgo is a self-hosted React framework: file-based pages rendered on Bun, API routes in Go, and types generated from the Go source. One box, no platform.";

// what a page's head is made of, the same way on every page: its own title
// and words, and its canonical address. The card a link to it unfolds into,
// og:image and twitter:card, is drawn by borgo from the card of the page or of
// the root layout (lib/card.tsx), which also writes those metas
export function seo(path: string, title: string, description: string = DESCRIPTION): Head {
  const url = SITE + (path === "/" ? "/" : path);
  const full = title === "borgo" ? `borgo — ${TAGLINE}` : `${title} · borgo`;
  const meta: Array<Record<string, string>> = [
      { name: "description", content: description },
      { name: "author", content: AUTHOR },
      { property: "og:site_name", content: "borgo" },
      { property: "og:type", content: path.startsWith("/docs/") ? "article" : "website" },
      { property: "og:title", content: full },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { name: "twitter:title", content: full },
      { name: "twitter:description", content: description },
  ];
  return { title: full, lang: "en", meta, links: [{ rel: "canonical", href: url }] };
}

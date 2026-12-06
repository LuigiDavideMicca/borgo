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
// and words, its canonical address, and the card a link to it unfolds into
export function seo(path: string, title: string, description: string = DESCRIPTION, image = "/og.png"): Head {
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
      { property: "og:image", content: SITE + image },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "borgo: a small Italian village in a crest, and the words The React framework you host yourself" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: full },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: SITE + image },
  ];
  return { title: full, lang: "en", meta, links: [{ rel: "canonical", href: url }] };
}

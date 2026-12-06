// Two files the site serves as they are, written from the same content the
// pages are built from: the index the docs search fetches, and the sitemap
// robots.txt names. Run after scripts/content.ts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { docs, searchIndex } from "../content.gen";
import { SITE } from "../lib/site";

const out = join(import.meta.dir, "..", "public");

writeFileSync(join(out, "search.json"), JSON.stringify(searchIndex));

const pages = ["/", "/docs", ...docs.map((d) => `/docs/${d.slug}`), "/showcase", "/benchmarks", "/changelog", "/privacy"];
const weight = (p: string) => (p === "/" ? "1.0" : p === "/docs" || p === "/docs/getting-started" ? "0.9" : p.startsWith("/docs/") ? "0.7" : "0.6");
writeFileSync(
  join(out, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    pages.map((p) => `  <url><loc>${SITE}${p === "/" ? "/" : p}</loc><priority>${weight(p)}</priority></url>`).join("\n") +
    `\n</urlset>\n`,
);
console.log(`search.json (${searchIndex.length} entries) and sitemap.xml (${pages.length} addresses) written`);

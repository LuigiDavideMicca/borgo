// The index the docs search fetches, written from the same content the pages
// are built from. Run after scripts/content.ts. The sitemap is sitemap.ts's.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { searchIndex } from "../content.gen";

const out = join(import.meta.dir, "..", "public");

writeFileSync(join(out, "search.json"), JSON.stringify(searchIndex));
console.log(`search.json (${searchIndex.length} entries) written`);

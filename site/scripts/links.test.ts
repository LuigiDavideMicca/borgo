// Every address a page of this site sends a reader to inside the docs must
// exist: the page, and the section when one is named. The docs' own links
// are checked by the generator; these are the ones written by hand in
// pages/, components/ and islands/.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { build } from "./content";

const root = join(import.meta.dir, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("every hand-written link into the docs lands on a page, and on a section that is there", async () => {
  const { docs } = await build();
  const ids = new Map(docs.map((d) => [d.slug, new Set([...d.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))]));
  const files = ["pages", "components", "islands", "lib"].flatMap((d) => sources(join(root, d)));
  const wrong: string[] = [];
  let seen = 0;
  for (const file of files) {
    for (const m of readFileSync(file, "utf8").matchAll(/["'`](\/docs\/([a-z0-9-]+)(?:#([A-Za-z0-9-]+))?)["'`]/g)) {
      seen++;
      const [, link, slug, frag] = m;
      const page = ids.get(slug);
      if (!page) wrong.push(`${file}: ${link} - no such page`);
      else if (frag && !page.has(frag)) wrong.push(`${file}: ${link} - no such section`);
    }
  }
  expect(wrong).toEqual([]);
  expect(seen).toBeGreaterThan(20);
});

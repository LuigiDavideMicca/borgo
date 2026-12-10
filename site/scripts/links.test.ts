// Every address a page of this site sends a reader to inside the docs must
// exist: the page, and the section when one is named. The docs' own links are
// checked by the build (content.ts), and `borgo check` follows every link of
// the built site to its page, but neither looks at the #section of a link
// written by hand in pages/, components/, islands/ and lib/. Those are written
// with doc("page", "section") of lib/site.ts, and read here against what the
// build rendered: run after `bun run build`.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

type Built = { collections: { docs: { entries: Array<{ slug: string; html: string }> } } };

test("every hand-written link into the docs lands on a page, and on a section that is there", () => {
  const built = JSON.parse(readFileSync(join(root, ".borgo", "content.json"), "utf8")) as Built;
  const ids = new Map(built.collections.docs.entries.map((d) => [d.slug, new Set([...d.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))]));
  expect(ids.size).toBeGreaterThan(20);
  const files = ["pages", "components", "islands", "lib"].flatMap((d) => sources(join(root, d)));
  const wrong: string[] = [];
  let seen = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    // a path written out, which doc() is there to replace
    for (const m of text.matchAll(/["'`]\/docs\/[a-z0-9.-]+(?:#[A-Za-z0-9-]+)?["'`]/g)) wrong.push(`${file}: ${m[0]} - write it with doc()`);
    for (const m of text.matchAll(/\bdoc\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?\s*\)/g)) {
      seen++;
      const [link, slug, section] = m;
      const page = ids.get(slug!);
      if (!page) wrong.push(`${file}: ${link} - no such page`);
      else if (section && !page.has(section)) wrong.push(`${file}: ${link} - no such section`);
    }
  }
  expect(wrong).toEqual([]);
  expect(seen).toBeGreaterThan(20);
});

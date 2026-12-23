import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compileContent } from "../src/content-build";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// a site whose redirects.ts says trailingSlash = "always" answers /docs/b with
// a 308 to /docs/b/. The addresses content.ts writes - entry.url, and the
// links it makes of ./b.md - are trimmed of their slash whatever the
// collection's url says, so every one of them costs a redirect
test("under trailingSlash always, entry.url and the links made of ./b.md end in the slash the site spells", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-slash-"));
  made.push(root);
  for (const [path, text] of Object.entries({ "docs/a.md": "# A\n\nSee [b](./b.md).\n", "docs/b.md": "# B\n" })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const built = (await compileContent({ collections: { docs: { dir: "docs", url: "/docs/[slug]" } } }, { root, trailingSlash: "always" })).content;
  const a = built.collections.docs!.entries.find((e) => e.slug === "a")!;
  const b = built.collections.docs!.entries.find((e) => e.slug === "b")!;
  expect(b.url).toBe("/docs/b/");
  expect(a.html).toContain('<a href="/docs/b/">b</a>');
});

// without it the site spells /docs/b, and a pattern written with a slash is
// trimmed to that spelling, as before
test("under the default, a pattern written with a slash is spelled without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-slash-"));
  made.push(root);
  for (const [path, text] of Object.entries({ "docs/a.md": "# A\n\nSee [b](./b.md) and [b again](/docs/b/).\n", "docs/b.md": "# B\n" })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const built = (await compileContent({ collections: { docs: { dir: "docs", url: "/docs/[slug]/" } } }, { root })).content;
  expect(built.collections.docs!.entries.find((e) => e.slug === "b")!.url).toBe("/docs/b");
  expect(built.collections.docs!.entries.find((e) => e.slug === "a")!.html).toContain('<a href="/docs/b">b</a>');
});

// /docs/ is no entry's address but the page that lists them, and the one
// spelling that costs no redirect here: it was refused as a missing entry
test("under trailingSlash always, a link to the page that lists the entries is no missing entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-slash-"));
  made.push(root);
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/a.md"), "# A\n\n[All of them](/docs/) and [by tag](/docs/?tag=go).\n");
  const built = (await compileContent({ collections: { docs: { dir: "docs", url: "/docs/[slug]" } } }, { root, trailingSlash: "always" })).content;
  expect(built.collections.docs!.entries[0]!.html).toContain('<a href="/docs/">All of them</a> and <a href="/docs/?tag=go">by tag</a>');
  writeFileSync(join(root, "docs/a.md"), "# A\n\n[gone](/docs/gone/)\n");
  await expect(compileContent({ collections: { docs: { dir: "docs", url: "/docs/[slug]" } } }, { root, trailingSlash: "always" })).rejects.toThrow("none of its entries is at /docs/gone/");
});

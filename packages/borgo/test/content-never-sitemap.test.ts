import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compileContent, serializeContent } from "../src/content-build";
import { content } from "../src/content";
import { installContent } from "../src/content-runtime";
import { defineI18n } from "../src/i18n";
import { sitemapUrls } from "../src/metadata-routes";
import { compareRoutes, filePathToPattern } from "../src/router";
import { defineSitemap } from "../src/sitemap";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// localePrefix "never": no pages/[lang]/, one address for every language
const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: "never", origin: "https://example.com" });
const blog = { collections: { blog: { dir: "content/blog", url: "/blog/[slug]", languages: true } } };
const appWith = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-never-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

test("an entry translated - one slug in two languages - builds under localePrefix never", async () => {
  const root = appWith({ "content/blog/en/a.md": "# A\n\nOne.\n", "content/blog/it/a.md": "# A it\n\nUno.\n" });
  const result = await compileContent(blog, { root, i18n });
  expect(result.content.collections.blog!.entries.map((e) => `${e.lang} ${e.url}`)).toEqual(["en /blog/a", "it /blog/a"]);
});

test("content.sitemap of a collection with languages is a sitemap under localePrefix never", async () => {
  const root = appWith({ "content/blog/en/a.md": "# A\n\nOne.\n", "content/blog/it/b.md": "# B\n\nDue.\n" });
  const result = await compileContent(blog, { root, i18n });
  mkdirSync(join(root, ".borgo"));
  writeFileSync(join(root, ".borgo", "content.json"), serializeContent(result.content));
  installContent(root);
  const routes = ["index.tsx", "blog/[slug].tsx"].map((file) => ({ file, pattern: filePathToPattern(file) })).sort((a, b) => compareRoutes(a.pattern, b.pattern));
  const urls = sitemapUrls({ routes, i18n, sitemap: defineSitemap({ routes: false }) }, content.sitemap("blog"));
  expect(urls.map((u) => u.loc)).toEqual(["https://example.com/blog/a", "https://example.com/blog/b"]);
});

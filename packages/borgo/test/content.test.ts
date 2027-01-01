import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { absolute, checkContentShape, content, defineContent, type ContentConfig, type StandardSchemaV1 } from "../src/content";
import {
  ContentRefused,
  MAX_FRONTMATTER_NODES,
  compileContent,
  fenceInfo,
  loadHighlighter,
  pictureHtml,
  safeUrl,
  sanitizeHtml,
  serializeContent,
  splitFrontmatter,
  DEFAULT_HTML_TAGS,
  type CompileOptions,
} from "../src/content-build";
import { installContent, parseContent } from "../src/content-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineI18n } from "../src/i18n";
import type { StaticImage } from "../src/image-types";
import { timedCall } from "./patience";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// an app root holding the files given, path -> text
function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

// a Standard Schema by hand, as zod or valibot would hand it over: a title, a date
type Post = { title: string; date: string; tags: string[] };
const postSchema: StandardSchemaV1<unknown, Post> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(value) {
      const v = value as Record<string, unknown>;
      const issues: StandardSchemaV1.Issue[] = [];
      if (typeof v.title !== "string") issues.push({ message: "Expected a string", path: ["title"] });
      if (typeof v.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) issues.push({ message: "Expected a date, 2026-12-08", path: [{ key: "date" }] });
      if (issues.length) return { issues };
      return { value: { title: v.title as string, date: v.date as string, tags: Array.isArray(v.tags) ? (v.tags as string[]) : [] } };
    },
  },
};

async function compile(root: string, config: ContentConfig, options: Partial<CompileOptions> = {}) {
  return compileContent(config, { root, ...options });
}

async function refusal(root: string, config: ContentConfig, options: Partial<CompileOptions> = {}): Promise<string[]> {
  try {
    await compile(root, config, options);
  } catch (error) {
    if (error instanceof ContentRefused) return error.problems;
    throw error;
  }
  throw new Error("compiled, and a refusal was expected");
}

describe("frontmatter", () => {
  test("is the YAML between the two --- lines, and the body starts after them", () => {
    const f = splitFrontmatter("---\ntitle: Hello\ndate: 2026-12-08\ntags: [a, b]\n---\n\n# Body\n", "x.md");
    expect(f.data).toEqual({ title: "Hello", date: "2026-12-08", tags: ["a", "b"] });
    expect(f.body).toBe("\n# Body\n");
    expect(f.bodyLine).toBe(6);
    expect(f.keyLines.get("date")).toBe(3);
  });

  test("a file without one has no data, and crlf is read as lf", () => {
    const f = splitFrontmatter("﻿# Title\r\n\r\ntext\r\n", "x.md");
    expect(f.data).toEqual({});
    expect(f.body).toBe("# Title\n\ntext\n");
  });

  test("one never closed, or not YAML, is refused at its line", () => {
    expect(() => splitFrontmatter("---\ntitle: x\n", "a.md")).toThrow("a.md:1: the frontmatter opened here is never closed with ---");
    try {
      splitFrontmatter("---\ntitle: x\ntags: [a, b\n---\n", "a.md");
      throw new Error("parsed");
    } catch (error) {
      expect((error as ContentRefused).problems[0]).toMatch(/^a\.md:\d+: the frontmatter is not YAML/);
    }
    expect(() => splitFrontmatter("---\n- a\n- b\n---\n", "a.md")).toThrow("a.md:2: the frontmatter is a list of key: value lines");
  });

  test("the schema's refusals name the file and the line of the key", async () => {
    const root = app({ "content/blog/hello.md": "---\ntitle: Hello\ndate: soon\n---\n\nText.\n", "content/blog/no-title.md": "---\ndate: 2026-12-08\n---\nText.\n" });
    const problems = await refusal(root, { collections: { blog: { dir: "content/blog", schema: postSchema } } });
    expect(problems).toEqual(["content/blog/hello.md:3: date: Expected a date, 2026-12-08", "content/blog/no-title.md:1: title: Expected a string"]);
  });

  test("the schema's value is the entry's data, and a Date survives the json", async () => {
    const dated: StandardSchemaV1<unknown, { title: string; date: Date }> = {
      "~standard": { version: 1, vendor: "test", validate: async (v) => ({ value: { title: String((v as Post).title), date: new Date(`${(v as Post).date}T00:00:00Z`) } }) },
    };
    const root = app({ "content/blog/hello.md": "---\ntitle: Hello\ndate: 2026-12-08\n---\nText.\n" });
    const { content: built } = await compile(root, { collections: { blog: { dir: "content/blog", schema: dated } } });
    const back = parseContent(serializeContent(built));
    const data = back.collections.blog!.entries[0]!.data as { date: Date };
    expect(data.date).toBeInstanceOf(Date);
    expect(data.date.toISOString()).toBe("2026-12-08T00:00:00.000Z");
  });

  test("a value json cannot carry is refused", async () => {
    const mapped: StandardSchemaV1 = { "~standard": { version: 1, vendor: "test", validate: () => ({ value: { title: "x", seen: new Map() } }) } };
    const root = app({ "content/a/x.md": "x\n" });
    expect(await refusal(root, { collections: { a: { dir: "content/a", schema: mapped } } })).toEqual([
      "content/a/x.md:1: data.seen is a Map, which the build cannot keep - return strings, numbers, booleans, lists, objects or dates from the schema",
    ]);
  });
});

describe("entries", () => {
  test("title, excerpt, toc, minutes and the html of a plain Markdown file", async () => {
    const root = app({
      "docs/start.md": "# Getting started\n\nWhat this covers: the first steps of an app.\n\n## Install it\n\nRun `bun add`.\n\n### On Windows\n\nThe same.\n\n## Install it\n\nTwice.\n",
    });
    const { content: built } = await compile(root, { collections: { docs: { dir: "docs", url: "/docs/[slug]" } } });
    const entry = built.collections.docs!.entries[0]!;
    expect(entry).toMatchObject({ collection: "docs", slug: "start", file: "docs/start.md", url: "/docs/start", title: "Getting started", excerpt: "What this covers: the first steps of an app." });
    expect(entry.toc).toEqual([
      { id: "install-it", text: "Install it", depth: 2 },
      { id: "on-windows", text: "On Windows", depth: 3 },
      { id: "install-it-1", text: "Install it", depth: 2 },
    ]);
    // the # heading is the title, out of the html
    expect(entry.html).not.toContain("<h1");
    expect(entry.html).toContain('<h2 id="install-it">Install it<a class="anchor" href="#install-it" aria-label="Link to the section Install it">#</a></h2>');
    expect(entry.minutes).toBe(1);
    expect(entry.markdown).toStartWith("# Getting started");
  });

  test('headingIds "ascii" strips the accents and numbers a second heading -2, as a slugify of a Next.js blog did', async () => {
    const source = ["# T", "## Perché Go?", "#### Perché Go?", "## Perché Go?", "### ¿Qué es Verifactu?", '## Next.js & `"use client"`', "## 日本語", "[back](#perche-go-2)"].join("\n\n") + "\n";
    const root = app({ "c/a.md": source });
    const ascii = (await compile(root, { collections: { c: { dir: "c", headingIds: "ascii" } } })).content.collections.c!.entries[0]!;
    expect(ascii.toc.map((t) => t.id)).toEqual(["perche-go", "perche-go-2", "que-es-verifactu", "next-js-use-client", "section"]);
    // a #### is numbered apart, so the ## after it keeps the id the old site gave it
    expect(ascii.html).toContain('<h4 id="perche-go-h4">');
    const github = (await refusal(root, { collections: { c: { dir: "c" } } }));
    // the same file under GitHub's ids: the accent stays, the second is -1, and the link no longer lands
    expect(github).toEqual(["c/a.md:15: link #perche-go-2 names #perche-go-2, and c/a.md has no heading with that id"]);
    expect(() => checkContentShape({ collections: { c: { dir: "c", headingIds: "slug" } } })).toThrow('collections.c.headingIds is "github" or "ascii"');
  });

  test("the frontmatter's title and description win, and the # heading then stays", async () => {
    const root = app({ "c/a.md": "---\ntitle: Front\ndescription: Said here.\n---\n# Heading\n\nFirst paragraph.\n" });
    const entry = (await compile(root, { collections: { c: { dir: "c" } } })).content.collections.c!.entries[0]!;
    expect(entry.title).toBe("Front");
    expect(entry.excerpt).toBe("Said here.");
    expect(entry.html).toContain('<h1 id="heading">');
  });

  test("a file with no title anywhere is refused", async () => {
    const root = app({ "c/a.md": "Just text.\n" });
    expect(await refusal(root, { collections: { c: { dir: "c" } } })).toEqual(["c/a.md:1: has no title - give it title in the frontmatter, or open it with a # heading"]);
  });

  test("names starting with _ or ., and what exclude names, are left out; a name with a space is refused", async () => {
    const root = app({ "c/a.md": "# A\n", "c/_draft.md": "# D\n", "c/_drafts/b.md": "# B\n", "c/.hidden.md": "# H\n", "c/README.md": "# R\n", "c/sub/c.md": "# C\n" });
    const built = (await compile(root, { collections: { c: { dir: "c", exclude: ["README.md"] } } })).content;
    expect(built.collections.c!.entries.map((e) => e.slug)).toEqual(["a", "sub/c"]);
    const spaced = app({ "c/My Post.md": "# P\n" });
    expect((await refusal(spaced, { collections: { c: { dir: "c" } } }))[0]).toContain('the name "My Post" becomes part of an address');
  });

  test("sort orders the entries; by file path otherwise", async () => {
    const root = app({ "c/a.md": "---\ntitle: A\ndate: 2026-01-01\n---\n", "c/b.md": "---\ntitle: B\ndate: 2026-03-01\n---\n" });
    const newest = (await compile(root, { collections: { c: { dir: "c", schema: postSchema, sort: (x, y) => y.data.date.localeCompare(x.data.date) } } })).content;
    expect(newest.collections.c!.entries.map((e) => e.slug)).toEqual(["b", "a"]);
  });

  test("a code fence is coloured by highlight.js, with its caption, and escaped without it", async () => {
    const root = app({ "c/a.md": '# A\n\n```ts title="app.ts"\nconst a = "<b>";\n```\n\n```nope\n<i>\n```\n' });
    const repo = join(import.meta.dir, "..");
    const coloured = (await compile(root, { collections: { c: { dir: "c" } } }, { highlighter: loadHighlighter(repo) })).content.collections.c!.entries[0]!.html;
    expect(coloured).toContain('<figure class="code"><figcaption>app.ts</figcaption><pre class="code" data-lang="ts"><code class="hljs language-ts"><span class="hljs-keyword">const</span>');
    expect(coloured).toContain('<code class="language-nope">&lt;i&gt;</code>');
    const result = await compile(root, { collections: { c: { dir: "c" } } });
    expect(result.content.collections.c!.entries[0]!.html).toContain('<code class="language-ts">const a = &quot;&lt;b&gt;&quot;;</code>');
    expect(result.notes[0]).toContain("bun add -d highlight.js");
  });

  test("fence info: the language and a title, quoted or not", () => {
    expect(fenceInfo('ts title="a b.ts"')).toMatchObject({ lang: "ts", title: "a b.ts" });
    expect(fenceInfo("go file=main.go")).toMatchObject({ lang: "go", title: "main.go" });
    expect(fenceInfo("").lang).toBe("");
    expect(fenceInfo("").title).toBeUndefined();
  });

  test("a table scrolls in a box of its own", async () => {
    const root = app({ "c/a.md": "# A\n\n| a | b |\n| - | - |\n| 1 | 2 |\n" });
    const html = (await compile(root, { collections: { c: { dir: "c" } } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain('<div class="table-wrap" tabindex="0"><table>');
  });
});

describe("links", () => {
  const docs = {
    "docs/a.md": "# A\n\n## Section one\n\nSee [b](./b.md), [b's part](b.md#part-two) and [here](#section-one).\n\nAnd [the site](/docs/b#part-two), [out](https://example.com/x) and [mail](mailto:a@example.com).\n",
    "docs/b.md": "# B\n\n## Part two\n\nBack to [a](a.md).\n",
  };

  test("a link to another entry's file becomes its address, and every anchor is checked", async () => {
    const root = app(docs);
    const built = (await compile(root, { collections: { docs: { dir: "docs", url: "/docs/[slug]" } } })).content;
    const a = built.collections.docs!.entries.find((e) => e.slug === "a")!;
    expect(a.html).toContain('<a href="/docs/b">b</a>');
    expect(a.html).toContain('<a href="/docs/b#part-two">b&#39;s part</a>');
    expect(a.html).toContain('<a href="#section-one">here</a>');
    // left alone: a path of the site, an address elsewhere, a mail address
    expect(a.html).toContain('<a href="/docs/b#part-two">the site</a>');
    expect(a.html).toContain('<a href="https://example.com/x">out</a>');
    expect(a.html).toContain('<a href="mailto:a@example.com">mail</a>');
  });

  test("the query of a link to an entry's file stays on its address", async () => {
    const root = app({ "docs/a.md": "# A\n\n[one](b.md?tab=go&x=1#two) and [two](./b.md?tab=go)\n", "docs/b.md": "# B\n\n## Two\n" });
    const html = (await compile(root, { collections: { docs: { dir: "docs", url: "/docs/[slug]" } } })).content.collections.docs!.entries[0]!.html;
    expect(html).toContain('<a href="/docs/b?tab=go&amp;x=1#two">one</a>');
    expect(html).toContain('<a href="/docs/b?tab=go">two</a>');
  });

  test("a link to a missing entry, file or heading fails the build at its file and line", async () => {
    const root = app({
      "docs/a.md": "# A\n\n## Here\n\nText.\n\n[gone](./gone.md)\n\n[no part](b.md#nope) and [no here](#there)\n\n- a list with [a path](/docs/missing)\n- and [a file](../notes.txt)\n",
      "docs/b.md": "# B\n",
    });
    expect(await refusal(root, { collections: { docs: { dir: "docs", url: "/docs/[slug]" } } })).toEqual([
      "docs/a.md:7: link ./gone.md is to docs/gone.md, and there is no such file",
      "docs/a.md:9: link b.md#nope names #nope, and docs/b.md has no heading with that id",
      "docs/a.md:9: link #there names #there, and docs/a.md has no heading with that id",
      "docs/a.md:11: link /docs/missing is under the addresses of the collection docs, and none of its entries is at /docs/missing",
      "docs/a.md:12: link ../notes.txt is to notes.txt, and there is no such file",
    ]);
  });

  test("the lines count from the top of the file, frontmatter included", async () => {
    const root = app({ "docs/a.md": "---\ntitle: A\n---\n\nText.\n\n> quoted [x](#nope)\n" });
    expect(await refusal(root, { collections: { docs: { dir: "docs" } } })).toEqual(["docs/a.md:7: link #nope names #nope, and docs/a.md has no heading with that id"]);
  });

  test("link() names the address of a file that is no entry", async () => {
    const root = app({ "site/docs/a.md": "# A\n\nThe [example](../../examples/app/) and [a file](../README.md).\n", "examples/app/x": "", "site/README.md": "r" });
    const built = await compile(join(root, "site"), {
      collections: { docs: { dir: "docs", link: ({ path }) => `https://github.com/o/r/blob/main/${path.replace(/^\.\.\//, "")}` } },
    });
    const html = built.content.collections.docs!.entries[0]!.html;
    expect(html).toContain('<a href="https://github.com/o/r/blob/main/examples/app">example</a>');
    expect(html).toContain('<a href="https://github.com/o/r/blob/main/README.md">a file</a>');
  });

  test("a link to an entry of a collection without a url is refused", async () => {
    const root = app({ "a/x.md": "# X\n\n[y](../b/y.md)\n", "b/y.md": "# Y\n" });
    expect(await refusal(root, { collections: { a: { dir: "a" }, b: { dir: "b" } } })).toEqual(["a/x.md:3: link ../b/y.md is to b/y.md, of the collection b, which has no url in content.ts"]);
  });

  test("a javascript: link is refused, however it is spelled", async () => {
    const root = app({ "c/a.md": "# A\n\n[x](javascript:alert(1)) [y](JaVaScRiPt:alert(1)) [z](data:text/html,hi)\n" });
    const problems = await refusal(root, { collections: { c: { dir: "c" } } });
    expect(problems).toHaveLength(3);
    for (const p of problems) expect(p).toMatch(/^c\/a\.md:3: link ".*" is refused/);
  });
});

describe("raw html", () => {
  const source = '# A\n\n<script>alert(1)</script>\n\n<details open onclick="x()"><summary>More</summary>Text <kbd>K</kbd></details>\n\nInline <b onmouseover="x()">bold</b> and <img src=x onerror=alert(1)>.\n\n<!-- a note -->\n';

  test("is text by default", async () => {
    const root = app({ "c/a.md": source });
    const html = (await compile(root, { collections: { c: { dir: "c" } } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;details open onclick=&quot;x()&quot;&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("a note");
  });

  test("html: true keeps the short list's tags, without handlers or scripts", async () => {
    const root = app({ "c/a.md": source });
    const html = (await compile(root, { collections: { c: { dir: "c", html: true } } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain("<details open><summary>More</summary>Text <kbd>K</kbd></details>");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain('<img src="x">');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/on(click|mouseover|error)=/);
  });

  test("a list of tags keeps those alone", async () => {
    const root = app({ "c/a.md": source });
    const html = (await compile(root, { collections: { c: { dir: "c", html: ["kbd"] } } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain("<kbd>K</kbd>");
    expect(html).toContain("&lt;details open");
  });

  test("the sanitiser: addresses, attributes, case, stray brackets", () => {
    const all = new Set(DEFAULT_HTML_TAGS);
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>', all)).toBe("<a>x</a>");
    expect(sanitizeHtml('<a href="jav&#x61;script:alert(1)">x</a>', all)).toBe("<a>x</a>");
    expect(sanitizeHtml('<a href=" java\tscript:x">x</a>', all)).toBe("<a>x</a>");
    expect(sanitizeHtml('<A HREF="/docs" STYLE="color:red" data-x="1" aria-label="go">x</A>', all)).toBe('<a href="/docs" aria-label="go" rel="noopener">x</a>');
    expect(sanitizeHtml('<img src="data:image/svg+xml,<svg onload=alert(1)>">', all)).toBe("<img>");
    expect(sanitizeHtml("<iframe src=x></iframe><style>*{}</style>", all)).toBe("&lt;iframe src=x&gt;&lt;/iframe&gt;&lt;style&gt;*{}&lt;/style&gt;");
    expect(sanitizeHtml("a < b > c <3", all)).toBe("a &lt; b &gt; c &lt;3");
    expect(sanitizeHtml('<td title="a&quot;b" colspan=2>', all)).toBe('<td title="a&quot;b" colspan="2"></td>');
    expect(safeUrl("/x:y")).toBe(true);
    expect(safeUrl("https://x")).toBe(true);
    expect(safeUrl("vbscript:x")).toBe(false);
  });

  test("a collection may not ask for a tag that runs code", () => {
    expect(() => defineContent({ collections: { c: { dir: "c", html: ["script"] } } })).toThrow("content.ts: collections.c.html names <script>, which is never kept");
  });
});

describe("images", () => {
  const image: StaticImage = {
    src: "/assets/boat-800-aaaaaaaa.jpg",
    width: 800,
    height: 600,
    sources: [
      { type: "image/avif", candidates: [["/assets/boat-640-bbbbbbbb.avif", 640], ["/assets/boat-800-cccccccc.avif", 800]] },
      { type: "image/jpeg", candidates: [["/assets/boat-640-dddddddd.jpg", 640], ["/assets/boat-800-aaaaaaaa.jpg", 800]] },
    ],
  };

  test("an image beside the Markdown is the picture the image build made of it", async () => {
    const root = app({ "c/a.md": '# A\n\n![A boat](./boat.jpg "At sea")\n\n![remote](https://example.com/x.png)\n', "c/boat.jpg": "x" });
    const html = (await compile(root, { collections: { c: { dir: "c" } } }, { images: { "c/boat.jpg": image } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain(pictureHtml(image, "A boat", "(min-width: 48rem) 48rem, 100vw", "At sea"));
    expect(html).toContain('<source type="image/avif" srcset="/assets/boat-640-bbbbbbbb.avif 640w, /assets/boat-800-cccccccc.avif 800w"');
    expect(html).toContain('loading="lazy" decoding="async" width="800" height="600"');
    expect(html).toContain('<img src="https://example.com/x.png" alt="remote" loading="lazy" decoding="async">');
  });

  test("a missing image, one outside the folder, one without sizes and an svg are refused", async () => {
    const root = app({ "c/a.md": "# A\n\n![](./gone.jpg)\n\n![](../out.jpg)\n\n![](./nosizes.png)\n\n![](./logo.svg)\n", "out.jpg": "x", "c/nosizes.png": "x", "c/logo.svg": "<svg/>" });
    expect(await refusal(root, { collections: { c: { dir: "c" } } })).toEqual([
      "c/a.md:3: image ./gone.jpg is c/gone.jpg, and there is no such file",
      "c/a.md:5: image ../out.jpg is out.jpg, outside c - an image of the content lives in its collection's folder",
      "c/a.md:7: image ./nosizes.png has no sizes - the build could not make them, and says why above",
      "c/a.md:9: image ./logo.svg is not a .jpg, .jpeg, .png, .webp or .avif - an svg or a gif goes in public/ and is named by its address, /logo.svg",
    ]);
  });
});

describe("languages", () => {
  const i18n = defineI18n({ languages: ["en", "it"], pathnames: { "/blog/[slug]": { it: "/diario/[slug]" } } });
  const blog = (extra: object = {}): ContentConfig => ({ collections: { blog: { dir: "content/blog", url: "/blog/[slug]", languages: true, search: true, ...extra } } });

  test("the folder names the language, the slug ties translations, and the addresses are i18n.ts's", async () => {
    const root = app({
      "content/blog/en/hello.md": "# Hello\n\nSee [the other](../it/hello.md).\n",
      "content/blog/it/hello.md": "# Ciao\n\nTesto.\n\n## Parte\n\nAncora.\n",
      "content/blog/only.md": "---\nlang: it\n---\n# Solo\n",
    });
    const result = await compile(root, blog(), { i18n });
    const entries = result.content.collections.blog!.entries;
    const en = entries.find((e) => e.lang === "en")!;
    expect(en.url).toBe("/en/blog/hello");
    expect(en.alternates).toEqual({ en: "/en/blog/hello", it: "/it/diario/hello" });
    expect(en.html).toContain('<a href="/it/diario/hello">the other</a>');
    expect(entries.find((e) => e.slug === "only")).toMatchObject({ lang: "it", url: "/it/diario/only", alternates: { it: "/it/diario/only" } });
    // one search index per language, under a name that changes with its bytes
    const names = result.search.map((s) => s.name);
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^search-blog-en-[a-z0-9]{8}\.json$/);
    const it = JSON.parse(result.search[1]!.text);
    expect(it.map((r: { heading: string }) => r.heading)).toEqual(["", "Parte"]);
    expect(it[1]).toMatchObject({ url: "/it/diario/hello", id: "parte", title: "Ciao" });
  });

  test("a file in no language, or two, is refused", async () => {
    const root = app({ "content/blog/x.md": "# X\n", "content/blog/en/y.md": "---\nlang: it\n---\n# Y\n", "content/blog/en/z.md": "---\nlang: de\n---\n# Z\n" });
    const problems = await refusal(root, blog(), { i18n });
    expect(problems).toEqual([
      'content/blog/en/y.md:2: lang is "it", and the file is in the folder of "en"',
      'content/blog/en/z.md:2: lang "de" is not one of the languages of i18n.ts, en, it',
      "content/blog/x.md: is in no language - put it in a folder named after one, content/blog/en/, content/blog/it/, or give it lang in its frontmatter",
    ]);
  });
});

describe("the shape of content.ts", () => {
  test("refuses what it cannot read", () => {
    expect(() => checkContentShape({})).toThrow("content.ts: pass { collections:");
    expect(() => checkContentShape({ collections: { Blog: { dir: "b" } } })).toThrow('collection "Blog" is named in lower case');
    expect(() => checkContentShape({ collections: { a: { dir: "/abs" } } })).toThrow("collections.a.dir is a folder from the app root");
    expect(() => checkContentShape({ collections: { a: { dir: "c" }, b: { dir: "c/b" } } })).toThrow('collections.b.dir "c/b" overlaps the dir of a');
    expect(() => checkContentShape({ collections: { a: { dir: "c", url: "/blog/[id]" } } })).toThrow("names the entry with one [slug] or [...slug]");
    expect(() => checkContentShape({ collections: { a: { dir: "c", url: "/[lang]/blog/[slug]" } } })).toThrow("is written without the language");
    expect(() => checkContentShape({ collections: { a: { dir: "c", drafts: true } } })).toThrow("collections.a.drafts is not a setting");
    expect(() => defineContent({ collections: { a: { dir: "c", schema: {} as StandardSchemaV1 } } })).toThrow("collections.a.schema is a Standard Schema");
  });
});

describe("content, read by a loader", () => {
  test("getCollection, getEntry, searchIndex, sitemap and feed read what the build wrote", async () => {
    const i18n = defineI18n({ languages: ["en", "it"] });
    const root = app({
      "content/blog/en/a.md": "---\ntitle: A\ndate: 2026-01-01\n---\nOne.\n",
      "content/blog/en/b.md": "---\ntitle: B\ndate: 2026-03-01\nupdated: 2026-03-02\n---\nTwo.\n",
      "content/blog/it/a.md": "---\ntitle: A it\ndate: 2026-01-01\n---\nUno.\n\n<!-- a note for the author -->\n",
    });
    const result = await compile(root, { collections: { blog: { dir: "content/blog", url: "/blog/[slug]", languages: true, search: true } } }, { i18n });
    mkdirSync(join(root, ".borgo"));
    writeFileSync(join(root, ".borgo", "content.json"), serializeContent(result.content));
    installContent(root);
    expect(content.getCollection("blog").map((e) => `${e.lang}/${e.slug}`)).toEqual(["en/a", "en/b", "it/a"]);
    expect(content.getCollection("blog", { lang: "it" }).map((e) => e.title)).toEqual(["A it"]);
    expect(content.getEntry("blog", "a", { lang: "it" })?.url).toBe("/it/blog/a");
    expect(content.getEntry("blog", "zzz")).toBeUndefined();
    expect(content.searchIndex("blog", { lang: "en" })).toMatch(/^\/assets\/search-blog-en-[a-z0-9]{8}\.json$/);
    expect(content.sitemap("blog")).toEqual([
      { path: "/blog/a", languages: ["en", "it"], lastModified: "2026-01-01" },
      { path: "/blog/b", languages: ["en"], lastModified: "2026-03-02" },
    ]);
    expect(content.feed("blog", { lang: "en" }).map((i) => [i.title, i.url, i.date])).toEqual([
      ["B", "/en/blog/b", "2026-03-01"],
      ["A", "/en/blog/a", "2026-01-01"],
    ]);
    expect(() => content.getCollection("nope")).toThrow('content: no collection "nope" in content.ts - it has "blog"');
    expect(content.feed("blog", { lang: "en", limit: 1, origin: "https://example.com/" })).toHaveLength(1);
    expect(content.llms("blog", { lang: "it" })).toEqual([{ title: "A it", url: "/it/blog/a", description: "Uno.", content: "Uno." }]);
    expect(() => content.feed("blog", { origin: "example.com" })).toThrow("content.feed: origin");
    // (a pattern took fourteen seconds of it: three are far from those, and far from what a stall adds)
    const began = performance.now();
    expect(() => content.feed("blog", { origin: "https://a.example" + "/".repeat(100_000) + "x" })).toThrow("content.feed: origin");
    expect(performance.now() - began).toBeLessThan(3_000);
  });

  test("a feed's html has the site's paths under the origin, and nothing else moved", () => {
    const html = '<a href="/blog/b#x">b</a><a href="#y">y</a><a href="https://o.org/">o</a><a href="//cdn/x">c</a><img src="/assets/a.png" srcset="/assets/a-64.png 64w, /assets/a-128.png 128w">';
    expect(absolute(html, "https://example.com")).toBe(
      '<a href="https://example.com/blog/b#x">b</a><a href="#y">y</a><a href="https://o.org/">o</a><a href="//cdn/x">c</a><img src="https://example.com/assets/a.png" srcset="https://example.com/assets/a-64.png 64w, https://example.com/assets/a-128.png 128w">',
    );
  });
});

describe("what content may not do", () => {
  test("raw html keeps no data- attribute: content cannot mount an island of the app or steer the runtime", async () => {
    const root = app({ "c/a.md": '# A\n\n<div data-borgo-island="Admin" data-borgo-props=\'{"all":true}\' data-borgo-client="load" data-x="1" aria-label="ok">x</div>\n' });
    const html = (await compile(root, { collections: { c: { dir: "c", html: true } } })).content.collections.c!.entries[0]!.html;
    expect(html).toContain('<div aria-label="ok">x</div>');
    expect(html).not.toContain("data-");
  });

  test("raw html is balanced over the entry: a stray closer is dropped, an open tag closed at its end", async () => {
    const root = app({ "c/a.md": "# A\n\n</div></main>\n\n<details>\n<summary>More</summary>\n\nMarkdown **inside**.\n\n</details>\n\nText <a href=\"/x\">open and never closed\n\n<div><span>also open\n" });
    const html = (await compile(root, { collections: { c: { dir: "c", html: true } } })).content.collections.c!.entries[0]!.html;
    expect(html).not.toContain("</main>");
    expect(html).toContain("&lt;/main&gt;");
    expect(html.match(/<\/div>/g)).toHaveLength(1);
    expect(html).toContain("<details>\n<summary>More</summary>");
    expect(html).toContain("<p>Markdown <strong>inside</strong>.</p>\n</details>");
    expect(html).toEndWith("</span></div></a>");
    const all = new Set(DEFAULT_HTML_TAGS);
    expect(sanitizeHtml("<b><i>x</b> y</i>", all)).toBe("<b><i>x</i></b> y");
    expect(sanitizeHtml("<p>a<br>b</br></p>", all)).toBe("<p>a<br>b</p>");
  });

  test("the sanitiser is linear: a megabyte of unclosed tags takes well under a second", async () => {
    const hostile = "<div " + "<a x ".repeat(200_000);
    const { said: out, took } = await timedCall<string>(1000, "../src/content-build", "sanitizeHtml", hostile, new Set(DEFAULT_HTML_TAGS));
    expect(took).toBeLessThan(1000);
    expect(out).not.toContain("<a");
  });

  test("a table of the Markdown scrolls in its box, and a </table> in raw html closes nothing of it", async () => {
    const root = app({ "c/a.md": "# A\n\n| a |\n| - |\n| 1 |\n\n</table></div>\n" });
    const html = (await compile(root, { collections: { c: { dir: "c", html: true } } })).content.collections.c!.entries[0]!.html;
    expect(html.match(/<\/div>/g)).toHaveLength(1);
    expect(html).toContain('<div class="table-wrap" tabindex="0"><table>');
  });

  test("a frontmatter's aliases may not repeat a value, nor name their parent; merge keys and tags are plain values", async () => {
    const laughs = "a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]\nd: [*c, *c, *c, *c, *c, *c, *c, *c, *c]";
    expect(() => splitFrontmatter(`---\n${laughs}\n---\n`, "a.md")).toThrow("a.md:2: the frontmatter repeats a value at b[0] through an alias (*name)");
    expect(() => splitFrontmatter("---\na: &a\n  b: *a\n---\n", "a.md")).toThrow("repeats a value at a.b");
    const wide = Array.from({ length: MAX_FRONTMATTER_NODES + 1 }, (_, i) => `k${i}: ${i}`).join("\n");
    expect(() => splitFrontmatter(`---\n${wide}\n---\n`, "a.md")).toThrow(`has more than ${MAX_FRONTMATTER_NODES} values`);
    expect(splitFrontmatter("---\nbase: &base {x: 1}\nm:\n  <<: *base\n  y: 2\nbin: !!binary aGVsbG8=\nc: !custom foo\n---\n", "a.md").data).toEqual({ base: { x: 1 }, m: { x: 1, y: 2 }, bin: "aGVsbG8=", c: "foo" });
    expect(() => splitFrontmatter("---\n__proto__: {polluted: 1}\n---\n", "a.md")).toThrow('has the key "__proto__" at the top');
    expect(() => splitFrontmatter('---\nwhen: {"$borgoDate": "2026-01-01"}\n---\n', "a.md")).toThrow('has the key "$borgoDate" at when');
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
  });

  test("a schema that returns a key the build does not take, or a value that holds itself, is refused", async () => {
    const proto = JSON.parse('{"title":"x","__proto__":{"admin":true}}');
    const cyclic: Record<string, unknown> = { title: "x" };
    cyclic.self = cyclic;
    for (const [value, said] of [[proto, 'data has the key "__proto__"'], [cyclic, "data.self holds itself"]] as const) {
      const schema: StandardSchemaV1 = { "~standard": { version: 1, vendor: "test", validate: () => ({ value }) } };
      const root = app({ "c/a.md": "# A\n" });
      expect((await refusal(root, { collections: { c: { dir: "c", schema } } }))[0]).toContain(said);
    }
  });

  test("a scheme hidden by a blank, a tab, brackets or an entity is still refused, and so is one link() returns", async () => {
    const root = app({ "c/a.md": "# A\n\n[a](< javascript:alert(1)>) [b](<java\tscript:alert(1)>) [c](jav&#x61;script:alert(1))\n" });
    const problems = await refusal(root, { collections: { c: { dir: "c" } } });
    expect(problems).toHaveLength(3);
    for (const p of problems) expect(p).toContain("is refused");
    const hooked = app({ "c/a.md": "# A\n\n[x](../x.txt)\n", "x.txt": "x" });
    expect(await refusal(hooked, { collections: { c: { dir: "c", link: () => "javascript:alert(1)" } } })).toEqual([
      'c/a.md:3: link ../x.txt: link() returned "javascript:alert(1)", which is refused - an address of that scheme runs code',
    ]);
  });

  test("an image address with a backslash or an entity is refused; one of another site warns, or is refused on request", async () => {
    const root = app({ "c/a.md": "# A\n\n![](.\\\\boat.jpg)\n\n![](https://example.com/x.png)\n", "c/boat.jpg": "x" });
    expect((await refusal(root, { collections: { c: { dir: "c" } } }))[0]).toContain("is refused - write its address with / and without blanks or entities");
    const remote = app({ "c/a.md": "# A\n\n![](https://example.com/x.png)\n" });
    const warned = await compile(remote, { collections: { c: { dir: "c" } } });
    expect(warned.notes[0]).toContain("c/a.md:3: image https://example.com/x.png is loaded from another site");
    expect((await compile(remote, { collections: { c: { dir: "c", remoteImages: "allow" } } })).notes).toEqual([]);
    expect((await refusal(remote, { collections: { c: { dir: "c", remoteImages: "refuse" } } }))[0]).toContain('remoteImages is "refuse"');
  });

  test("title, excerpt, toc and the search rows are plain text: markup in them is text in React", async () => {
    const root = app({ "c/a.md": "# <img src=x onerror=alert(1)> &lt;b&gt;\n\nFirst <script>x()</script> paragraph.\n\n## <i onclick=y()>Hi</i>\n" });
    const result = await compile(root, { collections: { c: { dir: "c", search: true } } });
    const entry = result.content.collections.c!.entries[0]!;
    const page = renderToStaticMarkup(createElement("div", null, createElement("h1", null, entry.title), createElement("p", null, entry.excerpt), ...entry.toc.map((t) => createElement("a", { key: t.id }, t.text))));
    expect(page).not.toMatch(/<(img|script|i|b)[ >]/);
    expect(page).toContain("&lt;b&gt;");
    expect(JSON.parse(result.search[0]!.text)[0].title).toBe(entry.title);
  });
});

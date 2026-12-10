import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkContentShape, content, defineContent, type ContentConfig, type ContentFence, type StandardSchemaV1 } from "../src/content";
import { ContentRefused, compileContent, contentImagePaths, fenceDataAttributes, fenceInfo, serializeContent, type CompileOptions } from "../src/content-build";
import { installContent } from "../src/content-runtime";
import { watchedSide } from "../src/dev";

// What the first two sites built on content.ts could not ask of it: six
// guides at the same addresses on six sites, a changelog that is one file and
// fifteen releases, a block of code that knows which framework it is for, a
// link to another site that opens in a new tab, and a collection that is one
// file without a negated glob.

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "borgo-content-141-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const compile = (root: string, config: ContentConfig, options: Partial<CompileOptions> = {}) => compileContent(config, { root, ...options });

async function problemsOf(run: Promise<unknown>): Promise<string[]> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ContentRefused) return error.problems;
    throw error;
  }
  return [];
}

// what the render service reads: the build's file, through `content`
function install(root: string, built: Awaited<ReturnType<typeof compile>>) {
  mkdirSync(join(root, ".borgo"), { recursive: true });
  writeFileSync(join(root, ".borgo", "content.json"), serializeContent(built.content));
  installContent(root);
}

describe("collections of one site", () => {
  const SITES = ["family", "react", "vue"];
  const guide = (site: string, dir: string) => ({ dir, url: "/docs/[slug]", site, search: true });
  const config = {
    collections: {
      "docs-family": guide("family", "docs"),
      "docs-react": guide("react", "sites/react/docs"),
      "docs-vue": guide("vue", "sites/vue/docs"),
      // on every site: no `site`
      legal: { dir: "legal", url: "/legal/[slug]" },
    },
  } satisfies ContentConfig;
  const files = {
    "docs/getting-started.md": "# Start\n\nPick a framework. [Persistence](./persistence.md#keys), or [the same](/docs/persistence#keys).\n",
    "docs/persistence.md": "# Persistence\n\n## Keys\n\nKeys.\n",
    "sites/react/docs/getting-started.md": "# Start with React\n\n[Hooks](./hooks.md#usesmartstate) and [the terms](/legal/terms).\n",
    "sites/react/docs/hooks.md": "# Hooks\n\n## useSmartState\n\nA hook.\n",
    "sites/vue/docs/getting-started.md": "# Start with Vue\n\n[Composables](/docs/composables).\n",
    "sites/vue/docs/composables.md": "# Composables\n\nOne.\n",
    "legal/terms.md": "# Terms\n\nSee [getting started](/docs/getting-started).\n",
  };

  test("two sites may each have a /docs/getting-started, and each is read by its collection", async () => {
    const root = app(files);
    const built = await compile(root, config, { sites: SITES });
    const at = (name: string) => built.content.collections[name]!.entries.map((e) => `${e.url} ${e.title}`);
    expect(at("docs-family")).toEqual(["/docs/getting-started Start", "/docs/persistence Persistence"]);
    expect(at("docs-react")).toEqual(["/docs/getting-started Start with React", "/docs/hooks Hooks"]);
    expect(at("docs-vue")).toEqual(["/docs/composables Composables", "/docs/getting-started Start with Vue"]);
    expect(built.content.collections["docs-react"]!.sites).toEqual(["react"]);
    expect(built.content.collections.legal!.sites).toBeUndefined();
    // a link inside a site lands on that site's entry, by file or by address
    expect(built.content.collections["docs-family"]!.entries[0]!.html).toContain('<a href="/docs/persistence#keys">Persistence</a>');
    expect(built.content.collections["docs-react"]!.entries[0]!.html).toContain('<a href="/docs/hooks#usesmartstate">Hooks</a>');
    // one search index per collection, so per site
    expect(built.search.map((s) => s.name.replace(/-[a-z0-9]+\.json$/, "")).sort()).toEqual(["search-docs-family", "search-docs-react", "search-docs-vue"]);

    install(root, built);
    expect(content.getCollection("docs-react").map((e) => e.slug)).toEqual(["getting-started", "hooks"]);
    // asked for a site: its own collection answers, another site's has nothing to say
    expect(content.getCollection("docs-react", { site: "react" })).toHaveLength(2);
    expect(content.getCollection("docs-react", { site: "vue" })).toEqual([]);
    expect(content.getEntry("docs-react", "hooks", { site: "vue" })).toBeUndefined();
    expect(content.getEntry("docs-react", "hooks", { site: "react" })!.title).toBe("Hooks");
    expect(content.sitemap("docs-vue", { site: "vue" }).map((e) => e.path)).toEqual(["/docs/composables", "/docs/getting-started"]);
    expect(content.sitemap("docs-vue", { site: "react" })).toEqual([]);
    expect(content.llms("docs-vue", { site: "react" })).toEqual([]);
    expect(content.llms("docs-vue", { site: "vue" }).map((l) => l.url)).toEqual(["/docs/composables", "/docs/getting-started"]);
    expect(content.searchIndex("docs-vue", { site: "vue" })).toMatch(/^\/assets\/search-docs-vue-[a-z0-9]+\.json$/);
    expect(() => content.searchIndex("docs-vue", { site: "react" })).toThrow('is on "vue", and has no search index for the site "react"');
    // a collection of every site answers every site
    expect(content.getCollection("legal", { site: "vue" })).toHaveLength(1);
    expect(content.sitemap("legal", { site: "react" })).toHaveLength(1);
  });

  test("an address held twice on one site is still two pages fighting over it", async () => {
    const root = app({ "a/x.md": "# A\n", "b/x.md": "# B\n", "c/x.md": "# C\n" });
    const both = { collections: { a: { dir: "a", url: "/docs/[slug]", site: ["react", "vue"] }, b: { dir: "b", url: "/docs/[slug]", site: "vue" } } };
    expect(await problemsOf(compile(root, both, { sites: SITES }))).toEqual(["b/x.md: is at /docs/x, as a/x.md is, and both are on the site vue"]);
    // and a collection of every site shares no address with one of a site
    const every = { collections: { a: { dir: "a", url: "/docs/[slug]", site: "react" }, c: { dir: "c", url: "/docs/[slug]" } } };
    expect(await problemsOf(compile(root, every, { sites: SITES }))).toEqual(["c/x.md: is at /docs/x, as a/x.md is, and both are on the site react"]);
    // without `site`, as before
    const plain = { collections: { a: { dir: "a", url: "/docs/[slug]" }, c: { dir: "c", url: "/docs/[slug]" } } };
    expect(await problemsOf(compile(root, plain))).toEqual(["c/x.md: is at /docs/x, as a/x.md is"]);
  });

  test("a link is checked against the entries of its own site, not another's", async () => {
    // /docs/hooks exists on react alone: from vue's guide it leads nowhere
    const root = app({ ...files, "sites/vue/docs/composables.md": "# Composables\n\n[Hooks](/docs/hooks) and [a file](../../react/docs/hooks.md).\n" });
    expect(await problemsOf(compile(root, config, { sites: SITES }))).toEqual([
      "sites/vue/docs/composables.md:3: link /docs/hooks is under the addresses of the collection docs-vue, and none of its entries is at /docs/hooks",
      "sites/vue/docs/composables.md:3: link ../../react/docs/hooks.md is to sites/react/docs/hooks.md, of the collection docs-react, which is on the site react, and this page is on the site vue - write the other site's full address",
    ]);
    // a section that only one site's page has is asked of the page of this site
    const sections = app({ ...files, "sites/vue/docs/getting-started.md": "# Start with Vue\n\n[Keys](/docs/composables#keys).\n" });
    expect(await problemsOf(compile(sections, config, { sites: SITES }))).toEqual([
      "sites/vue/docs/getting-started.md:3: link /docs/composables#keys names #keys, and sites/vue/docs/composables.md has no heading with that id",
    ]);
    // a page of every site may not link by file to an entry only one site has
    const legal = app({ ...files, "legal/terms.md": "# Terms\n\n[Hooks](../sites/react/docs/hooks.md).\n" });
    expect((await problemsOf(compile(legal, config, { sites: SITES })))[0]).toContain("which is on the site react, and this page is on every site");
  });

  test("a site sites.ts does not have, and a site without a sites.ts, are refused by name", async () => {
    const root = app(files);
    expect(await problemsOf(compile(root, config, { sites: ["family", "react"] }))).toEqual(['content.ts: collections.docs-vue.site names "vue", and sites.ts has family, react']);
    expect((await problemsOf(compile(root, config, { sites: null })))[0]).toBe("content.ts: collections.docs-family.site names the site family, and the app has no sites.ts");
    for (const site of ["React", "", [], ["react", "react"], 7]) {
      expect(() => checkContentShape({ collections: { docs: { dir: "docs", site } } })).toThrow("site is the id of a site of sites.ts");
    }
  });
});

describe("a collection of one file", () => {
  const changelog = "# Changelog\n\nWhat changed.\n\n## [1.4.0](https://example.com/compare/v1.3.0...v1.4.0) (2026-12-09)\n\n### Features\n\n* content.ts ([abc1234](https://example.com/commit/abc1234))\n\n### Bug Fixes\n\n* a fix\n\n## [1.3.0](https://example.com/compare/v1.2.0...v1.3.0) (2026-11-02)\n\n### Features\n\n* i18n.ts\n\n## Unreleased notes\n\nNot a release.\n";

  test("file names it, beside any other file of its folder, and its slug is its name", async () => {
    const root = app({ "pkg/CHANGELOG.md": changelog, "pkg/README.md": "# Readme\n", "pkg/src/notes.md": "# Notes\n", "pkg/logo.png": "png" });
    const config = { collections: { changelog: { file: "pkg/CHANGELOG.md", url: () => "/changelog" } } };
    const built = await compile(root, config);
    expect(built.content.collections.changelog!.entries.map((e) => `${e.slug} ${e.file} ${e.url} ${e.title}`)).toEqual(["CHANGELOG pkg/CHANGELOG.md /changelog Changelog"]);
    // the folder is not the collection's: nothing else in it is read, and no image of it is made
    expect(contentImagePaths(root, config)).toEqual([]);
  });

  test("a file that is not there, a dir and a file together, and a file inside another collection are refused", async () => {
    const root = app({ "docs/a.md": "# A\n" });
    expect(await problemsOf(compile(root, { collections: { changelog: { file: "CHANGELOG.md" } } }))).toEqual(['content.ts: the file "CHANGELOG.md" is not there']);
    const shape = (collections: Record<string, unknown>) => () => checkContentShape({ collections });
    expect(shape({ a: { dir: "docs", file: "docs/a.md" } })).toThrow("has a dir and a file");
    expect(shape({ a: { file: "docs/a.txt" } })).toThrow("file is one Markdown file from the app root");
    expect(shape({ a: { file: "/etc/a.md" } })).toThrow("file is one Markdown file from the app root");
    expect(shape({ a: { file: "a.md", exclude: ["x"] } })).toThrow("this collection is one file");
    expect(shape({ docs: { dir: "docs" }, one: { file: "docs/a.md" } })).toThrow("is inside the dir of docs");
    expect(shape({ one: { file: "docs/a.md" }, docs: { dir: "docs" } })).toThrow("overlaps the file of one");
    expect(shape({ one: { file: "docs/a.md" }, two: { file: "docs/a.md" } })).toThrow("is the file of one");
    expect(shape({ a: {} })).toThrow("or give it file, one Markdown file");
    // two files of one folder are two collections, which two dirs could not be
    expect(shape({ changelog: { file: "pkg/CHANGELOG.md" }, readme: { file: "pkg/README.md" } })).not.toThrow();
  });

  test("an image beside it is told where an image of such a collection goes", async () => {
    const root = app({ "pkg/CHANGELOG.md": "# Changelog\n\n![x](./logo.png)\n", "pkg/logo.png": "png" });
    expect(await problemsOf(compile(root, { collections: { changelog: { file: "pkg/CHANGELOG.md" } } }))).toEqual([
      "pkg/CHANGELOG.md:3: image ./logo.png is beside pkg/CHANGELOG.md, a collection of one file, which keeps no images - put it in public/ and name it by its address, /harbour.jpg",
    ]);
  });

  test("borgo dev rebuilds on the one file, and on no other Markdown beside it", () => {
    expect(watchedSide("CHANGELOG.md", ["CHANGELOG.md"])).toBe("app");
    expect(watchedSide("notes/CHANGELOG.md", ["notes/CHANGELOG.md"])).toBe("app");
    expect(watchedSide("notes/README.md", ["notes/CHANGELOG.md"])).toBeNull();
    expect(watchedSide("content/blog/a.md", ["content/blog"])).toBe("app");
    expect(watchedSide("content/blogs/a.md", ["content/blog"])).toBeNull();
  });

  describe("split into entries", () => {
    type Release = { date: string; compare?: string };
    const releaseSchema: StandardSchemaV1<unknown, Release> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate(value) {
          const v = value as Record<string, unknown>;
          if (typeof v.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) return { issues: [{ message: "Expected a date, 2026-12-08", path: ["date"] }] };
          return { value: { date: v.date, ...(typeof v.compare === "string" ? { compare: v.compare } : {}) } };
        },
      },
    };
    const releases = {
      collections: {
        releases: {
          file: "pkg/CHANGELOG.md",
          url: "/changelog/[slug]",
          schema: releaseSchema,
          split: {
            level: 2 as const,
            entry: (h: { text: string; raw: string }) => {
              const m = h.text.match(/^(\d+\.\d+\.\d+\S*) \((\d{4}-\d{2}-\d{2})\)$/);
              return m ? { slug: m[1]!, title: m[1]!, data: { date: m[2]!, compare: h.raw.match(/\]\(([^)]+)\)/)?.[1] } } : null;
            },
          },
        },
      },
    };

    test("a release an entry: its own slug, title, date, address, html and markdown", async () => {
      const root = app({ "pkg/CHANGELOG.md": changelog });
      const built = await compile(root, releases);
      const entries = built.content.collections.releases!.entries;
      expect(entries.map((e) => `${e.slug} ${e.url} ${e.title} ${(e.data as Release).date}`)).toEqual(["1.4.0 /changelog/1.4.0 1.4.0 2026-12-09", "1.3.0 /changelog/1.3.0 1.3.0 2026-11-02"]);
      expect((entries[0]!.data as Release).compare).toBe("https://example.com/compare/v1.3.0...v1.4.0");
      expect(entries[0]!.file).toBe("pkg/CHANGELOG.md");
      // the heading it was cut at is its title, not a line of its html; the file's own opening is nobody's
      expect(entries[0]!.html).toStartWith('<h3 id="features">Features<a class="anchor"');
      expect(entries[0]!.html).toContain("content.ts");
      expect(entries[0]!.html).not.toContain("i18n.ts");
      expect(entries[0]!.html).not.toContain("What changed");
      expect(entries[1]!.html).toContain("i18n.ts");
      expect(entries[1]!.html).not.toContain("Not a release");
      // each entry numbers its own headings: fifteen releases each have a "Features"
      expect(entries.map((e) => e.toc.map((t) => t.id))).toEqual([["features", "bug-fixes"], ["features"]]);
      expect(entries[0]!.markdown).toBe("### Features\n\n* content.ts ([abc1234](https://example.com/commit/abc1234))\n\n### Bug Fixes\n\n* a fix\n");
      expect(entries[0]!.excerpt).toBe("");

      install(root, built);
      // newest first, from the date each release was given
      expect(content.feed("releases").map((i) => `${i.title} ${i.url} ${i.date}`)).toEqual(["1.4.0 /changelog/1.4.0 2026-12-09", "1.3.0 /changelog/1.3.0 2026-11-02"]);
      expect(content.sitemap("releases").map((e) => `${e.path} ${e.lastModified}`)).toEqual(["/changelog/1.4.0 2026-12-09", "/changelog/1.3.0 2026-11-02"]);
      expect(content.getEntry("releases", "1.3.0")!.title).toBe("1.3.0");
    });

    test("split: 2 alone names each entry by its heading, under the file's name in a folder", async () => {
      const root = app({ "pkg/CHANGELOG.md": changelog, "notes/2026.md": "---\nyear: 2026\n---\n\n## March\n\nSpring.\n\n## March\n\nAgain.\n\n# A part\n\nNobody's.\n\n## April\n\nRain.\n" });
      const alone = await compile(root, { collections: { releases: { file: "pkg/CHANGELOG.md", split: 2 } } });
      expect(alone.content.collections.releases!.entries.map((e) => `${e.slug} | ${e.title}`)).toEqual(["140-2026-12-09 | 1.4.0 (2026-12-09)", "130-2026-11-02 | 1.3.0 (2026-11-02)", "unreleased-notes | Unreleased notes"]);
      const folder = await compile(root, { collections: { notes: { dir: "notes", split: 2, url: "/notes/[...slug]" } } });
      const notes = folder.content.collections.notes!.entries;
      // a second heading of the same text is a second slug; a heading above the level closes the entry before it
      expect(notes.map((e) => `${e.slug} ${e.url} ${e.excerpt}`)).toEqual(["2026/march /notes/2026/march Spring.", "2026/march-1 /notes/2026/march-1 Again.", "2026/april /notes/2026/april Rain."]);
      // the file's frontmatter is every entry's
      expect(notes.map((e) => (e.data as { year: number }).year)).toEqual([2026, 2026, 2026]);
    });

    test("what a split cannot make an entry of is said at the heading's line", async () => {
      const root = app({ "pkg/CHANGELOG.md": changelog, "pkg/EMPTY.md": "# Nothing\n\nNo releases.\n" });
      const withEntry = (entry: (h: { text: string }) => unknown) => ({ collections: { releases: { file: "pkg/CHANGELOG.md", url: "/changelog/[slug]", split: { level: 2 as const, entry: entry as never } } } });
      expect(await problemsOf(compile(root, { collections: { releases: { file: "pkg/EMPTY.md", split: 2 } } }))).toEqual(["pkg/EMPTY.md:1: content.ts splits it at its ## headings, and it has none"]);
      expect((await problemsOf(compile(root, withEntry((h) => ({ slug: h.text })))))[0]).toBe('pkg/CHANGELOG.md:5: the slug "1.4.0 (2026-12-09)" becomes part of an address - use letters, digits, - _ . and ~, no spaces, in "1.4.0 (2026-12-09)"');
      expect((await problemsOf(compile(root, withEntry(() => ({ slug: "same" })))))[0]).toContain('has the slug "same", as pkg/CHANGELOG.md does');
      expect((await problemsOf(compile(root, withEntry(() => "1.4.0"))))[0]).toBe("pkg/CHANGELOG.md:5: split.entry returned string - { slug?, title?, data? }, or null to leave the section out");
      expect((await problemsOf(compile(root, withEntry(() => { throw new Error("no version"); }))))[0]).toBe("pkg/CHANGELOG.md:5: split.entry threw on this heading: no version");
      expect((await problemsOf(compile(root, withEntry(() => ({ data: { __proto__: null, $borgoDate: "x" } })))))[0]).toContain("pkg/CHANGELOG.md:5: the data split.entry returned has the key");
      // the schema reads each entry's data, and names the heading whose data it refused
      const dated = { collections: { releases: { ...releases.collections.releases, split: { level: 2 as const, entry: (h: { index: number }) => ({ slug: `r${h.index}`, data: h.index === 1 ? { date: "soon" } : { date: "2026-12-09" } }) } } } };
      expect(await problemsOf(compile(root, dated))).toEqual(["pkg/CHANGELOG.md:15: date: Expected a date, 2026-12-08"]);
      for (const split of [0, 7, 2.5, "2", {}, { level: 2, each: () => null }, { level: 2, entry: "x" }]) {
        expect(() => checkContentShape({ collections: { a: { file: "a.md", split } } })).toThrow("split");
      }
    });

    test("a link to a file that is split names no one entry, and the collection's link() answers it", async () => {
      const files = { "pkg/CHANGELOG.md": changelog, "docs/upgrading.md": "# Upgrading\n\nSee [the changelog](../pkg/CHANGELOG.md).\n" };
      const docs = (link?: (l: { path: string }) => string | undefined) => ({
        collections: { releases: { file: "pkg/CHANGELOG.md", url: "/changelog/[slug]", split: 2 as const }, docs: { dir: "docs", url: "/docs/[slug]", ...(link ? { link } : {}) } },
      });
      expect(await problemsOf(compile(app(files), docs()))).toEqual([
        "docs/upgrading.md:3: link ../pkg/CHANGELOG.md is to pkg/CHANGELOG.md, which content.ts splits into entries - link to the address of one, or give this collection a link() that names where the file is shown",
      ]);
      const built = await compile(app(files), docs(({ path }) => (path === "pkg/CHANGELOG.md" ? "/changelog" : undefined)));
      expect(built.content.collections.docs!.entries[0]!.html).toContain('<a href="/changelog">the changelog</a>');
    });
  });
});

describe("fenced code", () => {
  test("the info string is kept whole: every key=value, and the pre carries the ones a stylesheet may read", async () => {
    expect(fenceInfo('tsx fw=react title="App.tsx" no-check tab-size=2')).toEqual({ lang: "tsx", title: "App.tsx", meta: Object.assign(Object.create(null), { fw: "react", title: "App.tsx", "tab-size": "2" }), info: 'tsx fw=react title="App.tsx" no-check tab-size=2' });
    expect(fenceInfo("fw=vue").lang).toBe("");
    expect(Object.keys(fenceInfo("js __proto__=x constructor=y").meta)).toEqual(["constructor"]);
    // not the caption, not lang, nothing the runtime reads its islands by, and no name that is not a data-* name
    expect(fenceDataAttributes(fenceInfo('tsx fw=react title="App.tsx" file=x lang=y borgo-island=Evil BorgoIsland=z Fw=Vue a_b=c').meta)).toBe(' data-fw="react"');
    // a value cannot close the attribute it is written in
    expect(fenceDataAttributes({ fw: "react", x: '1" onmouseover="e()' })).toBe(' data-fw="react" data-x="1&quot; onmouseover=&quot;e()"');
    // eight at most: a fence is not a place to keep a table
    expect(fenceDataAttributes(Object.fromEntries("abcdefghij".split("").map((k) => [k, "1"]))).match(/data-/g)).toHaveLength(8);
    expect(fenceDataAttributes(fenceInfo('js note="<b>&\'"').meta)).toBe(' data-note="&lt;b&gt;&amp;\'"');
    const root = app({ "docs/a.md": '# A\n\n```tsx fw=react title=App.tsx\nconst a = <b>1</b>;\n```\n\n```ts\nplain();\n```\n' });
    const built = await compile(root, { collections: { docs: { dir: "docs" } } });
    const html = built.content.collections.docs!.entries[0]!.html;
    expect(html).toContain('<figure class="code"><figcaption>App.tsx</figcaption><pre class="code" data-lang="tsx" data-fw="react"><code class="language-tsx">const a = &lt;b&gt;1&lt;/b&gt;;</code></pre></figure>');
    // a fence with nothing but a language is written as it always was
    expect(html).toContain('<pre class="code" data-lang="ts"><code class="language-ts">plain();</code></pre>');
  });

  test("code() is handed each fence and the run it is in, and what it returns is written in its place", async () => {
    const seen: ContentFence[] = [];
    const root = app({
      "docs/a.md":
        "# A\n\nFirst.\n\n```tsx fw=react title=App.tsx\nreact();\n```\n\n```ts fw=vue\nvue();\n```\n```js fw=solid\nsolid();\n```\n\nBetween.\n\n```bash\nbun add x\n```\n\n- in a list:\n\n  ```ts fw=svelte\n  nested();\n  ```\n",
    });
    const config = {
      collections: {
        docs: {
          dir: "docs",
          code: (fence: ContentFence) => {
            seen.push(fence);
            if (!fence.meta.fw) return undefined;
            const tabs = fence.index === 0 ? `<div class="code-set" data-frameworks="${fence.group.map((f) => f.meta.fw).join(" ")}">` : "";
            return `${tabs}<div class="pane" data-fw="${fence.meta.fw}">${fence.html}</div>${fence.index === fence.group.length - 1 ? "</div>" : ""}`;
          },
        },
      },
    };
    const built = await compile(root, config);
    const html = built.content.collections.docs!.entries[0]!.html;
    // three fences with nothing between them are one run; the fourth, after a paragraph, is its own
    expect(html).toContain(
      '<div class="code-set" data-frameworks="react vue solid"><div class="pane" data-fw="react"><figure class="code"><figcaption>App.tsx</figcaption><pre class="code" data-lang="tsx" data-fw="react"><code class="language-tsx">react();</code></pre></figure></div>\n' +
        '<div class="pane" data-fw="vue"><pre class="code" data-lang="ts" data-fw="vue"><code class="language-ts">vue();</code></pre></div>\n' +
        '<div class="pane" data-fw="solid"><pre class="code" data-lang="js" data-fw="solid"><code class="language-js">solid();</code></pre></div></div>\n',
    );
    // undefined is borgo's own html
    expect(html).toContain('<pre class="code" data-lang="bash"><code class="language-bash">bun add x</code></pre>');
    // a fence inside a list is a run of its own
    expect(html).toContain('<div class="code-set" data-frameworks="svelte"><div class="pane" data-fw="svelte">');
    expect(seen.map((f) => `${f.lang} ${f.index}/${f.group.length} ${f.file}:${f.line} ${f.code}`)).toEqual([
      "tsx 0/3 docs/a.md:5 react();",
      "ts 1/3 docs/a.md:9 vue();",
      "js 2/3 docs/a.md:12 solid();",
      "bash 0/1 docs/a.md:18 bun add x",
      "ts 0/1 docs/a.md:24 nested();",
    ]);
    expect(seen[0]!.title).toBe("App.tsx");
    expect(seen[0]!.info).toBe("tsx fw=react title=App.tsx");
    expect(seen[0]!.group[1]).toEqual({ lang: "ts", meta: Object.assign(Object.create(null), { fw: "vue" }), info: "ts fw=vue" });
  });

  test("a code() that throws, or returns what is no html, fails the build at the fence", async () => {
    const root = app({ "docs/a.md": "# A\n\n```ts\nx\n```\n" });
    const withCode = (code: () => unknown) => ({ collections: { docs: { dir: "docs", code: code as never } } });
    expect(await problemsOf(compile(root, withCode(() => { throw new Error("no tabs"); })))).toEqual(["docs/a.md:3: code() threw on this block: no tabs"]);
    expect(await problemsOf(compile(root, withCode(() => 7)))).toEqual(["docs/a.md:3: code() returned number - the html of the block as a string, or undefined for borgo's own"]);
    expect(() => checkContentShape({ collections: { docs: { dir: "docs", code: "x" } } })).toThrow("code is a function");
  });
});

describe("links to other sites", () => {
  const md = "# A\n\n[out](https://example.com/x) [proto](//cdn.example.com/y) [in](/docs/b) [file](./b.md) [mail](mailto:a@example.com) [frag](#here)\n\n## Here\n";
  const files = { "docs/a.md": md, "docs/b.md": "# B\n" };
  const htmlOf = async (externalLinks?: { rel?: string; target?: "_blank" }) =>
    (await compile(app(files), { collections: { docs: { dir: "docs", url: "/docs/[slug]", ...(externalLinks ? { externalLinks } : {}) } } })).content.collections.docs!.entries[0]!.html;

  test("without the setting a link out is written as any other, as before", async () => {
    expect(await htmlOf()).toContain('<a href="https://example.com/x">out</a> <a href="//cdn.example.com/y">proto</a> <a href="/docs/b">in</a>');
  });

  test("rel and target go on the links that leave the site, and on no other", async () => {
    const html = await htmlOf({ rel: "noreferrer nofollow", target: "_blank" });
    expect(html).toContain('<a href="https://example.com/x" rel="noreferrer nofollow noopener" target="_blank">out</a>');
    expect(html).toContain('<a href="//cdn.example.com/y" rel="noreferrer nofollow noopener" target="_blank">proto</a>');
    expect(html).toContain('<a href="/docs/b">in</a> <a href="/docs/b">file</a> <a href="mailto:a@example.com">mail</a> <a href="#here">frag</a>');
    // a rel alone opens nothing, and gains nothing
    expect(await htmlOf({ rel: "nofollow" })).toContain('<a href="https://example.com/x" rel="nofollow">out</a>');
    // a new tab is never handed the page that opened it, whether rel was written or not
    expect(await htmlOf({ target: "_blank" })).toContain('<a href="https://example.com/x" rel="noopener" target="_blank">out</a>');
    expect(await htmlOf({ rel: "noopener", target: "_blank" })).toContain('rel="noopener" target="_blank"');
  });

  test("a rel that is not link types, and a target that is not _blank, are refused where they are written", () => {
    const shape = (externalLinks: unknown) => () => defineContent({ collections: { docs: { dir: "docs", externalLinks: externalLinks as never } } });
    for (const rel of ['noopener" onclick="x()', "NoOpener", "noopener  noreferrer", "", 7]) expect(shape({ rel })).toThrow("externalLinks.rel is link types");
    for (const target of ["_self", "_top", "frame", '_blank" x="']) expect(shape({ target })).toThrow('externalLinks.target is "_blank"');
    expect(shape({ title: "x" })).toThrow("externalLinks.title is not a setting");
    expect(shape("noopener")).toThrow("externalLinks is { rel?, target? }");
    expect(shape({ rel: "noopener noreferrer", target: "_blank" })).not.toThrow();
  });
});

// a Windows checkout with core.autocrlf writes every line with \r\n
describe("a file with CRLF line endings", () => {
  test("no \\r reaches the entry: not its markdown, its html, its excerpt, its data or its code", async () => {
    const text = "---\ntitle: Hi\ndescription: |\n  two\n  lines\n---\n\nOne line\nsecond.\n\n## A heading\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
    const root = app({ "docs/crlf.md": text.replaceAll("\n", "\r\n"), "docs/cr.md": "# Old Mac\r\rBody\rmore.\r", "docs/lf.md": text, "log/CHANGELOG.md": "# Log\r\n\r\n## 1.0.0\r\n\r\n* one\r\n* two\r\n" });
    const built = await compile(root, { collections: { docs: { dir: "docs", search: true }, log: { file: "log/CHANGELOG.md", split: 2 } } });
    const [cr, crlf, lf] = built.content.collections.docs!.entries;
    expect(JSON.stringify(built.content)).not.toContain("\\r");
    expect(built.search.every((s) => !s.text.includes("\\r"))).toBe(true);
    // and it is the entry a checkout with \n gives, byte for byte
    expect({ ...crlf, slug: "", file: "" }).toEqual({ ...lf, slug: "", file: "" });
    expect(crlf!.markdown).toBe("\nOne line\nsecond.\n\n## A heading\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    expect((crlf!.data as { description: string }).description).toBe("two\nlines\n");
    expect(cr!.markdown).toBe("# Old Mac\n\nBody\nmore.\n");
    expect(built.content.collections.log!.entries[0]!.markdown).toBe("* one\n* two\n");
  });
});

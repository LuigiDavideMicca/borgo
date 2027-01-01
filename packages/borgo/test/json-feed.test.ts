import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSiteFiles } from "../src/export";
import { defineFeeds, type FeedDeclaration, type FeedItem } from "../src/feeds";
import { defineI18n } from "../src/i18n";
import { feedLinks, siteFileRoutes } from "../src/metadata-routes";

const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
const routes = [{ pattern: "/" }];
const item = (more: Partial<FeedItem> = {}): FeedItem => ({ title: "One", url: "/blog/one", date: "2026-12-07T10:00:00+01:00", ...more });
const feed = (more: Partial<FeedDeclaration> = {}): FeedDeclaration => ({ path: "/feed.json", format: "json", title: "Blog", items: () => [item()], ...more });
const answer = async (config: Parameters<typeof defineFeeds>[0], path = "/feed.json", i18n?: ReturnType<typeof defineI18n>) => {
  const res = await siteFileRoutes({ routes, feeds: defineFeeds(config), i18n }).match(path)!(context);
  return { res, text: await res.text() };
};

describe("a feed of format json", () => {
  test("is JSON Feed 1.1: the feed's own fields, and an item per item", async () => {
    const { res, text } = await answer({
      origin: "https://example.com",
      feeds: [
        feed({
          description: "Notes",
          link: "/blog",
          author: { name: "Ada", email: "ada@example.com", url: "https://ada.example" },
          items: () => [
            item({ summary: "Short", content: "<p>a & <b>b</b></p>", updated: "2026-12-08", author: "Bob", id: "tag:example.com,2026:one" }),
            item({ title: "Two", url: "https://elsewhere.example/x", date: new Date(Date.UTC(2026, 10, 1)) }),
          ],
        }),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
    const doc = JSON.parse(text);
    expect(doc).toEqual({
      version: "https://jsonfeed.org/version/1.1",
      title: "Blog",
      home_page_url: "https://example.com/blog",
      feed_url: "https://example.com/feed.json",
      description: "Notes",
      authors: [{ name: "Ada", url: "https://ada.example" }],
      items: [
        {
          id: "tag:example.com,2026:one",
          url: "https://example.com/blog/one",
          title: "One",
          content_html: "<p>a & <b>b</b></p>",
          summary: "Short",
          date_published: "2026-12-07T09:00:00.000Z",
          date_modified: "2026-12-08T00:00:00.000Z",
          authors: [{ name: "Bob" }],
        },
        {
          id: "https://elsewhere.example/x",
          url: "https://elsewhere.example/x",
          title: "Two",
          content_text: "Two",
          date_published: "2026-11-01T00:00:00.000Z",
        },
      ],
    });
    // an email is no field of a JSON Feed author: it is not written anywhere
    expect(text).not.toContain("ada@example.com");
  });

  test("every item has one of the two contents the format requires: its html, or its summary or title as text", async () => {
    const { text } = await answer({ origin: "https://example.com", feeds: [feed({ items: () => [item({ summary: "Short" }), item({ url: "/b" }), item({ url: "/c", content: "<p>x</p>" })] })] });
    const items = JSON.parse(text).items as Array<Record<string, string | undefined>>;
    expect(items.map((i) => [i.content_text, i.content_html])).toEqual([
      ["Short", undefined],
      ["One", undefined],
      [undefined, "<p>x</p>"],
    ]);
  });

  test("a hostile text is a string and nothing else: quotes, controls, a lone surrogate, a closing script tag", async () => {
    const hostile = `"},{"id":"injected"}],"x":"</script><script>alert(1)</script>${String.fromCharCode(0, 0x1f, 0x2028)}\ud800\\`;
    const { text } = await answer({ origin: "https://example.com", feeds: [feed({ title: hostile, items: () => [item({ title: hostile, summary: hostile, content: hostile, author: hostile, id: "x" + hostile.replace(/[\u0000-\u001f]/g, "") })] })] });
    const doc = JSON.parse(text);
    expect(doc.title).toBe(hostile);
    expect(doc.items).toHaveLength(1);
    expect(Object.keys(doc).sort()).toEqual(["feed_url", "home_page_url", "items", "title", "version"]);
    expect(doc.items[0].title).toBe(hostile);
    expect(doc.items[0].content_html).toBe(hostile);
    expect(doc.items[0].authors).toEqual([{ name: hostile }]);
    // the bytes are text a strict reader takes: no raw control character, no half of a pair
    expect(/[\u0000-\u0009\u000b-\u001f]/.test(text)).toBe(false);
    expect(text.isWellFormed()).toBe(true);
  });

  test("an id need not be a URI, as Atom's must, and no author is required", async () => {
    const { text } = await answer({ origin: "https://example.com", feeds: [feed({ items: () => [item({ id: "post-1" })] })] });
    const doc = JSON.parse(text);
    expect(doc.items[0].id).toBe("post-1");
    expect(doc.authors).toBeUndefined();
  });

  test("the items are checked as every feed's are", async () => {
    const bad = (items: unknown) => answer({ origin: "https://example.com", feeds: [feed({ items: () => items as never })] });
    await expect(bad([{ title: "", url: "/a", date: "2026-12-07" }])).rejects.toThrow("title is empty");
    await expect(bad([{ title: "A", url: "javascript:alert(1)", date: "2026-12-07" }])).rejects.toThrow("a path or an http(s) address");
    await expect(bad([{ title: "A", url: "/a", date: "soon" }])).rejects.toThrow("is not a date");
  });

  test("one per language under /[lang], with its language", async () => {
    const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", origin: "https://example.com" });
    const config = { feeds: [feed({ path: "/[lang]/feed.json", title: ({ lang }) => (lang === "it" ? "Il blog" : "The blog") })] };
    const { text } = await answer(config, "/it/feed.json", i18n);
    const doc = JSON.parse(text);
    expect(doc.language).toBe("it");
    expect(doc.title).toBe("Il blog");
    expect(doc.feed_url).toBe("https://example.com/it/feed.json");
    expect(doc.home_page_url).toBe("https://example.com/it");
  });

  test("is linked from the head as application/feed+json", () => {
    const { shell } = feedLinks({ routes, feeds: defineFeeds({ origin: "https://example.com", feeds: [feed({ title: 'The "blog"' })] }) });
    expect(shell).toBe('<link rel="alternate" type="application/feed+json" title="The &quot;blog&quot;" href="https://example.com/feed.json">');
    expect(feedLinks({ routes, feeds: defineFeeds({ origin: "https://example.com", feeds: [feed({ head: false })] }) }).shell).toBe("");
  });

  test("another format is refused, naming the three", () => {
    expect(() => defineFeeds({ feeds: [feed({ format: "yaml" as never })] })).toThrow('format is "rss", "atom" or "json"');
  });

  test("borgo export writes the bytes the render service answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-json-feed-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const feeds = defineFeeds({ origin: "https://example.com", feeds: [feed()] });
    const { written } = await writeSiteFiles(dir, { routes, feeds }, context, new Set(["/"]), () => null);
    expect(written).toEqual([{ path: "/feed.json", note: "a feed of feeds.ts" }]);
    const served = await (await siteFileRoutes({ routes, feeds }).match("/feed.json")!(context)).text();
    expect(readFileSync(join(dir, "feed.json"), "utf8")).toBe(served);
  });
});

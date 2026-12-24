import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSiteFiles } from "../src/export";
import { defineFeeds, type FeedDeclaration, type FeedItem } from "../src/feeds";
import { defineI18n, localizeHead } from "../src/i18n";
import { pagePayload } from "../src/i18n-server";
import { feedAddresses, feedLinks, refuseSiteFileConflicts, siteFileRoutes, type SiteFiles } from "../src/metadata-routes";
import { robotsText } from "../src/metadata-xml";
import { defineRobots } from "../src/robots";
import { defineSitemap } from "../src/sitemap";
import { child, children, parseXml } from "./xml-wellformed";

const ch = (code: number) => String.fromCharCode(code);
const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
const routes = [{ pattern: "/" }];

describe("robots.ts", () => {
  test.each([
    [{}, "rules is required"],
    [{ rules: [] }, "rules is empty"],
    [{ rules: [null] }, "is not an object"],
    [{ rules: { userAgent: [] } }, "userAgent is empty"],
    [{ rules: { userAgent: `Googlebot${ch(10)}Disallow: /` } }, "is not a crawler's name"],
    [{ rules: { userAgent: "Google bot" } }, "is not a crawler's name"],
    [{ rules: { disallow: `/private${ch(10)}Allow: /` } }, "a space, a # or a control character"],
    [{ rules: { disallow: `/private${ch(13)}` } }, "control character"],
    [{ rules: { allow: "/a #b" } }, "a space, a #"],
    [{ rules: { allow: "admin" } }, "must start with / or *"],
    [{ rules: { allow: 3 } }, "is a string or a list of strings"],
    [{ rules: { crawlDelay: -1 } }, "crawlDelay is a number of seconds"],
    [{ rules: {}, sitemap: "/sitemap.xml" }, "must be an absolute http(s) address"],
    [{ rules: {}, sitemap: [`https://example.com/s.xml${ch(10)}Disallow: /`] }, "with no space"],
    [{ rules: {}, sitemap: "javascript:alert(1)" }, "must be an absolute http(s) address"],
    [{ rules: {}, host: "example.com\nDisallow: /" }, "host is a host name"],
  ])("%o is refused: %s", (config, message) => {
    expect(() => defineRobots(config as never)).toThrow(message);
  });

  test("written as Next writes it: a group per rule, then the sitemaps", () => {
    const robots = defineRobots({
      rules: [
        { userAgent: "*", allow: "/", disallow: ["/api/", "/account"] },
        { userAgent: ["GPTBot", "CCBot"], disallow: "/" },
        { userAgent: "Slowbot", crawlDelay: 10 },
      ],
      host: "example.com",
    });
    expect(robotsText(robots, "https://example.com/sitemap.xml")).toBe(
      [
        "User-Agent: *",
        "Allow: /",
        "Disallow: /api/",
        "Disallow: /account",
        "",
        "User-Agent: GPTBot",
        "User-Agent: CCBot",
        "Disallow: /",
        "",
        "User-Agent: Slowbot",
        "Disallow:",
        "Crawl-delay: 10",
        "",
        "Host: example.com",
        "Sitemap: https://example.com/sitemap.xml",
        "",
      ].join("\n"),
    );
  });

  test("its own sitemap is named unless it names others or says false, and a path is escaped", () => {
    expect(robotsText(defineRobots({ rules: { disallow: "/città" } }), null)).toBe("User-Agent: *\nDisallow: /citt%C3%A0\n\n");
    expect(robotsText(defineRobots({ rules: {}, sitemap: false }), "https://example.com/sitemap.xml")).not.toContain("Sitemap");
    expect(robotsText(defineRobots({ rules: {}, sitemap: ["https://a.example/x.xml", "https://b.example/ü.xml"] }), "https://example.com/sitemap.xml")).toEndWith(
      "Sitemap: https://a.example/x.xml\nSitemap: https://b.example/%C3%BC.xml\n",
    );
  });

  test("answered at /robots.txt as plain text, the sitemap of sitemap.ts under its origin, cached until the next build", async () => {
    const routesOf = siteFileRoutes({ routes, robots: defineRobots({ rules: { allow: "/" } }), sitemap: defineSitemap({ origin: "https://example.com" }) });
    const res = await routesOf.match("/robots.txt")!(context);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("User-Agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n");
    expect(routesOf.policies[0]).toEqual({ pattern: "/robots.txt", module: { revalidate: "manual" } });
  });

  test("no robots.ts answers nothing at /robots.txt: public/robots.txt, if any, is the front's", () => {
    expect(siteFileRoutes({ routes, sitemap: defineSitemap({ origin: "https://example.com" }) }).match("/robots.txt")).toBeNull();
  });

  test("public/robots.txt beside robots.ts fails the build", () => {
    expect(() => refuseSiteFileConflicts({ routes, robots: defineRobots({ rules: {} }) }, (p) => p === "/robots.txt", () => false)).toThrow(
      "robots.ts: public/robots.txt is a file too",
    );
  });
});

const item = (more: Partial<FeedItem> = {}): FeedItem => ({ title: "Hello", url: "/blog/hello", date: "2026-12-01T10:00:00Z", ...more });
const feed = (more: Partial<FeedDeclaration> = {}): FeedDeclaration => ({ path: "/feed.xml", title: "Blog", items: () => [item()], ...more });
const answer = async (config: Parameters<typeof defineFeeds>[0], path = "/feed.xml", i18n?: ReturnType<typeof defineI18n>) => {
  const res = await siteFileRoutes({ routes, feeds: defineFeeds(config), i18n }).match(path)!(context);
  return { res, text: await res.text() };
};

describe("feeds.ts", () => {
  test.each([
    [{ feeds: [feed({ path: "feed.xml" })] }, "must be a path starting with /"],
    [{ feeds: [feed({ path: "/blog/[slug]/feed.xml" })] }, "names a param"],
    [{ feeds: [feed({ path: "/en/[lang]/feed.xml" })] }, "names a param"],
    [{ feeds: [feed({ path: "/api/feed.xml" })] }, "is under /api, which is borgo's own"],
    [{ feeds: [feed({ path: "/[lang]/api/feed" })] }, "is under /api"],
    [{ feeds: [feed({ path: "/assets/feed.xml" })] }, "is under /assets, which is borgo's own"],
    [{ feeds: [feed({ path: "/sitemap.xml" })] }, "is an address of sitemap.ts or robots.ts"],
    [{ feeds: [feed({ path: "/sitemaps/1.xml" })] }, "is an address of sitemap.ts"],
    [{ feeds: [feed({ path: "/" })] }, "is the home page"],
    [{ feeds: [feed({ path: "/caf%C3%A9.xml" })] }, "is written decoded"],
    [{ feeds: [feed(), feed()] }, "is declared twice"],
    [{ feeds: [feed({ format: "yaml" as never })] }, 'format is "rss", "atom" or "json"'],
    [{ feeds: [feed({ title: undefined as never })] }, "title is required"],
    [{ feeds: [feed({ items: [] as never })] }, "items is a function"],
    [{ feeds: [feed({ link: "javascript:alert(1)" })] }, "link is a path of the site or an http(s) address"],
    [{ feeds: [feed({ author: { name: "A", email: "not an email" } })] }, "email is not an address"],
    [{ feeds: [feed({ revalidate: -1 })] }, "revalidate must be a positive number"],
    [{ origin: "https://example.com/blog", feeds: [] }, "a scheme and a host only"],
    [{ feeds: "x" }, "pass { origin?, feeds: [...] }"],
  ])("%o is refused: %s", (config, message) => {
    expect(() => defineFeeds(config as never)).toThrow(message);
  });

  test("RSS 2.0: the channel and its items, dates in RFC 822, links under the origin, the content whole", async () => {
    const html = `<p>a ]]> b & <b>c</b></p>`;
    const { res, text } = await answer({
      origin: "https://example.com",
      feeds: [feed({ description: "Notes", items: () => [item({ summary: "Short", content: html, author: { name: "Ada", email: "ada@example.com" } }), item({ title: "Two", url: "https://elsewhere.example/x", date: new Date(Date.UTC(2026, 10, 1)), author: "Bob", id: "post-2" })] })],
    });
    expect(res.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    const rss = parseXml(text);
    expect(rss.name).toBe("rss");
    expect(rss.attrs.version).toBe("2.0");
    const channel = child(rss, "channel")!;
    expect(child(channel, "title")!.text).toBe("Blog");
    expect(child(channel, "link")!.text).toBe("https://example.com/");
    expect(child(channel, "description")!.text).toBe("Notes");
    expect(child(channel, "lastBuildDate")!.text).toBe("Tue, 01 Dec 2026 10:00:00 GMT");
    expect(child(channel, "atom:link")!.attrs).toEqual({ href: "https://example.com/feed.xml", rel: "self", type: "application/rss+xml" });
    const [first, second] = children(channel, "item");
    expect(child(first!, "link")!.text).toBe("https://example.com/blog/hello");
    expect(child(first!, "guid")!.attrs.isPermaLink).toBe("true");
    expect(child(first!, "pubDate")!.text).toBe("Tue, 01 Dec 2026 10:00:00 GMT");
    expect(child(first!, "description")!.text).toBe("Short");
    expect(child(first!, "content:encoded")!.text).toBe(html);
    expect(child(first!, "author")!.text).toBe("ada@example.com (Ada)");
    expect(child(second!, "link")!.text).toBe("https://elsewhere.example/x");
    expect(child(second!, "guid")!.text).toBe("post-2");
    expect(child(second!, "guid")!.attrs.isPermaLink).toBe("false");
    expect(child(second!, "dc:creator")!.text).toBe("Bob");
  });

  test("Atom: ids, RFC 3339 dates, the self link, the html content escaped", async () => {
    const { res, text } = await answer({
      origin: "https://example.com",
      feeds: [feed({ path: "/atom.xml", format: "atom", author: "Ada", link: "/blog", items: () => [item({ content: "<p>x</p>", updated: "2026-12-05T00:00:00Z", id: "tag:example.com,2026:hello" })] })],
    }, "/atom.xml");
    expect(res.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    const doc = parseXml(text);
    expect(doc.name).toBe("feed");
    expect(doc.attrs.xmlns).toBe("http://www.w3.org/2005/Atom");
    expect(child(doc, "id")!.text).toBe("https://example.com/atom.xml");
    expect(child(doc, "updated")!.text).toBe("2026-12-05T00:00:00.000Z");
    expect(children(doc, "link").map((l) => l.attrs)).toEqual([
      { href: "https://example.com/blog", rel: "alternate", type: "text/html" },
      { href: "https://example.com/atom.xml", rel: "self", type: "application/atom+xml" },
    ]);
    expect(child(child(doc, "author")!, "name")!.text).toBe("Ada");
    const entry = child(doc, "entry")!;
    expect(child(entry, "id")!.text).toBe("tag:example.com,2026:hello");
    expect(child(entry, "published")!.text).toBe("2026-12-01T10:00:00.000Z");
    expect(child(entry, "updated")!.text).toBe("2026-12-05T00:00:00.000Z");
    expect(child(entry, "content")!.attrs.type).toBe("html");
    expect(child(entry, "content")!.text).toBe("<p>x</p>");
  });

  test("a title, a summary or a url cannot write markup of its own, and a character XML has no place for is replaced", async () => {
    const evil = `</title><script>alert(1)</script>${ch(0)}${ch(0xd800)}&amp;`;
    for (const format of ["rss", "atom"] as const) {
      const { text } = await answer({
        origin: "https://example.com",
        feeds: [feed({ format, title: evil, description: evil, author: evil, items: () => [item({ title: evil, summary: evil, content: evil + "]]>", url: '/x"><y' })] })],
      });
      const doc = parseXml(text);
      const root = format === "rss" ? child(doc, "channel")! : doc;
      const entry = child(root, format === "rss" ? "item" : "entry")!;
      const clean = `</title><script>alert(1)</script>${ch(0xfffd)}${ch(0xfffd)}&amp;`;
      expect(child(root, "title")!.text).toBe(clean);
      expect(child(entry, "title")!.text).toBe(clean);
      expect(child(entry, format === "rss" ? "description" : "summary")!.text).toBe(clean);
      expect(child(entry, format === "rss" ? "content:encoded" : "content")!.text).toBe(clean + "]]>");
      const link = format === "rss" ? child(entry, "link")!.text : child(entry, "link")!.attrs.href;
      expect(link).toBe("https://example.com/x%22%3E%3Cy");
      expect(entry.children.map((c) => c.name)).toEqual(
        format === "rss" ? ["title", "link", "guid", "pubDate", "description", "content:encoded", "dc:creator"] : ["title", "link", "id", "published", "updated", "summary", "content"],
      );
    }
  });

  test.each([
    [{ title: "" }, "title is empty"],
    [{ url: "//evil.example/x" }, "a path or an http(s) address"],
    [{ url: "javascript:alert(1)" }, "a path or an http(s) address"],
    [{ date: "someday" }, "is not a date"],
    [{ updated: "never" }, "is not a date"],
    [{ date: "2026-02-30" }, "is not a date"],
    [{ date: new Date(-8.64e15) }, "years 1 to 9999"],
    [{ summary: 3 as never }, "summary is a string"],
    [{ author: { name: "" } }, "is a name, or { name"],
    [{ id: "" }, "id is a non-empty string"],
  ])("an item %o is refused: %s", async (bad, message) => {
    await expect(answer({ origin: "https://example.com", feeds: [feed({ items: () => [item(bad as Partial<FeedItem>)] })] })).rejects.toThrow(message);
  });

  test("an Atom entry with no author anywhere is refused, and an id that is no URI", async () => {
    await expect(answer({ origin: "https://example.com", feeds: [feed({ format: "atom" })] })).rejects.toThrow("an Atom feed names an author for every entry");
    await expect(answer({ origin: "https://example.com", feeds: [feed({ format: "atom", author: "A", items: () => [item({ id: "post 1" })] })] })).rejects.toThrow("is not a URI");
  });

  test("items() that returns no list is refused", async () => {
    await expect(answer({ origin: "https://example.com", feeds: [feed({ items: () => ({}) as never })] })).rejects.toThrow("items() must return a list");
  });

  test("an empty feed is a feed, dated when it was written", async () => {
    const { text } = await answer({ origin: "https://example.com", feeds: [feed({ items: () => [] })] });
    expect(children(child(parseXml(text), "channel")!, "item")).toHaveLength(0);
  });
});

describe("a feed per language", () => {
  const i18n = defineI18n({ languages: ["en", "it"], origin: "https://example.com" });
  const config = {
    feeds: [
      feed({
        path: "/[lang]/blog/feed.xml",
        title: ({ lang }: { lang?: string }) => (lang === "it" ? "Il blog" : "The blog"),
        link: "/[lang]/blog",
        items: ({ lang }: { lang?: string }) => (lang === "it" ? [item({ title: "Ciao", url: "/it/blog/ciao" })] : [item()]),
      }),
      feed({ path: "/updates.xml", title: "Updates", format: "atom", author: "Team" }),
      feed({ path: "/hidden.xml", title: "Hidden", head: false }),
    ],
  };

  test("one address per language, each written in its own", async () => {
    expect(feedAddresses(defineFeeds(config), i18n).map((a) => a.path)).toEqual(["/en/blog/feed.xml", "/it/blog/feed.xml", "/updates.xml", "/hidden.xml"]);
    const { text } = await answer(config, "/it/blog/feed.xml", i18n);
    const channel = child(parseXml(text), "channel")!;
    expect(child(channel, "title")!.text).toBe("Il blog");
    expect(child(channel, "language")!.text).toBe("it");
    expect(child(channel, "link")!.text).toBe("https://example.com/it/blog");
    expect(children(channel, "item").map((i) => child(i, "title")!.text)).toEqual(["Ciao"]);
  });

  test("the head links: a language's feeds to its pages, the others in the shell of every page, none for head: false", () => {
    const { shell, byLanguage } = feedLinks({ routes, i18n, feeds: defineFeeds(config) });
    expect(byLanguage).toEqual({
      en: [{ rel: "alternate", type: "application/rss+xml", title: "The blog", href: "https://example.com/en/blog/feed.xml" }],
      it: [{ rel: "alternate", type: "application/rss+xml", title: "Il blog", href: "https://example.com/it/blog/feed.xml" }],
    });
    expect(shell).toBe('<link rel="alternate" type="application/atom+xml" title="Updates" href="https://example.com/updates.xml">');
  });

  test("a title that would close the attribute is escaped in the shell", () => {
    const { shell } = feedLinks({ routes, feeds: defineFeeds({ origin: "https://example.com", feeds: [feed({ title: `"><script>x</script>` })] }) });
    expect(shell).toBe('<link rel="alternate" type="application/rss+xml" title="&quot;&gt;&lt;script&gt;x&lt;/script&gt;" href="https://example.com/feed.xml">');
  });

  test("/[lang]/ without i18n.ts or an address two feeds share fail the build", () => {
    const none = () => false;
    expect(() => refuseSiteFileConflicts({ routes, feeds: defineFeeds({ origin: "https://example.com", feeds: [feed({ path: "/[lang]/feed.xml" })] }) }, none, none)).toThrow(
      "there is no i18n.ts to name them",
    );
    expect(() => refuseSiteFileConflicts({ routes, i18n, feeds: defineFeeds({ feeds: [feed({ path: "/[lang]/feed.xml" }), feed({ path: "/it/feed.xml" })] }) }, none, none)).toThrow(
      "/it/feed.xml is the address of two feeds",
    );
    // no origin is the boot's to refuse: BORGO_ORIGIN may give it there
    expect(() => refuseSiteFileConflicts({ routes, feeds: defineFeeds({ feeds: [feed()] }) }, none, none)).not.toThrow();
    expect(() => refuseSiteFileConflicts({ routes: [{ pattern: "/feed.xml" }], feeds: defineFeeds({ origin: "https://example.com", feeds: [feed()] }) }, none, none)).toThrow(
      "/feed.xml is also the address of a page",
    );
  });

  test("declared to the front with each feed's own policy", () => {
    const files: SiteFiles = { routes, i18n, feeds: defineFeeds({ feeds: [feed({ path: "/[lang]/feed.xml", revalidate: 600, tags: ["posts"] })] }) };
    expect(siteFileRoutes(files).policies).toEqual([
      { pattern: "/en/feed.xml", module: { revalidate: 600, tags: ["posts"] } },
      { pattern: "/it/feed.xml", module: { revalidate: 600, tags: ["posts"] } },
    ]);
  });
});

describe("borgo export writes them", () => {
  const i18n = defineI18n({ languages: ["en", "it"], origin: "https://example.com" });
  const routes = [
    { pattern: "/" },
    { pattern: "/en/about", i18n: { lang: "en", key: "/about" }, fixed: { lang: "en" } },
    { pattern: "/it/about", i18n: { lang: "it", key: "/about" }, fixed: { lang: "it" } },
    { pattern: "/en/blog/:slug", i18n: { lang: "en", key: "/blog/[slug]" }, fixed: { lang: "en" } },
    { pattern: "/it/blog/:slug", i18n: { lang: "it", key: "/blog/[slug]" }, fixed: { lang: "it" } },
  ];
  const files = (more: Partial<SiteFiles> = {}): SiteFiles => ({
    routes,
    i18n,
    sitemap: defineSitemap({ entries: () => [{ path: "/blog/a" }] }),
    robots: defineRobots({ rules: { allow: "/" } }),
    feeds: defineFeeds({ feeds: [feed({ path: "/[lang]/feed.xml" })] }),
    ...more,
  });
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const scratch = () => {
    const d = mkdtempSync(join(tmpdir(), "borgo-site-files-"));
    dirs.push(d);
    return d;
  };

  test("the files at their addresses, and an address without a page left out of the sitemap and of the alternates, said", async () => {
    const dir = scratch();
    const exported = new Set(["/", "/en/about", "/it/about", "/en/blog/a"]);
    const { written, skipped } = await writeSiteFiles(dir, files(), context, exported, () => null);
    expect(written.map((w) => w.path)).toEqual(["/robots.txt", "/sitemap.xml", "/en/feed.xml", "/it/feed.xml"]);
    expect(skipped).toEqual([{ pattern: "/sitemap.xml", reason: "leaves out /it/blog/a: this export has no page there" }]);
    const urls = children(parseXml(readFileSync(join(dir, "sitemap.xml"), "utf8")), "url");
    expect(urls.map((u) => child(u, "loc")!.text)).toEqual([
      "https://example.com/",
      "https://example.com/en/about",
      "https://example.com/it/about",
      "https://example.com/en/blog/a",
    ]);
    expect(children(urls[1]!, "xhtml:link")).toHaveLength(3);
    expect(children(urls[3]!, "xhtml:link")).toHaveLength(0);
    expect(readFileSync(join(dir, "robots.txt"), "utf8")).toContain("Sitemap: https://example.com/sitemap.xml");
    expect(parseXml(readFileSync(join(dir, "it", "feed.xml"), "utf8")).name).toBe("rss");
  });

  test("a sitemap over one file's limits is written as an index and its parts", async () => {
    const dir = scratch();
    const many = Array.from({ length: 50_001 }, (_, i) => ({ path: `/p${i}` }));
    const exported = new Set(many.map((m) => m.path));
    const { written } = await writeSiteFiles(
      dir,
      { routes: [{ pattern: "/:slug" }], sitemap: defineSitemap({ origin: "https://example.com", entries: () => many }) },
      context,
      exported,
      () => null,
    );
    expect(written.map((w) => w.path)).toEqual(["/sitemap.xml", "/sitemaps/1.xml", "/sitemaps/2.xml"]);
    expect(children(parseXml(readFileSync(join(dir, "sitemap.xml"), "utf8")), "sitemap").map((s) => child(s, "loc")!.text)).toEqual([
      "https://example.com/sitemaps/1.xml",
      "https://example.com/sitemaps/2.xml",
    ]);
  });

  test("a file middleware.ts guards is skipped, as a guarded page is", async () => {
    const dir = scratch();
    const { written, skipped } = await writeSiteFiles(dir, files({ sitemap: null, feeds: null }), context, new Set(), (p) => (p === "/robots.txt" ? "guarded" : null));
    expect(written).toEqual([]);
    expect(skipped).toEqual([{ pattern: "/robots.txt", reason: "guarded" }]);
  });
});

describe("the head of a page in a language", () => {
  const link = { rel: "alternate", type: "application/rss+xml", title: "The guide", href: "https://example.com/en/feed.xml" };

  test("carries its language's feeds, after its own links, and none twice", () => {
    expect(localizeHead({ links: [{ rel: "canonical", href: "/en" }] }, { lang: "en", feeds: [link] }).links).toEqual([{ rel: "canonical", href: "/en" }, link]);
    expect(localizeHead({ links: [{ ...link, title: "Mine" }] }, { lang: "en", feeds: [link] }).links).toEqual([{ ...link, title: "Mine" }]);
  });

  test("the payload of a page in a language names that language's feeds only", () => {
    const i18n = defineI18n({ languages: ["en", "it"] });
    const runtime = { config: i18n, messages: { en: {}, it: {} }, versions: new Map(), feeds: { en: [link] } };
    expect(pagePayload(runtime, "en", {}, {}).feeds).toEqual([link]);
    expect(pagePayload(runtime, "it", {}, {}).feeds).toBeUndefined();
  });
});

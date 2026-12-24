import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "../src/errors";
import { writeSiteFiles } from "../src/export";
import { defineI18n } from "../src/i18n";
import { siteFileRoutes, sitemapUrls, type SiteFiles } from "../src/metadata-routes";
import { sitemapFiles } from "../src/metadata-xml";
import { localizeRoutes } from "../src/localized";
import { compareRoutes, filePathToPattern } from "../src/router";
import { defineSitemap, type SitemapEntry, type SitemapVideo } from "../src/sitemap";
import { child, children, parseXml } from "./xml-wellformed";

const IMAGE_NS = "http://www.google.com/schemas/sitemap-image/1.1";
const VIDEO_NS = "http://www.google.com/schemas/sitemap-video/1.1";
const NEWS_NS = "http://www.google.com/schemas/sitemap-news/0.9";

const pages = (...files: string[]) => files.map((file) => ({ file, pattern: filePathToPattern(file) })).sort((a, b) => compareRoutes(a.pattern, b.pattern));
const routes = pages("index.tsx", "blog/[slug].tsx");
const files = (more: Partial<SiteFiles> = {}): SiteFiles => ({ routes, sitemap: defineSitemap({ origin: "https://example.com", routes: false }), ...more });
const part = (n: number) => `https://example.com/sitemaps/${n}.xml`;
const xml = (entries: readonly SitemapEntry[], more: Partial<SiteFiles> = {}) => sitemapFiles(sitemapUrls(files(more), entries), part).parts[0]!;
const video = (more: Partial<SitemapVideo> = {}): SitemapVideo => ({
  thumbnail: "/thumbs/a.jpg",
  title: "Mooring a boat",
  description: "How a boat is tied to the pier",
  content: "https://media.example.net/a.mp4",
  ...more,
});
const refusal = (entries: unknown): { message: string; code?: string } => {
  try {
    sitemapUrls(files(), entries);
  } catch (error) {
    return { message: (error as Error).message, code: errorCodeOf(error) };
  }
  throw new Error("the entries were taken");
};

describe("a sitemap without extensions", () => {
  test("declares none of their namespaces, and is the file it was", () => {
    const body = xml([{ path: "/" }]);
    expect(body).toStartWith(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n',
    );
    expect(body).not.toContain("google.com/schemas");
  });
});

describe("images of a page", () => {
  test("each is an image:image with its address, a path under the origin or an address as written", () => {
    const body = xml([{ path: "/blog/harbour", images: ["/photos/harbour one.jpg", { url: "https://cdn.example.net/a.jpg?w=1&h=2" }] }]);
    const root = parseXml(body);
    expect(root.attrs["xmlns:image"]).toBe(IMAGE_NS);
    expect(root.attrs["xmlns:video"]).toBeUndefined();
    expect(root.attrs["xmlns:news"]).toBeUndefined();
    const url = child(root, "url")!;
    expect(children(url, "image:image").map((i) => child(i, "image:loc")!.text)).toEqual([
      "https://example.com/photos/harbour%20one.jpg",
      "https://cdn.example.net/a.jpg?w=1&h=2",
    ]);
    // the & of an address is written as a reference, never raw
    expect(body).toContain("a.jpg?w=1&amp;h=2");
  });

  test.each([
    [{ path: "/", images: "/a.jpg" }, "images is a list"],
    [{ path: "/", images: [] }, "images is a list of 1 to 1000"],
    [{ path: "/", images: Array.from({ length: 1001 }, (_, i) => `/p/${i}.jpg`) }, "1 to 1000"],
    [{ path: "/", images: [3] }, "is a path of the site or an http(s) address"],
    [{ path: "/", images: [{ url: "javascript:alert(1)" }] }, "a path or an http(s) address"],
    [{ path: "/", images: ["//evil.example/a.jpg"] }, "a path or an http(s) address"],
    [{ path: "/", images: ["/a.jpg?x=1"] }, "no query"],
    [{ path: "/", images: [{ url: "/a.jpg", caption: "x" }] }, '"caption"'],
    [{ path: "/", images: ["https://exa mple.com/a.jpg"] }, "a space or a control character"],
  ])("%o is refused: %s", (entry, message) => {
    const r = refusal([entry]);
    expect(r.message).toContain(message);
    expect(r.code).toBe("BORGO_E4110");
  });

  test("a thousand are taken", () => {
    const body = xml([{ path: "/", images: Array.from({ length: 1000 }, (_, i) => `/p/${i}.jpg`) }]);
    expect(body.split("<image:image>").length - 1).toBe(1000);
  });
});

describe("videos of a page", () => {
  test("the required elements, in the order of the schema, and nothing that was not given", () => {
    const body = xml([{ path: "/blog/mooring", videos: [video()] }]);
    const root = parseXml(body);
    expect(root.attrs["xmlns:video"]).toBe(VIDEO_NS);
    expect(root.attrs["xmlns:image"]).toBeUndefined();
    const v = child(child(root, "url")!, "video:video")!;
    expect(v.children.map((c) => c.name)).toEqual(["video:thumbnail_loc", "video:title", "video:description", "video:content_loc"]);
    expect(child(v, "video:thumbnail_loc")!.text).toBe("https://example.com/thumbs/a.jpg");
    expect(child(v, "video:content_loc")!.text).toBe("https://media.example.net/a.mp4");
  });

  test("every optional element, written as the protocol spells it", () => {
    const body = xml([
      {
        path: "/blog/mooring",
        videos: [
          video({
            player: "https://player.example.net/embed/a",
            duration: 600,
            expires: "2027-01-01",
            rating: 4.25,
            views: 12345,
            published: new Date("2026-12-07T10:00:00Z"),
            tags: ["boats", "knots & lines"],
            familyFriendly: false,
            restriction: { relationship: "allow", countries: ["IT", "FR"] },
            requiresSubscription: true,
            uploader: { name: "Ada <the> sailor", info: "/about/ada" },
            platform: { relationship: "deny", platforms: ["tv"] },
            live: false,
          }),
        ],
      },
    ]);
    const v = child(child(parseXml(body), "url")!, "video:video")!;
    expect(v.children.map((c) => c.name)).toEqual([
      "video:thumbnail_loc",
      "video:title",
      "video:description",
      "video:content_loc",
      "video:player_loc",
      "video:duration",
      "video:expiration_date",
      "video:rating",
      "video:view_count",
      "video:publication_date",
      "video:tag",
      "video:tag",
      "video:family_friendly",
      "video:restriction",
      "video:requires_subscription",
      "video:uploader",
      "video:platform",
      "video:live",
    ]);
    const text = (name: string) => child(v, name)!.text;
    expect(text("video:duration")).toBe("600");
    expect(text("video:expiration_date")).toBe("2027-01-01");
    expect(text("video:rating")).toBe("4.25");
    expect(text("video:view_count")).toBe("12345");
    expect(text("video:publication_date")).toBe("2026-12-07T10:00:00.000Z");
    expect(children(v, "video:tag").map((t) => t.text)).toEqual(["boats", "knots & lines"]);
    expect(text("video:family_friendly")).toBe("no");
    expect(child(v, "video:restriction")!.attrs.relationship).toBe("allow");
    expect(text("video:restriction")).toBe("IT FR");
    expect(text("video:requires_subscription")).toBe("yes");
    expect(text("video:uploader")).toBe("Ada <the> sailor");
    expect(child(v, "video:uploader")!.attrs.info).toBe("https://example.com/about/ada");
    expect(child(v, "video:platform")!.attrs.relationship).toBe("deny");
    expect(text("video:platform")).toBe("tv");
    expect(text("video:live")).toBe("no");
  });

  test("a hostile title is text, and the file is still well formed", () => {
    const hostile = `</video:title></video:video></url><url><loc>https://evil.example/</loc>]]>&${String.fromCharCode(1)}`;
    const body = xml([{ path: "/", videos: [video({ title: hostile.slice(0, 100), description: hostile })] }]);
    const root = parseXml(body);
    expect(children(root, "url")).toHaveLength(1);
    expect(child(child(child(root, "url")!, "video:video")!, "video:description")!.text).toBe(hostile.replace(String.fromCharCode(1), "\ufffd"));
  });

  test.each([
    [{ videos: {} }, "videos is a list"],
    [{ videos: [] }, "videos is a list of at least one"],
    [{ videos: [null] }, "is not an object"],
    [{ videos: [video({ thumbnail: undefined as never })] }, "thumbnail"],
    [{ videos: [video({ title: "" })] }, "title is a text of 1 to 100 characters"],
    [{ videos: [video({ title: "x".repeat(101) })] }, "1 to 100 characters"],
    [{ videos: [video({ description: "x".repeat(2049) })] }, "1 to 2048 characters"],
    [{ videos: [video({ content: undefined })] }, "content or player"],
    [{ videos: [video({ content: "ftp://example.com/a.mp4" })] }, "a path or an http(s) address"],
    [{ videos: [video({ duration: 0 })] }, "duration is a whole number of seconds from 1 to 28800"],
    [{ videos: [video({ duration: 28801 })] }, "from 1 to 28800"],
    [{ videos: [video({ duration: 1.5 })] }, "whole number"],
    [{ videos: [video({ rating: 5.1 })] }, "rating is a number from 0.0 to 5.0"],
    [{ videos: [video({ views: -1 })] }, "views is a whole number"],
    [{ videos: [video({ published: "yesterday" })] }, "published"],
    [{ videos: [video({ expires: "2026-02-31" })] }, "expires"],
    [{ videos: [video({ familyFriendly: "no" as never })] }, "familyFriendly is true or false"],
    [{ videos: [video({ restriction: { relationship: "block" as never, countries: ["IT"] } })] }, 'relationship is "allow" or "deny"'],
    [{ videos: [video({ restriction: { relationship: "allow", countries: ["Italy"] } })] }, "two capital letters"],
    [{ videos: [video({ restriction: { relationship: "allow", countries: [] } })] }, "countries"],
    [{ videos: [video({ platform: { relationship: "allow", platforms: ["console" as never] } })] }, '"web", "mobile" and "tv"'],
    [{ videos: [video({ uploader: "" })] }, "uploader"],
    [{ videos: [video({ uploader: { name: "Ada", info: "mailto:ada@example.com" } })] }, "a path or an http(s) address"],
    [{ videos: [video({ live: 1 as never })] }, "live is true or false"],
    [{ videos: [video({ tags: Array.from({ length: 33 }, (_, i) => `t${i}`) })] }, "at most 32"],
    [{ videos: [video({ tags: [""] })] }, "tags"],
    [{ videos: [{ ...video(), thumbnail_loc: "/a.jpg" }] }, '"thumbnail_loc"'],
  ])("%o is refused: %s", (more, message) => {
    const r = refusal([{ path: "/", ...more }]);
    expect(r.message).toContain(message);
    expect(r.code).toBe("BORGO_E4111");
  });
});

describe("a news article", () => {
  const news = { publication: { name: "The Harbour Gazette", language: "en" }, date: "2026-12-23T08:00:00+01:00", title: "Boats & tides" };

  test("is a news:news with the publication, the date as written in UTC, and the title", () => {
    const body = xml([{ path: "/blog/tides", news }]);
    const root = parseXml(body);
    expect(root.attrs["xmlns:news"]).toBe(NEWS_NS);
    const n = child(child(root, "url")!, "news:news")!;
    expect(n.children.map((c) => c.name)).toEqual(["news:publication", "news:publication_date", "news:title"]);
    const publication = child(n, "news:publication")!;
    expect(child(publication, "news:name")!.text).toBe("The Harbour Gazette");
    expect(child(publication, "news:language")!.text).toBe("en");
    expect(child(n, "news:publication_date")!.text).toBe("2026-12-23T07:00:00.000Z");
    expect(child(n, "news:title")!.text).toBe("Boats & tides");
  });

  test("a day is written as the day", () => {
    const body = xml([{ path: "/blog/tides", news: { ...news, date: "2026-12-23" } }]);
    expect(body).toContain("<news:publication_date>2026-12-23</news:publication_date>");
  });

  test.each([
    [[], "news is { publication: { name, language }, date, title }"],
    [{ ...news, publication: "Gazette" }, "publication is { name, language }"],
    [{ ...news, publication: { name: "", language: "en" } }, "publication.name"],
    [{ ...news, publication: { name: "Gazette" } }, "publication.language"],
    [{ ...news, publication: { name: "Gazette", language: "english" } }, "two or three letters"],
    [{ ...news, publication: { name: "Gazette", language: "en-US" } }, "two or three letters"],
    [{ ...news, date: "last week" }, "date"],
    [{ ...news, date: undefined }, "date"],
    [{ ...news, title: " " }, "title"],
    [{ ...news, keywords: "boats" }, '"keywords"'],
  ])("%o is refused: %s", (value, message) => {
    const r = refusal([{ path: "/", news: value }]);
    expect(r.message).toContain(message);
    expect(r.code).toBe("BORGO_E4112");
  });

  test("zh-cn and zh-tw are the two tags of more than a language the protocol reads", () => {
    const body = xml([{ path: "/", news: { ...news, publication: { name: "G", language: "zh-cn" } } }]);
    expect(body).toContain("<news:language>zh-cn</news:language>");
  });

  test("more than a thousand articles are refused: a news sitemap lists the last two days", () => {
    const entries = Array.from({ length: 1001 }, (_, i) => ({ path: `/blog/a${i}`, news }));
    const r = refusal(entries);
    expect(r.message).toContain("1000");
    expect(r.code).toBe("BORGO_E4112");
    expect(sitemapUrls(files(), entries.slice(0, 1000))).toHaveLength(1000);
  });
});

describe("in several languages", () => {
  const i18n = defineI18n({ languages: ["en", "it", "zh-tw"], defaultLanguage: "en", origin: "https://example.com" });
  const localized = localizeRoutes(pages("[lang]/blog/[slug].tsx"), i18n);
  const site = (): SiteFiles => ({ routes: localized, i18n, sitemap: defineSitemap({ routes: false }) });
  const news = { publication: { name: "Gazette" }, date: "2026-12-23", title: "Tides" };

  test("the images and videos of an entry are written under each of its languages", () => {
    const urls = sitemapUrls(site(), [{ path: "/blog/tides", images: ["/photos/t.jpg"], videos: [video()] }]);
    expect(urls).toHaveLength(3);
    for (const u of urls) {
      expect(u.images).toEqual(["https://example.com/photos/t.jpg"]);
      expect(u.videos).toHaveLength(1);
    }
  });

  test("an article without a language is in the language of each address it is listed at", () => {
    const urls = sitemapUrls(site(), [{ path: "/blog/tides", news }]);
    expect(urls.map((u) => u.news!.language)).toEqual(["en", "it", "zh-tw"]);
  });

  test("a language given for an article listed in several is refused, and taken for one", () => {
    const given = { ...news, publication: { name: "Gazette", language: "it" } };
    expect(() => sitemapUrls(site(), [{ path: "/blog/tides", news: given }])).toThrow("is listed in 3 languages");
    expect(sitemapUrls(site(), [{ path: "/blog/tides", languages: ["it"], news: given }])[0]!.news!.language).toBe("it");
  });
});

describe("the files", () => {
  test("a part declares the namespaces its own entries use, and no other", () => {
    const urls = sitemapUrls(files(), [
      { path: "/", images: ["/a.jpg"] },
      { path: "/blog/a", videos: [video()] },
      { path: "/blog/b" },
    ]);
    // the size of the largest entry in a file of its own: no two fit in one
    const alone = Math.max(...urls.map((u) => Buffer.byteLength(sitemapFiles([u], part).parts[0]!)));
    const { index, parts } = sitemapFiles(urls, part, { urls: 10, bytes: alone });
    expect(index).not.toBeNull();
    const ns = parts.map((p) => Object.keys(parseXml(p).attrs).sort());
    expect(ns).toEqual([
      ["xmlns", "xmlns:image", "xmlns:xhtml"],
      ["xmlns", "xmlns:video", "xmlns:xhtml"],
      ["xmlns", "xmlns:xhtml"],
    ]);
  });

  test("the byte limit counts the extensions and the namespaces a part declares", () => {
    const urls = sitemapUrls(files(), [
      { path: "/blog/a", images: ["/a.jpg"] },
      { path: "/blog/b", images: ["/b.jpg"] },
    ]);
    const whole = sitemapFiles(urls, part).parts[0]!;
    const size = Buffer.byteLength(whole);
    expect(sitemapFiles(urls, part, { urls: 10, bytes: size }).parts).toHaveLength(1);
    const split = sitemapFiles(urls, part, { urls: 10, bytes: size - 1 });
    expect(split.parts).toHaveLength(2);
    for (const p of split.parts) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(size - 1);
  });

  test("the render service answers them, and borgo export writes the same bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-sitemap-ext-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const entries = [{ path: "/blog/tides", images: ["/photos/t.jpg"], videos: [video()], news: { publication: { name: "Gazette", language: "en" }, date: "2026-12-23", title: "Tides" } }];
    const site = files({ sitemap: defineSitemap({ origin: "https://example.com", routes: false, entries: () => entries }) });
    const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
    const served = await (await siteFileRoutes(site).match("/sitemap.xml")!(context)).text();
    await writeSiteFiles(dir, site, context, new Set(["/blog/tides"]), () => null);
    const written = readFileSync(join(dir, "sitemap.xml"), "utf8");
    expect(written).toBe(served);
    const url = child(parseXml(written), "url")!;
    expect(url.children.map((c) => c.name)).toEqual(["loc", "image:image", "video:video", "news:news"]);
  });
});

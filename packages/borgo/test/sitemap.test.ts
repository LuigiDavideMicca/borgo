import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateManifest } from "../src/build";
import { defineI18n } from "../src/i18n";
import { localizeRoutes } from "../src/localized";
import { originsNeeded, policyRoutes, refuseSiteFileConflicts, runtimeOrigin, siteFileRoutes, siteOrigin, sitemapUrls, type SiteFiles } from "../src/metadata-routes";
import { encodePath, sitemapFiles, xmlCdata, xmlChars, xmlEscape } from "../src/metadata-xml";
import { compileRedirects } from "../src/redirects";
import { compareRoutes, filePathToPattern } from "../src/router";
import { defineSitemap, type SitemapEntry } from "../src/sitemap";
import { child, children, parseXml } from "./xml-wellformed";

const ch = (code: number) => String.fromCharCode(code);
const NUL = ch(0);
const ESC = ch(0x1b);
const LONE = ch(0xd800);
const FFFD = ch(0xfffd);

// in the order of the route table the build writes
const pages = (...files: string[]) => files.map((file) => ({ file, pattern: filePathToPattern(file) })).sort((a, b) => compareRoutes(a.pattern, b.pattern));
const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };

const plain = (sitemap: Parameters<typeof defineSitemap>[0], files: string[], more: Partial<SiteFiles> = {}): SiteFiles => ({
  routes: pages(...files),
  sitemap: defineSitemap(sitemap),
  ...more,
});

const locs = (urls: ReturnType<typeof sitemapUrls>) => urls.map((u) => u.loc);

describe("xml", () => {
  test("the five characters markup is made of are escaped, in text and in attributes", () => {
    expect(xmlEscape(`<a href="x">Tom & 'Jerry'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;Tom &amp; &apos;Jerry&apos;&lt;/a&gt;");
  });

  test("a character XML 1.0 cannot carry is replaced, escaped or not", () => {
    expect(xmlChars(`a${NUL}b${ESC}c${LONE}d`)).toBe(`a${FFFD}b${FFFD}c${FFFD}d`);
    expect(xmlChars("tab\tnew\nline\r")).toBe("tab\tnew\nline\r");
    expect(xmlChars(ch(0xffff) + ch(0xfffe))).toBe(FFFD + FFFD);
    const emoji = String.fromCodePoint(0x1f600);
    expect(xmlChars(emoji)).toBe(emoji);
  });

  test("]]> inside a CDATA section is split, and the text reads back whole", () => {
    const html = "<p>a]]>b</p>]]>";
    const doc = parseXml(`<x>${xmlCdata(html)}</x>`);
    expect(doc.text).toBe(html);
  });

  test("a path is escaped as an address bar escapes it, and an escape already there is kept", () => {
    expect(encodePath("/café/a b")).toBe("/caf%C3%A9/a%20b");
    expect(encodePath("/caf%c3%a9")).toBe("/caf%C3%A9");
    expect(encodePath("/100%")).toBe("/100%25");
    expect(encodePath('/"<x>"')).toBe("/%22%3Cx%3E%22");
    expect(encodePath("/a:b@c;d=e,f+g!$'()*~")).toBe("/a:b@c;d=e,f+g!$'()*~");
    expect(encodePath(`/x${LONE}`)).toBe("/x%EF%BF%BD");
  });
});

describe("defineSitemap", () => {
  test.each([
    [{ origin: "example.com" }, "is not a url"],
    [{ origin: "ftp://example.com" }, "must be http or https"],
    [{ origin: "https://user:pw@example.com" }, "carries credentials"],
    [{ origin: "https://example.com/blog" }, "a scheme and a host only"],
    [{ origin: "https://Example.com" }, "a scheme and a host only"],
    [{ origin: "https://example.com:443" }, "a scheme and a host only"],
    [{ origin: "https://example.com?x" }, "a scheme and a host only"],
    [{ exclude: "/login" }, "exclude is a list"],
    [{ exclude: ["login"] }, "must be a path starting with /"],
    [{ exclude: ["/a?b"] }, "no query"],
    [{ exclude: ["/a/../b"] }, "dot segment"],
    [{ exclude: ["/a/[...b]/c"] }, "must be the last one"],
    [{ exclude: ["/a/[[...b]]/c"] }, "must be the last one"],
    [{ exclude: ["/a/[b"] }, "bracket the router does not read"],
    [{ routes: "no" }, "routes is true, false"],
    [{ entries: [] }, "entries is a function"],
    [{ revalidate: 0 }, "revalidate must be a positive number"],
    [{ revalidate: 60, tags: [""] }, "tags must be an array of non-empty strings"],
    [{ tags: ["posts"] }, "there is none without revalidate"],
  ])("%o is refused: %s", (config, message) => {
    expect(() => defineSitemap(config as never)).toThrow(message);
  });

  test("a trailing slash on the origin is the origin", () => {
    expect(() => defineSitemap({ origin: "https://example.com/" })).not.toThrow();
  });
});

describe("the addresses of a site in one language", () => {
  const files = ["index.tsx", "about.tsx", "login.tsx", "admin/users.tsx", "blog/[slug].tsx", "café.tsx", "old.tsx"];

  test("every page without a param, under the origin, and nothing with one", () => {
    expect(locs(sitemapUrls(plain({ origin: "https://example.com" }, files), []))).toEqual([
      "https://example.com/",
      "https://example.com/about",
      "https://example.com/admin/users",
      "https://example.com/caf%C3%A9",
      "https://example.com/login",
      "https://example.com/old",
    ]);
  });

  test("exclude leaves pages out, and a page a redirect answers is left out on its own", () => {
    const redirects = compileRedirects([{ from: "/old", to: "/about", status: 308, override: true }], ["/old"]);
    const urls = sitemapUrls(plain({ origin: "https://example.com", exclude: ["/login", "/admin/[[...rest]]"] }, files, { redirects }), []);
    expect(locs(urls)).toEqual(["https://example.com/", "https://example.com/about", "https://example.com/caf%C3%A9"]);
  });

  test("entries add the pages with params and replace a listed page in place, keeping its position", () => {
    const entries: SitemapEntry[] = [
      { path: "/blog/hello", lastModified: "2026-12-01", changeFrequency: "yearly", priority: 0.6 },
      { path: "/about", priority: 0.9 },
      { path: "/blog/città & mare" },
    ];
    const urls = sitemapUrls(plain({ origin: "https://example.com", routes: true, exclude: ["/login", "/old", "/admin/users", "/café"] }, files), entries);
    expect(urls).toEqual([
      { loc: "https://example.com/" },
      { loc: "https://example.com/about", priority: 0.9 },
      { loc: "https://example.com/blog/hello", lastmod: "2026-12-01", changefreq: "yearly", priority: 0.6 },
      { loc: "https://example.com/blog/citt%C3%A0%20&%20mare" },
    ]);
  });

  test("trailingSlash = \"always\" spells every page as the front answers it", () => {
    expect(locs(sitemapUrls(plain({ origin: "https://example.com" }, files, { trailingSlash: "always" }), []))).toEqual([
      "https://example.com/",
      "https://example.com/about/",
      "https://example.com/admin/users/",
      "https://example.com/caf%C3%A9/",
      "https://example.com/login/",
      "https://example.com/old/",
    ]);
  });

  test("routes: false lists entries only", () => {
    expect(locs(sitemapUrls(plain({ origin: "https://example.com", routes: false }, files), [{ path: "/about" }]))).toEqual(["https://example.com/about"]);
  });

  test("a Date is written in UTC, a time string too", () => {
    const urls = sitemapUrls(plain({ origin: "https://example.com", routes: false }, files), [
      { path: "/about", lastModified: new Date(Date.UTC(2026, 11, 7, 10, 30)) },
      { path: "/login", lastModified: "2026-12-07T12:30:00+02:00" },
    ]);
    expect(urls.map((u) => u.lastmod)).toEqual(["2026-12-07T10:30:00.000Z", "2026-12-07T10:30:00.000Z"]);
  });

  test.each([
    [[{ path: "about" }], "starting with one /"],
    [[{ path: "//evil.example/x" }], "starting with one /"],
    [[{ path: "https://evil.example/" }], "starting with one /"],
    [[{ path: "/about?x=1" }], "no query"],
    [[{ path: "/about#top" }], "no query, fragment"],
    [[{ path: `/about${NUL}` }], "control character"],
    [[{ path: "/blog/../admin/users" }], "dot segment"],
    [[{ path: "/blog/%2e%2e" }], "dot segment"],
    [[{ path: "/nowhere/at/all" }], "is the address of no page"],
    [[{ path: "/about" }, { path: "/about" }], "is listed twice"],
    [[{ path: "/blog/x" }, { path: "/blog/%78" }], "is listed twice"],
    [[{ path: "/about", languages: ["en"] }], "there is no i18n.ts"],
    [[{ path: "/about", lastModified: "yesterday" }], "is not a date"],
    [[{ path: "/about", lastModified: new Date(NaN) }], "invalid Date"],
    [[{ path: "/about", lastModified: "2026-02-31" }], "is not a date"],
    [[{ path: "/about", lastModified: "2026-02-30T10:00:00Z" }], "is not a date"],
    [[{ path: "/about", lastModified: new Date(8.64e15) }], "years 1 to 9999"],
    [[{ path: "/about", lastModified: "275760-09-13" }], "is not a date"],
    ...["2026/02/31", "Feb 31 2026", "Tue, 31 Feb 2026 00:00:00 GMT", " 2026-02-01", "2026-2-1", "2026-02", "2026", "1", "10000-01-01", "+002026-02-01", "2026-12-07T10:00:00"].map(
      (lastModified) => [[{ path: "/about", lastModified }], "is not a date"] as [SitemapEntry[], string],
    ),
    [[{ path: "/about", priority: 2 }], "priority is a number from 0.0 to 1.0"],
    [[{ path: "/about", priority: Number.NaN }], "priority is a number"],
    [[{ path: "/about", changeFrequency: "sometimes" }], "changeFrequency is one of"],
    [[{ path: "/about", alternates: { "en us": "/x" } }], "is not a language tag"],
    [[{ path: "/about", alternates: { de: "javascript:alert(1)" } }], "a path or an http(s) address"],
    [[null], "is not an object"],
  ])("entries %o are refused: %s", (entries, message) => {
    expect(() => sitemapUrls(plain({ origin: "https://example.com" }, files), entries)).toThrow(message);
  });

  test("entries() that returns no list is refused", () => {
    expect(() => sitemapUrls(plain({ origin: "https://example.com" }, files), { path: "/" })).toThrow("must return a list");
  });

  test("alternates of a page outside pages/[lang]/ are written as given, paths under the origin", () => {
    const [url] = sitemapUrls(plain({ origin: "https://example.com", routes: false }, files), [
      { path: "/about", alternates: { de: "https://example.de/über", en: "/about", "x-default": "/about" } },
    ]);
    expect(url!.alternates).toEqual([
      ["de", "https://example.de/%C3%BCber"],
      ["en", "https://example.com/about"],
      ["x-default", "https://example.com/about"],
    ]);
  });
});

describe("the addresses of a site in more than one language", () => {
  const i18n = defineI18n({
    languages: ["en", "it", "de"],
    defaultLanguage: "en",
    origin: "https://example.com",
    pathnames: { "/about": { it: "/chi-siamo", de: "/uber-uns" }, "/blog/[slug]": { it: "/articoli/[slug]" } },
  });
  const routes = localizeRoutes(
    pages("index.tsx", "login.tsx", "[lang]/index.tsx", "[lang]/about.tsx", "[lang]/blog/[slug].tsx", "[lang]/[...rest].tsx"),
    i18n,
  );
  const files = (sitemap: Parameters<typeof defineSitemap>[0] = {}): SiteFiles => ({ routes, i18n, sitemap: defineSitemap(sitemap) });

  test("a page of pages/[lang]/ once per language, each naming every language and x-default", () => {
    const urls = sitemapUrls(files({ exclude: ["/", "/login"] }), []);
    const about = urls.filter((u) => u.loc.includes("about") || u.loc.includes("chi-siamo") || u.loc.includes("uber"));
    expect(locs(about)).toEqual(["https://example.com/en/about", "https://example.com/it/chi-siamo", "https://example.com/de/uber-uns"]);
    const set: Array<[string, string]> = [
      ["en", "https://example.com/en/about"],
      ["it", "https://example.com/it/chi-siamo"],
      ["de", "https://example.com/de/uber-uns"],
      ["x-default", "https://example.com/en/about"],
    ];
    for (const url of about) expect(url.alternates).toEqual(set);
  });

  test("an excluded key leaves every language out", () => {
    expect(locs(sitemapUrls(files({ exclude: ["/about", "/"] }), [])).some((l) => /about|chi-siamo|uber/.test(l))).toBe(false);
  });

  test("an article in fewer languages names those only, and x-default only where the default language has it", () => {
    const urls = sitemapUrls(files({ routes: false }), [
      { path: "/blog/hello", languages: ["en", "it"], lastModified: "2026-11-30" },
      { path: "/blog/ciao", languages: ["it", "de"] },
      { path: "/blog/solo", languages: ["it"] },
    ]);
    expect(urls).toEqual([
      {
        loc: "https://example.com/en/blog/hello",
        lastmod: "2026-11-30",
        alternates: [
          ["en", "https://example.com/en/blog/hello"],
          ["it", "https://example.com/it/articoli/hello"],
          ["x-default", "https://example.com/en/blog/hello"],
        ],
      },
      {
        loc: "https://example.com/it/articoli/hello",
        lastmod: "2026-11-30",
        alternates: [
          ["en", "https://example.com/en/blog/hello"],
          ["it", "https://example.com/it/articoli/hello"],
          ["x-default", "https://example.com/en/blog/hello"],
        ],
      },
      { loc: "https://example.com/it/articoli/ciao", alternates: [["it", "https://example.com/it/articoli/ciao"], ["de", "https://example.com/de/blog/ciao"]] },
      { loc: "https://example.com/de/blog/ciao", alternates: [["it", "https://example.com/it/articoli/ciao"], ["de", "https://example.com/de/blog/ciao"]] },
      { loc: "https://example.com/it/articoli/solo" },
    ]);
  });

  test("a page outside pages/[lang]/ is itself, even with a catch-all under pages/[lang]/ that would match it", () => {
    const urls = sitemapUrls(files({ routes: false }), [{ path: "/login" }]);
    expect(urls).toEqual([{ loc: "https://example.com/login" }]);
  });

  test("a page at the same address inside and outside pages/[lang]/ is the localized one", () => {
    const both = localizeRoutes(pages("blog/[slug].tsx", "[lang]/about.tsx", "[lang]/blog/[slug].tsx"), i18n);
    const urls = sitemapUrls({ routes: both, i18n, sitemap: defineSitemap({ routes: false }) }, [{ path: "/blog/x", languages: ["en"] }, { path: "/blog/y" }]);
    expect(locs(urls)).toEqual(["https://example.com/en/blog/x", "https://example.com/en/blog/y", "https://example.com/it/articoli/y", "https://example.com/de/blog/y"]);
  });

  test("a path with no page of its own falls to the catch-all of pages/[lang]/, in every language", () => {
    expect(locs(sitemapUrls(files({ routes: false }), [{ path: "/guide/start", languages: ["en"] }]))).toEqual(["https://example.com/en/guide/start"]);
  });

  test("an entry replaces the listed page in every language", () => {
    const urls = sitemapUrls(files({ exclude: ["/", "/login"] }), [{ path: "/about", languages: ["en"], priority: 0.8 }]);
    expect(urls.filter((u) => /about|chi-siamo|uber/.test(u.loc))).toEqual([{ loc: "https://example.com/en/about", priority: 0.8 }]);
  });

  test("the origin of sitemap.ts wins over i18n.ts's", () => {
    expect(locs(sitemapUrls(files({ origin: "https://www.example.org", routes: false }), [{ path: "/login" }]))).toEqual(["https://www.example.org/login"]);
  });

  test.each([
    [{ path: "/en/blog/hello" }, "is an address in en - name the page without its language"],
    [{ path: "/blog/hello", languages: ["fr"] }, `names "fr", which is not one of`],
    [{ path: "/blog/hello", languages: [] }, "at least one of"],
    [{ path: "/blog/hello", languages: ["it", "it"] }, "a language twice"],
    [{ path: "/login", languages: ["en"], alternates: {} }, "languages and alternates both"],
  ])("%o is refused: %s", (entry, message) => {
    expect(() => sitemapUrls(files({ routes: false }), [entry as SitemapEntry])).toThrow(message);
  });
});

describe("one file, or an index and its parts", () => {
  const url = (n: number, lastmod?: string) => ({ loc: `https://example.com/p/${n}`, ...(lastmod ? { lastmod } : {}) });
  const part = (n: number) => `https://example.com/sitemaps/${n}.xml`;

  test("up to the limit, one urlset", () => {
    const { index, parts } = sitemapFiles([url(1), url(2)], part, { urls: 2, bytes: 1 << 20 });
    expect(index).toBeNull();
    expect(parts).toHaveLength(1);
    expect(children(parseXml(parts[0]!), "url")).toHaveLength(2);
  });

  test("one over the count, an index naming two parts, the newest lastmod of each", () => {
    const { index, parts } = sitemapFiles([url(1, "2026-01-01"), url(2, "2026-03-01"), url(3)], part, { urls: 2, bytes: 1 << 20 });
    expect(parts.map((p) => children(parseXml(p), "url").length)).toEqual([2, 1]);
    const doc = parseXml(index!);
    expect(doc.name).toBe("sitemapindex");
    expect(doc.attrs.xmlns).toBe("http://www.sitemaps.org/schemas/sitemap/0.9");
    expect(children(doc, "sitemap").map((s) => [child(s, "loc")!.text, child(s, "lastmod")?.text])).toEqual([
      [part(1), "2026-03-01"],
      [part(2), undefined],
    ]);
  });

  test("split on bytes before the count, no file over the byte limit", () => {
    const urls = Array.from({ length: 10 }, (_, i) => url(i));
    const one = sitemapFiles(urls.slice(0, 1), part).parts[0]!;
    const limit = Buffer.byteLength(one) + 2 * (Buffer.byteLength(one) - 120);
    const { parts } = sitemapFiles(urls, part, { urls: 50_000, bytes: limit });
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(limit);
    expect(parts.flatMap((p) => children(parseXml(p), "url").map((u) => child(u, "loc")!.text))).toEqual(urls.map((u) => u.loc));
  });

  test("the real limits: 50,000 addresses fit one file, 50,001 do not", () => {
    const many = Array.from({ length: 50_001 }, (_, i) => url(i));
    expect(sitemapFiles(many.slice(0, 50_000), part).index).toBeNull();
    expect(sitemapFiles(many, part).parts.map((p) => p.split("<url>").length - 1)).toEqual([50_000, 1]);
  });

  test("an entry that alone is over the byte limit is refused, not written", () => {
    expect(() => sitemapFiles([url(1)], part, { urls: 10, bytes: 100 })).toThrow("alone is over the 100 bytes");
  });
});

describe("the answers", () => {
  const files = (entries: SitemapEntry[], limits?: { urls: number; bytes: number }) =>
    siteFileRoutes(
      {
        routes: pages("index.tsx", "blog/[slug].tsx"),
        sitemap: defineSitemap({ origin: "https://example.com", entries: () => entries, revalidate: 3600, tags: ["posts"] }),
      },
      limits,
    );

  test("/sitemap.xml is a urlset of the sitemap protocol, with its content type, whatever a title says", async () => {
    const res = await files([{ path: '/blog/"><img src=x onerror=alert(1)>' }, { path: "/blog/a&b" }]).match("/sitemap.xml")!(context);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    const doc = parseXml(await res.text());
    expect(doc.name).toBe("urlset");
    expect(doc.attrs.xmlns).toBe("http://www.sitemaps.org/schemas/sitemap/0.9");
    expect(children(doc, "url").map((u) => child(u, "loc")!.text)).toEqual([
      "https://example.com/",
      "https://example.com/blog/%22%3E%3Cimg%20src=x%20onerror=alert(1)%3E",
      "https://example.com/blog/a&b",
    ]);
  });

  test("the parts are answered only while there is an index, and only those that exist", async () => {
    const two = files([{ path: "/blog/a" }, { path: "/blog/b" }], { urls: 2, bytes: 1 << 20 });
    expect(parseXml(await (await two.match("/sitemap.xml")!(context)).text()).name).toBe("sitemapindex");
    expect(children(parseXml(await (await two.match("/sitemaps/2.xml")!(context)).text()), "url")).toHaveLength(1);
    expect((await two.match("/sitemaps/3.xml")!(context)).status).toBe(404);
    // every address of one segment under /sitemaps/ is the sitemap's: a 404, never a page's
    for (const path of ["/sitemaps/0.xml", "/sitemaps/01.xml", "/sitemaps/x.xml", "/sitemaps/about"]) {
      expect((await two.match(path)!(context)).status, path).toBe(404);
    }
    expect(two.match("/sitemaps/a/b")).toBeNull();
    const one = files([{ path: "/blog/a" }]);
    expect((await one.match("/sitemaps/1.xml")!(context)).status).toBe(404);
  });

  test("declared to the front as pages are, with the policy of sitemap.ts", () => {
    expect(files([]).policies).toEqual([
      { pattern: "/sitemap.xml", module: { revalidate: 3600, tags: ["posts"] } },
      { pattern: "/sitemaps/:part", module: { revalidate: 3600, tags: ["posts"] } },
    ]);
  });

  test("entries() is called with the api and nothing of the request", async () => {
    let seen: unknown;
    const routes = siteFileRoutes({
      routes: pages("index.tsx"),
      sitemap: defineSitemap({
        origin: "https://example.com",
        entries: (ctx) => {
          seen = ctx;
          return [];
        },
      }),
    });
    await routes.match("/sitemap.xml")!(context);
    expect(Object.keys(seen as object).sort()).toEqual(["api", "apiUrl"]);
  });

  test("no sitemap.ts answers nothing", () => {
    expect(siteFileRoutes({ routes: pages("index.tsx") }).match("/sitemap.xml")).toBeNull();
  });
});

// an app whose origin is known only where it runs: a product strangers
// host. BORGO_ORIGIN gives it at boot; a declared origin still wins
describe("the origin given where the app runs", () => {
  test("BORGO_ORIGIN is a scheme and a host, read from the environment alone", () => {
    expect(runtimeOrigin({})).toBeNull();
    expect(runtimeOrigin({ BORGO_ORIGIN: "" })).toBeNull();
    expect(runtimeOrigin({ BORGO_ORIGIN: "https://piazza.example" })).toBe("https://piazza.example");
    expect(runtimeOrigin({ BORGO_ORIGIN: "https://piazza.example/" })).toBe("https://piazza.example");
    expect(runtimeOrigin({ BORGO_ORIGIN: "http://127.0.0.1:8080" })).toBe("http://127.0.0.1:8080");
    for (const bad of ["piazza.example", "https://piazza.example/app", "https://piazza.example?x=1", "https://user:pw@piazza.example", "ftp://piazza.example", "https://Piazza.example", "https://piazza.example:443", "https://piazza.example\r"]) {
      expect(() => runtimeOrigin({ BORGO_ORIGIN: bad }), bad).toThrow(/^BORGO_ORIGIN: /);
    }
  });

  test("the file's own origin, then i18n.ts's, then BORGO_ORIGIN's", () => {
    const i18n = defineI18n({ languages: ["en"], defaultLanguage: "en", origin: "https://i18n.example" });
    const bare = defineI18n({ languages: ["en"], defaultLanguage: "en" });
    expect(siteOrigin("https://own.example", i18n, "https://env.example")).toBe("https://own.example");
    expect(siteOrigin(undefined, i18n, "https://env.example")).toBe("https://i18n.example");
    expect(siteOrigin(undefined, bare, "https://env.example")).toBe("https://env.example");
    expect(siteOrigin(undefined, null, null)).toBeNull();
  });

  test("a sitemap with no origin of its own is written under BORGO_ORIGIN, and robots.txt points there", async () => {
    const routes = siteFileRoutes({ routes: pages("index.tsx", "about.tsx"), sitemap: defineSitemap({}), robots: { rules: { allow: "/" } }, origin: "https://piazza.example" });
    const doc = parseXml(await (await routes.match("/sitemap.xml")!(context)).text());
    expect(children(doc, "url").map((u) => child(u, "loc")!.text)).toEqual(["https://piazza.example/", "https://piazza.example/about"]);
    expect(await (await routes.match("/robots.txt")!(context)).text()).toContain("Sitemap: https://piazza.example/sitemap.xml");
  });

  test("a feed with no origin of its own is written under BORGO_ORIGIN", async () => {
    const feeds = { feeds: [{ path: "/feed.xml", title: "posts", items: () => [{ title: "one", url: "/one", date: "2026-12-01" }] }] };
    const routes = siteFileRoutes({ routes: pages("index.tsx", "[slug].tsx"), feeds, origin: "https://piazza.example" });
    const text = await (await routes.match("/feed.xml")!(context)).text();
    expect(text).toContain("<link>https://piazza.example/one</link>");
    expect(() => siteFileRoutes({ routes: pages("index.tsx"), feeds })).toThrow("feeds.ts: no origin - every address of a feed is absolute: set origin in feeds.ts or in i18n.ts, or BORGO_ORIGIN where the app runs");
  });
});

describe("the policy table the front reads", () => {
  test("these addresses first, as the render service answers them before its router: no page that could match one comes before it", () => {
    const routes = pages("index.tsx", "[slug].tsx", "[...all].tsx", "a/[b].tsx", "docs/[x]/[y].tsx", "[x]/1.xml.tsx");
    const site = siteFileRoutes({ routes, sitemap: defineSitemap({ origin: "https://example.com" }), robots: { rules: {} }, feeds: { origin: "https://example.com", feeds: [{ path: "/en/blog/feed.xml", title: "x", items: () => [] }] } });
    expect(policyRoutes(routes, site.policies).map((r) => r.pattern)).toEqual([
      "/robots.txt",
      "/sitemap.xml",
      "/sitemaps/:part",
      "/en/blog/feed.xml",
      "/",
      "/:slug",
      "/:x/1.xml",
      "/a/:b",
      "/docs/:x/:y",
      "/:all+",
    ]);
  });
});

describe("the build's checks", () => {
  const base = (more: Partial<SiteFiles>): SiteFiles => ({ routes: pages("index.tsx", "[slug].tsx", "docs/[...path].tsx"), ...more });
  const sitemap = defineSitemap({ origin: "https://example.com" });
  const none = () => false;

  test("a [slug] page and a catch-all step aside", () => {
    expect(() => refuseSiteFileConflicts(base({ sitemap }), none, none)).not.toThrow();
  });

  test("no origin anywhere is no conflict: the build names the file, and the boot refuses it", () => {
    const bare = base({ sitemap: defineSitemap({}) });
    expect(() => refuseSiteFileConflicts(bare, none, none)).not.toThrow();
    expect(originsNeeded(bare)).toEqual(["sitemap.ts"]);
    expect(originsNeeded({ ...bare, origin: "https://example.com" })).toEqual([]);
    expect(originsNeeded(base({ sitemap }))).toEqual([]);
    expect(() => siteFileRoutes(bare)).toThrow("sitemap.ts: no origin - every address of a sitemap is absolute: set origin in sitemap.ts or in i18n.ts, or BORGO_ORIGIN where the app runs");
  });

  test("a file of public/ at the address fails the build", () => {
    expect(() => refuseSiteFileConflicts(base({ sitemap }), (p) => p === "/sitemap.xml", none)).toThrow("public/sitemap.xml is a file too");
    expect(() => refuseSiteFileConflicts(base({ sitemap }), none, (d) => d === "/sitemaps")).toThrow("public/sitemaps/ is a file too");
  });

  test("a page written for the address fails the build", () => {
    expect(() => refuseSiteFileConflicts({ routes: pages("sitemap.xml.tsx"), sitemap }, none, none)).toThrow("/sitemap.xml is also the address of a page");
    expect(() => refuseSiteFileConflicts({ routes: pages("sitemaps/[n].tsx"), sitemap }, none, none)).toThrow("every one of which is sitemap.ts's, is also the address of a page (/sitemaps/:n)");
    expect(() => refuseSiteFileConflicts({ routes: pages("sitemaps/3.xml.tsx"), sitemap }, none, none)).toThrow("is also the address of a page");
  });

  test("a redirect from the address fails the build unless it says override", () => {
    const redirects = compileRedirects([{ from: "/sitemap.xml", to: "/sitemap_index.xml", status: 301 }], []);
    expect(() => refuseSiteFileConflicts(base({ sitemap, redirects }), none, none)).toThrow("redirects.ts sends /sitemap.xml elsewhere");
    const forced = compileRedirects([{ from: "/sitemaps/[n]", to: "/maps/[n]", status: 301, override: true }], []);
    expect(() => refuseSiteFileConflicts(base({ sitemap, redirects: forced }), none, none)).not.toThrow();
  });
});

describe("the reader these tests use", () => {
  test.each([
    ["<a><b></a></b>", "closes"],
    ["<a>&nbsp;</a>", "undefined entity"],
    ["<a>x & y</a>", "starts no reference"],
    ["<a x=1/>", "not quoted"],
    ["<a x='1' x='2'/>", "twice"],
    ["<a>]]></a>", "]]> in text"],
    ["<a/><b/>", "a second root"],
    ["<a>", "never closed"],
    [`<a>${String.fromCharCode(1)}</a>`, "cannot carry"],
    ["<a>x<y</a>", "no space before an attribute"],
    ["<a>x < y</a>", "starts no tag"],
    ["<a><![CDATA[x</a>", "unclosed CDATA"],
  ])("refuses %o: %s", (xml, message) => {
    expect(() => parseXml(xml)).toThrow(message);
  });
});

describe("sitemap.ts, robots.ts and feeds.ts at build", () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "borgo-sitemap-build-"));
  const src = (name: string) => join(import.meta.dir, "../src", name).replaceAll("\\", "/");
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  const manifest = () => readFileSync(join(dir, ".borgo/routes.gen.tsx"), "utf8");

  test("the three modules reach the manifest the render service imports", async () => {
    write("pages/index.tsx", "export default function Home() { return null; }");
    write("pages/[slug].tsx", "export default function Page() { return null; }");
    write("sitemap.ts", `import { defineSitemap } from "${src("sitemap.ts")}";\nexport const sitemap = defineSitemap({ origin: "https://example.com", entries: () => [{ path: "/hello" }] });\n`);
    write("robots.ts", `import { defineRobots } from "${src("robots.ts")}";\nexport const robots = defineRobots({ rules: { allow: "/" } });\n`);
    write("feeds.ts", `import { defineFeeds } from "${src("feeds.ts")}";\nexport const feeds = defineFeeds({ origin: "https://example.com", feeds: [{ path: "/feed.xml", title: "x", items: () => [] }] });\n`);
    process.chdir(dir);
    await generateManifest();
    const text = manifest();
    expect(text).toContain('import { sitemap as sitemapConfig } from "../sitemap";');
    expect(text).toContain('import { robots as robotsConfig } from "../robots";');
    expect(text).toContain('import { feeds as feedsConfig } from "../feeds";');
    expect(text).toContain("export const sitemap: unknown = sitemapConfig;");
  }, 30_000);

  test("a sitemap.ts that exports no sitemap fails the build saying what to export", async () => {
    write("sitemap.ts", "export const siteMap = {};\n");
    process.chdir(dir);
    await expect(generateManifest()).rejects.toThrow("sitemap.ts must export const sitemap = defineSitemap({ ... })");
  }, 30_000);

  test("a sitemap.ts without an origin builds, and the build says BORGO_ORIGIN is needed where it runs", async () => {
    write("sitemap.ts", "export const sitemap = {};\n");
    process.chdir(dir);
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void said.push(String(line));
    const saved = process.env.BORGO_ORIGIN;
    delete process.env.BORGO_ORIGIN;
    try {
      await generateManifest();
    } finally {
      console.warn = warn;
      if (saved !== undefined) process.env.BORGO_ORIGIN = saved;
    }
    expect(said.some((line) => line.includes("sitemap.ts names no origin") && line.includes("BORGO_ORIGIN"))).toBe(true);
  }, 30_000);

  test("public/robots.txt beside robots.ts fails the build", async () => {
    rmSync(join(dir, "sitemap.ts"));
    write("public/robots.txt", "User-agent: *\n");
    process.chdir(dir);
    await expect(generateManifest()).rejects.toThrow("robots.ts: public/robots.txt is a file too");
  }, 30_000);

  test("without the files, public/robots.txt is served as before and the manifest names none of them", async () => {
    rmSync(join(dir, "robots.ts"));
    rmSync(join(dir, "feeds.ts"));
    process.chdir(dir);
    await generateManifest();
    expect(manifest()).not.toMatch(/sitemap|robots|feeds/);
  }, 30_000);
});

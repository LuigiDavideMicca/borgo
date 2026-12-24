import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateManifest } from "../src/build";
import { asNeededRedirects, defineI18n, localizeHead, routeAlternates } from "../src/i18n";
import { i18nRuntime, pageLanguage, pagePayload } from "../src/i18n-server";
import { localizeRoutes } from "../src/localized";
import { feedAddresses, feedBody, sitemapUrls, type SiteFiles } from "../src/metadata-routes";
import { compileRedirects } from "../src/redirects";
import { filePathToPattern, matchRoute } from "../src/router";
import { defineSitemap } from "../src/sitemap";

// localePrefix: "as-needed": the default language's addresses carry no
// language, the others carry theirs. /about is English, /it/chi-sono Italian.

const site = defineI18n({
  languages: ["en", "it", "es"],
  origin: "https://example.com",
  localePrefix: "as-needed",
  pathnames: { "/about": { it: "/chi-sono", es: "/sobre-mi" }, "/work/[slug]": { it: "/lavori/[slug]" } },
});
const files = ["[lang]/index.tsx", "[lang]/about.tsx", "[lang]/work/[slug].tsx", "[lang]/[...rest].tsx", "status.tsx"];
const pages = files.map((file) => ({ file, pattern: filePathToPattern(file) }));

describe("defineI18n takes as-needed", () => {
  test("and keeps it", () => {
    expect(site.localePrefix).toBe("as-needed");
    expect(site.defaultLanguage).toBe("en");
    expect(site.cookie).toBe("");
  });

  test("an unknown spelling names the three", () => {
    expect(() => defineI18n({ languages: ["en"], localePrefix: "sometimes" as never })).toThrow('localePrefix is "always", "as-needed" or "never"');
  });

  test("detect is refused: an address without a language is the default language's page here", () => {
    expect(() => defineI18n({ languages: ["en", "it"], localePrefix: "as-needed", detect: true })).toThrow('with localePrefix: "as-needed" an address with no language is the default language\'s own');
  });

  test("the cookie is refused as it is with every language prefixed: the address is the choice", () => {
    expect(() => defineI18n({ languages: ["en", "it"], localePrefix: "as-needed", cookie: "lang" })).toThrow("the address is the choice");
  });
});

describe("the address of a page in a language", () => {
  test("the default language's has no language in it, the others have theirs", () => {
    expect(site.href("en", "/about")).toBe("/about");
    expect(site.href("it", "/about")).toBe("/it/chi-sono");
    expect(site.href("es", "/about")).toBe("/es/sobre-mi");
    expect(site.href("en", "/")).toBe("/");
    expect(site.href("it", "/")).toBe("/it");
    expect(site.href("en", "/work/[slug]", { slug: "a b" })).toBe("/work/a%20b");
    expect(site.href("it", "/work/[slug]", { slug: "ferry" })).toBe("/it/lavori/ferry");
  });

  test("the default language named in i18n.ts, not the first listed, is the one without", () => {
    const other = defineI18n({ languages: ["en", "it"], defaultLanguage: "it", localePrefix: "as-needed" });
    expect(other.href("it", "/about")).toBe("/about");
    expect(other.href("en", "/about")).toBe("/en/about");
  });
});

describe("the routes of pages/[lang]/", () => {
  const routes = localizeRoutes(pages, site);
  const at = (path: string) => {
    const hit = matchRoute(path, routes);
    return hit ? { file: hit.route.file, lang: hit.route.i18n?.lang, params: hit.params } : null;
  };

  test("one route per language, the default's at the address without it", () => {
    expect(routes.filter((r) => r.file === "[lang]/about.tsx").map((r) => [r.pattern, r.i18n, r.fixed])).toEqual([
      ["/about", { lang: "en", key: "/about" }, { lang: "en" }],
      ["/es/sobre-mi", { lang: "es", key: "/about" }, { lang: "es" }],
      ["/it/chi-sono", { lang: "it", key: "/about" }, { lang: "it" }],
    ]);
    expect(routes.filter((r) => r.file === "[lang]/index.tsx").map((r) => r.pattern)).toEqual(["/", "/es", "/it"]);
  });

  test("which page answers, and in which language", () => {
    expect(at("/")).toEqual({ file: "[lang]/index.tsx", lang: "en", params: { lang: "en" } });
    expect(at("/it")).toEqual({ file: "[lang]/index.tsx", lang: "it", params: { lang: "it" } });
    expect(at("/about")).toEqual({ file: "[lang]/about.tsx", lang: "en", params: { lang: "en" } });
    expect(at("/it/chi-sono")).toEqual({ file: "[lang]/about.tsx", lang: "it", params: { lang: "it" } });
    expect(at("/work/ferry")).toEqual({ file: "[lang]/work/[slug].tsx", lang: "en", params: { lang: "en", slug: "ferry" } });
    expect(at("/it/lavori/ferry")).toEqual({ file: "[lang]/work/[slug].tsx", lang: "it", params: { lang: "it", slug: "ferry" } });
    // a page outside pages/[lang]/ is where it was
    expect(at("/status")).toEqual({ file: "status.tsx", lang: undefined, params: {} });
    // the catch-all of each language: what no page answers, in that language
    expect(at("/it/nothing/here")).toEqual({ file: "[lang]/[...rest].tsx", lang: "it", params: { lang: "it", rest: ["nothing", "here"] } });
    expect(at("/nothing/here")).toEqual({ file: "[lang]/[...rest].tsx", lang: "en", params: { lang: "en", rest: ["nothing", "here"] } });
    // another language's spelling under the wrong one is no page of its own: the catch-all's, a 404 without one
    expect(at("/it/about")!.file).toBe("[lang]/[...rest].tsx");
    expect(at("/chi-sono")!.file).toBe("[lang]/[...rest].tsx");
  });

  test("a page outside pages/[lang]/ at the default language's address is refused by name", () => {
    expect(() => localizeRoutes([...pages, { file: "about.tsx", pattern: "/about" }], site)).toThrow("/about is the address of both");
  });

  test("a page of the default language named like another language is refused: /it is Italian's home", () => {
    const clash = [{ file: "[lang]/index.tsx", pattern: "/:lang" }, { file: "[lang]/it.tsx", pattern: "/:lang/it" }];
    const plain = defineI18n({ languages: ["en", "it"], localePrefix: "as-needed" });
    expect(() => localizeRoutes(clash, plain)).toThrow("/it is the address of both");
  });
});

describe("the language of a page, and the same page in the others", () => {
  const runtime = i18nRuntime(site);
  const req = (path: string) => new Request(`http://x${path}`);

  test("the route's, then the first segment's, then the default", () => {
    expect(pageLanguage(runtime, req("/about"), { module: {}, i18n: { lang: "en", key: "/about" } })).toBe("en");
    expect(pageLanguage(runtime, req("/it/chi-sono"), { module: {}, i18n: { lang: "it", key: "/about" } })).toBe("it");
    expect(pageLanguage(runtime, req("/it/nothing"), { module: {} })).toBe("it");
    expect(pageLanguage(runtime, req("/nothing"), { module: {} })).toBe("en");
  });

  test("alternates, with x-default the default language's own address", () => {
    expect(routeAlternates(site, { lang: "it", key: "/about" }, { lang: "it" })).toEqual({
      en: "/about",
      it: "/it/chi-sono",
      es: "/es/sobre-mi",
      "x-default": "/about",
    });
    expect(routeAlternates(site, { lang: "en", key: "/" }, { lang: "en" })).toEqual({ en: "/", it: "/it", es: "/es", "x-default": "/" });
  });

  test("the head's hreflang links are written under the origin", () => {
    const payload = pagePayload(runtime, "en", { i18n: { lang: "en", key: "/about" } }, { lang: "en" });
    const head = localizeHead({}, payload);
    expect(head.lang).toBe("en");
    expect(head.links).toContainEqual({ rel: "alternate", hreflang: "en", href: "https://example.com/about" });
    expect(head.links).toContainEqual({ rel: "alternate", hreflang: "it", href: "https://example.com/it/chi-sono" });
    expect(head.links).toContainEqual({ rel: "alternate", hreflang: "x-default", href: "https://example.com/about" });
  });
});

describe("an address with the default language in it is sent to the one without", () => {
  test("two redirects, permanent, ahead of any page", () => {
    expect(asNeededRedirects(site)).toEqual([
      { from: "/en", to: "/", status: 308, override: true },
      { from: "/en/[...rest]", to: "/[...rest]", status: 308, override: true },
    ]);
    expect(asNeededRedirects(defineI18n({ languages: ["en", "it"] }))).toEqual([]);
    expect(asNeededRedirects(defineI18n({ languages: ["en", "it"], localePrefix: "never" }))).toEqual([]);
  });

  test("they compile beside the app's own, against the pages", () => {
    const routes = localizeRoutes(pages, site);
    const table = compileRedirects([{ from: "/old", to: "/about", status: 301, override: true }, ...asNeededRedirects(site)], routes.map((r) => r.pattern));
    const send = (path: string) => {
      const hit = matchRoute(path, table.map((r) => ({ pattern: r.from, r })));
      return hit ? [hit.route.r.status, hit.route.r.to, hit.params] : null;
    };
    expect(send("/en")).toEqual([308, "/", {}]);
    expect(send("/en/about")).toEqual([308, "/[...rest]", { rest: ["about"] }]);
    expect(send("/en/work/ferry")).toEqual([308, "/[...rest]", { rest: ["work", "ferry"] }]);
    expect(send("/it/chi-sono")).toBeNull();
    expect(send("/about")).toBeNull();
    expect(send("/english")).toBeNull();
  });
});

describe("the sitemap and the feeds", () => {
  test("each language's address, the default's without the language, and their alternates", () => {
    const routes = localizeRoutes(pages, site);
    const sitemapFiles: SiteFiles = { routes, i18n: site, sitemap: defineSitemap({}) } as SiteFiles;
    const urls = sitemapUrls(sitemapFiles, []);
    const locs = urls.map((u) => u.loc);
    expect(locs).toContain("https://example.com/");
    expect(locs).toContain("https://example.com/about");
    expect(locs).toContain("https://example.com/it/chi-sono");
    expect(locs).toContain("https://example.com/it");
    expect(locs).not.toContain("https://example.com/en/about");
    expect(locs).not.toContain("https://example.com/en");
    const about = urls.find((u) => u.loc === "https://example.com/about")!;
    expect(about.alternates).toContainEqual(["it", "https://example.com/it/chi-sono"]);
    expect(about.alternates).toContainEqual(["x-default", "https://example.com/about"]);
  });

  test("a feed per language: the default's at the address without it", () => {
    const feeds = { feeds: [{ path: "/[lang]/feed.xml" }, { path: "/all.xml" }] } as never;
    expect(feedAddresses(feeds, site).map((f) => [f.path, f.lang])).toEqual([
      ["/feed.xml", "en"],
      ["/it/feed.xml", "it"],
      ["/es/feed.xml", "es"],
      ["/all.xml", undefined],
    ]);
  });

  test("a feed's link is its language's home: / for the default", async () => {
    const feed = { path: "/[lang]/feed.xml", title: "News", items: () => [] };
    const body = (lang: string) => feedBody(feedAddresses({ feeds: [feed] } as never, site).find((f) => f.lang === lang)!, "https://example.com", {} as never);
    expect(await body("en")).toContain("<link>https://example.com/</link>");
    expect(await body("it")).toContain("<link>https://example.com/it</link>");
    const under = { ...feed, link: "/[lang]/blog" };
    const linked = (lang: string) => feedBody(feedAddresses({ feeds: [under] } as never, site).find((f) => f.lang === lang)!, "https://example.com", {} as never);
    expect(await linked("en")).toContain("<link>https://example.com/blog</link>");
    expect(await linked("it")).toContain("<link>https://example.com/it/blog</link>");
  });
});

describe("borgo build with localePrefix as-needed", () => {
  const cwd = process.cwd();
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const i18nSource = join(import.meta.dir, "../src/i18n.ts").replaceAll("\\", "/");
  const redirectsSource = join(import.meta.dir, "../src/redirects.ts").replaceAll("\\", "/");
  const page = "export default function P() { return null; }";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-as-needed-"));
    await write("i18n.ts", `import { defineI18n } from "${i18nSource}";\nexport const i18n = defineI18n({ languages: ["en", "it"], localePrefix: "as-needed", pathnames: { "/about": { it: "/chi-sono" } } });\n`);
    await write("pages/[lang]/index.tsx", page);
    await write("pages/[lang]/about.tsx", page);
    await write("pages/[lang]/blog/[slug].tsx", page);
    await write("pages/status.tsx", page);
    process.chdir(dir);
    await generateManifest();
  }, 30_000);

  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const text = (path: string) => Bun.file(join(dir, path)).text();

  test("the server's and the browser's tables, and the typed addresses", async () => {
    const manifest = await text(".borgo/routes.gen.tsx");
    expect(manifest).toMatch(/\{ pattern: "\/about", file: "\[lang\]\/about\.tsx", module: page\d+, layouts: \[\], i18n: \{"lang":"en","key":"\/about"\}, fixed: \{"lang":"en"\} \}/);
    expect(manifest).toMatch(/\{ pattern: "\/it\/chi-sono", file: "\[lang\]\/about\.tsx", module: page\d+, layouts: \[\], i18n: \{"lang":"it","key":"\/about"\}, fixed: \{"lang":"it"\} \}/);
    expect(manifest).toMatch(/\{ pattern: "\/", file: "\[lang\]\/index\.tsx"/);
    expect(manifest).not.toContain('pattern: "/en');
    const client = await text(".borgo/client-routes.gen.ts");
    expect(client).toContain('pattern: "/blog/:slug", file: "[lang]/blog/[slug].tsx"');
    expect(client).toContain('pattern: "/it/blog/:slug", file: "[lang]/blog/[slug].tsx"');
    const types = await text(".borgo/page-routes.d.ts");
    for (const key of ['"/"', '"/about"', '"/it"', '"/it/chi-sono"', '"/blog/[slug]"', '"/it/blog/[slug]"', '"/status"']) expect(types).toContain(`    ${key}: true;`);
    expect(types).not.toContain('"/en');
  });

  test("the redirects from /en are in the table the front is handed, with no redirects.ts", async () => {
    const manifest = await text(".borgo/routes.gen.tsx");
    const table = JSON.parse(/export const redirects: unknown = (.*);/.exec(manifest)![1]!);
    expect(table).toEqual([
      { from: "/en", to: "/", status: 308, override: true },
      { from: "/en/:rest+", to: "/[...rest]", status: 308, override: true },
    ]);
  });

  test("the app's own redirect of the same address is the one kept", async () => {
    await write("redirects.ts", `import { defineRedirects } from "${redirectsSource}";\nexport const redirects = defineRedirects([{ from: "/en", to: "/about", status: 302 }, { from: "/old", to: "/about", status: 301 }]);\n`);
    await generateManifest();
    const table = JSON.parse(/export const redirects: unknown = (.*);/.exec(await text(".borgo/routes.gen.tsx"))![1]!) as Array<{ from: string; to: string }>;
    expect(table.filter((r) => r.from === "/en")).toEqual([{ from: "/en", to: "/about", status: 302 } as never]);
    expect(table.map((r) => r.from).sort()).toEqual(["/en", "/en/:rest+", "/old"]);
  }, 30_000);
});

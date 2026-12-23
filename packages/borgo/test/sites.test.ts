import { describe, expect, test } from "bun:test";
import { refuseSitesConflicts } from "../src/build";
import { cardRoutes } from "../src/card-routes";
import { defineCard } from "../src/card";
import { defineFeeds } from "../src/feeds";
import { defineI18n } from "../src/i18n";
import { defineLlms } from "../src/llms";
import { feedLinks, siteFileRoutes, type SiteFiles } from "../src/metadata-routes";
import { compileHosts } from "../src/redirects";
import { defineRobots } from "../src/robots";
import { defineSitemap } from "../src/sitemap";
import { analyticsTag, compileSites, defineSites, sitePayload, siteTag, type SitesConfig } from "../src/sites";
import { escapeHtml } from "../src/util";

const family = defineSites({
  default: "family",
  sites: {
    family: { origin: "https://smart-state.example", hosts: ["smart-state.example", "www.smart-state.example"], data: { name: "smart-state", color: "#0b7a75" } },
    react: {
      origin: "https://react-smart-state.example",
      data: { name: "React", color: "#149eca" },
      analytics: { src: "/_u/script.js", attributes: { "data-website-id": "e7231413", "data-domains": "react-smart-state.example" } },
    },
  },
});

describe("defineSites", () => {
  test("a table: ids, origins, hosts defaulting to the origin's, data, the default", () => {
    expect(family.ids).toEqual(["family", "react"]);
    expect(family.default).toBe("family");
    expect(family.sites.react.hosts).toEqual(["react-smart-state.example"]);
    expect(family.get("react")?.origin).toBe("https://react-smart-state.example");
    expect(family.get("vue")).toBeNull();
    expect(family.get("__proto__")).toBeNull();
    expect(sitePayload(family.sites.react)).toEqual({ id: "react", origin: "https://react-smart-state.example", data: { name: "React", color: "#149eca" } });
    expect(compileSites(family)).toEqual({
      default: "family",
      list: [
        { id: "family", origin: "https://smart-state.example", hosts: ["smart-state.example", "www.smart-state.example"] },
        { id: "react", origin: "https://react-smart-state.example", hosts: ["react-smart-state.example"] },
      ],
    });
    expect(siteTag("react")).toBe("site:react");
    // the first is the default when none is named
    expect(defineSites({ sites: { a: { origin: "https://a.example" }, b: { origin: "https://b.example" } } }).default).toBe("a");
  });

  const refused: Array<[string, SitesConfig, string]> = [
    ["no site", { sites: {} }, "sites is empty"],
    ["an id", { sites: { "My Site": { origin: "https://a.example" } } }, "is not a site id"],
    ["an origin with a path", { sites: { a: { origin: "https://a.example/docs" } } }, "origin"],
    ["an origin twice", { sites: { a: { origin: "https://a.example" }, b: { origin: "https://a.example", hosts: ["b.example"] } } }, "one origin, one site"],
    ["a name of two sites", { sites: { a: { origin: "https://a.example", hosts: ["a.example", "x.example"] }, b: { origin: "https://b.example", hosts: ["b.example", "x.example"] } } }, "a name answers for one site"],
    ["a name in upper case", { sites: { a: { origin: "https://a.example", hosts: ["A.example"] } } }, "lower case"],
    ["a wildcard", { sites: { a: { origin: "https://a.example", hosts: ["a.example", "*.a.example"] } } }, "wildcard"],
    ["a port", { sites: { a: { origin: "https://a.example", hosts: ["a.example:8443"] } } }, "no scheme, port"],
    ["localhost", { sites: { a: { origin: "https://a.example", hosts: ["a.example", "a.localhost"] } } }, "this machine"],
    ["hosts without the origin's", { sites: { a: { origin: "https://a.example", hosts: ["b.example"] } } }, "leaves out a.example"],
    ["a default of nowhere", { default: "b" as never, sites: { a: { origin: "https://a.example" } } }, "default"],
    ["data a function", { sites: { a: { origin: "https://a.example", data: { f: () => 1 } } } }, "data"],
    ["data a Date", { sites: { a: { origin: "https://a.example", data: { at: new Date() } } } }, "data"],
    ["an unknown option", { sites: { a: { origin: "https://a.example", colour: "red" } as never } }, "not an option"],
    ["analytics with an onload", { sites: { a: { origin: "https://a.example", analytics: { src: "/u.js", attributes: { onload: "alert(1)" } } } } }, "event handler"],
    ["analytics from http", { sites: { a: { origin: "https://a.example", analytics: { src: "http://cdn.example/u.js" } } } }, "https address"],
    ["analytics from javascript:", { sites: { a: { origin: "https://a.example", analytics: { src: "javascript:alert(1)" } } } }, "https address"],
    ["analytics with a quote", { sites: { a: { origin: "https://a.example", analytics: { src: '/u.js" onload="x' } } } }, "no space, quote"],
  ];
  test.each(refused)("refuses %s", (_, config, message) => {
    expect(() => defineSites(config)).toThrow(message);
  });

  test("the analytics tag: the site's src and attributes, escaped, for the shell's nonce to reach", () => {
    expect(analyticsTag(family.sites.react.analytics, escapeHtml)).toBe(
      '<script defer src="/_u/script.js" data-website-id="e7231413" data-domains="react-smart-state.example"></script>',
    );
    expect(analyticsTag(undefined, escapeHtml)).toBe("");
    const odd = defineSites({ sites: { a: { origin: "https://a.example", analytics: { src: "https://cdn.example/u.js?a=1&b=2", attributes: { "data-x": '"><script>' } } } } });
    expect(analyticsTag(odd.sites.a.analytics, escapeHtml)).toBe('<script defer src="https://cdn.example/u.js?a=1&amp;b=2" data-x="&quot;&gt;&lt;script&gt;"></script>');
  });
});

describe("the files of a site, under its origin", () => {
  const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
  const routes = [{ pattern: "/" }, { pattern: "/docs/:slug" }];
  const files = (id: "family" | "react"): SiteFiles => ({
    routes,
    sitemap: defineSitemap({ routes: false, entries: ({ site }) => [{ path: "/" }, ...(site?.id === "family" ? [{ path: "/docs/family-only" }] : [])] }),
    robots: defineRobots({ rules: [{ userAgent: "*", allow: "/" }] }),
    feeds: defineFeeds({
      feeds: [{ path: "/feed.xml", title: ({ site }) => `${(site!.data as { name: string }).name} releases`, items: ({ site }) => [{ title: site!.id, url: "/", date: "2026-12-01" }] }],
    }),
    llms: defineLlms({ title: ({ site }) => (site!.data as { name: string }).name, summary: ({ site }) => `for ${site!.id}`, sections: ({ site }) => [{ title: "Docs", links: [{ title: site!.id, url: "/docs/intro" }] }] }),
    origin: family.sites[id].origin,
    site: sitePayload(family.sites[id]),
  });
  const answer = async (f: SiteFiles, path: string) => (await siteFileRoutes(f).match(path)!(context)).text();

  test("sitemap, robots, feed and llms.txt of each site", async () => {
    expect(await answer(files("react"), "/sitemap.xml")).toContain("<loc>https://react-smart-state.example/</loc>");
    expect(await answer(files("react"), "/sitemap.xml")).not.toContain("family-only");
    expect(await answer(files("family"), "/sitemap.xml")).toContain("<loc>https://smart-state.example/docs/family-only</loc>");
    expect(await answer(files("react"), "/robots.txt")).toContain("Sitemap: https://react-smart-state.example/sitemap.xml");
    const feed = await answer(files("react"), "/feed.xml");
    expect(feed).toContain("<title>React releases</title>");
    expect(feed).toContain("<link>https://react-smart-state.example/</link>");
    expect(await answer(files("family"), "/llms.txt")).toBe("# smart-state\n\n> for family\n\n## Docs\n\n- [family](https://smart-state.example/docs/intro)\n");
    expect(feedLinks(files("react")).shell).toContain('title="React releases" href="https://react-smart-state.example/feed.xml"');
  });

  test("an llms.txt head a function returns is refused as the string would be", async () => {
    const bad = { ...files("react"), llms: defineLlms({ title: () => "two\nlines", sections: [] }) };
    await expect(answer(bad, "/llms.txt")).rejects.toThrow("llms.ts: title has a line break");
  });
});

describe("the build's refusals with sites.ts", () => {
  test("an origin of a file of its own", () => {
    expect(() => refuseSitesConflicts(family, { sitemap: { origin: "https://example.com" } }, null)).toThrow("sitemap.ts: origin");
    expect(() => refuseSitesConflicts(family, { i18n: defineI18n({ languages: ["en"], origin: "https://example.com" }) }, null)).toThrow("i18n.ts: origin");
    expect(() => refuseSitesConflicts(family, { sitemap: {} }, null)).not.toThrow();
  });

  test("a host line that moves a site's name, a canonical that is no site's", () => {
    const hosts = compileHosts({ redirects: [{ from: "www.smart-state.example", to: "https://smart-state.example", status: 308 }] });
    expect(() => refuseSitesConflicts(family, {}, hosts)).toThrow("is a name of sites.family");
    expect(() => refuseSitesConflicts(family, {}, compileHosts({ canonical: { to: "https://elsewhere.example", status: 308 } }))).toThrow("no site's origin");
    expect(() => refuseSitesConflicts(family, {}, compileHosts({ canonical: { to: "https://react-smart-state.example", status: 308 } }))).not.toThrow();
    expect(() => refuseSitesConflicts(family, {}, compileHosts({ canonical: { status: 308 } }))).not.toThrow();
  });

  test("a card names no origin of its own, and is kept apart per host", () => {
    const wiring = {
      routes: [{ pattern: "/", file: "index.tsx", module: { default: () => null, card: defineCard({ render: () => null as never, alt: "a" }) }, layouts: [] }],
      routeGuard: () => null,
      pathGuard: () => false,
      isPublicFile: () => false,
      publicDirHolds: () => false,
      warn: () => {},
    };
    const cards = cardRoutes({ ...wiring, origin: "https://react-smart-state.example", perSite: true } as never);
    expect(cards.policies.every((p) => p.anyHost === false)).toBe(true);
    expect(cardRoutes({ ...wiring, origin: "https://example.com" } as never).policies.every((p) => p.anyHost === true)).toBe(true);
    const own = { ...wiring, routes: [{ ...wiring.routes[0]!, module: { default: () => null, card: defineCard({ render: () => null as never, alt: "a", origin: "https://x.example" }) } }] };
    expect(() => cardRoutes({ ...own, origin: "https://react-smart-state.example", perSite: true } as never)).toThrow("leave origin out of defineCard");
  });
});

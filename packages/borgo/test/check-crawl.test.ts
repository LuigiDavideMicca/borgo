import { expect, test } from "bun:test";
import { runCheck } from "../src/check";
import { until } from "./patience";

const html = (body: string) =>
  new Response(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="canonical" href="/"><meta property="og:title" content="t"><meta property="og:image" content="/i.png"></head><body>${body}</body></html>`,
    { headers: { "content-type": "text/html" } },
  );
const sitemap = (locs: string[]) =>
  new Response(`<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
const target = "http://127.0.0.1:42900";
const site = (routes: Record<string, () => Response>) => async (url: string) => {
  const u = new URL(url);
  const make = routes[u.pathname + u.search] ?? routes[u.pathname];
  return make ? make() : new Response("no", { status: 404 });
};

// the sitemap of every borgo site lists "/", which the crawl starts at anyway:
// the home page takes two of --max-pages, and the report counts a page it never read
test("the home page listed in the sitemap is one page of --max-pages, not two", async () => {
  const report = await runCheck({
    target, maxPages: 2, browser: "off", widths: [360], strict: false,
    fetcher: site({
      "/sitemap.xml": () => sitemap([`${target}/`, `${target}/a`]),
      "/": () => html("home"),
      "/a": () => html("a"),
      "/i.png": () => new Response("png"),
    }),
  });
  expect(report.pages.sort()).toEqual(["/", "/a"]);
  expect(report.findings.filter((f) => f.kind === "limit")).toEqual([]);
});

// docs/testing.md: `sitemap` warning - "the sitemap lists ... one of another site"
test("a sitemap that lists an address of another site is told so", async () => {
  const asked: string[] = [];
  const routes = site({
    "/sitemap.xml": () => sitemap([`${target}/`, "https://other.example/elsewhere"]),
    "/": () => html("home"),
    "/i.png": () => new Response("png"),
  });
  const report = await runCheck({
    target, maxPages: 10, browser: "off", widths: [360], strict: false,
    fetcher: (url) => {
      asked.push(url);
      return routes(url);
    },
  });
  expect(report.findings.filter((f) => f.kind === "sitemap" && /another site/.test(f.detail)).length).toBe(1);
  // and the other site's path is not asked of this one, to be called broken here
  expect(asked).not.toContain(`${target}/elsewhere`);
  expect(report.findings.filter((f) => f.kind === "broken")).toEqual([]);
});

// a page with many pictures before its links: the links past the cap are
// dropped without a word, and a broken one among them is a clean report
test("a link the crawl dropped is never a clean report", async () => {
  const imgs = Array.from({ length: 30 }, (_, i) => `<img src="/img/${i}.png">`).join("");
  const routes: Record<string, () => Response> = {
    "/": () => html(`${imgs}<a href="/gone">gone</a>`),
    "/i.png": () => new Response("png"),
  };
  for (let i = 0; i < 30; i++) routes[`/img/${i}.png`] = () => new Response("png");
  const report = await runCheck({ target, maxPages: 5, browser: "off", widths: [360], strict: false, fetcher: site(routes) });
  const said = report.findings.some((f) => (f.kind === "broken" && f.url === "/gone") || f.kind === "limit");
  expect(said).toBe(true);
});

// React writes & in an attribute as &amp;, as every serializer does: the
// address of every <Image> of /_image, and of any link with two parameters
test("an address is read as the browser reads it, &amp; as &", async () => {
  const { pageFacts } = await import("../src/check");
  const facts = await pageFacts(`<html><body><a href="/search?q=a&amp;page=2">next</a><img src="/_image?src=%2Fa.jpg&amp;w=640"></body></html>`);
  expect(facts.links.map((l) => l.href)).toEqual(["/search?q=a&page=2", "/_image?src=%2Fa.jpg&w=640"]);
});

const crawl = (routes: Record<string, () => Response>, more: Partial<Parameters<typeof runCheck>[0]> = {}) =>
  runCheck({ target, maxPages: 50, browser: "off", widths: [360], strict: false, fetcher: site({ "/i.png": () => new Response("png"), ...routes }), ...more });

// a body cut in the middle, as a render service that dies under it leaves one
const cut = (type: string) =>
  new Response(
    new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode("<?xml version='1.0'?><urlset>"));
        ctrl.error(new Error("the connection was closed"));
      },
    }),
    { headers: { "content-type": type } },
  );

test("a sitemap that cannot be read is a finding, and the crawl goes on", async () => {
  const report = await crawl({ "/sitemap.xml": () => cut("application/xml"), "/": () => html("home") });
  expect(report.pages).toEqual(["/"]);
  expect(report.findings.filter((f) => f.kind === "sitemap").map((f) => [f.severity, f.url])).toEqual([["error", "/sitemap.xml"]]);
});

test("a sitemap that answers 500 is not a site without one", async () => {
  const report = await crawl({ "/sitemap.xml": () => new Response("no", { status: 500 }), "/": () => html("home") });
  expect(report.findings.filter((f) => f.kind === "sitemap" && /500/.test(f.detail)).length).toBe(1);
  // none at all is no finding
  expect((await crawl({ "/": () => html("home") })).findings).toEqual([]);
});

test("a Location that is no address is a broken link, not the end of the check", async () => {
  const report = await crawl({
    "/": () => html(`<a href="/bad">bad</a><a href="/ok">ok</a>`),
    "/bad": () => new Response(null, { status: 302, headers: { location: "http://[" } }),
    "/ok": () => html("ok"),
  });
  expect(report.pages.sort()).toEqual(["/", "/ok"]);
  expect(report.findings.filter((f) => f.kind === "broken").map((f) => f.url)).toEqual(["/bad"]);
});

test("a redirect to an address left to the proxy is not followed into the app", async () => {
  const asked: string[] = [];
  const routes = site({ "/": () => html(`<a href="/stats">stats</a>`), "/i.png": () => new Response("png"), "/stats": () => new Response(null, { status: 302, headers: { location: "/_u/" } }) });
  const report = await crawl({}, {
    ignore: ["/_u/"],
    fetcher: (url) => {
      asked.push(url);
      return routes(url);
    },
  });
  expect(asked).not.toContain(`${target}/_u/`);
  expect(report.findings.filter((f) => f.kind === "broken")).toEqual([]);
});

// eight at a time, and a slow page holds one of the eight - not the other seven
test("a slow page does not hold up the pages beside it", async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `/p${i}`);
  const routes = site({ "/sitemap.xml": () => sitemap(pages.map((p) => target + p)), "/": () => html("home"), "/i.png": () => new Response("png"), ...Object.fromEntries(pages.map((p) => [p, () => html(p)])) });
  let inFlight = 0;
  let most = 0;
  let slowDone = false;
  let beforeSlow = 0;
  const report = await crawl({}, {
    fetcher: async (url) => {
      inFlight++;
      most = Math.max(most, inFlight);
      const slow = url.endsWith("/p0");
      // (the slow one is as slow as all the others together: one that held them up would never end)
      if (slow) await until("the pages beside the slow one", () => beforeSlow > 38, 8_000).catch(() => {});
      else await Bun.sleep(1);
      if (slow) slowDone = true;
      else if (!slowDone) beforeSlow++;
      inFlight--;
      return routes(url);
    },
  });
  expect(report.pages.length).toBe(41);
  expect(most).toBeLessThanOrEqual(8);
  expect(beforeSlow).toBeGreaterThan(38);
});

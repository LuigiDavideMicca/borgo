import { expect, test } from "@playwright/test";
import http from "node:http";
import { child, children, parseXml } from "../packages/borgo/test/xml-wellformed";
import { hydrated } from "./page";

// examples/tasks/sitemap.ts, robots.ts and feeds.ts, answered by the render
// service through the go front of the production build

const urlsOf = (xml: string) =>
  children(parseXml(xml), "url").map((u) => ({
    loc: child(u, "loc")!.text,
    lastmod: child(u, "lastmod")?.text,
    alternates: children(u, "xhtml:link").map((l) => [l.attrs.hreflang, l.attrs.href]),
  }));

test("/sitemap.xml lists the pages under i18n.ts's origin, each language naming the others", async ({ request }) => {
  const res = await request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/xml; charset=utf-8");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  const urls = urlsOf(await res.text());
  const locs = urls.map((u) => u.loc);
  expect(locs).toContain("https://example.com/");
  expect(locs).toContain("https://example.com/contact");
  for (const left of ["/account", "/login", "/where", "/tasks/"]) expect(locs.some((l) => l.includes(left)), left).toBe(false);
  const about = [
    ["en", "https://example.com/en/about"],
    ["it", "https://example.com/it/chi-siamo"],
    ["x-default", "https://example.com/en/about"],
  ];
  expect(urls.find((u) => u.loc === "https://example.com/en/about")!.alternates).toEqual(about);
  expect(urls.find((u) => u.loc === "https://example.com/it/chi-siamo")!.alternates).toEqual(about);
  expect(urls.find((u) => u.loc === "https://example.com/it/guida/start")).toEqual({
    loc: "https://example.com/it/guida/start",
    lastmod: "2026-12-07",
    alternates: [
      ["en", "https://example.com/en/guide/start"],
      ["it", "https://example.com/it/guida/start"],
      ["x-default", "https://example.com/en/guide/start"],
    ],
  });
  // written in english only: no italian address, nothing to point to
  expect(urls.find((u) => u.loc.includes("install"))).toEqual({ loc: "https://example.com/en/guide/install", lastmod: "2026-12-01", alternates: [] });
});

// a raw request, so the Host header is the one written here
const raw = (baseURL: string, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL(path, baseURL);
    const req = http.get({ host: url.hostname, port: url.port, path: url.pathname, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });

test("the front keeps the sitemap until the next build, and a Host the request names changes nothing in it", async ({ request, baseURL }) => {
  const first = await (await request.get("/sitemap.xml")).text();
  const again = await request.get("/sitemap.xml");
  expect(again.headers()["x-borgo-cache"]).toBe("hit");
  // under the feed's own policy, not that of pages/[lang]/[...rest].tsx, which a
  // table with the feeds after the pages gave it: that page is never cached
  for (const feed of ["/it/guide/feed.xml", "/en/guide/feed.xml", "/robots.txt"]) {
    await request.get(feed);
    expect((await request.get(feed)).headers()["x-borgo-cache"], feed).toBe("hit");
  }
  for (const path of ["/sitemap.xml", "/robots.txt", "/en/guide/feed.xml", "/changes.xml"]) {
    const honest = await raw(baseURL!, path, {});
    const forged: Array<Record<string, string>> = [
      { Host: "evil.example" },
      { Host: "evil.example:443", "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "http" },
      { Forwarded: "host=evil.example;proto=http" },
    ];
    for (const headers of forged) {
      const res = await raw(baseURL!, path, headers);
      expect(res.status, `${path} ${JSON.stringify(headers)}`).toBe(200);
      expect(res.body.replace(/<(lastBuildDate|updated)>[^<]*</g, ""), `${path} ${JSON.stringify(headers)}`).toBe(honest.body.replace(/<(lastBuildDate|updated)>[^<]*</g, ""));
      expect(res.body).not.toContain("evil");
    }
  }
  expect(first).toBe((await raw(baseURL!, "/sitemap.xml", { Host: "evil.example" })).body);
});

test("/robots.txt says what robots.ts says, and names the sitemap", async ({ request }) => {
  const res = await request.get("/robots.txt");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  expect(await res.text()).toBe(
    [
      "User-Agent: *",
      "Allow: /",
      "Disallow: /account",
      "Disallow: /api/",
      "",
      "User-Agent: GPTBot",
      "Disallow: /",
      "",
      "Sitemap: https://example.com/sitemap.xml",
      "",
    ].join("\n"),
  );
});

test("a feed per language, and one in none", async ({ request }) => {
  const it = await request.get("/it/guide/feed.xml");
  expect(it.headers()["content-type"]).toBe("application/rss+xml; charset=utf-8");
  const channel = child(parseXml(await it.text()), "channel")!;
  expect(child(channel, "title")!.text).toBe("La guida");
  expect(child(channel, "language")!.text).toBe("it");
  expect(children(channel, "item").map((i) => [child(i, "title")!.text, child(i, "link")!.text])).toEqual([["Per cominciare", "https://example.com/it/guida/start"]]);
  const en = child(parseXml(await (await request.get("/en/guide/feed.xml")).text()), "channel")!;
  expect(children(en, "item").map((i) => child(i, "link")!.text)).toEqual(["https://example.com/en/guide/start", "https://example.com/en/guide/install"]);

  const atom = await request.get("/changes.xml");
  expect(atom.headers()["content-type"]).toBe("application/atom+xml; charset=utf-8");
  const feed = parseXml(await atom.text());
  expect(child(child(feed, "entry")!, "summary")!.text).toBe("<sitemap.xml>, robots.txt and two feeds");
  expect(child(child(feed, "entry")!, "title")!.text).toBe("A sitemap & feeds");
});

test("a HEAD has the headers and no body, and anything but a GET or a HEAD is refused", async ({ request, baseURL }) => {
  const head = await fetch(baseURL + "/sitemap.xml", { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(await head.text()).toBe("");
  const post = await request.post("/robots.txt", { data: "x", headers: { Origin: baseURL! } });
  expect(post.status()).toBe(405);
});

test("a page links the feeds of its language, a page without a bundle too", async ({ page }) => {
  await page.goto("/it/chi-siamo");
  const feeds = page.locator('head link[rel="alternate"][type="application/rss+xml"]');
  await expect(feeds).toHaveCount(1);
  await expect(feeds).toHaveAttribute("href", "https://example.com/it/guide/feed.xml");
  await expect(feeds).toHaveAttribute("title", "La guida");
  await expect(page.locator('head link[rel="alternate"][type="application/atom+xml"]')).toHaveAttribute("href", "https://example.com/changes.xml");
});

test("a client navigation to another language swaps the feeds of the head, and keeps the one of no language", async ({ page }) => {
  await page.goto("/en");
  await expect(page.locator("h1")).toHaveText("Welcome");
  const feeds = page.locator('head link[rel="alternate"][type="application/rss+xml"]');
  const changes = page.locator('head link[rel="alternate"][type="application/atom+xml"]');
  await expect(feeds).toHaveCount(1);
  await expect(feeds).toHaveAttribute("href", "https://example.com/en/guide/feed.xml");
  await expect(feeds).toHaveAttribute("title", "The guide");
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
  await page.locator("a.switch").click();
  await expect(page).toHaveURL(/\/it$/);
  await expect(page.locator("h1")).toHaveText("Benvenuti");
  await expect(feeds).toHaveCount(1);
  await expect(feeds).toHaveAttribute("href", "https://example.com/it/guide/feed.xml");
  await expect(feeds).toHaveAttribute("title", "La guida");
  await expect(changes).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

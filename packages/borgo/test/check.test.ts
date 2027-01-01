import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pageFacts, parseCheckArgv, runCheck, type Finding } from "../src/check";

// a site of the test's own, on this machine, written at a production origin
// as a copy of a real site would be: the sitemap and the canonicals name
// https://site.example, the crawl reads them from 127.0.0.1
const ORIGIN = "https://site.example";
let server: ReturnType<typeof Bun.serve>;
let target = "";

const page = (body: string, head = "") =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body>${body}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const seo = (path: string, more = "") =>
  `<link rel="canonical" href="${ORIGIN}${path}"><meta property="og:title" content="t"><meta property="og:image" content="${ORIGIN}/og/home.png">${more}`;
const langs = (path: string) =>
  `<link rel="alternate" hreflang="en" href="${ORIGIN}/en${path}"><link rel="alternate" hreflang="it" href="${ORIGIN}/it${path}">`;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      switch (path) {
        case "/sitemap.xml":
          return new Response(
            `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
              ["/", "/en/about", "/it/about", "/old", "/gone"].map((p) => `<url><loc>${ORIGIN}${p}</loc></url>`).join("") +
              `</urlset>`,
            { headers: { "content-type": "application/xml" } },
          );
        case "/":
          return page(`<a href="/en/about">about</a> <a href="${ORIGIN}/missing">missing</a> <a href="https://elsewhere.example/x">out</a> <a href="mailto:a@b.c">mail</a> <img src="/img/ok.png"><img src="/img/broken.png"><!-- <a href="/in-a-comment">no</a> -->`, seo("/", langs("")));
        case "/en/about":
          return page(`<a href="/hop1">a chain</a>`, seo("/en/about", langs("/about")));
        case "/it/about":
          // names no other language, in a site that does
          return page(`ciao`, seo("/it/about"));
        case "/en":
        case "/it":
          return page("home", seo(path, langs("")));
        case "/plain":
          // no canonical, no og
          return page("plain");
        case "/secret":
          return page("noindex", `<meta name="robots" content="noindex">`);
        case "/old":
          return Response.redirect(`${ORIGIN}/en/about`, 301);
        case "/hop1":
          return new Response(null, { status: 302, headers: { location: "/hop2" } });
        case "/hop2":
          return new Response(null, { status: 302, headers: { location: "/plain" } });
        case "/img/ok.png":
        case "/og/home.png":
          return new Response("png", { headers: { "content-type": "image/png" } });
        default:
          return new Response("not found", { status: 404 });
      }
    },
  });
  target = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

const has = (findings: Finding[], kind: string, url: string, detail?: RegExp) =>
  findings.some((f) => f.kind === kind && f.url === url && (!detail || detail.test(f.detail)));

test("the crawl reports broken links, chains, a redirect in the sitemap, and the head a page lacks", async () => {
  const report = await runCheck({ target, maxPages: 50, browser: "off", widths: [360], strict: false });
  const f = report.findings;
  // the production origin is read from the copy here
  expect(report.pages).toContain("/");
  expect(report.pages).toContain("/en/about");
  expect(report.pages).toContain("/plain");
  expect(has(f, "broken", "/missing", /answers 404 \(linked from \/\)/)).toBe(true);
  expect(has(f, "broken", "/gone", /answers 404 \(in the sitemap\)/)).toBe(true);
  expect(has(f, "broken", "/img/broken.png", /answers 404/)).toBe(true);
  expect(has(f, "redirect-chain", "/hop1", /2 redirects/)).toBe(true);
  expect(has(f, "sitemap", "/old", /redirects to \/en\/about/)).toBe(true);
  expect(has(f, "canonical", "/plain")).toBe(true);
  expect(has(f, "og", "/plain", /og:title/)).toBe(true);
  expect(has(f, "hreflang", "/it/about")).toBe(true);
  // what is not the site's, not a page, or not a link is left alone
  expect(f.some((x) => x.url.includes("elsewhere.example") || x.url.includes("in-a-comment") || x.url.includes("mailto"))).toBe(false);
  expect(has(f, "canonical", "/secret")).toBe(false);
  // every page here names a viewport
  expect(f.some((x) => x.kind === "viewport")).toBe(false);
  expect(has(f, "canonical", "/")).toBe(false);
  expect(report.errors).toBe(f.filter((x) => x.severity === "error").length);
  expect(report.browser).toBe("off");
  // errors first
  expect(f[0]!.severity).toBe("error");
});

test("a crawl stops at --max-pages and says so", async () => {
  const report = await runCheck({ target, maxPages: 2, browser: "off", widths: [360], strict: false });
  expect(report.pages.length).toBeLessThanOrEqual(2);
  expect(report.findings.some((f) => f.kind === "limit")).toBe(true);
});

test("a page's head and links are read by a parser, not a pattern", async () => {
  const facts = await pageFacts(
    `<html><head><link rel="canonical" href="/a"><link rel="alternate" hreflang="it" href="/it/a"><meta property="og:title" content="T"><meta name="robots" content="noindex, follow"><link rel="stylesheet" href="/s.css"></head>` +
      `<body><script>const x = '<a href="/fake">';</script><a href="/real">r</a><img src="/i.png"></body></html>`,
  );
  expect(facts.canonical).toBe("/a");
  expect(facts.hreflang).toEqual([{ lang: "it", href: "/it/a" }]);
  expect(facts.og["og:title"]).toBe("T");
  expect(facts.noindex).toBe(true);
  expect(facts.viewport).toBe(false);
  expect((await pageFacts(`<meta name="viewport" content="width=device-width, initial-scale=1">`)).viewport).toBe(true);
  expect(facts.links.map((l) => l.href).sort()).toEqual(["/i.png", "/real", "/s.css"]);
});

test("the arguments: an origin, the limits, the switches; anything else is refused", () => {
  expect(parseCheckArgv([])).toMatchObject({ ok: true, url: undefined, maxPages: 500, browser: "auto", widths: [360, 393, 430] });
  expect(parseCheckArgv(["http://127.0.0.1:3000/some/page", "--no-browser", "--strict", "--json", "--max-pages=20", "--widths", "320,1280"])).toMatchObject({
    ok: true,
    url: "http://127.0.0.1:3000",
    browser: "off",
    strict: true,
    json: true,
    maxPages: 20,
    widths: [320, 1280],
  });
  expect(parseCheckArgv(["--browser"])).toMatchObject({ ok: true, browser: "require" });
  for (const bad of [["--max-pages", "0"], ["--widths", "abc"], ["ftp://x"], ["https://u:p@x.example"], ["--nope"], ["http://a", "http://b"]]) {
    expect(parseCheckArgv(bad).ok).toBe(false);
  }
});

test("the command's exit codes: 1 for errors, 0 for warnings alone unless --strict, 2 when it cannot run", async () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  // spawned, not spawnSync: the sites it checks are answered by this process
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, cli, "check", ...args], { env: { ...process.env, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(child.stdout).text();
    return { exitCode: await child.exited, stdout };
  };
  const failing = await run(target, "--no-browser", "--json");
  expect(failing.exitCode).toBe(1);
  const report = JSON.parse(failing.stdout);
  expect(report.errors).toBeGreaterThan(0);
  // a site with warnings and no errors
  const clean = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => page("only a page") });
  try {
    const at = `http://127.0.0.1:${clean.port}`;
    expect((await run(at, "--no-browser")).exitCode).toBe(0);
    expect((await run(at, "--no-browser", "--strict")).exitCode).toBe(1);
  } finally {
    clean.stop(true);
  }
  expect((await run("--bogus")).exitCode).toBe(2);
  expect((await run("http://127.0.0.1:9", "--no-browser")).exitCode).toBe(2);
}, 60_000);

// Chromium at the phone widths: run where the repository's Playwright and its
// Chromium are installed, as they are in CI's e2e job; skipped elsewhere.
// Its Chromium is the build this Playwright asks for, by its own account: a
// folder of browsers that holds only another Playwright's is not it, and the
// test ran there to be told that Chromium could not start
const chromium = (() => {
  try {
    const { chromium } = require(Bun.resolveSync("@playwright/test", process.cwd())) as { chromium: { executablePath(): string } };
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

test.skipIf(!chromium)("at a phone's width, a page wider than the screen and a refused script are errors", async () => {
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/wide")
        return page(`<div class="hero wide" style="width:420px;height:10px;background:red"></div>`, seo("/wide"));
      if (path === "/")
        return new Response(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width">${seo("/")}</head><body><a href="/wide">w</a><script>document.title = "ran"</script></body></html>`,
          { headers: { "content-type": "text/html", "content-security-policy": "script-src 'none'" } },
        );
      return new Response("nf", { status: 404 });
    },
  });
  try {
    const report = await runCheck({ target: `http://127.0.0.1:${site.port}`, maxPages: 10, browser: "require", widths: [360, 430], strict: false });
    expect(report.browser).toBe("ran");
    const overflow = report.findings.filter((f) => f.kind === "overflow");
    // 420px is past 360 and inside 430
    expect(overflow.length).toBe(1);
    expect(overflow[0]!.url).toBe("/wide");
    expect(overflow[0]!.detail).toMatch(/wider than a 360px screen: div\.hero\.wide/);
    expect(report.findings.some((f) => f.kind === "csp" && f.url === "/" && /script-src/.test(f.detail))).toBe(true);
  } finally {
    site.stop(true);
  }
}, 120_000);

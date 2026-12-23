import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { child, children, parseXml } from "../packages/borgo/test/xml-wellformed";

const appDir = join(process.cwd(), "examples", "tasks");
const cli = join(process.cwd(), "packages", "borgo", "src", "cli.ts");
const siteDir = join(appDir, "dist", "site");

const staticPage = join(appDir, "pages", "exp-static.tsx");
const dataPage = join(appDir, "pages", "exp-data.tsx");
const dynDir = join(appDir, "pages", "exp-dyn");
const dynPage = join(dynDir, "[id].tsx");
// the example's middleware.ts names /ramble, an address with no page, for
// e2e/nav.e2e.ts. A matcher that reaches an address no page answers is one
// that may run where 404.html would be served, and export then leaves
// 404.html out, as it should. This spec is about an app whose guard names
// pages only, so it takes that entry out for the export and puts it back.
const middlewareFile = join(appDir, "middleware.ts");
let middlewareWas: string | null = null;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

let statik: http.Server;
let base: string;
let out: string;

test.beforeAll(async () => {
  test.setTimeout(240_000);

  writeFileSync(
    staticPage,
    [
      "export const hydrate = false;",
      "",
      "export default function ExpStatic() {",
      "  return <main><h1>EXP-STATIC-MARKER</h1></main>;",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    dataPage,
    [
      'import { useEffect } from "react";',
      'import type { LoaderContext } from "borgo-framework";',
      "",
      "export const prerender = true;",
      "",
      "export async function loader({ api }: LoaderContext) {",
      '  const { tasks } = await api("GET /api/tasks");',
      '  return { count: tasks.length, stamp: "EXP-DATA-MARKER" };',
      "}",
      "",
      "export default function ExpData({ count, stamp }: { count: number; stamp: string }) {",
      "  useEffect(() => {",
      '    document.body.dataset.expHydrated = "1";',
      "  }, []);",
      "  return (",
      "    <main>",
      "      <h1>{stamp}</h1>",
      '      <p data-testid="count">{count} tasks at export time</p>',
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );
  mkdirSync(dynDir, { recursive: true });
  writeFileSync(
    dynPage,
    [
      'import { defineCard, type LoaderContext } from "borgo-framework";',
      'import { sans } from "@/fonts";',
      "",
      "export const hydrate = false;",
      "export const prerender = true;",
      'export const prerenderPaths = () => [{ id: "1" }, { id: "2" }];',
      "export const card = defineCard<{ id: string }>({",
      '  render: ({ id }) => <div style={{ display: "flex", width: "100%", height: "100%", fontFamily: "Inter", fontSize: 96 }}>{"EXP-DYN-" + id}</div>,',
      '  alt: ({ id }) => "the card of " + id,',
      "  fonts: [sans],",
      "});",
      "",
      "export async function loader({ params }: LoaderContext) {",
      "  return { id: params.id };",
      "}",
      "",
      "export default function ExpDyn({ id }: { id: string }) {",
      "  return <main><h1>EXP-DYN-{id}</h1></main>;",
      "}",
      "",
    ].join("\n"),
  );

  middlewareWas = readFileSync(middlewareFile, "utf8");
  const pagesOnly = middlewareWas.replace(', "/ramble"]', "]");
  expect(pagesOnly, "the matcher no longer ends with /ramble: update this spec").not.toBe(middlewareWas);
  writeFileSync(middlewareFile, pagesOnly);

  const result = spawnSync("bun", [cli, "export"], {
    cwd: appDir,
    shell: process.platform === "win32",
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, DB_PATH: "e2e-export.db", NO_COLOR: "1" },
  });
  out = result.stdout;
  expect(result.status).toBe(0);

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".avif": "image/avif",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".png": "image/png",
  };
  statik = http
    .createServer((req, res) => {
      const url = new URL(req.url ?? "/", base);
      let path = join(siteDir, decodeURIComponent(url.pathname));
      if (!existsSync(path) || statSync(path).isDirectory()) path = join(path, "index.html");
      if (!existsSync(path)) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
      createReadStream(path).pipe(res);
    })
    .listen(port);
});

test.afterAll(async () => {
  statik?.closeAllConnections();
  await new Promise((resolve) => statik?.close(resolve));
  if (middlewareWas !== null) writeFileSync(middlewareFile, middlewareWas);
  for (const f of [staticPage, dataPage]) rmSync(f, { force: true });
  rmSync(dynDir, { recursive: true, force: true });
  rmSync(join(appDir, "e2e-export.db"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  // the generated route manifest still imports the pages just deleted, and it
  // is real input to the next build, not a scratch file. Left stale, the
  // example stops typechecking and `borgo start` dies on a module resolution
  // error, in a working tree nobody touched. Regenerating it is what a save
  // under `borgo dev` would have done. Through the CLI, not by importing
  // build.ts: this spec runs on node, and build.ts imports `bun`.
  const regen = spawnSync("bun", [cli, "build"], { cwd: appDir, encoding: "utf8", shell: true });
  if (regen.status !== 0) {
    throw new Error(`could not regenerate the route manifest:\n${regen.stdout}\n${regen.stderr}`);
  }
});

test("export writes the exportable pages and explains the skips", () => {
  expect(out).toContain("/exp-static");
  expect(out).toContain("/exp-data");
  expect(out).toContain("/exp-dyn/1");
  expect(out).toContain("/exp-dyn/2");
  expect(out).toContain("zero js");
  expect(out).toMatch(/\/ +skipped . has a loader without `export const prerender = true`/);
  // a cached page asked for a server; a frozen copy would honour neither the
  // clock nor an invalidation
  expect(out).toMatch(/\/news +skipped . exports `revalidate`/);
  expect(existsSync(join(siteDir, "news", "index.html"))).toBe(false);
  expect(out).toContain("actions, sse and websocket topics need borgo start");

  expect(existsSync(join(siteDir, "exp-static", "index.html"))).toBe(true);
  expect(existsSync(join(siteDir, "exp-dyn", "2", "index.html"))).toBe(true);
  // a page under pages/[lang]/ is a file per language, at its translated address
  expect(readFileSync(join(siteDir, "it", "chi-siamo", "index.html"), "utf8")).toContain('<html lang="it">');
  expect(existsSync(join(siteDir, "en", "about", "index.html"))).toBe(true);
  expect(out).toMatch(/\/it\/guida\/:slug\+ +skipped . exports `revalidate`/);
  // an exported page names content-hashed assets, and a static host has
  // nothing to resolve a name with: whatever the html says must be on disk
  const html = readFileSync(join(siteDir, "exp-data", "index.html"), "utf8");
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  expect(urls.some((u) => /\/assets\/client-.*\.js$/.test(u))).toBe(true);
  for (const url of urls) {
    expect(existsSync(join(siteDir, url.slice(1))), url).toBe(true);
  }
  // the compressed siblings ride along
  const entry = urls.find((u) => /\/assets\/client-.*\.js$/.test(u))!;
  expect(existsSync(join(siteDir, entry.slice(1) + ".gz"))).toBe(true);
});

test("sitemap.xml, robots.txt and the feeds ship as files, the sitemap naming only pages the export wrote", () => {
  const urls = children(parseXml(readFileSync(join(siteDir, "sitemap.xml"), "utf8")), "url");
  const locs = urls.map((u) => child(u, "loc")!.text);
  expect(locs).toContain("https://example.com/exp-static");
  expect(locs).toContain("https://example.com/it/chi-siamo");
  for (const loc of locs) {
    const path = decodeURIComponent(new URL(loc).pathname);
    expect(existsSync(join(siteDir, path === "/" ? "index.html" : join(path, "index.html"))), loc).toBe(true);
  }
  // the guide is cached by revalidate, so not exported, and its address is left out
  expect(locs.some((l) => l.includes("/guide/") || l.includes("/guida/"))).toBe(false);
  expect(out).toMatch(/\/sitemap\.xml +skipped . leaves out .*this export has no page there/);
  const about = urls.find((u) => child(u, "loc")!.text === "https://example.com/en/about")!;
  expect(children(about, "xhtml:link").map((l) => l.attrs.hreflang)).toEqual(["en", "it", "x-default"]);
  expect(readFileSync(join(siteDir, "robots.txt"), "utf8").endsWith("Sitemap: https://example.com/sitemap.xml\n")).toBe(true);
  expect(child(child(parseXml(readFileSync(join(siteDir, "it", "guide", "feed.xml"), "utf8")), "channel")!, "title")!.text).toBe("La guida");
  expect(parseXml(readFileSync(join(siteDir, "changes.xml"), "utf8")).name).toBe("feed");
});

test("the posts of content.ts export as pages, with their pictures, search index and feed", () => {
  expect(existsSync(join(siteDir, "it", "blog", "second", "index.html"))).toBe(false);
  const post = readFileSync(join(siteDir, "en", "blog", "hello", "index.html"), "utf8");
  expect(post).toContain('<a href="/en/blog/second#the-end">last part</a>');
  for (const url of new Set([...post.matchAll(/\/assets\/mark-\d+-[a-z0-9]{8}\.(avif|webp|png)/g)].map((m) => m[0]))) {
    expect(existsSync(join(siteDir, url.slice(1))), url).toBe(true);
  }
  const list = readFileSync(join(siteDir, "it", "blog", "index.html"), "utf8");
  const search = list.match(/data-search="(\/assets\/search-blog-it-[a-z0-9]{8}\.json)"/)![1]!;
  expect(JSON.parse(readFileSync(join(siteDir, search.slice(1)), "utf8"))[0]).toMatchObject({ url: "/it/blog/hello", title: "Ciao dal blog" });
  const locs = children(parseXml(readFileSync(join(siteDir, "sitemap.xml"), "utf8")), "url").map((u) => child(u, "loc")!.text);
  expect(locs).toContain("https://example.com/it/blog/hello");
  expect(readFileSync(join(siteDir, "en", "blog", "feed.xml"), "utf8")).toContain("<title>A second post</title>");
});

test("the fonts of fonts.ts ship with the export, and an exported page renders in them", async ({ page }) => {
  for (const file of ["exp-static/index.html", "exp-data/index.html", "404.html"]) {
    const html = readFileSync(join(siteDir, file), "utf8");
    const head = html.slice(0, html.indexOf("</head>"));
    const preload = head.match(/<link rel="preload" href="(\/assets\/inter-latin-400-normal-[a-z0-9]{8}\.woff2)" as="font" type="font\/woff2" crossorigin>/);
    const sheet = head.match(/<link rel="stylesheet" href="(\/assets\/fonts-[a-z0-9]{8}\.css)">/);
    expect(preload, file).toBeTruthy();
    expect(sheet, file).toBeTruthy();
    expect(readFileSync(join(siteDir, preload![1]!.slice(1))).equals(readFileSync(join(appDir, "fonts", "inter-latin-400-normal.woff2")))).toBe(true);
    for (const url of readFileSync(join(siteDir, sheet![1]!.slice(1)), "utf8").matchAll(/url\((\/assets\/[^)]+)\)/g)) {
      expect(existsSync(join(siteDir, url[1]!.slice(1))), url[1]).toBe(true);
    }
  }
  await page.goto(`${base}/exp-static/`);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Inter"))).toBe(true);
});

test("the card of an exported page ships as the file its og:image names", async ({ request }) => {
  for (const id of ["1", "2"]) {
    const html = readFileSync(join(siteDir, "exp-dyn", id, "index.html"), "utf8");
    expect(html).toContain(`<meta property="og:image" content="https://example.com/og/exp-dyn/${id}.png"`);
    expect(html).toContain(`<meta property="og:image:alt" content="the card of ${id}"`);
    const res = await request.get(`${base}/og/exp-dyn/${id}.png`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("image/png");
    const body = await res.body();
    expect(body.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([1200, 630]);
  }
  expect(out).toContain("dist/site/og/exp-dyn/1.png");
  expect(out).toContain("the card of /exp-dyn/1");
  // a page with no card has none written beside it
  expect(existsSync(join(siteDir, "og", "exp-static.png"))).toBe(false);
});

test("the sizes of images/ ship with the export, and an exported page shows them", async ({ page }) => {
  for (const file of ["gallery/index.html", "about/index.html"]) {
    const html = readFileSync(join(siteDir, file), "utf8");
    const urls = [...html.matchAll(/\/assets\/(?:harbour|mark)-[a-z0-9-]+\.(?:avif|webp|jpg|png)/g)].map((m) => m[0]);
    expect(urls.length, file).toBeGreaterThan(3);
    for (const url of urls) expect(existsSync(join(siteDir, url.slice(1))), url).toBe(true);
  }
  await page.goto(`${base}/gallery/`);
  const hero = page.locator("img.hero");
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await hero.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/\/assets\/harbour-[0-9]+-[a-z0-9]{8}\.avif$/);
});

test("a _404 page exports as 404.html for static hosts", () => {
  expect(out).toContain("404.html");
  const html = readFileSync(join(siteDir, "404.html"), "utf8");
  expect(html).toContain("Nothing lives at this address");
});

test("redirects.ts is written as _redirects for a static host", () => {
  expect(out).toContain("dist/site/_redirects");
  const lines = readFileSync(join(siteDir, "_redirects"), "utf8").trim().split(/\r?\n/);
  expect(lines).toContain("/todo / 308");
  expect(lines).toContain("/todo/:id /tasks/:id 301");
  expect(lines).toContain("/handbook/* /en/guide/:splat 308");
  expect(lines).toContain("/it/manuale/install /en/guide/install 307!");
});

test("the summary lists 404.html apart and counts assets logically", () => {
  const summary = out.match(/exported (\d+) pages \+ 404\.html \+ (\d+) assets \(with (\d+) precompressed variants\)/);
  expect(summary).not.toBeNull();
  // the page count is exactly the per-page lines, 404.html not among them
  const pageLines = out.match(/dist\/site\/(?!404\.html).*index\.html/g) ?? [];
  expect(Number(summary![1])).toBe(pageLines.length);
  // logical assets exclude the .gz/.br siblings, which are reported once
  expect(Number(summary![3])).toBeGreaterThan(0);
});

test("a hydrate=false page exports with zero javascript", async ({ page }) => {
  const html = readFileSync(join(siteDir, "exp-static", "index.html"), "utf8");
  expect(html).toContain("EXP-STATIC-MARKER");
  expect(html).not.toContain("<script");

  await page.goto(`${base}/exp-static`);
  await expect(page.locator("h1")).toHaveText("EXP-STATIC-MARKER");
  expect(await page.locator("script").count()).toBe(0);
});

test("a prerendered loader page hydrates against the exported props", async ({ page }) => {
  await page.goto(`${base}/exp-data`);
  await expect(page.locator("h1")).toHaveText("EXP-DATA-MARKER");
  await expect(page.getByTestId("count")).toHaveText("0 tasks at export time");
  await page.waitForFunction(() => document.body.dataset.expHydrated === "1");
});

test("prerenderPaths expands dynamic routes", async ({ page }) => {
  await page.goto(`${base}/exp-dyn/2`);
  await expect(page.locator("h1")).toHaveText("EXP-DYN-2");
});

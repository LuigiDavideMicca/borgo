import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/client-polish, built by borgo and served by the go front and
// the render service together, on ports of its own: head.jsonLd, href, view
// transitions on client navigation, and BORGO_VITALS end to end - the script
// in the page, the report it posts, the histogram on /metrics. Copied into
// examples/tasks, where borgo-framework and react resolve; the directory is
// borgo-*, which the example's tsconfig and the typecheck gate leave out, and
// removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_POLISH_PORT ?? "3490";
const apiPort = process.env.BORGO_E2E_POLISH_API_PORT ?? "3991";
const base = `http://127.0.0.1:${port}`;
const metricsToken = "client-polish-e2e-metrics-token";
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  // never a server this spec did not start: one already on the port is refused
  try {
    await fetch(base + "/", { signal: AbortSignal.timeout(1_000) });
    throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_POLISH_PORT`);
  } catch (error) {
    if (String(error).includes("already answers")) throw error;
  }
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-client-polish-"));
  cpSync(join(repo, "e2e", "fixtures", "client-polish"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-client-polish-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: port,
      API_PORT: apiPort,
      SESSION_SECRET: "client-polish-e2e-secret-0123456789abcdef",
      BORGO_METRICS: "1",
      BORGO_METRICS_TOKEN: metricsToken,
      BORGO_VITALS: "1",
      // a shared page is marked for a CDN, its nonce traded for hashes
      BORGO_CDN: "1",
      BORGO_CACHE_DIR: join(dir, ".borgo", "cache", "html"),
    },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the client-polish app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  await remove(dir);
});

// what the page's policy refused, collected from the first byte
const watchPolicy = async (page: Page) => {
  await page.addInitScript(() => {
    (window as unknown as { __violations: string[] }).__violations = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { __violations: string[] }).__violations.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
};
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
const jsonLd = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent ?? "null")));

const metrics = async () => {
  const res = await fetch(base + "/metrics", { headers: { Authorization: `Bearer ${metricsToken}` } });
  expect(res.status).toBe(200);
  return res.text();
};

test.describe("head.jsonLd", () => {
  test("the server writes each object as its own block, escaped, without a nonce", async () => {
    const html = await (await fetch(base + "/posts/hello")).text();
    const blocks = [...html.matchAll(/<script type="application\/ld\+json" data-borgo-head>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(blocks).toHaveLength(2);
    // the headline's </script> and <!-- are escapes, and read back exactly
    expect(blocks[0]).not.toMatch(/[<>&]/);
    expect(JSON.parse(blocks[0]!)).toMatchObject({ "@type": "BlogPosting", headline: "Post hello </script><script>window.__owned=1</script> & <!-- more" });
    expect(html).not.toMatch(/<script type="application\/ld\+json"[^>]*nonce/);
  });

  test("the browser reads them, runs nothing from them, and a client navigation replaces them", async ({ page }) => {
    await watchPolicy(page);
    await page.goto(base + "/posts/hello");
    expect(await jsonLd(page)).toEqual([
      { "@context": "https://schema.org", "@type": "BlogPosting", headline: "Post hello </script><script>window.__owned=1</script> & <!-- more" },
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "hello" }] },
    ]);
    expect(await page.evaluate(() => (window as unknown as { __owned?: number }).__owned)).toBeUndefined();
    await page.click("#to-home");
    await expect(page.locator("h1")).toHaveText("Home");
    await expect.poll(() => jsonLd(page)).toEqual([{ "@context": "https://schema.org", "@type": "WebSite", name: "client polish", url: "https://example.com/" }]);
    await page.click("#to-post");
    await expect(page.locator("h1")).toHaveText("Post hello");
    await expect.poll(async () => (await jsonLd(page)).map((o) => o["@type"])).toEqual(["BlogPosting", "BreadcrumbList"]);
    expect(await page.evaluate(() => (window as unknown as { __owned?: number }).__owned)).toBeUndefined();
    expect(await violations(page)).toEqual([]);
  });
});

test.describe("href", () => {
  test("the build wrote the routes it is typed by, and the links it made are the pages' addresses", async ({ page }) => {
    const types = readFileSync(join(dir, ".borgo", "page-routes.d.ts"), "utf8");
    for (const key of ['"/"', '"/plain"', '"/posts/[slug]"', '"/still"']) expect(types).toContain(`    ${key}: true;`);
    await page.goto(base + "/");
    expect(await page.locator("nav a").evaluateAll((as) => as.map((a) => a.getAttribute("href")))).toEqual(["/", "/posts/hello", "/still", "/plain"]);
  });
});

// startViewTransition, counted with the types each call was given, before
// any script of the page runs
const watchTransitions = async (page: Page) => {
  await page.addInitScript(() => {
    const seen: Array<string[] | null> = [];
    (window as unknown as { __transitions: typeof seen }).__transitions = seen;
    const start = document.startViewTransition?.bind(document);
    if (!start) return;
    (document as unknown as { startViewTransition: unknown }).startViewTransition = (arg: unknown) => {
      seen.push(typeof arg === "function" ? null : ((arg as { types?: string[] }).types ?? null));
      return start(arg as never);
    };
  });
};
const transitions = (page: Page) => page.evaluate(() => (window as unknown as { __transitions: Array<string[] | null> }).__transitions);

test.describe("view transitions", () => {
  test("a link followed and a step back each run inside one, typed by direction", async ({ page }) => {
    await watchTransitions(page);
    await page.goto(base + "/");
    await expect(page.locator("h1")).toHaveText("Home");
    expect(await page.evaluate(() => typeof document.startViewTransition)).toBe("function");
    await hydrated(page);
    await page.click("#to-post");
    await expect(page.locator("h1")).toHaveText("Post hello");
    // a client navigation, not a load: the counter survived
    await expect.poll(() => transitions(page)).toEqual([["forward"]]);
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Home");
    await expect.poll(() => transitions(page)).toEqual([["forward"], ["back"]]);
    await page.goForward();
    await expect(page.locator("h1")).toHaveText("Post hello");
    await expect.poll(() => transitions(page)).toEqual([["forward"], ["back"], ["forward"]]);
  });

  test("none into or out of a page that says viewTransition = false", async ({ page }) => {
    await watchTransitions(page);
    await page.goto(base + "/");
    await hydrated(page);
    await page.click("#to-still");
    await expect(page.locator("h1")).toHaveText("Still");
    await page.click("#to-home");
    await expect(page.locator("h1")).toHaveText("Home");
    expect(await transitions(page)).toEqual([]);
  });

  test("none for a visitor who asked for less motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await watchTransitions(page);
    await page.goto(base + "/");
    await hydrated(page);
    await page.click("#to-post");
    await expect(page.locator("h1")).toHaveText("Post hello");
    expect(await transitions(page)).toEqual([]);
  });
});

test.describe("BORGO_VITALS", () => {
  test("every document carries the script under its own nonce, a cached one shared at the edge by its hash", async () => {
    const read = async (path: string) => {
      const res = await fetch(base + path);
      const html = await res.text();
      const script = /<script nonce="([^"]+)">(\(function\(\)\{if\(Math\.random\(\)[\s\S]*?)<\/script>/.exec(html);
      expect(script, path).not.toBeNull();
      expect(script![2]).toContain('fetch("/_vitals"');
      return { res, nonce: script![1]!, text: script![2]!, csp: res.headers.get("content-security-policy") ?? "" };
    };
    // a page of a visitor's own: the nonce of the answer allows it
    const own = await read("/");
    expect(own.csp).toContain(`'nonce-${own.nonce}'`);
    // a shared page, asked until it is the cache's copy: the one a CDN may
    // keep, its nonce traded for the hash of each inline script
    let shared = await read("/plain");
    for (let i = 0; i < 50 && shared.res.headers.get("x-borgo-cache") !== "hit"; i++) {
      await new Promise((done) => setTimeout(done, 100));
      shared = await read("/plain");
    }
    expect(shared.res.headers.get("x-borgo-cache")).toBe("hit");
    expect(shared.res.headers.get("cache-control")).toContain("s-maxage");
    expect(shared.csp).toContain(`'sha256-${createHash("sha256").update(shared.text).digest("base64")}'`);
    expect(shared.csp).not.toContain("'nonce-");
  });

  test("a page view reports when it is hidden, and /metrics files it under the route pattern", async ({ page }) => {
    await watchPolicy(page);
    await page.goto(base + "/posts/hello");
    await expect(page.locator("h1")).toHaveText("Post hello");
    // something painted and measured before the page goes away
    await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
    const posted = page.waitForRequest((req) => req.url().endsWith("/_vitals") && req.method() === "POST");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    const request = await posted;
    const report = JSON.parse(request.postData() ?? "{}");
    expect(report).toMatchObject({ p: "/posts/hello", d: "desktop" });
    expect(typeof report.TTFB).toBe("number");
    expect(typeof report.FCP).toBe("number");
    // no cookie goes with it, and nothing else about the visitor
    expect(await request.headerValue("cookie")).toBeNull();
    expect(Object.keys(report).sort()).toEqual(expect.arrayContaining(["p", "d", "TTFB", "FCP"]));
    for (const key of Object.keys(report)) expect(["p", "d", "TTFB", "FCP", "LCP", "CLS", "INP"]).toContain(key);
    expect((await request.response())?.status()).toBe(204);
    expect(await violations(page)).toEqual([]);

    const text = await metrics();
    expect(text).toContain('borgo_web_vitals_ttfb_seconds_count{route="/posts/:slug",device="desktop"} 1');
    expect(text).toContain('borgo_web_vitals_fcp_seconds_count{route="/posts/:slug",device="desktop"} 1');
    expect(text).toMatch(/borgo_web_vitals_reports_total [1-9]/);
    expect(text).not.toContain("hello");
  });

  // the copy a CDN keeps allows the script by its hash: a browser runs it
  // under that policy, and a page with no javascript of its own reports too
  test("a page that ships no javascript, served from the shared copy, reports under the hash", async ({ page }) => {
    await watchPolicy(page);
    const res = await page.goto(base + "/plain");
    expect(res?.headers()["content-security-policy"] ?? "").toContain("'sha256-");
    await expect(page.locator("h1")).toHaveText("Plain");
    await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
    const posted = page.waitForRequest((req) => req.url().endsWith("/_vitals") && req.method() === "POST");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    expect(JSON.parse((await posted).postData() ?? "{}")).toMatchObject({ p: "/plain" });
    expect(await violations(page)).toEqual([]);
    await expect.poll(async () => (await metrics()).includes('borgo_web_vitals_fcp_seconds_count{route="/plain",device="desktop"} 1')).toBe(true);
  });

  test("the front refuses what is not a report from this site, and /metrics stays the operator's", async () => {
    expect((await fetch(base + "/_vitals")).status).toBe(405);
    const cross = await fetch(base + "/_vitals", { method: "POST", body: '{"p":"/","LCP":1}', headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(cross.status).toBe(403);
    expect((await fetch(base + "/_vitals", { method: "POST", body: '{"p":"/","LCP":-5}' })).status).toBe(400);
    expect((await fetch(base + "/_vitals", { method: "POST", body: "x".repeat(4096) })).status).toBe(413);
    expect((await fetch(base + "/metrics")).status).toBe(404);
    const text = await metrics();
    for (const reason of ["method", "cross_site", "malformed", "too_large"]) {
      expect(text).toMatch(new RegExp(`borgo_web_vitals_refused_total\\{reason="${reason}"\\} [1-9]`));
    }
  });
});

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { hydrated, remove } from "./page";

// The example behind a CDN that is not there: a server of its own with
// BORGO_ASSET_ORIGIN naming its own port under another name. The page is
// read from localhost and the build's files from 127.0.0.1, two origins to
// the browser, so every module script, chunk, stylesheet, font and image
// crosses origins exactly as it would from a CDN, under the CSP the page
// carries. BORGO_CDN=1 makes the cached pages say a CDN may keep them

const port = process.env.BORGO_E2E_CDN_PORT ?? "3440";
const apiPort = String(Number(port) + 501);
const base = `http://localhost:${port}`;
const assets = `http://127.0.0.1:${port}`;
const appDir = join(process.cwd(), "examples", "tasks");
let server: ChildProcess | undefined;
let cacheDir = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  cacheDir = mkdtempSync(join(tmpdir(), "borgo-cdn-"));
  server = spawn("bun", ["run", "start"], {
    windowsHide: true,
    cwd: appDir,
    shell: process.platform === "win32",
    stdio: "ignore",
    env: {
      ...process.env,
      BORGO_HOST: "127.0.0.1",
      PORT: port,
      API_PORT: apiPort,
      DB_PATH: "e2e-cdn.db",
      BORGO_CACHE_DIR: cacheDir,
      BORGO_ASSET_ORIGIN: assets,
      BORGO_CDN: "1",
    },
  });
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(base + "/healthz", { signal: AbortSignal.timeout(1_000) })).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error("the cdn server never became ready");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
  }
  await remove(cacheDir, join(appDir, "e2e-cdn.db"));
});

// what the browser refused: a csp violation, a request that failed, an error
function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    // the layout asks the api who is signed in, and nobody is: its 401 is the answer
    if (m.type() === "error" && !m.text().includes("401 (Unauthorized)")) problems.push(`console: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.url().startsWith(assets) && r.status() >= 400) problems.push(`asset: ${r.url()} ${r.status()}`);
  });
  page.on("pageerror", (e) => problems.push(`page: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
  return problems;
}

test("the build's files come from the asset origin, and the page works", async ({ page }) => {
  const problems = watch(page);
  const fromAssets: string[] = [];
  page.on("response", (r) => {
    if (r.url().startsWith(assets + "/assets/")) fromAssets.push(r.url());
  });
  const res = await page.goto(base + "/gallery");
  const csp = res?.headers()["content-security-policy"] ?? "";
  for (const directive of ["script-src", "style-src", "font-src", "img-src"]) {
    expect(csp).toMatch(new RegExp(`${directive} [^;]*${assets.replace(/[.:/]/g, "\\$&")}`));
  }
  expect(csp).toMatch(/connect-src 'self';/);
  await expect(page.locator("h1")).toHaveText("Gallery");
  const hero = page.locator("img.hero");
  await expect(hero).toHaveAttribute("src", new RegExp(`^${assets}/assets/`));
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  // a client navigation: the entry and the next page's chunk run from the other origin
  await hydrated(page);
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.click('nav a[href="/hydration"]');
  await expect(page).toHaveURL(base + "/hydration");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(fromAssets.some((u) => /\/assets\/client-[\w-]+\.js$/.test(u))).toBe(true);
  expect(fromAssets.some((u) => u.endsWith(".css"))).toBe(true);
  expect(problems).toEqual([]);
});

test("the asset origin is answered with a cors header and a year of cache", async () => {
  const html = await (await fetch(base + "/")).text();
  const entry = html.match(/src="([^"]+\/assets\/client-[^"]+\.js)"/)?.[1];
  expect(entry?.startsWith(assets + "/assets/")).toBe(true);
  const res = await fetch(entry!, { headers: { Origin: base } });
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
});

test("a cached page tells a cdn it may keep it, with hashes in place of a nonce, and still runs", async ({ page }) => {
  // warm the app's own cache, then read what a cdn would keep
  await fetch(base + "/where-cached");
  const res = await fetch(base + "/where-cached");
  expect(res.headers.get("x-borgo-cache")).toBe("hit");
  expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=60, stale-while-revalidate=60");
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("'sha256-");
  expect(csp).not.toContain("'nonce-");

  // the browser runs it under that policy: the props script by its hash, the
  // entry from the asset origin, and a client navigation on from there
  const problems = watch(page);
  await page.goto(base + "/where-cached");
  await expect(page.getByTestId("cached-country")).toBeVisible();
  expect(await page.evaluate(() => typeof (window as any).__PROPS__)).toBe("object");
  await hydrated(page);
  await page.evaluate(() => ((window as any).__stayed = true));
  await page.click('nav a[href="/hydration"]');
  await expect(page).toHaveURL(base + "/hydration");
  expect(await page.evaluate(() => (window as any).__stayed)).toBe(true);
  expect(problems).toEqual([]);
});

test("what is somebody's, or chosen by the browser's language, is never for a cdn", async () => {
  for (const path of ["/", "/news", "/where-cached?__borgo=props", "/api/tasks", "/no-such-page"]) {
    const res = await fetch(base + path, { headers: { Accept: path.includes("props") ? "application/json" : "text/html" } });
    const cc = res.headers.get("cache-control") ?? "";
    expect.soft(cc, path).not.toContain("public");
    expect.soft(cc, path).not.toContain("s-maxage");
  }
});

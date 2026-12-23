import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// BORGO_NOINDEX=1 on a server of its own, the staging copy of the example:
// every answer of the public port says noindex, whoever wrote it, and
// /robots.txt turns crawlers away. The shared server, without it, says nothing

const port = process.env.BORGO_E2E_NOINDEX_PORT ?? "3430";
const apiPort = String(Number(port) + 501);
const base = `http://localhost:${port}`;
const appDir = join(process.cwd(), "examples", "tasks");
let server: ChildProcess | undefined;
let cacheDir = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  cacheDir = mkdtempSync(join(tmpdir(), "borgo-noindex-"));
  server = spawn("bun", ["run", "start"], {
    cwd: appDir,
    shell: process.platform === "win32",
    stdio: "ignore",
    env: {
      ...process.env,
      BORGO_HOST: "127.0.0.1",
      PORT: port,
      API_PORT: apiPort,
      DB_PATH: "e2e-noindex.db",
      BORGO_CACHE_DIR: cacheDir,
      BORGO_NOINDEX: "1",
    },
  });
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(base + "/healthz", { signal: AbortSignal.timeout(1_000) })).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error("the noindex server never became ready");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
    else server.kill("SIGINT");
  }
  rmSync(cacheDir, { recursive: true, force: true });
  rmSync(join(appDir, "e2e-noindex.db"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const answers = ["/", "/about", "/logo.svg", "/api/tasks", "/api/nothing-here", "/no-such-page", "/todo", "/healthz", "/contact", "/sitemap.xml", "/en/guide/feed.xml"];

test("every answer says noindex: pages, files, the api, a 404, a redirect", async () => {
  for (const path of answers) {
    const res = await fetch(base + path, { redirect: "manual" });
    expect.soft(res.headers.get("x-robots-tag"), `${path} (${res.status})`).toBe("noindex, nofollow");
  }
  const redirect = await fetch(base + "/todo", { redirect: "manual" });
  expect(redirect.status).toBe(308);
});

// the example has a robots.ts, and it does not get a word in
test("robots.txt turns every crawler away", async () => {
  const res = await fetch(base + "/robots.txt");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
});

test("a page the browser loads is told so too, and works as before", async ({ page }) => {
  const res = await page.goto(base + "/");
  expect(res?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.locator("h1")).toHaveText("Tasks");
});

test("without the setting nothing is said", async ({ request }) => {
  for (const path of answers) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect.soft(res.headers()["x-robots-tag"], path).toBeUndefined();
  }
});

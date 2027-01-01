import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/packages: an app that lists the example package of
// examples/analytics in packages.ts and mounts its Go half in main.go, built
// by borgo and served by the go front and the render service together.
// Copied into examples/tasks, where borgo-framework and react resolve and
// from where ../../analytics is the package; removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_PACKAGES_PORT ?? "3491";
const apiPort = process.env.BORGO_E2E_PACKAGES_API_PORT ?? "3992";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let built = "";
let server: ChildProcess | null = null;

const env = () => ({ ...process.env, BORGO_HOST: "127.0.0.1", PACKAGES_DB: join(dir, "packages.db") });
const run = (args: string[], cwd: string, ok = true) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: env(), timeout: 240_000 });
  if (ok && done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return { out: `${done.stdout}${done.stderr}`, code: done.status };
};

test.beforeAll(async () => {
  test.setTimeout(400_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-packages-"));
  cpSync(join(repo, "e2e", "fixtures", "packages"), dir, { recursive: true });
  // the fixture has a go.sum of its own: it needs a driver the root module does not
  run(["go", "mod", "tidy"], dir);
  built = run(["bun", cli, "build"], dir).out;
  const log = openSync(join(tmpdir(), "borgo-packages-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...env(), NODE_ENV: "production", PORT: port, API_PORT: apiPort, BORGO_METRICS: "1", SESSION_SECRET: "packages-e2e-secret-0123456789abcdef" },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the packages app never answered");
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

// the package's hosted script is of an origin that does not exist: no test
// leaves this machine for it
test.beforeEach(async ({ page }) => {
  await page.route("https://stats.example.com/**", (route) => route.fulfill({ status: 200, contentType: "text/javascript", body: "window.__stats = true;" }));
});

test("the build says what the package adds, by name", () => {
  expect(built).toContain("package analytics 0.1.0");
  expect(built).toMatch(/pages\s+\/analytics \(inside the app's layout\)/);
  expect(built).toMatch(/csp\s+\{ "connect-src": \["https:\/\/stats\.example\.com"\], "script-src": \["https:\/\/stats\.example\.com"\] \} \(added to the policy of every page\)/);
  // what the app accepted of it is the lock beside packages.ts, and the block says what that is worth
  expect(built).toContain("accepted in packages.lock.json");
  expect(built).toContain("advisory, not a sandbox");
  expect(built).toContain('<script src="https://stats.example.com/s.js" defer data-site="example" data-borgo-package="analytics"></script>');
  expect(built).toMatch(/settings\s+ANALYTICS_SITE, ANALYTICS_KEEP_DAYS/);
  // and what its Go half mounted, read from main.go
  expect(built).toMatch(/routes\s+.*POST \/api\/analytics\/collect/);
  expect(built).toContain("GET /api/analytics/stats");
});

test("every document carries the package's head tags, under a policy that has the accepted origins and nothing else new", async ({ page }) => {
  const answer = await page.goto(base + "/");
  const policy = answer!.headers()["content-security-policy"]!;
  expect(policy).toMatch(/script-src 'self' 'nonce-[0-9a-f]+' https:\/\/stats\.example\.com(;|$)/);
  expect(policy).toMatch(/connect-src 'self' https:\/\/stats\.example\.com(;|$)/);
  expect(policy).not.toContain("*");
  await expect(page.locator('meta[name="analytics:collect"][data-borgo-package="analytics"]')).toHaveAttribute("content", "/api/analytics/collect");
  // the script ran: the policy lets the origin through, and the tag carries the nonce
  await expect.poll(() => page.evaluate(() => (window as unknown as { __stats?: boolean }).__stats)).toBe(true);
  // the admin entries of .borgo/admin.gen.ts, which the app draws where it likes
  await expect(page.locator('#admin li[data-package="analytics"] a')).toHaveAttribute("href", "/analytics");
});

test("the package's page is behind the app's guard, inside the app's layout and its own", async ({ page, request }) => {
  const denied = await request.get(base + "/analytics?deny=1");
  expect(denied.status()).toBe(403);
  expect(await denied.text()).toBe("denied by the app's guard");

  expect((await request.post(base + "/api/analytics/collect", { data: { path: "/pricing" }, headers: { Origin: base } })).status()).toBe(204);
  expect((await request.post(base + "/api/analytics/collect", { data: { path: "no-slash" }, headers: { Origin: base } })).status()).toBe(422);

  await page.goto(base + "/analytics");
  await expect(page.locator("#app-frame #analytics-frame #analytics-title")).toHaveText("Page views of example");
  await expect(page.locator('tr[data-path="/pricing"] td').nth(1)).toHaveText("1");
  // the rule its style transform added to the app's stylesheet
  expect(await page.locator(".analytics-views td").first().evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("12px");
});

test("a link reaches the package's page without a document, and its loader never ships", async ({ page }) => {
  await page.goto(base + "/");
  await expect(page.locator("#home")).toBeVisible();
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { __same?: boolean }).__same = true));
  await page.click("#to-views");
  await expect(page.locator("#analytics-title")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
  // the denied address is denied on a client navigation too: the guard runs on the server
  const data = await page.request.get(base + "/analytics?deny=1", { headers: { Accept: "application/json" } });
  expect(data.status()).toBe(403);
  for (const file of new Set((await page.content()).match(/\/assets\/[\w.-]+\.js/g) ?? [])) {
    const js = await (await page.request.get(base + file)).text();
    expect(js).not.toContain("ANALYTICS_SITE");
  }
});

test("the middleware of the package stands in front of its own routes alone", async ({ request }) => {
  const own = await request.get(base + "/api/analytics/stats");
  expect(own.status()).toBe(200);
  expect(own.headers()["x-analytics"]).toBeTruthy();
  const apps = await request.get(base + "/api/hello");
  expect(await apps.json()).toEqual({ greeting: "hello" });
  expect(apps.headers()["x-analytics"]).toBeUndefined();
});

// the whole of a package's Go half, from its files to an answer: the app ran
// the package's migration with its own, under the package's name; the table
// it made holds what the package's route wrote; and the package's readiness
// check is the app's, by name, in /readyz and in /metrics
test("the package's migration ran under its name, its table answers, and its readiness is in /metrics", async ({ request }) => {
  const status = run([join(dir, "dist", process.platform === "win32" ? "api.exe" : "api"), "migrate", "status"], dir);
  expect(status.code).toBe(0);
  expect(status.out).toMatch(/applied\s+analytics\/0001_views\.sql/);
  expect(status.out).not.toContain("pending");

  const path = "/from-the-table";
  expect((await request.post(base + "/api/analytics/collect", { data: { path }, headers: { Origin: base } })).status()).toBe(204);
  const stats = (await (await request.get(base + "/api/analytics/stats")).json()) as { path: string; views: number }[];
  expect(stats.find((s) => s.path === path)?.views).toBe(1);

  const ready = await request.get(base + "/readyz");
  expect(ready.status()).toBe(200);
  const metrics = await (await request.get(base + "/metrics")).text();
  expect(metrics).toContain('borgo_package_ready{package="analytics",advisory="false"} 1');
});

test("llms.txt has the package's section after the app's", async ({ request }) => {
  const text = await (await request.get(base + "/llms.txt")).text();
  expect(text).toContain("## analytics");
  expect(text.indexOf("## Pages")).toBeLessThan(text.indexOf("## analytics"));
  expect(text).toContain("[Page views](https://packages.example.com/analytics)");
});

test("borgo routes names the package of a mounted page and of a mounted route", () => {
  const report = JSON.parse(run(["bun", cli, "routes", "--json"], dir).out) as {
    pages: Array<{ path: string; file: string; package?: string; guards: Array<{ file: string }> }>;
    api: Array<{ method: string; path: string; package?: string; owner?: string }>;
  };
  const views = report.pages.find((p) => p.path === "/analytics")!;
  expect(views).toMatchObject({ file: "index.tsx", package: "analytics" });
  expect(views.guards.map((g) => g.file)).toEqual(["pages/_layout.tsx"]);
  expect(report.pages.find((p) => p.path === "/")!.package).toBeUndefined();
  expect(report.api.find((r) => r.path === "/api/analytics/stats")).toMatchObject({ method: "GET", package: "analytics" });
  // and who registers each: the Go package of the mounted package, by its import path
  expect(report.api.find((r) => r.path === "/api/analytics/stats")!.owner).toMatch(/examples\/analytics$/);
  expect(report.api.find((r) => r.path === "/api/hello")!.package).toBeUndefined();
});

test("borgo <package> <command> runs a command of either half, and names the ones there are", () => {
  const where = run(["bun", cli, "analytics", "where"], dir);
  expect(where.out).toContain("the views are at /analytics");
  const prune = run(["bun", cli, "analytics", "prune"], dir);
  expect(prune.code).toBe(0);
  const none = run(["bun", cli, "analytics", "nope"], dir, false);
  expect(none.code).toBe(2);
  expect(none.out).toContain("BORGO_E9016");
  expect(none.out).toContain("borgo analytics where");
  expect(none.out).toContain("borgo analytics prune");
});

test("what the build wrote for the app: the types, the Go settings and the block of AGENTS.md", () => {
  expect(readFileSync(join(dir, ".borgo/packages/analytics/analytics.d.ts"), "utf8")).toContain('declare module "borgo-example-analytics/stat"');
  expect(readFileSync(join(dir, "env/env.gen.go"), "utf8")).toContain("ANALYTICS_KEEP_DAYS");
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  expect(agents).toContain("The notes of this app.");
  expect(agents).toContain("### analytics 0.1.0");
  expect(agents).toContain("`bunx borgo analytics prune`");
});

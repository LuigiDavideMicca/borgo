import { chromium, expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/theme: a theme.ts with a theme of its own, dark from 20 to 5,
// and two axes, built by borgo and served by the go front and the render
// service together. Copied into examples/tasks, where borgo-framework and
// react resolve; the directory is borgo-*, which the example's tsconfig and
// the typecheck gate leave out, and removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_THEME_PORT ?? "3495";
const apiPort = process.env.BORGO_E2E_THEME_API_PORT ?? "3996";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  // never a server this spec did not start: one already on the port is refused
  try {
    await fetch(base + "/", { signal: AbortSignal.timeout(1_000) });
    throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_THEME_PORT`);
  } catch (error) {
    if (String(error).includes("already answers")) throw error;
  }
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-theme-"));
  cpSync(join(repo, "e2e", "fixtures", "theme"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-theme-e2e.log"), "a");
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
      SESSION_SECRET: "theme-e2e-secret-0123456789abcdef",
      BORGO_CACHE_DIR: join(dir, ".borgo", "cache", "html"),
    },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the themed app never answered");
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

const DARK = "rgb(0, 0, 0)";
const LIGHT = "rgb(255, 255, 255)";
const night = new Date(2026, 0, 15, 23, 0);
const evening = new Date(2026, 0, 15, 19, 59, 40);

type Watched = Window & { __frames: string[]; __refused: string[] };
// the colour of the page at every frame from the first, and what the policy refused
const watch = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Watched;
    w.__frames = [];
    w.__refused = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__refused.push(`${e.violatedDirective} ${e.blockedURI}`));
    const look = () => {
      if (document.body) w.__frames.push(getComputedStyle(document.body).backgroundColor);
      if (w.__frames.length < 30) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
const frames = (page: Page) => page.evaluate(() => [...new Set((window as unknown as Watched).__frames)]);
const refused = (page: Page) => page.evaluate(() => (window as unknown as Watched).__refused);
const html = (page: Page) => page.locator("html");
const cookie = (name: string, value: string) => ({ name, value, url: base });

test("dark at night by the visitor's clock, from the first frame, on a page that hydrates, a cached one and one without javascript of its own", async ({ page }) => {
  await watch(page);
  // the clock alone: the frames are the browser's own
  await page.clock.setFixedTime(night);
  for (const path of ["/", "/still", "/still", "/quiet"]) {
    await page.goto(base + path);
    await expect(html(page)).toHaveAttribute("data-resolved", "dark");
    await page.waitForFunction(() => (window as unknown as Watched).__frames.length >= 10);
    expect(await frames(page), path).toEqual([DARK]);
    expect(await refused(page), path).toEqual([]);
    expect(await html(page).evaluate((el) => el.style.colorScheme)).toBe("dark");
  }
});

test("turns while the page is open, and useTheme hears it", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.clock.install({ time: evening });
  await page.goto(base + "/");
  await expect(page.locator("output")).toHaveText("hour light comfortable");
  await page.clock.fastForward(40_000);
  await expect(html(page)).toHaveAttribute("data-resolved", "dark");
  await expect(page.locator("output")).toHaveText("hour dark comfortable");
  expect(errors).toEqual([]);
});

test("a choice, an axis, and the way back to the default", async ({ page, context }) => {
  await page.clock.setFixedTime(night);
  await page.goto(base + "/");
  await hydrated(page);
  await page.locator('button[value="light"]').click();
  await expect(page.locator("output")).toHaveText("light light comfortable");
  await page.locator("#compact").click();
  await expect(page.locator("output")).toHaveText("light light compact");
  await page.reload();
  await expect(html(page)).toHaveAttribute("data-density", "compact");
  await expect(page.locator("output")).toHaveText("light light compact");
  await page.locator("#default").click();
  await expect(page.locator("output")).toHaveText("hour dark compact");
  expect((await context.cookies()).map((c) => c.name)).toEqual(["borgo_theme_density"]);
});

test("SetTheme paints the account's theme from the first byte, and the browser keeps it", async ({ page, context }) => {
  await context.addCookies([cookie("account", "dark"), cookie("borgo_theme", "light")]);
  for (const path of ["/", "/still", "/still"]) {
    const answer = await page.goto(base + path);
    expect(await answer!.text()).toMatch(/<html[^>]* data-theme="dark" data-resolved="dark" data-density="compact"/);
  }
  expect(Object.fromEntries((await context.cookies()).map((c) => [c.name, c.value]))).toEqual({ account: "dark", borgo_theme: "dark", borgo_theme_density: "compact" });
  // and the next visitor of the cached page is told nothing of it
  const stranger = await fetch(base + "/still");
  expect(await stranger.text()).toContain('data-theme="hour"');
  expect(stranger.headers.getSetCookie()).toEqual([]);
});

test("a cookie changed under the page repaints it at the next navigation, as its loader reads it", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date(2026, 0, 15, 12, 0));
  await page.goto(base + "/");
  await expect(page.locator("output")).toHaveText("hour light comfortable");
  // signed in meanwhile: the account says dark
  await context.addCookies([cookie("account", "dark")]);
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
  await page.getByRole("link", { name: "Other" }).click();
  await expect(page.locator("h1")).toHaveText("Other");
  await expect(page.locator("#loader")).toHaveText("dark");
  expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBe(1);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(html(page)).toHaveAttribute("data-density", "compact");
});

// Chromium keeps no page that says no-store, as every page of the front does;
// Safari does, and any browser keeps an exported one. The header is taken off
// on the way, so that this browser keeps the page as those do - the whole
// chromium, with the cache playwright turns off: its headless shell has none
test("a page taken back from the back-forward cache is in the theme chosen since", async () => {
  const browser = await chromium.launch({ channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  const context = await browser.newContext();
  const plain = createServer(async (req, res) => {
    const answer = await fetch(base + req.url, { headers: { cookie: req.headers.cookie ?? "" } });
    const headers = Object.fromEntries([...answer.headers].filter(([name]) => !/^(cache-control|content-encoding|content-length|transfer-encoding|connection|keep-alive)$/.test(name)));
    res.writeHead(answer.status, headers).end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(plain.address() as { port: number }).port}`;
  try {
    for (const from of ["/", "/quiet"]) {
      const page = await context.newPage();
      await page.goto(origin + from);
      await expect(page.locator("output")).toContainText("hour");
      await page.evaluate(() => addEventListener("pageshow", (e: PageTransitionEvent) => ((window as unknown as { restored: boolean }).restored = e.persisted)));
      await page.goto(origin + "/still");
      // chosen in another tab
      const other = await context.newPage();
      await other.goto(origin + "/");
      await hydrated(other);
      await other.locator('button[value="dark"]').click();
      await expect(html(other)).toHaveAttribute("data-resolved", "dark");
      await other.close();
      // a restored page fires no load, which goBack() waits for
      await page.evaluate(() => history.back());
      await page.waitForURL(origin + from, { waitUntil: "commit" });
      await expect.poll(() => page.evaluate(() => (window as unknown as { restored?: boolean }).restored)).toBe(true);
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
      await expect(page.locator("output")).toHaveText("dark dark comfortable");
      await page.close();
      await context.clearCookies();
    }
  } finally {
    await browser.close();
    plain.closeAllConnections();
    plain.close();
  }
});

test("a link to /api is followed once, by the browser, and not when it is pointed at", async ({ page }) => {
  const asked = async () => ((await (await fetch(base + "/api/asked")).json()) as { asked: number }).asked;
  const before = await asked();
  await page.goto(base + "/");
  await page.locator("#sign").hover();
  await page.waitForTimeout(300);
  expect(await asked()).toBe(before);
  await page.locator("#sign").click();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  expect(await asked()).toBe(before + 1);
});

test.describe("without javascript", () => {
  test.use({ javaScriptEnabled: false, colorScheme: "dark" });

  test("the hour is the system's word, and the toggle still chooses", async ({ page }) => {
    await page.goto(base + "/still");
    await expect(html(page)).toHaveAttribute("data-theme", "hour");
    await expect(page.locator("body")).toHaveCSS("background-color", DARK);
    await page.locator('button[value="light"]').click();
    await expect(page).toHaveURL(base + "/still");
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    await expect(page.locator("body")).toHaveCSS("background-color", LIGHT);
    await page.locator('button[value="hour"]').click();
    await expect(html(page)).toHaveAttribute("data-theme", "hour");
  });
});

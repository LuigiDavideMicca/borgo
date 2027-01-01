import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/pwa, an app with a pwa.ts, built and served on ports of its
// own: the manifest as chromium reads it, the tags and the head script under
// the Content-Security-Policy, a launch into the open window, the browser's
// offer to install, the room of the title bar and of a phone's edges, and the
// worker's stamp across two builds. Copied into examples/tasks, where
// borgo-framework, react and sharp resolve, and removed afterwards.
//
// What no test browser has is played here: the launchQueue (an installed
// window's) and the env() of a title bar. docs/pwa.md has the list to go
// through by hand in a real one
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_PWA_PORT ?? "3485";
const apiPort = process.env.BORGO_E2E_PWA_API_PORT ?? "3986";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

const answers = async () => {
  try {
    return (await fetch(base + "/", { signal: AbortSignal.timeout(1_000) })).ok;
  } catch {
    return false;
  }
};

const start = async () => {
  const log = openSync(join(tmpdir(), "borgo-pwa-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "pwa-e2e-secret-0123456789abcdef012345" },
  });
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
};

const stop = async () => {
  if (!server?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
  else server.kill("SIGINT");
  server = null;
  await expect.poll(answers, { timeout: 15_000 }).toBe(false);
};

// a script the policy refused, an error thrown, a mismatch at hydration
const watch = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" || /Content.Security.Policy|manifest/i.test(m.text())) errors.push(m.text());
  });
  return errors;
};

// an installed window's queue: what it is given before the page listens waits,
// as the browser's does
const withLaunchQueue = (page: Page) =>
  page.addInitScript(() => {
    let consumer: ((params: { targetURL: string }) => void) | null = null;
    Object.defineProperty(window, "launchQueue", { value: { setConsumer: (f: typeof consumer) => (consumer = f) } });
    Object.assign(window, { launchAt: (path: string) => consumer!({ targetURL: new URL(path, location.origin).href }) });
  });
const launch = (page: Page, path: string) => page.evaluate((to) => (window as unknown as { launchAt: (p: string) => void }).launchAt(to), path);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  if (await answers()) throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_PWA_PORT`);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-pwa-"));
  cpSync(join(repo, "e2e", "fixtures", "pwa"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  await start();
});

test.afterAll(async () => {
  await stop();
  await remove(dir);
});

test("chromium reads the manifest without a word, and offers to install the app", async () => {
  // a profile of its own: a private window, which is what a test's page is, installs nothing
  const profile = mkdtempSync(join(tmpdir(), "borgo-pwa-profile-"));
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(profile, { ...test.info().project.use.launchOptions, channel: "chromium" });
    const page = await context.newPage();
    const errors = watch(page);
    await page.goto(base);
    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send("Page.getAppManifest");
    expect(manifest.url).toBe(`${base}/manifest.webmanifest`);
    expect(manifest.errors).toEqual([]);
    // (the browser may still be fetching the icons)
    await expect.poll(async () => (await cdp.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
    // the real event, kept by the head script and told to useInstall
    await expect(page.locator("#way")).toHaveText("prompt");
    await expect(page.locator("#install")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await remove(profile);
  }
});

test("a launch comes into the open window, and what the page holds stays", async ({ page }) => {
  const errors = watch(page);
  await withLaunchQueue(page);
  await page.goto(base);
  await hydrated(page);
  await page.locator("#keep").click();
  await launch(page, "/notes/new");
  await expect(page.locator("h1")).toHaveText("Note new");
  await expect(page).toHaveURL(`${base}/notes/new`);
  await launch(page, "/share?text=hello");
  await expect(page.locator("h1")).toHaveText("Shared: hello");
  // a link of the app's own, through the page that opens it; one that is not goes home
  await launch(page, `/open?link=${encodeURIComponent("web+notes:/notes/12")}`);
  await expect(page.locator("h1")).toHaveText("Note 12");
  await launch(page, `/open?link=${encodeURIComponent("web+notes://evil.example/notes/12")}`);
  await expect(page.locator("h1")).toHaveText("Notes");
  await launch(page, "/notes/3?go=stay");
  await expect(page).toHaveURL(`${base}/`);
  await expect(page.locator("#keep")).toHaveText("1");
  expect(errors).toEqual([]);
});

test("a page with no javascript of its own follows a launch too", async ({ page }) => {
  await withLaunchQueue(page);
  await page.goto(`${base}/still`);
  await page.waitForLoadState("load");
  await launch(page, "/notes/7");
  await expect(page.locator("h1")).toHaveText("Note 7");
});

test("the title bar's room is 0 in a tab and the browser's in a window without one", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  const room = () =>
    page.evaluate(() => {
      const bar = document.querySelector(".titlebar")!.getBoundingClientRect();
      return { left: bar.left, width: bar.width, height: bar.height, header: getComputedStyle(document.querySelector("header")!).paddingTop };
    });
  await page.goto(base);
  await expect.poll(room).toEqual({ left: 0, width: 1100, height: 0, header: "0px" });
  // the overlay of a mac: the buttons on the left, 33 px high. Neither the mode
  // nor its env() can be set from outside, so borgo's own rule is given both
  await page.route(base + "/", async (route) => {
    const response = await route.fetch();
    const html = (await response.text())
      .replace("@media (display-mode:window-controls-overlay)", "@media all")
      .replace("env(titlebar-area-height,0px)", "33px")
      .replace("env(titlebar-area-x,0px)", "80px")
      .replace("env(titlebar-area-width,100%)", "1020px");
    await route.fulfill({ response, body: html });
  });
  await page.goto(base);
  await expect.poll(room).toEqual({ left: 80, width: 1020, height: 33, header: "33px" });
});

test("a phone: its edges, its icon, its first screen and its colours", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: "dark" });
  const page = await context.newPage();
  const errors = watch(page);
  await page.goto(base);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34 } });
  await expect(page.locator("header")).toHaveCSS("padding-top", "59px");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(393);
  // exactly one picture is this screen's, and it is that to the pixel
  const shown = await page.evaluate(async () => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-startup-image"]')].filter((l) => matchMedia(l.media).matches);
    const size = async (href: string) => {
      const image = new Image();
      image.src = href;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    };
    return [await Promise.all(links.map((l) => size(l.href))), await size(document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!.href)];
  });
  expect(shown).toEqual([[[1179, 2556]], [180, 180]]);
  // the colour is the system's until the visitor chooses
  const colors = () => page.evaluate(() => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].filter((m) => matchMedia(m.media).matches).map((m) => m.content));
  expect(await colors()).toEqual(["#0f1430"]);
  await page.emulateMedia({ colorScheme: "light" });
  expect(await colors()).toEqual(["#7fb9d6"]);
  await hydrated(page);
  await page.locator("#dark").click();
  await expect.poll(colors).toEqual(["#0f1430"]);
  expect(errors).toEqual([]);
  await context.close();
});

test("the worker is stamped in the build's own copy, and a deploy changes its bytes", async () => {
  test.setTimeout(300_000);
  const written = readFileSync(join(dir, "public", "sw.js"), "utf8");
  const served = async () => (await fetch(`${base}/sw.js`)).text();
  const first = await served();
  expect(first).toContain("// edited by hand");
  expect(first).not.toBe(written);
  await stop();
  const page = join(dir, "pages", "still.tsx");
  writeFileSync(page, readFileSync(page, "utf8").replace("<h1>Still</h1>", "<h1>Still here</h1>"));
  const shared = join(dir, "pages", "share.tsx");
  writeFileSync(shared, readFileSync(shared, "utf8").replace("Shared: ", "From elsewhere: "));
  run(["bun", cli, "build"], dir);
  await start();
  const second = await served();
  expect(second).toContain("// edited by hand");
  expect(second).not.toBe(first);
  expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toBe(written);
});

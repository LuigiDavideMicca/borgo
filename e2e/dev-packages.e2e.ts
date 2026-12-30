import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openRoots } from "./dev-session";

// e2e/fixtures/packages-extra: an app with a package of its own folder, in a
// browser. Built and started - the package's pages in a layout of its own
// behind the app's guard, one of them kept by the page cache, the file its
// bundler plugin compiles for the browser - then exported, then under
// `borgo dev`: the package's panel as a tab of the dev tools' bar, served to
// the developer alone, and an edit of a package's page applied in place.

const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");

test.beforeEach(({ page }) => openRoots(page));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

let dir = "";
let built = "";
let base = "";
let server: ChildProcess | null = null;

const run = (args: string[], ok = true) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" }, timeout: 300_000 });
  if (ok && done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return `${done.stdout}${done.stderr}`;
};

async function serve(command: "start" | "dev", env: Record<string, string> = {}) {
  const [port, apiPort, renderPort] = [await freePort(), await freePort(), await freePort()];
  base = `http://127.0.0.1:${port}`;
  server = spawn("bun", [cli, command], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: "ignore",
    env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), ...env },
  });
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      if ((await fetch(base + "/", { signal: AbortSignal.timeout(2_000) })).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`borgo ${command} never answered on the packages-extra fixture`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function halt() {
  const running = server;
  server = null;
  if (!running?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(running.pid), "/T", "/F"]);
  else running.kill("SIGINT");
  if (running.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), running.once("exit", () => resolve())));
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(600_000);
  // under examples/tasks, as the other fixtures are run: its node_modules is the nearest
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-pkgx-"));
  cpSync(join(repo, "e2e", "fixtures", "packages-extra"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"]);
  // what the app accepts of its packages is written down before a build, where borgo has the command
  if (existsSync(join(repo, "packages", "borgo", "src", "packages-lock.ts"))) run(["bun", cli, "packages", "accept"]);
  built = run(["bun", cli, "build"]);
});

test.afterAll(async () => {
  await halt();
  // the process first, its files after: a watcher still alive would rebuild what is being removed
  for (let attempt = 0; dir && attempt < 10; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);
    }
  }
});

test.describe("built and started", () => {
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    await serve("start", { NODE_ENV: "production", SESSION_SECRET: "packages-extra-secret-0123456789abcdef" });
  });
  test.afterAll(halt);

  test("the build says the pages are in a layout of the package's own, and that its plugin is the browser's alone", () => {
    expect(built).toContain("package notes 0.1.0");
    expect(built).toMatch(/pages\s+\/team\/notes \(its own layout\)/);
    expect(built).toMatch(/pages\s+\/kept\/about, \/kept \(inside the app's layout\)/);
    expect(built).toMatch(/bundler\s+notes-motto \(\.motto\) \(client modules only\)/);
  });

  test("a page in a layout of the package's own: the app's guard runs, the app's frames are not drawn", async ({ page, request }) => {
    await page.goto(base + "/team/notes");
    await expect(page.locator("#notes-frame #notes")).toHaveText("Notes");
    await expect(page.locator("#app-frame, #team-frame")).toHaveCount(0);
    // the app's own page beside it keeps both frames
    await page.goto(base + "/team");
    await expect(page.locator("#app-frame #team-frame #team")).toHaveText("Team");
    // and the guard of the app's layout stands in front of the package's page
    const denied = await request.get(base + "/team/notes?deny=1");
    expect(denied.status()).toBe(403);
    expect(await denied.text()).toBe("denied by the app's guard");
    // on the door a client navigation asks, too
    await page.goto(base + "/team");
    expect((await request.get(base + "/team?deny=1")).status()).toBe(403);
  });

  test("what the package's plugin compiled is in the browser's bundle, and not in what the server rendered", async ({ page, request }) => {
    const html = await (await request.get(base + "/team/notes")).text();
    expect(html).not.toContain("compiled by notes");
    await page.goto(base + "/team/notes");
    await expect(page.locator("#motto")).toHaveText("compiled by notes: short notes");
  });

  test("a package's page that says revalidate is kept by the page cache, inside the app's layout", async ({ page, request }) => {
    const first = await request.get(base + "/kept");
    const again = await request.get(base + "/kept");
    expect(again.headers()["x-borgo-cache"]).toBe("hit");
    const at = (html: string) => /id="rendered-at">([^<]+)</.exec(html)?.[1];
    expect(at(await first.text())).toBeTruthy();
    expect(at(await again.text())).toBe(at(await first.text()));
    await page.goto(base + "/kept");
    await expect(page.locator("#app-frame #kept")).toHaveText("Kept");
  });
});

test("borgo export writes a package's page beside the app's, and skips the ones a static host could not serve as the app does", async () => {
  test.setTimeout(300_000);
  const out = run(["bun", cli, "export"]);
  expect(out).toMatch(/\/kept\/about\s+\S+ dist\/site\/kept\/about/);
  const page = readFileSync(join(dir, "dist", "site", "kept", "about", "index.html"), "utf8");
  expect(page).toMatch(/id="app-frame">.*id="kept-about"/s);
  expect(readFileSync(join(dir, "dist", "site", "index.html"), "utf8")).toContain('id="app-frame"');
  // a package's page behind the app's guard is no file: a static host would serve it without running the guard
  expect(out).toMatch(/\/team\/notes\s+skipped [-·] has a `guard` export, its own or a layout's above it/);
  expect(existsSync(join(dir, "dist", "site", "team", "notes", "index.html"))).toBe(false);
  expect(out).toMatch(/\/kept\s+skipped [-·] exports `revalidate`/);
});

test.describe("under borgo dev", () => {
  test.beforeAll(async () => {
    test.setTimeout(300_000);
    await serve("dev");
  });
  test.afterAll(halt);

  test("the package's panel is a tab of the dev tools' bar: closed until asked for, drawn in a root of its own", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (req) => void (req.url().includes("/__borgo/dev/panels") && asked.push(new URL(req.url()).pathname)));
    await page.goto(base + "/");
    const bar = page.locator("borgo-dev-tools");
    const toggle = bar.getByRole("button", { name: "borgo" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(bar.getByRole("tab")).toHaveCount(0);
    await toggle.click();
    const tab = bar.getByRole("tab", { name: "Notes" });
    await expect(tab).toHaveAttribute("data-package", "notes");
    // the module is not asked for until its tab is
    expect(asked.filter((path) => path.startsWith("/__borgo/dev/panels/"))).toEqual([]);
    await tab.click();
    await expect(bar.locator("#notes-panel")).toHaveText("the panel notes (Notes) of package notes");
    expect(asked.filter((path) => path.startsWith("/__borgo/dev/panels/"))).toEqual(["/__borgo/dev/panels/notes.js"]);
    // in a shadow root inside the bar's own: the panel's rule paints the panel, not the page
    expect(await page.evaluate(() => document.querySelector("borgo-dev-tools")!.shadowRoot!.querySelector('[role="tabpanel"][data-panel="notes"]')!.shadowRoot !== null)).toBe(true);
    await expect(bar.locator("#notes-panel")).toHaveCSS("color", "rgb(1, 2, 3)");
    await expect(page.locator("#home")).not.toHaveCSS("color", "rgb(1, 2, 3)");
    // pressed again, the tab closes its panel; the bar closes its tabs
    await tab.click();
    await expect(bar.locator("#notes-panel")).toBeHidden();
    await toggle.click();
    await expect(bar.getByRole("tab")).toHaveCount(0);
  });

  test("the panels are the developer's alone: not among the assets, not for a caller behind a proxy, not without the page's token", async ({ page }) => {
    await page.goto(base + "/");
    await expect(page.locator("borgo-dev-tools")).toHaveCount(1);
    expect(readdirSync(join(dir, "public", "assets")).filter((name) => /panel/.test(name))).toEqual([]);
    expect((await fetch(base + "/assets/borgo-panels.js")).status).toBe(404);
    const token = await page.evaluate(() => String((window as unknown as { __BORGO_DEV__: unknown }).__BORGO_DEV__));
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const list = await fetch(base + "/__borgo/dev/panels.json", { headers: { "X-Borgo-Dev": token } });
    expect(list.status).toBe(200);
    const { panels } = (await list.json()) as { panels: Array<{ id: string; src: string }> };
    expect(panels.map((panel) => panel.id)).toEqual(["notes"]);
    expect((await fetch(base + panels[0]!.src)).status).toBe(200);
    // no token, a wrong key, and whoever a proxy on this machine lets in
    expect((await fetch(base + "/__borgo/dev/panels.json")).status).toBe(403);
    expect((await fetch(base + "/__borgo/dev/panels/notes.js")).status).toBe(403);
    expect((await fetch(base + "/__borgo/dev/panels/notes.js?k=" + "0".repeat(32))).status).toBe(403);
    for (const path of ["/__borgo/dev/panels.js", "/__borgo/dev/panels.json", panels[0]!.src]) {
      expect((await fetch(base + path, { headers: { "X-Borgo-Dev": token, "X-Forwarded-For": "203.0.113.9" } })).status).toBe(403);
      expect((await fetch(base + path, { headers: { "X-Borgo-Dev": token, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    }
  });

  test("an edit of a package's page is applied in place", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(base + "/team/notes");
    await expect(page.locator("#motto")).toHaveText("compiled by notes: short notes");
    await page.waitForFunction(() => (window as unknown as { __borgoDevConnected?: boolean }).__borgoDevConnected, undefined, { timeout: 30_000 });
    await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
    const file = join(dir, "notes", "pages", "index.tsx");
    writeFileSync(file, readFileSync(file, "utf8").replace('<h1 id="notes">Notes</h1>', '<h1 id="notes">Notes, edited</h1>'));
    await expect(page.locator("#notes")).toHaveText("Notes, edited", { timeout: 60_000 });
    // the document was not loaded again
    expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
    await expect(page.locator("#notes-frame")).toHaveCount(1);
  });
});

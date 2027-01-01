import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, quiet } from "./page";

// What the entry of a hydrated page registers, the entry of a server page's "use client" boundaries registers too:
// e2e/fixtures/boundaries-registry draws one client component that reads all of it - the pictures of other sites and
// those named at run time, the theme, the messages, the site, the form token, a shared socket - as a server page and as a
// page that hydrates whole, and the two are the same before and after a click, which draws it in the browser alone.
// The build's files come from another origin (BORGO_ASSET_ORIGIN: the same server, under its other name)
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = Number(process.env.BORGO_E2E_BOUNDARIES_REGISTRY_PORT ?? "3525");
const base = `http://localhost:${port}`;
const assets = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | undefined;

const run = (args: string[]) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 200_000, env: { ...process.env, BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(420_000);
  if (await fetch(assets, { signal: AbortSignal.timeout(1_000) }).then(() => true, () => false)) throw new Error(`something already answers ${assets}: stop it, or set BORGO_E2E_BOUNDARIES_REGISTRY_PORT`);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-boundaries-registry-"));
  cpSync(join(repo, "e2e", "fixtures", "boundaries-registry"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  mkdirSync(join(dir, "images"));
  copyFileSync(join(repo, "examples", "tasks", "images", "harbour.jpg"), join(dir, "images", "harbour.jpg"));
  run(["go", "mod", "tidy"]);
  run(["bun", cli, "build"]);
  const log = openSync(join(tmpdir(), "borgo-boundaries-registry-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", log, log],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      API_PORT: String(port + 1),
      BORGO_RENDER_PORT: String(port + 500),
      SESSION_SECRET: "boundaries-registry-e2e-secret-0123456789",
      BORGO_CACHE_DIR: join(dir, ".borgo", "cache", "html"),
      BORGO_ASSET_ORIGIN: assets,
      BORGO_ENGINE: "2",
    },
  });
  for (const deadline = Date.now() + 150_000; ; await new Promise((r) => setTimeout(r, 300))) {
    const html = await fetch(`${assets}/server`, { signal: AbortSignal.timeout(5_000) }).then((r) => r.text(), () => "");
    if (/<!--~b\d+\./.test(html)) break;
    if (Date.now() > deadline) throw new Error(`the server never served a page of the renderer's: ${html.slice(0, 500)}`);
  }
});

test.afterAll(() => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGKILL");
  }
  for (let i = 0; dir && i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
});

test.use({ locale: "it-IT" });

// the page as a visitor has it, its token aside
const shown = (page: Page) => page.locator("main").evaluate((main) => main.innerHTML.replace(/<!--.*?-->/g, "").replace(/value="[A-Za-z0-9_.-]{32,}"/g, 'value="TOKEN"').replace(/ data-b[a-z]*="[^"]*"/g, ""));

async function visit(page: Page, path: string) {
  const errors: string[] = [];
  const sockets: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|WebSocket/.test(m.text()) && errors.push(m.text()));
  page.on("websocket", (ws) => sockets.push(new URL(ws.url()).search));
  await page.goto(base + path, { waitUntil: "load" });
  await expect.poll(() => sockets.length + errors.length).toBeGreaterThan(0);
  // (a page that failed has no button: what it said is compared all the same)
  const press = async (what: string) => {
    if (!(await page.locator(what).count())) return;
    await hydrated(page.locator(what));
    await page.locator(what).click();
    await page.waitForTimeout(200);
    await quiet(page);
  };
  if (await page.locator(".press").count()) await hydrated(page.locator(".press"));
  await quiet(page);
  const before = await shown(page);
  await press(".press");
  const after = await shown(page);
  await press('button[value="dark"]');
  return { before, after, dark: await shown(page), errors, sockets };
}

test("a client component of a server page has what the same one has on a page that hydrates", async ({ page, context }) => {
  const hydrated = await visit(page, "/hydrated");
  await context.clearCookies();
  const other = await context.newPage();
  const boundary = await visit(other, "/server");
  // the page it is held to is the one meant
  expect(hydrated.errors).toEqual([]);
  expect(hydrated.after).toContain("Premuto una volta");
  expect(hydrated.after).toContain(encodeURIComponent("https://media.test/uploads/1.jpg"));
  expect(hydrated.after).toContain(encodeURIComponent("/photos/1.jpg"));
  expect(hydrated.after).toContain(`src="${assets}/assets/harbour-`);
  expect(hydrated.after).toContain("it light Main");
  expect(hydrated.dark).toContain("it dark Main");
  expect(hydrated.after).toContain('value="hour"');

  // one socket for the two topics
  expect(hydrated.sockets).toHaveLength(1);

  expect(boundary.errors).toEqual([]);
  expect(boundary).toEqual(hydrated);
});

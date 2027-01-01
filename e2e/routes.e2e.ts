import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// e2e/fixtures/routes: 2.0's routing, built by borgo and served by the go
// front and the render service together, in a browser. Copied into
// examples/tasks, where borgo-framework and react resolve; the directory is
// borgo-*, which the example's tsconfig and the typecheck gate leave out, and
// removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_ROUTES_PORT ?? "3487";
const apiPort = process.env.BORGO_E2E_ROUTES_API_PORT ?? "3988";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-routes-"));
  cpSync(join(repo, "e2e", "fixtures", "routes"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-routes-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "routes-e2e-secret-0123456789abcdef" },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the routes app never answered");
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

// a page the runtime has taken over: a click after this is a client navigation
const open = async (page: Page, path: string) => {
  await page.goto(base + path);
  await page.waitForLoadState("networkidle");
  await page.locator("#root-note").fill("kept");
};
// the document was not loaded again: what was typed in the root layout is still there
const sameDocument = (page: Page) => expect(page.locator("#root-note")).toHaveValue("kept");
const counts = async () => /"loads":(\d+),"actions":(\d+)/.exec(await (await fetch(base + "/probe?__borgo=props")).text())!.slice(1).map(Number);

test.describe("route groups", () => {
  test("a group is no part of the address, and its layout frames its pages", async () => {
    const cart = await fetch(base + "/cart");
    expect(cart.status).toBe(200);
    expect(await cart.text()).toContain('data-frame="shop"');
    expect((await fetch(base + "/(shop)/cart")).status).toBe(404);
    expect((await fetch(base + "/%28shop%29/cart")).status).toBe(404);
  });

  test("a client navigation between two groups swaps their layouts and keeps the root's", async ({ page }) => {
    await open(page, "/cart");
    await expect(page.locator('[data-frame="shop"] h1')).toHaveText("Cart");
    await page.click("#to-posts");
    await expect(page.locator('[data-frame="blog"] h1')).toHaveText("Posts");
    await expect(page.locator('[data-frame="shop"]')).toHaveCount(0);
    await expect(page).toHaveURL(base + "/posts");
    await sameDocument(page);
    await page.goBack();
    await expect(page.locator('[data-frame="shop"] h1')).toHaveText("Cart");
    await sameDocument(page);
  });
});

test.describe("guards", () => {
  test("the document, the props of a navigation and of a prefetch: no loader runs before the guard has passed", async ({ page }) => {
    const [loads] = await counts();
    const document = await fetch(base + "/account", { redirect: "manual" });
    expect(document.status).toBeGreaterThanOrEqual(300);
    expect(document.status).toBeLessThan(400);
    expect(document.headers.get("location")).toBe("/login?next=%2Faccount");
    const props = await fetch(base + "/account?__borgo=props", { redirect: "manual" });
    expect(await props.text()).not.toContain("Account of");
    const prefetch = await fetch(base + "/account?__borgo=props", { redirect: "manual", headers: { Purpose: "prefetch", "Sec-Purpose": "prefetch" } });
    expect(await prefetch.text()).not.toContain('"name"');
    expect((await counts())[0]).toBe(loads);
    // in the browser: the link is hovered, then clicked, and the visitor is at /login
    await open(page, "/");
    await page.hover("#to-account");
    await page.waitForTimeout(300);
    await page.click("#to-account");
    await expect(page.locator("h1")).toHaveText("Login");
    await expect(page).toHaveURL(base + "/login?next=%2Faccount");
    expect((await counts())[0]).toBe(loads);
  });

  test("what the guard hands down reaches the loader and the action; an action without its guard does not run", async ({ page, context }) => {
    await context.addCookies([{ name: "user", value: "ada", url: base }]);
    const [loads, actions] = await counts();
    await open(page, "/");
    await page.click("#to-account");
    await expect(page.locator("h1")).toHaveText("Account of ada");
    await sameDocument(page);
    expect((await counts())[0]).toBeGreaterThan(loads);
    await page.click("#save");
    await expect(page.locator("#saved")).toHaveText("saved by ada");
    expect((await counts())[1]).toBe(actions + 1);
    // the cookie is gone, the form is still on the screen: the post is answered by the guard
    await context.clearCookies({ name: "user" });
    await page.click("#save");
    await expect(page.locator("h1")).toHaveText("Login");
    expect((await counts())[1]).toBe(actions + 1);
  });
});

test.describe("slots", () => {
  test("the document has the page and each slot's page, with its data", async () => {
    const html = await (await fetch(base + "/dashboard")).text();
    expect(html).toContain("<h1>Dashboard</h1>");
    expect(html).toMatch(/activity: (<!-- -->)?deploy, signup/);
    expect(html).toMatch(/team: (<!-- -->)?3(<!-- -->)? online/);
    expect((await fetch(base + "/dashboard/(@activity)")).status).toBe(404);
    expect((await fetch(base + "/dashboard/default")).status).toBe(404);
  });

  test("it hydrates, and a navigation under the layout swaps the slot's page and keeps the layout", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    page.on("pageerror", (error) => errors.push(String(error)));
    await open(page, "/dashboard");
    await page.locator("#frame-note").fill("frame kept");
    await expect(page.locator("#activity-text")).toHaveText("activity: deploy, signup");
    await page.click("#to-reports");
    await expect(page.locator("h1")).toHaveText("Reports");
    await expect(page.locator("#activity-text")).toHaveText("activity: default");
    await expect(page.locator("#team-text")).toHaveText("team: 3 online");
    await expect(page.locator("#frame-note")).toHaveValue("frame kept");
    // two routes that show the same slot page keep it mounted: what was typed in it stays
    await page.locator("#activity-note").fill("slot kept");
    await page.click("#to-settings");
    await expect(page.locator("h1")).toHaveText("Settings");
    await expect(page.locator("#activity-note")).toHaveValue("slot kept");
    // the layout under it has a slot of its own
    await expect(page.locator("#settings-frame #help-text")).toHaveText("help: settings");
    // back and forward
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Reports");
    await expect(page.locator("#help-text")).toHaveCount(0);
    await page.goBack();
    await expect(page.locator("#activity-text")).toHaveText("activity: deploy, signup");
    await page.goForward();
    await expect(page.locator("#activity-text")).toHaveText("activity: default");
    await expect(page.locator("#frame-note")).toHaveValue("frame kept");
    await sameDocument(page);
    expect(errors).toEqual([]);
  });

  test("a slot whose loader fails shows its ErrorBoundary; the page and the other slot stand", async ({ page }) => {
    const answer = await fetch(base + "/dashboard/reports?teamdown=1");
    expect(answer.status).toBe(200);
    const html = await answer.text();
    expect(html).toContain("team: resting");
    expect(html).toContain("<h1>Reports</h1>");
    expect(html).toContain("activity: default");
    expect(html).not.toContain("the team service is down");
    // and on a navigation
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await open(page, "/dashboard/reports");
    await expect(page.locator("#team-text")).toHaveText("team: 3 online");
    await page.click("#to-teamdown");
    await expect(page.locator("#team-text")).toHaveText("team: resting");
    await expect(page.locator("h1")).toHaveText("Reports");
    await sameDocument(page);
    expect(errors).toEqual([]);
  });

  test("a slot that suspends streams in behind its Loading; the page and the other slots are in the shell", async () => {
    // the document in the order it was sent: the shell, with the slot's
    // Loading where the slot is, then what the slot became
    const html = await (await fetch(base + "/dashboard/settings")).text();
    const streamed = html.indexOf("help: settings");
    expect(streamed).toBeGreaterThan(-1);
    for (const shell of ["<h1>Settings</h1>", "help: loading", "activity: default", "online"]) {
      expect(html.indexOf(shell)).toBeGreaterThan(-1);
      expect(html.indexOf(shell)).toBeLessThan(streamed);
    }
  });

  test("a page that ships no JavaScript has its slots in the document", async () => {
    const html = await (await fetch(base + "/dashboard/plain")).text();
    expect(html).toContain("<h1>Plain</h1>");
    expect(html).toContain("activity: default");
    expect(html).toMatch(/team: (<!-- -->)?3/);
  });

  test("a slot's loader is not in the browser's bundle; borgo routes names the slots", async () => {
    const assets = join(dir, "public", "assets");
    const bundles = readdirSync(assets, { recursive: true }).map(String).filter((name) => name.endsWith(".js"));
    expect(bundles.length).toBeGreaterThan(0);
    for (const name of bundles) expect(readFileSync(join(assets, name), "utf8")).not.toContain("ACTIVITY_LOADER_ONLY_e2e");
    const table = run(["bun", cli, "routes"], dir);
    expect(table).toMatch(/\/dashboard\s+pages\/dashboard\/index\.tsx.*pages\/dashboard\/_layout\.tsx \[\(@activity\)\/index\.tsx, \(@team\)\/default\.tsx\]/);
    expect(table).toMatch(/\/cart\s+pages\/\(shop\)\/cart\.tsx/);
    expect(table).toMatch(/\/account\s.*pages\/account\/_layout\.tsx guard/);
    expect(table).not.toContain("/dashboard/(@");
    expect(table).not.toContain("/dashboard/@");
  });
});

test.describe("a page shown over the page one came from", () => {
  const overGrid = async (page: Page) => {
    await open(page, "/photos");
    await page.locator("#grid-note").fill("grid kept");
  };
  // the grid is still the page on screen, as it was
  const gridUnder = async (page: Page) => {
    await expect(page.locator("h1")).toHaveText("Photos");
    await expect(page.locator("#grid-note")).toHaveValue("grid kept");
    await sameDocument(page);
  };

  test("a click under the layout opens it in the slot, at its own address; back closes it, forward opens it again", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await overGrid(page);
    await expect(page.locator("#modal")).toHaveCount(0);
    await page.click("#photo-1");
    await expect(page.locator("#modal h2")).toHaveText("Photo 1 in a modal");
    await expect(page).toHaveURL(base + "/photos/1");
    await expect(page.locator("#full-page")).toHaveCount(0);
    await gridUnder(page);
    await page.goBack();
    await expect(page.locator("#modal")).toHaveCount(0);
    await expect(page).toHaveURL(base + "/photos");
    await gridUnder(page);
    await page.goForward();
    await expect(page.locator("#modal h2")).toHaveText("Photo 1 in a modal");
    await expect(page).toHaveURL(base + "/photos/1");
    await gridUnder(page);
    expect(errors).toEqual([]);
  });

  test("a full load of that address is the page: a reload, a link opened elsewhere, the document", async ({ page, context }) => {
    await overGrid(page);
    await page.click("#photo-2");
    await expect(page.locator("#modal h2")).toHaveText("Photo 2 in a modal");
    await page.reload();
    await expect(page.locator("h1")).toHaveText("Photo 2");
    await expect(page.locator("#full-page")).toBeVisible();
    await expect(page.locator("#modal")).toHaveCount(0);
    const other = await context.newPage();
    await other.goto(base + "/photos/2");
    await expect(other.locator("h1")).toHaveText("Photo 2");
    await expect(other.locator("#modal")).toHaveCount(0);
    await other.close();
    const html = await (await fetch(base + "/photos/2")).text();
    expect(html).toContain("the whole page");
    expect(html).not.toContain("in a modal");
    // from the reloaded page, back is the grid and forward is the photo over it again
    await page.waitForLoadState("networkidle");
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Photos");
    await expect(page.locator("#modal")).toHaveCount(0);
    await page.goForward();
    await expect(page.locator("#modal h2")).toHaveText("Photo 2 in a modal");
    await expect(page.locator("h1")).toHaveText("Photos");
  });

  test("a link in it to another such page replaces it; a link elsewhere is a navigation", async ({ page }) => {
    await overGrid(page);
    await page.click("#photo-1");
    await expect(page.locator("#modal h2")).toHaveText("Photo 1 in a modal");
    await page.click("#next");
    await expect(page.locator("#modal h2")).toHaveText("Photo 2 in a modal");
    await expect(page).toHaveURL(base + "/photos/2");
    await gridUnder(page);
    await page.goBack();
    await expect(page.locator("#modal h2")).toHaveText("Photo 1 in a modal");
    await gridUnder(page);
    await page.click("#modal-home");
    await expect(page.locator("h1")).toHaveText("Home");
    await expect(page.locator("#modal")).toHaveCount(0);
    await sameDocument(page);
    // back to that address from a page it was not opened over: the photo's own page
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Photo 1");
    await expect(page.locator("#full-page")).toBeVisible();
    await expect(page.locator("#modal")).toHaveCount(0);
    await sameDocument(page);
  });

  test("a form in it posts to the page's action, and the answer is shown in it", async ({ page }) => {
    await overGrid(page);
    await page.click("#photo-1");
    await expect(page.locator("#modal h2")).toHaveText("Photo 1 in a modal");
    await page.click("#modal #like");
    await expect(page.locator("#modal #liked")).toHaveText("liked 1");
    await expect(page).toHaveURL(base + "/photos/1");
    await gridUnder(page);
  });

  test("the hover fetches what the click shows, once", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/photos/2" && url.searchParams.get("__borgo") === "props") asked.push(`${url.searchParams.get("__borgo_from")} ${request.headers()["x-borgo-prefetch"] ?? "-"}`);
    });
    await overGrid(page);
    await page.hover("#photo-2");
    await expect.poll(() => asked).toEqual(["/photos 1"]);
    await page.click("#photo-2");
    await expect(page.locator("#modal h2")).toHaveText("Photo 2 in a modal");
    expect(asked).toEqual(["/photos 1"]);
  });

  test("the target's guards answer the intercepted request too", async ({ page, context }) => {
    const [loads] = await counts();
    await overGrid(page);
    await page.click("#grid-account");
    await expect(page.locator("h1")).toHaveText("Login");
    await expect(page.locator("#modal")).toHaveCount(0);
    expect((await counts())[0]).toBe(loads);
    await context.addCookies([{ name: "user", value: "ada", url: base }]);
    await overGrid(page);
    await page.click("#grid-account");
    await expect(page.locator("#modal h2")).toHaveText("Account of ada in a modal");
    await expect(page).toHaveURL(base + "/account");
    await gridUnder(page);
    // the interceptor's own loader gave the props, and the page's ran before
    // it as a gate: a page's loader may answer in the page's place
    expect((await counts())[0]).toBeGreaterThan(loads);
  });

  test("the render service decides from its own table, and the front keeps no intercepted answer", async () => {
    const props = async (path: string) => (await fetch(base + path)).json() as Promise<{ props?: Record<string, unknown>; intercept?: unknown }>;
    expect(await props("/photos/1?__borgo=props&__borgo_from=%2Fphotos")).toMatchObject({ props: { id: 1 }, intercept: { layout: 1, slot: "modal" } });
    expect((await props("/photos/1?__borgo=props")).intercept).toBeUndefined();
    // a page that has no such interceptor above it, and an address that is no page of the app
    expect((await props("/photos/1?__borgo=props&__borgo_from=%2Fcart")).intercept).toBeUndefined();
    expect((await props("/photos/1?__borgo=props&__borgo_from=%2F%2Fevil.example%2Fphotos")).intercept).toBeUndefined();
    expect((await props("/photos/1?__borgo=props&__borgo_from=nowhere")).intercept).toBeUndefined();
    // a kept page: its props are kept, and neither served to nor replaced by an intercepted request
    expect(await props("/photos/about?__borgo=props")).toMatchObject({ props: { text: "about the photos" } });
    expect(await props("/photos/about?__borgo=props")).toMatchObject({ props: { text: "about the photos" } });
    expect(await props("/photos/about?__borgo=props&__borgo_from=%2Fphotos")).toMatchObject({ props: { text: "about, in short" }, intercept: { layout: 1, slot: "modal" } });
    const after = await props("/photos/about?__borgo=props");
    expect(after.props).toEqual({ text: "about the photos" });
    expect(after.intercept).toBeUndefined();
  });

  test("borgo routes and the bundle: no address of its own", async () => {
    expect((await fetch(base + "/photos/(@modal)/default")).status).toBe(404);
    const table = run(["bun", cli, "routes"], dir);
    expect(table).not.toContain("(.)");
    expect(table).toMatch(/\/photos\/:id\s+pages\/photos\/\[id\]\.tsx/);
  });
});

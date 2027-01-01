import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// e2e/fixtures/i18n-as-needed: an app whose i18n.ts has localePrefix
// "as-needed", built by borgo and served by the go front and the render
// service together. Copied into examples/tasks, where borgo-framework and
// react resolve; the directory is borgo-*, which the example's tsconfig and
// the typecheck gate leave out, and removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_AS_NEEDED_PORT ?? "3489";
const apiPort = process.env.BORGO_E2E_AS_NEEDED_API_PORT ?? "3990";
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
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-i18n-as-needed-"));
  cpSync(join(repo, "e2e", "fixtures", "i18n-as-needed"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-i18n-as-needed-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "i18n-as-needed-e2e-secret-0123456789" },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the i18n-as-needed app never answered");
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

const page$ = async (path: string) => {
  const answer = await fetch(base + path, { redirect: "manual" });
  const html = await answer.text();
  return {
    status: answer.status,
    location: answer.headers.get("location"),
    title: /<h1>([^<]*)<\/h1>/.exec(html)?.[1],
    lang: /<p id="lang">([^<]*)<\/p>/.exec(html)?.[1],
    param: /<p id="param">([^<]*)<\/p>/.exec(html)?.[1],
    htmlLang: /<html lang="([^"]*)"/.exec(html)?.[1],
    stamp: /<p id="stamp">([^<]*)<\/p>/.exec(html)?.[1],
    html,
  };
};

test("the default language has no prefix, the others have theirs", async () => {
  expect(await page$("/")).toMatchObject({ status: 200, title: "Home", lang: "en", param: "en", htmlLang: "en" });
  expect(await page$("/it")).toMatchObject({ status: 200, title: "Inizio", lang: "it", param: "it", htmlLang: "it" });
  expect(await page$("/about")).toMatchObject({ status: 200, title: "About us", htmlLang: "en" });
  expect(await page$("/it/chi-siamo")).toMatchObject({ status: 200, title: "Chi siamo", htmlLang: "it" });
});

test("the default language's prefixed address is moved to the one without, by the front, for good", async () => {
  expect(await page$("/en")).toMatchObject({ status: 308, location: "/" });
  expect(await page$("/en/about")).toMatchObject({ status: 308, location: "/about" });
  expect(await page$("/en/about?x=1")).toMatchObject({ status: 308, location: "/about?x=1" });
  // an address of the wrong language is no page, as with a prefix on every address
  expect((await page$("/chi-siamo")).status).toBe(404);
  expect((await page$("/it/about")).status).toBe(404);
  expect((await page$("/de")).status).toBe(404);
});

test("the alternates and the sitemap are written with the addresses as they are", async () => {
  const { html } = await page$("/about");
  expect(html).toContain('hreflang="en" href="https://needed.test/about"');
  expect(html).toContain('hreflang="it" href="https://needed.test/it/chi-siamo"');
  expect(html).toContain('hreflang="x-default" href="https://needed.test/about"');
  expect(html).not.toContain("needed.test/en");
  const sitemap = await (await fetch(base + "/sitemap.xml")).text();
  if (sitemap.includes("<urlset")) {
    expect(sitemap).toContain("<loc>https://needed.test/about</loc>");
    expect(sitemap).toContain("<loc>https://needed.test/it/chi-siamo</loc>");
    expect(sitemap).not.toContain("needed.test/en");
  }
  const routes = readFileSync(join(dir, ".borgo", "page-routes.d.ts"), "utf8");
  expect(routes).toContain('"/about"');
  expect(routes).toContain('"/it/chi-siamo"');
  expect(routes).not.toContain('"/en');
});

test("a kept page is one copy per language", async () => {
  const en = (await page$("/about")).stamp;
  const it = (await page$("/it/chi-siamo")).stamp;
  expect(en).toBeTruthy();
  expect(it).toBeTruthy();
  expect(it).not.toBe(en);
  expect((await page$("/about")).stamp).toBe(en);
  expect((await page$("/it/chi-siamo")).stamp).toBe(it);
  expect(await page$("/it/chi-siamo")).toMatchObject({ title: "Chi siamo" });
});

test("a client navigation between the two languages, and back", async ({ page }) => {
  await page.goto(base + "/");
  await page.waitForLoadState("networkidle");
  await page.locator("#note").fill("kept");
  await page.click("#it-home");
  await expect(page.locator("h1")).toHaveText("Inizio");
  await expect(page).toHaveURL(base + "/it");
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await page.click("#en-home");
  await expect(page.locator("h1")).toHaveText("Home");
  await expect(page).toHaveURL(base + "/");
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Inizio");
});

test("a page opened over another is in the language of the page under it, and only in that one", async ({ page }) => {
  await page.goto(base + "/");
  await page.waitForLoadState("networkidle");
  await page.locator("#note").fill("kept");
  await page.click("#en-about");
  await expect(page.locator("#modal")).toHaveText("About, in short");
  await expect(page.locator("#modal")).toHaveAttribute("data-lang", "en");
  await expect(page).toHaveURL(base + "/about");
  await expect(page.locator("h1")).toHaveText("Home");
  await expect(page.locator("#note")).toHaveValue("kept");
  await page.goBack();
  await expect(page.locator("#modal")).toHaveCount(0);
  // the other language's page is not this layout's to show over: a navigation
  await page.click("#it-about");
  await expect(page.locator("h1")).toHaveText("Chi siamo");
  await expect(page.locator("#modal")).toHaveCount(0);
  await expect(page).toHaveURL(base + "/it/chi-siamo");
  // and from an italian page, the italian one is opened over it
  await page.click("#it-home");
  await expect(page.locator("h1")).toHaveText("Inizio");
  await page.click("#it-about");
  await expect(page.locator("#modal")).toHaveText("Chi siamo, in breve");
  await expect(page.locator("#modal")).toHaveAttribute("data-lang", "it");
  await expect(page.locator("h1")).toHaveText("Inizio");
});

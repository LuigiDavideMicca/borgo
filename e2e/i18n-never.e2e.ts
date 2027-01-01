import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// e2e/fixtures/i18n-never: an app whose i18n.ts has localePrefix "never",
// built by borgo and served by the go front and the render service together.
// Copied into examples/tasks, where borgo-framework and react resolve; the
// directory is borgo-*, which the example's tsconfig and the typecheck gate
// leave out, and removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const base = "http://127.0.0.1:3460";
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-i18n-never-"));
  cpSync(join(repo, "e2e", "fixtures", "i18n-never"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-i18n-never-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
    cwd: dir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: "3460",
      API_PORT: "3961",
      SESSION_SECRET: "i18n-never-e2e-secret-0123456789abcdef",
    },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/inbox")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the i18n-never app never answered");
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

const inbox = async (headers: Record<string, string>) => {
  const html = await (await fetch(base + "/inbox", { headers })).text();
  return {
    title: /<h1>([^<]*)<\/h1>/.exec(html)?.[1],
    lang: /<p id="lang">([^<]*)<\/p>/.exec(html)?.[1],
    api: /<p id="api">([^<]*)<\/p>/.exec(html)?.[1],
    htmlLang: /<html lang="([^"]*)"/.exec(html)?.[1],
    alternates: /hreflang=/.test(html),
  };
};

test("the language is the app's word, then the cookie, then Accept-Language, then the default", async () => {
  expect(await inbox({})).toEqual({ title: "Inbox", lang: "en", api: "en", htmlLang: "en", alternates: false });
  expect(await inbox({ "Accept-Language": "it-IT,it;q=0.9" })).toMatchObject({ title: "Posta", lang: "it", api: "it", htmlLang: "it" });
  expect(await inbox({ "Accept-Language": "it", Cookie: "borgo_lang=en" })).toMatchObject({ title: "Inbox", lang: "en", api: "en" });
  // borgo.SetLanguage in api/middleware.go comes before the cookie
  expect(await inbox({ Cookie: "borgo_lang=en", "X-Test-Setting": "it" })).toMatchObject({ title: "Posta", lang: "it", api: "it" });
});

test("a client stating the front's header is not believed", async () => {
  expect(await inbox({ "X-Borgo-Language": "it" })).toMatchObject({ title: "Inbox", lang: "en", api: "en" });
  expect(await inbox({ "X-Borgo-Language": "it", "Accept-Language": "en" })).toMatchObject({ lang: "en" });
});

test("a cached page keeps one copy per language, chosen by the cookie too, and says what it varies on", async () => {
  const get = (headers: Record<string, string>) => fetch(base + "/news", { headers });
  const it1 = await get({ "Accept-Language": "en", Cookie: "borgo_lang=it" });
  expect(await it1.text()).toContain("<h1>Notizie</h1>");
  expect(it1.headers.get("content-language")).toBe("it");
  expect(it1.headers.get("vary") ?? "").toContain("Accept-Language");
  expect(it1.headers.get("vary") ?? "").toContain("Cookie");
  // an Italian browser with no cookie is served the same copy
  const it2 = await get({ "Accept-Language": "it" });
  expect(await it2.text()).toContain("<h1>Notizie</h1>");
  expect(it2.headers.get("x-borgo-cache")).toBe("hit");
  // the English copy is its own
  const en = await get({ "Accept-Language": "it", Cookie: "borgo_lang=en" });
  expect(await en.text()).toContain("<h1>News</h1>");
  expect(en.headers.get("content-language")).toBe("en");
  // and a client's own header picks no copy
  const forged = await get({ "X-Borgo-Language": "it", "Accept-Language": "en" });
  expect(await forged.text()).toContain("<h1>News</h1>");
});

test("switching the cookie in the browser switches the language of the next page", async ({ page }) => {
  await page.goto(base + "/inbox");
  await expect(page.locator("h1")).toHaveText("Inbox");
  await page.context().addCookies([{ name: "borgo_lang", value: "it", url: base }]);
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Posta");
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
});

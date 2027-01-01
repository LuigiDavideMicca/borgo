import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aheadOn, hydrated } from "./page";

// Pages by data (BORGO_NAVIGATION) and `borgo reload`: a tab that was open goes on by data where the new build has the same
// templates and components, and is a document, once, where it has not; and so it is from a build that answers navigations to
// one that does not, and back
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_RELOAD_NAV_PORT ?? "3518";
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: String(Number(port) + 500), SESSION_SECRET: "reload-secret-0123456789abcdef0123", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_RENDER_PROCESSES: "2" };
let dir = "";
let server: ChildProcess | null = null;

// the variables are the builds' alone: the server follows the build it serves, through each reload
const run = (args: string[], more = {}) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 200_000, env: { ...env, ...more } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};
const write = (name: string, text: string) => {
  mkdirSync(join(dir, name, ".."), { recursive: true });
  writeFileSync(join(dir, name), text);
};
// `word`: a value the server puts in a page. `text`: words of the page itself, which are its template
const app = (word: string, text: string) => {
  write("lib/word.ts", `export const WORD = "${word}";\n`);
  write("components/Counter.tsx", `"use client";\nimport { useState } from "react";\nexport function Counter({ name }: { name: string }) {\n  const [n, set] = useState(0);\n  return <button data-counter={name} onClick={() => set(n + 1)}>{name} {n} ${text}</button>;\n}\n`);
  write("pages/_layout.tsx", 'export default ({ children }: any) => <><nav><a href="/">home</a> <a href="/two">two</a> <a href="/three">three</a></nav><input id="typed" />{children}</>;\n');
  write("components/Third.tsx", `"use client";\nexport { Counter } from "./Counter";\n`);
  for (const [file, name] of [["index", "home"], ["two", "two"], ["three", "three"]])
    write(`pages/${file}.tsx`, `import { WORD } from "../lib/word";\nimport { Counter } from "../components/${name === "three" ? "Third" : "Counter"}";\nexport const hydrate = false;\nexport const scripts = ["stay"];\nexport default () => <main><h1>${name} ${text} {WORD}</h1><Counter name="${name}" /></main>;\n`);
  write("client/stay.ts", `import "./stay.css";\nexport const onPage = ({ url }: { url: URL }) => void ((self as any).told ??= []).push("${text} " + url.pathname);\n`);
  write("client/stay.css", `h1 { letter-spacing: ${text.length}px; }\n`);
};
const reload = (more = {}) => {
  run(["bun", cli, "build"], more);
  expect(run(["bun", cli, "reload"])).toContain("serving build");
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-reload-nav-"));
  cpSync(join(repo, "e2e", "fixtures", "two-builds"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  rmSync(join(dir, "pages"), { recursive: true, force: true });
  app("alpha", "first");
  run(["go", "mod", "tidy"]);
  run(["bun", cli, "build"]);
  const out = openSync(join(tmpdir(), `borgo-reload-nav-${process.pid}.log`), "a");
  server = spawn("bun", [cli, "start"], { cwd: dir, windowsHide: true, stdio: ["ignore", out, out], env: { ...env, BORGO_ENGINE: undefined, BORGO_NAVIGATION: undefined } });
  await expect.poll(async () => existsSync(join(dir, ".borgo", "control")) && (await fetch(base + "/readyz").then((r) => r.status, () => 0)), { timeout: 60_000 }).toBe(200);
});

test.afterAll(async () => {
  if (server?.pid) {
    const gone = new Promise((resolve) => server!.once("exit", resolve));
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    await gone;
  }
  await expect.poll(() => { try { return rmSync(dir, { recursive: true, force: true }), true; } catch { return false; } }, { timeout: 20_000 }).toBe(true);
});

test("a tab open over a reload goes on by data, or by one document, and never by a page of two builds", async ({ page, context }) => {
  test.setTimeout(240_000);
  const wrong: string[] = [];
  const watch = (page: Page, into: string[], why: string[]) => {
    page.on("pageerror", (error) => wrong.push(String(error)));
    page.on("console", (one) => one.type() === "error" && wrong.push(one.text()));
    page.on("response", (res) => res.status() >= 400 && !res.url().endsWith("favicon.ico") && wrong.push(`${res.status()} ${res.url()}`));
    page.on("request", (one) => {
      if (one.resourceType() === "document") into.push(new URL(one.url()).pathname);
      const said = one.headers()["x-borgo-nav"];
      if (said && said !== "1") why.push(said);
    });
  };
  const documents: string[] = [], why: string[] = [];
  watch(page, documents, why);
  const slow = await context.newPage();
  const ahead = aheadOn(page), slowAhead = aheadOn(slow);
  const open = async (page: Page, path: string) => {
    await page.goto(base + path);
    await page.waitForFunction(() => (self as any).__bt?.on);
  };
  // come to, and clicked: by data where there is data to be had
  const goes = async (page: Page, to: string, heading: string) => {
    const link = page.locator(`nav a[href="${to}"]`);
    // (a document of the build without navigation by data asks for nothing ahead)
    const byData = await page.evaluate(() => !!(self as any).__BORGO_NAV__) && (await page.waitForFunction(() => (self as any).__bt?.on, undefined, { timeout: 10_000 }).then(() => true, () => false));
    // (nor does a page for itself)
    if (byData && new URL(page.url()).pathname !== to) await (page === slow ? slowAhead : ahead)(link);
    await link.click();
    await expect(page.locator("h1")).toHaveText(heading);
    const name = heading.split(" ")[0]!;
    await hydrated(page.locator(`[data-counter=${name}]`));
    await page.click(`[data-counter=${name}]`);
    await expect(page.locator(`[data-counter=${name}]`)).toHaveText(`${name} 1 ${heading.split(" ")[1]}`);
  };
  const typed = (page: Page) => page.locator("#typed").inputValue();
  await open(page, "/");
  await goes(page, "/two", "two first alpha");
  // (from the first page drawn by data on, the layout is the same one)
  await page.fill("#typed", "mine");
  await goes(page, "/", "home first alpha");
  expect([documents.splice(0), await typed(page)]).toEqual([["/"], "mine"]);

  // another tab, that has not asked for what goes to pages by data yet
  const late: string[] = [], lateWhy: string[] = [];
  watch(slow, late, lateWhy);
  let give = () => {};
  const given = new Promise<void>((done) => (give = done));
  await slow.route(/\/assets\/nav-/, async (route) => (await given, route.continue()));
  await slow.goto(base + "/");

  // the same templates and components, and another value in them: the tab goes on
  app("bravo", "first");
  reload();
  await goes(page, "/two", "two first bravo");
  expect([documents.splice(0), await typed(page), why.splice(0)]).toEqual([[], "mine", []]);

  // another page: a document, and by data from there on
  app("charlie", "second");
  run(["bun", cli, "build"]);
  // (built, and not served: a page nobody has asked for yet is of the build that is served, templates, components and all)
  await goes(page, "/three", "three first bravo");
  expect([documents.splice(0), await typed(page), why.splice(0)]).toEqual([[], "mine", []]);
  expect(run(["bun", cli, "reload"])).toContain("serving build");
  await goes(page, "/", "home second charlie");
  expect([documents.splice(0), why.splice(0)]).toEqual([["/"], ["build"]]);
  await goes(page, "/two", "two second charlie");
  await page.fill("#typed", "again");
  await goes(page, "/", "home second charlie");
  expect([documents.splice(0), await typed(page)]).toEqual([[], "again"]);
  await expect.poll(() => page.evaluate(() => (self as any).told)).toEqual(["second /", "second /two", "second /"]);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector("h1")!).letterSpacing)).toBe("6px");

  // the files of the build before are there for whoever asks for them now
  give();
  await slow.waitForFunction(() => (self as any).__bt?.on, undefined, { timeout: 30_000 });
  await goes(slow, "/two", "two second charlie");
  expect(late.splice(0)).toEqual(["/", "/two"]);
  await goes(slow, "/", "home second charlie");
  expect(late).toEqual([]);

  // to a build that answers no navigation, and back to one that does
  app("delta", "second");
  reload({ BORGO_NAVIGATION: "" });
  await goes(page, "/", "home second delta");
  expect(documents.splice(0)).toEqual(["/"]);
  await goes(page, "/two", "two second delta");
  expect(documents.splice(0)).toEqual(["/two"]);
  expect(await fetch(`${base}/two?__borgo=nav`).then(async (res) => [res.status, res.headers.get("x-borgo-who"), (await res.text()).startsWith("<!DOCTYPE")])).toEqual([200, null, true]);
  app("echo", "third");
  reload();
  expect(await fetch(`${base}/two?__borgo=nav`).then((res) => res.status)).toBe(400);
  await goes(page, "/", "home third echo");
  expect(documents.splice(0)).toEqual(["/"]);
  await page.waitForFunction(() => (self as any).__bt?.on);
  await goes(page, "/two", "two third echo");
  expect(documents).toEqual([]);
  expect(wrong).toEqual([]);
});

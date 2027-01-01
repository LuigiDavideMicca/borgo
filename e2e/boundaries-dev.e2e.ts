import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hydrated, quiet } from "./page";

// The pages of e2e/fixtures/boundaries-pages under `borgo dev` with BORGO_SSR=react: the document of a server page
// is react-dom/server's, with the same records and markers (boundaries-react.ts), and the bundles are React's
// development build. What the client components say they were handed is compared with the same tree as a page
// that hydrates whole, as boundaries-app.e2e.ts does for the production build; and an error no error boundary
// catches is looked at as a developer meets it.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = Number(process.env.BORGO_E2E_BOUNDARIES_DEV_PORT ?? "3515");
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | undefined;

test.beforeAll(async () => {
  test.setTimeout(420_000);
  try {
    await fetch(base + "/", { signal: AbortSignal.timeout(1_000) });
    throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_BOUNDARIES_DEV_PORT`);
  } catch (error) {
    if (String(error).includes("already answers")) throw error;
  }
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-boundaries-dev-"));
  cpSync(join(repo, "e2e", "fixtures", "boundaries-pages"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  const tidy = spawnSync("go", ["mod", "tidy"], { windowsHide: true, cwd: dir, encoding: "utf8" });
  if (tidy.status !== 0) throw new Error("go mod tidy failed:\n" + tidy.stderr);
  server = spawn("bun", [cli, "dev"], {
    windowsHide: true,
    cwd: dir,
    shell: process.platform === "win32",
    stdio: "ignore",
    env: { ...process.env, NODE_ENV: "development", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(port + 1), BORGO_RENDER_PORT: String(port + 500), BORGO_ENGINE: "2", BORGO_SSR: "react" },
  });
  const deadline = Date.now() + 240_000;
  for (;;) {
    try {
      if ((await fetch(base + "/s-count", { signal: AbortSignal.timeout(5_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("borgo dev never answered on the boundaries fixture");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(() => {
  // the process first, its files after: a watcher still alive would rebuild what is being removed
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
  }
  if (dir) {
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"], { windowsHide: true });
      }
    }
  }
});

type Seen = { log: string[]; page: string; errors: string[]; console: string[] };
async function visit(page: Page, path: string, clicks: string[]): Promise<Seen> {
  const errors: string[] = [];
  const said: string[] = [];
  const heard = (e: Error) => void errors.push(e.message);
  const told = (m: { type(): string; text(): string }) => void (m.type() === "error" && said.push(m.text().slice(0, 200)));
  page.on("pageerror", heard);
  page.on("console", told);
  await page.goto(base + path, { waitUntil: "load" });
  await page.waitForFunction(() => (window as unknown as { __LOG?: string[] }).__LOG !== undefined || document.querySelector("button") !== null, null, { timeout: 30_000 });
  for (const selector of new Set(clicks)) await hydrated(page.locator(selector));
  for (const selector of clicks) {
    await page.locator(selector).first().click({ timeout: 5_000 });
    await quiet(page);
  }
  await page.waitForTimeout(300);
  await quiet(page);
  const seen = await page.evaluate(() => {
    const write = (node: Node): string => {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      const el = node as Element;
      if (el.tagName === "TEMPLATE" || el.tagName === "SCRIPT") return "";
      const attrs = [...el.attributes].filter((a) => a.name !== "id").map((a) => ` ${a.name}="${a.value}"`).sort().join("");
      return `<${el.tagName.toLowerCase()}${attrs}>${[...el.childNodes].map(write).join("")}</${el.tagName.toLowerCase()}>`;
    };
    const main = document.querySelector("main");
    return { log: (window as unknown as { __LOG?: string[] }).__LOG || [], page: main ? write(main) : "(no main: " + (document.getElementById("root")?.childNodes.length ?? "no root") + " nodes in #root)" };
  });
  page.off("pageerror", heard);
  page.off("console", told);
  return { ...seen, errors, console: said };
}

const PAGES: [name: string, clicks: string[]][] = [
  ["count", [".counter.A", ".counter.A"]],
  ["clone", [".item0", ".item0", ".item2"]],
  ["twice", [".first .counter.T", ".second .counter.T", ".second .counter.T"]],
  ["values", []],
  ["deep", []],
];

for (const [name, clicks] of PAGES) {
  test(`${name}, borgo dev with BORGO_SSR=react: the server page is what the same tree is as one React tree`, async ({ page }) => {
    test.setTimeout(120_000);
    const html = await (await fetch(`${base}/s-${name}`)).text();
    // the document is react-dom/server's (c), and its records say where each client component stands in React's
    // tree: the browser hydrates it
    expect(html).toMatch(/<!--~c\d+\.[0-9a-z]+-->/);
    expect(html).toContain("self.__b=");
    expect(html).toMatch(/"\d+(\.\d+)+"\]/);
    // ...which is seen: no element the server sent leaves the document while the page loads
    await page.addInitScript(() => {
      const gone: Element[] = ((window as unknown as { __GONE: Element[] }).__GONE = []);
      new MutationObserver((list) => {
        for (const m of list) for (const n of m.removedNodes) if (n.nodeType === 1) gone.push(n as Element);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${base}/s-${name}`, { waitUntil: "load" });
    await page.waitForTimeout(1_500);
    const left = await page.evaluate(() => (window as unknown as { __GONE: Element[] }).__GONE.filter((n) => !n.isConnected && !/^(SCRIPT|TEMPLATE|STYLE|LINK)$/.test(n.nodeName)).map((n) => n.outerHTML.slice(0, 80)));
    expect(left, "elements of the server's that were taken out of the document").toEqual([]);
    const react = await visit(page, `/r-${name}`, clicks);
    const borgo = await visit(page, `/s-${name}`, clicks);
    expect(react.log.length + react.page.length).toBeGreaterThan(20);
    expect(borgo.log, "what the components said they were handed").toEqual(react.log);
    expect(borgo.page, "the page after the clicks").toBe(react.page);
    expect(borgo.errors, "the errors the page heard").toEqual(react.errors);
    expect(borgo.console, "what React's development build said in the console").toEqual(react.console);
  });
}

test("an error no error boundary of the app catches, in borgo dev: the page shows the notice a hydrated page shows, the overlay shows the error over it - its message, the component, the line of the app's own source - and the console has it once", async ({ page }, info) => {
  test.setTimeout(120_000);
  const hydrated = await visit(page, "/r-error", [".arm"]);
  const seen = await visit(page, "/s-error", [".arm"]);
  // the notice, as on the page that hydrates whole
  expect(seen.page).toContain("This page stopped working");
  expect(seen.page).not.toContain("boom");
  expect(seen.page).toBe(hydrated.page);
  // said once in the console, by React, as there
  expect(seen.console.filter((line) => line.includes("boom in render")).length).toBe(1);
  expect(seen.console.filter((line) => line.includes("boom in render")).length).toBe(hydrated.console.filter((line) => line.includes("boom in render")).length);
  // the overlay of borgo dev, with borgo dev's answer in it: the frame in the app's own file
  await page.waitForFunction(() => /kit\.tsx/.test(document.getElementById("borgo-overlay")?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => {});
  await page.screenshot({ path: info.outputPath("uncaught-in-dev.png"), fullPage: true });
  const overlay = await page.evaluate(() => {
    const panel = document.getElementById("borgo-overlay");
    return { panels: document.querySelectorAll("#borgo-overlay").length, text: (panel?.textContent ?? "").replace(/\s+/g, " ").slice(0, 6000) };
  });
  console.log("UNCAUGHT-IN-DEV " + JSON.stringify({ overlay: { ...overlay, text: overlay.text.slice(0, 900) }, console: seen.console, errors: seen.errors, shot: info.outputPath("uncaught-in-dev.png") }));
  expect(overlay.panels).toBe(1);
  expect(overlay.text).toContain("boom in render");
  // the place in the source, through the dev source map: the file the component is written in, and its name
  expect(overlay.text).toMatch(/components\/kit\.tsx/);
  expect(overlay.text).toContain("Bomb");
});

// MARKUP A PARSER MOVES, IN borgo dev: both things borgo says of it are in the overlay, not only in a console.
// (a) while the page is written, the server names the pair HTML does not allow, in React's words, and where it
// stands; (b) in the browser, the client component whose nodes were moved is named, and what happens to it. One
// report holds them all: the overlay shows one error
test("markup a parser moves, in borgo dev: the overlay shows the pair HTML does not allow - a <div> in a <p> among server children - and the client component the browser moved nodes of, for raw HTML with end tags too many", async ({ page }, info) => {
  const said: string[] = [];
  page.on("console", (m) => void (m.type() === "error" && said.push(m.text().slice(0, 300))));
  await page.goto(`${base}/s-nested`, { waitUntil: "load" });
  await page.waitForFunction(() => /the browser moved nodes/.test(document.getElementById("borgo-overlay")?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => {});
  await page.screenshot({ path: info.outputPath("moved-in-dev.png"), fullPage: true });
  const overlay = await page.evaluate(() => ({ panels: document.querySelectorAll("#borgo-overlay").length, text: (document.getElementById("borgo-overlay")?.textContent ?? "").replace(/\s+/g, " ").slice(0, 9000) }));
  console.log("MOVED-IN-DEV " + JSON.stringify({ overlay, console: said }));
  expect(overlay.panels).toBe(1);
  // (a)
  expect(overlay.text).toContain("In HTML, <div> cannot be a descendant of <p>.");
  expect(overlay.text).toContain("A browser moves it when it reads the page: a client component around it may be left without its code.");
  expect(overlay.text).toMatch(/pages\/s-nested\.tsx/);
  // (b)
  expect(overlay.text).toContain("the browser moved nodes in or around <Wrap>");
  expect(overlay.text).toContain("<Wrap> is left without its code");
});

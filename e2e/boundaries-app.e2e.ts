import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Server children as a client component reads them, in a real build: e2e/fixtures/boundaries-pages is built with
// `borgo build` and served by `borgo start` (BORGO_ENGINE=2), and each tree of its lib/trees.tsx is opened twice
// in Chromium - as a server page (/s-<name>: the client components are boundaries, hydrated by the entry the
// build wrote) and as a page that hydrates whole (/r-<name>: one React tree). What the components say they were
// handed, and the page after the same clicks, are compared. boundaries-tree.e2e.ts compares many more pages, by
// importing the runtime; this one is the built entry, the documents of the real server and its go front.
// Copied into examples/tasks, where borgo-framework and react resolve (as server-pages.e2e.ts does).
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = Number(process.env.BORGO_E2E_BOUNDARIES_APP_PORT ?? "3505");
const base = `http://127.0.0.1:${port}`;
let dir = "";
const servers: ChildProcess[] = [];

const run = (args: string[], cwd: string, env: Record<string, string> = {}) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.beforeAll(async () => {
  test.setTimeout(420_000);
  try {
    await fetch(base + "/", { signal: AbortSignal.timeout(1_000) });
    throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_BOUNDARIES_APP_PORT`);
  } catch (error) {
    if (String(error).includes("already answers")) throw error;
  }
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-boundaries-pages-"));
  cpSync(join(repo, "e2e", "fixtures", "boundaries-pages"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir, { BORGO_ENGINE: "2", BORGO_SSR: "borgo" });
  const log = openSync(join(tmpdir(), "borgo-boundaries-app-e2e.log"), "a");
  const server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      API_PORT: String(port + 1),
      BORGO_RENDER_PORT: String(port + 500),
      SESSION_SECRET: "boundaries-app-e2e-secret-0123456789abcdef",
      BORGO_CACHE_DIR: join(dir, ".borgo", "cache", `html-${port}`),
      BORGO_SSR: "borgo",
      BORGO_ENGINE: "2",
    },
  });
  servers.push(server);
  // the renderer loads behind the first pages: asked until a page with boundaries is its own (b markers)
  const deadline = Date.now() + 150_000;
  for (;;) {
    try {
      const r = await fetch(base + "/s-count", { signal: AbortSignal.timeout(5_000) });
      if (r.ok && /<!--~b\d+\./.test(await r.text())) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the server at ${base} never served a page of the renderer's`);
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(() => {
  for (const server of servers) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
    else server.kill("SIGKILL");
  }
  if (dir) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        spawnSync(process.platform === "win32" ? "timeout" : "sleep", process.platform === "win32" ? ["/t", "1"] : ["0.3"]);
      }
    }
  }
});

// each tree, and what is pressed on its page
const PAGES: [name: string, clicks: string[]][] = [
  ["count", [".counter.A", ".counter.A"]],
  ["clone", [".item0", ".item0", ".item2"]],
  ["twice", [".first .counter.T", ".second .counter.T", ".second .counter.T"]],
  ["values", []],
  ["deep", []],
  ["error", [".arm"]],
  ["cached", [".counter.C", ".counter.C"]],
];

type Seen = { log: string[]; page: string; errors: string[] };
async function visit(page: Page, path: string, clicks: string[]): Promise<Seen> {
  const errors: string[] = [];
  const heard = (e: Error) => void errors.push(e.message);
  page.on("pageerror", heard);
  await page.goto(base + path, { waitUntil: "load" });
  // (hydrated: the first button answers, or the component said what it read)
  await page.waitForFunction(() => (window as unknown as { __LOG?: string[] }).__LOG !== undefined || document.querySelector("button") !== null, null, { timeout: 20_000 });
  await page.waitForTimeout(300);
  for (const selector of clicks) {
    await page.locator(selector).first().click({ timeout: 5_000 });
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(200);
  const seen = await page.evaluate(() => {
    // the page as a visitor has it: its elements, their attributes and text. Comments are the renderers' own
    // (React's text separators, borgo's markers), and an id useId gave is each tree's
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
  return { ...seen, errors };
}

for (const [name, clicks] of PAGES) {
  test(`${name}: the server page of the build is what the same tree is as one React tree`, async ({ page }) => {
    test.setTimeout(90_000);
    const html = await (await fetch(`${base}/s-${name}`)).text();
    // the document is the renderer's (b: hydrated in place), its boundaries have records, and the entry is a file of the build
    expect(html).toMatch(/<!--~b\d+\.[0-9a-z]+-->/);
    expect(html).not.toMatch(/<!--~c\d+\./);
    expect(html).toContain("self.__b=");
    expect(html).toMatch(/<script type="module" src="\/assets\/[^"]+\.js"/);
    const react = await visit(page, `/r-${name}`, clicks);
    const borgo = await visit(page, `/s-${name}`, clicks);
    expect(react.log.length + react.page.length).toBeGreaterThan(20);
    expect(borgo.log, "what the components said they were handed").toEqual(react.log);
    if (name === "error") {
      // An error no error boundary of the app catches: a page that hydrates whole shows the notice of the
      // boundary mount.ts renders it in, and a server page shows the same one (boundary-runtime.js, boot) - the
      // same words and markup, nothing of the error in it, and a button that loads the page again
      expect(react.page).toBe('<main data-borgo-error="" role="alert"><h1>This page stopped working</h1><p>Something on it failed while it was being shown. What you had typed elsewhere is untouched.</p><button type="button">Reload the page</button></main>');
      expect(borgo.page).not.toContain("boom");
      expect(borgo.page, "the notice").toBe(react.page);
      expect(borgo.errors, "the errors the page heard").toEqual(react.errors);
      await Promise.all([page.waitForEvent("load"), page.locator("main[data-borgo-error] button").click()]);
      await page.waitForFunction(() => document.querySelector(".arm") !== null && document.querySelector("[data-borgo-error]") === null, null, { timeout: 15_000 });
      return;
    }
    expect(borgo.page, "the page after the clicks").toBe(react.page);
    expect(borgo.errors, "the errors the page heard").toEqual(react.errors);
  });
}

// A page the page cache keeps (export const revalidate): the copy is the document with its markers, its token and
// its script, and a kept copy is replayed under another nonce. What must hold of the copy is what holds of the
// page: an element whose slot ends with it (no closing comment), rows whose comments carry no number, a record
// that says a row as the row before it, a kept child - byte for byte the first answer, and hydrated the same
test("a server page kept by the page cache is served again byte for byte, markers and script, and hydrates as the first did", async ({ page }) => {
  test.setTimeout(90_000);
  const first = await fetch(`${base}/s-cached`);
  const one = await first.text();
  const again = await fetch(`${base}/s-cached`);
  const two = await again.text();
  expect(again.headers.get("x-borgo-cache")).toBe("hit");
  // (the nonce of a script is the answer's own)
  const same = (html: string) => html.replace(/ nonce="[^"]*"/g, "");
  expect(same(two)).toBe(same(one));
  // what the page was written to hold
  expect(two).toMatch(/<!--~e\d+\.[0-9a-z]{8}-->/);
  expect(two).toMatch(/<!--~[se]\.[0-9a-z]{8}-->/);
  expect(two).toMatch(/\[13,"465938"\]/);
  expect(two).toContain('<p class="stamp"');
  const token = /self\.__b=\["([0-9a-z]{8})"/.exec(two)![1]!;
  expect(two.split("." + token + "-->").length).toBeGreaterThan(5);
  // and the copy in a browser is the page: the same as the tree hydrated whole, after the same clicks
  const react = await visit(page, "/r-cached", [".counter.C", ".counter.C"]);
  const kept = await visit(page, "/s-cached", [".counter.C", ".counter.C"]);
  expect(kept.log).toEqual(react.log);
  expect(kept.page).toBe(react.page);
  expect(kept.page).toContain("C=2");
  expect(kept.errors).toEqual(react.errors);
});

// MARKUP A PARSER MOVES, from the real server (src/nesting.ts): the part leaves with what puts it back, under the
// page's nonce where there is one, raw HTML that is not whole is not in the markup, and the page ends as the same
// tree ends under plain React - which cannot hydrate such a document, and draws it anew
test("nested: a <div> in a <p>, a row without its <tbody> and raw HTML with end tags too many - nothing is lost, and the page is what React ends with", async ({ page }) => {
  test.setTimeout(90_000);
  const html = await (await fetch(`${base}/s-nested`)).text();
  const token = /<!--~b\d+\.([0-9a-z]+)-->/.exec(html)![1]!;
  // the part begins with the comment and ends with the script; the raw HTML crossed in the attribute of this render
  expect(html).toContain(`<div id="root"><!--~n.${token}-->`);
  expect(html).toMatch(/<!--~\/\.\w+--><script nonce="[0-9a-f]+">\(function\(t,K,m\)\{/);
  expect(html).toContain(`]],"${token}")</script>`);
  expect(html).toContain(`data-borgo-raw-${token}="&lt;b&gt;bold&lt;/b&gt;&lt;/div&gt;&lt;/section&gt;&lt;i&gt;after the end tags&lt;/i&gt;"`);
  expect(html).not.toContain("<b>bold</b></div></section>");
  // (a production server says nothing in the browser)
  expect(html).not.toContain("In HTML, ");
  const clicks = [".counter.N", ".counter.N", ".counter.L"];
  const server = await visit(page, "/s-nested", clicks);
  const react = await visit(page, "/r-nested", clicks);
  expect(server.errors).toEqual([]);
  expect(server.page).toBe(react.page);
  // as it was written: the div in its p with its counter, the row in its table, the raw HTML set, both counters alive
  expect(server.page).toMatch(/<p class="outer">in a p <div class="inner">a div in it <button[^>]*>[^<]*2<\/button><\/div> tail<\/p>/);
  expect(server.page).toContain('<table class="t"><tr><td>a row without its tbody</td></tr></table>');
  expect(server.page).toContain('<div class="raw"><b>bold</b><i>after the end tags</i></div>');
  expect(server.page).toContain('<p class="stamp" data-hooked="true">kept <b>markup</b></p>');
  expect(server.log).toEqual(react.log);
});

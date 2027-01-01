import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { hydrated, remove } from "./page";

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
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout + done.stderr;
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
    windowsHide: true,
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

test.afterAll(async () => {
  for (const server of servers) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGKILL");
  }
  await remove(dir);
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
// neither the page nor what its components said has changed for a fifth of a second of the page's own time
const quiet = (page: Page) =>
  page.evaluate(async () => {
    const now = () => JSON.stringify((window as unknown as { __LOG?: string[] }).__LOG ?? []) + document.body.innerHTML;
    for (let last = "", same = 0; same < 4; ) {
      await new Promise((done) => setTimeout(done, 50));
      const is = now();
      same = is === last ? same + 1 : 0;
      last = is;
    }
  });
// `left`: what stays the server's by design, and is pressed to show that it does. `expected`: how many lines the other
// tree said, which this one is given the time for; that it says no others is looked at once nothing moves any more
async function visit(page: Page, path: string, clicks: string[], { left = [], expected = 0 }: { left?: string[]; expected?: number } = {}): Promise<Seen> {
  const errors: string[] = [];
  const heard = (e: Error) => void errors.push(e.message);
  page.on("pageerror", heard);
  await page.goto(path.startsWith("http") ? path : base + path, { waitUntil: "load" });
  // (the component said what it read, or the page has something to press)
  await page.waitForFunction(() => (window as unknown as { __LOG?: string[] }).__LOG !== undefined || document.querySelector("button") !== null, null, { timeout: 20_000 });
  for (const selector of new Set(clicks)) if (!left.includes(selector)) await hydrated(page.locator(selector));
  for (const selector of clicks) {
    await page.locator(selector).first().click({ timeout: 5_000 });
    await quiet(page);
  }
  if (expected) await page.waitForFunction((n) => ((window as unknown as { __LOG?: string[] }).__LOG ?? []).length >= n, expected, { timeout: 15_000 }).catch(() => {});
  await quiet(page);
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
    const borgo = await visit(page, `/s-${name}`, clicks, { expected: react.log.length });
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

// Parts that come late, through the go front and compressed (security review, note 54, R4-1): React moves a part into
// its place up to 300 ms after it arrived, and the entry can run before that. Read then, every component of the part
// was left as it stood, without its code
test("late: the client components of parts that came late are alive, whenever each came, and the fallback of one that failed", async ({ page }) => {
  test.setTimeout(90_000);
  const answer = await fetch(`${base}/s-late`, { headers: { "accept-encoding": "gzip" } });
  expect(answer.headers.get("content-encoding")).toBe("gzip");
  await answer.text();
  const said: string[] = [];
  page.on("console", (m) => void (m.type() === "error" && said.push(m.text())));
  const names = ["shell", "slow", "quick", "middle", "fallback", "last"];
  for (let i = 0; i < 6; i++) {
    const seen = await visit(page, "/s-late", names.map((name) => ".counter." + name));
    for (const name of names) await expect(page.locator(".counter." + name), name).toHaveText(/1$/);
    // (what React says of the part that failed on the server, and nothing else)
    expect(seen.errors.filter((e) => !e.includes("#419"))).toEqual([]);
  }
  expect(said).toEqual([]);
});

// A page the page cache keeps (export const revalidate): the copy is the document with its markers, its token and
// its script, and a kept copy is replayed under another nonce. What must hold of the copy is what holds of the
// page: an element whose slot ends with it (no closing comment), rows whose comments carry no number, a record
// that says a row as the row before it, a kept child - byte for byte the first answer, and hydrated the same
test("a server page kept by the page cache is served again byte for byte, markers and script, and hydrates as the first did", async ({ page }) => {
  test.setTimeout(90_000);
  // (two asked within its time are one copy, and on a busy machine a pair may not be)
  let one = "", two = "";
  await expect(async () => {
    one = await (await fetch(`${base}/s-cached`)).text();
    const again = await fetch(`${base}/s-cached`);
    two = await again.text();
    expect(again.headers.get("x-borgo-cache")).toBe("hit");
    expect(tokenOf(two)).toBe(tokenOf(one));
  }).toPass({ timeout: 30_000 });
  // (the nonce of a script is the answer's own)
  const same = (html: string) => html.replace(/ nonce="[^"]*"/g, "");
  expect(same(two)).toBe(same(one));
  // what the page was written to hold
  // (every comment says its kind, its number and the token, the one that closes too; none without a number)
  expect(two).toMatch(/<!--~s(\d+)\.[0-9a-z]{8}-->[^]*?<!--~\/s\1\.[0-9a-z]{8}-->/);
  expect(two).not.toMatch(/<!--~\/?[a-z]?\.[0-9a-z]{8}-->/);
  expect(two).toMatch(/\[13,"465938"\]/);
  expect(two).toContain('<p class="stamp"');
  const token = /self\.__b=\["([0-9a-z]{8})"/.exec(two)![1]!;
  expect(two.split("." + token + "-->").length).toBeGreaterThan(5);
  // and the copy in a browser is the page: the same as the tree hydrated whole, after the same clicks
  const react = await visit(page, "/r-cached", [".counter.C", ".counter.C"]);
  const kept = await visit(page, "/s-cached", [".counter.C", ".counter.C"], { expected: react.log.length });
  expect(kept.log).toEqual(react.log);
  expect(kept.page).toBe(react.page);
  expect(kept.page).toContain("C=2");
  expect(kept.errors).toEqual(react.errors);
});

// MARKUP A PARSER MOVES, from the real server: it is written as the app wrote it - no script puts anything back,
// raw HTML is in the markup as given - and the page is the document as the browser parsed it, with its client
// components alive. Its oracle is not plain React, which cannot hydrate such a document and draws it anew
// (security review, note 52: nothing of borgo's reads the page's HTML back)
test("nested: a <div> in a <p>, a row without its <tbody> and raw HTML with end tags too many - written as given, nothing put back by a script, nothing lost, the client component after it alive", async ({ page }) => {
  test.setTimeout(90_000);
  const html = await (await fetch(`${base}/s-nested`)).text();
  expect(html).not.toContain("(function(t,K,m)");
  expect(html).not.toContain("data-borgo-raw");
  expect(html).not.toMatch(/<!--~n\./);
  expect(html).toContain('<div class="raw"><b>bold</b></div></section><i>after the end tags</i></div>');
  // (the only scripts of the page are its records and its entry, each under the answer's nonce)
  expect(html.match(/<script\b/g)!.length).toBe(html.match(/<script nonce="[0-9a-f]+"/g)!.length + html.match(/<script type="module"[^>]* nonce="[0-9a-f]+"/g)!.length);
  // (a production server says nothing in the browser)
  expect(html).not.toContain("In HTML, ");
  const clicks = [".counter.N", ".counter.N", ".counter.L"];
  const said: string[] = [];
  const hear = (m: { type(): string; text(): string }) => void (m.type() === "error" && said.push(m.text()));
  page.on("console", hear);
  const server = await visit(page, "/s-nested", clicks, { left: [".counter.N"] });
  page.off("console", hear);
  expect(server.errors).toEqual([]);
  // The raw HTML's "</div>" too many closed the element the page stands in: what follows it in the page stands
  // after that element. So the client component around it (Wrap) is left as the browser parsed it, without its
  // code, and so is the counter inside it, which is never drawn without what stood around it (security review,
  // note 54, R4-2): each is said once; every
  // text the server sent is in the document; and the client component after it works where it stands
  const seen = await page.evaluate(() => ({ text: document.body.textContent ?? "", stamp: document.querySelector("p.stamp")?.outerHTML, templates: [...document.querySelectorAll("template")].filter((t) => t.getClientRects().length > 0).length }));
  for (const text of ["in a p ", "a div in it ", "N=0", " tail", "a row without its tbody", "bold", "after the end tags", "kept ", "markup", "L=1"]) expect(seen.text, text).toContain(text);
  expect(seen.stamp).toBe('<p class="stamp" data-hooked="true">kept <b>markup</b></p>');
  expect(seen.templates).toBe(0);
  // (one line for each that is left, the wrapper and the counter in it: every record the server wrote is accounted for)
  const line = expect.stringMatching(/^borgo: the browser moved nodes of <\w+>, left without its code$/);
  expect(said.filter((line) => line.includes("the browser moved nodes"))).toEqual([line, line]);
});

// A KEPT COPY THAT HOLDS EVERYTHING A COPY CAN GET WRONG: markup a parser moves (the script that puts it back is
// in the copy, and must run under the nonce of the answer it is replayed in) and records too deep for a script's
// literal (written for JSON.parse). From the page cache, from the store after the page was written again, and
// from the files `borgo export` writes, opened from a server that only hands out files
const sameBut = (html: string) => html.replace(/ nonce="[^"]*"/g, "");
const tokenOf = (html: string) => /<!--~b\d+\.([0-9a-z]+)-->/.exec(html)![1]!;
const butToken = (html: string) => sameBut(html).replaceAll(tokenOf(html), "TOKEN");
const heavyClicks = [".counter.N", ".counter.N", ".deepest", ".counter.L"];
const holdsBoth = (html: string) => {
  const token = tokenOf(html);
  // (written as the app wrote it: nothing reads it back, no script puts anything back)
  expect(html).not.toContain("(function(t,K,m)");
  expect(html).toMatch(/<p class="outer">(?:(?!<\/p>).)*<div class="inner">/s);
  expect(html).toMatch(/self\.__b=JSON\.parse\("/);
};
test("heavy: a page with markup a parser moves and records past 400 levels, kept by the page cache and written again after its time - each copy whole, under the nonce of its own answer", async ({ page }) => {
  test.setTimeout(120_000);
  const get = async () => {
    const r = await fetch(`${base}/s-heavy`);
    return { state: r.headers.get("x-borgo-cache"), csp: r.headers.get("content-security-policy") ?? "", html: await r.text() };
  };
  // (kept for a second: two asked within it are one copy, and on a busy machine a pair may not be)
  let [first, hit] = [await get(), await get()];
  await expect(async () => {
    [first, hit] = [await get(), await get()];
    expect(hit.state).toBe("hit");
    expect(tokenOf(hit.html)).toBe(tokenOf(first.html));
  }).toPass({ timeout: 30_000 });
  expect(sameBut(hit.html)).toBe(sameBut(first.html));
  // past its time: served stale once while it is written again, then the new copy
  await new Promise((r) => setTimeout(r, 2_500));
  const stale = await get();
  await new Promise((r) => setTimeout(r, 2_000));
  const fresh = await get();
  const again = await get();
  console.log("HEAVY states: " + [first, hit, stale, fresh, again].map((x) => x.state).join(" ") + " | tokens: " + [first, stale, fresh, again].map((x) => tokenOf(x.html)).join(" ") + " | csp: " + (first.csp ? "yes" : "none"));
  for (const copy of [first, hit, stale, fresh, again]) {
    holdsBoth(copy.html);
    // every script of the copy carries one nonce, and it is the one this answer's policy allows
    const nonces = new Set([...copy.html.matchAll(/<script[^>]* nonce="([^"]*)"/g)].map((m) => m[1]!));
    if (copy.csp.includes("nonce-")) {
      expect(nonces.size).toBe(1);
      expect(copy.csp).toContain(`'nonce-${[...nonces][0]}'`);
      expect(copy.html).not.toMatch(/<script(?![^>]* nonce=)[^>]*>\(function/);
    }
  }
  // (a copy written again is the page again: the same bytes but its render's token and the nonce)
  expect(butToken(fresh.html)).toBe(butToken(first.html));
  // (`fresh` is past its second too, so borgo may have written the page once more before `again` was asked)
  expect(butToken(again.html)).toBe(butToken(fresh.html));
  expect(new Set([first, hit, stale, fresh, again].map((x) => x.state)).has("hit")).toBe(true);
  // (the page as the browser parsed it, its client components alive: plain React draws such a page anew, and is
  // not what it is held against)
  // THE WRAPPER AROUND THE MOVED MARKUP IS NOT HYDRATED, AND IT IS SAID: its first child is all a <p> holds, and
  // the parser ended that <p> at the <div> - the child was cut short, and the wrapper would not find the
  // document it drew. It stays the server's markup (its layout effect does not run), and so does the counter inside it; everything after
  // it works, and a line names each (minified here): every record is accounted for
  const told: string[] = [];
  const hear = (m: { type(): string; text(): string }) => void (m.type() === "error" && told.push(m.text()));
  page.on("console", hear);
  const kept = await visit(page, "/s-heavy", heavyClicks, { left: [".counter.N"] });
  page.off("console", hear);
  expect(kept.errors).toEqual([]);
  expect(told.length, told.join(" | ")).toBe(2);
  for (const line of told) expect(line).toMatch(/^borgo: the browser moved nodes of <\w+>, left without its code$/);
  expect(kept.log.filter((line) => line.startsWith("wrap "))).toEqual([]);
  for (const text of ["in a p ", "a div in it ", "N=0", " tail", "120 deep, the innermost value, 1", "L=1"]) expect(kept.page, text).toContain(text);
});

// (the last test of the file: `borgo export` writes its build of the scripts into the folder the server runs from)
test("heavy and cached, exported: the files `borgo export` writes, from a server that only hands out files, are the documents the server answers and hydrate as they do", async ({ page }) => {
  test.setTimeout(300_000);
  const { createServer } = await import("node:http");
  const { existsSync, readFileSync, readdirSync, statSync } = await import("node:fs");
  const wrote = run(["bun", cli, "export"], dir, { BORGO_ENGINE: "2", BORGO_SSR: "borgo", NODE_ENV: "production", PORT: String(port + 20), API_PORT: String(port + 21), BORGO_RENDER_PORT: String(port + 520), SESSION_SECRET: "boundaries-app-e2e-secret-0123456789abcdef" });
  const out = join(dir, "dist", "site");
  if (process.env.BOUNDARY_TOLD || !existsSync(out)) console.log("EXPORT said: " + wrote.replace(/\x1b\[[0-9;]*m/g, "") + "\nand wrote: " + (existsSync(out) ? readdirSync(out).join(" ") : "nothing"));
  expect(existsSync(out)).toBe(true);
  // (a page written again on a clock is not a file: export says so and leaves it out - so the same two trees
  // stand in pages without `revalidate`)
  expect(wrote).toMatch(/\/s-heavy\s+skipped/);
  expect(existsSync(join(out, "s-heavy"))).toBe(false);
  const types: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", json: "application/json", svg: "image/svg+xml" };
  const files = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, "http://x").pathname);
    const tries = [path, path + ".html", join(path, "index.html")].map((p) => join(out, p));
    const file = path.includes("..") ? undefined : tries.find((f) => existsSync(f) && statSync(f).isFile());
    if (!file) return void res.writeHead(404).end("no such file");
    res.writeHead(200, { "content-type": types[file.split(".").pop()!] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((done) => files.listen(0, "127.0.0.1", done));
  try {
    const still = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;
    for (const [name, clicks] of [["heavy", heavyClicks], ["cached", [".counter.C", ".counter.C"]]] as const) {
      const exported = await (await fetch(`${still}/s-${name}-still`)).text();
      const served = await (await fetch(`${base}/s-${name}-still`)).text();
      if (name === "heavy") holdsBoth(exported);
      // the same document but the render's token and the nonce (a file has none: no script of it carries one)
      expect(exported).not.toContain(" nonce=");
      // ...and the line that gives its markers another word: a file is everybody's, and this answer of the server nobody else's
      const newWord = /;\(\(b,o\)=>[^<]*(?=<\/script>)/;
      expect([newWord.test(exported), newWord.test(served)]).toEqual([true, false]);
      expect(butToken(exported.replace(newWord, "")), name).toBe(butToken(served));
      // (against the same tree hydrated whole by React from the same files: the export left its own build of
      // the scripts in public/assets, under the server that is still running - "borgo start rebuilds it")
      const react = await visit(page, `${still}/r-${name}`, [...clicks]);
      const file = await visit(page, `${still}/s-${name}-still`, [...clicks], name === "heavy" ? { left: [".counter.N"] } : { expected: react.log.length });
      expect(file.errors, name).toEqual([]);
      // (the page with moved markup is held against itself - see the heavy test; the other against React's)
      if (name === "heavy") for (const text of ["in a p ", "a div in it ", "N=0", " tail", "120 deep, the innermost value, 1", "L=1"]) expect(file.page, text).toContain(text);
      else {
        expect(file.log, name).toEqual(react.log);
        expect(file.page, name).toBe(react.page);
      }
    }
  } finally {
    await new Promise((done) => files.close(done));
  }
});

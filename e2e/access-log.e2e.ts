import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIResponse, type Page, type Response } from "@playwright/test";
import { hydrated, remove } from "./page";

// the access log of a server of its own, read while a browser uses the
// example: what each request was, as the log says it, for the requests the
// browser really made - a page load, a hover, a click, a link followed
// without a hover, back, a form, a file

const port = process.env.BORGO_E2E_ACCESSLOG_PORT ?? "3450";
const apiPort = String(Number(port) + 501);
const base = `http://localhost:${port}`;
const appDir = join(process.cwd(), "examples", "tasks");
let server: ChildProcess | undefined;
let cacheDir = "";
const lines: string[] = [];

type Logged = { msg: string; request_id: string; trace_id: string; method: string; path: string; route: string; kind: string; status: number };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  cacheDir = mkdtempSync(join(tmpdir(), "borgo-accesslog-"));
  server = spawn("bun", ["run", "start"], {
    windowsHide: true,
    cwd: appDir,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BORGO_HOST: "127.0.0.1",
      PORT: port,
      API_PORT: apiPort,
      DB_PATH: "e2e-accesslog.db",
      BORGO_CACHE_DIR: cacheDir,
      BORGO_ACCESS_LOG: "1",
      BORGO_LOG_FORMAT: "json",
      // e2e of trace.go: off in production unless asked for
      BORGO_SERVER_TIMING: "1",
    },
  });
  let pending = "";
  const collect = (chunk: Buffer) => {
    pending += chunk.toString();
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    lines.push(...parts);
  };
  server.stdout?.on("data", collect);
  server.stderr?.on("data", collect);
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(base + "/readyz", { signal: AbortSignal.timeout(1_000) })).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the access-log server never became ready:\n${lines.slice(-20).join("\n")}`);
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
  }
  await remove(cacheDir, join(appDir, "e2e-accesslog.db"));
});

function logged(): Logged[] {
  const out: Logged[] = [];
  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    try {
      const r = JSON.parse(line);
      if (r.msg === "request") out.push(r);
    } catch {}
  }
  return out;
}

// the record of one response, found by the id the front put on it
async function recordOf(res: Response | APIResponse): Promise<Logged> {
  const id = res.headers()["x-request-id"];
  expect(id, `${res.url()} has no request id`).toBeTruthy();
  let found: Logged | undefined;
  await expect.poll(() => (found = logged().find((r) => r.request_id === id)), { timeout: 10_000 }).toBeTruthy();
  return found!;
}

const asked = (page: Page, test: (url: URL, method: string) => boolean) =>
  page.waitForResponse((res) => test(new URL(res.url()), res.request().method()), { timeout: 10_000 });

const query = (url: URL, name: string) => url.searchParams.get(name);

test("a page load, its files, a hover, a click, a link, back, and a form, each as what it was", async ({ page }) => {
  const requests: { url: URL; prefetch?: string }[] = [];
  page.on("request", (r) => requests.push({ url: new URL(r.url()), prefetch: r.headers()["x-borgo-prefetch"] }));

  // a page load: the document, and the files it asks for
  const file = asked(page, (u) => u.pathname.startsWith("/assets/") || u.pathname === "/logo.svg");
  const load = await page.goto(base + "/");
  expect(await recordOf(load!)).toMatchObject({ kind: "document", method: "GET", path: "/", route: "/", status: 200 });
  expect(await recordOf(await file)).toMatchObject({ kind: "asset", status: 200 });
  await hydrated(page);

  // a form sent in place: the action, then the page's props again at the same
  // address, which is no new page on screen and no view
  const action = asked(page, (u, m) => m === "POST" && u.pathname === "/");
  const refreshed = asked(page, (u) => u.pathname === "/" && query(u, "__borgo") === "props");
  await page.fill('input[name="title"]', "access log e2e");
  await page.click("form button");
  expect(await recordOf(await action)).toMatchObject({ kind: "action", method: "POST", path: "/", status: 200 });
  expect(await recordOf(await refreshed)).toMatchObject({ kind: "props", path: "/", status: 200 });
  await expect(page.locator("main")).toContainText("access log e2e");

  // a hover fetches the next page's props ahead, marked
  const ahead = asked(page, (u) => u.pathname === "/slow" && query(u, "__borgo") === "props");
  await page.hover('nav a[href="/slow"]');
  const fetchedAhead = await ahead;

  // the click renders them without asking again, and says it showed the page
  const viewed = asked(page, (u) => u.pathname === "/slow" && query(u, "__borgo") === "view");
  await page.click('nav a[href="/slow"]');
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  // (read after the click, which has ten seconds to come in)
  expect(await recordOf(fetchedAhead)).toMatchObject({ kind: "prefetch", path: "/slow", route: "/slow", status: 200 });
  const view = await viewed;
  expect(view.url()).toBe(base + "/slow?__borgo=view");
  expect(await recordOf(view)).toMatchObject({ kind: "view", method: "GET", path: "/slow", route: "/slow", status: 204 });

  // a link followed with no hover before it: props at the click, then the view
  const props = asked(page, (u) => u.pathname === "/hydration" && query(u, "__borgo") === "props");
  const viewed2 = asked(page, (u) => u.pathname === "/hydration" && query(u, "__borgo") === "view");
  await page.locator('nav a[href="/hydration"]').dispatchEvent("click");
  await expect(page.locator("h1")).toHaveText("Deferred hydration");
  expect(await recordOf(await props)).toMatchObject({ kind: "props", path: "/hydration", status: 200 });
  expect(await recordOf(await viewed2)).toMatchObject({ kind: "view", path: "/hydration", status: 204 });

  // back is a page shown again
  const viewed3 = asked(page, (u) => u.pathname === "/slow" && query(u, "__borgo") === "view");
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("Streaming SSR");
  expect(await recordOf(await viewed3)).toMatchObject({ kind: "view", path: "/slow", status: 204 });

  // another query is another address; the note carries none of it
  const viewed4 = asked(page, (u) => u.pathname === "/slow" && query(u, "__borgo") === "view");
  await page.evaluate(() => {
    const a = Object.assign(document.createElement("a"), { href: "/slow?q=e2e-7d1c" });
    document.querySelector("main")!.append(a);
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await expect(page).toHaveURL(base + "/slow?q=e2e-7d1c");
  expect((await viewed4).url()).toBe(base + "/slow?__borgo=view");
  expect(lines.filter((l) => l.includes("e2e-7d1c"))).toEqual([]);

  // what the browser asked for, as the runtime sent it: one prefetch, marked,
  // for /slow, and props for the other moves unmarked; one view per page
  // that came on screen, none for the form's refresh of /
  await page.waitForTimeout(500);
  const props$ = requests.filter((r) => query(r.url, "__borgo") === "props");
  expect(props$.map((r) => `${r.url.pathname} ${r.prefetch ?? "-"}`).sort()).toEqual(["/ -", "/hydration -", "/slow -", "/slow -", "/slow 1"]);
  const views = requests.filter((r) => query(r.url, "__borgo") === "view");
  expect(views.map((r) => r.url.pathname)).toEqual(["/slow", "/hydration", "/slow", "/slow"]);
  expect(views.every((r) => r.url.search === "?__borgo=view")).toBe(true);
});

test("a link to a page that ships no javascript is a page load", async ({ page }) => {
  await page.goto(base + "/");
  await hydrated(page);
  const load = asked(page, (u) => u.pathname === "/about" && !u.search);
  await page.locator('nav a[href="/about"]').dispatchEvent("click");
  await expect(page.locator("h1")).toHaveText("About");
  expect(await recordOf(await load)).toMatchObject({ kind: "document", path: "/about", status: 200 });
});

// a form sent in place whose action answers with data, at another page's
// address: that page is now on screen there, and is a view
test("a form that answers with another page in place is a view", async ({ page }) => {
  await page.goto(base + "/slow");
  await hydrated(page);
  const action = asked(page, (u, m) => m === "POST" && u.pathname === "/contact");
  const viewed = asked(page, (u) => u.pathname === "/contact" && query(u, "__borgo") === "view");
  await page.evaluate(() => {
    const token = document.cookie.split("; ").find((c) => c.startsWith("__borgo_csrf="))?.split("=")[1] ?? "";
    const form = Object.assign(document.createElement("form"), { method: "post", action: "/contact" });
    form.innerHTML = `<input type="hidden" name="__borgo_csrf" value="${token}"><input name="name" value=""><button>send</button>`;
    document.querySelector("main")!.append(form);
    form.querySelector("button")!.click();
  });
  expect(await recordOf(await action)).toMatchObject({ kind: "action", path: "/contact", status: 200 });
  await expect(page).toHaveURL(base + "/contact");
  expect(await recordOf(await viewed)).toMatchObject({ kind: "view", path: "/contact", status: 204 });
});

// a trace a proxy began (127.0.0.1 is one the default believes) is the
// trace of the record; a page and an api route say in Server-Timing what
// each part took; a request with no trace of its own gets a new one
test("the trace a proxy began is the record's, and Server-Timing says what each part took", async ({ request }) => {
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  const page = await request.get(base + "/", { headers: { traceparent: `00-${trace}-00f067aa0ba902b7-01` } });
  expect(page.status()).toBe(200);
  expect((await recordOf(page)).trace_id).toBe(trace);
  const timing = page.headers()["server-timing"] ?? "";
  expect(timing).toMatch(/^front;dur=[\d.]+/);
  // rendered, or answered by the page cache without a render
  expect(timing).toMatch(/render;dur=[\d.]+|cache;desc="hit"/);

  const api = await request.get(base + "/api/tasks");
  expect(api.headers()["server-timing"]).toMatch(/front;dur=[\d.]+, api;dur=[\d.]+/);
  const record = await recordOf(api);
  expect(record.trace_id).toMatch(/^[0-9a-f]{32}$/);
  expect(record.trace_id).not.toBe(trace);
});

test("the api, a probe and a redirect", async ({ request }) => {
  const api = await request.get(base + "/api/tasks");
  expect(await recordOf(api)).toMatchObject({ kind: "api", path: "/api/tasks", status: 200 });
  const probe = await request.get(base + "/healthz");
  expect(await recordOf(probe)).toMatchObject({ kind: "monitor" });
  const moved = await request.get(base + "/todo", { maxRedirects: 0 });
  expect(moved.status()).toBe(308);
  expect(await recordOf(moved)).toMatchObject({ kind: "redirect" });
});

// the visit-count script of docs/recipe-counting-visits.md on the log the tests above
// wrote: each page as many times as it came on screen, whatever fetched it
test("the recipe counts each page that came on screen, once", async () => {
  const recipes = readFileSync(join(process.cwd(), "docs", "recipe-counting-visits.md"), "utf8");
  const script = /```ts\r?\n(\/\/ visits\.ts:[\s\S]*?)```/.exec(recipes)?.[1];
  expect(script, "the visits.ts block of docs/recipe-counting-visits.md").toBeTruthy();
  const dir = mkdtempSync(join(tmpdir(), "borgo-visits-"));
  try {
    writeFileSync(join(dir, "visits.ts"), script!);
    const run = spawnSync("bun", ["visits.ts"], { windowsHide: true, cwd: dir, input: lines.join("\n") + "\n", encoding: "utf8", shell: process.platform === "win32" });
    expect(run.status, run.stderr).toBe(0);
    const perPage: Record<string, number> = {};
    for (const row of run.stdout.trim().split("\n")) {
      const [, path, , n] = row.split("\t");
      perPage[path] = (perPage[path] ?? 0) + Number(n);
    }
    // "/" three times: the trace test above loads it once more
    expect(perPage).toEqual({ "/": 3, "/slow": 4, "/hydration": 1, "/about": 1, "/contact": 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

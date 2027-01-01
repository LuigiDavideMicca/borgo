import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated, remove } from "./page";

// e2e/fixtures/server-pages, built once with BORGO_ENGINE=2 and served twice
// from that one build: by borgo's renderer with the switch on, and by
// react-dom/server (BORGO_SSR=react), which is what the pages were before.
// With the switch a page that exports `hydrate = false` is rendered as server
// components - an async component is awaited, cache() answers once per
// request - and each <Island> on it has an id scope of its own. Copied into
// examples/tasks, where borgo-framework and react resolve; the directory is
// borgo-*, which the example's tsconfig and the typecheck gate leave out
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = Number(process.env.BORGO_E2E_SERVER_PAGES_PORT ?? "3465");
const engine = `http://127.0.0.1:${port}`;
const classic = `http://127.0.0.1:${port + 2}`;
let dir = "";
const servers: ChildProcess[] = [];

const run = (args: string[], cwd: string, env: Record<string, string> = {}) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, BORGO_HOST: "127.0.0.1", ...env } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};
const get = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  return { status: r.status, html: await r.text() };
};
const start = async (base: string, at: number, env: Record<string, string>) => {
  try {
    await fetch(base + "/", { signal: AbortSignal.timeout(1_000) });
    throw new Error(`something already answers ${base}: stop it, or set BORGO_E2E_SERVER_PAGES_PORT`);
  } catch (error) {
    if (String(error).includes("already answers")) throw error;
  }
  const log = openSync(join(tmpdir(), "borgo-server-pages-e2e.log"), "a");
  const server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", log, log],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: String(at),
      API_PORT: String(at + 1),
      BORGO_RENDER_PORT: String(at + 500),
      SESSION_SECRET: "server-pages-e2e-secret-0123456789abcdef",
      BORGO_CACHE_DIR: join(dir, ".borgo", "cache", `html-${at}`),
      ...env,
    },
  });
  servers.push(server);
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/plain", { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the server at ${base} never answered`);
    await new Promise((r) => setTimeout(r, 300));
  }
};
// the renderer loads behind the first pages: asked until the page is its own (it alone writes the island's scope)
const warm = async () => {
  const deadline = Date.now() + 30_000;
  while (!(await get(engine + "/plain")).html.includes("data-borgo-iid=")) {
    if (Date.now() > deadline) throw new Error("the renderer never took the page over");
    await new Promise((r) => setTimeout(r, 100));
  }
};

test.beforeAll(async () => {
  test.setTimeout(420_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-server-pages-"));
  cpSync(join(repo, "e2e", "fixtures", "server-pages"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  // one build, and a start may say which renderer draws the pages that hydrate
  run(["bun", cli, "build"], dir, { BORGO_ENGINE: "2" });
  await start(engine, port, { BORGO_SSR: "borgo", BORGO_ENGINE: "2" });
  await start(classic, port + 2, { BORGO_SSR: "react", BORGO_ENGINE: "2" });
  await warm();
});

test.afterAll(async () => {
  for (const server of servers) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGKILL");
  }
  await remove(dir);
});

// what differs between the two renderers on a page that is never hydrated, and nothing else:
// React's separators between texts, the values of useId, the scope attribute, and what each request draws anew
const settle = (html: string) =>
  html
    .replace(/nonce="[^"]*"/g, 'nonce=""')
    .replace(/127\.0\.0\.1:\d+/g, "HOST")
    .replace(/<!-- -->/g, "")
    .replace(/<!--\/?\$-->/g, "")
    .replace(/"_[\w]+_"/g, '"ID"')
    .replace(/ data-borgo-iid="\w+"/g, "")
    .replace(/(data-borgo-islands="[^"]*">)([^<]*)/g, (_, tag, rows) => tag + JSON.stringify(Object.values(JSON.parse(rows))))
    .replace(/asked \d+ time\(s\)/g, "asked N time(s)")
    // cache() answers once per request under the renderer alone: with react-dom/server it calls through
    .replace(/>(?:true|false) 42</, ">SAME 42<")
    .replace(/[A-Za-z0-9_-]{32,}/g, "TOKEN");

const messages = (page: Page) => {
  const seen: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") seen.push(m.text());
  });
  page.on("pageerror", (e) => seen.push(String(e)));
  return seen;
};

for (const path of ["/", "/plain", "/hydrated"]) {
  test(`${path}: the document is react-dom/server's, separators and ids aside`, async () => {
    const [a, b] = await Promise.all([get(engine + path), get(classic + path)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const [x, y] = [settle(a.html), settle(b.html)];
    // a long line of markup: where the two part, not the whole of both
    let at = 0;
    while (at < x.length && x[at] === y[at]) at++;
    expect(x === y ? "" : `at ${at}: ${JSON.stringify(x.slice(Math.max(0, at - 80), at + 160))} against ${JSON.stringify(y.slice(Math.max(0, at - 80), at + 160))}`).toBe("");
  });
}

test("a page that is never hydrated has no text separators, and its islands a scope each", async () => {
  const { html } = await get(engine + "/");
  // "text 2 and more text": react-dom/server writes <!-- --> between the pieces, for a hydration that never comes
  expect(html).toContain('<p data-testid="text">text 2 and more text</p>');
  expect((await get(classic + "/")).html).toContain('<p data-testid="text">text <!-- -->2<!-- --> and <!-- -->more<!-- --> text</p>');
  const scopes = [...html.matchAll(/data-borgo-island="(\w+)"[^>]*data-borgo-iid="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`);
  // four on the page; the one an island draws is inside its tree and has none
  expect(scopes.length).toBe(4);
  expect(new Set(scopes.map((s) => s.split(":")[1])).size).toBe(4);
  expect((html.match(/data-borgo-island=/g) ?? []).length).toBe(5);
  // the page that hydrates as a whole: no scope, as in 1.x
  expect((await get(engine + "/hydrated")).html).not.toContain("data-borgo-iid");
  // react-dom/server knows none: a number, which is no prefix of an id
  expect([...(await get(classic + "/")).html.matchAll(/data-borgo-iid="(\w+)"/g)].map((m) => m[1])).toEqual(["i0", "i1", "i2", "i3"]);
});

test("an async server component is awaited, and cache() asks once per request", async () => {
  const one = (await get(engine + "/")).html;
  expect(one).toContain('<ul data-testid="deps"><li>react</li><li>react-dom</li><li>oxc-parser</li></ul>');
  // two components awaited the same cached call: the count went up by one between two requests
  const count = (html: string) => Number(/asked (\d+) time\(s\)/.exec(html)![1]);
  const two = (await get(engine + "/")).html;
  expect(count(two) - count(one)).toBe(1);
  // an object made by a cached function is the same object within a request
  expect(one).toContain('<p data-testid="same">true 42</p>');
});

test("useId in two islands: the id the server wrote is the id the hook returns, and no two are the same", async ({ page }) => {
  const seen = messages(page);
  const served = [...(await get(engine + "/")).html.matchAll(/<input id="([^"]+)"/g)].map((m) => m[1]);
  expect(served.length).toBe(3);
  expect(new Set(served).size).toBe(3);
  await page.goto(engine + "/");
  // hydrated: typing reaches the island's state
  const first = page.locator('[data-borgo-island="IdField"]').first();
  await hydrated(first.locator("input"));
  await first.locator("input").fill("typed");
  await expect(first.getByTestId("echo")).toHaveText("typed");
  const ids = await page.evaluate(() => [...document.querySelectorAll('[data-borgo-island="IdField"]')].map((d) => [d.querySelector("input")!.id, d.querySelector("label")!.htmlFor]));
  expect(ids.map((pair) => pair[0])).toEqual(served);
  for (const [id, htmlFor] of ids) expect(htmlFor).toBe(id);
  // the island that draws an island: one tree, the ids React counts in it
  const nest = page.getByTestId("nest");
  await hydrated(nest.locator("input"));
  await nest.locator("input").fill("inner");
  await expect(nest.getByTestId("echo")).toHaveText("inner");
  expect(seen).toEqual([]);
});

test("the islands of a server page count, and a visible one waits for the viewport", async ({ page }) => {
  const seen = messages(page);
  await page.goto(engine + "/");
  const counter = page.locator('[data-borgo-island="Counter"]');
  await expect(counter.getByTestId("count")).toHaveText("1");
  await hydrated(counter.locator("button"));
  await counter.locator("button").click();
  await expect(counter.getByTestId("count")).toHaveText("2");
  await page.goto(engine + "/plain");
  const visible = page.locator('[data-borgo-island="Counter"]');
  await visible.locator("button").scrollIntoViewIfNeeded();
  await hydrated(visible.locator("button"));
  await visible.locator("button").click();
  await expect(visible.getByTestId("count")).toHaveText("6");
  expect(seen).toEqual([]);
});

test("a page that hydrates as a whole is untouched by the switch", async ({ page }) => {
  const seen = messages(page);
  await page.goto(engine + "/hydrated");
  const field = page.locator('[data-borgo-island="IdField"]');
  await hydrated(field.locator("input"));
  await field.locator("input").fill("whole");
  await expect(field.getByTestId("echo")).toHaveText("whole");
  expect(await field.locator("input").getAttribute("id")).toBe(await field.locator("label").getAttribute("for"));
  expect(seen).toEqual([]);
});

test("the javascript of a server page is its islands' entry and nothing of the page", async () => {
  const { html } = await get(engine + "/");
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]!);
  expect(scripts.length).toBe(1);
  expect(scripts[0]).toContain("islands-client");
  // the page's own code is in no file the build wrote for the browser
  const assets = join(dir, "public", "assets");
  for (const file of readdirSync(assets).filter((f) => f.endsWith(".js"))) {
    expect(readFileSync(join(assets, file), "utf8")).not.toContain("asked ");
  }
});

test("a kept component's islands and client components are the page's: hydrated, with ids of their own", async ({ page }) => {
  const once = async () => {
    const { html } = await get(engine + "/kept");
    return [...html.matchAll(/data-testid="times-(\w+)">(\d+)</g)].map((m) => `${m[1]} ${m[2]}`);
  };
  await once();
  const first = await once();
  expect(first).toHaveLength(3);
  expect(first[0]).toBe(first[2]);
  expect(await once()).toEqual(first);
  const settled = async (base: string) => settle((await get(`${base}/kept`)).html).replace(/ (id|for|aria-labelledby)="[^"]*"/g, "").replace(/(times-\w+">)\d+/g, "$1N");
  expect((await settled(engine)).match(/<section[^]*<\/section>/)![0].replace(/<!--.*?-->/g, "")).toBe((await settled(classic)).match(/<section[^]*<\/section>/)![0].replace(/<!--.*?-->/g, ""));

  const seen = messages(page);
  await page.goto(engine + "/kept");
  const [one, two, again] = [0, 1, 2].map((n) => page.locator("section").nth(n));
  for (const each of [one!.getByTestId("vote-one").locator("button"), two!.getByTestId("vote-two-again").locator("button"), page.getByTestId("vote-page").locator("button"), again!.locator('[data-borgo-island="IdField"] input'), again!.locator('[data-borgo-island="Counter"] button')]) {
    await each.scrollIntoViewIfNeeded();
    await hydrated(each);
  }
  await one!.getByTestId("vote-one").locator("button").click();
  await one!.getByTestId("vote-one").locator("button").click();
  await expect(one!.getByTestId("vote-one").locator("button")).toHaveText("5");
  await expect(again!.getByTestId("vote-one").locator("button")).toHaveText("3");
  await two!.getByTestId("vote-two-again").locator("button").click();
  await expect(two!.getByTestId("vote-two-again").locator("button")).toHaveText("1");
  await page.getByTestId("vote-page").locator("button").click();
  await expect(page.getByTestId("vote-page").locator("button")).toHaveText("1");
  await again!.locator('[data-borgo-island="IdField"] input').fill("typed");
  await expect(again!.getByTestId("echo")).toHaveText("typed");
  await expect(one!.getByTestId("echo")).toHaveText("");
  await again!.locator('[data-borgo-island="Counter"] button').click();
  await expect(again!.getByTestId("count")).toHaveText("6");
  // every id is of one element, and every label is of its own
  const ids = await page.evaluate(() => [...document.querySelectorAll("main [id]")].map((el) => el.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(await page.evaluate(() => [...document.querySelectorAll("main label")].every((el) => el.parentElement!.contains((el as HTMLLabelElement).control)))).toBe(true);
  expect(seen).toEqual([]);
});

test("HTML of the author's own in a late part, however it ends, is where the part stands and nowhere else", async ({ page }) => {
  await expect(async () => expect((await fetch(engine + "/raw")).headers.get("x-borgo-cache")).toBe("hit")).toPass();
  const { html } = await get(engine + "/raw");
  expect(html).toContain('<script type="application/json">');
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (line) => line.type() === "error" && errors.push(line.text()));
  await page.goto(engine + "/raw");
  await expect(page.locator("main > #raw > #inside")).toHaveText("1 < 2 \u00e9");
  await expect(page.locator("main > #raw + #after + #tidy")).toHaveText("a <b> c");
  // and nothing is left of how they came
  expect(await page.evaluate(() => [document.querySelectorAll("template, script[type='application/json']").length, document.body.innerText.includes("wait"), document.querySelectorAll("#inside").length])).toEqual([0, false, 1]);
  expect(errors).toEqual([]);
});

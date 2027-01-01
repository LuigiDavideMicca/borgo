import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remove } from "./page";

// e2e/fixtures/one-store, in a browser, for what a build's files cannot show:
//
// - `shared` of client.config.ts: lib/store.ts is imported by an island and
//   by an entry of client/, two bundles. Named in `shared` it is ONE module in
//   the page - a click in either is seen by the other. The same app built
//   without the line is two modules, and the click is not seen: the test
//   holds both, so the first cannot pass by accident.
// - a data collection of content.ts: JSON and YAML files, reduced by a
//   schema, read by a page's loader.
//
// Copied into examples/tasks, where borgo-framework and react resolve; the
// directory is borgo-*, which the example's tsconfig and the typecheck gate
// leave out, and removed afterwards. On ports of its own.
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const PORTS = { shared: { port: 3480, api: 3981 }, apart: { port: 3481, api: 3982 } };
const dirs: string[] = [];
const servers: ChildProcess[] = [];

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

const stop = (proc: ChildProcess) => {
  if (!proc.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
  else proc.kill("SIGINT");
};

// the fixture, built and served; `config` replaces its client.config.ts
async function serve(name: keyof typeof PORTS, config?: string): Promise<string> {
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-one-store-${name}-`));
  dirs.push(dir);
  cpSync(join(repo, "e2e", "fixtures", "one-store"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  if (config !== undefined) writeFileSync(join(dir, "client.config.ts"), config);
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), `borgo-one-store-${name}-e2e.log`), "a");
  const { port, api } = PORTS[name];
  servers.push(
    spawn("bun", [cli, "start"], {
      windowsHide: true,
      cwd: dir,
      stdio: ["ignore", log, log],
      env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(api), BORGO_ORIGIN: `http://127.0.0.1:${port}` },
    }),
  );
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(2_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`the one-store app (${name}) never answered`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return base;
}

let shared = "";
let apart = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(600_000);
  shared = await serve("shared");
  // the same app without the line: each bundle its own copy of lib/store.ts
  apart = await serve("apart", 'import { defineClient } from "borgo-framework";\n\nexport const client = defineClient({});\n');
});

test.afterAll(async () => {
  for (const server of servers) stop(server);
  await remove(...dirs);
});

// a refused script or a thrown error is a failure here, wherever it happens
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
};

const scriptsOf = (page: Page) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/assets/") && path.endsWith(".js")) asked.push(path.slice("/assets/".length));
  });
  return asked;
};

test("an island and an entry of client/ read and write one store, under the default policy", async ({ page }) => {
  const errors = watchErrors(page);
  const asked = scriptsOf(page);
  await page.goto(`${shared}/`);
  const island = page.locator("#island");
  const entry = page.locator("#entry");
  await expect(entry).toHaveText("entry: 0");
  await expect(island).toHaveAttribute("data-instance", /.+/);

  // one module: the two sides name the same instance of it
  expect(await island.getAttribute("data-instance")).toBe(await entry.getAttribute("data-instance"));

  // a click in the island is the entry's count too, and the other way round
  await island.click();
  await expect(page.locator("#island-count")).toHaveText("1");
  await expect(entry).toHaveText("entry: 1");
  await entry.click();
  await entry.click();
  await expect(entry).toHaveText("entry: 3");
  await expect(page.locator("#island-count")).toHaveText("3");

  // the store is a file of its own, asked for once, by its content's name
  const stores = asked.filter((file) => file.startsWith("shared-"));
  expect(new Set(stores).size).toBe(stores.length);
  expect(stores.length).toBeGreaterThan(0);
  // and the document preloaded it beside the entry, under the nonce
  const html = await (await page.request.get(`${shared}/`)).text();
  for (const file of new Set(stores)) expect(html).toMatch(new RegExp(`<link rel="modulepreload" href="/assets/${file}" nonce="[^"]+">`));
  expect(errors).toEqual([]);
});

test("the files the build wrote: the store in one of them, and in neither bundle", () => {
  const assets = join(dirs[0]!, "public", "assets");
  const holding = readdirSync(assets).filter((f) => f.endsWith(".js") && readFileSync(join(assets, f), "utf8").includes("one-store:"));
  expect(holding).toHaveLength(1);
  expect(holding[0]).toMatch(/^shared-[a-z0-9]+\.js$/);
  // without the line it is in two: the island's side and the entry's
  const other = join(dirs[1]!, "public", "assets");
  const twice = readdirSync(other).filter((f) => f.endsWith(".js") && readFileSync(join(other, f), "utf8").includes("one-store:"));
  expect(twice).toHaveLength(2);
  expect(twice.some((f) => f.startsWith("shared-"))).toBe(false);
});

test("without shared the two bundles hold a store each, and a click in one is not seen by the other", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`${apart}/`);
  const island = page.locator("#island");
  const entry = page.locator("#entry");
  await expect(entry).toHaveText("entry: 0");
  await expect(island).toHaveAttribute("data-instance", /.+/);
  expect(await island.getAttribute("data-instance")).not.toBe(await entry.getAttribute("data-instance"));
  await island.click();
  await expect(page.locator("#island-count")).toHaveText("1");
  await expect(entry).toHaveText("entry: 0");
  expect(errors).toEqual([]);
});

test("a page reads a data collection: JSON reduced by the schema, a YAML list, a reference followed", async ({ page }) => {
  const errors = watchErrors(page);
  const answer = await page.goto(`${shared}/benchmarks`);
  expect(answer!.status()).toBe(200);
  // newest first, by the collection's sort
  await expect(page.locator("#runs li")).toHaveCount(2);
  expect(await page.locator("#runs li").evaluateAll((items) => items.map((li) => li.getAttribute("data-run")))).toEqual(["run-2026-12-05", "run-2026-09-10"]);
  await expect(page.locator("#runs li").first()).toHaveText("borgo 41250 Grace Hopper");
  // a name with markup in it is text, as any value a loader returns is
  await expect(page.locator("#runs li").nth(1)).toHaveText("borgo 38000 Ada <Lovelace>");
  await expect(page.locator("#people")).toHaveText("2");
  // what the schema left out of a run is nowhere: not in the page, not in what the build kept
  const html = await (await page.request.get(`${shared}/benchmarks`)).text();
  expect(html).not.toContain("never reaches the page");
  expect(html).not.toContain("<Lovelace>");
  expect(readFileSync(join(dirs[0]!, ".borgo", "content.json"), "utf8")).not.toContain("never reaches the page");
  // a page with no island and no entry ships no script at all
  expect(html).not.toMatch(/<script[^>]+src=/);
  expect(errors).toEqual([]);
});

test("the data is not an address: nothing of data/ is served", async ({ request }) => {
  for (const path of ["/data/people.yaml", "/data/runs/run-2026-12-05.json", "/.borgo/content.json", "/content.ts"]) {
    expect((await request.get(`${shared}${path}`)).status(), path).toBe(404);
  }
});

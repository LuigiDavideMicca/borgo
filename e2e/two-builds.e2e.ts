import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// e2e/fixtures/two-builds, built twice, the second time with one rule changed:
// what the browser and the server say of a form, a tab that outlives a deploy,
// and a front started beside the render service of the other build
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_TWO_BUILDS_PORT ?? "3489";
const base = `http://127.0.0.1:${port}`;
const binary = process.platform === "win32" ? "api.exe" : "api";
const dirs: string[] = [];
let server: ChildProcess | null = null;
let log = "";

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", windowsHide: true, timeout: 200_000, env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  test.setTimeout(400_000);
  for (const max of [10, 5]) {
    const dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-two-builds-"));
    dirs.push(dir);
    cpSync(join(repo, "e2e", "fixtures", "two-builds"), dir, { recursive: true });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    const source = join(dir, "api", "orders.go");
    writeFileSync(source, readFileSync(source, "utf8").replace("max=10", `max=${max}`));
    run(["go", "mod", "tidy"], dir);
    run(["bun", cli, "build"], dir);
  }
});

const start = async (dir: string) => {
  log = join(tmpdir(), `borgo-two-builds-${process.pid}-${Date.now()}.log`);
  const out = openSync(log, "a");
  server = spawn("bun", [cli, "start"], {
    cwd: dir,
    windowsHide: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_METRICS: "1", PORT: port, SESSION_SECRET: "two-builds-secret-0123456789abcdef" },
  });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) return;
    } catch {}
    if (Date.now() > deadline) throw new Error("the app never answered:\n" + readFileSync(log, "utf8"));
    await new Promise((r) => setTimeout(r, 250));
  }
};
const stop = async () => {
  const ended = server;
  server = null;
  if (!ended?.pid) return;
  const gone = new Promise<void>((resolve) => (setTimeout(resolve, 15_000), ended.once("exit", () => resolve())));
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(ended.pid), "/T", "/F"], { windowsHide: true });
  else ended.kill("SIGINT");
  if (ended.exitCode === null) await gone;
};

// windows holds the files of a process for a moment after its end
const onceLetGo = async (change: () => void) => {
  for (let tries = 0; ; tries++) {
    try {
      return change();
    } catch (error) {
      if (tries === 60) throw error;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
};

test.afterAll(async () => {
  test.setTimeout(60_000);
  await stop();
  for (const dir of dirs) await onceLetGo(() => rmSync(dir, { recursive: true, force: true }));
});

const metric = async (name: string) => (await (await fetch(base + "/metrics")).text()).split("\n").filter((line) => line.startsWith(name));
const fill = async (page: Page, email: string, note: string) => {
  await page.fill("#email", email);
  await page.fill("#note", note);
  await page.click("button");
};
const built = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, ".borgo", file), "utf8")) as { bridge?: string };

test("the browser and the server say the same of a form, from one struct", async ({ page }) => {
  test.setTimeout(90_000);
  await start(dirs[0]!);
  await page.goto(base + "/");
  await expect(page.locator("#typing")).toHaveText("required");
  await page.fill("#email", "nobody");
  await expect(page.locator("#typing")).toHaveText("notEmail");
  await fill(page, "nobody", "<b>far too long</b>");
  const both = "email: Enter an email address. | lines[0].name: This field is required. | note: Use at most 10 characters.";
  for (const id of ["#here", "#there"]) await expect.poll(async () => (await page.locator(id).textContent())!.split(" | ").sort().join(" | ")).toBe(both);
  expect(await metric("borgo_validation_refusals_total")).toEqual(['borgo_validation_refusals_total{route="POST /api/orders"} 1']);
  // one build: nobody is behind
  expect(await metric("borgo_bridge_skew_total")).toEqual([]);
  // and /plain goes without a document
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("Plain");
  expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBe(1);
});

test("a tab of the build before is answered, counted, and loads its next page whole", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(base + "/");
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
  await stop();
  await start(dirs[1]!);
  await fill(page, "a@b.co", "seven c");
  // its rule still says ten, and the server five
  await expect(page.locator("#there")).toContainText("Use at most 5 characters.");
  await expect(page.locator("#here")).not.toContainText("note");
  expect(await metric("borgo_bridge_skew_total")).toEqual(['borgo_bridge_skew_total{route="POST /api/orders"} 1']);
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("Plain");
  expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBeUndefined();
});

test("a front beside the render service of the other build says so, and a deploy's moment is served", async () => {
  test.setTimeout(90_000);
  await stop();
  const [first, second] = dirs as [string, string];
  const [here, there] = [built(first, "api-routes.json").bridge, built(second, "build-output.json").bridge];
  expect(here).toMatch(/^[0-9a-f]{12}$/);
  expect(there).toMatch(/^[0-9a-f]{12}$/);
  await onceLetGo(() => copyFileSync(join(first, "dist", binary), join(second, "dist", binary)));
  await start(second);
  expect((await fetch(base + "/readyz")).status).toBe(200);
  expect(readFileSync(log, "utf8")).toContain(`from another build than this api (bridge ${here} here, ${there} there) [BORGO_E3126]`);
});

test("the rules are in the chunk of the page that asks for them, and in no other", () => {
  const assets = join(dirs[0]!, "public", "assets");
  const holding = readdirSync(assets).filter((name) => name.endsWith(".js") && /notEmail/.test(readFileSync(join(assets, name), "utf8")));
  const sizes = holding.map((name) => `${name} ${gzipSync(readFileSync(join(assets, name))).length}`);
  console.log(`the chunks with the rules in: ${sizes.join(", ")}`);
  expect(holding.every((name) => !name.startsWith("client-"))).toBe(true);
});

import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// e2e/fixtures/mutation: useMutation in a browser, through the go front, with
// a server that answers when this spec says so (GET /api/release). Copied into
// examples/tasks, where borgo-framework and react resolve; the directory is
// borgo-*, which the example's tsconfig and the typecheck gate leave out, and
// removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_MUTATION_PORT ?? "3479";
const apiPort = process.env.BORGO_E2E_MUTATION_API_PORT ?? "3979";
const base = `http://127.0.0.1:${port}`;
let dir = "";
let server: ChildProcess | null = null;

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

// one server and one list: a test at a time
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-mutation-"));
  cpSync(join(repo, "e2e", "fixtures", "mutation"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-mutation-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "mutation-e2e-secret-0123456789abcdef" },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(base + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the mutation app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  // tried again: on Windows a file of a process just killed stays held for a moment
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const ask = async (path: string) => {
  const answer = await fetch(base + path);
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
  return answer.json();
};
const release = (title: string, status = 200) => ask(`/api/release?title=${title}&status=${status}`);
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
const list = (page: Page) => page.locator("#list");
const add = async (page: Page, title: string) => {
  await page.fill("#title", title);
  await page.click("#add");
};

let told: Array<{ held: string | null; stale: string | null; csrf: boolean }> = [];
test.beforeEach(async ({ page }) => {
  await ask("/api/reset");
  told = [];
  page.on("response", (answer) => {
    const asked = answer.request();
    if (!answer.url().includes("/api/tasks") || asked.method() === "GET") return;
    const headers = asked.headers();
    told.push({ held: headers["x-borgo-held"] ?? null, stale: answer.headers()["x-borgo-stale"] ?? null, csrf: Boolean(headers["x-csrf-token"]) });
  });
  await page.goto(base + "/");
  await page.waitForLoadState("networkidle");
  await page.fill("#note", "kept");
});
// the document was not loaded again
const sameDocument = (page: Page) => expect(page.locator("#note")).toHaveValue("kept");

test("two calls answered in the other order: each stays on screen from the click on, and the server's order comes last", async ({ page }) => {
  await add(page, "a");
  await expect(list(page)).toHaveText("one,a");
  await add(page, "b");
  await expect(list(page)).toHaveText("one,a,b");
  await expect(page.locator("#state")).toHaveText("saving");
  const read = await page.locator("#read").textContent();
  await release("b");
  await expect(page.locator("#read")).not.toHaveText(read!);
  await expect(list(page)).toHaveText("one,b,a");
  await release("a");
  await expect(page.locator("#state")).toHaveText("saved");
  await expect(list(page)).toHaveText("one,b,a");
  const lists = await seen(page);
  expect(lists.slice(1).every((one) => one.includes("a"))).toBe(true);
  expect(lists.slice(lists.indexOf("one,a,b")).every((one) => one.includes("b"))).toBe(true);
  await sameDocument(page);
});

test("the first refused after the second succeeded: the first is taken back, with its field, and the second stays", async ({ page }) => {
  await add(page, "a");
  await add(page, "b");
  await release("b");
  await expect(list(page)).toHaveText("one,b,a");
  await release("a", 422);
  await expect(list(page)).toHaveText("one,b");
  await expect(page.locator("#field")).toHaveText("taken already");
  expect((await seen(page)).slice(2).every((one) => one.includes("b"))).toBe(true);
  await sameDocument(page);
});

test("a removal refused with a 409 puts back what it removed, and leaves the change beside it", async ({ page }) => {
  await add(page, "a");
  await page.click('[data-remove="one"]');
  await expect(list(page)).toHaveText("a");
  await release("one", 409);
  await expect(list(page)).toHaveText("one,a");
  await expect(page.locator("#error")).toContainText("409");
  await release("a");
  await expect(page.locator("#state")).toHaveText("saved");
  await expect(list(page)).toHaveText("one,a");
});

test("a button clicked twice sends one call", async ({ page }) => {
  await page.fill("#title", "a");
  await page.dblclick("#add");
  await release("a");
  await expect(page.locator("#state")).toHaveText("saved");
  await expect(list(page)).toHaveText("one,a");
  expect(await ask("/api/calls")).toBe(1);
});

test("abort takes the change back, and the call is not sent again", async ({ page }) => {
  await add(page, "a");
  await expect(list(page)).toHaveText("one,a");
  await expect.poll(() => ask("/api/calls")).toBe(1);
  await page.click("#stop");
  await expect(list(page)).toHaveText("one");
  await expect(page.locator("#error")).toHaveCount(0);
  expect(await ask("/api/calls")).toBe(1);
});

test("the page left while the call is on its way: the page it went to is read again, and the way back shows the server's list", async ({ page }) => {
  await ask("/api/tasks");
  await add(page, "a");
  await page.click("#to-archive");
  await expect(page.locator("h1")).toHaveText("Archive");
  await expect(page.locator("#kept")).toHaveText("one");
  await release("a");
  // it lists the tag, and was read before the answer
  await expect(page.locator("#kept")).toHaveText("one,a");
  await page.click("#to-board");
  await expect(list(page)).toHaveText("one,a");
  await sameDocument(page);
});

test("the server's kept copies with the tag are dropped and no other, and the browser is told positions alone", async ({ page }) => {
  const kept = async (path: string) => /<p id="read">(\d+)/.exec(await (await fetch(base + path)).text())![1];
  const [archive, calm] = [await kept("/archive"), await kept("/calm")];
  expect([await kept("/archive"), await kept("/calm")]).toEqual([archive, calm]);
  await add(page, "a");
  await release("a");
  await expect(page.locator("#state")).toHaveText("saved");
  expect(await kept("/archive")).not.toBe(archive);
  expect(await kept("/calm")).toBe(calm);
  expect(told).toEqual([{ held: "/", stale: "0", csrf: true }]);
  // nor is a tag anywhere in the document
  expect(await (await fetch(base + "/archive")).text()).not.toContain("tags");
});

test("a header that names other pages, or tags, invalidates nothing of its own", async () => {
  const stamp = async () => /<p id="read">(\d+)/.exec(await (await fetch(base + "/calm")).text())![1];
  const before = await stamp();
  const sent = fetch(base + "/api/tasks", { method: "POST", headers: { "Content-Type": "application/json", "X-Borgo-Held": "/calm weather tags:weather *", "X-Borgo-Stale": "*" }, body: '{"title":"x"}' });
  await release("x");
  const answer = await sent;
  expect(answer.status).toBe(200);
  // /calm does not list the tag; the three that are no page are said to be stale, and are nobody's
  expect(answer.headers.get("x-borgo-stale")).toBe("1 2 3");
  expect(await stamp()).toBe(before);
});

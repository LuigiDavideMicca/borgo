import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const done = spawnSync(args[0]!, args.slice(1), { windowsHide: true, cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
};

// another engine's than the project's: BORGO_E2E_MUTATION_BROWSER=firefox, or webkit
test.use({ browserName: (process.env.BORGO_E2E_MUTATION_BROWSER ?? "chromium") as "chromium" | "firefox" | "webkit" });
// one server and one list: a test at a time
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-mutation-"));
  cpSync(join(repo, "e2e", "fixtures", "mutation"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  await start();
});

const start = async () => {
  const log = openSync(join(tmpdir(), "borgo-mutation-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    windowsHide: true,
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
};
const stop = async () => {
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
};

test.afterAll(async () => {
  await stop();
  // tried again, here: on Windows the folder a process just killed ran in stays
  // held for a moment, and rmSync's own retries do not cover the folder itself
  for (let tries = 0; dir; tries++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch (error) {
      if (tries === 60) throw error;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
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
  // nor is a tag anywhere in the document, or in a file of the build
  expect(await (await fetch(base + "/archive")).text()).not.toContain("tags");
  expect(await (await fetch(base + "/notes/1")).text()).not.toContain("acme");
  const files = (readdirSync(join(dir, "public"), { recursive: true }) as string[]).filter((name) => name.endsWith(".js"));
  expect(files.length).toBeGreaterThan(5);
  for (const name of files) expect(readFileSync(join(dir, "public", name), "utf8"), name).not.toMatch(/acme-secret|"weather"/);
});

test("a change made on one record is not shown on the next one", async ({ page }) => {
  await page.goto(base + "/notes/1");
  await page.click("#save");
  await expect(page.locator("#note-title")).toHaveText("edited");
  await page.click("#next");
  await expect(page.locator("h1")).toHaveText("Note 2");
  await expect(page.locator("#note-title")).toHaveText("title of 2");
  await release("edited");
  await expect(page.locator("#note-title")).toHaveText("title of 2");
});

test("a page that cannot be read again stays, with what is typed in it, and is read when it can be", async ({ page }) => {
  await add(page, "a");
  await expect(list(page)).toHaveText("one,a");
  await ask("/api/down?is=true");
  const answered = page.waitForResponse((answer) => answer.url().includes("__borgo=props"));
  await release("a", 500);
  expect((await answered).status()).toBe(500);
  await expect(list(page)).toHaveText("one");
  await expect(page.locator("#error")).toContainText("500");
  await sameDocument(page);
  await ask("/api/down?is=false");
  await add(page, "b");
  await release("b");
  await expect(page.locator("#state")).toHaveText("saved");
  await expect(list(page)).toHaveText("one,b");
  await sameDocument(page);
});

// the document is another one than it was when it was marked
const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { __same: boolean }).__same = true));
const marked = (page: Page) => page.evaluate(() => Boolean((window as unknown as { __same?: boolean }).__same)).catch(() => false);

test("a page of islands is loaded again once no call is out: none is cut off", async ({ page }) => {
  await page.goto(base + "/isle");
  await page.waitForLoadState("networkidle");
  await mark(page);
  const failed: string[] = [];
  page.on("requestfailed", (request) => failed.push(request.url()));
  await page.click("#add-a");
  await page.click("#add-b");
  await expect(list(page)).toHaveText("one,a,b");
  await release("a");
  await page.waitForTimeout(500);
  expect(await marked(page)).toBe(true);
  await release("b");
  // the document is another one, and has what both stored
  await expect.poll(() => marked(page)).toBe(false);
  await expect(list(page)).toHaveText("one,a,b");
  expect(await ask("/api/tasks")).toEqual(["one", "a", "b"]);
  expect(failed.filter((url) => url.includes("/api/"))).toEqual([]);
});

test("what is typed beside an island is not lost to the reload, which comes once it is gone", async ({ page }) => {
  await page.goto(base + "/isle");
  await page.waitForLoadState("networkidle");
  await mark(page);
  await page.fill("#note", "typed");
  await page.click("#add-a");
  await release("a");
  await page.waitForTimeout(1000);
  expect(await marked(page)).toBe(true);
  await expect(page.locator("#note")).toHaveValue("typed");
  // the change is on screen meanwhile
  await expect(list(page)).toHaveText("one,a");
  // emptied, and the visitor is still in it
  await page.fill("#note", "");
  await page.waitForTimeout(600);
  expect(await marked(page)).toBe(true);
  await page.locator("#note").blur();
  await expect.poll(() => marked(page)).toBe(false);
  await expect(list(page)).toHaveText("one,a");
});

test("a page that forgot its tags is read again all the same", async ({ page }) => {
  await page.goto(base + "/isle-untagged");
  await page.waitForLoadState("networkidle");
  await mark(page);
  await page.click("#add-a");
  await release("a");
  await expect.poll(() => marked(page)).toBe(false);
  await expect(list(page)).toHaveText("one,a");
  expect(told).toEqual([{ held: "=/isle-untagged", stale: "-", csrf: true }]);
});

test("a page that listens to Push: the reading of the event lands after the answer and before the answer's own, which is the one that stays", async ({ page }) => {
  // the readings of the page wait here, and are let through one at a time
  const reads: Array<() => Promise<void>> = [];
  await page.goto(base + "/live");
  await expect(page.locator("body")).toHaveAttribute("data-live", "open");
  await page.route(/\/live\?__borgo=props/, async (route) => {
    const answer = await route.fetch();
    await new Promise<void>((resolve) => reads.push(async () => resolve()));
    await route.fulfill({ response: answer });
  });
  await expect(page.locator("#number")).toHaveText("1");
  await page.click("#push");
  // the event's, asked for while the call has no answer
  await expect.poll(() => reads.length).toBe(1);
  await expect(page.locator("#number")).toHaveText("2");
  await release("p");
  await expect.poll(() => reads.length).toBe(2);
  await reads[0]!();
  // now + 1 over the list that has it already
  await expect(page.locator("#number")).toHaveText("3");
  await reads[1]!();
  await expect(page.locator("#number")).toHaveText("2");
  await expect(page.locator("#state")).toHaveText("at rest");
});

test("the list under a modal is read again with it, and the modal stays open", async ({ page }) => {
  await page.goto(base + "/pics");
  await page.waitForLoadState("networkidle");
  await page.fill("#note", "kept");
  await page.click("#open");
  await page.click("#modal-add");
  await release("m");
  await expect(page.locator("#pics")).toHaveText("one,m");
  await expect(page.locator("#modal")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/pics/1");
  await page.goBack();
  await expect(page.locator("#modal")).toHaveCount(0);
  await expect(page.locator("#pics")).toHaveText("one,m");
  await sameDocument(page);
});

test("an accepted number is not shown old for a moment when a modal opens over it", async ({ page }) => {
  await page.goto(base + "/pics");
  await page.waitForLoadState("networkidle");
  await page.click("#like");
  await expect(page.locator("#number")).toHaveText("2");
  await page.waitForTimeout(200);
  await page.click("#open");
  await expect(page.locator("#modal")).toBeVisible();
  await expect(page.locator("#number")).toHaveText("2");
  expect(await page.evaluate(() => (window as unknown as { __numbers: string[] }).__numbers)).toEqual(["1", "2"]);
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

test("a tab open across a deploy: it is loaded after a mutation, and not while something is typed in it", async ({ page }) => {
  test.setTimeout(180_000);
  // as somebody writes beside the list, in a box of the app's own too
  await page.evaluate(() => document.querySelector("main")!.insertAdjacentHTML("beforeend", '<div id="editor" contenteditable></div>'));
  await mark(page);
  await stop();
  const file = join(dir, "pages", "index.tsx");
  writeFileSync(file, readFileSync(file, "utf8").replace("<h1>", "<h1>Deployed "));
  run(["bun", cli, "build"], dir);
  await start();
  await ask("/api/reset");
  await add(page, "a");
  await release("a");
  await expect(page.locator("#state")).toHaveText("saved");
  await page.waitForTimeout(800);
  expect(await marked(page)).toBe(true);
  await sameDocument(page);
  await expect(list(page)).toHaveText("one,a");
  await page.click("#editor");
  await page.keyboard.type("x");
  await page.fill("#note", "");
  await page.fill("#title", "");
  await page.click("h1");
  await page.waitForTimeout(600);
  // out of the box, and what was written in it is there
  expect(await marked(page)).toBe(true);
  await page.click("#editor");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(600);
  // empty, and still in it
  expect(await marked(page)).toBe(true);
  await page.locator("#editor").blur();
  await expect.poll(() => marked(page)).toBe(false);
  await expect(page.locator("h1")).toContainText("Deployed");
  await expect(list(page)).toHaveText("one,a");
});

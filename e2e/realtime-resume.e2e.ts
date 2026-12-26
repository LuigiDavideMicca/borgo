import { expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// e2e/fixtures/realtime-resume: a kept topic in a browser whose connection is
// cut. The browser reaches the app through a relay of bytes this spec owns,
// so "the network went away" is a thing the spec does: every connection
// through it is destroyed and new ones are refused until it is let back.
// What the app is asked directly - to push, to remove a member - goes to its
// own port, which the cut does not touch.
//
// Copied into examples/tasks, where borgo-framework and react resolve; the
// directory is borgo-*, which the example's tsconfig and the typecheck gate
// leave out, and removed afterwards
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_RESUME_PORT ?? "3489";
const apiPort = process.env.BORGO_E2E_RESUME_API_PORT ?? "3990";
const throughPort = process.env.BORGO_E2E_RESUME_RELAY_PORT ?? "3490";
const app = `http://127.0.0.1:${port}`;
const through = `http://127.0.0.1:${throughPort}`;
let dir = "";
let server: ChildProcess | null = null;
let relay: Server | null = null;
let cut = false;
const held = new Set<Socket>();

const run = (args: string[], cwd: string) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", env: { ...process.env, BORGO_HOST: "127.0.0.1" } });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};

// the network between the browser and the app goes away, and comes back
const cutTheLine = () => {
  cut = true;
  for (const socket of held) socket.destroy();
};
const mendTheLine = () => {
  cut = false;
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-resume-"));
  cpSync(join(repo, "e2e", "fixtures", "realtime-resume"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  run(["go", "mod", "tidy"], dir);
  run(["bun", cli, "build"], dir);
  const log = openSync(join(tmpdir(), "borgo-resume-e2e.log"), "a");
  server = spawn("bun", [cli, "start"], {
    cwd: dir,
    stdio: ["ignore", log, log],
    env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: apiPort, SESSION_SECRET: "resume-e2e-secret-0123456789abcdef" },
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      if ((await fetch(app + "/")).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("the resume app never answered");
    await new Promise((r) => setTimeout(r, 500));
  }
  relay = createServer((from) => {
    if (cut) return void from.destroy();
    const to = createConnection({ host: "127.0.0.1", port: Number(port) });
    for (const socket of [from, to]) {
      held.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => held.delete(socket));
    }
    from.on("close", () => to.destroy());
    to.on("close", () => from.destroy());
    from.pipe(to);
    to.pipe(from);
  });
  await new Promise<void>((resolve) => relay!.listen(Number(throughPort), "127.0.0.1", resolve));
});

test.afterAll(async () => {
  cutTheLine();
  await new Promise<void>((resolve) => (relay ? relay.close(() => resolve()) : resolve()));
  if (server?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
    else server.kill("SIGINT");
    if (server.exitCode === null) await new Promise<void>((resolve) => (setTimeout(resolve, 15_000), server!.once("exit", () => resolve())));
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test.beforeEach(() => mendTheLine());

// asked on the app's own port: the cut is between the browser and the app
const ask = async (path: string) => {
  const answer = await fetch(app + path);
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
  return answer.json();
};
const push = (n: number) => ask(`/api/push?n=${n}`) as Promise<{ from: number; to: number }>;
const said = (page: Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said.slice());
const messages = (lines: string[]) => lines.filter((line) => line.startsWith("message:"));
const opens = (lines: string[]) => lines.filter((line) => line.startsWith("open:"));
const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, at) => `message:${from + at}`);

// signed in as the account, a member of the room, with the subscription open
const enter = async (page: Page, user: string) => {
  await page.goto(`${through}/api/login?user=${user}`);
  await page.goto(through + "/");
  await expect.poll(() => said(page), { timeout: 15_000 }).toEqual(["open:false:false"]);
};

test("a browser that was cut off is sent what it missed, once and in order, before anything new", async ({ page }) => {
  await enter(page, "ada");
  const first = await push(3);
  await expect.poll(async () => messages(await said(page))).toEqual(numbered(first.from, first.to));

  cutTheLine();
  const missed = await push(4);
  // long enough for the page to have dialled into the cut at least once
  await page.waitForTimeout(1_500);
  expect(messages(await said(page))).toEqual(numbered(first.from, first.to));
  mendTheLine();

  await expect.poll(async () => opens(await said(page)), { timeout: 30_000 }).toEqual(["open:false:false", "open:true:true"]);
  const after = await push(2);
  await expect.poll(async () => messages(await said(page))).toEqual(numbered(first.from, after.to));
  // the gap whole and in order before the open that says so, the new after it
  expect(await said(page)).toEqual([
    "open:false:false",
    ...numbered(first.from, first.to),
    ...numbered(missed.from, missed.to),
    "open:true:true",
    ...numbered(after.from, after.to),
  ]);

  // a second cut, with nothing pushed in it: recovered, and nothing twice
  cutTheLine();
  await page.waitForTimeout(1_000);
  mendTheLine();
  await expect.poll(async () => opens(await said(page)), { timeout: 30_000 }).toHaveLength(3);
  const last = await push(1);
  await expect.poll(async () => messages(await said(page))).toEqual(numbered(first.from, last.to));
  expect(opens(await said(page))).toEqual(["open:false:false", "open:true:true", "open:true:true"]);
});

test("an account taken out of the room is sent nothing more, and let back in starts from the present", async ({ page }) => {
  await enter(page, "cy");
  const first = await push(2);
  await expect.poll(async () => messages(await said(page))).toEqual(numbered(first.from, first.to));

  // ForgetReaders closes its socket; the page dials again and is refused
  await ask("/api/remove?user=cy");
  const unseen = await push(3);
  await page.waitForTimeout(6_000);
  expect(await said(page)).toEqual(["open:false:false", ...numbered(first.from, first.to)]);

  // a member again: what was pushed while it was out is not replayed
  await ask("/api/admit?user=cy");
  await expect.poll(async () => opens(await said(page)), { timeout: 45_000 }).toEqual(["open:false:false", "open:true:false"]);
  const after = await push(2);
  await expect.poll(async () => messages(await said(page))).toEqual([...numbered(first.from, first.to), ...numbered(after.from, after.to)]);
  const all = await said(page);
  for (const line of numbered(unseen.from, unseen.to)) expect(all).not.toContain(line);
});

test("a page whose reader changed without a reload is replayed nothing of the reader before; resubscribe() dials again at once", async ({ page }) => {
  await enter(page, "dee");
  const first = await push(2);
  await expect.poll(async () => messages(await said(page))).toEqual(numbered(first.from, first.to));

  // another account signs in on the page that holds dee's position and token
  // (the cookie is asked on the app's own port: a cookie is of a host, not of a port)
  cutTheLine();
  expect((await page.request.get(`${app}/api/login?user=eve`)).ok()).toBe(true);
  const gap = await push(3);
  mendTheLine();
  await expect.poll(async () => opens(await said(page)), { timeout: 30_000 }).toEqual(["open:false:false", "open:true:false"]);
  await page.waitForTimeout(500);
  const all = await said(page);
  for (const line of numbered(gap.from, gap.to)) expect(all).not.toContain(line);

  // resubscribe(): forgets where it stood, dials now, and is told to refetch
  await page.evaluate(() => (window as unknown as { __resubscribe: () => void }).__resubscribe());
  await expect.poll(async () => opens(await said(page)), { timeout: 15_000 }).toEqual(["open:false:false", "open:true:false", "open:true:false"]);
  const after = await push(1);
  await expect.poll(async () => messages(await said(page))).toEqual([...numbered(first.from, first.to), ...numbered(after.from, after.to)]);
});

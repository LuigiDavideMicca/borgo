import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

// a `borgo dev` of its own on a copy of a fixture, on ports nobody holds: for
// a spec that edits the files of an app with a page of it open
const repo = process.cwd();

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

export type DevSession = {
  dir: string;
  port: number;
  base: string;
  said: () => string;
  edit: (file: string, from: string | RegExp, to: string) => void;
  // the session ended, and another on the same folder and the same ports
  restart: () => Promise<void>;
  stop: () => void;
};

export async function startDev(fixture: string, env: Record<string, string> = {}, prepare: (dir: string) => void = () => {}, flags: string[] = []): Promise<DevSession> {
  // under examples/tasks, as the other fixtures are run: its node_modules is the nearest
  const dir = mkdtempSync(join(repo, "examples", "tasks", `borgo-${fixture}-`));
  cpSync(join(repo, "e2e", "fixtures", fixture), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  const tidy = spawnSync("go", ["mod", "tidy"], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  if (tidy.status !== 0) throw new Error(`go mod tidy failed:\n${tidy.stdout}\n${tidy.stderr}`);
  prepare(dir);
  const [port, apiPort, renderPort] = [await freePort(), await freePort(), await freePort()];
  const base = `http://127.0.0.1:${port}`;
  let said = "";
  const run = (): ChildProcess => {
  const child = spawn("bun", [join(repo, "packages", "borgo", "src", "cli.ts"), "dev", ...flags], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), NO_COLOR: "1", ...env },
  });
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk) => (said += chunk));
    return child;
  };
  let server = run();
  const end = () => {
    if (!server.pid) return;
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
  };
  // the process first, its files after: a watcher still alive would rebuild what is being removed
  const stop = () => {
    end();
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"], { windowsHide: true });
      }
    }
  };
  const answers = async () => {
    const deadline = Date.now() + 120_000;
    for (;;) {
      try {
        if ((await fetch(base + "/", { signal: AbortSignal.timeout(2_000) })).status < 500) break;
      } catch {}
      if (Date.now() > deadline) {
        stop();
        throw new Error(`borgo dev never answered on ${fixture}:\n${said.slice(0, 3000)}\n...\n${said.slice(-1000)}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    // the second of quiet after a start, in which the watcher takes nothing for an edit
    await new Promise((r) => setTimeout(r, 1_500));
  };
  await answers();
  const restart = async () => {
    end();
    await expect.poll(() => fetch(base + "/", { signal: AbortSignal.timeout(1_000) }).then(() => "answers", () => "gone"), { timeout: 20_000 }).toBe("gone");
    server = run();
    await answers();
  };
  const edit = (file: string, from: string | RegExp, to: string) => {
    const path = join(dir, file);
    const before = readFileSync(path, "utf8");
    const after = before.replace(from, to);
    if (after === before) throw new Error(`${file} does not hold ${from}`);
    writeFileSync(path, after);
  };
  return { dir, port, base, said: () => said, edit, restart, stop };
}

// a page whose channel is open, marked: a page load takes the mark away
export async function openMarked(page: Page, url: string, ready = "main[data-ready=yes]") {
  await page.goto(url);
  await page.locator(ready).waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => (window as unknown as { __borgoDevConnected?: boolean }).__borgoDevConnected, undefined, { timeout: 30_000 });
  await page.evaluate(() => ((window as unknown as { __stayed: boolean }).__stayed = true));
}
export const stayed = (page: Page) => page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed === true).catch(() => false);
export const expectStayed = async (page: Page) => expect(await stayed(page), "the page was loaded again").toBe(true);

// the bar's shadow root is closed, so that a test of an app never finds it: a
// test of the bar itself has every root opened before the page runs
export const openRoots = (page: Page) =>
  page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: "open" });
    };
  });

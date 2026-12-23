import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// BORGO_RENDER_PROCESSES: the example app with three render services behind
// one front. What a page does must not depend on which of them rendered it
const appDir = join(process.cwd(), "examples", "tasks");
const cli = join(process.cwd(), "packages", "borgo", "src", "cli.ts");
const key = "render-processes-e2e-key-0123456789abcdef";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

type App = { child: ChildProcess; base: string; log: () => string; exited: Promise<number | null> };
const apps: ChildProcess[] = [];
const dirs: string[] = [];

async function start(env: Record<string, string>): Promise<App> {
  const dir = mkdtempSync(join(tmpdir(), "borgo-processes-"));
  dirs.push(dir);
  const port = await freePort();
  // both names set, or start runs itself again and this pid is not the supervisor's
  const child = spawn("bun", [cli, "start"], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BUN_CONFIG_MAX_HTTP_REQUESTS: "16384",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      API_PORT: String(await freePort()),
      DB_PATH: join(dir, "app.db"),
      BORGO_CACHE_DIR: join(dir, "html"),
      BORGO_INTERNAL_KEY: key,
      // what the e2e build froze into the bundle
      BORGO_PUBLIC_APP_NAME: "tasks-e2e",
      ...env,
    },
  });
  apps.push(child);
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(1_000) })).ok) break;
    } catch {}
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`the app never became ready:\n${out.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return { child, base, log: () => out, exited };
}

// the processes started by a pid, by what their command line names
function childrenOf(pid: number, naming: string): number[] {
  if (process.platform === "win32") {
    const script = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | Where-Object { $_.CommandLine -match '${naming}' } | ForEach-Object { $_.ProcessId }`;
    return spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).stdout.trim().split(/\s+/).filter(Boolean).map(Number);
  }
  return spawnSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((m) => m && Number(m[2]) === pid && m[3]!.includes(naming))
    .map((m) => Number(m![1]));
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  for (const child of apps) child.kill("SIGKILL");
  // the front notices its supervisor is gone within two seconds, and holds
  // the database until then
  for (const dir of dirs) {
    await expect
      .poll(
        () => {
          try {
            rmSync(dir, { recursive: true, force: true });
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 10_000 },
      )
      .toBe(true);
  }
});

test("three render processes answer as one, and one that dies takes the app with it", async ({ page }) => {
  const app = await start({ BORGO_RENDER_PROCESSES: "3" });
  expect(app.log()).toContain("and 2 more");
  const renders = childrenOf(app.child.pid!, "render-process");
  expect(renders).toHaveLength(2);

  // many at once, so every process renders some of them
  const bodies = await Promise.all(Array.from({ length: 24 }, async () => (await fetch(`${app.base}/hydration`)).status));
  expect(new Set(bodies)).toEqual(new Set([200]));

  // a page from one and the next one's props from another: still one visit
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${app.base}/`);
  await page.waitForTimeout(300);
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
  for (const path of ["/slow", "/hydration", "/slow", "/hydration"]) {
    await page.locator(`nav a[href="${path}"]`).first().dispatchEvent("click");
    await expect(page).toHaveURL(app.base + path);
  }
  expect(await page.evaluate(() => (window as unknown as { kept?: number }).kept)).toBe(1);
  expect(errors).toEqual([]);

  process.kill(renders[0]!, "SIGKILL");
  expect(await app.exited).not.toBe(0);
  expect(app.log()).toContain("a render process exited");
  await expect.poll(() => alive(renders[1]!), { timeout: 10_000 }).toBe(false);
});

test("a killed supervisor leaves no render process behind", async () => {
  const app = await start({ BORGO_RENDER_PROCESSES: "2" });
  const [render] = childrenOf(app.child.pid!, "render-process");
  expect(render).toBeTruthy();
  app.child.kill("SIGKILL");
  await app.exited;
  await expect.poll(() => alive(render!), { timeout: 10_000 }).toBe(false);
});

// the front reads a new stamp as a restart and asks for the route table
// again: with a stamp each, that was at every other page
test("the other processes answer under the first one's boot stamp", async () => {
  const port = await freePort();
  const child = spawn("bun", [join(process.cwd(), "packages", "borgo", "src", "render-process.ts")], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      BORGO_RENDER: "1",
      BORGO_RENDER_PORT: String(port),
      BORGO_INTERNAL_KEY: key,
      BORGO_RENDER_BOOT: "1234567890123",
      BORGO_PARENT_PID: String(process.pid),
    },
  });
  apps.push(child);
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  let stamp: string | null = null;
  await expect
    .poll(
      async () => {
        try {
          stamp = (await fetch(`http://127.0.0.1:${port}/about`, { headers: { "X-Borgo-Internal": key } })).headers.get("x-borgo-boot");
        } catch {}
        return stamp;
      },
      { timeout: 30_000 },
    )
    .toBe("1234567890123");
  // the boot's lines are the first process's to print
  expect(out).not.toContain("ready in");
});

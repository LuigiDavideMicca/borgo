import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrated } from "./page";

// a tab that was open when `borgo reload` moved the server to another build:
// what it holds goes on, code it had not asked for yet is still there, and its
// next navigation is a whole load of the new build
const repo = process.cwd();
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
const port = process.env.BORGO_E2E_RELOAD_PORT ?? "3517";
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: port, API_PORT: String(Number(port) + 500), SESSION_SECRET: "reload-secret-0123456789abcdef0123" };
let dir = "";
let server: ChildProcess | null = null;
let log = "";

const run = (args: string[]) => {
  const done = spawnSync(args[0]!, args.slice(1), { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 200_000, env });
  if (done.status !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};
const word = (is: string) => {
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(join(dir, "lib", "word.ts"), `export const WORD = "${is}";\n`);
  writeFileSync(join(dir, "lib", "late.ts"), `export const LATE = "late ${is}";\n`);
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  dir = mkdtempSync(join(repo, "examples", "tasks", "borgo-reload-e2e-"));
  cpSync(join(repo, "e2e", "fixtures", "two-builds"), dir, { recursive: true });
  copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
  writeFileSync(
    join(dir, "pages", "index.tsx"),
    `import { useState } from "react";
import { WORD } from "../lib/word";
export const loader = async () => ({ word: WORD });
export default ({ word }: { word: string }) => {
  const [late, setLate] = useState("");
  return (
    <main>
      <h1>{WORD} {word}</h1>
      <button onClick={async () => setLate((await import("../lib/late")).LATE)}>late</button>
      <p id="late">{late}</p>
      <a href="/plain">plain</a>
    </main>
  );
};
`,
  );
  writeFileSync(
    join(dir, "pages", "plain.tsx"),
    `import { WORD } from "../lib/word";
export const loader = async () => ({ word: WORD });
export default ({ word }: { word: string }) => <main><h1>Plain {WORD} {word}</h1><a href="/">back</a></main>;
`,
  );
  word("alpha");
  run(["go", "mod", "tidy"]);
  run(["bun", cli, "build"]);
  log = join(tmpdir(), `borgo-reload-${process.pid}.log`);
  const out = openSync(log, "a");
  server = spawn("bun", [cli, "start"], { cwd: dir, windowsHide: true, stdio: ["ignore", out, out], env });
  await expect.poll(async () => existsSync(join(dir, ".borgo", "control")) && (await fetch(base + "/readyz").then((r) => r.status, () => 0)), { timeout: 60_000 }).toBe(200);
});

test.afterAll(async () => {
  if (server?.pid) {
    const gone = new Promise((resolve) => server!.once("exit", resolve));
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { windowsHide: true });
    else server.kill("SIGINT");
    await gone;
  }
  // windows holds the files of a process for a moment after its end
  await expect.poll(() => { try { return rmSync(dir, { recursive: true, force: true }), true; } catch { return false; } }, { timeout: 20_000 }).toBe(true);
});

test("a tab of the build before goes on, and its next page is the new build's, whole", async ({ page }) => {
  test.setTimeout(120_000);
  const wrong: string[] = [];
  page.on("pageerror", (error) => wrong.push(String(error)));
  page.on("console", (message) => message.type() === "error" && wrong.push(message.text()));
  page.on("response", (response) => response.status() >= 400 && !response.url().endsWith("favicon.ico") && wrong.push(`${response.status()} ${response.url()}`));
  await page.goto(base + "/");
  await expect(page.locator("h1")).toHaveText("alpha alpha");
  // hydrated, and a navigation within one build keeps the document
  await hydrated(page);
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("Plain alpha alpha");
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("alpha alpha");
  const kept = () => page.evaluate(() => (window as unknown as { kept?: number }).kept);
  expect(await kept()).toBe(1);

  word("bravo");
  run(["bun", cli, "build"]);
  expect(run(["bun", cli, "reload"])).toContain("serving build");

  // code of its own build, asked for only now
  await page.click("button");
  await expect(page.locator("#late")).toHaveText("late alpha");
  expect(await kept()).toBe(1);
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("Plain bravo bravo");
  expect(await kept()).toBeUndefined();
  // and from there on it is a tab like any other
  await page.evaluate(() => ((window as unknown as { kept: number }).kept = 2));
  await page.click("a");
  await expect(page.locator("h1")).toHaveText("bravo bravo");
  expect(await kept()).toBe(2);
  expect(wrong).toEqual([]);
  expect(readFileSync(log, "utf8")).toContain("reload: serving build");
});

// An app written, built and served as it is deployed - `borgo build`, then the Go front and the render service of `borgo
// start`, on 127.0.0.1 - beside examples/tasks, for its node_modules
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { freePorts } from "../src/util";

const REPO = join(import.meta.dir, "../../..");
const HOST = join(REPO, "examples/tasks");
const CLI = join(import.meta.dir, "../src/cli.ts");
export const canServe = existsSync(join(HOST, "node_modules/react"));

export type ServedApp = { dir: string; base: string; said: () => string; read: (file: string) => string; stop: () => Promise<void> };

export async function writeApp(files: Record<string, string>, env: Record<string, string | undefined>) {
  const dir = mkdtempSync(join(HOST, "borgo-served-"));
  cpSync(join(HOST, "index.html"), join(dir, "index.html"));
  for (const file of ["go.mod", "main.go"]) cpSync(join(REPO, "e2e/fixtures/authz-doors", file), join(dir, file));
  cpSync(join(REPO, "go.sum"), join(dir, "go.sum"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_SSR: undefined, BORGO_STATIC: undefined, SESSION_SECRET: "served-app-secret-0123456789abcdef0123", DOORS_LOG: join(dir, "doors.log"), ...env };
  writeFileSync(join(dir, "doors.log"), "");
  const run = async (cmd: string[], timeout: number) => {
    const proc = Bun.spawn(cmd, { cwd: dir, env: all, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout, windowsHide: true });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`${cmd.join(" ")} failed:\n${out}\n${err}`);
    return out + err;
  };
  return { dir, env: all, run };
}
export async function removeApp(dir: string) {
  // Windows lets go of a file a moment after its process ends
  for (let i = 0; existsSync(dir) && i < 40; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      await Bun.sleep(250);
    }
  }
}
export async function buildApp(files: Record<string, string>, env: Record<string, string | undefined>) {
  const app = await writeApp(files, env);
  try {
    await app.run(["go", "mod", "tidy"], 120_000);
    await app.run([process.execPath, CLI, "build"], 240_000);
    return app;
  } catch (error) {
    await removeApp(app.dir);
    throw error;
  }
}
export async function startApp(app: { dir: string; env: Record<string, string | undefined> }, more: Record<string, string | undefined> = {}, args: string[] = [], command: "start" | "dev" = "start"): Promise<ServedApp> {
  const [port, apiPort] = await freePorts(2);
  const out = join(app.dir, `server-${port}.log`);
  // 127.0.0.1 whatever the caller hands over: on every interface Windows asks the person at the screen about each new api.exe
  const proc = Bun.spawn([process.execPath, CLI, command, ...args], { cwd: app.dir, env: { ...app.env, ...more, PORT: String(port), API_PORT: String(apiPort), BORGO_HOST: "127.0.0.1" }, stdin: "ignore", stdout: Bun.file(out), stderr: Bun.file(`${out}.err`), windowsHide: true });
  const read = (file: string) => (existsSync(join(app.dir, file)) ? readFileSync(join(app.dir, file), "utf8") : "");
  const said = () => [out, `${out}.err`].map((file) => (existsSync(file) ? readFileSync(file, "utf8") : "")).join("\n");
  const stop = async () => {
    // `borgo start` is the parent of the front and of the render service
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
    else proc.kill("SIGINT");
    await Promise.race([proc.exited, Bun.sleep(15_000)]);
  };
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(5_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline || proc.exitCode !== null) {
      await stop();
      throw new Error(`the app never answered:\n${said()}`);
    }
    await Bun.sleep(150);
  }
  return { dir: app.dir, base, said, read, stop };
}

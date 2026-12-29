import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Subprocess } from "bun";
import { freePorts } from "../src/util";

// above the sum of the waits of the longest test, a cold go build included:
// a test cut by its own timeout while every wait is within its budget says nothing
setDefaultTimeout(900_000);

const repo = join(import.meta.dir, "..", "..", "..");
const cli = join(repo, "packages", "borgo", "src", "cli.ts");
// the version borgo itself requires, so the sums copied below always cover it
const xImage = /golang\.org\/x\/image (v\S+)/.exec(readFileSync(join(repo, "go.mod"), "utf8"))![1];

// a one-page app beside the example's dependencies: what borgo dev runs is
// the real go build, the real api and the real render service
function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-dev-env-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "go.mod"),
    ["module devenv", "", "go 1.27.5", "", "require github.com/LuigiDavideMicca/borgo/v2 v2.0.0", "", `require golang.org/x/image ${xImage} // indirect`, "", `replace github.com/LuigiDavideMicca/borgo/v2 => ${repo.replaceAll("\\", "/")}`, ""].join("\n"),
  );
  // the module's own sums: borgo requires golang.org/x/image since 1.4
  writeFileSync(join(dir, "go.sum"), readFileSync(join(repo, "go.sum")));
  writeFileSync(join(dir, "main.go"), 'package main\n\nimport "github.com/LuigiDavideMicca/borgo/v2"\n\nfunc main() { borgo.Serve() }\n');
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "devenv", private: true, type: "module" }));
  writeFileSync(
    join(dir, "index.html"),
    '<!DOCTYPE html><html><head><link rel="stylesheet" href="/assets/style.css" /></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>',
  );
  writeFileSync(join(dir, "style.scss"), "body { margin: 0; }\n");
  mkdirSync(join(dir, "pages"));
  writeFileSync(join(dir, "pages", "index.tsx"), "export default function Home() { return <h1>env fixed</h1>; }\n");
  writeFileSync(join(dir, ".gitignore"), ".env\nnode_modules\n");
  // each to where the example resolves it, really: its links are relative,
  // and read through a link of their own they would point into the temp dir
  mkdirSync(join(dir, "node_modules"));
  for (const name of ["react", "react-dom", "borgo-framework"]) {
    const resolved = realpathSync(dirname(Bun.resolveSync(`${name}/package.json`, join(repo, "examples", "tasks"))));
    symlinkSync(resolved, join(dir, "node_modules", name), "junction");
  }
  return dir;
}

const procs: Subprocess[] = [];
const dirs: string[] = [];
afterAll(async () => {
  for (const proc of procs) {
    proc.kill();
    await proc.exited;
  }
  // windows lets go of the folder of an ended process a moment after the process
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function session(dir: string, ports: [string, string, string]) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("BORGO_")) env[k] = v;
  const proc = Bun.spawn([process.execPath, cli, "dev"], {
    cwd: dir,
    env: { ...env, PORT: ports[0], API_PORT: ports[1], BORGO_RENDER_PORT: ports[2], BORGO_HOST: "127.0.0.1", NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  const s = { output: "", waitFor: async (_what: RegExp, _ms: number) => {} };
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) s.output += decoder.decode(chunk);
  };
  void read(proc.stdout as ReadableStream<Uint8Array>);
  void read(proc.stderr as ReadableStream<Uint8Array>);
  s.waitFor = async (what: RegExp, ms: number) => {
    const deadline = Date.now() + ms;
    while (!what.test(s.output)) {
      if (Date.now() > deadline) throw new Error(`borgo dev never printed ${what}; it printed:\n${s.output}`);
      if (proc.exitCode !== null) throw new Error(`borgo dev exited (${proc.exitCode}):\n${s.output}`);
      await Bun.sleep(100);
    }
  };
  return s;
}

// borgo dev arms its watcher once the first boot has settled, which is the
// moment the refusal is printed: a save made at once, as a test makes it, can
// land before the watcher and be missed - a person is never that quick. Saved
// again until borgo dev says it saw the file, so the test waits on what the dev
// loop does with a save, not on a race to its first one
async function save(s: ReturnType<typeof session>, path: string, text: string, ms = 60_000) {
  const name = path.replaceAll("\\", "/").split("/").at(-1)!;
  const seen = () => s.output.split(`${name} changed, rebuilding`).length - 1;
  const before = seen();
  const deadline = Date.now() + ms;
  for (;;) {
    writeFileSync(path, text);
    const again = Date.now() + 3_000;
    while (seen() === before && Date.now() < again) await Bun.sleep(100);
    if (seen() > before) return;
    if (Date.now() > deadline) throw new Error(`borgo dev never saw ${name} change; it printed:\n${s.output}`);
  }
}

test("borgo dev says the app is not running while the environment refuses the api, and starts it once .env is fixed", async () => {
  const dir = fixture();
  const [port, apiPort, renderPort] = (await freePorts(3)).map(String) as [string, string, string];
  writeFileSync(join(dir, ".env"), "BORGO_LOGIN_ATTEMPTS=lots\n");
  const s = session(dir, [port, apiPort, renderPort]);

  await s.waitFor(/BORGO_LOGIN_ATTEMPTS: invalid value "lots"/, 240_000);
  await s.waitFor(/the app is not running/, 30_000);
  // the render service would have printed it within this time, as it did
  await Bun.sleep(8_000);
  expect(s.output).not.toMatch(/ready in/);
  expect(s.output).not.toMatch(/exited on its own/);
  expect(s.output).toMatch(/\.env/);
  await expect(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) })).rejects.toThrow();

  // a page saved meanwhile does not start the render service behind nothing
  await save(s, join(dir, "pages", "index.tsx"), "export default function Home() { return <h1>env fixed</h1>; }\n// saved\n");
  await s.waitFor(/not running until the api starts/, 30_000);
  await Bun.sleep(5_000);
  expect(s.output).not.toMatch(/ready in/);

  await save(s, join(dir, ".env"), "BORGO_LOGIN_ATTEMPTS=5\n");
  await s.waitFor(/ready in/, 120_000);
  const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(10_000) });
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("env fixed");

  // the same binary under a changed environment is restarted, not kept
  const refusals = () => s.output.match(/the app is not running: the api refused to start/g)?.length ?? 0;
  expect(refusals()).toBe(1);
  await save(s, join(dir, ".env"), "BORGO_LOGIN_ATTEMPTS=again\n");
  await s.waitFor(/BORGO_LOGIN_ATTEMPTS: invalid value "again"/, 60_000);
  const deadline = Date.now() + 30_000;
  while (refusals() < 2 && Date.now() < deadline) await Bun.sleep(100);
  expect(refusals()).toBe(2);
});

// a validator is javascript: only the render service runs it, so the go
// front starts and the render service is the one that refuses - in dev by
// serving its error in place of every page
test("a render service the environment refuses is named, and started once .env is fixed", async () => {
  const dir = fixture();
  const [port, apiPort, renderPort] = (await freePorts(3)).map(String) as [string, string, string];
  writeFileSync(
    join(dir, "env.ts"),
    'import { defineEnv } from "borgo-framework";\n\nexport const env = defineEnv({\n  server: {\n    GREETING: { validate: (raw: string) => { if (raw !== "hello") throw new Error("say hello"); return raw; } },\n  },\n});\n',
  );
  writeFileSync(join(dir, ".env"), "GREETING=bye\n");
  const s = session(dir, [port, apiPort, renderPort]);

  await s.waitFor(/the render service could not start/, 240_000);
  expect(s.output).toMatch(/GREETING/);
  expect(s.output).not.toMatch(/ready in/);
  expect(s.output).not.toMatch(/exited on its own/);

  await save(s, join(dir, ".env"), "GREETING=hello\n");
  await s.waitFor(/ready in/, 120_000);
  const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(10_000) });
  expect(page.status).toBe(200);
});

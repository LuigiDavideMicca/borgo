// The dev loop, measured from outside: how long `borgo dev` takes to answer
// its first request, and how long a save takes to show in a response.
//
//   bun bench/dev-loop.ts [--app examples/tasks] [--runs 5] [--deadline 900] [--json]
//
// Three figures, each the median of --runs (5 at least):
//
//   time to ready   `borgo dev` spawned -> the first 200 of a page. The Go
//                   build cache and node_modules are warm (the run before
//                   filled them); `.borgo/` is as the last session left it.
//                   One session is started and thrown away first, so that no
//                   run measured is the cold one.
//   page edit       a .tsx page written -> a GET of that page carries the edit
//   go edit         a Go handler written -> a GET of its route carries the edit
//
// Nothing is read from what borgo prints: the clock starts at the write and
// stops at the response, which is what a person waits for. The lines borgo
// prints for the same saves are kept in the report beside the figures, so
// the steps (codegen, go build, bundle, restarts) can be read against them.
//
// It edits two files of the app and puts them back, also when it is stopped,
// and when --deadline seconds have passed: then it stops what it started,
// says how far it got and exits 2.
// Every server is bound to 127.0.0.1 on ports nobody holds, and only the
// processes started here are stopped.
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";

type Edit = { file: string; find: string; write: (mark: string) => string; url: string };

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? args[at + 1]! : fallback;
};
const repo = resolve(import.meta.dir, "..");
const app = resolve(repo, flag("--app", "examples/tasks"));
const runs = Math.max(5, Number(flag("--runs", "5")) || 5);
const asJson = args.includes("--json");
const deadlineS = Math.max(60, Number(flag("--deadline", "900")) || 900);
const cli = join(repo, "packages/borgo/src/cli.ts");
// a lock other measurements on this machine honour: two at once time each other
const lockDir = process.env.BORGO_BENCH_LOCK ?? "";

// the two saves, for examples/tasks: a page with no data, and a handler
const pageEdit: Edit = {
  file: "pages/about.tsx",
  find: "<h1>About</h1>",
  write: (mark) => `<h1>About ${mark}</h1>`,
  url: "/about",
};
const goEdit: Edit = {
  file: "api/ping.go",
  find: `Ping{Pong: "v1"}`,
  write: (mark) => `Ping{Pong: "${mark}"}`,
  url: "/api/ping",
};

const say = (line: string) => console.error(line);
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

async function takeLock() {
  if (!lockDir) return;
  for (;;) {
    try {
      mkdirSync(lockDir);
      return;
    } catch {
      let age = 0;
      try {
        age = Date.now() - statSync(lockDir).mtimeMs;
      } catch {
        continue;
      }
      // a holder that never came back: six minutes is longer than any section here
      if (age > 6 * 60_000) {
        try {
          rmdirSync(lockDir);
        } catch {}
        continue;
      }
      await Bun.sleep(2_000);
    }
  }
}

function dropLock() {
  if (!lockDir) return;
  try {
    rmdirSync(lockDir);
  } catch {}
}

type Session = { port: number; output: () => string; stop: () => Promise<void>; startedAt: number };

const sessions = new Set<Session>();

async function startDev(): Promise<Session> {
  const [port, apiPort] = [await freePort(), await freePort()];
  const startedAt = performance.now();
  const child = Bun.spawn([process.execPath, cli, "dev"], {
    cwd: app,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { ...process.env, PORT: String(port), API_PORT: String(apiPort), BORGO_HOST: "127.0.0.1", NO_COLOR: "1" },
  });
  let said = "";
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) said += decoder.decode(chunk, { stream: true });
  };
  void drain(child.stdout);
  void drain(child.stderr);
  const session: Session = {
    port,
    startedAt,
    output: () => said,
    stop: async () => {
      sessions.delete(session);
      if (child.exitCode === null) {
        // the session's children watch its pid; on windows the tree is taken down by name of that pid alone
        if (process.platform === "win32") Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
        else child.kill("SIGTERM");
      }
      await Promise.race([child.exited, Bun.sleep(10_000)]);
      // the ports are free again before the next session asks for its own
      await Bun.sleep(500);
    },
  };
  sessions.add(session);
  return session;
}

async function get(port: number, path: string): Promise<{ status: number; body: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
    return { status: res.status, body: await res.text() };
  } catch {
    return null;
  }
}

async function until(port: number, path: string, good: (r: { status: number; body: string }) => boolean, limitMs: number, session: Session): Promise<number> {
  const deadline = performance.now() + limitMs;
  while (performance.now() < deadline) {
    const answer = await get(port, path);
    if (answer && good(answer)) return performance.now();
    await Bun.sleep(5);
  }
  throw new Error(`${path} did not answer as expected within ${limitMs} ms\n--- borgo dev said ---\n${session.output().slice(-3000)}`);
}

const originals = new Map<string, string>();
function restore() {
  for (const [file, text] of originals) writeFileSync(join(app, file), text);
}

async function measureEdit(session: Session, edit: Edit, n: number): Promise<number> {
  const original = originals.get(edit.file)!;
  const mark = `bench-${process.pid}-${edit.file.replace(/\W/g, "")}-${n}`;
  const from = performance.now();
  writeFileSync(join(app, edit.file), original.replace(edit.find, edit.write(mark)));
  const at = await until(session.port, edit.url, (r) => r.status === 200 && r.body.includes(mark), 120_000, session);
  // the session's own second of quiet after a rebuild, and a little more
  await Bun.sleep(1_800);
  return at - from;
}

async function main() {
  for (const edit of [pageEdit, goEdit]) {
    const path = join(app, edit.file);
    if (!existsSync(path)) throw new Error(`${edit.file} is not in ${app}: the saves this script makes are written for examples/tasks`);
    const text = readFileSync(path, "utf8");
    if (!text.includes(edit.find)) throw new Error(`${edit.file} does not hold ${JSON.stringify(edit.find)} any more: update the edit in bench/dev-loop.ts`);
    originals.set(edit.file, text);
  }
  const stopAll = async () => {
    restore();
    for (const session of [...sessions]) await session.stop();
    if (holdsLock) dropLock();
    holdsLock = false;
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stopAll().then(() => process.exit(130)));
  // a hard limit of its own: a kill from outside would leave the two files edited
  let holdsLock = false;
  setTimeout(() => {
    say(`  stopped at the deadline of ${deadlineS} s`);
    restore();
    if (holdsLock) dropLock();
    void Promise.all([...sessions].map((session) => session.stop())).then(() => process.exit(2));
  }, deadlineS * 1000).unref();

  const ready: number[] = [];
  const page: number[] = [];
  const go: number[] = [];
  let lines: string[] = [];
  try {
    // thrown away: it fills the go build cache and .borgo/, so that no measured start is the first
    say(`  warming: one session of ${app}`);
    const warm = await startDev();
    await until(warm.port, pageEdit.url, (r) => r.status === 200, 300_000, warm);
    await warm.stop();

    await takeLock();
    holdsLock = true;
    for (let i = 0; i < runs; i++) {
      const session = await startDev();
      const at = await until(session.port, pageEdit.url, (r) => r.status === 200, 180_000, session);
      ready.push(at - session.startedAt);
      say(`  time to ready ${i + 1}/${runs}: ${Math.round(ready[i]!)} ms`);
      await session.stop();
    }
    dropLock();
    holdsLock = false;

    const session = await startDev();
    await until(session.port, pageEdit.url, (r) => r.status === 200, 180_000, session);
    await until(session.port, goEdit.url, (r) => r.status === 200, 30_000, session);
    await Bun.sleep(2_500);
    await takeLock();
    holdsLock = true;
    for (let i = 0; i < runs; i++) {
      page.push(await measureEdit(session, pageEdit, i));
      say(`  page edit ${i + 1}/${runs}: ${Math.round(page[i]!)} ms`);
    }
    for (let i = 0; i < runs; i++) {
      go.push(await measureEdit(session, goEdit, i));
      say(`  go edit ${i + 1}/${runs}: ${Math.round(go[i]!)} ms`);
    }
    dropLock();
    holdsLock = false;
    lines = session
      .output()
      .split(/\r?\n/)
      .filter((line) => /ready in|rebuilt in|checked in/.test(line))
      .map((line) => line.trim());
    restore();
    // the save that puts the files back is a rebuild too: let it finish before the session goes
    await Bun.sleep(2_000);
    await session.stop();
  } finally {
    await stopAll();
  }

  const round = (values: number[]) => values.map((v) => Math.round(v));
  const report = {
    app: flag("--app", "examples/tasks"),
    runs,
    machine: {
      cpu: cpus()[0]?.model.trim() ?? "unknown",
      cores: cpus().length,
      memoryGiB: Math.round(totalmem() / 1024 ** 3),
      os: `${platform()} ${release()} ${arch()}`,
      bun: Bun.version,
      go: new TextDecoder().decode(Bun.spawnSync(["go", "version"]).stdout).trim().replace(/^go version /, ""),
    },
    timeToReadyMs: { median: Math.round(median(ready)), runs: round(ready) },
    pageEditMs: { median: Math.round(median(page)), runs: round(page) },
    goEditMs: { median: Math.round(median(go)), runs: round(go) },
    // what borgo dev printed for the same saves, with its own steps
    printed: lines,
  };
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const m = report.machine;
  console.log(`\n  ${report.app} - ${m.cpu}, ${m.cores} threads, ${m.memoryGiB} GiB - ${m.os} - bun ${m.bun}, ${m.go}\n`);
  console.log(`  time to ready  ${String(report.timeToReadyMs.median).padStart(6)} ms   (${report.timeToReadyMs.runs.join(", ")})`);
  console.log(`  page edit      ${String(report.pageEditMs.median).padStart(6)} ms   (${report.pageEditMs.runs.join(", ")})`);
  console.log(`  go edit        ${String(report.goEditMs.median).padStart(6)} ms   (${report.goEditMs.runs.join(", ")})`);
  console.log(`\n  what borgo dev printed:`);
  for (const line of lines) console.log(`    ${line}`);
  console.log("");
}

await main().catch((error) => {
  restore();
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

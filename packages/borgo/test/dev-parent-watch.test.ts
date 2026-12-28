// dev.ts and cli.ts watch their parent. A bare `process.kill(pid, 0)` is wrong
// both ways: an unreaped zombie reads as alive (wsl2: state Z, kill 0 = OK) and
// a live parent out of reach reads as dead (windows, bun 1.3.14: pid 4 throws
// EPERM) - on cli.ts the latter exits the production server with 0, which
// `Restart=on-failure` does not restart. The /proc fixtures are real captures,
// including the comm "my prog (x)" that defeats a naive parser.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isCorpse,
  isReused,
  parentGone,
  parseEtime,
  processStart,
  readParent,
  selfStart,
  startedAfter,
  ticksFromProcStat,
  watchParent,
  type ParentReading,
} from "../src/parent-watch";

const PKG_DIR = join(import.meta.dir, "..");
const DEV_SRC = join(PKG_DIR, "src", "dev.ts");
const CLI_SRC = join(PKG_DIR, "src", "cli.ts");
const ENTRY_SRC = join(PKG_DIR, "src", "serve-entry.ts");
const WATCH_SRC = join(PKG_DIR, "src", "parent-watch.ts");
const WATCH_URL = Bun.pathToFileURL(WATCH_SRC).href;

// real /proc/<pid>/stat lines, captured on wsl2
const LIVE = "7551 (python3) R 7547 7551 7551 34821 7551 4194560 1919 591 7 0 2 1 0 0 20 0 1 0 142863 20598784";
const CORPSE = "7553 (python3) Z 7551 7551 7551 34821 7551 4227148 94 0 0 0 0 0 0 0 20 0 1 0 142958 0 0";
const LIVE_UNESCAPED = "7692 (my prog (x)) S 7683 7683 7683 34821 7683 4194368 204 0 0 0 0 0 0 0 20 0 1 0 146738";
const CORPSE_UNESCAPED = "7692 (my prog (x)) Z 7683 7683 7683 34821 7683 4228172 204 0 0 0 0 0 0 0 20 0 1 0 146738";

const reading = (over: Partial<ParentReading> = {}): ParentReading => ({
  direct: false,
  ppid: 1,
  killError: null,
  stat: null,
  ...over,
});

// every wait is on a cancellable deadline: a test that hangs is indistinguish-
// able from a slow machine, and reads as neither pass nor fail
async function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`deadline ${ms}ms expired: ${what}`)), ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

// every child is killed at the end and VERIFIED gone
const started: Array<{ pid: number; proc: Bun.Subprocess }> = [];
// grandchildren: only a pid, killed by pid
const strayPids: number[] = [];
const tempDirs: string[] = [];

function track<T extends Bun.Subprocess>(proc: T): T {
  started.push({ pid: proc.pid, proc });
  return proc;
}

const isLive = (pid: number) => !parentGone(pid, readParent(pid, false));

afterAll(async () => {
  try {
    for (const { proc } of started) {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    }
    for (const pid of strayPids) {
      try {
        if (isLive(pid)) process.kill(pid, "SIGKILL");
      } catch {}
    }
    await withDeadline(Promise.all(started.map(({ proc }) => proc.exited)), 15_000, "children did not exit after kill");
    const settled = (async () => {
      while (strayPids.some(isLive)) await Bun.sleep(100);
    })();
    await withDeadline(settled, 15_000, "a tracked grandchild did not die after SIGKILL");
    // the counter must be able to SEE a live process, or every "gone" above is
    // a zero that reads identical to a success
    expect(isLive(process.pid)).toBe(true);
    const alive = [...started.map((s) => s.pid), ...strayPids].filter(isLive);
    if (alive.length) throw new Error(`left ${alive.length} live processes behind: ${alive.join(",")}`);
  } finally {
    // in the finally, or a failing assertion above leaves the scratch dirs on
    // disk - which is exactly what happened under mutation the first time
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  }
});

// held by source: a second copy of the reading would pass every behavioural
// test above while diverging in silence. parent-watch.ts imports node:fs and
// nothing else, so cli.ts can load it without dragging in ./server
describe("the reading has one home", () => {
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const defines = /\bfunction (?:readParent|isCorpse|parentGone|watchParent)\(/g;
  const watch = strip(readFileSync(WATCH_SRC, "utf8"));
  const sites = [
    ["dev.ts", strip(readFileSync(DEV_SRC, "utf8"))],
    ["serve-entry.ts", strip(readFileSync(ENTRY_SRC, "utf8"))],
    ["cli.ts", strip(readFileSync(CLI_SRC, "utf8"))],
  ] as const;

  test("parent-watch.ts defines the four functions", () => {
    const found = [...watch.matchAll(defines)].map((m) => m[0]).sort();
    expect(found).toEqual(["function isCorpse(", "function parentGone(", "function readParent(", "function watchParent("]);
  });

  test("parent-watch.ts imports node:fs and nothing else", () => {
    const imports = [...watch.matchAll(/^\s*import\b[^;]*?from\s*["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(imports).toEqual(["node:fs"]);
  });

  test("the three sites import from ./parent-watch", () => {
    for (const [name, src] of sites) {
      expect([name, /import\s*\{[^}]*\}\s*from\s*["']\.\/parent-watch["']|import\(["']\.\/parent-watch["']\)/.test(src)]).toEqual([name, true]);
    }
  });

  test("and none of them defines a copy", () => {
    for (const [name, src] of sites) {
      expect([name, [...src.matchAll(defines)].map((m) => m[0])]).toEqual([name, []]);
    }
    // the matcher has to be able to see a definition, or an empty list reads
    // identical to a pass
    expect([...watch.matchAll(defines)]).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// THE DECISION
// ---------------------------------------------------------------------------
describe("parentGone: the two directions, decided one by one", () => {
  // DIRECTION A - the corpse the old catch never saw
  test("a corpse the signal accepted is GONE, not alive", () => {
    expect(parentGone(7553, reading({ killError: null, stat: CORPSE }))).toBe(true);
  });

  // DIRECTION B - the one that takes a production server down
  test("EPERM is a LIVE parent out of reach, never a dead one", () => {
    expect(parentGone(4, reading({ killError: "EPERM" }))).toBe(false);
  });

  test("EPERM plus a /proc corpse is still gone - the refusal is not the answer", () => {
    expect(parentGone(7553, reading({ killError: "EPERM", stat: CORPSE }))).toBe(true);
  });

  test("ESRCH is the one certainty of death", () => {
    expect(parentGone(999_999, reading({ killError: "ESRCH" }))).toBe(true);
  });

  test("an error nobody named is read as gone, as it was before", () => {
    expect(parentGone(123, reading({ killError: "UNKNOWN" }))).toBe(true);
  });

  test("a running parent is alive", () => {
    expect(parentGone(7551, reading({ killError: null, stat: LIVE }))).toBe(false);
  });

  test("no /proc and a signal that succeeded: alive, exactly as before", () => {
    expect(parentGone(7551, reading({ killError: null, stat: null }))).toBe(false);
  });

  // measured on wsl2: the grandchild moved to a subreaper (13602), not to pid
  // 1 - so the test is "changed", never "is 1"
  test("a reparented child knows its parent left, with the probe still saying alive", () => {
    expect(parentGone(7683, reading({ direct: true, ppid: 1, killError: null, stat: LIVE }))).toBe(true);
    expect(parentGone(7683, reading({ direct: true, ppid: 13602, killError: null, stat: LIVE }))).toBe(true);
  });

  test("an unchanged ppid keeps the session alive", () => {
    expect(parentGone(7683, reading({ direct: true, ppid: 7683, killError: null, stat: LIVE }))).toBe(false);
  });

  test("a ppid that differs is NOT an exit when the watched pid is not the parent", () => {
    expect(parentGone(7683, reading({ direct: false, ppid: 1, killError: null, stat: LIVE }))).toBe(false);
  });
});

describe("isCorpse: the state field, past a comm nobody escaped", () => {
  test("a real uncollected corpse is a corpse, a real running process is not", () => {
    expect(isCorpse(CORPSE)).toBe(true);
    expect(isCorpse(LIVE)).toBe(false);
  });

  test('a process named "my prog (x)" does not fake a corpse while it runs', () => {
    expect(isCorpse(LIVE_UNESCAPED)).toBe(false);
    expect(isCorpse(CORPSE_UNESCAPED)).toBe(true);
  });

  test("a Z inside the comm is not the state", () => {
    expect(isCorpse("42 (Zed) R 1 1 1 0 -1 4194304 100 0 0")).toBe(false);
    expect(isCorpse("42 (Z) S 1 1 1 0 -1 4194304 100 0 0")).toBe(false);
  });

  test("X and x, the moment after Z, count too", () => {
    expect(isCorpse("42 (sh) X 1 1 1 0 -1 0 0 0 0")).toBe(true);
    expect(isCorpse("42 (sh) x 1 1 1 0 -1 0 0 0 0")).toBe(true);
  });

  test("no /proc, no answer: null and unparseable read as NOT a corpse", () => {
    expect(isCorpse(null)).toBe(false);
    expect(isCorpse("")).toBe(false);
    expect(isCorpse("42 no parens here Z")).toBe(false);
    expect(isCorpse("42 (sh)")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// THE READING, AGAINST PROCESSES THAT REALLY EXIST
// ---------------------------------------------------------------------------
describe("readParent and watchParent, on real pids", () => {
  test("a child that has exited and been reaped reads as gone", async () => {
    const proc = track(Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" }));
    const pid = proc.pid;
    await withDeadline(proc.exited, 10_000, "the short-lived child never exited");
    expect(parentGone(pid, readParent(pid, false))).toBe(true);
  });

  // the EPERM direction, on a process that really is alive and really is out of
  // reach: a live system process must NEVER be read as gone
  test("a process this one may not signal is never read as dead", () => {
    const unreachable = process.platform === "win32" ? 4 : 1;
    const r = readParent(unreachable, false);
    expect(["EPERM", null]).toContain(r.killError);
    if (process.platform === "win32") expect(r.killError).toBe("EPERM");
    if (process.platform === "linux") {
      expect(r.stat).toContain(`${unreachable} (`);
      expect(isCorpse(r.stat)).toBe(false);
    }
    expect(parentGone(unreachable, r)).toBe(false);
  });

  // windows, bun 1.3.14: an exited child reads ESRCH even while its Subprocess
  // handle is still held - no /proc-corpse analogue for THIS probe
  test("an exited child whose handle is still held is gone, not alive", async () => {
    const proc = track(Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" }));
    const pid = proc.pid;
    await withDeadline(proc.exited, 10_000, "the short-lived child never exited");
    await Bun.sleep(300);
    const r = readParent(pid, false);
    expect(r.killError).not.toBe(null);
    expect(parentGone(pid, r)).toBe(true);
  });

  test("watchParent refuses a pid that cannot be a parent, and starts no timer", () => {
    for (const bad of [0, 1, -5, Number.NaN, Number("")]) {
      let fired = 0;
      const timer = watchParent(bad, () => fired++, 20);
      // cleared before the assertion: a timer this test leaves running fires
      // into whatever test comes next, which is how a mutation here reddens a
      // process test three describes away and looks like a kill it is not
      if (timer !== null) clearInterval(timer);
      expect([bad, timer, fired]).toEqual([bad, null, 0]);
    }
  });

  test("watchParent fires for a pid that is already dead", async () => {
    const corpse = track(Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" }));
    const deadPid = corpse.pid;
    await withDeadline(corpse.exited, 10_000, "the child that should die did not");
    const fired = new Promise<void>((resolve) => {
      const timer = watchParent(deadPid, () => {
        clearInterval(timer as ReturnType<typeof setInterval>);
        resolve();
      }, 50);
      expect(timer).not.toBe(null);
    });
    await withDeadline(fired, 10_000, "watchParent never noticed a pid that was already gone");
  }, 15_000);

  test("watchParent stays quiet under a parent that is alive", async () => {
    let fired = false;
    const timer = watchParent(process.pid, () => (fired = true), 50);
    await Bun.sleep(600);
    clearInterval(timer as ReturnType<typeof setInterval>);
    expect(fired).toBe(false);
  });

  test("direct is carried through to the reading rather than recomputed", () => {
    expect(readParent(process.pid, true).direct).toBe(true);
    expect(readParent(process.pid, false).direct).toBe(false);
    expect(readParent(process.pid, false).ppid).toBe(process.ppid);
  });
});

// ---------------------------------------------------------------------------
// THE TWO SITES AS REAL PROCESSES
// ---------------------------------------------------------------------------
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "borgo-pw-"));
  tempDirs.push(dir);
  return dir;
}

describe("site 1 - the dev watcher, in the shape dev() uses", () => {
  // the launcher of `borgo dev` is a shell, NOT bun: taskkill /F on a cmd.exe
  // left its bun child alive, where a bun parent takes its child down through
  // the job object. A bun middle process here would prove nothing.
  test("a watcher whose launcher is force-killed exits by itself", async () => {
    const dir = scratch();
    const watcher = join(dir, "watcher.ts");
    writeFileSync(
      watcher,
      `import { watchParent } from ${JSON.stringify(WATCH_URL)};\n` +
        `import { writeFileSync } from "node:fs";\n` +
        `writeFileSync(${JSON.stringify(join(dir, "pid").replaceAll("\\", "/"))}, String(process.pid));\n` +
        `watchParent(process.ppid, () => process.exit(0), 200);\n` +
        `setInterval(() => {}, 1_000);\n`,
      "utf8",
    );

    const middle =
      process.platform === "win32"
        ? track(Bun.spawn(["cmd.exe", "/c", process.execPath, watcher], { stdout: "ignore", stderr: "ignore" }))
        : track(Bun.spawn(["/bin/sh", "-c", `"$1" "$2"; :`, "sh", process.execPath, watcher], { stdout: "ignore", stderr: "ignore" }));

    // wait for the watcher to have written its pid, on a deadline
    const pidFile = join(dir, "pid");
    const deadline = Date.now() + 15_000;
    let watcherPid = 0;
    while (Date.now() < deadline && !watcherPid) {
      try {
        watcherPid = Number(readFileSync(pidFile, "utf8"));
      } catch {}
      if (!watcherPid) await Bun.sleep(100);
    }
    expect(watcherPid).toBeGreaterThan(1);
    strayPids.push(watcherPid);

    // it must be running before the kill, or "gone afterwards" proves nothing
    expect(isLive(watcherPid)).toBe(true);
    expect(middle.pid).not.toBe(watcherPid);

    middle.kill("SIGKILL");
    await withDeadline(middle.exited, 10_000, "the middle process never died");

    const gone = (async () => {
      while (isLive(watcherPid)) await Bun.sleep(100);
    })();
    await withDeadline(gone, 15_000, "the watcher outlived the launcher it was watching");
  }, 45_000);
});

describe("site 2 - the re-exec'd borgo start, in the shape cli.ts uses", () => {
  // an already-dead supervisor, on purpose: killing a live bun supervisor on
  // windows would pass through the job object and prove nothing about the poll
  test("a server handed a dead BORGO_SUPERVISOR_PID exits by itself, code 0", async () => {
    const dir = scratch();
    const server = join(dir, "server.ts");
    writeFileSync(
      server,
      `import { watchParent } from ${JSON.stringify(WATCH_URL)};\n` +
        `const supervisor = Number(process.env.BORGO_SUPERVISOR_PID);\n` +
        `watchParent(supervisor, () => process.exit(0), 200)?.unref();\n` +
        `setInterval(() => {}, 1_000);\n`,
      "utf8",
    );

    const corpse = track(Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" }));
    const deadPid = corpse.pid;
    await withDeadline(corpse.exited, 10_000, "the child that should die did not");

    const proc = track(
      Bun.spawn([process.execPath, server], {
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env, BORGO_SUPERVISOR_PID: String(deadPid) },
      }),
    );
    const code = await withDeadline(proc.exited, 20_000, "the server never noticed its supervisor was gone");
    expect(code).toBe(0);
  }, 30_000);

  test("and keeps serving under a supervisor that is alive", async () => {
    const dir = scratch();
    const server = join(dir, "server.ts");
    writeFileSync(
      server,
      `import { watchParent } from ${JSON.stringify(WATCH_URL)};\n` +
        `const supervisor = Number(process.env.BORGO_SUPERVISOR_PID);\n` +
        `watchParent(supervisor, () => process.exit(0), 200)?.unref();\n` +
        `setInterval(() => {}, 1_000);\n`,
      "utf8",
    );
    const proc = track(
      Bun.spawn([process.execPath, server], {
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env, BORGO_SUPERVISOR_PID: String(process.pid) },
      }),
    );
    let exited: number | null = null;
    void proc.exited.then((c) => (exited = c));
    await Bun.sleep(3_000);
    expect(exited).toBe(null);
    proc.kill();
    await withDeadline(proc.exited, 10_000, "the server never exited after kill");
  }, 20_000);
});

// neither entry point can be imported (dev() binds ports, cli.ts runs on
// import): that the two sites still CALL the reading is held by source
describe("the two sites are wired to the reading and not to a bare probe", () => {
  const dev = readFileSync(DEV_SRC, "utf8");
  const cli = readFileSync(CLI_SRC, "utf8");

  test("dev() watches its own direct parent through watchParent", () => {
    expect(dev).toContain("watchParent(process.ppid, () => process.exit(0))");
  });

  test("borgo start watches BORGO_SUPERVISOR_PID through watchParent, unref'd", () => {
    expect(cli).toContain('watchParent(supervisor, () => process.exit(0), 2_000, "BORGO_SUPERVISOR_PID")?.unref()');
    expect(cli).toContain('Number(process.env.BORGO_SUPERVISOR_PID)');
  });

  // comments stripped first, or a paragraph quoting the old probe keeps this green
  const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  test("neither file still reads a parent with a bare kill probe", () => {
    // exactly one, in parent-watch.ts inside readParent, whose result is
    // INSPECTED rather than caught and turned straight into an exit; none in
    // either site
    const watch = readFileSync(WATCH_SRC, "utf8");
    for (const [name, src, want] of [["parent-watch.ts", watch, 1], ["dev.ts", dev, 0], ["cli.ts", cli, 0]] as const) {
      expect([name, [...code(src).matchAll(/process\.kill\([^)]*,\s*0\)/g)].length]).toEqual([name, want]);
    }
    // and the stripper has to leave real code behind, or the count above is a
    // zero that reads identical to a pass
    expect(code(watch)).toContain("process.kill(parentPid, 0)");
    expect(code(watch)).not.toContain("try { process.kill(pid, 0) }");
  });

  test("cli.ts does not import serve-entry, which would break a bare borgo", () => {
    expect(cli).not.toContain("serve-entry");
  });
});

// a pid is not an identity: reparenting is the one answer a reused number
// cannot forge, and it is available only while `direct` is true - which holds
// because every pid borgo hands out is the spawner's own. Interpose a shell and
// the bare probe becomes the whole answer on every platform.
describe("every pid borgo hands a child is that child's direct parent", () => {
  const dev = readFileSync(DEV_SRC, "utf8");
  const cli = readFileSync(CLI_SRC, "utf8");
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  test("all eight spawn sites pass process.pid, and there are exactly eight", () => {
    const sites: Array<[string, string]> = [];
    for (const [name, src] of [["dev.ts", dev], ["cli.ts", cli]] as const) {
      for (const m of strip(src).matchAll(/BORGO_(?:PARENT|SUPERVISOR)_PID:\s*String\(([^)]*)\)/g)) {
        sites.push([name, m[1].trim()]);
      }
    }
    // the count is asserted too: a site added without a pid that is the
    // spawner's own would otherwise pass unread
    expect(sites).toEqual([
      ["dev.ts", "process.pid"],
      ["dev.ts", "process.pid"],
      ["cli.ts", "process.pid"],
      ["cli.ts", "process.pid"],
      // borgo mirror, spawning dist/api alone
      ["cli.ts", "process.pid"],
      // the other render processes of BORGO_RENDER_PROCESSES
      ["cli.ts", "process.pid"],
      // build, export or mirror started again with NODE_ENV=production, where a socket was handed to it: the one
      // that serves on the socket is told whose it was (BORGO_SUPERVISOR_PID)
      ["cli.ts", "process.pid"],
      // borgo start --front, the go binary alone
      ["cli.ts", "process.pid"],
    ]);
    // and the stripper has to leave the assignments behind, or an empty list
    // reads identical to eight correct ones
    expect(strip(dev)).toContain("BORGO_PARENT_PID: String(process.pid)");
  });

  test("no site names a pid read from anywhere but this process", () => {
    // the env is where a non-parent pid would come from: cli.ts READS
    // BORGO_SUPERVISOR_PID (it is the watcher there) but must never re-emit a
    // pid it did not mint itself
    for (const [name, src] of [["dev.ts", dev], ["cli.ts", cli]] as const) {
      const emitted = [...strip(src).matchAll(/BORGO_(?:PARENT|SUPERVISOR)_PID:\s*([^,\n}]*)/g)].map((m) => m[1].trim());
      expect([name, emitted.filter((e) => !e.startsWith("String(process.pid)"))]).toEqual([name, []]);
    }
  });

  // the os agrees with the source pins, on a real process
  test("a child spawned the way dev.ts spawns one computes direct = true", async () => {
    const dir = scratch();
    const child = join(dir, "child.ts");
    writeFileSync(
      child,
      `import { writeFileSync } from "node:fs";\n` +
        `const parentPid = Number(process.env.BORGO_PARENT_PID || 0);\n` +
        `writeFileSync(${JSON.stringify(join(dir, "out").replaceAll("\\", "/"))},\n` +
        `  JSON.stringify({ ppid: process.ppid, parentPid, direct: process.ppid === parentPid }));\n`,
      "utf8",
    );
    const proc = track(
      Bun.spawn([process.execPath, child], {
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env, BORGO_PARENT_PID: String(process.pid) },
      }),
    );
    await withDeadline(proc.exited, 15_000, "the child never finished");
    const got = JSON.parse(readFileSync(join(dir, "out"), "utf8"));
    expect(got).toEqual({ ppid: process.pid, parentPid: process.pid, direct: true });
  }, 25_000);
});

// the mismatch line exists, comes after the probe, and never prints on the parent
describe("the parent mismatch line, where the watch starts", () => {
  const boot = async (parentPid: number, name?: string) => {
    const script = `
      const { watchParent } = await import(${JSON.stringify(WATCH_URL)});
      const t = watchParent(${parentPid}, () => process.exit(7), 50${name ? ", " + JSON.stringify(name) : ""});
      await Bun.sleep(200);
      if (t) clearInterval(t);
      process.exit(t ? 0 : 3);
    `;
    const proc = track(Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "pipe" }));
    const err = await new Response(proc.stderr).text();
    const code = await withDeadline(proc.exited, 10_000, "the booting child never exited");
    return { err, code };
  };

  test("watchParent on the real parent prints nothing", async () => {
    // the child's ppid is this process; what it watches is exactly that
    const { err, code } = await boot(process.pid);
    expect(err).toBe("");
    expect(code).toBe(0);
  });

  test("watchParent on a live pid that is not the parent prints the line, once, and keeps watching", async () => {
    const other = track(Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"], { stdout: "ignore", stderr: "ignore" }));
    try {
      const { err, code } = await boot(other.pid, "BORGO_SUPERVISOR_PID");
      expect(err.split("BORGO_SUPERVISOR_PID=").length - 1).toBe(1);
      expect(err).toContain(`BORGO_SUPERVISOR_PID=${other.pid} is not this process's parent (${process.pid})`);
      expect(code).toBe(0);
    } finally {
      other.kill();
    }
  });

  test("a pid already gone is the probe's exit, not a mismatch line", async () => {
    const dead = track(Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" }));
    await withDeadline(dead.exited, 10_000, "the short-lived child never exited");
    await Bun.sleep(300);
    const { err, code } = await boot(dead.pid);
    expect(code).toBe(7);
    // the line would claim a branch is off for a watch that is over before it began
    expect(err).not.toContain("is not this process's parent");
  });

  test("serve-entry.ts reports the mismatch after the boot probe, and the three sites use the one function", () => {
    const entry = readFileSync(ENTRY_SRC, "utf8");
    const probe = entry.indexOf("if (parentGone(parentPid, readParent(parentPid, direct))) process.exit(0);");
    const mismatch = entry.indexOf("describeParentMismatch(parentPid, process.ppid)");
    expect(probe).toBeGreaterThan(-1);
    expect(mismatch).toBeGreaterThan(probe);
    const watch = readFileSync(WATCH_SRC, "utf8");
    expect(watch).toContain("if (mismatch && !parentGone(parentPid, readParent(parentPid, direct))) console.error(mismatch);");
    expect(readFileSync(CLI_SRC, "utf8")).toContain('"BORGO_SUPERVISOR_PID")');
  });
});

// a pid names whoever holds it now: the locks ask when their holder started,
// in a token read the same way at both ends
describe("process start tokens", () => {
  test("this process's start, read from outside, is the start it records", () => {
    const own = selfStart();
    const seen = processStart(process.pid);
    expect(seen).not.toBeNull();
    expect(seen!.clock).toBe(own.clock);
    expect(startedAfter(seen!, own)).toBe(false);
    // linux counts ticks after boot, which no change of the wall clock moves
    if (process.platform === "linux") expect(own.clock).toBe("ticks");
  }, 20_000);

  test("a pid nobody holds has no start", () => {
    expect(processStart(2 ** 22 - 3)).toBeNull();
  }, 20_000);

  test("ticks compare exactly, an epoch start only counts as later, two clocks not at all", () => {
    expect(startedAfter({ clock: "ticks", value: 7 }, { clock: "ticks", value: 7 })).toBe(false);
    expect(startedAfter({ clock: "ticks", value: 8 }, { clock: "ticks", value: 7 })).toBe(true);
    // a lock from before a reboot: ticks start again from zero
    expect(startedAfter({ clock: "ticks", value: 5 }, { clock: "ticks", value: 7 })).toBe(true);
    expect(startedAfter({ clock: "ms", value: 2_000 }, { clock: "ms", value: 0 })).toBe(false);
    expect(startedAfter({ clock: "ms", value: 2_001 }, { clock: "ms", value: 0 })).toBe(true);
    // the recorded start is read after the runtime came up: on a loaded
    // machine seconds after the creation the outside sees - still the holder
    expect(startedAfter({ clock: "ms", value: 0 }, { clock: "ms", value: 60_000 })).toBe(false);
    expect(startedAfter({ clock: "ms", value: 1e12 }, { clock: "ticks", value: 1 })).toBe(false);
  });

  test("a recorded start decides only when both ends can be read", () => {
    const at = (value: number) => () => ({ clock: "ticks" as const, value });
    expect(isReused(1, { clock: "ticks", value: 5 }, at(6))).toBe(true);
    expect(isReused(1, { clock: "ticks", value: 5 }, at(5))).toBe(false);
    expect(isReused(1, { clock: "ticks", value: 5 }, () => null)).toBe(false);
    expect(isReused(1, undefined, at(6))).toBe(false);
    expect(isReused(1, { clock: "ticks", value: "5" }, at(6))).toBe(false);
    expect(isReused(1, null, at(6))).toBe(false);
    let asked = 0;
    isReused(42, { clock: "ticks", value: 5 }, (pid) => ((asked = pid), null));
    expect(asked).toBe(42);
  });

  test("the start field of /proc/<pid>/stat, past a comm that holds a paren", () => {
    // fields 3..21 then starttime (22) = 12345 ticks after boot
    const stat = `77 (my prog (x)) S ${Array.from({ length: 18 }, (_, i) => i + 4).join(" ")} 12345 999 0`;
    expect(ticksFromProcStat(stat)).toBe(12345);
    expect(ticksFromProcStat("garbage")).toBeNull();
    // a stat cut short has no field 22 to read
    expect(ticksFromProcStat("77 (x) S 1 2")).toBeNull();
  });

  test("ps etime in its three shapes", () => {
    expect(parseEtime("  05:07\n")).toBe((5 * 60 + 7) * 1000);
    expect(parseEtime("02:05:07")).toBe(((2 * 60 + 5) * 60 + 7) * 1000);
    expect(parseEtime("3-02:05:07")).toBe((((3 * 24 + 2) * 60 + 5) * 60 + 7) * 1000);
    expect(parseEtime("")).toBeNull();
  });
});

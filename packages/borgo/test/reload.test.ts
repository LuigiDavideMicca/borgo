import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aBuildRuns, markRunning } from "../src/build-running";
import { CONTROL_SOCKET, folderFault, openControl, sendOrder } from "../src/control";
import { generationsToKeep, markServed, recordedFiles } from "../src/generations";
import { APART, graceMs, holdReload, refuseReloads } from "../src/reload";
import { freePorts } from "../src/util";
import { proofAnswer, PROVE_HEADER, PROVE_PATH, reloadProof } from "../src/reload-proof";

const windows = process.platform === "win32";
const cwd = process.cwd();
let dir = "";
let close: (() => void) | null = null;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "borgo-reload-"));
  process.chdir(dir);
  mkdirSync(".borgo");
});
afterEach(() => {
  close?.();
  close = null;
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});
const speak = async (text: string, wait = 5_000) => {
  let said = "";
  let ended = false;
  const socket = await Bun.connect({ unix: CONTROL_SOCKET, socket: { data: (_, bytes) => void (said += bytes), close: () => void (ended = true), error() {} } });
  socket.write(text);
  for (const end = Date.now() + wait; !ended && Date.now() < end; ) await Bun.sleep(5);
  const answer = { said, ended };
  socket.end();
  return answer;
};

describe("the control socket", () => {
  test("one word, and an answer", async () => {
    const orders: string[] = [];
    close = await openControl(async (say) => (orders.push("one"), say("a line\nof two, \x1b[31mred"), true));
    const heard: string[] = [];
    expect(await sendOrder((line) => heard.push(line))).toBe(true);
    // on one line, and nothing a terminal obeys
    expect(heard).toEqual(["a line of two, [31mred"]);
    expect(orders).toEqual(["one"]);
    close();
    close = null;
    expect(existsSync(".borgo/control")).toBe(false);
    await expect(sendOrder(() => {})).rejects.toThrow("no borgo start is serving this folder");
  });

  test("anything else is no order: a path, a command, a word too many, a long line, half a word", async () => {
    let orders = 0;
    close = await openControl(async () => (orders++, true));
    for (const text of ["reload /etc\n", "reload\nreload\n", "RELOAD\n", "\n", " reload\n", "reload\r\n", "x".repeat(100_000), "reload\0\n", "GET / HTTP/1.1\r\n\r\n"]) expect([text.slice(0, 20), (await speak(text, 100)).ended]).toEqual([text.slice(0, 20), true]);
    expect((await speak("relo", 100)).ended).toBe(false);
    expect(orders).toBe(0);
  });

  test("an order that throws is a no, and the next one is heard", async () => {
    let n = 0;
    close = await openControl(async () => {
      if (!n++) throw new Error("the disk is full");
      return true;
    });
    const heard: string[] = [];
    expect(await sendOrder((line) => heard.push(line))).toBe(false);
    expect(heard).toEqual(["the disk is full"]);
    expect(await sendOrder(() => {})).toBe(true);
  });

  test("a flood is held to a few at a time", async () => {
    let now = 0;
    let most = 0;
    let orders = 0;
    close = await openControl(async () => {
      orders++;
      most = Math.max(most, ++now);
      await Bun.sleep(100);
      now--;
      return true;
    });
    const all = await Promise.all(Array.from({ length: 200 }, () => sendOrder(() => {}).catch(() => null)));
    expect(most).toBeLessThanOrEqual(8);
    expect(orders).toBeLessThan(200);
    expect(all.filter((said) => said === true).length).toBe(orders);
    expect(await sendOrder(() => {})).toBe(true);
  });

  test("left by a process that was killed, it is made again; held by one that is there, it is left", async () => {
    const holder = `import { openControl } from ${JSON.stringify(join(import.meta.dir, "../src/control.ts"))}; await openControl(async () => true); console.log("held"); setTimeout(() => {}, 30000);`;
    const child = Bun.spawn([process.execPath, "-e", holder], { cwd: dir, stdout: "pipe", stderr: "inherit", stdin: "ignore", windowsHide: true });
    const reader = child.stdout.getReader();
    await reader.read();
    await expect(openControl(async () => true)).rejects.toThrow("another borgo start");
    expect(await sendOrder(() => {})).toBe(true);
    child.kill("SIGKILL");
    await child.exited;
    expect(existsSync(".borgo/control")).toBe(true);
    close = await openControl(async () => true);
    expect(await sendOrder(() => {})).toBe(true);
  });

  test("what somebody put in its place is refused and left as it is", async () => {
    writeFileSync(".borgo/control", "");
    await expect(openControl(async () => true)).rejects.toThrow("is not a folder");
    rmSync(".borgo/control");
    mkdirSync("elsewhere");
    symlinkSync(join(dir, "elsewhere"), ".borgo/control", "junction");
    await expect(openControl(async () => true)).rejects.toThrow("is not a folder");
    await expect(sendOrder(() => {})).rejects.toThrow("is not a folder");
    expect(readdirSync("elsewhere")).toEqual([]);
    rmSync(".borgo/control", { recursive: true });
    mkdirSync(".borgo/control");
    writeFileSync(".borgo/control/mine.txt", "x");
    await expect(openControl(async () => true)).rejects.toThrow("mine.txt");
    expect(readFileSync(".borgo/control/mine.txt", "utf8")).toBe("x");
  });

  test("a folder open to others is not believed by borgo reload", async () => {
    mkdirSync(".borgo/control");
    if (!windows) chmodSync(".borgo/control", 0o755);
    const fake = Bun.listen({ unix: CONTROL_SOCKET, socket: { data: (socket) => void socket.end("ok\n") } });
    try {
      await expect(sendOrder(() => {})).rejects.toThrow("is open to other users");
    } finally {
      fake.stop(true);
    }
  });

  test.skipIf(windows)("on Linux and macOS: 0700 and 0600, and not under a folder everybody writes in", async () => {
    close = await openControl(async () => true);
    expect(lstatSync(".borgo/control").mode & 0o777).toBe(0o700);
    expect(lstatSync(CONTROL_SOCKET).mode & 0o777).toBe(0o600);
    close();
    chmodSync(".borgo", 0o777);
    await expect(openControl(async () => true)).rejects.toThrow("every user of the machine");
  });

  // what the two systems say of a folder, on either of them
  test("whose the folder is", () => {
    const folder = (uid: number, mode: number, link = false) => ({ uid, mode, isDirectory: () => !link, isSymbolicLink: () => link });
    expect(folderFault(folder(1000, 0o40700), 1000, 0o077)).toBeNull();
    expect(folderFault(folder(1000, 0o40700), 0, 0o077)).toBeNull();
    expect(folderFault(folder(1001, 0o40700), 1000, 0o077)).toContain("belongs to uid 1001");
    expect(folderFault(folder(0, 0o40700), 1000, 0o077)).toContain("belongs to uid 0");
    for (const mode of [0o40710, 0o40701, 0o40777, 0o40720]) expect(folderFault(folder(1000, mode), 1000, 0o077)).toContain("open to other users");
    expect(folderFault(folder(1000, 0o120777, true), 1000, 0o077)).toBe("is not a folder");
    expect(folderFault(folder(0, 0o40666), undefined, 0o077)).toBeNull();
  });
});

test("a server that cannot be reloaded says why", async () => {
  await refuseReloads(APART);
  const heard: string[] = [];
  expect(await sendOrder((line) => heard.push(line))).toBe(false);
  expect(heard.join()).toContain("two commands here, joined by BORGO_LINK_DIR");
  // it leaves with the process
  for (const leave of process.listeners("exit").slice(-1)) {
    (leave as () => void)();
    process.off("exit", leave as () => void);
  }
  expect(existsSync(".borgo/control")).toBe(false);
});

// a container with a read-only root is right to have one: .borgo there is the image's, and is replaced with it.
// The file system is played by a module of its own, in a process of its own: the rest of this one writes
test("files that are read-only: borgo start says nothing of it, borgo reload says why it cannot be, and any other error keeps its words", async () => {
  const script = (code: string) => `
    import { mock } from "bun:test";
    import * as fs from "node:fs";
    const real = { ...fs };
    // the way in is made by the system's own call on Windows, which has no such container
    Object.defineProperty(process, "platform", { value: "linux" });
    const no = (name) => (path, ...rest) => {
      if (String(path).startsWith(".borgo")) throw Object.assign(new Error(${JSON.stringify(code)} + ": " + name + " '" + path + "'"), { code: ${JSON.stringify(code)} });
      return real[name](path, ...rest);
    };
    mock.module("node:fs", () => ({ ...real, ...Object.fromEntries(["mkdirSync", "openSync", "rmSync", "rmdirSync", "unlinkSync", "accessSync"].map((name) => [name, no(name)])) }));
    const { holdReload } = await import(${JSON.stringify(join(import.meta.dir, "../src/reload.ts"))});
    const { sendOrder } = await import(${JSON.stringify(join(import.meta.dir, "../src/control.ts"))});
    const front = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ build: "b1", draining: 0 }) });
    await holdReload({ boot: 1, bin: "dist/api", since: Date.now(), api: "http://127.0.0.1:" + front.port, key: "k", processes: 1, server: front, renders: [], stopping: () => false, env: {} }).catch((error) => console.log("START " + error.message));
    await sendOrder(() => {}).catch((error) => console.log("RELOAD " + error.message));
    process.exit(0);
  `;
  mkdirSync("dist");
  writeFileSync("dist/api", "the program");
  const said = async (code: string) => {
    writeFileSync("play.ts", script(code));
    const child = Bun.spawn([process.execPath, "test", "./play.ts"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, NO_COLOR: "1" } });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return `${out.replace(/^bun test .*$/m, "").trim()}\n${err.includes("error:") ? err : ""}`.trim();
  };
  expect(await said("EROFS")).toBe("RELOAD the files here are read-only, so the server has no way in for borgo reload and no build can take the place of its own: start the new build as a container (or a folder) of its own, in the place of this one. Where a reload is wanted, .borgo has to be writable");
  const denied = await said("EACCES");
  expect(denied).toContain(".borgo/served.json could not be written (EACCES: ");
  expect(denied).toContain("START EACCES: ");
  expect(denied).toContain("RELOAD no borgo start is serving this folder");
}, 60_000);

test("a front that is slow to listen is waited for", async () => {
  mkdirSync("dist");
  writeFileSync("dist/api", "the program");
  const [port] = await freePorts(1);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const none = () => {
    throw new Error("not asked for");
  };
  const held = holdReload({ boot: 1, bin: "dist/api", since: Date.now(), api: `http://127.0.0.1:${port}`, key: "k", processes: 1, server, renders: [], start: none, adopt: none, dismiss: none, stopping: () => false, env: {} });
  await Bun.sleep(400);
  expect(existsSync(".borgo/control")).toBe(false);
  const front = Bun.serve({ hostname: "127.0.0.1", port: port!, fetch: () => Response.json({ build: "b1", draining: 0 }) });
  await held;
  expect(JSON.parse(readFileSync(".borgo/served.json", "utf8"))).toEqual({ build: "b1", before: "" });
  // it is heard, and says what is wrong with the empty folder here
  const heard: string[] = [];
  expect(await sendOrder((line) => heard.push(line))).toBe(false);
  expect(heard.join()).toContain("run borgo build");
  const leave = process.listeners("exit").at(-1) as () => void;
  leave();
  process.off("exit", leave);
  front.stop(true);
  server.stop(true);
});

// borgo start beside a front that is played: what it orders, and what becomes
// of the processes it started, which are real ones and do nothing
describe("borgo start and the front", () => {
  const children: Subprocess[] = [];
  const sleeper = () => {
    const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdin: "ignore", stdout: "ignore", stderr: "inherit", windowsHide: true });
    children.push(child);
    return child;
  };
  const servers: Server<unknown>[] = [];
  const said: string[] = [];
  const [log, error] = [console.log, console.error];
  beforeEach(() => {
    console.log = console.error = (...line: unknown[]) => void said.push(line.join(" "));
  });
  afterEach(async () => {
    Object.assign(console, { log, error });
    for (const leave of process.listeners("exit").filter((l) => !listeners.has(l))) {
      (leave as () => void)();
      process.off("exit", leave as () => void);
    }
    for (const child of children.splice(0)) child.kill("SIGKILL"), await child.exited;
    for (const server of servers.splice(0)) server.stop(true);
    said.length = 0;
  });
  let listeners = new Set<unknown>();
  beforeEach(() => void (listeners = new Set(process.listeners("exit"))));
  const built = (build: string) => {
    for (const folder of ["dist", "public/assets"]) mkdirSync(folder, { recursive: true });
    for (const [file, body] of Object.entries({ "dist/api": "the program", "public/assets/client.js": "1", ".borgo/build-mode": "production", ".borgo/routes.gen.tsx": "", ".borgo/build-output.json": JSON.stringify({ build, files: ["client.js"] }) })) writeFileSync(file, body);
  };
  const served = async (answer: (method: string, body: { boot?: string }) => object | string) => {
    built("b1");
    const front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const now = answer(req.method, req.method === "GET" ? {} : ((await req.json()) as object));
        return typeof now === "string" ? new Response(now) : Response.json(now);
      },
    });
    const own = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    servers.push(front, own);
    const state = { stopping: false, adopted: [] as Subprocess[], started: [] as Subprocess[], old: sleeper() };
    await holdReload({
      boot: 1,
      bin: "dist/api",
      since: Date.now() + 60_000,
      api: `http://127.0.0.1:${front.port}`,
      key: "k",
      processes: 1,
      server: own,
      renders: [state.old],
      start: (_port, _boot, build, heard) => {
        const child = sleeper();
        state.started.push(child);
        heard({ ready: build });
        return child;
      },
      adopt: (child) => void state.adopted.push(child),
      dismiss() {},
      stopping: () => state.stopping,
      env: {},
    });
    return state;
  };
  const reload = async () => {
    const heard: string[] = [];
    return { ok: await sendOrder((line) => heard.push(line)), told: heard.join("\n") };
  };

  test("a stop while the build before is still answering ends none of its processes", async () => {
    let build = "b1";
    const state = await served((method) => (method === "POST" ? { build: (build = "b2"), draining: 1 } : { build, draining: 1 }));
    built("b2");
    expect((await reload()).ok).toBe(true);
    await Bun.sleep(300);
    state.stopping = true;
    await Bun.sleep(3_000);
    expect(state.old.exitCode ?? state.old.signalCode).toBeNull();
  }, 20_000);

  test("without an answer the order is taken back, and the processes end only when the front says it has not taken them", async () => {
    const asked: string[] = [];
    let state: Awaited<ReturnType<typeof served>>;
    state = await served((method, { boot }) => {
      if (method === "GET") return { build: "b1", draining: 0 };
      asked.push(`${method} ${boot}`);
      if (method === "POST") return "cut";
      expect(state.started[0]!.killed).toBe(false);
      return asked.length < 4 ? "cut" : { served: false, build: "b1", draining: 0 };
    });
    built("b2");
    const { ok, told } = await reload();
    expect([ok, told]).toEqual([false, expect.stringContaining("did not take the new pages")]);
    const boot = asked[0]!.split(" ")[1];
    expect(asked).toEqual([`POST ${boot}`, ...[1, 2, 3].map(() => `DELETE ${boot}`)]);
    await state.started[0]!.exited;
    expect([state.adopted.length, state.old.killed]).toEqual([0, false]);
  }, 20_000);

  test("without an answer, and the front has taken them: they are the app's", async () => {
    // another build of the same id would be told apart by its boot alone
    let mine = "";
    const state = await served((method, { boot }) => {
      if (method === "POST") return (mine = boot!), "cut";
      if (method === "DELETE") return { served: boot === mine, build: "b2", draining: 0 };
      return { build: mine ? "b2" : "b1", draining: 0 };
    });
    built("b2");
    expect((await reload()).ok).toBe(true);
    expect(state.adopted).toEqual(state.started);
    expect(state.started[0]!.killed).toBe(false);
    expect(JSON.parse(readFileSync(".borgo/served.json", "utf8"))).toEqual({ build: "b2", before: "b1" });
    await state.old.exited;
  }, 20_000);

  test("a record that cannot be written is said, and the server is reloaded all the same", async () => {
    mkdirSync(".borgo/served.json/x", { recursive: true });
    let build = "b1";
    await served((method) => (method === "POST" ? { build: (build = "b2"), draining: 0 } : { build, draining: 0 }));
    expect(said.join("\n")).toContain("the next borgo build does not know that this build is being served");
    built("b2");
    expect((await reload()).ok).toBe(true);
  }, 20_000);

  test("a socket that another borgo start holds is taken when it is free, and not before", async () => {
    const holder = `import { openControl } from ${JSON.stringify(join(import.meta.dir, "../src/control.ts"))}; await openControl(async (say) => (say("the first"), true)); console.log("held"); setTimeout(() => {}, 30000);`;
    const child = Bun.spawn([process.execPath, "-e", holder], { cwd: dir, stdout: "pipe", stderr: "inherit", stdin: "ignore", windowsHide: true });
    children.push(child);
    await child.stdout.getReader().read();
    await served(() => ({ build: "b1", draining: 0 }));
    await Bun.sleep(2_500);
    expect((await reload()).told).toBe("the first");
    const lines = () => said.filter((line) => line.includes("borgo reload"));
    expect(lines()).toHaveLength(1);
    child.kill("SIGKILL");
    await child.exited;
    for (let i = 0; i < 100 && lines().length < 2; i++) await Bun.sleep(100);
    expect((await reload()).told).toContain("is being served already");
    expect(lines()).toEqual([expect.stringContaining("another borgo start of this folder"), expect.stringContaining("answers for this server from now on")]);
  }, 30_000);
});

test("what a process leaves with is its own socket, not the one that took its place", async () => {
  close = await openControl(async () => true);
  // the clock that a folder's time is read from ticks slowly on Windows
  await Bun.sleep(50);
  unlinkSync(CONTROL_SOCKET);
  const other = Bun.listen({ unix: CONTROL_SOCKET, socket: { data: () => {} } });
  close();
  close = null;
  expect(readdirSync(".borgo/control")).toEqual(["reload.sock"]);
  other.stop(true);
});

test("a build's mark is its own: two at once, and one that was killed", async () => {
  const other = async () => {
    const child = Bun.spawn([process.execPath, "-e", `import { markRunning } from ${JSON.stringify(join(import.meta.dir, "../src/build-running.ts"))}; const over = markRunning(); console.log("begun"); for await (const _ of console) over(), console.log("over");`], { cwd: dir, stdout: "pipe", stderr: "inherit", stdin: "pipe", windowsHide: true });
    const lines = child.stdout.getReader();
    await lines.read();
    return { child, end: async () => (child.stdin.write("\n"), child.stdin.flush(), await lines.read()) };
  };
  expect(aBuildRuns()).toBe(false);
  // the first ends, and the second is still at it
  const [first, second] = [await other(), await other()];
  await first.end();
  expect(aBuildRuns()).toBe(true);
  await second.end();
  expect(aBuildRuns()).toBe(false);
  // the first is killed while the second is at work: whose pages and whose
  // binary are there nobody can tell, until a build that began after it ends
  const [killed, whole] = [await other(), await other()];
  killed.child.kill("SIGKILL");
  await killed.child.exited;
  expect(aBuildRuns()).toBe(true);
  await whole.end();
  expect(aBuildRuns()).toBe(true);
  markRunning()();
  expect(aBuildRuns()).toBe(false);
  // killed with no other: it stays until a build comes to its end
  const alone = await other();
  alone.child.kill("SIGKILL");
  await alone.child.exited;
  expect(aBuildRuns()).toBe(true);
  markRunning()();
  expect(aBuildRuns()).toBe(false);
  for (const { child } of [first, second, whole]) child.kill("SIGKILL"), await child.exited;
}, 30_000);

describe("the files of the builds before", () => {
  const record = (build: string, files: string[], kept = generationsToKeep()) => writeFileSync(".borgo/build-output.json", JSON.stringify({ build, files, kept }));
  test("who served what cannot be read, or be believed: every generation stays, and it is said", () => {
    record("c", ["c.js"], { a: ["a.js"], b: ["b.js"] });
    const said: string[] = [];
    const keep = () => Object.keys(generationsToKeep((line) => said.push(line))).sort();
    // nobody has ever served here
    expect([keep(), said]).toEqual([[], []]);
    for (const raw of ["", "{", "null", "[]", "{}", `{"build":1,"before":""}`, `{"build":"","before":""}`, `{"build":"b"}`]) {
      writeFileSync(".borgo/served.json", raw);
      expect([raw, keep()]).toEqual([raw, ["a", "b", "c"]]);
    }
    rmSync(".borgo/served.json");
    mkdirSync(".borgo/served.json");
    expect(keep()).toEqual(["a", "b", "c"]);
    expect(said).toHaveLength(9);
    expect(said.at(-1)).toContain(".borgo/served.json");
  });
  test.skipIf(windows)("the record is there to be read by a build of another user, and is written through no link", () => {
    writeFileSync("mine", "x");
    symlinkSync(join(dir, "mine"), ".borgo/served.json.tmp");
    const was = process.umask(0o077);
    try {
      markServed("a");
    } finally {
      process.umask(was);
    }
    expect(lstatSync(".borgo/served.json").mode & 0o777).toBe(0o644);
    expect(readFileSync("mine", "utf8")).toBe("x");
  });
  test("what is served stays, and the one before it; what never was does not", () => {
    expect(recordedFiles()).toBeNull();
    record("a", ["a.js"], {});
    // built twice and served by nobody: nothing is kept, as ever
    expect(generationsToKeep()).toEqual({});
    markServed("a");
    expect(generationsToKeep()).toEqual({ a: ["a.js"] });
    record("b", ["b.js"]);
    // built again before a reload: a is the one that is served
    expect(generationsToKeep()).toEqual({ a: ["a.js"] });
    record("c", ["c.js"]);
    expect(recordedFiles()).toEqual(["c.js", "a.js"]);
    markServed("c");
    expect(generationsToKeep()).toEqual({ a: ["a.js"], c: ["c.js"] });
    markServed("c");
    record("d", ["d.js"]);
    expect(generationsToKeep()).toEqual({ a: ["a.js"], c: ["c.js"] });
    markServed("d");
    expect(generationsToKeep()).toEqual({ c: ["c.js"], d: ["d.js"] });
  });
  test("a record that is no record keeps nothing", () => {
    markServed("a");
    for (const raw of ["", "[]", "null", `{"kept":[1]}`, `{"build":"a","files":[1]}`, `{"kept":{"a":"x"}}`]) {
      writeFileSync(".borgo/build-output.json", raw);
      expect([raw, generationsToKeep()]).toEqual([raw, {}]);
    }
  });
});

test("a proof is of one key, one boot, one port and one word", async () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const ask = (path: string, said: string | null, key = "k".repeat(40), port: number | undefined = 4000) => proofAnswer(new Request("http://127.0.0.1:9" + path, said === null ? {} : { headers: { [PROVE_HEADER]: said } }), path, key, 7, port);
  expect(await ask(PROVE_PATH, nonce)!.text()).toBe(reloadProof("k".repeat(40), "7", 4000, nonce));
  // the port it listens on, and not the one it is called by
  expect(await ask(PROVE_PATH, nonce, undefined, 4001)!.text()).not.toBe(await ask(PROVE_PATH, nonce)!.text());
  // reload.go's, for the same four
  expect(reloadProof("0123456789abcdef0123456789abcdef", "7", 4000, nonce)).toBe("dc373402914f06977b3480c47e178e1cd1af8117a13a1f5ede4438a2311d02f8");
  for (const said of [null, "", "x", nonce + "0", nonce.toUpperCase(), "/etc/passwd"]) expect(ask(PROVE_PATH, said)).toBeNull();
  expect(ask("/", nonce)).toBeNull();
  expect(ask(PROVE_PATH, nonce, "")).toBeNull();
  // on a socket and on no port there is nothing to be asked for
  expect(ask(PROVE_PATH, nonce, undefined, 0)).toBeNull();
});

test("BORGO_SHUTDOWN_TIMEOUT, as Go spells a duration", () => {
  expect([undefined, "10s", "1m30s", "500ms", "1.5s", "0", ""].map(graceMs)).toEqual([10_000, 10_000, 90_000, 500, 1_500, 60_000, 60_000]);
});

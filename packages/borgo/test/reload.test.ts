import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const speak = async (text: string, wait = 300) => {
  let said = "";
  let ended = false;
  const socket = await Bun.connect({ unix: CONTROL_SOCKET, socket: { data: (_, bytes) => void (said += bytes), close: () => void (ended = true), error() {} } });
  socket.write(text);
  await Bun.sleep(wait);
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

describe("the files of the builds before", () => {
  const record = (build: string, files: string[], kept = generationsToKeep()) => writeFileSync(".borgo/build-output.json", JSON.stringify({ build, files, kept }));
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

test("a proof is of one key, one boot and one word", async () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const ask = (path: string, said: string | null, key = "k".repeat(40)) => proofAnswer(new Request("http://127.0.0.1" + path, said === null ? {} : { headers: { [PROVE_HEADER]: said } }), path, key, 7);
  expect(await ask(PROVE_PATH, nonce)!.text()).toBe(reloadProof("k".repeat(40), "7", nonce));
  // reload.go's, for the same three
  expect(reloadProof("0123456789abcdef0123456789abcdef", "7", nonce)).toBe("82845deaeb9884ba6c3a0e3b642c2e4b6b93c18ab1c9702bb6bdce6d09e9e478");
  for (const said of [null, "", "x", nonce + "0", nonce.toUpperCase(), "/etc/passwd"]) expect(ask(PROVE_PATH, said)).toBeNull();
  expect(ask("/", nonce)).toBeNull();
  expect(ask(PROVE_PATH, nonce, "")).toBeNull();
});

test("BORGO_SHUTDOWN_TIMEOUT, as Go spells a duration", () => {
  expect([undefined, "10s", "1m30s", "500ms", "1.5s", "0", ""].map(graceMs)).toEqual([10_000, 10_000, 90_000, 500, 1_500, 60_000, 60_000]);
});

// The link: the directory that joins the render service to the front in
// place of two loopback ports (docs/deploy.md, "Two containers"). The same
// rules link.go holds the front to, read from the same variables.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { callExport } from "../src/go-call";
import { join } from "node:path";
import { LINK_API_ORIGIN, installLink, linkInstalled, linkOff, frontServesTLS, secureCookieAttrs, linkOwnerAllowed, claimSocket, keepSocket, frontDownExit, handOn, handedSocket, keptFromOthers, watchFront, internalKeyFromEnv, keyFingerprint, linkFetch, linkFromEnv, linkStartMode, renderBanner } from "../src/link";
import { until } from "./patience";

const KEY = "0123456789abcdef0123456789abcdef";
const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "bl"));
  if (process.platform !== "win32") chmodSync(d, 0o700);
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
// the platform rule is a parameter: the listener and the client are driven here on any system
const anywhere = { supported: true };
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

describe("BORGO_LINK_DIR", () => {
  test("unset, there is no link", () => {
    expect(linkFromEnv({}, anywhere)).toBeNull();
    expect(linkFromEnv({ BORGO_LINK_DIR: "" }, anywhere)).toBeNull();
  });

  test("a directory names the two sockets", () => {
    const d = dir();
    expect(linkFromEnv({ BORGO_LINK_DIR: d }, anywhere)).toEqual({ dir: d, render: join(d, "render.sock"), api: join(d, "api.sock") });
  });

  test("what cannot be used is refused, with the code the front gives", () => {
    const d = dir();
    writeFileSync(join(d, "a-file"), "");
    const long = join(d, "d".repeat(100));
    mkdirSync(long);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: "run/borgo" }, anywhere))).toMatch(/absolute.*BORGO_E3120/);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: join(d, "missing") }, anywhere))).toMatch(/does not exist.*BORGO_E3120/);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: join(d, "a-file") }, anywhere))).toMatch(/not a directory.*BORGO_E3120/);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: long }, anywhere))).toMatch(/bytes.*BORGO_E3122/);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: d }, { supported: false }))).toMatch(/loopback.*BORGO_E3120/);
  });

  test.skipIf(process.platform === "win32")("a directory group or others can write to is refused", () => {
    const d = dir();
    chmodSync(d, 0o770);
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: d }, anywhere))).toMatch(/BORGO_E3121/);
    chmodSync(d, 0o755);
    expect(linkFromEnv({ BORGO_LINK_DIR: d }, anywhere)).not.toBeNull();
  });

  test("on windows the link is off unless a test says otherwise", () => {
    if (process.platform !== "win32") return;
    expect(refusal(() => linkFromEnv({ BORGO_LINK_DIR: dir() }))).toMatch(/BORGO_E3120/);
  });
});

describe("a front that serves tls, heard by a render service in another container", () => {
  test("puts Secure on the cookie the render service mints, once", () => {
    const said = (value?: string) => new Request("http://render/page", { headers: value === undefined ? {} : { "X-Borgo-Front-Tls": value } });
    expect(frontServesTLS(said("1"))).toBe(true);
    expect(frontServesTLS(said("0"))).toBe(false);
    expect(frontServesTLS(said("true"))).toBe(false);
    expect(frontServesTLS(said())).toBe(false);
    expect(secureCookieAttrs("Path=/; SameSite=Lax")).toBe("Path=/; SameSite=Lax; Secure");
    expect(secureCookieAttrs("Path=/; SameSite=Lax; Secure")).toBe("Path=/; SameSite=Lax; Secure");
  });
});

describe("whose the directory is", () => {
  test("this user's or root's, and nobody else's", () => {
    // link_test.go holds the front to the same table
    expect(linkOwnerAllowed(1000, 1000)).toBe(true);
    expect(linkOwnerAllowed(0, 1000)).toBe(true);
    expect(linkOwnerAllowed(0, 0)).toBe(true);
    expect(linkOwnerAllowed(1001, 1000)).toBe(false);
    expect(linkOwnerAllowed(1000, 0)).toBe(false);
  });
});

describe("the key of the link", () => {
  test("is the variable, or one line of a file", () => {
    const d = dir();
    writeFileSync(join(d, "key"), KEY + "\r\n");
    expect(internalKeyFromEnv({ BORGO_INTERNAL_KEY: KEY })).toBe(KEY);
    expect(internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "key") })).toBe(KEY);
    // the same key twice is not two keys
    expect(internalKeyFromEnv({ BORGO_INTERNAL_KEY: KEY, BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "key") })).toBe(KEY);
    expect(internalKeyFromEnv({})).toBe("");
    // the file is the link's: with the halves on loopback the supervisor mints the key
    expect(refusal(() => internalKeyFromEnv({ BORGO_INTERNAL_KEY_FILE: join(d, "key") }))).toMatch(/BORGO_LINK_DIR.*BORGO_E3124/);
  });

  test("a file that holds no usable key is refused, and never quoted", () => {
    const d = dir();
    writeFileSync(join(d, "short"), "too-short\n");
    writeFileSync(join(d, "two"), `${KEY}\n${KEY}\n`);
    writeFileSync(join(d, "key"), KEY);
    const short = refusal(() => internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "short") }));
    expect(short).toMatch(/32 bytes.*BORGO_E3124/);
    expect(short).not.toContain("too-short");
    expect(refusal(() => internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "two") }))).toMatch(/one line.*BORGO_E3124/);
    expect(refusal(() => internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "missing") }))).toMatch(/BORGO_E3124/);
    expect(refusal(() => internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: d }))).toMatch(/BORGO_E3124/);
    const both = refusal(() => internalKeyFromEnv({ BORGO_LINK_DIR: d, BORGO_INTERNAL_KEY_FILE: join(d, "key"), BORGO_INTERNAL_KEY: "another-key-another-key-another-key-0" }));
    expect(both).toMatch(/differ.*BORGO_E3124/);
    expect(both).not.toContain("another-key");
  });

  test("its fingerprint is the front's: eight hex digits of its sha-256", () => {
    // link_test.go checks the same value from the same key
    expect(keyFingerprint(KEY)).toBe(new Bun.CryptoHasher("sha256").update(KEY).digest("hex").slice(0, 8));
    expect(keyFingerprint(KEY)).toHaveLength(8);
    expect(keyFingerprint(KEY + "x")).not.toBe(keyFingerprint(KEY));
  });
});

describe("borgo start --front and --render", () => {
  const d = dir;
  test("neither flag is the whole app, as before", () => {
    expect(linkStartMode([], {}, anywhere)).toEqual({ mode: "both", link: null });
  });
  test("one half needs the directory and the operator's key", () => {
    const linkDir = d();
    expect(refusal(() => linkStartMode(["--front"], {}, anywhere))).toMatch(/BORGO_LINK_DIR/);
    expect(refusal(() => linkStartMode(["--render"], { BORGO_LINK_DIR: linkDir }, anywhere))).toMatch(/BORGO_INTERNAL_KEY_FILE/);
    expect(refusal(() => linkStartMode(["--front", "--render"], { BORGO_LINK_DIR: linkDir, BORGO_INTERNAL_KEY: KEY }, anywhere))).toMatch(/one half/);
    expect(linkStartMode(["--render"], { BORGO_LINK_DIR: linkDir, BORGO_INTERNAL_KEY: KEY }, anywhere).mode).toBe("render");
    expect(linkStartMode(["--front"], { BORGO_LINK_DIR: linkDir, BORGO_INTERNAL_KEY: KEY }, anywhere).mode).toBe("front");
  });
  test("several render processes do not share one socket", () => {
    expect(refusal(() => linkStartMode([], { BORGO_LINK_DIR: d(), BORGO_RENDER_PROCESSES: "2" }, anywhere))).toMatch(/BORGO_RENDER_PROCESSES/);
  });
});

describe("a socket systemd handed to borgo start", () => {
  const who = { pid: 500, ppid: 400, platform: "linux" as NodeJS.Platform };
  test("is this command's when LISTEN_PID names it, or names the borgo start that re-ran it", () => {
    expect(handedSocket({}, who)).toBe(false);
    expect(handedSocket({ LISTEN_FDS: "0", LISTEN_PID: "500" }, who)).toBe(false);
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "500" }, who)).toBe(true);
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "400", BORGO_SUPERVISOR_PID: "400" }, who)).toBe(true);
    // a parent that is not borgo's own supervisor, an ancestor further up, another process
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "400" }, who)).toBe(false);
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "300", BORGO_SUPERVISOR_PID: "300" }, who)).toBe(false);
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "999" }, who)).toBe(false);
    expect(handedSocket({ LISTEN_FDS: "1", LISTEN_PID: "500" }, { ...who, platform: "win32" })).toBe(false);
  });

  test("goes to the child that serves on it, under this command's own pid", () => {
    const env = { LISTEN_FDS: "1", LISTEN_PID: "500", LISTEN_FDNAMES: "borgo.socket", PATH: "/bin" };
    expect(handOn(env, "ignore", who)).toEqual({ stdio: ["ignore", "inherit", "inherit", 3], env: { LISTEN_FDS: "1", LISTEN_PID: "500" } });
    // re-run by the first borgo start: the name on it becomes this command's
    expect(handOn({ LISTEN_FDS: "1", LISTEN_PID: "400", BORGO_SUPERVISOR_PID: "400" }, "inherit", who)).toEqual({
      stdio: ["inherit", "inherit", "inherit", 3],
      env: { LISTEN_FDS: "1", LISTEN_PID: "500" },
    });
    // not this command's: nothing is passed, and the variables are left for the front to refuse aloud
    expect(handOn({ LISTEN_FDS: "1", LISTEN_PID: "999" }, "ignore", who)).toEqual({ env: {} });
    expect(handOn({}, "ignore", who)).toEqual({ env: {} });
  });

  test("and to no other child: neither the variables nor the descriptor", () => {
    const env = { LISTEN_FDS: "1", LISTEN_PID: "500", LISTEN_FDNAMES: "borgo.socket", PATH: "/bin" };
    expect(keptFromOthers(env, "ignore", who)).toEqual({ stdio: ["ignore", "inherit", "inherit", "ignore"], env: { PATH: "/bin" } });
    // nothing handed over: the spawn is what it was, and the environment loses the three names all the same
    expect(keptFromOthers({ LISTEN_PID: "999", PATH: "/bin" }, "ignore", who)).toEqual({ env: { PATH: "/bin" } });
  });
});

describe("a render service whose front is gone", () => {
  test("BORGO_FRONT_DOWN_EXIT is off unless set, and refuses what is not a time", () => {
    expect(frontDownExit({})).toBe(0);
    expect(frontDownExit({ BORGO_FRONT_DOWN_EXIT: "0" })).toBe(0);
    expect(frontDownExit({ BORGO_FRONT_DOWN_EXIT: "90s" })).toBe(90_000);
    expect(frontDownExit({ BORGO_FRONT_DOWN_EXIT: "2m" })).toBe(120_000);
    for (const bad of ["5s", "soon", "90", "-1s"]) expect(refusal(() => frontDownExit({ BORGO_FRONT_DOWN_EXIT: bad }))).toMatch(/BORGO_FRONT_DOWN_EXIT/);
  });

  test("it is told once the front's socket has not answered for that long, and not while it answers", async () => {
    const d = dir();
    const link = linkFromEnv({ BORGO_LINK_DIR: d }, anywhere)!;
    const front = Bun.serve({ unix: link.api, fetch: () => new Response("up") });
    let down = "";
    const watch = watchFront(link, 150, (why) => (down ||= why), 40);
    try {
      await Bun.sleep(350);
      expect(down).toBe("");
      front.stop(true);
      await until("the word that it is down", () => down !== "");
      expect(down).toContain("api.sock");
    } finally {
      clearInterval(watch);
      front.stop(true);
    }
  });
});

describe("who decides that the link is on", () => {
  const exportsOf = (d: string) => {
    const link = linkFromEnv({ BORGO_LINK_DIR: d }, anywhere)!;
    const seen: string[] = [];
    const front = Bun.serve({
      unix: link.api,
      fetch(req) {
        seen.push(`${new URL(req.url).pathname} ${req.headers.get("x-borgo-internal")}`);
        return Response.json({ result: "from the front" });
      },
    });
    return { link, seen, front };
  };
  const saved = { fetch: globalThis.fetch, dir: process.env.BORGO_LINK_DIR, key: process.env.BORGO_INTERNAL_KEY, port: process.env.API_PORT, dev: process.env.BORGO_DEV };
  afterEach(() => {
    globalThis.fetch = saved.fetch;
    linkOff();
    for (const [name, value] of [["BORGO_LINK_DIR", saved.dir], ["BORGO_INTERNAL_KEY", saved.key], ["API_PORT", saved.port], ["BORGO_DEV", saved.dev]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test("the name of the api resolves nowhere: a reserved .invalid name", () => {
    expect(new URL(LINK_API_ORIGIN).hostname.endsWith(".invalid")).toBe(true);
  });

  test("the server, once: an export goes down the socket it installed, whatever fetch has become since", async () => {
    const d = dir();
    const { link, seen, front } = exportsOf(d);
    try {
      process.env.BORGO_INTERNAL_KEY = KEY;
      delete process.env.API_PORT;
      installLink(link);
      expect(linkInstalled()).toBe(true);
      // something of the app's replaced fetch after the boot, and knows nothing of sockets
      const asked: string[] = [];
      globalThis.fetch = ((input: unknown) => {
        asked.push(String(input));
        return Promise.reject(new Error("not the link's fetch"));
      }) as unknown as typeof fetch;
      expect(await callExport<string>("Hello", [])).toBe("from the front");
      expect(seen).toEqual([`/__borgo/export/Hello ${KEY}`]);
      expect(asked).toEqual([]);
    } finally {
      front.stop(true);
    }
  });

  test("a process with the environment and without the link fails closed: the key goes nowhere", async () => {
    const d = dir();
    process.env.BORGO_LINK_DIR = d;
    process.env.BORGO_INTERNAL_KEY = KEY;
    process.env.API_PORT = "3501";
    delete process.env.BORGO_DEV;
    const asked: string[] = [];
    globalThis.fetch = ((input: unknown) => {
      asked.push(String(input));
      return Promise.resolve(Response.json({ result: "from whoever answers" }));
    }) as unknown as typeof fetch;
    let said = "";
    await callExport("Hello", []).catch((error) => (said = (error as Error).message));
    expect(said).toMatch(/BORGO_LINK_DIR.*not the render service/);
    expect(asked).toEqual([]);
  });
});

describe("the two sockets", () => {
  test("a request for the api's name goes to its socket, and no other request does", async () => {
    const d = dir();
    const link = linkFromEnv({ BORGO_LINK_DIR: d }, anywhere)!;
    const seen: string[] = [];
    const front = Bun.serve({
      unix: link.api,
      fetch(req) {
        seen.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get("x-borgo-internal")}`);
        return new Response("from the front");
      },
    });
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("from a port") });
    try {
      const fetchOverLink = linkFetch(fetch, link);
      const res = await fetchOverLink(`${LINK_API_ORIGIN}/api/hello`, { headers: { "X-Borgo-Internal": KEY } });
      expect(await res.text()).toBe("from the front");
      expect(await (await fetchOverLink(new URL(`${LINK_API_ORIGIN}/api/url`))).text()).toBe("from the front");
      expect(await (await fetchOverLink(new Request(`${LINK_API_ORIGIN}/api/request`, { method: "POST", body: "x" }))).text()).toBe("from the front");
      expect(seen).toEqual([`GET /api/hello ${KEY}`, "GET /api/url null", "POST /api/request null"]);
      // anything else is fetched as it always was: the key's socket is not a proxy for the world
      expect(await (await fetchOverLink(`http://127.0.0.1:${other.port}/`)).text()).toBe("from a port");
      expect(seen).toHaveLength(3);
    } finally {
      front.stop(true);
      other.stop(true);
    }
  });

  test("a socket file nobody answers on is replaced; one that answers, or a file, is not", async () => {
    const d = dir();
    const path = join(d, "render.sock");
    // nothing there
    await claimSocket(path);
    const live = Bun.serve({ unix: path, fetch: () => new Response("live") });
    try {
      let said = "";
      await claimSocket(path).catch((error) => (said = (error as Error).message));
      expect(said).toMatch(/already.*BORGO_E3123/);
      expect(existsSync(path)).toBe(true);
    } finally {
      live.stop(true);
    }
    writeFileSync(join(d, "notes.sock"), "notes");
    let said = "";
    await claimSocket(join(d, "notes.sock")).catch((error) => (said = (error as Error).message));
    expect(said).toMatch(/not a socket.*BORGO_E3123/);
    expect(existsSync(join(d, "notes.sock"))).toBe(true);
  });

  test("is not taken from a process that does not answer in time: only a refused dial says dead", async () => {
    const d = dir();
    const path = join(d, "render.sock");
    // a listener that is there, and a dial that got no answer from it: stopped, or its queue full
    const busy = Bun.serve({ unix: path, fetch: () => new Response("busy") });
    try {
      for (const code of ["ETIMEDOUT", "EAGAIN", "UNKNOWN"]) {
        let said = "";
        await claimSocket(path, async () => code).catch((error) => (said = (error as Error).message));
        // windows cannot look at a socket that is served, and refuses there
        expect(said).toMatch(process.platform === "win32" ? /BORGO_E3123/ : /did not answer.*BORGO_E3123/);
        expect(existsSync(path)).toBe(true);
      }
      expect(await (await fetch("http://render/", { unix: path } as RequestInit)).text()).toBe("busy");
    } finally {
      busy.stop(true);
    }
  });

  test("that is no longer this process's ends it: somebody else has the name", async () => {
    const d = dir();
    const path = join(d, "render.sock");
    writeFileSync(path, "mine");
    // as a socket's is, after the bind: what tells its time from that of its last change
    await Bun.sleep(30);
    chmodSync(path, 0o600);
    let lost = "";
    const watch = keepSocket(path, (why) => (lost = why), 20);
    try {
      await Bun.sleep(80);
      expect(lost).toBe("");
      // its mode changed is no other file
      chmodSync(path, 0o640);
      await Bun.sleep(80);
      expect(lost).toBe("");
      // the file made next has, on many a disk, the number of the one removed
      rmSync(path);
      writeFileSync(join(d, "other"), "theirs");
      renameSync(join(d, "other"), path);
      await Bun.sleep(120);
      expect(lost).toMatch(/BORGO_E3123/);
    } finally {
      clearInterval(watch);
    }
  });
});

describe("the render service's banner", () => {
  test("names the two sockets of the link, and no address nothing listens on", () => {
    const link = { dir: "/run/borgo", render: "/run/borgo/render.sock", api: "/run/borgo/api.sock" };
    const lines = renderBanner(link, 1, "http://api.sock.borgo.invalid");
    expect(lines.map((line) => line.where)).toEqual(["/run/borgo/render.sock", "/run/borgo/api.sock"]);
    expect(JSON.stringify(lines)).not.toContain("127.0.0.1");
    expect(JSON.stringify(lines)).not.toContain("invalid");
    for (const line of lines) expect(line.note).toContain("socket");
  });

  test("without a link it is the two loopback addresses, as before", () => {
    expect(renderBanner(null, 3001, "http://127.0.0.1:3501")).toEqual([
      { what: "render ", where: "http://127.0.0.1:3001", note: "loopback, behind the go front" },
      { what: "api    ", where: "http://127.0.0.1:3501", note: "the front's internal listener" },
    ]);
  });
});

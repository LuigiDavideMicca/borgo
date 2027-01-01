// `borgo mcp` over stdio, as a client drives it: one JSON-RPC message a line
// in, one a line out, and nothing else on stdout. Each tool is what a command
// of the CLI computes, asked for as JSON.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_PROTOCOL_VERSIONS, MCP_TOOLS, checkTarget, handleMessage, loopbackAddress } from "../src/mcp";
import { browserMayAsk } from "../src/check";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

type Reply = { jsonrpc: "2.0"; id?: number | string | null; result?: any; error?: { code: number; message: string } };

// a session: the process, and a reader that hands back one line per call
function session(cwd: string) {
  const proc = Bun.spawn([process.execPath, CLI, "mcp"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let held = "";
  const line = async (): Promise<string> => {
    for (;;) {
      const at = held.indexOf("\n");
      if (at !== -1) {
        const out = held.slice(0, at);
        held = held.slice(at + 1);
        return out;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error(`the server closed its output; it held ${JSON.stringify(held)}`);
      held += decoder.decode(value, { stream: true });
    }
  };
  let id = 0;
  return {
    proc,
    raw: async (text: string): Promise<Reply> => {
      proc.stdin.write(text + "\n");
      await proc.stdin.flush();
      return JSON.parse(await line()) as Reply;
    },
    notify(method: string, params?: unknown) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    async call(method: string, params?: unknown): Promise<Reply> {
      const mine = ++id;
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: mine, method, params }) + "\n");
      await proc.stdin.flush();
      const reply = JSON.parse(await line()) as Reply;
      expect(reply.id).toBe(mine);
      expect(reply.jsonrpc).toBe("2.0");
      return reply;
    },
    async end() {
      proc.stdin.end();
      const code = await Promise.race([proc.exited, new Promise<"late">((r) => setTimeout(() => r("late"), 10_000))]);
      if (code === "late") proc.kill();
      return code;
    },
  };
}

const text = (reply: Reply): string => {
  expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
  expect(reply.result.content[0].type).toBe("text");
  return reply.result.content[0].text as string;
};

describe("borgo mcp", () => {
  let dir = "";
  let s: ReturnType<typeof session>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "borgo-mcp-"));
    // an app in the shape of 1.7, so that the upgrade has something to plan
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "mcp-fixture", scripts: { dev: "borgo dev --tailwind", build: "borgo build" }, dependencies: { "borgo-framework": "^1.7.0", react: "^19.2.0", "react-dom": "^19.2.0" } }, null, 2),
    );
    mkdirSync(join(dir, "pages"));
    writeFileSync(join(dir, "pages", "index.tsx"), "export default function Index() {\n  return <main>hi</main>;\n}\n");
    s = session(dir);
  });

  afterAll(async () => {
    expect(await s.end()).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  test("initialize answers with a protocol version, the tools capability and who it is", async () => {
    const reply = await s.call("initialize", { protocolVersion: MCP_PROTOCOL_VERSIONS[0], capabilities: {}, clientInfo: { name: "test", version: "0" } });
    expect(reply.result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
    expect(reply.result.capabilities).toEqual({ tools: {} });
    expect(reply.result.serverInfo.name).toBe("borgo");
    expect(reply.result.serverInfo.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(typeof reply.result.instructions).toBe("string");
    // a notification is answered with nothing: the next line is the next reply
    s.notify("notifications/initialized");
    expect((await s.call("ping")).result).toEqual({});
  }, 60_000);

  test("tools/list names the seven tools, each with a schema", async () => {
    const reply = await s.call("tools/list");
    const tools = reply.result.tools as Array<{ name: string; description: string; inputSchema: { type: string } }>;
    expect(tools.map((t) => t.name)).toEqual(["routes", "packages", "errors", "doctor", "check", "docs_search", "upgrade_plan"]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe("object");
    }
    expect(MCP_TOOLS.map((t) => t.name)).toEqual(tools.map((t) => t.name));
  }, 60_000);

  test("docs_search finds the headings that hold the words", async () => {
    const reply = await s.call("tools/call", { name: "docs_search", arguments: { query: "error overlay" } });
    const found = JSON.parse(text(reply)) as Array<{ file: string; line: number; heading: string }>;
    expect(found.some((h) => h.file === "dev-experience.md" && /overlay/i.test(h.heading))).toBe(true);
    expect(reply.result.isError).toBe(false);
  }, 60_000);

  test("upgrade_plan is what `borgo upgrade --json` prints, and writes nothing", async () => {
    const before = await Bun.file(join(dir, "package.json")).text();
    const reply = await s.call("tools/call", { name: "upgrade_plan", arguments: { to: "2.0.0" } });
    const report = JSON.parse(text(reply)) as { version: number; pending: { total: number }; steps: Array<{ id: string }> };
    expect(report.version).toBe(1);
    expect(report.pending.total).toBeGreaterThan(0);
    expect(report.steps.map((step) => step.id)).toContain("2.0/tailwind-flag");
    expect(await Bun.file(join(dir, "package.json")).text()).toBe(before);
  }, 120_000);

  test("doctor is what `borgo doctor --json` prints", async () => {
    const reply = await s.call("tools/call", { name: "doctor", arguments: {} });
    const report = JSON.parse(text(reply)) as { version: number; checks: Array<{ name: string; status: string }> };
    expect(report.version).toBe(1);
    expect(report.checks.some((check) => check.name === "bun on PATH" || /bun/.test(check.name))).toBe(true);
  }, 120_000);

  test("errors says there is no dev session, then reads the one .borgo/dev.json names - on this machine only", async () => {
    const none = await s.call("tools/call", { name: "errors", arguments: {} });
    expect(text(none)).toContain("no borgo dev is running here");
    expect(none.result.isError).toBe(true);

    const hosts: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        hosts.push(new URL(req.url).pathname);
        // the dev server reads its errors to whoever has the secret of the file
        if (req.headers.get("x-borgo-dev") !== "ab".repeat(32)) return Response.json({ error: "no" }, { status: 403 });
        return Response.json({ version: 1, errors: [{ id: 1, kind: "render", message: "boom", route: "/" }] });
      },
    });
    try {
      mkdirSync(join(dir, ".borgo"), { recursive: true });
      const url = `http://127.0.0.1:${server.port}`;
      writeFileSync(join(dir, ".borgo", "dev.json"), JSON.stringify({ version: 1, pid: process.pid, port: server.port, url, secret: "ab".repeat(32), errors: `${url}/__borgo/dev/errors.json` }));
      const held = await s.call("tools/call", { name: "errors", arguments: {} });
      expect(JSON.parse(text(held)).errors[0].message).toBe("boom");
      expect(hosts).toEqual(["/__borgo/dev/errors.json"]);

      // a file that names another machine is not followed
      writeFileSync(join(dir, ".borgo", "dev.json"), JSON.stringify({ version: 1, pid: process.pid, port: 80, url: "http://203.0.113.9", errors: "http://203.0.113.9/__borgo/dev/errors.json" }));
      const far = await s.call("tools/call", { name: "errors", arguments: {} });
      expect(text(far)).toContain("not an address of this machine");
      expect(far.result.isError).toBe(true);
    } finally {
      server.stop(true);
      rmSync(join(dir, ".borgo"), { recursive: true, force: true });
    }
  }, 60_000);

  test("check refuses an address that is not http(s), before any process is started", async () => {
    const reply = await s.call("tools/call", { name: "check", arguments: { url: "file:///etc/passwd" } });
    expect(reply.error?.code).toBe(-32602);
    const flag = await s.call("tools/call", { name: "check", arguments: { url: "--help" } });
    expect(flag.error?.code).toBe(-32602);
  }, 60_000);

  // the attack: whoever writes the tool's arguments - a page the agent read,
  // a file of a repository - sends the crawler, and with browser: true a
  // browser that runs what it finds, at the cloud's metadata address or a
  // machine of the network
  test("check goes to this machine and nowhere else, unless the person who started the server said otherwise", async () => {
    const far = ["http://169.254.169.254/latest/meta-data/", "http://192.168.1.1/", "http://10.0.0.5:8080/", "http://[fd00::1]/", "http://0.0.0.0:3000/", "http://2130706433.example/", "http://127.0.0.1.example/"];
    const resolve = async (name: string) => (name === "2130706433.example" || name === "127.0.0.1.example" ? ["203.0.113.9"] : []);
    for (const url of far) {
      const reply = (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check", arguments: { url, browser: true } } }, { cwd: dir, resolve })) as Reply;
      expect(reply.error?.code, url).toBe(-32602);
      expect(reply.error?.message).toContain("--allow-remote-check");
    }
    // through the process a client starts, too
    const spawned = await s.call("tools/call", { name: "check", arguments: { url: "http://169.254.169.254/latest/meta-data/" } });
    expect(spawned.error?.code).toBe(-32602);
    expect(spawned.error?.message).toContain("--allow-remote-check");
  }, 60_000);

  test("a name is what it resolves to, every address of it, and it is the address that is crawled", async () => {
    expect(loopbackAddress("127.0.0.1")).toBe(true);
    expect(loopbackAddress("127.8.9.10")).toBe(true);
    expect(loopbackAddress("::1")).toBe(true);
    expect(loopbackAddress("::ffff:127.0.0.1")).toBe(true);
    for (const ip of ["0.0.0.0", "10.0.0.1", "169.254.169.254", "192.168.1.1", "128.0.0.1", "::", "fe80::1", "::ffff:10.0.0.1", "127.0.0.1.evil", "localhost", ""]) expect(loopbackAddress(ip)).toBe(false);

    const names: Record<string, string[]> = {
      "app.test": ["127.0.0.1"],
      // the DNS trick: one loopback answer among others, or a name that changes its answer
      "rebind.test": ["127.0.0.1", "10.0.0.5"],
      "metadata.test": ["169.254.169.254"],
      "six.test": ["::1"],
      "none.test": [],
    };
    const ctx = { cwd: dir, resolve: async (name: string) => names[name] ?? [] };
    expect(await checkTarget("http://127.0.0.1:3000/", ctx)).toBe("http://127.0.0.1:3000/");
    expect(await checkTarget("http://[::1]:3000/", ctx)).toBe("http://[::1]:3000/");
    // resolved once, here, and the address is what the crawler is given: a second answer is never asked for
    expect(await checkTarget("http://app.test:3000/x?y=1", ctx)).toBe("http://127.0.0.1:3000/x?y=1");
    expect(await checkTarget("http://six.test:3000/", ctx)).toBe("http://[::1]:3000/");
    for (const name of ["rebind.test", "metadata.test", "none.test"]) {
      await expect(checkTarget(`http://${name}:3000/`, ctx)).rejects.toThrow("--allow-remote-check");
    }
    // credentials in an address are not carried anywhere
    await expect(checkTarget("http://user:pw@127.0.0.1:3000/", ctx)).rejects.toThrow();
    // said by the person who started the server: any address, as given
    expect(await checkTarget("https://staging.example/", { ...ctx, allowRemoteCheck: true })).toBe("https://staging.example/");
  });

  test("a redirect that leads off the address checked is not followed, and the browser pass asks this machine only", async () => {
    let elsewhere = 0;
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (elsewhere++, new Response("<html><head><title>x</title></head><body>other</body></html>", { headers: { "content-type": "text/html" } })) });
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/away") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${other.port}/secret` } });
        if (path === "/") return new Response(`<!doctype html><html lang="en"><head><title>home</title><meta name="description" content="d"></head><body><a href="/away">away</a><a href="http://127.0.0.1:${other.port}/linked">out</a></body></html>`, { headers: { "content-type": "text/html" } });
        return new Response("no", { status: 404 });
      },
    });
    try {
      const reply = (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check", arguments: { url: `http://127.0.0.1:${app.port}` } } }, { cwd: dir })) as Reply;
      expect(text(reply)).toContain('"pages"');
      expect(elsewhere).toBe(0);
    } finally {
      app.stop(true);
      other.stop(true);
    }
    // what the browser of the check may ask for when it is this machine's alone
    for (const url of ["http://127.0.0.1:3000/x", "http://localhost:3000/", "http://[::1]:3000/a.js", "data:text/plain,x", "blob:http://127.0.0.1:3000/1", "about:blank"]) expect(browserMayAsk(url, true)).toBe(true);
    for (const url of ["http://169.254.169.254/latest/meta-data/", "http://192.168.1.1/", "https://example.com/a.js", "http://127.0.0.1.example/", "ws://10.0.0.5/", "file:///etc/passwd", "not a url"]) {
      expect(browserMayAsk(url, true)).toBe(false);
      expect(browserMayAsk(url, false)).toBe(true);
    }
  }, 120_000);

  test("borgo mcp --allow-remote-check is the one argument it takes", async () => {
    const bad = Bun.spawnSync([process.execPath, CLI, "mcp", "--allow-everything"], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString()).toContain("--allow-remote-check");
    const open = Bun.spawn([process.execPath, CLI, "mcp", "--allow-remote-check"], { cwd: dir, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
    // an address that is refused without the flag gets as far as the checker, which finds nobody there
    open.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check", arguments: { url: "http://127.0.0.1:1/", max_pages: 1 } } })}\n`);
    open.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "check", arguments: { url: "http://192.0.2.1:9/", max_pages: 1 } } })}\n`);
    open.stdin.end();
    const out = await new Response(open.stdout).text();
    expect(await open.exited).toBe(0);
    const replies = out.trim().split("\n").map((line) => JSON.parse(line) as Reply);
    expect(replies).toHaveLength(2);
    for (const reply of replies) expect(reply.error).toBeUndefined();
  }, 120_000);

  test("what is not understood is answered as JSON-RPC says", async () => {
    expect((await s.call("resources/list")).error?.code).toBe(-32601);
    expect((await s.call("tools/call", { name: "deploy", arguments: {} })).error?.code).toBe(-32602);
    expect((await s.call("tools/call", { name: "docs_search", arguments: { query: 7 } })).error?.code).toBe(-32602);
    const parse = await s.raw("{not json");
    expect(parse.error?.code).toBe(-32700);
    expect(parse.id).toBeNull();
    const shape = await s.raw(JSON.stringify({ id: 99, method: "ping" }));
    expect(shape.error?.code).toBe(-32600);
  }, 60_000);
});

test("a notification, and a reply from the client, are answered with nothing", async () => {
  const ctx = { cwd: process.cwd() };
  expect(await handleMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} }, ctx)).toBeNull();
  expect(await handleMessage({ jsonrpc: "2.0", id: 4, result: {} }, ctx)).toBeNull();
});

test("an older protocol version a client asks for is the one answered; an unknown one gets the newest", async () => {
  const ctx = { cwd: process.cwd() };
  const old = MCP_PROTOCOL_VERSIONS[MCP_PROTOCOL_VERSIONS.length - 1]!;
  expect(((await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: old } }, ctx)) as Reply).result.protocolVersion).toBe(old);
  expect(((await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }, ctx)) as Reply).result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
});

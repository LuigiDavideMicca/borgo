// `borgo mcp` over stdio, as a client drives it: one JSON-RPC message a line
// in, one a line out, and nothing else on stdout. Each tool is what a command
// of the CLI computes, asked for as JSON.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_PROTOCOL_VERSIONS, MCP_TOOLS, handleMessage } from "../src/mcp";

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

  test("tools/list names the six tools, each with a schema", async () => {
    const reply = await s.call("tools/list");
    const tools = reply.result.tools as Array<{ name: string; description: string; inputSchema: { type: string } }>;
    expect(tools.map((t) => t.name)).toEqual(["routes", "errors", "doctor", "check", "docs_search", "upgrade_plan"]);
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
        return Response.json({ version: 1, errors: [{ id: 1, kind: "render", message: "boom", route: "/" }] });
      },
    });
    try {
      mkdirSync(join(dir, ".borgo"), { recursive: true });
      const url = `http://127.0.0.1:${server.port}`;
      writeFileSync(join(dir, ".borgo", "dev.json"), JSON.stringify({ version: 1, pid: process.pid, port: server.port, url, errors: `${url}/__borgo/dev/errors.json` }));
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

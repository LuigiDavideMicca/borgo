// `borgo mcp`: the Model Context Protocol over stdio, for an editor or an
// agent that asks the app about itself. One JSON-RPC 2.0 message a line on
// stdin, one a line on stdout, and nothing else there; no listener is opened.
//
// Each tool is a command of this CLI asked for its JSON, run as a process of
// its own in the app's directory: what a tool answers is what the command
// prints, so the two cannot drift, and whatever a command writes to stdout
// stays out of this one's, which is the protocol's. The one tool that is not
// a command, `errors`, reads the address `borgo dev` wrote in .borgo/dev.json.
//
// Written by hand, with no dependency: initialize, ping, tools/list and
// tools/call are all of the protocol a server of tools needs.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { docsDir, searchDocs } from "./docs-cli";

// the revisions this server answers, the newest first
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

// how long a command may run before it is stopped, and how much of what it
// printed is handed on
const TOOL_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 300_000;
const MAX_OUTPUT = 1024 * 1024;
// a line of input longer than this is not a message of this protocol
const MAX_LINE = 4 * 1024 * 1024;

type Json = Record<string, unknown>;
type Outcome = { text: string; isError: boolean };
export type McpContext = {
  cwd: string;
  // `borgo mcp --allow-remote-check`: said by the person who started the
  // server, never by a message. Without it `check` goes to this machine only
  allowRemoteCheck?: boolean;
  // every address a name has; the system's resolver unless a test gives one
  resolve?: (name: string) => Promise<string[]>;
};

class Refused extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

const cli = () => resolve(import.meta.dir, "cli.ts");

// a command of this CLI, in the app's directory: an argv, never a shell line
async function command(ctx: McpContext, argv: string[], timeout = TOOL_TIMEOUT_MS, env: Record<string, string> = {}): Promise<Outcome> {
  const proc = Bun.spawn([process.execPath, cli(), ...argv], { windowsHide: true,
    cwd: ctx.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", BORGO_TAILWIND: "1", ...env },
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    proc.kill();
  }, timeout);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  if (late) return { text: `borgo ${argv[0]} did not finish in ${timeout / 1000}s and was stopped`, isError: true };
  const said = out.trim() || err.trim();
  // a command that found something exits 1 and has still answered: the
  // answer is its JSON. One that printed no JSON has failed
  const answered = said.startsWith("{") || said.startsWith("[");
  const text = said.length > MAX_OUTPUT ? `${said.slice(0, MAX_OUTPUT)}\n... cut at ${MAX_OUTPUT} characters` : said;
  return { text: text || `borgo ${argv[0]} exited ${code} and printed nothing`, isError: !answered };
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// the errors of the running `borgo dev`, from the address it wrote down
async function devErrors(ctx: McpContext): Promise<Outcome> {
  const file = join(ctx.cwd, ".borgo", "dev.json");
  if (!existsSync(file)) return { text: "no borgo dev is running here: .borgo/dev.json is written when it starts and removed when it stops. Start `borgo dev`, load the page that fails, and ask again.", isError: true };
  let address: URL;
  let secret = "";
  try {
    const session = JSON.parse(readFileSync(file, "utf8")) as { errors?: unknown; secret?: unknown };
    address = new URL(String(session.errors));
    // what the dev server reads the errors to: written in the file for a tool like this one
    if (typeof session.secret === "string" && /^[0-9a-f]{16,128}$/.test(session.secret)) secret = session.secret;
  } catch {
    return { text: ".borgo/dev.json does not name where the errors are read: it is not one `borgo dev` of this version wrote", isError: true };
  }
  // the file is the app's, and an app's file does not decide where this
  // process sends a request: the dev server is on this machine or nowhere
  if (address.protocol !== "http:" || !LOOPBACK.has(address.hostname) || address.pathname !== "/__borgo/dev/errors.json") {
    return { text: `.borgo/dev.json names ${address.origin}${address.pathname}, which is not an address of this machine's borgo dev: nothing was asked of it`, isError: true };
  }
  try {
    const res = await fetch(address, { signal: AbortSignal.timeout(5_000), redirect: "error", headers: secret ? { "X-Borgo-Dev": secret } : {} });
    const text = (await res.text()).slice(0, MAX_OUTPUT);
    return res.ok ? { text, isError: false } : { text: `borgo dev answered ${res.status} at ${address.pathname}`, isError: true };
  } catch {
    return { text: `borgo dev does not answer at ${address.origin}: the session .borgo/dev.json names has stopped without removing it`, isError: true };
  }
}

const text = (args: Json, name: string): string | undefined => {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Refused(INVALID_PARAMS, `"${name}" is a string`);
  return value;
};

const httpUrl = (value: string, name: string): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Refused(INVALID_PARAMS, `"${name}" is an address, as http://127.0.0.1:3000`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Refused(INVALID_PARAMS, `"${name}" is an http(s) address`);
  // as the URL parsed it: nothing of the given string reaches the argv unread
  return url.href;
};

// an address of this machine, written as an address: 127.0.0.0/8, ::1, and
// the first of those as IPv6 writes it. Not a name, and not 0.0.0.0
export function loopbackAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return ip.startsWith("127.");
  if (kind !== 6) return false;
  const low = ip.toLowerCase();
  if (low === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
  return mapped !== null && isIP(mapped[1]!) === 4 && mapped[1]!.startsWith("127.");
}

const systemResolve = async (name: string): Promise<string[]> => (await lookup(name, { all: true, verbatim: true })).map((found) => found.address);

// Where `check` may be sent. Its argument is written by whoever writes the
// tool call - in the end, by whatever text the agent read - and a crawler, or
// a browser that runs the scripts it finds, is not sent by that to the
// address a cloud keeps its credentials at or to a machine of the network.
// So: this machine. An address is one of its loopback addresses; a name is
// resolved here, once, every answer of it has to be one, and the crawler is
// handed the address - a name that answers differently a moment later is
// never asked again. `--allow-remote-check` lifts all of it
export async function checkTarget(value: string, ctx: McpContext): Promise<string> {
  const href = httpUrl(value, "url");
  if (ctx.allowRemoteCheck) return href;
  const url = new URL(href);
  if (url.username || url.password) throw new Refused(INVALID_PARAMS, '"url" carries no user or password');
  const refuse = (why: string) =>
    new Refused(INVALID_PARAMS, `"url" is ${why}: check goes to this machine only (127.0.0.1, localhost, [::1]). To check another, the person who starts the server passes: borgo mcp --allow-remote-check`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!loopbackAddress(host)) throw refuse("not an address of this machine");
    return url.href;
  }
  let addresses: string[];
  try {
    addresses = await (ctx.resolve ?? systemResolve)(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) throw refuse("a name that resolves to nothing");
  if (!addresses.every(loopbackAddress)) throw refuse("a name that does not resolve to this machine alone");
  url.hostname = isIP(addresses[0]!) === 6 ? `[${addresses[0]}]` : addresses[0]!;
  return url.href;
}

// what the build recorded of the app's packages: two files, read and never run
function packagesOf(ctx: McpContext): Outcome {
  const read = (name: string): unknown => {
    try {
      return JSON.parse(readFileSync(join(ctx.cwd, ".borgo", name), "utf8"));
    } catch {
      return null;
    }
  };
  const ts = read("packages.json") as { packages?: unknown } | null;
  const go = read("api-packages.json");
  if (!ts && !go) {
    return {
      text: existsSync(join(ctx.cwd, "packages.ts"))
        ? "packages.ts is here and no build has recorded it yet: run `borgo build`, or `borgo dev`, which writes .borgo/packages.json"
        : JSON.stringify({ version: 1, packages: [], go: [] }),
      isError: existsSync(join(ctx.cwd, "packages.ts")),
    };
  }
  return { text: JSON.stringify({ version: 1, packages: ts?.packages ?? [], go: go ?? [] }).slice(0, MAX_OUTPUT), isError: false };
}

type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, Json>; required?: string[]; additionalProperties: false };
  run(args: Json, ctx: McpContext): Promise<Outcome>;
};

export const MCP_TOOLS: Tool[] = [
  {
    name: "routes",
    description: "Every address the app answers - pages with their file and how each is rendered, api routes with their Go source line, method, guard and limit - as `borgo routes --json` prints them.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (_args, ctx) => command(ctx, ["routes", "--json"]),
  },
  {
    name: "packages",
    description: "The packages this app lists in packages.ts and mounts in Go, each with what it adds - pages and their mount, routes, tables, additions to the content security policy and whether the app accepted them, head tags, settings, commands - as the last `borgo build` or `borgo dev` recorded it in .borgo/packages.json and .borgo/api-packages.json. Read from those files: no code of a package runs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (_args, ctx) => packagesOf(ctx),
  },
  {
    name: "errors",
    description: "The last errors of the running `borgo dev` - render, build and browser errors, each with its message, cause chain, source frames and BORGO_E code - as GET /__borgo/dev/errors.json answers them. Says so when no dev session is running.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (_args, ctx) => devErrors(ctx),
  },
  {
    name: "doctor",
    description: "Whether this machine and this app can run borgo - bun, go, ports, dependencies, generated types - as `borgo doctor --json` prints it: each check with its status, its BORGO_E code and the command that fixes it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (_args, ctx) => command(ctx, ["doctor", "--json"]),
  },
  {
    name: "check",
    description: "Crawls a running app and reports broken links, missing metadata, pages that fail and layout that overflows a phone, as `borgo check --json` prints it. The app must be running at the address; without one, borgo's own default is used. The browser pass is off unless asked for.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Where the app answers, as http://127.0.0.1:3000." },
        max_pages: { type: "integer", minimum: 1, maximum: 100000, description: "How many pages at most. Default 500." },
        browser: { type: "boolean", description: "Also open each page in a browser at phone widths. Slower; needs Playwright's browsers." },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const argv = ["check"];
      const url = text(args, "url");
      if (url !== undefined) argv.push(await checkTarget(url, ctx));
      const max = args.max_pages;
      if (max !== undefined) {
        if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 100_000) throw new Refused(INVALID_PARAMS, '"max_pages" is a whole number from 1 to 100000');
        argv.push("--max-pages", String(max));
      }
      if (args.browser !== undefined && typeof args.browser !== "boolean") throw new Refused(INVALID_PARAMS, '"browser" is true or false');
      argv.push(args.browser === true ? "--browser" : "--no-browser", "--json");
      // and the browser of the check, where there is one, asks this machine
      // alone for whatever the pages name (check.ts, browserMayAsk)
      return command(ctx, argv, CHECK_TIMEOUT_MS, ctx.allowRemoteCheck ? {} : { BORGO_CHECK_LOOPBACK_ONLY: "1" });
    },
  },
  {
    name: "docs_search",
    description: "Searches the documentation that ships with the installed borgo - the pages of this exact version - and answers the headings that hold every word, each with its file and line. Read the page from the package's docs/ folder, or with `borgo docs <page>`.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to look for, as: error overlay" } },
      required: ["query"],
      additionalProperties: false,
    },
    async run(args) {
      const query = text(args, "query");
      if (query === undefined) throw new Refused(INVALID_PARAMS, '"query" is the words to look for');
      const dir = docsDir();
      if (!dir) return { text: "this copy of borgo carries no docs/ folder", isError: true };
      const found = searchDocs(dir, query.split(/\s+/)).slice(0, 50);
      return { text: JSON.stringify(found.map(({ file, line, heading }) => ({ file, line, heading, path: join(dir, file).replaceAll("\\", "/") })), null, 2), isError: false };
    },
  },
  {
    name: "upgrade_plan",
    description: "What moving this app to the installed borgo asks: every rewrite `borgo upgrade --write` would make and every step left to a person, by file and line, as `borgo upgrade --json` prints it. It is the plan: nothing is written.",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string", description: "The version to plan for, as 2.0.0. Default: the installed one." } },
      additionalProperties: false,
    },
    run(args, ctx) {
      const to = text(args, "to");
      if (to !== undefined && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(to)) throw new Refused(INVALID_PARAMS, '"to" is a version, as 2.0.0');
      return command(ctx, ["upgrade", "--json", ...(to ? ["--to", to] : [])]);
    },
  },
];

const ownVersion = (): string => {
  try {
    return String((JSON.parse(readFileSync(resolve(import.meta.dir, "..", "package.json"), "utf8")) as { version?: unknown }).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
};

const INSTRUCTIONS =
  "Tools that answer about the borgo app in the working directory. `routes` for what the app answers and where each route is written; `errors` for what the running `borgo dev` last failed on; `doctor` when a command of borgo fails to start; `upgrade_plan` before changing borgo's version; `docs_search` for the documentation of the installed version, which is the one to trust. Every answer is JSON. An error carries a BORGO_E#### code: `docs_search` for it finds its section in errors.md.";

async function dispatch(method: string, params: Json, ctx: McpContext): Promise<unknown> {
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const version = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked as string) ? (asked as string) : MCP_PROTOCOL_VERSIONS[0];
      return { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: "borgo", version: ownVersion() }, instructions: INSTRUCTIONS };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    case "tools/call": {
      const tool = MCP_TOOLS.find((t) => t.name === params.name);
      if (!tool) throw new Refused(INVALID_PARAMS, `unknown tool ${JSON.stringify(params.name)}: there are ${MCP_TOOLS.map((t) => t.name).join(", ")}`);
      const args = params.arguments ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Refused(INVALID_PARAMS, '"arguments" is an object');
      const unknown = Object.keys(args).find((key) => !Object.hasOwn(tool.inputSchema.properties, key));
      if (unknown !== undefined) throw new Refused(INVALID_PARAMS, `${tool.name} takes no "${unknown}"`);
      const outcome = await tool.run(args as Json, ctx);
      return { content: [{ type: "text", text: outcome.text }], isError: outcome.isError };
    }
    default:
      throw new Refused(METHOD_NOT_FOUND, `${method} is not a method of this server: it has initialize, ping, tools/list and tools/call`);
  }
}

const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0" as const, id: id ?? null, error: { code, message } });

// one message in, one reply out - or null, for what is answered with nothing
export async function handleMessage(message: unknown, ctx: McpContext): Promise<Json | null> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return failure(null, INVALID_REQUEST, "a message is one JSON-RPC 2.0 object");
  const { jsonrpc, id, method, params } = message as Json;
  const hasId = typeof id === "string" || typeof id === "number";
  if (jsonrpc !== "2.0") return failure(hasId ? id : null, INVALID_REQUEST, 'a message says "jsonrpc": "2.0"');
  // a reply to something this server never asked
  if (method === undefined) return null;
  if (typeof method !== "string") return failure(hasId ? id : null, INVALID_REQUEST, '"method" is a string');
  // a notification: done or ignored, never answered
  if (!hasId) return null;
  if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) return failure(id, INVALID_PARAMS, '"params" is an object');
  try {
    return { jsonrpc: "2.0", id, result: await dispatch(method, (params ?? {}) as Json, ctx) };
  } catch (error) {
    if (error instanceof Refused) return failure(id, error.code, error.message);
    return failure(id, INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
  }
}

// reads stdin to its end, a line at a time, and answers each in the order it
// came: a client that sends two calls gets two replies, the first first
export async function mcpCommand(argv: readonly string[], given: McpContext = { cwd: process.cwd() }): Promise<number> {
  if (argv.some((arg) => arg !== "--allow-remote-check")) {
    console.error("  usage: borgo mcp [--allow-remote-check]   (the Model Context Protocol over stdio)\n  --allow-remote-check   let the check tool crawl an address that is not this machine");
    return 1;
  }
  const ctx: McpContext = { ...given, ...(argv.includes("--allow-remote-check") ? { allowRemoteCheck: true } : {}) };
  const say = (reply: Json) => process.stdout.write(`${JSON.stringify(reply)}\n`);
  const decoder = new TextDecoder();
  let held = "";
  const answer = async (line: string) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      say(failure(null, PARSE_ERROR, "a message is one line of JSON"));
      return;
    }
    const reply = await handleMessage(message, ctx);
    if (reply) say(reply);
  };
  for await (const chunk of process.stdin as unknown as AsyncIterable<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    for (let at = held.indexOf("\n"); at !== -1; at = held.indexOf("\n")) {
      const line = held.slice(0, at);
      held = held.slice(at + 1);
      await answer(line);
    }
    if (held.length > MAX_LINE) {
      held = "";
      say(failure(null, INVALID_REQUEST, `a message is at most ${MAX_LINE} characters on one line`));
    }
  }
  await answer(held);
  return 0;
}

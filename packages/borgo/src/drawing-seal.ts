// What the process of the second drawing (drawing-process.ts) may not do: change anything outside of itself. It loads
// the app as the server does, and draws pages that were drawn already, so whatever it would write, send or start was
// written, sent or started once. Each way out that Bun has built in is taken away here, before a file of the app's is
// loaded (drawing-first.ts):
//   - while a page is drawn, using one ends the drawing (`ends`);
//   - while the app loads, what a module does at its top - a folder made, a log opened, a pool of connections - is let
//     run into nothing, so that the app loads.
// Bun.fetch cannot be taken away: Bun does not let its property be written, and `import { fetch } from "bun"` is that
// function too. So the process is begun with a proxy nobody can be behind (drawingCommand), which Bun's own client
// asks for every address, and the app cannot change it.
//
// test/drawing-ways.txt holds each name this Bun has in what is read here, and is a decision for each. A program is
// not a prison all the same: what is left open is said in docs/intarsio.md.
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";

const load = createRequire(import.meta.url);
type Functions = Record<string, any>;

const PROXIES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
// (port 0 is nobody's: a connection to it cannot be made)
const NOBODY = "http://127.0.0.1:0";
const NAME = "globalThis.__borgoSealed";

// what a process that runs reads of a bunfig.toml. The rest - [install], which may hold a token, [test], [run] - is not
// copied beside the build
const READ_BY_A_RUN = ["preload", "define", "loader", "jsx", "jsxFactory", "jsxFragment", "jsxImportSource", "smol", "logLevel", "console", "serve"];

/** How a file is run sealed, in an app's folder: with the app's own bunfig.toml, but for its order. The seal goes
 * before its `preload`, which still runs: a plugin the pages need may be in it. `read`: for when it runs, and the
 * file that says so has been read. */
export function drawingCommand(root: string, file: string, args: string[] = [], env: Record<string, string | undefined> = process.env): { cmd: string[]; env: Record<string, string | undefined>; read: () => void } {
  let own: Functions = {};
  try {
    own = Bun.TOML.parse(readFileSync(join(root, "bunfig.toml"), "utf8")) as Functions;
  } catch {
    // (there is none)
  }
  const { preload, define, ...rest } = Object.fromEntries(READ_BY_A_RUN.filter((name) => Object.hasOwn(own, name)).map((name) => [name, own[name]])) as Functions;
  const config = {
    ...rest,
    preload: [join(import.meta.dir, "drawing-first.ts").replaceAll("\\", "/"), ...[preload ?? []].flat()],
    // `Bun` where a file says it: the one whose fetch is taken away as well
    define: { ...(define as object), Bun: NAME, "globalThis.Bun": NAME },
  };
  const at = join(root, ".borgo", "drawing.toml");
  mkdirSync(join(root, ".borgo"), { recursive: true });
  writeFileSync(at, Bun.TOML.stringify(config), { mode: 0o600 });
  const read = () => {
    try {
      rmSync(at, { force: true });
    } catch {}
  };
  const proxied = Object.fromEntries(PROXIES.flatMap((name) => [name, name.toLowerCase()]).map((name) => [name, NOBODY]));
  return { cmd: [process.execPath, `--config=${at}`, file, ...args], env: { ...env, ...proxied, NO_PROXY: "", no_proxy: "" }, read };
}

// `ends`: something that is taken away was used. `fetch`: what every fetch of the process is, once there are pages
export const sealed: { ends: (what: string) => void; fetch: ((input: any, init?: RequestInit) => Promise<Response>) | null } = { ends: () => {}, fetch: null };

const WRITES = "appendFile chmod chown copyFile cp fchmod fchown ftruncate futimes lchmod lchown link lutimes mkdir mkdtemp mkdtempDisposable rename rm rmdir symlink truncate unlink utimes write writeFile writev".split(" ");
const QUERIES = "lookup lookupService resolve resolve4 resolve6 resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse prefetch".split(" ");

/** Takes them away. What it gives are the names it could not. */
export function seal(): string[] {
  // (not by its name, which stands for the sealed one here as well: `define`, above)
  const real = Reflect.get(globalThis, "Bun") as Functions;
  const left: string[] = [];
  const ends = (what: string) => sealed.ends(what);
  const nothing = new Promise<never>(() => {});
  const put = (on: object, name: string, value: unknown) => {
    if (!(name in on)) return;
    try {
      (on as Functions)[name] = value;
      if ((on as Functions)[name] === value) return;
    } catch {}
    try {
      Object.defineProperty(on, name, { value, configurable: true, writable: true });
    } catch {
      left.push(name);
    }
  };
  const refuses = (name: string) =>
    function (): never {
      ends(name);
      throw new Error(`${name} does nothing in the second drawing of borgo dev`);
    };
  // stands for a client that is made at the top of a module: whatever it is asked for is another of it
  const stub = (name: string): any =>
    new Proxy(function () {}, {
      get: (_, key) => (key === "then" ? undefined : key === Symbol.toPrimitive ? () => name : stub(name)),
      apply: () => (ends(name), stub(name)),
      construct: () => stub(name) as object,
    });

  const fetches = Object.assign(
    async (input: unknown, init?: RequestInit): Promise<Response> => {
      if (sealed.fetch) return sealed.fetch(input, init);
      ends("fetch");
      throw new TypeError("fetch sends nothing from the second drawing of borgo dev");
    },
    { preconnect: () => {} },
  );
  put(globalThis, "fetch", fetches);
  // (and the proxy that holds Bun's own client is not changed by an app that sets one)
  const held = /^(https?|all|no)_proxy$/i;
  const env = process.env;
  const kept = new Proxy(env, {
    set: (on, key, value) => held.test(String(key)) || Reflect.set(on, key, value),
    defineProperty: (on, key, how) => held.test(String(key)) || Reflect.defineProperty(on, key, how),
    deleteProperty: (on, key) => held.test(String(key)) || Reflect.deleteProperty(on, key),
  });
  put(process, "env", kept);

  const fs = load("node:fs") as Functions;
  const [write, writeSync, open, openSync, openPromise] = [fs.write!, fs.writeSync!, fs.open!, fs.openSync!, fs.promises.open!];
  // (the terminal is a file too, and this process has none: what is written there goes nowhere)
  const terminal = (name: string, args: unknown[]) => /^writev?$/.test(name) && (args[0] === 1 || args[0] === 2);
  for (const name of WRITES) {
    put(fs, name, (...args: unknown[]) => {
      if (terminal(name, args)) return write(...args);
      ends(`fs.${name}`);
      const back = args.at(-1);
      if (typeof back === "function") queueMicrotask(() => back(null));
    });
    put(fs, `${name}Sync`, (...args: unknown[]) => (terminal(name, args) ? writeSync(...args) : ends(`fs.${name}Sync`)));
    put(fs.promises, name, async () => ends(`fs.promises.${name}`));
  }
  const reads = (flags: unknown) => flags === undefined || flags === null || flags === "r" || flags === "rs" || flags === 0 || typeof flags === "function";
  put(fs, "open", (...args: unknown[]) => (reads(args[1]) ? open(...args) : refuses("fs.open")()));
  put(fs, "openSync", (...args: unknown[]) => (reads(args[1]) ? openSync(...args) : refuses("fs.openSync")()));
  put(fs.promises, "open", async (...args: unknown[]) => (reads(args[1]) ? openPromise(...args) : refuses("fs.promises.open")()));
  const nowhere = () => new Writable({ write: (_part, _encoding, done) => done() });
  for (const name of ["createWriteStream", "WriteStream", "FileWriteStream", "Utf8Stream"]) {
    put(fs, name, function () {
      return ends(`fs.${name}`), nowhere();
    });
  }

  // a connection that is never made: whoever waits for it waits, and goes with the process
  const unmade = (name: string) => () => (ends(name), new Socket());
  const inert = (what: string) =>
    function (this: unknown) {
      return ends(what), this;
    };
  put(Socket.prototype, "connect", inert("a connection"));
  for (const module of ["node:net", "node:tls", "node:http2", "_tls_wrap"]) for (const name of ["connect", "createConnection"]) put(load(module), name, unmade(`${module}'s ${name}`));
  for (const module of ["net", "tls", "http", "https"]) put(load(`node:${module}`).Server.prototype, "listen", inert("listen"));
  for (const name of ["createServer", "createSecureServer", "performServerHandshake"]) put(load("node:http2"), name, () => stub(`http2.${name}`));
  for (const [module, names] of [
    ["http", ["request", "get", "ClientRequest", "WebSocket"]],
    ["_http_client", ["ClientRequest"]],
    ["https", ["request", "get"]],
    ["dgram", ["createSocket", "Socket"]],
    ["dns", QUERIES],
    ["dns/promises", QUERIES],
    ["child_process", ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork", "ChildProcess"]],
    ["cluster", ["fork", "Worker"]],
    ["worker_threads", ["Worker"]],
    ["inspector", ["open"]],
    ["inspector/promises", ["open"]],
    ["os", ["setPriority"]],
    ["http2", ["ClientHttp2Session"]],
    ["v8", ["writeHeapSnapshot", "setHeapSnapshotNearHeapLimit"]],
    ["trace_events", ["createTracing"]],
  ] as const) for (const name of names) put(load(`node:${module}`.replace("node:_", "_")), name, refuses(`${module}.${name}`));
  for (const dns of [load("node:dns").Resolver, load("node:dns/promises").Resolver]) for (const name of QUERIES) put(dns.prototype, name, refuses(`dns.${name}`));
  for (const name of ["startRemoteDebugger", "startSamplingProfiler"]) put(load("bun:jsc"), name, refuses(name));
  for (const name of ["enableCompileCache", "flushCompileCache"]) put(load("node:module"), name, () => ({}));
  for (const name of ["start", "REPLServer"]) put(load("node:repl"), name, stub(`repl.${name}`));
  put(load("node:wasi"), "WASI", stub("WASI"));
  // (a realm has a fetch and a Bun of its own)
  put(globalThis, "ShadowRealm", refuses("ShadowRealm"));

  // what Bun answers for itself where a package of that name is asked for
  const undici = load("undici") as Functions;
  for (const name of ["request", "stream", "pipeline", "connect", "upgrade", "ping", "WebSocket", "EventSource", "buildConnector"]) put(undici, name, refuses(`undici.${name}`));
  for (const name of ["Agent", "BalancedPool", "Client", "Dispatcher", "EnvHttpProxyAgent", "Pool", "ProxyAgent", "RetryAgent"]) put(undici, name, stub(`undici.${name}`));
  put(undici, "fetch", fetches);
  const node = load("node-fetch") as Functions;
  for (const name of ["fetch", "default"]) put(node, name, fetches);
  // (its class is made by way of what it extends, and is the module itself: it cannot be another)
  const ws = load("ws") as Functions;
  for (const name of ["WebSocket", "WebSocketServer", "Server"]) {
    if (typeof ws[name] === "function") Object.setPrototypeOf(ws[name], refuses(`ws.${name}`));
  }
  put(ws, "createWebSocketStream", refuses("ws.createWebSocketStream"));

  // code of the machine, which nothing here could hold
  const ffi = load("bun:ffi") as Functions;
  for (const name of ["dlopen", "linkSymbols", "cc", "CFunction", "JSCallback", "native"]) put(ffi, name, stub(`bun:ffi's ${name}`));
  for (const name of ["dlopen", "linkSymbols", "callback", "cfunction"]) put(real.FFI, name, stub(`Bun.FFI.${name}`));

  for (const name of ["listen", "serve", "udpSocket", "spawn", "spawnSync", "$", "openInEditor", "Terminal", "FetchSession"]) put(real, name, refuses(`Bun.${name}`));
  put(real, "connect", () => (ends("Bun.connect"), nothing));
  put(real, "write", async () => (ends("Bun.write"), 0));
  for (const name of ["SQL", "sql", "postgres", "RedisClient", "redis", "S3Client", "s3", "cron"]) put(real, name, stub(`Bun.${name}`));
  put(real, "secrets", { get: async () => (ends("Bun.secrets"), null), set: async () => ends("Bun.secrets"), delete: async () => (ends("Bun.secrets"), false) });
  for (const name of QUERIES) put(real.dns, name, refuses(`Bun.dns.${name}`));
  put(real.Archive, "write", async () => ends("Bun.Archive.write"));
  put(real.Archive.prototype, "extract", async () => (ends("Bun.Archive's extract"), 0));
  put(real.Image.prototype, "write", async () => (ends("Bun.Image's write"), 0));
  const { build, mmap, file } = real;
  put(real, "build", (how: Functions) => (how?.outdir || how?.outfile || how?.compile ? refuses("Bun.build")() : build(how)));
  // (a map of a file writes to it, unless it is one's own)
  put(real, "mmap", (path: unknown, how?: object) => mmap(path, { ...how, shared: false }));
  put(real, "file", (path: unknown, how?: object) => (/^s3:/i.test(String(path)) ? stub("Bun.file") : file(path, how)));
  const files = Object.getPrototypeOf(file("."));
  for (const name of ["writer", "write", "delete", "unlink"]) put(files, name, refuses(`Bun.file().${name}`));
  // (Bun does not let these be written: they are taken away from the `Bun` a file writes, and a file that imports them
  // from "bun" has classes that do nothing, and a fetch that comes to nobody)
  for (const name of ["navigate", "evaluate", "cdp"]) put(real.WebView.prototype, name, refuses(`Bun.WebView's ${name}`));
  for (const name of ["import", "run"]) put(real.ModuleGraph.prototype, name, refuses(`Bun.ModuleGraph's ${name}`));
  const mine = Object.create(real);
  for (const [name, value] of [["fetch", fetches], ["WebView", refuses("Bun.WebView")], ["ModuleGraph", refuses("Bun.ModuleGraph")], ["env", kept]] as const) Object.defineProperty(mine, name, { value, enumerable: true });
  Reflect.set(globalThis, NAME.split(".")[1]!, mine);

  for (const name of ["Worker", "WebSocket", "EventSource"]) put(globalThis, name, refuses(name));
  for (const name of ["kill", "_kill", "send", "execve", "_debugProcess"]) put(process, name, refuses(`process.${name}`));
  put(process.report ?? {}, "writeReport", refuses("process.report.writeReport"));

  for (const [module, names, extras] of [["bun:sqlite", ["Database", "default"], []], ["node:sqlite", ["DatabaseSync", "Database"], ["backup"]]] as const) {
    let sqlite: Functions;
    try {
      sqlite = load(module);
    } catch {
      continue;
    }
    const Real = sqlite[names[0]];
    readsOnly(Real.prototype, ends);
    // (one that is not there would be made by opening it)
    const there = (path: unknown, how: any) => typeof path !== "string" || !path || path.startsWith(":") || how?.readonly || how?.readOnly || existsSync(path.replace(/^file:(\/\/)?/, "").replace(/\?.*/, ""));
    const Mine: any = new Proxy(Real, {
      construct: (_, args, target) => {
        const given = there(args[0], args[1]) ? args : (ends("a new database"), [":memory:", ...args.slice(1)]);
        return Reflect.construct(Real, given, target === Mine ? Real : target);
      },
    });
    if (Real.open) put(Real, "open", (...args: unknown[]) => new Mine(...args));
    for (const name of names) if (sqlite[name] === Real) put(sqlite, name, Mine);
    for (const name of extras) put(sqlite, name, refuses(`${module}'s ${name}`));
  }
  (load("node:module") as { syncBuiltinESMExports?: () => void }).syncBuiltinESMExports?.();
  return left;
}

// a database in a file is read as it is, and SQLite itself refuses what would change it
function readsOnly(made: Functions, ends: (what: string) => void): void {
  const exec = made.exec!;
  const only = new WeakSet<object>();
  if (made.open) {
    // (opened again, it is another connection)
    const { open } = made;
    made.open = function (this: object) {
      return only.delete(this), open.call(this);
    };
  }
  for (const one of ["run", "exec", "query", "prepare", "transaction"]) {
    const real = made[one];
    if (!real) continue;
    made[one] = function (this: object, ...args: unknown[]) {
      if (!only.has(this)) {
        only.add(this);
        exec.call(this, "PRAGMA query_only=1");
      }
      const nothing = { changes: 0, lastInsertRowid: 0 };
      // (these two are another file's, and the word that opens it again)
      if (typeof args[0] === "string" && /\bvacuum\b|\bquery_only\b|\battach\b/i.test(args[0])) {
        ends("a write to a database");
        return one === "run" || one === "exec" ? nothing : real.call(this, "select 1 where 0");
      }
      if (one !== "run" && one !== "exec") return real.apply(this, args);
      try {
        return real.apply(this, args);
      } catch (error) {
        if (!/readonly/i.test(String(error))) throw error;
        return ends("a write to a database"), nothing;
      }
    };
  }
}

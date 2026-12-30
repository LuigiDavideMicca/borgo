// What the process of the second drawing (drawing-process.ts) may not do: change anything outside of itself. It loads
// the app as the server does, and draws pages that were drawn already, so whatever it would write, send or start was
// written, sent or started once. Each way out that Bun and Node have is taken away here, before a module of the app's
// is loaded:
//   - while a page is drawn, using one ends the drawing (`ends`);
//   - while the app loads, what a module does at its top - a folder made, a log opened, a pool of connections - is let
//     run into nothing, so that the app loads.
// A program is not a prison: an addon in machine code writes what it likes. What is left open is said in
// docs/intarsio.md.
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { Writable } from "node:stream";

const load = createRequire(import.meta.url);
type Functions = Record<string, (...args: any[]) => any>;

const WRITES = "appendFile chmod chown copyFile cp fchmod fchown ftruncate futimes lchmod lchown link lutimes mkdir mkdtemp rename rm rmdir symlink truncate unlink utimes write writeFile writev".split(" ");

export function seal(ends: (what: string) => void): void {
  const nothing = new Promise<never>(() => {});
  const put = (on: object, name: string, value: unknown) => {
    if (!(name in on)) return;
    try {
      (on as Record<string, unknown>)[name] = value;
    } catch {
      Object.defineProperty(on, name, { value, configurable: true, writable: true });
    }
  };
  const refuses = (name: string) =>
    function (): never {
      ends(name);
      throw new Error(`${name} does nothing in the second drawing of borgo dev`);
    };
  // stands for a client that is made at the top of a module: whatever it is asked for is another of it
  const stub = (name: string): unknown =>
    new Proxy(function () {}, {
      get: (_, key) => (key === "then" ? undefined : key === Symbol.toPrimitive ? () => name : stub(name)),
      apply: () => (ends(name), stub(name)),
      construct: () => stub(name) as object,
    });

  const fs = load("node:fs") as Functions & { promises: Functions };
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
  put(fs, "createWriteStream", () => (ends("fs.createWriteStream"), new Writable({ write: (_part, _encoding, done) => done() })));

  // a connection that is never made: whoever waits for it waits, and goes with the process
  const unmade = (name: string) => () => (ends(name), new Socket());
  put(Socket.prototype, "connect", function (this: unknown) {
    return ends("a connection"), this;
  });
  for (const module of ["net", "tls", "http2"]) for (const name of ["connect", "createConnection"]) put(load(`node:${module}`), name, unmade(`${module}.${name}`));
  put(load("node:net").Server.prototype, "listen", function (this: unknown) {
    return ends("listen"), this;
  });
  for (const [module, names] of [
    ["http", ["request", "get"]],
    ["https", ["request", "get"]],
    ["dgram", ["createSocket"]],
    ["dns", ["lookup", "resolve", "resolve4", "resolve6"]],
    ["child_process", ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]],
    ["worker_threads", ["Worker"]],
  ] as const) for (const name of names) put(load(`node:${module}`), name, refuses(`${module}.${name}`));
  for (const name of ["listen", "serve", "udpSocket", "spawn", "spawnSync", "$", "openInEditor"]) put(Bun, name, refuses(`Bun.${name}`));
  put(Bun, "connect", () => (ends("Bun.connect"), nothing));
  put(Bun, "write", async () => (ends("Bun.write"), 0));
  for (const name of ["SQL", "sql", "postgres", "RedisClient", "redis", "S3Client", "s3"]) put(Bun, name, stub(`Bun.${name}`));
  const file = Object.getPrototypeOf(Bun.file("."));
  for (const name of ["writer", "write", "delete", "unlink"]) put(file, name, refuses(`Bun.file().${name}`));
  for (const name of ["Worker", "WebSocket", "EventSource"]) put(globalThis, name, refuses(name));
  for (const name of ["kill", "send"]) put(process, name, refuses(`process.${name}`));

  // a database in a file is read as it is, and SQLite itself refuses what would change it
  for (const [module, name] of [["bun:sqlite", "Database"], ["node:sqlite", "DatabaseSync"]] as const) {
    let made: Functions;
    try {
      made = load(module)[name].prototype;
    } catch {
      continue;
    }
    const exec = made.exec!;
    const only = new WeakSet<object>();
    for (const one of ["run", "exec", "query", "prepare", "transaction"]) {
      const real = made[one];
      if (!real) continue;
      made[one] = function (this: object, ...args: unknown[]) {
        if (!only.has(this)) {
          only.add(this);
          exec.call(this, "PRAGMA query_only=1");
        }
        if (one !== "run" && one !== "exec") return real.apply(this, args);
        try {
          return real.apply(this, args);
        } catch (error) {
          if (!/readonly/i.test(String(error))) throw error;
          return ends("a write to a database"), { changes: 0, lastInsertRowid: 0 };
        }
      };
    }
  }
  (load("node:module") as { syncBuiltinESMExports?: () => void }).syncBuiltinESMExports?.();
}

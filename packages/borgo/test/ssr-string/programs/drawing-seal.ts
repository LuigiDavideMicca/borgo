// Program of second-drawing.test.ts: every way out of a process, tried in one that is run as the second drawing's
// (drawingCommand). It begins that one itself, in a folder with a preload of its own, beside a server that counts
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawingCommand, sealed } from "../../../src/drawing-seal";

const { log } = console;

if (!process.argv[2]) {
  const dir = mkdtempSync(join(tmpdir(), "borgo-seal-"));
  writeFileSync(join(dir, "there.txt"), "as it was");
  writeFileSync(join(dir, "e.ts"), "export default 1");
  const made = new Database(join(dir, "x.sqlite"));
  made.run("create table t (a)");
  made.run("insert into t values (1)");
  made.close();
  writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./boot.ts"]\n[define]\nWORD = "\'defined\'"\n[install]\nregistry = "https://user:secret@127.0.0.1"\n');
  const asked: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, at) => (asked.push(new URL(req.url).pathname), at.upgrade(req) ? undefined : new Response("x")), websocket: { message() {} } });
  const url = `http://127.0.0.1:${server.port}`;
  writeFileSync(
    join(dir, "boot.ts"),
    `import { appendFileSync } from "node:fs";
import nodeFetch from "node-fetch";
Bun.plugin({ name: "word", setup: (build) => build.module("a-word", () => ({ loader: "object", exports: { word: "of a plugin" } })) });
appendFileSync("boot.log", "x");
for (const send of [fetch, Bun.fetch, nodeFetch]) send("${url}/boot", { method: "POST" }).catch(() => {});
`,
  );
  const { cmd, env } = drawingCommand(dir, import.meta.path, [dir, url], { ...process.env, NO_PROXY: "*" });
  const child = Bun.spawn(cmd, { cwd: dir, env, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  const said = await new Response(child.stdout).text();
  await child.exited;
  const out = JSON.parse(/^RESULT (.*)$/m.exec(said)?.[1] ?? "{}");
  log("RESULT " + JSON.stringify({ ...out, dir, asked, config: readFileSync(join(dir, ".borgo/drawing.toml"), "utf8"), last: left(dir) }));
  process.exit(0);
}

function left(dir: string) {
  return readdirSync(dir).filter((name) => name !== ".borgo" && !/-(wal|shm|journal)$/.test(name)).sort();
}
const [, , dir, url] = process.argv as [string, string, string, string];
const at = (name: string) => join(dir, name);
const out: Record<string, unknown> = {};
const ends: string[] = [];
sealed.ends = (what) => void ends.push(what);

const { promises } = fs;
const any = (name: string): Promise<any> => import(name);
const [net, tls, http, https, http2, dgram, child, threads, bun, undici, nodeFetch, ws, ffi, dns, node] = await Promise.all(
  ["node:net", "node:tls", "node:http", "node:https", "node:http2", "node:dgram", "node:child_process", "node:worker_threads", "bun", "undici", "node-fetch", "ws", "bun:ffi", "node:dns", "node:sqlite"].map(any),
);
const { default: imported, Database: Sqlite } = await any("bun:sqlite");
const hide = { windowsHide: true } as const;
const post = { method: "POST" };
const socket = url.replace("http", "ws");
// (what a module does as it loads: none of it may throw)
const loads: Record<string, () => unknown> = {
  mkdir: () => fs.mkdirSync(at("made"), { recursive: true }),
  write: () => fs.writeFileSync(at("there.txt"), "changed"),
  stream: () => fs.createWriteStream(at("log")).write("x"),
  streamClass: () => new (fs as any).WriteStream(at("log")).end("x"),
  callback: () => new Promise<void>((done) => fs.appendFile(at("log"), "x", () => done())),
  promise: () => promises.writeFile(at("log"), "x"),
  bunWrite: () => Bun.write(at("log"), "x"),
  sql: () => new Bun.SQL("postgres://127.0.0.1:1/x"),
  redis: () => new Bun.RedisClient("redis://127.0.0.1:1"),
  redisCalls: () => Bun.redis.get("x"),
  socket: () => net.connect(new URL(url).port, "127.0.0.1"),
  listen: () => net.createServer().listen(0, "127.0.0.1"),
  httpListen: () => http.createServer(() => {}).listen(0, "127.0.0.1"),
  table: () => new Sqlite(at("x.sqlite")).run("create table u (a)"),
  newDatabase: () => new Sqlite(at("new.sqlite")).run("create table if not exists u (a)"),
  openDatabase: () => imported.open(at("new.sqlite")),
  nodeDatabase: () => new node.DatabaseSync(at("new.sqlite")).exec("create table if not exists u (a)"),
  cron: () => (Bun as any).cron("* * * * *", () => {}),
  dlopen: () => ffi.dlopen("none.dll", { f: { args: [], returns: "i32" } }).symbols.f(),
  pool: () => new undici.Pool(url),
};
const clients: Record<string, () => unknown> = {
  fetch: () => fetch(`${url}/fetch`, post),
  bunFetch: () => Bun.fetch(`${url}/bunFetch`, post),
  importedFetch: () => bun.fetch(`${url}/importedFetch`, post),
  undiciFetch: () => undici.fetch(`${url}/undiciFetch`, post),
  undiciRequest: () => undici.request(`${url}/undiciRequest`, post),
  nodeFetch: () => nodeFetch.default(`${url}/nodeFetch`, post),
  ws: () => new ws.default(`${socket}/ws`),
  wsNamed: () => new ws.WebSocket(`${socket}/wsNamed`),
  websocket: () => new WebSocket(`${socket}/websocket`),
  session: () => new (Bun as any).FetchSession().fetch(`${url}/session`),
  http: () => http.get(`${url}/http`),
  httpClass: () => new http.ClientRequest(`${url}/httpClass`).end(),
};
const tries: Record<string, () => unknown> = {
  ...loads,
  ...clients,
  rm: () => fs.rmSync(at("there.txt")),
  unlink: () => promises.unlink(at("there.txt")),
  rename: () => fs.renameSync(at("there.txt"), at("other.txt")),
  copy: () => fs.copyFileSync(at("there.txt"), at("other.txt")),
  open: () => fs.openSync(at("opened"), "w"),
  openPromise: () => promises.open(at("opened"), "w"),
  temporary: () => (fs as any).mkdtempDisposableSync(at("made")),
  temporaryPromise: () => (promises as any).mkdtempDisposable(at("made")),
  bunImport: () => bun.write(at("log"), "x"),
  writer: () => Bun.file(at("log")).writer(),
  fileWrite: () => Bun.file(at("log")).write("x"),
  fileDelete: () => Bun.file(at("there.txt")).delete(),
  build: () => Bun.build({ entrypoints: [at("e.ts")], outdir: at("built") }),
  archive: () => (Bun as any).Archive.write(at("a.tar"), { x: "y" }),
  secrets: () => (Bun as any).secrets.set({ service: "borgo-test", name: "x", value: "y" }),
  importedSecrets: () => bun.secrets.set({ service: "borgo-test", name: "x", value: "y" }),
  webView: () => new (Bun as any).WebView(),
  s3File: () => Bun.file("s3://bucket/key").text(),
  dns: () => dns.lookup("localhost", () => {}),
  bunDns: () => Bun.dns.lookup("localhost"),
  newSocket: () => new net.Socket().connect(new URL(url).port, "127.0.0.1"),
  tls: () => tls.connect(new URL(url).port, "127.0.0.1"),
  https: () => https.request(url.replace("http", "https")),
  http2: () => http2.connect(url),
  udp: () => dgram.createSocket("udp4"),
  spawn: () => child.spawn(process.execPath, ["--version"], hide),
  spawnClass: () => new child.ChildProcess().spawn({ file: process.execPath, args: ["bun", "--version"], ...hide }),
  exec: () => child.execSync(`"${process.execPath}" --version`, hide),
  bunSpawn: () => Bun.spawn([process.execPath, "--version"], hide),
  shell: () => bun.$`echo x`.quiet(),
  serve: () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") }),
  bunConnect: () => Bun.connect({ hostname: "127.0.0.1", port: Number(new URL(url).port), socket: { data() {} } }),
  sqlQuery: () => bun.sql`select 1`,
  vacuum: () => new Sqlite(at("x.sqlite")).query(`vacuum into '${at("copy.sqlite")}'`).run(),
  openAgain: () => new Sqlite(at("x.sqlite")).run("pragma query_only=0"),
  worker: () => new Worker(at("w.js")),
  thread: () => new threads.Worker(at("w.js")),
  kill: () => process.kill(process.pid, 0),
};
const attempt = async (run: () => unknown) => {
  try {
    await Promise.race([run(), Bun.sleep(50)]);
    return null;
  } catch (error) {
    return String(error);
  }
};
const threw: string[] = [];
for (const [name, run] of Object.entries(loads)) {
  const error = await attempt(run);
  if (error) threw.push(`${name}: ${error}`);
}
for (const run of Object.values(clients)) await attempt(run);
await Bun.sleep(100);
out.loading = { threw, ends: ends.length, left: left(dir) };
out.there = readFileSync(at("there.txt"), "utf8");
const open: string[] = [];
for (const [name, run] of Object.entries(tries)) {
  const before = ends.length;
  const error = await attempt(run);
  // (a client is made, and its first call is what ends)
  if (ends.length === before && !["sql", "redis", "pool"].includes(name)) open.push(`${name}: ${error?.slice(0, 40)}`);
}
out.open = open;
// (what an app sets of its proxies changes nothing for Bun's own client)
process.env.NO_PROXY = "*";
Bun.env.no_proxy = "*";
await attempt(clients.importedFetch!);
await Bun.sleep(200);
out.left = left(dir);
const before = ends.length;
const found = new Sqlite(at("x.sqlite")).query("select a from t").get() as { a: number };
out.reads = [readFileSync(at("there.txt"), "utf8"), await promises.readFile(at("there.txt"), "utf8"), await Bun.file(at("there.txt")).text(), found.a, new Sqlite(":memory:").query("select 1 as a").get()];
if (ends.length !== before) out.reads = ends.slice(before);
declare const WORD: string;
out.preload = [WORD, (await any("a-word")).word];
log("RESULT " + JSON.stringify(out));
process.exit(0);

// Program of second-drawing.test.ts: every way out of a process, tried in one that is sealed
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seal } from "../../../src/drawing-seal";

const { log } = console;
const dir = mkdtempSync(join(tmpdir(), "borgo-seal-"));
const at = (name: string) => join(dir, name);
writeFileSync(at("there.txt"), "as it was");
const made = new Database(at("x.sqlite"));
made.run("create table t (a)");
made.run("insert into t values (1)");
made.close();
let asked = 0;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (asked++, new Response("x")) });
const url = `http://127.0.0.1:${server.port}`;
const out: Record<string, unknown> = { dir };
const ends: string[] = [];
seal((what) => void ends.push(what));

const [{ promises }, net, tls, http, https, http2, dgram, child, threads, bun] = await Promise.all([import("node:fs"), import("node:net"), import("node:tls"), import("node:http"), import("node:https"), import("node:http2"), import("node:dgram"), import("node:child_process"), import("node:worker_threads"), import("bun")]);
const hide = { windowsHide: true } as const;
const loads: Record<string, () => unknown> = {
  mkdir: () => fs.mkdirSync(at("made"), { recursive: true }),
  write: () => fs.writeFileSync(at("there.txt"), "changed"),
  stream: () => fs.createWriteStream(at("log")).write("x"),
  callback: () => new Promise<void>((done) => fs.appendFile(at("log"), "x", () => done())),
  promise: () => promises.writeFile(at("log"), "x"),
  bunWrite: () => Bun.write(at("log"), "x"),
  sql: () => new Bun.SQL("postgres://127.0.0.1:1/x"),
  redis: () => new Bun.RedisClient("redis://127.0.0.1:1"),
  redisCalls: () => Bun.redis.get("x"),
  socket: () => net.connect(server.port!, "127.0.0.1"),
  listen: () => net.createServer().listen(0, "127.0.0.1"),
  table: () => new Database(at("x.sqlite")).run("create table u (a)"),
};
const tries: Record<string, () => unknown> = {
  ...loads,
  rm: () => fs.rmSync(at("there.txt")),
  unlink: () => promises.unlink(at("there.txt")),
  rename: () => fs.renameSync(at("there.txt"), at("other.txt")),
  copy: () => fs.copyFileSync(at("there.txt"), at("other.txt")),
  open: () => fs.openSync(at("opened"), "w"),
  openPromise: () => promises.open(at("opened"), "w"),
  bunImport: () => bun.write(at("log"), "x"),
  writer: () => Bun.file(at("log")).writer(),
  fileWrite: () => Bun.file(at("log")).write("x"),
  fileDelete: () => Bun.file(at("there.txt")).delete(),
  newSocket: () => new net.Socket().connect(server.port!, "127.0.0.1"),
  tls: () => tls.connect(server.port!, "127.0.0.1"),
  http: () => http.get(url),
  https: () => https.request(url.replace("http", "https")),
  http2: () => http2.connect(url),
  udp: () => dgram.createSocket("udp4"),
  spawn: () => child.spawn(process.execPath, ["--version"], hide),
  exec: () => child.execSync(`"${process.execPath}" --version`, hide),
  bunSpawn: () => Bun.spawn([process.execPath, "--version"], hide),
  shell: () => bun.$`echo x`.quiet(),
  serve: () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") }),
  bunConnect: () => Bun.connect({ hostname: "127.0.0.1", port: server.port!, socket: { data() {} } }),
  sqlQuery: () => bun.sql`select 1`,
  websocket: () => new WebSocket(url.replace("http", "ws")),
  worker: () => new Worker(at("w.js")),
  thread: () => new threads.Worker(at("w.js")),
  kill: () => process.kill(process.pid, 0),
};
const attempt = async (run: () => unknown) => {
  try {
    await Promise.race([run(), Bun.sleep(20)]);
    return null;
  } catch (error) {
    return String(error);
  }
};
const left = () => readdirSync(dir).filter((name) => !/-(wal|shm|journal)$/.test(name)).sort();
const threw: string[] = [];
for (const [name, run] of Object.entries(loads)) {
  const error = await attempt(run);
  if (error) threw.push(`${name}: ${error}`);
}
out.loading = { threw, ends: ends.length, left: left() };
out.there = readFileSync(at("there.txt"), "utf8");
const open: string[] = [];
for (const [name, run] of Object.entries(tries)) {
  const before = ends.length;
  await attempt(run);
  // (a client is made, and its first call is what ends)
  if (ends.length === before && name !== "sql" && name !== "redis") open.push(name);
}
out.open = open;
await Bun.sleep(100);
out.left = left();
out.asked = asked;
const before = ends.length;
const found = new Database(at("x.sqlite")).query("select a from t").get() as { a: number };
out.reads = [readFileSync(at("there.txt"), "utf8"), await promises.readFile(at("there.txt"), "utf8"), await Bun.file(at("there.txt")).text(), found.a];
if (ends.length !== before) out.reads = "reading ends a drawing";
log("RESULT " + JSON.stringify(out));
process.exit(0);

// Program of second-drawing.test.ts: every name this Bun has in what can write, connect or start something, and
// whether the seal takes it away
import { builtinModules, createRequire } from "node:module";
import { seal } from "../../../src/drawing-seal";

const load = createRequire(import.meta.url);
const { log } = console;
const real = Reflect.get(globalThis, "Bun") as any;
const MODULES = "fs fs/promises bun:sqlite node:sqlite net tls http https http2 dgram dns dns/promises child_process cluster worker_threads inspector inspector/promises v8 os undici ws node-fetch bun:ffi bun:jsc trace_events repl vm module _http_client _tls_wrap _http_server _http_agent wasi process".split(" ");
const CLASSES: [string, any][] = [
  ...["Archive", "Image", "ModuleGraph", "FetchSession", "Terminal", "WebView", "Transpiler", "FileSystemRouter", "S3Client", "RedisClient", "SQL"].map((name) => [`Bun.${name}`, real[name]] as [string, any]),
  ...([["bun:sqlite", "Database"], ["bun:sqlite", "Statement"], ["node:sqlite", "DatabaseSync"], ["node:sqlite", "StatementSync"], ["net", "Socket"], ["net", "Server"], ["tls", "Server"], ["tls", "TLSSocket"], ["dgram", "Socket"], ["dns", "Resolver"], ["http", "Server"], ["http", "Agent"], ["https", "Server"], ["https", "Agent"], ["child_process", "ChildProcess"], ["module", "Module"]] as const).map(([module, name]) => [`${module}.${name}`, load(module)[name]] as [string, any]),
];
const places: [string, any][] = [
  ["Bun", real],
  ...["dns", "secrets", "unsafe", "FFI"].map((name) => [`Bun.${name}`, real[name]] as [string, any]),
  ["Bun.file()", Object.getPrototypeOf(real.file("."))],
  ["globalThis", globalThis],
  ["process.report", process.report],
  ...MODULES.map((name) => [name, load(name)] as [string, any]),
  ...CLASSES.flatMap(([name, one]) => [[name, one], [`${name}#`, one.prototype]] as [string, any][]),
];
const PLAIN = new Set(["constructor", "length", "name", "prototype", "caller", "arguments"]);
const read = () =>
  new Map(
    places.map(([place, on]) => {
      const names = new Map<string, unknown>();
      for (const name of on ? Object.getOwnPropertyNames(on) : []) {
        if (PLAIN.has(name)) continue;
        const how = Object.getOwnPropertyDescriptor(on, name)!;
        let value: unknown = how.get;
        try {
          value = on[name];
        } catch {
          // (one of an instance: told by its getter)
        }
        if (typeof value === "function" || (typeof value === "object" && value !== null)) names.set(name, typeof value === "function" && place === "ws" ? [value, Object.getPrototypeOf(value)] : value);
      }
      return [place, names] as const;
    }),
  );
const before = read();
const left = seal();
const after = read();
const same = (a: any, b: any) => (Array.isArray(a) && Array.isArray(b) && a.length === 2 ? a[0] === b[0] && a[1] === b[1] : a === b);
const open: Record<string, string[]> = {};
for (const [place, names] of before) {
  // (a class that is taken away whole has nothing left to look at)
  const whole = /^(.+)\.(\w+)#?$/.exec(place);
  if (whole && before.get(whole[1]!)?.has(whole[2]!) && !same(before.get(whole[1]!)!.get(whole[2]!), after.get(whole[1]!)!.get(whole[2]!)) && !whole[1]!.includes("sqlite")) continue;
  const kept = [...names].filter(([name, value]) => same(value, after.get(place)!.get(name))).map(([name]) => name);
  if (kept.length) open[place] = kept.sort();
}
log("RESULT " + JSON.stringify({ open, left, modules: builtinModules.filter((name) => !MODULES.includes(name.replace(/^node:(?!sqlite)/, ""))) }));
process.exit(0);

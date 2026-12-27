// Builds this app once and asks its render service for each page, once: what the document weighs, which scripts
// it names and what they weigh, and whether a text only server components reach is in any file a browser is sent.
// Not a test and not run by one: `NODE_ENV=production bun measure.ts` here, with BORGO_ENGINE=2 or without, on
// a quiet machine (--html prints the documents too; BOUNDARIES_KEEP=<folder> leaves a copy of public/assets there). It needs react beside it, found from packages/borgo; while
// it runs there is a node_modules/ here with borgo-framework linked into it, and nothing of it is left after.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dir;
process.chdir(here);
// --dev: the build and the render service of `borgo dev` (NODE_ENV=development bun measure.ts --dev), without its
// go front and its watcher: what a page with boundaries is under react-dom/server and the development bundles
const dev = process.argv.includes("--dev");
if (process.env.NODE_ENV !== (dev ? "development" : "production")) throw new Error(`run it as NODE_ENV=${dev ? "development" : "production"} bun measure.ts${dev ? " --dev" : ""}: bun chooses the JSX runtime as it starts`);
if (!process.env.BOUNDARIES_MEASURE) {
  // the app is laid out here and built in a process started after: one that never looked for the link before it was there
  const link = resolve("node_modules/borgo-framework");
  const clean = () => {
    // the link and never what it points at: rmdir takes a junction away and cannot empty a directory
    try {
      rmdirSync(link);
    } catch {}
    for (const made of ["node_modules/ui-kit", ".borgo", "public"]) rmSync(made, { recursive: true, force: true });
    try {
      rmdirSync("node_modules");
    } catch {}
  };
  clean();
  mkdirSync("node_modules", { recursive: true });
  symlinkSync(resolve(here, "../../.."), link, "junction");
  cpSync("packages/ui-kit", "node_modules/ui-kit", { recursive: true });
  let code = 1;
  try {
    code = Bun.spawnSync([process.execPath, import.meta.path, ...process.argv.slice(2)], { cwd: here, env: { ...process.env, BOUNDARIES_MEASURE: "1" }, stdio: ["ignore", "inherit", "inherit"] }).exitCode;
  } finally {
    clean();
  }
  process.exit(code);
}

const src = resolve(here, "../../../src");
const { freePorts, frontTopology, renderEnv } = await import(join(src, "util.ts"));
const { buildAssets } = await import(join(src, "build.ts"));
await buildAssets(dev);

const [apiPort, frontPort, renderPort] = await freePorts(3);
Object.assign(process.env, { API_PORT: String(apiPort), PORT: String(frontPort), BORGO_RENDER_PORT: String(renderPort), BORGO_HOST: "127.0.0.1", BORGO_RELOAD: "1", ...(dev ? { BORGO_DEV: "1", BORGO_DEV_SECRET: "measure" } : {}) });
delete process.env.API_URL;
const topology = frontTopology(process.env);
Object.assign(process.env, renderEnv(topology));
const { serve } = await import(join(src, "server.ts"));
await serve({ dev, quiet: true });

const gz = (bytes: Uint8Array | string) => Bun.gzipSync(typeof bytes === "string" ? Buffer.from(bytes) : bytes).length;
const assets = Object.fromEntries(readdirSync("public/assets").map((name) => [name, readFileSync(join("public/assets", name))]));
const pages: Record<string, unknown> = {};
for (const path of ["/", "/flat", "/provider", "/both", "/plain", "/island", "/hydrated"]) {
  const res = await fetch(`http://127.0.0.1:${topology.renderPort}${path}`, { headers: { "X-Borgo-Internal": topology.key }, signal: AbortSignal.timeout(20_000) });
  const html = await res.text();
  // what the document makes a browser fetch before anything runs: its scripts, and the chunks it preloads
  const named = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]!);
  // ...and what those import statically, which the browser fetches next
  const all = new Set<string>();
  const reach = (name: string) => {
    if (all.has(name) || !assets[name]) return;
    all.add(name);
    for (const m of assets[name]!.toString("utf8").matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) reach(m[1]!);
  };
  named.forEach(reach);
  pages[path] = {
    status: res.status,
    documentBytes: html.length,
    documentGzip: gz(html),
    // how the boundaries were written: b by borgo's renderer (hydrated), c by react-dom/server (rendered anew)
    boundaries: [...html.matchAll(/<!--~([bc])\d+\.[0-9a-z]{8}-->/g)].map((m) => m[1]).join(""),
    records: /self\.__b=/.test(html),
    sentHidden: html.includes("SENT-HIDDEN-MARKER-2b7e"),
    guardedSent: html.includes("NOT-SENT-MARKER-c41d"),
    scripts: [...all].map((name) => `${name} ${assets[name]!.length}/${gz(assets[name]!)}`),
    jsGzip: [...all].reduce((sum, name) => sum + gz(assets[name]!), 0),
    // the same bytes as one file: what the count above owes to being several files
    jsGzipAsOne: gz(Buffer.concat([...all].map((name) => assets[name]!))),
    requests: 1 + all.size,
    ...(process.argv.includes("--html") ? { html } : {}),
  };
}
if (process.env.BOUNDARIES_KEEP) cpSync("public/assets", process.env.BOUNDARIES_KEEP, { recursive: true });
const holds = (text: string) => Object.keys(assets).filter((name) => assets[name]!.includes(text));
console.log(
  "MEASURED " +
    JSON.stringify(
      {
        engine: process.env.BORGO_ENGINE ?? null,
        ssr: process.env.BORGO_SSR ?? null,
        pages,
        assets: Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [name, `${bytes.length}/${gz(bytes)} ${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 12)}`])),
        serverOnlyTextIn: holds("SERVER-ONLY-MARKER-7f3a"),
        unusedClientTextIn: holds("UNUSED-CLIENT-MARKER-91c2"),
        unusedKitTextIn: holds("KIT-UNUSED-MARKER-55d0"),
      },
      null,
      1,
    ),
);
process.exit(0);

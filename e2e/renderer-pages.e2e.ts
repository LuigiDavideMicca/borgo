import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The example app served once per renderer - react-dom/server, borgo's own
// (packages/borgo/src/ssr-string), and borgo's own with the static-segment
// transform - from the same build. Every document must
// be the same bytes whichever rendered it, once what a request randomises is
// taken out (nonce, csrf token, clocks); and borgo's renderer must have handed
// no page of this app back to react-dom/server.
const appDir = join(process.cwd(), "examples", "tasks");
const cli = join(process.cwd(), "packages", "borgo", "src", "cli.ts");

const PATHS =
  "/ /about /account /attach /booking /contact /fragile /framed /gallery /hydration /islands /live /login /media /news /notes /refresh /register /slow /steps /tasks/1 /tasks/999999 /walk /where-cached /where /en /en/about /en/blog /it /it/about /it/blog /en/guide/a/b /en/nope/x /does-not-exist /_404 /_500 /en/blog/hello /en/blog/first-post".split(
    " ",
  );

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

type App = { child: ChildProcess; base: string; dir: string; log: () => string };
const apps: App[] = [];

// unset: names taken out of what the child inherits, for the server that is started with nothing said
async function start(env: Record<string, string>, unset: string[] = []): Promise<App> {
  const dir = mkdtempSync(join(tmpdir(), "borgo-renderer-"));
  const port = await freePort();
  const child = spawn("bun", [cli, "start"], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !unset.includes(name))),
      // both names set, or start runs itself again and this pid is not the supervisor's
      NODE_ENV: "production",
      BUN_CONFIG_MAX_HTTP_REQUESTS: "16384",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      // server pages change a document on purpose (e2e/server-pages.e2e.ts): never here, whatever this suite runs under
      BORGO_ENGINE: "",
      API_PORT: String(await freePort()),
      DB_PATH: join(dir, "app.db"),
      BORGO_CACHE_DIR: join(dir, "html"),
      // what the e2e build froze into the bundle
      BORGO_PUBLIC_APP_NAME: "tasks-e2e",
      BORGO_SSR_STATS: join(dir, "renderer"),
      ...env,
    },
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  const app = { child, base: `http://127.0.0.1:${port}`, dir, log: () => out };
  apps.push(app);
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(`${app.base}/readyz`, { signal: AbortSignal.timeout(1_000) })).ok) break;
    } catch {}
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`the app never became ready:\n${out.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return app;
}

// what a request randomises, and what a loader of the example writes that is not the renderer's
const norm = (html: string) =>
  html
    .replace(/nonce="[^"]*"/g, 'nonce="N"')
    .replace(/name="_csrf" value="[^"]*"/g, 'name="_csrf" value="T"')
    .replace(/("csrf(?:Token)?":")[^"]*"/g, '$1T"')
    .replace(/value="[A-Za-z0-9_-]{32,}"/g, 'value="T"')
    .replace(/[a-f0-9]{32}/g, "H")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
    .replace(/(data-testid="runs">)\d+/g, "$1N")
    .replace(/("runs":)\d+/g, "$1N")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z?/g, "TIME")
    .replace(/\b1[78]\d{11}\b/g, "MS")
    .replace(/\b\d{1,2}:\d\d:\d\d\b/g, "CLOCK");

const get = async (base: string, path: string) => {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(20_000), redirect: "manual", headers: { "accept-encoding": "identity" } });
  return { status: r.status, body: norm(await r.text()), location: r.headers.get("location") };
};

type Stats = { off: string | null; denied: Record<string, string>; segments: { files: number; changed: number; cached: number; failed: number } | null; routes: Record<string, { string: number; react: number }> };
const stats = (app: App): Stats[] =>
  readdirSync(app.dir)
    .filter((f) => /^renderer\.\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(app.dir, f), "utf8")) as Stats);

let react: App;
// no BORGO_SSR at all: what an app that never heard of the renderer is started with
let unset: App;
const others: Record<string, App> = {};
const MODES: Record<string, Record<string, string>> = {
  // each switch said, never left to the environment this suite was started in
  borgo: { BORGO_SSR: "borgo", BORGO_SSR_STATIC: "0" },
  // the same, with the app's modules loaded through the static-segment transform
  static: { BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" },
};

test.describe.configure({ mode: "serial" });

// each server here says its own switches, over a build that was made with none: what the default run is. A build
// made with one refuses a server that says another (BORGO_E2006), and there would be nothing new to compare
test.skip(["BORGO_SSR", "BORGO_SSR_STATIC", "BORGO_ENGINE"].some((name) => process.env[name]), "the default run compares the renderers");

test.beforeAll(async () => {
  test.setTimeout(240_000);
  react = await start({ BORGO_SSR: "react", BORGO_SSR_STATIC: "0" });
  unset = await start({}, ["BORGO_SSR", "BORGO_SSR_STATIC"]);
  // what a `borgo build` with BORGO_SSR_STATIC=1 leaves beside its output: the transform of every file, so that
  // the boot below loads them from there. (Without it a boot loads the files as written, and transforms them
  // afterwards for the next one: packages/borgo/test/ssr-string/boot.test.ts.)
  const warmed = spawnSync(
    "bun",
    ["-e", `const { createRequire } = require("node:module"); const m = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "packages/borgo/src/ssr-string/index.ts")).href)}); const r = await m.prewarmStaticSegments(createRequire(process.cwd() + "/package.json")); if (!r || r.files < 20) throw new Error("not warmed: " + JSON.stringify(r));`],
    { cwd: appDir, encoding: "utf8", env: { ...process.env, BORGO_SSR: "borgo", BORGO_SSR_STATIC: "1" } },
  );
  if (warmed.status !== 0) throw new Error(`the transform's cache was not filled:\n${warmed.stdout}\n${warmed.stderr}`);
  for (const [name, env] of Object.entries(MODES)) others[name] = await start(env);
  // /slow suspends once per process, on a promise of the module (1.5 s): settled everywhere before anything is compared
  await Promise.all([react, unset, ...Object.values(others)].map((app) => get(app.base, "/slow")));
  await new Promise((r) => setTimeout(r, 1_700));
});

test.afterAll(async () => {
  for (const app of apps) app.child.kill("SIGKILL");
  // the front notices its supervisor is gone within two seconds, and holds the database until then
  for (const app of apps) {
    await expect
      .poll(
        () => {
          try {
            rmSync(app.dir, { recursive: true, force: true });
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 15_000 },
      )
      .toBe(true);
  }
});

for (const mode of Object.keys(MODES)) {
  test(`${mode}: every document of the example is react-dom/server's`, async () => {
    test.setTimeout(180_000);
    const different: string[] = [];
    for (const path of PATHS) {
      const a = await get(react.base, path);
      const b = await get(others[mode]!.base, path);
      if (a.status === b.status && a.location === b.location && a.body === b.body) continue;
      let i = 0;
      while (i < a.body.length && a.body[i] === b.body[i]) i++;
      different.push(`${path}: status ${a.status}/${b.status} at ${i}: react-dom[${JSON.stringify(a.body.slice(Math.max(0, i - 60), i + 100))}] ${mode}[${JSON.stringify(b.body.slice(Math.max(0, i - 60), i + 100))}]`);
    }
    expect(different).toEqual([]);
    expect(PATHS.length).toBe(38);
  });

  test(`${mode}: the renderer was on, rendered the pages, and handed none back`, async () => {
    const files = stats(others[mode]!);
    expect(files.length).toBeGreaterThan(0);
    let rendered = 0;
    for (const s of files) {
      expect(s.off).toBeNull();
      expect(s.denied).toEqual({});
      for (const r of Object.values(s.routes)) {
        rendered += r.string;
        expect(r.react).toBe(0);
      }
    }
    // not one per path: some paths redirect, some share a route, and the file is written on a route's
    // first render and at powers of two after it
    expect(rendered).toBeGreaterThanOrEqual(25);
    expect(new Set(files.flatMap((s) => Object.keys(s.routes))).size).toBeGreaterThanOrEqual(20);
    expect(others[mode]!.log()).not.toContain("renderer is off");
  });
}

test("static: the transform rewrote the app's modules, and gave up on none", async () => {
  const files = stats(others.static!);
  expect(files.length).toBeGreaterThan(0);
  for (const s of files) {
    expect(s.segments).not.toBeNull();
    expect(s.segments!.files).toBeGreaterThan(20);
    expect(s.segments!.changed).toBeGreaterThan(20);
    expect(s.segments!.failed).toBe(0);
    // from the cache, every one: this boot parsed nothing
    expect(s.segments!.cached).toBe(s.segments!.files);
  }
  expect(others.static!.log()).not.toContain("transform is off");
  // without the switch no module is touched
  for (const s of stats(others.borgo!)) expect(s.segments).toBeNull();
});

test("react: with BORGO_SSR=react no page goes through borgo's renderer", async () => {
  // the stats file is the renderer's: react-dom/server alone writes none
  expect(stats(react)).toEqual([]);
});

test("nothing set: the renderer is opt-in, and every page is react-dom/server's", async () => {
  test.setTimeout(120_000);
  // the same documents as with BORGO_SSR=react said aloud...
  const different: string[] = [];
  for (const path of PATHS) {
    const a = await get(react.base, path);
    const b = await get(unset.base, path);
    if (a.status !== b.status || a.location !== b.location || a.body !== b.body) different.push(path);
  }
  expect(different).toEqual([]);
  // ...and no route drawn by borgo's renderer: it was never made, so it wrote no stats file and said nothing
  expect(stats(unset)).toEqual([]);
  expect(unset.log()).not.toMatch(/BORGO_E42\d\d/);
  // while the server that asked for it has its routes in the file, drawn by borgo's renderer
  const asked = stats(others.borgo!);
  expect(asked.flatMap((s) => Object.values(s.routes)).reduce((n, r) => n + r.string, 0)).toBeGreaterThanOrEqual(25);
});

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:http2";
import { join, resolve } from "node:path";
import { freePorts, goBinName } from "../src/util";

// What becomes of a route of api/*.ts outside of `borgo start` on one port and
// one process: a promise nobody waits for, more render processes, the two
// halves started apart with TLS and HTTP/2 in front, one of them killed in the
// middle of a call, and an export.
const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
const KEY = "the-key-of-this-boot-0123456789abcdef";
setDefaultTimeout(60_000);

const page = (loader: string) => `export const hydrate = false;\n${loader}\nexport default ({ told }: { told: unknown }) => <main>{JSON.stringify(told)}</main>;\n`;
const APP: Record<string, string> = {
  "package.json": `{"name":"ts-routes-live","private":true,"type":"module"}`,
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "tsrouteslive/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api\n\nimport (\n\t"net/http"\n\n\t"github.com/LuigiDavideMicca/borgo/v2"\n)\n\n//borgo:route GET /api/go/{word}\nfunc word(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, "go says "+r.PathValue("word")) }\n`,
  "api/live.ts": `import { route } from "borgo-framework/server";
export const word = route("GET /api/ts/{word}", { handler: ({ params }) => "ts says " + params.word });
export const pid = route("GET /api/pid", { handler: async () => (await Bun.sleep(60), process.pid) });
export const slow = route("GET /api/slow", { handler: async () => (await Bun.sleep(3_000), process.pid) });
export const stray = route("GET /api/stray", { handler: () => (void Promise.reject(new Error("mail of a route")), 1) });
export const boom = route("GET /api/boom", { handler: (): number => { throw new Error("a plain 500"); } });
export const thrown = route("GET /api/thrown", { handler: () => (setTimeout(() => { throw new Error("nobody catches this"); }, 1), 1) });
`,
  "lib/told.ts": `import { onServerError } from "borgo-framework";\nconst fails = () => fetch("http://127.0.0.1:1/errors");
const reporters: Record<string, () => unknown> = {
  "is async and rejects": async () => { await fails(); },
  "throws": () => { throw new Error("no way out"); },
  "returns what throws when waited for": () => ({ then() { throw new Error("no way out"); } }),
  "starts work of its own that rejects": () => { void fails(); },
  "starts two of them": () => { void fails(); void fails(); },
};
onServerError((error) => {
  console.error("TOLD", (error as Error).message);
  return reporters[process.env.REPORTER ?? ""]?.() as void;
});
if (process.env.NO_DATABASE) void Promise.reject(new Error("no database"));\n`,
  "pages/index.tsx": page(`export const prerender = !!process.env.EXPORTING;\nexport const loader = async ({ api }: import("borgo-framework").LoaderContext) => ({ told: [await api("GET /api/go/{word}", { params: { word: "hello" } }), await api("GET /api/ts/{word}", { params: { word: "hello" } })] });`),
  "pages/stray.tsx": `import "../lib/told";\n` + page(`export const prerender = false;\nexport const loader = async () => (void Promise.reject(new Error("mail of a loader")), { told: "loaded" });\nexport const action = async () => (void Promise.reject(new Error("mail of an action")), { ok: true });`),
};

describe.skipIf(!able)("TypeScript routes, served and exported", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_INTERNAL_KEY: KEY, SESSION_SECRET: "ts-routes-secret-0123456789abcdef", NO_COLOR: "1" };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER_PROCESSES", "BORGO_RENDER", "BORGO_ENGINE"]) delete all[name];
    return { ...all, ...more };
  };
  const run = (args: string[], more = {}) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env(more), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    return done.stdout.toString().trim();
  };
  const start = (args: string[], more: Record<string, string>) => {
    const child = Bun.spawn(args, { cwd: dir, env: env(more), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    running.push(child);
    const one = { child, said: "" };
    for (const stream of [child.stdout, child.stderr]) void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) one.said += decoder.decode(chunk, { stream: true });
    })();
    return one;
  };
  const get = async (url: string, init: RequestInit = {}) => {
    const res = await fetch(url, { ...init, tls: { rejectUnauthorized: false }, signal: AbortSignal.timeout(20_000) } as RequestInit);
    return { status: res.status, text: await res.text() };
  };
  const until = async (what: string, ok: () => Promise<boolean> | boolean, said = () => "") => {
    for (const deadline = Date.now() + 40_000; ; await Bun.sleep(150)) {
      if (await Promise.resolve(ok()).catch(() => false)) return;
      if (Date.now() > deadline) throw new Error(`never: ${what}\n${said()}`);
    }
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-ts-live-"));
    const fixture = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "tsrouteslive");
    for (const [path, body] of Object.entries({ ...APP, "go.mod": fixture, "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }) })) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    run(["go", "mod", "tidy"]);
    run([process.execPath, CLI, "build"]);
  }, 300_000);

  afterAll(async () => {
    for (const child of running) await stop(child);
    for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await Bun.sleep(250);
      }
    }
  }, 60_000);

  for (const processes of ["1", "2"]) {
    test(`a promise rejected with nobody waiting is told, and the site goes on: ${processes} render process(es)`, async () => {
      const [port, apiPort] = await freePorts(2);
      const base = `http://127.0.0.1:${port}`;
      const app = start([process.execPath, CLI, "start"], { PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PROCESSES: processes });
      await until("ready", async () => (await get(base + "/readyz")).status === 200, () => app.said);
      // each process loads the page, and with it what onServerError was given
      const pids = new Set<string>();
      await until("an answer of each process", async () => {
        for (const one of await Promise.all(Array.from({ length: 4 }, () => get(base + "/api/pid")))) pids.add(one.text);
        return pids.size === Number(processes);
      });
      const before = app.said.length;
      expect(await get(base + "/api/stray")).toEqual({ status: 200, text: "1" });
      expect((await get(base + "/stray")).text).toContain("loaded");
      expect((await get(base + "/stray", { method: "POST", headers: { Origin: base, "Content-Type": "application/x-www-form-urlencoded" }, body: "a=1" })).status).toBeLessThan(500);
      await until("what is told of each", () => ["a route", "an action", "a loader"].every((what) => app.said.slice(before).includes(`TOLD mail of ${what}`)), () => app.said);
      // (and for no more than that)
      await Bun.sleep(500);
      const said = app.said.slice(before);
      for (const what of ["route", "action"]) expect([what, said.split(`TOLD mail of ${/^[aeiou]/.test(what) ? "an" : "a"} ${what}`).length - 1]).toEqual([what, 1]);
      expect(said).toContain("TOLD mail of a loader");
      expect(said.split("a promise was rejected with nobody waiting for it: ").length - 1).toBe(said.split("TOLD ").length - 1);
      expect(app.child.exitCode).toBeNull();
      const after = new Set<string>();
      for (const one of await Promise.all(Array.from({ length: 8 }, () => get(base + "/api/pid")))) after.add(one.text);
      expect(after).toEqual(pids);
      // an uncaught exception ends it, as it did
      await get(base + "/api/thrown").catch(() => null);
      expect(await Promise.race([app.child.exited, Bun.sleep(15_000).then(() => "still there")])).not.toBe("still there");
      expect(app.child.exitCode).not.toBe(0);
      expect(app.said).toContain("nobody catches this");
    }, 120_000);
  }

  for (const reporter of ["is async and rejects", "throws", "returns what throws when waited for", "starts work of its own that rejects", "starts two of them"]) {
    test(`an onServerError that ${reporter} is no loop`, async () => {
      const [port, apiPort] = await freePorts(2);
      const base = `http://127.0.0.1:${port}`;
      const app = start([process.execPath, CLI, "start"], { PORT: String(port), API_PORT: String(apiPort), REPORTER: reporter });
      await until("ready", async () => (await get(base + "/readyz")).status === 200, () => app.said);
      const before = app.said.length;
      expect((await get(base + "/api/stray")).status).toBe(200);
      expect((await get(base + "/api/boom")).status).toBe(500);
      await Bun.sleep(4_000);
      const said = app.said.slice(before);
      const told = said.split("TOLD ").length - 1;
      const count = (words: string) => said.split(words).length - 1;
      if (reporter.startsWith("starts")) {
        // 20 rejections, and the 500
        expect([told, count("more than 20 promises")]).toEqual([21, 1]);
      } else expect([told, count("onServerError failed itself, and is not told of it: ")]).toEqual([2, 1]);
      expect(said.length).toBeLessThan(40_000);
      expect((await get(base + "/stray")).status).toBe(200);
      // ended by what started it, before the next one
      await stop(app.child);
    });
  }

  test("a rejection while the app starts is a boot that failed", async () => {
    const [port, apiPort] = await freePorts(2);
    const app = start([process.execPath, CLI, "start"], { PORT: String(port), API_PORT: String(apiPort), NO_DATABASE: "1" });
    expect(await Promise.race([app.child.exited, Bun.sleep(30_000).then(() => "still there")])).toBe(1);
    expect(app.said).toContain("no database");
  });

  test("the halves apart, TLS and HTTP/2 in front, and the render service killed in the middle of a call", async () => {
    const [port, apiPort, renderPort] = (await freePorts(3)) as [number, number, number];
    run(["go", "run", join(run(["go", "env", "GOROOT"]), "src/crypto/tls/generate_cert.go"), "--host", "127.0.0.1,localhost", "--ecdsa-curve", "P256"]);
    const half = { API_PORT: String(apiPort), BORGO_RENDER: "1", BORGO_RENDER_PORT: String(renderPort) };
    let render = start([process.execPath, join(repo, "packages/borgo/src/render-process.ts")], half);
    const front = start([join(dir, "dist", goBinName())], { PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_URL: `http://127.0.0.1:${renderPort}`, BORGO_TLS_CERT: "cert.pem", BORGO_TLS_KEY: "key.pem" });
    const base = `https://127.0.0.1:${port}`;
    const ready = () => until("ready", async () => (await get(base + "/api/ts/x")).status === 200, () => front.said + render.said);
    await ready();

    // many at once over one connection of HTTP/2
    const session = connect(base, { rejectUnauthorized: false });
    const over = (path: string, headers: Record<string, string> = {}, body?: string) =>
      new Promise<[number, string]>((done, failed) => {
        const stream = session.request({ ":path": path, ...headers }, { endStream: body === undefined });
        let status = 0;
        let text = "";
        stream.setEncoding("utf8");
        stream.on("response", (head) => (status = Number(head[":status"]))).on("data", (chunk: string) => (text += chunk)).on("end", () => done([status, text.trim()])).on("error", failed);
        if (body !== undefined) stream.end(body);
      });
    try {
      const got = await Promise.all(Array.from({ length: 40 }, (_, i) => over(`/api/${i % 2 ? "ts" : "go"}/w%2F${i}`)));
      expect(got).toEqual(Array.from({ length: 40 }, (_, i) => [200, `"${i % 2 ? "ts" : "go"} says w/${i}"`]));
      // a body nobody asked for, and the internal address
      expect((await over("/api/ts/x", { ":method": "POST", "content-type": "application/json" }, "{}"))[0]).toBe(405);
      expect((await over(`/__borgo/route?route=${encodeURIComponent("GET /api/pid")}`, { ":method": "POST", "x-borgo-internal": KEY }, ""))[0]).toBeGreaterThanOrEqual(300);
    } finally {
      session.destroy();
    }

    // the port a loader calls: with the key alone, and the lane behind it
    const inside = `http://127.0.0.1:${apiPort}/api/ts/x`;
    expect((await get(inside)).status).toBeGreaterThanOrEqual(400);
    expect(await get(inside, { headers: { "X-Borgo-Internal": KEY } })).toEqual({ status: 200, text: `"ts says x"` });

    // killed in the middle
    const middle = get(base + "/api/slow");
    await Bun.sleep(700);
    render.child.kill("SIGKILL");
    await render.child.exited;
    const cut = await middle;
    expect([cut.status, cut.text]).toEqual([503, `{"error":"this route is not available; retry in a moment"}\n`]);
    expect((await get(base + "/api/ts/x")).status).toBe(503);
    expect(await get(base + "/api/go/x")).toEqual({ status: 200, text: `"go says x"\n` });
    expect(front.child.exitCode).toBeNull();
    // and back, with nobody touching the front
    render = start([process.execPath, join(repo, "packages/borgo/src/render-process.ts")], half);
    await ready();
    expect(await get(base + "/api/ts/x")).toEqual({ status: 200, text: `"ts says x"` });
  }, 180_000);

  test("an export has what the loaders were told by both languages", () => {
    run([process.execPath, CLI, "export"], { EXPORTING: "1" });
    const html = readFileSync(join(dir, "dist/site/index.html"), "utf8").replaceAll("&quot;", '"');
    expect(html).toContain(`["go says hello","ts says hello"]`);
  }, 240_000);
});

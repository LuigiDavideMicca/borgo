import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { freePorts } from "../src/util";
import { until } from "./patience";

// e2e/fixtures/ts-routes, whose API is written once in Go and once in
// TypeScript, built and served as in production: what stands in front of a Go
// route is asked of both, through the public port and in the same words
const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
const PLACES = 40;
setDefaultTimeout(30_000);

describe.skipIf(!able)("a TypeScript route and a Go one, through the public port", () => {
  let dir = "";
  let port = 0;
  let renderPort = 0;
  let apiPort = 0;
  let said = "";
  let app: import("bun").Subprocess | null = null;
  const base = () => `http://127.0.0.1:${port}`;
  const env = () => ({
    ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), BORGO_METRICS: "1", BORGO_ACCESS_LOG: "1", NO_COLOR: "1",
    SESSION_SECRET: "ts-routes-secret-0123456789abcdef", BORGO_MAX_INFLIGHT: String(PLACES), BORGO_MAX_RENDERS: "4", BORGO_RENDER_TIMEOUT: "4s", BORGO_INTERNAL_KEY: "the-key-of-this-boot-0123456789abcdef",
  });
  const run = (args: string[]) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env(), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    return done.stdout.toString() + done.stderr.toString();
  };

  let client = 0;
  type Ask = { method?: string; body?: string | ReadableStream; headers?: Record<string, string>; host?: string; from?: string };
  // each request from an address of its own, unless one is named
  const ask = async (path: string, { method = "GET", body, headers = {}, host = "acme.localhost", from = `10.0.${++client >> 8}.${client & 255}` }: Ask = {}) => {
    const res = await fetch(base() + path, { method, body, redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { Host: host, "X-Forwarded-For": from, ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}), ...headers } });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const signIn = async (name: string, host = "acme.localhost", how = "sign-in") => {
    const res = await ask(`/api/${how}/${name}`, { method: "POST", host });
    expect(res.status).toBe(200);
    return { Cookie: [...res.headers.getSetCookie().map((line) => line.split(";")[0]), "borgo_csrf=t0ken"].join("; "), "X-CSRF-Token": "t0ken" };
  };
  const ran = async () => (JSON.parse((await ask("/api/ts/ran")).text) as string[]).length;
  // what of an answer is the same in both languages
  const same = ({ status, text, headers }: Awaited<ReturnType<typeof ask>>) => {
    const kept = [...headers].filter(([name]) => !["date", "content-length", "cache-control", "connection", "x-request-id", "traceparent", "server-timing"].includes(name));
    return { status, text: text.startsWith("{") ? JSON.parse(text) : text.trim(), headers: Object.fromEntries(kept) };
  };

  beforeAll(async () => {
    [port, renderPort, apiPort] = (await freePorts(3)) as [number, number, number];
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-ts-routes-"));
    cpSync(join(repo, "e2e/fixtures/ts-routes"), dir, { recursive: true });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    writeFileSync(join(dir, "tsconfig.json"), readFileSync(join(repo, "examples/tasks/tsconfig.json"), "utf8").replace(/"include": \[[^\]]*\]/, '"include": ["**/*", ".borgo/api-types.d.ts", ".borgo/ts-routes.gen.ts", ".borgo/routes.gen.tsx"]').replace(', "borgo-*"', ""));
    run(["go", "mod", "tidy"]);
    run([process.execPath, CLI, "build"]);
    app = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env(), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    for (const stream of [app.stdout, app.stderr] as ReadableStream<Uint8Array>[]) void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) said += decoder.decode(chunk, { stream: true });
    })();
    for (const deadline = Date.now() + 60_000; ; await Bun.sleep(200)) {
      if (await fetch(base() + "/readyz", { signal: AbortSignal.timeout(2_000) }).then((res) => res.ok, () => false)) break;
      if (Date.now() > deadline) throw new Error(`the app never answered:\n${said}`);
    }
  }, 300_000);

  afterAll(async () => {
    if (app) {
      if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(app.pid), "/T", "/F"], { windowsHide: true });
      else app.kill("SIGINT");
      await app.exited;
    }
    for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await Bun.sleep(250);
      }
    }
  }, 60_000);

  // each line is asked of /api/go/... and of /api/ts/..., and the two answers
  // are one: status, body and headers
  const MIB = 1 << 20;
  const table: [string, string, Ask | (() => Promise<Ask>), number, Record<string, string>?][] = [
    ["a body that is fine", "echo", { method: "POST", body: `{"title":"a","more":1}` }, 200],
    ["a rule refuses it", "echo", { method: "POST", body: `{"title":"${"x".repeat(201)}"}` }, 422],
    ["a field that is not there", "echo", { method: "POST", body: "{}" }, 422],
    ["not JSON by its type", "echo", { method: "POST", body: `{"title":"a"}`, headers: { "Content-Type": "text/plain" } }, 415],
    ["no type at all", "echo", { method: "POST", body: new Response(`{"title":"a"}`).body! }, 415],
    ["a body over the cap", "echo", { method: "POST", body: `{"title":"${"x".repeat(MIB)}"}` }, 413],
    ["a body over the cap, in chunks", "echo", { method: "POST", body: new Response(`{"title":"${"x".repeat(MIB)}"}`).body!, headers: { "Content-Type": "application/json" } }, 413],
    ["another site's form", "echo", { method: "POST", body: `{"title":"a"}`, headers: { "Content-Type": "text/plain", "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" } }, 403],
    ["another site's, by its origin alone", "notes/7", { method: "POST", headers: { Origin: "https://evil.example" } }, 403],
    ["signed in, and no CSRF token", "echo", async () => ({ method: "POST", body: `{"title":"a"}`, headers: { Cookie: (await signIn("ada")).Cookie } }), 403],
    ["signed in, a CSRF token of another", "echo", async () => ({ method: "POST", body: `{"title":"a"}`, headers: { ...(await signIn("ada")), "X-CSRF-Token": "other" } }), 403],
    ["signed in, and a form with no CSRF cookie", "notes/7", async () => ({ method: "POST", headers: { Cookie: (await signIn("ada")).Cookie.replace("; borgo_csrf=t0ken", "") } }), 403],
    ["another method", "echo", { method: "PUT", body: "{}" }, 405],
    ["OPTIONS", "echo", { method: "OPTIONS" }, 405],
    ["HEAD of a GET", "limited", { method: "HEAD" }, 200],
    ["no session", "me", {}, 401],
    ["a session somebody made up", "me", { headers: { Cookie: "borgo_session=eyJuYW1lIjoiYWRhIn0.AAAA" } }, 401],
    ["a session", "me", async () => ({ headers: await signIn("ada") }), 200],
    ["a session of another tenant", "me", async () => ({ headers: await signIn("ada", "globex.localhost") }), 401],
    ["a session that is a text", "word", async () => ({ headers: await signIn("ada", "acme.localhost", "sign-in-word") }), 200],
    ["no permission: nobody", "notes/7", { method: "POST" }, 401],
    ["no permission: the wrong one", "notes/7", async () => ({ method: "POST", headers: await signIn("bob") }), 403],
    ["no permission: on this one", "notes/hidden", async () => ({ method: "POST", headers: await signIn("ada") }), 403],
    ["a permission", "notes/a%2Fb%3Fc", async () => ({ method: "POST", headers: await signIn("ada") }), 200],
    ["the app's middleware", "closed", {}, 403, { "x-middleware": "ran" }],
    ["the app's middleware lets it by", "closed", { headers: { "X-Open": "1" } }, 200, { "x-middleware": "ran" }],
    ["the tenant of the host", "tenant", {}, 200],
    ["another tenant's", "tenant", { host: "globex.localhost" }, 200],
    ["a host that is nobody's", "tenant", { host: "nobody.localhost" }, 404],
    ["headers only borgo writes", "tenant", { headers: { "X-Borgo-Tenant": "globex", "X-Borgo-Session": "eyJuYW1lIjoiYWRhIn0", "X-Borgo-Internal": "x" } }, 200],
    ["a wildcard of 7,000 bytes, escaped", `files/${"%2F".repeat(2333)}`, {}, 200],
    ["an address past the cap", `echo?${"x".repeat(20_000)}`, { method: "POST", body: `{"title":"a"}` }, 414],
  ];
  for (const [what, path, how, status, holds = {}] of table) {
    test(what, async () => {
      const of = async (language: string) => {
        const { ...one } = typeof how === "function" ? await how() : how;
        // a stream is read once
        if (one.body instanceof ReadableStream) [one.body, (how as Ask).body] = one.body.tee();
        return same(await ask(`/api/${language}/${path}`, one));
      };
      const [go, ts] = [await of("go"), await of("ts")];
      expect(go.status).toBe(status);
      expect(ts).toEqual(go);
      expect(ts.headers).toMatchObject({ "x-content-type-options": "nosniff", ...holds });
    });
  }

  test("a rate limit, by address and by the app's own function and store", async () => {
    for (const language of ["go", "ts"]) {
      const from = language === "go" ? "10.9.9.1" : "10.9.9.2";
      const got = [];
      for (let i = 0; i < 4; i++) got.push(await ask(`/api/${language}/limited`, { from }));
      expect([language, got.map((one) => one.status)]).toEqual([language, [200, 200, 200, 429]]);
      expect(got[3]!.headers.get("retry-after")).toBeTruthy();
      const by = [];
      for (const who of ["a", "a", "a", "b"]) by.push((await ask(`/api/${language}/limited-by`, { headers: { "X-Who": language + who } })).status);
      expect([language, by]).toEqual([language, [200, 200, 429, 200]]);
    }
  });

  test("what is refused at the front has not run", async () => {
    const before = await ran();
    for (const [, path, how, status] of table) if (path === "echo" && status !== 200 && !((how as Ask).body instanceof ReadableStream)) await ask(`/api/ts/echo`, typeof how === "function" ? await how() : how);
    // the streamed bodies and the session's own answers are the table's
    expect(await ran()).toBe(before);
    expect((await ask("/api/ts/echo", { method: "POST", body: `{"title":"a"}` })).headers.get("cache-control")).toBe("no-store");
  });

  test("a route's own cap, a body nobody asked for, and one that nests", async () => {
    const small = (title: string) => ask("/api/ts/small", { method: "POST", body: JSON.stringify({ title }) });
    expect((await small("a")).status).toBe(200);
    expect((await small("x".repeat(80))).status).toBe(413);
    for (const how of [{ body: "{}" }, { body: new Response("x").body! }]) expect((await ask("/api/ts/notes/7", { method: "POST", ...how, headers: await signIn("ada") })).status).toBe(400);
    for (const body of ["[".repeat(500_000), `{"title":"a","x":${"[".repeat(10_000)}${"]".repeat(10_000)}}`]) {
      const res = await ask("/api/ts/echo", { method: "POST", body });
      expect([res.status, res.text]).toEqual([400, `{"error":"the body nests more than 64 levels"}\n`]);
    }
    // and so many objects, whatever the rules say of them
    for (const row of ["{}", "null"]) {
      const res = await ask("/api/ts/echo", { method: "POST", body: `{"title":"a","x":[${`${row},`.repeat(10_000)}${row}]}` });
      expect([res.status, res.text]).toEqual([400, `{"error":"the body holds more than 10000 objects"}\n`]);
    }
    // brackets in a text are a text
    expect((await ask("/api/ts/echo", { method: "POST", body: JSON.stringify({ title: '\\"' + "[".repeat(100) }) })).status).toBe(200);
  });

  test("wildcards arrive as Go reads them", async () => {
    expect(JSON.parse((await ask("/api/ts/files/a/b%20c&p.path=x")).text)).toEqual({ path: "a/b c&p.path=x" });
  });

  test("a handler that throws: a fixed sentence, reported, nothing of the input", async () => {
    const res = await ask("/api/ts/boom", { method: "POST", body: `{"title":"what-was-sent"}` });
    expect([res.status, res.text]).toEqual([500, '{"error":"internal server error"}']);
    const refused = await ask("/api/ts/boom", { method: "POST", body: `{"title":"gone"}` });
    expect([refused.status, refused.text]).toEqual([410, '{"error":"no longer here"}']);
    await until("the report", () => said.includes("REPORTED /api/ts/boom insert"));
  });

  test("the internal address: not from outside, not without the key, and nothing but routes", async () => {
    const key = env().BORGO_INTERNAL_KEY;
    const line = "POST /api/ts/echo body=1048576";
    const at = `/__borgo/route?route=${encodeURIComponent(line)}`;
    const before = await ran();
    const raw = (target: string, to = port) =>
      new Promise<number>((done, failed) => {
        const socket = connect(to, "127.0.0.1", () => socket.write(`POST ${target} HTTP/1.1\r\nHost: acme.localhost\r\nX-Borgo-Internal: ${key}\r\nContent-Type: application/json\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{"title":"a"}`));
        let text = "";
        socket.setTimeout(10_000, () => socket.destroy(new Error("no answer")));
        socket.on("data", (chunk) => (text += chunk)).on("error", failed).on("close", () => done(Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1])));
      });
    for (const target of [at, `/x/..${at}`, `/api/..${at}`, `/api/ts/%2e%2e/%2e%2e${at}`, at.replace("/__borgo/", "/%5f%5fborgo/"), at.replace("/__borgo/", "/__borgo%2f"), at.replace("/__borgo/", "//__borgo/"), at.replace("/__borgo/", "/__BORGO/"), at.replace("route?", "route/?"), `http://127.0.0.1:${renderPort}${at}`]) {
      const status = await raw(target);
      expect([target, status >= 300 && status < 500]).toEqual([target, true]);
    }
    expect(await ran()).toBe(before);
    // on the render service's own port
    const inside = (query: string, headers: Record<string, string>) => fetch(`http://127.0.0.1:${renderPort}/__borgo/route${query}`, { method: "POST", body: `{"title":"a"}`, headers: { "X-Borgo-Tenant": "acme", ...headers } }).then(async (res) => (await res.text(), res.status));
    expect(await inside(`?route=${encodeURIComponent(line)}`, {})).toBe(403);
    expect(await inside(`?route=${encodeURIComponent(line)}`, { "X-Borgo-Internal": key.slice(0, -1) + "x" })).toBe(403);
    for (const near of [line.toLowerCase(), "POST /api/ts/echo", "POST /api/ts/echo/ body=1048576", "POST /api/ts/%65cho body=1048576", "GET /api/ts/me", "ran", "__proto__"]) expect([near, await inside(`?route=${encodeURIComponent(near)}`, { "X-Borgo-Internal": key })]).toEqual([near, 404]);
    expect(await ran()).toBe(before);
  });

  test("a hung handler is let go of, and is told", async () => {
    const [hang, stuck] = await Promise.all([ask("/api/ts/hang"), ask("/api/ts/stuck")]);
    expect([hang.status, stuck.status]).toEqual([504, 504]);
    expect(JSON.parse((await ask("/api/ts/ran")).text)).toContain("aborted");
  });

  test("slow TypeScript routes hold their own places: pages and Go routes go on", async () => {
    let ended = 0;
    const slow = Array.from({ length: 12 }, () => ask("/api/ts/slow").then((one) => (one.status === 200 && ended++, one)));
    await Bun.sleep(300);
    const beside = await Promise.all([ask("/"), ask("/?again"), ask("/api/go/tenant")]);
    expect(beside.map((one) => one.status)).toEqual([200, 200, 200]);
    // (two at a time, a second and a half each: pages that waited for them would have seen all of them go)
    expect(ended).toBeLessThan(4);
    const got = (await Promise.all(slow)).map((one) => one.status);
    // two places of four renders: the rest wait for one, and some of them in vain
    expect(new Set(got)).toEqual(new Set([200, 503]));
  });

  test("the bound on what is in flight counts both", async () => {
    const held = [];
    for (let i = 0; i < PLACES; i++) held.push(ask(i < 2 ? "/api/ts/slow" : "/api/go/slow"));
    await Bun.sleep(300);
    const beside = [await ask("/api/go/tenant"), await ask("/api/ts/tenant")];
    expect(beside.map((one) => one.status)).toEqual([503, 503]);
    expect(beside[1]!.text).toBe(beside[0]!.text);
    await Promise.all(held);
  });

  test("counted under the pattern, logged, and traced through", async () => {
    await ask("/api/ts/tenant", { headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" } });
    const metrics = (await (await fetch(base() + "/metrics", { headers: { Host: "acme.localhost" } })).text()).split("\n");
    expect(metrics.find((line) => line.startsWith('borgo_http_requests_total{route="GET /api/ts/tenant",status="200"'))).toContain('runtime="ts"');
    expect(metrics.find((line) => line.startsWith('borgo_http_requests_total{route="GET /api/go/tenant",status="200"'))).not.toContain("runtime");
    await until("the line of the log", () => said.includes("/api/ts/tenant"));
  });

  test("the build wrote one bridge, and the browser has the calls and no more", () => {
    const types = readFileSync(join(dir, ".borgo/api-types.d.ts"), "utf8");
    expect(types).toContain(`"POST /api/ts/echo": import("borgo-framework/server").RouteEntry<typeof import("../api/pairs").echo>`);
    const assets = join(dir, "public/assets");
    const sent = readdirSync(assets, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(assets, file), "utf8")).join("\n");
    expect(sent).toContain("POST /api/ts/echo");
    for (const secret of ["words-of-the-server", "REPORTED", "no longer here", "notes.write", "/api/ts/boom"]) expect([secret, sent.includes(secret)]).toEqual([secret, false]);
  });

  test("borgo routes and borgo openapi list both", () => {
    const listed = run([process.execPath, CLI, "routes"]);
    expect(listed).toMatch(/POST\s+\/api\/ts\/echo\s+echo \(ts\)\s.*api\/pairs\.ts:5/);
    expect(listed).toMatch(/GET\s+\/api\/ts\/limited-by .*2\/1h/);
    expect(listed).toMatch(/POST\s+\/api\/go\/echo\s+echo\s/);
    run([process.execPath, CLI, "openapi", "--out", "openapi.json"]);
    const { paths } = JSON.parse(readFileSync(join(dir, "openapi.json"), "utf8")) as { paths: Record<string, Record<string, { requestBody?: unknown; responses: Record<string, unknown> }>> };
    expect(paths["/api/ts/echo"]!.post!.requestBody).toBeDefined();
    expect(paths["/api/ts/echo"]!.post!.responses["422"]).toBeDefined();
    expect(paths["/api/ts/me"]!.get!.responses["401"]).toBeDefined();
  });

  test("the types: a body and an answer, in api() and in the import alike", () => {
    writeFileSync(join(dir, "probe.ts"), `import { api } from "borgo-framework";
import { echo, me, note, wild } from "./api/pairs";
export async function right() {
  const a: string = (await api("POST /api/ts/echo", { body: { title: "a" } })).title;
  const b: string = (await echo({ title: "a" })).title;
  const c: string = (await me()).name + (await api("GET /api/ts/me")).name;
  const d: string | undefined = await note({ params: { id: "1" } });
  return [a, b, c, d, await wild({ params: { path: "a" } })];
}
export async function wrong() {
  // @ts-expect-error a number is no title
  await api("POST /api/ts/echo", { body: { title: 1 } });
  // @ts-expect-error
  await echo({ title: 1 });
  // @ts-expect-error a body is missing
  await api("POST /api/ts/echo");
  // @ts-expect-error
  await echo();
  // @ts-expect-error there is no such field
  await echo({ title: "a", more: 1 });
  // @ts-expect-error nor in the answer
  (await api("POST /api/ts/echo", { body: { title: "a" } })).id;
  // @ts-expect-error
  (await echo({ title: "a" })).id;
  // @ts-expect-error the wildcard is missing
  await note();
  // @ts-expect-error
  await api("POST /api/ts/notes/{id}");
}
`);
    run([process.execPath, "x", "tsc", "--noEmit", "-p", "."]);
  }, 120_000);
});

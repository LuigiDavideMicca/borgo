import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts } from "../src/util";

// borgo dev over e2e/fixtures/ts-routes: a route of api/*.ts written, changed,
// mistaken and taken away, with the session left running
const repo = resolve(import.meta.dir, "../../..");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(90_000);

describe.skipIf(!able)("borgo dev and the routes of api/*.ts", () => {
  let dir = "";
  let base = "";
  let said = "";
  let app: import("bun").Subprocess | null = null;
  const ask = (path: string, body?: string) =>
    fetch(base + path, { method: body ? "POST" : "GET", body, headers: { Host: "acme.localhost", ...(body ? { "Content-Type": "application/json" } : {}) }, signal: AbortSignal.timeout(5_000) }).then(async (res) => `${res.status} ${(await res.text()).trim()}`, () => "gone");
  const until = async (what: () => Promise<boolean> | boolean, why: string) => {
    for (const deadline = Date.now() + 60_000; !(await what()); await Bun.sleep(200)) if (Date.now() > deadline) throw new Error(`${why}:\n${said.slice(-4000)}`);
  };
  const put = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const notes = (answer: string, more = "") => `import { route, shape, field } from "borgo-framework/server";
export const add = route("POST /api/new", { input: shape({ title: field.text({ max: 5 }) }), ${more}handler: ({ input }) => "${answer} " + input.title });
`;

  beforeAll(async () => {
    const [port, apiPort, renderPort] = await freePorts(3);
    base = `http://127.0.0.1:${port}`;
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-ts-dev-"));
    cpSync(join(repo, "e2e/fixtures/ts-routes"), dir, { recursive: true });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    rmSync(join(dir, "api/pairs.ts"));
    put("pages/index.tsx", `export default () => <main>home</main>;\n`);
    rmSync(join(dir, "lib"), { recursive: true });
    const tidy = Bun.spawnSync(["go", "mod", "tidy"], { cwd: dir, windowsHide: true, timeout: 120_000 });
    if (tidy.exitCode !== 0) throw new Error(tidy.stderr.toString());
    app = Bun.spawn([process.execPath, join(repo, "packages/borgo/src/cli.ts"), "dev"], {
      cwd: dir, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      env: { ...process.env, BORGO_HOST: "127.0.0.1", PORT: String(port), API_PORT: String(apiPort), BORGO_RENDER_PORT: String(renderPort), NO_COLOR: "1", SESSION_SECRET: "ts-routes-secret-0123456789abcdef" },
    });
    for (const stream of [app.stdout, app.stderr] as ReadableStream<Uint8Array>[]) void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) said += decoder.decode(chunk, { stream: true });
    })();
    await until(async () => (await ask("/")).startsWith("200"), "borgo dev never answered");
    await Bun.sleep(1_500);
  }, 200_000);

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

  test("written, changed, guarded, mistaken, put right and taken away", async () => {
    const becomes = (want: string, body = `{"title":"a"}`) => until(async () => (await ask("/api/new", body)) === want, `never ${want}`);
    expect(await ask("/api/new", `{"title":"a"}`)).toStartWith("404");
    put("api/new.ts", notes("one"));
    await becomes('200 "one a"');
    expect(readFileSync(join(dir, ".borgo/api-types.d.ts"), "utf8")).toContain(`"POST /api/new"`);
    put("api/new.ts", notes("two"));
    await becomes('200 "two a"');
    put("api/new.ts", notes("three").replace("max: 5", "max: 1"));
    await becomes('200 "three a"');
    expect(await ask("/api/new", `{"title":"ab"}`)).toStartWith("422");
    // a guard is the front's: it is built again too
    put("api/new.ts", notes("three", `session: "required", `));
    await becomes('401 {"error":"unauthenticated"}');
    // a mistake is said with its line, and the session goes on
    put("api/new.ts", notes("four") + "export const secret = 1;\n");
    await until(() => /api\/new\.ts:3: .*BORGO_E7017/.test(said), "the mistake was not said");
    expect(await ask("/api/go/tenant")).toBe('200 "acme"');
    put("api/new.ts", notes("five"));
    await becomes('200 "five a"');
    // what the handler throws, in the words dev has for it
    put("api/new.ts", notes("six").replace(/handler: .*/, `handler: () => { throw new Error("on purpose"); } });`));
    await becomes('500 {"error":"internal server error","dev":"on purpose"}');
    rmSync(join(dir, "api/new.ts"));
    await until(async () => (await ask("/api/new", `{"title":"a"}`)).startsWith("404"), "still there");
    expect(existsSync(join(dir, ".borgo/ts-routes.gen.ts"))).toBe(false);
    expect(await ask("/api/go/tenant")).toBe('200 "acme"');
  }, 300_000);
});

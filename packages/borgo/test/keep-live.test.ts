// borgo-framework/keep in an app: Go's front, one or more render processes
// with BORGO_ENGINE=2, and a build that a `borgo reload` puts beside the last.
// What a component may read is keep.test.tsx; what Go marks is keepmark_test.go.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts, startEnv } from "../src/util";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(60_000);

const page = (body: string, more = "") => `import { WORD } from "../lib/word";\nimport { Tasks, Mine, Reader, AsksGo, AsksTs, ListTs } from "../lib/kept";\nexport const hydrate = false;\n${more}\nexport default () => <main>${body}</main>;\n`;
const APP: Record<string, string> = {
  "package.json": `{"name":"keep-live","private":true,"type":"module"}`,
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "keeplive/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

// how often each list was asked for: a copy shows the number it was drawn with
var asked atomic.Int64

//borgo:route GET /api/tasks/{list}
func tasks(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, asked.Add(1)) }

//borgo:route GET /api/me
func me(w http.ResponseWriter, r *http.Request) {
	u, _ := borgo.GetSession[User](r)
	borgo.JSON(w, http.StatusOK, u.Name)
}

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}

//borgo:route POST /api/purge/{tag}
func purge(w http.ResponseWriter, r *http.Request) {
	if err := borgo.RevalidateTag(r.PathValue("tag")); err != nil {
		borgo.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "api/who.ts": `import { route } from "borgo-framework/server";
export const who = route("GET /api/ts/who", { handler: ({ session }) => (session as { name?: string } | null)?.name ?? "nobody" });
export const list = route("GET /api/ts/list", { handler: () => "a list" });
`,
  "lib/kept.tsx": `import { keep } from "borgo-framework/keep";
// what a handler reads is said by go, of its own and of TypeScript's
export const AsksGo = keep("asks-go", { revalidate: 3600 }, async (_: object, { api }) => <p>go {await api("GET /api/me")}.</p>);
export const AsksTs = keep("asks-ts", { revalidate: 3600 }, async (_: object, { api }) => <p>ts {await api("GET /api/ts/who")}.</p>);
export const ListTs = keep("list-ts", { revalidate: 3600 }, async (_: object, { api }) => <p>ts {await api("GET /api/ts/list")}.</p>);
export const Tasks = keep("tasks", { revalidate: 3600, tags: ({ list }: { list: string }) => ["tasks", "list:" + list] }, async ({ list }: { list: string }, { api }) => (
  <p>{list} {await api("GET /api/tasks/{list}", { params: { list } })}.</p>
));
export const Mine = keep("mine", { revalidate: 3600, tags: ["mine"], per: ["visitor"] }, async (_: object, { session, api }) => (
  <p>mine {(session as { name?: string } | null)?.name ?? "nobody"} {await api("GET /api/me")} {await api("GET /api/tasks/{list}", { params: { list: "mine" } })}.</p>
));
export const Reader = keep("reader", { revalidate: 3600 }, (_: object, ctx) => <p>reader {(ctx as any).session?.name ?? "nobody"}.</p>);
`,
  "pages/index.tsx": page(`<Tasks list="a" /><Tasks list="b" /><Mine />`),
  "pages/reader.tsx": page(`<Reader />`),
  "pages/asks.tsx": page(`<AsksGo /><AsksTs /><ListTs />`),
  // answered by one build while the next is served: it asks the api, late, and then draws
  "pages/late.tsx": page(`<p>{WORD}</p><Tasks list="a" />`, `export const loader = async ({ api }: import("borgo-framework").LoaderContext) => { while (!(await Bun.file("late-may-ask").exists())) await Bun.sleep(50); await api("GET /api/tasks/{list}", { params: { list: "late" } }); return {}; };`),
  "lib/word.ts": `export const WORD = "old";\n`,
  "pages/word.tsx": page(`<p>{WORD}</p><Tasks list="a" />`),
  "pages/shared.tsx": page(`<Tasks list="a" />`, `export const revalidate = "manual";`),
  "pages/shared-mine.tsx": page(`<Mine />`, `export const revalidate = "manual";`),
};

describe.skipIf(!able)("kept components, served", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", BORGO_CSRF: "0", SESSION_SECRET: "keep-live-secret-0123456789abcdef", NO_COLOR: "1" };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER_PROCESSES", "BORGO_RENDER", "BORGO_SSR", "BORGO_INTERNAL_KEY"]) delete all[name];
    // or borgo start starts itself again, and its pid is not the one here
    return { ...startEnv(process.env), ...all, NODE_ENV: "production", ...more };
  };
  const run = (args: string[], more = {}) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env(more), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    return done.stdout.toString().trim();
  };
  // the server answers in this process's own loop, so a build beside it is waited for and not blocked on
  const runAwaited = async (args: string[]) => {
    const child = Bun.spawn(args, { cwd: dir, env: env({}), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 100_000 });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(`${args.join(" ")} exited ${code}:\n${out}\n${err}`);
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };
  const serve = async (more: Record<string, string> = {}) => {
    const [port, apiPort] = await freePorts(2);
    const base = `http://127.0.0.1:${port}`;
    const child = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), ...more }), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    running.push(child);
    const app = {
      said: "",
      // what an address answers, as text and without what separates two texts
      get: async (path: string, cookie = "", init: RequestInit = {}) => {
        const res = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(20_000), ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
        const text = (await res.text()).replaceAll("<!-- -->", "");
        return { status: res.status, headers: res.headers, text, main: /<main>.*<\/main>/s.exec(text)?.[0] ?? "" };
      },
      login: async (name: string) => (await app.get(`/api/login/${name}`, "", { method: "POST" })).headers.getSetCookie().map((one) => one.split(";")[0]).join("; "),
      purge: async (tag: string) => expect((await app.get(`/api/purge/${tag}`, "", { method: "POST" })).status).toBe(200),
      stop: () => stop(child),
    };
    for (const stream of [child.stdout, child.stderr]) void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) app.said += decoder.decode(chunk, { stream: true });
    })();
    for (const deadline = Date.now() + 40_000; ; await Bun.sleep(150)) {
      if (await app.get("/readyz").then((one) => one.status === 200, () => false)) break;
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`not ready\n${app.said}`);
    }
    // the renderer is loaded by the first page, which react-dom draws
    await app.get("/reader");
    await Bun.sleep(1_500);
    return app;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-keep-live-"));
    const fixture = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "keeplive");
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

  test("each visitor is drawn their own, and one that reads the session without saying so is said once", async () => {
    const app = await serve();
    try {
      const [ada, bob] = [await app.login("ada"), await app.login("bob")];
      for (const [cookie, name] of [[ada, "ada"], [bob, "bob"], ["", "nobody"]] as const) {
        const { status, main } = await app.get("/", cookie);
        expect([status, main]).toEqual([200, expect.stringMatching(new RegExp(`^<main><p>a \\d+\\.</p><p>b \\d+\\.</p><p>mine ${name} ${name === "nobody" ? "" : name} \\d+\\.</p></main>$`))]);
        expect((await app.get("/reader", cookie)).main).toBe(`<main><p>reader ${name}.</p></main>`);
        const { main: asks, headers } = await app.get("/asks", cookie);
        expect(asks).toBe(`<main><p>go ${name === "nobody" ? "" : name}.</p><p>ts ${name}.</p><p>ts a list.</p></main>`);
        for (const ours of ["X-Borgo-Read", "X-Borgo-Purged", "X-Borgo-Unkept"]) expect(headers.has(ours)).toBe(false);
      }
      expect(app.said.split("BORGO_E4210")).toHaveLength(4);
      expect(app.said).toContain("<asks-go> (lib/kept.tsx): read the session through GET /api/me, and does not declare it");
      expect(app.said).toContain("<asks-ts> (lib/kept.tsx): read the session through GET /api/ts/who, and does not declare it");
      expect(app.said).toContain("<reader> (lib/kept.tsx): read the session, and does not declare it");
    } finally {
      await app.stop();
    }
  });

  // the number a list was drawn with, in what a page answered
  const at = (main: string, list = "a") => Number(new RegExp(`<p>${list} (?:\\w+ )*(\\d+)\\.`).exec(main)?.[1] ?? NaN);

  test("a copy is used again by any process until its tag is purged, and by none after", async () => {
    const app = await serve({ BORGO_RENDER_PROCESSES: "3" });
    try {
      const many = async (path = "/", cookie = "") => (await Promise.all(Array.from({ length: 24 }, () => app.get(path, cookie)))).map((one) => one.main);
      // the renderer of each process is loaded by its first page
      await many();
      await Bun.sleep(1_500);
      let before = await many();
      // each of the three has answered, and has its copy: a round with no number that was not there
      for (let now = await many(), i = 0; i < 20 && (!now.every((main) => before.includes(main)) || new Set(before.map((main) => at(main))).size < 3); i++, now = await many()) before = [...new Set([...before, ...now])];
      // each process has one of its own
      expect(new Set(before.map((main) => at(main))).size).toBeLessThanOrEqual(3);
      expect(await many()).toEqual(expect.arrayContaining(before));
      const newest = Math.max(...before.flatMap((main) => [at(main), at(main, "b")]));
      await app.purge("list:a");
      const after = await many();
      for (const main of after) {
        expect(at(main)).toBeGreaterThan(newest);
        expect(at(main, "b")).toBeLessThanOrEqual(newest);
      }
      // one visitor's: a copy, and never another's
      const [ada, bob] = [await app.login("ada"), await app.login("bob")];
      for (const [cookie, name] of [[ada, "ada"], [bob, "bob"], [ada, "ada"]] as const) {
        const all = (await many("/", cookie)).map((main) => /<p>mine .*?<\/p>/.exec(main)?.[0]);
        expect(new Set(all).size).toBeLessThanOrEqual(3);
        for (const one of all) expect(one).toContain(`mine ${name} ${name} `);
      }
      expect(app.said).not.toContain("E4210");
    } finally {
      await app.stop();
    }
  });

  test("a kept page goes with the tag of a component in it, and is not kept with one visitor's", async () => {
    const app = await serve();
    try {
      const state = async (path: string) => {
        const { headers, main } = await app.get(path);
        for (const ours of ["X-Borgo-Kept", "X-Borgo-Unkept"]) expect(headers.has(ours)).toBe(false);
        return { cache: headers.get("x-borgo-cache"), main };
      };
      const first = await state("/shared");
      expect(await state("/shared")).toEqual({ cache: "hit", main: first.main });
      await app.purge("tasks");
      const next = await state("/shared");
      expect(next.cache).toBe("miss");
      expect(at(next.main)).toBeGreaterThan(at(first.main));
      const ada = await app.login("ada");
      expect((await app.get("/shared-mine", ada)).main).toContain("mine ada ada ");
      expect((await state("/shared-mine")).main).toContain("mine nobody  ");
      expect((await state("/shared-mine")).cache).toBe("bypass");
      expect(app.said).toContain("a component in it was not kept (mine is one visitor's");
    } finally {
      await app.stop();
    }
  });

  test("a purge while the build before still answers is heard by both", async () => {
    const app = await serve();
    try {
      const old = at((await app.get("/word")).main);
      expect(at((await app.get("/word")).main)).toBe(old);
      writeFileSync(join(dir, "lib/word.ts"), `export const WORD = "new";\n`);
      await runAwaited([process.execPath, CLI, "build"]);
      const late = app.get("/late");
      await Bun.sleep(300);
      await runAwaited([process.execPath, CLI, "reload"]);
      await app.get("/reader");
      await Bun.sleep(1_500);
      const warm = await app.get("/word");
      expect(warm.main).toContain("<p>new</p>");
      await app.purge("tasks");
      const fresh = (await app.get("/word")).main;
      expect(at(fresh)).toBeGreaterThan(at(warm.main));
      // begun before the purge, in the build before; it asks the api after it
      writeFileSync(join(dir, "late-may-ask"), "");
      const left = (await late).main;
      expect(left).toContain("<p>old</p>");
      expect(at(left)).toBeGreaterThan(at(warm.main));
      // and what the build before did to its own copies is nothing to the new one's
      expect((await app.get("/word")).main).toBe(fresh);
    } finally {
      await app.stop();
    }
  }, 120_000);
});

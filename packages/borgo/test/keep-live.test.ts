// borgo-framework/keep in an app: Go's front, one or more render processes
// with BORGO_ENGINE=2, and a build that a `borgo reload` puts beside the last.
// What a component may read is keep.test.tsx; what Go marks is keepmark_test.go.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts } from "../src/util";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(60_000);

const page = (body: string, more = "") => `import { Tasks, Mine, Reader } from "../lib/kept";\nexport const hydrate = false;\n${more}\nexport default () => <main>${body}</main>;\n`;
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
  "lib/kept.tsx": `import { keep } from "borgo-framework/keep";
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
  "pages/shared.tsx": page(`<Tasks list="a" />`, `export const revalidate = "manual";`),
  "pages/shared-mine.tsx": page(`<Mine />`, `export const revalidate = "manual";`),
};

describe.skipIf(!able)("kept components, served", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", BORGO_CSRF: "0", SESSION_SECRET: "keep-live-secret-0123456789abcdef", NO_COLOR: "1" };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER_PROCESSES", "BORGO_RENDER", "BORGO_SSR", "BORGO_INTERNAL_KEY"]) delete all[name];
    return { ...all, ...more };
  };
  const run = (args: string[], more = {}) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env(more), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
    return done.stdout.toString().trim();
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
      }
      expect(app.said.split("BORGO_E4210")).toHaveLength(2);
      expect(app.said).toContain("<reader> (lib/kept.tsx): read the session, and does not declare it");
    } finally {
      await app.stop();
    }
  });
});

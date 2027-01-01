import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, chownSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sendOrder } from "../src/control";
import { freePorts, startEnv } from "../src/util";

// borgo reload on a whole app: a build is changed under a server that answers,
// under load, and every document that comes back is of one build. The app says
// a word - its build's - in every place a build reaches: the page, its data,
// its stylesheet, its content, a redirect, a route in TypeScript.
const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
const windows = process.platform === "win32";
setDefaultTimeout(180_000);

const page = (body: string) => `import { WORD } from "../lib/word";\n${body}`;
const APP: Record<string, string> = {
  "package.json": `{"name":"reload-live","private":true,"type":"module"}`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }),
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title><link rel="stylesheet" href="/assets/style.css" /></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "reloadlive/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"fmt"
	"io"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var asked atomic.Int64

//borgo:route GET /api/count
func count(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, asked.Add(1)) }

//borgo:route POST /api/size
func size(w http.ResponseWriter, r *http.Request) {
	n, err := io.Copy(io.Discard, r.Body)
	fmt.Fprint(w, n, err == nil)
}

//borgo:route POST /api/purge
func purge(w http.ResponseWriter, r *http.Request) { borgo.RevalidateTag("counted"); fmt.Fprint(w, "ok") }

func init() { borgo.CanSubscribe(func(*http.Request, string) bool { return true }) }

//borgo:route POST /api/say
func say(w http.ResponseWriter, r *http.Request) { borgo.Push("news", "said", 1); fmt.Fprint(w, "ok") }

//borgo:route GET /api/ticks
func ticks(w http.ResponseWriter, r *http.Request) {
	stream, err := borgo.SSE(w, r)
	if err != nil {
		return
	}
	for n := 0; ; n++ {
		select {
		case <-stream.Done():
			return
		case <-time.After(100 * time.Millisecond):
			stream.Send("tick", n)
		}
	}
}
`,
  "api/live.ts": `import { route } from "borgo-framework/server";
import { WORD } from "../lib/word";
export const word = route("GET /api/word", { handler: async () => (await Bun.sleep(20), WORD) });
export const slow = route("GET /api/slow", { handler: async () => (await Bun.sleep(3_000), WORD) });
`,

  "pages/index.tsx": page(`export const loader = async ({ api }: import("borgo-framework").LoaderContext) => ({ data: WORD, ts: await api("GET /api/word"), of: process.pid });
export default ({ data, ts, of }: { data: string; ts: string; of: number }) => <main data-pid={of}><i>page:{WORD}</i> <i>data:{data}</i> <i>ts:{ts}</i></main>;\n`),
  "pages/kept.tsx": page(`export const revalidate = 3600;\nexport const tags = ["counted"];
export const loader = async ({ api }: import("borgo-framework").LoaderContext) => ({ data: WORD, n: await api("GET /api/count") });
export default ({ data, n }: { data: string; n: number }) => <main><i>page:{WORD}</i> <i>data:{data}</i> n{n}</main>;\n`),
  "pages/slow.tsx": `import { Suspense, use } from "react";\n` + page(`export const hydrate = false;
const Late = ({ of }: { of: Promise<string> }) => <i>data:{use(of)}</i>;
export default () => <main><i>page:{WORD}</i> {"x".repeat(4000)} <Suspense fallback="...">{<Late of={Bun.sleep(3_000).then(() => WORD)} />}</Suspense></main>;\n`),
  // longer than what a stop used to leave the build before
  "pages/long.tsx": `import { Suspense, use } from "react";\n` + page(`export const hydrate = false;
const Late = ({ of }: { of: Promise<string> }) => <i>data:{use(of)}</i>;
export default () => <main data-pid={process.pid}><i>page:{WORD}</i> {"x".repeat(4000)} <Suspense fallback="...">{<Late of={Bun.sleep(8_000).then(() => WORD)} />}</Suspense></main>;\n`),
  // every render process beside borgo start leaves its number as it reads the pages
  "pages/born.tsx": `import { appendFileSync } from "node:fs";
if (process.argv[1]?.includes("render-process")) appendFileSync("born", process.pid + "\\n");
export const hydrate = false;
export default () => null;\n`,
  "pages/act.tsx": page(`export const hydrate = false;
export const action = async ({ request }: import("borgo-framework").ActionContext) => (await request.formData(), await Bun.sleep(800), { did: WORD });
export default ({ actionData }: { actionData?: { did: string } }) => <main><i>page:{WORD}</i> <i>did:{actionData?.did}</i></main>;\n`),
};
const of = (word: string): Record<string, string> => ({
  "lib/word.ts": `export const WORD = "${word}";\n`,
  "style.scss": `main { --word: "${word}"; }\n`,
  "redirects.ts": `import { defineRedirects } from "borgo-framework";\nexport const redirects = defineRedirects([{ from: "/away", to: "/act?${word}", status: 302 }]);\n`,
});

type App = { child: import("bun").Subprocess; said: string; base: string; api: string };
describe.skipIf(!able)("borgo reload", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string> = {}) => {
    const all: Record<string, string | undefined> = { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", SESSION_SECRET: "reload-secret-0123456789abcdef0123", NO_COLOR: "1", BORGO_METRICS: "1" };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER_PROCESSES", "BORGO_RENDER", "BORGO_INTERNAL_KEY", "BORGO_LINK_DIR"]) delete all[name];
    // or borgo start starts itself again, and its pid is not the one here
    return { ...all, ...startEnv(process.env), ...more };
  };
  // awaited, never spawnSync: the load goes on while a build or a reload runs
  const run = async (args: string[], fails = false) => {
    const child = Bun.spawn(args, { cwd: dir, env: env(), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if ((code !== 0) !== fails) throw new Error(`${args.join(" ")} exited ${code}:\n${out}\n${err}`);
    return out + err;
  };
  const write = (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
  };
  const build = (word: string) => (write(of(word)), run([process.execPath, CLI, "build"]));
  const reload = (fails = false) => run([process.execPath, CLI, "reload"], fails);
  const start = async (more: Record<string, string> = {}): Promise<App> => {
    const [port, apiPort] = await freePorts(2);
    const child = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), ...more }), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    running.push(child);
    const app: App = { child, said: "", base: `http://127.0.0.1:${port}`, api: `http://127.0.0.1:${apiPort}` };
    for (const stream of [child.stdout, child.stderr]) void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) app.said += decoder.decode(chunk, { stream: true });
    })();
    await until("ready", async () => (await get(app, "/readyz")).status === 200 && existsSync(join(dir, ".borgo/control/reload.sock")), () => app.said);
    return app;
  };
  const get = async (app: App, path: string, init: RequestInit = {}) => {
    const res = await fetch(app.base + path, { redirect: "manual", ...init, signal: AbortSignal.timeout(20_000) });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const until = async (what: string, ok: () => Promise<boolean> | boolean, said = () => "") => {
    for (const deadline = Date.now() + 40_000; ; await Bun.sleep(100)) {
      if (await Promise.resolve().then(ok).catch(() => false)) return;
      if (Date.now() > deadline) throw new Error(`never: ${what}\n${said()}`);
    }
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (windows) Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };
  // the words a document says, of whatever build
  const words = (text: string) => [...text.matchAll(/(?:page|data|ts|did):(?:<!-- -->)?([a-z]+)/g)].map((m) => m[1]!);
  const oneOf = (text: string) => {
    const said = new Set(words(text));
    if (said.size !== 1) throw new Error(`of ${[...said].join(" and ") || "no build"}: ${text.slice(-700)}`);
    return [...said][0]!;
  };
  const pidOf = (text: string) => Number(/data-pid="(\d+)"/.exec(text)![1]);
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const assets = (text: string) => [...new Set([...text.matchAll(/\/assets\/[\w.-]+\.(?:js|css)/g)].map((m) => m[0]))];

  beforeAll(async () => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-reload-"));
    write({ ...APP, "go.mod": readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "reloadlive") });
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    await run(["go", "mod", "tidy"]);
  }, 200_000);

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
    test(`no request fails and no document is of two builds, under load: ${processes} render process(es)`, async () => {
      await build("alpha");
      const app = await start({ BORGO_RENDER_PROCESSES: processes });
      const first = await get(app, "/");
      expect(oneOf(first.text)).toBe("alpha");
      const kept = oneOf((await get(app, "/kept")).text);
      expect(kept).toBe("alpha");
      expect((await get(app, "/kept")).headers.get("x-borgo-cache")).toBe("hit");

      let going = true;
      const failures: string[] = [];
      const seen = new Map<string, number>();
      const count = (of: string) => seen.set(of, (seen.get(of) ?? 0) + 1);
      const load = async (what: string, one: () => Promise<string>, after = 0) => {
        await Bun.sleep(after);
        while (going) {
          try {
            count(`${what} ${await one()}`);
          } catch (error) {
            failures.push(`${what}: ${(error as Error).message}`);
          }
        }
      };
      const good = async (path: string, init?: RequestInit) => {
        const res = await get(app, path, init);
        if (res.status !== 200) throw new Error(`${path} answered ${res.status} ${res.text.slice(0, 200)}`);
        return res.text;
      };
      const slowBody = () =>
        new ReadableStream<Uint8Array>({
          async start(to) {
            for (let i = 0; i < 6; i++) {
              to.enqueue(new Uint8Array(1_000));
              await Bun.sleep(120);
            }
            to.close();
          },
        });
      const form = { method: "POST", headers: { Origin: app.base, "Content-Type": "application/x-www-form-urlencoded" }, body: "a=1" };
      const clients = [
        // a document, and every file it names, which must be there and of its build
        ...[1, 2, 3].map(() =>
          load("/", async () => {
            const text = await good("/");
            const word = oneOf(text);
            for (const file of assets(text)) {
              const body = await good(file);
              if (file.endsWith(".css") && !body.includes(word)) throw new Error(`${file} of a ${word} page says ${body}`);
            }
            return word;
          }),
        ),
        load("/kept", async () => oneOf(await good("/kept"))),
        // three seconds each and begun apart: whenever the swap is, some are half way
        ...[0, 700, 1_400, 2_100].map((after) => load("/slow", async () => {
            const text = await good("/slow");
            if (words(text).length !== 2 || !text.includes("</html>")) throw new Error(`cut: ${text.slice(-200)}`);
            return oneOf(text);
          }, after),
        ),
        load("/act", async () => oneOf(await good("/act", form))),
        load("/api/word", async () => JSON.parse(await good("/api/word"))),
        ...[0, 1_500].map((after) => load("/api/slow", async () => JSON.parse(await good("/api/slow")), after)),
        load("/api/size", async () => ((await good("/api/size", { method: "POST", headers: { Origin: app.base, "Content-Type": "application/octet-stream" }, body: slowBody() })) === "6000 true" ? "whole" : "cut")),
        load("/away", async () => (await get(app, "/away")).headers.get("location")!.split("?")[1]!),
      ];
      // a stream and a socket that were open before, and are never cut
      const cut = new AbortController();
      let ticks = 0;
      let streamOver = false;
      const stream = await fetch(app.base + "/api/ticks", { signal: cut.signal });
      void (async () => {
        for await (const _ of stream.body!) ticks++;
      })().catch(() => {}).finally(() => (streamOver = true));

      const socket = new WebSocket(`${app.base.replace("http", "ws")}/ws?topics=news`, { headers: { Origin: app.base } } as never);
      let heard = 0;
      let closed = false;
      socket.onmessage = () => heard++;
      socket.onclose = () => (closed = true);
      const say = async () => {
        const n = heard;
        expect((await get(app, "/api/say", { method: "POST", headers: { Origin: app.base } })).text).toBe("ok");
        await until("the socket hears", () => heard > n);
      };
      await until("the socket opens", () => socket.readyState === WebSocket.OPEN);
      await say();

      await Bun.sleep(3_500);
      const built = await build("bravo");
      expect(built).toContain("borgo reload");
      // the build is on the disk, and the server is of the one before to the last file
      const between = await get(app, "/");
      expect(oneOf(between.text)).toBe("alpha");
      for (const file of assets(between.text)) expect([file, (await get(app, file)).status]).toEqual([file, 200]);
      const told = await reload();
      expect(told).toContain("serving build");
      // from the answer on, not one request that starts is of the old build
      const at = ticks;
      for (let i = 0; i < 30; i++) {
        expect(oneOf((await get(app, "/")).text)).toBe("bravo");
        expect(oneOf((await get(app, "/kept")).text)).toBe("bravo");
        expect((await get(app, "/away")).headers.get("location")).toContain("bravo");
        expect(JSON.parse((await get(app, "/api/word")).text)).toBe("bravo");
      }
      await Bun.sleep(4_500);
      going = false;
      await Promise.all(clients);
      expect(failures).toEqual([]);
      for (const what of ["/", "/kept", "/slow", "/act", "/api/word", "/api/slow", "/away"]) for (const word of ["alpha", "bravo"]) expect([what, word, (seen.get(`${what} ${word}`) ?? 0) > 0]).toEqual([what, word, true]);
      expect(seen.get("/api/size cut")).toBeUndefined();
      expect([streamOver, ticks > at + 10]).toEqual([false, true]);
      cut.abort();
      await say();
      expect(closed).toBe(false);
      socket.close();

      // the tab that was open: its files are there, and a purge reaches the new copy
      for (const file of assets(first.text)) expect([file, (await get(app, file)).status]).toEqual([file, 200]);
      const rendered = async () => /n<!-- -->(\d+)/.exec((await get(app, "/kept")).text)![1];
      const copy = await rendered();
      expect(await rendered()).toBe(copy);
      expect((await get(app, "/api/purge", { method: "POST", headers: { Origin: app.base } })).text).toBe("ok");
      expect(await rendered()).not.toBe(copy);
      // the saved copies are the new build's
      const id = JSON.parse(readFileSync(join(dir, ".borgo/build-output.json"), "utf8")).build as string;
      const cache = join(dir, ".borgo/cache/isr");
      if (existsSync(cache)) for (const name of readdirSync(cache).filter((n) => n.endsWith(".json"))) expect(readFileSync(join(cache, name), "utf8")).toContain(id);
      expect((await get(app, "/metrics")).text).toContain(`borgo_build_info{build="${id}"} 1`);

      // the third build takes the first one's files, and leaves the second's
      const second = assets((await get(app, "/")).text);
      const pids = new Set<number>();
      for (let i = 0; i < 20; i++) pids.add(pidOf((await get(app, "/")).text));
      const gone = assets(first.text).filter((file) => !second.includes(file));
      expect(gone.length).toBeGreaterThan(0);
      await build("charlie");
      await reload();
      await until("the processes of the build before end", () => ![...pids].some(alive));
      await build("delta");
      for (const file of gone) expect([file, (await get(app, file)).status]).toEqual([file, 404]);
      expect(oneOf((await get(app, "/")).text)).toBe("charlie");
      for (const file of assets((await get(app, "/")).text)) expect((await get(app, file)).status).toBe(200);
      // the processes of the last build are the app's as the first ones were: one that ends takes it down
      const render = pidOf((await get(app, "/")).text);
      expect(render).not.toBe(app.child.pid);
      process.kill(render, "SIGKILL");
      await app.child.exited;
      expect(app.said).toContain("a render process exited");
    });
  }

  test("whatever is wrong is said before anything moves, and the old build goes on", async () => {
    const extra = join(dir, "pages/extra.tsx");
    await build("alpha");
    const app = await start();
    const pid = async () => pidOf((await get(app, "/")).text);
    const server = await pid();
    const still = async (told: string, why: string) => {
      const lines = told.split("\n").filter((line) => line.includes("·") || line.includes("- "));
      expect([told.includes(why), lines.length]).toEqual([true, 1]);
      expect(told).toContain("not reloaded");
      expect(oneOf((await get(app, "/")).text)).toBe("alpha");
      expect(await pid()).toBe(server);
    };
    expect(await reload()).toContain("is being served already");
    // the two addresses of a reload are no addresses of the public port, and nothing without the key
    for (const path of ["/__borgo/reload", "/__borgo/prove"]) {
      for (const init of [{}, { method: "POST", headers: { Origin: app.base, "X-Borgo-Internal": "x", "X-Borgo-Prove": "0".repeat(32) }, body: "{}" }]) expect([path, (await get(app, path, init)).status]).toEqual([path, 404]);
    }
    expect((await fetch(app.api + "/__borgo/reload", { method: "POST", body: "{}" })).status).toBe(403);

    // incomplete: a file of the build is gone; and a build that is not over
    await build("bravo");
    const inventory = join(dir, ".borgo/build-output.json");
    const chunk = Object.values(JSON.parse(readFileSync(inventory, "utf8")).entries as Record<string, string>).find((name) => name.startsWith("client-"))!;
    const at = join(dir, "public/assets", chunk);
    const bytes = readFileSync(at);
    rmSync(at);
    await still(await reload(true), "is missing");
    writeFileSync(at, bytes);
    const mark = join(dir, ".borgo/build-running/7");
    writeFileSync(mark, "1");
    await still(await reload(true), "a borgo build is running");
    rmSync(mark);

    // built, and it throws when it is imported
    writeFileSync(extra, `throw new Error("no such table");\nexport default () => null;\n`);
    await build("bravo");
    await still(await reload(true), "the new pages do not start: no such table");
    rmSync(extra);

    // a route of api/*.ts more: the Go binary is another
    const routes = readFileSync(join(dir, "api/live.ts"), "utf8");
    writeFileSync(join(dir, "api/live.ts"), routes + `export const more = route("GET /api/more", { handler: () => 1 });\n`);
    await build("bravo");
    await still(await reload(true), "restart borgo start");
    // Go alone changed: the same bridge, another program
    writeFileSync(join(dir, "api/live.ts"), routes);
    const go = readFileSync(join(dir, "api/api.go"), "utf8");
    writeFileSync(join(dir, "api/api.go"), go.replace(`"ok"`, `"done"`));
    await build("bravo");
    await still(await reload(true), "is not the program that is running");
    writeFileSync(join(dir, "api/api.go"), go);

    // and with all of that put right, the same server takes it. Two orders at once: one is told no
    await build("bravo");
    const [one, two] = await Promise.all([0, 1].map(() => reload().catch(String)));
    expect([one!, two!].filter((told) => told.includes("another reload is under way")).length).toBe(1);
    expect([one!, two!].filter((told) => told.includes("serving build")).length).toBe(1);
    expect(oneOf((await get(app, "/")).text)).toBe("bravo");

    // the server killed in the middle of the next one, while the new pages are
    // being imported: nothing of either is left, and the app starts
    const born = join(dir, "importing");
    writeFileSync(extra, `import { appendFileSync } from "node:fs";
if (process.argv[1]?.includes("render-process")) {
  appendFileSync("importing", process.pid + "\\n");
  await Bun.sleep(8_000);
}
export const hydrate = false;
export default () => null;
`);
    await build("charlie");
    const going = reload(true);
    await until("the new process is importing", () => existsSync(born));
    app.child.kill("SIGKILL");
    await app.child.exited;
    expect(await going).toContain("without an answer");
    await until("the new process ends too", () => readFileSync(born, "utf8").trim().split("\n").every((pid) => !alive(Number(pid))));
    rmSync(extra);
    await build("charlie");
    await until("the port is free", async () => !(await get(app, "/").then(() => true, () => false)));
    const again = await start();
    expect(oneOf((await get(again, "/")).text)).toBe("charlie");
    await stop(again.child);
    expect(await reload(true)).toContain("no borgo start is serving this folder");
  });

  const bornHere = () => (existsSync(join(dir, "born")) ? readFileSync(join(dir, "born"), "utf8").trim().split("\n").map(Number) : []);
  // an order from this process: the command's own start is not to be timed
  const ordered = async (heard: (line: string) => void = () => {}) => {
    const was = process.cwd();
    process.chdir(dir);
    try {
      return await sendOrder(heard);
    } finally {
      process.chdir(was);
    }
  };

  // Windows has no signal that asks a process to end
  for (const [who, before] of [["borgo start itself", 0], ["a process beside it", 1]] as const) {
    test.skipIf(windows)(`a stop while ${who} is finishing a page of the build before: it comes whole`, async () => {
      await build("alpha");
      const app = await start({ BORGO_SHUTDOWN_TIMEOUT: "20s" });
      if (before) {
        await build("bravo");
        await reload();
      }
      const word = before ? "bravo" : "alpha";
      await build("charlie");
      const res = await fetch(`${app.base}/long`, { signal: AbortSignal.timeout(30_000) });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = decoder.decode((await reader.read()).value, { stream: true });
      expect(await reload()).toContain("serving build");
      app.child.kill("SIGTERM");
      for (let part = await reader.read(); !part.done; part = await reader.read()) text += decoder.decode(part.value, { stream: true });
      expect([words(text), text.includes("</html>")]).toEqual([[word, word], true]);
      expect(pidOf(text) === app.child.pid).toBe(!before);
      expect(await app.child.exited).toBe(0);
      await until("no render process is left", () => !bornHere().some(alive));
    }, 180_000);
  }

  test("callers that say nothing and keep their side open do not keep an order out", async () => {
    await build("alpha");
    const app = await start();
    await build("bravo");
    const was = process.cwd();
    process.chdir(dir);
    const silent = await Promise.all(Array.from({ length: 8 }, () => Bun.connect({ unix: ".borgo/control/reload.sock", allowHalfOpen: true, socket: { data() {}, end() {}, error() {} } } as never) as Promise<{ terminate(): void }>)).finally(() => process.chdir(was));
    await Bun.sleep(6_000);
    expect(await reload()).toContain("serving build");
    for (const socket of silent) socket.terminate();
    await stop(app.child);
  }, 120_000);

  test("borgo start killed at any moment of a reload leaves no process, and a socket the next one takes over", async () => {
    await build("alpha");
    // one that was seen to end is not asked about again: windows gives its number to another program
    let ended = 0;
    const living = () => bornHere().slice(ended).filter(alive);
    for (let i = 0; i < 20; i++) {
      const app = await start();
      // the socket of the one that was killed is there from the first moment
      let told = "";
      await until("the socket answers", async () => ordered((line) => (told = line)), () => app.said);
      expect(told).toContain("is being served already");
      await build(i % 2 ? "alpha" : "bravo");
      const order = ordered().catch(() => null);
      await Bun.sleep(i * 21);
      app.child.kill("SIGKILL");
      await app.child.exited;
      await order;
      for (const deadline = Date.now() + 30_000; living().length && Date.now() < deadline; ) await Bun.sleep(50);
      const born = bornHere().length;
      expect([i, living()]).toEqual([i, []]);
      ended = born;
    }
    await Bun.sleep(5_000);
    expect(bornHere().length).toBeGreaterThan(5);
    expect(living()).toEqual([]);
  }, 900_000);

  // Three users: a server, whoever builds, and the group they share. It takes
  // root to be all of them, and setpriv
  const root = process.platform === "linux" && process.getuid?.() === 0 && !!Bun.which("setpriv");
  test.skipIf(!root)("a build of another user leaves the files of the server that is running", async () => {
    const [server, builder, group] = [23_901, 23_902, 23_900];
    const home = mkdtempSync(join(repo, "examples/tasks/borgo-reload-home-"));
    chmodSync(home, 0o777);
    const as = (uid: number, umask: string, command: string[]) => ["setpriv", `--reuid=${uid}`, `--regid=${group}`, "--clear-groups", "sh", "-c", `umask ${umask}; exec "$@"`, "sh", ...command];
    const share = (path: string, owner: number, mode: number) => {
      chownSync(path, owner, group);
      const info = lstatSync(path);
      if (!info.isDirectory()) return chmodSync(path, (mode & 0o666) | (info.mode & 0o111));
      chmodSync(path, mode);
      for (const name of readdirSync(path)) share(join(path, name), owner, mode);
    };
    // the assets alone: the Go side of a build is not what is asked here
    const rebuild = (word: string) => (write(of(word)), run(as(builder, "0002", ["env", `HOME=${home}`, process.execPath, "-e", `import { buildAssets } from ${JSON.stringify(join(repo, "packages/borgo/src/build.ts"))}; await buildAssets(false); process.exit(0)`])));
    const startAs = async (owner: number, mode: number, up: (app: App) => boolean) => {
      rmSync(join(dir, ".borgo/served.json"), { force: true });
      rmSync(join(dir, ".borgo/control"), { recursive: true, force: true });
      share(dir, builder, 0o755);
      for (const path of [".borgo", "public"]) share(join(dir, path), owner, mode);
      const [port, apiPort] = await freePorts(2);
      const child = Bun.spawn(as(server, "0077", [process.execPath, CLI, "start"]), { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), HOME: home }), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
      running.push(child);
      const app: App = { child, said: "", base: `http://127.0.0.1:${port}`, api: "" };
      for (const stream of [child.stdout, child.stderr]) void (async () => {
        for await (const chunk of stream) app.said += new TextDecoder().decode(chunk);
      })();
      await until("ready, as another user (the repository and bun have to be readable by everybody)", async () => (await get(app, "/readyz")).status === 200 && up(app), () => app.said);
      return app;
    };
    try {
      await build("alpha");
      const record = join(dir, ".borgo/served.json");
      const app = await startAs(builder, 0o775, () => existsSync(record));
      expect([lstatSync(record).uid, lstatSync(record).mode & 0o777]).toEqual([server, 0o644]);
      const live = assets((await get(app, "/")).text);
      const whole = async () => {
        expect(live.length).toBeGreaterThan(1);
        for (const file of live) expect([file, (await get(app, file)).status]).toEqual([file, 200]);
      };
      await rebuild("bravo");
      await rebuild("charlie");
      await whole();
      // a record that is there and cannot be read
      chmodSync(record, 0o600);
      expect(await rebuild("delta")).toContain("does not say which build is being served");
      await whole();
      await stop(app.child);

      // the server may not write in .borgo: it serves, and says what that costs.
      // No build can know of it, so nothing is asked of the files here
      await build("alpha");
      const mute = await startAs(builder, 0o755, (app) => app.said.includes("borgo reload will not find this server"));
      expect(mute.said).toContain("served.json could not be written");
      expect(oneOf((await get(mute, "/")).text)).toBe("alpha");
      await stop(mute.child);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  // the link is refused on Windows by itself: link.ts
  test.skipIf(windows)("the halves apart say why not", async () => {
    const link = join(dir, "link");
    mkdirSync(link, { recursive: true, mode: 0o700 });
    const child = Bun.spawn([process.execPath, CLI, "start", "--render"], { cwd: dir, env: env({ BORGO_LINK_DIR: link, BORGO_INTERNAL_KEY: "k".repeat(40) }), stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
    running.push(child);
    let told = "";
    let said = "";
    void (async () => {
      for await (const chunk of child.stderr) said += new TextDecoder().decode(chunk);
    })();
    await until("an answer", async () => (told = await reload(true)).includes("not reloaded"), () => `${told}\n${said}`);
    expect(told).toContain("two commands here, joined by BORGO_LINK_DIR");
    await stop(child);
  });
});

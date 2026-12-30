// borgo dev --intarsio, asked over http: what a visitor is given, and what the app did, while react-dom draws each
// page a second time in a process of its own (src/second-drawing.ts)
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canServe, removeApp, writeApp } from "./served-app";
import { freePorts } from "../src/util";

const CLI = join(import.meta.dir, "../src/cli.ts");
setDefaultTimeout(60_000);

const server = "export const hydrate = false;\n";
// (Intarsio draws one that is whole when it leaves: a part that comes later is react-dom's, on a server page)
const page = (component: string, more = "", inside = "<P />") => `import { Suspense, use } from "react";\nimport * as shared from "../lib/shared";\n${server}${more}${component}\nexport default () => <main>${inside}</main>;\n`;
const late = '<Suspense fallback="wait"><P /></Suspense>';
const FILES = {
  "package.json": '{"name":"second-drawing","private":true,"type":"module"}',
  "api/api.go": `package api

import (
	"fmt"
	"io"
	"net/http"
	"sync/atomic"
	"time"
)

var version, open atomic.Int64

//borgo:route GET /api/version
func readVersion(w http.ResponseWriter, r *http.Request) { fmt.Fprintf(w, "v%d", version.Load()) }

//borgo:route POST /api/version
func writeVersion(w http.ResponseWriter, r *http.Request) { fmt.Fprintf(w, "v%d", version.Add(1)) }

//borgo:route POST /api/batch
func batch(w http.ResponseWriter, r *http.Request) { io.Copy(w, r.Body) }

// one that goes on for as long as somebody reads
//
//borgo:route GET /api/feed
func feed(w http.ResponseWriter, r *http.Request) {
	open.Add(1)
	defer open.Add(-1)
	for r.Context().Err() == nil {
		if _, err := w.Write(make([]byte, 16384)); err != nil {
			return
		}
		w.(http.Flusher).Flush()
		time.Sleep(5 * time.Millisecond)
	}
}

//borgo:route GET /api/open
func howMany(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, open.Load()) }
`,
  "lib/shared.ts": `import { cache } from "borgo-framework/cache";
import { appendFileSync } from "node:fs";
export const api = "http://127.0.0.1:" + process.env.PORT + "/api";
export const text = (path: string, init?: RequestInit) => fetch(api + path, init).then((r) => r.text());
export const log = (line: string) => appendFileSync("drawn.log", line + "\\n");
let n = 0;
export const mine = cache(() => ({ n: ++n }));
let waiting: ((v: string) => void)[] = [];
export const row = () => ({ then: (ok: (v: string) => void) => void waiting.push(ok) });
export const flush = () => { const w = waiting; waiting = []; w.forEach((ok) => ok("row")); };
let turn: any[] = [];
export const load = (id: string) => new Promise<string>((ok, no) => {
  turn.push({ id, ok, no });
  if (turn.length === 1) setTimeout(async () => {
    const all = turn; turn = [];
    try { const t = await text("/batch", { method: "POST", body: all.map((m) => m.id).join() }); all.forEach((m) => m.ok(t)); } catch (e) { all.forEach((m) => m.no(e)); }
  }, 150);
});
let at = 0, value: string | null = null, flying: Promise<string> | null = null;
export const settings = () => value !== null && Date.now() - at < 30 ? Promise.resolve(value) : (flying ??= text("/version").then((t) => (value = t, at = Date.now(), t)).finally(() => (flying = null)));
let list: Promise<string> | null = null;
export const getList = () => (list ??= text("/version"));
export const drop = () => (list = null);
export const byReact = () => Boolean(new Error().stack?.includes("react-dom"));
`,
  "pages/index.tsx": "export default () => <main><p>home</p></main>;\n",
  "pages/a.tsx": page('const P = () => { const me = shared.mine().n; shared.log("a " + me); shared.flush(); return <p>{me}</p>; };'),
  "pages/b.tsx": page("const Me = () => <b>{shared.mine().n}</b>;\nconst Late = ({ t }: any) => { use(t); return <Me />; };", "export const action = async () => ({ row: 1 });\n", late.replace("<P />", "<Late t={shared.row()} />")),
  "pages/batch.tsx": page('const P = async () => <p>{await shared.load("A")}</p>;'),
  "pages/joins.tsx": page('const P = async () => <p>{await shared.load("B")}</p>;', "export const action = async () => ({ x: 1 });\n", late),
  "pages/flying.tsx": page("const P = async () => <p>{await shared.settings()}</p>;"),
  "pages/list.tsx": page("const P = async () => <p>{await shared.getList()}</p>;"),
  "pages/drop.tsx": page("const P = () => <p>dropped</p>;", 'export const action = async () => { await shared.text("/version", { method: "POST" }); shared.drop(); return {}; };\n'),
  "pages/cancels.tsx": page('const P = async () => { const res = await fetch(shared.api + "/feed"); await res.body!.cancel(); return <p>{res.status}</p>; };'),
  "pages/head.tsx": page('const P = async () => { const r = (await fetch(shared.api + "/feed")).body!.getReader(); const { value } = await r.read(); await r.cancel(); return <p>{String(value!.byteLength > 0)}</p>; };'),
  "pages/writes.tsx": page('const P = () => (shared.log("writes"), <p>written</p>);'),
  "pages/turns.tsx": page('const P = () => { while (shared.byReact()); return <p>round</p>; };'),
  "pages/escape.tsx": page('const P = () => <i dangerouslySetInnerHTML={{ __html: `<x\\u001b[2J>${shared.byReact()}</x\\u001b[2J>` }} />;'),
  "pages/keys.tsx": page('const P = () => <ul>{["a", "b"].map((x) => <li>{x}</li>)}</ul>;'),
};

describe.skipIf(!canServe)("borgo dev --intarsio, while the pages are drawn a second time", () => {
  let app: Awaited<ReturnType<typeof writeApp>>;
  let proc: ReturnType<typeof Bun.spawn>;
  let base = "";
  const said = () => ["out", "err"].map((file) => (existsSync(join(app.dir, `dev.${file}`)) ? readFileSync(join(app.dir, `dev.${file}`), "utf8") : "")).join("\n");
  const drawn = (what: string) => (existsSync(join(app.dir, "drawn.log")) ? readFileSync(join(app.dir, "drawn.log"), "utf8") : "").split("\n").filter((line) => line.startsWith(what)).map((line) => line.slice(what.length + 1));
  // what is in <main> once every part has come
  const ask = async (path: string, method = "GET"): Promise<string> => {
    try {
      const res = await fetch(base + path, { method, ...(method === "POST" ? { headers: { Origin: base, "Content-Type": "application/x-www-form-urlencoded" }, body: "" } : {}), signal: AbortSignal.timeout(6_000) });
      const html = (await res.text()).replaceAll("<!-- -->", "");
      return /<(p|b|i)>(.*?)<\/\1>/s.exec(html.slice(html.indexOf("<main")))?.[2] ?? html.slice(html.indexOf("<main"), html.indexOf("<main") + 300);
    } catch (error) {
      return `no answer: ${error instanceof Error ? error.message : error}`;
    }
  };
  // a page's second drawing is over, whatever came of it
  const over = async (path: string) => {
    const token = /__BORGO_DEV__="([0-9a-f]+)"/.exec(await (await fetch(base + "/")).text())![1]!;
    return (await fetch(`${base}/__borgo/dev/compare.json?page=${encodeURIComponent(path)}`, { headers: { "X-Borgo-Dev": token } })).status;
  };

  beforeAll(async () => {
    app = await writeApp(FILES, { NODE_ENV: undefined, BORGO_ENGINE: undefined, BORGO_NAVIGATION: undefined, BORGO_SSR_STATIC: undefined, BORGO_DEV_COMPARE: undefined });
    await app.run(["go", "mod", "tidy"], 120_000);
    const [port, api, render] = await freePorts(3);
    base = `http://127.0.0.1:${port}`;
    proc = Bun.spawn([process.execPath, CLI, "dev", "--intarsio"], { cwd: app.dir, env: { ...app.env, PORT: String(port), API_PORT: String(api), BORGO_RENDER_PORT: String(render), NO_COLOR: "1", BORGO_HOST: "127.0.0.1" }, stdin: "ignore", stdout: Bun.file(join(app.dir, "dev.out")), stderr: Bun.file(join(app.dir, "dev.err")), windowsHide: true });
    for (const until = Date.now() + 60_000; (await ask("/")) !== "home"; await Bun.sleep(300)) {
      if (Date.now() > until || proc.exitCode !== null) throw new Error(`borgo dev did not answer\n${said()}`);
    }
    expect(await over("/")).toBe(204);
  }, 260_000);
  afterAll(async () => {
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
    else proc.kill("SIGINT");
    await Promise.race([proc.exited, Bun.sleep(10_000)]);
    await removeApp(app.dir);
  }, 60_000);

  test("react-dom's warnings are said, with the line", async () => {
    await ask("/keys");
    expect(await over("/keys")).toBe(204);
    expect(said()).toMatch(/unique "key" prop[^]*? {4}at pages\/keys\.tsx:\d+/);
  });

  test("what cache() answered in one page is in no other's answer", async () => {
    await ask("/a");
    const b = ask("/b", "POST");
    await Bun.sleep(1_000);
    await ask("/a");
    expect(await b).toMatch(/^\d+$/);
    expect(drawn("a")).not.toContain(await b);
    expect(drawn("a").length).toBe(2);
  });

  test("a call that is shared by a module is answered for the next page", async () => {
    for (let i = 0; i < 3; i++) {
      // (the second one finds the value there, and asks for nothing)
      for (let twice = 0; twice < 2; twice++) expect(await ask("/flying")).toMatch(/^v\d+$/);
      await over("/flying");
      await Bun.sleep(50);
    }
  });

  test("a batch a visitor joins, and one an action's answer waits for, are sent", async () => {
    await ask("/batch");
    for (const [wait, method] of [[100, "GET"], [150, "GET"], [130, "POST"], [180, "POST"]] as const) {
      await ask("/batch");
      await Bun.sleep(wait);
      expect(await ask("/joins", method)).toMatch(/^B(,B)*$/);
    }
  });

  test("a value the app dropped after a write is not put back", async () => {
    const before = await ask("/list");
    expect(await ask("/drop", "POST")).toBe("dropped");
    await over("/list");
    await Bun.sleep(300);
    const after = await ask("/list");
    expect([before, after].map((v) => Number(v.slice(1)))).toEqual([expect.any(Number), Number(before.slice(1)) + 1]);
  });

  test("a page that lets go of an answer still arriving does not wait for its end, nor is it read on", async () => {
    expect(await ask("/cancels")).toBe("200");
    expect(await ask("/head")).toBe("true");
    await Bun.sleep(500);
    expect(await (await fetch(`${base}/api/open`)).text()).toBe("0");
  });

  test("what a component writes by itself is written once", async () => {
    expect(await ask("/writes")).toBe("written");
    await over("/writes");
    expect(drawn("writes").length).toBe(1);
  });

  test("a drawing that never gives the thread back holds up no page, and the next page has its own", async () => {
    expect(await ask("/turns")).toBe("round");
    await Bun.sleep(300);
    const began = performance.now();
    expect(await ask("/writes")).toBe("written");
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(await over("/turns")).toBe(204);
    await ask("/escape");
    expect(await over("/escape")).toBe(200);
  });

  test("no control character of a page's reaches the terminal", () => {
    expect(said()).toContain("Intarsio does not draw main > i > x?[2j as react-dom does");
    expect(said()).not.toMatch(/\u001b/);
  });
});

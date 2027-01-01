// can, canEach and denied as borgo hands them over, in a whole app: two
// visitors at once, and what one waits for gone on with by the other's
// request, by a callback that has no await too. By borgo's renderer, by
// react-dom/server and under borgo dev. The mistakes a promise invites are
// permission-calls.test.ts, the scope itself permissions.test.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts, startEnv } from "../src/util";
import { until } from "./patience";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(90_000);

const PARTS = `import { batch, flush, held, called, stays } from "../lib/shared";\n`;
// a server page whose component is Part, and one that shows what its loader says
const drawn = (part: string, more = "") => `import { usePermissions } from "borgo-framework/permissions";\nimport * as React from "react";\n${PARTS}${more}\nexport const hydrate = false;\nconst Part = async () => { ${part} };\nexport default () => <main><Part /></main>;\n`;
const loads = (loader: string, more = "") => `${PARTS}${more}\nexport const hydrate = false;\nexport const loader = async ({ can, canEach, denied, api }) => { ${loader} };\nexport default ({ said }) => <main>{said}</main>;\n`;
const APP: Record<string, string> = {
  "package.json": `{"name":"given-permissions","private":true,"type":"module"}`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }),
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "givenpermissions/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

var OpenAdmin = borgo.NewAction("admin.open")
var AskStore = borgo.NewAction("store.ask")
var ReadDoc = borgo.NewActionOn("doc.read")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	u, ok := borgo.SubjectAs[User](who)
	switch action {
	case OpenAdmin:
		return ok && u.Name == "ada", nil
	case ReadDoc:
		return ok && strings.HasPrefix(resource, u.Name), nil
	}
	return false, errors.New("the store is down")
}

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}

//borgo:route GET /api/go-may
func goMay(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, borgo.Can(r, OpenAdmin)) }

//borgo:route DELETE /api/session
func logout(w http.ResponseWriter, r *http.Request) {
	borgo.ClearSession(w)
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "api/may.ts": `import { route } from "borgo-framework/server";
import { batch, held } from "../lib/shared";
export const may = route("GET /api/may", { handler: async ({ can, canEach }) => [await can("admin.open"), ...(await canEach("doc.read", ["ada1", "bob1"]))] });
export const later = route("GET /api/may-later", { handler: ({ can }) => new Promise<boolean>((done) => batch().then(() => done(can("admin.open")))) });
export const holds = route("GET /api/may-hold", { handler: ({ can }) => { held.can = can as never; return can("admin.open"); } });
export const down = route("GET /api/may-down", { handler: ({ can }) => can("store.ask") });
`,
  "lib/shared.ts": `let waiting: (() => void)[] = [];
export const batch = () => ({ then(ok: (row: string) => void) { waiting.push(() => ok("row")); } });
export const flush = () => { const all = waiting; waiting = []; for (const one of all) one(); };
type Can = (action: string) => Promise<boolean>;
export const held: { can?: Can; kept?: Can; page?: Can; first?: boolean; drawn?: number; leave?: () => void } = {};
export const stays = () => new Promise<void>((done) => { held.leave = done; });
// a plain callback, with no await: whoever flushes the batch runs it
export const called = <T,>(ask: () => Promise<T>) => new Promise<T>((done, no) => batch().then(() => ask().then(done, no)));
`,
  "lib/kept.tsx": `import { keep } from "borgo-framework/keep";
import { usePermissions } from "borgo-framework/permissions";
import { called, flush, held } from "./shared";
const Inside = async () => { const { can } = usePermissions(); return <i>{String(await can("admin.open"))}</i>; };
export const Kept = keep("given", { revalidate: 3600, can: ["admin.open"] }, async (_: object, { can }) => <p>{String(await can("admin.open"))} <Inside /></p>);
// what a module keeps of the visitor a copy was drawn for, and what a copy is made with that is another's
export const Stash = keep("stash", { revalidate: 3600, can: ["admin.open"] }, async (_: object, { can }) => { held.kept = can as never; return <p>{String(await can("admin.open"))}</p>; });
const uses = (name: string, ask: () => Promise<unknown>) => keep(name, { revalidate: 3600 }, async () => <p>{String(await ask())}</p>);
export const Uses = uses("uses", () => held.page!("admin.open"));
export const UsesFirst = uses("uses.first", () => held.page!("admin.open"));
export const UsesCaught = uses("uses.caught", () => held.page!("admin.open").catch(() => "caught"));
export const UsesCalled = uses("uses.called", () => called(() => held.page!("admin.open")));
export const Counted = keep("counted", { revalidate: 3600 }, async () => { await new Promise((done) => setTimeout(done, 600)); return <p>{held.drawn = (held.drawn ?? 0) + 1}</p>; });
// how often each copy was drawn: what a cache that works says once
const times: Record<string, number> = {};
export const draws = () => Object.values(times).reduce((a, b) => a + b, 0);
export const Slow = keep("slow", { revalidate: 3600 }, async ({ q }: { q: string }) => { await new Promise((done) => setTimeout(done, 80)); return <p>{times[q] = (times[q] ?? 0) + 1}</p>; });
let flushed = 0;
export const Flusher = keep("flusher", { revalidate: 3600 }, async (_: { q: string }) => { flush(); await new Promise((done) => setTimeout(done, 5)); return <p>{++flushed}</p>; });
export const Undeclared = keep("undeclared", { revalidate: 3600 }, async () => <p><Inside /></p>);
`,
  "pages/index.tsx": drawn(`const { can, canEach } = usePermissions(); return <b>{String(await can("admin.open"))} {(await canEach("doc.read", ["ada1", "bob1"])).join(" ")}</b>;`),
  "pages/flush.tsx": drawn(`await new Promise((done) => setTimeout(done, 5)); flush(); const { can } = { can: null }; return <b>flushed</b>;`),
  "pages/hook.tsx": drawn(`const { can } = usePermissions(); await batch(); return <b>{String(await can("admin.open"))}</b>;`),
  "pages/called.tsx": drawn(`const { can, denied } = usePermissions(); const [a, no] = await Promise.all([called(() => can("admin.open")), called(() => denied("admin.open"))]); return <b>{String(a)} {String(no?.status ?? null)}</b>;`),
  // in what react takes up again, after a part that waited
  "pages/resumed.tsx": drawn(`return <Row><Asks /></Row>;`, `const Row = ({ children }) => <>{React.use(batch())}{children}</>;\nconst Asks = async () => { const { can } = usePermissions(); return <b>{String(await can("admin.open"))}</b>; };`),
  "pages/late.tsx": drawn(`await new Promise((done) => setTimeout(done, 5)); let said = "answered"; try { usePermissions(); } catch (error) { said = error.message; } return <b>{said.split(":")[0]}</b>;`),
  "pages/own.tsx": drawn(
    `const { can } = usePermissions(); const text = async (made) => new Response(await made).text(); const why = (error) => /outside|cannot be told whose/.exec(error.message)?.[0] ?? error.message;
     let sync = ""; try { sync = renderToString(<Sync />); } catch (error) { sync = why(error); }
     return <b>{sync}, {await text(renderToReadableStream(<Asks />, { onError() {} })).catch(why)}, {await text(prerender(<Asks />, { onError() {} }).then((one) => one.prelude)).catch(why)}, {(await text(renderToReadableStream(<Given can={can} />))).replace(/<[^>]*>/g, "")}</b>;`,
    `import { renderToString } from "react-dom/server";\nimport { renderToReadableStream } from "react-dom/server.edge";\nimport { prerender } from "react-dom/static";\nconst Sync = () => { usePermissions(); return "asked"; };\nconst Asks = async () => { const { can } = usePermissions(); return String(await can("admin.open")); };\nconst Given = async ({ can }) => { await batch(); return String(await can("admin.open")); };`,
  ),
  "pages/loaded.tsx": loads(`const [a, no, each] = await Promise.all([called(() => can("admin.open")), called(() => denied("admin.open")), called(() => canEach("doc.read", ["ada1", "bob1"]))]); return { said: [a, no?.status ?? null, ...each].join(" ") };`),
  "pages/holds.tsx": loads(`held.can = can; return { said: String(await can("admin.open")) };`),
  "pages/held.tsx": loads(`return { said: String(await held.can("admin.open")) };`),
  "pages/copy.tsx": loads(`return { said: String(await can("admin.open")) };`, `export const revalidate = 3600;`),
  "pages/copied.tsx": drawn(`const { can } = usePermissions(); return <b>{String(await can("admin.open"))}</b>;`, `export const revalidate = 3600;`),
  "pages/kept.tsx": drawn(`return <Kept />;`, `import { Kept } from "../lib/kept";`),
  "pages/undeclared.tsx": drawn(`return <Undeclared />;`, `import { Undeclared } from "../lib/kept";`),
  "pages/counted.tsx": drawn(`return <Counted />;`, `import { Counted } from "../lib/kept";`),
  "pages/slow-copy.tsx": `import { Slow } from "../lib/kept";\nexport const hydrate = false;\nexport const loader = ({ request }) => ({ q: new URL(request.url).searchParams.get("q") });\nexport default ({ q }) => <main><Slow q={q} /></main>;\n`,
  "pages/draws.tsx": loads(`return { said: String(draws()) };`, `import { draws } from "../lib/kept";`),
  "pages/flusher.tsx": `import { Flusher } from "../lib/kept";\nexport const hydrate = false;\nexport const loader = ({ request }) => ({ q: new URL(request.url).searchParams.get("q") });\nexport default ({ q }) => <main><Flusher q={q} /></main>;\n`,
  // correct pages: an e-mail drawn with the can it was given, and a batch
  "pages/mail.tsx": loads(`return { said: (await new Response(await renderToReadableStream(<Mail can={can} />)).text()).replace(/<[^>]*>/g, "") };`, `import { renderToReadableStream } from "react-dom/server.edge";\nconst Mail = async ({ can }) => { await new Promise((done) => setTimeout(done, 1)); return <i>{String(await can("admin.open"))}</i>; };`),
  "pages/batched.tsx": loads(`return { said: String(await called(() => can("admin.open"))) };`),
  "pages/batched-again.tsx": loads(`held.first = await can("admin.open"); return { said: String(await called(() => can("admin.open"))) };`),
  "pages/stash.tsx": drawn(`return <Stash />;`, `import { Stash } from "../lib/kept";`),
  "pages/use-kept.tsx": loads(`return { said: String(await held.kept("admin.open")) };`),
  "pages/stays.tsx": drawn(`const { can } = usePermissions(); held.page = can; held.first = await can("admin.open"); await stays(); return <b>left</b>;`),
  "pages/stays-first.tsx": drawn(`const { can } = usePermissions(); held.page = can; await stays(); return <b>left</b>;`),
  "pages/leave.tsx": loads(`held.leave(); return { said: "ok" };`),
  ...Object.fromEntries(["Uses", "UsesFirst", "UsesCaught", "UsesCalled"].map((name) => [`pages/${name}.tsx`, drawn(`return <Kept />;`, `import { ${name} as Kept } from "../lib/kept";`)])),
  "pages/uses-shared.tsx": loads(`return { said: String(await held.page("admin.open")) };`, `export const revalidate = 3600;`),
  "pages/slow.tsx": loads(`held.page = can; held.first = await can("admin.open"); await new Promise((done) => setTimeout(done, 20_000)); return { said: "slow" };`),
  "pages/use-page.tsx": loads(`return { said: String(await held.page("admin.open")) };`),
  "pages/routed.tsx": loads(`return { said: (await api("GET /api/may")).join(" ") };`),
  "pages/guarded.tsx": `${loads(`return { said: "in" };`)}export const guard = async ({ denied }) => (await called(() => denied("admin.open"))) ?? undefined;\n`,
  // what was a yes before the session went is a no after, to who holds the can of before
  "pages/leaves.tsx": `${loads(`return { said: "here" };`)}export const action = async ({ can, api }) => { const before = await can("admin.open"); await api("DELETE /api/session"); return new Response([before, await can("admin.open")].join(" ")); };\n`,
};

describe.skipIf(!able)("a permission is asked about the visitor it was handed over for", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, ...startEnv(process.env) };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER", "BORGO_SSR", "BORGO_ENGINE", "BORGO_INTERNAL_KEY"]) delete all[name];
    return { ...all, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_RENDER_PROCESSES: "1", BORGO_CSRF: "0", SESSION_SECRET: "given-permissions-0123456789abcdef", NO_COLOR: "1", ...more };
  };
  const run = (args: string[]) => {
    const done = Bun.spawnSync(args, { cwd: dir, env: env({ BORGO_ENGINE: "2" }), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
    if (done.exitCode !== 0) throw new Error(`${args.join(" ")} failed:\n${done.stdout}\n${done.stderr}`);
  };
  const stop = async (child: import("bun").Subprocess) => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGINT");
    await child.exited;
  };

  const make = (files: Record<string, string>) => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-given-permissions-"));
    const mod = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "givenpermissions");
    for (const [path, body] of Object.entries({ ...files, "go.mod": mod })) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    copyFileSync(join(repo, "go.sum"), join(dir, "go.sum"));
    run(["go", "mod", "tidy"]);
  };
  const remove = async () => {
    for (let i = 0; dir && existsSync(dir) && i < 40; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await Bun.sleep(250);
      }
    }
  };
  beforeAll(() => {
    make(APP);
    run([process.execPath, CLI, "build"]);
  }, 300_000);
  afterAll(async () => {
    for (const child of running) await stop(child);
    await remove();
  }, 60_000);

  for (const [who, command, more] of [["borgo's renderer", "start", { BORGO_ENGINE: "2" }], ["react-dom/server", "start", { BORGO_ENGINE: "2", BORGO_SSR: "react" }], ["borgo dev", "dev", { BORGO_ENGINE: "2", NODE_ENV: "development" }]] as const) {
    describe(who, () => {
      let port = 0;
      let [ada, bob] = ["", ""];
      const get = (path: string, cookie = "", method = "GET", headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...headers, ...(cookie ? { cookie } : {}) }, signal: AbortSignal.timeout(20_000) });
      const main = async (path: string, cookie = "") => {
        const text = (await (await get(path, cookie)).text()).replaceAll("<!-- -->", "");
        return /<main>(.*)<\/main>/s.exec(text)?.[1]!.replace(/^<b>(.*)<\/b>$/s, "$1") ?? text.slice(0, 400);
      };
      const signIn = async (name: string) => (await get(`/api/login/${name}`, "", "POST")).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
      // bob waits and ada's request goes on with him, and the other way round
      const crossed = async (ask: (cookie: string) => Promise<unknown>) => {
        const said = [];
        for (const [waits, settles] of [[bob, ada], [ada, bob]] as const) {
          const asked = ask(waits);
          await Bun.sleep(250);
          // (one that waits twice)
          for (let i = 0; i < 3; i++) await main("/flush", settles);
          said.push(await asked);
        }
        return said;
      };

      beforeAll(async () => {
        const ports = await freePorts(2);
        port = ports[0]!;
        const log = join(dir, `${command}-${running.length}.log`);
        const child = Bun.spawn([process.execPath, CLI, command], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(ports[1]), ...more }), stdin: "ignore", stdout: Bun.file(log), stderr: Bun.file(`${log}.err`), windowsHide: true });
        running.push(child);
        for (const deadline = Date.now() + 60_000; !(await get("/readyz").then((res) => res.ok, () => false)); await Bun.sleep(150)) {
          if (Date.now() > deadline || child.exitCode !== null) throw new Error(`not ready\n${readFileSync(`${log}.err`, "utf8")}`);
        }
        [ada, bob] = await Promise.all([signIn("ada"), signIn("bob")]);
        // the renderer is loaded by the first page
        await main("/", bob);
        await Bun.sleep(1_500);
      }, 90_000);
      afterAll(() => stop(running.at(-1)!), 30_000);

      test("in a page's component, two visitors at once", async () => {
        expect(await Promise.all([main("/", ada), main("/", bob), main("/"), main("/", ada)])).toEqual(["true true false", "false false true", "false false false", "true true false"]);
      });
      test("in a component that waited, and in a callback the other's request runs", async () => {
        expect(await crossed((cookie) => main("/hook", cookie))).toEqual(["false", "true"]);
        expect(await crossed((cookie) => main("/resumed", cookie))).toEqual(["row<b>false</b>", "row<b>true</b>"]);
        expect(await crossed((cookie) => main("/called", cookie))).toEqual(["false 403", "true null"]);
      });
      test("the hook after an await, and in a render of the component's own, asks nobody; the can it is given does", async () => {
        expect(await main("/late", ada)).toBe("usePermissions() was called where no component is being drawn");
        // (another build of react-dom reads what the last one left in the context: the page of whoever was drawn before)
        const nobody = "outside, cannot be told whose, cannot be told whose";
        expect(await crossed((cookie) => main("/own", cookie))).toEqual([`${nobody}, false`, `${nobody}, true`]);
      });
      test("in a loader and a guard", async () => {
        expect(await crossed((cookie) => main("/loaded", cookie))).toEqual(["false 403 false true", "true  true false"]);
        const statuses = crossed(async (cookie) => (await get("/guarded", cookie)).status);
        expect(await statuses).toEqual([403, 200]);
      });
      test("once its request is over it is a no, to whoever kept it", async () => {
        expect(await main("/holds", ada)).toBe("true");
        for (const cookie of [ada, bob, ""]) expect(await main("/held", cookie)).toBe("false");
        expect(await (await get("/api/may-hold", ada)).json()).toBe(true);
        for (const cookie of [ada, ""]) expect(await main("/held", cookie)).toBe("false");
      });
      test("after an action signed the visitor out", async () => {
        const mine = await signIn("ada");
        const res = await get("/leaves", mine, "POST", { "Content-Type": "application/x-www-form-urlencoded" });
        expect([res.status, await res.text()]).toEqual([200, "true false"]);
      });
      test("on the copy for everybody it is a no, and none is kept", async () => {
        for (const path of ["/copy", "/copied"]) for (const [cookie, says] of [["", "false"], [ada, "true"], ["", "false"], [bob, "false"]] as const) {
          const res = await get(path, cookie);
          expect([path, res.headers.get("x-borgo-cache") === "hit", res.headers.get("cache-control"), (await res.text()).replaceAll("<!-- -->", "").includes(`>${says}<`)]).toEqual([path, false, "private, no-store", true]);
        }
      });
      test("in a kept component it is of what that one declares", async () => {
        for (let i = 0; i < 2; i++) expect([await main("/kept", ada), await main("/kept", bob)]).toEqual(["<p>true <i>true</i></p>", "<p>false <i>false</i></p>"]);
        const page = await main("/undeclared", ada);
        if (command === "start") expect([page, await main("/undeclared", bob)]).toEqual(["<p><i>true</i></p>", "<p><i>false</i></p>"]);
        const said = readFileSync(join(dir, `${command}-${running.length - 1}.log.err`), "utf8") + page;
        // (nothing is kept of a page react-dom/server draws)
        if (!("BORGO_SSR" in more)) expect(said).toMatch(/asked the permission .*admin\.open.*and does not declare it/);
      });
      test("the can of a kept component is over with its drawing", async () => {
        expect(await main("/stash", ada)).toBe("<p>true</p>");
        for (const cookie of [ada, bob, ""]) expect(await main("/use-kept", cookie)).toBe("false");
      });
      // ada's page is open, and what it was handed is in a module: bob's copy may not be made of her answer
      const withAda = async (page: string, run: () => Promise<void>) => {
        const open = get(page, ada).then((res) => res.text());
        await until("the can of ada's page", async () => (await main("/use-page", bob)) === "true");
        try {
          await run();
        } finally {
          await main("/leave", bob);
          await open;
        }
      };
      test("the can of one visitor's page is not in what is kept for another", async () => {
        const log = () => readFileSync(join(dir, `${command}-${running.length - 1}.log.err`), "utf8");
        for (const [page, path, asks] of [["/stays", "/Uses", "uses"], ["/stays-first", "/UsesFirst", "uses.first"], ["/stays", "/UsesCaught", "uses.caught"]] as const) {
          await withAda(page, async () => {
            const res = await get(path, bob);
            // drawn in its place, as a page that keeps nothing: the mistake of borgo dev
            expect([path, res.status]).toEqual([path, command === "dev" ? 500 : 200]);
            await res.text();
          });
          if (command === "start") for (const cookie of [bob, ""]) expect([path, await main(path, cookie)]).toEqual([path, "<p>false</p>"]);
          if (command === "start" && !("BORGO_SSR" in more)) await until(`the log's line of <${asks}>`, () => new RegExp(`<${asks.replace(".", "\\.")}>.*asked can\\("admin\\.open"\\) with a can it was not given.*BORGO_E4210`).test(log()));
        }
      });
      test("and those who ask of their own meanwhile spoil no copy", async () => {
        const counted = main("/counted");
        for (let i = 0; i < 4; i++) {
          await Bun.sleep(80);
          await Promise.all([main("/", ada), main("/holds", bob), get("/api/may", ada).then((res) => res.text())]);
        }
        const first = await counted;
        if (command === "start" && !("BORGO_SSR" in more)) expect([first, await main("/counted", bob)]).toEqual(["<p>1</p>", "<p>1</p>"]);
      });
      if (command === "start" && !("BORGO_SSR" in more))
        test("correct pages of another visitor cost the copies nothing: an e-mail, a batch that others flush", async () => {
          expect([await main("/mail", ada), await main("/mail", bob)]).toEqual(["true", "false"]);
          for (const [what, others] of [["quiet", []], ["mail", ["/mail"]], ["batch", ["/batched", "/flush"]]] as const) {
            const before = Number(await main("/draws"));
            let on = true;
            const all: Promise<unknown>[] = [];
            const traffic = (async () => {
              for (; on; await Bun.sleep(30)) for (const path of others) all.push(get(path, bob).then((res) => res.text()));
            })();
            const seen: string[] = [];
            for (let copy = 0; copy < 6; copy++) for (let visit = 0; visit < 4; visit++) seen.push(await main(`/slow-copy?q=${what}${copy}`, visit % 2 ? ada : ""));
            on = false;
            await traffic;
            while (Number((await Promise.race([Promise.all(all).then(() => "0"), Bun.sleep(100).then(() => "1")])))) await main("/flush", ada);
            expect([what, new Set(seen), Number(await main("/draws")) - before]).toEqual([what, new Set(["<p>1</p>"]), 6]);
          }
        });
      test("a batch of another page's that a kept component runs: that page is answered, and the copy waits for a quieter draw", async () => {
        for (const [page, cookie, said] of [["/batched", ada, "true"], ["/batched", bob, "false"], ["/batched-again", ada, "true"]] as const) {
          const path = `/flusher?q=${page}${said}`;
          const waits = get(page, cookie);
          // (one flush is the subject: nothing of the page says that it waits)
          await Bun.sleep(1_500);
          const flushes = await get(path);
          const text = await flushes.text();
          // (of borgo dev: the error of the component's own page, and of no other)
          expect([page, flushes.status, text.includes("BORGO_E4210")]).toEqual([page, command === "dev" ? 500 : 200, command === "dev"]);
          const res = await waits;
          expect([page, res.status, /<main>(.*)<\/main>/.exec(await res.text())?.[1]]).toEqual([page, 200, said]);
          expect(res.headers.get("cache-control")).toBe("private, no-store");
          if (command === "start" && !("BORGO_SSR" in more)) {
            expect(await main(path)).not.toBe(await main(path));
            await Bun.sleep(7_000);
            expect(await main(path)).toBe(await main(path));
          }
        }
      });
      test("nor in a page kept for everybody; in a callback another request runs, nobody can tell", async () => {
        const flushed = async (path: string, cookie = "") => {
          let over = false;
          const asked = main(path, cookie).finally(() => (over = true));
          for (let i = 0; i < 60 && !over; i++) {
            await Bun.sleep(150);
            await main("/flush", ada);
          }
          return asked;
        };
        await withAda("/stays", async () => {
          expect(await flushed("/UsesCalled", bob)).toBe("<p>true</p>");
          const res = await get("/uses-shared");
          expect([res.headers.get("x-borgo-cache") === "hit", res.headers.get("cache-control")]).toEqual([false, "private, no-store"]);
          await res.text();
        });
        // (the mistake borgo cannot tell from a batch, and docs/permissions.md says: a can of a module, in a callback
        // that runs outside of the copy. To look for it cost every correct page its copies)
        expect(await flushed("/UsesCalled", bob)).toBe(command === "start" && !("BORGO_SSR" in more) ? "<p>true</p>" : "<p>false</p>");
        expect(await main("/uses-shared")).toBe("false");
      });
      test("once its visitor has left it is a no, whatever still runs", async () => {
        const left = new AbortController();
        const gone = fetch(`http://127.0.0.1:${port}/slow`, { headers: { cookie: ada }, signal: left.signal }).catch(() => {});
        await until("the can of ada's page", async () => (await main("/use-page", bob)) === "true");
        left.abort();
        await gone;
        // (before the page ends by itself, twenty seconds after it began, or that is what is seen)
        await until("the no of who has left", async () => (await main("/use-page", bob)) === "false", 10_000);
      });
      test("in a route of api/*.ts, which answers privately", async () => {
        const ask = async (path: string, cookie = "") => (await get(path, cookie)).json();
        expect(await Promise.all([ask("/api/may", ada), ask("/api/may", bob), ask("/api/may")])).toEqual([[true, true, false], [false, false, true], [false, false, false]]);
        expect(await crossed((cookie) => ask("/api/may-later", cookie))).toEqual([false, true]);
        expect((await get("/api/may", ada)).headers.get("cache-control")).toBe("private, no-store");
        const down = await get("/api/may-down", ada);
        expect([down.status, down.headers.get("retry-after"), await down.json()]).toEqual([503, "1", { error: "this could not be decided now; retry in a moment" }]);
        // a page that asks one of them is as private
        const page = await get("/routed", ada);
        expect([page.headers.get("cache-control"), await main("/routed", bob)]).toEqual(["private, no-store", "false false true"]);
      });
    });
  }

  test("borgo export writes no page whose loader calls a route that asks, of either language, and names it", async () => {
    const first = dir;
    const asks = (route: string) => loads(`return { said: String(${route}) };`, "export const prerender = true;");
    const kept = Object.entries(APP).filter(([path]) => !path.startsWith("pages/") && path !== "lib/kept.tsx");
    try {
      make({ ...Object.fromEntries(kept), "pages/ts.tsx": asks(`await api("GET /api/may")`), "pages/go.tsx": asks(`await api("GET /api/go-may")`), "pages/still.tsx": asks(`"still"`) });
      const done = Bun.spawnSync([process.execPath, CLI, "export"], { cwd: dir, env: env({ BORGO_ENGINE: "2" }), stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 200_000 });
      const said = `${done.stdout}${done.stderr}`;
      expect([done.exitCode, existsSync(join(dir, "dist/site"))]).toEqual([1, false]);
      for (const [page, route] of [["ts", "GET /api/may"], ["go", "GET /api/go-may"]]) {
        expect(said).toMatch(new RegExp(`/${page}\\s+it asks for a permission, or a route of the api it calls does`));
        expect(said).toContain(`/${page}: ${route}, which it calls, asks for a permission`);
      }
      expect(said).not.toMatch(/\/still\s+it asks/);
      expect(said).not.toContain("is there a //borgo:permit");
    } finally {
      await remove();
      dir = first;
    }
  }, 300_000);
});

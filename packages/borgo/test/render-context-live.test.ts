// Two visitors in one render process, and a part of the page of one that waits
// for something the other's request settles: a batch of a package, whose
// thenable calls back whoever waits from where it is flushed. What is asked
// about the visitor there - can(), here - is asked about the page's own.
// What the renderer does of it is ssr-string/resume-context.test.tsx.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { freePorts, startEnv } from "../src/util";

const repo = resolve(import.meta.dir, "../../..");
const CLI = join(repo, "packages/borgo/src/cli.ts");
const able = existsSync(join(repo, "examples/tasks/node_modules/react"));
setDefaultTimeout(60_000);

const page = (body: string, more = "") => `import { Row, May, Settles, batch, can } from "../lib/parts";\nexport const hydrate = false;\n${more}\nexport default ({ may }: { may?: boolean }) => <main>${body}</main>;\n`;
const kept = (body: string) => `import { Row, May } from "../lib/parts";\nimport { Own, Fills, Mine, MineSettles } from "../lib/kept";\nexport const hydrate = false;\nexport default () => <main>${body}</main>;\n`;
const APP: Record<string, string> = {
  "package.json": `{"name":"render-context","private":true,"type":"module","dependencies":{"react":"*","old-kit":"*"}}`,
  // a package with a react of its own, which no page loads; the app's is in a folder above, as in a workspace
  "node_modules/old-kit/package.json": `{"name":"old-kit","version":"1.0.0","dependencies":{"react":"*"}}`,
  "node_modules/old-kit/node_modules/react/package.json": `{"name":"react","version":"18.0.0"}`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }),
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "rendercontext/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"context"
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

var OpenAdmin = borgo.NewAction("admin.open")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	u, ok := borgo.SubjectAs[User](who)
	return ok && u.Name == "ada", nil
}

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
`,
  "lib/parts.tsx": `import * as React from "react";
import { can } from "borgo-framework/permissions";
export { can };
let waiting: ((row: string) => void)[] = [];
export const batch = () => ({ then(ok: (row: string) => void) { waiting.push(ok); } });
export const flush = () => { const all = waiting; waiting = []; for (const one of all) one("row"); };
export const Row = ({ children }: { children?: React.ReactNode }) => <section>{React.use(batch() as never)}{children}</section>;
// asked at once, and again after an await
export const May = async () => { const first = await can("admin.open"); await new Promise((done) => setTimeout(done, 5)); return <b>{String(first)} {String(await can("admin.open"))}</b>; };
export const Settles = async () => { await new Promise((done) => setTimeout(done, 5)); flush(); return <May />; };
`,
  "lib/kept.tsx": `import { cache } from "borgo-framework/cache";
import { keep } from "borgo-framework/keep";
import { can } from "borgo-framework/permissions";
import { flush } from "./parts";
const name = (session: unknown) => (session as { name?: string } | null)?.name ?? "nobody";
export const Own = keep("own", { revalidate: 3600, per: ["visitor"] }, async (_: object, { session, api }) => <p>own {name(session)} {await api("GET /api/me")}</p>);
export const Fills = keep("fills", { revalidate: 3600, per: ["visitor"] }, async (_: object, { session }) => { await new Promise((done) => setTimeout(done, 20)); flush(); return <i>filled for {name(session)}</i>; });
// one answer for a page, asked first where the other's page goes on from
const mine = cache(async () => String(await can("admin.open")));
export const Mine = async () => <b>{await mine()}</b>;
export const MineSettles = async () => { await mine(); await new Promise((done) => setTimeout(done, 5)); flush(); await new Promise((done) => setTimeout(done, 100)); return <Mine />; };
`,
  // what an app draws by itself, with whichever build of react-dom
  "lib/mail.tsx": `import * as React from "react";
import { renderToString } from "react-dom/server";
import { renderToReadableStream } from "react-dom/server.edge";
import { prerender } from "react-dom/static";
import { Own } from "./kept";
import { May, Row } from "./parts";
const code = (error: unknown) => "refused " + (/BORGO_E\\d+/.exec(String(error))?.[0] ?? String(error));
const quiet = { onError() {} };
export const Mail = async () => <pre>{await renderToReadableStream(<p><Row><Own /></Row></p>, quiet).then((mail) => new Response(mail).text(), code)}, {await prerender(<p><Row><May /></Row></p>, quiet).then(({ prelude }) => new Response(prelude).text(), code)}</pre>;
const Later = async ({ name }: { name: string }) => { await new Promise((done) => setTimeout(done, 5)); return <i>dear {name}</i>; };
export const letter = async (name: string) => renderToString(<b>from us</b>) + (await new Response(await renderToReadableStream(<Later name={name} />)).text());
`,
  "api/letters.ts": `import { route } from "borgo-framework/server";\nimport { letter } from "../lib/mail";\nexport const mailed = route("GET /api/letter", { handler: () => letter("route") });\n`,
  "pages/mailed.tsx": kept(`<Mail />`).replace("\n", `\nimport { Mail } from "../lib/mail";\n`),
  "pages/mailed-kept.tsx": kept(`<Mail />`).replace("\n", `\nimport { Mail } from "../lib/mail";\nexport const revalidate = 3600;\n`),
  "pages/letter.tsx": `import { letter } from "../lib/mail";\nimport { can } from "borgo-framework/permissions";\nexport const hydrate = false;\nexport const loader = async () => ({ said: await letter(String(await can("admin.open"))) });\nexport const action = async () => ({ said: await letter("action") });\nexport default ({ said, actionData }: { said: string; actionData?: { said: string } }) => <main>{actionData?.said ?? said}</main>;\n`,
  // a react that says nothing of what it draws
  "pages/broken.tsx": `import * as React from "react";\nexport const hydrate = false;\nif (process.env.FREEZE_REACT) Object.freeze((React as never)["__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE"]);\nexport default () => <main>whole</main>;\n`,
  // borgo's renderer leaves this one to react-dom, for the hint
  "lib/hint.tsx": `import { preconnect } from "react-dom";\nexport const Hint = () => { preconnect("https://x.example"); return null; };\n`,
  "pages/handed.tsx": `import { Hint } from "../lib/hint";\n${kept(`<Hint /><Row><Own /><May /><Mine /></Row>`)}`,
  "pages/handed-kept.tsx": `import { Hint } from "../lib/hint";\nexport const revalidate = 3600;\n${kept(`<Hint /><Row><Own /></Row>`)}`,
  "pages/fills.tsx": kept(`<Fills />`),
  "pages/mine.tsx": kept(`<MineSettles />`),
  "pages/index.tsx": page(`<May />`),
  "pages/row.tsx": page(`<Row><May /></Row>`),
  "pages/loads.tsx": page(`<b>{String(may)}</b>`, `export const loader = async () => { await batch(); return { may: await can("admin.open") }; };`),
  "pages/settles.tsx": page(`<Settles />`),
};

describe.skipIf(!able)("a part that waited asks about the visitor of its page", () => {
  let dir = "";
  const running: import("bun").Subprocess[] = [];
  const env = (more: Record<string, string>) => {
    const all: Record<string, string | undefined> = { ...process.env, ...startEnv(process.env) };
    for (const name of ["PORT", "API_PORT", "BORGO_RENDER_PORT", "BORGO_RENDER", "BORGO_SSR", "BORGO_ENGINE", "BORGO_INTERNAL_KEY"]) delete all[name];
    return { ...all, NODE_ENV: "production", BORGO_HOST: "127.0.0.1", BORGO_RENDER_PROCESSES: "1", BORGO_CSRF: "0", SESSION_SECRET: "render-context-0123456789abcdefgh", NO_COLOR: "1", ...more };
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

  beforeAll(() => {
    dir = mkdtempSync(join(repo, "examples/tasks/borgo-render-context-"));
    const mod = readFileSync(join(repo, "e2e/fixtures/ts-routes/go.mod"), "utf8").replace("tsroutesfixture", "rendercontext");
    for (const [path, body] of Object.entries({ ...APP, "go.mod": mod })) {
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

  for (const [who, command, more] of [["borgo's renderer", "start", { BORGO_ENGINE: "2" }], ["react-dom/server", "start", { BORGO_ENGINE: "2", BORGO_SSR: "react" }], ["borgo dev", "dev", { BORGO_ENGINE: "2", NODE_ENV: "development" }]] as const) {
    test(`on a page drawn by ${who}`, async () => {
      const [port, apiPort] = await freePorts(2);
      const child = Bun.spawn([process.execPath, CLI, command], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), ...more }), stdin: "ignore", stdout: Bun.file(join(dir, "out.log")), stderr: Bun.file(join(dir, "err.log")), windowsHide: true });
      running.push(child);
      const get = (path: string, cookie = "", method = "GET") => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(20_000) });
      const main = async (path: string, cookie: string) => /<main>.*<\/main>/s.exec((await (await get(path, cookie)).text()).replaceAll("<!-- -->", ""))?.[0];
      for (const deadline = Date.now() + 40_000; !(await get("/readyz").then((res) => res.ok, () => false)); await Bun.sleep(150)) {
        if (Date.now() > deadline || child.exitCode !== null) throw new Error(`not ready\n${readFileSync(join(dir, "err.log"), "utf8")}`);
      }
      const [ada, bob] = await Promise.all(["ada", "bob"].map(async (name) => (await get(`/api/login/${name}`, "", "POST")).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ")));
      // the renderer is loaded by the first page
      await main("/", bob!);
      await Bun.sleep(1_500);
      expect([await main("/", ada!), await main("/", bob!)]).toEqual(["<main><b>true true</b></main>", "<main><b>false false</b></main>"]);
      // settled again until the page that waits is there: one that came to its wait late would wait for ever
      const settled = async (page: Promise<string | undefined>, who: string, yes: boolean) => {
        let over = false;
        const answer = page.finally(() => (over = true));
        for (let i = 0; i < 50 && !over; i++) {
          expect(await main("/settles", who)).toBe(`<main><b>${yes} ${yes}</b></main>`);
          await Bun.sleep(100);
        }
        return answer;
      };
      for (const [path, said] of [["/row", (yes: boolean) => `<main><section>row<b>${yes} ${yes}</b></section></main>`], ["/loads", (yes: boolean) => `<main><b>${yes}</b></main>`]] as const) {
        for (const [waits, settles, yes] of [[bob!, ada!, false], [ada!, bob!, true]] as const) {
          const page = main(path, waits);
          await Bun.sleep(300);
          expect([path, await settled(page, settles, !yes)]).toEqual([path, said(yes)]);
        }
      }
      // a page react-dom draws, gone on with by the fill of another's component, or by another's cache()
      const [first, second] = [">own bob bob</p><b>false false</b><b>false</b>", ">own ada ada</p><b>true true</b><b>true</b>"];
      for (const [waits, settles, name, says] of [[bob!, ada!, "ada", first], [ada!, bob!, "bob", second]] as const) {
        for (const path of ["/fills", "/mine"]) {
          const page = main("/handed", waits);
          await Bun.sleep(300);
          const other = await main(path, settles);
          if (path === "/fills" && command === "start") expect(other).toBe(`<main><i>filled for ${name}</i></main>`);
          // (a copy that was there settles nothing: the next flush does)
          expect([path, await settled(page, settles, settles === ada)]).toEqual([path, `<main><section>row<p${says}</section></main>`]);
        }
      }
      // the copy everybody would be given is made for nobody, and there is none. (Each draw of it waits)
      const many = setInterval(() => void main("/settles", ada!).catch(() => {}), 200);
      try {
        for (const cookie of ["", bob!, ""]) {
          const res = await get("/handed-kept", cookie);
          expect(await res.text().then((text) => text.replaceAll("<!-- -->", ""))).toContain(`<p>own ${cookie ? "bob bob" : "nobody "}</p>`);
          expect(res.headers.get("x-borgo-cache")).not.toBe("hit");
        }
      } finally {
        clearInterval(many);
      }
      const said = readFileSync(join(dir, "out.log"), "utf8") + readFileSync(join(dir, "err.log"), "utf8");
      expect(said.split("\n").filter((line) => line.includes("BORGO_E4213")).map((line) => line.trim())).toEqual(["borgo: old-kit has a react of their own: in what it draws, borgo cannot tell whose page it is, and a question about the visitor may be answered with another's. Install one react for all (borgo doctor) [BORGO_E4213]"]);
      // a render of the app's own in a page, by another build of react-dom: nobody's, whoever goes on with it. The page made for everybody too
      const flushes = setInterval(() => void main("/settles", ada!).catch(() => {}), 200);
      try {
        for (const path of ["/mailed", "/mailed-kept"]) for (const cookie of [bob!, "", bob!]) {
          expect([path, await main(path, cookie)]).toEqual([path, "<main><pre>refused BORGO_E4213, refused BORGO_E4213</pre></main>"]);
        }
      } finally {
        clearInterval(flushes);
      }
      // and where it asks nothing it is as it was: in a loader, an action, an api route
      const letter = (name: string) => `<b>from us</b><i>dear ${name}</i>`;
      const plain = (html = "") => html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("<!-- -->", "");
      expect([plain(await main("/letter", ada!)), plain(await main("/letter", bob!))]).toEqual([`<main>${letter("true")}</main>`, `<main>${letter("false")}</main>`]);
      const sent = await fetch(`http://127.0.0.1:${port}/letter`, { method: "POST", headers: { cookie: ada!, origin: `http://127.0.0.1:${port}`, "content-type": "application/x-www-form-urlencoded" }, body: "a=1", signal: AbortSignal.timeout(20_000) });
      expect(plain(await sent.text())).toContain(letter("action"));
      expect(plain((await (await get("/api/letter")).json()) as string)).toBe(letter("route"));
      await stop(child);
    });
  }
  test("a react that cannot be followed: an app with questions does not start, and says why", async () => {
    const [port, apiPort] = await freePorts(2);
    const child = Bun.spawn([process.execPath, CLI, "start"], { cwd: dir, env: env({ PORT: String(port), API_PORT: String(apiPort), BORGO_ENGINE: "2", FREEZE_REACT: "1" }), stdin: "ignore", stdout: Bun.file(join(dir, "out.log")), stderr: Bun.file(join(dir, "err.log")), windowsHide: true });
    running.push(child);
    const said = () => readFileSync(join(dir, "out.log"), "utf8") + readFileSync(join(dir, "err.log"), "utf8");
    for (const deadline = Date.now() + 30_000; Date.now() < deadline && !(said().includes("BORGO_E4213") && child.exitCode !== null); await Bun.sleep(150)) {
      expect(await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5_000) }).then((res) => res.status < 500, () => false)).toBe(false);
    }
    expect(said()).toMatch(/React [\d.]+ does not say whose page react-dom draws, so nothing may ask who its visitor is/);
    expect(child.exitCode).toBeGreaterThan(0);
    await stop(child);
  });
});

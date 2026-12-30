// A kept page behind a guard: the guard answers for each visitor before a byte
// of the copy, watched on the socket. The front's half is in isr_live_test.go.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { connect } from "node:net";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

const SECRET = "for-members-only";
const page = (guard: string, body = `<p>${SECRET}</p><Hello />`, more = "") => `import { redirect, notFound } from "borgo-framework";\nimport { Hello } from "../lib/parts";\nexport const hydrate = false;\nexport const revalidate = "manual";\n${guard}\n${more}\nexport default (props: any) => <main>${body}</main>;\n`;
const guarded = (body: string) => `export const guard = async (ctx: any) => { ${body} };`;

const app = builtApp("live-guard", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>guard</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "liveguard/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

//borgo:route GET /api/seen
func seen(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "seen", Value: "1", Path: "/"})
	borgo.JSON(w, http.StatusOK, true)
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
  "lib/parts.tsx": `import { live } from "borgo-framework/keep";
export const Hello = live("hello", { fallback: <em>wait</em> }, (_: object, { session }) => <b>hello {(session as any)?.name ?? "nobody"}</b>);
`,
  "middleware.ts": `import { next, redirect, rewrite } from "borgo-framework";
export const matcher = ["/mw", "/mw-rewrite"];
export const middleware = (request: Request, { url, session }: any) => {
  if (!session) return redirect("/login-mw");
  if (url.pathname === "/mw-rewrite" && session.name === "bob") return rewrite("/open");
  return next({ headers: { "X-Area": "members", "Cache-Control": "public, max-age=60" } });
};
`,
  "pages/index.tsx": page(""),
  "pages/open.tsx": page("", "<p>open</p><Hello />"),
  "pages/members.tsx": page(guarded(`if (!ctx.session) return redirect("/login?next=/members"); if (ctx.session.name === "eve") await ctx.api("GET /api/seen"); if (ctx.session.name === "eve") return new Response("not for eve", { status: 403, headers: { "X-Why": "eve" } }); if (ctx.session.name === "gone") return notFound(); if (ctx.session.name === "boom") throw new Error("the guard fell"); await ctx.api("GET /api/seen"); await Bun.sleep(ctx.session.name === "slow" ? 900 : 0); return { name: ctx.session.name };`)),
  "pages/mw.tsx": page(""),
  "pages/mw-rewrite.tsx": page(""),
  // reads what the guard handed down in the part that is everybody's
  "pages/deep/_layout.tsx": `export const guard = (ctx: any) => (ctx.session ? { name: ctx.session.name } : undefined);\nexport const loader = async (ctx: any) => ({ name: ctx.guarded.name ?? "" });\nexport default ({ children, name }: any) => <div>{name}{children}</div>;\n`,
  "pages/deep/index.tsx": page(guarded(`if (!ctx.session) return redirect("/login");`), `<p>${SECRET}</p><Hello />`).replaceAll("../lib/", "../../lib/"),
  "pages/handed.tsx": page(guarded(`if (!ctx.session) return redirect("/login"); return { name: ctx.session.name };`), `<p>${SECRET} {props.name}</p><Hello />`, `export const loader = async (ctx: any) => ({ name: ctx.guarded.name ?? "nobody" });`),
  // behind a guard, and nothing on it is live
  "pages/none.tsx": page(guarded(`if (!ctx.session) return redirect("/login");`), `<p>${SECRET}</p>`),
}, { BORGO_ENGINE: "2" });

/** Everything the socket gave, with when each piece came. */
function wire(port: number, path: string, cookie = "", method = "GET") {
  const seen: { at: number; text: string }[] = [];
  const began = Date.now();
  return new Promise<{ all: string; first: number }>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(`${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\nAccept-Encoding: identity\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`));
    socket.setTimeout(45_000, () => socket.destroy(new Error("no answer")));
    socket.on("data", (chunk) => seen.push({ at: Date.now() - began, text: chunk.toString() }));
    socket.on("end", () => resolve({ all: seen.map((one) => one.text).join(""), first: seen[0]?.at ?? 0 })).on("error", reject);
  });
}

describe.skipIf(!servable)("a kept page behind a guard, served", () => {
  let web: Served;
  const as: Record<string, string> = {};
  const settle = async (path: string, cookie: string) => {
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(200)) if ((await web.get(path, cookie)).cache === "hit") return;
    throw new Error(`${path} was never kept\n${web.said}`);
  };
  beforeAll(async () => {
    await app.make();
    web = await app.serve();
    for (const name of ["ada", "bob", "eve", "gone", "boom", "slow"]) as[name] = await web.login(name);
  }, 300_000);
  afterAll(async () => (await web.stop(), app.clean()), 60_000);

  test("who it lets in is given the copy, with its cookie; who it does not is given its answer and nothing else", async () => {
    await settle("/members", as.ada!);
    for (const name of ["ada", "bob"]) {
      const one = await web.get("/members", as[name]);
      expect([one.status, one.cache, one.main.replaceAll("<!-- -->", "")]).toEqual([200, "hit", `<main><p>${SECRET}</p><b>hello ${name}</b></main>`]);
      expect(one.headers.getSetCookie().join()).toContain("seen=1");
      expect(one.headers.get("cache-control")).toBe("private, no-store");
    }
    const nobody = await wire(web.port, "/members");
    expect(nobody.all).toMatch(/^HTTP\/1\.1 30[237] /);
    expect(nobody.all).toMatch(/\r\nlocation: \/login\?next=\/members\r\n/i);
    const eve = await wire(web.port, "/members", as.eve);
    expect(eve.all).toMatch(/^HTTP\/1\.1 403 /);
    expect(eve.all).toMatch(/\r\nx-why: eve\r\n/i);
    expect(eve.all).toContain("not for eve");
    expect(eve.all).toMatch(/\r\nset-cookie: seen=1/i);
    const gone = await wire(web.port, "/members", as.gone);
    expect(gone.all).toMatch(/^HTTP\/1\.1 404 /);
    const boom = await wire(web.port, "/members", as.boom);
    expect(boom.all).toMatch(/^HTTP\/1\.1 500 /);
    for (const { all } of [nobody, eve, gone, boom]) {
      for (const never of [SECRET, "x-borgo-live", "hello"]) expect(all.toLowerCase()).not.toContain(never);
      // the head says nothing of the copy either
      expect(all).not.toMatch(/x-borgo-cache: hit/i);
    }
  });

  test("not a byte before the guard has answered, however slow it is", async () => {
    await settle("/members", as.ada!);
    const slow = await wire(web.port, "/members", as.slow);
    expect(slow.first).toBeGreaterThan(850);
    expect(slow.all).toContain(SECRET);
  });

  test("HEAD is asked too, and says what GET would", async () => {
    await settle("/members", as.ada!);
    expect((await wire(web.port, "/members", as.ada, "HEAD")).all).toMatch(/^HTTP\/1\.1 200 /);
    expect((await wire(web.port, "/members", as.eve, "HEAD")).all).toMatch(/^HTTP\/1\.1 403 /);
    expect((await wire(web.port, "/members", "", "HEAD")).all).toMatch(/^HTTP\/1\.1 30[237] /);
  });

  test("middleware.ts is a guard like it: its headers are on the copy, and none makes it anybody else's", async () => {
    await settle("/mw", as.ada!);
    const one = await web.get("/mw", as.ada);
    expect([one.status, one.cache, one.headers.get("x-area"), one.headers.get("cache-control")]).toEqual([200, "hit", "members", "private, no-store"]);
    expect(one.headers.has("x-borgo-live-added")).toBe(false);
    expect(one.main).toContain("ada");
    const nobody = await wire(web.port, "/mw");
    expect(nobody.all).toMatch(/\r\nlocation: \/login-mw\r\n/i);
    expect(nobody.all).not.toContain(SECRET);
  });

  test("where middleware.ts shows another page, that one is drawn", async () => {
    await settle("/mw-rewrite", as.ada!);
    const bob = await web.get("/mw-rewrite", as.bob);
    expect(bob.main).toContain("open");
    expect(bob.main).not.toContain(SECRET);
    expect((await web.get("/mw-rewrite", as.ada)).main).toContain(SECRET);
  });

  test("a navigation by data and the props of the page pass the same guard", async () => {
    await settle("/members", as.ada!);
    for (const path of ["/members?__borgo=props", "/members?__borgo=nav"]) {
      const { all } = await wire(web.port, path);
      expect([path, all.includes(SECRET)]).toEqual([path, false]);
      expect((await wire(web.port, path, as.eve)).all).not.toContain(SECRET);
    }
  });

  test("the copy is nobody's: one that needs what the guard handed down is not kept, nor one with nothing live", async () => {
    for (const [path, line] of [["/handed", "what the guard handed down"], ["/deep", "what the guard handed down"], ["/none", "it has no live component"]] as const) {
      for (let i = 0; i < 3; i++) await web.get(path, as.ada);
      const one = await web.get(path, as.ada);
      expect([path, one.cache]).toEqual([path, "bypass"]);
      expect(one.main).toContain(SECRET);
      expect(web.said).toContain(line);
      expect((await wire(web.port, path)).all).not.toContain(SECRET);
    }
    expect((await web.get("/handed", as.ada)).main).toContain("ada");
  });

  test("many at once, let in and not: each is given their own answer", async () => {
    await settle("/members", as.ada!);
    const all = await Promise.all(Array.from({ length: 40 }, (_, i) => wire(web.port, "/members", ["", as.ada, as.eve, as.bob][i % 4])));
    all.forEach(({ all }, i) => {
      expect(all).toMatch([/^HTTP\/1\.1 30/, /^HTTP\/1\.1 200/, /^HTTP\/1\.1 403/, /^HTTP\/1\.1 200/][i % 4]!);
      expect(all.includes(SECRET)).toBe(i % 2 === 1);
      expect(all.replaceAll("<!-- -->", "").includes("hello ada")).toBe(i % 4 === 1);
    });
  });
});

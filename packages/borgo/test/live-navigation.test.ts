// A page the front keeps with live parts, asked for by a navigation: the copy of
// the answer, and each part for the visitor who asks, as the document has them.
// What Go does with the lines is isr_live_lines_test.go; the browser reads them
// in e2e/navigation-router.e2e.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { connect } from "node:net";
import { readNavigation, type NavigationRecord } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";
import { type Dom, domOf, domOfAnswer } from "./navigation-dom";
import { decode, type Drawn } from "./navigation-format";

setDefaultTimeout(60_000);

const SECRET = "for-members-only";
const page = (body: string, more = "", kept = true) => `import { Menu, Cart, Slow, Does, Form, Ask, Drawn, Vote, Themed, Bare, Theme, Kept, May, List, Under, Odd, Later } from "../lib/parts";\nimport { redirect } from "borgo-framework";\nimport { Suspense } from "react";\nexport const hydrate = false;\n${kept ? `export const revalidate = "manual";` : ""}\n${more}\nexport default (props: any) => <main>${body}</main>;\n`;
const query = `export const cacheQuery = ["q"];\nexport const loader = async (ctx: any) => ({ q: new URL(ctx.request.url).searchParams.get("q") ?? "" });`;

const app = builtApp("live-navigation", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "livenavigation/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"context"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

var asked atomic.Int64

var SeeMenu = borgo.NewAction("menu.see")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	u, ok := borgo.SubjectAs[User](who)
	return ok && u.Name == "ada", nil
}

//borgo:route GET /api/number
func number(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, asked.Add(1)) }

//borgo:route GET /api/me
func me(w http.ResponseWriter, r *http.Request) {
	u, _ := borgo.GetSession[User](r)
	borgo.JSON(w, http.StatusOK, u.Name)
}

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

//borgo:route POST /api/purge/{tag}
func purge(w http.ResponseWriter, r *http.Request) {
	if err := borgo.RevalidateTag(r.PathValue("tag")); err != nil {
		borgo.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "islands/Counter.tsx": `import { useState } from "react";\nexport default function Counter({ from }: { from: number }) { const [n, set] = useState(from); return <button onClick={() => set(n + 1)}>{n}</button>; }\n`,
  "lib/vote.tsx": `"use client";\nexport function Button({ of }: { of: string }) { return <button>{of}</button>; }\n`,
  "lib/parts.tsx": `import { createContext, Suspense, useContext, useId } from "react";
import { CsrfField, Island } from "borgo-framework";
import { keep, live } from "borgo-framework/keep";
import { usePermissions } from "borgo-framework/permissions";
import Counter from "../islands/Counter";
import { Button } from "./vote";
const nameOf = (session: unknown) => (session as { name?: string } | null)?.name ?? "nobody";
export const Menu = live("menu", { fallback: <a href="/login">Sign in</a> }, async (_: object, { session, api }) => <b>menu {nameOf(session)} {await api("GET /api/me")} <Under /></b>);
export const Under = () => <u id={useId()}>x</u>;
export const Cart = live("cart", { fallback: null }, ({ of }: { of: string }, { session }) => <b>cart {of} {nameOf(session)}</b>);
export const Slow = live("slow", { fallback: <em>wait</em> }, async ({ ms, of }: { ms: number; of: string }, { session }) => (await Bun.sleep(ms), <b>slow {of} {nameOf(session)}</b>));
export const Does = live("does", { fallback: <em>instead</em> }, async ({ what }: { what: string }, { api }) => {
  if (what === "throw") throw new Error("on purpose");
  if (what === "redirect") return new Response(null, { status: 303, headers: { Location: "/elsewhere" } }) as never;
  if (what === "cookie") await api("GET /api/seen").catch(() => {});
  if (what === "suspense") return <Suspense fallback={<i>inner</i>}><Later /></Suspense>;
  if (what === "broken") return <Suspense fallback={<i>inner</i>}><Falls /></Suspense>;
  return <b>did</b>;
});
export const Later = async () => (await Bun.sleep(20), <b>later</b>);
const Falls = async () => { await Bun.sleep(5); throw new Error("in a Suspense"); };
export const Form = live("form", { fallback: <em>no form</em> }, () => <form method="post"><CsrfField /></form>);
export const Ask = live("ask", { fallback: <em>no counter</em> }, ({ from }: { from: number }) => <Island name="Counter" component={Counter} props={{ from }} />);
export const Drawn = live("drawn", { fallback: <em>no button</em> }, () => <Button of="client" />);
export const Vote = Button;
const Colour = createContext("grey");
Colour.displayName = "Colour";
const Other = createContext("default");
export const Theme = ({ children }: { children?: any }) => <Colour value="red">{children}</Colour>;
export const Themed = live("themed", { fallback: <em>no colour</em> }, () => <b>colour {useContext(Colour)}</b>);
export const Bare = live("bare", { fallback: <em>no default</em> }, () => <b>other {useContext(Other)}</b>);
export const Kept = keep("kept", { revalidate: "manual", tags: ["kept"] }, async (_: object, { api }) => <s>kept {await api("GET /api/number")}</s>);
const Permits = async () => { const { can } = usePermissions(); return (await can("menu.see")) ? <b>may</b> : <b>may not</b>; };
export const May = live("may", { fallback: null }, () => <Permits />);
export const List = live("list", { fallback: null }, ({ of }: { of: string }, { session }) => <ol>{["x", "y"].map((one) => <li key={one} title={of}>{one} {nameOf(session)}</li>)}</ol>);
export const Odd = live("odd", { fallback: <Island name="Counter" component={Counter} props={{ from: 1 }} /> }, () => <b>odd</b>);
`,
  "middleware.ts": `import { next, redirect } from "borgo-framework";
export const matcher = ["/mw"];
export const middleware = (_: Request, { session }: any) => (session ? next({ headers: { "X-Area": "members", "Cache-Control": "public, max-age=60", "X-Borgo": "mine" } }) : redirect("/login-mw"));
`,
  "pages/index.tsx": page(`<Menu /><p>n {props.n} é <Under /></p><Cart of="</b>&amp;" /><p>end</p>`, `export const tags = ["home"];\nexport const loader = async ({ api }: any) => ({ n: await api("GET /api/number") });`),
  "pages/slow.tsx": page(`<p>first</p><Slow ms={2500} of="one" /><Slow ms={1000} of="two" /><Cart of="quick" /><p>end</p>`),
  "pages/does.tsx": page(`<p>first</p><Does what={props.q} /><Cart of="other" />`, query),
  "pages/form.tsx": page(`<Form />`),
  "pages/island.tsx": page(`<p>one</p><Ask from={3} />`),
  "pages/client.tsx": page(`<p>one</p><Drawn />`),
  "pages/both.tsx": page(`<Vote of="page" /><Menu />`),
  "pages/context.tsx": page(`<Theme><p>one</p><Themed /></Theme>`),
  "pages/bare.tsx": page(`<Theme><p>one</p><Bare /></Theme>`),
  "pages/kept.tsx": page(`<Kept /><Menu />`),
  "pages/kept-alone.tsx": page(`<Kept />`),
  "pages/may.tsx": page(`<p>one</p><May />`),
  "pages/list.tsx": page(`<List of="one" /><List of="two" /><Menu /><Menu />`),
  "pages/odd.tsx": page(`<p>one</p><Odd />`),
  "pages/within.tsx": page(`<Suspense fallback={<i>soon</i>}><Menu /></Suspense>`),
  "pages/stands.tsx": page(`<Suspense fallback={<Menu />}><Later /></Suspense>`),
  "pages/session.tsx": page(`<p>for {props.name}</p><Menu />`, `export const loader = async (ctx: any) => ({ name: ctx.session?.name ?? "nobody" });`),
  "pages/mw.tsx": page(`<p>${SECRET}</p><Menu />`),
  "pages/members.tsx": page(`<p>${SECRET}</p><Menu />`, `export const guard = async (ctx: any) => { if (!ctx.session) return redirect("/login?next=" + encodeURIComponent(new URL(ctx.request.url).pathname + new URL(ctx.request.url).search)); if (ctx.session.name === "eve") return new Response("not for eve", { status: 403 }); if (ctx.session.name === "boom") throw new Error("the guard fell"); await ctx.api("GET /api/seen"); await Bun.sleep(ctx.session.name === "slow" ? 700 : 0); };`),
  // behind a guard, and nothing on it is live
  "pages/none.tsx": page(`<p>${SECRET}</p>`, `export const guard = (ctx: any) => { if (!ctx.session) return redirect("/login"); };`),
}, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });

describe.skipIf(!servable)("a kept page with live parts, asked for by a navigation", () => {
  let web: Served;
  let record: NavigationRecord;
  const as: Record<string, string> = {};
  const nav = (path: string, who = "", init: RequestInit = {}) => web.get(`${path}${path.includes("?") ? "&" : "?"}__borgo=nav&__borgo_build=${record.build}`, as[who] ?? "", { ...init, headers: { "X-Borgo-Nav": "1", ...(init.headers as object) } });
  const lines = (text: string) => text.trimEnd().split("\n").map((one) => JSON.parse(one) as any[]);
  const read = (text: string, file: string): Drawn => {
    const drawn = decode(new TextEncoder().encode(text), { build: record.build, file: record.routes[file]!, templates: record.templates[record.routes[file]!] as never });
    if (!("dom" in drawn)) throw new Error(`not a page: ${JSON.stringify(drawn)}\n${text}`);
    return drawn;
  };
  // (the ids of a render are its own, in either)
  const plain = (dom: Dom[]): unknown => JSON.parse(JSON.stringify(dom, (name, value) => (/^(?:id|data-borgo-iid)$/.test(name) ? undefined : value)));
  const main = (dom: any[]): any => dom.find((one) => Array.isArray(one) && one[0] === "main") ?? dom.filter(Array.isArray).map((one) => main(one.slice(2))).find(Boolean);
  const kept = async (path: string, who = "") => {
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(150)) if ((await nav(path, who)).cache === "hit") return;
    throw new Error(`the answer of ${path} was never kept\n${web.said}`);
  };
  // the socket, as it gives them
  const wire = (path: string, who = "", method = "GET") => {
    const seen: { at: number; text: string }[] = [];
    const began = Date.now();
    return new Promise<{ all: string; seen: typeof seen }>((resolve, reject) => {
      const socket = connect(web.port, "127.0.0.1", () => socket.write(`${method} ${path}${path.includes("?") ? "&" : "?"}__borgo=nav&__borgo_build=${record.build} HTTP/1.1\r\nHost: 127.0.0.1:${web.port}\r\nConnection: close\r\nX-Borgo-Nav: 1\r\n${as[who] ? `Cookie: ${as[who]}\r\n` : ""}\r\n`));
      socket.setTimeout(45_000, () => socket.destroy(new Error("no answer")));
      socket.on("data", (chunk) => seen.push({ at: Date.now() - began, text: chunk.toString() }));
      socket.on("end", () => resolve({ all: seen.map((one) => one.text).join(""), seen })).on("error", reject);
    });
  };

  beforeAll(async () => {
    await app.make();
    web = await app.serve({}, "/form");
    record = readNavigation(`${app.dir}/.borgo`)!;
    for (const who of ["ada", "bob", "eve", "boom", "slow"]) as[who] = await web.login(who);
  }, 300_000);
  afterAll(async () => (await web?.stop(), app.clean()), 60_000);

  test("the page is the copy's, and what is live is each visitor's, as in the document", async () => {
    await kept("/");
    await web.kept("/");
    const page: string[] = [];
    for (const who of ["ada", "", "bob", "ada"]) {
      const [answer, document] = [await nav("/", who), await web.get("/", as[who] ?? "")];
      expect([who, answer.status, answer.cache, document.cache, answer.headers.get("cache-control"), answer.headers.has("x-borgo-live"), answer.headers.get("content-type")]).toEqual([who, 200, "hit", "hit", "private, no-store", false, "application/x-borgo-nav; charset=utf-8"]);
      const all = lines(answer.text);
      expect(all.map(([kind]) => kind).filter((kind) => kind !== "d")).toEqual(["borgo", "n", "w", "w", "z"]);
      page.push(answer.text.split("\n").find((one) => one.startsWith('["n"'))!);
      const drawn = await domOfAnswer(read(answer.text, "index.tsx"));
      const name = who || "nobody";
      for (const said of [answer.text, document.text]) for (const one of ["ada", "bob", "nobody"]) expect([who, one, new RegExp(`\\b${one}\\b`).test(said)]).toEqual([who, one, one === name]);
      // (the number is the copy's, and each of the two copies was made with one)
      const same = (dom: unknown) => JSON.stringify(dom).replace(/n (?:",")?\d+/, "n #");
      expect(same(plain([main(drawn)]))).toBe(same(plain([main(domOf(document.main))])));
      // an id is one thing's
      const ids = answer.text.match(/_[0-9a-z]{8}(?:l\d+)?R_[0-9a-z]*_/g) ?? [];
      expect([ids.length, new Set(ids).size]).toEqual([2, 2]);
    }
    expect(new Set(page).size).toBe(1);
  });

  test("a purge of the page's tag drops the answer's copy with the document's", async () => {
    await kept("/");
    const before = (await nav("/", "ada")).text.split("\n").find((one) => one.startsWith('["n"'));
    await web.get("/api/purge/home", "", { method: "POST" });
    const after = await nav("/", "ada");
    expect(after.cache).toBe("miss");
    expect(after.text.split("\n").find((one) => one.startsWith('["n"'))).not.toBe(before);
  });

  test("a page with a kept component is kept as an answer too, for as long and under the tags of its component", async () => {
    for (const path of ["/kept", "/kept-alone"]) {
      await kept(path);
      const number = async (who: string) => /"s",\{\},"kept ","?(\d+)/.exec((await nav(path, who)).text)?.[1];
      const first = await number("ada");
      expect(first).toMatch(/^\d+$/);
      expect(await number("bob")).toBe(first!);
      await web.get("/api/purge/kept", "", { method: "POST" });
      expect(await number("ada")).not.toBe(first!);
    }
  });

  test("the page does not wait for a slow part, and the parts come as they are ready", async () => {
    await kept("/slow", "ada");
    const { seen, all } = await wire("/slow", "ada");
    const at = (text: string) => seen.find((one, n) => seen.slice(0, n + 1).map(({ text }) => text).join("").includes(text))!.at;
    expect(at('["borgo"')).toBeLessThanOrEqual(at('["n"'));
    // (a part takes 1 s and the other 2.5: what waits for one comes with it)
    expect(at('"slow ","two"') - at('["n"')).toBeGreaterThan(300);
    expect(at('"slow ","one"') - at('"slow ","two"')).toBeGreaterThan(300);
    // what was there with the page came with it
    expect(at('"cart ","quick"') - at('["n"')).toBeLessThan(700);
    expect(all).toContain('["z"');
    read((await nav("/slow", "ada")).text, "slow.tsx");
  });

  test("a part that fails leaves its fallback, and the others are there", async () => {
    for (const what of ["throw", "redirect", "cookie"]) {
      await kept(`/does?q=${what}`, "ada");
      const said = await nav(`/does?q=${what}`, "ada");
      const dom = JSON.stringify(plain(await domOfAnswer(read(said.text, "does.tsx"))));
      expect([what, said.cache, /\n\["x",/.test(said.text), dom.includes("instead"), dom.includes("cart other ada"), said.text.includes("on purpose"), said.headers.getSetCookie()]).toEqual([what, "hit", true, true, true, false, []]);
    }
    // what a part waits for is waited for with it
    for (const [what, shows] of [["suspense", "later"], ["broken", "inner"]] as const) {
      await kept(`/does?q=${what}`, "ada");
      const said = await nav(`/does?q=${what}`, "ada");
      expect([what, JSON.stringify(await domOfAnswer(read(said.text, "does.tsx"))).includes(shows)]).toEqual([what, true]);
    }
  });

  test("a form, an island, a permission and a list in a part are what they are in the document", async () => {
    await kept("/form", "ada");
    const form = (await nav("/form", "ada")).text;
    expect(form).toContain('"name":"__borgo_csrf"');
    // (the token is the tab's own, and is in no answer)
    expect(form).not.toMatch(/"value":"[^"]/);
    await kept("/island");
    expect((await nav("/island")).text).toMatch(/\n\["w",.*"data-borgo-island":"Counter"/);
    await kept("/may");
    for (const [who, may] of [["ada", true], ["bob", false], ["", false]] as const) {
      const [answer, document] = [await nav("/may", who), await web.get("/may", as[who] ?? "")];
      for (const { text } of [answer, document]) expect([who, /may not/.test(text), /[">]may[<"]/.test(text), text]).toEqual([who, !may, may, text]);
    }
    // a template both parts are made of comes once
    await kept("/list", "ada");
    const list = (await nav("/list", "ada")).text;
    const brought = lines(list).filter(([kind]) => kind === "d").map(([, , id]) => id);
    expect([brought.length > 0, new Set(brought).size]).toEqual([true, brought.length]);
    expect(JSON.stringify(plain(await domOfAnswer(read(list, "list.tsx")))).match(/ada/g)).toHaveLength(8);
  });

  test("a page with client components has its parts beside them, and a page whose part waits in a Suspense of its own", async () => {
    for (const [path, file] of [["/both", "both.tsx"], ["/within", "within.tsx"], ["/bare", "bare.tsx"]] as const) {
      await kept(path, "ada");
      const { text } = await nav(path, "ada");
      expect(JSON.stringify(read(text, file).dom)).toContain(path === "/bare" ? "default" : "ada");
    }
  });

  test("what cannot be drawn apart from its page has the browser load the document, and the page is drawn whole for a while", async () => {
    for (const [path, shows] of [["/client", "client"], ["/context", "red"]] as const) {
      const answers = [];
      for (let i = 0; i < 6; i++) answers.push(await nav(path, "ada"));
      expect([path, answers.at(-1)!.cache]).toEqual([path, "bypass"]);
      expect(answers.at(-1)!.text).toContain(shows);
      for (const { text } of answers) expect([path, lines(text).at(-1)![0]]).toEqual([path, text.includes('"load"') ? "load" : "z"]);
      // never a page with the fallback for good
      for (const { text } of answers) expect([path, /no (?:button|colour)/.test(text) && !text.includes('"load"')]).toEqual([path, false]);
    }
    // what stands in for a part has nothing after it: the page is drawn for who asks
    for (let i = 0; i < 4; i++) {
      const said = await nav("/stands", "ada");
      expect([said.cache, said.text.includes("later"), said.text.includes("Sign in")]).toEqual(["bypass", true, false]);
    }
    // nor is an answer kept where the document would not be
    for (const [path, name] of [["/odd", ""], ["/session", "ada"]] as const) {
      for (let i = 0; i < 4; i++) {
        const said = await nav(path, "ada");
        expect([path, said.cache]).not.toEqual([path, "hit"]);
        if (name) expect(said.text).toMatch(/"ada",\["h","b",\{\},"menu ","ada"/);
      }
      expect((await nav(path, "bob")).text).not.toContain("ada");
    }
  });

  test("a guard is asked before a line of the copy, and its answer is one a navigation reads", async () => {
    await kept("/members", "ada");
    for (const who of ["ada", "bob"]) {
      const one = await nav("/members", who);
      expect([one.status, one.cache, one.text.includes(SECRET), one.text.includes(`"menu ","${who}"`), one.headers.getSetCookie().join().includes("seen=1")]).toEqual([200, "hit", true, true, true]);
    }
    const nobody = await nav("/members?a=1");
    // (sent with the way back to the page, and not to what asked for its data)
    expect([nobody.status, lines(nobody.text).at(-1)!.slice(0, 1), lines(nobody.text).at(-1)![2]]).toEqual([200, ["go"], "/login?next=%2Fmembers%3Fa%3D1"]);
    expect([(await nav("/members", "eve")).status, lines((await nav("/members", "eve")).text).at(-1)![0]]).toEqual([403, "load"]);
    expect([(await nav("/members", "boom")).status, lines((await nav("/members", "boom")).text).at(-1)![0]]).toEqual([500, "load"]);
    for (const who of ["", "eve", "boom"]) for (const method of ["GET", "HEAD"]) {
      const { all } = await wire("/members", who, method);
      for (const never of [SECRET, "menu", "x-borgo-live", "members.tsx", "x-borgo-cache: hit"]) expect([who, method, never, all.toLowerCase().includes(never)]).toEqual([who, method, never, false]);
    }
    const slow = await wire("/members", "slow");
    expect(slow.seen[0]!.at).toBeGreaterThan(650);
    expect(slow.all).toContain(SECRET);
    // with nothing live there is nobody to ask, and no copy
    for (let i = 0; i < 4; i++) expect([(await nav("/none", "ada")).cache, (await nav("/none")).text.includes(SECRET)]).toEqual(["bypass", false]);
  });

  test("middleware.ts is a guard like it, and adds no header that is the format's", async () => {
    await kept("/mw", "ada");
    const one = await nav("/mw", "ada");
    expect([one.cache, one.headers.get("x-area"), one.headers.get("cache-control"), one.headers.get("x-borgo"), one.headers.has("x-borgo-live-added")]).toEqual(["hit", "members", "private, no-store", "nav", false]);
    const nobody = await nav("/mw");
    expect([lines(nobody.text).at(-1)!.slice(0, 1), lines(nobody.text).at(-1)![2], nobody.text.includes(SECRET)]).toEqual([["go"], "/login-mw", false]);
  });

  test("who has no business with it is refused before the copy, and another build's is not this one's", async () => {
    await kept("/");
    expect((await web.get(`/?__borgo=nav&__borgo_build=${record.build}`, as.ada)).status).toBe(400);
    const other = await web.get("/?__borgo=nav&__borgo_build=0123456789abcdef", as.ada, { headers: { "X-Borgo-Nav": "1" } });
    expect([lines(other.text).at(-1)!.slice(0, 1), lines(other.text).at(-1)![2], other.text.includes("ada")]).toEqual([["load"], "build", false]);
  });

  test("a hundred at once are each given their own", async () => {
    await Promise.all([kept("/"), kept("/members", "ada")]);
    await Promise.all(Array.from({ length: 100 }, async (_, i) => {
      const who = ["ada", "bob", "", "eve"][i % 4]!;
      const { text } = await nav(i % 3 ? "/" : "/members", who);
      for (const one of ["ada", "bob", "eve"]) expect([who, one, new RegExp(`\\b${one}\\b`).test(text)]).toEqual([who, one, one === who && (i % 3 !== 0 || who !== "eve")]);
      if (i % 3 === 0 && (who === "" || who === "eve")) expect(text).not.toContain(SECRET);
    }));
  });
});

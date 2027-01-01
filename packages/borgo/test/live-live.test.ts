// live() of borgo-framework/keep in an app: a page the front keeps, with parts
// that are drawn for each visitor. What Go does with the pieces is isr_live_test.go.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { connect } from "node:net";
import { gunzipSync } from "node:zlib";
import { builtApp, servable, type Served, settled } from "./built-app";

setDefaultTimeout(60_000);

const page = (body: string, more = "") => `import { Menu, Cart, Slow, Does, Form, Ask, Isle, Holding, Beside, Drawn, Vote, Themed, Bare, Theme, Aside, Tail, Kept, Raw } from "../lib/parts";\nimport { useId } from "react";\nexport const hydrate = false;\n${more}\nconst Id = () => <i id={useId()} />;\nexport default (props: any) => <main>${body}</main>;\n`;
const kept = `export const revalidate = "manual";`;
const loader = (body: string) => `export const loader = async (ctx: import("borgo-framework").LoaderContext) => { ${body} };`;
const query = `export const cacheQuery = ["q"];\n${loader(`return { q: new URL(ctx.request.url).searchParams.get("q") ?? "" };`)}`;

const app = builtApp("live-live", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>live</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "livelive/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

var asked atomic.Int64

//borgo:route GET /api/number
func number(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, asked.Add(1)) }

//borgo:route GET /api/me
func me(w http.ResponseWriter, r *http.Request) {
	u, _ := borgo.GetSession[User](r)
	borgo.JSON(w, http.StatusOK, u.Name)
}

//borgo:route GET /api/cookie
func cookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "seen", Value: "1"})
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
  "islands/Says.tsx": `export default function Says({ says }: { says: string }) { return <i>{says}</i>; }\n`,
  "lib/vote.tsx": `"use client";\nexport function Button({ of }: { of: string }) { return <button>{of}</button>; }\n`,
  "lib/parts.tsx": `import { createContext, Suspense, useContext, useId } from "react";
import { CsrfField, Island } from "borgo-framework";
import { keep, live } from "borgo-framework/keep";
import Counter from "../islands/Counter";
import Says from "../islands/Says";
import { Button } from "./vote";
const nameOf = (session: unknown) => (session as { name?: string } | null)?.name ?? "nobody";
export const Menu = live("menu", { fallback: <a href="/login">Sign in</a> }, async (_: object, { session, api }) => <b>menu {nameOf(session)} {await api("GET /api/me")} <Under /></b>);
const Under = () => <u id={useId()}>x</u>;
export const Cart = live("cart", { fallback: null }, ({ of }: { of: string }, { session }) => <b>cart {of} {nameOf(session)}</b>);
export const Slow = live("slow", { fallback: <em>wait</em> }, async ({ ms, of }: { ms: number; of: string }, { session }) => (await Bun.sleep(ms), <b>slow {of} {nameOf(session)}</b>));
export const Does = live("does", { fallback: <em>instead</em> }, async ({ what }: { what: string }, { api }) => {
  if (what === "throw") throw new Error("on purpose");
  if (what === "redirect") return new Response(null, { status: 303, headers: { Location: "/elsewhere" } }) as never;
  if (what === "thrown") throw new Response(null, { status: 303, headers: { Location: "/elsewhere" } });
  if (what === "cookie") await api("GET /api/cookie").catch(() => {});
  if (what === "suspense") return <Suspense fallback={<i>inner</i>}><Later /></Suspense>;
  return <b>did</b>;
});
const Later = async () => (await Bun.sleep(20), <b>later</b>);
export const Form = live("form", { fallback: <em>no form</em> }, () => <form method="post"><CsrfField /></form>);
export const Ask = live("ask", { fallback: <em>no counter</em> }, ({ from }: { from: number }) => <Island name="Counter" component={Counter} props={{ from }} />);
export const Isle = ({ says }: { says: string }) => <Island name="Says" component={Says} props={{ says }} />;
export const Holding = keep("holding", { revalidate: "manual" }, () => <Isle says="kept" />);
const Boom = async (): Promise<never> => { await Bun.sleep(20); throw new Error("denied"); };
// (what a visitor writes in it, who has read the page: the key of the copy, and the id of an island that was thrown away)
export const Beside = live("beside", { fallback: <em>no isle</em> }, ({ deny }: { deny?: boolean }, { session }) => deny
  ? <><Suspense fallback={<Isle says="skeleton" />}><Isle says="SECRET" /><Boom /></Suspense><q>{nameOf(session)}</q><s dangerouslySetInnerHTML={{ __html: nameOf(session) }} /></>
  : <Isle says={"mine " + nameOf(session)} />);
export const Raw = live("raw", { fallback: null }, (_: object, { session }) => <><s dangerouslySetInnerHTML={{ __html: nameOf(session) }} /><Quoted html={nameOf(session)} /><Isle says={nameOf(session)} /></>);
const Quoted = keep("quoted", { revalidate: "manual" }, ({ html }: { html: string }) => <u dangerouslySetInnerHTML={{ __html: html }} />);
export const Drawn = live("drawn", { fallback: <em>no button</em> }, () => <Button of="client" />);
export const Vote = Button;
const Colour = createContext("grey");
Colour.displayName = "Colour";
const Other = createContext("default");
export const Theme = ({ children }: { children?: any }) => <Colour value="red">{children}</Colour>;
export const Themed = live("themed", { fallback: <em>no colour</em> }, () => <b>colour {useContext(Colour)}</b>);
export const Bare = live("bare", { fallback: <em>no default</em> }, () => <b>other {useContext(Other)}</b>);
export const Aside = live("aside", { fallback: <Island name="Counter" component={Counter} props={{ from: 1 }} /> }, () => <b>aside</b>);
export const Tail = live("tail", { fallback: <em>kept beside</em> }, (_: object, { session }) => <b>tail {nameOf(session)} <Kept /></b>);
export const Kept = keep("kept", { revalidate: "manual", tags: ["kept"] }, async (_: object, { api }) => <s>kept {await api("GET /api/number")}</s>);
export const Holds = keep("holds", { revalidate: "manual" }, () => <s><Menu /></s>);
`,
  "pages/index.tsx": page(`<Menu /><p>n {props.n} é <Id /></p><Cart of="</b><!--x-->" /><p>end</p>`, `${kept}\nexport const tags = ["home"];\n${loader(`return { n: await ctx.api("GET /api/number") };`)}`),
  // the same, drawn whole
  "pages/whole.tsx": page(`<Menu /><p>n {0} é <Id /></p><Cart of="</b><!--x-->" /><p>end</p>`),
  "pages/part.tsx": page(`<Menu /><p>n {0} é <Id /></p><Cart of="</b><!--x-->" /><p>end</p>`, kept),
  "pages/slow.tsx": page(`<p>first</p><Slow ms={props.q === "never" ? 60_000 : 700} of="one" /><p>between</p><Slow ms={250} of="two" /><Cart of="quick" /><p>end</p>`, `${kept}\n${query}`),
  // the same, for a look at what leaves before its parts do
  "pages/later.tsx": page(`<p>first</p><Slow ms={3_000} of="one" /><p>between</p><Slow ms={1_500} of="two" /><Cart of="quick" /><p>end</p>`, `${kept}\n${query}`),
  "pages/does.tsx": page(`<p>first</p><Does what={props.q} /><Cart of="other" />`, `${kept}\n${query}`),
  "pages/does-whole.tsx": page(`<p>first</p><Does what={props.q} />`, query),
  "pages/form.tsx": page(`<Form />`, kept),
  "pages/island.tsx": page(`<p>one</p><Ask from={3} />`, kept),
  "pages/islands.tsx": page(`<Isle says="page" /><Holding /><Beside /><Beside deny /><p>end</p>`, kept),
  "pages/client.tsx": page(`<p>one</p><Drawn />`, kept),
  "pages/both.tsx": page(`<Vote of="page" /><Menu />`, kept),
  "pages/posed.tsx": page(`<Vote of="page" /><Raw />`, kept),
  "pages/context.tsx": page(`<Theme><p>one</p><Themed /></Theme>`, kept),
  "pages/bare.tsx": page(`<Theme><p>one</p><Bare /></Theme>`, kept),
  "pages/aside.tsx": page(`<Aside />`, kept),
  "pages/tail.tsx": page(`<Kept /><Tail />`, kept),
  "pages/session.tsx": page(`<p>for {props.name}</p><Menu />`, `${kept}\n${loader(`return { name: (ctx.session as any)?.name ?? "nobody" };`)}`),
  "pages/header.tsx": page(`<p>for {props.name}</p><Menu />`, `${kept}\n${loader(`return { name: ctx.request.headers.get("cookie") ?? "none" };`)}`),
  "pages/me.tsx": page(`<p>for {props.name}</p><Menu />`, `${kept}\n${loader(`return { name: await ctx.api("GET /api/me") };`)}`),
  "pages/session-alone.tsx": page(`<p>for {props.name}</p>`, `${kept}\n${loader(`return { name: (ctx.session as any)?.name ?? "nobody" };`)}`),
  "pages/svg.tsx": page(`<svg><Cart of="svg" /></svg>`, kept),
  "pages/props.tsx": page(`<Does what={new Date(0) as any} />`, kept),
  "pages/again.tsx": page(`<p>{WORD}</p><Slow ms={2_500} of={WORD} />`, `import { WORD } from "../lib/word";\n${kept}`),
  "lib/word.ts": `export const WORD = "old";\n`,
}, { BORGO_ENGINE: "2", BORGO_METRICS: "1" });

// the head and the body of an answer as they arrive, and when
function raw(port: number, path: string, headers = "") {
  const seen: { at: number; text: string }[] = [];
  const began = Date.now();
  const done = new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n${headers}\r\n`));
    let all = "";
    socket.setTimeout(45_000, () => socket.destroy(new Error("no answer")));
    socket.on("data", (chunk) => (seen.push({ at: Date.now() - began, text: chunk.toString("latin1") }), (all += chunk.toString("latin1"))));
    socket.on("end", () => resolve(all)).on("error", reject);
  });
  return { seen, done };
}
const plain = (html: string) => html.replaceAll("<!-- -->", "").replace(/(<!--~\/?\w+)\.\w+(?=-->)/g, "$1").replace(/ id="[^"]*"/g, "");

const KEY = "a-key-of-this-test-".repeat(3);

describe.skipIf(!servable)("live components, served", () => {
  let web: Served;
  let ada = "";
  let bob = "";
  beforeAll(async () => {
    await app.make();
    web = await app.serve({ BORGO_INTERNAL_KEY: KEY });
    [ada, bob] = [await web.login("ada"), await web.login("bob")];
  }, 300_000);
  afterAll(async () => (await web.stop(), app.clean()), 60_000);

  test("the page is kept, and its parts are each visitor's", async () => {
    await web.kept("/");
    const first = /n (?:<!-- -->)?(\d+)/.exec((await web.get("/")).main)![1];
    for (const [cookie, name] of [[ada, "ada"], [bob, "bob"], ["", "nobody"], [ada, "ada"]] as const) {
      const one = await web.get("/", cookie);
      expect([one.status, one.cache, one.headers.get("cache-control")]).toEqual([200, "hit", "private, no-store"]);
      expect(plain(one.main)).toBe(`<main><b>menu ${name} ${name === "nobody" ? "" : name} <u>x</u></b><p>n ${first} é <i></i></p><b>cart &lt;/b&gt;&lt;!--x--&gt; ${name}</b><p>end</p></main>`);
      for (const ours of ["x-borgo-live", "x-borgo-live-added", "x-borgo-unkept", "x-borgo-kept", "x-borgo-boot"]) expect(one.headers.has(ours)).toBe(false);
      expect(one.text).not.toContain("<!--l");
      const ids = [...one.main.matchAll(/ id="([^"]+)"/g)].map((id) => id[1]);
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect((await web.get("/api/purge/home", "", { method: "POST" })).status).toBe(200);
    const next = await web.get("/", ada);
    expect(next.cache).toBe("miss");
    expect(plain(next.main)).toContain("menu ada ada");
    expect(plain(next.main)).not.toContain(`n ${first} `);
  });

  test("the kept part with its parts is the page as it is drawn whole", async () => {
    await web.kept("/part");
    for (const cookie of [ada, bob, ""]) {
      const [parts, whole] = [await web.get("/part", cookie), await web.get("/whole", cookie)];
      expect(whole.cache).toBe(null);
      expect(plain(settled(parts.text))).toBe(plain(whole.text).replace(/nonce="[^"]*"/g, (own) => /nonce="[^"]*"/.exec(parts.text)?.[0] ?? own));
    }
  });

  test("one gzip, whole, of the same page", async () => {
    await web.kept("/part");
    const { done } = raw(web.port, "/part", `Accept-Encoding: gzip\r\nCookie: ${ada}\r\n`);
    const all = await done;
    const at = all.indexOf("\r\n\r\n");
    expect(all.slice(0, at)).toMatch(/content-encoding: gzip/i);
    let body = Buffer.from(all.slice(at + 4), "latin1");
    const parts: Buffer[] = [];
    for (;;) {
      const end = body.indexOf("\r\n");
      const size = parseInt(body.subarray(0, end).toString(), 16);
      if (!size) break;
      parts.push(body.subarray(end + 2, end + 2 + size));
      body = body.subarray(end + 4 + size);
    }
    expect(plain(settled(gunzipSync(Buffer.concat(parts)).toString()))).toBe(plain(settled((await web.get("/part", ada)).text)).replace(/nonce="[^"]*"/g, (own) => own));
  });

  test("the kept part leaves at once, a slow part comes at the end, and a quick one stands in its place", async () => {
    await web.kept("/later");
    const { seen, done } = raw(web.port, "/later", `Accept-Encoding: identity\r\nCookie: ${ada}\r\n`);
    const all = (await done).slice();
    expect(seen[0]!.text).toContain("<p>first</p>");
    expect(seen[0]!.text).not.toContain("between");
    // (before the quicker of the slow two, which takes a second and a half)
    expect(seen[0]!.at).toBeLessThan(1_500);
    const early = seen.slice(0, seen.findIndex((one) => one.text.includes("slow two"))).map((one) => one.text).join("");
    expect(early).toContain("<em>wait</em>");
    expect(early).toContain("<p>end</p>");
    expect(early).toMatch(/<b>cart(?:<!-- -->| )*quick/);
    expect(plain(all).indexOf("<b>slow two")).toBeGreaterThan(plain(all).indexOf("<p>end"));
    expect(plain(all).indexOf("<b>slow two")).toBeLessThan(plain(all).indexOf("<b>slow one"));
    const html = (await web.get("/later", bob)).text;
    expect(plain(settled(html))).toContain(`<main><p>first</p><b>slow one bob</b><p>between</p><b>slow two bob</b><b>cart quick bob</b><p>end</p></main>`);
    // the script that moves it has the nonce of this answer
    const { headers, text } = await web.get("/later", ada);
    const nonce = /'nonce-([^']+)'/.exec(headers.get("content-security-policy")!)![1]!;
    for (const [, tag] of text.matchAll(/<script([^>]*)>/g)) expect(tag).toContain(`nonce="${nonce}"`);
  });

  test("what a part cannot do: its fallback stands, the page is whole, and the log says which", async () => {
    for (const [what, line] of [["throw", "on purpose"], ["redirect", "answered with a Response, a redirect"], ["thrown", "answered with a Response, a redirect"], ["cookie", "GET /api/cookie, which answered with a cookie"]] as const) {
      await web.kept(`/does?q=${what}`);
      const one = await web.get(`/does?q=${what}`, ada);
      expect([one.status, plain(one.main)]).toEqual([200, "<main><p>first</p><em>instead</em><b>cart other ada</b></main>"]);
      expect(one.headers.getSetCookie()).toEqual([]);
      expect(web.said).toContain(`<does> (lib/parts.tsx)`);
      expect(web.said).toContain(line);
      // ...nor on a page that is drawn whole
      const whole = await web.get(`/does-whole?q=${what}`, ada);
      expect([what, whole.status]).toEqual([what, what === "cookie" ? 200 : 500]);
    }
    expect(plain((await web.get("/does?q=suspense")).main)).toContain("later");
    expect((await web.get("/does?q=suspense")).text).not.toContain("$RC");
  });

  test("a form has its visitor's token, and a session without one is given the whole page", async () => {
    await web.kept("/form");
    const field = (html: string) => /name="__borgo_csrf"[^>]* value="([^"]+)"/.exec(html)?.[1] ?? /value="([^"]+)"[^>]* name="__borgo_csrf"/.exec(html)?.[1];
    const mine = await web.get("/form", ada);
    expect(mine.cache).toBe("hit");
    expect(field(mine.text)).toBeTruthy();
    expect(mine.text).not.toContain("document.cookie=");
    const strangers = await web.get("/form");
    expect(field(strangers.text)).toBeTruthy();
    expect(strangers.text).toContain("document.cookie=");
    expect(strangers.headers.getSetCookie()).toEqual([]);
    const bare = ada.split("; ").filter((one) => !one.startsWith("borgo_csrf")).join("; ");
    const whole = await web.get("/form", bare);
    expect(whole.cache).toBe("bypass");
    expect(whole.headers.getSetCookie().join()).toContain("borgo_csrf=");
  });

  test("an island in a part brings its script, once", async () => {
    await web.kept("/island");
    const one = await web.get("/island", ada);
    expect(one.cache).toBe("hit");
    expect(one.main).toContain("data-borgo-island");
    const scripts = [...one.text.matchAll(/<script[^>]* type="module"[^>]*>|<script type="module"[^>]*>/g)].map(([tag]) => /src="([^"]+)"/.exec(tag)?.[1]);
    expect(scripts.length).toBeGreaterThan(0);
    expect(new Set(scripts).size).toBe(scripts.length);
    // a page whose part drew none is sent none
    await web.kept("/part");
    expect((await web.get("/part", ada)).text).not.toContain('type="module"');
  });

  test("the row of an island in a part goes to its visitor, and the copy has those of all, under one key", async () => {
    await web.kept("/islands");
    const read = (text: string) => {
      const tables = [...text.matchAll(/data-borgo-islands="(\w+)">([^<]*)</g)];
      expect(tables.length).toBe(1);
      const rows = JSON.parse(tables[0]![2]!) as Record<string, [string, string, { says: string }]>;
      const markers = [...text.matchAll(/data-borgo-iid="(\w+)" data-borgo-key="(\w+)"/g)];
      const keys = new Set([tables[0]![1], ...markers.map((m) => m[2]), ...[...text.matchAll(/data-borgo-loader="(\w+)"/g)].map((m) => m[1])]);
      expect(keys.size).toBe(1);
      expect(new Set(markers.map((m) => m[1])).size).toBe(markers.length);
      expect(Object.keys(rows).sort()).toEqual(markers.map((m) => m[1]!).sort());
      return { key: [...keys][0]!, says: markers.map((m) => rows[m[1]!]![2].says) };
    };
    const [one, other, nobody] = [await web.get("/islands", ada), await web.get("/islands", bob), await web.get("/islands")];
    expect([one, other, nobody].map((each) => each.cache)).toEqual(["hit", "hit", "hit"]);
    expect([one, other, nobody].map((each) => read(each.text).says)).toEqual(["ada", "bob", "nobody"].map((who) => ["page", "kept", `mine ${who}`, "skeleton"]));
    // the key is the copy's, whoever asks
    const { key } = read(one.text);
    expect([other, nobody].map((each) => read(each.text).key)).toEqual([key, key]);
    for (const each of [one, other, nobody]) expect(each.text).not.toContain("SECRET");
    expect(other.text + nobody.text).not.toContain("mine ada");
    // a text in the part that says a marker, for the island that was thrown away in it
    const words = [..."0123456789abcdefghijklmnopqrstuv"].map((n) => `data-borgo-iid live1R${n} data-borgo-key ${key}`).join(" ");
    const posed = await web.get("/islands", await web.login(encodeURIComponent(words)));
    expect(posed.cache).toBe("hit");
    // ...and the copy's key is taken out of it: a second marker of an island of the page would stop that one
    expect(posed.text).toContain(words.replaceAll(key, "-"));
    expect(posed.text).not.toContain("SECRET");
    // ...as markup too, where its digits may be references: whoever parses the page finds each island of it once
    const id = /data-borgo-iid="(\w+)"/.exec(nobody.text)![1]!;
    for (const written of [key, [...key].map((c) => `&#${c.charCodeAt(0)};`).join(""), [...key].map((c) => `&#x00${c.charCodeAt(0).toString(16)}`).join("")]) {
      const raw = (await web.get("/islands", await web.login(encodeURIComponent(`<b data-borgo-iid="${id}" data-borgo-key="${written}">posed</b>`)))).text;
      const met: string[] = [];
      new HTMLRewriter().on(`[data-borgo-iid="${id}"]`, { element: (el) => void met.push(el.getAttribute("data-borgo-key")!.replace(/&#(x?)(\w+);?/g, (_, hex, n) => String.fromCodePoint(parseInt(n, hex ? 16 : 10)))) }).transform(raw);
      expect([written, met]).toEqual([written, [key, "-"]]);
    }
  });

  // everybody can read the word that tells the page's markers from a comment somebody wrote, in the copy that has it
  test("a text in a part that says a marker of the page's client components is none", async () => {
    const forged = (word: string) => `<!--~b1.${word}--><button>evil</button><!--~/b1.${word}-->`;
    const wordOf = (text: string) => /<!--~[bc]\d+\.(\w+)-->/.exec(text)![1]!;
    await web.kept("/posed");
    const { text } = await web.get("/posed");
    const word = wordOf(text);
    const marks = text.split(word).length;
    expect(marks).toBeGreaterThan(3);
    const posed = await web.get("/posed", await web.login(encodeURIComponent(forged(word))));
    // in the part, in a kept component in it, and in what its island shows and is given: said, and without the word
    expect([posed.cache, posed.text.split("evil").length - 1, posed.text.split(word).length]).toEqual(["hit", 4, marks]);
    // react-dom/server draws no page with a live part that is kept, so there is no word to have read
    const other = await app.serve({ BORGO_INTERNAL_KEY: KEY, BORGO_SSR: "react" });
    try {
      const drawn = [await other.get("/posed"), await other.get("/posed"), await other.get("/posed")];
      expect(drawn.map((one) => one.cache === "hit")).toEqual([false, false, false]);
      expect(new Set(drawn.map((one) => wordOf(one.text))).size).toBe(3);
    } finally {
      await other.stop();
    }
  });

  test("a client component of the page stays the page's", async () => {
    await web.kept("/both");
    const one = await web.get("/both", bob);
    expect(plain(one.main)).toContain("menu bob bob");
    expect(one.main).toMatch(/<!--~b\d+\.[^>]+--><button>page/);
  });

  test("what can be drawn with its page alone is drawn whole from then on", async () => {
    for (const [path, shown, line] of [["/client", "<button>client</button>", "holds the client component Button"], ["/context", "colour red", "reads the React context Colour"]] as const) {
      const main = async () => plain((await web.get(path, ada)).main).replace(/<!--.*?-->/g, "");
      for (let i = 0; i < 6; i++) await main();
      expect(await main()).toContain(shown);
      expect((await web.get(path)).cache).toBe("bypass");
      expect(web.said).toContain(line);
      expect(web.said.split(line)).toHaveLength(2);
    }
    // read at its default, with nobody above: like any component
    await web.kept("/bare");
    expect(plain((await web.get("/bare")).main)).toContain("other default");
    expect((await web.get("/bare")).cache).toBe("hit");
  });

  test("a page that reads its visitor beside a live part is not kept, and says where", async () => {
    for (const [path, read, shown] of [["/session", "the session", "for ada"], ["/header", "the cookie header", "for borgo_"], ["/me", "the session, through GET /api/me", "for ada"]] as const) {
      for (let i = 0; i < 3; i++) await web.get(path);
      const one = await web.get(path, ada);
      expect([path, one.cache]).toEqual([path, "bypass"]);
      expect(plain(one.main)).toContain(shown);
      expect(web.said).toContain(`pages${path}.tsx is not kept: <menu> on it is live, so the rest of it is everybody's, and that read ${read}`);
    }
    // without a live part it is kept, as it always was
    await web.kept("/session-alone");
  });

  test("where a fallback could not be replaced, or not be asked for again, the page is not kept", async () => {
    for (const [path, line] of [["/svg", "<svg>"], ["/props", "props.what is a Date"], ["/aside", "holds an island or a client component"]] as const) {
      for (let i = 0; i < 3; i++) await web.get(path);
      expect([path, (await web.get(path)).cache]).toEqual([path, "bypass"]);
      expect(web.said).toContain(line);
    }
  });

  test("a kept component goes on being one, in the page and in a part of it", async () => {
    await web.kept("/tail");
    const numbers = async (cookie: string) => [...plain((await web.get("/tail", cookie)).main).matchAll(/kept (\d+)/g)].map((one) => one[1]);
    const before = await numbers(ada);
    expect(before).toHaveLength(2);
    expect(await numbers(bob)).toEqual(before);
    await web.get("/api/purge/kept", "", { method: "POST" });
    const after = await numbers(bob);
    expect(after.some((n) => before.includes(n))).toBe(false);
  });

  test("HEAD asks for no part, and a navigation by data is drawn whole", async () => {
    await web.kept("/later");
    const began = Date.now();
    const head = await web.get("/later", ada, { method: "HEAD" });
    expect([head.status, head.text, head.cache]).toEqual([200, "", "hit"]);
    expect(Date.now() - began).toBeLessThan(1_400);
  });

  test("nobody but the front may ask for parts, and a visitor's word for the front's is dropped", async () => {
    await web.kept("/part");
    const ask = JSON.stringify({ build: "", nonce: "", parts: [{ name: "menu", props: "{}", mode: 2, scope: 0, above: [] }], page: { bound: false, reacts: false, adapters: null } });
    for (const key of ["", "0".repeat(64)]) {
      const direct = await fetch(`http://127.0.0.1:${web.renderPort}/part`, { method: "POST", body: ask, headers: { "X-Borgo-Live": "1", ...(key ? { "X-Borgo-Internal-Key": key, "X-Borgo-Internal": key } : {}) } });
      expect(direct.status).toBe(403);
    }
    const one = await web.get("/part", ada, { headers: { "X-Borgo-Live": "1", "X-Borgo-Shared": "1" } });
    expect(plain(one.main)).toContain("menu ada ada");
    const post = await web.get("/part", ada, { method: "POST", body: ask, headers: { "X-Borgo-Live": "1", Origin: `http://127.0.0.1:${web.port}` } });
    expect([403, 405]).toContain(post.status);
    expect(post.text).not.toContain('["v"]');
  });

  test("a page of another build is said to be so, and no part of it is drawn", async () => {
    const door = async (build: string) => {
      const ask = JSON.stringify({ build, nonce: "", parts: [{ name: "menu", props: "{}", mode: 2, scope: 0, above: [] }], page: { bound: false, reacts: false, adapters: null } });
      const res = await fetch(`http://127.0.0.1:${web.renderPort}/part`, { method: "POST", body: ask, headers: { "X-Borgo-Live": "1", "X-Borgo-Internal": KEY } });
      return { status: res.status, live: res.headers.get("x-borgo-live"), text: await res.text() };
    };
    const { build } = JSON.parse(await Bun.file(`${app.dir}/.borgo/build-output.json`).text().catch(() => "{}"));
    expect(await door(`${build}x`)).toEqual({ status: 409, live: "old", text: "" });
    expect(await door("")).toEqual({ status: 409, live: "old", text: "" });
    // (a question that is not whole is no error of the app's, and no page)
    for (const body of ["", "{", "null", JSON.stringify({ build, parts: [null] })]) {
      const res = await fetch(`http://127.0.0.1:${web.renderPort}/part`, { method: "POST", body, headers: { "X-Borgo-Live": "1", "X-Borgo-Internal": KEY } });
      expect([body, res.status, res.headers.get("x-borgo-live"), await res.text()]).toEqual([body, 409, "old", ""]);
    }
    // (and one of this build is answered)
    const own = await door(build);
    expect([own.status, own.live, own.text]).toEqual([200, "1", expect.stringContaining("menu")]);
  });

  // its islands and its boundaries share React, and nothing else: the bundler gives the nothing a file
  test("no script of the build is empty, and every one that is named is there", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const assets = `${app.dir}/public/assets`;
    const there = readdirSync(assets).filter((name) => name.endsWith(".js"));
    expect(there.filter((name) => statSync(`${assets}/${name}`).size === 0)).toEqual([]);
    const files = ["precache.json", "../../.borgo/build-output.json", "../../.borgo/boundaries.json", "../../.borgo/navigation.json", ...there];
    const texts = await Promise.all(files.map(async (file) => [file, await Bun.file(`${assets}/${file}`).text().catch(() => "")] as const));
    const said = texts.flatMap(([file, text]) => [...text.matchAll(/["'/]((?:client|islands-client|islands-react|b|nav)-[a-z0-9-]+\.js)["']/g)].map((one) => ({ file, name: one[1]! })));
    expect(said.length).toBeGreaterThan(5);
    expect(said.filter(({ name }) => !there.includes(name))).toEqual([]);
  });

  // (an island that is to live at once: a page that is drawn whole links what it needs, and so does a copy with a part drawn into it)
  test("a kept page links React for its islands as one that is drawn whole does", async () => {
    await web.kept("/islands");
    const [entry, ...react] = (JSON.parse(await Bun.file(`${app.dir}/.borgo/build-output.json`).text()) as { modules: { islands: { react: string[] } } }).modules.islands.react;
    expect(entry).toStartWith("islands-react-");
    for (const as of ["", ada]) {
      const { cache, text } = await web.get("/islands", as);
      const linked = [...text.matchAll(/<link rel="modulepreload" href="\/assets\/([^"]+)"/g)].map((one) => one[1]!);
      expect([as, cache, [entry!, ...react].filter((name) => !linked.includes(name))]).toEqual([as, "hit", []]);
    }
  });

  test("visitors at the same time are never given each other's", async () => {
    await web.kept("/slow");
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => web.get("/slow", [ada, bob, ""][i % 3])));
    all.forEach((one, i) => {
      const [name, ...others] = [["ada", "bob", "nobody"], ["bob", "ada", "nobody"], ["nobody", "ada", "bob"]][i % 3]!;
      const shown = plain(settled(one.text));
      expect(shown).toContain(`slow one ${name}`);
      expect(shown).toContain(`cart quick ${name}`);
      for (const other of others) expect(shown).not.toContain(` ${other}<`);
    });
  });

  test("/metrics counts them", async () => {
    await web.kept("/slow");
    const count = async (line: string) => Number(new RegExp(`^${line.replace(/[{}]/g, "\\$&")} (\\d+)$`, "m").exec((await web.get("/metrics")).text)?.[1] ?? 0);
    const lines = ["borgo_live_pages_total", 'borgo_live_parts_total{result="in_place"}', 'borgo_live_parts_total{result="late"}', 'borgo_live_parts_total{result="failed"}'];
    const before = await Promise.all(lines.map(count));
    await web.get("/slow", ada);
    await web.kept("/does?q=throw");
    await web.get("/does?q=throw", ada);
    const more = (await Promise.all(lines.map(count))).map((n, i) => n - before[i]!);
    // one visit of /slow, and at least the visit that found the other kept and the one after it
    expect(more[0]).toBeGreaterThanOrEqual(3);
    expect(more[2]).toBe(2);
    expect(more[3]).toBe(more[0]! - 1);
    expect(more[1]).toBe(1 + (more[0]! - 1));
  });

  // the last: the app is another one after it
  test("a new build draws the parts of its own copies, and the one before those of its", async () => {
    await web.kept("/again");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${app.dir}/lib/word.ts`, `export const WORD = "new";\n`);
    await app.borgo("build");
    const [during, reloaded] = [web.get("/again", ada), Bun.sleep(1_000).then(() => app.borgo("reload"))];
    const words = (html: string) => [...plain(settled(html)).matchAll(/<p>(\w+)<\/p>|slow (\w+) \w+/g)].map((one) => one[1] ?? one[2]);
    expect(words((await during).text)).toEqual(["old", "old"]);
    await reloaded;
    for (let i = 0; i < 6; i++) {
      const { text } = await web.get("/again", bob);
      expect(new Set(words(text)).size).toBe(1);
    }
    await web.kept("/again");
    expect(words((await web.get("/again", bob)).text)).toEqual(["new", "new"]);
  }, 120_000);
});

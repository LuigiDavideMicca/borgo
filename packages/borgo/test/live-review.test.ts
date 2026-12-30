// Kept pages with live parts, against who would take what is not theirs or
// spoil what is the others': the review of the component cache. The front's half
// is in isr_live_review_test.go and isr_query_test.go.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { connect } from "node:net";
import { liveParts, readLiveAsk } from "../src/live-server";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(90_000);

const SECRET = "for-members-only";
const page = (body: string, more = "", keep = `"manual"`) => `import { redirect } from "borgo-framework";\nimport * as P from "../lib/parts";\nexport const hydrate = false;\nexport const revalidate = ${keep};\n${more}\nexport default (props: any) => <main>${body}</main>;\n`;

const app = builtApp("live-review", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>x</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "livereview/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "lib/parts.tsx": `import { preload } from "react-dom";
import { CsrfField } from "borgo-framework";
import { live } from "borgo-framework/keep";
const nameOf = (s: any) => s?.name ?? "nobody";
export const ran = (what: string) => void console.log("RAN " + what);
export const Hello = live("hello", { fallback: <i>?</i> }, (_: object, { session }) => <b>{"hello " + nameOf(session)}</b>);
export const Form = live("form", { fallback: <i>no form</i> }, () => <form method="post"><CsrfField /></form>);
export const Never = live("never", { fallback: <i>never</i> }, async () => (await Bun.sleep(3_000), <b>at last</b>));
// one visitor's branch asks for what a part cannot have
export const Fine = live("fine", { fallback: <i>no fine</i> }, (_: object, { session }) => { if (nameOf(session) === "eve") preload("/x.css", { as: "style" }); return <b>{"fine " + nameOf(session)}</b>; });
export const Esc = live("esc", { fallback: <i>no esc</i> }, async (_: object, { session }) => { await Bun.sleep(700); return <div dangerouslySetInnerHTML={{ __html: "</template><p id=out>" + nameOf(session) + "</p><!-- <script>" }} />; });
`,
  "middleware.ts": `import { next, redirect, rewrite } from "borgo-framework";
export const matcher = ["/rw"];
export const middleware = (_: Request, { session }: any) => !session ? redirect("/login") : session.name === "bob" ? rewrite("/") : next();
`,
  "pages/index.tsx": page("<P.Hello />"),
  "pages/q.tsx": page(`<p>${SECRET} {"of " + props.id}</p><P.Hello />`, `export const cacheQuery = ["id"];
export const guard = (ctx: any) => { if (ctx.session?.name !== new URL(ctx.request.url).searchParams.get("id")) return redirect("/login"); };
export const loader = ({ request }: any) => ({ id: new URL(request.url).searchParams.get("id") });`),
  // the same without a guard: a copy says what it was made with
  "pages/open.tsx": page(`<p>{"id " + props.id}</p>`, `export const cacheQuery = ["id"];
export const loader = ({ request }: any) => ({ id: new URL(request.url).searchParams.get("id") });`),
  "pages/doc/[id].tsx": page(`<p>{"doc " + props.id}</p>`, `export const loader = ({ params }: any) => ({ id: params.id });`).replace("../lib", "../../lib"),
  "pages/clone.tsx": page(`<p>{props.all}</p><P.Hello />`, `export const loader = ({ request }: any) => ({ all: JSON.stringify([...request.clone().headers]) });`),
  "pages/rw.tsx": page(`<p>${SECRET}</p><P.Hello />`, `export const loader = () => (P.ran("rw"), {});`),
  "pages/fine.tsx": page("<P.Fine />"),
  "pages/fine-behind.tsx": page("<P.Fine />", `export const guard = (ctx: any) => { if (!ctx.session) return redirect("/login"); };`),
  "pages/esc.tsx": page("<P.Esc /><p>after</p>"),
  "pages/never.tsx": page("<P.Form /><P.Never />"),
  "pages/nolive.tsx": page(`<p>${SECRET}</p>`, `export const guard = (ctx: any) => { if (!ctx.session) return redirect("/login"); };\nexport const loader = (ctx: any) => (P.ran("nolive " + (ctx.session?.name ?? "NOBODY")), {});`),
  "pages/signed.tsx": page(`<p>{"for " + props.name}</p>`, `export const loader = ({ session }: any) => ({ name: session?.name ?? "nobody" });`, "300"),
  "pages/away.tsx": page("<p>x</p>", `export const loader = ({ session }: any) => session ? {} : redirect("/login");`),
  "pages/unsigned.tsx": page(`<p>{props.name}</p>`, `export const loader = ({ params }: any) => ({ name: "x" });`),
}, { BORGO_ENGINE: "2" });

/** Everything the socket gave to a path written as it is, and what had come by each moment. */
function wire(port: number, path: string, cookie = "") {
  const seen: { at: number; text: string }[] = [];
  const began = Date.now();
  return new Promise<{ all: string; by: (ms: number) => string }>((ok, no) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\nAccept-Encoding: identity\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`));
    socket.setTimeout(45_000, () => socket.destroy(new Error("no answer")));
    socket.on("data", (chunk) => seen.push({ at: Date.now() - began, text: chunk.toString() }));
    socket.on("end", () => ok({ all: seen.map((one) => one.text).join(""), by: (ms) => seen.filter((one) => one.at <= ms).map((one) => one.text).join("") })).on("error", no);
  });
}

describe.skipIf(!servable)("the review of kept pages with live parts, served", () => {
  let web: Served;
  const as: Record<string, string> = {};
  const settle = async (path: string, cookie = "") => {
    for (const until = Date.now() + 25_000; Date.now() < until; await Bun.sleep(200)) if ((await web.get(path, cookie)).cache === "hit") return;
    throw new Error(`${path} was never kept\n${web.said}`);
  };
  beforeAll(async () => {
    await app.make();
    web = await app.serve({ BORGO_RENDER_PROCESSES: "1" });
    for (const name of ["ada", "bob", "eve"]) as[name] = await web.login(name);
  }, 300_000);
  afterAll(async () => (await web.stop(), app.clean()), 60_000);

  test("a query a guard and a key would read apart is drawn whole, for who asks", async () => {
    await settle("/q?id=ada", as.ada);
    expect((await wire(web.port, "/q?id=ada", as.ada)).all).toMatch(/x-borgo-cache: hit/i);
    for (const query of ["%69d=bob&id=ada", "x=1&%69d=bob&id=ada", "i%64=bob&id=ada", "id=bob&id=ada", "id=ada&id=bob", "id=ada;id=bob", "id=bob;id=ada", "id=ada&", "%zz=1&id=ada", "id=ada&%=1", "id=%61da&%69d=bob"]) {
      const { all } = await wire(web.port, `/q?${query}`, as.bob);
      expect([query, all.includes("of ada"), /x-borgo-cache: (hit|miss|stale)/i.test(all)]).toEqual([query, false, false]);
    }
  });

  test("without a guard, a copy is of the address it is kept under, however that is spelled", async () => {
    for (const [path, says] of [["/open?id=ada", "id ada"], ["/open?%69d=bob&id=ada", "id ada"], ["/open?id=ada&x=1", "id ada"], ["/open?id=bob&id=ada", "id bob"], ["/open?id=%61da", "id ada"], ["/open?id=a+b", "id a b"], ["/doc/ada", "doc ada"], ["/doc/a%20b", "doc a b"], ["/doc/a%2520b", "doc a%20b"], ["/doc/caf%C3%A9", "doc caf\u00e9"]] as const)
      for (let i = 0; i < 3; i++) expect([path, (await wire(web.port, path)).all.includes(`>${says}<`)]).toEqual([path, true]);
  });

  test("the copy everybody is given holds nothing of the browser that caused it", async () => {
    const says = (who: string) => ({ headers: { "user-agent": `agent-of-${who}`, accept: `text/html,x/${who}`, "x-any": who, "accept-language": "it", tracestate: `a=${who}`, traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" } });
    for (const until = Date.now() + 25_000; Date.now() < until && (await web.get("/clone", as.ada, says("ada"))).cache !== "hit"; ) await Bun.sleep(200);
    const { cache, main } = await web.get("/clone", as.bob, says("bob"));
    expect(cache).toBe("hit");
    for (const never of ["ada", "agent-of", "0af7651916cd43dd8448eb211c80319c", "traceparent"]) expect(main.replace("hello bob", "")).not.toContain(never);
  });

  test("who middleware.ts sends to another page does not take the copy from the others", async () => {
    await settle("/rw", as.ada);
    const ran = () => web.said.split("RAN rw").length;
    const before = ran();
    for (let i = 0; i < 5; i++) {
      expect((await web.get("/rw", as.bob)).main).not.toContain(SECRET);
      expect((await web.get("/rw", as.ada)).cache).toBe("hit");
    }
    expect(ran()).toBe(before);
  });

  test("a late part that would leave its template is where it stands, and nothing of the page is in it", async () => {
    await settle("/esc", as.ada);
    const { all } = await wire(web.port, "/esc", as.ada);
    const late = all.slice(all.indexOf("<p>after</p>"));
    expect(late).toContain('<script type="application/json">');
    expect(late).not.toContain("<p id=out>");
    expect((await web.get("/esc", as.ada)).main).toContain("<p id=out>ada</p><!-- <script>");
  });

  test("a form has its cookie before the slowest part is there", async () => {
    await settle("/never");
    const { all, by } = await wire(web.port, "/never");
    expect(by(2_500)).toContain("document.cookie=");
    expect(all.split("document.cookie=").length).toBe(2);
    expect(all).toContain("at last");
  });

  test("a guarded page with nothing live is drawn for nobody once, and not at every few seconds", async () => {
    for (let i = 0; i < 10; i++) await web.get("/nolive", as.ada);
    const ran = web.said.split("RAN nolive NOBODY").length;
    for (const until = Date.now() + 11_000; Date.now() < until; await Bun.sleep(300)) await web.get("/nolive", as.ada);
    expect(web.said.split("RAN nolive NOBODY").length).toBe(ran);
  });

  test("a page kept without a live part says once that it reads the session, and one that does not says nothing", async () => {
    await settle("/signed");
    await settle("/signed?again=1");
    await settle("/unsigned");
    for (let i = 0; i < 2; i++) await web.get("/away");
    expect((await web.get("/signed", as.ada)).main).toContain("for nobody");
    expect(web.said.split("pages/signed.tsx read the session").length).toBe(2);
    expect(web.said).toContain("BORGO_E4216");
    for (const file of ["unsigned", "away", "nolive", "q", "rw", "index"]) expect(web.said).not.toContain(`pages/${file}.tsx read the session`);
  });

  // last: its page is drawn whole for a while after
  test("what one visitor's branch did costs the others a while, and not the page for good", async () => {
    await settle("/fine-behind", as.ada);
    await settle("/fine", as.ada);
    expect((await web.get("/fine", as.eve)).main).toContain("no fine");
    expect(web.said).toContain("for the next 60 seconds");
    const bob = await web.get("/fine", as.bob);
    expect([bob.cache === "hit", bob.main]).toEqual([false, "<main><b>fine bob</b></main>"]);
    // behind a guard it still has a live component, though that is drawn with the page for now: not refused for good
    expect((await web.get("/fine-behind", as.eve)).main).toContain("no fine");
    const before = web.said.length;
    for (const until = Date.now() + 12_000; Date.now() < until && !web.said.slice(before).includes("/fine-behind: declares revalidate but"); await Bun.sleep(300)) await web.get("/fine-behind", as.ada);
    expect(web.said.slice(before)).toMatch(/\/fine-behind: declares revalidate but .*fine, which is live/);
    expect(web.said).not.toMatch(/\/fine-behind: declares revalidate but .*no live component/);
  });
});

test("a part that needed its page bars it for a minute", async () => {
  const lines: string[] = [];
  const at = { owner: {}, req: new Request("http://a.example/"), client: null };
  const lives = new Map([["one", { name: "one", file: "", fallback: null, draw: () => null }]]) as never;
  class Unsupported extends Error {
    reason = "a thing";
  }
  const parts = liveParts({ lives, engine: () => ({ Unsupported, renderToHtml: () => { throw new Unsupported(); } }) as never, layers: () => undefined, once: (_, line) => lines.push(line), report: () => {} });
  const drawn = await parts.draw({ name: "one", props: "{}", mode: 0, scope: 0, above: [] }, 0, at, () => ({}), (e) => e, "", (() => null) as never);
  expect(drawn).toHaveProperty("bar");
  expect(parts.barred("one")).toContain("a thing");
  expect(lines).toHaveLength(1);
  try {
    setSystemTime(Date.now() + 61_000);
    expect(parts.barred("one")).toBeUndefined();
  } finally {
    setSystemTime();
  }
});

test("a question that is not whole is no question", () => {
  const good = { build: "b", nonce: "", page: { bound: false }, parts: [{ name: "a", props: "{}", mode: 0, scope: 0, above: [] }] };
  expect(readLiveAsk(JSON.stringify(good))).toEqual(good as never);
  for (const text of ["", "{", "null", "1", "[]", "{}", '"x"', JSON.stringify({ ...good, parts: {} }), JSON.stringify({ ...good, parts: [null] }), JSON.stringify({ ...good, parts: [{ name: "a" }] }), JSON.stringify({ ...good, page: null }), JSON.stringify({ ...good, build: 1 }), JSON.stringify({ ...good, nonce: undefined })]) expect([text, readLiveAsk(text)]).toEqual([text, null]);
});

// useApi() in a whole app: a server component asks the app's api as the
// visitor whose page it is, with the client its page's loader has. Two
// visitors at once, and what one waits for gone on with by the other's
// request. By borgo's renderer, by react-dom/server and under borgo dev.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isLeftOut, LeftOut } from "../src/api-context";
import { readNavigation } from "../src/navigation-build";
import { buildApp, canServe, removeApp, startApp, type ServedApp } from "./served-app";
import { until } from "./patience";

setDefaultTimeout(60_000);

const page = (part: string, more = "", around = "<Part />") => `import { useApi } from "borgo-framework";
import * as React from "react";
import { batch, called, flush, held, hook } from "../lib/shared";
${more}
export const hydrate = false;
const Part = async (props: any) => { ${part} };
export default function Page(props: any) { return <main>${around}</main>; }
`;
const ME = `<b>{(await api("GET /api/me")).name}</b>`;
const card = (loader: string) => `import { defineCard } from "borgo-framework";
import { held } from "../lib/shared";
export const hydrate = false;
export const loader = ${loader};
export const card = defineCard<any>({ origin: "https://example.com", render: () => <div style={{ width: "100%", height: "100%", backgroundColor: "#123456" }} />, alt: () => "a card" });
export default function Page(props: any) { return <main><b>{props.name}</b></main>; }
`;
const says = (what: string) => `let said = ""; try { ${what} } catch (error) { said = error.message; } return <b>{said}</b>;`;
const FILES: Record<string, string> = {
  "api/api.go": `package api

import (
	"net/http"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }
type Me struct { Name string \`json:"name"\` }

var mu sync.Mutex
var asked = map[string]int{}

func who(r *http.Request) string {
	if u, ok := borgo.GetSession[User](r); ok { return u.Name }
	return "nobody"
}

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	borgo.JSON(w, http.StatusOK, true)
}

//borgo:route GET /api/me
func me(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, Me{who(r)}) }

//borgo:route GET /api/slow-me
func slowMe(w http.ResponseWriter, r *http.Request) {
	time.Sleep(300 * time.Millisecond)
	borgo.JSON(w, http.StatusOK, Me{who(r)})
}

//borgo:route GET /api/hello
func hello(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, "hello") }

//borgo:route GET /api/asked/{key}
func ask(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	asked[r.PathValue("key")]++
	borgo.JSON(w, http.StatusOK, asked[r.PathValue("key")])
}

//borgo:route POST /api/asked/{key}
func write(w http.ResponseWriter, r *http.Request) { ask(w, r) }

//borgo:route GET /api/gives
func gives(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "flavour", Value: "of-" + who(r), Path: "/"})
	borgo.JSON(w, http.StatusOK, true)
}

//borgo:route GET /api/flavour
func flavour(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie("flavour")
	if err != nil { borgo.JSON(w, http.StatusOK, "none"); return }
	borgo.JSON(w, http.StatusOK, c.Value)
}

//borgo:route GET /api/refuses
func refuses(w http.ResponseWriter, r *http.Request) { borgo.Error(w, http.StatusTeapot, "no") }
`,
  "api/ts.ts": `import { route } from "borgo-framework/server";
export const me = route("GET /api/ts-me", { handler: ({ session }) => ({ name: (session as { name?: string } | null)?.name ?? "nobody" }) });
`,
  "lib/shared.ts": `import { useApi } from "borgo-framework";
let waiting: (() => void)[] = [];
// a query of a library's own: it calls back from wherever it is settled
export const batch = () => ({ then(ok: (row: string) => void) { waiting.push(() => ok("row")); } });
export const flush = () => { const all = waiting; waiting = []; for (const one of all) one(); };
export const called = <T,>(ask: () => Promise<T>) => new Promise<T>((done, no) => batch().then(() => ask().then(done, no)));
// (in a file of its own the build does not see that it is called late: hook-calls.ts)
export const hook = () => useApi();
export const held: { api?: any; loaders?: any; leave?: () => void } = {};
`,
  "lib/client.tsx": `"use client";
import { useApi } from "borgo-framework";
export function Asks() { let said = ""; try { useApi(); said = "answered"; } catch (error) { said = (error as Error).message; } return <i>{said}</i>; }
export function Box({ children }: { children?: any }) { return <section>{children}</section>; }
`,
  "islands/Asks.tsx": `import { useApi } from "borgo-framework";
export default function Asks() { let said = ""; try { useApi(); said = "answered"; } catch (error) { said = (error as Error).message; } return <i>{said}</i>; }
`,
  "lib/kept.tsx": `import { useApi } from "borgo-framework";
import { keep, live } from "borgo-framework/keep";
import { held } from "./shared";
const Me = async () => { const api = useApi(); return <b>{(await api("GET /api/me")).name}</b>; };
const Hello = async () => { const api = useApi(); return <b>{await api("GET /api/hello")}</b>; };
export const Mine = keep("mine", { revalidate: 3600, per: ["visitor"] }, async () => <Me />);
export const Undeclared = keep("undeclared", { revalidate: 3600 }, async () => <Me />);
let drawn = 0;
export const Everybodys = keep("everybodys", { revalidate: 3600 }, async () => <p><Hello />{++drawn}</p>);
export const Stash = keep("stash", { revalidate: 3600, per: ["visitor"] }, async () => { held.api = useApi(); return <b>{(await held.api("GET /api/me")).name}</b>; });
export const Live = live("me", { fallback: <i>wait</i> }, async () => <Me />);
export const LiveStash = live("stash.live", { fallback: <i>wait</i> }, async () => { held.api = useApi(); return <b>{(await held.api("GET /api/me")).name}</b>; });
`,
  "pages/index.tsx": page(`const api = useApi(); return ${ME};`),
  "pages/ts.tsx": page(`const api = useApi(); return <b>{(await api("GET /api/ts-me")).name}</b>;`),
  "pages/flush.tsx": page(`await new Promise((done) => setTimeout(done, 5)); flush(); return <b>flushed</b>;`),
  // ...and once a part of the page was taken up again, which react-dom leaves with its contexts open
  "pages/flush-open.tsx": page(`await new Promise((done) => setTimeout(done, props.ms)); if (props.last) flush(); return <b>{props.ms}</b>;`, "", "<><Part ms={5} /><Part ms={60} last /></>"),
  "pages/hook.tsx": page(`const api = useApi(); await batch(); return ${ME};`),
  "pages/called.tsx": page(`const api = useApi(); return <b>{(await called(() => api("GET /api/me"))).name}</b>;`),
  // a component that is drawn for the first time in what react takes up again
  "pages/resumed.tsx": page(`const api = useApi(); return ${ME};`, `const Row = ({ children }: any) => <>{(React as any).use(batch())}{children}</>;`, "<Row><Part /></Row>"),
  "pages/streamed.tsx": page(`const api = useApi(); return <b>{(await api("GET /api/slow-me")).name}</b>;`, "", "<React.Suspense fallback={<i>wait</i>}><Part /></React.Suspense>"),
  "pages/late.tsx": page(`await new Promise((done) => setTimeout(done, 5)); ${says(`hook(); said = "answered";`)}`),
  "pages/own.tsx": page(
    `const own = async (render: any) => { let said = ""; const text = await new Response(await render(<Asks tell={(one: string) => (said = one)} />, { onError() {} })).text().catch(() => ""); return said || text; };
     let sync = ""; renderToString(<Asks tell={(one: string) => (sync = one)} />);
     return <b>{[sync, await own(edge), await own(same)].join(" | ")}</b>;`,
    `import { renderToString } from "react-dom/server";\nimport { renderToReadableStream as same } from "react-dom/server";\nimport { renderToReadableStream as edge } from "react-dom/server.edge";
const Asks = ({ tell }: any) => { try { useApi(); tell("answered"); } catch (error) { tell((error as Error).message); } return "x"; };`,
  ),
  "pages/jar.tsx": page(`const api = useApi(); return <b>{props.first} {await api("GET /api/flavour")}</b>;`, `export const loader = async ({ api }: any) => { await api("GET /api/gives"); return { first: "loaded" }; };`, "<Part {...props} />"),
  "pages/gives.tsx": page(`const api = useApi(); await api("GET /api/gives"); return <b>{await api("GET /api/flavour")}</b>;`),
  "pages/gives-late.tsx": page(`const api = useApi(); await new Promise((done) => setTimeout(done, 50)); await api("GET /api/gives"); return <b>{await api("GET /api/flavour")}</b>;`, "", "<React.Suspense fallback={<i>wait</i>}><Part /></React.Suspense>"),
  "pages/writes.tsx": page(`const api = useApi() as any; ${says(`await api("POST /api/asked/{key}", { params: { key: "writes" } }); said = "written";`)}`),
  "pages/count.tsx": page(`const api = useApi(); return <b>{await api("GET /api/asked/{key}", { params: { key: props.k } })}</b>;`, `export const loader = ({ request }: any) => ({ k: new URL(request.url).searchParams.get("k") });`, "<Part {...props} />"),
  "pages/twice.tsx": page(`const api = useApi(); return <b>{await api("GET /api/asked/{key}", { params: { key: props.k } })}</b>;`, `export const loader = ({ request }: any) => ({ k: new URL(request.url).searchParams.get("k") });`, "<Part {...props} /><Part {...props} />"),
  "pages/once.tsx": page(`const api = useApi(); return <b>{await task(api, props.k)}</b>;`, `import { cache } from "borgo-framework/cache";\nconst task = cache((api: any, key: string) => api("GET /api/asked/{key}", { params: { key } }));\nexport const loader = ({ request }: any) => ({ k: new URL(request.url).searchParams.get("k") });`, "<Part {...props} /><Part {...props} />"),
  "pages/fails.tsx": page(`const api = useApi(); ${says(`await api("GET /api/refuses"); said = "answered";`)}`),
  "pages/client.tsx": page(`const api = useApi(); return ${ME};`, `import { Asks, Box } from "../lib/client";`, "<Asks /><Box><Part /></Box>"),
  "pages/island.tsx": page(`const api = useApi(); return ${ME};`, `import { Island } from "borgo-framework";`, `<Island name="Asks" /><Part />`),
  "pages/hydrated.tsx": `import { useApi } from "borgo-framework";\nexport default function Page() { let said = ""; try { useApi(); said = "answered"; } catch (error) { said = (error as Error).message; } return <main><b>{said}</b></main>; }\n`,
  "pages/copy.tsx": page(`const api = useApi(); return ${ME};`, "export const revalidate = 3600;"),
  "pages/mine.tsx": page("return null;", `import { Mine } from "../lib/kept";`, "<Mine />"),
  "pages/undeclared.tsx": page("return null;", `import { Undeclared } from "../lib/kept";`, "<Undeclared />"),
  "pages/everybodys.tsx": page("return null;", `import { Everybodys } from "../lib/kept";`, "<Everybodys />"),
  "pages/stash-kept.tsx": page("return null;", `import { Stash } from "../lib/kept";`, "<Stash />"),
  "pages/stash-live.tsx": page("return null;", `import { LiveStash } from "../lib/kept";\nexport const revalidate = 3600;`, "<LiveStash />"),
  "pages/live.tsx": page("return null;", `import { Live } from "../lib/kept";\nexport const revalidate = 3600;`, "<Live />"),
  // (a context of the app's with no name, as those of borgo's own must not be taken for)
  "pages/live-under.tsx": page("return null;", `import { Live } from "../lib/kept";\nexport const revalidate = 3600;\nconst Nameless = React.createContext(0);`, "<Nameless.Provider value={1}><Live /></Nameless.Provider>"),
  // the rest of a page with a live component is everybody's, and asks in what another request settles
  "pages/live-called.tsx": page(`const api = useApi(); return <b>{(await called(() => api("GET /api/me"))).name}</b>;`, `import { Live } from "../lib/kept";\nexport const revalidate = 3600;`, "<><Part /><Live /></>"),
  // the hook in a callback, and a component that runs what others wait for while it is being drawn
  "pages/hook-called.tsx": page(says(`said = await called(async () => (await hook()("GET /api/me")).name);`)),
  "pages/flush-now.tsx": page(`flush(); return <b>flushed</b>;`),
  "pages/stash.tsx": page(`const api = useApi(); held.api = api; return ${ME};`),
  "pages/stash-open.tsx": page(`const api = useApi(); held.api = api; await new Promise<void>((done) => (held.leave = done)); return ${ME};`),
  "pages/stash-now.tsx": page(`held.api = useApi(); return <b>kept</b>;`).replace("const Part = async", "const Part ="),
  "pages/stash-fails.tsx": page(`held.api = useApi(); throw new Error("it fails there");`),
  "pages/boxed.tsx": page(`const api = useApi(); return <b>{await api("GET /api/asked/{key}", { params: { key: props.k } })}</b>;`, `import { Box } from "../lib/client";\nexport const loader = ({ request }: any) => ({ k: new URL(request.url).searchParams.get("k") });`, "<Part {...props} /><Box><Part {...props} /></Box>"),
  "pages/both-fail.tsx": page(`const api = useApi(); const [a, b] = [api("GET /api/refuses"), api("GET /api/refuses")]; await a.catch(() => {}); await new Promise((done) => setTimeout(done, 100)); ${says("await b;")}`),
  "pages/own-waits.tsx": page(
    `let said = ""; await new Response(await edge(<Row><Asks tell={(one: string) => (said = one)} /></Row>, { onError() {} })).text().catch(() => ""); return <b>{said}</b>;`,
    `import { renderToReadableStream as edge } from "react-dom/server.edge";
const Row = ({ children }: any) => <>{(React as any).use(batch())}{children}</>;
const Asks = ({ tell }: any) => { try { useApi(); tell("answered"); } catch (error) { tell((error as Error).message); } return "x"; };`,
  ),
  // what was kept of another's page, asked by one whose copy is everybody's
  // cards: one whose loader asks with the client it is given, one with another visitor's
  "pages/carded.tsx": card(`({ api }: any) => api("GET /api/me")`),
  "pages/carded-held.tsx": card(`() => held.api("GET /api/me").catch(() => ({ name: "over" }))`),
  "pages/copy-held.tsx": page(says(`said = (await held.api("GET /api/me")).name;`), "export const revalidate = 3600;"),
  "pages/stash-loader.tsx": page("return <b>kept</b>;", "export const loader = ({ api }: any) => { held.api = api; return {}; };"),
  "pages/keys.tsx": page(
    `const api = useApi() as any; const said: string[] = []; for (const [who, ask] of [["component", api], ...(props.keys[0].startsWith("GET ") ? [["loader", held.loaders]] : [])]) for (const key of props.keys) { try { await ask(key); said.push(who + " answered " + JSON.stringify(key)); } catch (error: any) { said.push(error.message); } } return <b>{said.join(" | ")}</b>;`,
    `export const loader = ({ api, request }: any) => { held.loaders = api; return { keys: JSON.parse(new URL(request.url).searchParams.get("keys")!) }; };`,
    "<Part {...props} />",
  ),
  "pages/stashed.tsx": page(says(`said = (await held.api("GET /api/me")).name;`)),
  "pages/leave.tsx": page(`held.leave!(); return <b>left</b>;`),
  "pages/_404.tsx": page(`const api = useApi(); return ${ME};`),
};

describe.skipIf(!canServe)("useApi() asks as the visitor whose page it is", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(FILES, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_RENDER_PROCESSES: "1", BORGO_CSRF: "0" });
  }, 400_000);
  afterAll(() => removeApp(app?.dir ?? ""), 60_000);

  for (const [who, command, env] of [["borgo's renderer", "start", {}], ["react-dom/server", "start", { BORGO_SSR: "react" }], ["borgo dev", "dev", { NODE_ENV: "development" }]] as const) {
    describe(who, () => {
      const dev = command === "dev", react = "BORGO_SSR" in env;
      let web: ServedApp;
      let [ada, bob] = ["", ""];
      const get = (path: string, cookie = "", init: RequestInit = {}) => fetch(`${web.base}${path}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as object) }, signal: init.signal ?? AbortSignal.timeout(20_000) });
      const read = (text: string) => {
        const main = /<main[^>]*>(.*?)<\/main>/s.exec(text.replace(/<!--.*?-->/gs, ""))?.[1] ?? text.slice(0, 600);
        return main.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/^<b>([^]*)<\/b>$/, "$1");
      };
      const main = async (path: string, cookie = "") => read(await (await get(path, cookie)).text());
      const signIn = async (name: string) => (await get(`/api/login/${name}`, "", { method: "POST" })).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
      // one waits, and the other's request goes on with it
      const crossed = async (path: string, flushes = "/flush") => {
        const said = [];
        for (const [waits, settles] of [[bob, ada], [ada, bob]] as const) {
          const asked = main(path, waits);
          await Bun.sleep(250);
          for (let i = 0; i < 3; i++) await main(flushes, settles);
          said.push(await asked);
        }
        return said;
      };
      beforeAll(async () => {
        web = await startApp(app, env, [], command);
        [ada, bob] = await Promise.all([signIn("ada"), signIn("bob")]);
        await main("/", bob);
        await Bun.sleep(1_500);
      }, 120_000);
      afterAll(() => web?.stop(), 30_000);

      test("two visitors at once, of a route in Go and of one in TypeScript, and on the page of an error", async () => {
        for (const path of ["/", "/ts", "/no-such-page", "/streamed"]) {
          const all = await Promise.all([get(path, ada), get(path, bob), get(path), get(path, ada)]);
          const said = await Promise.all(all.map((res) => res.text()));
          for (const [i, name] of ["ada", "bob", "nobody", "ada"].entries()) {
            expect([path, said[i]!.replace(/<!--.*?-->/gs, "")]).toEqual([path, expect.stringContaining(`<b>${name}</b>`)]);
            for (const other of ["ada", "bob", "nobody"]) if (other !== name) expect(said[i]).not.toContain(`<b>${other}</b>`);
          }
        }
      });
      test("after what another visitor's request settled", async () => {
        for (const path of ["/hook", "/called"]) expect([path, await crossed(path)]).toEqual([path, ["bob", "ada"]]);
        expect(await crossed("/resumed")).toEqual(["row<b>bob</b>", "row<b>ada</b>"]);
      });
      test("after an await, and in a render of the component's own, it answers nobody", async () => {
        expect(await main("/late", ada)).toContain("called where no component is being drawn");
        for (const cookie of [ada, bob]) {
          const said = (await main("/own", cookie)).split(" | ");
          expect(said).toHaveLength(3);
          for (const one of said) expect(one).toMatch(/outside of a server page|in a render the app started itself|cannot be told whose/);
        }
        for (const flushes of ["/flush", "/flush-open"]) for (const said of await crossed("/own-waits", flushes)) expect(said).toMatch(/outside of a server page|in a render the app started itself|cannot be told whose/);
      });
      test("the hook in a callback: refused where no component is drawn, and where one is it cannot be told from that one's", async () => {
        for (const said of await crossed("/hook-called")) expect(said).toContain("called where no component is being drawn");
        // (written in docs/typed-bridge.md: a hook in a callback is the page's of whoever runs it, for any React context)
        expect(await crossed("/hook-called", "/flush-now")).toEqual(["ada", "bob"]);
      });
      test("it is the client of the loader: a cookie that one was given is in what the component asks, and goes to the browser", async () => {
        const jar = await get("/jar", ada);
        expect(read(await jar.text())).toBe("loaded of-ada");
        expect(jar.headers.getSetCookie().filter((one) => one.startsWith("flavour="))).toHaveLength(1);
        const gives = await get("/gives", bob);
        expect(read(await gives.text())).toBe("of-bob");
        expect(gives.headers.getSetCookie().join()).toContain("flavour=of-bob");
      });
      test("a cookie that comes when the headers have left is said", async () => {
        const res = await get("/gives-late", ada);
        expect(res.headers.getSetCookie().join()).not.toContain("flavour");
        expect(await res.text()).toContain("<b>of-ada</b>");
        expect(web.said()).toMatch(/\/gives-late: GET \/api\/gives, asked by a component under <Suspense>, answered with a cookie \(flavour\).*BORGO_E4218/);
      });
      test("it reads, and writes nothing", async () => {
        expect(await main("/writes", ada)).toMatch(/"POST \/api\/asked\/\{key\}" is no GET.*BORGO_E4217/);
        expect(await (await get("/api/asked/writes")).json()).toBe(1);
        expect(await main("/fails", ada)).toContain("GET /api/refuses responded 418");
        // (one that fails before it is awaited is its component's error, and no line of the log)
        expect(await main("/both-fail", ada)).toContain("GET /api/refuses responded 418");
        expect(web.said()).not.toContain("rejected with nobody waiting");
      });
      test("asked twice in a page it is two calls, and one with cache()", async () => {
        // (nothing of the second drawing of borgo dev reaches the api)
        await main(`/count?k=count${who}`);
        await Bun.sleep(dev ? 1_500 : 0);
        expect(await main(`/count?k=count${who}`)).toBe("2");
        expect((await main(`/twice?k=twice${who}`)).replace(/<\/?b>/g, "").split("").sort().join("")).toBe("12");
        const once = await main(`/once?k=once${who}`);
        expect(once).toBe(react ? once : "1</b><b>1");
      });
      test("in a client component, an island and a page that hydrates it is refused; a server child of one asks", async () => {
        const client = await main("/client", ada);
        expect(client).toMatch(/<i>useApi\(\) was called in a client component or an island.*BORGO_E4217/);
        expect(client).toContain("<section><b>ada</b></section>");
        const island = await main("/island", bob);
        expect(island).toMatch(/<i>useApi\(\) was called in a client component or an island.*BORGO_E4217/);
        expect(island).toContain("<b>bob</b>");
        expect(await main("/hydrated", ada)).toMatch(/outside of a server page \(hydrate = false\): a page that hydrates.*BORGO_E4217/);
      });
      test("on the copy for everybody it asks as nobody, as the loader does there", async () => {
        // (borgo dev keeps no page)
        for (const [cookie, name] of [[ada, "ada"], ["", "nobody"], [bob, "bob"]] as const) expect(await main("/copy", cookie)).toBe(dev ? name : "nobody");
      });
      test("in a kept component it is held to what that one declares", async () => {
        for (let i = 0; i < 2; i++) expect([await main("/mine", ada), await main("/mine", bob)]).toEqual(["ada", "bob"]);
        const page = await main("/undeclared", ada);
        if (!dev) expect([page, await main("/undeclared", bob)]).toEqual(["ada", "bob"]);
        if (!react) expect(web.said() + page).toMatch(/read the session through GET \/api\/me, and does not declare it.*BORGO_E4210/);
        const first = await main("/everybodys", ada);
        expect(first).toMatch(/^<p><b>hello<\/b>\d+<\/p>$/);
        if (!dev && !react) expect(await main("/everybodys", bob)).toBe(first);
      });
      test("in a live component of a kept page it is of who asks", async () => {
        for (let i = 0; i < 2; i++) for (const [cookie, name] of [[ada, "ada"], [bob, "bob"], ["", "nobody"]] as const) expect(await (await get("/live", cookie)).text()).toContain(`<b>${name}</b>`);
        if (!dev && !react) {
          for (const path of ["/live", "/live-under"]) {
            await main(path, bob);
            await main(path, bob);
            const kept = await get(path, ada);
            expect([path, (await kept.text()).includes("<b>ada</b>"), kept.headers.get("x-borgo-cache")]).toEqual([path, true, "hit"]);
          }
        }
      });
      if (!dev && !react)
        test("what the rest of that page read is found, whoever's request goes on with it", async () => {
          for (let i = 0; i < 2; i++) {
            let done = false;
            const asked = get("/live-called", ada).finally(() => (done = true));
            while (!done) {
              await main("/flush", bob);
              await Bun.sleep(50);
            }
            expect((await asked).headers.get("x-borgo-cache")).not.toBe("hit");
          }
          expect(web.said()).toMatch(/pages\/live-called\.tsx is not kept: <me> on it is live.*read the session, through GET \/api\/me/);
        });
      test("once its page is over it answers nobody, whoever kept it", async () => {
        for (const path of ["/stash", "/stash-kept", "/stash-live"]) {
          expect([path, await (await get(path, ada)).text()]).toEqual([path, expect.stringContaining("<b>ada</b>")]);
          for (const cookie of [bob, ada, ""]) expect([path, await main("/stashed", cookie)]).toEqual([path, expect.stringMatching(/the page it was given for was over.*BORGO_E4217/)]);
        }
        await get("/stash", ada, { method: "HEAD" });
        expect(await main("/stashed", bob)).toContain("the page it was given for was over");
        expect((await get("/stash-fails", ada)).status).toBe(500);
        expect(await main("/stashed", bob)).toContain("the page it was given for was over");
      });
      test("while its page is being drawn it is that page's visitor's, and no longer when that one leaves", async () => {
        const open = main("/stash-open", ada);
        // (written in docs/typed-bridge.md: who holds it asks as ada)
        await until("the client of ada's page", async () => (await main("/stashed", bob)) === "ada");
        await main("/leave", bob);
        expect(await open).toBe("ada");
        const left = new AbortController();
        const gone = get("/stash-open", ada, { signal: left.signal }).catch(() => {});
        await until("the client of ada's next page", async () => (await main("/stashed", bob)) === "ada");
        left.abort();
        await gone;
        await until("the renderer's word of it", async () => (await main("/stashed", bob)).includes("its visitor had left"));
        await main("/leave", bob);
      });
      if (!dev)
        test("a client kept from another visitor's page puts nobody in the copy for everybody", async () => {
          const open = main("/stash-open", ada);
          await until("the client of ada's page", async () => (await main("/stashed", bob)) === "ada");
          for (let i = 0; i < 2; i++) await main("/copy-held", bob);
          expect(web.said()).toMatch(/\/copy-held asked GET \/api\/me with the client of another page.*not kept.*BORGO_E4217/);
          await main("/leave", bob);
          expect(await open).toBe("ada");
          for (const cookie of ["", bob]) expect(await main("/copy-held", cookie)).toContain("the page it was given for was over");
          // (the client a loader was handed does not end with its page: who holds it is answered, and nothing is kept of it)
          await main("/stash-loader", ada);
          for (let i = 0; i < 2; i++) expect((await get("/copy-held", bob)).headers.get("x-borgo-cache")).not.toBe("hit");
          await main("/copy", ada);
          expect((await get("/copy", bob)).headers.get("x-borgo-cache")).toBe("hit");
          // a card's loader asks on a request of its own, which is nobody's, and is the card's: one drawing for everybody
          const cards = [];
          for (const path of ["/og/carded.png", "/og/carded.png", "/og/carded-held.png", "/og/carded-held.png"]) cards.push(await get(path, bob));
          expect(cards.map((res) => [res.status, res.headers.get("content-type")])).toEqual(cards.map(() => [200, "image/png"]));
          // (the first may be a hit too: the copies of the app before this one, of the same build, are on the disk)
          expect(cards.slice(1).map((res) => res.headers.get("x-borgo-cache"))).toEqual(["hit", "bypass", "bypass"]);
          expect(web.said()).not.toMatch(/\/og\/carded\.png asked/);
          expect(web.said()).toMatch(/\/og\/carded-held\.png asked GET \/api\/me with the client of another page/);
        });
      test("a key that is no path of the api, or no plain GET, is sent nowhere", async () => {
        const heard: string[] = [];
        const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (heard.push(req.url), Response.json("x")) });
        try {
          const paths = [`@127.0.0.1:${other.port}/x`, `//127.0.0.1:${other.port}/x`, `/\\127.0.0.1:${other.port}/x`, `/\t/127.0.0.1:${other.port}/x`, `http://127.0.0.1:${other.port}/x`, `\\x`, "x", "", " /api/asked/key"];
          const methods = ["\tPOST", "\nPOST", "\ufeffPOST", "\u00a0POST", "post", "get", "GET\t", "HEADS"];
          const said = (await main(`/keys?keys=${encodeURIComponent(JSON.stringify(paths.map((path) => `GET ${path}`)))}`, ada)).split(" | ");
          expect(said).toHaveLength(paths.length * 2);
          for (const one of said) expect(one).toMatch(/^api GET .*: expected "METHOD \/path"$/s);
          const writes = (await main(`/keys?keys=${encodeURIComponent(JSON.stringify(methods.map((one) => `${one} /api/asked/key${command}${react}`)))}`, ada)).split(" | ");
          expect(writes).toHaveLength(methods.length);
          for (const one of writes) expect(one).toMatch(/is no GET.*BORGO_E4217/);
          expect(heard).toEqual([]);
          expect(await main(`/count?k=key${command}${react}`)).toBe("1");
        } finally {
          other.stop(true);
        }
      });
      if (!react && !dev)
        test("in an answer to a navigation", async () => {
          const { build } = readNavigation(join(app.dir, ".borgo"))!;
          const nav = async (path: string, cookie: string) => (await get(`${path}?__borgo=nav&__borgo_build=${build}`, cookie, { headers: { "X-Borgo-Nav": "1" } })).text();
          for (const path of ["/", "/streamed", "/client", "/mine"]) {
            const [mine, his] = await Promise.all([nav(path, ada), nav(path, bob)]);
            expect([path, mine.includes('"ada"'), mine.includes('"bob"'), his.includes('"bob"'), his.includes('"ada"')]).toEqual([path, true, false, true, false]);
          }
          for (const path of ["/stash", "/stash-now", "/stash-fails"]) {
            await nav(path, ada);
            expect([path, await main("/stashed", bob)]).toEqual([path, expect.stringContaining("the page it was given for was over")]);
          }
          // (a server child of a client component is drawn once: useApi() reads nothing that one provides)
          await (await get(`/boxed?k=boxed&__borgo=nav&__borgo_build=${build}`, ada, { headers: { "X-Borgo-Nav": "1" } })).text();
          expect(await (await get("/api/asked/boxed")).json()).toBe(3);
        });
      if (dev)
        test("the second drawing is given the answers of the first", async () => {
          expect(web.said()).not.toMatch(/pages\/(index|ts|hook|count|streamed|client|island|mine)\.tsx is not drawn a second time|BORGO_E4220/);
        });
    });
  }
});

// what an app has that turned nothing on: react-dom/server, and islands of no scope
describe.skipIf(!canServe)("an app without Intarsio, and borgo export", () => {
  const only = ["api/api.go", "api/ts.ts", "lib/shared.ts", "islands/Asks.tsx", "pages/index.tsx", "pages/hook.tsx", "pages/flush.tsx", "pages/flush-open.tsx", "pages/late.tsx", "pages/jar.tsx", "pages/streamed.tsx", "pages/island.tsx", "pages/hydrated.tsx", "pages/writes.tsx", "pages/own.tsx", "pages/own-waits.tsx"];
  const files = Object.fromEntries(only.map((file) => [file, FILES[file]!]));
  let app: Awaited<ReturnType<typeof buildApp>>;
  afterAll(() => removeApp(app?.dir ?? ""), 60_000);
  test("two visitors, what the browser draws too, and a file for everybody", async () => {
    app = await buildApp({ ...files, "pages/filed.tsx": page(`const api = useApi(); return <b>{await api("GET /api/hello")} {(await api("GET /api/me")).name}</b>;`, "export const prerender = true;"), "pages/unsaid.tsx": page(says(`said = await useApi()("GET /api/hello");`)),
      "pages/stash-open.tsx": page(`held.api = useApi(); await new Promise<void>((done) => (held.leave = done)); flush(); await new Promise((done) => setTimeout(done, 300)); return <b>left</b>;`),
      "pages/copy-resumed.tsx": page(says(`said = (await held.api("GET /api/me")).name;`), `import { use } from "react";\nexport const revalidate = 3600;\nconst Row = ({ children }: any) => <>{(use as any)(batch())}{children}</>;`, "<Row><Part /></Row>"),
      "pages/leave.tsx": page(`held.leave!(); return <b>left</b>;`) }, { BORGO_ENGINE: undefined, BORGO_NAVIGATION: undefined, BORGO_CSRF: "0" });
    const web = await startApp(app);
    try {
      const signIn = async (name: string) => (await fetch(`${web.base}/api/login/${name}`, { method: "POST" })).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
      const get = async (path: string, cookie: string) => (await fetch(`${web.base}${path}`, { headers: { cookie }, signal: AbortSignal.timeout(20_000) })).text();
      const [ada, bob] = await Promise.all([signIn("ada"), signIn("bob")]);
      for (const path of ["/", "/streamed", "/island"]) {
        const [mine, his] = await Promise.all([get(path, ada), get(path, bob)]);
        expect([path, mine.includes("<b>ada</b>"), mine.includes("<b>bob</b>"), his.includes("<b>bob</b>"), his.includes("<b>ada</b>")]).toEqual([path, true, false, true, false]);
      }
      // (a page that comes to its wait late, or is drawn again, waits for another)
      const flushed = async (asked: Promise<string>, by = "/flush") => {
        let over = false;
        const answer = asked.finally(() => (over = true));
        for (let i = 0; i < 60 && !over; i++) {
          await get(by, bob);
          await Bun.sleep(100);
        }
        return answer;
      };
      expect(await flushed(get("/hook", ada))).toContain("<b>ada</b>");
      expect(await get("/late", ada)).toContain("called where no component is being drawn");
      // (nothing of this app has React followed)
      for (const said of (await get("/own", ada)).split(" | ")) expect(said).toMatch(/outside of a server page|in a render the app started itself/);
      expect(await flushed(get("/own-waits", ada), "/flush-open")).toContain("in a render the app started itself");
      expect(await get("/jar", ada)).toMatch(/loaded(<!-- -->| )+of-ada/);
      expect(await get("/island", ada)).toContain("called in a client component or an island");
      expect(await get("/hydrated", ada)).toContain("outside of a server page");
      expect(await get("/writes", ada)).toContain("is no GET");
      // a copy for everybody that ada's request resumes, asking with the client her page left in a module
      const open = get("/stash-open", ada);
      await Bun.sleep(1_000);
      const copy = get("/copy-resumed", bob);
      await Bun.sleep(1_000);
      await get("/leave", bob);
      await open;
      await flushed(copy);
      expect(web.said()).toMatch(/\/copy-resumed asked GET \/api\/me with the client of another page.*not kept.*BORGO_E4217/);
      expect(await flushed(get("/copy-resumed", ""))).not.toContain("<b>ada</b>");
    } finally {
      await web.stop();
    }
    // (those wait for another visitor, and in an export there is none)
    for (const file of ["hook", "own-waits", "stash-open", "copy-resumed", "leave"]) rmSync(join(app.dir, `pages/${file}.tsx`));
    // (no page with a loader is in it, so nothing but the component needs the api)
    const said = await app.run([process.execPath, join(import.meta.dir, "../src/cli.ts"), "export"], 200_000);
    for (const path of ["/unsaid", "/late"]) expect([path, await Bun.file(join(app.dir, `dist/site${path}/index.html`)).exists()]).toEqual([path, path === "/late"]);
    expect(said).toMatch(/\/unsaid\s+.*skipped.*a component that asks the api, without `export const prerender = true`/);
    // one line, and not an error of the app with borgo's insides under it
    expect(said).not.toMatch(/the page has a component that asks|^\s+at /m);
    expect(await Bun.file(join(app.dir, "dist/site/filed/index.html")).text()).toMatch(/<b>hello(<!-- -->| )+nobody<\/b>/);
  }, 400_000);
});

test("no api client sends a key that is another address or a method with something before it, the browser's neither", async () => {
  const { makeApiClient } = await import("../src/api");
  const sent: string[] = [];
  const api = makeApiClient("http://127.0.0.1:3001", { cookie: "session" }, undefined, 0, async (url, init) => (sent.push(`${init.method} ${url}`), Response.json(1))) as (route: string, options?: object) => Promise<unknown>;
  for (const key of ["GET @host/x", "GET 5/x", "GET .evil/x", "GET //host/x", "GET /\\host/x", "GET /\t/host/x", "GET https://host/x", "GET  /x", "GET ", "/x", "\tPOST /x", "\ufeffPOST /x", "GET\t /x", "GET\nPOST /x", "GET /../__borgo/purged", "GET /api/../x", "GET /api/%2E%2e/x", "GET /api\\..\\x", "GET /api/.", "GET /api/./x?a=1", "GET /api/.\t./x", "GET /api/x\n"]) {
    const said = await api(key).then(() => "sent", (error) => error.message);
    expect([key, said]).toEqual([key, `api ${key}: expected "METHOD /path"`]);
  }
  expect(sent).toEqual([]);
  await api("GET /");
  await api("GET /{$}");
  await api("DELETE /api/{rest...}", { params: { rest: "@host/a b" } });
  expect(sent).toEqual(["GET http://127.0.0.1:3001/", "GET http://127.0.0.1:3001/", "DELETE http://127.0.0.1:3001/api/%40host/a%20b"]);
});
test("where no server drew the page it throws, and says what to use", async () => {
  const { api, useApi } = await import("../src/index");
  const before = (globalThis as any)[Symbol.for("borgo.api")];
  delete (globalThis as any)[Symbol.for("borgo.api")];
  // a test of the browser's side, in a file run before this one, may have
  // left the address of a page behind
  const address = Object.getOwnPropertyDescriptor(globalThis, "location");
  delete (globalThis as any).location;
  try {
    expect(() => useApi()).toThrow(/for a component of a server page \(hydrate = false\).*BORGO_E4217/);
    expect(() => (api as (route: string) => unknown)("GET /api/tasks")).toThrow(/const api = useApi\(\)/);
  } finally {
    if (before) (globalThis as any)[Symbol.for("borgo.api")] = before;
    if (address) Object.defineProperty(globalThis, "location", address);
  }
});

test("a page that borgo export leaves out is silent about itself alone", () => {
  const kept = new LeftOut("asks", "/menu");
  expect(["/menu", "/written"].map((path) => isLeftOut(kept, new Request(`http://a.example${path}?x=1`)))).toEqual([true, false]);
  expect(isLeftOut(new Error("asks"), new Request("http://a.example/menu"))).toBe(false);
});

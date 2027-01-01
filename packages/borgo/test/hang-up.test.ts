// What a visitor who hangs up leaves running. Nothing of it is cancelled: a call to
// the api may be somebody else's as well, by a promise the app keeps in a module. It
// is counted instead, once they have left (src/visits.ts), and so are the fills of kept components
// (src/keep-places.ts): a client waits for what it left, and nobody else does.
// `request.signal` says who left, to whoever hands it on.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { connect } from "node:net";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

const SERVER = "export const hydrate = false;\n";
const slow = (id: string) => `api("GET /api/slow/{id}", { params: { id: ${id} } })`;
const app = builtApp("hang-ups", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>hang up</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "hangups/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api

import (
	"net/http"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Count struct {
	Began int \`json:"began"\`
	Ended int \`json:"ended"\`
	Left  int \`json:"left"\`
	Now   int \`json:"now"\`
	Most  int \`json:"most"\`
}

var (
	mu     sync.Mutex
	counts = map[string]*Count{}
)

func on(name string, do func(*Count)) {
	mu.Lock()
	defer mu.Unlock()
	if counts[name] == nil {
		counts[name] = &Count{}
	}
	do(counts[name])
}

func work(w http.ResponseWriter, r *http.Request, name string) {
	on(name, func(c *Count) { c.Began++; c.Now++; c.Most = max(c.Most, c.Now) })
	defer on(name, func(c *Count) { c.Now-- })
	select {
	case <-time.After(1200 * time.Millisecond):
		on(name, func(c *Count) { c.Ended++ })
		borgo.JSON(w, http.StatusOK, "done "+name)
	case <-r.Context().Done():
		on(name, func(c *Count) { c.Left++ })
	}
}

// the number of the page is not in the name: /api/slow/bound-7 counts for "bound"
//borgo:route GET /api/slow/{id}
func slow(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("id")
	for i := range name {
		if name[i] == '-' {
			name = name[:i]
			break
		}
	}
	work(w, r, name)
}

//borgo:route POST /api/write/{id}
func write(w http.ResponseWriter, r *http.Request) { work(w, r, r.PathValue("id")) }

//borgo:route GET /api/stuck
func stuck(w http.ResponseWriter, r *http.Request) {
	on("stuck", func(c *Count) { c.Began++ })
	<-r.Context().Done()
}

//borgo:route GET /api/count/{id}
func count(w http.ResponseWriter, r *http.Request) {
	var said Count
	on(r.PathValue("id"), func(c *Count) { said = *c })
	borgo.JSON(w, http.StatusOK, said)
}
`,
  "lib/memo.ts": `const asked: Record<string, Promise<unknown>> = {};
// asked once for everybody, as a menu or a site's settings are
export const memo = (api: any, id: string) => (asked[id] ??= ${slow("id")});
const fetched: Record<string, Promise<unknown>> = {};
// the same mistake with a signal of one's own handing on: it is the app's, and is said
export const handed = (id: string, url: string, signal: AbortSignal) => (fetched[id] ??= fetch(url, { signal, headers: { "X-Borgo-Internal": process.env.BORGO_INTERNAL_KEY! } }).then((res) => res.json()));
`,
  "lib/parts.tsx": `import { keep, live } from "borgo-framework/keep";
import { memo } from "./memo";
export const MemoPart = live("memo-part", { fallback: <em>wait</em> }, async (_: object, { api }) => <b>part {await memo(api, "memolive") as string}</b>);
export const Kept = keep("kept", { revalidate: 60 }, async ({ id }: { id: string }, { api }) => <b>kept {await ${slow("id")}}</b>);
export const Quick = keep("quick", { revalidate: 60 }, ({ id }: { id: string }) => <b>quick {id}</b>);
export const Part = live("part", { fallback: <em>wait</em> }, async (_: object, { api }) => <b>part {await ${slow('"part"')}}</b>);
`,
  "pages/_layout.tsx": `import { onServerError } from "borgo-framework";\nonServerError((error: any) => console.log("REPORTED " + error?.message));\nexport default ({ children }: any) => <div>{children}</div>;\n`,
  "pages/index.tsx": `${SERVER}export default () => <main>home</main>;\n`,
  // the four doors of a loader: a document and the props of a page that hydrates, a document and a navigation of one that does not
  "pages/mine/[id].tsx": `export const loader = async ({ api, params, request }: any) => {
  request.signal.addEventListener("abort", () => console.log("SIGNAL " + params.id));
  void ${slow('"alone-" + params.id')};
  return { word: await ${slow("params.id")} };
};
export default ({ word }: any) => <main>{word}</main>;
`,
  "pages/server/[id].tsx": `${SERVER}export const loader = async ({ api, params }: any) => ({ word: await ${slow("params.id")} });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  // a part that streams, waiting for what the loader began
  "pages/late.tsx": `import { Suspense, use } from "react";
export const hydrate = false;
export const loader = ({ api }: any) => ({ word: ${slow('"late"')} });
const Word = ({ word }: any) => <b>{use(word) as string}</b>;
export default ({ word }: any) => <main>shell<Suspense fallback="wait"><Word word={word} /></Suspense></main>;
`,
  "pages/memo/[id].tsx": `import { memo } from "../../lib/memo";\n${SERVER}export const loader = async ({ api, params }: any) => ({ word: await memo(api, params.id) });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/memolate.tsx": `import { Suspense, use } from "react";
import { memo } from "../lib/memo";
export const hydrate = false;
export const loader = ({ api }: any) => ({ word: memo(api, "memolate") });
const Word = ({ word }: any) => <b>{use(word) as string}</b>;
export default ({ word }: any) => <main>shell<Suspense fallback="wait"><Word word={word} /></Suspense></main>;
`,
  "pages/memolive.tsx": `import { MemoPart } from "../lib/parts";\n${SERVER}export const revalidate = 60;\nexport default () => <main>top<MemoPart /></main>;\n`,
  "pages/signal/[id].tsx": `${SERVER}export const loader = async ({ apiUrl, request, params }: any) => ({ word: await (await fetch(apiUrl + "/slow/" + params.id, { signal: request.signal, headers: { "X-Borgo-Internal": process.env.BORGO_INTERNAL_KEY! } })).json() });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/handed/[id].tsx": `import { Suspense, use } from "react";
import { handed } from "../../lib/memo";
export const hydrate = false;
export const loader = ({ apiUrl, request, params }: any) => ({ word: handed(params.id, apiUrl + "/slow/" + params.id, request.signal) });
const Word = ({ word }: any) => <b>{use(word) as string}</b>;
export default ({ word }: any) => <main>shell<Suspense fallback="wait"><Word word={word} /></Suspense></main>;
`,
  "pages/stuck/[id].tsx": `${SERVER}export const loader = async ({ api, params }: any) => ({ word: await api("GET /api/stuck") });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/then.tsx": `${SERVER}export const loader = async ({ api }: any) => { await ${slow('"first"')}; return { word: await api("POST /api/write/{id}", { params: { id: "second" } }) }; };\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/fire.tsx": `${SERVER}export const loader = ({ api }: any) => { void ${slow('"fire"')}; return {}; };\nexport default () => <main>fire</main>;\n`,
  "pages/acts.tsx": `export const loader = () => ({});\nexport const action = async ({ api }: any) => { void ${slow('"void"')}; return { said: await ${slow('"acts"')} }; };\nexport default () => <main>acts</main>;\n`,
  "pages/liveslow.tsx": `import { Part } from "../lib/parts";\n${SERVER}export const revalidate = 600;\nexport default () => <main>top<Part /></main>;\n`,
  "pages/slots/_layout.tsx": "export default ({ children, side }: any) => <section>{children}{side}</section>;\n",
  "pages/slots/(@side)/default.tsx": `export const loader = async ({ api }: any) => ({ word: await ${slow('"slot"')} });\nexport default ({ word }: any) => <aside>{word}</aside>;\n`,
  "pages/slots/index.tsx": "export default () => <main>slots</main>;\n",
  "pages/guarded.tsx": `export const guard = async ({ api }: any) => void (await ${slow('"guard"')});\nexport default () => <main>guarded</main>;\n`,
  "pages/writes.tsx": `export const loader = async ({ api }: any) => ({ word: await api("POST /api/write/{id}", { params: { id: "writes" } }) });
export const action = async ({ api }: any) => ({ said: await ${slow('"action"')} });
export default ({ word }: any) => <main>{word}</main>;
`,
  "pages/shared.tsx": `import { Part } from "../lib/parts";\n${SERVER}export const revalidate = 60;\nexport const loader = async ({ api }: any) => ({ word: await ${slow('"shared"')} });\nexport default ({ word }: any) => <main>{word}<Part /></main>;\n`,
  "pages/kept/[id].tsx": `import { Kept } from "../../lib/parts";\n${SERVER}export const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <main><Kept id={id} /></main>;\n`,
  "pages/quick/[id].tsx": `import { Quick } from "../../lib/parts";\n${SERVER}export const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <main><Quick id={id} /></main>;\n`,
  "pages/many/[id].tsx": `import { Quick } from "../../lib/parts";\n${SERVER}export const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <main>{Array.from({ length: 300 }, (_, i) => <Quick key={i} id={id + "-" + i} />)}</main>;\n`,
}, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_CSRF: "0" });

type Count = { began: number; ended: number; left: number; now: number; most: number };

describe.skipIf(!servable)("a visitor who hangs up", () => {
  let at: Served;
  let build = "";
  beforeAll(async () => {
    await app.make();
    // (what this machine says in X-Forwarded-For is believed: it is how one asks as many)
    at = await app.serve({ BORGO_TRUSTED_PROXIES: "127.0.0.1" });
    build = readNavigation(join(app.dir, ".borgo"))!.build;
  }, 300_000);
  afterAll(() => app.clean(), 60_000);

  const count = async (id: string): Promise<Count> => JSON.parse((await at.get(`/api/count/${id}`)).text);
  const until = async (what: string, is: () => Promise<boolean>) => {
    for (const end = Date.now() + 20_000; !(await is()); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`never: ${what}\n${at.said.slice(-2_000)}`);
  };
  // asks, and hangs up when told
  const ask = (path: string, { method = "GET", headers = {}, body = "" }: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const socket = connect(at.port, "127.0.0.1", () => socket.write([`${method} ${path} HTTP/1.1`, "Host: 127.0.0.1", "Connection: close", ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`), ...(body ? ["Content-Type: application/x-www-form-urlencoded", `Content-Length: ${body.length}`] : []), "", body].join("\r\n")));
    socket.on("error", () => {});
    socket.resume();
    return () => socket.destroy();
  };
  const leavesDuring = async (path: string, id: string, how?: Parameters<typeof ask>[1]) => {
    const said = at.said.length;
    const hangUp = ask(path, how);
    await until(`the call of ${path}`, async () => (await count(id)).began > 0);
    hangUp();
    return () => at.said.slice(said);
  };
  // (what the pages here say, and who draws /late, which is said once whoever asks for it)
  const quiet = (lines: string) => lines.split("\n").filter((line) => line.trim() && !line.startsWith("SIGNAL ") && !line.includes("BORGO_E4202"));

  const nav = { headers: { "X-Borgo-Nav": "1" } };
  const navOf = (path: string) => `${path}?__borgo=nav&__borgo_build=${build}`;

  test("nothing it asked the api is cancelled, by any door, and nothing is logged or reported", async () => {
    for (const [path, id, how] of [
      ["/mine/doc", "doc"],
      ["/mine/props?__borgo=props", "props"],
      ["/server/sdoc", "sdoc"],
      [navOf("/server/nav"), "nav", nav],
      ["/late", "late"],
      ["/slots", "slot"],
      ["/guarded", "guard"],
      ["/writes", "writes"],
      ["/writes", "action", { method: "POST", body: "a=b" }],
    ] as [string, string, Parameters<typeof ask>[1]?][]) {
      const said = await leavesDuring(path, id, how);
      await until(`the end of the call of ${path}`, async () => (await count(id)).ended === 1);
      expect({ path, count: await count(id), said: quiet(said()) }).toMatchObject({ path, count: { began: 1, left: 0 }, said: [] });
    }
    // the signal is the visitor's all the same
    expect(at.said).toContain("SIGNAL doc");
    expect(at.said).toContain("SIGNAL props");
  });

  test("a loader that reads and then writes does both", async () => {
    await leavesDuring("/then", "first");
    await until("the write", async () => (await count("second")).ended === 1);
  });

  test("who stays is answered, and the signal says nothing after", async () => {
    const page = await at.get("/mine/stays");
    expect([page.status, page.text.includes("done stays"), await count("stays")]).toMatchObject([200, true, { ended: 1, left: 0 }]);
    await Bun.sleep(200);
    expect(at.said).not.toContain("SIGNAL stays");
  });

  test("a promise the app keeps for everybody is good for everybody, whoever began it left: a document, a navigation, a streamed part, a live part", async () => {
    // (the page of the live part is kept first: its part alone is then asked for)
    const doors: [string, string, Parameters<typeof ask>[1]?][] = [
      ["/memo/memodoc", "memodoc"],
      [navOf("/memo/memonav"), "memonav", nav],
      ["/memolate", "memolate"],
      ["/memolive", "memolive"],
    ];
    for (const [path, id, how] of doors) {
      await leavesDuring(path, id, how);
      // one who comes while it is under way, and one who comes after
      for (const when of ["during", "after"]) {
        const { status, text } = await at.get(path, "", how);
        expect({ path, when, status, done: text.includes(`done ${id}`) }).toEqual({ path, when, status: 200, done: true });
      }
      expect(await count(id)).toMatchObject({ began: 1, ended: 1, left: 0 });
    }
  });

  test("a fetch of the app's that is given the signal ends, and that is no error; in the page of who stayed it is one, and is said", async () => {
    let said = await leavesDuring("/signal/own", "own");
    await until("the end of it", async () => (await count("own")).left === 1);
    await Bun.sleep(150);
    expect(quiet(said())).toEqual([]);
    // begun with one visitor's signal and kept for the next: that is the app's own, and must be seen
    said = await leavesDuring("/handed/kept", "kept");
    await until("the end of that", async () => (await count("kept")).left === 1);
    await Bun.sleep(150);
    expect(quiet(said())).toEqual([]);
    const { text } = await at.get("/handed/kept");
    expect(text).toContain("shell");
    expect(text).not.toContain("done kept");
    await until("what the log says of it", async () => quiet(said()).join("\n").includes("The connection was closed."));
  });

  test("the copy everybody is served is drawn to its end", async () => {
    await leavesDuring("/shared", "shared");
    await until("the end of the render", async () => (await count("shared")).ended === 1);
    expect(await count("shared")).toMatchObject({ began: 1, left: 0 });
  });

  test("a kept component goes on for the next visitor, who finds the copy", async () => {
    await leavesDuring("/kept/one", "one");
    await until("the end of the fill", async () => (await count("one")).ended === 1);
    const { text } = await at.get("/kept/one");
    expect([text.includes("done one"), await count("one")]).toMatchObject([true, { began: 1, left: 0 }]);
  });

  test("and how many go on is bounded: 24 of one client that left hundreds, and another's is kept meanwhile", async () => {
    const asked = Array.from({ length: 200 }, (_, i) => ask(`/kept/bound-${i}`, { headers: { "X-Forwarded-For": "198.51.100.1" } }));
    await until("the fills", async () => (await count("bound")).now >= 24);
    for (const hangUp of asked) hangUp();
    await Bun.sleep(300);
    const other = await at.get("/quick/other", "", { headers: { "X-Forwarded-For": "198.51.100.2" } });
    expect(other.text).toContain("quick other");
    await until("the end of them", async () => (await count("bound")).now === 0);
    const said = await count("bound");
    // (what waited in line left it with its visitor)
    expect(said.most).toBeLessThanOrEqual(24);
    expect(said.ended).toBeGreaterThan(0);
    expect(said.ended).toBeLessThanOrEqual(24);
    // and the places are free again
    const again = await at.get("/kept/after", "", { headers: { "X-Forwarded-For": "198.51.100.1" } });
    expect(again.text).toContain("done after");
  });

  test("so are the loaders: the calls of one client that left hundreds are never more than its share twice over, and another is answered at once", async () => {
    const one = { headers: { "X-Forwarded-For": "198.51.100.3" } };
    const leaves = Array.from({ length: 300 }, async (_, i) => {
      const hangUp = ask(`/server/left-${i}`, one);
      await Bun.sleep(150 + (i % 5) * 40);
      hangUp();
    });
    const took: number[] = [];
    for (const end = Date.now() + 2_500; Date.now() < end; await Bun.sleep(50)) {
      const began = Date.now();
      const { status } = await at.get("/quick/meanwhile", "", { headers: { "X-Forwarded-For": "198.51.100.4" } });
      expect(status).toBe(200);
      took.push(Date.now() - began);
    }
    await Promise.all(leaves);
    await until("the end of them", async () => (await count("left")).now === 0);
    const said = await count("left");
    expect(said.most).toBeGreaterThan(12);
    // (one fewer than its share that left, and as many as the share that had begun by then)
    expect(said.most).toBeLessThanOrEqual(23 + 24);
    expect(said.left).toBe(0);
    // (every one of them but for a stall of the machine: a client that waited for the other would wait each time)
    expect(took.sort((a, b) => a - b)[Math.floor(took.length / 2)]!).toBeLessThan(800);
    expect((await at.get("/quick/after", "", one)).status).toBe(200);
  });

  describe("with places for twelve", () => {
    let small: Served;
    const from = (who: number, more: Record<string, string> = {}) => ({ "X-Forwarded-For": `198.51.101.${who}`, ...more });
    const statuses = (of: { status: number }[]) => of.map((one) => one.status);
    beforeAll(async () => {
      small = await app.serve({ BORGO_TRUSTED_PROXIES: "127.0.0.1", BORGO_MAX_RENDERS: "12", BORGO_METRICS: "1", BORGO_METRICS_TOKEN: "hang-ups-metrics-0123456789abcdef" });
    });
    afterAll(() => small.stop());
    const leave = (path: string, who: number, after: number, how = "GET", body = "") =>
      new Promise<void>((resolve) => {
        const socket = connect(small.port, "127.0.0.1", () => socket.write(`${how} ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Forwarded-For: 198.51.101.${who}\r\n${body ? `X-Borgo-Action: 1\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n` : ""}\r\n${body}`));
        socket.on("error", () => {});
        socket.resume();
        setTimeout(() => (socket.destroy(), resolve()), after);
      });
    const others = () => Promise.all(["/", "/quick/a", "/fire", "/guarded", "/slots"].map((path, i) => small.get(path, "", { headers: from(90 + i) })));

    // the front has seen them leave: until then two clients hold 22 of the 24 there are, places and turns, by right
    const seen = async () => {
      const inFlight = async () => Number(/^borgo_http_requests_in_flight (\d+)/m.exec((await small.get("/metrics", "", { headers: { Authorization: "Bearer hang-ups-metrics-0123456789abcdef" } })).text)![1]);
      for (let i = 0; i < 400 && (await inFlight()) > 1; i++) await Bun.sleep(10);
    };

    test("two clients that hung up on many slow pages keep nobody else waiting", async () => {
      // (two of the five take the 1.2 s of their own call; who waited for what was left would do so each time)
      let least = Infinity;
      for (let n = 0; n < 4 && least >= 2_200; n++) {
        await Promise.all([80, 81].flatMap((who) => Array.from({ length: 20 }, (_, i) => leave(`/server/z${who}-${i}`, who, 60))));
        await seen();
        const began = Date.now();
        expect(statuses(await others())).toEqual([200, 200, 200, 200, 200]);
        least = Math.min(least, Date.now() - began);
        await Bun.sleep(1_500);
      }
      expect(least).toBeLessThan(2_200);
    });

    test("whoever the front lets in is drawn: twelve others, live parts and pages, beside what two clients left", async () => {
      for (let i = 0; i < 40 && !(await small.get("/liveslow", "", { headers: from(1) })).text.includes("done part"); i++) await Bun.sleep(50);
      await Promise.all([82, 83].flatMap((who) => Array.from({ length: 10 }, (_, i) => leave(`/server/y${who}-${i}`, who, 60))));
      await seen();
      const lives = Array.from({ length: 9 }, (_, i) => small.get("/liveslow", "", { headers: from(10 + i) }));
      await Bun.sleep(300);
      const pages = Array.from({ length: 3 }, (_, i) => small.get(`/server/a-${i}`, "", { headers: from(30 + i) }));
      expect(statuses(await Promise.all([...pages, ...lives]))).toEqual(Array(12).fill(200));
    });

    test("a call left behind by a page that was answered is not a leaving's: one address asks for as many as it likes", async () => {
      // (who had to wait for a place would do so each time)
      let least = Infinity;
      for (let n = 0; n < 4 && least >= 3_000; n++) {
        if (n) await Bun.sleep(1_500);
        const began = Date.now();
        const all = [];
        for (let i = 0; i < 30; i++) all.push(await small.get("/fire", "", { headers: from(70) }));
        expect(statuses(all)).toEqual(Array(30).fill(200));
        least = Math.min(least, Date.now() - began);
      }
      expect(least).toBeLessThan(3_000);
    });

    test("what an action leaves is counted as a loader's, waited for by it or not", async () => {
      const count = async (id: string): Promise<Count> => JSON.parse((await small.get(`/api/count/${id}`)).text);
      await Promise.all(Array.from({ length: 60 }, () => leave("/acts", 95, 150, "POST", "a=1")));
      await until("the actions", async () => (await count("acts")).began > 4);
      await Bun.sleep(100);
      const { began } = await count("acts");
      expect(began).toBeGreaterThan(4);
      expect(began).toBeLessThanOrEqual(10 + 11);
      expect((await count("void")).began).toBe(began);
      expect((await small.get("/", "", { headers: from(96) })).status).toBe(200);
    });
  });

  test("a call that never ends holds its place for the time the front waits for an answer, and no longer", async () => {
    const other = await app.serve({ BORGO_TRUSTED_PROXIES: "127.0.0.1", BORGO_MAX_RENDERS: "2", BORGO_RENDER_TIMEOUT: "3s" });
    const from = (who: string) => ({ headers: { "X-Forwarded-For": who } });
    const socket = connect(other.port, "127.0.0.1", () => socket.write("GET /stuck/x HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Forwarded-For: 198.51.100.5\r\n\r\n"));
    socket.on("error", () => {});
    for (const end = Date.now() + 8_000; JSON.parse((await other.get("/api/count/stuck")).text).began === 0; await Bun.sleep(20)) if (Date.now() > end) throw new Error("never asked");
    socket.destroy();
    await Bun.sleep(50);
    // its client has one place of the two, and it is taken; the other place is anybody's
    const busy = await other.get("/", "", from("198.51.100.5"));
    expect([busy.status, busy.headers.get("retry-after")]).toEqual([503, "1"]);
    expect((await other.get("/", "", from("198.51.100.6"))).status).toBe(200);
    await Bun.sleep(2_500);
    expect((await other.get("/", "", from("198.51.100.5"))).status).toBe(200);
    await other.stop();
  });

  test("a page of more kept components than there are places is drawn whole", async () => {
    const { status, text } = await at.get("/many/x");
    expect([status, text.match(/quick <!-- -->x-\d+|quick x-\d+/g)?.length ?? 0]).toEqual([200, 300]);
  });
});

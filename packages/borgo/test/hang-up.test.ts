// What ends when a visitor hangs up, and what goes on. A loader that draws for
// one visitor has nobody to draw for: its calls to the api end, and the signal of
// its request says so. What is drawn for everybody, and whatever writes, goes on.
// And what goes on has a bound: the fills of kept components (keep-places.test.ts).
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

//borgo:route GET /api/count/{id}
func count(w http.ResponseWriter, r *http.Request) {
	var said Count
	on(r.PathValue("id"), func(c *Count) { said = *c })
	borgo.JSON(w, http.StatusOK, said)
}
`,
  "lib/parts.tsx": `import { keep, live } from "borgo-framework/keep";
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
    for (const end = Date.now() + 8_000; !(await is()); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`never: ${what}\n${at.said.slice(-2_000)}`);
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

  test("the calls of its loaders end, by every door, with nothing logged and nothing reported", async () => {
    const nav = { headers: { "X-Borgo-Nav": "1" } };
    for (const [path, id, how] of [
      ["/mine/doc", "doc"],
      ["/mine/props?__borgo=props", "props"],
      ["/server/sdoc", "sdoc"],
      [`/server/nav?__borgo=nav&__borgo_build=${build}`, "nav", nav],
      ["/late", "late"],
      ["/slots", "slot"],
      ["/guarded", "guard"],
    ] as [string, string, Parameters<typeof ask>[1]?][]) {
      const said = await leavesDuring(path, id, how);
      await until(`the end of the call of ${path}`, async () => (await count(id)).left === 1);
      await Bun.sleep(150);
      expect({ path, count: await count(id), said: quiet(said()) }).toMatchObject({ path, count: { ended: 0, now: 0 }, said: [] });
    }
    // the ones nobody waited for ended too
    expect(await count("alone")).toMatchObject({ began: 2, ended: 0, left: 2 });
    expect(at.said).toContain("SIGNAL doc");
    expect(at.said).toContain("SIGNAL props");
  });

  test("who stays is answered, and the signal says nothing after", async () => {
    const page = await at.get("/mine/stays");
    expect([page.status, page.text.includes("done stays"), await count("stays")]).toMatchObject([200, true, { ended: 1, left: 0 }]);
    await Bun.sleep(200);
    expect(at.said).not.toContain("SIGNAL stays");
  });

  test("a call that writes goes on, and so do those of an action", async () => {
    const loader = await leavesDuring("/writes", "writes");
    const action = await leavesDuring("/writes", "action", { method: "POST", body: "a=b" });
    await until("the end of both", async () => (await count("writes")).ended >= 1 && (await count("action")).ended === 1);
    expect([await count("writes"), await count("action")]).toMatchObject([{ left: 0 }, { left: 0 }]);
    expect(quiet(loader() + action())).toEqual([]);
  });

  test("the copy everybody is served is drawn to its end; its live part is one visitor's, and ends", async () => {
    await leavesDuring("/shared", "shared");
    await until("the end of the render", async () => (await count("shared")).ended === 1);
    expect(await count("shared")).toMatchObject({ began: 1, left: 0 });
    // (the copy is there: only the part is asked for)
    const before = await count("part");
    const said = at.said.length;
    const hangUp = ask("/shared");
    await until("the call of the part", async () => (await count("part")).began > before.began);
    hangUp();
    await until("the end of the call of the part", async () => (await count("part")).left > before.left);
    expect(await count("shared")).toMatchObject({ began: 1 });
    expect(quiet(at.said.slice(said))).toEqual([]);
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

  test("a page of more kept components than there are places is drawn whole", async () => {
    const { status, text } = await at.get("/many/x");
    expect([status, text.match(/quick <!-- -->x-\d+|quick x-\d+/g)?.length ?? 0]).toEqual([200, 300]);
  });
});

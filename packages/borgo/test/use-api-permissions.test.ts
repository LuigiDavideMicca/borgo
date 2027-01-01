// useApi() in an app that decides who may do what. What a client learns - a
// session that was renewed, a write that is on its way - is told to the
// questions of the request it was made for, whoever's code runs when it asks.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp, canServe, removeApp, startApp, type ServedApp } from "./served-app";

setDefaultTimeout(60_000);

const page = (part: string, more = "", around = "<Part />") => `import { useApi } from "borgo-framework";
import { usePermissions } from "borgo-framework/permissions";
import { called, flush, sleep } from "../lib/shared";
${more}
export const hydrate = false;
const Part = async (props: any) => { ${part} };
export default function Page(props: any) { return <main>${around}</main>; }
`;
const RENEWS = `const api = useApi(); const { can } = usePermissions(); const { name } = await called(() => api("GET /api/renews")); return <b>{name} {String(await can("secret.read"))}</b>;`;
const BECOMES = `const api = useApi(); const { can } = usePermissions(); await called(() => api("GET /api/becomes/{name}", { params: { name: "ada" } })); return <b>{String(await can("secret.read"))}</b>;`;
const FILES = {
  "api/api.go": `package api

import (
	"context"
	"net/http"
	"os"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type User struct { Name string \`json:"name"\` }
type Me struct { Name string \`json:"name"\` }

func who(r *http.Request) string {
	if u, ok := borgo.GetSession[User](r); ok { return u.Name }
	return "nobody"
}

var ReadSecret = borgo.NewAction("secret.read")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	u, ok := borgo.SubjectAs[User](who)
	return ok && u.Name == "ada", nil
}

//borgo:route POST /api/login/{name}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, User{r.PathValue("name")}, time.Hour); err != nil { borgo.Error(w, 500, err.Error()); return }
	borgo.JSON(w, http.StatusOK, true)
}

// a session that is renewed as it is used
//
//borgo:route GET /api/renews
func renews(w http.ResponseWriter, r *http.Request) {
	name := who(r)
	if name != "nobody" {
		if err := borgo.SetSession(w, User{name}, time.Hour); err != nil { borgo.Error(w, 500, err.Error()); return }
	}
	borgo.JSON(w, http.StatusOK, Me{name})
}

//borgo:route GET /api/becomes/{name}
func becomes(w http.ResponseWriter, r *http.Request) { login(w, r) }

//borgo:route GET /api/noted/{page}
func noted(w http.ResponseWriter, r *http.Request) {
	f, err := os.OpenFile(os.Getenv("NOTES"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil { borgo.Error(w, 500, err.Error()); return }
	defer f.Close()
	if _, err := f.WriteString(r.PathValue("page") + "\\n"); err != nil { borgo.Error(w, 500, err.Error()); return }
	borgo.JSON(w, http.StatusOK, "noted")
}
`,
  "lib/shared.ts": `let waiting: (() => void)[] = [];
export const flush = () => { const all = waiting; waiting = []; for (const one of all) one(); };
// what a library's queue does: it calls back from wherever it is settled
export const called = <T,>(ask: () => Promise<T>) => new Promise<T>((done, no) => void waiting.push(() => void ask().then(done, no)));
export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
`,
  "pages/index.tsx": page(`return <b>home</b>;`),
  // the client is made by its first question, and that is asked by who settles
  "pages/renews.tsx": page(RENEWS),
  "pages/renews-loader.tsx": page(RENEWS, "export const loader = () => ({ a: 1 });"),
  // after an action the page is drawn for a request made of the one that came
  "pages/renews-action.tsx": page(RENEWS, "export const action = async () => ({ ok: true });"),
  // whoever asks is somebody else from that answer on
  "pages/becomes.tsx": page(BECOMES),
  "pages/becomes-action.tsx": page(BECOMES, "export const action = async () => ({ ok: true });"),
  "pages/may.tsx": page(`const { can } = usePermissions(); flush(); await sleep(250); return <b>{String(await can("secret.read"))}</b>;`),
};

describe.skipIf(!canServe)("what a client learns is told to its own request", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => {
    app = await buildApp(FILES, { BORGO_ENGINE: "2", BORGO_RENDER_PROCESSES: "1", BORGO_CSRF: "0" });
  }, 400_000);
  afterAll(() => removeApp(app?.dir ?? ""), 60_000);

  for (const [who, command, env] of [["borgo's renderer", "start", {}], ["react-dom/server", "start", { BORGO_SSR: "react" }], ["borgo dev", "dev", { NODE_ENV: "development" }]] as const) {
    describe(who, () => {
      let web: ServedApp;
      let [ada, bob] = ["", ""];
      const main = async (path: string, cookie = "", init: RequestInit = {}) => {
        const text = await (await fetch(`${web.base}${path}`, { ...init, headers: { cookie, origin: web.base }, signal: AbortSignal.timeout(20_000) })).text();
        return (/<main[^>]*>(.*?)<\/main>/s.exec(text)?.[1] ?? text.slice(0, 600)).replace(/<!--.*?-->|<\/?b>/gs, "");
      };
      const signIn = async (name: string) => (await fetch(`${web.base}/api/login/${name}`, { method: "POST" })).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
      beforeAll(async () => {
        web = await startApp(app, env, [], command);
        [ada, bob] = await Promise.all([signIn("ada"), signIn("bob")]);
        await main("/", bob);
        await Bun.sleep(1_500);
      }, 120_000);
      afterAll(() => web?.stop(), 30_000);

      // asked again until the page that waits is there: one that came to its wait late would wait for ever
      const meanwhile = async (waits: Promise<string>, who: string) => {
        let over = false;
        const answer = waits.finally(() => (over = true));
        const his = new Set<string>();
        for (let i = 0; i < 40 && !over; i++) {
          await Bun.sleep(i ? 100 : 400);
          his.add(await main("/may", who));
        }
        return [await answer, [...his].join()];
      };
      for (const [path, init] of [["/renews", {}], ["/renews-loader", {}], ["/renews-action", { method: "POST", body: new URLSearchParams({ a: "1" }) }]] as [string, RequestInit][])
        test(`${path}: whoever runs the question of another keeps his own yes and no`, async () => {
          for (const [waits, settles, said] of [[ada, bob, ["ada true", "false"]], [bob, ada, ["bob false", "true"]]] as const) {
            expect(await meanwhile(main(path, waits, init), settles)).toEqual([...said]);
          }
        });
      test("what the answer changes is known to the questions of the page that asked", async () => {
        for (const [path, init] of [["/becomes", {}], ["/becomes-action", { method: "POST", body: new URLSearchParams({ a: "1" }) }]] as [string, RequestInit][]) {
          expect([path, ...(await meanwhile(main(path, bob, init), bob))]).toEqual([path, "true", "false"]);
        }
      });
    });
  }
});

describe.skipIf(!canServe)("borgo export and kept components", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  afterAll(() => removeApp(app?.dir ?? ""), 60_000);
  test("a page that did not say prerender asks nothing, by the hook or by the client it is handed", async () => {
    const kept = (name: string, more = "") => `import { Hook${name}, Given${name} } from "../lib/kept";\n${more}export const hydrate = false;\nexport default function Page() { return <main><Hook${name} /><Given${name} /></main>; }\n`;
    const one = (name: string) => `const Hooked${name} = async () => { const api = useApi(); return <b>{await api("GET /api/noted/{page}", { params: { page: "hook-${name}" } })}</b>; };
export const Hook${name} = keep("hook${name}", { revalidate: 3600 }, async () => <Hooked${name} />);
export const Given${name} = keep("given${name}", { revalidate: 3600 }, async (_: object, { api }: any) => <i>{await api("GET /api/noted/{page}", { params: { page: "given-${name}" } })}</i>);
`;
    app = await buildApp(
      {
        "api/api.go": FILES["api/api.go"],
        "lib/kept.tsx": `import { useApi } from "borgo-framework";\nimport { keep } from "borgo-framework/keep";\n${one("Said")}${one("Unsaid")}`,
        "pages/index.tsx": kept("Said", "export const prerender = true;\n"),
        "pages/unsaid.tsx": kept("Unsaid"),
      },
      { BORGO_ENGINE: "2", BORGO_CSRF: "0" },
    );
    const notes = join(app.dir, "notes.txt");
    app.env.NOTES = notes;
    const said = await app.run([process.execPath, join(import.meta.dir, "../src/cli.ts"), "export"], 200_000);
    const asked = existsSync(notes) ? readFileSync(notes, "utf8") : "";
    expect(asked).toContain("hook-Said");
    expect(asked).toContain("given-Said");
    expect(asked).not.toContain("Unsaid");
    expect(said).toMatch(/\/unsaid\s+.*skipped.*a component that asks the api, without `export const prerender = true`/);
    expect(await Bun.file(join(app.dir, "dist/site/index.html")).text()).toMatch(/<b>noted<\/b>.*<i>noted<\/i>/s);
  }, 400_000);
});

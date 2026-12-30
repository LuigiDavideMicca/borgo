// Live parts in an app with tenants, languages and permissions: who a part is
// drawn for is who asks, in every order and many at once, with a purge and a
// killed render process in the middle.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

const app = builtApp("live-who", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>who</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "livewho/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "i18n.ts": `import { defineI18n } from "borgo-framework";\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: "never" });\n`,
  "api/api.go": `package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type Public struct { Name string \`json:"name"\` }
type Private struct { Key string }
type User struct { Name string \`json:"name"\` }

//borgo:tenant
func whose(ctx context.Context, host string) (borgo.Tenant[Public, Private], error) {
	id, _, _ := strings.Cut(strings.ReplaceAll(host, ".0.0.1", "x"), ".")
	return borgo.Tenant[Public, Private]{ID: id, Origin: "http://" + host, Public: Public{id}}, nil
}

//borgo:tenant-by-id
func byID(ctx context.Context, id string) (borgo.Tenant[Public, Private], error) {
	return borgo.Tenant[Public, Private]{ID: id, Origin: "http://" + id + ".localhost", Public: Public{id}}, nil
}

var Open = borgo.NewAction("admin.open")
var Store = borgo.NewAction("store.ask")
var Read = borgo.NewActionOn("doc.read")

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	u, ok := borgo.SubjectAs[User](who)
	switch action {
	case Open:
		return ok && u.Name == "ada", nil
	case Read:
		return ok && strings.HasPrefix(resource, u.Name), nil
	}
	return false, errors.New("the store is down")
}

var asked atomic.Int64

//borgo:route GET /api/number
func number(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, asked.Add(1)) }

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
	borgo.RevalidateTagIn(r.Context(), r.PathValue("tag"))
	borgo.JSON(w, http.StatusOK, true)
}
`,
  "lib/parts.tsx": `import { live } from "borgo-framework/keep";
export const Who = live("who", { fallback: <i>?</i> }, async (_: object, { session, tenant, lang, can, canEach }: any) => <b>{session?.name ?? "nobody"} of {tenant.id} in {lang} {(await can("admin.open")) ? "may" : "may-not"} {(await canEach("doc.read", ["ada1", "bob1"])).join()}</b>);
export const Undecided = live("undecided", { fallback: <i>fallback</i> }, async (_: object, { can }: any) => <b>{String(await can("store.ask"))}</b>);
`,
  "pages/index.tsx": `import { Who } from "../lib/parts";
export const hydrate = false;
export const revalidate = "manual";
export const tags = ["home"];
export const languages = ["en", "it"];
export const loader = async (ctx: any) => ({ of: ctx.tenant.id, lang: ctx.lang, n: await ctx.api("GET /api/number") });
export default ({ of, lang, n }: any) => <main><p>{of} {lang} #{n}</p><Who /></main>;
`,
  "pages/undecided.tsx": `import { Undecided } from "../lib/parts";\nexport const hydrate = false;\nexport const revalidate = "manual";\nexport const languages = ["en", "it"];\nexport default () => <main><p>page</p><Undecided /></main>;\n`,
  // the part that is everybody's asks for a permission
  "pages/asks.tsx": `import { Who } from "../lib/parts";\nimport { usePermissions } from "borgo-framework/permissions";\nexport const hydrate = false;\nexport const revalidate = "manual";\nexport const languages = ["en", "it"];\nconst Admin = async () => ((await usePermissions().can("admin.open")) ? <p>secret of ada</p> : <p>closed</p>);\nexport default () => <main><Admin /><Who /></main>;\n`,
  "pages/_404.tsx": `import { Who } from "../lib/parts";\nexport const hydrate = false;\nexport const revalidate = "manual";\nexport const languages = ["en", "it"];\nexport default () => <main><p>no such page</p><Who /></main>;\n`,
}, { BORGO_ENGINE: "2" });

describe.skipIf(!servable)("who a live part is drawn for", () => {
  let web: Served;
  type Visitor = { name: string; of: string; lang: string; cookie: string };
  const visitors: Visitor[] = [];
  const get = (path: string, { of, lang, cookie }: Visitor) => web.get(path, cookie, { headers: { host: `${of}.localhost`, "Accept-Language": lang } });
  const post = (path: string, of: string) => web.get(path, "", { method: "POST", headers: { host: `${of}.localhost` } });
  const main = (one: { main: string }) => one.main.replaceAll("<!-- -->", "");
  const settle = async (path: string, status = 200) => {
    for (const one of visitors)
      for (const until = Date.now() + 20_000; ; await Bun.sleep(150)) {
        const { cache, status: got } = await get(path, one);
        if (cache === "hit" && got === status) break;
        if (Date.now() > until) throw new Error(`${path} was never kept: ${cache} ${got}\n${web.said}`);
      }
  };
  const theirs = ({ name, of, lang }: Visitor) => `<b>${name} of ${of} in ${lang} ${name === "ada" ? "may" : "may-not"} ${name === "ada"},${name === "bob"}</b>`;

  beforeAll(async () => {
    await app.make();
    web = await app.serve({ BORGO_RENDER_PROCESSES: "2" });
    for (const of of ["acme", "globex"])
      for (const name of ["ada", "bob", "nobody"]) {
        const session = name === "nobody" ? "" : (await post(`/api/login/${name}`, of)).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
        const csrf = session && !session.includes("borgo_csrf") ? (await web.get("/", session, { headers: { host: `${of}.localhost` } })).headers.getSetCookie().map((one) => one.split(";")[0]).join("; ") : "";
        for (const lang of ["en", "it"]) visitors.push({ name, of, lang, cookie: [session, csrf].filter(Boolean).join("; ") });
      }
  }, 300_000);
  afterAll(async () => (await web.stop(), app.clean()), 60_000);

  // each is given their own part and their tenant's page in their language; returns the number each tenant's copy was drawn with
  const everybody = async (path: string, times: number) => {
    const all = await Promise.all(Array.from({ length: times * visitors.length }, (_, i) => visitors[(i * 7) % visitors.length]!).map(async (one) => [one, await get(path, one)] as const));
    const numbers: Record<string, Set<string>> = {};
    for (const [one, got] of all) {
      expect(main(got)).toMatch(new RegExp(`^<main><p>${one.of} ${one.lang} #\\d+</p>`));
      expect(main(got)).toEndWith(`${theirs(one)}</main>`);
      (numbers[`${one.of} ${one.lang}`] ??= new Set()).add(/#(\d+)/.exec(main(got))![1]!);
    }
    return numbers;
  };

  test("two tenants, two languages, three visitors of each, in every order", async () => {
    await settle("/");
    const numbers = await everybody("/", 6);
    for (const of of Object.values(numbers)) expect(of.size).toBe(1);
    // four copies, each its own
    expect(new Set(Object.values(numbers).map((of) => [...of][0])).size).toBe(4);
  });

  test("a purge of one tenant in the middle is that one's", async () => {
    await settle("/");
    const before = await everybody("/", 1);
    const [during, purged] = [everybody("/", 5), Bun.sleep(20).then(() => post("/api/purge/home", "acme"))];
    await during;
    expect((await purged).status).toBe(200);
    const after = await everybody("/", 2);
    for (const lang of ["en", "it"]) {
      expect(after[`globex ${lang}`]).toEqual(before[`globex ${lang}`]!);
      expect([...after[`acme ${lang}`]!].some((n) => before[`acme ${lang}`]!.has(n))).toBe(false);
    }
  });

  test("a permission nobody could decide leaves the fallback; one the kept part asks keeps the page from being kept", async () => {
    await settle("/undecided");
    expect(main(await get("/undecided", visitors[0]!))).toBe("<main><p>page</p><i>fallback</i></main>");
    for (let i = 0; i < 2; i++) for (const one of visitors) expect(main(await get("/asks", one))).toBe(`<main><p>${one.name === "ada" ? "secret of ada" : "closed"}</p>${theirs(one)}</main>`);
    expect((await get("/asks", visitors.at(-1)!)).cache).toBe("bypass");
  });

  test("the kept 404 page has its parts, under a 404", async () => {
    await settle("/nowhere", 404);
    for (const one of visitors) {
      const got = await get("/nowhere", one);
      expect([got.status, got.cache, main(got)]).toEqual([404, "hit", `<main><p>no such page</p>${theirs(one)}</main>`]);
    }
  });
});

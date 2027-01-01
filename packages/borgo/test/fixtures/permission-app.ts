// The app test/authz-doors.test.ts asks the app's own permission of: one Go
// decision, asked at every door there is, through the Go front. Whatever the
// decision guards writes a line to the file DOORS_LOG names when it runs, and
// what it shows starts with SECRET. The decision writes a line too:
// "decide <who> <action> <resource>".
import { SECRET, appFiles, areaFiles } from "./doors-app";

// who asks, and what the decision says of them: ada may, bob may not, eve's
// question fails (with a true beside the error), mal's panics, nobody is
// nobody
export const WHO = ["ada", "bob", "eve", "mal", ""] as const;
export type Who = (typeof WHO)[number];

const API = `package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

type me struct {
	User string \`json:"user"\`
}

var (
	ReadSecret = borgo.NewAction("secret.read")
	ReadDoc    = borgo.NewActionOn("doc.read")
)

var mu sync.Mutex

func ran(what string) string {
	mu.Lock()
	defer mu.Unlock()
	f, err := os.OpenFile(os.Getenv("DOORS_LOG"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	f.WriteString(what + "\\n")
	return "${SECRET} of " + what
}

//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	user, _ := borgo.SubjectAs[me](who)
	ran("decide " + user.User + " " + action.Name() + " " + resource)
	switch user.User {
	case "eve":
		return true, errors.New("the store is down")
	case "mal":
		panic("a decision nobody tested")
	}
	switch action {
	case ReadSecret:
		return user.User == "ada", nil
	case ReadDoc:
		return user.User == "ada" && resource != "hidden", nil
	}
	return false, nil
}

// the same about many, in one line of the log
//
//borgo:permit-each
func PermitEach(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error) {
	user, _ := borgo.SubjectAs[me](who)
	ran("decide each " + user.User + " " + action.Name() + " " + strings.Join(resources, ","))
	switch user.User {
	case "eve":
		return []bool{true, true, true}, errors.New("the store is down")
	case "mal":
		panic("a decision nobody tested")
	}
	out := make([]bool, len(resources))
	for i, id := range resources {
		out[i] = action == ReadDoc && user.User == "ada" && id != "hidden"
	}
	return out, nil
}

// whose sessions are over, whatever cookie they hold
var revoked sync.Map

func init() {
	borgo.CheckSession(func(_ *http.Request, s borgo.SessionInfo) bool {
		var who me
		json.Unmarshal(s.Data, &who)
		_, gone := revoked.Load(who.User)
		return !gone
	})
}

//borgo:route POST /api/revoke/{user}
func revoke(w http.ResponseWriter, r *http.Request) {
	revoked.Store(r.PathValue("user"), true)
	borgo.JSON(w, http.StatusOK, 1)
}

//borgo:route POST /api/restore/{user}
func restore(w http.ResponseWriter, r *http.Request) {
	revoked.Delete(r.PathValue("user"))
	borgo.JSON(w, http.StatusOK, 1)
}

// ends the session at once, and answers long after
//
//borgo:route POST /api/slowend
func slowend(w http.ResponseWriter, r *http.Request) {
	revoked.Store("ada", true)
	time.Sleep(600 * time.Millisecond)
	borgo.JSON(w, http.StatusOK, 1)
}

//borgo:route POST /api/cookie
func cookie(w http.ResponseWriter, r *http.Request) {
	for _, line := range r.URL.Query()["line"] {
		w.Header().Add("Set-Cookie", line)
	}
	borgo.JSON(w, http.StatusOK, 1)
}

// the headers leave, public, and then it asks
//
//borgo:route GET /api/flushed
func flushed(w http.ResponseWriter, r *http.Request) {
	borgo.Cache(w, time.Hour)
	http.NewResponseController(w).Flush()
	if borgo.Can(r, ReadSecret) {
		w.Write([]byte(ran("api.flushed")))
	}
}

//borgo:route GET /api/secret permit=ReadSecret
func secret(w http.ResponseWriter, r *http.Request) {
	borgo.Cache(w, time.Hour)
	borgo.JSON(w, http.StatusOK, map[string]string{"secret": ran("api.secret")})
}

//borgo:route GET /api/docs/{id} permit=ReadDoc on=id
func doc(w http.ResponseWriter, r *http.Request) {
	borgo.JSON(w, http.StatusOK, map[string]string{"secret": ran("api.doc")})
}

//borgo:route GET /api/asked
func asked(w http.ResponseWriter, r *http.Request) {
	borgo.Cache(w, time.Hour)
	w.Header().Set("CDN-Cache-Control", "max-age=600")
	if !borgo.Can(r, ReadSecret) {
		borgo.JSON(w, http.StatusOK, map[string]string{"secret": ""})
		return
	}
	borgo.JSON(w, http.StatusOK, map[string]string{"secret": ran("api.asked")})
}

//borgo:route POST /api/login/{user}
func login(w http.ResponseWriter, r *http.Request) {
	if err := borgo.SetSession(w, me{User: r.PathValue("user")}, time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, "no session")
		return
	}
	borgo.JSON(w, http.StatusOK, 1)
}

//borgo:route POST /api/logout
func logout(w http.ResponseWriter, r *http.Request) {
	borgo.ClearSession(w)
	borgo.JSON(w, http.StatusOK, 1)
}

// "view as": under /as/ every request is bob's, whatever cookie it brings;
// under /low/ nobody is more than bob, and nobody stays nobody
var Matcher = []string{"/as/*", "/low/*", "/same/*", "/post/*", "/jar/*"}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/as/") {
			w.Header().Set("CDN-Cache-Control", "max-age=600")
			r = borgo.WithSession(r, me{User: "bob"})
		}
		if _, ok := borgo.GetSession[me](r); ok && strings.HasPrefix(r.URL.Path, "/low/") {
			r = borgo.WithSession(r, me{User: "bob"})
		}
		// what comes from a form is nobody's but bob's
		if _, ok := borgo.GetSession[me](r); ok && strings.HasPrefix(r.URL.Path, "/post/") && r.Header.Get("Content-Type") != "" {
			r = borgo.WithSession(r, me{User: "bob"})
		}
		// and a cookie of the app's own says who one is
		if kid, err := r.Cookie("kid"); err == nil && strings.HasPrefix(r.URL.Path, "/jar/") {
			r = borgo.WithSession(r, me{User: kid.Value})
		}
		if r.URL.Path == "/same/slow" && !borgo.IsReplay(r) {
			ran("middleware " + r.Method + " " + r.URL.Path)
		}
		next.ServeHTTP(w, r)
	})
}
`;

const RAN = (up: number) => `import { ran } from "${"../".repeat(up)}lib/doors";\n`;
const CAN = `import { can } from "borgo-framework/permissions";\n`;

// a server page whose component asks
const serverPage = (what: string, head = "") => `${RAN(1)}${CAN}${head}
export const hydrate = false;
async function Secret() {
  return (await can("secret.read")) ? <p>{ran("${what}")}</p> : <p>not for you</p>;
}
export default function Page() {
  return (
    <main>
      <h1>${what}</h1>
      <Secret />
    </main>
  );
}
`;

export function permissionAppFiles(): Record<string, string> {
  const shared = appFiles();
  const files: Record<string, string> = {
    "api/api.go": API,
    "lib/doors.ts": shared["lib/doors.ts"]!,
    "style.scss": shared["style.scss"]!,
    "package.json": JSON.stringify({ name: "permission-doors", private: true, type: "module" }),
    "pages/index.tsx": shared["pages/index.tsx"]!,
    "pages/open/[id].tsx": shared["pages/open/[id].tsx"]!,
    // what an app says to a cdn of its public pages
    "middleware.ts": `import { next, type PageMiddleware } from "borgo-framework";
export const matcher = ["/cdn/:path*"];
export const middleware: PageMiddleware = () =>
  next({ headers: { "Cache-Control": "public, s-maxage=600", "CDN-Cache-Control": "max-age=600", "Cache-Tag": "cdn" } });
`,

    // --- a guard, and all there is behind one
    ...areaFiles(
      "p",
      `import type { LayoutProps } from "borgo-framework";
import { requires } from "borgo-framework/permissions";
export const guard = requires("secret.read");
export default function Frame({ children, side, modal }: LayoutProps<() => {}, "side" | "modal">) {
  return (
    <div>
      {children}
      <aside>{side}</aside>
      <div>{modal}</div>
    </div>
  );
}
`,
    ),
    "pages/pub/_layout.tsx": shared["pages/pub/_layout.tsx"]!,
    "pages/pub/index.tsx": "export default () => <h1>pub</h1>;\n",
    "pages/pub/(@modal)/default.tsx": "export default () => null;\n",
    "pages/pub/(@modal)/(..)p/[id].tsx": shared["pages/pub/(@modal)/(..)g/[id].tsx"]!,
    // a guard about one thing
    "pages/docs/[id].tsx": `import { ran } from "../../lib/doors";
import { requires } from "borgo-framework/permissions";
export const guard = requires("doc.read", ({ params }) => params.id!);
export async function loader() {
  return { secret: ran("doc") };
}
export default ({ secret }: { secret: string }) => <h1>{secret}</h1>;
`,

    // --- a loader that answers with the refusal, and one that says what may be done
    "pages/loader.tsx": `${RAN(1)}import { denied } from "borgo-framework/permissions";
export async function loader() {
  const no = await denied("secret.read");
  if (no) return no;
  return { secret: ran("loader") };
}
export default ({ secret }: { secret: string }) => <h1>{secret}</h1>;
`,
    // asked twice, and beside itself: one answer per request
    "pages/props.tsx": `${RAN(1)}${CAN}export async function loader() {
  const [may, again] = await Promise.all([can("secret.read"), can("secret.read")]);
  return { may: may && again && (await can("secret.read")), secret: may ? ran("props") : null };
}
export default ({ may, secret }: { may: boolean; secret: string | null }) => <h1>{may ? secret : "not for you"}</h1>;
`,

    // --- questions nobody answers: the error page, a page that does without,
    // one under a Suspense, one in a slot, and one its loader only hears of
    "pages/_500.tsx": "export const hydrate = false;\nexport default () => <h1>trouble</h1>;\n",
    "pages/caught.tsx": `${RAN(1)}import { can, PermissionUndecidedError } from "borgo-framework/permissions";
export async function loader() {
  try {
    return { said: (await can("secret.read")) ? ran("caught") : "no" };
  } catch (error) {
    if (!(error instanceof PermissionUndecidedError)) throw error;
    return { said: "ask again" };
  }
}
export default ({ said }: { said: string }) => <h1>{said}</h1>;
`,
    "pages/held.tsx": `import { Suspense } from "react";
${RAN(1)}${CAN}
export const hydrate = false;
// the shell waits for the slower of the two: the one under Suspense has its answer by then, or has failed. (For the answer
// itself and not for a time: whoever decides may take longer than any)
async function Shell({ asked }: { asked: Promise<unknown> }) {
  await asked;
  await new Promise((done) => setTimeout(done, 40));
  return <h1>held</h1>;
}
async function Part({ told }: { told: () => void }) {
  try {
    return (await can("secret.read")) ? <p>{ran("held")}</p> : <p>not for you</p>;
  } finally {
    told();
  }
}
export default function Page() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return (
    <main>
      <Suspense fallback={<p>waiting</p>}>
        <Part told={resolve} />
      </Suspense>
      <Shell asked={promise} />
    </main>
  );
}
`,
    "pages/slotted/_layout.tsx": `import type { LayoutProps } from "borgo-framework";
export default ({ children, side }: LayoutProps<() => {}, "side">) => <div>{children}{side}</div>;
`,
    "pages/slotted/index.tsx": "export default () => <h1>slotted</h1>;\n",
    "pages/slotted/(@side)/index.tsx": `${CAN}export const loader = async () => ({ may: await can("secret.read") });
export default ({ may }: { may: boolean }) => <p>{String(may)}</p>;
`,
    "pages/acts.tsx": `${CAN}import type { ActionContext } from "borgo-framework";
export async function action({ api }: ActionContext) {
  await (api as unknown as (route: string, opts: object) => Promise<unknown>)("POST /api/cookie", { query: { line: "mark=1; Path=/" } });
  return { may: await can("secret.read") };
}
export default ({ actionData }: { actionData?: { may: boolean } }) => <h1>{JSON.stringify(actionData ?? null)}</h1>;
`,

    // --- server components
    "pages/server.tsx": serverPage("server"),
    "pages/stream.tsx": `import { Suspense } from "react";
${RAN(1)}${CAN}
export const hydrate = false;
// (the shell has left by then: as many turns of the process, and not one that comes at once where it stood still)
async function Late() {
  for (let turn = 0; turn < 10; turn++) await new Promise((done) => setTimeout(done, 5));
  return (await can("secret.read")) ? <p>{ran("stream")}</p> : <p>not for you</p>;
}
export default function Page() {
  return (
    <main>
      <h1>stream</h1>
      <Suspense fallback={<p>waiting</p>}>
        <Late />
      </Suspense>
    </main>
  );
}
`,
    // the children of a client component are sent whether or not it draws them:
    // what the server decided against is not among them
    "components/Gate.tsx": `"use client";
export function Gate({ open, children }: { open: boolean; children?: React.ReactNode }) {
  return <section>{open ? children : <p>shut</p>}</section>;
}
`,
    "pages/client.tsx": `import { Gate } from "../components/Gate";
${RAN(1)}${CAN}
export const hydrate = false;
async function Secret() {
  return (await can("secret.read")) ? <p>{ran("client")}</p> : null;
}
export default function Page() {
  return (
    <main>
      <h1>client</h1>
      <Gate open={false}>
        <Secret />
      </Gate>
    </main>
  );
}
`,
    // ...among them what the server component stands in calls a hook: it is
    // rendered only to wait, when the rest of the page is finished
    "pages/waits.tsx": `import { useId } from "react";
import { Gate } from "../components/Gate";
${RAN(1)}${CAN}
export const hydrate = false;
function Hooked({ children }: { children?: React.ReactNode }) {
  return <div id={useId()}>{children}</div>;
}
async function Secret() {
  return (await can("secret.read")) ? <p>{ran("waits")}</p> : null;
}
export default function Page() {
  return (
    <main>
      <h1>waits</h1>
      <Gate open={false}>
        <Hooked>
          <Secret />
        </Hooked>
      </Gate>
    </main>
  );
}
`,

    // --- caches
    "pages/kept.tsx": serverPage("kept", "export const revalidate = 300;\n"),
    "pages/kept-loader.tsx": `${RAN(1)}${CAN}export const revalidate = 300;
export async function loader() {
  return { secret: (await can("secret.read")) ? ran("kept-loader") : "not for you" };
}
export default ({ secret }: { secret: string }) => <h1>{secret}</h1>;
`,
    // nor one whose loader read a route that asks
    "pages/kept-viaapi.tsx": `import type { LoaderContext } from "borgo-framework";
export const revalidate = 300;
export const loader = async ({ api }: LoaderContext) => api("GET /api/asked");
export default ({ secret }: { secret: string }) => <h1>{secret || "not for you"}</h1>;
`,
    // asks nothing, and is kept as in any app
    "pages/plain.tsx": `export const revalidate = 300;
export const hydrate = false;
export default () => <h1>rendered {crypto.randomUUID()}</h1>;
`,
    "pages/cdn/asked.tsx": serverPage("cdn").replaceAll('"../lib', '"../../lib'),
    "pages/cdn/plain.tsx": "export const hydrate = false;\nexport default () => <h1>for everybody</h1>;\n",
    "pages/cdn/late.tsx": `import { Suspense } from "react";
${CAN}
export const hydrate = false;
async function Late() {
  await new Promise((done) => setTimeout(done, 40));
  return <p>{String(await can("secret.read"))}</p>;
}
export default () => (
  <main>
    <Suspense fallback={<p>waiting</p>}>
      <Late />
    </Suspense>
  </main>
);
`,

    // the loader asks nothing: the route it reads does
    "pages/cdn/viaapi.tsx": `import type { LoaderContext } from "borgo-framework";
export const loader = async ({ api }: LoaderContext) => api("GET /api/asked");
export default ({ secret }: { secret: string }) => <h1>{secret || "not for you"}</h1>;
`,
    // a loader's own answer, which asks as it runs
    "pages/cdn/csv.tsx": `${RAN(1)}${CAN}export async function loader() {
  const lines = async function* () {
    yield "name\\n";
    await new Promise((done) => setTimeout(done, 40));
    if (await can("secret.read")) yield ran("csv");
  };
  return new Response(ReadableStream.from(lines()).pipeThrough(new TextEncoderStream()), { headers: { "Content-Type": "text/csv" } });
}
export default () => null;
`.replaceAll('"../lib', '"../../lib'),
    // streams, and has nothing that could ask once its headers are gone
    "pages/cdn/hydrated.tsx": `import { Suspense, use } from "react";
const later = new Promise<string>((done) => setTimeout(done, 40, "late"));
const Late = () => <p>{use(later)}</p>;
export default () => (
  <main>
    <Suspense fallback={<p>waiting</p>}>
      <Late />
    </Suspense>
  </main>
);
`,

    // --- many at once, and work that is not one request's
    "pages/each.tsx": `import { canEach } from "borgo-framework/permissions";
const docs = ["1", "hidden", "3"];
export async function loader() {
  const may = await canEach("doc.read", docs);
  return { may, shown: docs.filter((_, i) => may[i]) };
}
export default ({ may, shown }: { may: boolean[]; shown: string[] }) => <h1>{JSON.stringify({ may, shown })}</h1>;
`,
    "lib/batch.ts": `${CAN}const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
let started: Promise<boolean> | null = null;
const ask = async () => {
  await wait(150);
  return can("secret.read");
};
// the first to come starts it and leaves; the next one is told what it came to
export async function batched() {
  if (started) return started;
  started = ask();
  return false;
}
`,
    "pages/shared.tsx": `import { batched } from "../lib/batch";
export const loader = async () => ({ may: await batched() });
export default ({ may }: { may: boolean }) => <h1>{String(may)}</h1>;
`,

    // --- the request's own session
    "pages/as/view.tsx": serverPage("as").replaceAll('"../lib', '"../../lib'),
    "pages/switch.tsx": `${CAN}import type { ActionContext, LoaderContext } from "borgo-framework";
export async function loader(_: LoaderContext) {
  return { may: await can("secret.read") };
}
export async function action({ api, request }: ActionContext) {
  const to = String((await request.formData()).get("to") ?? "");
  const before = await can("secret.read");
  if (to) await api("POST /api/login/{user}", { params: { user: to } });
  else await api("POST /api/logout");
  return { before, after: await can("secret.read") };
}
export default ({ may, actionData }: { may: boolean; actionData?: { before: boolean; after: boolean } }) => (
  <h1>{JSON.stringify({ may, ...actionData })}</h1>
);
`,
    "pages/jar/page.tsx": `${CAN}import type { ActionContext } from "borgo-framework";
export const loader = async () => ({ may: await can("secret.read") });
export async function action({ api, request }: ActionContext) {
  const line = (await request.formData()).getAll("line").map(String);
  const before = await can("secret.read");
  await (api as unknown as (route: string, opts: object) => Promise<unknown>)("POST /api/cookie", { query: { line: line[0] } });
  return { before, after: await can("secret.read") };
}
export default ({ may, actionData }: { may: boolean; actionData?: { before: boolean; after: boolean } }) => (
  <h1>{JSON.stringify({ may, ...actionData })}</h1>
);
`,
    // an api call given up on, which Go goes on with
    "pages/same/slow.tsx": `${CAN}import type { ActionContext } from "borgo-framework";
export const loader = async () => ({ may: await can("secret.read") });
export async function action({ api }: ActionContext) {
  const before = await can("secret.read");
  const gaveUp = await Promise.race([api("POST /api/slowend").then(() => false), new Promise((done) => setTimeout(done, 200, true))]);
  return { before, gaveUp, after: await can("secret.read") };
}
export default ({ may, actionData }: { may: boolean; actionData?: object }) => <h1>{JSON.stringify({ may, ...actionData })}</h1>;
`,
    // each row asks for itself
    "pages/rows.tsx": `${CAN}const Row = async ({ id }: { id: string }) => ((await can("doc.read", id)) ? <li>{id}</li> : null);
export const hydrate = false;
export default () => (
  <ul>
    {Array.from({ length: 300 }, (_, i) => (
      <Row key={i} id={i === 7 ? "hidden" : String(i)} />
    ))}
  </ul>
);
`,
    // what a loader is given of borgo's own headers
    "pages/headers.tsx": `import type { LoaderContext } from "borgo-framework";
export const loader = ({ request }: LoaderContext) => ({ names: [...request.headers.keys()].filter((name) => name.startsWith("x-borgo-")).sort(), key: JSON.stringify([...request.headers]).includes(process.env.BORGO_INTERNAL_KEY!) });
export default (props: { names: string[]; key: boolean }) => <h1>{JSON.stringify(props)}</h1>;
`,
    // signed out by the server alone: no cookie is written
    "pages/revoke.tsx": `${CAN}import type { ActionContext } from "borgo-framework";
export const loader = async () => ({ may: await can("secret.read") });
export async function action({ api }: ActionContext) {
  const before = await can("secret.read");
  await api("POST /api/revoke/{user}", { params: { user: "ada" } });
  return { before, after: await can("secret.read") };
}
export default ({ may, actionData }: { may: boolean; actionData?: { before: boolean; after: boolean } }) => (
  <h1>{JSON.stringify({ may, ...actionData })}</h1>
);
`,
    // the ways a question is wrong that a type would have refused
    "lib/untyped.ts": `import * as permissions from "borgo-framework/permissions";
export const can = permissions.can as (...args: unknown[]) => Promise<boolean>;
`,
    "pages/wrong.tsx": `import { can } from "../lib/untyped";
export async function loader() {
  return {
    said: await Promise.all([can("secret.raed"), can("doc.read"), can("doc.read", ""), can("doc.read", ["1"]), can("doc.read", null), can("secret.read", "1"), can(), can("__proto__"), can("doc.read", { toString: () => "1" })]),
  };
}
export default ({ said }: { said: boolean[] }) => <h1>{JSON.stringify(said)}</h1>;
`,
  };
  files["pages/same/revoke.tsx"] = files["pages/revoke.tsx"]!;
  files["pages/post/switch.tsx"] = files["pages/low/switch.tsx"] = files["pages/switch.tsx"]!;
  return files;
}

// The same decision in an app of another shape: two sites of sites.ts, a
// language in the path, and the question imported by nothing until a page has
// asked it. The decision goes by the site: ada may on "other", under its name.
export function sitesPermissionFiles(): Record<string, string> {
  const shared = appFiles();
  const api = API.replace(/\/\/borgo:permit\nfunc Permit[\s\S]*?\n}\n/, `//borgo:permit
func Permit(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error) {
	user, _ := borgo.SubjectAs[me](who)
	ran("decide " + user.User + " on " + who.Site() + " at " + who.Host())
	if user.User == "eve" {
		return true, errors.New("the store is down")
	}
	return user.User == "ada" && who.Site() == "other" && who.Host() == "other.test", nil
}
`);
  return {
    "api/api.go": api,
    "lib/doors.ts": shared["lib/doors.ts"]!,
    "style.scss": shared["style.scss"]!,
    "package.json": JSON.stringify({ name: "permission-sites", private: true, type: "module" }),
    "i18n.ts": `import { defineI18n } from "borgo-framework";
export const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en" });
`,
    "messages/en.json": "{}\n",
    "messages/it.json": "{}\n",
    "sites.ts": `import { defineSites } from "borgo-framework";
export const sites = defineSites({
  default: "family",
  sites: { family: { origin: "http://family.test" }, other: { origin: "http://other.test", hosts: ["other.test", "www.other.test"] } },
});
`,
    "pages/[lang]/index.tsx": "export default () => <h1>home</h1>;\n",
    "pages/[lang]/loader.tsx": `${RAN(2)}export async function loader() {
  const { can } = await import("borgo-framework/permissions");
  return { secret: (await can("secret.read")) ? ran("loader") : "not for you" };
}
export default ({ secret }: { secret: string }) => <h1>{secret}</h1>;
`,
    "pages/[lang]/viaapi.tsx": `import type { LoaderContext } from "borgo-framework";
export const loader = async ({ api }: LoaderContext) => api("GET /api/asked");
export default ({ secret }: { secret: string }) => <h1>{secret || "not for you"}</h1>;
`,
  };
}

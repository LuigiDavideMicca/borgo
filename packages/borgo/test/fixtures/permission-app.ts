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
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo"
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

// "view as": under /as/ every request is bob's, whatever cookie it brings
var Matcher = []string{"/as/*"}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/as/") {
			w.Header().Set("CDN-Cache-Control", "max-age=600")
			r = borgo.WithSession(r, me{User: "bob"})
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

    // --- server components
    "pages/server.tsx": serverPage("server"),
    "pages/stream.tsx": `import { Suspense } from "react";
${RAN(1)}${CAN}
export const hydrate = false;
async function Late() {
  await new Promise((done) => setTimeout(done, 40));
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

    // --- caches
    "pages/kept.tsx": serverPage("kept", "export const revalidate = 300;\n"),
    "pages/kept-loader.tsx": `${RAN(1)}${CAN}export const revalidate = 300;
export async function loader() {
  return { secret: (await can("secret.read")) ? ran("kept-loader") : "not for you" };
}
export default ({ secret }: { secret: string }) => <h1>{secret}</h1>;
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
  return files;
}

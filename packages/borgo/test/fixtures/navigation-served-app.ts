// The app test/navigation-doors.test.ts asks through its Go front, and e2e/navigation-served.e2e.ts draws in a browser:
// every page a server page (hydrate = false), behind each kind of door there is. The doors are those of
// permission-app.ts and doors-app.ts; what is written here is what a navigation adds to ask of.
import { SECRET, appFiles, areaFiles } from "./doors-app";
import { permissionAppFiles } from "./permission-app";

const page = (body: string, head = "") => `${head}export default function Page(props: any) {\n  return <main>${body}</main>;\n}\n`;
const areas = ["g", "t", "l", "m"] as const;

export function navigationAppFiles(): Record<string, string> {
  const shared = appFiles();
  const files: Record<string, string> = { ...permissionAppFiles() };
  for (const area of areas) Object.assign(files, areaFiles(area, shared[`pages/${area}/_layout.tsx`]!));
  Object.assign(files, areaFiles("w", shared["pages/w/_layout.tsx"]!));
  // one more door to the matcher of api/middleware.go, and one to middleware.ts's
  files["api/api.go"] = files["api/api.go"]!
    .replace('var Matcher = []string{', 'var Matcher = []string{"/w/*", "/moved/closed", ')
    .replace('		if r.URL.Path == "/same/slow"', `		if _, err := r.Cookie("user"); err != nil && (strings.HasPrefix(r.URL.Path, "/w/") || r.URL.Path == "/w" || r.URL.Path == "/moved/closed") {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/same/slow"`);
  files["middleware.ts"] = `import { next, notFound, redirect, rewrite, type PageMiddleware } from "borgo-framework";
export const matcher = ["/cdn/:path*", "/m/:path*", "/mw/:path*"];
export const middleware: PageMiddleware = (request) => {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/m/") || pathname === "/m") return /(?:^|;\\s*)user=[a-z]+/.test(request.headers.get("cookie") ?? "") ? next() : redirect("/login?from=m");
  if (pathname === "/mw/said") return new Response("${SECRET} of the middleware", { status: 451, headers: { "X-Said": "${SECRET}" } });
  if (pathname === "/mw/back") return redirect("/login?from=" + pathname + new URL(request.url).search);
  if (pathname === "/mw/none") return notFound();
  if (pathname === "/mw/other") return rewrite("/open/9");
  return next({ headers: { "Cache-Control": "public, s-maxage=600", "CDN-Cache-Control": "max-age=600", "Cache-Tag": "cdn", "X-From-Middleware": "1", "Content-Type": "text/html", ETag: '"x"' } });
};
`;
  files["redirects.ts"] = `import { defineRedirects } from "borgo-framework";
export const redirects = defineRedirects([
  { from: "/moved/[id]", to: "/open/[id]", status: 307 },
  { from: "/away", to: "https://elsewhere.test/there", status: 307 },
]);
`;
  const extra: Record<string, string> = {
    "pages/login.tsx": page("<h1>sign in</h1>"),
    "pages/_404.tsx": page("<h1>nothing here</h1>"),
    "pages/hydrated.tsx": page("<h1>hydrated</h1>") + "export const hydrate = true;\n",
    "client/widget.ts": "export {};\n",
    "pages/entry.tsx": page("<h1>entry</h1>", 'export const scripts = ["widget"];\n'),
    "pages/s/relative.tsx": page("<h1/>", 'import { redirect } from "borgo-framework";\nexport const loader = () => redirect("../open/1?x=1#at");\n'),
    "pages/s/away.tsx": page("<h1/>", 'import { redirect } from "borgo-framework";\nexport const loader = () => redirect("https://elsewhere.test/a b");\n'),
    "pages/s/script.tsx": page("<h1/>", 'export const loader = () => new Response(null, { status: 303, headers: { Location: "javascript:alert(1)" } });\n'),
    "pages/s/no.tsx": page("<h1/>", `export const loader = () => new Response("${SECRET}", { status: 403, headers: { "X-Said": "${SECRET}", "Set-Cookie": "seen=1; Path=/" } });\n`),
    "pages/s/file.tsx": page("<h1/>", `export const loader = () => new Response("${SECRET}", { headers: { "Content-Type": "text/csv" } });\n`),
    "pages/s/none.tsx": page("<h1/>", 'import { notFound } from "borgo-framework";\nexport const loader = () => notFound();\n'),
    "pages/s/throws.tsx": page("<h1/>", `export const loader = () => {\n  throw new Error("${SECRET} of the store");\n};\n`),
    "pages/s/breaks.tsx": `const Bad = () => {\n  throw new Error("${SECRET} of a component");\n};\n${page("<Bad />")}`,
    "pages/s/part.tsx": `import { Suspense } from "react";\nasync function Bad(): Promise<any> {\n  await new Promise((done) => setTimeout(done, 30));\n  throw new Error("${SECRET} of a part");\n}\n${page("<Suspense fallback={<i>waiting</i>}><Bad /></Suspense>")}`,
    // where a visitor who leaves is seen: whoever is asked for after that says so
    "pages/s/slow.tsx": `import { Suspense } from "react";\nimport { ran } from "../../lib/doors";\nconst after = (ms: number) => new Promise((done) => setTimeout(done, ms));\nasync function Last() {\n  await after(2_500);\n  ran("slow.last");\n  return <b>last</b>;\n}\nasync function First() {\n  await after(400);\n  ran("slow.first");\n  return <i>first<Suspense fallback="more"><Last /></Suspense></i>;\n}\n${page("<h1>slow</h1><Suspense fallback={<i>waiting</i>}><First /></Suspense>")}`,
    // the folder of the app on the server, in the page and in a part that comes later. As a file url, which is taken out on
    // every system: a folder alone can be an address of the site where there are no drives, and stays (localPathNeedles)
    "lib/folder.ts": `export const folder = () => "file://" + (process.platform === "win32" ? "/" : "") + process.cwd().replaceAll("\\\\", "/");\n`,
    "pages/s/where.tsx": page("<h1>at {folder()}/x</h1>", `import { folder } from "../../lib/folder";\n`),
    "pages/s/where-late.tsx": `import { Suspense } from "react";\nimport { folder } from "../../lib/folder";\nasync function Late() {\n  await new Promise((done) => setTimeout(done, 60));\n  return <b>late, {folder()}/x</b>;\n}\n${page("<h1>at {folder()}/x</h1><Suspense fallback={<i>waiting</i>}><Late /></Suspense>")}`,
    "pages/form.tsx": `import { CsrfField, type ActionContext } from "borgo-framework";\nexport const action = async ({ request }: ActionContext) => ({ q: String((await request.formData()).get("q")) });\n${page('<form method="post"><CsrfField /><input name="q" /><button>send</button><i>{props.actionData?.q}</i></form>')}`,
    // what a loader is told of the address: the page's own, whatever it was asked for
    "pages/s/address.tsx": page("<h1>{props.at}</h1>", 'import type { LoaderContext } from "borgo-framework";\nexport const loader = ({ request }: LoaderContext) => ({ at: new URL(request.url).pathname + new URL(request.url).search });\n'),
    "pages/k/form.tsx": `import { CsrfField } from "borgo-framework";\nexport const revalidate = 300;\n${page('<form method="post"><CsrfField /></form>')}`,
    "pages/k/one.tsx": page("<h1>kept {props.n}</h1><p>{props.q}</p>", 'import type { LoaderContext } from "borgo-framework";\nexport const revalidate = 300;\nexport const loader = ({ request }: LoaderContext) => ({ n: crypto.randomUUID(), q: new URL(request.url).searchParams.get("q") ?? "" });\n'),
    "pages/k/query.tsx": page("<h1>kept {props.n}</h1><p>{props.q}</p>", 'import type { LoaderContext } from "borgo-framework";\nexport const revalidate = 300;\nexport const cacheQuery = ["q"];\nexport const loader = ({ request }: LoaderContext) => ({ n: crypto.randomUUID(), q: new URL(request.url).search });\n'),
    "pages/k/cookie.tsx": page("<h1>kept {props.n}</h1>", 'export const revalidate = 300;\nexport const loader = () => ({ n: crypto.randomUUID() });\n'),
    "pages/head.tsx": page("<h1>head</h1>", `export const head = () => ({ title: "A </title> of it", lang: "it", meta: [{ name: "description", content: "\\"quoted\\" <b>" }, { onload: "x()", name: "ok", content: "1" }], links: [{ rel: "canonical", href: "/head" }, { rel: "icon", href: "javascript:x()" }], jsonLd: { "@type": "Thing", name: "</script>" } });\nexport const viewTransition = true;\nexport const csp = { "img-src": ["https://img.test"] };\n`),
    "components/Counter.tsx": '"use client";\nimport { useState } from "react";\nexport function Counter({ from, children }: { from: number; children?: React.ReactNode }) {\n  const [n, set] = useState(from);\n  return <button onClick={() => set(n + 1)}>count {n} {children}</button>;\n}\n',
    "components/Trouble.tsx": '"use client";\nexport function Trouble({ reset }: { error: unknown; reset: () => void }) {\n  return <p onClick={reset}>trouble</p>;\n}\nexport function Fragile({ at }: { at: number }) {\n  return <i>{at}</i>;\n}\n',
    "pages/bounded.tsx": `import { Fragile } from "../components/Trouble";\nexport { Trouble as ErrorBoundary } from "../components/Trouble";\n${page("<h1>bounded</h1><Fragile at={1} />")}`,
    // (a server component: there is nothing of it for a browser to draw, as in its document)
    "pages/unbounded.tsx": `import { Fragile } from "../components/Trouble";\nexport const ErrorBoundary = () => <p>of the server</p>;\n${page("<h1>unbounded</h1><Fragile at={1} />")}`,
    "pages/live.tsx": `import { Counter } from "../components/Counter";\n${page('<h1>live</h1><Counter from={3}><em>of the server</em></Counter><Counter from={7} />')}`,
  };
  Object.assign(files, extra);
  // (the build refuses an interceptor of a page that is never hydrated, BORGO_E4006)
  for (const file of Object.keys(files)) if (/\/\(\.+\)/.test(file)) delete files[file];
  for (const [file, text] of Object.entries(files)) {
    if (!/^pages\/.*\.tsx$/.test(file) || /_layout\.tsx$|\(@/.test(file) || /export const hydrate/.test(text) || file === "pages/cdn/hydrated.tsx") continue;
    files[file] = `${text}\nexport const hydrate = false;\n`;
  }
  return files;
}

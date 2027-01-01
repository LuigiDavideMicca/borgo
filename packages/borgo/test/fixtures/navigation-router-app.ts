// The app e2e/navigation-router.e2e.ts goes about in: pages by data (hydrate = false), hydrated ones, some with nothing
// of the browser's, islands, languages, parts that wait, pages that send elsewhere and pages that load a document. One
// layout has the links to all of them, so that every way between two of them is a click.
const data = "export const hydrate = false;\n";
// (and not while the file BORGO_E2E_HOLD names is there: a test looks at what is on screen meanwhile for as long as that takes)
export const after = `const after = async (ms: number) => {
  await new Promise((done) => setTimeout(done, ms));
  const hold = process.env.BORGO_E2E_HOLD;
  for (let i = 0; hold && i < 1000 && (await Bun.file(hold).exists()); i++) await new Promise((done) => setTimeout(done, 20));
};
`;
const live = 'import { Counter } from "../components/Counter";\n';
const loader = 'import type { LoaderContext } from "borgo-framework";\n';

export const ROUTER_PATHS = [
  "/", "/two", "/two?q=1", "/two?q=2", "/plain", "/hyd", "/hyd2", "/late", "/broken", "/tall", "/tall#deep", "/tall#later", "/isle", "/entry", "/note.txt", "/sent", "/sent/hyd",
  "/cycle/a", "/cycle/hyd", "/out", "/csp", "/slow", "/slow2", "/slowhyd", "/x/any", "/x/server", "/who", "/en/hello", "/it/hello", "/en/ciao", "/it/ciao", "/throws", "/none/such", "/form",
  "/in/a", "/in/b", "/in/hyd", "/in/list", "/in/list?keys=cxab", "/in/list?keys=ba", "/tasks", "/tasks2", "/untagged", "/tasksslow", "/untaggedslow", "/vt/a", "/vt/b", "/vt/hyd", "/vt/off", "/seg/a", "/seg/b", "/stay/a", "/stay/b", "/stay/slow", "/stay/both", "/isles", "/drawn", "/long", "/clash", "/clash/raw", "/clash/ids", "/clash/names", "/clash/seen", "/clash/seen#far", "/clash/low", "/shop/a", "/shop/b",
];

export function navigationRouterFiles(): Record<string, string> {
  const page = (name: string, body = "", head = "") => `${head}export default function Page(props: any) {\n  return <main data-page="${name}"><h1>${name}</h1>${body}</main>;\n}\n`;
  const sent = (to: string, more = "") => `import { redirect } from "borgo-framework";\nexport const loader = () => redirect(${JSON.stringify(to)});\nexport default () => null;\n${more}`;
  const tasks = (name: string) => loader + live.replace("Counter }", "Counter, Go }") + 'import { Tasks } from "../components/Tasks";\nexport const tags = ["tasks"];\nexport const loader = async ({ api }: LoaderContext) => {\n  return { tasks: (await (api as any)("GET /api/tasks")) as Record<string, boolean> };\n};\n' + page(name, `<p id="stored">{JSON.stringify(props.tasks)}</p><Tasks tasks={props.tasks} /><Counter name="${name}" /><Go to="" again /><input id="note" />`) + data;
  return {
    "index.html": '<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="UTF-8" /><title>the app</title><link rel="icon" href="data:," /></head>\n<body>\n<div id="root"><!--app--></div>\n<!--props-->\n<script type="module" src="/assets/client.js"></script>\n</body>\n</html>\n',
    "api/api.go": "package api\n",
    "public/note.txt": "a file\n",
    "client/widget.ts": 'document.documentElement.dataset.widget = "1";\nexport {};\n',
    // two that say they stay, each with what it was told; their own code runs once
    "client/stay.ts": 'import "./stay.css";\nimport { told } from "./_told";\ntold.push("stay runs");\nexport const onPage = told.page("stay");\n',
    "client/stay.css": "h1 { letter-spacing: 3px; }\n",
    "client/other.ts": 'import "./other.css";\nimport { told } from "./_told";\ntold.push("other runs");\nexport function onPage(page: Parameters<ReturnType<typeof told.page>>[0]) {\n  told.page("other")(page);\n  throw new Error("other fails");\n}\n',
    "client/other.css": "h1 { padding-left: 7px; }\n",
    "client/_told.ts": `import type { EntryPage } from "borgo-framework";
const list = ((self as any).told ??= []) as string[];
export const told = {
  push: (one: string) => void list.push(one),
  page: (name: string) => ({ url, signal }: EntryPage) => {
    const main = document.querySelector("main")!;
    list.push(name + " " + url.pathname + url.search + " " + main.dataset.page + (main.querySelector("#part") ? " whole" : ""));
    const mark = main.appendChild(document.createElement("em"));
    signal.addEventListener("abort", () => (mark.remove(), list.push(name + " leaves " + document.querySelector("main")!.dataset.page)));
  },
};
`,
    "i18n.ts": 'import { defineI18n } from "borgo-framework";\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en" });\n',
    "messages/en.json": '{ "hi": "Hello" }\n',
    "messages/it.json": '{ "hi": "Ciao" }\n',
    "components/Counter.tsx": `"use client";
import { useEffect, useState, type ReactNode } from "react";
import { apiFetch, navigate, revalidate, useT } from "borgo-framework";
export function Counter({ name, children }: { name: string; children?: ReactNode }) {
  const [n, set] = useState(0);
  useEffect(() => {
    const w = window as any;
    (w.ran ??= []).push("+" + name);
    return () => void w.ran.push("-" + name);
  }, []);
  return <button type="button" data-counter={name} onClick={() => set(n + 1)}>{name} {n}{children}</button>;
}
export function Go({ to, again, replace }: { to: string; again?: boolean; replace?: boolean }) {
  return <button data-go={to} onClick={() => void (again ? revalidate() : navigate(to, { replace }))}>go</button>;
}
// (the api has no such route: what is sent may change something all the same)
export function Sign() {
  return <button data-sign="" onClick={() => void apiFetch("/api/none", { method: "POST" })}>sign out</button>;
}
export function Hi() {
  const t = useT();
  return <i data-hi="client">{t("hi")}</i>;
}
`,
    "islands/Bell.tsx": 'import { useEffect, useState } from "react";\nimport { apiFetch, useT } from "borgo-framework";\nexport default function Bell({ name }: { name: string }) {\n  const [n, set] = useState(0);\n  const t = useT();\n  useEffect(() => void ((self as any).bells = ((self as any).bells ?? 0) + 1), []);\n  return <button data-bell={name} onClick={() => (set(n + 1), n === 6 && void apiFetch("/api/none", { method: "POST" }))}>{t("hi")} {n}</button>;\n}\n',
    "pages/_layout.tsx": `const paths = ${JSON.stringify(ROUTER_PATHS)};
export default function Layout({ children }: any) {
  return (
    <>
      <nav>
        {paths.map((path) => <a key={path} href={path} data-to={path} style={{ marginRight: 4 }}>{path}</a>)}
        <a href="/two" data-to="native" data-borgo-native="">native</a>
        <a href="/two" data-to="target" target="other">target</a>
        <a href="/note.txt" data-to="download" download="">download</a>
        <a href="#here" data-to="#here">here</a>
        <a href="#" data-to="#">top</a>
        <a href="/api/none" data-to="api">api</a>
      </nav>
      {children}
      <p id="here" style={{ marginTop: 1800 }}>here</p>
    </>
  );
}
`,
    // two pages, and one of another kind, in a layout that stays: what is typed, open and scrolled in it is the visitor's
    "components/Side.tsx": `"use client";
import { useEffect, useState } from "react";
import { apiFetch } from "borgo-framework";
export function Side() {
  const [n, set] = useState(0);
  useEffect(() => {
    const w = window as any;
    (w.sides ??= []).push("+");
    return () => void w.sides.push("-");
  }, []);
  return <aside><button data-side="" onClick={() => set(n + 1)}>side {n}</button><input data-side-typed="" /></aside>;
}
export const As = ({ user }: { user: string }) => <button data-as={user} onClick={() => void apiFetch("/api/sign?as=" + user, { method: "POST" }).then((res) => (document.body.dataset.as = res.ok ? user : "refused"))}>{user}</button>;
`,
    "api/sign.go": `package api

import (
	"net/http"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

//borgo:route POST /api/sign
func Sign(w http.ResponseWriter, r *http.Request) {
	if as := r.URL.Query().Get("as"); as == "" {
		borgo.ClearSession(w)
	} else if err := borgo.SetSession(w, map[string]string{"name": as}, time.Hour); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.WriteHeader(204)
}
`,
    // what a mutation changes, and how its route answers: `how`
    "api/tasks.go": `package api

import (
	"net/http"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
)

var tasks = struct {
	sync.Mutex
	done map[string]bool
}{done: map[string]bool{}}

//borgo:route GET /api/tasks
func Tasks(w http.ResponseWriter, r *http.Request) {
	tasks.Lock()
	defer tasks.Unlock()
	borgo.JSON(w, 200, map[string]any{"one": tasks.done["one"], "two": tasks.done["two"]})
}

//borgo:route POST /api/tasks/{id}
func Toggle(w http.ResponseWriter, r *http.Request) {
	how := r.URL.Query().Get("how")
	if how == "slow" || how == "slowother" {
		time.Sleep(500 * time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	if how == "refused" {
		http.Error(w, "no", 409)
		return
	}
	tasks.Lock()
	// (taken, and without effect: the next reading says so)
	tasks.done[r.PathValue("id")] = tasks.done[r.PathValue("id")] == (how == "lost")
	tasks.Unlock()
	tags := []string{"tasks"}
	if how == "slowother" {
		tags = []string{"else"}
	}
	if how != "untold" {
		borgo.InvalidateTags(w, r, tags...)
	}
	w.WriteHeader(204)
}
`,
    "components/Tasks.tsx": `"use client";
import { useMutation, useShown } from "borgo-framework/mutation";
export function Tasks({ tasks }: { tasks: Record<string, boolean> }) {
  const shown = useShown(tasks);
  const toggle = useMutation("POST /api/tasks/{id}" as any, { on: shown as any, optimistic: (now: any, { params }: any) => ({ ...now, [params.id]: !now[params.id] }) } as any) as any;
  // (one that shows no change of its own)
  const plain = useMutation("POST /api/tasks/{id}" as any) as any;
  const run = (id: string) => void toggle.run({ params: { id }, query: { how: document.body.dataset.how ?? "" } });
  return <div>{["one", "two"].map((id) => <button key={id} data-task={id} onClick={() => run(id)}>{id} {String(shown.value[id])}</button>)}<button data-plain="" onClick={() => void plain.run({ params: { id: "two" }, query: { how: document.body.dataset.how ?? "" } })}>plain</button><input data-note="" /><b data-mutation="">{toggle.pending ? "pending" : toggle.error ? "refused" : "still"}</b></div>;
}
`,
    "pages/tasks.tsx": tasks("tasks"),
    // a slot whose part waits, with its own Loading, beside two pages
    "pages/seg/_layout.tsx": "export default function Layout({ children, side }: any) {\n  return <section>{children}<aside id=\"seg\">{side}</aside></section>;\n}\n",
    "pages/seg/(@side)/default.tsx": live.replace("../", "../../../") + after + 'let n = 0;\nasync function Part() {\n  await after(500);\n  return <p><b id="drawn">{`drawn ${++n}`}</b><input id="in-side" /><Counter name="side" /></p>;\n}\nexport const Loading = () => <i id="loading">loading</i>;\nexport default function Side() {\n  return <Part />;\n}\n',
    "pages/seg/a.tsx": page("seg-a") + data,
    "pages/seg/b.tsx": page("seg-b") + data,
    // pages that ask for view transitions, one hydrated and one that says no
    "pages/vt/_layout.tsx": "export const viewTransition = true;\nexport default function Layout({ children }: any) {\n  return <section>{children}</section>;\n}\n",
    "pages/vt/a.tsx": live.replace("../", "../../") + page("vt-a", '<Counter name="vt-a" /><div style={{ height: 2500 }} />') + data,
    "pages/vt/b.tsx": live.replace("../", "../../") + page("vt-b", '<Counter name="vt-b" />') + data,
    "pages/vt/hyd.tsx": page("vt-hyd"),
    "pages/vt/off.tsx": page("vt-off", "", "export const viewTransition = false;\n") + data,
    "pages/tasks2.tsx": tasks("tasks2"),
    "pages/untagged.tsx": tasks("untagged").replace('export const tags = ["tasks"];', ""),
    "pages/untaggedslow.tsx": after + tasks("untaggedslow").replace('export const tags = ["tasks"];', "").replace("=> {", "=> {\n  await after(900);"),
    "pages/tasksslow.tsx": after + tasks("tasksslow").replace("=> {", "=> {\n  await after(400);"),
    "pages/in/_layout.tsx": 'import { As, Side } from "../../components/Side";\nexport default function Layout({ children }: any) {\n  return <section id="in"><Side /><input id="find" /><div id="box" style={{ height: 40, overflow: "auto" }}><div style={{ height: 400 }}>tall</div></div><As user="ada" /><As user="bob" /><As user="" />{children}</section>;\n}\n',
    "pages/in/a.tsx": live.replace("../", "../../") + page("in-a", '<Counter name="in-a" />') + data,
    "pages/in/b.tsx": live.replace("../", "../../") + page("in-b", '<Counter name="in-b" />') + data,
    "pages/in/hyd.tsx": page("in-hyd"),
    "pages/in/list.tsx": loader + live.replace("../", "../../").replace("Counter }", "Counter, Go }") + page("in-list", '<input id="filter" /><Go to="/in/list?keys=c" replace /><p id="say">{props.keys.join()}</p><ul>{props.keys.map((key: string) => <li key={key} data-row={key}><Counter name={key} /><input /></li>)}</ul>', 'export const loader = ({ request }: LoaderContext) => ({ keys: [...(new URL(request.url).searchParams.get("keys") ?? "abc")] });\n') + data,
    "pages/index.tsx": live.replace("Counter }", "Counter, Go, Sign }") + page("home", '<Sign /><Counter name="home"><b>child</b></Counter><Go to="/two" /><Go to="" again /><input name="typed" />', 'export const head = () => ({ title: "Home", meta: [{ name: "description", content: "of home" }] });\n') + data,
    "pages/two.tsx": live + loader + page("two", '<Counter name="two" /><p id="q">{props.q}</p>', 'export const loader = ({ request }: LoaderContext) => ({ q: new URL(request.url).searchParams.get("q") ?? "-" });\nexport const head = () => ({ title: "Two", links: [{ rel: "canonical", href: "/two" }] });\n') + data,
    "pages/plain.tsx": page("plain") + data,
    "pages/hyd.tsx": `import { useState } from "react";\nimport { Sign } from "../components/Counter";\nexport const head = () => ({ title: "Hydrated" });\nexport default function Page() {\n  const [n, set] = useState(0);\n  return <main data-page="hyd"><h1>hyd</h1><button data-counter="hyd" onClick={() => set(n + 1)}>hyd {n}</button><Sign /></main>;\n}\n`,
    "pages/hyd2.tsx": 'import { Island } from "borgo-framework";\nimport Bell from "../islands/Bell";\n' + page("hyd2", '<p>{props.q}</p><Island name="Bell" component={Bell} props={{ name: "hyd2" }} /><form method="post"><button name="b" value="1">post</button></form><i id="said">{props.actionData?.said}</i>', 'export const loader = () => ({ q: "loaded" });\nexport const action = async () => { await new Promise((done) => setTimeout(done, 300)); return { said: "posted" }; };\n'),
    "pages/late.tsx": live + 'import { Suspense } from "react";\n' + after + 'async function Part() {\n  await after(500);\n  return <div id="part" style={{ height: 3000 }}><Counter name="part" /><p id="late-end">end</p></div>;\n}\n' + page("late", '<Counter name="late" /><Suspense fallback={<i id="waits">waits</i>}><Part /></Suspense>') + data,
    // (its answer is cut by the test on the way)
    "pages/broken.tsx": live + 'import { Suspense } from "react";\n' + after + 'async function Part() {\n  await after(300);\n  return <p id="part">part</p>;\n}\n' + page("broken", '<Counter name="broken" /><Suspense fallback={<i id="waits">waits</i>}><Part /></Suspense>') + data,
    "pages/tall.tsx": live + 'import { Suspense } from "react";\n' + after + 'async function Part() {\n  await after(400);\n  return <h2 id="later">later</h2>;\n}\n' + page("tall", '<Counter name="tall" /><div style={{ height: 2500 }} /><h2 id="deep">deep</h2><div style={{ height: 2500 }} /><Suspense fallback={<i id="waits">waits</i>}><Part /></Suspense><div style={{ height: 2500 }} />') + data,
    "pages/isle.tsx": 'import { Island } from "borgo-framework";\nimport Bell from "../islands/Bell";\n' + live + page("isle", '<Counter name="isle" /><Island name="Bell" component={Bell} props={{ name: "isle" }} />') + data,
    // (islands and nothing else of the browser's; a drawing and attributes put together, which go with the page)
    "pages/isles.tsx": 'import { Island } from "borgo-framework";\nimport Bell from "../islands/Bell";\n' + page("isles", '<Island name="Bell" component={Bell} props={{ name: "isles" }} /><div style={{ height: 3000 }} />') + data,
    // (text enough for many screens: in one column, beside a table, and in a part that comes later)
    "pages/long.tsx": live + 'import { Suspense } from "react";\n' + after + 'const text = "Words that take a while to be laid out. ".repeat(6);\nasync function Part() {\n  await after(150);\n  return <p id="part">{text}</p>;\n}\n' + page("long", '<Counter name="long" /><div id="cols" style={{ display: "flex" }}><nav>{Array.from({ length: 60 }, (_, i) => <section key={i} data-left={i}><p style={{ color: "#222" }}>{text}</p></section>)}</nav><article>{Array.from({ length: 90 }, (_, i) => <section key={i} data-right={i}><p>{text}</p></section>)}<table><tbody>{Array.from({ length: 40 }, (_, i) => <tr key={i}><td>{text}</td></tr>)}</tbody></table></article></div><Suspense fallback={<i>waits</i>}><Part /></Suspense>') + data,
    "pages/drawn.tsx": page("drawn", '<svg viewBox="0 0 9 9"><g><circle r="3" id={`c-${props.url}`} /></g></svg>') + data,
    "pages/stay/a.tsx": live.replace("../", "../../").replace("Counter }", "Counter, Go }") + page("stay-a", '<Counter name="stay-a" /><Go to="" again />', 'export const scripts = ["stay"];\n') + data,
    "pages/stay/b.tsx": live.replace("../", "../../") + page("stay-b", '<Counter name="stay-b" />', 'export const scripts = ["other", "stay"];\n') + data,
    "pages/stay/slow.tsx": 'import { Suspense } from "react";\n' + after + 'async function Part() { await after(400); return <i id="part">part</i>; }\n' + page("stay-slow", "<Suspense fallback={<i>wait</i>}><Part /></Suspense>", 'export const scripts = ["stay"];\n') + data,
    "pages/stay/both.tsx": page("stay-both", "", 'export const scripts = ["stay", "widget"];\n') + data,
    "pages/entry.tsx": page("entry", "", 'export const scripts = ["widget"];\n') + data,
    "pages/sent/index.tsx": sent("/two?q=sent", data),
    "pages/sent/hyd.tsx": sent("/hyd", data),
    "pages/cycle/a.tsx": sent("/cycle/b", data),
    "pages/cycle/b.tsx": sent("/cycle/a", data),
    // a cycle of the two kinds
    "pages/cycle/hyd.tsx": sent("/cycle/data"),
    "pages/cycle/data.tsx": sent("/cycle/hyd", data),
    "pages/out.tsx": sent("https://elsewhere.test/there", data),
    // pages whose own content answers to the names a tab reads: a form its fields', the window its elements'
    "pages/clash/index.tsx": live.replace("../", "../../") + page("clash", '<form><input name="children" /><input name="textContent" /><input name="style" /><input name="firstChild" /><p>{"words of a booking ".repeat(60)}</p></form><div style={{ height: 1500 }} />{Array.from({ length: 20 }, (_, i) => <p key={i} data-p={i}>{"more words ".repeat(70)}</p>)}<Counter name="clash" />', 'export const scripts = ["stay"];\n') + data,
    "pages/clash/raw.tsx": page("clash-raw", '{Array.from({ length: 12 }, (_, i) => <p key={i} data-p={i}>{"words ".repeat(120)}</p>)}<div dangerouslySetInnerHTML={{ __html: `<form><input name="getClientRects"><input name="childElementCount"><input name="contains"><input name="isConnected"></form>` + "<p data-p>words</p>".repeat(200) }} />', 'export const scripts = ["stay"];\n') + data,
    "pages/clash/ids.tsx": live.replace("../", "../../") + page("clash-ids", '<Counter name="ids" />{["__be", "__bt", "__bl", "__bi", "__bq", "__BORGO_CSP__", "__BORGO_LANG__", "borgo-i18n", "borgo-announcer"].map((id) => <h2 key={id} id={id}>{id}</h2>)}', 'export const scripts = ["stay"];\n') + data,
    "pages/clash/seen.tsx": page("clash-seen", '{[0, 1, 2].map((i) => <section key={i} data-own={i} style={{ contentVisibility: "auto", containIntrinsicHeight: "900px", color: "red" }}>{"words ".repeat(200)}</section>)}<section data-size="" style={{ containIntrinsicSize: "auto 700px" }}>{"words ".repeat(200)}</section>{Array.from({ length: 40 }, (_, i) => <section key={i} data-p={i}><p>{"words ".repeat(120)}</p><h2 id={i === 30 ? "far" : undefined}>x</h2></section>)}') + data,
    "pages/clash/low.tsx": 'export default () => <main data-page="clash-low"><div style={{ height: 3000 }}>tall</div>{Array.from({ length: 9 }, (_, i) => <p key={i} data-p={i}>{"words ".repeat(120)}</p>)}<header><h1>low</h1><p>about it</p></header></main>;\n' + data,
    "pages/clash/names.tsx": page("clash-names", "{props.name && <img name={props.name} alt={props.name} />}<Counter name=\"names\" />", live.replace("../", "../../") + "export const loader = ({ request }: any) => ({ name: new URL(request.url).searchParams.get(\"name\") });\n") + data,
    // kept for everybody, with parts of whoever asks: one in the layout they share, one with an island, and one that is late
    "components/parts.tsx": `import { Island } from "borgo-framework";
import { live } from "borgo-framework/keep";
import Bell from "../islands/Bell";
${after}const who = (session: unknown) => (session as { name: string } | null)?.name ?? "nobody";
export const Hello = live("hello", { fallback: <b id="hello">hello</b> }, (_: object, { session }) => <b id="hello">hello {who(session)}</b>);
export const Basket = live("basket", { fallback: <i id="basket">basket</i> }, ({ of }: { of: string }, { session }) => <i id="basket">basket of {who(session)}<Island name="Bell" component={Bell} props={{ name: of }} /></i>);
export const Tardy = live("tardy", { fallback: <i id="tardy">wait</i> }, async (_: object, { session }) => (await after(500), <i id="tardy">late for {who(session)}</i>));
`,
    "pages/shop/_layout.tsx": 'import { As, Side } from "../../components/Side";\nimport { Hello } from "../../components/parts";\nexport default function Layout({ children }: any) {\n  return <section id="shop"><Side /><Hello /><As user="ada" />{children}</section>;\n}\n',
    "pages/shop/a.tsx": after + live.replace("../", "../../") + 'import { Basket } from "../../components/parts";\n' + page("shop-a", '<Counter name="shop-a" /><Basket of="shop-a" />', 'export const revalidate = "manual";\nexport const loader = async () => { await after(400); return {}; };\n') + data,
    "pages/shop/b.tsx": after + live.replace("../", "../../") + 'import { Basket, Tardy } from "../../components/parts";\n' + page("shop-b", '<Counter name="shop-b" /><Basket of="shop-b" /><Tardy />', 'export const revalidate = "manual";\nexport const loader = async () => { await after(400); return {}; };\n') + data,
    "pages/csp.tsx": page("csp", "", 'export const csp = { "img-src": ["https://img.test"] };\n') + data,
    "pages/slow.tsx": after + live + page("slow", '<Counter name="slow" />', "export const loader = async () => { await after(700); return {}; };\n") + data,
    "pages/slow2.tsx": after + live + page("slow2", '<Counter name="slow2" />', "export const loader = async () => { await after(700); return {}; };\n") + data,
    "pages/slowhyd.tsx": after + page("slowhyd", "", "export const loader = async () => { await after(700); return {}; };\n"),
    // an address that both kinds of page match: the server says whose it is
    "pages/x/[slug].tsx": page("slug", "<p>{props.params?.slug}</p>"),
    "pages/x/server.tsx": live.replace("../", "../../") + page("xserver", '<Counter name="xserver" />') + data,
    "pages/who.tsx": loader + live + page("who", '<p id="who">{props.who}</p><Counter name="who" />', 'export const loader = ({ request }: LoaderContext) => ({ who: /(?:^|;\\s*)user=([a-z]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "nobody" });\n') + data,
    "pages/[lang]/hello.tsx": 'import { Island, useT } from "borgo-framework";\nimport Bell from "../../islands/Bell";\nimport { Hi } from "../../components/Counter";\nexport default function Page() {\n  const t = useT();\n  return <main data-page="hello"><h1>hello</h1><i data-hi="server">{t("hi")}</i><Hi /><Island name="Bell" component={Bell} props={{ name: "hello" }} /></main>;\n}\n' + data,
    "pages/[lang]/ciao.tsx": 'import { useT } from "borgo-framework";\nexport default function Page() {\n  const t = useT();\n  return <main data-page="ciao"><h1>ciao</h1><i data-hi="page">{t("hi")}</i></main>;\n}\n',
    "pages/throws.tsx": page("throws", "", 'export const loader = () => { throw new Error("no"); };\n') + data,
    "pages/_404.tsx": live + page("none", '<Counter name="none" />') + data,
    "pages/form.tsx": `import { CsrfField, type ActionContext } from "borgo-framework";\n${live}export const action = async ({ request }: ActionContext) => ({ q: String((await request.formData()).get("q")) });\n${page("form", '<form method="post"><CsrfField /><input name="q" /><button id="send">send</button><b id="said">{props.actionData?.q}</b></form><form method="post" action="/hyd2"><CsrfField /><button id="other" name="b" value="1">send</button></form><Counter name="form" />')}${data}`,
  };
}

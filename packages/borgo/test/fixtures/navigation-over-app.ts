// The app of e2e/navigation-over.e2e.ts: server pages shown over another one, in a slot of a layout they share
import { navigationForms } from "./navigation-forms";
import { navigationRouterFiles } from "./navigation-router-app";

const data = "export const hydrate = false;\n";
const loader = 'import type { LoaderContext } from "borgo-framework";\n';
const uses = (up: string, what = "Counter") => `import { ${what} } from "${up}components/Counter";\n`;
const link = (to: string, name = to) => `<a href="${to}" data-to="${name}">${name}</a>`;
const page = (name: string, body = "", head = "") => `${head}export default function Page(props: any) {\n  return <main data-page="${name}"><h1>${name}</h1>${body}</main>;\n}\n`;
const over = (name: string, body = "", head = "") => `${head}export default function Over(props: any) {\n  return <div data-over="${name}"><h2>${name}</h2>${body}</div>;\n}\n`;
const tasks = 'export const loader = async ({ api, params }: LoaderContext) => {\n  const mine = api as any;\n  return { id: (params as any).id ?? "", tasks: (await mine("GET /api/tasks")) as Record<string, boolean> };\n};\n';
const after = "const after = (ms: number) => new Promise((done) => setTimeout(done, ms));\n";
const part = (ms: number) => `import { Suspense } from "react";\n${after}async function Part() {\n  await after(${ms});\n  return <p id="part"><Counter name="part" /></p>;\n}\n`;
const slot = "export default function Layout({ children, modal }: any) {\n  return <section>{children}<aside id=\"slot\" style={{ position: \"fixed\", top: 0, right: 0, background: \"#fff\" }}>{modal}</aside></section>;\n}\n";
const nothing = "export default () => null;\n";

export function navigationOverFiles(): Record<string, string> {
  const base = navigationRouterFiles();
  const from = (...names: string[]) => Object.fromEntries(names.map((name) => [name, base[name]!]));
  return {
    ...from("index.html", "api/api.go", "api/tasks.go", "components/Tasks.tsx", "i18n.ts", "messages/en.json", "messages/it.json", "islands/Bell.tsx", "client/stay.ts", "client/stay.css", "client/_told.ts"),
    ...navigationForms,
    "components/Counter.tsx":
      base["components/Counter.tsx"]!.replace("{ useEffect,", "{ use, useEffect,") +
      `// closes by itself, as a modal does: Escape is the browser's to answer, and the step back is its own
export function Dialog({ children }: { children?: ReactNode }) {
  const ref = (el: HTMLDialogElement | null) => void (el && !el.open && el.showModal());
  return <dialog ref={ref} data-dialog="" onClose={() => history.back()}>{children}</dialog>;
}
export function Back() {
  return <button data-back="" onClick={() => history.back()}>back</button>;
}
// has nothing to show for a while, in the browser
let come: Promise<string> | undefined;
export function Later() {
  return <p data-later="">{typeof window === "undefined" ? "here" : use((come ??= new Promise((done) => setTimeout(() => done("here"), 400))))}</p>;
}
// what a layout gives a component to draw, side by side with what it draws itself
export function Shell({ children, side }: { children?: ReactNode; side?: ReactNode }) {
  const [n, set] = useState(0);
  return <div><button type="button" data-counter="shell" onClick={() => set(n + 1)}>shell {n}</button><aside>{side}</aside>{children}</div>;
}
// a form of a component's own: what is in it is React's
export function Mine({ id }: { id: string }) {
  return <form method="post" data-mine=""><input type="hidden" name="id" value={id} /><input data-mine-note="" /><input type="file" data-mine-file="" /></form>;
}
// shows what it was given, or does not
export function Curtain({ children }: { children?: ReactNode }) {
  const [open, set] = useState(false);
  return <div><button data-curtain="" onClick={() => set(!open)}>curtain</button>{open ? children : null}</div>;
}
`,
    "pages/index.tsx": page("home", link("/photos")) + data,
    "pages/two.tsx": uses("../") + page("two", `<Counter name="two" />${link("/photos")}${link("/photos/slow")}${link("/held")}${link("/photos/1")}`) + data,
    "pages/login.tsx": page("login") + data,
    "pages/photos/_layout.tsx": slot,
    "pages/photos/(@modal)/default.tsx": nothing,
    // the page that stays under: with what is the visitor's in it
    "pages/photos/index.tsx":
      loader + uses("../../", "Counter, Go") + 'import { Tasks } from "../../components/Tasks";\nexport const tags = ["tasks"];\nexport const head = () => ({ title: "Photos" });\n' + tasks +
      page("photos", `<Counter name="photos" /><input id="typed" /><p id="stored">{JSON.stringify(props.tasks)}</p><Go to="" again /><div style={{ height: 1500 }} />${["/photos/1", "/photos/2", "/photos/secret", "/photos/sent", "/photos/late", "/photos/dialog", "/photos/broken", "/photos/later", "/photos/slow", "/photos/hyd", "/two", "/photos"].map((to) => link(to)).join(" ")}<div style={{ height: 1500 }} />`) + data,
    "pages/photos/[id].tsx": loader + uses("../../") + 'export const tags = ["tasks"];\nexport const head = () => ({ title: "Photo" });\n' + tasks + page("photo", `<Counter name="photo" /><b id="id">{props.id}</b>${link("/photos")}${link("/photos/2")}`) + data,
    "pages/photos/(@modal)/(.)[id].tsx":
      uses("../../../", "Counter, Back") + 'import { Tasks } from "../../../components/Tasks";\n' +
      over("photo", `<Counter name="over" /><b id="over-id">{props.id}</b><p id="over-stored">{JSON.stringify(props.tasks)}</p><input id="over-typed" /><Tasks tasks={props.tasks} /><Back />${link("/photos/2", "next")}${link("/photos", "close")}${link("/two", "away")}${link("/photos/slow", "beside")}`),
    // whose guard is its own, over the page too
    "pages/photos/secret.tsx": 'import { redirect } from "borgo-framework";\nexport const guard = ({ request }: any) => (/user=ada/.test(request.headers.get("cookie") ?? "") ? { user: "ada" } : redirect("/login"));\n' + page("secret", "<i>the secret</i>") + data,
    "pages/photos/(@modal)/(.)secret.tsx": loader + 'export const loader = (_: LoaderContext) => ({ said: "the secret over" });\n' + over("secret", "<i id=\"said\">{props.said}</i>"),
    "pages/photos/sent.tsx": 'import { redirect } from "borgo-framework";\nexport const loader = () => redirect("/two");\n' + page("sent") + data,
    "pages/photos/(@modal)/(.)sent.tsx": over("sent"),
    "pages/photos/late.tsx": page("late") + data,
    "pages/photos/(@modal)/(.)late.tsx": uses("../../../") + part(400) + over("late", "<Suspense fallback={<i id=\"waits\">waits</i>}><Part /></Suspense>"),
    "pages/photos/dialog.tsx": page("dialog") + data,
    "pages/photos/(@modal)/(.)dialog.tsx": uses("../../../", "Dialog") + "export default () => <Dialog><h2>dialog</h2><button id=\"in\">in</button></Dialog>;\n",
    // (its answer is cut by the test on the way)
    "pages/photos/broken.tsx": page("broken") + data,
    "pages/photos/(@modal)/(.)broken.tsx": uses("../../../") + part(300) + over("broken", "<Suspense fallback={<i id=\"waits\">waits</i>}><Part /></Suspense>"),
    "pages/photos/later.tsx": page("later") + data,
    "pages/photos/(@modal)/(.)later.tsx": uses("../../../", "Later") + over("later", "<Later />"),
    // under it: a part that is still to come, an island, a script that stays; and an island over it
    "pages/photos/slow.tsx":
      'import { Island } from "borgo-framework";\nimport Bell from "../../islands/Bell";\n' + uses("../../") + part(900) + page("slow", `<Suspense fallback={<i id="waits">waits</i>}><Part /></Suspense><Island name="Bell" component={Bell} props={{ name: "under" }} />${link("/photos/isle")}${link("/photos/1")}`, 'export const scripts = ["stay"];\n') + data,
    "pages/photos/isle.tsx": page("isle") + data,
    "pages/photos/(@modal)/(.)isle.tsx": 'import { Island } from "borgo-framework";\nimport Bell from "../../../islands/Bell";\n' + over("isle", '<Island name="Bell" component={Bell} props={{ name: "over" }} />'),
    // a hydrated page under the same layout: from it a server page is a page
    "pages/photos/hyd.tsx": page("hyd", link("/photos/1")),
    // two layouts that show no slot: never, and not before somebody asks
    "pages/shut/_layout.tsx": "export default function Layout({ children }: any) {\n  return <section>{children}</section>;\n}\n",
    "pages/shut/(@modal)/default.tsx": nothing,
    "pages/shut/index.tsx": uses("../../") + page("shut", `<Counter name="shut" />${link("/shut/one")}`) + data,
    "pages/shut/one.tsx": page("one") + data,
    "pages/shut/(@modal)/(.)one.tsx": over("one"),
    "pages/held/_layout.tsx": uses("../../", "Curtain") + "export default function Layout({ children, modal }: any) {\n  return <section>{children}<Curtain>{modal}</Curtain></section>;\n}\n",
    "pages/held/(@modal)/default.tsx": '\nexport default () => <i id="default">nothing is open</i>;\n',
    "pages/held/index.tsx": uses("../../") + page("held", `<Counter name="held" />${link("/held/one")}`) + data,
    "pages/held/one.tsx": loader + 'export const tags = ["tasks"];\n' + tasks + page("one") + data,
    "pages/held/(@modal)/(.)one.tsx": uses("../../../") + 'import { Tasks } from "../../../components/Tasks";\n' + over("one", '<Counter name="over" /><p id="over-stored">{JSON.stringify(props.tasks)}</p><Tasks tasks={props.tasks} />'),
    // records: a page, a slot's page and what is shown over the page, each with something of the visitor's in it
    "lib/record.tsx": `import { Counter } from "../components/Counter";
export const Record = ({ name, id }: { name: string; id: string }) => (
  <div data-record={name}><b>{id}</b><textarea /><input type="checkbox" /><input type="file" /><Counter name={name} /></div>
);
`,
    "pages/u/_layout.tsx": "export default function Layout({ children, side, modal }: any) {\n  return <section>{children}<aside>{side}</aside><aside>{modal}</aside></section>;\n}\n",
    "pages/u/(@side)/default.tsx": 'import { Record } from "../../../lib/record";\nexport default () => <Record name="side-default" id="-" />;\n',
    "pages/u/(@side)/[id].tsx": 'import { Record } from "../../../lib/record";\nexport const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <Record name="side" id={id} />;\n',
    "pages/u/(@modal)/default.tsx": 'import { Record } from "../../../lib/record";\nexport default () => <Record name="modal-default" id="-" />;\n',
    "pages/u/(@modal)/[id].tsx": 'import { Record } from "../../../lib/record";\nexport const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <Record name="modal" id={id} />;\n',
    "pages/u/(@modal)/(.)more/[id].tsx": `import { Record } from "../../../../lib/record";\nexport const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <div data-over="more"><Record name="over" id={id} /><form method="post" data-form="over"><input name="note" /></form>${link("/u/more/1")}${link("/u/more/2")}${link("/u/more/1?v=2")}</div>;\n`,
    ...Object.fromEntries(["index", "list", "[id]"].map((name) => [
      `pages/u/${name}.tsx`,
      uses("../../", "Go") + `import { Record } from "../../lib/record";\n` + page(name === "[id]" ? "u" : name, `<Record name="page" id={props.id ?? "-"} /><form method="post" data-form="under"><input name="note" /></form><Go to="" again />${["/u", "/u/list", "/u/1", "/u/2", "/u/more/1"].map((to) => link(to)).join("")}`, name === "[id]" ? "export const loader = ({ params }: any) => ({ id: params.id });\n" : "") + data,
    ])),
    "pages/u/more/[id].tsx": page("more") + data,
    // the same in a layout whose page and slot are given to a client component
    "pages/v/_layout.tsx": 'import { Shell } from "../../components/Counter";\nexport default function Layout({ children, side }: any) {\n  return <Shell side={side}>{children}</Shell>;\n}\n',
    "pages/v/(@side)/default.tsx": nothing,
    "pages/v/(@side)/[id].tsx": 'import { Record } from "../../../lib/record";\nexport const loader = ({ params }: any) => ({ id: params.id });\nexport default ({ id }: any) => <Record name="side" id={id} />;\n',
    "pages/v/[id].tsx": 'import { Record } from "../../lib/record";\nexport const loader = ({ params }: any) => ({ id: params.id });\n' + page("v", `<Record name="page" id={props.id} />${link("/v/1")}${link("/v/2")}`) + data,
    // forms, where the page stays and its address does not
    "pages/ed/_layout.tsx": `import { Counter } from "../../components/Counter";
export default function Layout({ children }: any) {
  return (
    <section>
      <form method="post" action="/api/news" data-form="fixed"><input type="hidden" name="list" value="all" /><input name="note" /><input type="file" name="file" /><Counter name="fixed" /></form>
      <form method="post" data-borgo-keep="" data-form="draft"><input name="note" /><input type="file" name="file" /><Counter name="draft" /></form>
      <form method="post" action="?/quick" data-form="relative"><input name="note" /></form>
      <form method="POST" data-form="bare"><input name="note" /><Counter name="bare" /></form>
      <form action="/ed" data-form="search"><input name="note" /><input type="checkbox" name="tick" /><input type="password" name="pass" /><input type="file" name="file" /></form>
      <input data-loose="" /><input type="password" data-loose-pass="" />
      {children}
    </section>
  );
}
`,
    ...Object.fromEntries(["index", "more"].map((name) => [
      `pages/ed/${name}.tsx`,
      `import { CsrfField, type LoaderContext } from "borgo-framework";
import { Suspense } from "react";
import { Counter, Go, Mine } from "../../components/Counter";
${data}${after}export const loader = ({ request }: LoaderContext) => ({ id: new URL(request.url).searchParams.get("id") ?? "0", to: new URL(request.url).searchParams.get("to") ?? "a" });
async function Late({ id }: { id: string }) {
  await after(300);
  return <form method="post" action="/api/late" data-form="late"><input type="hidden" name="id" value={id} /><input name="note" /><Counter name="late" /></form>;
}
export default function Page({ id, to }: any) {
  return (
    <main data-page="${name}"><h1>${name}</h1><b id="id">{id}</b>
      <form method="post" action="/api/save" id="ed" data-form="edit"><CsrfField /><input type="hidden" name="id" value={id} /><input name="note" defaultValue={"of " + id} /><input type="checkbox" name="tick" /><input type="file" name="file" /><select name="pick"><option>a</option><option>b</option></select><Counter name="edit" /></form>
      <textarea form="ed" name="far" />
      <form method="post" action={"/api/" + to} data-form="sent"><input name="note" /></form>
      <form method="post" action="/api/button" data-form="button"><input name="note" /><button name="id" value={id}>save</button></form>
      <form key={id} action="/ed" data-form="keyed"><input name="note" /></form>
      <section key={"s" + id} data-keyed=""><p>words</p><input data-in-keyed="" /></section><Counter key={id + "c"} name="keyed" />
      <Counter name="ed" /><Mine id={id} /><Go to="" again />
      <Suspense fallback={<i id="waits">waits</i>}><Late id={id} /></Suspense>
      ${["/ed?id=1", "/ed?id=1&sort=x", "/ed?id=2", "/ed?id=2&to=b", "/ed?id=2&to=b&sort=x", "/ed/more?id=2"].map((to) => link(to)).join("")}
    </main>
  );
}
`,
    ])),
    // one language for both
    "pages/[lang]/list/_layout.tsx": slot,
    "pages/[lang]/list/(@modal)/default.tsx": nothing,
    "pages/[lang]/list/index.tsx": page("list", `${link("/en/list/x")}${link("/it/list/x")}`) + data,
    "pages/[lang]/list/x.tsx": 'import { useT } from "borgo-framework";\n' + page("x").replace("return", "const t = useT();\n  return").replace("</h1>", '</h1><b id="hi">{t("hi")}</b>') + data,
    "pages/[lang]/list/(@modal)/(.)x.tsx": 'import { useT } from "borgo-framework";\nimport { Hi } from "../../../../components/Counter";\n' + over("x", "<b id=\"hi\">{t(\"hi\")}</b><Hi />").replace("return", "const t = useT();\n  return"),
  };
}

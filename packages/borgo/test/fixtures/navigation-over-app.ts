// The app of e2e/navigation-over.e2e.ts: server pages shown over another one, in a slot of a layout they share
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
    // one language for both
    "pages/[lang]/list/_layout.tsx": slot,
    "pages/[lang]/list/(@modal)/default.tsx": nothing,
    "pages/[lang]/list/index.tsx": page("list", `${link("/en/list/x")}${link("/it/list/x")}`) + data,
    "pages/[lang]/list/x.tsx": 'import { useT } from "borgo-framework";\n' + page("x").replace("return", "const t = useT();\n  return").replace("</h1>", '</h1><b id="hi">{t("hi")}</b>') + data,
    "pages/[lang]/list/(@modal)/(.)x.tsx": 'import { useT } from "borgo-framework";\nimport { Hi } from "../../../../components/Counter";\n' + over("x", "<b id=\"hi\">{t(\"hi\")}</b><Hi />").replace("return", "const t = useT();\n  return"),
  };
}

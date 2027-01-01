// Part of the app of e2e/navigation-over.e2e.ts, for e2e/navigation-forms.e2e.ts: every way a form can say which record it
// is of, in every place a form can stand. A page of each place, /forms/<place>?id=1, with a form of each way in it
const fields = '<input name="note" /><input type="checkbox" name="tick" /><input type="password" name="pass" /><input type="file" name="file" /><Said />';
const form = (name: string, inside: string, given = 'method="post" action="/api/x"') => `<form ${given} data-form="${name}">${fields}${inside}</form>`;
const hidden = '<input type="hidden" name="id" value={id} />';
// (written out in each page, so that where a component is given them they are elements it can read)
const forms: Record<string, string> = {
  hidden: form("hidden", hidden),
  button: form("button", '<button name="id" value={id}>save</button>'),
  action: form("action", "", 'method="post" action={"/api/x/" + id}'),
  formaction: form("formaction", '<button formAction={"/api/x/" + id}>save</button>'),
  image: form("image", '<input type="image" alt="save" formAction={"/api/x/" + id} />'),
  posts: form("posts", '<button formMethod="POST" name="id" value={id}>save</button>', 'action="/api/x"'),
  readonly: form("readonly", '<input readOnly name="id" value={id} />'),
  select: form("select", '<select name="id"><option value={id}>this one</option></select>'),
  radio: form("radio", '<input type="radio" name="id" value={id} defaultChecked />'),
  text: form("text", "<p>About {id}</p>"),
  field: form("field", "<Field id={id} />"),
  effect: form("effect", "<Effect id={id} />"),
  // a control more or less, by a condition and in a list
  part: form("part", '{id === "1" ? <input type="hidden" name="first" /> : null}'),
  list: form("list", '{Array.from({ length: Number(id) }, (_, i) => <input key={i} type="hidden" name="row" value="x" />)}'),
  // (an attribute in a template of the build)
  plain: "<Plain id={id} />",
  late: form("late", "<Suspense fallback={<i>waits</i>}><Late id={id} /></Suspense>"),
  bare: form("bare", "", 'method="post"'),
  attached: form("attached", "", 'method="post" action="/api/x" id="attached"') + '<input type="hidden" name="id" form="attached" value={id} />',
  // a number like the ids of useId, and an address that stands on the page's own
  number: form("number", '<input type="hidden" name="id" value={"INV_" + (2023 + Number(id)) + "R_1"} />'),
  relative: form("relative", '<button formAction="?/save">save</button>'),
  // one that asks at the first address and posts at the second
  turns: form("turns", hidden, 'method={id === "1" ? "get" : "post"} action="/api/x"'),
  // the very same in both
  same: form("same", '<input type="hidden" name="id" value="all" /><p>About them all</p><Field id="all" /><Labelled /><Card><Extra /></Card>'),
  // (the token is the tab's own, in no answer)
  token: form("token", "<CsrfField />"),
  // these keep what was typed: one that asks and sends nothing, and one the app says is the same everywhere
  get: form("get", hidden, 'action="/api/x"'),
  keep: form("keep", hidden, 'method="post" action="/api/x" data-borgo-keep'),
};
export const FORMS = Object.keys(forms);
export const PLACES = ["page", "rows", "card", "server", "cloned", "spread", "twice", "whole", "layout", "slot", "over", "dialog", "read", "waits"];
// (one server child more at one of the two: the numbers of those after it are others)
const all = `<b data-id="">{id}</b>{id === "2" ? <Card><Extra /></Card> : null}${Object.values(forms).join("")}`;

const client = `"use client";
import { Children, cloneElement, isValidElement, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
type Given = { children?: ReactNode };
export const Field = ({ id, uid }: { id: string; uid?: string }) => <input type="hidden" name="id" value={id} id={uid} />;
export function Effect({ id }: { id: string }) {
  const [v, set] = useState("");
  useEffect(() => set(id), [id]);
  return <input type="hidden" name="id" value={v} />;
}
// holds what is typed, as React does
export function Said() {
  const [said, say] = useState("");
  return <textarea name="said" value={said} onChange={(e) => say(e.target.value)} />;
}
export const Card = ({ children }: Given) => <div>{children}</div>;
// puts a ref and a listener of its own on the forms it was given
export function Cloned({ children }: Given) {
  const ref = useRef(null);
  return <div>{Children.map(children, (one) => (isValidElement(one) && one.type === "form" ? cloneElement(one as any, { ref, onReset: () => {} }) : one))}</div>;
}
// draws them itself, of what they were given
export const Spread = ({ children }: Given) => <div>{Children.map(children, (one) => (isValidElement(one) && one.type === "form" ? <form {...(one.props as object)} /> : one))}</div>;
export const Twice = ({ children }: Given) => <div><div>{children}</div><div>{children}</div></div>;
// a form of its own
export const Own = ({ children, id }: Given & { id?: string }) => <form method="post" action="/api/x" data-form="own">{children}<input type="password" name="mine" /><input name="id" type="hidden" value={id} /></form>;
export function Secret({ name }: { name: string }) {
  const [shown, show] = useState(false);
  const [typed, type] = useState("");
  return <p><input data-secret={name} type={shown ? "text" : "password"} value={typed} onChange={(e) => type(e.target.value)} /><button type="button" data-show={name} onClick={() => show(!shown)}>{typed.length}</button></p>;
}
// (not drawn again for another address)
export const Still = memo(Secret);
export const Far = ({ id, form }: { id: string; form: string }) => <input type="hidden" name="id" form={form} value={id} />;
// writes in its field what it had put by
export function Draft({ id }: { id: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => void ((ref.current!.value = "draft of " + id), ((self as any).drafts = ((self as any).drafts ?? 0) + 1)), []);
  return <input ref={ref} name="draft" />;
}
// at the end of the document; and one that reads what it is given
export function Dialog({ children }: Given) {
  const [up, set] = useState(false);
  useEffect(() => set(true), []);
  return up ? createPortal(<div role="dialog">{children}</div>, document.body) : null;
}
// in a root of its own, and in a frame; and one whose children are shown when asked for
export function Shadow({ children, mode = "open" }: Given & { mode?: "open" | "closed" }) {
  const ref = useRef<HTMLDivElement>(null);
  const [root, set] = useState<ShadowRoot | null>(null);
  useEffect(() => {
    const root = ref.current!.attachShadow({ mode });
    ((self as any).roots ??= []).push(root);
    set(root);
  }, []);
  return <div ref={ref}>{root && createPortal(children, root as any)}</div>;
}
export function Frame({ children }: Given) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [body, set] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const { body } = ref.current!.contentDocument!;
    ((self as any).roots ??= []).push(body);
    set(body);
  }, []);
  return <><iframe ref={ref} />{body && createPortal(children, body)}</>;
}
export function Shut({ children }: Given) {
  const [open, set] = useState(true);
  return <div><button type="button" data-shut="" onClick={() => set(!open)}>shut</button>{open ? children : null}</div>;
}
// (saves when the keyboard leaves it, without React)
export function Leaves() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ["blur", "focusout", "change"].forEach((on) => ref.current!.addEventListener(on, (e) => (e.target as HTMLInputElement).form!.requestSubmit())), []);
  return <input ref={ref} name="leaves" />;
}
export const Read = ({ children }: Given) => <Dialog><Cloned>{children}</Cloned></Dialog>;
// sends the form it stands in, or its own, as soon as something in it is another
const send = (e: { target: EventTarget | null; currentTarget: any }) => ((e.target as HTMLInputElement).form ?? e.currentTarget).requestSubmit();
export const Sends = () => <p onChange={send}><input type="file" name="file" /><input type="password" name="pass" /></p>;
export function SendsOwn({ id }: { id: string }) {
  const [typed, type] = useState("");
  return <form method="post" action="/api/x" data-sends="" onReset={send} onChange={send}><input type="hidden" name="id" value={id} /><input type="file" name="file" /><input type="password" name="pass" /><input type="password" name="held" value={typed} onChange={(e) => type(e.target.value)} /></form>;
}
export const Hears = ({ children }: Given) => <div onReset={send} onChange={send}>{children}</div>;
export const Upload = () => <input type="file" data-upload="own" />;
`;
const uses = (up: string) => `import { createElement, Suspense, useId } from "react";
import { CsrfField } from "borgo-framework";
import { Card, Cloned, Dialog, Draft, Effect, Far, Field, Frame, Hears, Leaves, Own, Read, Said, Secret, Sends, SendsOwn, Shadow, Shut, Spread, Still, Twice, Upload } from "${up}components/Forms";
import { Go } from "${up}components/Counter";
`;
// (what a page finds in no document: known by a name)
const apart = (name: string) => `<form method="post" action="/api/x" data-apart="${name}"><input type="hidden" name="id" value={id} /><textarea name="note" /><input type="file" name="file" /><input type="password" name="pass" /><p>about it</p></form><form data-apart="${name} asks"><input type="hidden" name="id" value={id} /><textarea name="note" /></form>`;
const loader = 'export const loader = ({ request }: any) => ({ id: new URL(request.url).searchParams.get("id") ?? "0" });\n';
// (a late part comes after its time, and not while the file a test names is there: what is done meanwhile takes as long as it takes)
const after = `const after = async (ms: number) => {
  await new Promise((done) => setTimeout(done, ms));
  const hold = process.env.BORGO_E2E_HOLD;
  for (let i = 0; hold && i < 1000 && (await Bun.file(hold).exists()); i++) await new Promise((done) => setTimeout(done, 20));
};
`;
const late = `${after}async function Late({ id, ms = 250 }: { id: string; ms?: number }) {
  await after(ms);
  return <p><input type="hidden" name="id" data-late="" value={id} /></p>;
}
async function Whole({ id, ms = 150 }: { id: string; ms?: number }) {
  await after(ms);
  return <section>${all.replace(forms.bare!, "")}</section>;
}
// (a part with a form that sends to the address in it, made by React)
async function Bare({ id }: { id: string }) {
  await after(1500);
  return <Card><b data-id="">{id}</b>${forms.bare}${forms.same}</Card>;
}
async function Asks({ id }: { id: string }) {
  await after(2000);
  return <section><b data-id="">{id}</b>${forms.get}${forms.keep}</section>;
}
async function Later({ id }: { id: string }) {
  await after(2000);
  return <><b data-id="">{id}</b><Far id={id} form="far" /></>;
}
async function Keyed({ id }: { id: string }) {
  await after(2000);
  return <form key={id} id="waited" method="post" action="/api/x"><input type="hidden" name="id" data-late="" value={id} /></form>;
}
async function Rooted({ id }: { id: string }) {
  await after(2000);
  return <><b data-id="">{id}</b><Shadow>${apart("part")}</Shadow><Shadow><Cloned>${apart("part read")}</Cloned></Shadow></>;
}
// (a part crosses as one piece, and not as elements)
const Of = ({ children }: any) => <Suspense fallback={null}><section>{children}</section></Suspense>;
const Plain = ({ id }: { id: string }) => (
  <form method="post" action="/api/x" data-form="plain"><input name="note" /><input type="checkbox" name="tick" /><input type="password" name="pass" /><input type="file" name="file" /><textarea name="said" /><p title={id}>about it</p></form>
);
async function Held({ id }: { id: string }) {
  await after(400);
  return <p data-id="">{id}</p>;
}
const Extra = () => <hr />;
const Labelled = () => <Field id="all" uid={useId()} />;
const Server = ({ id }: { id: string }) => <section>${all}</section>;
`;
const data = "export const hydrate = false;\n";
const links = (to: string) => ["1", "2"].map((id) => `<a href="${to}?id=${id}" data-to="${to}?id=${id}">${id}</a>`).join("") + '<Go to="" again />';
const head = (up: string) => uses(up) + loader + late;
const page = (name: string, body: string) => `${head("../../")}export default function Page({ id }: any) {\n  return <main data-page="${name}"><h1>${name}</h1>${links("/forms/" + name)}${body}</main>;\n}\n${data}`;

export const navigationForms: Record<string, string> = {
  "components/Forms.tsx": client,
  "pages/forms/page.tsx": page("page", all),
  "pages/forms/rows.tsx": page("rows", `{["a"].map((key) => <section key={key}>${all}</section>)}`),
  "pages/forms/card.tsx": page("card", `<Card>${all}</Card>`),
  "pages/forms/server.tsx": page("server", "<Card><Server id={id} /></Card>"),
  "pages/forms/cloned.tsx": page("cloned", `<Cloned>${all}</Cloned>`),
  "pages/forms/spread.tsx": page("spread", `<Spread>${all}</Spread>`),
  "pages/forms/twice.tsx": page("twice", `<Twice>${all}</Twice>`),
  "pages/forms/whole.tsx": page("whole", "<Suspense fallback={<i>waits</i>}><Whole id={id} /></Suspense>"),
  // (long enough to do something meanwhile, however slow the machine)
  "pages/forms/slow.tsx": page("slow", `<b data-id="">{id}</b>${forms.late!.replace("<Late ", "<Late ms={50} ")}`),
  "pages/forms/slowly.tsx": page("slowly", "<Suspense fallback={<i>waits</i>}><Whole ms={2000} id={id} /></Suspense>"),
  "pages/forms/asks.tsx": page("asks", '<form method="post"><input name="far" /></form><Suspense fallback={<i>waits</i>}><Asks id={id} /></Suspense>'),
  // (a part with nothing in it but a control, which a component draws, of a form that stands outside)
  "pages/forms/far.tsx": page("far", '<form id="far" method="post" action="/api/x"><textarea name="note" /></form><Suspense fallback={<i>waits</i>}><Later id={id} /></Suspense>'),
  "pages/forms/dialog.tsx": page("dialog", `<Dialog>${all}</Dialog>`),
  "pages/forms/read.tsx": page("read", `<Read>${all}</Read>`),
  // (the forms of a part that is still to come, at the end of the document)
  "pages/forms/waits.tsx": page("waits", "<Suspense fallback={<i>waits</i>}><Dialog><Whole id={id} /></Dialog><Held id={id} /></Suspense>"),
  "pages/forms/apart.tsx": page("apart", `<b data-id="">{id}</b><Shadow>${apart("open")}</Shadow><Shadow mode="closed">${apart("closed")}</Shadow><Shadow><section><Shadow mode="closed">${apart("nested")}</Shadow></section></Shadow>
    <Shadow mode="closed"><Cloned>${apart("read")}</Cloned></Shadow><Frame>${apart("frame")}</Frame><Shut>${apart("shut")}</Shut><Shut><Cloned>${apart("shut read")}</Cloned></Shut>
    <Shadow><Of>${apart("deep")}</Of></Shadow><Frame><Of>${apart("frame deep")}</Of></Frame><Shut><Of>${apart("shut deep")}</Of></Shut>`),
  "pages/forms/rooted.tsx": page("rooted", "<Suspense fallback={<i>waits</i>}><Rooted id={id} /></Suspense>"),
  // (borgo writes no such template by data)
  "pages/forms/declared.tsx": page("declared", `<b data-id="">{id}</b><div data-declared="">{createElement("template", { shadowrootmode: "open" }, <form method="post"><input type="hidden" name="id" value={id} /><textarea name="note" /></form>)}</div>`),
  // controls that stand outside: the form is another by its key, late, or theirs is; and it is a layout's
  "pages/forms/outside/_layout.tsx": `${head("../../../")}export default ({ children }: any) => <div><form id="above" method="post" action="/api/x"><textarea name="note" /></form>{children}</div>;\n`,
  "pages/forms/outside/index.tsx": page("outside", `<b data-id="">{id}</b><form key={id} id="keyed" method="post" action="/api/x">${hidden}</form><Suspense fallback={<u>waits</u>}><Keyed id={id} /></Suspense><form id="stays" method="post" action="/api/x"><textarea name="note" /></form><form id="asks"></form><form id="held" method="post" data-borgo-keep></form>
    {["keyed", "waited", "asks", "held", "nowhere"].map((form) => <p key={form}><textarea name="note" form={form} /><input type="checkbox" name="tick" form={form} /></p>)}<Card><textarea name="note" form="keyed" /><textarea name="note" form="asks" /></Card><form key={"d" + id} method="post" action="/api/x"><Draft id={id} /></form><p><textarea name="note" form="keyed" /></p>
    <input key={id} type="hidden" name="id" form="stays" value={id} /><input type="hidden" name="id" form="above" value={id} /><p><textarea name="note" data-gains="" form={id === "2" ? "stays" : undefined} /></p>`).replaceAll('"../../', '"../../../'),
  "pages/forms/sends.tsx": page("sends", `<b data-id="">{id}</b><form method="post" action="/api/x" data-sends="">${hidden}<textarea name="note" /><Sends /></form><Hears><form method="post" action="/api/x" data-sends="">${hidden}<textarea name="note" /><input type="file" name="file" /><input type="password" name="pass" /></form></Hears><SendsOwn id={id} /><form method="post" action="/api/x" data-sends="">${hidden}<Leaves /></form>`),
  "pages/forms/bare.tsx": page("bare", "<Suspense fallback={<i>waits</i>}><Bare id={id} /></Suspense>"),
  "pages/forms/layout/_layout.tsx": `${head("../../../")}export default ({ children, id }: any) => <div>${all}{children}</div>;\n`,
  "pages/forms/layout/index.tsx": page("layout", "").replaceAll('"../../', '"../../../'),
  "pages/forms/slot/_layout.tsx": "export default ({ children, side }: any) => <div><aside>{side}</aside>{children}</div>;\n",
  "pages/forms/slot/(@side)/index.tsx": `${head("../../../../")}export default ({ id }: any) => <section>${all}</section>;\n`,
  "pages/forms/slot/index.tsx": page("slot", "").replaceAll('"../../', '"../../../'),
  "pages/forms/over/_layout.tsx": "export default ({ children, modal }: any) => <div>{children}<aside>{modal}</aside></div>;\n",
  "pages/forms/over/(@modal)/default.tsx": "export default () => null;\n",
  "pages/forms/over/(@modal)/(.)one.tsx": `${head("../../../../")}export default ({ id }: any) => <section>${links("/forms/over/one")}${all}<Dialog><form method="post" data-dialog="over"><input name="note" /></form></Dialog><Read><form method="post" data-dialog="over read"><input name="note" /></form></Read></section>;\n`,
  "pages/forms/over/index.tsx": page("over", '<Dialog><form method="post" data-dialog="under"><input name="note" /></form></Dialog><Read><form method="post" data-dialog="under read"><input name="note" /></form></Read><a href="/forms/over/one?id=1" data-to="/forms/over/one?id=1">over</a>').replaceAll('"../../', '"../../../'),
  "pages/forms/over/one.tsx": page("one", "").replaceAll('"../../', '"../../../'),
  // fields of a component's, in a form of its own and in none; and what the page gave it
  "pages/forms/own.tsx": page("own", '<Own id={id}><input name="note" /><input type="password" name="pass" /><input type="file" name="file" /></Own><input type="password" data-secret="page" /><Secret name="component" /><Still name="still" /><Card><input type="password" data-secret="given" /><input type="file" data-upload="given" /></Card><Upload />'),
};

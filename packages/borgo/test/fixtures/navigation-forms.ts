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
  posts: form("posts", '<button formMethod="post" name="id" value={id}>save</button>', 'action="/api/x"'),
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
  // the very same in both, and one that asks and sends nothing
  same: form("same", '<input type="hidden" name="id" value="all" /><p>About them all</p><Field id="all" /><Labelled /><Card><Extra /></Card>'),
  // (the token is the tab's own, in no answer)
  token: form("token", "<CsrfField />"),
  get: form("get", hidden, 'action="/api/x"'),
};
export const FORMS = Object.keys(forms);
export const PLACES = ["page", "rows", "card", "server", "cloned", "spread", "twice", "whole", "layout", "slot", "over"];
// (one server child more at one of the two: the numbers of those after it are others)
const all = `<b data-id="">{id}</b>{id === "2" ? <Card><Extra /></Card> : null}${Object.values(forms).join("")}`;

const client = `"use client";
import { Children, cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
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
export const Upload = () => <input type="file" data-upload="own" />;
`;
const uses = (up: string) => `import { Suspense, useId } from "react";
import { CsrfField } from "borgo-framework";
import { Card, Cloned, Effect, Field, Own, Said, Secret, Spread, Twice, Upload } from "${up}components/Forms";
import { Go } from "${up}components/Counter";
`;
const loader = 'export const loader = ({ request }: any) => ({ id: new URL(request.url).searchParams.get("id") ?? "0" });\n';
const after = "const after = (ms: number) => new Promise((done) => setTimeout(done, ms));\n";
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
const Plain = ({ id }: { id: string }) => (
  <form method="post" action="/api/x" data-form="plain"><input name="note" /><input type="checkbox" name="tick" /><input type="password" name="pass" /><input type="file" name="file" /><textarea name="said" /><p title={id}>about it</p></form>
);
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
  "pages/forms/slow.tsx": page("slow", `<b data-id="">{id}</b>${forms.late!.replace("<Late ", "<Late ms={2000} ")}`),
  "pages/forms/slowly.tsx": page("slowly", "<Suspense fallback={<i>waits</i>}><Whole ms={2000} id={id} /></Suspense>"),
  "pages/forms/bare.tsx": page("bare", "<Suspense fallback={<i>waits</i>}><Bare id={id} /></Suspense>"),
  "pages/forms/layout/_layout.tsx": `${head("../../../")}export default ({ children, id }: any) => <div>${all}{children}</div>;\n`,
  "pages/forms/layout/index.tsx": page("layout", "").replaceAll('"../../', '"../../../'),
  "pages/forms/slot/_layout.tsx": "export default ({ children, side }: any) => <div><aside>{side}</aside>{children}</div>;\n",
  "pages/forms/slot/(@side)/index.tsx": `${head("../../../../")}export default ({ id }: any) => <section>${all}</section>;\n`,
  "pages/forms/slot/index.tsx": page("slot", "").replaceAll('"../../', '"../../../'),
  "pages/forms/over/_layout.tsx": "export default ({ children, modal }: any) => <div>{children}<aside>{modal}</aside></div>;\n",
  "pages/forms/over/(@modal)/default.tsx": "export default () => null;\n",
  "pages/forms/over/(@modal)/(.)one.tsx": `${head("../../../../")}export default ({ id }: any) => <section>${links("/forms/over/one")}${all}</section>;\n`,
  "pages/forms/over/index.tsx": page("over", '<a href="/forms/over/one?id=1" data-to="/forms/over/one?id=1">over</a>').replaceAll('"../../', '"../../../'),
  "pages/forms/over/one.tsx": page("one", "").replaceAll('"../../', '"../../../'),
  // fields of a component's, in a form of its own and in none; and what the page gave it
  "pages/forms/own.tsx": page("own", '<Own id={id}><input name="note" /><input type="password" name="pass" /><input type="file" name="file" /></Own><input type="password" data-secret="page" /><Secret name="component" /><Card><input type="password" data-secret="given" /><input type="file" data-upload="given" /></Card><Upload />'),
};

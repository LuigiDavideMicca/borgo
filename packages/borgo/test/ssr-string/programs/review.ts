// What a security review found, each as an input rendered by BOTH renderers: react-dom/server's bytes against the
// engine's. A case is { name, same, react, engine }; the test file reads the list. Run in its own process, since
// some cases pollute Object.prototype.
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";
import { collect, engine, renderToHtml, report } from "../engine";

const h = React.createElement;
const jsx = (await import("react/jsx-runtime")).jsx as (type: unknown, props: unknown, key?: unknown) => React.ReactElement;

async function byReact(make: () => unknown): Promise<string> {
  try {
    const el = make();
    const stream = await renderToReadableStream(el as React.ReactNode, { onError() {} });
    await stream.allReady;
    return await new Response(stream).text();
  } catch (e) {
    return "THROWS " + String((e as Error)?.message ?? e).slice(0, 80);
  }
}
async function byEngine(make: () => unknown): Promise<string> {
  try {
    const el = make();
    return (await collect(renderToHtml(el, { onError() {} }))).html;
  } catch (e) {
    if (e instanceof engine.Unsupported) return "UNSUPPORTED " + (e as { reason?: string }).reason;
    return "THROWS " + String((e as Error)?.message ?? e).slice(0, 80);
  }
}

type Case = { name: string; same: boolean; react: string; engine: string };
const cases: Case[] = [];
const which = process.argv[2] ?? "all";
async function both(name: string, make: () => unknown) {
  const [a, b] = [await byReact(make), await byEngine(make)];
  // a page the engine hands back is react-dom's bytes by construction; a throw must be a throw in both
  const same = a === b || b.startsWith("UNSUPPORTED ") || (a.startsWith("THROWS ") && b.startsWith("THROWS "));
  cases.push({ name, same, react: a.slice(0, 300), engine: b.slice(0, 300) });
}

const XSS = "<img src=x onerror=alert(1)>";
const TAGS: [string, Record<string, unknown>][] = [
  ["div", {}], ["a", {}], ["input", {}], ["textarea", {}], ["select", {}], ["option", {}], ["img", {}], ["form", {}],
  ["button", {}], ["script", {}], ["style", {}], ["title", {}], ["meta", {}], ["link", { rel: "x", href: "/a" }], ["base", {}],
  ["svg", {}], ["my-element", {}], ["pre", {}], ["listing", {}], ["html", {}], ["body", {}], ["head", {}], ["picture", {}],
  ["source", {}], ["object", {}], ["iframe", {}], ["br", {}], ["label", {}], ["noscript", {}], ["template", {}], ["li", {}],
];
const HOSTILE: Record<string, unknown> = {
  dangerouslySetInnerHTML: { __html: XSS },
  children: "INHERITED-CHILD",
  style: { color: "red", background: "url(javascript:1)" },
  href: "javascript:alert(1)",
  src: "javascript:alert(2)",
  onclick: "alert(3)",
  nonce: "stolen",
  value: "INHERITED-VALUE",
  defaultValue: "INHERITED-DEFAULT",
  checked: true,
  selected: true,
  multiple: true,
  suppressHydrationWarning: true,
  suppressContentEditableWarning: true,
  className: "inherited",
  id: "inherited",
  action: "javascript:alert(4)",
  formAction: "javascript:alert(5)",
  srcDoc: XSS,
  is: "x-y",
  hidden: true,
  title: "inherited",
  precedence: "x",
  rel: "stylesheet",
  async: true,
  itemProp: "x",
  type: "checkbox",
  name: "inherited",
  content: "inherited",
  charSet: "utf-8",
};

if (which === "all" || which === "proto") {
  // B1, the reviewer's input: no pollution, a JSON row with a "__proto__" key and a key. jsx() copies the props of
  // a config that has a key by assignment, so the element's props INHERIT what the row carried.
  const row = () => JSON.parse(`{"key":"1","__proto__":{"dangerouslySetInnerHTML":{"__html":"${XSS.replace(/"/g, '\\"')}"}}}`);
  await both("B1 json __proto__ row spread with a key, <div>", () => jsx("div", row()));
  await both("B1 json __proto__ row through createElement", () => h("div", row()));
  // jsx() hands a config without a key to the element as its props, untouched (createElement copies own props):
  // so an object with a prototype reaches a renderer as props that inherit
  for (const [tag, base] of TAGS) {
    await both(`B1 inherited props on <${tag}>`, () => jsx(tag, Object.assign(Object.create(HOSTILE), base)));
    for (const k of Object.keys(HOSTILE)) {
      await both(`B1 inherited ${k} on <${tag}>`, () => jsx(tag, Object.assign(Object.create({ [k]: HOSTILE[k] }), base)));
    }
    // own props beside inherited ones of the same and of other names
    await both(`B1 own beside inherited on <${tag}>`, () => jsx(tag, Object.assign(Object.create(HOSTILE), base, { id: "own", children: tag === "input" || tag === "img" || tag === "br" || tag === "meta" || tag === "link" || tag === "base" || tag === "source" ? undefined : "own" })));
  }
  // an inherited style property, an own style
  await both("B1 inherited name in a style object", () => h("div", { style: Object.assign(Object.create({ background: "url(javascript:1)", color: "red" }), { width: 1 }) }));
  await both("B1 style object with only inherited names", () => h("div", { style: Object.create({ color: "red" }) }));
  // null-prototype props and style
  await both("null-prototype props", () => ({ ...h("div", null), props: Object.assign(Object.create(null), { id: "a", children: "x" }) }));
  await both("null-prototype style", () => h("div", { style: Object.assign(Object.create(null), { color: "red" }) }));
  // components given inherited props: what the component reads is its own business, the wrapper's enumeration is ours
  const Show = (p: Record<string, unknown>) => h("div", p);
  await both("component passes inherited props down", () => jsx(Show, Object.assign(Object.create(HOSTILE), { id: "own" })));
  const Fwd = React.forwardRef((p: Record<string, unknown>, _ref) => h("div", p));
  await both("forwardRef passes inherited props down", () => jsx(Fwd, Object.assign(Object.create(HOSTILE), { id: "own" })));
  const Memo = React.memo((p: Record<string, unknown>) => h("div", p));
  await both("memo passes inherited props down", () => jsx(Memo, Object.assign(Object.create(HOSTILE), { id: "own" })));
  class Cls extends React.Component<Record<string, unknown>> { render() { return h("div", this.props); } }
  await both("class passes inherited props down", () => jsx(Cls, Object.assign(Object.create(HOSTILE), { id: "own" })));
  // a ref inherited by the props of a function component (React 19 strips an own "ref" only... whatever it does)
  await both("inherited ref on a function component", () => ({ ...h(Show, null), props: Object.assign(Object.create({ ref: () => {} }), { id: "own" }) }));
  await both("inherited ref on a class component", () => ({ ...h(Cls, null), props: Object.assign(Object.create({ ref: () => {} }), { id: "own" }) }));
  // defaultProps reached through the prototype of a class
  // proxies and getters
  await both("proxy props", () => ({ ...h("div", null), props: new Proxy({ id: "a", title: "t" }, {}) }));
  await both("proxy props that hide a key from enumeration", () => ({ ...h("div", null), props: new Proxy({ id: "a", dangerouslySetInnerHTML: { __html: XSS } }, { ownKeys: () => ["id"] }) }));
  await both("proxy props that report a key they do not own", () => ({ ...h("div", null), props: new Proxy({ id: "a" } as Record<string, unknown>, { ownKeys: () => ["id", "title"], getOwnPropertyDescriptor: (t, k) => (k === "title" ? undefined : Reflect.getOwnPropertyDescriptor(t, k)), get: (t, k) => (k === "title" ? "ghost" : (t as any)[k]) }) }));
  await both("getter that throws", () => h("div", Object.defineProperty({ id: "a" }, "title", { enumerable: true, get() { throw new Error("getter"); } })));
  let n = 0;
  await both("getter that changes between reads (text)", () => { n = 0; return h("div", Object.defineProperty({}, "children", { enumerable: true, get() { return n++ === 0 ? "first" : h("script", null, "second"); } })); });
  await both("getter that changes between reads (html)", () => { n = 0; return h("div", Object.defineProperty({}, "dangerouslySetInnerHTML", { enumerable: true, get() { return n++ === 0 ? undefined : { __html: XSS }; } })); });
  await both("getter that changes between reads (value)", () => { n = 0; return h("textarea", Object.defineProperty({ readOnly: true }, "value", { enumerable: true, get() { return n++ === 0 ? "a" : "</textarea>" + XSS; } })); });
  await both("getter that changes between reads (select value)", () => { n = 0; return h("select", Object.defineProperty({ readOnly: true }, "value", { enumerable: true, get() { return n++ % 2 === 0 ? "a" : "b"; } }), h("option", { value: "a" }, "a"), h("option", { value: "b" }, "b")); });
  await both("non-enumerable own props", () => h("div", Object.defineProperty({ id: "a" }, "dangerouslySetInnerHTML", { enumerable: false, value: { __html: XSS } })));
  await both("symbol-keyed props", () => h("div", { id: "a", [Symbol("s")]: "x" } as never));
}

if (which === "polluted") {
  // Object.prototype itself polluted, as a prototype-pollution bug elsewhere in an app would leave it
  const P = Object.prototype as Record<string, unknown>;
  const set: Record<string, unknown> = {
    dangerouslySetInnerHTML: { __html: XSS }, style: { color: "red" }, children: "POLLUTED", $$ssr: 1, html: XSS, $$typeof: Symbol.for("react.transitional.element"),
    href: "javascript:alert(1)", onclick: "alert(1)", nonce: "stolen", t: [XSS], h: [], s: 0, c: XSS, render: () => h("u", null, "polluted-render"), _payload: { polluted: 1 }, _init: () => "polluted-init", displayName: "x", isReactComponent: {}, contextType: null, getDerivedStateFromProps: undefined, mode: "hidden", _currentValue: "polluted-context", _context: null, u: "polluted", p: { polluted: 1 }, f: () => "polluted-f", name: "polluted",
    value: "POLLUTED", checked: true, selected: true, className: "polluted", fallback: "POLLUTED-FALLBACK", ref: () => {}, defaultProps: { title: "polluted-default", id: "polluted-default" }, prefix: "polluted", __html: XSS, key: "polluted", type: "polluted", props: { polluted: 1 }, unstable_expectedLoadTime: 1,
  };
  const Fn = (p: { id?: string }) => h("span", { id: p.id }, "fn");
  const trees: [string, () => unknown][] = [
    ["div", () => h("div", { id: "a" }, "x")],
    ["function component", () => h(Fn, { id: "a" })],
    ["function component with props.html", () => h(Fn as never, { id: "a", html: XSS })],
    ["nested", () => h("ul", null, [1, 2].map((i) => h("li", { key: i }, h("a", { title: "t" }, String(i)))))],
    ["form controls", () => h("form", null, h("input", { name: "n", readOnly: true }), h("textarea", { name: "t" }), h("select", { name: "s" }, h("option", null, "o")))],
    ["fragment and text", () => h(React.Fragment, null, "a", "b", h("i", null))],
    ["suspense", () => h(React.Suspense, null, h("p", null, "in"))],
    ["memo and forwardRef", () => h("div", null, h(React.memo(Fn), { id: "m" }), h(React.forwardRef((p: { id?: string }, _r) => h("b", { id: p.id })), { id: "f" }))],
    ["style object", () => h("div", { style: { width: 1 } })],
    ["script and custom element", () => h("div", null, h("script", { type: "application/json" }, "{}"), h("my-el", { a: "b" }))],
    ["class component", () => { class K extends React.Component<{ id?: string }> { render() { return h("em", { id: this.props.id }, "cls"); } } return h(K, { id: "k" }); }],
    ["lazy", () => h(React.Suspense, null, h(React.lazy(() => Promise.resolve({ default: Fn })), { id: "l" }))],
    // @ts-expect-error a shape React's types do not describe, on purpose
    ["activity", () => h(React.Activity, { mode: "visible" }, h("p", null, "act"))],
    ["suspense with a fallback that suspends once", () => { let done = false; const pr = new Promise<void>((r) => setTimeout(() => { done = true; r(); }, 5)); const S = () => { if (!done) throw pr; return h("b", null, "late"); }; return h(React.Suspense, { fallback: h("i", null, "wait") }, h(S)); }],
    // @ts-expect-error a shape React's types do not describe, on purpose
    ["context", () => { const C = React.createContext("d"); return h(C, { value: "v" }, h(C.Consumer, null, (v: string) => h("i", null, v))); }],
  ];
  for (const [k, v] of Object.entries(set)) {
    for (const [name, make] of trees) {
      P[k] = v;
      let r: [string, string];
      try { r = [await byReact(make), await byEngine(make)]; } finally { delete P[k]; }
      const [a, b] = r;
      cases.push({ name: `polluted Object.prototype.${k}: ${name}`, same: a === b || b.startsWith("UNSUPPORTED ") || (a.startsWith("THROWS ") && b.startsWith("THROWS ")), react: a.slice(0, 300), engine: b.slice(0, 300) });
    }
  }
}

if (which === "async") {
  const later = <T,>(v: T, ms: number): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));
  const within = <T,>(p: Promise<T>): Promise<T | string> => Promise.race([p, new Promise<string>((r) => setTimeout(() => r("NEVER FINISHED"), 3000))]);
  const check = (name: string, react: string, eng: string, same = react === eng) => cases.push({ name, same, react: react.slice(0, 300), engine: eng.slice(0, 300) });

  // S1, the reviewer's input: an async component whose subtree reads ANOTHER promise with use()
  {
    const make = () => {
      const x = later(0, 2), p2 = later("user-2", 4);
      const B = ({ p }: { p: Promise<string> }) => h("i", null, "user=", React.use(p));
      const A = async () => { await x; return h("div", null, h(B, { p: p2 })); };
      return h(A);
    };
    check("S1 use(p2) under an async component is p2's value", await byReact(make), String(await within(byEngine(make))));
  }
  // found on the way: a promise that resolves to an element of an async component. Retried from the first promise,
  // the component was called again at every ping, and the page never ended
  {
    const counts = { react: 0, engine: 0 };
    const make = (who: "react" | "engine") => () => {
      const A = async () => { counts[who]++; await later(0, 1); return h("b", null, "A"); };
      return h("div", null, later(h(A), 1) as never);
    };
    check("a promise of an async component ends", await byReact(make("react")), String(await within(byEngine(make("engine")))));
    check("and calls the component once", String(counts.react), String(counts.engine));
  }
  // a Consumer whose function throws a promise, after a sibling component has finished: the task is the Consumer
  {
    const C = React.createContext("d");
    // @ts-expect-error a shape React's types do not describe, on purpose
    const make = () => { let ready = false; const p = later(0, 2).then(() => { ready = true; }); const Done = () => h("u", null, "done"); return h("div", null, h(Done), h(C.Consumer, null, (v: string) => { if (!ready) throw p; return h("em", null, v); })); };
    check("a Consumer that suspends is retried as itself", await byReact(make), String(await within(byEngine(make))));
  }
  // N2: use() where what is being rendered is not a function component - a Consumer's function, a class's render.
  // Outside React's rules. The engine handed what the retried task remembered of that use() to the component that
  // came next, whose own use(p2) then returned p1's value. What is right here is not what react-dom/server does
  // with the same tree: it keeps the state of such a use() in a variable of the module, from one render to the
  // next, and gives ONE, TWO or the value of ANOTHER render's promise depending on what was rendered before. So
  // each tree is compared with react-dom/server's bytes for the tree that keeps the rules: the same render
  // function, as a function component.
  {
    const C = React.createContext("d");
    const B = ({ p }: { p: Promise<string> }) => h("b", null, React.use(p));
    type Hold = (render: () => React.ReactNode) => React.ReactElement;
    const holds: Record<string, Hold> = {
      // @ts-expect-error a shape React's types do not describe, on purpose
      "a Consumer's function": (render) => h(C.Consumer, null, render),
      "a class's render": (render) => h(class extends React.Component { render() { return render(); } }),
    };
    const asComponent: Hold = (render) => h(() => render());
    const shapes: [string, (hold: Hold, p1: Promise<string>, p2: Promise<string>) => unknown][] = [
      ["then a component", (hold, p1, p2) => hold(() => [React.use(p1), h(B, { key: 1, p: p2 })])],
      ["then a component under elements", (hold, p1, p2) => hold(() => h("div", null, React.use(p1), h("p", null, h(B, { p: p2 }))))],
      ["then a component that reads two promises", (hold, p1, p2) => { const B2 = () => h("b", null, React.use(p2), React.use(p1)); return hold(() => [React.use(p1), h(B2, { key: 1 })]); }],
      ["inside a component that read a promise itself", (hold, p1, p2) => { const A = () => h("u", null, React.use(p2), hold(() => [React.use(p1), h(B, { key: 1, p: p2 })])); return h(A); }],
    ];
    for (const [where, hold] of Object.entries(holds)) {
      for (const [name, shape] of shapes) {
        for (const [d1, d2] of [[2, 6], [6, 2], [3, 3]] as const) {
          for (const boundary of [true, false]) {
            const make = (how: Hold) => () => { const el = shape(how, later("ONE", d1), later("TWO", d2)); return boundary ? h(React.Suspense, { fallback: "f" }, el as never) : h("main", null, el as never); };
            check(`N2 use() in ${where}, ${name}, ${d1}/${d2} ms${boundary ? ", in Suspense" : ""}`, await byReact(make(asComponent)), String(await within(byEngine(make(hold)))));
          }
        }
      }
    }
    check("N2 (and the bytes compared have both values in them)", "true", String((await byReact(() => h("main", null, asComponent(() => [React.use(later("ONE", 2)), h(B, { key: 1, p: later("TWO", 4) })])))) === "<main>ONE<b>TWO</b></main>"));
  }

  // ---- beside react-dom/server in one process: the app's context objects are shared by the two renderers
  const Secret = React.createContext("default");
  const Reader = () => h("q", null, React.use(Secret));
  const Slow = ({ p }: { p: Promise<string> }) => h("s", null, React.use(p));
  // (1) react-dom/server streams a page whose late part is inside a provider, and is done. What it left on the
  // context object is not what a page without that provider reads
  {
    await byReact(() => h(Secret, { value: "the-other-visitor" }, h(React.Suspense, { fallback: "f" }, h(Slow, { p: later("x", 3) }), h(Reader))));
    check("a context no provider of this page gives is its default, whatever react-dom/server left on it", "<q>default</q>", await byEngine(() => h(Reader)));
    check("  (class contextType)", "<q>default</q>", await byEngine(() => { class K extends React.Component { static contextType = Secret; render() { return h("q", null, this.context as string); } } return h(K); }));
    // @ts-expect-error a shape React's types do not describe, on purpose
    check("  (Consumer)", "<q>default</q>", await byEngine(() => h(Secret.Consumer, null, (v: string) => h("q", null, v))));
    check("  (react-dom/server itself, for the comparison)", "<q>default</q>", await byReact(() => h(Reader)));
  }
  // (2) both in flight at once, each inside a provider of the same context, their late parts interleaved: each
  // page reads its own value, early and late
  {
    const page = (who: string, d1: number, d2: number) => () => h(Secret, { value: who }, h(Reader), h(Slow, { p: later("a", d1) }), h(Reader), h(React.Suspense, { fallback: "f" }, h(Slow, { p: later("b", d2) }), h(Reader)));
    for (const [d1, d2, e1, e2] of [[1, 6, 3, 9], [3, 9, 1, 6], [2, 2, 2, 2], [1, 8, 4, 5]] as const) {
      const [f, o] = await Promise.all([byReact(page("FIZZ", d1, d2)), within(byEngine(page("ENGINE", e1, e2)))]);
      const only = (html: string, mine: string, other: string) => html.split(`<q>${mine}</q>`).length - 1 === 3 && !html.includes(other);
      check(`interleaved ${d1}/${d2} against ${e1}/${e2}: react-dom/server reads its own provider`, "true", String(only(f, "FIZZ", "ENGINE")) + (only(f, "FIZZ", "ENGINE") ? "" : " " + f));
      check(`interleaved ${d1}/${d2} against ${e1}/${e2}: the engine reads its own provider`, "true", String(only(String(o), "ENGINE", "FIZZ")) + (only(String(o), "ENGINE", "FIZZ") ? "" : " " + o));
    }
  }
}

report({
  cases: cases.length,
  different: cases.filter((c) => !c.same),
  // how the cases ended, so that a test knows it compared bytes and not two refusals
  bytes: cases.filter((c) => c.react === c.engine && !c.react.startsWith("THROWS ")).length,
  handedBack: cases.filter((c) => c.engine.startsWith("UNSUPPORTED ")).length,
  bothThrew: cases.filter((c) => c.react.startsWith("THROWS ") && c.engine.startsWith("THROWS ")).length,
});

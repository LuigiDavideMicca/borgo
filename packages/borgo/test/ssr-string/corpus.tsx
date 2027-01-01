// The corpus of the renderer's differential tests: every case renders on the server and hydrates in a browser.
// engine-diff.test.ts renders each with react-dom/server and with borgo's renderer and compares the bytes;
// e2e/ssr-string-hydrate.e2e.ts hydrates the renderer's HTML in Chromium with development React.
// `expect: "fallback"` marks what the renderer must hand back to react-dom/server.
// @ts-nocheck the cases write on purpose what the types refuse: obsolete elements (<listing>), MathML, odd props
import * as React from "react";
import { Suspense, use, useId, useState, useReducer, useRef, useMemo, useCallback, useEffect, useLayoutEffect, useInsertionEffect, useContext, useSyncExternalStore, useTransition, useDeferredValue, useOptimistic, useActionState, memo, forwardRef, lazy, createContext } from "react";
import { useFormStatus, preload } from "react-dom";

export type Case = { name: string; el: () => React.ReactNode; async?: boolean; expect?: "fallback"; serverError?: boolean; note?: string };
const isServer = typeof window === "undefined";
const delay = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms * ((globalThis as any).__DELAY_SCALE ?? 1)));
const C = (name: string, el: () => React.ReactNode, extra: Partial<Case> = {}): Case => ({ name, el, ...extra });

const Theme = createContext("light");
const Num = createContext(0);
function Ids({ n = 2 }: { n?: number }) { const a = useId(); const b = useId(); const c = n > 2 ? useId() : ""; return <span id={a} data-b={b} data-c={c}>{a}|{b}</span>; }
function IdTree({ depth }: { depth: number }): React.ReactNode { const id = useId(); return depth === 0 ? <i id={id} /> : <div id={id}>{[0, 1, 2].map((i) => <IdTree key={i} depth={depth - 1} />)}<Ids /></div>; }
function Wide() { return <ul>{Array.from({ length: 70 }, (_, i) => <li key={i}><Ids /></li>)}</ul>; }
function DeepIds({ d }: { d: number }): React.ReactNode { const id = useId(); return d === 0 ? <b>{id}</b> : <section data-id={id}>{[<DeepIds key="a" d={d - 1} />, <em key="b">x</em>]}</section>; }
function Hooks() {
  const [a] = useState(1); const [b] = useState(() => "lazy"); const [r] = useReducer((s: number) => s + 1, 5); const [r2] = useReducer((s: number) => s, 2, (x) => x * 10);
  const ref = useRef(7); const m = useMemo(() => a + r, [a, r]); const cb = useCallback(() => m, [m]);
  useEffect(() => {}, []); useLayoutEffect(() => {}, []); useInsertionEffect(() => {}, []);
  const theme = useContext(Theme); const [pending] = useTransition(); const d = useDeferredValue("now", "initial"); const [opt] = useOptimistic("opt");
  const [st, , isP] = useActionState(async (s: number) => s + 1, 3); const fs = useFormStatus();
  const snap = useSyncExternalStore(() => () => {}, () => "client", () => "client");
  return <p data-theme={theme}>{a} {b} {r} {r2} {ref.current} {m} {cb()} {String(pending)} {d} {opt} {st} {String(isP)} {String(fs.pending)} {snap}</p>;
}
class Klass extends React.Component<{ x: number }, { y: number; z?: number }> {
  static contextType = Theme; static defaultProps = { x: 3 };
  state = { y: 2 } as { y: number; z?: number };
  static getDerivedStateFromProps(p: { x: number }, s: { y: number }) { return { z: p.x + s.y }; }
  render() { return <output>{this.props.x}/{this.state.y}/{this.state.z}/{this.context as string}</output>; }
}
class Boundary extends React.Component<{ children: React.ReactNode }, { e: boolean }> {
  state = { e: false }; static getDerivedStateFromError() { return { e: true }; }
  render() { return this.state.e ? <b>caught</b> : this.props.children; }
}
const Memo = memo(function M({ v }: { v: string }) { return <q>{v}</q>; });
const Fwd = forwardRef<HTMLInputElement, { v: string }>(function F({ v }, ref) { return <input ref={ref} defaultValue={v} />; });
const MemoFwd = memo(Fwd);
function ServerThrow(): React.ReactNode { if (isServer) throw new Error("boom & <tag>"); return <b>client only</b>; }
let cache = new Map<string, Promise<string>>();
export function resetCache() { cache = new Map(); }
function res(key: string, ms: number) { let p = cache.get(key); if (!p) cache.set(key, (p = delay(ms, "data:" + key))); return p; }
function Slow({ k, ms }: { k: string; ms: number }) { const v = use(res(k, ms)); const id = useId(); return <p id={id}>{v}</p>; }
function SlowText({ k, ms }: { k: string; ms: number }) { return <>{use(res(k, ms))}</>; }
const LazyComp = lazy(() => delay(15, { default: function L({ t }: { t: string }) { return <mark>{t}</mark>; } }));
function Compiled({ a }: { a: number }) { const c = (React as any).__COMPILER_RUNTIME?.c?.(2); return <kbd>{a}{c ? c.length : "-"}</kbd>; }

// what a component can do with an element it is given: the static-segment transform must leave such an element alone
function Slot({ children, ...rest }: { children: React.ReactElement; [k: string]: unknown }) { return React.cloneElement(children, rest); }
function OnlyItems({ children }: { children: React.ReactNode }) { return <ul>{React.Children.toArray(children).filter((c: any) => c.type === "li").map((c: any) => React.cloneElement(c, { "data-seen": "y" }))}</ul>; }
function Each({ of, render }: { of: number[]; render: (n: number) => React.ReactElement }) { return <ol>{of.map((n) => React.cloneElement(render(n), { key: n, className: "row" }))}</ol>; }
export const cases: Case[] = [
  C("text-adjacent", () => <div>a{"b"}{1}{2n}{null}{false}{""}c{[["d", "e"], "f"]}</div>),
  C("text-escape", () => <p title={`"<>&'`}>{`<script>&"'</script>`}{"\u2028\u0000"}</p>),
  C("text-root-array", () => ["a", "b", <b key="1">c</b>, "d", 5]),
  C("text-components", () => { const T = ({ t }: { t: string }) => t; return <div><T t="a" /><T t="b" />{""}<T t="" /><T t="c" /><span /><T t="d" /></div>; }),
  C("attrs-basic", () => <div id="a" className="b c" tabIndex={-1} hidden={true} draggable={false} spellCheck={true} contentEditable="true" suppressContentEditableWarning data-x={true} data-y={false} aria-hidden={false} aria-label="l" role="note" dir="rtl" lang="it" title={0 as any} onClick={() => {}} inert={true} />),
  C("attrs-odd", () => <div {...({ "bad name": 1, class: "raw", "xml:lang": "x", "onfoo": "x", foo: Symbol.for("s"), bar: () => {}, baz: { toString: () => "obj<" }, capture: true, download: "f.txt", width: 3, height: "4" } as any)} />),
  C("attrs-url", () => <div><a href="javascript:alert(1)">x</a><a href="">e</a><a href={"  JaVa\tScript:x" as any}>y</a><img src="" alt="" /><a href="/ok?a=1&b=2">ok</a><iframe src="about:blank" allowFullScreen /><form action="/post" method="post" encType="multipart/form-data" target="_self" noValidate><button formAction="/x" formMethod="get" name="n" value="v" type="submit" disabled>go</button></form></div>),
  C("attrs-numeric", () => <table><tbody><tr><td rowSpan={2} colSpan={3}>x</td></tr></tbody><colgroup><col span={2} /><col span={0} /></colgroup></table>),
  C("style", () => <div style={{ marginTop: 4, lineHeight: 1.5, opacity: 0, width: "10px ", WebkitLineClamp: 2, msTransform: "none", "--x": " 3 ", "--Up": 4, zIndex: 3, fontSize: "", color: null as any, background: 'url("a&b")', flexGrow: 1, padding: 0, borderWidth: 2.5 } as any}><span style={{}} /></div>),
  C("forms", () => <form><input value="v" readOnly /><input defaultValue={'d"'} /><input type="checkbox" checked readOnly /><input type="checkbox" defaultChecked={false} /><input type="radio" name="r" defaultChecked /><input type="number" value={3} readOnly min={1} max="5" step={0.5} /><input type="file" multiple accept="image/*" capture="user" /><textarea defaultValue={"\nline<1>"} /><textarea value="x" readOnly rows={3} cols={0} /><textarea>{"child"}</textarea><select defaultValue="b"><option value="a">A</option><option value="b">B</option><optgroup label="g"><option>b</option></optgroup></select><select multiple defaultValue={["a", "c"]}><option value="a">A</option><option value="b">B</option><option>c</option></select><select value="2" onChange={() => {}}><option value={1}>one{" "}x</option><option value={2}>two</option><option selected>s</option></select><label htmlFor="q">L</label><input id="q" autoFocus required disabled size={10} maxLength={5} autoComplete="off" /><button type="button" name="b" value="1">B</button><progress value={0.3} max={1} /><meter value={2} min={0} max={10} /><output htmlFor="q">o</output></form>),
  C("inner-html", () => <div><p dangerouslySetInnerHTML={{ __html: "<b>raw</b>&amp;" }} /><pre>{"\nkeep"}</pre><pre dangerouslySetInnerHTML={{ __html: "\nhtml" }} /><pre>{["\n", "arr"]}</pre><listing>{"\nl"}</listing><script type="application/json" dangerouslySetInnerHTML={{ __html: '{"a":"</script>"}' }} /><script>{"if (a < b) '</script><Script>'"}</script><style>{"a > b { color: red } </style><STYLE>"}</style><noscript><img src="/n.png" alt="" /><link rel="stylesheet" href="/n.css" /><title>t</title><meta name="x" content="y" /></noscript></div>),
  C("svg-math", () => <div><svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg" xmlnsXlink="http://www.w3.org/1999/xlink" width={10}><title>svg title</title><g clipPath="url(#c)" strokeWidth={2} fillOpacity={0.5} className="g"><path d="M0 0L1 1" strokeLinecap="round" /><use xlinkHref="#a" /><text textAnchor="middle" fontSize={12}>t{"x"}</text><foreignObject><div className="fo"><p>in</p></div></foreignObject></g><style>{".a{}"}</style><a href="/s">l</a></svg><math><mi>x</mi><annotation-xml encoding="x">a</annotation-xml></math></div>),
  C("void-and-misc", () => <div><br /><hr className="h" /><img src="/a.png" alt="a" width={1} height={2} loading="lazy" /><wbr /><picture><source srcSet="/a.webp" type="image/webp" /><img src="/p.png" alt="" /></picture><video src="/v.mp4" controls muted loop playsInline autoPlay poster="/p.jpg" /><audio controls><track kind="captions" src="/c.vtt" default /></audio><object data="/o.swf" type="x"><param name="a" value="b" /></object><embed src="/e" /><details open><summary>s</summary>d</details><dialog open>dlg</dialog><ol start={3} reversed><li value={5}>x</li></ol><map name="m"><area shape="rect" coords="0,0,1,1" href="/a" alt="" /></map><menu><li>m</li></menu><time dateTime="2026-12-24">now</time><meta itemProp="name" content="c" /><link itemProp="url" href="/x" /><span itemScope itemType="https://schema.org/Thing"><title itemProp="t">in place</title></span></div>),
  C("custom-element", () => React.createElement("my-el", { className: "c", foo: "bar", on: true, off: false, obj: { a: 1 }, num: 3, style: { color: "red" }, onClick: () => {}, htmlFor: "x", suppressHydrationWarning: true }, "kid", React.createElement("x-y", null, "z"))),
  C("img-preload", () => <div>{Array.from({ length: 13 }, (_, i) => <img key={i} src={`/i${i}.png`} alt="" />)}<img src="/i0.png" alt="dup" /><img src="/i12.png" alt="dup late" /><img src="/hi.png" alt="" fetchPriority="high" /><img src="/low.png" alt="" fetchPriority="low" /><img srcSet="/a.png 1x, /b.png 2x" sizes="100vw" alt="" crossOrigin="anonymous" /><img src="data:image/png;base64,AA" alt="" /><img src="/cred.png" crossOrigin="use-credentials" referrerPolicy="no-referrer" alt="" /></div>),
  C("use-id-basic", () => <div><Ids /><Ids n={3} /><p><Ids /></p></div>),
  C("use-id-tree", () => <IdTree depth={3} />),
  C("use-id-wide-overflow", () => <div><Wide /><DeepIds d={40} /></div>),
  C("use-id-through-wrappers", () => <Theme value="x"><>{[<Memo key="m" v="1" />, <Ids key="i" />]}<Suspense fallback={null}><Ids /><Ids /></Suspense><React.StrictMode><Ids /></React.StrictMode></></Theme>),
  C("hooks-all", () => <Theme value="dark"><form><Hooks /></form></Theme>),
  C("context", () => <Theme value="a"><Num value={1}><Theme.Consumer>{(t) => <i>{t}</i>}</Theme.Consumer><Theme value="b"><Num value={2}><Hooks /><Num.Consumer>{(n) => n}</Num.Consumer></Num></Theme><Theme.Consumer>{(t) => <u>{t}</u>}</Theme.Consumer><Klass /></Num></Theme>),
  C("context-as-child-and-use", () => { const U = () => <b>{use(Theme)}</b>; return <Theme value="ctxchild"><div>{Theme as any}<U /></div></Theme>; }),
  C("class-components", () => <div><Klass x={9} /><Boundary><span>fine</span></Boundary></div>),
  C("memo-forwardref-lazy-sync", () => <div><Memo v="m" /><Fwd v="f" /><MemoFwd v="mf" /></div>),
  C("fragments-iterables", () => <div><>{new Set(["s1", "s2"])}</><React.Fragment key="k">{(function* () { yield <i key="1">g</i>; yield "t"; })()}</React.Fragment><React.Profiler id="p" onRender={() => {}}><b>p</b></React.Profiler></div>),
  C("activity", () => { const A = (React as any).Activity; return A ? <div>t<A mode="visible"><p>vis</p>x</A>y<A mode="hidden"><p>hid</p></A>z</div> : <div />; }),
  C("suspense-sync", () => <div>a<Suspense fallback={<i>f</i>}>b<p>c</p>d</Suspense>e<Suspense fallback="f"><Suspense fallback="g">nested</Suspense></Suspense></div>),
  C("suspense-large-sync", () => <div><Suspense fallback="f"><ul>{Array.from({ length: 60 }, (_, i) => <li key={i}>row number {i} with some padding text</li>)}</ul></Suspense></div>, { note: "boundary over 500 bytes: Fizz may outline it" }),
  C("suspense-error", () => <div>a<Suspense fallback={<i>fb</i>}><ServerThrow /></Suspense>b</div>, { serverError: true }),
  C("suspense-async-one", () => <div>pre<Suspense fallback={<i>wait</i>}><Slow k="one" ms={25} /></Suspense>post</div>, { async: true }),
  C("suspense-async-text-holes", () => <div><Suspense fallback="w">a<SlowText k="t1" ms={15} />b<span>c</span><SlowText k="t2" ms={15} /></Suspense></div>, { async: true }),
  C("suspense-async-many", () => <div>{[40, 15, 28].map((ms, i) => <Suspense key={i} fallback={<i>w{i}</i>}><Slow k={"m" + i} ms={ms} /><Ids /></Suspense>)}</div>, { async: true }),
  C("suspense-async-nested", () => <Suspense fallback="outer"><Slow k="n1" ms={15} /><Suspense fallback={<u>inner</u>}><Slow k="n2" ms={45} /></Suspense></Suspense>, { async: true }),
  C("suspense-async-table", () => <table><tbody><Suspense fallback={<tr><td>w</td></tr>}><tr><td><SlowText k="tb" ms={20} /></td></tr></Suspense></tbody></table>, { async: true }),
  C("suspense-async-svg", () => <svg><Suspense fallback={<g />}><g><SlowText k="sv" ms={20} /></g></Suspense></svg>, { async: true }),
  C("suspense-async-context", () => <Theme value="late"><Suspense fallback="w"><Slow k="cx" ms={20} /><Theme.Consumer>{(t) => t}</Theme.Consumer><Hooks /></Suspense></Theme>, { async: true }),
  C("suspense-async-error", () => { const E = () => { use(res("er", 20)); return <ServerThrow />; }; return <div><Suspense fallback={<i>fb</i>}><E /></Suspense></div>; }, { async: true, serverError: true }),
  C("suspense-async-img", () => <div><Suspense fallback="w"><Slow k="im" ms={20} /><img src="/late.png" alt="" /></Suspense></div>, { async: true }),
  C("shell-suspends", () => <div><Slow k="shell" ms={20} /><Ids /></div>, { async: true }),
  C("lazy-async", () => <Suspense fallback="l"><LazyComp t="lazy!" /></Suspense>, { async: true }),
  C("thenable-child", () => <Suspense fallback="t"><div>{res("child", 15) as any}</div></Suspense>, { async: true }),
  C("react-compiler-memo-cache", () => { const cr = (React as any).__COMPILER_RUNTIME; const X = () => { const $ = cr.c(1); if ($[0] === Symbol.for("react.memo_cache_sentinel")) $[0] = <b>cached</b>; return $[0]; }; return cr ? <X /> : <b>cached</b>; }),
  // elements a component reads or clones (Radix Slot / asChild, a list that filters its children, a render prop, an element kept in a variable)
  C("given-clone-static", () => <div><Slot className="btn" data-x="1"><a href="/x"><span>icon</span> go</a></Slot></div>),
  C("given-clone-template", () => { const n = 3; return <div><Slot className="btn" aria-label={"n" + n}><a href={"/p/" + n}>page {n} <b>bold</b></a></Slot></div>; }),
  C("given-children-by-type", () => <OnlyItems><li>one</li><p>not an item</p>{[2, 3].map((n) => <li key={n}>item {n}</li>)}{true && <li>last</li>}</OnlyItems>),
  C("given-render-prop", () => <Each of={[1, 2]} render={(n) => <li><i>static</i> {n}</li>} />),
  C("held-then-given", () => { const trigger = <button type="button">open <kbd>k</kbd></button>; return <div><Slot className="t">{trigger}</Slot></div>; }),
  // must fall back to Fizz (and Fizz output is what the page gets)
  C("fb-title-meta-link", () => <div><title>hoisted</title><meta name="description" content="d" /><link rel="canonical" href="/c" />body</div>, { expect: "fallback" }),
  C("fb-stylesheet-precedence", () => <div><link rel="stylesheet" href="/s.css" precedence="default" /><style href="k" precedence="default">{".a{}"}</style>x</div>, { expect: "fallback" }),
  C("fb-async-script", () => <div><script async src="/a.js" />x</div>, { expect: "fallback" }),
  C("fb-form-action-fn", () => <form action={async () => {}}><button formAction={async () => {}}>go</button></form>, { expect: "fallback" }),
  C("render-phase-update", () => { const D = ({ v }: { v: number }) => { const [p, setP] = useState(0); const [n, add] = useReducer((s: number, a: number) => s + a, 1); const r = useRef(0); const id = useId(); r.current++; if (p !== v) { setP(v); add(10); } const m = useMemo(() => p * 2, [p]); return <b id={id}>{p}/{n}/{m}</b>; }; return <div><D v={3} /><D v={0} /></div>; }),
  C("preload-image-hint", () => { const P = () => { preload("/hero.avif", { as: "image", type: "image/avif", imageSrcSet: "/hero-1.avif 1x, /hero-2.avif 2x", fetchPriority: "high" }); preload("/plain.png", { as: "image" }); return <picture><source srcSet="/hero-1.avif 1x, /hero-2.avif 2x" type="image/avif" /><img src="/hero.jpg" alt="" fetchPriority="high" /></picture>; }; return <div><P /><img src="/plain.png" alt="" /></div>; }),
  C("fb-preload-font", () => { const P = () => { preload("/f.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" }); return <i>x</i>; }; return <P />; }, { expect: "fallback" }),
  C("fb-view-transition", () => { const VT = (React as any).ViewTransition ?? (React as any).unstable_ViewTransition; return VT ? <VT><div>vt</div></VT> : <title>no VT export</title>; }, { expect: "fallback" }),
  C("fb-suspense-list", () => { const SL = (React as any).SuspenseList ?? (React as any).unstable_SuspenseList; return SL ? <SL revealOrder="forwards"><Suspense fallback="a">1</Suspense><Suspense fallback="b">2</Suspense></SL> : <title>no SL export</title>; }, { expect: "fallback" }),
  C("fb-html-document", () => <html lang="en"><head><title>t</title></head><body><p>doc</p></body></html>, { expect: "fallback" }),
];

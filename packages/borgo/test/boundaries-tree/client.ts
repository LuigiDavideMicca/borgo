// The client components of the comparison pages (pages.ts): what a page's entry would import. Each is a
// "use client" export where borgo renders the page, and an ordinary component where plain React does (one
// renderToString, one hydrateRoot of the whole page): what the two write into the log must be the same lines.
// Loosely typed on purpose: it is read by both halves of e2e/boundaries-tree.e2e.ts and by nothing else.
// @ts-nocheck
import { Activity, Children, Component, StrictMode, Suspense, cloneElement, createContext, createElement as h, isValidElement, startTransition, useRef, use, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useState, useSyncExternalStore, ViewTransition, useTransition } from "react";
import { createPortal, flushSync } from "react-dom";

// ---- what the harness reads
export const T = { log: [], epoch: 0, renders: {} };
// (first: when the first line was said - the first layout effect of the page, for the pages that are timed)
export const L = (line) => void ((T.first ??= performance.now()), T.log.push([T.epoch, line]));
// every element that carries data-v, as name=text, with ! in front when it or a parent is display:none
export function snap() {
  const out = [];
  for (const el of document.querySelectorAll("[data-v]:not([hidden] *)")) {
    let hidden = false;
    for (let n = el; n && n.style; n = n.parentNode) if (n.style.display === "none") hidden = true;
    out.push((hidden ? "!" : "") + el.getAttribute("data-v") + "=" + el.textContent);
  }
  return out.join(" ");
}
// promises a test lets go by name
const gates = new Map();
export function gate(key) {
  let g = gates.get(key);
  if (!g) {
    let release;
    const promise = new Promise((r) => (release = r));
    gates.set(key, (g = { promise, release }));
  }
  return g.promise;
}
export const release = (key) => (gate(key), gates.get(key).release(key));
export const resetGates = () => gates.clear();

// ---- state two boundaries share without a common client parent
export const bus = {};
export const store = {
  v: 0,
  subs: new Set(),
  get: () => store.v,
  sub: (f) => (store.subs.add(f), () => store.subs.delete(f)),
  set(v) {
    store.v = v;
    for (const f of [...store.subs]) f();
  },
};

export function Counter({ name, slow }) {
  const [v, set] = useState(0);
  bus[name] = set;
  T.renders[name] = (T.renders[name] || 0) + 1;
  if (slow && v > 0) use(gate(name + v));
  useLayoutEffect(() => {
    L(`layout ${name}=${v} sees [${snap()}]`);
    return () => L(`layout-clean ${name}=${v}`);
  }, [v]);
  useEffect(() => {
    L(`effect ${name}=${v}`);
    return () => L(`effect-clean ${name}=${v}`);
  }, [v]);
  return h("b", { "data-v": name }, v);
}

export function Driver({ kind, targets }) {
  const [pending, start] = useTransition();
  const bump = () => targets.forEach((t) => bus[t]((x) => x + 1));
  const go = () => {
    if (kind === "plain") bump();
    else if (kind === "transition") start(bump);
    else if (kind === "flushSync") {
      flushSync(bump);
      L(`after flushSync [${snap()}]`);
    } else if (kind === "store") store.set(store.v + 1);
  };
  useLayoutEffect(() => void L(`driver pending=${pending} sees [${snap()}]`), [pending]);
  return h("button", { className: "go", onClick: go }, "go ", h("i", { "data-v": "pending" }, String(pending)));
}

export function StoreView({ name }) {
  const v = useSyncExternalStore(store.sub, store.get, () => 0);
  useLayoutEffect(() => void L(`layout ${name}=${v} sees [${snap()}]`), [v]);
  return h("b", { "data-v": name }, v);
}

// ---- an error boundary and a Suspense written by client components, around what they are given
export class Catch extends Component {
  state = { e: null };
  static getDerivedStateFromError(e) {
    return { e };
  }
  componentDidCatch(e) {
    L("componentDidCatch " + e.message);
  }
  render() {
    return h("section", { className: "catch" }, this.state.e ? h("p", { "data-v": "catch" }, "caught: " + this.state.e.message) : this.props.children);
  }
}
export function Wait({ children }) {
  return h("section", { className: "wait" }, h(Suspense, { fallback: h("p", { "data-v": "wait" }, "loading") }, children));
}

export function Bomb({ when }) {
  const [armed, arm] = useState(false);
  // (in the browser's first render of it, never on the server)
  if (when === "first" && typeof document !== "undefined") throw new Error("boom in the first render");
  if (armed && when === "render") throw new Error("boom in render");
  useEffect(() => {
    if (armed && when === "effect") throw new Error("boom in effect");
  }, [armed]);
  return h("button", { className: "bomb", "data-v": "bomb", onClick: () => { if (when === "handler") throw new Error("boom in handler"); arm(true); } }, armed ? "armed" : "safe");
}

// suspends when clicked, until the test lets its promise go
export function Sus({ name, transition }) {
  const [v, set] = useState(0);
  const [pending, start] = useTransition();
  if (v > 0) use(gate(name));
  return h("button", { className: "sus-" + name, "data-v": name, onClick: () => (transition ? start(() => set(1)) : set(1)) }, v, pending ? " pending" : "");
}

// ---- context
export const Theme = createContext("light");
export function Provider({ children }) {
  const [theme, setTheme] = useState("dark");
  useLayoutEffect(() => void L(`layout provider=${theme} sees [${snap()}]`), [theme]);
  return h(Theme, { value: theme }, h("button", { className: "flip", onClick: () => setTheme("sepia") }, "flip"), h("button", { className: "flipT", onClick: () => startTransition(() => setTheme("slow")) }, "flipT"), h("i", { "data-v": "provider" }, theme), children);
}
export function Themed({ name = "themed" }) {
  const theme = use(Theme);
  if (theme === "slow") use(gate("theme"));
  useLayoutEffect(() => void L(`layout ${name}=${theme} sees [${snap()}]`), [theme]);
  return h("i", { "data-v": name }, theme);
}
export function Deferred({ children }) {
  const [text, setText] = useState("dark");
  const later = useDeferredValue(text);
  return h(Theme, { value: later }, h("button", { className: "type", onClick: () => setText("slow") }, "type"), h("i", { "data-v": "now" }, text), h("i", { "data-v": "later" }, later), children);
}

// ---- Activity around what a client component is given
export function Hider({ children }) {
  const [hidden, setHidden] = useState(false);
  return h("section", null, h("button", { className: "hide", onClick: () => setHidden(!hidden) }, "hide"), h(Activity, { mode: hidden ? "hidden" : "visible" }, h("div", { className: "act" }, children)));
}

export function Toggle({ children }) {
  const [shown, setShown] = useState(true);
  return h("section", null, h("button", { className: "toggle", onClick: () => setShown(!shown) }, "toggle"), shown ? children : null);
}

// ---- ids
export const ids = {};
export function IdBox({ name }) {
  const id = useId();
  useEffect(() => {
    ids[name] = id;
    // (for a test that prints both: what the hook gave, beside the id the element has)
    (window.__IDS ||= {})[name] = id;
    L(`id ${name}: the hook's value is an element's id: ${document.getElementById(id) !== null}`);
  }, []);
  return h("span", { id, "data-id": name }, name);
}

// ---- events
export function ClickCard({ name, children }) {
  const [n, setN] = useState(0);
  useLayoutEffect(() => void (n && L(`layout ${name}=${n} sees [${snap()}]`)), [n]);
  return h(
    "article",
    {
      className: "card-" + name,
      onClickCapture: () => L(`capture ${name}`),
      onClick: () => (L(`bubble ${name}`), setN((x) => x + 1)),
      onFocus: () => L(`focus heard by ${name}`),
      onBlur: () => L(`blur heard by ${name}`),
    },
    h("i", { "data-v": name }, n),
    children,
  );
}
export function Btn({ name, stop }) {
  const [n, setN] = useState(0);
  useLayoutEffect(() => void (n && L(`layout ${name}=${n} sees [${snap()}]`)), [n]);
  return h("span", null, h("button", { className: "btn-" + name, onClickCapture: () => L(`capture ${name}`), onClick: (e) => (L(`bubble ${name}`), stop && e.stopPropagation(), setN((x) => x + 1)) }, h("i", { "data-v": name }, n)), h("input", { className: "in-" + name, defaultValue: "" }));
}
export function Popper() {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(true), []);
  return h("span", null, "popper", on ? createPortal(h("button", { className: "inportal", onClick: () => L("bubble portal button") }, "in portal"), document.body) : null);
}

// ---- StrictMode
export function StrictShell({ children }) {
  return h(StrictMode, null, h("div", { className: "strict" }, children));
}
export const effects = {};
export function Probe({ name }) {
  T.renders[name] = (T.renders[name] || 0) + 1;
  useEffect(() => {
    effects[name] = (effects[name] || 0) + 1;
  }, []);
  return h("u", null, name);
}

// ---- components that READ the children a server component handed them, as React lets them
const kind = (c) => (isValidElement(c) ? (typeof c.type === "string" ? c.type : typeof c.type === "function" ? (table.includes(c.type) ? c.type.name : "component") : String(c.type)) + "#" + c.key : typeof c + ":" + String(c));
// Children.count / toArray / map: counts them, names each with its key, wraps each in a <li>
export function Wrap({ name = "wrap", children }) {
  const list = Children.toArray(children);
  useLayoutEffect(() => void L(`${name}: count=${Children.count(children)} array=${list.length} [${list.map(kind).join(" ")}]`), []);
  return h("ul", { "data-v": name }, Children.map(children, (c, i) => h("li", { "data-i": i }, c)));
}
// Children.only + cloneElement: a class, a handler and a ref on the one child, whose own props it reads
export function Inject({ children }) {
  const [n, set] = useState(0);
  const ref = useRef(null);
  const child = Children.only(children);
  useLayoutEffect(() => void L(`inject: n=${n} type=${kind(child)} href=${child.props.href} class=${child.props.className} ref=${ref.current && ref.current.tagName} ref.class=${ref.current && ref.current.className} text=${ref.current && ref.current.textContent}`), [n]);
  return cloneElement(child, { ref, className: child.props.className + " injected", "data-v": "inject", "data-n": n, onClick: (e) => { e.preventDefault(); L("inject: click"); set(n + 1); } });
}
// a compound component: finds its <Tab>s by type, reads each one's props, draws the chosen one only
export function Tab({ name, children }) {
  return h("section", { "data-v": "tab-" + name }, children);
}
export function Tabs({ children }) {
  const tabs = Children.toArray(children).filter((c) => isValidElement(c) && c.type === Tab);
  const [at, set] = useState(0);
  useLayoutEffect(() => void L(`tabs: ${tabs.length} tabs [${tabs.map((t) => t.props.name + "#" + t.key).join(" ")}] at=${at} sees [${snap()}]`), [at]);
  return h("div", null, tabs.map((t, i) => h("button", { key: t.key, className: "tab-" + t.props.name, onClick: () => set(i) }, t.props.name)), tabs[at]);
}
// conditional: draws the children whose data-kind is the chosen one, read from each child's own props
export function Pick({ children }) {
  const [want, set] = useState("a");
  const all = Children.toArray(children);
  const shown = all.filter((c) => isValidElement(c) && c.props["data-kind"] === want);
  useLayoutEffect(() => void L(`pick: want=${want} shown=${shown.length} of ${all.length} sees [${snap()}]`), [want]);
  return h("div", null, h("button", { className: "pick", onClick: () => set(want === "a" ? "b" : "a") }, "pick"), shown);
}
// reads one level further down: the children of its child
export function Peek({ children }) {
  const child = Children.only(children);
  const inner = Children.toArray(child.props.children);
  useLayoutEffect(() => void L(`peek: the child's children: ${inner.length} [${inner.map(kind).join(" ")}]`), []);
  return h("div", { "data-v": "peek", "data-inner": inner.length }, child);
}
// reads level after level below its one child: what each holds, following the first element down
export function Deep({ levels = 2, children }) {
  const lines = [];
  let at = Children.only(children);
  for (let i = 1; i <= levels && isValidElement(at); i++) {
    const kids = Children.toArray(at.props.children);
    lines.push(`level ${i}: count=${Children.count(at.props.children)} [${kids.map(kind).join(" ")}]`);
    at = kids.find((c) => isValidElement(c));
  }
  useLayoutEffect(() => void L("deep: " + lines.join(" | ")), []);
  return h("div", { "data-v": "deep" }, children);
}
// cloneElement of a grandchild: a class, a handler and a counter on each item of the list it was handed
export function CloneDeep({ children }) {
  const [n, set] = useState(0);
  const list = Children.only(children);
  const items = Children.map(list.props.children, (item, i) => (isValidElement(item) ? cloneElement(item, { className: (item.props.className || "") + " item" + i, "data-n": n, onClick: () => { L("clonedeep: click " + i); set(n + 1); } }) : item));
  useLayoutEffect(() => void L(`clonedeep: n=${n} [${snap()}] ${[...document.querySelectorAll("[data-v=clonedeep] > li")].map((li) => li.className + "/" + li.getAttribute("data-n")).join(" ")}`), [n]);
  return cloneElement(list, { "data-v": "clonedeep" }, items);
}
// Children.map over the children of its child: the child itself is not drawn, each of what it holds is, wrapped
export function MapDeep({ children }) {
  const box = Children.only(children);
  return h("div", { "data-v": "mapdeep" }, Children.map(box.props.children, (c, i) => h("span", { "data-i": i, className: "m" }, c)), h("i", { className: "n" }, Children.count(box.props.children)));
}
// says what React makes of a list of children that holds everything a list may hold
export function Census({ children }) {
  const all = Children.toArray(children);
  const seen = [];
  Children.forEach(children, (c) => seen.push(c === null ? "null" : c === undefined ? "undefined" : typeof c === "object" ? "el" : typeof c + ":" + c));
  useLayoutEffect(() => void L(`census: count=${Children.count(children)} toArray=${all.length} [${all.map((c) => (isValidElement(c) ? kind(c) + "#" + c.key : typeof c + ":" + c)).join(" ")}] forEach=[${seen.join(" ")}] array=${Array.isArray(children)} length=${Array.isArray(children) ? children.length : "-"} holes=[${Array.isArray(children) ? children.map((c) => (c === undefined ? "u" : c === null ? "n" : typeof c === "boolean" ? String(c)[0] : Array.isArray(c) ? "a" + c.length : ".")).join("") : ""}]`), []);
  return h("div", { "data-v": "census" }, children);
}
// renders again at each press, and hands each child a new prop each time: what is inside a child stays the nodes it was
export function Again({ children }) {
  const [n, set] = useState(0);
  useLayoutEffect(() => void L(`again: n=${n} [${Children.toArray(children).map(kind).join(" ")}]`), [n]);
  return h("div", { "data-v": "again" }, h("button", { className: "again", onClick: () => set(n + 1) }, "again " + n), Children.map(children, (c) => (isValidElement(c) ? cloneElement(c, { "data-n": n }) : c)));
}
// looks inside its child only once its button was pressed: never while the server renders it
export function PeekLate({ children }) {
  const [looked, look] = useState(false);
  const child = Children.only(children);
  const inner = looked ? Children.toArray(child.props.children) : [];
  useLayoutEffect(() => void (looked && L(`peeklate: the child's children: ${inner.length} [${inner.map(kind).join(" ")}]`)), [looked]);
  return h("div", { "data-v": "peeklate" }, h("button", { className: "look", onClick: () => look(true) }, "look"), child);
}
// everything a component can read of what it was handed, written out
// (kept: a component standing among them is written KEPT and nothing more - what stands for server markup the
// browser places and is never told the inside of, whose name and props are borgo's own and are not compared)
const dumper = (kept) => function dump(node) {
  if (typeof node === "string") return JSON.stringify(node);
  if (typeof node === "number") return "#" + node;
  if (node === null || node === undefined || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) return "[" + node.map(dump).join(" ") + "]";
  if (!isValidElement(node)) return "?" + typeof node;
  if (kept && typeof node.type === "function") return "KEPT";
  const { children, ...rest } = node.props;
  const type = typeof node.type === "string" ? node.type : typeof node.type === "function" ? "component " + node.type.name : String(node.type);
  const props = Object.keys(rest).sort().map((name) => ` ${name}=${JSON.stringify(rest[name])}`).join("");
  return `<${type}${node.key === null ? "" : " key:" + node.key}${props}${"ref" in rest ? " REF" : ""}>${"children" in node.props ? dump(children) : ""}</>`;
};
export const dump = dumper(false);
const dumpKept = dumper(true);
// draws its children under a button that hides them, one that puts an element before them, and one that turns
// their order around: what React does with the nodes of children that are drawn again
export function Around({ children }) {
  const [state, set] = useState({ shown: true, extra: false, turned: false });
  const list = Children.toArray(children);
  const button = (name) => h("button", { key: name, className: name, onClick: () => set({ ...state, [name]: !state[name] }) }, name);
  return h("section", { "data-v": "around" }, button("shown"), button("extra"), button("turned"), state.extra ? h("b", { key: "x" }, "extra") : null, state.shown ? (state.turned ? list.reverse() : list) : null, h("i", { key: "z" }, "end"));
}
// is given server elements in two props beside its children, reads all three as it renders - also what a child
// that is an element holds, by key - and draws them
export function Framed({ header, footer, children }) {
  const inside = Children.toArray(children).map((c) => (isValidElement(c) && typeof c.type === "string" ? c.type + "[" + Children.toArray(c.props.children).map((x) => (isValidElement(x) ? x.key + ":" + (typeof x.type === "function" ? "KEPT" : x.type) : typeof x)).join(",") + "]" : typeof c));
  const read = `header=${dumpKept(header)} footer=${dumpKept(footer)} children=${Children.count(children)} ${inside.join(" ")}`;
  useLayoutEffect(() => void L("framed: " + read), []);
  return h("section", { "data-v": "framed" }, header, children, footer);
}
// LateDump, where a part of what is read may be kept
export function LateRead({ children }) {
  const [looked, look] = useState(false);
  const child = Children.only(children);
  const read = looked ? dumpKept(child.props.children) : "";
  useLayoutEffect(() => void (looked && L("lateread, in the render: " + read)), [looked]);
  return h("div", { "data-v": "lateread" }, h("button", { className: "look", onClick: () => (L("lateread, in the handler: " + dumpKept(child.props.children)), look(true)) }, "look"), child);
}
// looks into its child for the first time in the browser: in the handler of a click, and in the render after it
export function LateDump({ children }) {
  const [looked, look] = useState(false);
  const child = Children.only(children);
  const read = looked ? dump(child.props.children) : "";
  useLayoutEffect(() => void (looked && L("latedump, in the render: " + read)), [looked]);
  return h("div", { "data-v": "latedump" }, h("button", { className: "look", onClick: () => (L("latedump, in the handler: " + dump(child.props.children)), look(true)) }, "look"), child);
}
// ...and then draws what it found in place of the child
export function LateDraw({ children }) {
  const [looked, look] = useState(false);
  const child = Children.only(children);
  return h("div", { "data-v": "latedraw" }, h("button", { className: "look", onClick: () => look(true) }, "look"), looked ? h("section", null, child.props.children) : child);
}
// what kind of thing it was handed as children, and what going through it twice gives
export function Kinds({ name, children }) {
  const through = () => {
    const out = [];
    if (children && typeof children[Symbol.iterator] === "function" && typeof children !== "string") for (const one of children) out.push(Array.isArray(one) ? "[" + one.map((x) => (isValidElement(x) ? kind(x) + "#" + x.key : typeof x + ":" + x)).join(",") + "]" : isValidElement(one) ? kind(one) + "#" + one.key : typeof one + ":" + one);
    return out.join(" ");
  };
  const said = `kinds ${name}: array=${Array.isArray(children)} map=${children instanceof Map} set=${children instanceof Set} size=${children && children.size} once=[${through()}] again=[${through()}] count=${Children.count(children)}`;
  useLayoutEffect(() => void L(said), []);
  return h("div", { "data-v": "kinds-" + name }, name);
}
// draws its child, and from the first press on draws it again around what it finds inside it: the same tags at the
// same places, so that under React whatever is inside keeps its state. `early`: it looks inside from its first
// render, on the server too; otherwise for the first time when it is pressed
export function Redraw({ early, children }) {
  const [n, set] = useState(0);
  const child = Children.only(children);
  if (early) Children.toArray(child.props.children);
  useLayoutEffect(() => void (n && L(`redraw: n=${n} sees [${snap()}]`)), [n]);
  return h("div", { "data-v-redraw": n }, h("button", { className: "redraw", onClick: () => set(n + 1) }, "redraw"), n ? cloneElement(child, { "data-n": n }, child.props.children) : child);
}
// PROTOTYPE (note 36): a client component that only passes on what it is given - "the layout is a client component"
export function PassShell({ children }) {
  useLayoutEffect(() => void L("shell: mounted"), []);
  return h("div", { "data-v": "shell" }, children);
}
// what a page shows in its own stead when it failed: its ErrorBoundary export, a client component
export function PageFailed({ error, reset }) {
  return h("section", { className: "failed", "data-v": "failed" }, "the page failed: " + error.message, h("button", { className: "again", onClick: reset }, "again"));
}
// a class that looks into its child in its render: from the first render on (`early`: on the server too), or only
// once its button was pressed
export class KlassPeek extends Component {
  state = { looked: false };
  said = "";
  componentDidMount() {
    if (this.said) L(`klass ${this.props.name}, first render: ${this.said}`);
  }
  componentDidUpdate() {
    L(`klass ${this.props.name}, after the click: ${this.said}`);
  }
  render() {
    const child = Children.only(this.props.children);
    this.said = this.props.early || this.state.looked ? dump(child.props.children) : "";
    return h("div", { "data-v": "klass-" + this.props.name }, h("button", { className: "klass-" + this.props.name, onClick: () => this.setState({ looked: true }) }, "look"), child);
  }
}
// looks into its child late in every way a component can: in a transition's render, in a memo, in an effect, in a
// layout effect, in the handler itself
export function LateWays({ children }) {
  const [looked, look] = useState(false);
  const [pending, start] = useTransition();
  const child = Children.only(children);
  const inRender = looked ? dump(child.props.children) : "";
  const inMemo = useMemo(() => (looked ? dump(child.props.children) : ""), [looked]);
  useLayoutEffect(() => void (looked && L(`lateways: render ${inRender} | memo ${inMemo} | layout ${dump(child.props.children)}`)), [looked]);
  useEffect(() => void (looked && L(`lateways: effect ${dump(child.props.children)}`)), [looked]);
  return h("div", { "data-v": "lateways" }, h("button", { className: "ways", onClick: () => (L("lateways: handler " + dump(child.props.children)), start(() => look(true))) }, pending ? "..." : "look"), child);
}
// waits on the server until after the first part of the page was sent, and then looks into its child while it renders
const waits = new Map();
const waited = (name) => waits.get(name) || (waits.set(name, new Promise((r) => setTimeout(r, 25))), waits.get(name));
export function SlowPeek({ name, wait, children }) {
  // (on the server only, and only where the page says so: plain React is given the page with nothing to wait for)
  if (wait && typeof document === "undefined") use(waited(name));
  const child = Children.only(children);
  const inner = Children.toArray(child.props.children);
  useLayoutEffect(() => void L(`slowpeek: the child's children: ${inner.length} [${inner.map(kind).join(" ")}] ${dump(child.props.children)}`), []);
  return h("div", { "data-v": "slowpeek", "data-inner": inner.length }, child);
}
// One case of the grammar pages (grammar.ts): reads everything it was handed, at every level - while it renders
// ("early": on the server too), only once the page's steps ask it to, outside any render and then in the render
// after ("late": never while the server renders it), or never ("unread") - and draws it as it was handed
export const lookers = [];
export function Gram({ name, mode, children }) {
  const [looked, look] = useState(false);
  const read = mode === "early" || looked ? dump(children) : "";
  useLayoutEffect(() => void (mode === "late" && lookers.push(() => (L(`${name}, outside a render: ${dump(children)}`), look(true)))), []);
  useLayoutEffect(() => void (read && L(`${name}, in the render: ${read}`)), [read]);
  return h("div", { "data-g": name }, children);
}
// a client component that draws what it was handed and reads none of it
export function GBox({ children }) {
  return h("span", { className: "box" }, children);
}
// The pages of forms whose controls are named after what a node answers (pages.ts, FORM_NAMES): a form the client
// component draws itself, a card that hears a click among the server children it was handed, a button among them.
// (They say what they hold themselves: snap() walks up from a node by `parentNode`, which such a form answers
// with its control)
export function FormIn({ field }) {
  const [n, set] = useState(0);
  return h("form", { className: "cf" }, h("input", { name: field, defaultValue: "" }), h("button", { type: "button", className: "cf-go", onClick: () => (L(`client form: click heard, n=${n + 1}`), set(n + 1)) }, n));
}
export function FormCard({ children }) {
  const [n, set] = useState(0);
  return h("article", { className: "fcard", onClick: (e) => (L(`card: click heard from <${e.target.localName}>, n=${n + 1}`), set(n + 1)) }, h("u", null, n), children);
}
export function FormBtn({ name }) {
  const [n, set] = useState(0);
  return h("button", { type: "button", className: "fb-" + name, onClick: () => (L(`button ${name}: click heard, n=${n + 1}`), set(n + 1)) }, n);
}
// draws what it was handed in two places
// a form a client component draws and takes away again
export function FormGone({ field }) {
  const [there, set] = useState(true);
  // (the form is a node of the boundary itself, not of an element in it)
  return [h("button", { key: "b", className: "fg-go", onClick: () => set(!there) }, "gone"), there ? h("form", { key: "f", className: "fgf" }, h("input", { name: field, defaultValue: "" }), h("b", null, "client form")) : null];
}
export function Twice({ children }) {
  return h("div", null, h("div", { "data-v": "first" }, children), h("div", { "data-v": "second" }, children));
}

// says what it is HANDED - each child's type, key and own props, never its children - and draws the children in
// an element of its own (`as`: a list wants a <ul> around it, rows a <tbody>)
export function Hand({ name, as = "div", children }) {
  const said = Children.toArray(children).map((c) => (isValidElement(c) ? (typeof c.type === "string" ? c.type : "component") + "#" + c.key + JSON.stringify(Object.fromEntries(Object.entries(c.props).filter(([k]) => k !== "children").sort())) : typeof c));
  useLayoutEffect(() => void L(`hand ${name}: [${said.join(" ")}]`), []);
  return h(as, { className: "hand-" + name }, children);
}
// draws its children in a <span> - which any row may hold - and says nothing
export function Shows({ children }) {
  return h("span", { className: "shows" }, children);
}
export const table = [ReadOnly, Admin, FalseFront, TryKids, Reply, Fetcher, OpenIn, Hand, Shows, Zeros, TurnInside, Bare, GateBox, LateRead, Around, Framed, FormGone, PassShell, PageFailed, Redraw, KlassPeek, LateWays, SlowPeek, FormIn, FormCard, FormBtn, Gram, GBox, Kinds, LateDump, LateDraw, Counter, Driver, StoreView, Catch, Wait, Bomb, Sus, Provider, Themed, Deferred, Hider, IdBox, ClickCard, Btn, Popper, StrictShell, Probe, Toggle, Wrap, Inject, Tab, Tabs, Pick, Peek, Twice, Deep, CloneDeep, MapDeep, Census, Again, PeekLate, GateIn, CountIn, OwnIn, SusIn, RowGate, Gives, Needs, Measure, Moving, Pings, FatReply];
// returns its children bare: no element of its own stands around them
export function Bare({ children }) {
  return children;
}
// draws its children only once it is open
export function GateBox({ open, children }) {
  const [o, set] = useState(open === true);
  return h("section", { className: "gatebox" }, h("button", { className: "unlock", onClick: () => set(true) }, "unlock"), o ? children : null);
}
// closed at first, and an element of SVG's or of MathML's itself: what the server wrote for its children waits where
// the parser makes no HTML <template>
export function GateIn({ as, open = false, children }) {
  const [o, set] = useState(open);
  return h(as, { className: "gatein", onClick: () => set(!o) }, o ? children : null);
}
export function CountIn({ as }) {
  const [n, set] = useState(0);
  return h(as, { className: "countin", "data-n": n, onClick: (e) => (e.stopPropagation(), set(n + 1)) });
}
// closed at first, and the drawing is its own: nothing around it on the page says that its children are SVG's
export function OwnIn({ ns, children }) {
  const [o, set] = useState(false);
  return h("section", null, h("button", { className: "draw", onClick: () => set(!o) }, "draw"), h(ns, null, o ? children : null));
}
// Sus, as an element of a drawing
export function SusIn({ name, as }) {
  const [v, set] = useState(0);
  if (v > 0) use(gate(name));
  return h(as, { className: "sus-" + name, "data-n": v, onClick: () => set(1) });
}
// a row, and what it holds is more rows of the same table
export function RowGate({ children }) {
  const [o, set] = useState(false);
  return [h("tr", { key: "r", className: "rowgate", onClick: () => set(true) }, h("td", null, "open")), h(Bare, { key: "c" }, o ? children : null)];
}
// turns around what its one child holds, inside that child: React moves the nodes under the child's own element.
// "swap" changes the first two only, so that the first is put BEFORE the third (the element's insertBefore);
// turned around whole, each is put at the end (its appendChild)
export function TurnInside({ children, swap }) {
  const [turned, turn] = useState(false);
  const child = Children.only(children);
  const list = Children.toArray(child.props.children);
  return h("section", { "data-v": "turninside" }, h("button", { className: "turn", onClick: () => turn(!turned) }, "turn"), cloneElement(child, null, !turned ? list : swap ? [list[1], list[0], ...list.slice(2)] : list.reverse()));
}
// says every number it is handed, at any depth, telling -0 from 0 (Object.is), and draws what it was given
export function Zeros({ children }) {
  const seen = [];
  const look = (c) => Children.forEach(c, (x) => (typeof x === "number" ? seen.push(Object.is(x, -0) ? "-0" : String(x)) : isValidElement(x) ? look(x.props.children) : seen.push(typeof x)));
  look(children);
  useLayoutEffect(() => L("zeros: " + seen.join(" ")), []);
  return h("section", { "data-v": "zeros" }, children);
}
// what a library's part is: under its own provider, or an error
const Needed = createContext(null);
export function Gives({ children }) {
  return h(Needed, { value: "given" }, children);
}
export function Needs({ name }) {
  const v = use(Needed);
  if (!v) throw new Error("<Needs> stands outside <Gives>");
  const [n, set] = useState(0);
  return h("button", { className: "needs-" + name, onClick: () => set(n + 1) }, "needs " + v + " ", h("i", null, n));
}

// ---- the pages of waits.ts
// closed at first; open, it measures what it shows in the layout effect of that very commit, as an accordion does
export function Measure({ children }) {
  const [o, set] = useState(false);
  const box = useRef(null);
  useLayoutEffect(() => void (o && L("measured: [" + box.current.textContent + "], " + box.current.querySelectorAll("article").length + " cards")), [o]);
  return h("section", null, h("button", { className: "unlock", onClick: () => set(true) }, "open"), h("div", { ref: box }, o ? children : null));
}
// a view transition a client component draws around what it is given
export function Moving({ children }) {
  return h(ViewTransition, null, children);
}
// says when its effect ran and when it was cleaned up
export function Pings({ name }) {
  useEffect(() => (L("effect " + name), () => L("cleanup " + name)), []);
  return h("text", { className: "pings" }, name);
}
// a reply made of six functions and two contexts, as a component of an app's is
const One = createContext(0), Two = createContext("");
const F1 = ({ children }) => h(One, { value: use(One) + 1 }, children);
const F2 = ({ children }) => h(F1, null, children);
const F3 = ({ children }) => h(Two, { value: "t" }, h(F2, null, children));
const F4 = ({ children }) => h(F3, null, children);
export function FatReply({ by, children }) {
  return h(F4, null, h(Reply, { by }, h(F2, null, children)));
}
// a guard kept in context: open where nothing says otherwise
const Role = createContext({ admin: true });
export function ReadOnly({ children }) {
  return h(Role, { value: { admin: false } }, h("div", { className: "readonly" }, children));
}
export function Admin({ n }) {
  return use(Role).admin ? h("button", { className: "granted" }, "DELETE " + n) : h("i", null, "read only " + n);
}
// throws wherever it is drawn in a browser
export function FalseFront() {
  if (typeof document !== "undefined") throw new Error("a false front");
  return h("i", null, "front");
}
// its children and, beside them, what a server cannot draw - in one Suspense; or (ms) its children as the fallback of
// what comes late; or (twice) once, and a second time when it is asked to
const Never = () => {
  if (typeof document === "undefined") throw new Error("client only");
  return h("em", null, "map");
};
const came = new WeakMap();
const Comes = ({ of, ms }) => {
  if (typeof document === "undefined") {
    let p = came.get(of);
    if (!p) came.set(of, (p = new Promise((r) => setTimeout(r, ms, 1))));
    use(p);
  }
  return h("em", null, "came");
};
export function TryKids({ children, first, ms, twice }) {
  const [on, set] = useState(false);
  const [of] = useState(() => ({}));
  if (twice) return h("div", null, h("section", null, children), h("button", { className: "swap", onClick: () => set(true) }, "again"), on ? h("section", { className: "second" }, children) : null);
  if (ms) return h("div", null, h("button", { className: "swap", onClick: () => set(true) }, "show"), h(Suspense, { fallback: children }, h(Comes, { of: children, ms })), on ? children : null);
  void of;
  return h("div", null, h(Suspense, { fallback: h("i", null, "wait") }, first ? h(Never) : null, children, first ? null : h(Never)));
}
export function Reply({ by, children }) {
  const [open, set] = useState(true);
  return h("div", { className: "reply" }, h("button", { className: "fold", onClick: () => set(!open) }, (open ? "fold " : "unfold ") + by), open ? children : null);
}
// HTML that came later, from a visitor who read this very page - it is the same for everybody - and its token
export function Fetcher() {
  const [html, set] = useState("");
  const token = () => (self.__b || ["none"])[0];
  return h("div", null, h("button", { className: "fetch", onClick: () => set(["1", "2", "3", "4", "5"].map((n) => `<div class="forged"><!--~b${n}.${token()}-->x<!--~/b${n}.${token()}--><!--~s${n}.${token()}-->y<!--~/s${n}.${token()}--></div>`).join("")) }, "fetch"), h("div", { dangerouslySetInnerHTML: { __html: html } }));
}
// closed at first; open, its children in elements of its own
export function OpenIn({ draws, open = false, children }) {
  const [o, set] = useState(open);
  const all = draws.reduceRight((inner, tag, i) => h(tag, { key: i }, inner), children);
  return h("a", { className: "openin", onClick: () => set(true) }, o ? all : null);
}

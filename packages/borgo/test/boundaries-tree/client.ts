// The client components of the comparison pages (pages.ts): what a page's entry would import. Each is a
// "use client" export where borgo renders the page, and an ordinary component where plain React does (one
// renderToString, one hydrateRoot of the whole page): what the two write into the log must be the same lines.
// Loosely typed on purpose: it is read by both halves of e2e/boundaries-tree.e2e.ts and by nothing else.
// @ts-nocheck
import { Activity, Component, StrictMode, Suspense, createContext, createElement as h, startTransition, use, useDeferredValue, useEffect, useId, useLayoutEffect, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal, flushSync } from "react-dom";

// ---- what the harness reads
export const T = { log: [], epoch: 0, renders: {} };
export const L = (line) => void T.log.push([T.epoch, line]);
// every element that carries data-v, as name=text, with ! in front when it or a parent is display:none
export function snap() {
  const out = [];
  for (const el of document.querySelectorAll("[data-v]")) {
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

export const table = [Counter, Driver, StoreView, Catch, Wait, Bomb, Sus, Provider, Themed, Deferred, Hider, IdBox, ClickCard, Btn, Popper, StrictShell, Probe, Toggle];

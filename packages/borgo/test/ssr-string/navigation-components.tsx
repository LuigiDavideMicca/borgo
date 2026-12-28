// The client components of navigation-cases.tsx, apart: a browser is given them too (test/navigation-client/). Their
// place in `values` is the name an answer calls them by.
// @ts-nocheck the cases write on purpose what the types refuse
import * as React from "react";
import { Children, cloneElement, createContext, isValidElement, use, useContext, useId, useLayoutEffect, useRef, useState } from "react";

let cache = new Map<string, Promise<string>>();
export const resetCache = () => void (cache = new Map());
export const res = (key: string, ms: number) => {
  if (!cache.has(key)) cache.set(key, new Promise((r) => setTimeout(() => r("data:" + key), ms)));
  return cache.get(key)!;
};
export const Theme = createContext("no theme");

// ---- client components
export const Box = ({ n, title, header, children, ...rest }: any) => { const [a] = useState(n ?? 0); return <section title={title} data-rest={JSON.stringify(rest)}>{header}<b>{a}</b>{children}</section>; };
export const Panel = ({ open, children, otherwise }: any) => { const [is] = useState(open); return <div className="panel">{is ? children : (otherwise ?? "closed")}</div>; };
export const Themed = ({ value, children }: any) => <Theme value={value}><div data-theme={value}>{children}</div></Theme>;
export const Items = ({ children }: any) => <ul>{Children.map(children, (c, i) => (isValidElement(c) ? cloneElement(c, { "data-i": i, "data-key": c.key }) : <li>{c}</li>))}</ul>;
export const Slot = ({ children, ...more }: any) => cloneElement(Children.only(children), more);
export const Tabs = ({ children }: any) => <div role="tablist">{children}</div>;
Tabs.List = ({ children, id }: any) => <nav id={id}>{children}</nav>;
export const Ided = ({ children }: any) => <p id={useId()}>{children}<i id={useId()} /></p>;
export const Reads = () => <em>{useContext(Theme)}</em>;
export const Waits = ({ k, ms }: any) => <u>{use(res(k, ms))}</u>;
export const Twice = ({ children }: any) => <div><i>{children}</i><b>{children}</b></div>;
export const Count = ({ children }: any) => <output>{Children.count(children)}</output>;
export const WaitsAndShows = ({ k, ms, children }: any) => <div>{use(res(k, ms))}<style>{".x{}"}</style>{children}</div>; // (a <style> is no answer's, and a component may draw one)
// (what a click changes)
export const Toggle = ({ open = false, children, name = "t" }: any) => { const [is, set] = useState(open); return <div className={name}><button data-click onClick={() => set(!is)}>{is ? "hide" : "show"}</button>{is && children}</div>; };
export const Counter = ({ start = 0, label }: any) => { const [n, set] = useState(start); return <button data-click className="counter" onClick={() => set(n + 1)}>{label} {n}</button>; };
export const Turned = ({ children }: any) => { const [is, set] = useState(false); const all = Children.toArray(children); return <div><button data-click onClick={() => set(!is)}>turn</button>{is ? all.reverse() : all}</div>; };
export const Measured = ({ children }: any) => { const at = useRef<any>(null); const [said, set] = useState(""); useLayoutEffect(() => set([at.current.isConnected, at.current.querySelectorAll("*").length, at.current.textContent].join("|")), []); return <div><p>{said}</p><div ref={at}>{children}</div></div>; };
export const Drawing = ({ open = false, children }: any) => { const [is, set] = useState(open); return <div><button data-click onClick={() => set(!is)}>draw</button><svg width="10">{is && <g>{children}</g>}</svg></div>; };
export const Loose = () => { const [is, set] = useState(false); return <><button data-click onClick={() => set(!is)}>more</button>{is && <i>said</i>}{is && "and said"}</>; };
export const Bare = ({ children }: any) => <span>{children}</span>;
export const Fails = ({ now = false }: any) => { const [is, set] = useState(now); if (is && typeof document !== "undefined") throw new Error("it fails"); return <button data-click onClick={() => set(true)}>fail</button>; };
export const values = [Box, Panel, Themed, Items, Slot, Tabs, Ided, Reads, Waits, Twice, Count, WaitsAndShows, Toggle, Counter, Turned, Measured, Drawing, Fails, Bare, Loose];

"use client";
// The client components of the pages: each reads the children a server component handed it as React lets a
// component read them, and says what it read in window.__LOG (e2e/boundaries-app.e2e.ts compares that, and the
// page, between a server page of BORGO_ENGINE=2 and the same tree as a page that hydrates whole).
import { Children, cloneElement, isValidElement, useId, useLayoutEffect, useState, type ReactElement, type ReactNode } from "react";

const say = (line: string) => void ((window as unknown as { __LOG?: string[] }).__LOG ||= []).push(line);
const kind = (c: unknown) => (isValidElement(c) ? (typeof c.type === "string" ? c.type : "component") + "#" + c.key : typeof c + ":" + String(c));
type Kids = { children?: ReactNode };

export function Counter({ name }: { name: string }) {
  const id = useId();
  const [n, set] = useState(0);
  return (
    <button id={id} className={"counter " + name} onClick={() => set(n + 1)}>
      {name}={n}
    </button>
  );
}

// Children.count / toArray / map
export function Wrap({ children }: Kids) {
  const list = Children.toArray(children);
  useLayoutEffect(() => say(`wrap count=${Children.count(children)} [${list.map(kind).join(" ")}]`), []);
  return <ul data-v="wrap">{Children.map(children, (c, i) => <li data-i={i}>{c}</li>)}</ul>;
}

// every empty value a list of children may hold
export function Census({ children }: Kids) {
  const all = Children.toArray(children);
  const seen: string[] = [];
  Children.forEach(children, (c) => seen.push(c === null ? "null" : c === undefined ? "undefined" : typeof c === "object" ? "el" : typeof c + ":" + c));
  const holes = Array.isArray(children) ? children.map((c) => (c === undefined ? "u" : c === null ? "n" : typeof c === "boolean" ? String(c)[0] : Array.isArray(c) ? "a" + c.length : ".")).join("") : "-";
  useLayoutEffect(() => say(`census count=${Children.count(children)} [${all.map(kind).join(" ")}] forEach=[${seen.join(" ")}] holes=[${holes}]`), []);
  return <div data-v="census">{children}</div>;
}

// three levels read below its one child
export function Deep({ children }: Kids) {
  const lines: string[] = [];
  let at: unknown = Children.only(children);
  for (let i = 1; i <= 3 && isValidElement(at); i++) {
    const kids = Children.toArray((at.props as Kids).children);
    lines.push(`level ${i}: count=${Children.count((at.props as Kids).children)} [${kids.map(kind).join(" ")}]`);
    at = kids.find((c) => isValidElement(c));
  }
  useLayoutEffect(() => say("deep " + lines.join(" | ")), []);
  return <div data-v="deep">{children}</div>;
}

// cloneElement of a grandchild: a class, a handler and a count on each item of the list it was handed
export function CloneDeep({ children }: Kids) {
  const [n, set] = useState(0);
  const list = Children.only(children) as ReactElement<Kids & Record<string, unknown>>;
  const items = Children.map(list.props.children, (item, i) =>
    isValidElement<Record<string, unknown>>(item) ? cloneElement(item, { className: ((item.props.className as string) || "") + " item" + i, "data-n": n, onClick: () => set(n + 1) }) : item,
  );
  useLayoutEffect(() => say(`clonedeep n=${n}`), [n]);
  return cloneElement(list, { "data-v": "clonedeep" }, items);
}

// what it was handed, in two places
export function Twice({ children }: Kids) {
  return (
    <div data-v="twice">
      <div className="first">{children}</div>
      <div className="second">{children}</div>
    </div>
  );
}

// throws while it renders, once its button was pressed: no error boundary is above it
export function Bomb() {
  const [armed, arm] = useState(false);
  if (armed) throw new Error("boom in render");
  return (
    <button className="arm" onClick={() => arm(true)}>
      arm
    </button>
  );
}

// draws its children and nothing else: no element of its own
export function Through({ children }: Kids) {
  return <>{children}</>;
}

// says how deep the data it was handed goes
export function Deepest({ data }: { data: unknown }) {
  let depth = 0;
  let at = data as { in?: unknown; end?: string } | undefined;
  while (at && at.in) (at = at.in as typeof at), depth++;
  const [n, set] = useState(0);
  return (
    <button className="deepest" onClick={() => set(n + 1)}>
      {depth} deep, {at?.end}, {n}
    </button>
  );
}

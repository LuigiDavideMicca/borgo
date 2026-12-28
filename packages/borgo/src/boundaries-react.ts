// "use client" boundaries of a server page when react-dom/server renders it: under `borgo dev`, with
// BORGO_SSR=react, while borgo's renderer loads, and on a route that renderer handed back. react-dom/server knows
// nothing of boundaries, so the tree it is given is not the page's own: every server component is stood in for by
// one that calls it and reads what it returns, and a client component of the page's table by one that records it
// through the same crossProps and the same records as the renderer, and writes the same markers around it.
//
// What comes out is the document the renderer writes, with one difference the browser is told about:
//   - a boundary's marker is <!--~c<n>.<token>--> and not ~b: React rendered the page as a tree of its own, so
//     the ids useId gave inside a boundary are the ones of ITS PLACE IN THAT TREE, and not of its number. The
//     browser hydrates such a document all the same, because it is told the place (WHERE, below): each record
//     carries the forks React passed on its way to the boundary, and the browser's runtime draws the boundary
//     under the same forks, where useId gives what the HTML has. Only where a place is not known - a boundary
//     in the fallback of a Suspense of the server's that FAILED, which stays in the page, or when React's ids
//     are not what this file computes - the records carry none, and the runtime renders every boundary of the
//     document anew, each in the commit that takes the server's nodes away, as every such document was before;
// (Server children no client component drew stand at the end of the page under either renderer: only when
// everything else is written is it known which were not drawn.)
// The records are the same values, numbered in the order React met the boundaries.
// A Suspense and a StrictMode a server component wrote are marked as the renderer marks them (<!--~r<n>-->,
// <!--~m<n>-->), and the fallback of a Suspense that holds a boundary is rendered apart, into <!--~f<n>--><template>
// at the end of the page: the browser has them in its one tree under either renderer.
//
// A marker is a comment, which React cannot write: it writes <template data-borgo-m="...">, and the bytes are
// exchanged on their way out (swapMarkers). A <template> may stand wherever a comment may. Every such template,
// the one that closes too, carries the render's token, and no other template is exchanged.
import type * as ReactTypes from "react";
import { PageHolder, BoundaryGuardError, type boundaryLayers } from "./boundaries";
import { OnlyIfDrawn } from "./only-if-drawn";
// @ts-ignore javascript
import { bare, drawingOf, drawnAs, inside, kept } from "./ssr-string/drawing.js";

const ELEMENT = Symbol.for("react.transitional.element");
const MEMO = Symbol.for("react.memo");
const FORWARD_REF = Symbol.for("react.forward_ref");
const LAZY = Symbol.for("react.lazy");
const CONTEXT = Symbol.for("react.context");
const CONSUMER = Symbol.for("react.consumer");
const SUSPENSE = Symbol.for("react.suspense");
const STRICT_MODE = Symbol.for("react.strict_mode");

const OPEN = '<template data-borgo-m="';
const CLOSE = '"></template>';
// what a marker says before the token: it closes, or it opens with a number - a boundary, a slot, a template, a
// Suspense or a StrictMode of the server's, the page's holder
const SAYS = /^(\/?)([cslrmp])(\d+)$/;
// no marker says more than this between OPEN and CLOSE, its token included
const LONGEST = 48;

// The bytes of a document on their way out: each <template data-borgo-m="x.<token>"></template> becomes <!--~x.<token>-->,
// and the one that closes, "/.<token>", <!--~/.<token>-->. Only a template that carries `token`, the token of this render,
// is a marker - the closing one too. Raw HTML the app itself writes may hold the text of a marker (user content,
// which a sanitiser reads as a harmless template, or as the text of a comment): exchanged, it would be a comment
// where the app wrote none, and INSIDE a comment of the app's it would end that comment early and make markup of
// what follows. That HTML was written before the token existed, so it cannot carry it.
// `met(kind, number, waits)` hears every marker that opens, in the order of the document; `waits`: the ids of the
// Suspenses of React's still pending whose fallback it stands in. `came(id)`: what that one waited for came, and its
// fallback is gone. (Both read off React's own comments and calls, which raw HTML of the app's may imitate: nothing is
// taken away for them, they only say what is to be sent as well: see body.) What is held back between two pieces is a marker cut in two,
// never more than one marker's length; and the end of a marker is looked for within that length of its beginning,
// so text made of beginnings costs its own length and not its square
export function swapMarkers(token: string, met: (kind: string, n: number, waits: string[]) => void = () => {}, came: (id: string) => void = () => {}) {
  const whole = OPEN.length + LONGEST + CLOSE.length;
  let held = "";
  const swap = (text: string, last: boolean): string => {
    const s = held + text;
    held = "";
    let out = "";
    // from: where what is not written yet begins; at: where the next marker is looked for
    let from = 0;
    let at = 0;
    let end = s.length;
    for (;;) {
      const i = s.indexOf(OPEN, at);
      if (i < 0) break;
      const start = i + OPEN.length;
      const within = s.slice(start, start + LONGEST + CLOSE.length);
      const j = within.indexOf(CLOSE);
      if (j < 0) {
        // not whole yet: kept for the next piece, unless it is already longer than a marker is
        if (!last && s.length - i < whole) {
          held = s.slice(i);
          end = i;
          break;
        }
        at = i + 1;
        continue;
      }
      const inside = within.slice(0, j);
      const dot = inside.lastIndexOf(".");
      const said = dot > 0 && inside.slice(dot + 1) === token ? SAYS.exec(inside.slice(0, dot)) : null;
      if (!said) {
        // a template of the app's own
        at = i + 1;
        continue;
      }
      out += s.slice(from, i) + "<!--~" + inside + "-->";
      from = at = start + j + CLOSE.length;
    }
    if (!last && !held) {
      // the piece may end inside the first bytes of a marker
      for (let k = Math.min(OPEN.length - 1, end - from); k > 0; k--) {
        if (s.endsWith(OPEN.slice(0, k))) {
          held = s.slice(end - k);
          end -= k;
          break;
        }
      }
    }
    return out + s.slice(from, end);
  };
  // ...and a marker that is AROUND what it marks - <borgo-<token> m="c3"> ... </borgo-<token>>, see `around` - is
  // exchanged for the same two comments. Its name holds the token of this render, the closing one's too, so no
  // text written before the render began is one. What is held back is an unfinished tag at the end of a piece
  // EVERY COMMENT SAYS WHAT IT IS - kind, number, token - the one that closes too (boundary-runtime.js, scan: a
  // place is bound by what its own comments say, never by a count). `kinds`: what is open, each with its number:
  // the element is React's own, written whole, and its end tag closes the one opened last
  const tags = new RegExp(`<borgo-${token} m="([cs])(\\d+)">|</borgo-${token}>`, "g");
  const kinds: string[] = [];
  let tail = "";
  const unwrap = (text: string, last: boolean): string => {
    let s = tail + text;
    tail = "";
    if (!last) {
      const lt = s.lastIndexOf("<");
      if (lt >= 0 && s.length - lt < 80 && s.indexOf(">", lt) < 0) {
        tail = s.slice(lt);
        s = s.slice(0, lt);
      }
    }
    let written = "";
    let at = 0;
    for (const m of s.matchAll(tags)) {
      written += s.slice(at, m.index);
      at = m.index + m[0].length;
      if (m[1] === undefined) {
        written += `<!--~/${kinds.pop() ?? ""}.${token}-->`;
        continue;
      }
      written += `<!--~${m[1]}${m[2]}.${token}-->`;
      kinds.push(m[1] + m[2]);
    }
    return written + s.slice(at);
  };
  // A CLIENT COMPONENT THAT WROTE NOTHING OF ITS OWN SAYS SO: e for c in the comment that closes, where nothing
  // but comments of this render stands between its two (boundary-runtime.js, scan: in a table a parser moves
  // the elements between two comments out, and a pair found bare there is hydrated only where this says the
  // server wrote it bare). Every comment of the render is whole in what unwrap gives, and carries the token.
  // `clean`: how many of the comments that are open were opened since anything else was written
  const ours = new RegExp(`<!--~(/?)([cslrmp])(\\d+)\\.${token}-->|<!--(/?\\$)([?!~]?)-->|<template id="([^"]{1,99})"`, "g");
  let clean = 0;
  // the Suspenses of React's that are open: the id of one that is pending, "?" until it is read, "!" for
  // one that failed and shows its fallback, "" for any other
  const open: string[] = [];
  let before = "";
  const bare = (text: string): string => {
    let written = "";
    let at = 0;
    for (const m of (before + text).matchAll(/\$RC\("([^"]{1,99})"/g)) came(m[1]!);
    before = text.slice(-120);
    for (const m of text.matchAll(ours)) {
      if (m[2] === undefined) {
        if (m[6] !== undefined) open.at(-1) === "?" && (open[open.length - 1] = m[6]);
        else if (m[4] === "$") open.push(m[5] === "?" || m[5] === "!" ? m[5] : "");
        else open.pop();
        continue;
      }
      if (!m[1]) met(m[2], Number(m[3]), open.filter((id) => id && id !== "?"));
      const piece = text.slice(at, m.index);
      if (piece.trim()) clean = 0;
      at = m.index + m[0].length;
      written += piece + (m[1] && m[2] === "c" && clean > 0 ? `<!--~/e${m[3]}.${token}-->` : m[0]);
      if (!m[1]) clean++;
      else if (clean > 0) clean--;
    }
    const rest = text.slice(at);
    if (rest.trim()) clean = 0;
    return written + rest;
  };
  return { push: (text: string) => bare(unwrap(swap(text, false), false)), end: () => bare(unwrap(swap("", true), true)) };
}

// WHERE. React gives useId a value made of the place of the component in the tree: one step for every list of
// children on the way to it (how long the list is, and which one of it), and one for a component that itself
// calls useId (pushTreeContext, the same in react-dom/server and in the browser while it hydrates). `r`: the
// steps since the holder the browser draws the boundary in - the page, a server child, a Suspense or a StrictMode
// of the server's - which is what the record carries; `a`: the steps since the root of the render, where every
// one of them is known, by which what React really gave is checked (treeIdOf). null: not known.
// f: in the fallback of this Suspense of the server's, where no place is known
// e: among the server children of a client component that are built as elements in the browser (eager): what
// stands there is drawn where it stands, and its place is React's own on both sides
// h: the holder the steps of `r` are counted from, as its comment says it (s5, m2, p1) - none: the page, or a template
// d: how many client components it stands in
type Where = { r: number[] | null; a: number[] | null; f?: { k: number }; e?: boolean; h?: string; d?: number };
const step = (w: Where, total: number, index: number): Where => ({ r: w.r && [...w.r, total, index], a: w.a && [...w.a, total, index], e: w.e, h: w.h, d: w.d });
const APART: Where = { r: [], a: null };
const INSIDE: Where = { r: [], a: null, e: true };
// PROTOTYPE switch (note 36), as the engine's

// the tree part of an id, from the steps (getTreeId of ReactFizzTreeContext after as many pushTreeContext)
export function treeIdOf(path: readonly number[]): string {
  let id = 1;
  let overflow = "";
  for (let i = 0; i < path.length; i += 2) {
    const total = path[i]!;
    const slot = path[i + 1]! + 1;
    let baseLength = 31 - Math.clz32(id);
    let base = id & ~(1 << baseLength);
    const length = 32 - Math.clz32(total) + baseLength;
    if (length > 30) {
      const overflowBits = baseLength - (baseLength % 5);
      const newOverflow = (base & ((1 << overflowBits) - 1)).toString(32);
      base >>= overflowBits;
      baseLength -= overflowBits;
      id = (1 << (32 - Math.clz32(total) + baseLength)) | (slot << baseLength) | base;
      overflow = newOverflow + overflow;
    } else id = (1 << length) | (slot << baseLength) | base;
  }
  return (id & ~(1 << (31 - Math.clz32(id)))).toString(32) + overflow;
}

type Layers = ReturnType<typeof boundaryLayers>;
// (t: in development, the elements that were open around it where it was described - nesting.ts)
// (d: what the described elements around it are elements of, where one says it - ssr-string/drawing.js)
// (r: it was drawn once, which a component that looks into it is told by. gone: nobody's any more. boundaries.ts)
type Slot = { k: number; node: unknown; g: boolean; r: boolean; gone?: boolean; b?: boolean; t?: string[]; d?: string; in: number };
// a Suspense a server component wrote: its number, the number of the slot that is what it holds, its fallback,
// whether a boundary stands in it, the one around it, and the contexts' values at its place
type Region = { n: number; k: number; fallback: unknown; has: boolean; up: Region | null; cs: unknown[] | null; vs: unknown[]; at: Drawn };
// what a place is one of: HTML, SVG, MathML - or, among what waits and where no <svg>, <math> or <foreignObject> of its own
// says it, what that turns out to be
type Drawn = string | { kind: string };
type Element = { $$typeof: symbol; type: unknown; key: string | null; props: Record<string, unknown>; _store?: { validated?: number } };

export type ReactBoundaries = {
  // the page's tree, as react-dom/server is given it
  element: unknown;
  // the body react-dom/server wrote, as the document carries it: the markers exchanged, and at its end the server
  // children nothing drew. A record whose boundary is not in what was written (a Suspense that failed) is blanked
  body: <T extends ReadableStream<Uint8Array>>(rendered: T) => T;
};

// `render(element, prefix)`: a part of the page rendered apart, whole, under ids of its own.
// `whole(type)`: a component whose inside is not the server layer and is left as it is - <Island>, a root of its
// own that the islands' entry hydrates: a client component of the page drawn inside one is part of the island
export function reactBoundaries(
  React: typeof ReactTypes,
  element: unknown,
  layers: Layers,
  records: unknown[],
  render: (element: unknown, identifierPrefix: string) => Promise<string>,
  whole: (type: unknown) => boolean = () => false,
): ReactBoundaries {
  const h = React.createElement as (type: unknown, props?: unknown, ...children: unknown[]) => unknown;
  const token = "." + layers.token;
  const mark = (says: string) => h("template", { "data-borgo-m": says });
  // a marker around what it marks, where two beside it would be a list of three and a step more in every id below:
  // an element of a name only this render knows, exchanged for the two comments on the way out (swapMarkers)
  const around = (says: string, child: unknown) => h("borgo-" + layers.token, { m: says }, child);
  let slotNumber = 0;
  const At = React.createContext<Where>(APART);
  // whether what is rendered is a server child its client component draws (1), or waits (2: ssr-string/engine.js, WHAT
  // WAITS - rendered in one place here too, `apart`, which alone says 2). A guard among the children - <OnlyIfDrawn>
  // beside a sibling, in a list, under an element or a server component - holds what is rendered in the first, and
  // neither rendered nor sent in the second. Outside every such child (0) it guards nothing, and that is said
  const InChild = React.createContext(0);
  // What a place is one of - HTML, SVG, MathML: told by a provider around every <svg>, <math> and <foreignObject> a
  // component of the page's stands in. (An <svg> a client component draws itself is not seen here: there the names of
  // the children say it, or the described elements around them)
  const In = React.createContext<Drawn>("html");
  const known = (at: Drawn) => (typeof at === "string" ? at : at.kind);
  // an element that holds markup the app wrote (ssr-string/drawing.js, bare): among what waits, a record
  function Raw({ el }: { el: Element }) {
    if (use(InChild) !== 2) return el;
    const as = bare(el.type as string, el.props);
    return as === 1 ? marked(layers.raw(el.type as string, el.props), use(At) as Where, null) : h(el.type, { ...el.props, ...as });
  }
  // a node that is a lazy or a context, and is what it holds: read when it is rendered, and what it holds is the
  // page's as anything a server component returns is (a guard in it too: security review, note 54, R4-9)
  function Holds({ node }: { node: { $$typeof: symbol; _payload?: unknown; _init?: (payload: unknown) => unknown } }) {
    const w = use(At) as Where;
    return rewrite(node.$$typeof === CONTEXT ? use(node) : node._init!(node._payload), w, w);
  }
  const MAIN: Where = { r: [], a: [] };
  // an id React gave was not the one computed for its place: no place of this document is trusted
  let astray = false;
  // every place that was not known, by the number of what stands there, and the Suspense whose fallback it is in:
  // a fallback React takes away before the browser's runtime runs, when what it stood for came
  const lost = new Map<number, { k: number } | undefined>();
  function Probe({ a }: { a: number[] }) {
    if (React.useId() !== "_bR_" + treeIdOf(a) + "_") astray = true;
    return null;
  }
  const placed = (n: number, w: Where, total: number, index: number): void => {
    if (!w.r) return void lost.set(n, w.f);
    places.set(n, (w.h ? w.h + ":" : "") + [...w.r, total, index].join("."));
  };
  const places = new Map<number, string>();
  const internals = (React as unknown as Record<string, { H: unknown } | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  // every context a server component provided so far: what is read of each where a boundary stands is what the
  // server children it does not draw are rendered under, apart, at the end
  const provided = new Set<unknown>();
  // every boundary that was given server children, with them and with those contexts' values at its place
  const given: { n: number; type: unknown; slots: Slot[]; cs: unknown[]; vs: unknown[]; at: Drawn }[] = [];
  const use = React.use as (context: unknown) => unknown;
  // the Suspense of the server's a place of the tree stands in, the nearest
  const Regions = React.createContext<Region | null>(null);
  const regions: Region[] = [];
  const regionOf = new WeakMap<object, Region>();
  const strictOf = new WeakMap<object, number>();
  function Held({ r, children }: { r: Region; children?: unknown }) {
    r.up = use(Regions) as Region | null;
    if (!r.cs) {
      r.cs = [...provided];
      r.vs = r.cs.map(use);
      r.at = use(In) as Drawn;
    }
    return h(Regions, { value: r }, children);
  }

  // a server child, where the client component draws it
  function SlotOut({ s }: { s: Slot }) {
    s.r = true;
    // (the browser's Slot is the second of two where this is the second of three: the same step. From here the
    // steps are counted anew, and the ones since the root are not known: a client component's own are between)
    // (built: the browser makes elements of these children, and what stands among them is where it stands. Kept:
    // the slot's own two, as ever - boundaries.ts, BUILT OR KEPT)
    // (a development server: what is written here is held against the elements that were described around it)
    const nest = s.t && layers.nest;
    const was = nest && nest.open();
    if (nest) nest.resume(s.t!);
    const apart: Where = { ...(s.b ? INSIDE : APART), h: s.b ? undefined : "s" + s.k, d: s.in };
    const told = (held: unknown) => (s.d ? h(In, { value: s.d }, held) : held);
    try {
      if (s.b) return around("s" + s.k, h(InChild, { value: 1 }, told(h(At, { value: apart }, rewrite(s.node, apart, apart)))));
      return h(React.Fragment, null, mark("s" + s.k + token), h(InChild, { value: 1 }, told(h(At, { value: apart }, rewrite(s.node, apart, apart)))), mark("/s" + s.k + token));
    } finally {
      if (nest) nest.resume(was as string[]);
    }
  }
  // Whether a component is being rendered by react-dom/server right now: a hook that keeps nothing answers
  // inside a function component and throws anywhere else. A class has no hooks: a client component that is one is
  // rendered as a class of its own around it (reader), whose constructor and render say that they are under way
  let inClass = 0;
  const readers = new WeakMap<object, unknown>();
  const reader = (type: unknown): unknown => {
    if (typeof type !== "function" || !(type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) return type;
    let made = readers.get(type);
    if (!made) {
      const Base = type as new (...a: unknown[]) => { render(): unknown };
      made = named(
        class extends Base {
          constructor(...a: unknown[]) {
            inClass++;
            try {
              super(...a);
            } finally {
              inClass--;
            }
          }
          render() {
            inClass++;
            try {
              return super.render();
            } finally {
              inClass--;
            }
          }
        },
        type,
      );
      readers.set(type, made);
    }
    return made;
  };
  const Asked = React.createContext(0);
  const inComponent = (): boolean => {
    if (inClass) return true;
    try {
      React.useContext(Asked);
      return true;
    } catch {
      return false;
    }
  };
  const bound = (type: unknown, props: unknown) => {
    const w = use(At) as Where;
    // HOW DEEP client components stand in one another is data's to say - a thread of replies - and react-dom/server goes
    // down by recursion. So every hundred of them wait for nothing: React takes the rest up as a task of its own, from
    // the bottom of the stack (security review, note 54, R4-6)
    const deep = (w.d || 0) + 1;
    if (deep % 100 === 0) use(Promise.resolve());
    const slots: Slot[] = [];
    const slot = (node: unknown, guarded?: boolean): [number, unknown] => {
      const s: Slot = { k: slotNumber++, node, g: guarded === true, r: false, t: layers.nest && layers.nest.open(), in: deep };
      slots.push(s);
      // (under a key: several server children are a list, and React's development build asks one of each)
      return [s.k, h(SlotOut, { key: s.k, s })];
    };
    // (a development server: the elements described are the watcher's to know - boundaries.ts, describeIn. It
    // is left as it was found, whatever the description did)
    slot.watch = layers.nest;
    const open = layers.nest && layers.nest.open();
    let r;
    try {
      r = layers.bound(type, props, slot, false, inComponent)!;
    } finally {
      if (open) layers.nest!.resume(open);
    }
    // (r.own: it may be given server children later, while it renders - when it looks inside a child)
    if (slots.length || r.own) {
      const cs = [...provided];
      given.push({ n: r.n, type, slots, cs, vs: cs.map(use), at: use(In) as Drawn });
    }
    // (among what waits it is not rendered: engine.js, renderBound)
    return marked(r.n, w, use(InChild) === 2 ? null : h(reader(type) as never, r.props));
  };
  // ...between its two comments, and where the browser draws it
  const marked = (n: number, w: Where, drawn: unknown) => {
    // every Suspense of the server's around it holds a boundary now: its fallback is sent
    for (let region = use(Regions) as Region | null; region; region = region.up) region.has = true;
    if (w.e) {
      // (drawn inline by the browser, where its nodes are: "i" is all the record says of its place)
      places.set(n, "i");
      return around("c" + n, drawn);
    }
    // the third of four: where the browser is told it stands. (The second asks React what it gave there)
    placed(n, w, 4, 2);
    return h(React.Fragment, null, mark("c" + n + token), w.a ? h(Probe, { a: [...w.a, 4, 1] }) : null, drawn, mark("/c" + n + token));
  };

  // What stands in for a component: itself for what is not one. A client component of the page becomes the
  // boundary around it; a server component is called as it would be, and what it returns is read
  const stood = new WeakMap<object, unknown>();
  const named = <T extends object>(stand: T, type: unknown): T => {
    const of = type as { displayName?: unknown; name?: unknown };
    const name = typeof of.displayName === "string" && of.displayName ? of.displayName : typeof of.name === "string" ? of.name : "";
    if (name) Object.defineProperty(stand, "name", { value: name, configurable: true });
    return stand;
  };
  const standIn = (type: unknown): unknown => {
    if (type === null || (typeof type !== "function" && typeof type !== "object")) return type;
    const known = stood.get(type);
    if (known !== undefined) return known;
    let stand: unknown = type;
    if (whole(type)) {
      // as it is
    } else if ((type as { $$typeof?: symbol }).$$typeof === CONSUMER) {
      // a component in its place, which can ask where it stands as the function React would call cannot
      const context = (type as unknown as { _context: unknown })._context;
      stand = ({ children }: { children: (value: unknown) => unknown }) => {
        const w = use(At) as Where;
        return rewrite(children(use(context)), w, w);
      };
    } else if (type === OnlyIfDrawn) {
      // (one that stood directly in a prop of a client component never comes here: crossProps took it)
      stand = ({ children }: { children?: unknown }) => {
        const child = use(InChild);
        if (!child) throw new BoundaryGuardError();
        const w = use(At) as Where;
        return child === 2 ? null : rewrite(children, w, w);
      };
    } else if (layers.has(type)) {
      stand = named((props: unknown) => bound(type, props), type);
    } else if (typeof type === "function") {
      if ((type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
        // (a class cannot ask where it stands: a component around it does, and the class is one made for
        // that place)
        const Base = type as new (...args: unknown[]) => { render(): unknown };
        stand = named((props: unknown) => {
          const w = use(At) as Where;
          return h(
            named(
              class extends Base {
                render() {
                  return rewrite(super.render(), w, w);
                }
              },
              type,
            ),
            props,
          );
        }, type);
      } else {
        const fn = type as (props: unknown, second?: unknown) => unknown;
        stand = named((props: unknown, second?: unknown) => {
          const w = use(At) as Where;
          // a component that calls useId is one step more for what it draws: seen by listening to the hooks it
          // is given, for the length of its call
          const H = internals?.H as Record<string, unknown> | null | undefined;
          let ided = false;
          if (H && internals && typeof H.useId === "function") {
            internals.H = new Proxy(H, {
              get(target, key, receiver) {
                if (key === "useId") ided = true;
                return Reflect.get(target, key, receiver);
              },
            });
          }
          let out: unknown;
          try {
            out = fn(props, second);
          } finally {
            if (H && internals) internals.H = H;
          }
          return rewrite(out, ided ? step(w, 1, 0) : w, w);
        }, type);
      }
    } else {
      const of = type as { $$typeof?: symbol; type?: unknown; render?: (props: unknown, ref: unknown) => unknown; _payload?: unknown; _init?: (payload: unknown) => unknown };
      if (of.$$typeof === MEMO) stand = standIn(of.type);
      else if (of.$$typeof === FORWARD_REF && typeof of.render === "function") {
        const drawn = of.render;
        stand = React.forwardRef(
          named((props: unknown, ref: unknown) => {
            const w = use(At) as Where;
            return rewrite(drawn(props, ref), w, w) as never;
          }, drawn),
        );
      } else if (of.$$typeof === LAZY && typeof of._init === "function") {
        // (while it loads, _init throws what it waits for, as React expects of it)
        stand = { $$typeof: LAZY, _payload: of, _init: (lazy: typeof of) => standIn(lazy._init!(lazy._payload)) };
      }
    }
    stood.set(type, stand);
    return stand;
  };

  const waited = new WeakMap<object, unknown>();
  // What a server component returned, with every component in it stood in for. An element whose type is a
  // component keeps its props as they are: they are that component's to read, and what it returns of them is read
  // when it is rendered
  // `w`: where the node stands; `w0`: what a component rendered here would read of At - where they differ, a
  // component is told its place by a provider around it
  function rewrite(node: unknown, w: Where, w0: Where | undefined): unknown {
    if (node === null || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      let out: unknown[] | null = null;
      for (let i = 0; i < node.length; i++) {
        const one = node[i];
        const next = one === null || typeof one !== "object" ? one : rewrite(one, step(w, node.length, i), w0);
        if (next !== node[i]) (out ??= node.slice())[i] = next;
      }
      return out ?? node;
    }
    const el = node as Element;
    if (el.$$typeof !== ELEMENT) {
      if (typeof (node as { then?: unknown }).then === "function") {
        // a promise of a node: the same promise for the same one, as React asks of what it waits for
        let later = waited.get(node);
        if (!later) waited.set(node, (later = (node as Promise<unknown>).then((value) => rewrite(value, w, w0))));
        return later;
      }
      const of = (node as { $$typeof?: symbol }).$$typeof;
      if (of === LAZY || of === CONTEXT) return w === w0 ? h(Holds, { node }) : h(At, { value: w }, h(Holds, { node }));
      if (typeof (node as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function") return rewrite(Array.from(node as Iterable<unknown>), w, w0);
      return node;
    }
    const type = el.type;
    let next: Element;
    const kind = typeof type === "object" && type !== null ? (type as { $$typeof?: symbol }).$$typeof : undefined;
    if (type === SUSPENSE) {
      // in the browser's tree too: its number before it, what it holds a slot of that tree, its fallback kept
      let region = regionOf.get(el);
      if (!region) {
        regionOf.set(el, (region = { n: layers.place(), k: slotNumber++, fallback: el.props.fallback, has: false, up: null, cs: null, vs: [], at: "html" }));
        regions.push(region);
        // the Suspense itself is the second of three; what it holds, the second of three again, is a slot of the
        // browser's tree, where the steps are counted anew
        placed(region.n, w, 3, 1);
      }
      const inner: Where = { r: [], a: w.a && [...w.a, 3, 1, 3, 1], h: "s" + region.k };
      // (what a Suspense that failed shows for good is its fallback: written as what it holds, as engine.js does)
      const fallback = el.props.fallback == null ? el.props.fallback : h(React.Fragment, null, mark("s" + region.k + token), rewrite(el.props.fallback, { r: null, a: null, f: region }, w0), mark("/s" + region.k + token));
      next = h(
        React.Fragment,
        el.key === null ? null : { key: el.key },
        mark("r" + region.n + token),
        h(React.Suspense, fallback === undefined ? null : { fallback }, mark("s" + region.k + token), h(Held, { r: region }, rewrite(el.props.children, inner, w0)), mark("/s" + region.k + token)),
        mark("/r" + region.n + token),
      ) as Element;
    } else if (type === STRICT_MODE || (type === PageHolder && layers.page)) {
      // (the page's holder is in the browser's tree as a StrictMode of the server is: boundaries.ts, PageHolder)
      const strict = type === STRICT_MODE;
      let n = strictOf.get(el);
      if (n === undefined) {
        strictOf.set(el, (n = strict ? layers.place() : layers.page!(type)!));
        placed(n, w, 3, 1);
      }
      next = h(React.Fragment, el.key === null ? null : { key: el.key }, mark((strict ? "m" : "p") + n + token), h(strict ? React.StrictMode : React.Fragment, null, rewrite(el.props.children, { r: [], a: w.a && [...w.a, 3, 1], h: (strict ? "m" : "p") + n }, w0)), mark("/" + (strict ? "m" : "p") + n + token)) as Element;
    } else if (typeof type === "string" || typeof type === "symbol" || kind === CONTEXT || kind === CONSUMER) {
      // an element, a fragment, a Suspense, a provider: what it holds
      if (kind === CONTEXT) provided.add(type);
      const props = el.props;
      if (kind === CONSUMER && typeof props.children === "function") {
        next = h(standIn(type), el.key === null ? props : { ...props, key: el.key }) as Element;
        if (w !== w0) next = h(At, el.key === null ? { value: w } : { value: w, key: el.key }, next) as Element;
        return next;
      }
      // (a development server is told of a nesting a parser will move, of the elements one component wrote:
      // nesting.ts. React's own check is its browser build's, which never draws what a server component wrote)
      const nest = typeof type === "string" ? layers.nest : undefined;
      if (nest) nest(type as string, props, true);
      let children;
      try {
        children = rewrite(props.children, w, w0);
      } finally {
        if (nest) nest(type as string, props, false);
      }
      const fallback = props.fallback === undefined ? undefined : rewrite(props.fallback, { r: null, a: null }, w0);
      const raw = typeof type === "string" && bare(type, props) !== props;
      if (children === props.children && fallback === props.fallback && !raw) return node;
      next = children === props.children && fallback === props.fallback ? el : (h(type, { ...props, ...(el.key === null ? {} : { key: el.key }), children, ...(fallback === undefined ? {} : { fallback }) }) as Element);
      if (raw) {
        next = h(Raw, el.key === null ? { el: next } : { el: next, key: el.key }) as Element;
        if (w !== w0) next = h(At, el.key === null ? { value: w } : { value: w, key: el.key }, next) as Element;
      }
      if (type === "svg" || type === "math" || type === "foreignObject") next = h(In, el.key === null ? { value: inside(type, "") } : { value: inside(type, ""), key: el.key }, next) as Element;
    } else {
      const stand = standIn(type);
      if (stand === type) return node;
      next = h(stand, el.key === null || w !== w0 ? el.props : { ...el.props, key: el.key }) as Element;
      // told where it stands, when that is not where the component that drew it stands
      if (w !== w0) next = h(At, el.key === null ? { value: w } : { value: w, key: el.key }, next) as Element;
    }
    // (React's development build asks every element in a list for a key once, and remembers on the element that
    // it asked: what stands in for an element was asked when that one was)
    if (next._store && el._store) next._store.validated = el._store.validated;
    return next;
  }
  const body = <T extends ReadableStream<Uint8Array>>(rendered: T): T => {
    // WHAT IS DRAWN IS WHAT THE FINISHED DOCUMENT HOLDS: the numbers of its markers, as they were written, and the
    // slots with the fallbacks they stand in. A slot in a fallback that was replaced (gone) is not in the document
    const written = new Set<number>();
    const held = new Map<number, string[]>();
    const gone = new Set<string>();
    // (how many fallbacks each Suspense of the server's stands in)
    const outer = new Map<number, number>();
    // (boundaries in the fallback of a client component's own Suspense: React may have taken it away)
    const passing = new Map<number, string[]>();
    const swap = () =>
      swapMarkers(
        layers.token,
        (kind, n, waits) => {
          if (kind === "r") outer.set(n, waits.length);
          if (kind === "s") return void ((held.get(n) ?? waits).length >= waits.length && held.set(n, waits));
          written.add(n);
          if (kind === "c" && waits.length) passing.set(n, waits);
        },
        (id) => void gone.add(id),
      );
    const inDocument = (k: number) => held.has(k) && !held.get(k)!.some((id) => gone.has(id));
    // WHAT WAITS - the server children nothing drew, and the fallbacks of the server's Suspenses that hold a boundary -
    // each rendered apart and whole, here and nowhere else, and written at the end of the page (engine.js, WHAT WAITS:
    // the same three rules). Rendering one may give more of either
    const undrawn = async (): Promise<string> => {
      let html = "";
      // (`at`: what they are elements of where their names do not say it. The document's end, where they are written,
      // is HTML: elements of SVG's or MathML's are rendered in the one <svg> or <math> that makes them so - which
      // React then knows too - and the template says so, ssr-string/drawing.js. Where only a component stands there
      // and what it drew says otherwise, the wrapper is put or taken away after)
      const apart = async (node: unknown, cs: unknown[], vs: unknown[], prefix: string, at: string, says: string): Promise<string> => {
        const part = swap();
        const named = drawingOf(node, at);
        const guess = named || at;
        const un = { kind: named as string };
        const drawn = h(In, { value: un }, h(InChild, { value: 2 }, rewrite(node, APART, APART)));
        let text: string;
        try {
          text = await render(cs.reduce((inside, context, i) => h(context, { value: vs[i] }, inside), guess === "html" ? drawn : h(guess, null, drawn)), prefix);
        } catch {
          // (its error is its own: `render` told the page's onError, and what waits here is a template that says so)
          return kept(says, "!").join("");
        }
        let before = "";
        if (guess !== "html") {
          // (what React writes before what it renders - the preload of an image - stays outside)
          const from = text.indexOf(`<${guess}>`);
          before = text.slice(0, from);
          text = text.slice(from + guess.length + 2, -guess.length - 3);
        }
        un.kind ||= drawnAs(text, at) || at;
        text = part.push(text) + part.end();
        // (a fallback that draws nothing is none; children that draw nothing are said all the same)
        if (!text && says[1] === "f") return "";
        const [open, close] = kept(says, un.kind);
        return before + open + text + close;
      };
      for (let i = 0, j = 0; i < given.length || j < regions.length; ) {
        for (; i < given.length; i++) {
          const { n, type, slots, cs, vs, at } = given[i]!;
          if (!written.has(n)) continue;
          let sent = false;
          for (const s of slots) {
            // (g: sent only where it is drawn)
            if (s.gone || s.g || inDocument(s.k)) continue;
            sent = true;
            html += await apart(s.node, cs, vs, `u${s.k}`, s.d || known(at), `~l${s.k}${token}`);
          }
          if (sent) layers.undrawn(type);
        }
        for (; j < regions.length; j++) {
          const region = regions[j]!;
          // (a slot deeper than its Suspense is that one's fallback, and shown already)
          if (!region.has || region.fallback == null || !inDocument(region.k) || held.get(region.k)!.length > outer.get(region.n)!) continue;
          html += await apart(region.fallback, region.cs ?? [], region.vs, `f${region.n}`, known(region.at), `~f${region.n}${token}`);
        }
      }
      return html;
    };
    const reader = rendered.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const main = swap();
    const out = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          for (;;) {
            const step = await reader.read();
            if (step.done) {
              const tail = main.push(decoder.decode()) + main.end() + (await undrawn());
              // what was recorded and is not in the document is not sent: it went with a Suspense that failed, or with
              // the fallback of a Suspense of the server's when what that waited for came
              const passed = (n: number) => { const of = lost.get(n); return of !== undefined && held.has(of.k) && (passing.get(n) ?? []).some((id) => gone.has(id)); };
              layers.written((n) => written.has(n) && !passed(n));
              // (one in the fallback of a Suspense of a client component's own: React's word alone says it is gone, so
              // its record is sent, and says that its place may be nowhere)
              for (const [n, waits] of passing) {
                const record = records[n];
                if (!Array.isArray(record) || !waits.some((id) => gone.has(id))) continue;
                while (record.length < 5) record.push(0);
                record[5] = 1;
              }
              // hydrated only if every place in what was written is known, and React's ids are the ones computed:
              // otherwise no record says a place, and the browser renders the boundaries anew
              let sure = !astray;
              for (const n of lost.keys()) if (written.has(n) && !passed(n)) sure = false;
              if (sure) {
                // (the fifth of a boundary's record; all there is of the record of a Suspense or a StrictMode)
                for (const [n, said] of places) {
                  const record = records[n];
                  if (Array.isArray(record)) {
                    while (record.length < 4) record.push(0);
                    record[4] = said;
                  } else if (written.has(n)) records[n] = said;
                }
              }
              if (tail) controller.enqueue(encoder.encode(tail));
              controller.close();
              return;
            }
            const text = main.push(decoder.decode(step.value, { stream: true }));
            if (text) {
              controller.enqueue(encoder.encode(text));
              return;
            }
          }
        } catch (error) {
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    // (allReady and whatever else the renderer hung on its stream)
    return Object.assign(out, { ...(rendered as unknown as Record<string, unknown>) }) as unknown as T;
  };

  return { element: h(At, { value: MAIN }, rewrite(element, MAIN, MAIN)), body };
}

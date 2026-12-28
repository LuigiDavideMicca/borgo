// "use client" boundaries of a server page when react-dom/server renders it: under `borgo dev`, with
// BORGO_SSR=react, while borgo's renderer loads, and on a route that renderer handed back. react-dom/server knows
// nothing of boundaries, so the tree it is given is not the page's own: every server component is stood in for by
// one that calls it and reads what it returns, and a client component of the page's table by one that records it
// through the same crossProps and the same records as the renderer, and writes the same markers around it.
//
// What comes out is the document the renderer writes, with two differences the browser is told about:
//   - a boundary's marker is <!--~c<n>.<token>--> and not ~b: React rendered the page as a tree of its own, so
//     the ids useId gave inside a boundary are the ones of ITS PLACE IN THAT TREE, and not of its number. The
//     browser hydrates such a document all the same, because it is told the place (WHERE, below): each record
//     carries the forks React passed on its way to the boundary, and the browser's runtime draws the boundary
//     under the same forks, where useId gives what the HTML has. Only where a place is not known - a boundary
//     in the fallback of a Suspense of the server's that FAILED, which stays in the page, or when React's ids
//     are not what this file computes - the records carry none, and the runtime renders every boundary of the
//     document anew, each in the commit that takes the server's nodes away, as every such document was before;
//   - server children no client component drew stand at the end of the page and not after their boundary: only
//     when everything else is rendered is it known which were not drawn.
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
import { drawingOf, drawnAs, inside, kept, within } from "./ssr-string/drawing.js";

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
// `met(kind, number)` hears every marker that opens. What is held back between two pieces is a marker cut in two,
// never more than one marker's length; and the end of a marker is looked for within that length of its beginning,
// so text made of beginnings costs its own length and not its square
export function swapMarkers(token: string, met: (kind: string, n: number) => void = () => {}) {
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
      if (!said[1]) met(said[2], Number(said[3]));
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
      met(m[1], Number(m[2]));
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
  const ours = new RegExp(`<!--~(/?)([csrmp])(\\d+)\\.${token}-->`, "g");
  let clean = 0;
  const bare = (text: string): string => {
    let written = "";
    let at = 0;
    for (const m of text.matchAll(ours)) {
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
type Where = { r: number[] | null; a: number[] | null; f?: { k: number }; e?: boolean; h?: string };
const step = (w: Where, total: number, index: number): Where => ({ r: w.r && [...w.r, total, index], a: w.a && [...w.a, total, index], e: w.e, h: w.h });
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
type Slot = { k: number; node: unknown; g: boolean; r: boolean; b?: boolean; t?: string[]; d?: string };
// a Suspense a server component wrote: its number, the number of the slot that is what it holds, its fallback,
// whether a boundary stands in it, the one around it, and the contexts' values at its place
type Region = { n: number; k: number; fallback: unknown; has: boolean; up: Region | null; cs: unknown[] | null; vs: unknown[]; at: string };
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
  // whether what is rendered is a server child of a client component, and whether the component drew it (1) or
  // it is on its way into a template (2): a guard among the children - <OnlyIfDrawn> beside a sibling, in a list,
  // under an element or a server component - holds what is rendered in the first, and neither rendered nor sent in
  // the second. Outside every such child (0) it guards nothing, and that is said
  const InChild = React.createContext(0);
  const Drawn = ({ children }: { children?: unknown }) => h(InChild, { value: use(InChild) === 2 ? 2 : 1 }, children as never);
  // What a place is one of - HTML, SVG, MathML: told by a provider around every <svg>, <math> and <foreignObject> a
  // component of the page's stands in. (An <svg> a client component draws itself is not seen here: there the names of
  // the children say it, or the described elements around them)
  const In = React.createContext("html");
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
  const given: { type: unknown; slots: Slot[]; cs: unknown[]; vs: unknown[]; at: string }[] = [];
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
      r.at = use(In) as string;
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
    const apart: Where = { ...APART, h: "s" + s.k };
    const told = (held: unknown) => (s.d ? h(In, { value: s.d }, held) : held);
    try {
      if (s.b) return around("s" + s.k, h(Drawn, null, told(h(At, { value: INSIDE }, rewrite(s.node, INSIDE, INSIDE)))));
      return h(React.Fragment, null, mark("s" + s.k + token), h(Drawn, null, told(h(At, { value: apart }, rewrite(s.node, apart, apart)))), mark("/s" + s.k + token));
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
    const slots: Slot[] = [];
    const slot = (node: unknown, guarded?: boolean): [number, unknown] => {
      const s: Slot = { k: slotNumber++, node, g: guarded === true, r: false, t: layers.nest && layers.nest.open() };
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
    // every Suspense of the server's around it holds a boundary now: its fallback is sent
    for (let region = use(Regions) as Region | null; region; region = region.up) region.has = true;
    // (r.own: it may be given server children later, while it renders - when it looks inside a child)
    if (slots.length || r.own) {
      const cs = [...provided];
      given.push({ type, slots, cs, vs: cs.map(use), at: use(In) as string });
    }
    if (w.e) {
      // (drawn inline by the browser, where its nodes are: "i" is all the record says of its place)
      places.set(r.n, "i");
      return around("c" + r.n, h(reader(type) as never, r.props));
    }
    // the third of four: where the browser is told it stands. (The second asks React what it gave there)
    placed(r.n, w, 4, 2);
    return h(React.Fragment, null, mark("c" + r.n + token), w.a ? h(Probe, { a: [...w.a, 4, 1] }) : null, h(reader(type) as never, r.props), mark("/c" + r.n + token));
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
      const fallback = el.props.fallback === undefined ? undefined : rewrite(el.props.fallback, { r: null, a: null, f: region }, w0);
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
      if (children === props.children && fallback === props.fallback) return node;
      next = h(type, { ...props, ...(el.key === null ? {} : { key: el.key }), children, ...(fallback === undefined ? {} : { fallback }) }) as Element;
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
    const written = new Set<number>();
    // ...and the slots that are in what was written: what a Suspense of the server's held, where it did not fail
    const held = new Set<number>();
    const swap = () => swapMarkers(layers.token, (kind, n) => void (kind === "c" || kind === "r" || kind === "m" || kind === "p" ? written.add(n) : kind === "s" && held.add(n)));
    // the server children nothing drew, and the fallbacks of the server's Suspenses that hold a boundary, each
    // rendered apart and whole; rendering one may give more of either
    const undrawn = async (): Promise<string> => {
      let html = "";
      // (`at`: what they are elements of where their names do not say it. The document's end, where they are written,
      // is HTML: elements of SVG's or MathML's are rendered in the one <svg> or <math> that makes them so - which
      // React then knows too - and the template says so, ssr-string/drawing.js. Where only a component stands there
      // and what it drew says otherwise, the wrapper is put or taken away after)
      const apart = async (node: unknown, cs: unknown[], vs: unknown[], prefix: string, at: string, says: string) => {
        const part = swap();
        const named = drawingOf(node, at);
        const guess = named || at;
        const drawn = h(In, { value: guess }, h(InChild, { value: 2 }, rewrite(node, APART, APART)));
        let text = part.push(await render(cs.reduce((inside, context, i) => h(context, { value: vs[i] }, inside), guess === "html" ? drawn : h(guess, null, drawn)), prefix)) + part.end();
        let before = "";
        if (guess !== "html") {
          // (what React writes before what it renders - the preload of an image - stays outside)
          const from = text.indexOf(`<${guess}>`);
          before = text.slice(0, from);
          text = text.slice(from + guess.length + 2, -guess.length - 3);
        }
        // (a fallback that draws nothing is none; children that draw nothing are said all the same)
        if (!text && says[1] === "f") return "";
        const [open, close] = kept(says, "html", named || drawnAs(text, at) || at);
        return before + open + within(text, says) + close;
      };
      for (let i = 0, j = 0; i < given.length || j < regions.length; ) {
        for (; i < given.length; i++) {
          const { type, slots, cs, vs, at } = given[i]!;
          let sent = false;
          for (const s of slots) {
            if (s.r) continue;
            s.r = true;
            // sent only where it is drawn (<OnlyIfDrawn>): not rendered at all
            if (s.g) continue;
            sent = true;
            html += await apart(s.node, cs, vs, `u${s.k}`, s.d || at, `~l${s.k}${token}`);
          }
          if (sent) layers.undrawn(type);
        }
        for (; j < regions.length; j++) {
          const region = regions[j]!;
          if (!region.has || region.fallback == null || !held.has(region.k)) continue;
          html += await apart(region.fallback, region.cs ?? [], region.vs, `f${region.n}`, region.at, `~f${region.n}${token}`);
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
              // what was recorded and is not in what was written went with a Suspense that failed: not sent
              for (let n = 1; n < records.length; n++) if (!written.has(n)) records[n] = 0;
              // hydrated only if every place in what was written is known, and React's ids are the ones computed:
              // otherwise no record says a place, and the browser renders the boundaries anew
              let sure = !astray;
              for (const [n, fallback] of lost) if (written.has(n) && !(fallback && held.has(fallback.k))) sure = false;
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

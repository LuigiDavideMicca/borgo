// The browser half of a server page's "use client" boundaries (BORGO_ENGINE=2). Its text is written into the
// entry of each such page by the build (boundaries.ts, boundaryEntrySource), followed by that page's client
// modules and one call of boot(): no module of its own, no request of its own.
//
// The server wrote, around each client component it rendered, <!--~b<n>.<token>--> ... <!--~/--> (<!--~c when the
// boundary is to be rendered anew and not hydrated: mount), and in one script
// self.__b = [token, [reference, props, slots] ...], the n-th for boundary n. The token is of this render and on
// every marker that opens (b, s, l): a comment the app's own HTML holds does not have it, and is no marker.
// Each boundary is hydrated as a React root of its own, on an object that stands for "the nodes between its two
// comments"; the HTML between boundaries is never described to React. A server child the component was given (a
// slot) is where the server wrote it, <!--~s<k>--> ... <!--~/-->, or, when the component did not draw it, after
// the boundary in <!--~l<k>--><template>: React is told of its nodes one by one and never looks inside them.
//
// A boundary inside a slot is a root of its own too, and the root around it mounts it: where its component draws
// the slot it leaves a component that draws nothing (Nest), which reads every context provided above that place
// and hands the inner root the same providers with the same values, now and whenever one changes. So a provider
// in a client component reaches the client components among its server children, as it would in one tree.
// Where the inner boundary stands directly among the slot's nodes, its own nodes must belong to its root alone -
// two roots on one node write over each other's marks on it, and the outer one erases them when it lets the node
// go - so the outer root is shown them as a Suspense boundary that never finishes hydrating: React keeps the
// nodes of such a boundary as they are and makes nothing for them.
//
// What it reads of React beyond its documented surface: what a root reads of its container (nodeType, tagName,
// nodeName, namespaceURI, ownerDocument, parentNode, firstChild, textContent, appendChild, insertBefore,
// removeChild, addEventListener), and, to find the providers above a slot, the fiber of a class component
// (_reactInternals), its parents (return) and which of them provide a context (tag 10, whose type is the
// context): react-dom 19.3.1, held by test/boundaries-dom.test.ts.
import { Component, Suspense, createElement as h, use, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";

const EMPTY = { __html: "" };
const heard = {};
const slots = {};
let table, wrap;

// the container of a root: the nodes between s and e
function box(s, e) {
  // (scan may have put a "$" after s and a "/$" before e, for the root around this one: the nodes are between
  // those, and React takes a "$" at the top of a root for a boundary of its own)
  const end = () => (e.previousSibling.data === "/$" ? e.previousSibling : e);
  const f = {
    nodeType: 1,
    ownerDocument: document,
    L: {},
    get parentNode() { return e.parentNode; },
    // (never a name whose element React clears by walking its siblings to the end)
    get tagName() { const name = e.parentNode.nodeName; return /^(HTML|HEAD|BODY)$/.test(name) ? "DIV" : name; },
    get nodeName() { return f.tagName; },
    get namespaceURI() { return e.parentNode.namespaceURI; },
    get firstChild() { let n = s.nextSibling; if (n.data === "$") n = n.nextSibling; return n === end() ? null : n; },
    // what React does to a container before it renders the root from nothing
    set textContent(_) { for (let n; (n = f.firstChild); ) n.remove(); },
    appendChild(n) { n.$f = f; return e.parentNode.insertBefore(n, end()); },
    insertBefore(n, before) { n.$f = f; return e.parentNode.insertBefore(n, before); },
    removeChild(n) { return n.parentNode.removeChild(n); },
    // every root asks for the same listeners: one real listener per event, on the document, finds the roots
    // an event is inside by its nodes - the innermost first as it bubbles, the outermost first as it is captured
    addEventListener(type, listener, options) {
      const capture = options === true || !!(options && options.capture);
      const key = type + (capture ? 1 : 0);
      f.L[key] = listener;
      heard[key] ||= (document.addEventListener(type, (event) => {
        const roots = [];
        for (let n = event.target; n; n = n.parentNode) if (n.$f && !roots.includes(n.$f)) roots.push(n.$f);
        if (capture) roots.reverse();
        for (const root of roots) {
          if (event.cancelBubble) break;
          root.L[key]?.(event);
        }
      }, options), 1);
    },
    removeEventListener() {},
  };
  for (let n = s.nextSibling; n !== e; n = n.nextSibling) n.$f = f;
  return f;
}

const never = { then() {} };
function Never() {
  throw never;
}
// what a root is shown in place of the nodes of a root inside it: a boundary that never finishes hydrating
const kept = h(Suspense, null, h(Never));
const idle = () => () => {};

// a server child, where the client component draws it
function Slot({ k }) {
  const m = slots[k] || (slots[k] = { n: [], b: [] });
  // 1 while React takes the server's nodes as they are, 0 when it makes the nodes itself: a root or a Suspense
  // whose hydration failed is rendered again from nothing, and the server's nodes are then moved, not described
  const hydrating = useSyncExternalStore(idle, () => 0, () => 1);
  const [adopted] = useState(() => {
    if (m.t) {
      // not drawn by the server: its nodes wait in a template, and are put in place when it is shown
      scan(m.t.content, m);
      m.n = [document.createComment(""), ...m.t.content.childNodes, document.createComment("")];
      m.t = 0;
    }
    // shown later, or again, or by a render that is not a hydration
    if (m.h || !hydrating || !m.n[0]?.isConnected) { m.h = 1; return; }
    m.h = 1;
    const out = [];
    for (let i = 0, deep = 0; i < m.n.length; i++) {
      const n = m.n[i];
      if (n.nodeType === 8) {
        // a boundary of its own stands here (scan wrote the two comments): not this root's nodes
        if (n.data[0] === "$" && !deep++) out.push(h(Nest, { key: i, s: n.previousSibling, d: 1 }));
        else if (n.data === "/$") deep--;
      } else if (!deep) {
        if (n.nodeType !== 1) out.push(n.data);
        else {
          const tag = n.localName;
          const p = { key: i, suppressHydrationWarning: true };
          if (tag === "input") { p.defaultValue = n.getAttribute("value") ?? undefined; p.defaultChecked = n.defaultChecked; }
          else if (tag === "textarea") p.defaultValue = n.defaultValue;
          else if (n.firstChild) p.dangerouslySetInnerHTML = EMPTY;
          // where it stands, never lifted into the head
          if (tag === "title" || tag === "meta") p.itemProp = "";
          out.push(h(tag, p));
        }
      }
    }
    return out;
  });
  // when it is taken away: the nodes that stand between its two comments NOW - a root inside it may have put
  // others in place of the ones the server wrote - are what is shown the next time
  useLayoutEffect(() => () => {
    const n = [];
    for (let x = m.n[0]; x; x = x === m.n[m.n.length - 1] ? 0 : x.nextSibling) n.push(x);
    m.n = n;
  }, []);
  // the same nodes, in front of one marker React owns; then the boundaries among them that have no place of
  // their own above, each mounted from here
  return [adopted || h("template", { key: 0, ref: (t) => { if (t) t.before(...m.n); else for (const n of m.n) n.remove(); } }), m.b.map((s) => (adopted && s.$d ? null : h(Nest, { key: s.$k, s })))];
}

// Where a slot is drawn, for each boundary in it: the contexts provided above this place, the nearest first
class Nest extends Component {
  render() {
    const cs = [];
    for (let f = this._reactInternals; f; f = f.return) if (f.tag === 10 && !cs.includes(f.type)) cs.push(f.type);
    return h(Inner, { ...this.props, cs });
  }
}
// ...and the root of that boundary, given them: hydrated once the root around it has its nodes, and rendered again,
// in the same commit, when a value changes. Where the boundary stands directly among this root's nodes (d), this
// is also what keeps them: reading every context above is what stops React, when one of them changes, from
// looking below for readers - it would find the boundary that never hydrates, and render it from nothing
function Inner({ s, cs, d }) {
  const vs = cs.map(use);
  useLayoutEffect(() => {
    // one boundary that cannot be mounted costs that boundary
    try {
      const el = (s.$l ||= element(s)) && cs.reduce((el, c, i) => h(c, { value: vs[i] }, el), s.$l);
      if (s.$r) s.$r.render(el);
      else if (el) s.$r = mount(s, el);
    } catch (x) { console.error(x); }
    // (not at every render: a root that is told to render before it has hydrated starts over from nothing)
  }, vs);
  return d && kept;
}

// The root of a boundary. Two kinds are rendered and not hydrated - React takes the server's nodes away in the
// commit that puts its own in, so nothing is seen of it: one that waited in a template (what the server drew of
// it was drawn under the values its providers had then, and they may be others by the time it is shown), and
// one react-dom/server rendered as part of the whole page (<!--~c: its ids are that render's, not its own)
function mount(s, el) {
  const b = box(s, s.$e);
  const o = { identifierPrefix: s.$k };
  if (!s.$c) return hydrateRoot(b, el, o);
  const root = createRoot(b, o);
  root.render(el);
  return root;
}

// what the server recorded of the boundary a marker opens, as an element; nothing for a marker without a record
function element(s) {
  const n = s.$k;
  // a number and nothing else, whatever wrote the marker: never a property of the list
  const record = /^\d+$/.test(n) && self.__b[n];
  if (!Array.isArray(record)) return;
  const ref = record[0];
  const props = record[1] || {};
  for (const [k, ...path] of record[2] || []) {
    let o = props;
    while (path.length > 1) o = o[path.shift()];
    o[path[0]] = h(Slot, { key: k, k });
  }
  return wrap(h(ref.pop ? table[ref[0]][ref[1]] : table[ref], props));
}

// The markers under `root`, in the order of the document. Every slot is remembered, with the boundaries that stand
// in it; a boundary in no slot is hydrated - or, under the template of slot `m`, left to that slot
function scan(root, m) {
  const walker = document.createTreeWalker(root, 128);
  const open = [];
  if (m) m.b = [];
  for (let c; (c = walker.nextNode()); ) {
    const d = c.data;
    if (d[0] !== "~") continue;
    // what was opened under a parent this comment is not in is over (its closing comment was moved by a parser)
    while (open.length && !open[open.length - 1].parentNode.contains(c)) open.pop();
    if (d[1] !== "/") {
      const [k, t] = d.slice(2).split(".");
      if (!t || t !== (self.__b || 0)[0]) continue;
      c.$k = k;
      c.$c = m || d[1] === "c";
      if (d[1] === "l") slots[k] ||= { t: c.nextSibling };
      else open.push(c);
    } else {
      // the server writes the two comments of a pair under one parent: any other closing comment closes nothing
      const s = open[open.length - 1];
      if (!s || s.parentNode !== c.parentNode) continue;
      open.pop();
      if (s.data[1] === "s") {
        const n = [];
        for (let x = s; x !== c; x = x.nextSibling) n.push(x);
        n.push(c);
        slots[s.$k] ||= { n, b: s.$b || [] };
      } else if (!s.$e) {
        s.$e = c;
        const o = open[open.length - 1];
        if (o) {
          // in a slot: that slot's to mount. Directly among its nodes: marked for the root around it, before
          // that root reads them
          (o.$b ||= []).push(s);
          if (o.parentNode === s.parentNode) { s.$d = 1; s.after(document.createComment("$")); c.before(document.createComment("/$")); }
        } else if (m) m.b.push(s);
        else {
          // one boundary that cannot be mounted costs that boundary
          try {
            const el = element(s);
            if (el) mount(s, el);
          } catch (x) { console.error(x); }
        }
      }
    }
  }
}

export function boot(components, wrapped = (element) => element) {
  table = components;
  wrap = wrapped;
  scan(document);
}

// for a test that loads one document after another into one runtime; an entry has one document and never calls it
export function forget() {
  for (const k in slots) delete slots[k];
}

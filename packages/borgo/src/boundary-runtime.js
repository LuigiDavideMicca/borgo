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
// A boundary inside a slot is a root of its own too, and the root around it mounts it, with the contexts provided
// above its place. That part is boundary-nest.js, a file of its own that every page's entry shares and that is
// asked for only by a document in which a boundary stands among server children: scan finds that out before any
// root is mounted, and the roots of such a document are mounted when the file has come (the server, which knows it
// too, names the file in a modulepreload, so the two are fetched side by side). A document without one pays for
// the question and not for the answer.
//
// What it reads of React beyond its documented surface: what a root reads of its container (nodeType, tagName,
// nodeName, namespaceURI, ownerDocument, parentNode, firstChild, textContent, appendChild, insertBefore,
// removeChild, addEventListener): react-dom 19.3.1, held by test/boundaries-dom.test.ts. (boundary-nest.js reads
// more, and says what.)
import { Component, Suspense, createElement as h, use, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";

const EMPTY = { __html: "" };
const heard = {};
const slots = {};
// tops: the boundaries that stand in no slot. nested: one stands in a slot. nest: boundary-nest.js, once it has come
let table, wrap, tops, nested, nest;

// the container of a root: the nodes between s and e
function box(s, e) {
  const f = {
    nodeType: 1,
    ownerDocument: document,
    L: {},
    get parentNode() { return e.parentNode; },
    // (never a name whose element React clears by walking its siblings to the end)
    get tagName() { const name = e.parentNode.nodeName; return /^(HTML|HEAD|BODY)$/.test(name) ? "DIV" : name; },
    get nodeName() { return f.tagName; },
    get namespaceURI() { return e.parentNode.namespaceURI; },
    get firstChild() { const n = s.nextSibling; return n === e ? null : n; },
    // what React does to a container before it renders the root from nothing
    set textContent(_) { for (let n; (n = f.firstChild); ) n.remove(); },
    appendChild(n) { n.$f = f; return e.parentNode.insertBefore(n, e); },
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
// What a root is shown in place of nodes that are not its own to describe - a Suspense a server component drew
// among its server children, or a root inside it: a boundary that never finishes hydrating. React keeps the nodes
// of such a boundary as they are and makes nothing for them
// (one element, the same at every render: a new one would have React render the boundary, from nothing)
const kept = h(Suspense, null, h(Never));
const Kept = () => kept;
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
      m.n = [document.createComment(""), ...m.t.content.childNodes, document.createComment("")];
      // (i: an island among them was not in the document when the islands' entry looked for its own)
      m.t = 0;
      m.i = 1;
    }
    // shown later, or again, or by a render that is not a hydration
    if (m.h || !hydrating || !m.n[0]?.isConnected) { m.h = 1; return; }
    m.h = 1;
    const out = [];
    for (let i = 0, deep = 0; i < m.n.length; i++) {
      const n = m.n[i];
      if (n.nodeType === 8) {
        // from "$" to its "/$": a boundary of its own (boundary-nest.js wrote the two comments, after its marker),
        // mounted from here, or a Suspense of the server's. Not this root's nodes either way
        if (n.data[0] === "$" && !deep++) {
          const s = n.previousSibling;
          out.push(s && s.$d ? ((s.$p = 1), h(nest.N, { key: i, s, d: 1 })) : h(Kept, { key: i }));
        } else if (n.data === "/$") deep--;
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
  // when it is taken away, what stands between its two comments now is what is shown the next time (a root inside
  // it may have put other nodes in place of the server's)
  useLayoutEffect(() => () => nest && nest.left(m), []);
  // the same nodes, in front of one marker React owns; then the boundaries among them that have no place of
  // their own above, each mounted from here
  // (the first time what waited in a template is in the document, the islands' entry of the page, where an app has
  // islands, is asked to look for its own again: self.__bi, which that entry leaves - boundaries.ts,
  // islandsShownLater. In a try: an element of the app's own HTML with that id is what a browser answers by that
  // name while no entry has set it, and a call that throws here would take the root with it)
  return [adopted || h("template", { key: 0, ref: (t) => { if (t) { t.before(...m.n); if (m.i) try { m.i = self.__bi?.(); } catch {} } else for (const n of m.n) n.remove(); } }), nest ? m.b.map((s) => (adopted && s.$p ? null : h(nest.N, { key: s.$k, s }))) : null];
}

// The root of a boundary. Two kinds are rendered and not hydrated - React takes the server's nodes away in the
// commit that puts its own in, so nothing is seen of it: one that waited in a template (what the server drew of
// it was drawn under the values its providers had then, and they may be others by the time it is shown), and
// one react-dom/server rendered as part of the whole page (<!--~c: its ids are that render's, not its own)
function mount(s, el, from = s, to = s.$e) {
  const b = box(from, to);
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

// The markers under `root`, in the order of the document, and under the template of every slot the server did not
// see drawn (`m`: that slot). Every slot is remembered, with the boundaries that stand in it; a boundary in no slot
// is one of `tops`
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
      // a marker is a letter the server writes, a number, the render's token and nothing else: any other comment
      // is the app's own (the number is all digits, so never a name every object has: slots[k])
      const [, k, t] = /^~[bcsl](\d+)\.(.+)$/.exec(d) || "";
      if (!t || t !== (self.__b || 0)[0]) continue;
      c.$k = k;
      c.$c = m || d[1] === "c";
      if (d[1] === "l") {
        const t = c.nextSibling;
        if (!slots[k] && t && t.content) scan(t.content, (slots[k] = { t }));
      } else open.push(c);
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
        // in a slot: that slot's to mount, with what boundary-nest.js brings
        const o = open[open.length - 1];
        (o ? (o.$b ||= []) : m ? m.b : tops).push(s);
        if (o || m) nested = 1;
      }
    }
  }
}

export function boot(components, wrapped = (element) => element) {
  table = components;
  wrap = wrapped;
  tops = [];
  nested = 0;
  scan(document);
  const go = () => {
    for (const s of tops) {
      // one boundary that cannot be mounted costs that boundary
      try {
        const el = element(s);
        if (el) mount(s, el);
      } catch (x) { console.error(x); }
    }
  };
  // a file that did not come costs the boundaries among server children, which stay the server's markup
  if (nested) import("./boundary-nest.js").then((m) => { nest = m.nest(h, Component, use, useLayoutEffect, kept, mount, element, slots); }).catch(console.error).then(go);
  else go();
}

// for a test that loads one document after another into one runtime; an entry has one document and never calls it
export function forget() {
  for (const k in slots) delete slots[k];
  nest = undefined;
}
// ...and whether the last document asked for boundary-nest.js
export const asked = () => !!nested;

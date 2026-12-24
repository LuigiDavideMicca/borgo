// The browser half of a server page's "use client" boundaries (BORGO_ENGINE=2). Its text is written into the
// entry of each such page by the build (boundaries.ts, boundaryEntrySource), followed by that page's client
// modules and one call of boot(): no module of its own, no request of its own.
//
// The server wrote, around each client component it rendered, <!--~b<n>.<token>--> ... <!--~/-->, and in one script
// self.__b = [token, [reference, props, slots] ...], the n-th for boundary n. The token is of this render and on
// every marker that opens (b, s, l): a comment the app's own HTML holds does not have it, and is no marker. Each boundary is hydrated as a React root
// of its own, on an object that stands for "the nodes between its two comments"; the HTML between boundaries is
// never described to React. A server child the component was given (a slot) is where the server wrote it,
// <!--~s<k>--> ... <!--~/-->, or, when the component did not draw it, after the boundary in <!--~l<k>--><template>:
// React is told of its nodes one by one and never looks inside them. A boundary inside a slot is a root of its
// own too. Where it stands directly among the slot's nodes, its own nodes must belong to its root alone - two
// roots on one node write over each other's marks on it, and the outer one erases them when it lets the node go -
// so the outer root is shown them as a Suspense boundary that never finishes hydrating: React keeps the nodes of
// such a boundary as they are and makes nothing for them.
//
// What it reads of React beyond its documented surface is what a root reads of its container (nodeType, tagName,
// nodeName, namespaceURI, ownerDocument, parentNode, firstChild, textContent, appendChild, insertBefore,
// removeChild, addEventListener): react-dom 19.3.1, held by test/boundaries-dom.test.ts.
import { Suspense, createElement as h, useEffect, useState } from "react";
import { hydrateRoot } from "react-dom/client";

const EMPTY = { __html: "" };
const heard = {};
const slots = {};
let table, wrap;

// the container of a root: the nodes between s and e
function box(s, e) {
  const f = {
    nodeType: 1,
    ownerDocument: document,
    L: {},
    get parentNode() { return e.parentNode; },
    get tagName() { return e.parentNode.tagName; },
    get nodeName() { return e.parentNode.nodeName; },
    get namespaceURI() { return e.parentNode.namespaceURI; },
    // (past the comment scan may have put after s: React takes a "$" at the top of a root for a boundary of its own)
    get firstChild() { let n = s.nextSibling; if (n.data === "$") n = n.nextSibling; return n === e || n.data === "/$" ? null : n; },
    // what React does to a container whose hydration failed, before it renders the root anew
    set textContent(_) { while (s.nextSibling !== e) s.nextSibling.remove(); },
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

// a server child, where the client component draws it
function Slot({ k }) {
  const m = slots[k] || (slots[k] = { n: [] });
  // the first time, while its parent hydrates: the nodes the server wrote are taken as they are
  const [adopted] = useState(() => {
    if (m.n) return;
    if (m.t) {
      // not drawn by the server: its nodes wait in a template, and are put in place when it is shown
      m.n = [(m.s = document.createComment("")), ...m.t.content.childNodes, (m.e = document.createComment(""))];
      return;
    }
    m.n = [];
    for (let n = m.s; n !== m.e; n = n.nextSibling) m.n.push(n);
    m.n.push(m.e);
    const out = [];
    for (let i = 0, deep = 0; i < m.n.length; i++) {
      const n = m.n[i];
      if (n.nodeType === 8) {
        // a boundary of its own stands here (scan wrote the two comments): not this root's nodes
        if (n.data[0] === "$" && !deep++) out.push(h(Suspense, { key: i }, h(Never)));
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
  // the boundaries among nodes that were not in the document until now
  useEffect(() => { if (m.t) scan(m.s, m.e); }, []);
  // shown later, or again: the same nodes, in front of one marker React owns
  return adopted || h("template", { ref: (t) => { if (t) t.before(...m.n); else for (const n of m.n) n.remove(); } });
}

function mount(s, e) {
  const n = s.$k;
  // a number and nothing else, whatever wrote the marker: never a property of the list
  const record = /^\d+$/.test(n) && self.__b[n];
  if (!Array.isArray(record)) return;
  s.$r = 1;
  const ref = record[0];
  const props = record[1] || {};
  for (const [k, ...path] of record[2] || []) {
    let o = props;
    while (path.length > 1) o = o[path.shift()];
    o[path[0]] = h(Slot, { key: k, k });
  }
  hydrateRoot(box(s, e), wrap(h(ref.pop ? table[ref[0]][ref[1]] : table[ref], props)), { identifierPrefix: n });
}

// the markers after `from` and before `until`, in the order of the document: every slot is remembered and every
// boundary hydrated, whatever it is inside
function scan(from, until) {
  const walker = document.createTreeWalker(document, 128);
  const open = [];
  walker.currentNode = from;
  for (let c; (c = walker.nextNode()) && c !== until; ) {
    const d = c.data;
    if (d[0] !== "~") continue;
    if (d[1] !== "/") {
      const [k, t] = d.slice(2).split(".");
      if (!t || t !== (self.__b || 0)[0]) continue;
      c.$k = k;
      if (d[1] === "l") slots[k] ||= { t: c.nextSibling };
      else open.push(c);
    } else {
      // the server writes the two comments of a pair under one parent: a closing comment whose parent holds no open
      // marker closes nothing (raw HTML of the app, or a parser that moved it), and what was opened inside is over
      let i = open.length;
      while (i && open[i - 1].parentNode !== c.parentNode) i--;
      if (!i) continue;
      const s = open[i - 1];
      open.length = i - 1;
      if (s.data[1] === "s") slots[s.$k] ||= { s, e: c };
      else if (!s.$r) {
        // directly among a slot's nodes: marked for the root around it, before that root reads them
        const o = open[open.length - 1];
        if (o && o.data[1] === "s" && o.parentNode === s.parentNode) { s.after(document.createComment("$")); c.before(document.createComment("/$")); }
        // one boundary that cannot be mounted costs that boundary
        try { mount(s, c); } catch (x) { console.error(x); }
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

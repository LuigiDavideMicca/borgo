// The browser half of a server page's "use client" boundaries (BORGO_ENGINE=2). Its text is written into the
// entry of each such page by the build (boundaries.ts, boundaryEntrySource), followed by that page's client
// modules and one call of boot(): no module of its own, no request of its own.
//
// The server wrote, around each client component it rendered, <!--~b<n>.<token>--> ... <!--~/--> (<!--~c when
// react-dom/server rendered the page: its record then says where it stands in the tree, see put), and in one script
// self.__b = [token, [reference, props, slots] ...], the n-th for boundary n. The token is of this render and on
// every marker that opens: a comment the app's own HTML holds does not have it, and is no marker.
//
// The page is ONE React tree: one root, hydrated on an object that holds nothing, and each boundary a portal of
// that root into "the nodes between its two comments", hydrated where they stand. The HTML between boundaries is
// never described to React. A server child the component was given (a slot) is where the server wrote it,
// <!--~s<k>--> ... <!--~/-->, or, when the component did not draw it, at the end of the document in
// <!--~l<k>--><template data-b=~l<k>>: React is told of its top nodes one by one and never looks inside them. A boundary among
// those nodes is a portal drawn by that slot, so it is a child of the component around it in React's tree:
// context, Suspense, error boundaries, Activity, StrictMode, transitions and events are React's own, with nothing
// bridged. A Suspense a server component wrote is in the tree as well (<!--~r<n>--> around React's own two
// comments, its content a slot, its fallback in <!--~f<n>--><template data-b=~f<n>>), and so is a StrictMode (<!--~m<n>-->).
//
// Where each is drawn is its number's doing (put), so that the server knows the place of a boundary in the tree,
// and with it the ids useId gives there, while it writes it.
//
// React hydrates the nodes of one boundary after another: it finds the next node by reading `nextSibling` of the
// last, comments skipped - and it reads ahead, before the component that draws the next node has run. So from
// the start, and until what they lead to is committed, the comments borgo wrote - never a node of the app's -
// answer that with the node React is to come to next (lead).
//
// What it reads of React beyond its documented surface (react-dom 19.3.1, held by test/boundaries-dom.test.ts
// and, in a browser, by e2e/boundaries-tree.e2e.ts):
//  1. what a root or a portal reads of its container: nodeType, tagName, nodeName, namespaceURI, ownerDocument,
//     parentNode, firstChild, appendChild, insertBefore, removeChild, addEventListener;
//  2. that hydration walks on through a portal, and takes the next node from `nextSibling` of the last;
//  3. that the children of a portal made while hydrating are placed in the commit (insertBefore of a node that
//     is already there): answered by doing nothing;
//  4. that an event is handled by the listener of the innermost container around its target, from which React
//     walks its own tree, portals included, to the root.
import { Component, Fragment, StrictMode, Suspense, createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createRoot, hydrateRoot } from "react-dom/client";
// <navigation>
// WHAT A NAVIGATION BY DATA NEEDS OF THIS RUNTIME (docs/design/navigation-format.md), in an entry built with
// BORGO_NAVIGATION and in no other: what stands between these two marks, here and below, is cut out of the rest
// (boundaries.ts, NAVIGATION). An answer is read and drawn by a file of its own (navigation-client.js), which is handed
// `kit` and makes the comments, the slots and the heaps a document has, by hand and not by scan; they are drawn by what draws a document's
import { useInsertionEffect } from "react";
import { flushSync } from "react-dom";
// </navigation>

const EMPTY = { __html: "" };
const heard = {};
const slots = {};
// tops: what stands in no slot. anew: react-dom/server rendered the page and did not say where its boundaries stand
let table, wrap, tops, anew, Stopped, told;
// What really comes after a node, and before it, what it is in, what kind it is, what it holds first, its name:
// read through the getters every node has, never as a property of the node. A <form> answers form[name] with its
// control of that name, before anything of its own - and the name of a control is data (name="parentNode",
// name="nextSibling"). For the same reason nothing of the runtime's is kept on an element: its marks are on the
// comments it reads, and which boundary a node belongs to is in `owns`
const real = (name, of = Node, how = "get") => {
  // (on the prototype that has it, or the nearest above it)
  for (let p = of.prototype; p; p = Object.getPrototypeOf(p)) {
    const d = Object.getOwnPropertyDescriptor(p, name);
    if (d) return d[how];
  }
};
const sib = real("nextSibling");
const before = real("previousSibling");
const up = real("parentNode");
const kind = real("nodeType");
const attr = Element.prototype.getAttribute;
const head = real("firstChild");
const named = real("localName", Element);
const tagName = real("tagName", Element);
const space = real("namespaceURI", Element);
// AND EVERY METHOD the runtime calls on a node that may be a form, or on the document, is its prototype's, never
// the node's own member: a form answers form.remove with its control of that name, the document answers
// document.createComment with its <img> or <form> of that name (security review 4, B4-1 to B4-3) - and neither
// answers so for its prototype. What is called as a member below is a comment's, a text's, a template's, a
// fragment's, a walker's: none of them has names
const call = (n, method, ...given) => Object.getPrototypeOf(n)[method].call(n, ...given);
const drop = (n) => {
  const p = up.call(n);
  if (p) call(p, "removeChild", n);
};
const clear = real("textContent", Element, "set");
const comment = () => call(document, "createComment", "");
const fragment = () => call(document, "createDocumentFragment");
const body = real("body", Document);
const home = () => space.call(body.call(document));
const inside = real("content", HTMLTemplateElement);
// (a reference is a place the page's table holds itself: never `constructor`, which every list answers to)
const own = (t, i) => (t && Object.hasOwn(t, i) ? t[i] : void 0);
// (what is no reference at all throws: whoever asks is in a try, and a record that cannot be read costs its own
// boundary - tried - or names nothing - lost, InPage)
const named$ = (b) => (b.pop ? own(own(table, b[0]), b[1]) : own(table, b));
const owns = new WeakMap();
// The comment `c` answers `nextSibling` with `to`, for as long as `hops` keeps it (unlead) - and only while what
// stood before it stands there still: React asks the same of a comment when it takes away a Suspense it gave up
// hydrating, node by node from the first, and is then told the truth
const hop = (hops, c, to) => {
  const was = before.call(c);
  Object.defineProperty(c, "nextSibling", { configurable: true, get: () => (before.call(c) === was ? to : sib.call(c)) });
  hops.push(c);
};
function unlead(hops) {
  for (const c of hops.splice(0)) delete c.nextSibling;
}
// While React hydrates: after the comment `from` it comes to each of `list` in turn - to the first node inside
// its two comments - and then to what really came after `from`
function lead(hops, from, list) {
  const last = sib.call(from);
  for (const s of list) {
    hop(hops, from, sib.call(s));
    from = s.$e;
  }
  if (list[0]) hop(hops, from, last);
}
// The server's nodes of a slot, as React is told of them when it hydrates: each top node by its name and nothing
// of what it holds. The boundaries that stand directly among them are drawn after them (useHeap), so React is led
// past each here, and from the slot's last comment to every boundary of the slot in turn
function adopt(m) {
  const out = (m.a = []);
  const inside = order(m.q);
  const drawn = new Set(inside);
  const last = m.n.length - 1;
  for (let i = 1; i < last; i++) {
    const n = m.n[i];
    const is = kind.call(n);
    if (is === 8) {
      if (drawn.has(n)) {
        hop(m.l, n, sib.call(n.$e));
        while (m.n[i] !== n.$e) i++;
      }
      continue;
    }
    // (see below: a node React knows of a slot that holds a boundary)
    if (inside[0]) rides.set(n, m);
    if (is !== 1) out.push(n.data);
    else {
      const tag = named.call(n);
      const p = { key: i, suppressHydrationWarning: true };
      if (tag === "input") { p.defaultValue = n.getAttribute("value") ?? undefined; p.defaultChecked = n.defaultChecked; if (n.type === "hidden") { p.type = "hidden"; p.name = n.getAttribute("name"); } }
      else if (tag === "textarea") p.defaultValue = n.defaultValue;
      // (asked of the node itself: a form that answers with a control of that name holds that control)
      else if (n.firstChild) p.dangerouslySetInnerHTML = EMPTY;
      // (an option is asked for its value where its text is not React's to read: the one it has)
      if (tag === "option") p.value = n.value;
      // where it stands, never lifted into the head
      if (tag === "title" || tag === "meta") p.itemProp = "";
      out.push(h(tag, p));
    }
  }
  lead(m.l, m.n[last], inside);
  // A boundary directly among them is not React's to move with them: a component that turns its children around
  // moves the nodes React knows, one by one, and the boundary's stayed where they stood. So with each node React
  // knows of such a slot the slot moves (into), in a boundary and in the element they stand in - until the slot
  // is taken away, from when it is drawn by a template of its own
  if (inside[0]) {
    m.r = 1;
    answer(m.n[0]);
  }
}

// Where a boundary is drawn in React's tree: under the lists of children React passed on its way to it, each as
// long as it was and the boundary's branch at its place in it (`p`: {n: how long, [i]: the branch there, s: the
// boundary itself}) - which is all that useId reads of a place, on the server and here.
//
// Under borgo's renderer the place of boundary n is n's doing alone, whatever else the document holds and in
// whatever order its parts were written - the server knows the place, and with it the ids useId gives there -
// AND the boundaries are drawn in the order of their numbers, which is the order the server came to them: React
// mounts them, and runs their effects, in the order it would in one tree. A list of 64: first the nodes of the slot
// that holds them, then the numbers to 31, then the lists of 32 of the numbers to 1,023, and last the bigger ones, by
// how many digits of 32 they have and then digit by digit (engine.js, intoHeap, counts the same lists). Few lists:
// every list is a level of React's tree, and React goes down that tree by recursion.
//
// A document react-dom/server wrote says the place itself: React rendered the page as one tree, and the ids it
// gave are those of each boundary's place in it (boundaries-react.ts, WHERE). The record carries the lists
// ("4.2.3.1": the third of four, then the second of three), and they are in the order of the document. Before them
// it says the holder they are counted from ("s5:4.2.3.1": server child 5; none: the page, or a template).
//
// NOBODY'S PLACE IS ANOTHER'S TO CHANGE. A list is as long as its holder's own lists say, so a boundary read in a
// holder it was not written in would lengthen or shorten the lists of the ones that belong there, and take their
// place or their ids: it is never put there (scan, set). It is left as it stands, and said. So is one of the
// holder whose lists do not agree with those of one that is placed - the same place, one under it, a list of another
// length, no number - which no server of ours writes: put says so (1), and what is placed stays as it is.
// (where: the lists, then the holder; no lists: borgo's renderer wrote it, or it says nothing of its place)
const where = (k) => {
  const r = (self.__b || 0)[k];
  return `${(typeof r === "string" ? r : r && r[4]) || ""}`.split(":").reverse();
};
// (`slot`: the heap is a slot's, under react-dom/server the second of three)
function put(t, s, slot) {
  let a = where(s.$k)[0];
  const n = +s.$k;
  // ("i": react-dom/server wrote it among server children that are elements, and it is drawn where it stands
  // among them - in no heap. `$i`: the heap of the slot it stands in, for the account boot makes: see lost)
  if (a === "i") return void ((s.$i = t).i ||= []).push(s);
  if (a) a = [...(slot ? [2, 1] : []), ...a.split(".")];
  else {
    const d = [...n.toString(32)].flatMap((c) => [32, parseInt(c, 32)]);
    a = n < 32 ? [64, n] : n < 1024 ? [64, 31 + d[1], 32, d[3]] : [64, 63, 32, d.length / 2, ...d];
  }
  let x = (t.p ||= {});
  for (let i = 0; i < a.length; i += 2) {
    const n = +a[i], j = +a[i + 1];
    if (x.s || (x.n || n) !== n || !(j < n)) return 1;
    x.n = n;
    x = x[j] ||= {};
  }
  if (x.s || x.n) return 1;
  x.s = s;
}
// ...in the order React comes to them; a StrictMode the server wrote is what it holds
function order(t, out = [], x) {
  if (!x) t.p && order(t, out, t.p);
  else if (x.s) x.s.$t ? order(x.s.$t, out) : out.push(x.s);
  else for (let i = 0; i < x.n; i++) x[i] && order(t, out, x[i]);
  return out;
}
// ...and drawn, by the component that holds it: nothing where nothing of ours stands, a boundary as a portal into its
// box. (No component of ours around each: it would be one more level of React's tree for every client component.
// `again`: made anew, under other keys)
function useHeap(t, again = "") {
  const hydrating = useHydrating();
  const [boxes] = useState(() => ({}));
  // <navigation>
  // (r: draws it again. w: what a line of an answer changes in the document, done once, in the commit that draws the
  // client components of that line: after the ones that go have cleaned up, before a layout effect of one that comes)
  // (b: the boxes of what went are let go by that answer: a heap outlives what is in it)
  const [, turn] = useState();
  useInsertionEffect(() => {
    if (t) {
      const { w } = t;
      t.r = turn;
      t.b = boxes;
      t.w = 0;
      w && w();
    }
  });
  // </navigation>
  // (once each, when it is first committed)
  useLayoutEffect(() => {
    for (const k in boxes) if (boxes[k].placed) boxes[k].placed(), (boxes[k].placed = 0);
  });
  const draw = (x) => {
    if (!x) return x;
    const s = x.s;
    if (!s) return Array.from({ length: x.n }, (_, i) => draw(x[i]));
    const key = again + s.$k;
    // <navigation>
    if (s.$w) return h(Suspense, { key, fallback: null }, h(Heap, { t: s.$t }));
    // </navigation>
    if (!s.$t) return createPortal((s.$l ||= element(s)), (boxes[key] ||= box(s, s.$e, hydrating)), key);
    return s.data[1] === "m" ? h(StrictMode, { key }, draw(s.$t.p)) : h(InPage, { key, s });
  };
  return draw(t && t.p);
}
const Heap = ({ t }) => useHeap(t);

// The container of a boundary: the nodes between s and e. `hydrating`: they are the server's and React takes
// them as they are; otherwise React makes its own, which wait in a fragment until the layout of the commit
// (placed) - by then the two comments are where they belong, and what stood between them goes
// (NOWHERE: React's development build holds an element against the name of what it stands in, in lower case, and a <tr>
// against any name but a table's is an error it says. Where there is no name yet it is given none, and says nothing)
const NOWHERE = process.env.NODE_ENV !== "production" && { toLowerCase() {} };
function box(s, e, hydrating) {
  let made = hydrating ? 0 : fragment();
  // (what the element the boundary stands in says of itself; a template's content, where it waits in one, nothing)
  const of = (get, none) => e.parentNode && (kind.call(e.parentNode) === 1 ? get.call(e.parentNode) : none);
  const f = {
    nodeType: 1,
    ownerDocument: document,
    L: {},
    get parentNode() { return e.parentNode; },
    // (never a name whose element React clears by walking its siblings to the end. While its nodes wait in a fragment
    // what is around it is not known, and React's development build is told so: see NOWHERE)
    get tagName() { const name = of(tagName, process.env.NODE_ENV !== "production" ? NOWHERE : "#") || "DIV"; return /^(HTML|HEAD|BODY)$/.test(name) ? "DIV" : name; },
    get nodeName() { return f.tagName; },
    get namespaceURI() { return of(space) || s.$n || home(); },
    appendChild(n) { return f.insertBefore(n); },
    insertBefore(n, before) {
      // (a node the boundary hydrated is where it belongs: moving it would cost it its focus)
      if (hydrating && up.call(n) === e.parentNode) return n;
      owns.set(n, f);
      before = stead(before);
      if (before) return into(up.call(before), n, before);
      // Among the nodes of a slot that are not in the document now and are about to be put back (Slot gathers
      // them in a fragment): the first node React makes here goes between the boundary's two comments there, in
      // the commit's own mutation, and what stood between them goes - the boundary comes into the document with the
      // slot's nodes, and a layout effect of the component finds its nodes there, as under React. (In the
      // document the nodes wait until the layout of the commit, as ever: what stands around the two comments may
      // be put back by a slot from a list made before, and is first then where it belongs)
      if (made && e.parentNode && !e.isConnected) f.placed();
      return into(made || e.parentNode, n, made ? null : e);
    },
    // (a node that went with the server children it stood among is gone already)
    removeChild(n) { drop(n); },
    // every container asks for the same listeners: one real listener per event, on the document. The innermost
    // boundary around the target hears it, and React takes it from there to every component above, in this
    // boundary or around it. (Twice where hearing it made React hydrate, there and then, the Suspense the target
    // waited in: the boundary the target is in was not there before, and React leaves the event to it)
    addEventListener(type, listener, options) {
      const key = type + (options === true || (options && options.capture) ? 1 : 0);
      f.L[key] = listener;
      heard[key] ||= (call(document, "addEventListener", type, (event) => {
        const first = around(event.target);
        const then = first && (first.L[key]?.(event), around(event.target));
        if (then !== first) then.L[key]?.(event);
      }, options), 1);
    },
    removeEventListener() {},
    // the boundary's first commit: its nodes are its own from here on (not before: a render may be thrown away).
    // Not a node of a boundary that stands directly among them and was committed first: what is this one's is what
    // was nobody's, or of the boundary this one stands directly in (its comment says which). React hands an event
    // to the innermost container, and lets go of one that comes to a container further out
    placed() {
      if (made) {
        // (what stood there goes; where a node of it cannot be taken away - something else moved it first - what
        // was made is placed all the same, and the error is the caller's to say: Fallen)
        try {
          // (a holder whose two comments a parser parted ends where it begins: nothing is taken away)
          for (let n; s !== e && (n = sib.call(s)) && n !== e; ) drop(n);
        } finally {
          e.before(made);
          made = 0;
        }
      } else for (let n = sib.call(s); n && n !== e; n = sib.call(n)) if (!owns.get(n) || owns.get(n) === owns.get(s)) owns.set(n, f);
      made = hydrating = 0;
    },
  };
  return f;
}

// the innermost boundary a node stands in
function around(n) {
  for (; n; n = up.call(n)) if (owns.get(n)) return owns.get(n);
}

const idle = () => () => {};
// 1 while React takes the server's nodes as they are, 0 when it makes the nodes itself
const useHydrating = () => useSyncExternalStore(idle, () => 0, () => 1);

// A server child may be drawn in more than one place ({children}{children}, a trigger and its popup): each place
// has nodes of its own and boundaries of its own, as each is a tree of its own under React. The server wrote the
// child once per place it saw drawn, and scan kept them in that order (`x`, after the first); the places take them
// in the order React comes to them, one that left gives its nodes to the next that comes (c: a place holds it),
// and a place the server wrote nothing for is given a copy of the first one's nodes, the client components in it
// new ones. (u: taken in this run of React's - a render that was thrown away took nothing, and is known by its
// run being over; the two a component draws in one render are known apart by being in one run)
// A COPY IS NOT READ (security review, note 54, R4-8). Only the comments of the first reading are markers, by what
// they are and not by what they say: a comment of the copy is one where the comment it was copied from is, and the
// copy holds what that one held. What came among the nodes since - HTML the app fetched, with a marker in it - is
// copied as nodes and nothing more
let run = 0;
let running;
function place(k) {
  // (one the server wrote nothing for - <OnlyIfDrawn> - holds nothing, and has its two comments all the same: where it
  // stands is known by them when it is taken away)
  const f = slots[k] || (slots[k] = { n: [comment(), comment()], q: {}, l: [] });
  // (it failed on the server, which has said the error: the component that shows it gets one here, as from React)
  if (f.z) throw Error("borgo: server children of this component failed on the server, whose log has the error");
  running ||= (queueMicrotask(() => (run++, (running = 0))), 1);
  for (const p of [f, ...(f.x || [])]) if (!p.c && p.u !== run) return (p.u = run), p;
  // <navigation>
  // (server children of an answer are made for each place anew)
  if (f.m) return f.m(run);
  // </navigation>
  const twin = new Map();
  const all = (n) => call(document, "createTreeWalker", n, 128);
  const n = [...(f.t ? f.t.childNodes : f.n.slice(1, -1))].map((n) => {
    const c = call(n, "cloneNode", true);
    twin.set(n, c);
    for (let a = all(n), b = all(c), x; (x = a.nextNode()); ) twin.set(x, b.nextNode());
    return c;
  });
  const copy = (x) => {
    if (!x) return;
    const s = x.s;
    if (!s) return Object.fromEntries(Object.entries(x).map(([i, y]) => [i, i === "n" ? y : copy(y)]));
    const c = twin.get(s);
    const e = twin.get(s.$e);
    // (one that is no longer among the nodes)
    return c && e && { s: Object.assign(c, { $k: s.$k, $n: s.$n, $l: s.$l, $s: s.$s, $t: s.$t && { p: copy(s.$t.p) }, $e: e }) };
  };
  const p = { n: [comment(), ...n, comment()], q: { p: copy(f.q.p) }, l: [], t: 0, w: f.w, h: 1, u: run };
  (f.x ||= []).push(p);
  return p;
}

// NO ELEMENT OF OURS STAYS IN THE PAGE. A slot that is drawn when React is not hydrating is given its place by
// a <template> React makes; once the slot's nodes stand there the template is taken out of the document (an
// element more among them would be counted by :last-child, :empty and every selector of the page). React still
// names it: as the node to put another before, and as the node to move. So where React is told to put a node
// before such a template it is put before the slot's first node, and where it is told to move the template the
// slot's nodes are moved - in a boundary (box) and in the element the template stood in, whose two methods
// are answered here from then on
const outs = new WeakMap();
const stead = (x, m = x && outs.get(x)) => (m ? m.n[0] && up.call(m.n[0]) && m.n[0] : x);
const rides = new WeakMap();
const into = (p, n, before) => {
  let m = outs.get(n);
  if (!m && (m = rides.get(n)) && !m.r) m = 0;
  if (!m) return call(p, "insertBefore", n, before);
  now(m);
  for (const x of m.n) call(p, "insertBefore", x, before);
  return n;
};
// the element `t` stands in answers React's two calls from here on
const answer = (t) => {
  const p = up.call(t);
  // (in a boundary the methods React calls are the box's)
  if (!owns.get(t) && !outs.has(p)) {
    outs.set(p, 0);
    // (a <form> with a control of that name will not take a member under it - the name is the control's, and
    // React's own call on it meets the control too. Each on its own: the other is still answered)
    try {
      p.insertBefore = (n, before) => into(p, n, stead(before) || null);
    } catch {}
    try {
      p.appendChild = (n) => into(p, n, null);
    } catch {}
  }
};
const out = (t, m) => {
  outs.set(t, m);
  answer(t);
  drop(t);
};
// The nodes of a slot, now: the ones it had, and what a boundary that stands directly among them has put between
// its own two comments since (it draws there after the list was made). Read between the slot's two comments,
// where they are somewhere (in the document, in a fragment) - and nothing else that stands there is the slot's:
// where the slot was hydrated its nodes are React's, which puts the nodes of the component around between them
// too (an element drawn before the first of them), and moves them away and leaves the two comments (a list
// whose order a component turned around: those are the slot's still)
const now = (m) => {
  const last = m.n[m.n.length - 1];
  const p = last && up.call(last);
  if (!p) return;
  const old = new Set(m.n);
  const n = [];
  for (let x = m.n[0], end; x; x = x === last ? 0 : sib.call(x)) {
    if (old.has(x) || end) n.push(x);
    end = x === end ? 0 : end || (old.has(x) && x.$e);
  }
  // (a node of the list that is no longer between the two comments: one React moved stands under the same
  // parent still, and is the slot's; one that is gone - a slot's inside this one, taken away - is not)
  const all = new Set(n);
  const kept = m.n.filter((x) => all.has(x) || up.call(x) === p);
  m.n = kept.some((x) => !all.has(x)) ? kept : n;
};
// (server children shown for the first time in a drawing and written for none, or the other way round: elements of the
// wrong one are there and are not seen - under one <svg>, <a>, <title>, <style> and <script> are SVG's, and their names
// do not say it. Said once, with what to do. MathML shows HTML's elements, and nothing is said there)
const astray = (m, is) => {
  const e = m.s && m.s.find((n) => kind.call(n) === 1 && space.call(n) !== is);
  m.s = 0;
  if (!e || (/ML$/.test(is) && !m.w)) return;
  const what = "borgo: <" + named.call(e) + "> is not seen: written for " + (m.w ? "a drawing, shown outside it" : "HTML, shown in a drawing");
  say(process.env.NODE_ENV !== "production" ? what + ": it is a server child, it is in the document, and it is an element of the wrong language. The server cannot tell where a client component shows <a>, <title>, <style> or <script>: write the <svg> around them in the server component." : what);
};
// a server child, where the client component draws it
function Slot({ k }) {
  const at = useRef();
  const m = (at.current ||= place(k));
  // WHAT IS SHOWN FOR THE FIRST TIME IS AN ELEMENT OF WHAT IT IS SHOWN IN, which React alone knows and says by the one it
  // makes there (m.e). Children the server took for a drawing's (m.w) are held against it before a client component or
  // markup of the app's is made among them - shown somewhere else that string would be read by other rules. Those it
  // took for HTML's are drawn at once, since the component that shows them may measure them in this very commit's
  // layout; the client components among them are made again, once, where they turn out to be a drawing's
  const [drawn, draw] = useState(m.w ? 0 : 1);
  const hydrating = useHydrating();
  const held = useHeap(drawn && m.q, drawn > 1 ? "+" : "");
  const [adopted] = useState(() => {
    const gather = m.t;
    if (gather) {
      // not drawn by the server: its nodes wait in a template, and are put in place when it is shown
      // (s: what the server wrote of it, before any client component has drawn among it)
      m.n = m.s = [comment(), ...gather.childNodes, comment()];
      // (i: an island among them was not in the document when the islands' entry looked for its own)
      m.t = 0;
      m.i = 1;
    }
    // hydrated: the server's nodes are described (adopt). Shown later, or again, or by a render that is not a
    // hydration: they are moved, not described, and lead nowhere
    if (!m.h && hydrating && m.a) return m.a;
    unlead(m.l);
    // Not in the document now - they waited in a template, they are a copy, or they were taken away with this
    // slot before: the nodes are gathered in one fragment until they are put in place (the template's ref,
    // below), so that a boundary among them, drawn in the same commit, puts its nodes between its two comments
    // there, and comes into the document with them - before any layout effect
    if (gather || m.h) (m.f = fragment()).append(...m.n);
  });
  useLayoutEffect(() => {
    unlead(m.l);
    m.h = m.c = 1;
    const is = m.e && space.call(m.e);
    // <navigation>
    if (m.o?.(is)) draw(2);
    else // </navigation>
    if (m.t === 0 && is !== (m.w || home())) (astray(m, is), m.w) ? leave(order(m.q), 3) : (order(m.q).forEach((s) => void (s.$n = is)), (m.w = is), draw(2));
    else if (!drawn) draw(1);
    // when it is taken away, what stands between its two comments now is what is shown the next time
    return () => {
      m.c = m.r = 0;
      now(m);
    };
  }, []);
  // the same nodes, in front of one marker React owns; then the boundaries among them, each a portal drawn from
  // here: the first of the heap's list is never a boundary's (put).
  // Nodes that stand directly in the boundary around - where the template does - answer events as its own do
  // (the first time what waited in a template is in the document, the islands' entry of the page, where an app has
  // islands, is asked to look for its own again: self.__bi, which that entry leaves - boundaries.ts,
  // islandsShownLater. In a try: an element of the app's own HTML with that id is what a browser answers by that
  // name while no entry has set it, and a call that throws here would take the page's tree with it)
  const all = held || [];
  all[0] = adopted || h("template", { key: "t", ref: (t) => { if (t) { now(m); m.f = 0; for (const n of m.n) owns.set(n, owns.get(t)); t.before(...m.n); if (m.i) try { m.i = self.__bi?.(); } catch {} out((m.e = t), m); } else { const t = m.e, first = m.n[0]; if (outs.delete(t) && first && up.call(first)) call(up.call(first), "insertBefore", t, first); for (const n of m.n) drop(n); } } });
  // <navigation>
  // (one element for as long as it is this place: a component that is given its children again, as by each answer, would
  // have them taken out and put back, and what stands in them would lose its focus, its scroll, a frame what it shows)
  if (!adopted) all[0] = m.j ||= all[0];
  // </navigation>
  return all;
}

// <elements>
// A server child that crossed as an element (boundaries.ts, describer): what the server wrote of it, as the React
// element the component is given - a host element with its own props, a client component of the page's table, a
// Fragment, a Suspense, a list - and where the description stops, a slot. The component reads it as it reads any
// child: Children, cloneElement, its type, its key, its props. A text is a text and nothing else: only a list the
// server made is read as a description, and of it only a tag that is a string is a host element.
// (`made`: what the server wrote is no list a component made while rendering, and React's development build is
// not to ask it for keys)
const made = (e) => {
  if (e && e._store) e._store.validated = 1;
  return e;
};
// (key: of the element it stands for - a string, or none; one that is named in a record's list of slots, its number)
const aSlot = (k, key) => h(Slot, key === void 0 ? { key: k, k } : typeof key === "string" ? { key, k } : { k });
function fill(props, places, make) {
  // (each: what stands there, then the way to it)
  for (const e of places || []) {
    let o = props;
    let i = 1;
    for (; i < e.length - 1; i++) o = o[e[i]];
    o[e[i]] = made(make(e[0]));
  }
  return props;
}
// (`s`: what the server wrote beside a slot, read with the slot's nodes - see late)
// (a key that follows the one before it is the mark 1, one an attribute of the element says is 2, 3, 4: the same
// replace as the server's, boundaries.ts keyMark)
const KEYS = ["id", "data-key", "data-id"];
// (the digits a key ends with, walked back by hand: /\d+$/ costs the square of a key of digits that ends in a letter)
const next = (k) => { let i = k.length; while (i && (k.charCodeAt(i - 1) - 48) >>> 0 < 10) i--; return i < k.length ? k.slice(0, i) + (+k.slice(i) + 1) : k; };
// What a development entry does with a kept child, and a production entry holds nothing of (the bundler is told
// the condition): the element that stands for it answers a read of its props with a line in the console - who
// read which child, why it is kept, what to do. React reads `ref` of an element it draws, and the slot its own
// `k`: any other name is read by a component that looks into its children, which under React's server
// components would have found there what the server component drew. Once for each reader, child and cause
let reader;
let toldOf;
const readBy = (type, make) => {
  const outer = reader;
  reader = type.displayName || type.name || "Component";
  try {
    return make();
  } finally {
    reader = outer;
  }
};
const CAUSES = {
  h: ["calls a hook", "Move the hook into a client component it draws, or wrap it in an element of the page's own, whose props can be read"],
  c: ["is a class", "Write it as a function, or wrap it in an element of the page's own, whose props can be read"],
  s: ["stands under a Suspense of the server and comes when it has settled", "Wait for its data above the Suspense, or do not read what the Suspense holds"],
  i: ["holds a server component that calls a hook or is a class, a Suspense or a context provider of the server's", "Read the element itself and not what it holds, or see what stands in it: a hook goes into a client component, a class is written as a function, data is waited for above the Suspense"],
  k: ["is wrapped in <Kept> by the page", "Take the <Kept> away if the component is to read what it holds"],
  o: ["is the page renderer's to render (a context provider, memo, lazy, a component that threw, or props that cannot be written)", "Wrap it in an element of the page's own, whose props can be read"],
};
const watched = (e, why) => {
  const who = reader;
  const [name, cause] = why.split("|");
  const tell = () => {
    const key = who + "\n" + why;
    if ((toldOf ||= new Set()).has(key)) return;
    toldOf.add(key);
    const [is, todo] = CAUSES[cause] || CAUSES.o;
    console.warn("borgo: <" + who + "> read the props of " + (cause === "i" ? "what <" + name + "> holds" : "<" + name + ">") + ", among the server children it was given. <" + name + "> " + is + ", so <" + who + "> is given it as markup it can draw and cannot read: no props of what it drew, where React's server components would hand over the elements it drew. " + todo + ".");
  };
  const props = new Proxy(e.props, {
    get: (t, n) => (typeof n === "string" && n !== "ref" && n !== "k" && tell(), t[n]),
    ownKeys: (t) => (tell(), Reflect.ownKeys(t)),
  });
  return Object.create(Object.getPrototypeOf(e), { ...Object.getOwnPropertyDescriptors(e), props: { value: props, enumerable: true } });
};
function build(d, s) {
  // beside a slot: 1, the next node as it stands - a text, an element, a client component; 2, the next text, which
  // is a number; a text or a number by its name that is written: its node, where it has one, is passed
  if (s && d !== "" && (d === 1 || d === 2 || typeof d === "string" || (d || 0)[0] === 12)) {
    const n = (s.n = comes(s.n, s.e));
    const text = n && kind.call(n) === 3;
    if (!text && d === 1) {
      if (!n) throw 0;
      s.n = past(n);
      return made(ofNode(n));
    }
    if (!text && d === 2) throw 0;
    // A WRITTEN TEXT IS MATCHED TO ITS NODE BY WHAT IT SAYS, never by its place alone: what a parser makes of it -
    // a NUL dropped, \r\n and \r a \n, half a surrogate pair U+FFFD - is what the node must hold, and where a parser makes nothing of it (a text
    // of NULs) no node is taken. Any other node is not the one that was written: the slot is kept. Without this a
    // text of one NUL took the node of the text after it, and every entry after it its neighbour's (note 51, A-1)
    const want = typeof d === "string" ? d.replace(/\0/g, "").replace(/\r\n?/g, "\n").replace(/[\ud800-\udfff]/gu, "\ufffd") : 0;
    if (want === "") return d;
    if (want && !text) throw 0;
    let data = "";
    if (text) for (; s.n && s.n !== s.e && kind.call(s.n) === 3; s.n = sib.call(s.n)) data += s.n.data;
    if (want && data !== want) throw 0;
    if (d === 1) return data;
    if (d === 2) return +data;
  }
  if (!d || !d.pop) return d;
  const [t, a, b, c] = d;
  if (!t) {
    let before;
    let after;
    // ([13, key]: the element before it as it is written - its text as JSON - with its key replaced by this one
    // wherever it stands; [13]: the same. Of the record, before anything of the list is read: boundaries.ts,
    // repeats, which writes it only where this very replacing gives the element back)
    a.forEach((x, i) => (x || 0)[0] === 13 && (a[i] = JSON.parse(JSON.stringify(a[i - 1]).split(a[i - 1][1]).join(x.length > 1 ? x[1] : a[i - 1][1]))));
    return a.map((x) => {
      // (the key of an element of the list, where a mark stands for it: the key before it and one more, or what
      // the element's own props say - beside a slot its node, see below)
      // (in a description: the slot an element of the list holds has the number after the one before it, where
      // none is written)
      const slot = !s && x && x.pop && typeof x[0] === "string" && x[3] && x[3][0] === 2 && x[3];
      if (slot && slot.length < 2) slot[1] = after + 1;
      after = slot ? slot[1] : NaN;
      const keyed = x && x.pop && (typeof x[0] === "string" || x[0] === 1 || x[0] === 3 || x[0] === 4 || x[0] === 8);
      if (keyed && x[1] === 1) x[1] = next(before);
      // (a mark is a number: a key is a string, "10" too)
      else if (keyed && !s && KEYS[x[1] - 2] && +x[1] === x[1]) x[1] = (x[2] || 0)[KEYS[x[1] - 2]];
      const e = made(build(x, s));
      if (keyed && typeof x[1] === "string") before = x[1];
      return e;
    });
  }
  // nothing there, in a list (5); a Set (6); what is gone through once (7); a Map (10); any other that is gone
  // through, as often as it is asked (11)
  if (t === 5) return;
  // a number JSON has no word for, by its name: one of four, and nothing else is made a number of
  if (t === 12) {
    if (!/^(NaN|-?Infinity|-0)$/.test(a)) throw 0;
    return +a;
  }
  // (a kind nobody writes is refused, and costs its boundary: never read as something that can be gone through)
  if (t > 12) throw 0;
  if (t > 5 && t !== 8 && t !== 9) {
    const l = a.map((x) => build(x));
    return t < 7 ? new Set(l) : t < 8 ? l.values() : t < 11 ? new Map(l) : { [Symbol.iterator]: () => l.values() };
  }
  if (t === 2) {
    // a slot that is itself a child - what a server component the renderer rendered drew, a provider, a class:
    // nothing is written of what it holds, so it is KEPT, markup React places and never reads (boundaries.ts,
    // BUILT OR KEPT). Never elements made of its nodes alone: a node says a tag, a class and a text, and a link
    // made of that has no href
    // (a development entry watches what stands for it: see watched)
    return process.env.NODE_ENV !== "production" && c ? watched(aSlot(a, b || 0), c) : aSlot(a, b || 0);
  }
  const p = typeof a === "string" ? { key: a } : {};
  if (t === 1) return d.length < 3 ? h(Fragment, p) : h(Fragment, p, build(b, s));
  if (t === 4) return h(Suspense, Object.assign(p, { fallback: build(b) }), build(c));
  if (t === 3) {
    const type = named$(b);
    // (development: what a client component among the children is handed is read by that one)
    if (process.env.NODE_ENV !== "production" && type) return readBy(type, () => h(type, Object.assign(fill(fill(c || {}, d[4], aSlot), d[5], build), p)));
    return type ? h(type, Object.assign(fill(fill(c || {}, d[4], aSlot), d[5], build), p)) : null;
  }
  // beside a slot: the next element among the nodes, or the next client component, is the one meant
  const n = s && comes(s.n, s.e);
  // (the node there is to be the one that was written: an element of that tag, or for [8] any one node. Where a
  // parser moved the nodes, or something changed them since, it is not - and the read gives up: see late)
  // (but a title, a meta or a link may be gone from there: react-dom/server lifts them into the head. What was
  // written of one is all of it, and no node is taken for it)
  const is = n && (t === 8 ? marked(n) : kind.call(n) === 1 && named.call(n) === t);
  if (s && !is && !/^(title|meta|link)$/.test(t)) throw 0;
  if (is) s.n = past(n);
  if (t === 8) {
    const e = ofNode(n);
    return a ? h(e.type, { ...e.props, ...p }) : e;
  }
  if (typeof t !== "string") return null;
  if (process.env.NODE_ENV !== "production") builtNow++;
  // (a key its own node says: the attribute, as it stands there)
  if (+a === a && a > 1 && is) p.key = d[1] = attr.call(n, KEYS[a - 2]);
  // (what its node says of it, and then what was written: the server writes only what the node does not say)
  if (is) said(n, p);
  Object.assign(p, b);
  if (d.length < 4) return h(t, p);
  // (one text that is all it holds, written: nothing in there is matched to a node - a <pre> lost its first line
  // break, a <title> was lifted away - and React holds it against the element's text itself)
  if (s) return (c || 0)[0] === 9 ? holding(t, p, every(is && head.call(n))) : h(t, p, typeof c === "string" ? c : level(c, is && head.call(n)));
  // What it holds is a slot the server wrote all of - beside it (d[4]), or nothing, where its nodes say all:
  // the slot's own nodes, with what was written beside them, are the element's children from the start. React
  // hydrates them as its own, a client component among them where it stands, and no slot is drawn for them (E:
  // boot leads React nowhere among them). Where the server could not write all of it (0), and where the nodes
  // are not what was written (level gives up: a parser moved them, something changed them), the slot is KEPT:
  // markup React places and never reads
  const f = (c || 0)[0] === 2 && d[4] !== 0 && !c[2] && slots[c[1]];
  if (f)
    try {
      const got = holding(t, p, d[4] ? level(d[4][0], ...nodes(f)) : every(...nodes(f)));
      for (const p of [f, ...(f.x || [])]) p.q.E = 1;
      return got;
    } catch (e) {
      gaveUp(e);
    }
  return h(t, p, build(c));
}

// WHAT THE NODES OF A SLOT MAKE. A server child the server wrote all of is elements from the start, made of the
// slot's own nodes - a tag, the attributes that are a string on both sides (FROM), its texts, a client component
// by its record - and of what the server wrote beside the slot for what the nodes do not say (boundaries.ts,
// sidecar: a key, a prop that is no such attribute, a number, a place that holds nothing).
// NOTHING OF THE NODES BECOMES MORE THAN A TEXT: a tag's name, the value of an attribute on the list, a text. A
// node is never a component, a ref, a function or dangerouslySetInnerHTML - those come from the server's script
// (a record, the sidecar) or from nowhere, whatever a script or an extension made of the document since.
// NOR IS A NODE EVER MADE INTO one of the tags that do something by being there (NEVER): the server writes each
// of those beside the slot, and one that is only among the nodes was put there by something else.
// AND THE BUILD GIVES UP, and the component is handed the slot - markup it draws and does not read - where the nodes are not what the server
// wrote beside them: an element of another tag, one missing, one too many (a parser moved them - a <div> in a <p> -
// or something changed them). Never a prop the server wrote on an element that holds another node's text.
// (the nodes of a slot: its first, and where they end - the content of its template, where it was not drawn)
const nodes = (f) => (f.t ? [head.call(f.t), null] : [f.n[1], f.n[f.n.length - 1]]);
// (said by a development entry only: a production entry holds nothing of it - the bundler is told the condition,
// and the line is gone. `e`: the name of a tag that is never made of a node, where it gave up for one)
const gaveUp = (e) => {
  if (process.env.NODE_ENV !== "production") console.warn("borgo: server children are given to their component as markup it can draw and cannot read: " + (typeof e === "string" ? "they hold a <" + e + ">, which the browser never makes of a node" : "their nodes are not what the server wrote (a parser moved them - a <div> in a <p>, a <tr> outside a <tbody> - or something changed the page)"));
};
const FROM = /^(class|id|title|lang|dir|role|(data|aria)-[a-z0-9-]+)$/;
const NEVER = /^(script|style|iframe|object|embed|base|meta|link|form)$/;
// one level of what was written beside a slot, with its nodes: all of them, and none left over
const level = (w, n, e) => {
  const s = { n, e };
  const out = build(w, s);
  if (comes(s.n, e)) throw 0;
  return out;
};
const attributes = real("attributes", Element);
// (the next node that is something: an element, a text, the comment a client component begins with)
const comes = (n, end) => {
  for (; n && n !== end; n = sib.call(n)) if (kind.call(n) !== 8 || marked(n)) return n;
};
// (a mark is a comment's: never what an element answers by that name)
// (one that is left though it could be drawn is nobody's element: the read gives up, and the slot is kept)
const marked = (n) => {
  if (kind.call(n) !== 8 || !n.$l) return;
  if (n.$x) throw 0;
  return 1;
};
const past = (n) => sib.call((kind.call(n) === 8 && n.$e) || n);
// (an element that holds nothing has no `children` at all)
const holding = (t, p, c) => (c === void 0 ? h(t, p) : h(t, p, c));
// the props an element's node says: the attributes that are a string on both sides, under one name but for class
// (by number: going through the list of a node's attributes as through a list is several times the cost, and
// this is done for every element of five thousand rows)
const said = (n, p) => {
  const l = attributes.call(n);
  for (let i = 0, a; (a = l[i]); i++) if (FROM.test(a.name)) p[a.name === "class" ? "className" : a.name] = a.value;
  return p;
};
// one node: an element, or the client component a marker opens
// (development: how many elements were made for the boundary that is being handed its children - see `handed`)
let builtNow = 0;
const toldBig = new Set();
function ofNode(n) {
  if (kind.call(n) !== 1) return n.$l;
  if (process.env.NODE_ENV !== "production") builtNow++;
  if (NEVER.test(named.call(n))) throw named.call(n);
  return holding(named.call(n), said(n, {}), every(head.call(n)));
}
// all of them, from n: one, a list, or nothing (a text a parser cut in two is one text)
function every(n, end) {
  const out = [];
  for (let text = 0; n && n !== end; n = past(n)) {
    if (kind.call(n) === 3) text ? (out[out.length - 1] += n.data) : n.data && (text = out.push(n.data));
    // (a comment between two texts: they are two, as the server wrote them)
    else if (((text = 0), kind.call(n) === 1 || marked(n))) out.push(made(ofNode(n)));
  }
  return out.length > 1 ? out : out[0];
}
// </elements>

// What a marker opens, as an element: a Suspense the server wrote, around its content and with its fallback; or
// what the server recorded of a boundary - nothing for a marker without a record, or with a component the page's
// entry does not have
function element(s) {
  const k = s.$k;
  if (s.data[1] === "r") return h(Suspense, { fallback: h(Slot, { k: "f" + k }) }, h(Slot, { k: s.$s }));
  // (k is a number and nothing else, whatever wrote the marker: never a property of the list)
  const record = self.__b[k];
  if (!Array.isArray(record)) return;
  const ref = record[0];
  // (a tag: an element that holds markup the app wrote - ssr-string/drawing.js, bare)
  const type = (ref || 0)[0] === "" && typeof ref[1] === "string" ? ref[1] : named$(ref);
  if (!type) return;
  const props = record[1] || {};
  for (const [k, ...path] of record[2] || []) {
    let o = props;
    while (path.length > 1) o = o[path.shift()];
    o[path[0]] = h(Slot, { key: k, k });
  }
  // <elements>
  if (process.env.NODE_ENV !== "production") {
    // A BIG SHELL, said once per component in development: a component handed thousands of elements pays for
    // their making whether or not it reads them, and nothing here can tell a read from React's own drawing - so
    // the line says what was made and what it cost, and leaves the judgement to whoever wrote the component
    const from = builtNow;
    const t0 = performance.now();
    readBy(type, () => fill(props, record[3], build));
    const n = builtNow - from;
    const name = type.displayName || type.name || "Component";
    if (n > 2000 && !toldBig.has(name)) {
      toldBig.add(name);
      console.warn("borgo: <" + name + "> was handed " + n + " elements built in " + (performance.now() - t0).toFixed(1) + " ms. If it only draws them, wrap them in <Kept>.");
    }
  } else fill(props, record[3], build);
  // </elements>
  return wrap(h(type, props));
}

// (a record that cannot be read costs its own boundary, which stays the server's markup, and not the page: the
// error is the window's, as one thrown by any script is - the console says it, and whatever listens there hears it)
function tried(s) {
  try {
    return element(s);
  } catch (e) {
    reportError(e);
  }
}

// The markers under `root`, in the order of the document, and under the template of every slot the server did not
// see drawn. Every slot is remembered, and what stands in each holder - a slot, a StrictMode, the page (`q`, or
// that template's slot) - is put in its heap.
//
// EVERY PLACE IS BOUND BY WHAT ITS OWN COMMENTS SAY, AND BY NOTHING ELSE (security review, note 53). A comment
// that opens carries its kind, its number and the render's token; the one that closes carries the same three.
// A pair is the two that say the same and stand under ONE parent, the opening one first - which is where the
// server wrote them. No number is counted on from the marker before, no place is the "next" one, and nothing
// is closed by an element's end: a parser that ends an element early, or markup that holds a tag too many,
// moves a comment and so PARTS ITS PAIR - and can do nothing else. A pair that is parted binds nothing: the
// client component it is, or is a child of, is left as it stands, every node of it where the parser put it, and
// it is said. A pair that is whole is bound whatever was parted before it. Failing to bind one place never changes
// what another is bound to.
//
// WHAT STOOD IN SOMETHING THAT IS LEFT IS LEFT WITH IT (security review, note 54, R4-2), each said by its name. A client
// component drawn without the ones that stood around it is drawn without what they gave it - a context that says
// "read only", an error boundary - and nothing here can know that it did not matter: a guard may fail closed, never
// open. So there is one tree, and what is not in its place in it has no code
const TABLE = /^(table|tbody|thead|tfoot|tr)$/;
const BOUND = /^~[bc]/;
// one client component (or, with none around it, a Suspense or a slot), and said once
const left = (s, why = 1) => s.$x || ((s.$x = 1), lost(s.$k, why, !BOUND.test(s.data)));
// all of `list` and what stands in each - in its heap, among the elements of its slots, in their heaps - to the last one
const leave = (list, why) => {
  for (const s of list) {
    if (BOUND.test(s.data)) left(s, why);
    if (s.$t) list.push(...order(s.$t));
    // (g: never hydrated as a slot: nothing draws it)
    for (const p of s.$h || []) (p.g = 1), list.push(...order(p.q), ...(p.q.i || []));
  }
};
// (`ns`: the namespace of what `root`'s nodes stood in, where root is a fragment. Every marker keeps the one it was
// read in, $n: a client component drawn while its nodes wait in a fragment is an element of SVG's where it was)
// (no markup the app wrote is in a template of ours: none ends one early, or opens one in it)
function scan(root, q, ns) {
  const walker = call(document, "createTreeWalker", root, 128);
  const token = (self.__b || 0)[0];
  const open = [];
  // the heap of what stands in `o`: its own, or the one being read
  const heap = (o) => (o ? (o.$t ||= {}) : q);
  // `s`, in the heap of `o` - where its record says no other holder
  const set = (s, o) => {
    const [at, is = ""] = where(s.$k);
    if ((/\d/.test(at) && is !== (o ? o.data[1] + o.$k : "")) || put(heap(o), s, o ? o.data[1] === "s" : root !== document)) leave([s]);
  };
  // `s` is over - `c`: the comment that closes it, under the parent of the one that opens; or none, where a
  // parser parted the two (what was opened in it and is open still was parted before it, innermost first)
  const done = (s, c) => {
    const o = open[open.length - 1];
    const x = s.data[1];
    s.$e = c || s;
    // (the page's holder and a StrictMode are no nodes of their own: what they hold is drawn all the same)
    if (x === "m" || x === "p") return void (s.$t && set(s, o));
    // parted: the client component it is, or is a child of (a slot, a Suspense of the server's in one), is left
    if (!c) left(BOUND.test(s.data) ? s : open.findLast((b) => BOUND.test(b.data)) || s);
    else if (x === "s") {
      const n = [];
      for (let y = s; y !== c; y = sib.call(y)) n.push(y);
      n.push(c);
      const p = { n, q: s.$t || {}, l: [] };
      // (the first place it is drawn in, or one more)
      if (slots[s.$k]) (slots[s.$k].x ||= []).push(p);
      else slots[s.$k] = p;
      // the content of a Suspense the server wrote
      if (o && o.data[1] === "r") o.$s ??= s.$k;
      // (whose it is: what draws it - or, left, has it left)
      if (o) (o.$h ||= []).push(p);
      return;
    } else if (x === "r") {
      // (a Suspense that holds no client component and stands among nodes React is never told of is not drawn)
      if (!s.$t && s.$s && (o || slots[s.$s].q.p)) return set(s, o);
    } else {
      // A CLIENT COMPONENT IS DRAWN WHERE ITS OWN PAIR IS WHOLE, nothing stands directly in it (`$t`: a server
      // child of it was parted - then it is left already - or stood in no slot at all) and its record can be
      // read (tried).
      // IN A TABLE the comments of a pair stay where they were written and a parser moves the ELEMENTS between
      // them out, before the table (raw HTML that left a <table> open): hydrated there, React would find
      // nothing, draw the component anew inside the table, and the server's copy would stand before it without
      // its code - the content twice. So a pair in a table with no element and no text between is drawn only
      // where the server says it wrote none there (the closing comment's kind is e: engine.js renderBound,
      // boundaries-react.ts swapMarkers); otherwise it is left as it stands, and said
      const p = up.call(s);
      let bare = c.data[2] !== "e" && kind.call(p) === 1 && TABLE.test(named.call(p));
      for (let n = sib.call(s); bare && n !== c; n = sib.call(n)) bare = kind.call(n) !== 1 && (kind.call(n) !== 3 || !n.data.trim());
      if (!s.$x && !s.$t && !bare && (s.$l = tried(s))) return set(s, o);
      left(s, bare || s.$t ? 1 : 0);
    }
    leave([s]);
  };
  for (let c; (c = walker.nextNode()); ) {
    const d = c.data;
    if (d[0] !== "~") continue;
    // a marker is a letter the server writes, a number, the render's token and nothing else: any other comment
    // is the app's own (the number is all digits, so never a name every object has: slots[k])
    const [, shut, x, k, t] = /^~(\/?)([bcselrfmp])(\d+)\.(.+)$/.exec(d) || "";
    if (!t || t !== token) continue;
    if (shut) {
      // the one that is open, innermost, and says the same: a boundary by b or c, closed by the same or by e
      let i = open.length;
      while (i-- && (open[i].$k !== k || (x === "e" ? !/[bc]/.test(open[i].data[1]) : open[i].data[1] !== x)));
      // (none: its opening comment is nowhere before it - a parser moved one of the two - and it closes nothing)
      if (i < 0) continue;
      while (open.length > i + 1) done(open.pop());
      const s = open.pop();
      done(s, up.call(s) === up.call(c) && c);
    } else if (x !== "e") {
      c.$k = k;
      const o = open[open.length - 1];
      // (too deep among the others: the server counted them, and its record says so - boundaries.ts, DEEPEST)
      if (BOUND.test(d) && ((self.__b[k] || 0)[5] & 2)) left(c, 2);
      const p = up.call(c);
      c.$n = kind.call(p) === 1 ? space.call(p) : ns;
      // (every client component the document holds, by its number, for the account boot makes: see lost)
      if (seen && /[bc]/.test(x)) seen[k] ||= c;
      // (a boundary react-dom/server wrote, and no word of where it stands: nothing of the document is hydrated)
      if (x === "c" && !where(k)[0]) anew = 1;
      if (x === "l" || x === "f") {
        // What waits is in the <template> after this comment, and THE TEMPLATE SAYS ITSELF whose it is: kind, number
        // and token stand in its own tag, which no parser parts from it. To stand after the comment is no proof: one
        // that says anything else is not taken, and it is said. (Of a text nothing is asked: it has no attributes)
        const n = c.nextSibling;
        const says = n instanceof HTMLTemplateElement && attr.call(n, "data-b");
        const key = x === "f" ? x + k : k;
        // (+, !: the server's word on what it holds, after what it is)
        const more = says && says.startsWith(d) ? says.slice(d.length) : 0;
        if (slots[key]) continue;
        if (!/^[+!]?$/.test(more)) {
          lost("?", 1);
          continue;
        }
        // (its content, never the control a form has under that name)
        const t = inside.call(n);
        // (+: elements of SVG's or MathML's, which the server wrote in the one <svg> or <math> that makes them so.
        // It goes, and what it holds stands in its place)
        const wrapper = more === "+" && head.call(t);
        let w;
        if (wrapper) (w = space.call(wrapper)), wrapper.replaceWith(...wrapper.childNodes);
        // (!: it failed on the server, and is not there: see place)
        scan(t, (slots[key] = { t, q: {}, l: [], z: more === "!", w }).q, w);
      } else open.push(c);
    }
  }
  while (open.length) done(open.pop());
}

// The page between its layouts (boundaries.ts, PageHolder: `s`, the first of its two comments). The client
// components of the page are drawn in the boundary a hydrated page is rendered in (Stopped: makeRouteBoundary), so
// an error no error boundary of the app caught, thrown by one of them, is caught as it is on a hydrated page: the
// page's ErrorBoundary export, or the plain notice, is drawn where the page stood (Fallen), the layouts and their
// client components stay as they are, and the app's onClientError is told.
function InPage({ s }) {
  // (its record: [-1, [the reference of the page's ErrorBoundary export]], the reference read as a component's is)
  let fallback;
  try {
    fallback = named$(self.__b[s.$k][1][0]);
  } catch {}
  // <navigation>
  if (s.$f) fallback = s.$f;
  // </navigation>
  return h(Stopped || Fragment, Stopped && { s, fallback: fallback || void 0, report: told }, h(Heap, { t: s.$t }));
}
// What is shown in the page's stead, between the page's two comments. What stood there - the server's markup, and
// what the page's client components drew - goes when the first node of it is put there: in the commit that takes
// the page's components away and before any effect of that commit, as React replaces a hydrated page
function Fallen({ s, children }) {
  // <navigation>
  s.$d = 1;
  // </navigation>
  const [b] = useState(() => {
    const b = box(s, s.$e);
    const put = b.insertBefore;
    // (what stood there goes with the first node put; if that fails it is said once, and the notice is placed all
    // the same: an error thrown from here would be this boundary's own again, without end)
    let said;
    b.insertBefore = (n, before) => {
      try {
        b.placed();
      } catch (e) {
        said ||= (reportError(e), 1);
      }
      return put(n, before);
    };
    return b;
  });
  return createPortal(children, b);
}

// EVERY RECORD THE SERVER WROTE IS ACCOUNTED FOR. A client component of the page that is not drawn - its pair of
// comments parted by the browser's parser (left), or it stands in one that was, or no element could be made of
// it (a child of its own cut short by the parser: see closed; a record that cannot be read), or it stands among
// children that are kept after all where its record says "drawn among the elements", or its comment is nowhere
// in the document - is said, one line each, and never thrown: its nodes are all there, as the server wrote
// them, without its code. (The document is read once, what waits in a template with it: nothing is read later.)
// Whatever drops a client component tomorrow cannot do it in silence
let seen;
// (development: what is said while the page is read goes to the report as ONE error, each thing on lines of its
// own - the overlay of borgo dev shows one error, and the last of several would hide the others)
let saying;
const say = (said) => (saying ? saying.push(said) : told ? told(new Error(said), {}) : console.error(said));
// (`moved`: 1, a parser parted its comments or moved its nodes, or it stood in one that is left; 2, it stands too deep;
// 3, it waited among server children written for a drawing that are shown outside it, or the reverse: never drawn;
// otherwise its record names no component of the page, cannot be read, or its comment is nowhere. Never thrown, whatever
// shape the record has. WHAT IS SAID IS THAT ITS CODE DOES NOT RUN, and no more: where a client component around it is
// drawn anew by React - it hydrates a document that is not the one it would have written - its nodes may go with it)
const lost = (k, moved, suspense) => {
  let name = suspense ? "<Suspense>" : "<?>";
  try {
    const r = self.__b[k];
    if (Array.isArray(r)) name = "<" + ((named$(r[0]) || 0).name || String(r[0]).replace(/^,/, "").slice(0, 40)) + ">";
  } catch {}
  if (process.env.NODE_ENV !== "production") {
    say(moved > 2 ? "borgo: " + name + " is not drawn, nor what it holds: the server children it stands in were written for an <svg> or a <math>, and are shown outside it. Nothing of " + name + " is in the document: a production page does the same, and says only that. Write the <svg> or <math> around them in the server component." : moved === 1 ? "borgo: the browser moved nodes in or around " + name + ": the HTML is not valid where it stands (often raw HTML with an unclosed or extra tag, or an element where HTML does not allow it - a <div> in a <p>, a <tr> without its <tbody>). " + name + " is left without its code: a production page does the same, and says only that." : moved ? "borgo: " + name + " stands more than 100 client components deep, which is deeper than a browser can be counted on to draw. " + name + " and what stands in it are left without their code: a production page does the same, and says only that. Flatten the list (every reply beside the others, with its depth as a number), or make the whole thread one client component." : "borgo: " + name + " is not drawn: what the server recorded of it cannot be read here, or its place is not in the document. " + name + " is left without its code: a production page does the same, and says only that.");
  } else console.error("borgo: " + (moved === 1 ? "the browser moved nodes of " + name : name + (moved === 2 ? " stands more than 100 client components deep" : " is not drawn")) + (moved > 2 ? "" : ", left without its code"));
};
const led = [];
let root;
function Page() {
  // (what it returns: React takes this tree away for one reason only, an error nothing caught - not an error
  // boundary of the app, not the page's own boundary above: one thrown by a client component of a layout. What
  // the server components wrote goes with the client components, from the element the page is the content of,
  // and in its place is the plain notice, see boot)
  useLayoutEffect(() => (unlead(led), () => void clear.call(root, "")), []);
  return h(Heap, { t: tops });
}
// <navigation>
let begin;
export const kit = () => ({ h, Slot, slots, owns, now, drop, flushSync, root, tops, call, fragment, home: body.call(document), begin });
// The router of pages by data (navigation-router.ts), asked for when the page is at rest or a link is come to. Until it
// is here a link loads a document, and so does a step through history to an entry that an earlier life of this document
// pushed: at once after a reload or a step back, which are when there are such entries
export const travel = (nav) => {
  const files = self.__BORGO_NAV__;
  // (a tab that began with a hydrated page: mount.ts has the links there)
  if (!files || self.__bt?.on) return;
  const here = () => location.href.split("#")[0];
  const was = here();
  const pop = () => here() !== was && !location.reload();
  addEventListener("popstate", pop);
  let asked;
  const ask = () => {
    asked ||= import(new URL(files[1], import.meta.url)).then((router) => {
      removeEventListener("popstate", pop);
      pop() || router.start(nav);
    }, () => 1);
  };
  for (const type of ["pointerover", "focusin", "touchstart"]) addEventListener(type, ask);
  performance.getEntriesByType("navigation")[0]?.type !== "navigate" ? ask() : (self.requestIdleCallback || setTimeout)(ask);
};
// </navigation>

const nothing = () => {};
// WHAT REACT HAS NOT PUT IN ITS PLACE YET IS PUT THERE FIRST. A part of the page that came late is in the document
// before it is in its place: React's own script ($RC) queues it ($RB), and moves it in ($RV) with the next frame, or
// up to 300 ms after the first paint, or in a view transition. A page read in between has its fallback where the part
// belongs, and the part where it does not. So what is queued is moved in now, by React's own instruction on its own
// queue. Where that instruction does it in a view transition it is waited for, and only until it has been moved in - which
// comes before the animation, and does not depend on how long that is. Two things are waited for by name: a transition
// that began before this script ran, whose parts are in no list any more, until it has moved them; and one that ours
// stands behind, which React starts when that one has ENDED - and an app's animation may never end: it is told to, as
// soon as it is on the way (`was`: the one waited for last. Everything of the document has arrived: this is a module)
function placed(then, was) {
  const q = self.$RB;
  const full = () => Array.isArray(q) && q[0];
  const before = document.__reactViewTransition;
  let t, o;
  const go = () => {
    if (o) o.disconnect();
    const run = then;
    then = 0;
    if (run) placed(run, t);
  };
  try {
    // THE NAMES ARE REACT'S OWN, and a version that changes them is said: test/react-reveal.test.ts reads them in the
    // react-dom that is installed. (A function: an element of that id is what a browser answers by any name)
    if (typeof self.$RC === "function" && !(Array.isArray(q) && typeof self.$RV === "function")) throw 0;
    if (full()) self.$RV(q);
    t = document.__reactViewTransition;
    if (full()) {
      const end = () => t.skipTransition();
      if (t === before) t.ready.then(end, end);
      t.finished.then(go, go);
      o = new MutationObserver(() => full() || go());
      return o.observe(document, { childList: true, subtree: true });
    }
    if (t && t !== was) return void t.updateCallbackDone.then(go, go);
  } catch {
    say(process.env.NODE_ENV !== "production" ? "borgo: a part of the page that came late cannot be put in its place: this version of react-dom is not the one borgo reads. Client components of that part may be left without their code." : "borgo: this react-dom is not the one borgo reads: a late part may have no code");
  }
  then();
}

// `stopped`: makeRouteBoundary of router.ts, the boundary a hydrated page of the app is rendered in - an error no
// error boundary of the app caught is caught by it here too, and what a hydrated page shows then (the page's
// ErrorBoundary export, or the notice "This page stopped working" with the button that loads the page again) is
// drawn where the page was. `report`: told of that error (the app's onClientError; borgo dev: the overlay).
// Without `stopped` the page is left empty, as under bare React
export const boot = (...of) => placed(() => start(...of));
function start(components, wrapped = (element) => element, stopped, report) {
  table = components;
  wrap = wrapped;
  tops = {};
  anew = 0;
  told = report;
  // (what a development server said of the page while it wrote it: nesting.ts)
  seen = {};
  // (what the server said while it wrote the page - nesting.ts - first)
  if (process.env.NODE_ENV !== "production") saying = (Array.isArray(self.__bn) ? self.__bn : []).map((said) => "borgo: " + said);
  scan(document, tops);
  // (a record of any shape, and never a throw: a page whose account failed is drawn all the same)
  // (`$i`: its record says "drawn among the elements", and those children were not made elements after all, or a parser
  // took it out of them. r[5]: it stood in a fallback React may have taken away)
  for (let k = 1, r, s; k < (self.__b || 0).length; k++)
    try {
      if (!Array.isArray((r = self.__b[k])) || r[0] === -1) continue;
      if (!(s = own(seen, k))) r[5] & 1 || lost(k, 1);
      else if (s.$i && !s.$i.E) leave([s]);
    } catch {}
  seen = 0;
  if (process.env.NODE_ENV !== "production") {
    const all = saying;
    saying = 0;
    if (all.length) say(all.join("\n\n"));
  }
  const firsts = order(tops);
  // (a slot in a template, or in one, is not in the document: it is never hydrated)
  // (nor is one inside a boundary that is left as it stands: see left)
  if (!anew) for (const k in slots) for (const p of [slots[k], ...(slots[k].x || [])]) if (!p.q.E && p.n && p.n[0].isConnected && !p.g) adopt(p);
  // <navigation>
  // A tab that comes to its first page by data from one hydrated whole: there is no client component to hydrate, and the
  // root is made in the element it is given
  const at = arguments[4];
  begin = (at) => flushSync(() => start(components, wrapped, stopped, report, at));
  if (at) anew = 1, call(at, "appendChild", (firsts[0] = comment()));
  // </navigation>
  if (!firsts[0]) return;
  // The element the page is the content of: the outermost one with that id AROUND the first client component the
  // runtime found by its own marker - never whatever element of the document answers to the id, which data may be
  root = body.call(document);
  // (asked of the element's attributes, not of the element: a form answers `id` with its control of that name)
  for (let n = up.call(firsts[0]); n && kind.call(n) === 1; n = up.call(n)) if (attr.call(n, "id") === "root") root = n;
  Stopped = stopped && stopped(Component, h, (shown, me) => h(Fallen, { s: me.props.s }, shown), () => location.reload());
  const all = stopped ? h(stopped(Component, h, (notice) => createPortal(notice, root)), { report: told }, h(Page)) : h(Page);
  // a root whose container holds nothing but the way to the first client component, and so on (lead, unlead)
  const first = comment();
  const container = { nodeType: 1, tagName: "DIV", nodeName: "DIV", namespaceURI: home(), ownerDocument: document, parentNode: null, firstChild: first, addEventListener: nothing, removeEventListener: nothing };
  const options = { identifierPrefix: "b" };
  if (anew) createRoot(container, options).render(all);
  else {
    lead(led, first, firsts);
    hydrateRoot(container, all, options);
  }
}

// for a test that loads one document after another into one runtime; an entry has one document and never calls it
let heardBy;
export function forget() {
  for (const k in slots) delete slots[k];
  // (the listeners are the document's: a new document has none)
  if (heardBy !== document) for (const k in heard) delete heard[k];
  heardBy = document;
  unlead(led);
}

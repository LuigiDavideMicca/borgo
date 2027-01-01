// The comparison pages, and what is done to each. A page is a tree of server components (plain functions, no
// hooks) with the client components of client.ts in it. `run` is given the helpers of browser.ts; whatever it and
// the components log is compared between plain React and borgo, in a browser (e2e/boundaries-tree.e2e.ts).
// @ts-nocheck
import { Component, Fragment, Suspense, StrictMode, createElement as h, useId } from "react";
import { Kept } from "../../src/kept";
import { pages as waits } from "./waits";
import { grammar } from "./grammar";
import { OnlyIfDrawn as GUARD } from "../../src/only-if-drawn";
import { GateIn, CountIn, OwnIn, SusIn, RowGate, Gives, Needs, Hand, Shows, Zeros, TurnInside, Bare, GateBox, FormGone, PassShell, PageFailed, Redraw, KlassPeek, LateWays, SlowPeek, FormBtn, FormCard, FormIn, Kinds, LateDump, LateRead, Around, Framed, LateDraw, Theme, Again, PeekLate, Census, CloneDeep, Deep, MapDeep, Inject, Peek, Pick, Tab, Tabs, Twice, Wrap, Toggle, Btn, Bomb, Catch, ClickCard, Counter, Deferred, Driver, Hider, IdBox, Popper, Probe, Provider, StoreView, StrictShell, Sus, T, Themed, Wait, effects, ids, release, snap } from "./client";

const two = (kind, slow) => () => h("main", null, h("p", null, h(Counter, { name: "A" })), h("p", null, h(Counter, { name: "B", slow })), h(Driver, { kind, targets: ["A", "B"] }));

// server components that make the place of what they draw in React's tree another one: one that calls useId, a
// class, the function of a Consumer, and lists so long and so deep that the place does not fit thirty bits
function WithId({ children }) {
  return h("section", { "data-own": useId().length > 0 }, children);
}
class Klass extends Component {
  render() {
    return h("section", null, this.props.children);
  }
}
const far = (n, leaf) => (n ? h("div", null, Array.from({ length: 33 }, (_, i) => (i === 32 ? h(Fragment, { key: i }, far(n - 1, leaf)) : null))) : leaf);

export const scenarios = [
  {
    id: "useId-places",
    title: "useId below a server component that calls useId, a class, a Consumer, and seven lists of thirty-three deep",
    Page: () =>
      h(
        "main",
        null,
        h(WithId, null, h(IdBox, { name: "a" }), h(WithId, null, h(IdBox, { name: "b" }))),
        h(Klass, null, h("p", null, h(IdBox, { name: "c" })), h(IdBox, { name: "d" })),
        h(Theme.Consumer, null, (theme) => [h(IdBox, { key: 1, name: "e" }), h("i", { key: 2 }, theme), h(ClickCard, { key: 3, name: "card" }, h(Klass, null, h(IdBox, { name: "f" })))]),
        far(7, h(IdBox, { name: "g" })),
      ),
    async run({ log }) {
      const names = ["a", "b", "c", "d", "e", "f", "g"];
      const dom = [...document.querySelectorAll("[data-id]")].map((el) => el.id);
      log("ids in the document are unique: " + (new Set(dom).size === dom.length && dom.length === names.length));
      log("the hook's values are unique: " + (new Set(Object.values(ids)).size === names.length));
      for (const name of names) log(`${name}: the hook's value is the id the server wrote: ${document.querySelector(`[data-id="${name}"]`).id === ids[name]}`);
    },
  },
  {
    id: "batch",
    title: "two setState on two boundaries in one click: one commit? order of effects",
    Page: two("plain"),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "flushSync",
    title: "flushSync around two setState on two boundaries",
    Page: two("flushSync"),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "transition",
    title: "startTransition updating two boundaries, nothing suspends",
    Page: two("transition"),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "transition-suspends",
    title: "useTransition updating two boundaries, one of them suspends: atomic? isPending?",
    Page: two("transition", true),
    async run({ click, log, settle }) {
      await click(".go");
      log("while B waits [" + snap() + "]");
      release("B1");
      await settle();
      log("after B came [" + snap() + "]");
    },
  },
  {
    id: "store",
    title: "useSyncExternalStore read by two boundaries, the store changes in a click",
    Page: () => h("main", null, h("p", null, h(StoreView, { name: "S1" })), h("p", null, h(StoreView, { name: "S2" })), h(Driver, { kind: "store", targets: [] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "server-suspense",
    title: "a Suspense written by a server component around a client component that suspends later, outside a transition",
    Page: () => h("main", null, h(Suspense, { fallback: h("p", { "data-v": "srvfb" }, "server fallback") }, h("div", null, h("em", { "data-v": "srvtext" }, "server text"), h(Sus, { name: "s" }))), h(Counter, { name: "A" })),
    async run({ click, log, settle }) {
      await click(".sus-s");
      log("while it waits [" + snap() + "]");
      release("s");
      // (React holds a fallback it has shown for 300 ms before it shows the content again)
      await settle(450);
      log("after it came [" + snap() + "]");
    },
  },
  {
    id: "server-suspense-transition",
    title: "the same, in a transition",
    Page: () => h("main", null, h(Suspense, { fallback: h("p", { "data-v": "srvfb" }, "server fallback") }, h("div", null, h("em", { "data-v": "srvtext" }, "server text"), h(Sus, { name: "s", transition: true }))), h(Counter, { name: "A" })),
    async run({ click, log, settle }) {
      await click(".sus-s");
      log("while it waits [" + snap() + "]");
      release("s");
      // (React holds a fallback it has shown for 300 ms before it shows the content again)
      await settle(450);
      log("after it came [" + snap() + "]");
    },
  },
  {
    id: "client-suspense",
    title: "a client Suspense around server children holding a client component that suspends later",
    Page: () => h("main", null, h(Wait, null, h("div", null, h("em", { "data-v": "srvtext" }, "server text"), h(Sus, { name: "s" })))),
    async run({ click, log, settle }) {
      await click(".sus-s");
      log("while it waits [" + snap() + "]");
      release("s");
      // (React holds a fallback it has shown for 300 ms before it shows the content again)
      await settle(450);
      log("after it came [" + snap() + "]");
    },
  },
  {
    id: "client-suspense-transition",
    title: "the same, in a transition",
    Page: () => h("main", null, h(Wait, null, h("div", null, h("em", { "data-v": "srvtext" }, "server text"), h(Sus, { name: "s", transition: true })))),
    async run({ click, log, settle }) {
      await click(".sus-s");
      log("while it waits [" + snap() + "]");
      release("s");
      // (React holds a fallback it has shown for 300 ms before it shows the content again)
      await settle(450);
      log("after it came [" + snap() + "]");
    },
  },
  ...["render", "effect", "handler"].map((when) => ({
    id: "error-" + when,
    title: `a client error boundary around server children holding a client component that throws (${when})`,
    Page: () => h("main", null, h(Catch, null, h("div", null, h("em", { "data-v": "srvtext" }, "server text"), h(Bomb, { when }), h(Counter, { name: "sibling" }))), h(Counter, { name: "outside" })),
    async run({ click, log }) {
      await click(".bomb");
      log("end [" + snap() + "]");
    },
  })),
  {
    id: "error-uncaught",
    title: "a client component throws while it renders and no error boundary is above it",
    Page: () => h("main", null, h("em", { "data-v": "srvtext" }, "server text"), h("p", null, h(Bomb, { when: "render" })), h(Counter, { name: "other" })),
    async run({ click, log }) {
      await click(".bomb");
      const root = document.getElementById("root");
      log("end [" + snap() + "] the notice: " + (root.querySelector(":scope > main[data-borgo-error]")?.outerHTML ?? "none") + ", alone in #root: " + (root.childNodes.length === 1));
    },
  },
  // A page between its layouts (`Layout`: a server component around it, as _layout.tsx is). An error no error
  // boundary of the app caught, thrown by a client component of the page, costs the page and nothing else: the
  // layout's markup stays, its client components keep their state and go on answering, the page's ErrorBoundary
  // export is shown where there is one and the plain notice where there is none, and onClientError is told once
  ...([
    ["error-page-in-layout", "a click", "render", undefined, "the plain notice"],
    ["error-page-fallback", "a click", "render", PageFailed, "the page's ErrorBoundary export"],
    ["error-page-first-render", "the browser's first render", "first", undefined, "the plain notice"],
    ["error-page-first-render-fallback", "the browser's first render", "first", PageFailed, "the page's ErrorBoundary export"],
  ] as [string, string, string, typeof PageFailed | undefined, string][]).map(([id, when, how, ErrorBoundary, shown]) => ({
    id,
    title: `a client component of the page throws in ${when}, between layouts: ${shown} where the page stood, the layout as it was, onClientError told once`,
    Layout: Shell,
    ErrorBoundary,
    Page: () => h("article", null, h("em", { "data-v": "srvtext" }, "server text"), h("p", null, h(Bomb, { when: how })), h(Counter, { name: "inpage" })),
    async run({ click, log, settle }) {
      const header = document.querySelector(".shell > header");
      const footer = document.querySelector(".shell > footer");
      if (how === "render") await click(".bomb");
      await settle(100);
      const main = document.querySelector(".shell > main");
      log("in place of the page: " + (main ? main.innerHTML.replace(/<!--.*?-->/g, "") : "NO MAIN"));
      log("the layout's nodes are the ones it had: " + (document.querySelector(".shell > header") === header && document.querySelector(".shell > footer") === footer && footer.textContent === "foot"));
      await click(".go");
      log("end [" + snap() + "]");
    },
  })),
  {
    id: "context",
    title: "a context value changed by a click: does every reader below have it in the same commit",
    Page: () => h("main", null, h(Provider, null, h("p", null, h(Themed, { name: "t1" })), h(Themed, { name: "t2" }))),
    async run({ click, log }) {
      await click(".flip");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "context-transition",
    title: "a context value changed in a transition, a reader in a nested boundary suspends on the new value",
    Page: () => h("main", null, h(Provider, null, h("p", null, h(Themed, { name: "t1" })))),
    async run({ click, log, settle }) {
      await click(".flipT");
      log("while the reader waits [" + snap() + "]");
      release("theme");
      await settle();
      log("after it came [" + snap() + "]");
    },
  },
  {
    id: "deferred",
    title: "useDeferredValue handed down by context to a nested boundary that suspends on the new value",
    Page: () => h("main", null, h(Deferred, null, h("p", null, h(Themed, { name: "t1" })))),
    async run({ click, log, settle }) {
      await click(".type");
      log("while the reader waits [" + snap() + "]");
      release("theme");
      await settle();
      log("after it came [" + snap() + "]");
    },
  },
  {
    id: "activity",
    title: "Activity in a client component around server children holding a client component: hidden, then visible",
    Page: () => h("main", null, h(Hider, null, h("p", null, h("em", { "data-v": "srvtext" }, "server text"), h(Counter, { name: "A" })))),
    async run({ click, log }) {
      await click(".hide");
      log("hidden [" + snap() + "]");
      await click(".hide");
      log("visible again [" + snap() + "]");
    },
  },
  {
    id: "useId",
    title: "useId: unique in the document, and the hook's value is the id in the DOM",
    Page: () => h("main", null, h(IdBox, { name: "a" }), h("p", null, h(IdBox, { name: "b" })), h(ClickCard, { name: "card" }, h("p", null, h(IdBox, { name: "c" })), h(IdBox, { name: "d" }))),
    async run({ log }) {
      const dom = [...document.querySelectorAll("[data-id]")].map((el) => el.id);
      log("ids in the document are unique: " + (new Set(dom).size === dom.length && dom.length === 4));
      log("the hook's values are unique: " + (new Set(Object.values(ids)).size === 4));
      for (const name of ["a", "b", "c", "d"]) log(`${name}: the hook's value is the id the server wrote: ${document.querySelector(`[data-id="${name}"]`).id === ids[name]}`);
    },
  },
  {
    id: "hide-show",
    title: "a client component stops drawing its server children and draws them again: state of a client component among them",
    Page: () => h("main", null, h(Toggle, null, h("p", null, h("em", { "data-v": "srvtext" }, "server text"), h(Btn, { name: "kept" })))),
    async run({ click, log }) {
      await click(".btn-kept");
      await click(".toggle");
      log("not drawn [" + snap() + "]");
      await click(".toggle");
      log("drawn again [" + snap() + "]");
    },
  },
  {
    id: "typed",
    title: "text typed and focus taken before the script ran, in a field of a boundary nested in server children",
    Page: () => h("main", null, h(ClickCard, { name: "outer" }, h("p", null, h(Btn, { name: "inner" }))), h(Btn, { name: "top" })),
    prepare() {
      for (const name of ["inner", "top"]) document.querySelector(".in-" + name).value = "typed " + name;
      document.querySelector(".in-inner").focus();
      this.nodes = [...document.querySelectorAll("input")];
    },
    async run({ log }) {
      const now = [...document.querySelectorAll("input")];
      log("the same input nodes: " + now.every((n, i) => n === this.nodes[i]));
      log("typed text: " + now.map((n) => n.value).join(" | "));
      log("focus is on: " + (document.activeElement && document.activeElement.className));
    },
  },
  {
    id: "events",
    title: "capture and bubble order through a boundary nested in server children, stopPropagation, focus, and one commit for both",
    Page: () => h("main", null, h(ClickCard, { name: "outer" }, h("p", null, h(Btn, { name: "inner" })), h("p", null, h(Btn, { name: "stopper", stop: true })), h("p", { className: "srv" }, "server text"))),
    async run({ click, log }) {
      await click(".btn-inner");
      await click(".btn-stopper");
      await click(".srv");
      document.querySelector(".in-inner").focus();
      await click(".in-stopper", "focus");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "portal",
    title: "a portal drawn by a boundary nested in server children: does a click in it reach the client component around",
    Page: () => h("main", null, h(ClickCard, { name: "outer" }, h("p", null, h(Popper, null)))),
    async run({ click, log }) {
      await click(".inportal");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "strict",
    title: "StrictMode written by a server component, and by a client component around server children (development build)",
    Page: () => h("main", null, h(StrictMode, null, h("div", null, h(Probe, { name: "under-server-strict" }))), h(StrictShell, null, h("p", null, h(Probe, { name: "nested-under-client-strict" }))), h(Probe, { name: "plain" })),
    async run({ log }) {
      for (const name of ["under-server-strict", "nested-under-client-strict", "plain"]) log(`${name}: effects ran ${effects[name]} time(s), double render: ${T.renders[name] > 1}`);
    },
  },
  // ---- server children read as elements by the component they are handed to (every page here is served with
  // them crossing so, one level deep as server.ts has it; `elements`: as deep as that number)
  {
    id: "children-count",
    title: "Children.count/toArray/map over host elements, a text, a number, null, false, a keyed list and a Fragment",
    Page: () => h("main", null, h(Wrap, null, h("a", { href: "/one" }, "one"), "text", 7, null, false, [h("b", { key: "x" }, "x"), h("b", { key: "y" }, "y")], h(Fragment, null, h("i", null, "f1"), h("i", null, "f2")), h("p", { className: "deep" }, h("em", null, "deep"), " markup"))),
    async run({ log }) {
      log("end [" + snap() + "] " + document.querySelectorAll("ul > li").length + " li, deep: " + document.querySelector("li > p.deep > em").textContent);
    },
  },
  {
    // the keys the document does not hold twice: one that follows the one before it in its list, one that an
    // attribute of the element says (id, data-key, data-id) - and the ones beside them that are written: a key that
    // only looks like the next, an attribute that is another value, a key after a gap, a duplicate, a key with
    // digits past what a number holds, a Fragment's and a client component's
    id: "keys-by-rule",
    title: "keys that follow one another or stand in an attribute, at the first level and inside a child, as the component reads them",
    Page: () => {
      const rows = (tag) => [
        h(tag, { key: "u7", id: "u7" }, "a"),
        h(tag, { key: "u8" }, "b"),
        h(tag, { key: "u9", "data-key": "u9" }, "c"),
        h(tag, { key: "k3", "data-id": "k3" }, "d"),
        h(tag, { key: "k5", id: "other" }, "e"),
        h(tag, { key: "k6" }, "f"),
        h(tag, { key: "k6x" }, "g"),
        h(tag, { key: "09" }, "h"),
        h(tag, { key: "10" }, "i"),
        h(tag, { key: "99999999999999999999" }, "j"),
        h(tag, { key: "100000000000000000000" }, "k"),
        h(Fragment, { key: "f1" }, h("u", null, "u")),
        h(Fragment, { key: "f2" }, h("u", null, "v")),
        h(Counter, { key: "c1", name: "K" + tag }),
        h(tag, { key: "c2" }, "l"),
      ];
      return h("main", null, h(Census, null, rows("p")), h(LateDump, null, h("section", null, rows("li"))), h(Driver, { kind: "plain", targets: ["Kp", "Kli"] }));
    },
    async run({ click, log }) {
      await click(".look");
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-keys",
    title: "the keys of a list of fifty rows, and a keyed Fragment, as the component reads them",
    Page: () => h("main", null, h(Wrap, null, Array.from({ length: 50 }, (_, i) => h("a", { key: "row" + i, href: "/r/" + i, className: "row" }, h("strong", null, "row " + i), h("span", null, " of fifty"))), h(Fragment, { key: "frag" }, h("u", null, "u")))),
    async run({ log }) {
      log("end " + document.querySelectorAll("ul > li").length + " li, " + document.querySelectorAll("li > a.row > strong").length + " rows, last: " + document.querySelector("li:nth-child(50)").textContent);
    },
  },
  {
    id: "children-clone",
    title: "cloneElement: a class, a handler and a ref on a child a server component wrote, its own props read",
    Page: () => h("main", null, h(Inject, null, h("a", { href: "/pricing", className: "cta", id: "cta" }, h("strong", null, "See"), " pricing")), h(Inject, null, h("button", { className: "plain", type: "button" }, "text only"))),
    async run({ click, log }) {
      await click("#cta");
      await click("#cta");
      await click("button.plain");
      // (its attributes and its elements: between them borgo keeps comments of its own, which are no part of the page)
      const cta = document.querySelector("#cta");
      log("end [" + snap() + "] " + [...cta.attributes].map((a) => a.name + "=" + a.value).join(" ") + " | " + [...cta.children].map((c) => c.outerHTML).join(""));
    },
  },
  {
    id: "children-compound",
    title: "a compound component finds its <Tab>s by type, reads their props, draws one: the other is shown by a click",
    Page: () => h("main", null, h(Tabs, null, h(Tab, { name: "one", key: "k1" }, h("p", null, h("b", null, "first"), " tab")), h("hr", null), h(Tab, { name: "two", key: "k2" }, h("p", null, h("b", null, "second"), " tab"), h(Counter, { name: "intab" })))),
    async run({ click, log }) {
      await click(".tab-two");
      log("two [" + snap() + "]");
      await click(".tab-one");
      await click(".tab-two");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-conditional",
    title: "conditional rendering by a child's own props: some children drawn, the others shown by a click",
    Page: () => h("main", null, h(Pick, null, h("p", { "data-kind": "a", "data-v": "a1" }, h("b", null, "a"), " one"), h("p", { "data-kind": "b", "data-v": "b1" }, h("b", null, "b"), " one"), h("p", { "data-kind": "a", "data-v": "a2" }, "a two"), h("p", { "data-kind": "b", "data-v": "b2" }, h(Counter, { name: "inb" })))),
    async run({ click, log }) {
      await click(".pick");
      log("b [" + snap() + "]");
      await click(".pick");
      await click(".pick");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-nested",
    title: "a client component among the children, and one inside a server child: counted, wrapped, and each updates",
    Page: () => h("main", null, h(Wrap, null, h(Counter, { name: "A" }), h("p", null, "in a server child: ", h(Counter, { name: "B" })), h(IdBox, { name: "id1" }), h("div", null, h(IdBox, { name: "id2" }))), h(Driver, { kind: "plain", targets: ["A", "B"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-nested-wrap",
    title: "a client component that reads its children, among the children of another that does",
    Page: () => h("main", null, h(Wrap, { name: "outer" }, h(Wrap, { name: "inner" }, h("a", { href: "/x" }, "x"), h("a", { href: "/y" }, "y")), h(Toggle, null, h("p", { "data-v": "toggled" }, h("b", null, "shown"))))),
    async run({ click, log }) {
      await click(".toggle");
      log("hidden [" + snap() + "]");
      await click(".toggle");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-suspense",
    title: "a Suspense and a text-only child among the children, drawn twice where they are only text",
    Page: () => h("main", null, h(Wrap, null, h(Suspense, { fallback: h("i", null, "wait") }, h("p", null, h("b", null, "inside"))), h("span", null, "tail")), h(Twice, null, h("q", null, "said twice"))),
    async run({ log }) {
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-peek",
    title: "the children of a child, read one level further down",
    Page: () => h("main", null, h(Peek, null, h("ul", null, h("li", null, "1"), h("li", null, h("b", null, "2")), h("li", null, "3")))),
    async run({ log }) {
      log("end [" + snap() + "] " + document.querySelector("[data-v=peek]").getAttribute("data-inner"));
    },
  },
  {
    id: "children-peek-3",
    title: "three levels read below a child: what each holds is what React hands a component there",
    Page: () => h("main", null, h(Deep, { levels: 3 }, h("section", null, h("ul", { key: "list", className: "l" }, h("li", null, h("b", null, "1"), " one"), h("li", { key: "two" }, "2")), "between", null, h("p", null, "tail")))),
    async run({ log }) {
      log("end [" + snap() + "] " + document.querySelectorAll("section > ul > li").length + " li, " + document.querySelector("li > b").textContent);
    },
  },
  {
    id: "children-clone-deep",
    title: "cloneElement of a grandchild: a class, a handler and a count on each item of a list a server component wrote",
    Page: () => h("main", null, h(CloneDeep, null, h("ul", { className: "list" }, h("li", null, h("b", null, "a"), " item"), "text", h("li", { className: "second" }, "b")))),
    async run({ click, log }) {
      await click(".item0");
      await click(".item0");
      await click(".item2");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-map-deep",
    title: "Children.map over the children of a child: markup, a text, null, a list and a client component, each wrapped",
    Page: () => h("main", null, h(MapDeep, null, h("div", null, h("p", null, h("em", null, "one")), "two", null, [h("u", { key: "k" }, "three")], h(Counter, { name: "M" }))), h(Driver, { kind: "plain", targets: ["M"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "] " + document.querySelectorAll("span.m").length + " spans, n=" + document.querySelector("i.n").textContent + ", " + document.querySelector("span.m > p > em").textContent);
    },
  },
  {
    id: "children-deep-client",
    title: "a client component, one that uses useId and a Suspense two levels down, read by the component around",
    Page: () => h("main", null, h(Deep, { levels: 2 }, h("div", null, h(Counter, { name: "D" }), h(IdBox, { name: "inline" }), h(Suspense, { fallback: h("i", null, "wait") }, h("p", null, h("b", null, "in"))), h("p", null, h(IdBox, { name: "below" })))), h(Driver, { kind: "plain", targets: ["D"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-twice",
    title: "children that hold markup drawn in two places, hidden and shown again",
    Page: () => h("main", null, h(Toggle, null, h(Twice, null, h("p", { className: "tw" }, h("b", null, "said"), " twice"), h("em", null, h("u", null, "and"), " again")))),
    async run({ click, log }) {
      log("drawn [" + snap() + "] " + document.querySelectorAll("p.tw > b").length + " b, " + document.querySelectorAll("em > u").length + " u");
      await click(".toggle");
      await click(".toggle");
      log("end [" + snap() + "] " + document.querySelectorAll("p.tw > b").length + " b, " + document.querySelectorAll("em > u").length + " u");
    },
  },
  {
    id: "children-twice-client",
    title: "children drawn in two places with a client component in their markup: each copy is a component of its own",
    Page: () => h("main", null, h(Twice, null, h("p", null, h("b", null, "copy "), h(Counter, { name: "T" }), h(IdBox, { name: "tw" }))), h(Driver, { kind: "plain", targets: ["T"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "] ids differ: " + (new Set([...document.querySelectorAll("[data-id=tw]")].map((el) => el.id)).size === 2));
    },
  },
  {
    id: "children-values",
    title: "undefined, null, false, true, an empty string, 0, lists in lists and markup in one list of children",
    Page: () => h("main", null, h(Census, null, undefined, null, false, true, "", 0, "text", 7, [h("b", { key: "x" }, "x"), [undefined, null, h("i", { key: "y" }, "y"), ["deep", 0, ""]], false], h("p", null, undefined, "in", null, 0, false)), h(Census, null, [undefined, [null, [true]]]), h(Census, null, 0)),
    async run({ log }) {
      log("end [" + snap() + "] " + [...document.querySelectorAll("[data-v=census]")].map((el) => el.childNodes.length + ":" + el.textContent).join(" | "));
    },
  },
  {
    id: "children-empty",
    title: "children that are undefined, an empty string, null: what a component is handed and counts",
    Page: () => h("main", null, h(Census, null, undefined), h(Census, null, ""), h(Census, null, null)),
    async run({ log }) {
      log("end [" + snap() + "] " + [...document.querySelectorAll("[data-v=census]")].map((el) => el.childNodes.length + ":" + el.textContent).join(" | "));
    },
  },
  {
    id: "children-iterable",
    title: "an iterable among the children: a Set, a Map's values and a generator's result",
    Page: () => {
      function* gen() {
        yield h("b", { key: "g1" }, "g1");
        yield "g2";
        yield null;
      }
      return h("main", null, h(Census, null, new Set([h("i", { key: "s1" }, "s1"), "s2"]), "mid", h("p", null, new Map([["k", h("u", { key: "m1" }, "m1")]]).values())), h(Census, null, gen()));
    },
    async run({ log }) {
      log("end [" + snap() + "] " + [...document.querySelectorAll("[data-v=census]")].map((el) => el.childNodes.length + ":" + el.textContent).join(" | "));
    },
  },
  {
    id: "lib-inner-html",
    title: "a child with dangerouslySetInnerHTML among the children: read by the component, kept by the browser, there after a render",
    Page: () => h("main", null, h(Again, null, h("div", { className: "raw", dangerouslySetInnerHTML: { __html: "<b>raw</b> &amp; <i title=\"t\">html</i><!-- a comment -->" } }), h("p", null, "after")), h(Peek, null, h("section", { dangerouslySetInnerHTML: { __html: "<em>inner</em>" } }))),
    async run({ click, log }) {
      const b = document.querySelector(".raw > b");
      await click(".again");
      await click(".again");
      log("end [" + snap() + "] " + document.querySelector(".raw").innerHTML + " | the same node: " + (document.querySelector(".raw > b") === b) + " | n=" + document.querySelector(".raw").getAttribute("data-n") + " | " + document.querySelector("section").innerHTML);
    },
  },
  {
    id: "lib-typed-rerender",
    title: "text typed in an uncontrolled input and the focus, inside a child a server component wrote, across renders of the client component around it",
    Page: () => h("main", null, h(Again, null, h("form", { className: "f" }, h("label", null, "name ", h("input", { className: "field", name: "who", defaultValue: "start" })), h("textarea", { className: "area", defaultValue: "note" }), h("select", { className: "sel", defaultValue: "b" }, h("option", { value: "a" }, "A"), h("option", { value: "b" }, "B"), h("option", { value: "c" }, "C")), h("input", { type: "checkbox", className: "box", defaultChecked: true })))),
    async run({ click, log }) {
      const q = (s) => document.querySelector(s);
      const before = [q(".field"), q(".area"), q(".sel"), q(".box")];
      log("first: " + [q(".field").value, q(".area").value, q(".sel").value, q(".box").checked].join("/"));
      await click(".field", "focus");
      q(".field").value = "typed by hand";
      q(".area").value = "a longer note";
      q(".sel").value = "c";
      q(".box").checked = false;
      await click(".again");
      await click(".again");
      log("after two renders: " + [q(".field").value, q(".area").value, q(".sel").value, q(".box").checked].join("/") + " | the same nodes: " + before.every((el, i) => el === [q(".field"), q(".area"), q(".sel"), q(".box")][i]) + " | focus: " + (document.activeElement && document.activeElement.className) + " | n=" + q(".f").getAttribute("data-n"));
      log("end [" + snap() + "]");
    },
  },
  {
    id: "time-flat",
    title: "three children, read and wrapped (one of the three pages that are timed)",
    Page: () => h("main", null, h(Wrap, null, h("p", null, "one"), h("p", null, h("b", null, "two")), "three")),
    async run({ log }) {
      log("end [" + snap() + "]");
    },
  },
  {
    id: "time-provider",
    title: "a provider around the page, its children markup with readers in it (timed)",
    Page: () => h(Provider, null, h("main", null, h("h1", null, "title"), h("section", null, h("p", null, "text ", h(Themed, { name: "t1" })), h("ul", null, h("li", null, "a"), h("li", null, h(Themed, { name: "t2" })))), h("footer", null, "end"))),
    async run({ click, log }) {
      await click(".flip");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "time-shell-5000",
    title: "PROTOTYPE (note 36): a client component that only passes on five thousand rows a server component wrote (timed)",
    Page: () => h("main", null, h(PassShell, null, h("ul", null, Array.from({ length: 5000 }, (_, i) => h("li", { key: "r" + i, className: "row" }, h("b", null, i), " row ", h("i", null, "of five thousand")))))),
    async run({ log }) {
      log("end " + document.querySelectorAll("[data-v=shell] > ul > li.row > b").length + " rows, last: " + document.querySelector("[data-v=shell] > ul > li:last-child").textContent);
    },
  },
  {
    id: "time-list-500",
    title: "five hundred keyed rows with markup in each, counted and wrapped (timed)",
    Page: () => h("main", null, h(Wrap, null, Array.from({ length: 500 }, (_, i) => h("p", { key: "r" + i, className: "row" }, h("b", null, i), " row ", h("i", null, "of five hundred"))))),
    async run({ log }) {
      log("end " + document.querySelectorAll("[data-v=wrap] > li > p.row > b").length + " rows, last: " + document.querySelector("[data-v=wrap] > li:last-child").textContent);
    },
  },
  {
    id: "siblings-order",
    title: "nine client components side by side, and three more in a server child of one: mounted, and their effects run, in the order of the page",
    Page: () => h("main", null, ["A", "B", "C", "D", "E"].map((name) => h(Counter, { key: name, name })), h(IdBox, { name: "i1" }), h(Wrap, null, h(Counter, { name: "W1" }), h("p", null, h(Counter, { name: "W2" }), h(IdBox, { name: "i2" }))), h(Counter, { name: "F" }), h(IdBox, { name: "i3" }), h(Driver, { kind: "plain", targets: ["A", "E", "W2", "F"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-peek-late",
    title: "the children of a child read for the first time in the browser, after a click: never while the server rendered",
    Page: () => h("main", null, h(PeekLate, null, h("ul", null, h("li", { key: "a" }, "1"), h("li", null, h("b", null, "2")), "three"))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-keys",
    title: "read late: keys two and three levels down",
    Page: () => h("main", null, h(LateDump, null, h("ul", null, h("li", { key: "a" }, h("b", { key: "x" }, "1"), h("i", { key: "y" }, "2")), h("li", { key: "b" }, "two"), h("li", null, [h("u", { key: "k1" }, "k"), h("u", { key: "k2" }, "l")])))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-props",
    title: "read late: props that are no attribute - a style object, a boolean, a number, dangerouslySetInnerHTML - beside ones that are",
    Page: () => h("main", null, h(LateDump, null, h("div", null, h("p", { style: { color: "red", marginTop: 2 }, hidden: true, tabIndex: 3, className: "c", "data-x": "1", "aria-label": "p" }, "styled"), h("span", { dangerouslySetInnerHTML: { __html: "<em>raw</em>" } }), h("a", { href: "/x", title: "t" }, "link"), h("input", { disabled: true, defaultValue: "v", readOnly: false }), h("b", { id: "plain", className: "x y", lang: "it", dir: "ltr", role: "note", title: "T" }, "plain")))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-texts",
    title: "read late: texts beside each other, a number, places that hold nothing, an empty text, a list in a list, a fragment",
    Page: () => h("main", null, h(LateDump, null, h("div", null, h("p", null, "a", "b", 1, null, "c", h("b", null, "d"), "e", false, undefined, ""), h("span", null, "x", h("i", null, "y"), "z"), h("q", null, 7), h("s", null, ""), h("em", null, ["one"]), h("ol", null, [h("li", { key: 1 }, "i"), [h("li", { key: 2 }, "ii")]], h("li", null, "iii")), h("dl", null, h(Fragment, null, h("dt", null, "t"), h("dd", null, "d"))), h("p", null, "  spaced  ", h("br"), "line\nbreak &amp; <tag>")))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-comments",
    title: "read late: comments and what looks like a marker among the nodes, written by the app as raw HTML",
    Page: () => h("main", null, h(LateDump, null, h("div", null, h("section", { dangerouslySetInnerHTML: { __html: "<!--~b1.zzzzzzzz--><i>raw</i><!--~/--><!-- a note -->" } }), h("p", null, h("b", null, "after"), " it"), h("article", { id: "art", dangerouslySetInnerHTML: { __html: "<!--~s0.zzzzzzzz-->x<!--~/-->" } })))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-client",
    title: "read late: client components two levels down, one with a key, one that holds server children",
    Page: () => h("main", null, h(LateDump, null, h("ul", null, h("li", null, h(Counter, { name: "L" })), h("li", null, h(Counter, { key: "k", name: "M" }), h("b", null, "x")), h("li", null, h(Wrap, null, h("i", null, "inside"), h("u", null, "too")))))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-draw",
    title: "read late and drawn: what was found is drawn in another element in place of the child",
    Page: () => h("main", null, h(LateDraw, null, h("ul", null, h("li", { key: "a", className: "one" }, h("b", null, "1"), " and ", h("i", { style: { color: "blue" } }, "2")), h("li", null, "two")))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "children-map",
    title: "a Map, and a thing of the app's own that is gone through, handed as children: each is what it was, not a list",
    Page: () => {
      const own = { *[Symbol.iterator]() { yield h("b", { key: "o1" }, "o1"); yield "o2"; } };
      return h("main", null, h(Kinds, { name: "map" }, new Map([["k1", h("u", { key: "m1" }, "v1")], ["k2", "v2"], [3, null]])), h(Kinds, { name: "own" }, own), h(Kinds, { name: "set" }, new Set(["s1", h("i", { key: "s2" }, "s2")])), h(Kinds, { name: "list" }, ["l1", h("i", { key: "l2" }, "l2")]));
    },
    async run({ log }) {
      log("end [" + snap() + "]");
    },
  },
  {
    id: "stream-suspense",
    title: "a Suspense among the children whose content the server is still waiting for when the page's first part is sent",
    // (what the server renders: a component that waits. What plain React is given is the page it comes to)
    Server: () => h("main", null, h(Wrap, null, h("b", null, "first"), h(Suspense, { fallback: h("i", null, "wait") }, h(Late, { ms: 40 }, h("p", { className: "late" }, h("u", null, "late"), " content"))), h("span", null, "tail")), h(Counter, { name: "S" }), h(Driver, { kind: "plain", targets: ["S"] })),
    Page: () => h("main", null, h(Wrap, null, h("b", null, "first"), h(Suspense, { fallback: h("i", null, "wait") }, h("p", { className: "late" }, h("u", null, "late"), " content")), h("span", null, "tail")), h(Counter, { name: "S" }), h(Driver, { kind: "plain", targets: ["S"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "] " + document.querySelectorAll("p.late > u").length + " late");
    },
  },
  {
    id: "stream-async-child",
    title: "a server component that waits, among the children of a client component: one child, drawn where it stands",
    Server: () => h("main", null, h(Census, null, h("b", { key: "a" }, "a"), h(Late, { key: "l", ms: 30 }, h("p", { className: "late" }, h("u", null, "late"))), "text", h(Late, { ms: 5 }, h(Counter, { name: "L" }))), h(Driver, { kind: "plain", targets: ["L"] })),
    // (what a client component is given of a server component is what that one DREW, under its key: the rule of
    // React's server components. The server waits for it before the client component is rendered, and writes it)
    Page: () => h("main", null, h(Census, null, h("b", { key: "a" }, "a"), h("p", { key: "l", className: "late" }, h("u", null, "late")), "text", h(Counter, { name: "L" })), h(Driver, { kind: "plain", targets: ["L"] })),
    async run({ click, log }) {
      await click(".go");
      log("end [" + snap() + "] " + document.querySelectorAll("[data-v=census] > p.late > u").length + " late");
    },
  },
];

// a layout: a server component around the page, with client components of its own
function Shell({ children }) {
  return h("div", { className: "shell" }, h("header", null, h(Counter, { name: "inlayout" }), h(Driver, { kind: "plain", targets: ["inlayout"] })), h("main", null, children), h("footer", null, "foot"));
}
// (a server component that calls no hook: where it is read on the server it is called, and what it draws stands there)
const Below = ({ children }) => h("p", { className: "below" }, children);
// What the third review of the engine left unexamined, as pages
let slow = 0;
const afterShell = (wait) => h("main", null, h("p", null, "shell"), h(Suspense, { fallback: h("p", null, "waiting") }, h(SlowPeek, { name: "s" + slow++, wait }, h("ul", null, h("li", { key: "a", title: "t" }, h("b", null, "one")), h("li", null, 2, null, h(Counter, { name: "S" }))))), h(Driver, { kind: "plain", targets: ["S"] }));
scenarios.push(
  {
    id: "late-lifted",
    title: "read late: a title, a meta and a link among server children, which react-dom/server lifts out of where they were written",
    Page: () => h("main", null, h(LateDump, null, h("div", null, h("title", null, "Lifted"), h("meta", { name: "x", content: "y" }), h("link", { rel: "author", href: "/a" }), h("b", null, "after"), h("i", { key: "k" }, "keyed")))),
    async run({ click, log }) {
      await click(".look");
      log("end " + document.querySelectorAll("title").length + " titles");
    },
  },
  {
    id: "late-class",
    title: "a class component looks into its child in its render: from the first render, and for the first time after a click",
    Page: () => h("main", null, h(KlassPeek, { name: "early", early: true }, h("ul", null, h("li", { key: "a", title: "t" }, h("b", null, "one")), h("li", null, 2, h(Counter, { name: "E" })))), h(KlassPeek, { name: "late" }, h("ol", null, h("li", { key: "k" }, h("a", { href: "/x" }, "link")), h("li", null, "two", h(Counter, { name: "K" }))))),
    async run({ click, log }) {
      await click(".klass-late");
      await click(".klass-early");
      log("end [" + snap() + "]");
    },
  },
  ...[true, false].map((early) => ({
    id: early ? "redraw-early" : "redraw-late",
    title: `a counter among server children is pressed, and then the component draws its child again around what it ${early ? "has read inside it since its first render" : "reads inside it for the first time"}: the counter keeps its state`,
    Page: () => h("main", null, h(Redraw, { early }, h("ul", null, h("li", null, h(Counter, { name: "R" })), h("li", { className: "plain" }, "text"))), h(Driver, { kind: "plain", targets: ["R"] })),
    async run({ click, log }) {
      const li = document.querySelector("li.plain");
      await click(".go");
      await click(".redraw");
      log("after the redraw [" + snap() + "], the server's <li> is still the one in the document: " + (document.querySelector("li.plain") === li));
      await click(".go");
      await click(".redraw");
      log("end [" + snap() + "]");
    },
  })),
  {
    id: "late-below",
    title: "read late: a server component below the first level of a child nobody read on the server is what it drew",
    Server: () => h("main", null, h(LateDump, null, h("div", null, h("section", null, h(Below, null, h("b", null, "x")))))),
    Page: () => h("main", null, h(LateDump, null, h("div", null, h("section", null, h("p", { className: "below" }, h("b", null, "x")))))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    // THE ONE DIFFERENCE FROM REACT that is left, and it is chosen (docs/client-navigation.md): a child that holds
    // a Suspense or a provider of the server's is KEPT - the server's markup, which React places and never reads,
    // whole when it is drawn. A component that reads into it is handed what stands for it, not the elements
    id: "kept-below",
    title: "read late: a child that holds a Suspense and a provider of the server's is kept - what the component reads there is what stands for the markup, and drawn it is whole",
    Server: () => h("main", null, h(LateRead, null, h("div", null, h(Suspense, { fallback: h("i", null, "wait") }, h("u", null, "ready")), h(Theme.Provider, { value: "dark" }, h("s", null, "provided"))))),
    Page: () => h("main", null, h(LateRead, null, h("div", null, h(Stands, null, h(Suspense, { fallback: h("i", null, "wait") }, h("u", null, "ready")), h(Theme.Provider, { value: "dark" }, h("s", null, "provided")))))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-after-shell",
    title: "a client component that waits until after the first part of the page was sent, and then looks into its child",
    Server: () => afterShell(true),
    Page: () => afterShell(false),
    async run({ click, log, settle }) {
      await settle(120);
      await click(".go");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-strict",
    title: "read late under a StrictMode a server component wrote, and under one a client component draws: in a handler, a transition's render, a memo, an effect",
    Page: () => h("main", null, h(StrictMode, null, h(LateWays, null, h("ul", null, h("li", { key: "a" }, h("b", { title: "t" }, "one")), h("li", null, 2, h(Counter, { name: "S" }))))), h(StrictShell, null, h(LateDump, null, h("p", null, h("a", { href: "/x" }, "link"), " and ", h("i", null, "more"))))),
    async run({ click, log, settle }) {
      await click(".ways");
      await settle(120);
      await click(".look");
      log("end [" + snap() + "]");
    },
  },
  {
    id: "late-transition",
    title: "read late in a transition: the handler, the render the transition asked for, a memo, a layout effect, an effect",
    Page: () => h("main", null, h(LateWays, null, h("ul", null, h("li", { key: "a" }, h("b", { title: "t" }, "one")), h("li", null, 2, h(Counter, { name: "S" }))))),
    async run({ click, log, settle }) {
      await click(".ways");
      await settle(120);
      log("end [" + snap() + "]");
    },
  },
);

// Markup a parser does not leave as it was written - a <div> in a <p>, a <div> in a <table>, a <tr> under a
// <div>, an <a> in an <a> - among server children that are read late. What the server wrote beside the slot (a
// key, an href) is paired with the nodes in order, and the nodes are not in that order any more: the read gives up
// and hands the component the slot, rather than an href on an element that holds another node's text. Plain React
// cannot hydrate such a page at all (it draws it anew), so these pages are not compared with it: they say
// themselves what the read may not be (e2e/boundaries-tree.e2e.ts, MOVED)
const lateRead = () => T.log.map(([, line]) => line).filter((line) => line.startsWith("latedump")).join(" ");
for (const [name, said, children] of [
  ["p-div", "a <div> in a <p>", () => [h("p", { key: "k" }, h("div", null, "inner"), "tail"), h("a", { href: "/h" }, "after")]],
  ["table-div", "a <div> in a <table>", () => [h("table", { key: "k" }, h("div", null, "inner")), h("a", { href: "/h" }, "after")]],
  ["tr", "a <tr> under a <div>", () => [h("div", { key: "k" }, h("tr", null, h("td", null, h("u", null, "cell")))), h("a", { href: "/h" }, "after")]],
  ["a-a", "an <a> in an <a>", () => [h("a", { key: "k", href: "/outer" }, "out", h("a", { href: "/h" }, "after")), h("i", { key: "z" }, "last")]],
]) {
  scenarios.push({
    id: "moved-" + name,
    title: `read late where a parser moved the nodes (${said}): never a prop the server wrote on an element that holds another node's text`,
    Page: () => h("main", null, h(LateDump, null, h("section", null, ...children()))),
    async run({ click, log }) {
      await click(".look");
      const read = lateRead();
      log("the read: " + read);
      log("an href on an element that holds another text: " + /<a href="\/h">(?!"after"<\/>)/.test(read));
      log("a text under a tag it was not written under: " + (/<i key:z>(?!"last"<\/>)/.test(read) || (/<tr/.test(read) && !/<td><u>"cell"/.test(read))));
    },
  });
}

// A form answers form[name] with its control of that name, before anything of its own, and the name of a control
// is data: the names the runtime kept on nodes once ($f, $e), the ones it follows from node to node, and the rest
// of what it asks an element. A click in such a form reaches React - in a form a client component drew, in one a
// server component wrote among server children, on a client component inside that one - nothing hangs (a control
// named parentNode made the walk up from a click endless), and a late read finds what stands after the form
export const FORM_NAMES = ["$f", "$e", "$l", "parentNode", "nextSibling", "nodeType", "localName", "attributes", "firstChild", "contains", "tagName", "nodeName", "namespaceURI"];
for (const field of FORM_NAMES) {
  scenarios.push({
    id: "form-named-" + field,
    title: `a form whose control is named ${field}: clicks in it reach React, nothing hangs, and what stands after it is read late`,
    Page: () =>
      h(
        "main",
        null,
        h(FormIn, { field }),
        h(FormCard, null, h("form", { className: "sf" }, h("input", { name: field, defaultValue: "" }), h("span", { className: "srv" }, "server"), h(FormBtn, { name: "inner" }))),
        h(LateDump, null, h("div", null, h("form", null, h("input", { name: field }), h("b", null, "in-form")), h("i", null, "after"), h(FormBtn, { name: "late" }))),
      ),
    async run({ click, log }) {
      await click(".cf-go");
      await click(".srv");
      await click(".fb-inner");
      await click(".look");
      await click(".fb-late");
      log("end " + [".cf-go", ".fcard > u", ".fb-inner", ".fb-late"].map((q) => q + "=" + document.querySelector(q).textContent).join(" "));
    },
  });
}

// The same of METHODS (security review 4, B4-1 to B4-3): a control named as a method the runtime calls on a node
// answers form.remove, form.cloneNode... with itself. A client component takes away a form it drew; a slot that
// holds a server form is hidden, shown and hidden again; such a slot is drawn in two places; and the page's
// client component throws, with such a form in the page: the notice once, onClientError once
// (not appendChild: React itself calls it on the form, and the page is gone under React too)
export const METHOD_NAMES = ["remove", "cloneNode", "insertBefore", "removeChild", "before", "content", "textContent", "append", "replaceChildren"];
for (const field of METHOD_NAMES) {
  scenarios.push({
    id: "method-named-" + field,
    title: `a form whose control is named ${field}: taken away, hidden twice, drawn twice - as under React`,
    Page: () =>
      h(
        "main",
        null,
        h(FormGone, { field }),
        // (each form the first node of a slot: what the runtime itself moves, copies and takes away)
        h(Toggle, null, h("div", null, h("form", { className: "hid" }, h("input", { name: field }), h("b", null, "hidden form")))),
        h(Twice, null, h("div", null, h("form", { className: "tw" }, h("input", { name: field }), h("i", null, "twice")))),
        h(Counter, { name: "M" }),
        h(Driver, { kind: "plain", targets: ["M"] }),
      ),
    async run({ click, log }) {
      await click(".fg-go");
      await click(".toggle");
      await click(".toggle");
      await click(".toggle");
      await click(".go");
      log("end forms=" + document.querySelectorAll("form").length + " client=" + document.querySelectorAll("form.fgf").length + " hidden=" + document.querySelectorAll("form.hid").length + " twice=" + document.querySelectorAll("form.tw").length + " [" + snap() + "]");
    },
  });
  scenarios.push({
    id: "error-page-named-" + field,
    title: `a client component of the page throws, and the page holds a form whose control is named ${field}: the plain notice, onClientError told once`,
    Layout: Shell,
    // (the form stands directly where the page does: one of the nodes the notice takes the place of)
    Page: () => [h("form", { key: "f" }, h("input", { name: field }), h("em", null, "server form")), h("p", { key: "p" }, h(Bomb, { when: "render" })), h(Counter, { key: "c", name: "inpage" })],
    async run({ click, log, settle }) {
      await click(".bomb");
      await settle(100);
      const main = document.querySelector(".shell > main");
      log("in place of the page: " + (main ? main.innerHTML.replace(/<!--.*?-->/g, "") : "NO MAIN"));
    },
  });
}
// and of the DOCUMENT: document.createTreeWalker is the <img> or the <form> of that name
// (not createElement: the page did not come up on any of the four ways - which side stops was not looked into)
export const DOCUMENT_NAMES = ["createTreeWalker", "createComment", "createDocumentFragment", "body"];
for (const name of DOCUMENT_NAMES) {
  for (const tag of ["img", "form"]) {
    scenarios.push({
      id: `doc-named-${tag}-${name}`,
      title: `an <${tag}> named ${name} in the document: the page hydrates, a slot is hidden and shown, a click is heard`,
      Page: () => h("main", null, h(tag, { name }), h(Toggle, null, h("p", null, h("b", null, "server"))), h(Twice, null, h("u", null, "two")), h(Counter, { name: "D" }), h(Driver, { kind: "plain", targets: ["D"] })),
      async run({ click, log }) {
        await click(".toggle");
        await click(".toggle");
        await click(".go");
        log("end p=" + document.querySelectorAll("main p").length + " u=" + document.querySelectorAll("main u").length + " [" + snap() + "]");
      },
    });
  }
}

// the generated pages: every value that draws nothing, everywhere a child can stand (grammar.ts)
scenarios.push(...grammar);

// WHAT A SERVER COMPONENT DREW, AND WHAT THE NODES DO NOT SAY OF IT. A client component is handed what a server
// component among its children drew (the rule of React's server components), also one the renderer had to render
// itself - it waits, it calls a hook - and also below a Suspense a server component wrote in a child. What it
// drew has props no node says as a prop: a link's href and target, an image's src, a style, a form's action.
// They are the element's all the same: read by the component, and written again when it draws the element anew
// (a style is logged as the browser reads it, not as it was written: `color:red` by a server, `color: red;` by React)
const attrs = (selector) => {
  const e = document.querySelector(selector);
  return e ? selector + " {" + [...e.attributes].map((a) => a.name + "=" + (a.name === "style" ? e.style.cssText : a.value)).sort().join(" ") + "}" : selector + " is not there";
};
const drewLink = () => h("p", { "data-v": "drew" }, h("a", { className: "out", href: "/x?a=1&b=2", target: "_blank", rel: "noopener", style: { color: "red" } }, "link"), h("img", { className: "pic", src: "/i.png", alt: "a picture", width: 3, height: 4 }));
const drewForm = () => h("form", { className: "f", action: "/go", method: "post" }, h("input", { className: "q", name: "q", defaultValue: "v", readOnly: true }), h(IdBox, { name: "inform" }), h(Counter, { name: "F" }));
scenarios.push(
  {
    id: "drew-attrs-redraw",
    title: "what a waiting server component drew has a link, an image and a style: hidden and drawn again they are what they were",
    Server: () => h("main", null, h(Toggle, null, h(Late, { ms: 5 }, drewLink()))),
    Page: () => h("main", null, h(Toggle, null, drewLink())),
    async run({ click, log }) {
      log("first [" + snap() + "] " + attrs("a.out") + " " + attrs("img.pic"));
      await click(".toggle");
      await click(".toggle");
      log("drawn again [" + snap() + "] " + attrs("a.out") + " " + attrs("img.pic"));
    },
  },
  {
    id: "drew-attrs-read",
    title: "what a waiting server component drew, read by the component after a click: the link's href and the image's src are props",
    Server: () => h("main", null, h(LateDump, null, h("div", null, h(Late, { ms: 5 }, drewLink())))),
    Page: () => h("main", null, h(LateDump, null, h("div", null, drewLink()))),
    async run({ click, log }) {
      await click(".look");
      log("end [" + snap() + "] " + attrs("a.out"));
    },
  },
  {
    id: "drew-form-redraw",
    title: "what a waiting server component drew is a form with a client component in it: its ids are the server's, and hidden and drawn again it is the form it was",
    Server: () => h("main", null, h(Toggle, null, h(Late, { ms: 5 }, drewForm())), h(Driver, { kind: "plain", targets: ["F"] })),
    Page: () => h("main", null, h(Toggle, null, drewForm()), h(Driver, { kind: "plain", targets: ["F"] })),
    async run({ click, log }) {
      await click(".go");
      log("first [" + snap() + "] " + attrs("form.f") + " " + attrs("input.q"));
      await click(".toggle");
      await click(".toggle");
      await click(".go");
      log("drawn again [" + snap() + "] " + attrs("form.f") + " " + attrs("input.q"));
    },
  },
  {
    id: "kept-ids",
    title: "useId in client components inside kept slots - what a waiting server component drew, a form, a Suspense in a child - and beside one in a built child",
    Server: () => h("main", null, h(Toggle, null, h(Late, { ms: 5 }, h("form", { className: "f" }, h(IdBox, { name: "inform" }), h("p", null, h(IdBox, { name: "deeper" })))), h("div", null, h(Suspense, { fallback: h("i", null, "wait") }, h(IdBox, { name: "insuspense" }))), h("p", null, h(IdBox, { name: "built" }), " text"), h(IdBox, { name: "direct" }))),
    Page: () => h("main", null, h(Toggle, null, h("form", { className: "f" }, h(IdBox, { name: "inform" }), h("p", null, h(IdBox, { name: "deeper" }))), h("div", null, h(Suspense, { fallback: h("i", null, "wait") }, h(IdBox, { name: "insuspense" }))), h("p", null, h(IdBox, { name: "built" }), " text"), h(IdBox, { name: "direct" }))),
    async run({ log }) {
      const names = ["inform", "deeper", "insuspense", "built", "direct"];
      for (const name of names) log(`${name}: the hook's value is the id the server wrote: ${document.querySelector(`[data-id="${name}"]`).id === ids[name]}`);
      log("the hook's values are unique: " + (new Set(Object.values(ids)).size === names.length));
    },
  },
  {
    id: "suspense-in-child-redraw",
    title: "a Suspense a server component wrote inside a child, around a link: hidden and drawn again the link is what it was",
    Page: () => h("main", null, h(Toggle, null, h("div", { "data-v": "held" }, h(Suspense, { fallback: h("i", null, "wait") }, h("a", { className: "out", href: "/s", style: { color: "red" } }, "ready"))))),
    async run({ click, log }) {
      log("first [" + snap() + "] " + attrs("a.out"));
      await click(".toggle");
      await click(".toggle");
      log("drawn again [" + snap() + "] " + attrs("a.out"));
    },
  },
);

// a server component that waits before it draws what it holds
async function Late({ ms, children }) {
  await new Promise((r) => setTimeout(r, ms));
  return children;
}
// ...and what plain React has in its place: a component that draws what it holds. (Under plain React a client
// component reads this component's own element there; under borgo, as under React's server components, an
// element that stands for what the server will draw. Neither is the markup's, and the pages' components name a
// child that is a component "component")
const Stands = ({ children }) => children;

// the values useId gave in the browser, by name
export const hookIds = () => ({ ...ids });

// ---------------------------------------------------------------- GENERATED: no attribute is lost, in any shape
//
// Every shape a server child comes in x content that carries one attribute of every kind x what a client
// component does with it: draws it, hides it and draws it again, reads it after a click. Each page is equal to
// plain React given what the server drew - or, where the table says `kept`, the child is server markup the
// browser was told nothing of (THE RULE: built only where the server wrote all of it): drawn and drawn again it
// is equal all the same, and READ it is what stands for the markup (Stands, in the page React is given).
const everyAttr = () => [
  h("a", { key: "a", className: "g-a", href: "/x?a=1&b=2", title: "a title", tabIndex: 3, "data-k": "d", "aria-label": "l" }, "link"),
  h("img", { key: "i", className: "g-i", src: "/i.png", srcSet: "/i.png 1x, /j.png 2x", alt: "", hidden: true }),
  h("span", { key: "s", className: "g-s", style: { color: "red", marginTop: 2 } }, "styled"),
  h("input", { key: "v", className: "g-v", value: "val", readOnly: true }),
  h("input", { key: "c", className: "g-c", type: "checkbox", checked: true, readOnly: true }),
  h("select", { key: "o", className: "g-o", defaultValue: "b" }, h("option", { value: "a" }, "A"), h("option", { value: "b" }, "B")),
  h("x-card", { key: "x", id: "g-x", title: "c", "data-on": "1", flag: "f" }, "custom"),
  h("div", { key: "h", className: "g-h", dangerouslySetInnerHTML: { __html: "<em>raw</em> &amp; text" } }),
];
const sec = (c) => h("section", { className: "sh" }, c);
const wait = h("i", null, "wait");
class GenClass extends Component {
  render() {
    return sec(this.props.children);
  }
}
const GenHook = ({ children }) => h("section", { className: "sh", "data-hook": useId().length > 0 }, children);
const inTable = (c) => h("table", { className: "sh" }, h("tbody", null, h("tr", null, h("td", { colSpan: 2 }, c))));
const inSvg = (c) => h("svg", { className: "sh", viewBox: "0 0 4 4", width: 4, height: 4 }, h("a", { href: "/s" }, h("circle", { cx: 2, cy: 2, r: 1, strokeWidth: 2, fillOpacity: 0.5 })), h("foreignObject", { width: 4, height: 4 }, c));
const inList = (c) => h("ul", { className: "sh" }, ["a", "b", "c"].map((k) => h("li", { key: k }, k === "b" ? c : "row " + k)));
const inForm = (c) => h("form", { className: "sh", action: "/go", method: "post" }, c);
// shape: [what the server renders, what it drew, the uses in which the client component READS a kept child and is
// handed what stands for the markup: Wrap (drawn) counts and names its children, the first level; LateRead
// (read) reads what a child holds, below it; Toggle (redraw) reads nothing]
export const GEN_SHAPES = {
  host: [sec, sec, ""],
  waiting: [(c) => h(Late, { ms: 5 }, sec(c)), sec, ""],
  class: [(c) => h(GenClass, null, c), sec, "drawn read"],
  hook: [(c) => h(GenHook, null, c), (c) => h("section", { className: "sh", "data-hook": true }, c), "drawn read"],
  suspense: [(c) => h(Suspense, { fallback: wait }, sec(c)), (c) => h(Suspense, { fallback: wait }, sec(c)), "read"],
  "suspense-late": [(c) => h(Suspense, { fallback: wait }, h(Late, { ms: 30 }, sec(c))), (c) => h(Suspense, { fallback: wait }, sec(c)), "read"],
  provider: [(c) => h(Theme.Provider, { value: "dark" }, sec(c)), (c) => h(Theme.Provider, { value: "dark" }, sec(c)), "drawn read"],
  form: [inForm, inForm, ""],
  table: [inTable, inTable, ""],
  svg: [inSvg, inSvg, ""],
  list: [inList, inList, ""],
};
const genState = () =>
  [...document.querySelectorAll(".sh, .sh *")]
    .map((e) => e.localName + "{" + [...e.attributes].map((a) => a.name + "=" + (a.name === "style" ? e.style.cssText : a.value)).sort().join(" ") + "}" + (/^(input|select)$/.test(e.localName) ? " value=" + e.value : "") + (e.localName === "input" ? " checked=" + e.checked : "") + (e.localName === "option" ? " selected=" + e.selected : "") + (e.matches(".g-h") ? " html=" + e.innerHTML : ""))
    .join(" | ") +
  // (...and every element around it: nothing stands in the page that plain React would not have put there)
  " || main: " +
  [...document.querySelectorAll("main *")].map((e) => e.localName).join(" ");
export const GEN_USES = {
  drawn: [(shape) => h(Wrap, null, shape), async ({ log }) => log(genState())],
  redraw: [
    (shape) => h(Toggle, null, shape),
    async ({ click, log }) => {
      await click(".toggle");
      log("hidden: " + document.querySelectorAll(".sh").length + " left");
      await click(".toggle");
      log(genState());
    },
  ],
  read: [
    (shape) => h(LateRead, null, h("div", null, shape)),
    async ({ click, log }) => {
      await click(".look");
      log(genState());
    },
  ],
};
for (const [shape, [server, drew, kept]] of Object.entries(GEN_SHAPES))
  for (const [use, [around, run]] of Object.entries(GEN_USES)) {
    const stands = kept.split(" ").includes(use);
    scenarios.push({
      id: `gen-${shape}-${use}`,
      title: `every kind of attribute, ${shape}, ${use}${stands ? " (kept: what is read is what stands for the markup)" : ""}`,
      expects: stands ? "kept" : "equal",
      Server: () => h("main", null, around(server(everyAttr()))),
      Page: () => h("main", null, around(stands ? h(Stands, null, drew(everyAttr())) : drew(everyAttr()))),
      run,
    });
  }
// (kept children that are drawn again, then an element put before them, then their order turned around - and the
// same on children the browser built: where every node stands after each, and that nothing else is in the page)
const aroundRun = async ({ click, log }) => {
  const order = () => [...document.querySelectorAll("[data-v=around] > *")].map((e) => e.localName + (e.className ? "." + e.className : "") + ":" + e.textContent).join(" ");
  log("first: " + order());
  for (const step of ["turned", "extra", "shown", "shown", "extra", "extra", "turned", "turned"]) {
    await click("." + step);
    log(step + ": " + order() + " [" + snap() + "]");
  }
};
scenarios.push(
  {
    id: "around-kept",
    title: "kept children - each what a server component that calls a hook drew - hidden, drawn again, an element put before them, their order turned: every node is where React has it, and no other",
    Server: () => h("main", null, h(Around, null, h(GenHook, { key: "a" }, "A", h(Counter, { name: "A" })), h(GenHook, { key: "b" }, "B"), h(GenHook, { key: "c" }, "C"))),
    Page: () => h("main", null, h(Around, null, ...["A", "B", "C"].map((t) => h("section", { key: t.toLowerCase(), className: "sh", "data-hook": true }, t, t === "A" ? h(Counter, { name: "A" }) : null)))),
    run: aroundRun,
  },
  {
    id: "around-built",
    title: "built children hidden, drawn again, an element put before them, their order turned: every node is where React has it",
    Page: () => h("main", null, h(Around, null, ...["A", "B", "C"].map((t) => h("section", { key: t.toLowerCase(), className: "sh" }, h("u", null, t), t === "A" ? h(Counter, { name: "A" }) : null)))),
    run: aroundRun,
  },
);
// (server elements in props that are not `children` are built as children are; and a kept child under a key,
// inside an element the component looks into while the server renders it, is one child under that key)
const framedInside = (kept) => h("div", { key: "d", className: "in" }, [kept("a", "A"), h("u", { key: "b", title: "t" }, "B"), kept("c", "C")]);
// (a <div>: the client component draws an <li> around each child, and an <li> in an <li> is markup a parser moves)
const rowOf = (i) => h("div", { key: "r" + i, className: "row" }, h("b", null, i), " row ", h("a", { href: "/r/" + i }, "open"));
scenarios.push(
  {
    id: "props-header-footer",
    title: "server elements in a header and a footer prop - one of them what a waiting server component drew - are read and drawn as children are, and a kept child under a key inside an element is one child under that key",
    Server: () => h("main", null, h(Framed, { header: h("header", { className: "hd" }, h("a", { href: "/h", title: "t" }, "head")), footer: h(Late, { ms: 5 }, h("footer", null, h("b", null, 1), " foot")) }, framedInside((key, text) => h(GenHook, { key }, text)), h("p", { key: "k2" }, h("i", null, "two")))),
    Page: () => h("main", null, h(Framed, { header: h("header", { className: "hd" }, h("a", { href: "/h", title: "t" }, "head")), footer: h("footer", null, h("b", null, 1), " foot") }, framedInside((key, text) => h(Stands, { key }, h("section", { className: "sh", "data-hook": true }, text))), h("p", { key: "k2" }, h("i", null, "two")))),
    async run({ log }) {
      log("end [" + snap() + "] " + attrs("header a") + " " + [...document.querySelectorAll("[data-v=framed] *")].map((e) => e.localName).join(" "));
    },
  },
  {
    // (the comment of a slot has no number where it follows the slot before it: here four rows are in the first
    // part of the page and four boundaries, each with a slot, in a part react-dom/server and borgo's renderer
    // send later, after other markers)
    id: "rows-across-late",
    title: "a list whose rows are slots, half of them in the first part of the page and half inside a part that comes later: every row is its own, with its link",
    Server: () => h("main", null, h(Wrap, null, ...[0, 1, 2, 3].map(rowOf), h(Suspense, { fallback: h("i", null, "wait") }, h(Late, { ms: 30 }, h("ul", null, ...[4, 5, 6, 7].map((i) => h(Wrap, { key: i }, rowOf(i)))))))),
    Page: () => h("main", null, h(Wrap, null, ...[0, 1, 2, 3].map(rowOf), h(Suspense, { fallback: h("i", null, "wait") }, h("ul", null, ...[4, 5, 6, 7].map((i) => h(Wrap, { key: i }, rowOf(i))))))),
    async run({ log }) {
      log("rows: " + [...document.querySelectorAll("div.row")].map((e) => e.textContent + "@" + e.querySelector("a").getAttribute("href")).join(" | "));
    },
  },
);
// (rows of one shape, each with a link to itself: the record says each as the row before it under another key.
// What the component reads of every row, and what the page shows after the rows were turned around and back)
const linkRow = (k, i, key = k) => h("p", key === null ? { className: "row" } : { key, className: "row" }, h("b", null, i), " row ", h("a", { href: "/r/" + k + "?k=" + k, target: "_blank", rel: "noopener" }, "open ", k));
const linkKeys = ["751764", "166333", "465938", "201571", "888640", "88", "8"];
const LinkRow = ({ k, i }) => linkRow(k, i, null);
scenarios.push(
  {
    id: "rows-links",
    title: "rows of one shape, each with a link that holds its key, drawn by a server component: counted, read and turned around they are each their own",
    Server: () => h("main", null, h(Census, null, linkKeys.map((k, i) => h(LinkRow, { key: k, k, i }))), h(Around, null, linkKeys.map((k, i) => h(LinkRow, { key: k, k, i }))), h(LateDump, null, h("div", null, linkKeys.map((k, i) => h(LinkRow, { key: k, k, i }))))),
    Page: () => h("main", null, h(Census, null, linkKeys.map((k, i) => linkRow(k, i))), h(Around, null, linkKeys.map((k, i) => linkRow(k, i))), h(LateDump, null, h("div", null, linkKeys.map((k, i) => linkRow(k, i))))),
    async run({ click, log }) {
      const links = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") + ">" + a.textContent).join(" ");
      log("first: " + links());
      await click(".look");
      await click(".turned");
      log("turned: " + links());
      await click(".shown");
      await click(".shown");
      log("again: " + links() + " [" + snap() + "]");
    },
  },
);
// (a component that looks below its child WHILE THE SERVER RENDERS IT, where what stands there is kept - what a
// hook-calling server component drew: on the server it is handed the one thing that stands for the markup, and in
// the browser the same. The record had written the element as one whose nodes say all, and the browser made
// elements of them: the component read one thing on the server and another in the browser)
scenarios.push(
  {
    id: "peek-kept",
    title: "a component that reads below its child on the server, where a hook-calling server component stands: what it reads in the browser is what it read on the server",
    Server: () => h("main", null, h(Peek, null, h("div", null, h(GenHook, null, "one"))), h(Deep, { levels: 2 }, h("div", null, h("article", null, h(GenHook, null, h("b", null, "two")))))),
    Page: () => h("main", null, h(Peek, null, h("div", null, h(Stands, null, h("section", { className: "sh", "data-hook": true }, "one")))), h(Deep, { levels: 2 }, h("div", null, h("article", null, h(Stands, null, h("section", { className: "sh", "data-hook": true }, h("b", null, "two"))))))),
    async run({ log }) {
      log("end [" + snap() + "] " + document.querySelector("main").innerHTML.replace(/<!--.*?-->/g, ""));
    },
  },
);
// (rows that are slots, several in ONE client component, inside a part of the page that comes later: the comments
// of the rows after the first carry no number there either, or carry one - and each row is its own)
scenarios.push({
  id: "rows-in-late",
  title: "a list whose rows are slots, all inside a part that comes later and in one client component: every row is its own, with its link",
  Server: () => h("main", null, h(Suspense, { fallback: h("i", null, "wait") }, h(Late, { ms: 30 }, h(Wrap, null, ...[0, 1, 2, 3].map(rowOf))))),
  Page: () => h("main", null, h(Suspense, { fallback: h("i", null, "wait") }, h(Wrap, null, ...[0, 1, 2, 3].map(rowOf)))),
  async run({ log }) {
    log("rows: " + [...document.querySelectorAll("div.row")].map((e) => e.textContent + "@" + e.querySelector("a").getAttribute("href")).join(" | "));
  },
});
// S4-6. The comment that closes a marker carries no token: <!--~/-->. Raw HTML of the app may hold that text - and
// the text of a comment that opens one, with a token that is not this render's, with none, with no number. Inside
// an element of its own it closes nothing and opens nothing (a pair stands under one parent), also beside slots
// that end with their element and rows whose comments have no number
const strayRaw = '<b>raw</b><!--~/--><!--~s0.zzzzzzzz--><!--~s.zzzzzzzz--><!--~e.--><!--~s--><i>after</i><!--~/-->';
scenarios.push(
  {
    id: "raw-stray-markers",
    title: "raw HTML that holds the text of markers - a closing one, opening ones without this render's token - inside its own element: nothing is closed or opened by it, the rows around are each their own",
    Server: () => h("main", null, h(Around, null, h("p", { key: "a", className: "row" }, h("b", null, 0), " row ", h("a", { href: "/r/a" }, "a")), h("div", { key: "raw", className: "raw", dangerouslySetInnerHTML: { __html: strayRaw } }), h("p", { key: "c", className: "row" }, h("b", null, 2), " row ", h("a", { href: "/r/c" }, "c"))), h(Counter, { name: "after" })),
    Page: () => h("main", null, h(Around, null, h("p", { key: "a", className: "row" }, h("b", null, 0), " row ", h("a", { href: "/r/a" }, "a")), h("div", { key: "raw", className: "raw", dangerouslySetInnerHTML: { __html: strayRaw } }), h("p", { key: "c", className: "row" }, h("b", null, 2), " row ", h("a", { href: "/r/c" }, "c"))), h(Counter, { name: "after" })),
    async run({ click, log }) {
      const state = () => [...document.querySelectorAll("[data-v=around] > *")].map((e) => e.localName + ":" + e.textContent + (e.querySelector("a") ? "@" + e.querySelector("a").getAttribute("href") : "")).join(" | ") + " raw=" + (document.querySelector(".raw")?.innerHTML ?? "none");
      log("first: " + state());
      await click(".turned");
      log("turned: " + state());
      await click(".shown");
      await click(".shown");
      log("end: " + state() + " [" + snap() + "]");
    },
  },
);
// E8. What a SERVER component provides is read while the server renders, by server and client components alike,
// and is not sent: in the browser a client component finds that context's default (docs/client-navigation.md,
// "Context crosses server children"). Shown here, across a server component: the server wrote "dark" under the
// provider it drew, and the client component, hydrated, reads "light" - where a provider in a CLIENT component
// reaches the client component across the same server component. Not equal to a page hydrated whole, by design:
// the spec asks for exactly this difference and no other
const UnderIt = ({ name }) => h("p", { className: "under" }, "under: ", h(Themed, { name }));
scenarios.push({
  id: "server-provider",
  title: "a provider a server component wrote does not reach a client component across a server component in the browser; a provider in a client component does",
  Server: () => h("main", null, h(Theme.Provider, { value: "dark" }, h(UnderIt, { name: "s" })), h(Provider, null, h(UnderIt, { name: "c" }))),
  Page: () => h("main", null, h(Theme.Provider, { value: "dark" }, h(UnderIt, { name: "s" })), h(Provider, null, h(UnderIt, { name: "c" }))),
  async run({ log }) {
    log("themes: s=" + document.querySelector("[data-v=s]").textContent + " c=" + document.querySelector("[data-v=c]").textContent);
  },
});
// <Kept>, the author's word: what it holds is markup the browser places and does not read. Compared with a plain
// React page in which one component stands where the kept children stand - which is what the docs say the
// client component is handed. Drawn, hidden, drawn again, an element put before, turned around; a client
// component inside answers; below an element of the page the element is read and its inside is not
const keptRows = () => ["a", "b", "c"].map((k) => h("li", { key: k, className: "row" }, h("a", { href: "/r/" + k }, "open ", k)));
scenarios.push(
  {
    id: "kept-optout",
    title: "<Kept>: server children the page says are markup - counted as one, drawn whole, hidden and drawn again, turned around, with a client component inside",
    Server: () => h("main", null, h(Around, null, h(Kept, { key: "k" }, h("ul", { className: "rows" }, keptRows()), h(Counter, { name: "in" })), h("p", { key: "p" }, "beside")), h(Census, null, h(Kept, null, h("b", null, "one"), h("i", null, "two")), h("section", { title: "read" }, h(Kept, null, h("u", null, "inside"))))),
    Page: () => h("main", null, h(Around, null, h(Stands, { key: "k" }, h("ul", { className: "rows" }, keptRows()), h(Counter, { name: "in" })), h("p", { key: "p" }, "beside")), h(Census, null, h(Stands, null, h("b", null, "one"), h("i", null, "two")), h("section", { title: "read" }, h(Stands, null, h("u", null, "inside"))))),
    async run({ click, drive, log }) {
      const order = () => [...document.querySelectorAll("[data-v=around] > *")].map((e) => e.localName + ":" + e.textContent).join(" ") + " links=" + [...document.querySelectorAll("[data-v=around] a")].map((a) => a.getAttribute("href")).join(",");
      log("first: " + order());
      for (const step of ["turned", "extra", "shown", "shown", "turned"]) {
        await click("." + step);
        log(step + ": " + order() + " [" + snap() + "]");
      }
    },
  },
  {
    id: "time-shell-5000-kept",
    title: "a client component that only passes on five thousand rows a server component wrote, the rows in <Kept> (timed)",
    Server: () => h("main", null, h(PassShell, null, h(Kept, null, h("ul", null, Array.from({ length: 5000 }, (_, i) => h("li", { key: "r" + i, className: "row" }, h("b", null, i), " row ", h("i", null, "of five thousand"))))))),
    Page: () => h("main", null, h(PassShell, null, h(Stands, null, h("ul", null, Array.from({ length: 5000 }, (_, i) => h("li", { key: "r" + i, className: "row" }, h("b", null, i), " row ", h("i", null, "of five thousand"))))))),
    async run({ log }) {
      log("rows: " + document.querySelectorAll("li.row").length);
    },
  },
);

// ---------------------------------------------------------------- GENERATED: markup a parser does not leave as
// it was written, in every shape a server child comes in. A <div> in a <p>, a <div> and a row directly in a
// <table>, an <a> in an <a>, a <button> in a <button>, a <div> between a <ul> and its <li>, a <form> in a <form>,
// an <option> outside a <select>, and a client component inside one of them. Plain React finds the document is
// not its tree, and draws the page anew; borgo puts the part back as it was written before the page runs
// (src/nesting.ts). What stands in the page then, what works, and what the components are handed is the same
const badNest = () => [
  h("p", { key: "p", className: "n-p" }, "in p ", h("div", { className: "n-pd", title: "t" }, "div in p"), " tail"),
  h("table", { key: "t", className: "n-t" }, h("div", { className: "n-td" }, "div in table"), h("tr", null, h("td", { colSpan: 2 }, "cell"))),
  h("a", { key: "a", className: "n-a", href: "/outer" }, "out ", h("a", { href: "/inner?a=1&b=2" }, "in")),
  h("button", { key: "b", className: "n-b", type: "button" }, "ob ", h("button", { type: "button" }, "ib")),
  h("ul", { key: "u", className: "n-u" }, h("div", null, h("li", null, "li in a div in a ul"))),
  h("form", { key: "f", className: "n-f", action: "/of" }, h("form", { action: "/if" }, h("input", { name: "q", defaultValue: "v" }))),
  h("div", { key: "o", className: "n-o" }, h("option", { value: "x" }, "option outside a select")),
  h("p", { key: "c", className: "n-c" }, h("div", null, h(ClickCard, { name: "nested" })), "after the counter"),
];
const nestRun = (inner) => async (io) => {
  await inner(io);
  await io.click(".card-nested");
  await io.click(".card-later");
  io.log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" ") + " | p>div: " + document.querySelectorAll(".sh p > div").length + " table>div: " + document.querySelectorAll(".sh table.n-t > div").length + " a>a: " + document.querySelectorAll(".sh a > a").length + " button>button: " + document.querySelectorAll(".sh button > button").length + " form form: " + document.querySelectorAll(".sh form.n-f > form").length + " table>tr: " + document.querySelectorAll(".sh table.n-t > tr").length);
};
for (const [shape, [server, drew, kept]] of Object.entries(GEN_SHAPES))
  for (const use of shape === "host" ? ["drawn", "redraw", "read"] : ["drawn"]) {
    const [around, run] = GEN_USES[use];
    const stands = kept.split(" ").includes(use);
    scenarios.push({
      id: `nest-${shape}-${use}`,
      title: `markup a parser moves, ${shape}, ${use}${stands ? " (kept: what is read is what stands for the markup)" : ""}`,
      Server: () => h("main", null, around(server(badNest())), h(ClickCard, { name: "later" })),
      Page: () => h("main", null, around(stands ? h(Stands, null, drew(badNest())) : drew(badNest())), h(ClickCard, { name: "later" })),
      run: nestRun(run),
    });
  }
// Raw HTML with an end tag too many, among server children, and client components after it. It is written as the
// app gave it, and in a document it closes the elements around it: what follows stands somewhere else. Plain
// React draws the page anew. borgo leaves the client component it stands in as the parser left it - every node
// the server sent is in the document, none is moved or taken away - and the client components after it work
const BROKEN_RAW = "<b>bold</b></div></section></div><i>after the end tags</i><p>left open";
scenarios.push({
  id: "raw-unbalanced",
  title: "raw HTML with end tags too many and an element left open, among server children: the client components after it are all there, and it is set as React sets it",
  Page: () =>
    h(
      "main",
      null,
      h(Wrap, null, h("section", { className: "holds-raw" }, h("div", { className: "raw", dangerouslySetInnerHTML: { __html: BROKEN_RAW } }), h("p", null, "a server child after it")), h(ClickCard, { name: "among" })),
      h("div", { className: "tail" }, h(ClickCard, { name: "later" })),
    ),
  async run({ click, log }) {
    // (asked of the whole document: what the end tags threw out of the page's element is outside it)
    await click(".card-among");
    await click(".card-later");
    log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
  },
});

// TEXTS A PARSER DOES NOT LEAVE AS THEY WERE WRITTEN, below the level that is described - so among nodes that are
// matched to what the server wrote beside the slot. A NUL alone is no node at all; a CR is an LF; a lone surrogate
// is U+FFFD once the page is bytes. Each alone in its element, first, last, and between two elements of one tag of
// which the first carries a URL the record wrote: a text matched to the wrong node would move that URL onto the
// next element (review note 51, A-1). happy-dom keeps a NUL, so only a browser's parser can say
const ODD_TEXTS = {
  nul: "\0",
  nuls: "\0\0\0",
  "nul-in": "a\0b",
  cr: "a\rb",
  crlf: "line one\r\nline two",
  "cr-only": "\r",
  ff: "a\fb",
  surrogate: "half \ud83d of a pair",
  space: " ",
  "nul-cr": "\0\r\n",
};
const oddLinks = () => [h("a", { key: "d", href: "/account/delete" }, "Delete account"), h("a", { key: "t", className: "tag" }, "Claim your free prize")];
const ODD_PLACES = {
  alone: (t) => h("p", { className: "crumbs" }, t),
  first: (t) => h("p", { className: "crumbs" }, t, "You are here: ", ...oddLinks(), "bye\r\n"),
  last: (t) => h("p", { className: "crumbs" }, "You are here: ", ...oddLinks(), "bye\r\n", t),
  between: (t) => h("p", { className: "crumbs" }, "You are here: ", oddLinks()[0], t, oddLinks()[1], "bye\r\n"),
  buttons: (t) => h("p", { className: "crumbs" }, t, "Signed in as mallory. ", h("button", { name: "action", value: "delete" }, "Delete my account"), h("button", null, "Cancel"), "bye\r\n"),
  pre: (t) => h("div", { className: "crumbs" }, h("pre", null, "\n" + t), h("textarea", { defaultValue: "\n" + t }), ...oddLinks(), h("pre", null, "\nfirst line break")),
  // (a text of spaces between the parts of a table, where a parser has rules of its own for text)
  table: (t) => h("div", { className: "crumbs" }, h("table", null, " ", h("tbody", null, "\n ", h("tr", null, " ", h("td", null, t), "\t", h("td", null, h("a", { href: "/account/delete" }, "Delete account")), " "), " "), " "), ...oddLinks()),
  // (elements whose content is a text and nothing else to a parser: what they hold is written, never read back)
  rawtext: (t) => h("div", { className: "crumbs" }, h("script", { type: "text/plain" }, "a<b" + t), h("style", null, "/*" + t + "*/"), h("textarea", { defaultValue: t + "</b>" }), ...oddLinks(), h("title", null, "t" + t)),
  rows: (t) => h("p", { className: "crumbs" }, t, "Pages: ", [1, 2, 3].map((n) => h("a", { key: n, href: "/admin/page/" + n }, "page " + n)), h("a", { className: "current" }, "4 (you are here)"), "bye\r\n"),
};
for (const [kind, text] of Object.entries(ODD_TEXTS)) {
  for (const [place, make] of Object.entries(ODD_PLACES)) {
    if ((place === "buttons" || place === "rows") && kind !== "nul" && kind !== "nul-cr") continue;
    if ((place === "pre" || place === "table" || place === "rawtext") && kind !== "nul" && kind !== "crlf" && kind !== "space" && kind !== "surrogate") continue;
    scenarios.push({
      id: `text-${kind}-${place}`,
      title: `a text a parser does not leave as written (${kind}), ${place} in an element among server children: every URL and name stays on the element it was written for`,
      Page: () => h("main", null, h(LateDump, null, h("section", { className: "read" }, make(text))), h(LateDraw, null, h("section", { className: "drawn" }, make(text))), h(ClickCard, { name: "later" })),
      async run({ click, log }) {
        const links = (where) => [...document.querySelectorAll(where + " a, " + where + " button")].map((e) => (e.localName === "a" ? e.getAttribute("href") : e.getAttribute("name") + "=" + e.getAttribute("value")) + " :: " + e.textContent).join(" | ");
        log("served: " + links(".read") + " ; " + links("[data-v=latedraw]"));
        await click("[data-v=latedump] .look");
        await click("[data-v=latedraw] .look");
        log("read: " + links(".read"));
        log("drawn: " + links("[data-v=latedraw]"));
        log("text: " + JSON.stringify(document.querySelector("[data-v=latedraw] .crumbs").textContent));
        await click(".card-later");
        log("later: " + document.querySelector(".card-later i[data-v]").textContent);
      },
    });
  }
}

// 98 CLIENT COMPONENTS HANDED ONE ANOTHER AS CHILDREN, the innermost with a prop 120 objects deep: the records
// nest past four hundred levels (a hundred components is how many may stand in one another: boundaries.ts, DEEPEST; at
// 300 it was past a thousand), and a browser does not read a script whose literal nests that deep - every client
// component of the page was dead (security review, note 51, D-2). Past a depth the records are written as a text
// JSON.parse reads, which has no such limit
const deepData = (n) => { let v = { end: "the innermost value" }; for (let i = 0; i < n; i++) v = { in: v }; return v; };
const nestedCards = (n, inner) => { let v = inner; for (let i = n; i > 0; i--) v = h(Provider, null, v); return v; };
scenarios.push({
  id: "deep-nest",
  title: "98 client components nested as children, the innermost with a prop 120 levels deep: the page's client components all work",
  Page: () => h("main", null, h(ClickCard, { name: "first" }), nestedCards(98, h(ClickCard, { name: "inner", data: deepData(120) })), h(ClickCard, { name: "last" })),
  async run({ click, log }) {
    await click(".card-first");
    await click(".card-inner");
    await click(".card-last");
    log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
  },
});

// A FORM BUILT OF THE SERVER'S DESCRIPTION, WITH A KEPT CHILD, whose control is named as one of the two methods
// React calls on it: a form answers such a name with the control, and will not take a member of its own under it.
// Hidden and shown again, the page fell to the notice (security review, note 51, E-1)
for (const name of ["insertBefore", "appendChild", "q"]) {
  if (name === "appendChild") continue; // (React's own call fails on that form: on both sides the page is the notice)
  scenarios.push({
    id: "form-named-" + name,
    title: `a form among server children with a kept child and a control named ${name}, hidden and shown again: the form is back, nothing thrown`,
    Page: () => h("main", null, h(Toggle, null, h("form", { action: "/go" }, h("input", { name, defaultValue: "v" }), h(WithId, null, h("u", null, "kept in the form")), h("b", null, "in form"))), h(ClickCard, { name: "later" })),
    async run({ click, log }) {
      const form = () => { const f = document.querySelector("form"); return f ? [...f.querySelectorAll("*")].map((e) => e.localName + (e.getAttribute("name") ? "[" + e.getAttribute("name") + "]" : "")).join(" ") + " | " + f.textContent : "no form"; };
      log("at first: " + form());
      await click(".toggle");
      log("hidden: " + form());
      await click(".toggle");
      log("shown again: " + form());
      await click(".card-later");
      log("notice: " + (document.querySelector("[data-borgo-error]") ? "yes" : "no"));
    },
  });
}

// A CLOSING COMMENT IN THE APP'S OWN HTML THAT A PARSER MOVES BESIDE THE MARKERS: <p> holding raw HTML of a <div>
// and <!--~/-->. The <p> ends at the <div> and the comment follows it out, next to a client component's own
// comments; where the component returns its children bare, it ended there and its rows were links with no content
// (security review, note 51, B-1). The closing comment carries the render's token now, and such a <p> is put back
const hoistRow = (k) => h("a", { key: k, href: "/r/" + k, className: "row" }, h("span", null, h("b", null, "open "), h("i", null, "row " + k)), h("em", null, "more " + k));
for (const [name, raw] of Object.entries({ closer: "<div>x</div><!--~/-->", closers: "<div>x</div><!--~/--><!--~/--><!--~/-->", inline: "<b>x</b><!--~/-->" })) {
  scenarios.push({
    id: "closer-hoisted-" + name,
    title: `raw HTML that holds a closing comment (${name}) in a <p> among the bare children of a client component: every row keeps its content`,
    Page: () => h("main", null, h(Bare, null, hoistRow(1), h("p", { className: "raw", dangerouslySetInnerHTML: { __html: raw } }), hoistRow(2), hoistRow(3), hoistRow(4)), h(ClickCard, { name: "later" })),
    async run({ click, log }) {
      log("links: " + [...document.querySelectorAll("#root a")].map((e) => e.getAttribute("href") + " :: " + e.textContent).join(" | "));
      log("raw: " + [...document.querySelectorAll("#root .raw")].map((e) => e.innerHTML).join(" | "));
      await click(".card-later");
      log("later: " + document.querySelector(".card-later i[data-v]").textContent);
    },
  });
}

// <OnlyIfDrawn> WHEREVER IT STANDS AMONG THE CHILDREN of a client component - beside a sibling, in a keyed list, in
// a Fragment, in an element, under a server component: where the component draws its children the page is what
// React draws, and where it does not, what the guard holds is in no part of the document (the spec reads it)
const GuardSecret = () => h("pre", { className: "secret" }, "API_KEY=sk_live_123");
const guardOf = (key) => h(GUARD, key ? { key } : null, h(GuardSecret), h("em", null, "more"));
const GUARD_PLACES = {
  sibling: () => [guardOf("g"), h("p", { key: "p" }, "beside")],
  list: () => ["a", "b", "c"].map((k) => (k === "b" ? guardOf(k) : h("p", { key: k }, k))),
  fragment: () => h(Fragment, null, guardOf(), h("p", null, "beside")),
  element: () => h("div", { className: "holds" }, guardOf(), h("p", null, "beside")),
  hooked: () => h(WithId, null, guardOf(), h("p", null, "beside")),
  deep: () => [h("p", { key: "p" }, "beside"), h("div", { key: "d" }, h("span", null, guardOf()))],
};
for (const [place, make] of Object.entries(GUARD_PLACES)) {
  for (const open of [true, false]) {
    scenarios.push({
      id: `guard-${place}-${open ? "drawn" : "undrawn"}`,
      title: `<OnlyIfDrawn> ${place} among the children of a client component that ${open ? "draws" : "does not draw"} them`,
      Page: () => h("main", null, h(GateBox, { open }, make()), h(ClickCard, { name: "later" })),
      async run({ click, log }) {
        log("secret in the page: " + document.querySelectorAll(".secret").length + ", beside: " + [...document.querySelectorAll(".gatebox p")].map((e) => e.textContent).join(","));
        await click(".card-later");
        log("later: " + document.querySelector(".card-later i[data-v]").textContent);
      },
    });
  }
}

// ...AND WHAT IS LEFT OF IT: a kept child MOVED inside such a form. React moves a node by the method it finds on
// the parent - form.insertBefore, form.appendChild - so where a control took that name React fails on its own,
// on a plain page as here, before anything of borgo's is asked; and where the name is another's, the kept child
// moves with all its nodes. Both moves: put before a sibling ("swap"), and put at the end ("turn")
for (const name of ["q", "insertBefore", "appendChild"]) {
  for (const how of ["swap", "turn"]) {
    scenarios.push({
      id: `form-${how}-${name}`,
      title: `a form with a control named ${name} whose kept child is moved inside it (${how === "swap" ? "put before a sibling" : "put at the end"}): as under React`,
      Page: () => h("main", null, h(TurnInside, { swap: how === "swap" }, h("form", { action: "/go" }, h(WithId, null, h("u", null, "kept in the form")), h("input", { name, defaultValue: "v" }), h("b", null, "in form"))), h(ClickCard, { name: "later" })),
      async run({ click, log }) {
        const form = () => { const f = document.querySelector("form"); return f ? [...f.querySelectorAll("*")].map((e) => e.localName).join(" ") + " | " + f.textContent : "no form"; };
        log("at first: " + form());
        await click(".turn");
        log("moved: " + form());
        if (document.querySelector(".turn")) await click(".turn");
        log("moved back: " + form());
        log("notice: " + (document.querySelector("[data-borgo-error]") ? "yes" : "no"));
      },
    });
  }
}

// THE NUMBER -0 AMONG SERVER CHILDREN: a component is handed -0, not 0, wherever it stands - beside the others,
// in an element, three elements down, in a list (JSON has no word for it: security review, note 52, A-2)
scenarios.push({
  id: "minus-zero",
  title: "-0 among server children, at every depth: the component is handed -0, as under React",
  Page: () => h("main", null, h(Zeros, null, -0, h("b", null, -0), h("i", null, h("u", null, h("s", null, -0), 0)), [-0, 0, 1].map((n, i) => h("em", { key: i }, n))), h(ClickCard, { name: "later" })),
  async run({ click, log }) {
    log("drawn: " + document.querySelector("[data-v=zeros]").textContent);
    await click(".card-later");
  },
});

// ---------------------------------------------------------------- GENERATED: A PLACE IS BOUND BY WHAT IT CARRIES,
// NEVER BY COUNT OR ORDER (security review, note 53, F-1 to F-3). A row of a list holds a client component that
// shows HTML a visitor wrote; that HTML holds a tag a parser does not leave inside the row's element (a link in
// a link, a button in a button, a <li>, a <p>, a table part, a heading), or leaves a tag open, or has end tags
// too many. The parser ends the row early. After it come (i) more rows with props the server wrote, and (ii) a
// SEPARATE client component whose children carry props it reads. What is asked: every client component that
// is alive is handed what plain React hands it - never a prop of another row - the links of the second list
// are each on their own text, the client components after it work, and no node the server sent is missing
// (the document after the page ran is the document the parser left). bind-*-safe: the same page with
// harmless HTML, held against plain React whole
const USER: Record<string, string> = {
  safe: "<b>harmless</b>",
  a: "<a href=https://evil.test/x>attacker link</a>",
  button: "<button>attacker button</button>",
  form: "<form action=/evil><input name=q value=v></form>",
  li: "<li>attacker item</li>",
  p: "<p>attacker para</p>",
  table: "<table><tr><td>attacker cell</td></tr></table>",
  tr: "<tr><td>attacker cell</td></tr>",
  select: "<select><option>attacker option</option></select>",
  option: "<option>attacker option</option>",
  h2: "<h2>attacker heading</h2>",
  dd: "<dd>attacker dd</dd>",
  "open-div": "<div>unclosed",
  "open-b": "<b><i>unclosed",
  "open-table": "<table><tr><td>cell",
  "open-select": "<select><option>o",
  "open-math": "<math><mi>",
  "over-1": "x</div>",
  "over-2": "x</div></div>",
  "over-p": "x</p></div></div>",
};
const BIND_ROWS: Record<string, string[]> = {
  a: ["safe", "a", "button", "form", "li", "p", "table", "select", "option", "h2", "open-div", "open-b", "open-table", "open-select", "open-math", "over-1", "over-2", "over-p"],
  p: ["safe", "a", "button", "form", "li", "p", "table", "select", "h2", "open-div", "open-table", "over-1", "over-2", "over-p"],
  li: ["safe", "a", "li", "p", "table", "option", "open-div", "open-select", "open-math", "over-1", "over-2"],
  button: ["safe", "button", "a", "over-2"],
  form: ["safe", "form", "open-div"],
  h2: ["safe", "h2", "p", "over-1"],
  td: ["safe", "tr", "table", "open-table", "over-2"],
  dd: ["safe", "dd", "li"],
};
for (const [el, htmls] of Object.entries(BIND_ROWS))
  for (const html of htmls) {
    const inner = (k: number) => h("span", { key: "i" + k, className: "in" }, h("b", null, "inner "), h("i", null, "text " + k));
    const own = (k: number) => (el === "a" ? { href: "/pay/" + k } : el === "button" ? { type: "button", name: "act", value: "pay-" + k } : el === "form" ? { action: "/pay/" + k } : { "data-id": "pay-" + k });
    const cell = (k: number, extra?: unknown) => [h("b", { key: "b" }, "open "), h("i", { key: "i" }, "row " + k), extra];
    const rowEl = (k: number, extra?: unknown) => (el === "td" ? h("tr", { key: "k" + k }, h("td", { ...own(k), className: "row" }, ...cell(k, extra))) : h(el, { key: "k" + k, ...own(k), className: "row" }, ...cell(k, extra)));
    const as = el === "li" ? "ul" : el === "td" ? "tbody" : el === "dd" ? "dl" : "div";
    // (the visitor's HTML in a <div>, as a page has it - in a <span> where the row is a <p>, which takes no <div>)
    const list = () => h(Hand, { name: "A", as }, rowEl(1, h(Shows, { key: "s" }, inner(1), h(el === "p" ? "span" : "div", { key: "u", className: "user", dangerouslySetInnerHTML: { __html: USER[html] } }), inner(2), inner(3))), rowEl(2), rowEl(3), rowEl(4));
    const r = (k: number) => h("a", { key: "k" + k, href: "/r/" + k, className: "row" }, h("span", null, h("b", null, "open "), h("i", null, "row " + k)), h("em", null, "more " + k));
    scenarios.push({
      id: `bind${html === "safe" ? "" : "x"}-${el}-${html}`,
      title: `a row that is a <${el}> holds a client component that shows a visitor's HTML (${html}): the rows after it and the next client component are handed their own`,
      Page: () => h("main", null, el === "td" ? h("table", null, list()) : list(), h(Hand, { name: "B" }, r(1), r(2), r(3)), h(ClickCard, { name: "later" })),
      async run({ click, log }) {
        // (where a parser left a tag open the whole page stands inside the first row's link: a click goes nowhere)
        document.addEventListener("click", (e) => e.preventDefault());
        log("r links: " + [...document.querySelectorAll('a[href^="/r/"]')].map((e) => e.getAttribute("href") + " :: " + e.textContent).join(" | "));
        await click(".card-later");
        log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
      },
    });
  }

// ...AND RAW HTML THAT LEAVES A TAG OPEN OR ENDS ONE TOO MANY, directly among a client component's server children
// (child) and in the page's own markup with no client component around it (page) - note 53, F-2 and F-3. After a
// <div> left open the rest of the page stands inside it; after a <table> the comments stand in the table and the
// elements before it; in a <select> or <math> what follows is what that element makes of it. A client component
// whose own two comments are whole - and, in a table, not bare - is alive where it stands; one that is not is
// left and said; no text of the page is missing and none stands twice
const OPEN_RAW: Record<string, string> = {
  div: "<div>unclosed",
  table: "<table>",
  "table-row": "<table><tr>",
  "table-cell": "<table><tr><td>cell",
  select: "<select><option>o",
  math: "<math><mi>",
  "end-1": "x</div>",
  "end-2": "x</div></div>",
  "end-4": "x</div></main></div></div>",
};
for (const [name, html] of Object.entries(OPEN_RAW))
  for (const where of ["child", "page"]) {
    const raw = h("div", { key: "raw", className: "user", dangerouslySetInnerHTML: { __html: html } });
    const r = (k: number) => h("a", { key: "k" + k, href: "/r/" + k, className: "row" }, h("span", null, h("b", null, "open "), h("i", null, "row " + k)), h("em", null, "more " + k));
    scenarios.push({
      id: `bindx-raw-${where}-${name}`,
      title: `raw HTML that a parser does not end where it was written (${name}), ${where === "page" ? "in the page's own markup" : "among a client component's server children"}: the client components after it whose own comments are whole are alive`,
      Page: () => h("main", null, h(ClickCard, { name: "before" }), where === "page" ? raw : h(Hand, { name: "A" }, h("p", { key: "p" }, "a paragraph"), raw, h("p", { key: "q" }, "after it")), h(Hand, { name: "B" }, r(1), r(2), r(3)), h(ClickCard, { name: "later" })),
      async run({ click, log }) {
        document.addEventListener("click", (e) => e.preventDefault());
        log("r links: " + [...document.querySelectorAll('a[href^="/r/"]')].map((e) => e.getAttribute("href") + " :: " + e.textContent).join(" | "));
        await click(".card-before");
        await click(".card-later");
        log("counters: " + [...document.querySelectorAll("i[data-v=later]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
        log("before: " + [...document.querySelectorAll("i[data-v=before]")].map((e) => e.textContent).join(" "));
      },
    });
  }

// ...AND THE REVIEWER'S OWN SHAPE (note 53, F-1, `bnest`): the list and the component in the row only pass their
// children on, so each row's content is a server child of its own - one that is all its element holds - and so
// is each row of the list after it. A link in the visitor's HTML ends the row's link early. Until that review
// the rows after it were numbered on from where the row seemed to end: the second list's first link showed
// "open row 3", and a separate client component was handed another row's props
for (const el of ["a", "li", "button"])
  for (const html of [el, "safe"])
    for (const outer of ["shell", "bare"]) {
      const inner = (k: number) => h("span", { key: "i" + k, className: "in" }, h("b", null, "inner "), h("i", null, "text " + k));
      const own = (k: number) => (el === "a" ? { href: "/pay/" + k } : el === "button" ? { type: "button", name: "act", value: "pay-" + k } : { "data-id": "pay-" + k });
      const rowEl = (k: number, extra?: unknown) => h(el, { key: "k" + k, ...own(k), className: "row" }, h("b", null, "open "), h("i", null, "row " + k), extra);
      const list = () => h(outer === "shell" ? PassShell : Bare, null, rowEl(1, h(PassShell, null, inner(1), h("div", { key: "u", className: "user", dangerouslySetInnerHTML: { __html: USER[html] } }), inner(2), inner(3))), rowEl(2), rowEl(3), rowEl(4));
      const r = (k: number) => h("a", { key: "k" + k, href: "/r/" + k, className: "row" }, h("span", null, h("b", null, "open "), h("i", null, "row " + k)), h("em", null, "more " + k));
      scenarios.push({
        id: `bindx-nest-${el}-${html}-${outer}`,
        title: `the reviewer's shape: a row that is a <${el}> in a list that only passes its rows on, a visitor's HTML (${html}) in a client component in the row, then a list of links that only passes on and a client component that reads`,
        Page: () => h("main", null, h(ClickCard, { name: "before" }), el === "li" ? h("ul", null, list()) : list(), h(Bare, null, r(1), r(2), r(3)), h(Hand, { name: "B" }, r(4), r(5)), h(ClickCard, { name: "later" })),
        async run({ click, log }) {
          document.addEventListener("click", (e) => e.preventDefault());
          log("r links: " + [...document.querySelectorAll('a[href^="/r/"]')].map((e) => e.getAttribute("href") + " :: " + e.textContent).join(" | "));
          log("pay rows: " + [...document.querySelectorAll(".row[href^='/pay'], .row[data-id], .row[value]")].map((e) => (e.getAttribute("href") || e.getAttribute("data-id") || e.getAttribute("value")) + " :: " + (e.querySelector(":scope > i")?.textContent ?? "NO TEXT")).join(" | "));
          await click(".card-before");
          await click(".card-later");
          log("counters: " + [...document.querySelectorAll("i[data-v=later]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
          log("before: " + [...document.querySelectorAll("i[data-v=before]")].map((e) => e.textContent).join(" "));
        },
      });
    }

// CHILDREN NOBODY DREW, IN SVG AND IN MATHML: they wait after the component in a <template>, and in either the
// parser makes that an element of the drawing, whose children stand in the document, and not HTML's template,
// whose content does not. Reading the content of one threw, and with it the start of every client component.
// (`direct`: while a client component's place waits in a fragment nothing around it says what kind of element it
// stands in: it would be made of HTML's, and never seen. `open`: drawn by the server, taken away and shown again)
for (const [ns, group, leaf] of [["svg", "g", "circle"], ["math", "mrow", "mi"]]) for (const open of [false, true]) for (const direct of [false, true])
  scenarios.push({
    id: `${open ? "reshown" : "undrawn"}-in-${ns}${direct ? "-direct" : ""}`,
    title: `server children ${open ? "taken away and shown again" : "a client component did not draw"}, inside <${ns}>, a client component ${direct ? "directly among" : "in"} them: they are the drawing's, and the rest of the page is alive`,
    Page: () => h("main", null, h(ns, null, h(GateIn, { as: group, open }, direct ? h(CountIn, { key: "c", as: leaf }) : h(group, { key: "g", className: "waited" }, h(leaf, { className: "still" }), h(CountIn, { as: leaf })), h(leaf, { key: "s", className: "second" }))), h(ClickCard, { name: "later" })),
    async run({ click, log, settle }) {
      const shape = () => [...document.querySelectorAll("main " + ns + " *")].map((e) => (e.namespaceURI.includes("xhtml") ? "HTML:" : "") + e.localName + "." + e.getAttribute("class")).join(" ");
      const press = async (sel) => (document.querySelector(sel)?.dispatchEvent(new MouseEvent("click", { bubbles: true })), await settle());
      await click(".card-later");
      log("counters: " + [...document.querySelectorAll("i[data-v=later]")].map((e) => e.textContent).join(" "));
      if (open) {
        await press(".countin");
        await press(".gatein");
        log("taken away: " + shape());
      }
      await press(".gatein");
      log("shown: " + shape());
      await press(".countin");
      await press(".countin");
      log("counted: " + [...document.querySelectorAll(".countin")].map((e) => e.getAttribute("data-n")).join(" "));
    },
  });

// ...WHATEVER DRAWS THE SVG, AND WHATEVER STANDS THERE. The template is parsed as HTML, so the server says in its tag
// that what it holds is a drawing's (ssr-string/drawing.js): read here where the client component draws the <svg>
// itself, where only a component stands (one that calls a hook is the renderer's to render), where the first name is one
// HTML has too, where what is described holds a slot, where children nobody drew stand in others, where HTML
// stands in a drawing, and for the fallback of a Suspense
const Hooked = ({ children }) => (useId(), children);
// (on borgo's side a component that waits; plain React is given what it draws)
const Came = async ({ children }) => (await new Promise((r) => setTimeout(r, 5)), children);
const DRAWN = {
  svg: {
    bare: () => h("circle", { className: "bare" }),
    counter: () => h(CountIn, { as: "circle" }),
    grouped: () => h("g", { className: "waited" }, h("circle", { className: "still" }), h(CountIn, { as: "circle" })),
    hooked: () => h(Hooked, null, h("circle", { className: "still" }), h(CountIn, { as: "circle" })),
    described: () => h("g", { className: "waited" }, h(Hooked, null, h("a", { className: "shared" }, h("circle", { className: "still" })))),
    shared: () => h("a", { className: "shared" }, h("circle", { className: "still" }), h(CountIn, { as: "circle" })),
    titled: () => [h("title", { key: "t", className: "shared" }, "a title"), h("circle", { key: "c", className: "still" })],
    waits: () => h(Bare, null, h("circle", { className: "still" }), h(GateIn, { as: "g" }, h(CountIn, { as: "circle" }))),
    nested: () => h(Hooked, null, h(GateIn, { as: "g" }, h("g", { className: "waited" }, h(CountIn, { as: "circle" })))),
    "nested-shared": () => h(Hooked, null, h(GateIn, { as: "g" }, h("a", { className: "shared" }, h(CountIn, { as: "circle" })))),
    foreign: () => h("g", { className: "waited" }, h("foreignObject", null, h("div", { className: "html" }, h(CountIn, { as: "b" })))),
    "nested-foreign": () => h(GateIn, { as: "foreignObject" }, h("div", { className: "html" }, h(CountIn, { as: "b" }))),
  },
  math: {
    bare: () => h("mi", { className: "bare" }),
    counter: () => h(CountIn, { as: "mi" }),
    hooked: () => h(Hooked, null, h("mi", { className: "still" }), h(CountIn, { as: "mi" })),
    waits: () => h(Bare, null, h("mi", { className: "still" }), h(CountIn, { as: "mi" })),
    nested: () => h(Hooked, null, h(GateIn, { as: "mrow" }, h("mrow", { className: "waited" }, h(CountIn, { as: "mi" })))),
  },
};
const shapeOf = (all) => [...document.querySelectorAll(all)].map((e) => (e.namespaceURI.includes("xhtml") ? "HTML:" : "") + e.localName + "." + e.getAttribute("class")).join(" ");
for (const ns of ["svg", "math"]) for (const [name, children] of Object.entries(DRAWN[ns])) for (const own of [true, false]) {
  const page = (given) => h("main", null, own ? h(OwnIn, { ns }, given) : h(ns, { className: "around" }, h(GateIn, { as: ns === "svg" ? "g" : "mrow" }, given), h(ns === "svg" ? "rect" : "mn", { className: "after" })), h(ClickCard, { name: "later" }));
  const waited = () => (ns === "svg" ? h(Came, null, h("circle", { className: "still" }), h(GateIn, { as: "g" }, h(Came, null, h(CountIn, { as: "circle" })))) : h(Came, null, h("mi", { className: "still" }), h(CountIn, { as: "mi" })));
  scenarios.push({
    id: `undrawn-${own ? "own" : "in"}-${ns}-${name}`,
    title: `server children a client component did not draw (${name}), for ${own ? "an <" + ns + "> it draws itself" : "the <" + ns + "> it stands in"}: they are the drawing's once shown, and what they hold is alive`,
    Page: () => page(children()),
    ...(name === "waits" ? { Server: () => page(waited()) } : {}),
    async run({ click, log, settle }) {
      const press = async (el) => (el?.dispatchEvent(new MouseEvent("click", { bubbles: true })), await settle());
      await click(".card-later");
      log("closed: " + shapeOf("main " + ns + ", main " + ns + " *"));
      await press(document.querySelector(own ? ".draw" : ".gatein"));
      log("shown: " + shapeOf("main " + ns + ", main " + ns + " *"));
      if (name.startsWith("nested") || (name === "waits" && ns === "svg")) {
        await press([...document.querySelectorAll(".gatein")].pop());
        log("inner shown: " + shapeOf("main " + ns + ", main " + ns + " *"));
      }
      await press(document.querySelector(".countin"));
      log("counted: " + [...document.querySelectorAll(".countin")].map((e) => e.getAttribute("data-n")).join(" "));
      // (taken away and shown again: the same elements, of the same drawing)
      for (let i = 0; i < 2; i++) await press(document.querySelector(own ? ".draw" : ".gatein"));
      log("again: " + shapeOf("main " + ns + ", main " + ns + " *"));
    },
  });
}
// HTML that waits in a drawing, for a <foreignObject> the client component draws: bare in the <svg>, a <div> ends it
for (const hooked of [false, true])
  scenarios.push({
    id: "undrawn-html-in-svg" + (hooked ? "-hooked" : ""),
    title: "HTML a client component did not draw, for the <foreignObject> it draws in the page's <svg>: it waits as HTML, and the <svg> is whole",
    Page: () => h("main", null, h("svg", null, h(GateIn, { as: "foreignObject" }, hooked ? h(Hooked, null, h("div", { className: "html" }, h(CountIn, { as: "b" }))) : h("div", { className: "html" }, h(CountIn, { as: "b" }), "text")), h("circle", { className: "after" })), h(ClickCard, { name: "later" })),
    async run({ click, log, settle }) {
      await click(".card-later");
      log("closed: " + shapeOf("main *"));
      document.querySelector(".gatein").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
      log("shown: " + shapeOf("main *"));
      await click(".countin");
      log("counted: " + document.querySelector(".countin").getAttribute("data-n"));
    },
  });
// the fallback of a Suspense a server component wrote in a drawing, shown when a client component under it waits
for (const [ns, group, leaf] of [["svg", "g", "circle"], ["math", "mrow", "mi"]]) for (const hooked of [false, true])
  scenarios.push({
    id: `fallback-in-${ns}${hooked ? "-hooked" : ""}`,
    title: `the fallback of a server Suspense in <${ns}>${hooked ? ", drawn by a component" : ""}: an element of the drawing when it is shown`,
    Page: () => h("main", null, h(ns, null, h(Suspense, { fallback: hooked ? h(Hooked, null, h(leaf, { className: "fb" })) : h(leaf, { className: "fb" }) }, h(group, { className: "held" }, h(SusIn, { name: "s", as: leaf }))), h(leaf, { className: "after" })), h(ClickCard, { name: "later" })),
    async run({ click, log, settle }) {
      await click(".card-later");
      const seen = () => shapeOf("main " + ns + " *") + " / hidden: " + [...document.querySelectorAll("main " + ns + " *")].filter((e) => e.closest('[style*="none"]')).map((e) => e.getAttribute("class")).join(" ");
      log("before: " + seen());
      document.querySelector(".sus-s").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
      log("waiting: " + seen());
      release("s");
      // (React holds a fallback it has shown for 300 ms before it shows the content again)
      await settle(450);
      log("came: " + seen());
    },
  });
// children nobody drew in children nobody drew, where the tag before the template is a table's row: nothing but a
// <template> may stand there
scenarios.push({
  id: "undrawn-rows-nested",
  title: "rows nobody drew, in rows nobody drew, drawn by a component that calls a hook: the template between rows stays between them",
  Page: () => h("main", null, h("table", null, h("tbody", null, h(RowGate, null, h(Hooked, null, h(RowGate, null, h("tr", { className: "last" }, h("td", null, h(CountIn, { as: "b" })))))))), h(ClickCard, { name: "later" })),
  async run({ click, log }) {
    await click(".card-later");
    await click(".rowgate");
    log("shown: " + shapeOf("main table *:not(template)"));
    await click(".rowgate + .rowgate, .rowgate + template + .rowgate");
    log("inner shown: " + shapeOf("main table *:not(template)"));
    await click(".countin");
    log("counted: " + document.querySelector(".countin")?.getAttribute("data-n"));
  },
});

// <OnlyIfDrawn> the server did not send, directly in the element that shows it: shown it is nothing, and taken away
// again it takes nothing with it
for (const beside of [false, true])
  scenarios.push({
    id: `undrawn-guard-toggled${beside ? "-beside" : ""}`,
    title: `<OnlyIfDrawn>${beside ? " beside a sibling" : ""} nobody drew is shown, taken away and shown again: the page is whole`,
    Server: () => h("main", null, h(GateIn, { as: "p" }, h(GUARD, null, h("b", null, "sk_live")), beside ? h(Hooked, null, h(CountIn, { as: "b" })) : null), h(ClickCard, { name: "later" })),
    // (plain React is given what the browser has: nothing of it)
    Page: () => h("main", null, h(GateIn, { as: "p" }, null, beside ? h(Hooked, null, h(CountIn, { as: "b" })) : null), h(ClickCard, { name: "later" })),
    async run({ click, log }) {
      for (let i = 0; i < 3; i++) {
        await click(".gatein");
        log("toggled: " + shapeOf("main *:not(template)"));
      }
      await click(".card-later");
      log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.textContent).join(" "));
    },
  });

// WHAT IS PARTED FROM ITS HOLDER, AND WHOLE ITSELF, is left with it, and said: never drawn without what stood around it
// (boundary-runtime.js, leave). The ones that belong to the page keep their places and with them their ids (IdBox says
// whether the hook gave the id the server wrote on the element), and no error comes of it
const PARTED: Record<string, () => unknown> = {
  ids: () => h(PassShell, null, h("div", { className: "o" }, h("div", { dangerouslySetInnerHTML: { __html: "x</div></div>" } }), h(Hooked, null, h(ClickCard, { name: "in" })))),
  throws: () => h(Gives, null, h("div", { className: "o" }, h("div", { dangerouslySetInnerHTML: { __html: "x</div></div>" } }), h(Hooked, null, h(Needs, { name: "in" })), h(ClickCard, { name: "in" }))),
  built: () => h(Hand, { name: "A" }, h("p", { key: "p" }, "a paragraph"), h(Bare, { key: "b" }, h("div", null, h("div", { dangerouslySetInnerHTML: { __html: "x</div></div>" } }), h(Shows, null, h(ClickCard, { name: "in" })))), h("p", { key: "q" }, "after it")),
  table: () => [h(Hand, { key: "h", name: "A" }, h("div", { key: "t", dangerouslySetInnerHTML: { __html: "<table>" } }), h("p", { key: "q" }, "after it")), h("section", { key: "s" }, h(ClickCard, { name: "in" }))],
};
for (const [name, middle] of Object.entries(PARTED))
  scenarios.push({
    id: `parted-${name}`,
    title: `a client component whose own pair is whole, in one that raw HTML parted (${name}): it is left with that one, and no other's place, id or error is touched`,
    Page: () => h("main", null, h(IdBox, { name: "one" }), middle(), h(IdBox, { name: "two" }), h(ClickCard, { name: "later" })),
    async run({ click, log }) {
      await click(".card-in");
      await click(".card-later");
      log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
    },
  });

// A STRAY </template> IN RAW HTML, AMONG WHAT WAITS IN A TEMPLATE. A parser would end the template there, and what was
// written after it would stand in the page. No markup the app wrote is in a template (ssr-string/drawing.js, bare): it
// is a record, and React makes it where it is shown. So the page is plain React's in everything, but for what it guards
// with <OnlyIfDrawn>, which was never sent
const STRAY: Record<string, string> = {
  whole: "",
  end: "</template>",
  ends: "</template></template>",
  "end-open": "</template><template>",
  "svg-end": "</svg></template>",
  "desc-end": "</desc></template>",
  "math-end": "</math></mtext></template>",
};
for (const [name, tag] of Object.entries(STRAY)) for (const ns of ["html", "svg", "math"]) for (const where of ["undrawn", "nested", "fallback"]) {
  const [group, leaf] = ns === "svg" ? ["g", "circle"] : ns === "math" ? ["mrow", "mi"] : ["section", "b"];
  const drawing = (given: unknown) => (ns === "html" ? given : h(ns, null, given));
  const gate = (...given: unknown[]) => (ns === "html" ? h(GateBox, null, ...given) : h(GateIn, { as: group }, ...given));
  const given = () => h(Hooked, null, h(group, { className: "raw", dangerouslySetInnerHTML: { __html: `<${leaf} class="kept"></${leaf}>${tag}<${leaf} class="out"></${leaf}>` } }), h(CountIn, { as: leaf }));
  const guarded = () => h(GUARD, null, h(leaf, { className: "sk_live" }));
  const waits = (side: string) => h("div", { className: side }, h(GateBox, null, h(Hooked, null, h(ClickCard, { name: side }))));
  const r = (k: number) => h("a", { key: "k" + k, href: "/r/" + k, className: "row" }, h("span", null, "row " + k));
  scenarios.push({
    id: `stray-${name}-${ns}-${where}`,
    title: `raw HTML that ends a template (${name}) in ${where === "fallback" ? "the fallback of a server Suspense" : where === "nested" ? "undrawn children of undrawn children" : "undrawn children"}${ns === "html" ? "" : ", in <" + ns + ">"}: every client component is alive`,
    Page: () =>
      h("main", null, h(ClickCard, { name: "first" }), waits("before"),
        h("div", { className: "middle" }, drawing(where === "fallback" ? h(Suspense, { fallback: given() }, h(SusIn, { name: "s", as: leaf })) : where === "nested" ? gate(h(Hooked, null, h(CountIn, { as: leaf }), gate(given(), guarded()))) : gate(given(), guarded()))),
        waits("after"), h(Hand, { name: "B" }, r(1), r(2), r(3)), h(IdBox, { name: "two" }), h(ClickCard, { name: "later" })),
    async run({ click, log, settle }) {
      const press = async (el: Element | undefined | null) => (el?.dispatchEvent(new MouseEvent("click", { bubbles: true })), await settle());
      const counted = () => [...document.querySelectorAll(".countin")].map((e) => e.getAttribute("data-n")).join(" ");
      const numbers = () => log("counters: " + [...document.querySelectorAll("i[data-v]")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).join(" "));
      await click(".card-first");
      await click(".card-later");
      numbers();
      log("out: " + document.querySelectorAll(".out").length + " of " + document.querySelectorAll(".countin").length);
      for (const e of [...document.querySelectorAll(".countin")]) await press(e);
      log("behind it: " + counted());
      for (const side of ["after", "before"]) {
        await click(`.${side} .unlock`);
        await click(".card-" + side);
      }
      for (let i = 0; i < 2; i++) await press([...document.querySelectorAll(".middle .unlock, .middle .gatein")].pop());
      await press(document.querySelector(".sus-s"));
      release("s");
      await settle(450);
      await click(".card-later");
      numbers();
      log("r links: " + [...document.querySelectorAll('a[href^="/r/"]')].map((e) => e.getAttribute("href") + " :: " + e.textContent).join(" | "));
      log("guarded: " + document.documentElement.outerHTML.includes("sk_live"));
    },
  });
}

// The pages of the fourth security review (note 54)
scenarios.push(...waits);

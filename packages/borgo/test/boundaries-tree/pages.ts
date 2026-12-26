// The comparison pages, and what is done to each. A page is a tree of server components (plain functions, no
// hooks) with the client components of client.ts in it. `run` is given the helpers of browser.ts; whatever it and
// the components log is compared between plain React and borgo, in a browser (e2e/boundaries-tree.e2e.ts).
// @ts-nocheck
import { Suspense, StrictMode, createElement as h } from "react";
import { Toggle, Btn, Bomb, Catch, ClickCard, Counter, Deferred, Driver, Hider, IdBox, Popper, Probe, Provider, StoreView, StrictShell, Sus, T, Themed, Wait, effects, ids, release, snap } from "./client";

const two = (kind, slow) => () => h("main", null, h("p", null, h(Counter, { name: "A" })), h("p", null, h(Counter, { name: "B", slow })), h(Driver, { kind, targets: ["A", "B"] }));

export const scenarios = [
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
      log("end [" + snap() + "]");
    },
  },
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
];

// the values useId gave in the browser, by name
export const hookIds = () => ({ ...ids });

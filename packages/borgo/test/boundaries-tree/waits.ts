// The pages of the fourth security review (note 54): parts that come late, what waits in a template, what is parted
// from the client components around it, threads as deep as a page may be, and raw HTML in every namespace.
// Read by pages.ts; `streamed` says the server sends the page in the parts React sends it in, each when it comes.
// @ts-nocheck
import { Suspense, ViewTransition, createElement as h, useId } from "react";
import { OnlyIfDrawn } from "../../src/only-if-drawn";
import { Admin, Bare, Catch, ClickCard, FalseFront, FatReply, Fetcher, GateBox, IdBox, Measure, Moving, OpenIn, OwnIn, PassShell, Pings, ReadOnly, Reply, Shows, T, TryKids } from "./client";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const late = (ms, what) => {
  const Late = async () => (await wait(ms), what());
  return h(Late);
};
function Hooked({ children }) {
  useId();
  return children;
}
const raw = (html, tag = "div") => h(tag, { dangerouslySetInnerHTML: { __html: html } });
const kid = (name) => h("section", { key: name, className: "part-" + name }, h("p", null, "text of " + name), h(ClickCard, { name }), h(IdBox, { name: "id-" + name }));
// (not what React leaves hidden beside the page: a piece of a part that failed)
const counters = () => "counters: " + [...document.querySelectorAll("i[data-v]:not([hidden] *)")].map((e) => e.getAttribute("data-v") + "=" + e.textContent).sort().join(" ");
const texts = () => "texts: " + [...document.querySelectorAll("main p")].map((e) => e.firstChild?.data).join(" | ");
const every = (names, more = async () => {}) => async (tools) => {
  for (const name of names) await tools.click(".card-" + name);
  tools.log(counters());
  tools.log(texts());
  await more(tools);
};
export const pages = [];

// ---- R4-1: a part that comes late is read when React has put it in place
const STREAMED = {
  20: [() => part(20, "a"), ["a"]],
  160: [() => part(160, "a"), ["a"]],
  400: [() => part(400, "a"), ["a"]],
  1500: [() => part(1500, "a"), ["a"]],
  "two-in-order": [() => [part(160, "a", "k1"), part(400, "b", "k2")], ["a", "b"]],
  "two-turned": [() => [part(400, "a", "k1"), part(160, "b", "k2")], ["a", "b"]],
  "two-together": [() => [part(160, "a", "k1"), part(160, "b", "k2")], ["a", "b"]],
  nested: [(now) => h(Suspense, { fallback: "wait a" }, now ? h("section", null, kid("a"), part(0, "b", null, now)) : late(160, () => h("section", null, kid("a"), part(150, "b")))), ["a", "b"]],
  "nested-long": [(now) => h(Suspense, { fallback: "wait a" }, now ? h("section", null, kid("a"), part(0, "b", null, now)) : late(160, () => h("section", null, kid("a"), part(500, "b")))), ["a", "b"]],
  // (what failed is not drawn by anybody: the fallback stays, and works)
  fails: [(now) => [h("section", { key: "f" }, now ? kid("fb") : h(Suspense, { fallback: kid("fb") }, late(160, () => { throw new Error("late"); }))), part(200, "a", "k", now)], ["fb", "a"]],
  // (...and of this one a piece came before the rest failed)
  "fails-partly": [(now) => [h("section", { key: "f" }, now ? kid("fb") : h(Suspense, { fallback: kid("fb") }, kid("never"), h(Shows, null, h(Hooked, null, h("p", null, "never"))), late(160, () => { throw new Error("late"); }))), part(200, "a", "k", now)], ["fb", "a"]],
  // a client component in the fallback that goes, and among the children of a client component
  fallback: [(now) => h(Suspense, { fallback: kid("gone") }, now ? kid("a") : late(160, () => kid("a"))), ["a"]],
  "in-client": [(now) => h(GateBox, { open: true }, h("div", null, part(160, "a", null, now)), h(Hooked, null, part(300, "b", null, now))), ["a", "b"]],
  // long enough that React sends it apart though nothing in it waits
  long: [(now) => h(Suspense, { fallback: kid("gone") }, kid("a"), h("p", null, "x".repeat(20_000)), now ? null : late(1, () => null)), ["a"]],
  // ...and among children that wait in a template, where nothing would put it in place
  "long-undrawn": [() => h(GateBox, null, h(Hooked, null, h(Suspense, { fallback: h("p", null, "fallback") }, h("p", null, "x".repeat(20_000)), kid("a")))), [], ["a"]],
};
function part(ms, name, key = null, now = false) {
  return h(Suspense, { key, fallback: "wait " + name }, now ? kid(name) : late(ms, () => kid(name)));
}
for (const [name, [middle, alive, shown]] of Object.entries(STREAMED))
  pages.push({
    id: `stream-${name}`,
    title: `a page whose parts come late (${name}): every client component is alive, once, wherever React's reveal had got to`,
    streamed: true,
    Server: () => h("main", null, h(ClickCard, { name: "shell" }), middle(false), h(ClickCard, { name: "later" })),
    Page: () => h("main", null, h(ClickCard, { name: "shell" }), name.startsWith("nested") || ["fails", "fails-partly", "fallback", "in-client", "long"].includes(name) ? middle(true) : name.startsWith("two") ? [part(0, "a", "k1", true), part(0, "b", "k2", true)] : name === "long-undrawn" ? middle(true) : part(0, "a", null, true), h(ClickCard, { name: "later" })),
    run: every(["shell", ...alive, "later"], async ({ click, log }) => {
      if (!shown) return;
      await click(".unlock");
      for (const one of shown) await click(".card-" + one);
      log(counters());
      log("long texts: " + [...document.querySelectorAll("main p")].filter((e) => e.textContent.length > 19_000).length);
    }),
  });

// ---- R4-2: a client component is never drawn without the ones that stood around it
const row = (n, html) => h("a", { key: n, className: "row", href: "/c/" + n }, h("b", null, "comment " + n), raw(html, "span"), h(Admin, { n }));
const PARTED = {
  link: () => h(ReadOnly, null, row(1, "nice <a href=/x>link</a>"), row(2, "fine")),
  cut: () => h(ReadOnly, null, h("div", null, h("div", null, raw("x</div></div></div>"), h(Admin, { n: 1 }))), h(Hooked, null, h(Admin, { n: 2 }))),
  errors: () => h(Catch, null, h("div", null, h("div", null, raw("x</div></div></div>"), h(Hooked, null, h(FalseFront))))),
};
for (const [name, middle] of Object.entries(PARTED))
  pages.push({
    id: `guarded-${name}`,
    title: `a client component parted from the one that guards it (${name}): it is left with it, and said, never drawn without it`,
    Page: () => h("main", null, middle(), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ log }) => void log("granted: " + document.querySelectorAll(".granted").length)),
  });

// ---- R4-3, R4-9: what is rendered only to wait counts as not drawn
const secret = () => h(OnlyIfDrawn, null, h("pre", { className: "secret" }, "sk_live_" + "9"));
const LAZY = Symbol.for("react.lazy");
// (a node that is a lazy, as React's server components send one)
const lazily = (node, ms) => {
  let value;
  let p;
  return { $$typeof: LAZY, _payload: null, _init: () => (value ? value() : (() => { throw (p ??= wait(ms).then(() => void (value = () => node))); })()) };
};
const HELD = {
  fallback: () => h(PassShell, null, h(Hooked, null, h(Suspense, { fallback: h("div", null, "wait", secret()) }, h(ClickCard, { name: "in" })))),
  "fallback-late": () => h(PassShell, null, h(Hooked, null, h(Suspense, { fallback: h("div", null, "wait", h(Hooked, null, secret())) }, late(5, () => h(ClickCard, { name: "in" }))))),
  "fallback-undrawn": () => h("div", null, h(GateBox, null, h(Hooked, null, h(Suspense, { fallback: h("div", null, "wait", secret()) }, h(ClickCard, { name: "in" }))))),
  "lazy-node": () => h(GateBox, null, h("section", null, h("em", null, "beside"), lazily(secret(), 5))),
  "lazy-hooked": () => h(GateBox, null, h(Hooked, null, h("em", null, "beside"), lazily(h("div", null, secret()), 5))),
  retried: () => h(GateBox, null, h(Hooked, null, h("em", null, "beside"), late(5, () => [h("b", { key: 1 }, "b"), late(5, () => secret())]))),
  // (a server child the component drew and React threw away with the Suspense it was in)
  thrown: () => h(TryKids, null, h(Hooked, null, h("em", null, "beside"), secret())),
};
for (const [name, middle] of Object.entries(HELD))
  pages.push({
    id: `held-${name}`,
    title: `<OnlyIfDrawn> in what is rendered only to wait (${name}): neither rendered nor sent`,
    Page: () => h("main", null, middle(), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, log }) => {
      if (document.querySelector(".unlock")) await click(".unlock");
      if (document.querySelector(".card-in")) await click(".card-in");
      log(counters());
    }),
  });

// ---- R4-4: a server child is drawn when the finished document holds it
const LOST = {
  before: () => h(TryKids, null, h("p", null, "KIDTEXT"), h(Hooked, { key: "k" }, h("p", null, "hooked"), h(ClickCard, { name: "in" }))),
  after: () => h(TryKids, { first: true }, h("p", null, "KIDTEXT"), h(Hooked, { key: "k" }, h("p", null, "hooked"), h(ClickCard, { name: "in" }))),
  // (drawn as the fallback of a Suspense whose content came: in the document for a while)
  swapped: () => h(TryKids, { ms: 120 }, h("p", null, "KIDTEXT"), h(Hooked, { key: "k" }, h("p", null, "hooked"), h(ClickCard, { name: "in" }))),
};
for (const [name, middle] of Object.entries(LOST))
  pages.push({
    id: `lost-${name}`,
    title: `server children a client component drew in a Suspense that failed on the server, or in a fallback that went (${name}): they are there when it shows them`,
    streamed: name === "swapped",
    Page: () => h("main", null, middle(), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, log }) => {
      if (document.querySelector(".swap")) await click(".swap");
      log(texts());
      await click(".card-in");
      log(counters());
    }),
  });

// ---- R4-5: a server child nobody drew that throws costs itself alone
const Boom = () => {
  throw new Error("a secret of the server's: sk_boom");
};
const LateBoom = async () => {
  await wait(5);
  throw new Error("a secret of the server's: sk_boom");
};
const FAILS = {
  suspense: () => h(Suspense, { fallback: h("p", null, "fb") }, h(Boom)),
  hooked: () => h(Hooked, null, h("p", null, "x"), h(Boom)),
  late: () => h(Hooked, null, h("p", null, "x"), h(LateBoom)),
  beside: () => [h("p", { key: 1 }, "whole"), h(Hooked, { key: 2 }, h(Boom))],
};
for (const [name, middle] of Object.entries(FAILS))
  pages.push({
    id: `throws-${name}`,
    title: `a server child nobody drew that throws on the server (${name}): the page is served, and the component that shows it gets an error`,
    Page: () => h("main", null, h(Catch, null, h(GateBox, null, middle())), h("div", { className: "other" }, h(GateBox, null, h(Hooked, null, h(ClickCard, { name: "in" })))), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, log }) => {
      await click(".other .unlock");
      await click(".card-in");
      log(counters());
      await click(".catch .unlock");
      log("caught: " + (document.querySelector('[data-v="catch"]')?.textContent ?? "nothing"));
      log("in the document: " + document.documentElement.outerHTML.includes("sk_boom"));
      await click(".card-later");
      log(counters());
    }),
  });

// ---- R4-8: only a comment of the first reading is a marker
pages.push({
  id: "forged-copy",
  title: "a server child drawn in a second place after HTML the app fetched came into it, with markers under this very page's token: they are nobody's",
  Page: () =>
    h("main", null, h(PassShell, null, h("div", { className: "bank" }, h(ClickCard, { name: "pay" }))), h(TryKids, { twice: true }, h(Hooked, null, h(ClickCard, { name: "in" }), h(Fetcher))), h(ClickCard, { name: "later" })),
  run: every(["later", "in", "pay"], async ({ click, log }) => {
    await click(".fetch");
    log("fetched: " + document.querySelectorAll(".forged").length);
    await click(".swap");
    await click(".second .card-in");
    log(counters());
    log("forged, held by a component: " + [...document.querySelectorAll(".forged")].filter((e) => e.querySelector("article, i, button")).length + " of " + document.querySelectorAll(".forged").length);
    // (the pay component is where it was, and there is one)
    log("pay: " + document.querySelectorAll(".card-pay").length);
  }),
});

// ---- R4-6: a client component in a client component, as deep as a page hydrated whole manages
function Comment({ n, of, as }) {
  const id = useId();
  return h(as, { by: "u" + n }, h("p", { id }, "text " + n), n < of ? h(Comment, { n: n + 1, of, as }) : null);
}
export const threads = (of, as = Reply) => ({
    id: `${as === Reply ? "thread" : "fat"}-${of}`,
    title: `a thread ${of} replies deep, each a client component around the next${as === Reply ? "" : ", made of six functions and two contexts"}`,
    // (not shown: the tab of a Chromium that lays out 300 elements in one another crashes, whoever wrote them)
    Page: () => h("main", { style: { display: "none" } }, h(Comment, { n: 1, of, as }), h(ClickCard, { name: "later" })),
    async run({ click, log }) {
      await click(".card-later");
      log("fold: " + document.querySelectorAll(".fold").length);
      [...document.querySelectorAll(".fold")].at(-1).click();
      await new Promise((r) => setTimeout(r, 100));
      log("last: " + [...document.querySelectorAll(".fold")].at(-1).textContent);
      await click(".fold");
      log("after the first is folded: " + document.querySelectorAll(".fold").length + ", " + counters());
    },
  });
for (const of of [100, 500]) pages.push(threads(of));
for (const of of [99, 300]) pages.push(threads(of, FatReply));

// ---- the fifth security review (note 58)
// R5-1: React writes attributes of its own on all that stands directly in a <ViewTransition> - what marks a client
// component too -, with the name the app gave it: of any length, and of any character
const NAMES = { quotes: 'a "b" <i>c</i> > d', long: "n>".repeat(6_000) };
const VT = {
  plain: () => h(ViewTransition, null, h(ClickCard, { name: "in" })),
  named: () => h(ViewTransition, { name: "hero", share: "auto", enter: "auto", exit: "auto" }, h(ClickCard, { name: "in" })),
  quotes: () => h(ViewTransition, { name: NAMES.quotes }, h(ClickCard, { name: "in" })),
  long: () => h(ViewTransition, { name: NAMES.long }, h(ClickCard, { name: "in" })),
  suspense: () => h(ViewTransition, { name: "hero" }, h(Suspense, { fallback: "wait" }, h(ClickCard, { name: "in" }))),
  list: () => ["in", "two", "three"].map((name) => h(ViewTransition, { key: name, name: "card-" + name }, h(ClickCard, { name }))),
  client: () => h(Moving, null, h(ClickCard, { name: "in" })),
  // (a slot, kept and built, directly in one)
  slot: () => h(Moving, null, h(Hooked, null, "text", h(ClickCard, { name: "in" }))),
  built: () => h(Moving, null, h("section", null, "text ", h(ClickCard, { name: "in" }))),
  waits: () => h(GateBox, null, h(ViewTransition, { name: "hero" }, h(ClickCard, { name: "in" }))),
};
for (const [name, middle] of Object.entries(VT))
  pages.push({
    id: `vt-${name}`,
    title: `a client component directly in a <ViewTransition> (${name}): it is alive`,
    Page: () => h("main", null, middle(), h(IdBox, { name: "one" }), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, log }) => {
      if (name === "waits") await click(".unlock");
      await click(".card-in");
      log(counters());
    }),
  });
// ...and parts that come late in one: React then shows them in a view transition. R5-2: that is the app's animation, and
// it may never end
const moves = (animation) => h("style", { href: "moves", precedence: "low" }, `::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: ${animation} } @keyframes turn { to { rotate: 1turn } }`);
const around = (key, ms, now) => h(ViewTransition, { key, name: "part-" + key, enter: "auto", exit: "auto", share: "auto", update: "auto" }, h(Suspense, { fallback: h("i", null, "wait " + key) }, now ? kid(key) : late(ms, () => kid(key))));
const LATE = {
  late: [() => null, (now) => around("a", 160, now), ["a"]],
  // (one part's transition is under way when the next one comes, or when the page's script runs)
  two: [() => null, (now) => [around("a", 100, now), around("b", 220, now)], ["a", "b"]],
  close: [() => null, (now) => [around("a", 400, now), around("b", 410, now), around("c", 430, now)], ["a", "b", "c"]],
  endless: [() => moves("turn 1s linear infinite"), (now) => around("a", 160, now), ["a"]],
  "endless-two": [() => moves("turn 1s linear infinite"), (now) => [around("a", 30, now), around("b", 420, now)], ["a", "b"]],
  slow: [() => moves("turn 8s linear"), (now) => [around("a", 300, now), around("b", 330, now)], ["a", "b"]],
};
for (const [name, [style, middle, alive]] of Object.entries(LATE))
  pages.push({
    id: `vt-late-${name}`,
    title: `parts that come late in a <ViewTransition> (${name}): every client component is alive, at once`,
    streamed: true,
    Server: () => h("main", null, style(), h(ClickCard, { name: "shell" }), middle(false), h(ClickCard, { name: "later" })),
    Page: () => h("main", null, style(), h(ClickCard, { name: "shell" }), middle(true), h(ClickCard, { name: "later" })),
    run: every(["shell", ...alive, "later"]),
  });

// R5-4: a script among children that wait is one React made, which runs nothing
pages.push({
  id: "script-shown",
  title: "a <script src> of a server component, among children shown by a click: it does not run, as in plain React",
  Page: () => h("main", null, h(GateBox, null, h(Hooked, null, h("p", null, "text"), h("script", { src: "/ran.js" }))), h(ClickCard, { name: "later" })),
  run: every(["later"], async ({ click, log, settle }) => {
    await click(".unlock");
    await settle(150);
    log(`scripts: ${document.querySelectorAll("section script").length}, ran: ${window.__ran}`);
  }),
});
// what is shown is whole in the commit that shows it: the component that shows it may measure it there
const MEASURED = {
  hooked: () => h(Hooked, null, h("p", null, "text"), h(ClickCard, { name: "in" })),
  link: () => h(Hooked, null, h("a", { href: "#x" }, "text ", h(ClickCard, { name: "in" }))),
  bare: () => h(ClickCard, { name: "in" }),
};
for (const [name, middle] of Object.entries(MEASURED))
  pages.push({
    id: `measured-${name}`,
    title: `a component that measures what it shows, in the same commit (${name}): the client components among it are there`,
    Page: () => h("main", null, h(Measure, null, middle()), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, log }) => {
      await click(".unlock");
      await click(".card-in");
      log(counters());
    }),
  });
// R5-5, R5-7: names SVG and HTML share, in a drawing the server does not see. NOT compared with plain React, which knows
// where it draws: what must hold is that what cannot be seen is said (e2e/boundaries-tree.e2e.ts)
const SHARED = {
  // written for HTML, shown in an <svg>: the client component is made again, once, and the <a> is said
  svg: () => h(OwnIn, { ns: "svg" }, h(Hooked, null, h("a", null, "text ", h(Pings, { name: "in" })))),
  title: () => h(OwnIn, { ns: "svg" }, h(Hooked, null, h("a", null, h("title", null, "t")))),
  // written for the <svg> of the page, shown in the <foreignObject> its component draws
  html: () => h("svg", null, h(OpenIn, { draws: ["foreignObject", "div"] }, h(Hooked, null, h("a", null, "text ", h(ClickCard, { name: "in" }))))),
};
for (const [name, middle] of Object.entries(SHARED))
  pages.push({
    id: `shared-${name}`,
    title: `server children whose names say neither HTML nor SVG, shown in the other one (${name}): what is not seen is said`,
    Page: () => h("main", null, middle(), h(ClickCard, { name: "later" })),
    run: every(["later"], async ({ click, settle }) => {
      if (name !== "html") return click(".draw");
      document.querySelector(".openin").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
    }),
  });

// a page made of its name
export const made = (id) => {
  const [, kind, n, open] = /^(ns|thread|fat)-(\d+)(-open)?$/.exec(id) || [];
  return kind === "ns" ? namespaces(+n, !!open) : kind ? threads(+n, kind === "fat" ? FatReply : undefined) : undefined;
};

// ---- R4-7: raw HTML is read as plain React reads it, or is not sent
// Strings a sanitiser that reads HTML lets pass: nothing in them is an <img>, read as HTML
const MX = [
  "<style><img class=live></style>",
  '<style><!--</style><i title="--><img class=live>">t</i>',
  "<title><img class=live></title>",
  "<textarea><img class=live></textarea>",
  "<xmp><img class=live></xmp>",
  "<noembed><img class=live></noembed>",
  "<noframes><img class=live></noframes>",
  "<iframe><img class=live></iframe>",
  '<!--[CDATA[--><i title="]]><img class=live>">t</i>',
  '<style><a title="</style><img class=live>"></style>',
  '<p><style><!--</style><i title="--><img class=live>">t</i></p>',
  "<b><style>/*<img class=live>*/</style></b>",
  "<noscript><img class=live></noscript>",
  "<template><img class=live></template>",
  "<select><style><img class=live></style></select>",
];
const OUTSIDE = [["div"], ["svg"], ["svg", "g"], ["svg", "foreignObject"], ["svg", "desc"], ["svg", "title"], ["math"], ["math", "mtext"], ["math", "mi"], ["math", "annotation-xml"], ["svg", "foreignObject", "div", "math"]];
const DRAWS = [[], ["div"], ["svg"], ["foreignObject"], ["g"], ["desc"], ["math"], ["mtext"], ["mi"], ["annotation-xml"], ["svg", "foreignObject"], ["math", "mtext"], ["math", "annotation-xml", "svg", "foreignObject"]];
const HOLDS = [[], ["div"], ["a"], ["g"], ["svg"], ["svg", "g"], ["foreignObject"], ["desc"], ["math"], ["mrow"], ["mtext"], ["select"], ["picture"], ["noscript"], ["svg", "foreignObject"], ["table", "tbody", "tr", "td"], ["annotation-xml"]];
const TAGS = ["a", "a", "a", "title", "style", "script", "div", "g", "span", "desc", "foreignObject", "mtext", "mi", "annotation-xml", "template", "noscript", "svg", "math", "font", "select"];
const attrs = (tag, key) => ({ key, ...(tag === "annotation-xml" ? { encoding: key % 2 ? "text/html" : "application/xhtml+xml" } : {}) });
const nest = (tags, what) => tags.reduceRight((inner, tag, i) => h(tag, attrs(tag, i), inner), what);
// (`open`: shown from the start, so that the server draws it)
export function namespaces(seed, open = false) {
  let s = seed * 2654435761;
  const pick = (list) => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0), list[(s >>> 8) % list.length]);
  const outside = pick(OUTSIDE), draws = pick(DRAWS), holds = pick(HOLDS), tag = pick(TAGS), html = pick(MX), way = pick(["plain", "hooked", "beside", "fallback"]);
  const text = (tag === "style" || tag === "script") && seed % 2;
  const child = () => h(tag, { key: "x", ...attrs(tag, 1), ...(text ? {} : { dangerouslySetInnerHTML: { __html: html } }) }, ...(text ? ["/* <img class=live> */"] : []));
  const given = () => {
    const one = nest(holds, child());
    return way === "hooked" ? h(Hooked, null, one) : way === "beside" ? [h("a", { key: 1 }, "beside"), h(Bare, { key: 2 }), h(Hooked, { key: 3 }, one)] : one;
  };
  return {
    id: "ns-" + seed + (open ? "-open" : ""),
    title: `<${[...outside, `OpenIn draws <${draws.join("><")}>`, ...holds, tag].join("><")}> ${way} ${text ? "text" : html}`,
    Page: () => h("main", null, nest(outside, way === "fallback" ? h(Suspense, { fallback: given() }, h(Shows, null, "content")) : h(OpenIn, { draws, open }, given())), h(ClickCard, { name: "later" })),
    async run({ settle, log }) {
      document.querySelector(".openin")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle(20);
      document.querySelector(".card-later").click();
      await settle(20);
      log("live: " + document.querySelectorAll(".live").length);
      log(counters());
    },
  };
}

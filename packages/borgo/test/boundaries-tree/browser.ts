// The browser half of e2e/boundaries-tree.e2e.ts. One page of pages.ts, one of two ways:
//   mode "react"  the page is react-dom/server's markup inside <div id="root">, and ONE hydrateRoot of the whole
//                 page hydrates it: what one React tree means;
//   mode "borgo"  the page is the document borgo's renderer wrote, with its markers and self.__b, and the
//                 runtime the build writes into a page's entry (src/boundary-runtime.js) takes it from there.
// What the components and the page's steps log is left in window.__RESULT.
// @ts-nocheck
import { Component, createElement as h } from "react";
import { makeRouteBoundary } from "../../src/router";
import { hydrateRoot } from "react-dom/client";
import { boot } from "../../src/boundary-runtime.js";
import { L, T, effects, resetGates, table } from "./client";
import { hookIds, scenarios } from "./pages";
import { made } from "./waits";

const w = window as any;
const said: string[] = [];
const short = (x: unknown) => (x instanceof Error ? x.message : String(x)).replace(/\s+/g, " ").slice(0, 160);
console.error = (...a: unknown[]) => void said.push("console.error: " + a.map(short).join(" ").slice(0, 160));
console.warn = (...a: unknown[]) => void said.push("console.warn: " + a.map(short).join(" ").slice(0, 160));
window.addEventListener("error", (e) => void said.push("window.error: " + short(e.message)));

const scenario = scenarios.find((s) => s.id === w.__PAGE) ?? made(w.__PAGE)!;
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

if (scenario.prepare) scenario.prepare();
// (of a page that comes in parts nothing is asked here: React's reveal takes nodes away itself)
const before = [...document.body.querySelectorAll("*")].filter((el) => el.tagName !== "SCRIPT" && !scenario.streamed);
// ...and every text with them (bindx-*: no content missing)
const nodesBefore: Node[] = [...before];
// (each text that says something, a number aside - a counter's - and how often)
const textsOf = () => {
  const all: Record<string, number> = {};
  for (let w = Document.prototype.createTreeWalker.call(document, document.body, NodeFilter.SHOW_TEXT), n: Node | null; (n = w.nextNode()); ) {
    const said = (n as Text).data.trim();
    if (n.parentElement?.tagName !== "SCRIPT" && said && !/^\d+$/.test(said)) all[said] = (all[said] || 0) + 1;
  }
  return all;
};
for (let w = Document.prototype.createTreeWalker.call(document, document.body, NodeFilter.SHOW_TEXT), n: Node | null; (n = w.nextNode()); ) if (n.parentElement?.tagName !== "SCRIPT" && !scenario.streamed) nodesBefore.push(n);
const textsBefore = textsOf();
// WHICH CLIENT COMPONENTS HAVE THEIR OWN PAIR WHOLE, read off the document before any code ran and by no code
// of the runtime's: by the `name` its record carries, whether the comment that opens it and the one that closes
// it - same kind or e, same number, same token - stand under one parent; in a table, with something between
const pairs: Record<string, boolean> = {};
{
  const records = ((self as unknown as { __b?: unknown[] }).__b || []) as unknown[];
  const comments: Comment[] = [];
  for (let w = Document.prototype.createTreeWalker.call(document, document, NodeFilter.SHOW_COMMENT), n: Node | null; (n = w.nextNode()); ) comments.push(n as Comment);
  records.forEach((r, k) => {
    const name = Array.isArray(r) && r[1] && typeof r[1] === "object" ? (r[1] as { name?: unknown }).name : undefined;
    if (typeof name !== "string") return;
    const opens = comments.find((c) => new RegExp(`^~[bc]${k}\\.${records[0]}$`).test(c.data));
    const closes = comments.find((c) => new RegExp(`^~/[bce]${k}\\.${records[0]}$`).test(c.data));
    let whole = !!opens && !!closes && opens.parentNode === closes.parentNode && !!(opens.compareDocumentPosition(closes) & 4);
    if (whole && /^(TABLE|TBODY|THEAD|TFOOT|TR)$/.test((opens!.parentNode as Element).tagName || "") && closes!.data[2] !== "e") {
      whole = false;
      for (let n = opens!.nextSibling; n && n !== closes; n = n.nextSibling) if (n.nodeType === 1 || (n.nodeType === 3 && (n as Text).data.trim())) whole = true;
    }
    pairs[name] = whole;
  });
  // (every comment of the render with the element it stands in, for a reader of a failed run)
  pairs[" "] = comments.filter((c) => c.data[0] === "~").map((c) => c.data.replace("." + records[0], "") + "@" + (c.parentNode as Element).localName).join(" ") as never;
}
// the document as a visitor has it: every element with its attributes and every text, in their order, comments
// and scripts left out - before any of the page's code ran (what a visitor without scripts has), and after it
// (asked of the prototypes: a form answers `attributes`, `childNodes`, `nodeType` with its control of that name)
const ask = <T,>(of: object, name: string) => Object.getOwnPropertyDescriptor(of, name)!.get as (this: unknown) => T;
const kindOf = ask<number>(Node.prototype, "nodeType");
const valueOf = ask<string | null>(Node.prototype, "nodeValue");
const childrenOf = ask<NodeListOf<ChildNode>>(Node.prototype, "childNodes");
const nameOf = ask<string>(Element.prototype, "localName");
const attributesOf = ask<NamedNodeMap>(Element.prototype, "attributes");
const contentOf = ask<DocumentFragment>(HTMLTemplateElement.prototype, "content");
const shot = (node: Node = document.body): string => {
  if (kindOf.call(node) === 3) return valueOf.call(node) || "";
  if (kindOf.call(node) !== 1) return "";
  const name = nameOf.call(node);
  if (name === "script") return "";
  const inside = node instanceof HTMLTemplateElement ? contentOf.call(node) : node;
  return `<${name}${[...attributesOf.call(node)].map((a) => ` ${a.name}="${a.value}"`).sort().join("")}>${[...childrenOf.call(inside)].map((n) => shot(n)).join("")}</${name}>`;
};
const sent = shot();
// a clock that ticks once per task: two layout effects with different ticks ran in different tasks, and the
// browser may have painted between them
let running = true;
const channel = new MessageChannel();
channel.port1.onmessage = () => {
  T.epoch++;
  if (running) channel.port2.postMessage(0);
};
channel.port2.postMessage(0);

const started = performance.now();
// (plain React is given the page as a page hydrated whole by borgo is: in the boundary whose notice stands for an
// error nothing else caught - mount.ts, compose. A server page has the same one, by boot)
// (an error React recovered from is said as React says it when nobody asks to be told: to the window, on both sides)
// (what the app's onClientError would be told: on a hydrated page by the boundary and by the root - mount.ts - and
// on a server page by the runtime)
// (one report may hold several things said while the page was read, each on lines of its own: each is kept)
const told = (e: unknown) => void L("onClientError: " + (e instanceof Error ? e.message.split("\n\n").map(short).join("\n\n") : short(e)));
if (w.__MODE === "react") {
  const inBoundary = h(makeRouteBoundary(Component as never, h), { fallback: scenario.ErrorBoundary, report: told }, h(scenario.Page));
  hydrateRoot(document.getElementById("root")!, scenario.Layout ? h(scenario.Layout, null, inBoundary) : inBoundary);
} else boot(table, undefined, makeRouteBoundary, told);
await settle(200);
// (parts that come late in a view transition: Firefox moves those of one that began before the document had arrived half
// a second after it began, whatever its animation does, and the page is read after that. Two seconds at most, which is
// less than the animations of those pages last)
const dead = () => { const el = document.querySelector(".card-shell"); return el && !Object.keys(el).some((key) => key.startsWith("__reactProps")); };
for (let i = 0; i < 20 && /^vt-late/.test(scenario.id) && dead(); i++) await settle(100);
// (and until nothing more is heard: what stands in a Suspense is hydrated in a task of its own, later on a busy machine)
for (let heard = -1; heard !== T.log.length; await settle(100)) heard = T.log.length;
const mounted = T.log.length;
L("-- hydrated, the server's nodes are kept: " + before.every((el) => el.isConnected));
const hydrated = shot();

const click = async (selector: string, what = "click") => {
  const el = document.querySelector(selector) as HTMLElement | null;
  if (!el) return void L(`-- ${what} ${selector}: NO SUCH ELEMENT`);
  L(`-- ${what} ${selector}`);
  try {
    if (what === "focus") el.focus();
    else el.click();
  } catch (e) {
    L("-- the click threw: " + (e as Error).message);
  }
  await settle();
};
try {
  await scenario.run({ click, settle, log: L });
} catch (e) {
  L("-- the test threw: " + (e as Error).message);
}
await settle();
running = false;
const lines = T.log.slice(mounted);
const after = lines.slice(lines.findIndex(([, line]) => line.startsWith("-- click")) + 1).filter(([, line]) => line.startsWith("layout ") || line.startsWith("driver "));
w.__RESULT = {
  // what was logged while the page was hydrated: the order of the first effects
  mount: T.log.slice(0, mounted).map(([, line]) => line),
  log: lines.map(([, line]) => line),
  // in how many tasks the layout effects after the first click ran
  layoutTasks: new Set(after.map(([e]) => e)).size,
  // from the call that hydrates the page to its first layout effect (read by no comparison: a measurement)
  hydrateMs: T.first === undefined ? null : T.first - started,
  said,
  // the document before the page's code ran, and whether it was the same once the page was hydrated
  sent,
  untouched: hydrated === sent,
  // every element and every text of the document as it stood before any code ran is in it still, the same node
  kept: nodesBefore.every((n) => n.isConnected),
  // the texts the server sent that the document holds less often now, and the ones it holds more often
  missing: Object.keys(textsBefore).filter((said) => (textsOf()[said] || 0) < textsBefore[said]),
  twice: Object.keys(textsBefore).filter((said) => (textsOf()[said] || 0) > textsBefore[said]),
  // the document when the page had run
  final: shot(),
  pairs,
  hookIds: hookIds(),
  effects: { ...effects },
};
void resetGates;

// (read by libraries/entry.ts, which is this page with more pages in it)
export const ran = true;

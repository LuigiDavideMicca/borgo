// WHAT BORGO READS OF REACT'S OWN SCRIPTS, held against the react-dom that is installed. A part of a page that comes late
// is put in its place by inline scripts of react-dom/server's: $RC queues it in $RB, $RV($RB) moves in all that is
// queued - in a view transition where one is to show it, kept as document.__reactViewTransition. The browser's half of
// BORGO_ENGINE=2 (src/boundary-runtime.js, placed) reads those four names before it reads the page. They are React's to
// change, in any version: the day one does, this file is red, and nothing else needs to be (security review, note 58, R5-8).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";

const h = React.createElement as (type: unknown, props?: unknown, ...children: unknown[]) => React.ReactElement;
const native = { Response: globalThis.Response, ReadableStream: globalThis.ReadableStream, TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder, queueMicrotask: globalThis.queueMicrotask };
const ViewTransition = (React as unknown as { ViewTransition: unknown }).ViewTransition;
type Names = { $RB: unknown[]; $RV: (queue: unknown[]) => void; $RC: unknown; requestAnimationFrame: unknown; __b: unknown };
const g = globalThis as unknown as Names;
let boot: (components: unknown[]) => void;
const errors: string[] = [];
const was = console.error;

const served = async (page: (late: unknown) => unknown): Promise<string> => {
  const Late = async () => (await Bun.sleep(5), h("b", { className: "late" }, "late"));
  const stream = await renderToReadableStream(h("main", null, page(h(Late))));
  return new Response(stream).text();
};
let plain = "";
let moving = "";
beforeAll(async () => {
  plain = await served((late) => h(React.Suspense, { fallback: "wait" }, late));
  moving = await served((late) => h(ViewTransition, { enter: "auto", update: "auto" }, h(React.Suspense, { fallback: h("i", null, "wait") }, late)));
  GlobalRegistrator.register({ url: "https://app.test/" });
  Object.assign(globalThis, native);
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  // @ts-ignore javascript
  ({ boot } = await import("../src/boundary-runtime.js"));
});
afterAll(async () => {
  console.error = was;
  await GlobalRegistrator.unregister();
});
beforeEach(() => void (errors.length = 0));

// the document as it stands when all of it has come and React has not moved the part in: its scripts run in order, and
// the frame they ask for does not come
const open = (html: string) => {
  g.requestAnimationFrame = () => 0;
  g.__b = ["ab12cd34"];
  document.body.innerHTML = html.replace(/<script.*?<\/script>/gs, "");
  for (const [, code] of html.matchAll(/<script[^>]*>(.*?)<\/script>/gs)) (0, eval)(code!);
  return () => document.querySelector("main .late") !== null && !document.body.textContent!.includes("wait");
};

test("$RC queues in the list $RB, and $RV of that list moves in what is queued and leaves the list empty", () => {
  const there = open(plain);
  expect([typeof g.$RC, typeof g.$RV, Array.isArray(g.$RB), there()]).toEqual(["function", "function", true, false]);
  expect(g.$RB.length > 0 && g.$RB.every((n) => n instanceof Node)).toBe(true);
  const queue = g.$RB;
  g.$RV(queue);
  expect([there(), queue.length, (document as { __reactViewTransition?: unknown }).__reactViewTransition ?? null]).toEqual([true, 0, null]);
});
test("borgo's runtime puts the part in its place before it reads the page", () => {
  const there = open(plain);
  expect(there()).toBe(false);
  boot([]);
  expect([there(), errors]).toEqual([true, []]);
});
test("in a view transition: it is document.__reactViewTransition until it has ended, and borgo reads the page as soon as the part is in its place", async () => {
  const there = open(moving);
  expect([Array.isArray(g.$RB) && g.$RB.length > 0, typeof g.$RV]).toEqual([true, "function"]);
  const doc = document as unknown as { startViewTransition?: unknown; __reactViewTransition?: unknown; fonts?: unknown };
  let update: (() => unknown) | undefined;
  let skipped = 0;
  let end = () => {};
  const transition = { ready: Promise.resolve(), finished: new Promise<void>((r) => (end = r)), skipTransition: () => void skipped++ };
  doc.startViewTransition = (asked: { update: () => unknown }) => ((update = asked.update), transition);
  doc.fonts ??= { ready: Promise.resolve() };
  // (a transition is worth it for what is seen: happy-dom lays nothing out)
  Element.prototype.getBoundingClientRect = () => ({ left: 1, top: 1, width: 9, height: 9, right: 10, bottom: 10 }) as DOMRect;
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s };
  const queue = g.$RB;
  let read = 0;
  g.__b = new Proxy(["ab12cd34"], { get: (t, k) => (read++, Reflect.get(t, k)) });
  boot([]);
  expect([typeof update, doc.__reactViewTransition === transition, there(), read]).toEqual(["function", true, false, 0]);
  void update!();
  expect([there(), queue.length]).toEqual([true, 0]);
  await Bun.sleep(5);
  expect([read > 0, skipped]).toEqual([true, 0]);
  // (what comes while it goes on stands behind it)
  const late = [document.createComment(""), document.createElement("i")];
  g.$RV(late);
  expect(late.length).toBe(2);
  end();
  await Bun.sleep(5);
  expect([doc.__reactViewTransition, errors]).toEqual([null, []]);
});

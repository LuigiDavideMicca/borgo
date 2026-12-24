// The findings of the security review of ssr-string, each held as an input that both renderers render:
// react-dom/server's bytes against the engine's (programs/review.ts).
import { expect, test } from "bun:test";
import { program } from "./run";

test("B1: the engine writes a host element's OWN props, as react-dom/server does - nothing inherited, by any road", async () => {
  const r = await program("review", ["proto"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBeGreaterThan(1000);
  // bytes compared, not two refusals: the rest are tags the engine hands back (html, head, title, link, ...)
  expect(r.bytes).toBeGreaterThan(800);
}, 120_000);

test("B1/B2: a polluted Object.prototype changes nothing react-dom/server does not change", async () => {
  const r = await program("review", ["polluted"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBeGreaterThan(590);
  expect(r.bytes).toBeGreaterThan(580);
}, 120_000);

test("S1: use() gives its own promise's value after a retry; a retried task starts where it stopped; contexts beside react-dom/server", async () => {
  const r = await program("review", ["async"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(16);
}, 120_000);

test("async components, use(), promises as children, context and Suspense interleaved: the engine against react-dom/server, both at once", async () => {
  const r = await program("async-fuzz", ["1"]);
  expect(r.wrong).toEqual([]);
  expect(r.trees).toBeGreaterThanOrEqual(400);
  expect(r.bytes).toBeGreaterThan(250);
  expect(r.streamed).toBeGreaterThan(50);
  expect(r.handedBack).toBe(0);
}, 200_000);

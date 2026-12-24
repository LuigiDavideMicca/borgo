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

test("S1, N2: use() gives its own promise's value after a retry, also after a use() in a Consumer's function or a class's render; a retried task starts where it stopped; contexts beside react-dom/server", async () => {
  const r = await program("review", ["async"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(65);
}, 120_000);

test("async components, use(), promises as children, context and Suspense interleaved: the engine against react-dom/server, both at once", async () => {
  const r = await program("async-fuzz", ["1"]);
  expect(r.wrong).toEqual([]);
  expect(r.trees).toBeGreaterThanOrEqual(400);
  expect(r.bytes).toBeGreaterThan(250);
  expect(r.streamed).toBeGreaterThan(50);
  expect(r.handedBack).toBe(0);
}, 200_000);

test("S2: a walk that was abandoned runs nothing more - no component, no onError", async () => {
  const r = await program("review-engine", ["abandoned"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(6);
}, 60_000);

test("N6: a request that is over - rendered, streamed, cancelled, handed back or failed - does not hold the page it rendered", async () => {
  const r = await program("review-engine", ["retired"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(6);
}, 60_000);

test("S4: cache() keys objects by identity and primitives by value, as React's; a request that ended holds no store; N5: the tables of names keep short names only", async () => {
  const r = await program("review-engine", ["cache"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(27);
}, 60_000);

test("depth: wherever react-dom/server renders 1,000 to 20,000 levels the engine renders the same or hands back; an overflow is never the engine's error", async () => {
  const r = await program("review-engine", ["deep"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(60);
  // and the engine is handed nothing react-dom/server could render: every level the two share is byte for byte
  expect(Object.values(r.table as Record<string, Record<string, string>>).every((row) => row["1000"]!.startsWith("renders / "))).toBe(true);
}, 300_000);

test("the transform writes a key given as a JSX string as its value, never as its source text; N3: an attribute written twice is written once, the last, as JSX has it", async () => {
  const r = await program("review-engine", ["transform"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(31);
}, 60_000);

test("what a file's cached transform is keyed by includes the parser's version and Bun's", async () => {
  const { segmentCacheKey } = await import("../../src/ssr-string/index");
  const parser = (await import("oxc-parser/package.json")).version;
  const key = segmentCacheKey({ version: "19.3.1" }, "/runtime.js");
  expect(key).toContain(`.oxc-${parser}.`);
  expect(key).toContain(`.bun-${Bun.version}.`);
  expect(key).toContain(".19.3.1.");
});

test("S3: a refusal after the shell - the browser renders the part on a page that hydrates, a page without client code is never streamed; a route is handed back for a while, not for ever", async () => {
  const r = await program("review-engine", ["late"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(23);
}, 60_000);

test("N1, N4: an object as a child is React's error, not a refusal; the wait of a route handed back starts over once the renderer renders it again; a refusal after the shell hands the route back at once, and a burst is one refusal", async () => {
  const r = await program("review-engine", ["backoff"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(34);
}, 60_000);

test("a portal and an element whose type is not a component are React's errors, in react-dom/server's words, and no refusal; what react-dom/server renders is rendered or handed back", async () => {
  const r = await program("review-engine", ["throws"]);
  expect(r.different).toEqual([]);
  expect(r.cases).toBe(86);
}, 60_000);

test("every code the renderer prints is in the registry, as a render or a boot code", async () => {
  const { ERRORS } = await import("../../src/errors");
  const { readFileSync } = await import("node:fs");
  const dir = new URL("../../src/ssr-string/", import.meta.url);
  const codes = new Set<string>();
  for (const file of ["index.ts", "engine.js"]) for (const m of readFileSync(new URL(file, dir), "utf8").matchAll(/BORGO_E\d{4}/g)) codes.add(m[0]);
  expect([...codes].sort()).toEqual(["BORGO_E4201", "BORGO_E4202", "BORGO_E4203", "BORGO_E4204"]);
  for (const c of codes) expect(["render", "boot"]).toContain(ERRORS[c]!.where);
});

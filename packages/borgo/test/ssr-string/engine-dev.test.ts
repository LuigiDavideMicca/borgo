// The renderer beside React's development build, which is what borgo dev loads: the same comparison as
// engine-diff.test.ts, and what that build alone writes, the message and the stacks of a boundary that failed
import { expect, test } from "bun:test";
import { program } from "./run";

const development = { NODE_ENV: "development" };

test("every case of the corpus is the development build's bytes too", async () => {
  const r = await program("diff", [], development);
  expect(r.wrong).toEqual([]);
  expect(r.cases).toBe(57);
  expect(r.lazy.wrong).toEqual([]);
}, 260_000);

test("a boundary that fails says its message and its stacks as the development build does, and the boot check knows that build", async () => {
  const r = await program("dev-boundary", [], development);
  expect(r).toMatchObject({ development: true, off: null, lines: [] });
  for (const [name, [theirs, ours]] of Object.entries(r.pages as Record<string, [string, string]>)) expect([name, ours]).toEqual([name, theirs]);
  expect(r.pages.shell[1]).toContain('data-msg="Switched to client rendering because the server rendering errored:\n\nno &lt;b&gt; &amp; &quot;q&quot;"');
  expect(r.pages.shell[1]).toMatch(/data-cstck="\n {4}at Fails \([^)]*dev-boundary\.tsx:\d+:\d+\)\n {4}at InMemo /);
  // and none of it beside the production build
  const p = await program("dev-boundary");
  expect(p.development).toBe(false);
  expect(JSON.stringify(p.pages)).not.toContain("Switched to");
  for (const [name, [theirs, ours]] of Object.entries(p.pages as Record<string, [string, string]>)) expect([name, ours]).toEqual([name, theirs]);
}, 60_000);

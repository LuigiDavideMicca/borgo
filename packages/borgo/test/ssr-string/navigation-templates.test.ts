// The second output of the static-segment transform: the templates of a navigation by data. Each program draws pages
// from the templates and the values of their holes (navigation-runtime.ts) and holds them to the same pages drawn
// without a transform: the renderer's corpus, and the transform's own fuzz.
import { expect, test } from "bun:test";
import { FULL, program } from "./run";

test("the corpus, drawn from the templates and their values, is the corpus", async () => {
  const r = await program("navigation-corpus");
  expect(r.wrong).toEqual([]);
  // twice over: every function taken for a component, and only what the file shows to be one
  expect(r.same).toBe(2 * r.cases);
  expect(r.templates).toBeGreaterThan(300);
  expect(r.values).toBeGreaterThan(1000);
}, 260_000);

for (const seed of FULL ? ["12345", "777", "2026"] : ["12345"]) {
  test(`random modules, drawn from the templates and their values (seed ${seed})`, async () => {
    const r = await program("transform-fuzz", [seed, "navigation"]);
    expect(r.shown).toEqual([]);
    expect(r.diff).toBe(0);
    expect(r.fbDiff).toBe(0);
    expect(r.parseFail).toBe(0);
    expect(r.same + r.bothThrow).toBe(r.total);
    expect(r.stats.staticElements + r.stats.templatedElements).toBeGreaterThan(r.stats.hostElements / 8);
  }, 260_000);
}

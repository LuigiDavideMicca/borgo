// The static-segment transform on random JSX source: the plain module through react-dom/server, the
// transformed module through the renderer, and the transformed module through react-dom/server (the
// fallback path) must agree. 900 functions here, 6,000 with BORGO_SSR_FULL=1.
import { expect, test } from "bun:test";
import { program } from "./run";

test("a transformed module renders what the module as written renders, by either renderer", async () => {
  const r = await program("transform-fuzz");
  expect(r.shown).toEqual([]);
  expect(r.diff).toBe(0);
  expect(r.fbDiff).toBe(0);
  expect(r.parseFail).toBe(0);
  expect(r.same + r.bothThrow).toBe(r.total);
  // the fuzz is of the transform: most functions must have been changed by it
  expect(r.changedFns).toBeGreaterThan(r.total / 2);
}, 260_000);

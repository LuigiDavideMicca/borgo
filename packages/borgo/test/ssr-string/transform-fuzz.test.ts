// The static-segment transform on random JSX source: the plain module through react-dom/server, the
// transformed module through the renderer, and the transformed module through react-dom/server (the
// fallback path) must agree. 900 components here, 3 x 6,000 with BORGO_SSR_FULL=1.
import { expect, test } from "bun:test";
import { FULL, program } from "./run";

for (const seed of FULL ? ["12345", "777", "2026"] : ["12345"]) {
  test(`a transformed module renders what the module as written renders, by either renderer (seed ${seed})`, async () => {
    const r = await program("transform-fuzz", [seed]);
    expect(r.shown).toEqual([]);
    expect(r.diff).toBe(0);
    expect(r.fbDiff).toBe(0);
    expect(r.parseFail).toBe(0);
    expect(r.same + r.bothThrow).toBe(r.total);
    // the fuzz is of the transform: it must have compiled a good part of the host elements, and the modules must
    // be full of components that read what they are given
    expect(r.stats.staticElements + r.stats.templatedElements).toBeGreaterThan(r.stats.hostElements / 8);
    expect(r.readers).toBeGreaterThan(r.total / 4);
  }, 260_000);
}

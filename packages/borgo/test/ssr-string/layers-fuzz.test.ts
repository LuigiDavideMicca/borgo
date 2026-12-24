// The two layers of a page that is not hydrated as a whole: server markup (no hydration markers), client
// boundaries inside it (markers on, props written into the boundary's marker), server children handed to a
// client component. Random trees with hostile strings: the markup must be react-dom/server's once the
// markers are removed by their grammar, every boundary's props must decode to what was passed, and the
// bytes inside a boundary must be react-dom/server's for that component alone.
// 400 trees here, 2 x 3,000 with BORGO_SSR_FULL=1.
import { expect, test } from "bun:test";
import { FULL, program } from "./run";

for (const seed of FULL ? ["12345", "777"] : ["12345"]) {
  test(`layers, seed ${seed}`, async () => {
    const r = await program("layers-fuzz", [seed]);
    expect(r.bad).toBe(0);
    expect(r.same).toBe(r.trees);
    expect(r.propsOk).toBe(r.bounds);
    expect(r.innerOk).toBe(r.innerChecked);
    expect(r.bounds).toBeGreaterThan(r.trees / 2);
  }, 260_000);
}

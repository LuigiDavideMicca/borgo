import { afterEach, expect, test } from "bun:test";
import { cache } from "../../src/cache";

// borgo-framework/cache: a saving where the page renderer is, and a plain call anywhere else

const SLOT = Symbol.for("borgo.ssr.cache");
type Slot = { used: boolean; wrap: (<T extends (...args: any[]) => unknown>(fn: T) => T) | null };
const slot = () => (globalThis as { [SLOT]?: Slot })[SLOT];

afterEach(() => {
  const s = slot();
  if (s) s.wrap = null;
});

test("without the renderer a cached function calls through, each time, with its arguments and its this", () => {
  let calls = 0;
  const twice = cache(function (this: { k: number } | void, n: number) {
    calls++;
    return { n: n * 2, k: this ? this.k : undefined };
  });
  expect(twice(2)).toEqual({ n: 4, k: undefined });
  expect(twice(2)).not.toBe(twice(2));
  expect(twice.call({ k: 7 }, 1)).toEqual({ n: 2, k: 7 });
  expect(calls).toBe(4);
});

test("making one says so, for the renderer that is loaded later", () => {
  cache(() => 1);
  expect(slot()!.used).toBe(true);
});

test("once the renderer left its own, the function goes through it: wrapped once, at its first call after", () => {
  let wrapped = 0;
  const seen: unknown[][] = [];
  const f = cache((a: number, b: number) => a + b);
  expect(f(1, 2)).toBe(3);
  slot()!.wrap = ((fn: (...args: unknown[]) => unknown) => {
    wrapped++;
    return (...args: unknown[]) => {
      seen.push(args);
      return fn(...args);
    };
  }) as Slot["wrap"];
  expect(f(2, 3)).toBe(5);
  expect(f(4, 5)).toBe(9);
  expect(wrapped).toBe(1);
  expect(seen).toEqual([[2, 3], [4, 5]]);
});

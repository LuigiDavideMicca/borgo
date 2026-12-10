import { expect, test } from "bun:test";
import { readBench, serialize } from "./bench";

const bench = readBench();

test("the bench block is the newest campaign", () => {
  expect(bench.scenarios.map((s) => s.id)).toEqual(["hello-json", "api-list", "ssr-page", "static-asset", "memory-conn"]);
  expect(bench.scenarios.map((s) => s.unit)).toEqual(["req/s", "req/s", "req/s", "req/s", "KiB"]);
  for (const scenario of bench.scenarios) {
    expect(scenario.rows.length).toBeGreaterThan(0);
    for (const row of scenario.rows) {
      expect(row.label).not.toBe("");
      expect(row.sweeps.length).toBeGreaterThan(0);
      const sorted = [...row.sweeps].sort((a, b) => a - b);
      expect(row.median).toBeGreaterThanOrEqual(sorted[0]!);
      expect(row.median).toBeLessThanOrEqual(sorted.at(-1)!);
    }
  }
  if (bench.file === "run-2026-12-05T19-23-16.json") {
    expect(bench.driftCount).toBe(11);
    expect(bench.comparisons).toBe(27);
    expect(bench.worstDrift).toEqual({ app: "astro", scenario: "ssr-page", percent: 7.6 });
    const ssr = bench.scenarios.find((s) => s.id === "ssr-page")!;
    expect(ssr.rows.map((row) => row.app)).toEqual(["borgo", "astro", "nextjs"]);
    expect(ssr.rows[0]).toEqual({ app: "borgo", label: "borgo (this repo)", sweeps: [4818, 4891.3], median: 4854.65 });
  }
});

test("the same run gives the same bytes", () => {
  expect(serialize(readBench())).toBe(serialize(bench));
});

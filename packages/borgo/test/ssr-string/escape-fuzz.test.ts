// Escaping: random hostile strings in every context the renderer writes (text, attributes, urls, style,
// <script>, <style>, <textarea>, <select>), against react-dom/server and against an HTML parser.
// 5,000 trees here, 40,000 with BORGO_SSR_FULL=1 (the scheduled job).
import { expect, test } from "bun:test";
import { program } from "./run";

test("no input breaks out of its context, and every tree is react-dom/server's bytes", async () => {
  const r = await program("escape-fuzz");
  expect(r.firstDiffs).toEqual([]);
  expect(r.diff).toBe(0);
  expect(r.injected).toBe(0);
  expect(r.same + r.bothThrew).toBe(r.trees);
  expect(r.escSame).toBe(r.escOf);
  expect(r.trees).toBeGreaterThanOrEqual(5000);
}, 260_000);

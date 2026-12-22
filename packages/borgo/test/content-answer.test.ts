import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildContent } from "../src/content-run";

const dir = mkdtempSync(join(tmpdir(), "borgo-answer-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// a pipe takes what its reader left room for: on linux an exit right after the
// write cut an answer of a megabyte short, and the build said content.ts did
// not load instead of what was wrong in it
test("an answer longer than a pipe holds arrives whole", async () => {
  mkdirSync(join(dir, ".borgo"));
  writeFileSync(join(dir, "content.ts"), 'throw new Error("x".repeat(4_000_000) + " the end");\n');
  const said = ((await buildContent({}, "out", dir).catch((e) => e)) as Error).message;
  expect(said).toStartWith("content.ts: xxx");
  expect(said).toEndWith(" the end");
});

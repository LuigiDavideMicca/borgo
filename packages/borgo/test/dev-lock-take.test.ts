import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeDevLock } from "../src/dev";

const dir = () => mkdtempSync(join(tmpdir(), "borgo-lock-"));

test("an empty directory is taken", () => {
  const path = join(dir(), "dev.lock");
  expect(takeDevLock(path, "mine")).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("mine");
});

test("a stale lock in the way is replaced, once", () => {
  const path = join(dir(), "dev.lock");
  writeFileSync(path, "stale");
  expect(takeDevLock(path, "mine")).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("mine");
});

// two sessions started together: both judged the directory free. The write
// is what decides, and it decides for one
test("of two that take it at once, one does", () => {
  const path = join(dir(), "dev.lock");
  writeFileSync(path, "stale");
  // the other session writes between this one's removal and its second try
  const taken = takeDevLock(path, "mine", (p) => {
    unlinkSync(p);
    writeFileSync(path, "theirs");
  });
  expect(taken).toBe(false);
  expect(readFileSync(path, "utf8")).toBe("theirs");
});

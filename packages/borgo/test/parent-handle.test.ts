import { afterEach, describe, expect, test } from "bun:test";
import { holdProcess, parentGone, watchParent, type ParentReading } from "../src/parent-watch";

// Windows alone: a pid is given to another process once the last handle to
// the one that had it is closed, so a handle is the launcher and no stranger
const spawned: ReturnType<typeof Bun.spawn>[] = [];
const sleeper = () => {
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60_000)"], { stdout: "ignore", stderr: "ignore" });
  spawned.push(child);
  return child;
};
afterEach(async () => {
  for (const child of spawned.splice(0)) {
    child.kill();
    await child.exited;
  }
});
const alive: ParentReading = { direct: false, ppid: 1, killError: null, stat: null };

describe("the word of a handle", () => {
  test("a pid that answers is a stranger's once the process held has ended", () => {
    expect(parentGone(42, alive)).toBe(false);
    expect(parentGone(42, { ...alive, held: false })).toBe(false);
    expect(parentGone(42, { ...alive, held: true })).toBe(true);
    // no handle: what the pid says, as before
    expect(parentGone(42, { ...alive, held: null })).toBe(false);
    expect(parentGone(42, { ...alive, held: null, killError: "ESRCH" })).toBe(true);
    // and a handle that says it runs is not contradicted by a signal refused
    expect(parentGone(42, { ...alive, held: false, killError: "ESRCH" })).toBe(false);
  });
});

describe.skipIf(process.platform !== "win32")("on windows", () => {
  test("a process held runs until it ends, and stays ended", async () => {
    const child = sleeper();
    const held = holdProcess(child.pid)!;
    expect(held).not.toBeNull();
    expect(held.ended()).toBe(false);
    child.kill();
    await child.exited;
    expect(held.ended()).toBe(true);
    held.release();
    // released: nothing is known of it any more
    expect(held.ended()).toBeNull();
  });

  test("nothing is held of a pid nobody has, nor of one this process may not open", () => {
    expect(holdProcess(0)).toBeNull();
    expect(holdProcess(-1)).toBeNull();
    // the system process: alive, and not ours to open - the pid's word stays
    expect(holdProcess(4)).toBeNull();
    expect(holdProcess(4_000_000_000)).toBeNull();
  });

  test("a process that started after this one is no launcher of it", () => {
    const child = sleeper();
    expect(holdProcess(child.pid, { before: true })).toBeNull();
    expect(holdProcess(process.ppid, { before: true })).not.toBeNull();
  });

  test("the watch of a launcher ends with it, and not before", async () => {
    const child = sleeper();
    let gone = 0;
    const timer = watchParent(child.pid, () => gone++, 50, "TEST_PID");
    await Bun.sleep(400);
    expect(gone).toBe(0);
    child.kill();
    await child.exited;
    await Bun.sleep(300);
    clearInterval(timer!);
    expect(gone).toBeGreaterThan(0);
  });
});

test.skipIf(process.platform === "win32")("elsewhere there is no handle to hold", () => {
  expect(holdProcess(process.ppid)).toBeNull();
});

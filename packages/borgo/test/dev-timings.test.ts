import { describe, expect, test } from "bun:test";
import { createStepTimer, timingLine } from "../src/dev-timings";

describe("borgo dev: what a rebuild took", () => {
  test("each step is timed, in the order it ran", async () => {
    let clock = 0;
    const timer = createStepTimer(() => clock);
    await timer.time("codegen", async () => void (clock += 300));
    await timer.time("go build", async () => void (clock += 1200));
    timer.add("bundle", 90);
    expect(timer.take()).toEqual([
      { step: "codegen", ms: 300 },
      { step: "go build", ms: 1200 },
      { step: "bundle", ms: 90 },
    ]);
    // taken: the next rebuild starts from nothing
    expect(timer.take()).toEqual([]);
  });

  test("a step that throws is still timed, and still throws", async () => {
    let clock = 0;
    const timer = createStepTimer(() => clock);
    await expect(
      timer.time("go build", async () => {
        clock += 50;
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(timer.take()).toEqual([{ step: "go build", ms: 50 }]);
  });

  test("a step that ran twice in one rebuild is one figure", () => {
    const timer = createStepTimer(() => 0);
    timer.add("render restart", 100);
    timer.add("render restart", 150);
    expect(timer.take()).toEqual([{ step: "render restart", ms: 250 }]);
  });

  test("a negative reading is no time at all", () => {
    const timer = createStepTimer(() => 0);
    timer.add("render restart", -4);
    expect(timer.take()).toEqual([{ step: "render restart", ms: 0 }]);
  });

  test("the line says the total, then each step", () => {
    expect(
      timingLine("api rebuilt", 1900, [
        { step: "codegen", ms: 300 },
        { step: "go build", ms: 1200 },
        { step: "api restart", ms: 400 },
      ]),
    ).toBe("api rebuilt in 1.9s (codegen 300ms, go build 1.2s, api restart 400ms)");
    expect(timingLine("ready", 640, [])).toBe("ready in 640ms");
  });
});

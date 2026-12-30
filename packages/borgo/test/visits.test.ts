// What a request leaves running, counted by its client (src/visits.ts)
import { describe, expect, test } from "bun:test";
import { goDuration, shareOf, Visit, Visits } from "../src/visits";

const settledNow = async (what: unknown) => (what instanceof Promise ? Promise.race([what, Bun.sleep(0).then(() => "waits")]) : what);

describe("the places of requests whose work is not over", () => {
  test("one client's share, as the front counts it (placesPerClient, limits.go)", () => {
    expect([1, 2, 3, 4, 8, 10, 11, 12, 13, 16, 64, 512].map(shareOf)).toEqual([1, 1, 2, 3, 7, 9, 10, 11, 12, 12, 24, 136]);
  });

  test("a place is held until the answer and every call are over, and taken again by a call begun later", () => {
    const visits = new Visits(4);
    const visit = visits.enter("ada") as Visit;
    visit.begun();
    visit.ended();
    expect(visits.state).toEqual({ held: 1, clients: 1, waiting: 0 });
    visit.begun();
    visit.ended();
    visit.ended();
    expect(visits.state).toEqual({ held: 0, clients: 0, waiting: 0 });
    visit.begun();
    expect(visits.state.held).toBe(1);
    visit.ended();
    expect(visits.state).toEqual({ held: 0, clients: 0, waiting: 0 });
  });

  test("past its share a client waits for one of its own, in turn, and another client does not", async () => {
    const visits = new Visits(4);
    const mine = [1, 2, 3].map(() => visits.enter("ada") as Visit);
    const [next, after] = [visits.enter("ada"), visits.enter("ada")];
    expect(await settledNow(next)).toBe("waits");
    const other = visits.enter("bob");
    expect(other).toBeInstanceOf(Visit);
    mine[0]!.ended();
    // (there are four: bob's is the last)
    expect(await settledNow(next)).toBeInstanceOf(Visit);
    expect(await settledNow(after)).toBe("waits");
    mine[1]!.ended();
    expect(await settledNow(after)).toBeInstanceOf(Visit);
    expect(visits.state).toEqual({ held: 4, clients: 2, waiting: 0 });
  });

  test("it waits so long and no longer, and leaves nothing behind", async () => {
    const visits = new Visits(2, 30_000, 30);
    visits.enter("ada");
    expect(await visits.enter("ada")).toBeNull();
    expect(visits.state).toEqual({ held: 1, clients: 1, waiting: 0 });
  });

  test("work that never ends gives its place back at the limit, once", async () => {
    const visits = new Visits(2, 60, 100);
    const stuck = visits.enter("ada") as Visit;
    // (nobody looked at the clock until somebody waited)
    expect(await visits.enter("ada")).toBeInstanceOf(Visit);
    expect(visits.state).toEqual({ held: 1, clients: 1, waiting: 0 });
    stuck.ended();
    expect(visits.state.held).toBe(1);
  });

  test("a duration as Go writes it", () => {
    expect(["30s", "1m30s", "500ms", "1.5s", "1h", "0", "0s", "", undefined, "30", "x", "5 s", "-3s"].map(goDuration)).toEqual([30_000, 90_000, 500, 1_500, 3_600_000, null, null, null, null, null, null, null, null]);
  });
});

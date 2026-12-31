// What a visitor who left leaves running, counted by its client (src/visits.ts)
import { describe, expect, test } from "bun:test";
import { goDuration, shareOf, Visit, Visits } from "../src/visits";

const settledNow = async (what: unknown) => (what instanceof Promise ? Promise.race([what, Bun.sleep(0).then(() => "waits")]) : what);

describe("what those who left still have running", () => {
  test("one client's share, as the front counts it (placesPerClient, limits.go)", () => {
    expect([1, 2, 3, 4, 8, 10, 11, 12, 13, 16, 64, 512].map(shareOf)).toEqual([1, 1, 2, 3, 7, 9, 10, 11, 12, 12, 24, 136]);
  });

  // (as the server has it: whether its visitor is gone is read off the request)
  const there = (visits: Visits, client: string) => {
    const at = { gone: false };
    return Object.assign(new Visit(visits, client, () => at.gone), { leaves: () => void (at.gone = true) });
  };
  const gone = (visits: Visits, client: string) => {
    const visit = there(visits, client);
    visit.leaves();
    return visit;
  };
  const nobody = { left: 0, clients: 0, waiting: 0 };

  test("a request is nothing until its visitor leaves, and then until its answer and every call are over", () => {
    const visits = new Visits(4);
    const visit = there(visits, "ada");
    visit.begun();
    expect(visits.state).toEqual(nobody);
    visit.leaves();
    expect(visits.state).toEqual({ left: 1, clients: 1, waiting: 0 });
    visit.ended();
    expect(visits.state.left).toBe(1);
    visit.ended();
    expect(visits.state).toEqual(nobody);
    // a part that asks for more afterwards is work again
    visit.begun();
    expect(visits.state.left).toBe(1);
    visit.ended();
    expect(visits.state).toEqual(nobody);
  });

  test("one that is over when they leave leaves nothing, and what an answered one left is not counted", () => {
    const visits = new Visits(2);
    const over = there(visits, "ada");
    over.ended();
    over.leaves();
    const answered = there(visits, "ada");
    answered.begun();
    answered.ended();
    expect([visits.state, visits.lets("ada")]).toEqual([nobody, true]);
  });

  test("at its share a client waits for one of its own; nobody else does, however many have left", async () => {
    const visits = new Visits(4);
    const mine = [1, 2, 3].map(() => gone(visits, "ada"));
    for (const other of ["bob", "cat", "dan"]) for (let i = 0; i < 3; i++) gone(visits, other);
    expect(visits.state).toEqual({ left: 12, clients: 4, waiting: 0 });
    expect(visits.lets("eve")).toBe(true);
    const [next, after] = [visits.lets("ada"), visits.lets("ada")];
    expect([await settledNow(next), await settledNow(after), visits.state.waiting]).toEqual(["waits", "waits", 2]);
    mine[0]!.ended();
    expect([await next, await after, visits.state.waiting]).toEqual([true, true, 0]);
  });

  test("those who are still there are no reason to wait, however many; who leaves while another waits is counted", async () => {
    const visits = new Visits(4);
    const mine = Array.from({ length: 9 }, () => there(visits, "ada"));
    expect(visits.lets("ada")).toBe(true);
    for (const one of mine.slice(0, 3)) one.leaves();
    const next = visits.lets("ada");
    expect(await settledNow(next)).toBe("waits");
    // one that was there to the end makes no room...
    mine[8]!.ended();
    expect([await settledNow(next), visits.state]).toEqual(["waits", { left: 3, clients: 1, waiting: 1 }]);
    // ...nor does one of theirs, when another has left meanwhile
    mine[7]!.leaves();
    mine[0]!.ended();
    expect(await settledNow(next)).toBe("waits");
    mine[1]!.ended();
    expect(await next).toBe(true);
    for (const one of mine.slice(2, 8)) one.ended();
    expect(visits.state).toEqual(nobody);
  });

  test("it waits so long and no longer, and leaves nothing behind", async () => {
    const visits = new Visits(2, 30_000, 30);
    gone(visits, "ada");
    expect(await visits.lets("ada")).toBe(false);
    expect(visits.state).toEqual({ left: 1, clients: 1, waiting: 0 });
  });

  test("work that never ends counts for so long from its beginning, once", async () => {
    const visits = new Visits(2, 60, 100);
    const stuck = gone(visits, "ada");
    // (nobody looked at the clock until somebody waited)
    expect(await visits.lets("ada")).toBe(true);
    expect(visits.state).toEqual(nobody);
    stuck.ended();
    expect(visits.state).toEqual(nobody);
  });

  test("an answered one whose call never ends is not kept for good, its visitor still there", () => {
    const visits = new Visits(2, -1);
    for (let i = 0; i < 50; i++) {
      const visit = there(visits, "ada");
      visit.begun();
      visit.ended();
      expect(visits.lets("ada")).toBe(true);
    }
    expect(visits.held).toBe(0);
  });

  test("who waits goes on as soon as another finds that the time of what they left is over", async () => {
    const visits = new Visits(2, 40, 5_000);
    gone(visits, "ada");
    const next = visits.lets("ada");
    expect(await settledNow(next)).toBe("waits");
    await Bun.sleep(60);
    expect(visits.lets("ada")).toBe(true);
    expect([await settledNow(next), visits.state]).toEqual([true, nobody]);
  });

  test("a duration as Go writes it", () => {
    expect(["30s", "1m30s", "500ms", "1.5s", "1h", "0", "0s", "", undefined, "30", "x", "5 s", "-3s"].map(goDuration)).toEqual([30_000, 90_000, 500, 1_500, 3_600_000, null, null, null, null, null, null, null, null]);
  });
});

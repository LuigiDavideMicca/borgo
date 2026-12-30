// How many fills of kept components run at once (src/keep-places.ts)
import { describe, expect, test } from "bun:test";
import { FillPlaces, type Place } from "../src/keep-places";

// (64: a client's share is 24, the line 256, a client's share of it 72)
const enter = (places: FillPlaces, client: string, n: number, signal?: AbortSignal) => Array.from({ length: n }, () => places.enter(client, signal));
const counts = (list: (Place | null)[]) => ({ placed: list.filter((one) => one?.got === true).length, waiting: list.filter((one) => one && one.got !== true).length, refused: list.filter((one) => !one).length });

describe("the places of fills", () => {
  test("one client has its share of them and of the line, and the others the rest", () => {
    const places = new FillPlaces(64, 20);
    expect(counts(enter(places, "a", 200))).toEqual({ placed: 24, waiting: 72, refused: 104 });
    expect(counts(enter(places, "b", 200))).toEqual({ placed: 24, waiting: 72, refused: 104 });
    expect(counts(enter(places, "c", 200))).toEqual({ placed: 16, waiting: 72, refused: 112 });
    expect(counts(enter(places, "d", 200))).toEqual({ placed: 0, waiting: 40, refused: 160 });
    expect(places.state).toMatchObject({ running: 64, waiting: 256 });
  });

  test("a front that says no client: the whole is the only bound", () => {
    const places = new FillPlaces(64, 20);
    expect(counts(enter(places, "", 400))).toEqual({ placed: 64, waiting: 256, refused: 80 });
  });

  test("0 is no limit", () => {
    const places = new FillPlaces(0);
    expect(counts(enter(places, "a", 5_000))).toEqual({ placed: 5_000, waiting: 0, refused: 0 });
  });

  test("a place that is free again goes to the first in line with room in its share, and is given back once", async () => {
    const places = new FillPlaces(12, 5_000); // a share of 11
    const [first] = enter(places, "a", 11);
    const mine = places.enter("a", undefined)!;
    const theirs = places.enter("b", undefined)!;
    expect([mine.got === true, theirs.got]).toEqual([false, true]);
    const next = places.enter("b", undefined)!;
    theirs.release();
    // (a is at its share: the one behind it in line has room)
    expect(await next.got).toBe(true);
    expect(places.state).toMatchObject({ running: 12, waiting: 1 });
    first!.release();
    first!.release();
    expect(await mine.got).toBe(true);
    expect(places.state).toMatchObject({ running: 12, waiting: 0 });
  });

  test("one that more clients wait for is placed in the share of any of them", async () => {
    const places = new FillPlaces(64, 5_000);
    enter(places, "a", 24);
    const place = places.enter("a", undefined)!;
    expect(places.state).toMatchObject({ running: 24, waiting: 1 });
    place.join("b", undefined);
    expect(await place.got).toBe(true);
    place.release();
    expect(places.state).toMatchObject({ running: 24, waiting: 0 });
    // and it was b's: a has none more
    expect(places.now("a")).toBeNull();
    expect(places.now("b")).not.toBeNull();
  });

  test("who left waits no longer: the line holds what somebody is there for", async () => {
    const places = new FillPlaces(1, 5_000);
    const [held] = enter(places, "a", 1);
    const [one, two] = [new AbortController(), new AbortController()];
    const place = places.enter("a", one.signal)!;
    place.join("b", two.signal);
    one.abort();
    expect(places.state.waiting).toBe(1);
    two.abort();
    expect(await place.got).toBe(false);
    place.release();
    expect(places.state).toMatchObject({ running: 1, waiting: 0 });
    held!.release();
    expect(places.state).toEqual({ running: 0, waiting: 0, clients: 0 });
    const gone = AbortSignal.abort();
    enter(places, "a", 1);
    expect(await places.enter("a", gone)!.got).toBe(false);
  });

  test("nobody waits longer than a moment", async () => {
    const places = new FillPlaces(1, 30);
    enter(places, "a", 1);
    expect(await places.enter("a", undefined)!.got).toBe(false);
    expect(places.state).toEqual({ running: 1, waiting: 0, clients: 1 });
  });
});

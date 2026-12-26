import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// subscribe(topic, onEvent, { resume: true }) on a socket of its own, and on
// the page's shared one: what it says at the handshake, what it makes of the
// relay's "__joined", and what it does with the numbers of a kept topic

const realLocation = (globalThis as { location?: unknown }).location;
const realWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
const at = { ...((realLocation as object) ?? {}), protocol: "http:", host: "app.test" };

class FakeWS {
  static instances: FakeWS[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeWS.CONNECTING;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  get query() {
    return new URL(this.url).searchParams;
  }
  // as the relay reads it: not decoded
  get resume() {
    return /[?&]resume=([^&]*)/.exec(this.url)?.[1];
  }
  send(message: string) {
    this.sent.push(JSON.parse(message));
  }
  close() {
    this.readyState = FakeWS.CLOSING;
  }
  drop(code = 1006, reason = "") {
    this.readyState = FakeWS.CLOSED;
    this.onclose?.({ code, reason });
  }
  open() {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  raw(...frames: object[]) {
    this.onmessage?.({ data: JSON.stringify(frames.length === 1 ? frames[0] : frames) });
  }
  // the relay's own word carries its mark
  joined(topic: string, data: object) {
    this.raw({ topic, event: "__joined", relay: 1, data });
  }
  // and what a member publishes under the name, relayed by a 1.x instance of
  // a fleet in the middle of its upgrade, cannot
  forged(topic: string, data: object) {
    this.raw({ topic, event: "__joined", data });
  }
  event(topic: string, seq: number | undefined, data: unknown, event = "message") {
    this.raw(seq === undefined ? { topic, event, data } : { topic, event, seq, data });
  }
}

(globalThis as { location: unknown }).location = at;
(globalThis as { WebSocket: unknown }).WebSocket = FakeWS;
const { subscribe, resubscribe } = await import("../src/index");
await import("../src/shared-socket");
subscribe("warm", () => {}, { shared: true }).close();
await new Promise((done) => setTimeout(done, 20));

const sockets = FakeWS.instances;
const settled = () => new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)));
let made: Array<{ close(): void }> = [];

function join(topic: string, options: { shared?: boolean; resume?: boolean } = { resume: true }) {
  const heard: unknown[] = [];
  const channel = subscribe(topic as string, (event: string, data: unknown) => void heard.push(`${event}:${JSON.stringify(data)}`), {
    onOpen: (info) => void heard.push(`${info.reconnected ? "reopen" : "open"}:${info.recovered ? "recovered" : "not"}`),
    onRefused: (reason) => void heard.push(`refused:${reason}`),
    ...options,
  });
  made.push(channel);
  return { heard, ...channel };
}

const timers: Array<{ id: number; fn: () => void; delay: number }> = [];
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, random: Math.random };
const runTimers = () => {
  for (const timer of timers.splice(0)) timer.fn();
};

beforeEach(async () => {
  for (const channel of made) channel.close();
  made = [];
  await settled();
  sockets.length = 0;
  timers.length = 0;
  (globalThis as { location: unknown }).location = at;
  (globalThis as { WebSocket: unknown }).WebSocket = FakeWS;
  let ids = 0;
  Math.random = () => 1;
  globalThis.setTimeout = ((fn: () => void, delay: number) => (timers.push({ id: ++ids, fn, delay }), ids)) as never;
  globalThis.clearTimeout = ((id: number) => {
    const i = timers.findIndex((timer) => timer.id === id);
    if (i >= 0) timers.splice(i, 1);
  }) as never;
});

afterAll(() => {
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  Math.random = real.random;
  (globalThis as { location: unknown }).location = realLocation;
  (globalThis as { WebSocket: unknown }).WebSocket = realWebSocket;
});

const word = (seq: number, recovered = false, epoch = "EPOCHepochEPOCH1", token = `1.${epoch}.0.${seq}.1798191274.c2lnbmF0dXJlc2lnbmF0dQ`) => ({
  epoch,
  seq,
  resume: token,
  recovered,
});

describe("subscribe with resume: true, on a socket of its own", () => {
  test("a subscription that does not ask says nothing new, and is told nothing new", () => {
    const plain = join("room", {});
    expect(sockets[0].url).toBe("ws://app.test/ws?topics=room");
    sockets[0].open();
    // the number a kept topic's envelope carries is not its business
    sockets[0].event("room", 7, 1);
    sockets[0].event("room", 7, 1);
    sockets[0].event("room", 9, 2);
    expect(plain.heard).toEqual(["open:not", "message:1", "message:1", "message:2"]);
    expect(sockets.length).toBe(1);
  });

  test("the first dial asks with no position, and onOpen waits for the relay's word", () => {
    const room = join("room:42");
    expect(sockets[0].url).toBe("ws://app.test/ws?topics=room%3A42&resume=0");
    sockets[0].open();
    expect(room.heard).toEqual([]);
    sockets[0].joined("room:42", word(1841));
    expect(room.heard).toEqual(["open:not"]);
    sockets[0].event("room:42", 1842, "a");
    sockets[0].event("room:42", undefined, 3, "__count");
    expect(room.heard).toEqual(["open:not", 'message:"a"', "__count:3"]);
  });

  test("a redial gives the last number read and the token, and is told whether it recovered", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(10));
    sockets[0].event("room", 11, "a");
    sockets[0].event("room", 12, "b");
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`12.${word(10).resume}`);
    sockets[1].open();
    // the token of the join that recovered is the one to come back with next
    sockets[1].joined("room", word(15, true, undefined, "1.EPOCHepochEPOCH1.0.12.1798199999.bmV3bmV3bmV3bmV3bmV3bg"));
    sockets[1].event("room", 13, "c");
    sockets[1].event("room", 14, "d");
    sockets[1].event("room", 15, "e");
    sockets[1].event("room", 16, "live");
    expect(room.heard).toEqual(["open:not", 'message:"a"', 'message:"b"', "reopen:recovered", 'message:"c"', 'message:"d"', 'message:"e"', 'message:"live"']);
    sockets[1].drop();
    runTimers();
    expect(sockets[2].resume).toBe("16.1.EPOCHepochEPOCH1.0.12.1798199999.bmV3bmV3bmV3bmV3bmV3bg");
    // not recovered: the position is the present the relay names, and nothing before it is owed
    sockets[2].open();
    sockets[2].joined("room", word(40, false, "ANOTHERepoch0002"));
    expect(room.heard.at(-1)).toBe("reopen:not");
    sockets[2].event("room", 41, "f");
    sockets[2].drop();
    runTimers();
    expect(sockets[3].resume).toBe(`41.${word(40, false, "ANOTHERepoch0002").resume}`);
  });

  test("an event at or below the last number is dropped, and a jump is a gap: the socket is closed and dials with its position", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    sockets[0].event("room", 6, "a again");
    sockets[0].event("room", 5, "older");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    sockets[0].event("room", 8, "after a hole");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    expect(sockets[0].readyState).toBe(FakeWS.CLOSING);
    // what the closing socket still says is not heard
    sockets[0].event("room", 9, "late");
    expect(room.heard.length).toBe(2);
    expect(timers.length).toBe(1);
    expect(timers[0].delay).toBeGreaterThan(0);
    runTimers();
    expect(sockets[1].resume).toBe(`6.${word(5).resume}`);
    // the close of the old socket, when it comes, dials nothing more
    sockets[0].drop();
    expect(timers.length).toBe(0);
    expect(sockets.length).toBe(2);
  });

  test("the relay's word is never an event of the page, and a word nobody asked for changes nothing", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(1));
    sockets[0].joined("room", word(900, true));
    sockets[0].event("room", 2, "a");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
  });

  test("a topic nothing keeps answers recovered false, and its events have no number to check", () => {
    const room = join("plain");
    sockets[0].open();
    sockets[0].joined("plain", { recovered: false });
    sockets[0].event("plain", undefined, 1);
    sockets[0].event("plain", undefined, 1);
    expect(room.heard).toEqual(["open:not", "message:1", "message:1"]);
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe("0");
  });

  test("a topic with no history yet is told where it stands at its first event, and resumes from there", () => {
    const room = join("room:new");
    sockets[0].open();
    sockets[0].joined("room:new", { recovered: false });
    expect(room.heard).toEqual(["open:not"]);
    // the relay's word when the first event makes the history, ahead of it
    sockets[0].joined("room:new", word(0));
    sockets[0].event("room:new", 1, "a");
    sockets[0].event("room:new", 2, "b");
    sockets[0].event("room:new", 2, "b");
    expect(room.heard).toEqual(["open:not", 'message:"a"', 'message:"b"']);
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`2.${word(0).resume}`);
    sockets[1].open();
    sockets[1].joined("room:new", word(3, true));
    sockets[1].event("room:new", 3, "c");
    expect(room.heard.slice(3)).toEqual(["reopen:recovered", 'message:"c"']);
  });

  test("a word without the relay's mark is a member's publish, and is believed of nothing", () => {
    // L3 of the security review: a 1.x relay relays an event named __joined
    // like any other. In a fleet half upgraded, a member publishing it in a
    // loop told a subscription that had just redialled there that it had
    // recovered, with nothing replayed: the page skipped its refetch
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    sockets[0].drop();
    runTimers();
    sockets[1].open();
    sockets[1].forged("room", word(6, true));
    sockets[1].forged("room", { ...word(6, true), relay: 1 });
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    // the 1.x relay's first word of its own opens it, not recovered
    sockets[1].event("room", undefined, 2, "__count");
    expect(room.heard.slice(2)).toEqual(["reopen:not", "__count:2"]);
    // and a forged word after it moves no position
    sockets[1].forged("room", word(900));
    sockets[1].drop();
    runTimers();
    expect(sockets[2].resume).toBe("0");
  });

  test("the word said again on an open socket is a fresh token for the position held, and nothing else", () => {
    // L6 of the security review: a token ends a day after it was given, and
    // the relay says its word again before that to a socket that stays open
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    const fresh = word(6, false, "EPOCHepochEPOCH1", "1.EPOCHepochEPOCH1.0.6.1798277674000.ZnJlc2hmcmVzaGZyZXNoZg");
    sockets[0].joined("room", fresh);
    // not a join: nothing is said to the page
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    // a word of another position, or of another history, is not this socket's
    sockets[0].joined("room", word(9, false, "EPOCHepochEPOCH1", "1.x.9"));
    sockets[0].joined("room", word(6, false, "OTHERotherOTHER1", "1.y.6"));
    sockets[0].joined("room", { ...word(6, true), resume: "1.z.6" });
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`6.${fresh.resume}`);
  });

  test("a server that says no word opens the subscription at its first event, not recovered", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].event("room", undefined, 1, "__count");
    expect(room.heard).toEqual(["open:not", "__count:1"]);
    sockets[0].drop();
    runTimers();
    sockets[1].open();
    sockets[1].event("room", undefined, "x");
    expect(room.heard.slice(2)).toEqual(["reopen:not", 'message:"x"']);
  });

  test("a word that is not what the relay writes is a join that did not recover, and nothing of it goes into an address", () => {
    for (const data of [
      null,
      "x",
      { epoch: "a b", seq: 1, resume: "t", recovered: true },
      { epoch: "E", seq: -1, resume: "t", recovered: true },
      { epoch: "E", seq: 1.5, resume: "t", recovered: true },
      { epoch: "E", seq: 2 ** 60, resume: "t", recovered: true },
      { epoch: "E", seq: 1, resume: "a&topics=admin", recovered: true },
      { epoch: "E", seq: 1, resume: "a,b", recovered: true },
      { epoch: "E", seq: 1, resume: "x".repeat(400), recovered: true },
      { epoch: "E", seq: "1", resume: "t", recovered: true },
    ]) {
      sockets.length = 0;
      const room = join("room");
      sockets[0].open();
      sockets[0].raw({ topic: "room", event: "__joined", relay: 1, data });
      expect(room.heard).toEqual(["open:not"]);
      sockets[0].drop();
      runTimers();
      expect(sockets[1].url).toBe("ws://app.test/ws?topics=room&resume=0");
      room.close();
    }
  });

  test("recovered is believed only of the history the position was of", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].drop();
    runTimers();
    sockets[1].open();
    // another epoch saying recovered: the numbers are not this reader's
    sockets[1].joined("room", word(3, true, "ANOTHERepoch0002"));
    expect(room.heard).toEqual(["open:not", "reopen:not"]);
    sockets[1].event("room", 4, "a");
    expect(room.heard.at(-1)).toBe('message:"a"');
  });

  test("close during the wait for the word, or during a gap's redial, ends it", () => {
    const room = join("room");
    sockets[0].open();
    room.close();
    sockets[0].joined("room", word(1));
    expect(room.heard).toEqual([]);
    const other = join("other");
    sockets[1].open();
    sockets[1].joined("other", word(1));
    sockets[1].event("other", 5, "hole");
    other.close();
    runTimers();
    expect(sockets.length).toBe(2);
  });
});

describe("subscribe with resume: true, on the shared socket", () => {
  test("each topic says its own position, in the topics' order, and one that does not ask says so", async () => {
    const room = join("room:1", { shared: true, resume: true });
    const bell = join("user:9", { shared: true });
    const feed = join("feed", { shared: true, resume: true });
    await settled();
    expect(sockets[0].url).toBe("ws://app.test/ws?topics=room%3A1,user%3A9,feed&batch=1&resume=0,-,0");
    sockets[0].open();
    sockets[0].raw(
      { topic: "room:1", event: "__joined", relay: 1, data: word(7) },
      { topic: "feed", event: "__joined", relay: 1, data: word(100, false, "FEEDfeedFEEDfeed") },
      { topic: "user:9", event: "__count", data: 1 },
    );
    expect(room.heard).toEqual(["open:not"]);
    expect(feed.heard).toEqual(["open:not"]);
    expect(bell.heard).toEqual(["open:not", "__count:1"]);
    sockets[0].raw({ topic: "room:1", event: "message", seq: 8, data: 1 }, { topic: "feed", event: "message", seq: 101, data: 2 });
    sockets[0].event("user:9", undefined, "ring", "bell");
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`8.${word(7).resume},-,101.${word(100, false, "FEEDfeedFEEDfeed").resume}`);
    sockets[1].open();
    sockets[1].raw(
      { topic: "room:1", event: "__joined", relay: 1, data: word(10, true) },
      { topic: "room:1", event: "message", seq: 9, data: "missed" },
      { topic: "room:1", event: "message", seq: 10, data: "missed too" },
      { topic: "feed", event: "__joined", relay: 1, data: word(300, false, "FEEDfeedFEEDfeed") },
    );
    expect(room.heard.slice(2)).toEqual(["reopen:recovered", 'message:"missed"', 'message:"missed too"']);
    expect(feed.heard.slice(2)).toEqual(["reopen:not"]);
    expect(bell.heard.at(-1)).toBe("reopen:not");
  });

  test("a subscription without resume is never told recovered", async () => {
    const plain = join("plain", { shared: true });
    await settled();
    expect(sockets[0].url).toBe("ws://app.test/ws?topics=plain&batch=1");
    sockets[0].open();
    sockets[0].event("plain", 3, "x");
    sockets[0].event("plain", 3, "x");
    expect(plain.heard).toEqual(["open:not", 'message:"x"', 'message:"x"']);
  });

  test("a part of the page that joins at a redial is not sent what the others are replayed", async () => {
    const first = join("room", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    sockets[0].drop();
    // mounted while the socket is down: it reads the state as it mounts
    const late = join("room", { shared: true, resume: true });
    const deaf = join("room", { shared: true });
    await settled();
    expect(sockets[1].resume).toBe(`6.${word(5).resume}`);
    sockets[1].open();
    sockets[1].raw(
      { topic: "room", event: "__joined", relay: 1, data: word(8, true) },
      { topic: "room", event: "message", seq: 7, data: "missed" },
      { topic: "room", event: "message", seq: 8, data: "missed too" },
      { topic: "room", event: "message", seq: 9, data: "live" },
    );
    expect(first.heard.slice(2)).toEqual(["reopen:recovered", 'message:"missed"', 'message:"missed too"', 'message:"live"']);
    expect(late.heard).toEqual(["open:not", 'message:"live"']);
    expect(deaf.heard).toEqual(["open:not", 'message:"live"']);
  });

  test("a gap on one topic takes that topic to a socket of its own, with its position, and leaves the rest", async () => {
    const room = join("room", { shared: true, resume: true });
    const other = join("other", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].raw({ topic: "room", event: "__joined", relay: 1, data: word(5) }, { topic: "other", event: "__joined", relay: 1, data: word(1, false, "OTHERotherOTHER1") });
    sockets[0].event("room", 6, "a");
    sockets[0].event("room", 9, "hole");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    expect(sockets[0].sent).toEqual([{ leave: "room" }]);
    expect(sockets[0].readyState).toBe(FakeWS.OPEN);
    // what the old socket still says of the topic is not heard
    sockets[0].event("room", 10, "late");
    sockets[0].event("other", 2, "fine");
    expect(room.heard.length).toBe(2);
    expect(other.heard).toEqual(["open:not", 'message:"fine"']);
    expect(sockets.length).toBe(1);
    runTimers();
    expect(sockets.length).toBe(2);
    expect(sockets[1].url).toBe(`ws://app.test/ws?topics=room&batch=1&resume=6.${word(5).resume}`);
    sockets[1].open();
    sockets[1].raw({ topic: "room", event: "__joined", relay: 1, data: word(10, true) }, { topic: "room", event: "message", seq: 7, data: "b" });
    expect(room.heard.slice(2)).toEqual(["reopen:recovered", 'message:"b"']);
  });

  test("a server that says no word opens each topic at the first thing it hears of it", async () => {
    const room = join("room", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].event("-", undefined, 1, "__count");
    expect(room.heard).toEqual([]);
    sockets[0].event("room", undefined, 1, "__count");
    expect(room.heard).toEqual(["open:not", "__count:1"]);
  });

  test("a word without the relay's mark is believed of nothing", async () => {
    const room = join("room", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].drop();
    runTimers();
    sockets[1].open();
    sockets[1].forged("room", word(5, true));
    expect(room.heard).toEqual(["open:not"]);
    sockets[1].event("room", undefined, 2, "__count");
    expect(room.heard.slice(1)).toEqual(["reopen:not", "__count:2"]);
    sockets[1].forged("room", word(900));
    sockets[1].drop();
    runTimers();
    expect(sockets[2].resume).toBe("0");
  });

  test("a topic with no history yet is told where it stands at its first event", async () => {
    const room = join("room:new", { shared: true, resume: true });
    const other = join("other", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].joined("room:new", { recovered: false });
    sockets[0].joined("other", word(5));
    sockets[0].joined("room:new", word(0));
    sockets[0].event("room:new", 1, "a");
    sockets[0].event("room:new", 1, "a");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    expect(other.heard).toEqual(["open:not"]);
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`1.${word(0).resume},5.${word(5).resume}`);
  });

  test("the word said again on an open socket is a fresh token for the position held", async () => {
    const room = join("room", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    const fresh = word(6, false, "EPOCHepochEPOCH1", "1.EPOCHepochEPOCH1.0.6.1798277674000.ZnJlc2hmcmVzaGZyZXNoZg");
    sockets[0].joined("room", fresh);
    sockets[0].joined("room", word(9, false, "EPOCHepochEPOCH1", "1.x.9"));
    sockets[0].joined("room", { ...word(6, true), resume: "1.z.6" });
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    sockets[0].drop();
    runTimers();
    expect(sockets[1].resume).toBe(`6.${fresh.resume}`);
  });

  test("the positions count in the room an address has", async () => {
    const long = "x".repeat(100);
    for (let i = 0; i < 60; i++) join(`${long}${i}`, { shared: true, resume: true });
    await settled();
    const first = sockets.length;
    expect(first).toBeGreaterThan(1);
    for (const ws of [...sockets]) {
      ws.open();
      for (const topic of ws.query.get("topics")!.split(",")) ws.joined(topic, word(1));
      ws.drop();
    }
    runTimers();
    const again = sockets.slice(first);
    expect(again.length).toBeGreaterThan(first);
    for (const ws of again) {
      expect(ws.url.length).toBeLessThan(4_200);
      expect(ws.resume!.split(",").length).toBe(ws.query.get("topics")!.split(",").length);
    }
  });
});

// L4 of the security review: a position and its token are the relay's word to
// one reader, and they live in the page. A page that changes who is signed in
// without a reload carried them to the next reader's first dial. With borgo's
// session the relay refuses them; where the app's CanSubscribe reads
// something else, every reader is "nobody" to a token, and the next one was
// replayed what the last had missed
describe("resubscribe(), for a page whose reader changed without a reload", () => {
  test("a socket of its own forgets where it stood and dials again, judged anew", () => {
    const room = join("room");
    const plain = join("plain", {});
    sockets[0].open();
    sockets[1].open();
    sockets[0].joined("room", word(5));
    sockets[0].event("room", 6, "a");
    expect(room.heard).toEqual(["open:not", 'message:"a"']);
    resubscribe();
    expect(sockets.length).toBe(4);
    expect(sockets[0].readyState).toBe(FakeWS.CLOSING);
    expect(sockets[1].readyState).toBe(FakeWS.CLOSING);
    // no position and no token of the reader before
    expect(sockets[2].url).toBe("ws://app.test/ws?topics=room&resume=0");
    expect(sockets[3].url).toBe("ws://app.test/ws?topics=plain");
    // what the socket of before still says is nobody's
    sockets[0].event("room", 7, "late");
    sockets[0].drop();
    expect(timers.length).toBe(0);
    sockets[2].open();
    sockets[2].joined("room", word(9));
    sockets[3].open();
    expect(room.heard.slice(2)).toEqual(["reopen:not"]);
    expect(plain.heard).toEqual(["open:not", "reopen:not"]);
  });

  test("one that was waiting to dial again dials now, with nothing", () => {
    const room = join("room");
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].drop();
    expect(timers.length).toBe(1);
    resubscribe();
    expect(timers.length).toBe(0);
    expect(sockets[1].resume).toBe("0");
    room.close();
    resubscribe();
    expect(sockets.length).toBe(2);
  });

  test("the shared socket forgets every topic's position and dials again as one", async () => {
    const room = join("room", { shared: true, resume: true });
    const feed = join("feed", { shared: true, resume: true });
    await settled();
    sockets[0].open();
    sockets[0].joined("room", word(5));
    sockets[0].joined("feed", word(40, false, "FEEDfeedFEEDfeed"));
    sockets[0].event("room", 6, "a");
    resubscribe();
    expect(sockets.length).toBe(2);
    expect(sockets[0].readyState).toBe(FakeWS.CLOSING);
    expect(sockets[1].query.get("topics")).toBe("room,feed");
    expect(sockets[1].resume).toBe("0,0");
    sockets[0].event("room", 7, "late");
    sockets[0].drop();
    expect(timers.length).toBe(0);
    sockets[1].open();
    sockets[1].joined("room", word(9));
    sockets[1].joined("feed", word(41, false, "FEEDfeedFEEDfeed"));
    expect(room.heard).toEqual(["open:not", 'message:"a"', "reopen:not"]);
    expect(feed.heard).toEqual(["open:not", "reopen:not"]);
    // and what waits to dial again is dialled now, with nothing
    sockets[1].drop();
    resubscribe();
    expect(sockets[2].resume).toBe("0,0");
  });
});

describe("the client and the relay agree", () => {
  const relay = readFileSync(new URL("../../../ws_keep.go", import.meta.url), "utf8");
  const client = readFileSync(new URL("../src/client-api.ts", import.meta.url), "utf8");
  const shared = readFileSync(new URL("../src/shared-socket.ts", import.meta.url), "utf8");
  test("on the name of the word", () => {
    const name = /wsJoinedEvent = "([^"]+)"/.exec(relay)![1];
    expect(client).toContain(`JOINED = "${name}"`);
    expect(shared).toContain("JOINED");
  });
  test("on the mark of the relay's own word, which no publish carries", () => {
    const mark = /"event":"`\+wsJoinedEvent\+`","(\w+)":1,/.exec(relay)![1];
    expect(relay.match(/wsJoinedEvent\+`","relay":1,"data"/g)!.length).toBe(relay.match(/"event":"`\+wsJoinedEvent\+`"/g)!.length);
    expect(client).toContain(`if (msg.${mark} !== 1) return;`);
    expect(shared).toContain(`if (one.${mark} !== 1) continue;`);
  });
  test("on the longest position an entry may be", () => {
    const most = Number(/resumeEntryMost = (\d+)/.exec(relay)![1]);
    const token = Number(/MAX_RESUME_TOKEN = (\d+)/.exec(client)![1]);
    // a number of 16 digits, a dot, and the token
    expect(token + 17).toBeLessThanOrEqual(most);
  });
});

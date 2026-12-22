import { afterAll, beforeEach, describe, expect, test } from "bun:test";

const realLocation = (globalThis as { location?: unknown }).location;
const realWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
const at = { ...((realLocation as object) ?? {}), protocol: "http:", host: "app.test" };

// a socket and the relay behind it, as far as a client can tell: which topics
// it holds, and a leave taken as a leave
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
  get topics() {
    return new URL(this.url).searchParams.get("topics")!.split(",");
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
  // the upgrade alone: a refused socket gets this far too
  upgrade() {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  // and the relay's first word, a count: of a topic no test listens to, to
  // keep it out of what they expect
  open() {
    this.upgrade();
    this.say(["-", "__count", 1]);
  }
  say(...events: Array<[topic: string, event: string, data: unknown]>) {
    const all = events.map(([topic, event, data]) => ({ topic, event, data }));
    this.onmessage?.({ data: JSON.stringify(all.length === 1 ? all[0] : all) });
  }
}

(globalThis as { location: unknown }).location = at;
(globalThis as { WebSocket: unknown }).WebSocket = FakeWS;
const { subscribe } = await import("../src/index");

// the first shared subscription of a page loads the code; the tests below are
// of a page that has it, the ones of the loading run a page of their own
await import("../src/shared-socket");
subscribe("warm", () => {}, { shared: true }).close();
await new Promise((done) => setTimeout(done, 20));

const sockets = FakeWS.instances;
const settled = () => new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)));
let made: Array<{ close(): void }> = [];

function join(topic: string, options: { onRefused?: (reason: string) => void } = {}) {
  const heard: unknown[] = [];
  const channel = subscribe(topic as string, (event: string, data: unknown) => void heard.push(`${event}:${JSON.stringify(data)}`), {
    shared: true,
    onOpen: ({ reconnected }) => void heard.push(reconnected ? "reopen" : "open"),
    onRefused: (reason) => void heard.push(`refused:${reason}`),
    ...options,
  });
  made.push(channel);
  return { heard, ...channel };
}

// the timers of the redial, run by hand
const timers: Array<{ id: number; fn: () => void; delay: number }> = [];
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, random: Math.random };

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

describe("subscribe with shared: true", () => {
  test("what a page subscribes to together is one socket, and each hears its own topic", async () => {
    const user = join("user:1");
    const room = join("room:7");
    expect(sockets.length).toBe(0);
    await settled();
    expect(sockets.length).toBe(1);
    expect(sockets[0].url).toBe("ws://app.test/ws?topics=user%3A1,room%3A7&batch=1");
    sockets[0].open();
    sockets[0].say(["room:7", "message", 1]);
    sockets[0].say(["user:1", "bell", 2]);
    sockets[0].say(["other", "message", 3]);
    sockets[0].onmessage!({ data: "not json" });
    sockets[0].onmessage!({ data: "null" });
    sockets[0].onmessage!({ data: "[null]" });
    expect(user.heard).toEqual(["open", "bell:2"]);
    expect(room.heard).toEqual(["open", "message:1"]);
  });

  test("a frame of several events is one call for each, in order", async () => {
    const room = join("room");
    await settled();
    sockets[0].open();
    sockets[0].say(["room", "message", 1], ["room", "message", 2], ["room", "edited", 1]);
    expect(room.heard).toEqual(["open", "message:1", "message:2", "edited:1"]);
  });

  test("a call without shared is a socket of its own, dialled at once", async () => {
    join("a");
    const own = subscribe("a", () => {});
    expect(sockets.map((ws) => ws.url)).toEqual(["ws://app.test/ws?topics=a"]);
    await settled();
    expect(sockets.length).toBe(2);
    own.close();
    expect(sockets[0].readyState).toBe(FakeWS.CLOSING);
    expect(sockets[1].readyState).toBe(FakeWS.CONNECTING);
  });

  // piazza: the room beside the sidebar wants what the sidebar's socket hears
  test("a topic the page already holds is joined without a socket, and told the count", async () => {
    const sidebar = join("user:1");
    await settled();
    sockets[0].open();
    sockets[0].say(["user:1", "__count", 2]);
    const room = join("user:1");
    expect(room.heard).toEqual([]);
    await settled();
    expect(sockets.length).toBe(1);
    expect(room.heard).toEqual(["open", "__count:2"]);
    sockets[0].say(["user:1", "read", 9]);
    expect(room.heard.at(-1)).toBe("read:9");
    expect(sidebar.heard.at(-1)).toBe("read:9");
    // one of the two closes: the topic is still held, and the server is told nothing
    sidebar.close();
    await settled();
    sockets[0].say(["user:1", "read", 10]);
    expect(sockets[0].sent).toEqual([]);
    expect(sidebar.heard.at(-1)).toBe("read:9");
    expect(room.heard.at(-1)).toBe("read:10");
  });

  test("closing one topic leaves it and keeps the rest; closing the last closes the socket", async () => {
    const a = join("a");
    const b = join("b");
    await settled();
    sockets[0].open();
    a.close();
    a.close();
    a.publish("late");
    await settled();
    expect(sockets[0].sent).toEqual([{ leave: "a" }]);
    expect(sockets[0].readyState).toBe(FakeWS.OPEN);
    // a server of a release before goes on sending it
    sockets[0].say(["a", "message", 1]);
    sockets[0].say(["b", "message", 1]);
    expect(a.heard).toEqual(["open"]);
    expect(b.heard).toEqual(["open", "message:1"]);
    b.close();
    await settled();
    expect(sockets[0].readyState).toBe(FakeWS.CLOSING);
    sockets[0].drop(1000);
    expect(timers).toEqual([]);
  });

  test("a topic closed while the socket is connecting is given up when it opens", async () => {
    const a = join("a");
    join("b");
    await settled();
    a.close();
    await settled();
    expect(sockets[0].sent).toEqual([]);
    sockets[0].open();
    expect(sockets[0].sent).toEqual([{ leave: "a" }]);
    expect(a.heard).toEqual([]);
  });

  test("StrictMode's subscribe, close, subscribe is one dial, and on an open socket says nothing", async () => {
    join("a").close();
    const a = join("a");
    await settled();
    expect(sockets.length).toBe(1);
    sockets[0].open();
    a.close();
    const again = join("a");
    await settled();
    expect(sockets.length).toBe(1);
    expect(sockets[0].sent).toEqual([]);
    expect(sockets[0].readyState).toBe(FakeWS.OPEN);
    expect(again.heard).toEqual(["open"]);
  });

  // the server judges a topic at a handshake, with the session of then
  test("a new topic later is a handshake of its own, and never an open socket's", async () => {
    const user = join("user:1");
    const room = join("room:1");
    await settled();
    sockets[0].open();
    room.close();
    const next = join("room:2");
    await settled();
    expect(sockets.map((ws) => ws.topics)).toEqual([["user:1", "room:1"], ["room:2"]]);
    expect(sockets[0].sent).toEqual([{ leave: "room:1" }]);
    sockets[1].open();
    expect(next.heard).toEqual(["open"]);
    expect(user.heard).toEqual(["open"]);
    // and a restart brings them back as one
    sockets[0].drop(1001);
    sockets[1].drop(1001);
    expect(timers.length).toBe(1);
    timers.shift()!.fn();
    expect(sockets.length).toBe(3);
    expect(sockets[2].topics.sort()).toEqual(["room:2", "user:1"]);
    sockets[2].open();
    expect(user.heard).toEqual(["open", "reopen"]);
    expect(next.heard).toEqual(["open", "reopen"]);
  });

  test("a refused topic is refused alone: the others go on, on sockets that hear their own verdict", async () => {
    const a = join("a");
    const secret = join("secret");
    const b = join("b");
    await settled();
    sockets[0].drop(4403, 'refused by borgo.CanSubscribe: topic "secret"');
    expect(sockets.slice(1).map((ws) => ws.topics)).toEqual([["a"], ["secret"], ["b"]]);
    expect([...a.heard, ...b.heard, ...secret.heard]).toEqual([]);
    sockets[1].open();
    sockets[2].drop(4403, "refused");
    sockets[3].open();
    expect(secret.heard).toEqual(["refused:refused"]);
    expect(a.heard).toEqual(["open"]);
    expect(b.heard).toEqual(["open"]);
    expect(timers).toEqual([]);
    // it is over: a publish goes nowhere, and a redial does not ask for it again
    secret.publish("x");
    sockets[1].drop();
    sockets[3].drop();
    timers.shift()!.fn();
    expect(sockets.at(-1)!.topics.sort()).toEqual(["a", "b"]);
  });

  test("a refused socket opened first: nobody is told it did, and nothing published on it is lost", async () => {
    const a = join("a");
    const secret = join("secret");
    await settled();
    a.publish("early", 1);
    sockets[0].upgrade();
    a.publish("early", 2);
    sockets[0].drop(4403, "refused");
    expect([...a.heard, ...secret.heard]).toEqual([]);
    expect(sockets[0].sent).toEqual([]);
    sockets[1].open();
    expect(a.heard).toEqual(["open"]);
    expect(sockets[1].sent.map((m) => m.data)).toEqual([1, 2]);
  });

  test("a refusal of a topic closed meanwhile is not blamed on the one that is left", async () => {
    const secret = join("secret");
    const a = join("a");
    await settled();
    secret.close();
    await settled();
    sockets[0].drop(4403, "refused");
    expect(a.heard).toEqual([]);
    sockets[1].open();
    expect(sockets[1].topics).toEqual(["a"]);
    expect(a.heard).toEqual(["open"]);
  });

  test("a refusal nobody handles is said on the console", async () => {
    const said: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(" "));
    try {
      join("a", { onRefused: undefined });
      await settled();
      sockets[0].drop(4403, "no");
      expect(said).toEqual(['subscribe("a"): no']);
    } finally {
      console.error = error;
    }
  });

  test("publishes wait for the socket, the newest hundred of each topic, and go out before onOpen", async () => {
    const a = join("a");
    const b = join("b");
    b.publish("first", 0);
    for (let i = 0; i < 150; i++) a.publish("tick", i);
    await settled();
    sockets[0].open();
    expect(sockets[0].sent.length).toBe(101);
    expect(sockets[0].sent.find((m) => m.topic === "a").data).toBe(50);
    a.publish("now");
    expect(sockets[0].sent.at(-1)).toEqual({ topic: "a", event: "now" });
  });

  test("the redial backs off, starts again after an open, and a new subscription does not wait for it", async () => {
    join("a");
    await settled();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      sockets.at(-1)!.drop();
      delays.push(timers[0].delay);
      timers.shift()!.fn();
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
    sockets.at(-1)!.open();
    sockets.at(-1)!.drop();
    expect(timers.map((timer) => timer.delay)).toEqual([1_000]);
    const dialled = sockets.length;
    join("b");
    await settled();
    expect(sockets.length).toBe(dialled + 1);
    expect(sockets.at(-1)!.topics.sort()).toEqual(["a", "b"]);
    expect(timers).toEqual([]);
  });

  test("closed while it waits to dial again, it never does", async () => {
    const a = join("a");
    await settled();
    sockets[0].drop();
    a.close();
    await settled();
    expect(timers).toEqual([]);
    expect(sockets.length).toBe(1);
  });

  test("more topics than a socket may hold, or than an address may carry, are more sockets", async () => {
    for (let i = 0; i < 33; i++) join(`t${i}`);
    await settled();
    expect(sockets.map((ws) => ws.topics.length)).toEqual([32, 1]);
    for (const channel of made) channel.close();
    await settled();
    sockets.length = 0;
    for (let i = 0; i < 32; i++) join(`${i}${"é".repeat(120)}`);
    await settled();
    expect(sockets.length).toBeGreaterThan(1);
    expect(sockets.reduce((n, ws) => n + ws.topics.length, 0)).toBe(32);
    for (const ws of sockets) expect(ws.url.length).toBeLessThan(8_000);
  });

  test("what one handler throws is reported, and the others are still told", async () => {
    const thrown: unknown[] = [];
    const micro = globalThis.queueMicrotask;
    const bad = subscribe("a", () => { throw new Error("the page's own bug"); }, { shared: true });
    made.push(bad);
    const good = join("a");
    await settled();
    sockets[0].open();
    globalThis.queueMicrotask = ((fn: () => void) => { try { fn(); } catch (error) { thrown.push(error); } }) as typeof queueMicrotask;
    try {
      sockets[0].say(["a", "x", 1], ["a", "y", 2]);
    } finally {
      globalThis.queueMicrotask = micro;
    }
    expect(good.heard).toEqual(["open", "x:1", "y:2"]);
    expect(thrown.map(String)).toEqual(["Error: the page's own bug", "Error: the page's own bug"]);
  });

  test("a topic the wire cannot carry is refused at the call, and so is a call on the server", () => {
    expect(() => subscribe("a,b", () => {}, { shared: true })).toThrow("contains");
    delete (globalThis as { location?: unknown }).location;
    expect(() => subscribe("a", () => {}, { shared: true })).toThrow();
  });

  test("its numbers are the relay's", async () => {
    const shared = await Bun.file(`${import.meta.dir}/../src/shared-socket.ts`).text();
    const relay = await Bun.file(`${import.meta.dir}/../../../websocket.go`).text();
    expect(/MAX_TOPICS = (\d+)/.exec(shared)![1]).toBe(/wsMaxTopics\s*=\s*(\d+)/.exec(relay)![1]);
    expect(/REFUSED = (\d+)/.exec(shared)![1]).toBe(/wsCloseOriginRefused\s*=\s*(\d+)/.exec(relay)![1]);
  });
});

describe("the code behind shared: true", () => {
  const src = `${import.meta.dir}/../src`.replaceAll("\\", "/");
  // a page of its own: what is loaded is kept for the life of one
  const page = async (body: string) => {
    const run = Bun.spawn([process.execPath, "-e", `
      globalThis.location = { protocol: "http:", host: "app.test" };
      const dialled = [];
      globalThis.WebSocket = class { static OPEN = 1; readyState = 0; sent = []; constructor(url) { this.url = url; dialled.push(this); }
        send(m) { this.sent.push(JSON.parse(m)); } close() { this.readyState = 2; } };
      const settle = () => new Promise((done) => setTimeout(done, 100));
      const urls = () => dialled.map((ws) => ws.url.split("?")[1]);
      ${body}`], { stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
    if (await run.exited) throw new Error(err);
    return JSON.parse(out);
  };

  test("the first subscriptions wait for it and dial as one, with what was published and without what was closed", async () => {
    const got = await page(`
      const { subscribe } = await import("${src}/index.ts");
      const a = subscribe("a", () => {}, { shared: true });
      subscribe("b", () => {}, { shared: true });
      subscribe("c", () => {}, { shared: true }).close();
      for (let i = 0; i < 150; i++) a.publish("tick", i);
      await settle();
      dialled[0].readyState = 1;
      dialled[0].onmessage({ data: JSON.stringify({ topic: "a", event: "__count", data: 1 }) });
      console.log(JSON.stringify({ urls: urls(), sent: dialled[0].sent.length, first: dialled[0].sent[0] }));
    `);
    expect(got).toEqual({ urls: ["topics=a,b&batch=1"], sent: 100, first: { topic: "a", event: "tick", data: 50 } });
  });

  test("when it cannot be loaded the subscription has a socket of its own", async () => {
    const got = await page(`
      Bun.plugin({ name: "gone", setup(b) { b.onLoad({ filter: /shared-socket\\.ts$/ }, () => { throw new Error("404"); }); } });
      const { subscribe } = await import("${src}/index.ts");
      subscribe("a", () => {}, { shared: true }).publish("x", 1);
      await settle();
      dialled[0].readyState = 1;
      dialled[0].onopen();
      console.log(JSON.stringify({ urls: urls(), sent: dialled[0].sent }));
    `);
    expect(got).toEqual({ urls: ["topics=a"], sent: [{ topic: "a", event: "x", data: 1 }] });
  });

  test("a page that never asks for it is not sent it", async () => {
    const built = await Bun.build({ entrypoints: [`${src}/index.ts`], splitting: true, minify: true, target: "browser", external: ["react", "react-dom", "react/*", "react-dom/*"] });
    const holding = await Promise.all(built.outputs.map(async (out) => ({ kind: out.kind, has: (await out.text()).includes("&batch=1") })));
    expect(holding.filter((out) => out.has).map((out) => out.kind)).not.toContain("entry-point");
    expect(holding.filter((out) => out.has).length).toBe(1);
  });
});

// The second drawing of borgo dev --intarsio (src/second-drawing.ts): what react-dom says of a page Intarsio drew
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareDrawings } from "../src/drawing-compare";
import { callName, callOf, staysHere, unpack, type HandedPage, type Said } from "../src/drawing-handover";
import { DEV_CALLER_HEADER } from "../src/dev-errors";
import { drawingCommand } from "../src/drawing-seal";
import { COMPARE_PATH, compareAnswer, secondDrawings, type PageDrawings, type SecondOptions } from "../src/second-drawing";
import { program } from "./ssr-string/run";

describe("two documents of one page", () => {
  const same = (ours: string, react: string, hydrated = true) => expect(compareDrawings(ours, react, { hydrated })).toBeNull();
  const parts = (ours: string, react: string, hydrated = true) => compareDrawings(ours, react, { hydrated });

  test("where they part is said by the elements it is in, with both sides", () => {
    expect(parts("<main><ul><li>a</li><li>b</li></ul></main>", "<main><ul><li>a</li><li>c</li></ul></main>")).toEqual({ at: "main > ul > li (2)", ours: '"b"', react: '"c"' });
    expect(parts('<p class="a">x</p>', '<p class="b">x</p>')).toEqual({ at: "p", ours: '<p class="a">', react: '<p class="b">' });
    expect(parts("<p><b>x</b></p>", "<p></p>")).toEqual({ at: "p", ours: "<b>", react: "(nothing)" });
    expect(parts("a", "<p>a</p>")).toEqual({ at: "the page", ours: '"a"', react: "<p>" });
    expect(parts("<script>1</script><p>a</p>", "<script>2</script><p>a</p>")).toEqual({ at: "script", ours: '"1"', react: '"2"' });
  });
  test("what one answer alone has is no difference: a nonce, the numbers of an island, the stack of a boundary that failed", () => {
    same('<style nonce="a">x</style>', '<style nonce="b">x</style>');
    same('<div data-borgo-island="A" data-borgo-iid="1"></div>', '<div data-borgo-island="A" data-borgo-iid="2"></div>');
    expect(parts('<div data-borgo-island="A"></div>', '<div data-borgo-island="B"></div>')).not.toBeNull();
    same('<!--$!--><template data-msg="a"></template>f<!--/$-->', '<!--$!--><template data-msg="b" data-stck="c"></template>f<!--/$-->');
  });
  test("on a server page, an id an island of another framework made of React's is no difference, and one of the page's is", () => {
    const island = (id: string) => `<div data-borgo-island="V"><i id="${id}" class="x" aria-labelledby="${id}"></i></div>`;
    same(island("R2R2-0"), island("Ra-0"), false);
    expect(parts(island("R2R2-0"), island("Ra-0"))).not.toBeNull();
    expect(parts('<i id="a"></i>', '<i id="b"></i>', false)).not.toBeNull();
  });
  test("a page the browser hydrates is held to its comments and its ids, a server page is not", () => {
    for (const [one, other] of [["a<!-- -->b", "ab"], ['<i id="_R_1_"></i>', '<i id="_R_2_"></i>']] as const) {
      expect(parts(one, other)).not.toBeNull();
      same(one, other, false);
    }
    same("<!--~b1.aaaaaaaa--><p>x</p><!--~/b1.aaaaaaaa-->", "<!--~c1.bbbbbbbb--><p>x</p><!--~/c1.bbbbbbbb-->", false);
  });
  test("a part that came later is where its script puts it", () => {
    const late = (more: string) => `<main><!--$?--><template id="B:0"></template><i>wait</i><!--/$--></main>${more}`;
    same(late('<div hidden id="S:0"><p>in</p></div><script>$RC("B:0","S:0")</script>'), "<main><!--$--><p>in</p><!--/$--></main>");
    expect(parts(late('<div hidden id="S:0"><p>in</p></div><script>$RC("B:0","S:0")</script>'), "<main><!--$--><p>on</p><!--/$--></main>")).toMatchObject({ at: "main > p" });
    same(late('<script>$RX("B:0","","m")</script>'), '<main><!--$!--><template data-msg="m"></template><i>wait</i><!--/$--></main>');
  });
  test("markup of the app's that nobody can read to its end is not called a difference", () => {
    const raw = '<main><!--$?--><template id="B:0"></template>w<!--/$--></main><div hidden id="S:0"><b><div></b></div><script>$RC("B:0","S:0")</script>';
    same(raw, "<main><!--$--><b><div></b><!--/$--></main>");
    same('<main><!--$?--><template id="B:0"></template>w<!--/$--></main><div hidden id="S:0"></div><p>x</p></div><script>$RC("B:0","S:0")</script>', "<main><!--$--></div><p>x</p><!--/$--></main>");
  });
});describe("GET /__borgo/dev/compare.json", () => {
  const found = { page: null as unknown };
  const ask = async (headers: Record<string, string>, init: RequestInit = {}, path = COMPARE_PATH) => {
    const url = new URL(`http://localhost:3000${path}?page=%2Fx`);
    const res = await compareAnswer(new Request(url, { ...init, headers: { host: "localhost:3000", [DEV_CALLER_HEADER]: "1", ...headers } }), url, { found: async () => found.page } as never, { behindFront: true, token: "t".repeat(32) });
    return res && res.status;
  };
  const token = { "X-Borgo-Dev": "t".repeat(32) };
  test("is for a page of the session, on this machine, and only read", async () => {
    expect(await ask(token)).toBe(204);
    expect(await ask({})).toBe(403);
    expect(await ask({ "X-Borgo-Dev": "u".repeat(32) })).toBe(403);
    for (const said of ["0", ""]) expect(await ask({ ...token, [DEV_CALLER_HEADER]: said })).toBe(403);
    expect(await ask({ ...token, host: "example.com" })).toBe(403);
    expect(await ask(token, { method: "POST" })).toBe(405);
    expect(await ask(token, {}, "/__borgo/dev/errors.json")).toBeNull();
  });
});

describe("a page of borgo dev", () => {
  let r: any;
  beforeAll(async () => void (r = await program("second", [], { NODE_ENV: "development" })), 120_000);

  test("nothing of the corpus is said to be different", () => {
    expect(r.corpus.wrong).toEqual([]);
    expect(r.corpus.late).toBeGreaterThan(5);
  });
  test("react-dom's warnings are said, each with the component it is about, after the page has left", () => {
    expect(r.warnings.atOnce).toBe(0);
    const said = r.warnings.printed.join("\n");
    for (const word of [/unique "key" prop/, /Invalid DOM property.*class/, /Invalid event handler property.*onclick/, /`value` prop to a form field without an `onChange`/, /both value and defaultValue/, /aria-lable/, /`NaN` is an invalid value/, /Unsupported style property/, /Functions are not valid as a React child/, /incorrect casing/]) expect(said).toMatch(word);
    expect(r.warnings.printed.filter((line: string) => line.includes("unique")).length).toBe(1);
    expect(said).toMatch(/unique "key"[^]*?Rows[^]*?    at (?:Rows|<anonymous>):\d+/);
    expect(said).toMatch(/`NaN` is an invalid value[^\n]*\n    at Everything:\d+/);
    expect(r.warnings.differs).toEqual([]);
  });
  test("what a component prints is printed once", () => expect(r.words).toEqual(["log: mine", "error: mine too"]));
  test("what a component asks for leaves once, reads and writes alike, and both drawings have the same answers", () => {
    expect(r.calls.calls).toEqual(["GET /a", "GET /a", "POST /write", "GET /down", "GET /a?json"]);
    expect(r.calls.html.replaceAll("<!-- -->", "")).toContain('answer 1 answer 2 answer 3 down 201 http://api/a?json 1 {&quot;a&quot;:1} 7');
    expect([r.calls.differs, r.calls.reasons, r.calls.printed]).toEqual([[], [], []]);
  });
  test("a call the page had not made, or an answer it had not read, ends the drawing: said once, and tried twice", () => {
    expect(r.unknown).toMatchObject({ calls: ["GET /who", "GET /who", "GET /who"], differs: [], printed: [], reasons: ["who: it asks for something the page had not asked for (an address that cannot be read)"], began: 1 });
    expect(r.unread).toMatchObject({ differs: [], reasons: ["unread: it reads an answer the page had not read"] });
  });
  test("a component that is not pure is no difference, and nothing is said of it", () => expect(r.impure).toEqual({ counter: [], parity: [], first: [], random: [], coin: [], time: [], pid: [], reactAlone: [] }));
  test("what was found of another site's page is not told", () => expect(r.hosts).toEqual([null]));
  test("cache() answers once in either drawing", () => expect(r.cached).toMatchObject({ html: "<p>true</p>", differs: [], reasons: [] }));
  test("a warning is said once: not for the next request, nor by the drawings that make sure of a difference", () => {
    expect([r.again, r.rounds]).toEqual([1, 1]);
  });
  test("a page react-dom drew in a part that came later is not drawn by it again", () => expect(r.refusedLater).toMatchObject({ printed: [], reasons: [], began: 0 }));
  test("a permission is asked by the page alone, and one it had not asked ends the drawing", () => {
    expect(r.permissions).toEqual({ questions: ["read 1", "read 1", "read 2", "read 2"], may: [], differs: [], mayNot: ["mayNot: it asks for a permission the page had not asked for"] });
  });
  test("a difference is said once, with its place", () => expect(r.difference).toMatchObject({ differs: [{ at: "main > ul > li (2)", ours: '"two"', react: '"tow"' }], found: null, reasons: [] }));
  test("one that throws, never ends, never gives the thread back or ends its process costs two processes, and the page nothing", () => {
    for (const [name, why] of [["throws", "it throws there (Error)"], ["hangs", "it takes too long"], ["blocks", "it takes too long"], ["ends", "its process ended"]] as const) {
      expect([name, r[name]]).toEqual([name, expect.objectContaining({ reasons: [`${name}: ${why}`], differs: [], printed: [], began: 2 })]);
      expect(r[name].sent).toBeLessThan(200);
    }
    expect(r.after).toEqual([]);
  });
  test("a promise a component leaves to fail is reported by the page alone", () => expect(r.floats).toMatchObject({ printed: ["rejected"], reasons: [] }));
  test("what a page is given and cannot be handed over is told by its name, and the page has no second drawing", () => {
    expect(r.stays).toEqual({
      plain: "handed over",
      fn: "fn: what it is given cannot be handed over: a function (loaded.api)",
      instance: "instance: what it is given cannot be handed over: a Point object (loaded.at.p)",
      promise: "promise: what it is given cannot be handed over: a Promise object (loaded.p)",
      element: expect.stringMatching(/^element: what it is given cannot be handed over: a/),
      big: "big: what it is given cannot be handed over: more than is handed over",
    });
  });
  test("what it had taken in hand is given back", () => expect(r.closed).toBe(true));
});

describe("what is handed over", () => {
  test("a call is told by all that would be sent, and shown without what may be a secret", () => {
    const one = callOf("http://a/x", { headers: { b: "1", A: "2" } });
    expect(callOf("http://a/x", { headers: { a: "2", B: "1" } })).toBe(one);
    expect(callOf(new Request("http://a/x", { headers: { a: "2", b: "1" } }))).toBe(one);
    for (const init of [{ headers: { b: "1" } }, { headers: { b: "1", a: "3" } }, { headers: { a: "2", b: "1" }, method: "POST" }, { headers: { a: "2", b: "1" }, method: "POST", body: "x" }, { headers: { a: "2", b: "1" }, redirect: "manual" }] as RequestInit[]) expect(callOf("http://a/x", init)).not.toBe(one);
    expect(callOf("http://a/x", { method: "POST", body: new FormData() })).toBeNull();
    expect(callName("http://a/x?token=secret", { method: "post" })).toBe("POST http://a/x");
    expect(callName("http://admin:secret@a/x#secret")).toBe("GET http://a/x");
    expect(callName("secret")).toBe("an address that cannot be read");
  });
  test("a value is, when it is the same in another process", () => {
    class Point {}
    const round: Record<string, unknown> = { a: 1 };
    round.round = round;
    for (const value of [undefined, null, 1n, "x", new Date(), [1, [2]], round, new Map([[{ a: 1 }, new Set(["x"])]]), new Uint8Array(4), Object.create(null)]) expect(staysHere(value, 1_000)).toBeNull();
    expect(staysHere({ user: { can: () => true } }, 1_000)).toBe("a function (user.can)");
    expect(staysHere({ "ada@example.com": { can: () => true } }, 1_000)).toBe("a function (?.can)");
    expect(staysHere([new Point()], 1_000)).toBe("a Point object (0)");
    for (const value of [Symbol.iterator, { [Symbol.iterator]: 1 }, Promise.resolve(), new Error("x"), /x/, new URL("http://a"), new Response("x"), new Float32Array(1)]) expect([value, staysHere(value, 1_000)]).toEqual([value, expect.any(String)]);
    for (const value of ["x".repeat(600), new Uint8Array(1_001), Array(200).fill(1), { ["k".repeat(600)]: 1 }]) expect(staysHere(value, 1_000)).toBe("more than is handed over");
  });
});

// the server's half, beside a process that is played here
describe("the server's half", () => {
  const send = globalThis.fetch;
  let second: PageDrawings | undefined;
  afterEach(() => {
    second?.close();
    globalThis.fetch = send;
  });
  const half = (options: Partial<SecondOptions> = {}) => {
    const began: { heard: (said: Said | null) => void; pages: HandedPage[]; stopped: boolean }[] = [];
    const without: string[] = [];
    second = secondDrawings({
      begin: (heard) => {
        const one = { heard, pages: [] as HandedPage[], stopped: false };
        began.push(one);
        return { draw: (bytes) => void one.pages.push(unpack(bytes)), stop: () => void (one.stopped = true) };
      },
      differs: () => null,
      warns: () => {},
      without: (why, file) => void without.push(`${file ?? "the app"}: ${why}`),
      ...options,
    });
    const show = async (address: string, draw: () => unknown = () => "x", file = address.slice(1)) => {
      const stream = async () => {
        const text = String(await draw());
        return Object.assign(new Response(text).body!, { own: () => true }) as never;
      };
      const drawn = await second!.page({ file, at: 0, params: {}, status: 200, req: new Request(`http://x${address}`), hydrated: true, ours: null as never, react: null as never }, stream);
      const text = await new Response(drawn as never).text();
      await Bun.sleep(5);
      return text;
    };
    return { began, without, show };
  };
  test("a process that cannot be started is said once, and the pages are answered", async () => {
    let tries = 0;
    const { without, show } = half({
      begin: () => {
        tries++;
        throw Object.assign(new Error("a word of the disk's"), { code: "EISDIR" });
      },
    });
    expect(await show("/a", () => "one")).toBe("one");
    expect(await show("/b", () => "two")).toBe("two");
    expect(await second!.found("/a", null)).toBeNull();
    expect(tries).toBe(1);
    expect(without).toEqual(["the app: its process could not be started (EISDIR)"]);
  });

  test("of the app's bunfig.toml only what a run reads is copied, and the copy goes once it was read", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-drawing-"));
    try {
      writeFileSync(join(dir, "bunfig.toml"), 'preload = "./x.ts"\nsmol = true\n[define]\nA = "1"\n[install]\nregistry = "https://TOKEN@r/"\n[test]\nroot = "TESTS"\n[odd]\nkey = "ODD"\n');
      const { read } = drawingCommand(dir, "x.ts");
      const at = join(dir, ".borgo/drawing.toml");
      const text = readFileSync(at, "utf8");
      expect(text).toContain("./x.ts");
      expect(text).toContain("smol");
      expect(text).toMatch(/A = "1"/);
      expect(text).not.toMatch(/TOKEN|TESTS|ODD/);
      read();
      read();
      expect(existsSync(at)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const DRAWN: Said = { drawn: { warnings: [], difference: null, memory: 1 } };

  test("the Response a page has is the platform's: read in part, let go of, cloned, with its address", async () => {
    let gone = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (req.url.endsWith("/feed") ? new Response(new ReadableStream({ async pull(c) { await Bun.sleep(2); c.enqueue(new Uint8Array(1024)); }, cancel: () => void gone++ })) : new Response('{"a":1}')) });
    const { began, without, show } = half();
    const url = `http://127.0.0.1:${server.port}`;
    const within = (draw: () => Promise<unknown>) => () => Promise.race([draw(), Bun.sleep(2_000).then(() => "hung")]);
    try {
      expect(await show("/cancels", within(async () => ((await (await fetch(`${url}/feed`)).body!.cancel()), "cancelled")))).toBe("cancelled");
      expect(await show("/part", within(async () => { const reader = (await fetch(`${url}/feed`)).body!.getReader(); const { value } = await reader.read(); await reader.cancel(); return value!.byteLength > 0; }))).toBe("true");
      expect(await show("/aborts", within(async () => { const stop = new AbortController(); const res = await fetch(`${url}/feed`, { signal: stop.signal }); const text = res.text(); stop.abort(); return text.catch((error) => error.name); }))).toBe("AbortError");
      for (let i = 0; gone < 3 && i < 100; i++) await Bun.sleep(20);
      expect(gone).toBe(3);
      expect(without).toEqual(["cancels: it reads an answer as a stream, or lets go of it", "part: it reads an answer as a stream, or lets go of it", "aborts: it did not read an answer to its end"]);
      expect(began.length).toBe(0);
      const read = await show("/reads", within(async () => {
        const res = await fetch(`${url}/a`);
        const other = res.clone();
        const same = [res instanceof Response, res.ok, res.url === `${url}/a`, res.bodyUsed, res.redirected];
        const value = (await res.json()) as { a: number };
        value.a = 2;
        return JSON.stringify([...same, res.bodyUsed, await other.text(), await res.text().catch(() => "used"), await (await fetch(`${url}/b`)).json().then(Object.keys)]);
      }));
      expect(JSON.parse(read)).toEqual([true, true, true, false, false, true, '{"a":1}', "used", ["a"]]);
      // (read twice, which is a mistake of the page's)
      expect(without.at(-1)).toBe("reads: it did not read an answer to its end");
      expect(await show("/bad", within(async () => (await fetch(`${url}/feed`.replace("feed", "a"))).text()))).toBe('{"a":1}');
      expect(began.length).toBe(1);
      began[0]!.heard({ ready: true });
      const [[answer]] = [...began[0]!.pages[0]!.calls.values()] as any;
      expect(answer).toMatchObject({ status: 200, url: `${url}/a`, body: '{"a":1}' });
    } finally {
      await server.stop(true);
    }
  });

  test("a call is noted where the page is known, and nobody else's is touched", async () => {
    const res = new Response("x");
    globalThis.fetch = (async () => res) as never;
    const { began, show } = half();
    expect(await fetch("http://a/")).toBe(res);
    expect(Object.getOwnPropertyNames(res)).toEqual([]);
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    // another request asks while the page is drawn
    const theirs = gate.then(() => fetch("http://a/theirs"));
    await show("/mine", async () => (go(), await theirs, "x"));
    began[0]!.heard({ ready: true });
    expect([...began[0]!.pages[0]!.calls.keys()]).toEqual([]);
  });

  test("what is asked for is what the platform would send, and what it says of a mistake it says as it does", async () => {
    const seen: (string | null)[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (seen.push(req.headers.get("authorization")), new Response("x")) });
    const url = `http://127.0.0.1:${server.port}/`;
    const { show } = half();
    const calls: [string, RequestInit?][] = [[url, { headers: new Map([["authorization", "one"]]).entries() as never }], [url, { headers: { "not a name": "x" } }], ["not an address"], [url, { method: "NOT A METHOD" }]];
    const say = async (send: typeof fetch) => {
      const said: string[] = [];
      for (const [address, init] of calls) {
        let now = true;
        const given = init && { ...init, ...(init.headers && "next" in init.headers ? { headers: new Map([["authorization", "one"]]).entries() as never } : {}) };
        const one = send(address, given).then(() => "answered", (error) => `${now ? "at once" : "rejects"} ${error.name}: ${error.message}`);
        now = false;
        said.push(await one);
      }
      return said;
    };
    const platform = await say(send);
    let here: string[] = [];
    try {
      await show("/asks", async () => ((here = await say(fetch)), "x"));
    } finally {
      await server.stop(true);
    }
    expect(here).toEqual(platform);
    expect(platform.slice(0, 2)).toEqual(["answered", expect.stringMatching(/^rejects/)]);
    expect(seen.slice(0, seen.length / 2)).toEqual(seen.slice(seen.length / 2));
    expect(seen).toContain("one");
  });

  test("what is not over when the page has left, or is more than is handed over, stays", async () => {
    globalThis.fetch = (async (url: string) => (url.endsWith("never") ? new Promise(() => {}) : new Response("x".repeat(2_000)))) as never;
    const { began, without, show } = half({ most: 1_000 });
    await show("/open", () => void fetch("http://a/never"));
    await show("/much", () => fetch("http://a/much").then((r) => r.text()));
    expect(without).toEqual(["open: it did not wait for something it asked for", "much: its answers are more than is handed over"]);
    expect(began.length).toBe(0);
  });

  test("few pages wait, the newest are drawn first, and what is dropped is told of", async () => {
    const { began, show } = half();
    for (let i = 0; i < 40; i++) await show(`/${i}`);
    expect(began.length).toBe(1);
    expect(await second!.found("/30")).toBeNull();
    began[0]!.heard({ ready: true });
    for (let i = 0; i < 6; i++) began[0]!.heard(DRAWN);
    expect(began[0]!.pages.map((page) => page.file)).toEqual(["39", "38", "37", "36"]);
  });
  test("...and few bytes", async () => {
    const { began, show } = half({ waiting: 10_000 });
    for (let i = 0; i < 4; i++) {
      const req = new Request(`http://x/b${i}`);
      await second!.loads(async (_: Request) => ({ text: "x".repeat(4_000) }))(req);
      const drawn = await second!.page({ file: `b${i}`, at: 0, params: {}, status: 200, req, hydrated: true, ours: null as never, react: null as never }, async () => Object.assign(new Response("x").body!, { own: () => true }) as never);
      await new Response(drawn as never).text();
      await Bun.sleep(2);
    }
    void show;
    began[0]!.heard({ ready: true });
    for (let i = 0; i < 4; i++) began[0]!.heard(DRAWN);
    expect(began[0]!.pages.map((page) => page.file)).toEqual(["b3", "b2"]);
  });

  test("a process that hangs, ends or says it cannot go on is stopped, and another is begun for the next page; one page costs two at most", async () => {
    const { began, without, show } = half({ limit: 30 });
    await show("/a");
    began[0]!.heard({ ready: true });
    await Bun.sleep(60);
    expect([began[0]!.stopped, began.length, without]).toEqual([true, 1, []]);
    await show("/a");
    began[1]!.heard({ ready: true });
    began[1]!.heard({ ended: "it uses fs.writeFile" });
    expect([began[1]!.stopped, without]).toEqual([true, ["a: it uses fs.writeFile"]]);
    // (its last words are nobody's)
    began[1]!.heard(null);
    await show("/a");
    expect(began.length).toBe(2);
    await show("/b");
    began[2]!.heard({ ready: true });
    began[2]!.heard(null);
    expect([began[2]!.stopped, without.length]).toEqual([true, 1]);
  });
  test("one that has grown is stopped when its page is over", async () => {
    const { began, show } = half({ grows: 100 });
    await show("/a");
    began[0]!.heard({ ready: true });
    began[0]!.heard(DRAWN);
    await show("/b");
    began[0]!.heard({ drawn: { warnings: [], difference: null, memory: 90 } });
    expect(began[0]!.stopped).toBe(false);
    await show("/c");
    began[0]!.heard({ drawn: { warnings: [], difference: null, memory: 102 } });
    expect(began[0]!.stopped).toBe(true);
    await show("/d");
    expect(began.length).toBe(2);
  });
  test("an app that does not load there is told of once, and not tried again", async () => {
    for (const fails of [(one: { heard: (said: Said | null) => void }) => one.heard({ off: "no" }), (one: { heard: (said: Said | null) => void }) => one.heard(null), () => Bun.sleep(60)]) {
      const { began, without, show } = half({ loads: 30 });
      await show("/a");
      await fails(began[0]!);
      await show("/b");
      expect([began.length, began[0]!.stopped, without.length, without[0]]).toEqual([1, true, 1, expect.stringMatching(/^the app: /)]);
      second!.close();
    }
  });
});

test("the process of the second drawing goes with the one that began it, though a component never gives its thread back", async () => {
  const watched = join(import.meta.dir, "ssr-string/programs/drawing-watch.ts");
  const parent = Bun.spawn([process.execPath, watched], { env: { ...process.env }, stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  const { value } = await parent.stdout.getReader().read();
  const child = Number(new TextDecoder().decode(value));
  const alive = () => { try { return process.kill(child, 0); } catch { return false; } };
  expect(alive()).toBe(true);
  parent.kill("SIGKILL");
  await parent.exited;
  for (let i = 0; alive() && i < 100; i++) await Bun.sleep(100);
  expect(alive()).toBe(false);
  expect(await Bun.file(join(import.meta.dir, "../src/drawing-first.ts")).text()).toMatch(/endWith\(parent\);[^]*seal\(\);/);
}, 30_000);

describe("what the process may not do", () => {
  let r: any;
  const FILES = ["boot.ts", "bunfig.toml", "e.ts", "there.txt", "x.sqlite"];
  beforeAll(async () => void (r = await program("drawing-seal")), 60_000);
  afterAll(() => rmSync(r.dir, { recursive: true, force: true }));
  test("while the app loads, what a module does at its top goes nowhere and the module loads", () => {
    expect(r.loading).toEqual({ threw: [], ends: r.loading.ends, left: FILES });
    expect(r.there).toBe("as it was");
  });
  test("while a page is drawn, each way out ends the drawing, and nothing is written or started", () => {
    // (Bun's own, by its import: it throws, for want of anybody behind its proxy)
    expect(r.open).toEqual([expect.stringMatching(/^importedFetch: TypeError/)]);
    expect([r.left, r.last]).toEqual([FILES, FILES]);
  });
  test("no request comes from any client Bun has, of the app's preload neither", () => expect(r.asked).toEqual([]));
  test("reading is as it was", () => expect(r.reads).toEqual(["as it was", "as it was", "as it was", 1, { a: 1 }]));
  test("the app's bunfig.toml holds, its preload after the seal, and what may be a token is in no copy of it", () => {
    expect(r.preload).toEqual(["defined", "of a plugin"]);
    expect(r.config).toMatch(/^preload = \[".*\/drawing-first\.ts", "\.\/boot\.ts"\]/);
    expect(r.config).not.toContain("secret");
  });
  test("every name this Bun has in what can write, send or start is taken away or was looked at", async () => {
    const found = await program("drawing-ways");
    const allowed = new Map<string, Set<string>>();
    for (const line of (await Bun.file(join(import.meta.dir, "drawing-ways.txt")).text()).split(/\r?\n/)) {
      const [, place, names] = /^([^#\s][^:]*(?::sqlite[^:]*|:ffi|:jsc)?): (.*)$/.exec(line) ?? [];
      if (place) allowed.set(place, new Set(names!.split(" ")));
    }
    const unread = (place: string, names: string[]) => names.filter((name) => !allowed.get(place)?.has(name)).map((name) => `${place} ${name}`);
    expect([...unread("modules", found.modules), ...Object.entries(found.open).flatMap(([place, names]) => unread(place, names as string[]))]).toEqual([]);
    expect(found.left).toEqual([]);
  }, 60_000);
});

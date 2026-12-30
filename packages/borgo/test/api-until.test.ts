// The api client of a request (requestApiClient, src/util.ts) with what ends it:
// the calls that read end with whoever they were for, and those that write do not
import { afterAll, describe, expect, test } from "bun:test";
import { SHARED_RENDER_HEADER, isHangUp, requestApiClient, visitorSignal } from "../src/util";
import type { ApiClient } from "../src/api";

const seen: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const { pathname } = new URL(req.url);
    req.signal.addEventListener("abort", () => seen.push(`left ${req.method} ${pathname}`));
    if (pathname === "/half") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"a":')) }), { headers: { "Content-Type": "application/json" } });
    await Bun.sleep(150);
    seen.push(`did ${req.method} ${pathname}`);
    return Response.json("done");
  },
});
afterAll(() => void server.stop(true));
// the reason bun gives the signal of a request whose client left: test/hang-up.test.ts has a real one
const closed = () => new DOMException("The connection was closed.", "AbortError");
const client = (stop: AbortController) => requestApiClient(server.url.origin, {}, null, undefined, 2, () => {}, { until: () => stop.signal }) as ApiClient & ((route: string, opts?: object) => Promise<unknown>);
const failure = (call: Promise<unknown>) => call.then(() => null, (error: unknown) => error);

describe("a call to the api and the request it is for", () => {
  test("one that reads ends with it, before the answer and in the middle of its body, and says so in one way", async () => {
    for (const path of ["/slow", "/half"]) {
      const stop = new AbortController();
      const call = failure(client(stop)(`GET ${path}` as never));
      await Bun.sleep(60);
      stop.abort(closed());
      expect([path, isHangUp(await call)]).toEqual([path, true]);
      await Bun.sleep(60);
      expect(seen.splice(0).filter((line) => line.startsWith("left"))).toEqual([`left GET ${path}`]);
    }
    // and none is begun after
    expect(isHangUp(await failure(client(new AbortController())("GET /slow" as never)))).toBe(false);
    const gone = new AbortController();
    gone.abort(closed());
    seen.length = 0;
    expect(isHangUp(await failure(client(gone)("GET /slow" as never)))).toBe(true);
    expect(seen).toEqual([]);
  });

  test("one that writes does not", async () => {
    const stop = new AbortController();
    const call = client(stop)("POST /slow" as never);
    await Bun.sleep(30);
    stop.abort(closed());
    expect(await call).toBe("done" as never);
    expect(seen.splice(0)).toEqual(["did POST /slow"]);
  });

  test("a timeout beside it is still said as one", async () => {
    const said = (await failure(client(new AbortController())("GET /slow" as never, { timeout: 30 } as never))) as Error;
    expect(said.message).toBe("api GET /slow: no response within 30ms");
    const stop = new AbortController();
    const call = failure(client(stop)("GET /slow" as never, { timeout: 5_000 } as never));
    stop.abort(closed());
    expect(isHangUp(await call)).toBe(true);
  });

  test("which requests have one: a visitor's that reads, and not the copy everybody is served", () => {
    const ask = (method: string, headers = {}) => visitorSignal(new Request("http://app.test/", { method, headers }));
    expect([ask("GET"), ask("HEAD")].every((one) => one instanceof AbortSignal)).toBe(true);
    expect([ask("POST"), ask("PUT"), ask("DELETE"), ask("GET", { [SHARED_RENDER_HEADER]: "1" })]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("an error of the app's is none of it", () => {
    for (const error of [new Error("The connection was closed."), new DOMException("stopped", "AbortError"), new DOMException("The connection was closed.", "TimeoutError"), null, "x"]) expect(isHangUp(error)).toBe(false);
    expect(isHangUp(closed())).toBe(true);
  });
});

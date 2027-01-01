import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { apiHopHeaders, forwardedClient, INTERNAL_KEY_HEADER, requestApiClient } from "../src/util";

// A stand-in for the go api's internal listener, answering the way its
// middleware does: gzip to a caller that takes it, identity to one that
// refuses. What it was asked is kept as it arrived on the wire, which is the
// only place to see what bun's fetch adds by itself.
const list = { items: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: `Item ${i + 1}`, tag: "alpha" })) };
const identity = JSON.stringify(list) + "\n";
const coded = gzipSync(identity);
type Asked = { accept: string | null; key: string | null; cookie: string | null; peer: string | null };
const asked: Asked[] = [];
let server: ReturnType<typeof Bun.serve>;
let base = "";

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const accept = req.headers.get("accept-encoding");
      asked.push({
        accept,
        key: req.headers.get(INTERNAL_KEY_HEADER),
        cookie: req.headers.get("cookie"),
        peer: req.headers.get("X-Borgo-Peer"),
      });
      const takesGzip = (accept ?? "")
        .split(",")
        .some((part) => part.trim().toLowerCase().split(";")[0] === "gzip");
      return takesGzip
        ? new Response(coded, { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", Vary: "Accept-Encoding" } })
        : new Response(identity, { headers: { "Content-Type": "application/json", Vary: "Accept-Encoding" } });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

type Untyped = (route: string, opts?: { headers?: Record<string, string> }) => Promise<unknown>;

test("a loader's call to the go api asks for no content coding, and still carries the key, the cookie and the client", async () => {
  asked.length = 0;
  const page = new Request("http://app/tasks", { headers: { "X-Borgo-Peer": "203.0.113.7:5151", cookie: "borgo_session=s" } });
  const api = requestApiClient(
    base,
    { ...apiHopHeaders("boot-key"), ...forwardedClient(page, true) },
    page.headers.get("cookie"),
    undefined,
    0,
  ) as unknown as Untyped;
  expect(await api("GET /api/items")).toEqual(list);
  expect(asked).toEqual([{ accept: "identity", key: "boot-key", cookie: "borgo_session=s", peer: "203.0.113.7:5151" }]);
});

test("a loader that names a coding of its own is sent with that one", async () => {
  asked.length = 0;
  const api = requestApiClient(base, apiHopHeaders("boot-key"), null, undefined, 0) as unknown as Untyped;
  expect(await api("GET /api/items", { headers: { "Accept-Encoding": "gzip" } })).toEqual(list);
  expect(asked.map((a) => a.accept)).toEqual(["gzip"]);
});

test("the hop's headers are the key and the refusal, and nothing else", () => {
  expect(apiHopHeaders("k")).toEqual({ [INTERNAL_KEY_HEADER]: "k", "Accept-Encoding": "identity" });
  // and the boot it is of: across a reload the api reads what a loader states by its own build's tables
  expect(apiHopHeaders("k", 7)).toEqual({ [INTERNAL_KEY_HEADER]: "k", "Accept-Encoding": "identity", "X-Borgo-Boot": "7" });
});

// the public side negotiates as it always did: the refusal is stated where
// the render service builds its own client, and nowhere a browser's request
// passes through
test("only the render service's own client states it", () => {
  const src = (name: string) => readFileSync(join(import.meta.dir, "../src", name), "utf8");
  expect(src("server.ts")).toContain("const apiDefaults: Record<string, string> = render ? apiHopHeaders(switches.internalKey, bootStamp) : {};");
  for (const name of ["api.ts", "index.ts", "client.ts", "client-api.ts", "runtime.ts", "mount.ts", "islands-runtime.ts", "page-state.ts", "dev-client.ts", "compress.ts"]) {
    expect(src(name)).not.toContain("apiHopHeaders");
    expect(src(name).toLowerCase()).not.toContain('"accept-encoding": "identity"');
  }
});

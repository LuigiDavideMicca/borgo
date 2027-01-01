// borgo font add --url connects to the address it checked: the name is
// resolved once per hop, here, and the socket is opened to that address - a
// name that answers something else the second time it is asked is never
// asked a second time. And no proxy of the environment is in between, where
// it would do the resolving. Every server here is on loopback; the names are
// ones no resolver knows, so only a socket opened to the checked address
// reaches a server at all.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchFontUrl } from "../src/font-url";

const WOFF2 = new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/fonts", "inter-latin-400-normal.woff2")));
const same = (bytes: Uint8Array) => Buffer.from(bytes).equals(Buffer.from(WOFF2));

let plain: ReturnType<typeof Bun.serve>;
let proxy: ReturnType<typeof Bun.serve>;
const hits = { a: [] as string[], b: 0, proxy: 0 };

const answer = (port: () => number) => (req: Request) => {
  const url = new URL(req.url);
  hits.a.push(`${req.headers.get("host")} ${url.pathname}${url.search}`);
  if (url.pathname === "/hop") return new Response(null, { status: 302, headers: { location: `https://second.example.test:${port()}/inter.woff2` } });
  if (url.pathname === "/chunked") {
    return new Response(
      new ReadableStream({
        start(controller) {
          for (let at = 0; at < WOFF2.length; at += 4096) controller.enqueue(WOFF2.subarray(at, at + 4096));
          controller.close();
        },
      }),
    );
  }
  return new Response(WOFF2, { headers: { "content-type": "font/woff2" } });
};

beforeAll(() => {
  plain = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer(() => plain.port!) });
  proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (hits.proxy++, new Response("proxied", { status: 502 })) });
});

afterAll(() => {
  plain.stop(true);
  proxy.stop(true);
});

const PROXY_NAMES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];
async function underProxy<T>(run: () => Promise<T>): Promise<T> {
  const names = [...PROXY_NAMES, "NO_PROXY", "no_proxy"];
  const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of PROXY_NAMES) process.env[n] = `http://127.0.0.1:${proxy.port}`;
  delete process.env.NO_PROXY;
  delete process.env.no_proxy;
  hits.proxy = 0;
  try {
    return await run();
  } finally {
    for (const n of names) {
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
    }
  }
}

describe("over plain http, to this machine", () => {
  test("an answer sent in chunks is put together whole", async () => {
    const got = await fetchFontUrl(`http://127.0.0.1:${plain.port}/chunked`, { loopback: true });
    expect(same(got.bytes)).toBe(true);
  });
  test("a proxy of the environment is not used", async () => {
    const got = await underProxy(() => fetchFontUrl(`http://127.0.0.1:${plain.port}/inter.woff2`, { loopback: true }));
    expect(same(got.bytes)).toBe(true);
    expect(hits.proxy).toBe(0);
  });
});

// a certificate of the test's own, made by openssl where there is one
const openssl = Bun.which("openssl");
describe.skipIf(!openssl)("the connection goes to the address that was checked", () => {
  let dir: string;
  let a: ReturnType<typeof Bun.serve>;
  let b: ReturnType<typeof Bun.serve> | null = null;
  let cert: string;
  const NAMES = ["fonts", "rebind", "first", "second", "two", "proxied"].map((n) => `${n}.example.test`);
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "borgo-font-pin-"));
    const made = Bun.spawnSync(
      [openssl!, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=fonts.example.test", "-addext", `subjectAltName=${NAMES.map((n) => `DNS:${n}`).join(",")}`, "-keyout", "key.pem", "-out", "cert.pem"],
      { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 60_000, env: { ...process.env, MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" } },
    );
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
    cert = readFileSync(join(dir, "cert.pem"), "utf8");
    const tls = { key: readFileSync(join(dir, "key.pem"), "utf8"), cert };
    a = Bun.serve({ hostname: "127.0.0.1", port: 0, tls, fetch: answer(() => a.port!) });
    // the address a name would answer the second time it was asked: the same port, another address
    try {
      b = Bun.serve({ hostname: "127.0.0.2", port: a.port, tls, fetch: () => (hits.b++, new Response(WOFF2)) });
    } catch {
      b = null;
    }
  });
  afterAll(() => {
    a?.stop(true);
    b?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a name that would answer another address the second time is asked once, and the font comes from the first", async () => {
    hits.a.length = 0;
    hits.b = 0;
    let asked = 0;
    const lookup = async () => (asked++ === 0 ? ["127.0.0.1"] : ["127.0.0.2"]);
    const got = await fetchFontUrl(`https://rebind.example.test:${a.port}/inter.woff2?token=t`, { loopback: true, lookup, ca: cert });
    expect(same(got.bytes)).toBe(true);
    expect(asked).toBe(1);
    expect(b).not.toBeNull();
    expect(hits.b).toBe(0);
    // the host the server is told is the name, port and all; the query went with the path
    expect(hits.a).toEqual([`rebind.example.test:${a.port} /inter.woff2?token=t`]);
  });

  test("each redirect is resolved once and pinned the same way", async () => {
    hits.a.length = 0;
    hits.b = 0;
    const asked: string[] = [];
    const lookup = async (host: string) => {
      asked.push(host);
      // each name answers loopback the first time, and the other address ever after
      return asked.filter((h) => h === host).length === 1 ? ["127.0.0.1"] : ["127.0.0.2"];
    };
    const got = await fetchFontUrl(`https://first.example.test:${a.port}/hop`, { loopback: true, lookup, ca: cert });
    expect(same(got.bytes)).toBe(true);
    expect(asked).toEqual(["first.example.test", "second.example.test"]);
    expect(hits.a).toEqual([`first.example.test:${a.port} /hop`, `second.example.test:${a.port} /inter.woff2`]);
    expect(hits.b).toBe(0);
  });

  test("of several checked addresses the first is the one connected to", async () => {
    hits.b = 0;
    const got = await fetchFontUrl(`https://two.example.test:${a.port}/inter.woff2`, { loopback: true, lookup: async () => ["127.0.0.1", "127.0.0.2"], ca: cert });
    expect(same(got.bytes)).toBe(true);
    expect(hits.b).toBe(0);
  });

  test("a proxy of the environment is not in between: it would resolve the name itself", async () => {
    const got = await underProxy(() => fetchFontUrl(`https://proxied.example.test:${a.port}/inter.woff2`, { loopback: true, lookup: async () => ["127.0.0.1"], ca: cert }));
    expect(same(got.bytes)).toBe(true);
    expect(hits.proxy).toBe(0);
  });

  test("the certificate is checked against the name, though the socket names an address", async () => {
    const lookup = async () => ["127.0.0.1"];
    await expect(fetchFontUrl(`https://other.example.test:${a.port}/inter.woff2`, { loopback: true, lookup, ca: cert })).rejects.toThrow(/could not reach other\.example\.test.*\[BORGO_E4126\]$/);
    // the bare address, which the certificate does not name
    await expect(fetchFontUrl(`https://127.0.0.1:${a.port}/inter.woff2`, { loopback: true, ca: cert })).rejects.toThrow(/could not reach/);
    // and a certificate nobody vouches for
    await expect(fetchFontUrl(`https://fonts.example.test:${a.port}/inter.woff2`, { loopback: true, lookup })).rejects.toThrow(/could not reach fonts\.example\.test/);
  });
});

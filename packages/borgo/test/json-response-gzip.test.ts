import { describe, expect, test } from "bun:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { COMPRESS_MIN_BYTES, jsonResponse } from "../src/compress";

// jsonResponse compresses with Bun.gzipSync where it used node:zlib's
// gzipSync. What a client is owed did not change with it: the same headers,
// the same threshold, and bytes that unzip to the payload JSON.stringify
// made. The two calls are the same library at the same level, and their
// output is equal byte for byte on small payloads and a byte apart on some
// large ones (measured: 27,891 against 27,892 on 345 kB), so the size is held
// to node's and the bytes to what they unzip to.

const gzipClient = () => new Request("http://app/tasks?__borgo=props", { headers: { "accept-encoding": "gzip, deflate, br" } });
const tags = ["alpha", "beta", "gamma", "delta"];
const listOf = (n: number) => ({
  items: Array.from({ length: n }, (_, i) => ({ id: i + 1, title: `Item ${i + 1} <b>città</b> 日本`, done: (i + 1) % 3 === 0, tag: tags[(i + 1) % 4] })),
});
// a json string of exactly `bytes` utf-8 bytes
const ofBytes = (bytes: number) => "x".repeat(bytes - 2);

describe("jsonResponse through Bun.gzipSync", () => {
  for (const [name, value] of [
    ["a props payload of 2 kB", listOf(25)],
    ["a list of 24 kB", listOf(300)],
    ["a payload of 345 kB", listOf(5000)],
    ["exactly the threshold", ofBytes(COMPRESS_MIN_BYTES)],
    // 602 characters, 1202 bytes: the threshold counts bytes
    ["past the threshold in bytes only", "è".repeat(600)],
    ["the two separators and html", { html: "<script>\u2028\u2029</script>".repeat(80) }],
  ] as const) {
    test(`${name} unzips to the payload, under the same headers`, async () => {
      const payload = JSON.stringify(value);
      const res = jsonResponse(gzipClient(), value, { status: 201, headers: { "Cache-Control": "private, no-store", "X-Borgo-Build": "abc" } });
      expect(res.status).toBe(201);
      expect(Object.fromEntries(res.headers.entries())).toEqual({
        "cache-control": "private, no-store",
        "content-encoding": "gzip",
        "content-type": "application/json",
        vary: "Accept-Encoding",
        "x-borgo-build": "abc",
      });
      const body = Buffer.from(await res.arrayBuffer());
      // a gzip member: the magic, deflate, and no flags
      expect(body.subarray(0, 4).toString("hex")).toBe("1f8b0800");
      expect(gunzipSync(body).toString("utf8")).toBe(payload);
      // and no larger than what node:zlib made of it, to within a deflate block
      expect(Math.abs(body.length - gzipSync(payload).length)).toBeLessThanOrEqual(8);
    });
  }

  test("a byte under the threshold stays identity, and so does a client that takes no gzip", async () => {
    const under = ofBytes(COMPRESS_MIN_BYTES - 1);
    const small = jsonResponse(gzipClient(), under);
    expect(small.headers.get("Content-Encoding")).toBeNull();
    expect(small.headers.get("Vary")).toBe("Accept-Encoding");
    expect(await small.text()).toBe(JSON.stringify(under));

    const value = listOf(300);
    for (const accept of [null, "identity", "br", "gzip;q=0"]) {
      const res = jsonResponse(new Request("http://app/", accept ? { headers: { "accept-encoding": accept } } : {}), value);
      expect(res.headers.get("Content-Encoding")).toBeNull();
      expect(res.headers.get("Vary")).toBe("Accept-Encoding");
      expect(await res.text()).toBe(JSON.stringify(value));
    }
  });
});

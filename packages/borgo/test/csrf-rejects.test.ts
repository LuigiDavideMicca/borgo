import { describe, expect, test } from "bun:test";
import { csrfRejects, foreignOrigin, keysEqual } from "../src/util";
import { maskCsrfToken, unmaskCsrfToken } from "../src/csrf-mask";

const TOKEN = "deadbeefcafe4444aaaa000011112222";

const post = (init: { cookie?: string; body?: BodyInit; type?: string } = {}) => {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = init.cookie;
  if (init.type) headers["content-type"] = init.type;
  return new Request("http://app.test/login", {
    method: "POST",
    headers,
    ...(init.body === undefined ? {} : { body: init.body }),
  });
};

const form = (fields: Record<string, string>) => {
  const params = new URLSearchParams(fields);
  return {
    body: params.toString(),
    type: "application/x-www-form-urlencoded",
  };
};

const enforced = { enforced: true };

// over https the cookie has a name a sibling subdomain cannot set
describe("the __Host- token", () => {
  const says = (cookie: string, token: string, hostOnly = false) => csrfRejects(post({ cookie, ...form({ __borgo_csrf: token }) }), { enforced: true, hostOnly });
  test("is the only one looked at", async () => {
    expect(await says(`borgo_csrf=x; __Host-borgo_csrf=${TOKEN}; borgo_csrf=y`, TOKEN)).toBe(false);
    expect(await says(`borgo_csrf=x; __Host-borgo_csrf=${TOKEN}`, "x")).toBe(true);
  });
  test("a bare one is read where there is none, and not at a tenant's", async () => {
    expect(await says("borgo_csrf=x", "x")).toBe(false);
    expect(await says("borgo_csrf=x", "x", true)).toBe(true);
  });
  test("a session under it arms the check", async () => {
    expect(await says("__Host-borgo_session=s", "x")).toBe(true);
  });
});

// under the token: the browser's own word on who made the request
describe("foreignOrigin", () => {
  const from = (headers: Record<string, string>) => new Request("http://app.test/login", { method: "POST", headers });
  const cases: Array<[string, Record<string, string>, boolean]> = [
    ["no word at all: a client that is no browser", {}, false],
    ["the page's own origin, by Sec-Fetch-Site", { "sec-fetch-site": "same-origin" }, false],
    ["typed into the address bar", { "sec-fetch-site": "none" }, false],
    ["another site", { "sec-fetch-site": "cross-site" }, true],
    ["a sibling subdomain", { "sec-fetch-site": "same-site" }, true],
    ["a value not known yet is not trusted", { "sec-fetch-site": "next-thing" }, true],
    ["Sec-Fetch-Site decides before Origin", { "sec-fetch-site": "same-origin", origin: "https://evil.test" }, false],
    ["without it, the same origin by Origin", { origin: "http://app.test", host: "app.test" }, false],
    ["the default port written out", { origin: "http://app.test:80", host: "app.test" }, false],
    ["the default port on the host's side", { origin: "http://app.test", host: "app.test:80" }, false],
    ["case is not a difference", { origin: "http://APP.test", host: "app.TEST" }, false],
    ["another host", { origin: "http://evil.test", host: "app.test" }, true],
    ["another port", { origin: "http://app.test:8080", host: "app.test" }, true],
    ["a sibling subdomain by Origin", { origin: "http://blog.app.test", host: "app.test" }, true],
    ["a host this one is a prefix of", { origin: "http://app.test.evil.example", host: "app.test" }, true],
    ["null: a sandboxed frame", { origin: "null", host: "app.test" }, true],
    ["not an address", { origin: "garbage", host: "app.test" }, true],
    ["the default port of https", { origin: "https://app.test", host: "app.test:443" }, false],
    ["the same host without tls, posting to the site with it", { origin: "http://app.test", host: "app.test", "x-forwarded-proto": "https" }, true],
    ["the https site's own form", { origin: "https://app.test", host: "app.test", "x-forwarded-proto": "https" }, false],
    ["behind a proxy that ends tls and does not say so", { origin: "https://app.test", host: "app.test", "x-forwarded-proto": "http" }, false],
  ];
  for (const [name, headers, want] of cases) {
    test(name, () => expect(foreignOrigin(from(headers))).toBe(want));
  }
});

describe("csrfRejects: a form another origin posted", () => {
  test("is refused with no cookie at all: a visitor never issued a token is still covered", async () => {
    const req = new Request("http://app.test/login", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/x-www-form-urlencoded" },
      body: "user=attacker",
    });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("is refused even when it echoes a token: the cookie may be one it tossed", async () => {
    const req = new Request("http://app.test/login", {
      method: "POST",
      headers: {
        origin: "http://blog.app.test",
        host: "app.test",
        cookie: `borgo_csrf=${TOKEN}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: `__borgo_csrf=${TOKEN}`,
    });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("the page's own form, with no cookie yet, goes through", async () => {
    const req = new Request("http://app.test/login", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
      body: "user=me",
    });
    expect(await csrfRejects(req, enforced)).toBe(false);
  });

  test("switched off, nothing is asked of the origin either", async () => {
    const req = new Request("http://app.test/login", { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
    expect(await csrfRejects(req, { enforced: false })).toBe(false);
  });
});

describe("csrfRejects: who the check runs for", () => {
  test("disabled: nothing rejects, not even a naked cross-site post", async () => {
    const req = post({ cookie: "borgo_session=s", ...form({}) });
    expect(await csrfRejects(req, { enforced: false })).toBe(false);
  });

  test("a cookie-less client (curl, api consumer) is unaffected", async () => {
    expect(await csrfRejects(post({ ...form({}) }), enforced)).toBe(false);
  });

  test("unrelated cookies alone do not arm the check", async () => {
    expect(await csrfRejects(post({ cookie: "theme=dark", ...form({}) }), enforced)).toBe(false);
  });

  test("a session without a token rejects, before touching the body", async () => {
    const req = post({ cookie: "borgo_session=s", ...form({}) });
    expect(await csrfRejects(req, enforced)).toBe(true);
    // the reject happened on the cookie header alone: the body is untouched
    // and the (rejected) action path never paid for a parse
    expect(req.bodyUsed).toBe(false);
  });

  test("login csrf: a token cookie without a session still arms the check", async () => {
    // no borgo_session, but the browser was issued a token: a cross-site
    // post could otherwise log the victim into the attacker's account
    const req = post({ cookie: `borgo_csrf=${TOKEN}`, ...form({}) });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("a shadowed session cookie still counts as a session", async () => {
    // presence, not value: duplicates cannot switch the check off
    const req = post({ cookie: "borgo_session=a; borgo_session=b", ...form({}) });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });
});

describe("csrfRejects: the double submit", () => {
  const armed = (extra: Record<string, string> = {}) =>
    post({ cookie: `borgo_session=s; borgo_csrf=${TOKEN}`, ...form(extra) });

  test("cookie and form field agreeing pass", async () => {
    expect(await csrfRejects(armed({ __borgo_csrf: TOKEN }), enforced)).toBe(false);
  });

  test("a wrong token rejects", async () => {
    expect(await csrfRejects(armed({ __borgo_csrf: "not-the-token" }), enforced)).toBe(true);
  });

  test("an empty field rejects", async () => {
    expect(await csrfRejects(armed({ __borgo_csrf: "" }), enforced)).toBe(true);
  });

  test("a missing field rejects", async () => {
    expect(await csrfRejects(armed({ other: "x" }), enforced)).toBe(true);
  });

  test("a token prefix is not a token: length must match too", async () => {
    expect(await csrfRejects(armed({ __borgo_csrf: TOKEN.slice(0, -1) }), enforced)).toBe(true);
    expect(await csrfRejects(armed({ __borgo_csrf: TOKEN + "0" }), enforced)).toBe(true);
  });

  test("the token travels in the form body, never in the query", async () => {
    const req = new Request(`http://app.test/login?__borgo_csrf=${TOKEN}`, {
      method: "POST",
      headers: {
        cookie: `borgo_session=s; borgo_csrf=${TOKEN}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "other=x",
    });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("multipart forms carry the field just as well", async () => {
    const data = new FormData();
    data.set("__borgo_csrf", TOKEN);
    data.set("file", new Blob(["payload"]), "a.txt");
    const req = new Request("http://app.test/upload", {
      method: "POST",
      headers: { cookie: `borgo_session=s; borgo_csrf=${TOKEN}` },
      body: data,
    });
    expect(await csrfRejects(req, enforced)).toBe(false);
  });

  test("a percent-encoded token decodes exactly as the action will decode it", async () => {
    // one parser, one answer: the check must read what formData() reads
    const encoded = TOKEN.split("").map((ch) => `%${ch.charCodeAt(0).toString(16)}`).join("");
    const req = post({
      cookie: `borgo_session=s; borgo_csrf=${TOKEN}`,
      body: `__borgo_csrf=${encoded}`,
      type: "application/x-www-form-urlencoded",
    });
    expect(await csrfRejects(req, enforced)).toBe(false);
  });
});

describe("csrfRejects: ambiguous cookies", () => {
  test("duplicate csrf cookies that disagree are no token: reject both echoes", async () => {
    for (const echoed of [TOKEN, "beefdeadfaceb000000011112222aaaa"]) {
      const req = post({
        cookie: `borgo_session=s; borgo_csrf=${TOKEN}; borgo_csrf=beefdeadfaceb000000011112222aaaa`,
        ...form({ __borgo_csrf: echoed }),
      });
      expect(await csrfRejects(req, enforced)).toBe(true);
    }
  });

  test("identical duplicates are one token and still pass", async () => {
    const req = post({
      cookie: `borgo_csrf=${TOKEN}; a=1; borgo_csrf=${TOKEN}`,
      ...form({ __borgo_csrf: TOKEN }),
    });
    expect(await csrfRejects(req, enforced)).toBe(false);
  });

  test("a tossed empty duplicate poisons the token, not the check", async () => {
    // borgo_csrf=; borgo_csrf=TOKEN is ambiguous -> no token -> reject.
    // crucially the check still RUNS: the cookie is present, so an attacker
    // who can toss a duplicate cannot make the browser look token-less
    const req = post({
      cookie: `borgo_csrf=; borgo_csrf=${TOKEN}`,
      ...form({ __borgo_csrf: TOKEN }),
    });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });
});

describe("csrfRejects: bodies that are not forms", () => {
  const cookie = `borgo_session=s; borgo_csrf=${TOKEN}`;

  test("a json body from a sessioned browser rejects instead of throwing", async () => {
    // formData() throws on json; the catch turns that into "no token given"
    const req = post({ cookie, body: JSON.stringify({ x: 1 }), type: "application/json" });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("a body-less post with a session rejects", async () => {
    expect(await csrfRejects(post({ cookie }), enforced)).toBe(true);
  });

  test("garbage bytes under a form content-type read as no token", async () => {
    const req = post({ cookie, body: "\x00\x01\x02 not a form", type: "application/x-www-form-urlencoded" });
    expect(await csrfRejects(req, enforced)).toBe(true);
  });

  test("the action can still read the body after a passing check", async () => {
    const req = post({ cookie, ...form({ __borgo_csrf: TOKEN, title: "hello" }) });
    expect(await csrfRejects(req, enforced)).toBe(false);
    // the check parsed a clone; the real request's body is still there
    const parsed = await req.formData();
    expect(parsed.get("title")).toBe("hello");
  });

  test("the action can still read the body after a failing compare too", async () => {
    const req = post({ cookie, ...form({ __borgo_csrf: "wrong" }) });
    expect(await csrfRejects(req, enforced)).toBe(true);
    expect((await req.formData()).get("__borgo_csrf")).toBe("wrong");
  });

  test("a large form body neither chokes nor leaks: the clone shares the store", async () => {
    const big = "x".repeat(4 * 1024 * 1024);
    const req = post({ cookie, ...form({ __borgo_csrf: TOKEN, payload: big }) });
    expect(await csrfRejects(req, enforced)).toBe(false);
    expect(((await req.formData()).get("payload") as string).length).toBe(big.length);
  });
});

// the /api half of the same token: the echo rides in a header because an api
// body is json and has no field to put it in
describe("keysEqual", () => {
  test("equality, inequality, and length mismatch", () => {
    expect(keysEqual(TOKEN, TOKEN)).toBe(true);
    expect(keysEqual(TOKEN, TOKEN.slice(0, -1) + "f")).toBe(false);
    expect(keysEqual("short", "longer-value")).toBe(false);
    expect(keysEqual("", "")).toBe(true);
    expect(keysEqual("", "x")).toBe(false);
  });

  test("multi-byte strings compare by bytes, not by chars", () => {
    expect(keysEqual("caffè", "caffè")).toBe(true);
    expect(keysEqual("caffè", "caffè")).toBe(false);
  });
});

// BREACH (attack round of 1.5.0): a page writes the token masked, a different
// string in every response; the check unmasks it, and still takes the token
// as it is from a field a script wrote or a page rendered before masking
describe("csrfRejects: the masked token", () => {
  const masked = () => maskCsrfToken(TOKEN);
  const withField = (value: string) => post({ cookie: `borgo_csrf=${TOKEN}`, ...form({ __borgo_csrf: value }) });

  test("every mask is a different string that does not contain the token", () => {
    const a = masked();
    const b = masked();
    expect(a).not.toBe(b);
    expect(a).not.toContain(TOKEN);
    expect(a).toMatch(/^m[0-9a-f]{128}$/);
    expect(unmaskCsrfToken(a)).toBe(TOKEN);
    expect(unmaskCsrfToken(b)).toBe(TOKEN);
  });

  test("a masked field passes", async () => {
    expect(await csrfRejects(withField(masked()), enforced)).toBe(false);
  });

  test("the token as it is still passes", async () => {
    expect(await csrfRejects(withField(TOKEN), enforced)).toBe(false);
  });

  test("a mask of another token is refused", async () => {
    expect(await csrfRejects(withField(maskCsrfToken("0000feed0000feed0000feed0000feed")), enforced)).toBe(true);
  });

  test("a mask with one byte changed is refused", async () => {
    const m = masked();
    const flipped = m.slice(0, -1) + (m.endsWith("0") ? "1" : "0");
    expect(await csrfRejects(withField(flipped), enforced)).toBe(true);
  });

  test("what only looks masked is refused, and never throws", async () => {
    for (const junk of ["m", "mzz", "m0", `m${"0".repeat(63)}`, `m${"ff".repeat(32)}`, "m\u0000"]) {
      expect(await csrfRejects(withField(junk), enforced)).toBe(true);
    }
    expect(unmaskCsrfToken("mzz")).toBeNull();
    expect(unmaskCsrfToken("plain")).toBeNull();
  });

  // the vectors of TestApiCsrfAcceptsTheMaskedToken in csrf_test.go: the two
  // halves read one format
  test("the go half's vectors read the same here", () => {
    expect(unmaskCsrfToken("m0175")).toBe("t");
    expect(unmaskCsrfToken("mff8b")).toBe("t");
    expect(unmaskCsrfToken("m0174")).toBe("u");
    for (const refused of ["m01", "m", "mzz75", "m017500", "M0175"]) expect(unmaskCsrfToken(refused)).toBeNull();
  });

  test("an empty token masks to empty", () => {
    expect(maskCsrfToken("")).toBe("");
  });
});

test("the token's script string cannot close the script element", async () => {
  const { maskedTokenScript } = await import("../src/csrf-mask");
  const out = maskedTokenScript("</script><script>alert(1)</script>\u2028");
  expect(out).not.toContain("<");
  expect(out).not.toContain(">");
  expect(out).not.toContain("\u2028");
  expect(JSON.parse(out)).toBe("</script><script>alert(1)</script>\u2028");
});

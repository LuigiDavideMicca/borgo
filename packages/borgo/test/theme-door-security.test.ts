import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeBack } from "../src/theme";
import { answerThemePost } from "../src/theme-server";

// docs/design/security-tests.md, group 4b: POST /_theme. The door sets one
// cookie and sends the visitor back; where it sends them is a path of this
// site, whatever `back` and Referer say, and nothing a client sends reaches
// a header as a line of its own.

const ATTRS = "Path=/; SameSite=Lax; Secure";
const send = (method: string, body: string | null, headers: Record<string, string> = {}) =>
  new Request("https://www.example.com/_theme", {
    method,
    ...(body !== null ? { body } : {}),
    headers: { host: "www.example.com", ...(body !== null ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...headers },
  });
const post = (body: string, headers: Record<string, string> = {}) => send("POST", body, headers);

const BS = String.fromCharCode(92);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const NUL = String.fromCharCode(0);

// every way a path can be made to mean another origin to a browser, or to split a header
const HOSTILE: string[] = [
  "//evil.example",
  "///evil.example",
  `/${BS}evil.example`,
  `${BS}${BS}evil.example`,
  `/${BS}/evil.example`,
  `/${BS}${BS}evil.example`,
  `${BS}/evil.example`,
  "https://evil.example",
  "https://evil.example/",
  "http://evil.example",
  "HTTPS://EVIL.EXAMPLE",
  "https:evil.example",
  "https:/evil.example",
  "//evil.example/%2e%2e",
  "/.//evil.example",
  "/..//evil.example",
  "/a/..//evil.example",
  "/a/../..//evil.example",
  "/%2e%2e//evil.example",
  "/%2E%2E//evil.example",
  "/.%2e//evil.example",
  "/x/%2e%2e/%2e%2e//evil.example",
  "/%2f%2fevil.example",
  "/%2F%2Fevil.example",
  "/%5cevil.example",
  "/%5Cevil.example",
  "/%5c%5cevil.example",
  `/${TAB}/evil.example`,
  `/${LF}/evil.example`,
  `/${CR}/evil.example`,
  `/${TAB}//evil.example`,
  ` //evil.example`,
  `//evil.example `,
  `/${NUL}/evil.example`,
  "/%09/..//evil.example",
  "/;/../..//evil.example",
  "/?//evil.example",
  "/#//evil.example",
  "/@evil.example",
  "//user@evil.example",
  "//evil.example:443",
  "/ /evil.example",
  "/ //evil.example",
  "/／／evil.example",
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:x",
  "about:blank",
  "evil.example",
  "evil.example/path",
  ".evil.example",
  "",
  " ",
  `/ok${CR}${LF}Set-Cookie: session=stolen`,
  `/ok${LF}Location: https://evil.example`,
  `/ok${CR}X-Injected: 1`,
  "/ok%0d%0aSet-Cookie:%20session=stolen",
  // longer than a way back may be, and shorter than the body the door reads
  "/" + "a".repeat(3000),
];

// where a browser lands when it is sent to `location` from a page of the site
const landing = (location: string) => new URL(location, "https://www.example.com/somewhere");

describe("where /_theme sends a visitor back to", () => {
  test("safeBack returns a path of this site or nothing, for every shape", () => {
    for (const back of HOSTILE) {
      const got = safeBack(back);
      if (got === null) continue;
      expect([back, got.startsWith("/")]).toEqual([back, true]);
      expect([back, got.startsWith("//") || got.startsWith(`/${BS}`) || got.includes(BS)]).toEqual([back, false]);
      expect([back, landing(got).origin]).toEqual([back, "https://www.example.com"]);
      for (const ch of got) expect([back, ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f]).toEqual([back, true]);
    }
    // and a path of the site is kept, with its query
    expect(safeBack("/blog/hello?page=2")).toBe("/blog/hello?page=2");
    expect(safeBack("/")).toBe("/");
  });

  test("the answer's Location is on this site for every back, and no header is a client's line", async () => {
    for (const back of HOSTILE) {
      const res = await answerThemePost(post(`theme=dark&back=${encodeURIComponent(back)}`), ATTRS);
      expect([back, res.status]).toEqual([back, 303]);
      const location = res.headers.get("location")!;
      expect([back, landing(location).origin]).toEqual([back, "https://www.example.com"]);
      expect([back, location.startsWith("/") && !location.startsWith("//")]).toEqual([back, true]);
      // one cookie, of one of three words, with the attributes the door was given and no other name
      const cookies = res.headers.getSetCookie();
      expect([back, cookies]).toEqual([back, ["borgo_theme=dark; Path=/; SameSite=Lax; Secure; Max-Age=31536000"]]);
      expect([back, [...res.headers.keys()].sort()]).toEqual([back, ["cache-control", "location", "set-cookie"]]);
    }
  });

  test("a Referer is a way back only from this site, as a path, and a hostile one is the home page", async () => {
    const from = async (referer: string) => (await answerThemePost(post("theme=light", { referer }), ATTRS)).headers.get("location");
    expect(await from("https://www.example.com/blog/hello?page=2")).toBe("/blog/hello?page=2");
    for (const referer of [
      "https://evil.example/",
      "https://www.example.com.evil.example/x",
      "https://evil.example/https://www.example.com/",
      "https://www.example.com@evil.example/x",
      "http://www.example.com:8080/x",
      "https://www.example.com//evil.example",
      `https://www.example.com/${BS}evil.example`,
      "https://www.example.com/a/..//evil.example",
      "not a url",
      "//evil.example",
      "javascript:alert(1)",
      "",
    ]) {
      const location = (await from(referer))!;
      expect([referer, landing(location).origin, location.startsWith("//")]).toEqual([referer, "https://www.example.com", false]);
    }
  });
});

describe("who may post to /_theme, and what", () => {
  test("another origin cannot choose a visitor's colours, by the browser's word or by Origin", async () => {
    const status = async (headers: Record<string, string>) => {
      const res = await answerThemePost(post("theme=dark", headers), ATTRS);
      return [res.status, res.headers.get("set-cookie")] as const;
    };
    for (const headers of [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: "http://www.example.com" },
      { origin: "https://www.example.com:8443" },
      { origin: "https://www.example.com.evil.example" },
      { "sec-fetch-site": "cross-site", origin: "https://www.example.com" },
    ] as Array<Record<string, string>>) {
      expect([headers, await status(headers)]).toEqual([headers, [403, null]]);
    }
    // the site's own page, said either way, and a form posted by a browser that says nothing
    for (const headers of [{ "sec-fetch-site": "same-origin" }, { origin: "https://www.example.com" }, { "sec-fetch-site": "none" }, {}]) {
      expect([headers, (await status(headers as Record<string, string>))[0]]).toEqual([headers, 303]);
    }
  });

  test("a theme is one of three words: anything else is refused, with no cookie", async () => {
    for (const theme of ["sepia", "DARK", "dark ", "", "dark%0d%0aSet-Cookie:%20x=1", "dark; Path=/admin", "light,dark", "system\u0000"]) {
      const res = await answerThemePost(post(`theme=${theme}`), ATTRS);
      expect([theme, res.status, res.headers.get("set-cookie")]).toEqual([theme, 400, null]);
    }
    // a body past what a choice of theme needs is refused before it is read whole
    const big = await answerThemePost(post(`theme=dark&back=/${"a".repeat(8000)}`), ATTRS);
    expect([big.status, big.headers.get("set-cookie")]).toEqual([413, null]);
    // the cookie is as borgo_csrf's: the attributes it was given, a year, and readable by the page that sets it too
    const ok = await answerThemePost(post("theme=system"), "Path=/; SameSite=Lax");
    expect(ok.headers.get("set-cookie")).toBe("borgo_theme=system; Path=/; SameSite=Lax; Max-Age=31536000");
    expect(ok.headers.get("set-cookie")).not.toContain("HttpOnly");
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });

  test("any other method is a 405, with no cookie and no page", async () => {
    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const res = await answerThemePost(send(method, method === "GET" || method === "HEAD" ? null : "theme=dark"), ATTRS);
      expect([method, res.status, res.headers.get("allow"), res.headers.get("set-cookie")]).toEqual([method, 405, "POST", null]);
    }
  });

  // docs/theme.md said so of every other method, and the render service called
  // the door for a POST alone: a GET went on to middleware.ts and the router,
  // where a [slug] page drew itself for the slug "_theme". The dispatch is
  // inside the server's request handler; held by its source, as the head's is
  test("the render service hands the door every method of /_theme, not POST alone", () => {
    const server = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8");
    const door = server.slice(server.indexOf("theme.ts's form post"), server.indexOf("return answerThemePost(req, csrfCookieAttrs);"));
    expect(door).toContain("themeSettings && url.pathname === THEME_PATH");
    expect(door).not.toContain('req.method === "POST"');
  });
});

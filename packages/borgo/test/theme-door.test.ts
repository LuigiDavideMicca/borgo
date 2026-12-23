import { describe, expect, test } from "bun:test";
import { safeBack } from "../src/theme";
import { answerThemePost } from "../src/theme-server";

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://www.example.com/_theme", { method: "POST", body, headers: { host: "www.example.com", "content-type": "application/x-www-form-urlencoded", ...headers } });

describe("/_theme, the door", () => {
  test("back never leaves the site", () => {
    const evil = [
      "//evil.example", "/\\evil.example", "/\\/evil.example", "/.//evil.example", "/a/..//evil.example", "/%2e%2e//evil.example",
      "https://evil.example", "/\t/evil.example", "/\n/evil.example", "\\evil.example", "/%5cevil.example", "/%5Cevil.example",
      "/./\\evil.example", "/..%2f/evil.example/..//evil.example", "/;/../..//evil.example", "/%09/..//evil.example", " //evil.example", "/x/%2e%2e/%2e%2e//evil.example",
      "/%2E%2E//evil.example", "/.%2e//evil.example", "/a/%2e%2e%2f/evil.example",
    ];
    for (const back of evil) {
      const got = safeBack(back);
      if (got === null) continue;
      const landed = new URL(got, "https://www.example.com");
      expect([back, landed.host]).toEqual([back, "www.example.com"]);
      expect([back, got.startsWith("//") || got.startsWith("/\\")]).toEqual([back, false]);
    }
  });
  test("the answer sets a cookie and is never one a cache keeps; another origin is refused", async () => {
    const res = await answerThemePost(post("theme=dark&back=//evil.example"), "Path=/; SameSite=Lax");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toContain("borgo_theme=dark");
    // Referer of another host is not a way back
    const viaReferer = await answerThemePost(post("theme=dark", { referer: "https://evil.example/x" }), "Path=/");
    expect(viaReferer.headers.get("location")).toBe("/");
    const foreign: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.example" }, { origin: "null" }];
    for (const headers of foreign) {
      expect([(await answerThemePost(post("theme=dark", headers), "Path=/")).status, headers]).toEqual([403, headers]);
    }
    expect((await answerThemePost(new Request("http://www.example.com/_theme"), "Path=/")).status).toBe(405);
    expect((await answerThemePost(post("theme=<script>"), "Path=/")).status).toBe(400);
  });
});

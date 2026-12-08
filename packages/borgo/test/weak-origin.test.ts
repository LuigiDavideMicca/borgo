import { describe, expect, test } from "bun:test";
import { weakOrigin } from "../src/metadata-routes";

// what a production boot says of the origin the sitemap, the feeds and the
// cards are written under: a stranger must be able to follow the links
describe("weakOrigin", () => {
  test("plain http and this machine are named; a public https origin is not", () => {
    expect(weakOrigin("https://example.com")).toBeNull();
    expect(weakOrigin("https://example.com:8443")).toBeNull();
    expect(weakOrigin("http://example.com")).toContain("plain http");
    for (const local of ["http://localhost:3000", "https://localhost", "https://app.localhost", "http://127.0.0.1:3000", "https://127.1.2.3", "http://[::1]:3000", "http://0.0.0.0"]) {
      expect(weakOrigin(local), local).toContain("names this machine");
    }
    expect(weakOrigin("not a url")).toBeNull();
  });
});

// 1.4.2: patterns that read what a visitor sends, or a file of the app, in
// time that grows with the square of its length. Found by CodeQL in the
// attack round and measured: each case below took from 27 ms to a second.
import { describe, expect, test } from "bun:test";
import { isSvg } from "../src/card-render";
import { matchRoute, trimTrailingSlashes } from "../src/router";
import { bestAnew } from "./patience";

const fast = async (what: string, run: () => unknown, code: string, ms = 20) => {
  const took = await bestAnew(ms, run, code);
  expect(`${what}: ${took < ms ? "fast" : `${took.toFixed(0)} ms`}`).toBe(`${what}: fast`);
};

describe("patterns that read a visitor's bytes run in linear time", () => {
  test("a path of slashes that does not end in one", async () => {
    const path = "/" + "/".repeat(100_000) + "a";
    await fast("matchRoute", () => matchRoute(path, [{ pattern: "/a" }]), `import { matchRoute } from "../src/router";\nrun = () => matchRoute("/".repeat(100_001) + "a", [{ pattern: "/a" }]);`);
    await fast("trimTrailingSlashes", () => trimTrailingSlashes(path), `import { trimTrailingSlashes } from "../src/router";\nrun = () => trimTrailingSlashes("/".repeat(100_001) + "a");`);
  });

  test("trimTrailingSlashes keeps what the old pattern kept", () => {
    for (const [given, want] of [["/news/", "/news"], ["/news///", "/news"], ["/", ""], ["///", ""], ["/a/b", "/a/b"], ["", ""], ["https://x.example/", "https://x.example"]]) {
      expect(trimTrailingSlashes(given!)).toBe(want!);
      expect(trimTrailingSlashes(given!)).toBe(given!.replace(/\/+$/, ""));
    }
  });

  test("an image of a card that opens with a run of empty comments", async () => {
    const head = new TextEncoder().encode("<!---->".repeat(146) + "x");
    await fast("isSvg", () => isSvg(head), `import { isSvg } from "../src/card-render";\nconst head = new TextEncoder().encode("<!---->".repeat(146) + "x");\nrun = () => isSvg(head);`);
    expect(isSvg(head)).toBe(false);
    for (const svg of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<?xml version="1.0"?>\n<!-- a - b -->\n<!DOCTYPE svg>\n<svg>', "﻿  <!---->\n<svg width='1'>"]) {
      expect(isSvg(new TextEncoder().encode(svg))).toBe(true);
    }
    expect(isSvg(new TextEncoder().encode("<!-- <svg> -->"))).toBe(false);
  });
});

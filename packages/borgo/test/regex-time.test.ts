// 1.4.2: patterns that read what a visitor sends, or a file of the app, in
// time that grows with the square of its length. Found by CodeQL in the
// attack round and measured: each case below took from 27 ms to a second.
import { describe, expect, test } from "bun:test";
import { isSvg } from "../src/card-render";
import { matchRoute, trimTrailingSlashes } from "../src/router";

const fast = (what: string, run: () => unknown, ms = 20) => {
  const start = performance.now();
  run();
  const took = performance.now() - start;
  expect(`${what}: ${took < ms ? "fast" : `${took.toFixed(0)} ms`}`).toBe(`${what}: fast`);
};

describe("patterns that read a visitor's bytes run in linear time", () => {
  test("a path of slashes that does not end in one", () => {
    const path = "/" + "/".repeat(100_000) + "a";
    fast("matchRoute", () => matchRoute(path, [{ pattern: "/a" }]));
    fast("trimTrailingSlashes", () => trimTrailingSlashes(path));
  });

  test("trimTrailingSlashes keeps what the old pattern kept", () => {
    for (const [given, want] of [["/news/", "/news"], ["/news///", "/news"], ["/", ""], ["///", ""], ["/a/b", "/a/b"], ["", ""], ["https://x.example/", "https://x.example"]]) {
      expect(trimTrailingSlashes(given!)).toBe(want!);
      expect(trimTrailingSlashes(given!)).toBe(given!.replace(/\/+$/, ""));
    }
  });

  test("an image of a card that opens with a run of empty comments", () => {
    const head = new TextEncoder().encode("<!---->".repeat(146) + "x");
    fast("isSvg", () => isSvg(head));
    expect(isSvg(head)).toBe(false);
    for (const svg of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<?xml version="1.0"?>\n<!-- a - b -->\n<!DOCTYPE svg>\n<svg>', "﻿  <!---->\n<svg width='1'>"]) {
      expect(isSvg(new TextEncoder().encode(svg))).toBe(true);
    }
    expect(isSvg(new TextEncoder().encode("<!-- <svg> -->"))).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOUSES, LIVE } from "../components/Scene";

// What the home page says about itself is held here to the files it says it of.
const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
const page = read("pages/index.tsx");
const bare = (s: string) => s.replace(/\s+/g, "");

// the code of the second scene as a reader sees it
const shown = page
  .slice(page.indexOf("<pre>"), page.indexOf("</pre>"))
  .replace(/\{("(?:[^"\\]|\\.)*")\}/g, (_, s: string) => JSON.parse(s))
  .replace(/<\/?(?:pre|code|span|button)\b[^>]*>/g, "")
  .replaceAll("&lt;", "<")
  .replaceAll("&gt;", ">");

describe("the home page's example", () => {
  test("the code shown is the code that runs", () => {
    // all it leaves out are the attributes and the inside of one row
    const real = read("components/Team.tsx")
      .replace(/^import.*$/gm, "")
      .replace(/^\/\/.*$/gm, "")
      .replace(/\{team\.map\([\s\S]*?\)\)\}/, "{team.map(…)}")
      .replace(/return \(([\s\S]*?)\n  \);/, "return $1;")
      .replace(/ (?:className|data-piece|label)="[^"]*"/g, "");
    expect(bare(shown)).toBe(bare(real));
  });

  test("the search is a client component, the list is not", () => {
    expect(read("components/TeamSearch.tsx")).toMatch(/^"use client";/);
    expect(read("components/Team.tsx")).not.toContain("use client");
    expect(page).toContain("export const hydrate = false");
  });
});

test("one yellow house for each live piece of the page", () => {
  const islands = new Set([...(page + read("components/Chrome.tsx")).matchAll(/<Island\s+name="(\w+)"/g)].map((m) => m[1]));
  // beside the islands: the search, a client component, and the colours, a form with a few lines of client/site.ts
  const others = [read("components/TeamSearch.tsx"), read("components/ThemeToggle.tsx")].join("").match(/data-live-piece=""/g)!;
  expect(HOUSES.code).toBe(LIVE.length);
  expect(islands.size + others.length).toBe(LIVE.length);
});

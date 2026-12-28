import { describe, expect, test } from "bun:test";
import { borrowsTag, isrPolicyTable, normalizeTag, readIsrPolicy } from "../src/isr";

// What a page declares about being shareable is read in this process,
// which imports the page module. The cache that acts on it is the go
// front's, and so are its tests: the storability guard, the lru and its tag
// index, the single-flight regeneration, the doomed flights, the per-replay
// nonce, the persisted pairs and their sweep all moved to isr.go and
// isr_test.go with the code. The table this file feeds the front is
// covered in render-mode.test.ts (isrPolicyTable).
describe("readIsrPolicy", () => {
  test("no revalidate export is an opt-out, not an error", () => {
    expect(readIsrPolicy({})).toBeNull();
    expect(readIsrPolicy({ tags: ["posts"] })).toBeNull();
  });

  test("seconds and manual are the two shapes", () => {
    expect(readIsrPolicy({ revalidate: 300 })).toEqual({ seconds: 300, tags: [] });
    expect(readIsrPolicy({ revalidate: "manual" })).toEqual({ seconds: "manual", tags: [] });
  });

  test("tags ride along, trimmed", () => {
    expect(readIsrPolicy({ revalidate: 60, tags: [" posts ", "home"] })).toEqual({
      seconds: 60,
      tags: ["posts", "home"],
    });
  });

  // serving would hide the typo forever: the wrong opt-in is named, not guessed at
  test("a wrong opt-in is named, never guessed at", () => {
    for (const bad of [0, -1, NaN, Infinity, "300", true, null]) {
      const got = readIsrPolicy({ revalidate: bad });
      expect(typeof got).toBe("string");
      expect(got as string).toContain("revalidate");
    }
    const badTags = readIsrPolicy({ revalidate: 60, tags: ["ok", ""] });
    expect(typeof badTags).toBe("string");
    expect(badTags as string).toContain("tags");
  });
});

describe("readIsrPolicy: languages", () => {
  test("a page that declares none has none: one copy for everybody", () => {
    expect(readIsrPolicy({ revalidate: 60 })).toEqual({ seconds: 60, tags: [] });
  });

  test("the tags a page declares, lower case and each once", () => {
    expect(readIsrPolicy({ revalidate: 60, languages: ["en", "IT", "it", "pt-BR", "zh-Hant-TW"] })).toEqual({
      seconds: 60,
      tags: [],
      languages: ["en", "it", "pt-br", "zh-hant-tw"],
    });
    expect(readIsrPolicy({ revalidate: "manual", tags: ["posts"], languages: ["en"] })).toEqual({
      seconds: "manual",
      tags: ["posts"],
      languages: ["en"],
    });
  });

  test("what is not a list of language tags is refused by name, not cached under a guess", () => {
    // the last two pass a tag's grammar and are longer than the front keys on
    const long = [["en-" + "abcdefgh-".repeat(4) + "x"], ["en-abcdefghi"]];
    for (const languages of ["en", [], [""], ["en", 3], ["en_US"], ["en us"], ['"><script>'], ["it\u0001en"], Array.from({ length: 65 }, () => "en"), ...long]) {
      const read = readIsrPolicy({ revalidate: 60, languages });
      expect(typeof read, JSON.stringify(languages)?.slice(0, 40)).toBe("string");
      expect(read as string).toContain("languages must be");
    }
  });

  test("languages without revalidate is not a cached page", () => {
    expect(readIsrPolicy({ languages: ["en", "it"] })).toBeNull();
  });

  test("the table the front reads carries them, and only for a page that has them", () => {
    const table = isrPolicyTable(
      [
        { pattern: "/about", module: { revalidate: 300, languages: ["en", "it"] } },
        { pattern: "/news", module: { revalidate: 300 } },
        { pattern: "/wrong", module: { revalidate: 300, languages: ["not a tag"] } },
      ],
      () => {},
    );
    expect(table).toEqual([
      { pattern: "/about", seconds: 300, tags: [], languages: ["en", "it"] },
      { pattern: "/news", seconds: 300, tags: [] },
      { pattern: "/wrong", seconds: null, tags: [] },
    ]);
  });

  // a card is drawn at its page's origin, so the front keeps one copy for every Host
  test("anyHost reaches the table for a cached entry, and only there", () => {
    const table = isrPolicyTable(
      [
        { pattern: "/og/a", module: { revalidate: 60 }, anyHost: true },
        { pattern: "/og/b", module: {}, anyHost: true },
        { pattern: "/c", module: { revalidate: 60 } },
      ],
      () => {},
      (pattern) => pattern === "/og/guarded",
    );
    expect(table).toEqual([
      { pattern: "/og/a", seconds: 60, tags: [], anyHost: true },
      { pattern: "/og/b", seconds: null, tags: [] },
      { pattern: "/c", seconds: 60, tags: [] },
    ]);
  });
});

describe("the tags of a page the front keeps no copy of", () => {
  // what borgo.InvalidateTags compares, for the browser that shows the page
  test("reach the table, whatever keeps the page out of the cache", () => {
    const warned: string[] = [];
    const table = isrPolicyTable(
      [
        { pattern: "/personal", module: { tags: [" tasks "] } },
        { pattern: "/closed", module: { revalidate: 60, tags: ["tasks"], guard: () => null } },
        { pattern: "/wrong", module: { tags: "tasks" } },
        { pattern: "/none", module: {} },
      ],
      (line) => warned.push(line),
    );
    warned.splice(warned.findIndex((line) => line.startsWith("/closed")), 1);
    expect(table).toEqual([
      { pattern: "/personal", seconds: null, tags: ["tasks"] },
      { pattern: "/closed", seconds: null, tags: ["tasks"] },
      { pattern: "/wrong", seconds: null, tags: [] },
      { pattern: "/none", seconds: null, tags: [] },
    ]);
    // a page of 1.x may export a tags of its own: not a word at each boot
    expect(warned).toEqual([]);
  });

  // an app of 1.x that never heard of mutations: its own `tags`, of any shape
  const circle: Record<string, unknown> = {};
  circle.self = circle;
  test.each([
    ["objects", [{ id: 1 }]], ["a circle", [circle]], ["a bigint", [1n]], ["a map", new Map()], ["a function", () => 1], ["a proxy that throws", new Proxy([], { get: () => { throw new Error("no"); } })],
    ["thousands", Array.from({ length: 5000 }, (_, i) => `t${i}`)], ["a page of text", ["x".repeat(5000)]],
  ])("a tags that means something else changes nothing, and is not printed: %s", (_, tags) => {
    const warned: string[] = [];
    expect(isrPolicyTable([{ pattern: "/x", module: { tags } }], (line) => warned.push(line))).toEqual([{ pattern: "/x", seconds: null, tags: [] }]);
    expect(warned).toEqual([]);
    // a cached page said it for the cache, and is told why it is not kept: in a line, whatever the value
    isrPolicyTable([{ pattern: "/x", module: { revalidate: 60, tags: _ === "thousands" || _ === "a page of text" ? [...(tags as string[]), 1] : tags } }], (line) => warned.push(line));
    expect(warned).toHaveLength(1);
    expect(warned[0]!.length).toBeLessThan(400);
  });
});

test("a tag of borgo's own shape stops an app with sites on a cached page alone: another one's is its own", () => {
  const table = isrPolicyTable([
    { pattern: "/own", module: { tags: ["site:mine"] } },
    { pattern: "/cached", module: { revalidate: 60, tags: ["site:a"] } },
  ]);
  expect(borrowsTag(table, "site:")?.pattern).toBe("/cached");
  expect(borrowsTag(table.slice(0, 1), "site:")).toBeUndefined();
});

describe("normalizeTag", () => {
  // one spelling on both sides of the bridge: a page tagged " news " was
  // stored under "news" while RevalidateTag(" news ") - the spelling its
  // author sees in their own go source - dropped nothing, silently
  test("trims and normalises, so both sides meet on equal bytes", () => {
    expect(normalizeTag("  news ")).toBe("news");
    expect(normalizeTag("café")).toBe("café");
    expect(normalizeTag("café")).toBe("café");
  });
});

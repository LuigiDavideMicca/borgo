import { expect, test } from "bun:test";
import { isrPolicyTable, readIsrPolicy } from "../src/isr";

// A cached page says which names of its query it reads - export const
// cacheQuery = ["page"] - and the front keys its copy on those alone
// (isr.go, keyQuery; security_cache_budget_test.go holds that half).

test("cacheQuery is read with revalidate, and a page without it declares nothing", () => {
  expect(readIsrPolicy({ revalidate: 60 })).toEqual({ seconds: 60, tags: [] });
  expect(readIsrPolicy({ revalidate: 60, cacheQuery: ["page", "sort"] })).toEqual({ seconds: 60, tags: [], query: ["page", "sort"] });
  // a page that reads none says so with an empty list, which is not "absent"
  expect(readIsrPolicy({ revalidate: "manual", cacheQuery: [], tags: ["posts"] })).toEqual({ seconds: "manual", tags: ["posts"], query: [] });
  expect(readIsrPolicy({ revalidate: 60, languages: ["en", "it"], cacheQuery: ["q"] })).toEqual({ seconds: 60, tags: [], languages: ["en", "it"], query: ["q"] });
  // without revalidate the page is not cached, and what it exports beside is its own
  expect(readIsrPolicy({ cacheQuery: "a graphql document, say" })).toBeNull();
});

test.each([
  ["page"],
  [["page", 7]],
  [["page", "page"]],
  [["a&b"]],
  [["a=b"]],
  [["a b"]],
  [["%70age"]],
  [[""]],
  [["x".repeat(65)]],
  [Array.from({ length: 33 }, (_, i) => `n${i}`)],
])("%j is no list of query names: the page is served fresh, and the reason is named", (cacheQuery) => {
  const read = readIsrPolicy({ revalidate: 60, cacheQuery });
  expect(typeof read).toBe("string");
  expect(read as string).toContain("cacheQuery must be an array");
});

test("the table the front reads carries the names, and nothing for a page that named none", () => {
  const warned: string[] = [];
  const table = isrPolicyTable(
    [
      { pattern: "/list", module: { revalidate: 60, cacheQuery: ["page"] } },
      { pattern: "/about", module: { revalidate: 60, cacheQuery: [] } },
      { pattern: "/news", module: { revalidate: 60 } },
      { pattern: "/bad", module: { revalidate: 60, cacheQuery: "page" } },
      { pattern: "/live", module: { cacheQuery: ["page"] } },
    ],
    (line) => warned.push(line),
  );
  expect(table).toEqual([
    { pattern: "/list", seconds: 60, tags: [], query: ["page"] },
    { pattern: "/about", seconds: 60, tags: [], query: [] },
    { pattern: "/news", seconds: 60, tags: [] },
    { pattern: "/bad", seconds: null, tags: [] },
    { pattern: "/live", seconds: null, tags: [] },
  ]);
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain("/bad: cacheQuery must be an array");
  // what crosses to the front is JSON: an empty list is still there
  expect(JSON.parse(JSON.stringify(table))[1].query).toEqual([]);
});

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_FOUND_SHARED_PATH, notFoundPolicy } from "../src/isr";

// pages/_404.tsx may export revalidate: its answer is then kept by the front
// for every address no route answers (not_found_cache_test.go holds that
// half). Without the export the 404 page is rendered each time, as before.

test("a 404 page that exports nothing is no policy: rendered for each request", () => {
  expect(notFoundPolicy({}, null)).toBeNull();
  expect(notFoundPolicy({ tags: ["x"] }, "system")).toBeNull();
  expect(notFoundPolicy(null, null)).toBeNull();
  expect(notFoundPolicy(undefined, "dark")).toBeNull();
});

test("revalidate makes it a copy the front keeps, under the name of the two processes' own", () => {
  expect(notFoundPolicy({ revalidate: 300 }, null)).toEqual({ pattern: "/__borgo/not-found", seconds: 300, tags: [], notFound: true });
  // with theme.ts a copy per theme, with languages a copy per language, and its tags drop it
  expect(notFoundPolicy({ revalidate: "manual", tags: ["chrome"], languages: ["en", "it"] }, "system")).toEqual({
    pattern: NOT_FOUND_SHARED_PATH,
    seconds: "manual",
    tags: ["chrome"],
    languages: ["en", "it"],
    theme: "system",
    notFound: true,
  });
  // the address is not in the copy's key: a query is not something it can declare
  expect(notFoundPolicy({ revalidate: 60, cacheQuery: ["q"] }, null)).not.toHaveProperty("query");
});

test("a revalidate that is none is said, and the page is rendered each time", () => {
  const said: string[] = [];
  expect(notFoundPolicy({ revalidate: "often" }, null, (line) => said.push(line))).toBeNull();
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("_404.tsx: revalidate must be a positive number");
  expect(said[0]).toContain("rendered for each request, never kept");
});

test("an app with a middleware.ts keeps no 404: the front would answer before the middleware ran", () => {
  const said: string[] = [];
  expect(notFoundPolicy({ revalidate: 60 }, null, (line) => said.push(line), true)).toBeNull();
  expect(said[0]).toContain("middleware.ts");
  // and one that exports nothing says nothing
  expect(notFoundPolicy({}, null, (line) => said.push(line), true)).toBeNull();
  expect(said).toHaveLength(1);
});

// the two places of the render service that this is wired through sit inside
// its request handler; held by its source, as the head's and the theme door's are
test("the render service declares the policy to the front, and renders the copy for the front alone", () => {
  const server = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8");
  expect(server).toContain("const kept404 = notFoundPolicy(notFound?.module");
  expect(server).toContain("if (kept404) policyTable.push(kept404);");
  const door = server.slice(server.indexOf("the copy of the 404 page the front keeps"), server.indexOf("return renderPage(req, notFound, {}, 404, undefined, [], true);"));
  // behind the front only, for a shared render only, at the one name
  expect(door).toContain("render && notFound && url.pathname === NOT_FOUND_SHARED_PATH");
  expect(door).toContain('req.headers.get(SHARED_RENDER_HEADER) === "1"');
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refuseUnroutable } from "../src/build";
import { fillPattern, planExport } from "../src/export";
import { patternsOverlap } from "../src/page-middleware";
import {
  compareRoutes,
  filePathToPattern,
  matchRoute,
  patternRefusal,
  type LoaderContext,
  type Route,
  type RouteParams,
} from "../src/router";
import { loaderContext } from "../src/testing";

const fixture = JSON.parse(readFileSync(join(import.meta.dir, "../../../testdata/route_catchall.json"), "utf8")) as {
  patterns: string[];
  cases: Array<[string, string | null, Record<string, string | string[]> | null]>;
};

describe("catch-all file names", () => {
  test.each([
    ["docs/[...slug].tsx", "/docs/:slug+"],
    ["docs/[[...slug]].tsx", "/docs/:slug*"],
    ["[[...all]].tsx", "/:all*"],
    ["[lang]/[...rest].tsx", "/:lang/:rest+"],
    ["docs/[...slug]/index.tsx", "/docs/:slug+"],
  ])("%s -> %s", (file, pattern) => {
    expect(filePathToPattern(file)).toBe(pattern);
  });

  test("a catch-all anywhere but last fails the build by name", () => {
    expect(() => refuseUnroutable([{ pattern: filePathToPattern("[...slug]/edit.tsx"), file: "[...slug]/edit.tsx" }])).toThrow(
      "pages/[...slug]/edit.tsx: a [...param] or [[...param]] segment must be the last one",
    );
    expect(patternRefusal("/a/:b+/:c*")).not.toBeNull();
    expect(patternRefusal("/a/:b/:c*")).toBeNull();
    for (const file of ["r/[id].json.tsx", "r/[a]-[b].tsx", "u/u-[id].tsx"]) expect(patternRefusal(filePathToPattern(file))).toContain("part text and part param");
    for (const file of ["r/[id].tsx", "r/a.json.tsx", "r/[[...a]].tsx"]) expect(patternRefusal(filePathToPattern(file))).toBeNull();
  });

  test("a bracket the router does not read, or two files of one address, are said and still built", () => {
    const said: string[] = [];
    refuseUnroutable(
      [
        { pattern: filePathToPattern("[a-b].tsx"), file: "[a-b].tsx" },
        { pattern: "/docs/:slug+", file: "docs/[...slug].tsx" },
        { pattern: "/docs/:path+", file: "docs/[...path]/index.tsx" },
      ],
      (line) => said.push(line),
    );
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("pages/[a-b].tsx routes /[a-b]");
    expect(said[1]).toContain("pages/docs/[...path]/index.tsx and pages/docs/[...slug].tsx both route /docs/:path+");
  });
});

describe("catch-all matching, shared with the go front", () => {
  test("the fixture is sorted as the build sorts", () => {
    const shuffled = [...fixture.patterns].reverse();
    expect(shuffled.sort(compareRoutes)).toEqual(fixture.patterns);
  });

  test("every row names the page route_catchall_test.go names", () => {
    expect(fixture.cases.length).toBeGreaterThan(20);
    const routes = fixture.patterns.map((pattern) => ({ pattern }));
    for (const [path, pattern, params] of fixture.cases) {
      const m = matchRoute(path, routes);
      expect([path, m?.route.pattern ?? null, m?.params ?? null]).toEqual([path, pattern, params]);
    }
  });

  test("routes without a catch-all keep the order 1.2 gave them", () => {
    const old = (a: string, b: string) => {
      const n = (p: string) => p.split("/").filter((s) => s.startsWith(":")).length;
      return n(a) - n(b) || a.localeCompare(b);
    };
    const patterns = ["/:y/b", "/a/:x", "/", "/tasks", "/tasks/:id", "/tasks/new", "/:a/:b", "/a/b"];
    expect([...patterns].sort(compareRoutes)).toEqual([...patterns].sort(old));
  });

  test("static, then [param], then [...rest], then [[...rest]]", () => {
    const sorted = ["/:all*", "/docs/:slug+", "/docs/:slug", "/docs/intro", "/docs/:slug*", "/:lang/:rest+"].sort(compareRoutes);
    expect(sorted).toEqual(["/docs/intro", "/docs/:slug", "/docs/:slug+", "/docs/:slug*", "/:lang/:rest+", "/:all*"]);
    const routes = sorted.map((pattern) => ({ pattern }));
    expect(matchRoute("/docs/intro", routes)?.route.pattern).toBe("/docs/intro");
    expect(matchRoute("/docs/x", routes)?.route.pattern).toBe("/docs/:slug");
    expect(matchRoute("/docs/x/y", routes)?.route.pattern).toBe("/docs/:slug+");
    expect(matchRoute("/docs", routes)?.route.pattern).toBe("/docs/:slug*");
    expect(matchRoute("/en/x", routes)?.route.pattern).toBe("/:lang/:rest+");
    expect(matchRoute("/", routes)?.params).toEqual({ all: [] });
  });

  test("each loader is handed a list of its own", () => {
    const m = matchRoute("/docs/a/b", [{ pattern: "/docs/:slug+" }])!;
    expect(Array.isArray(m.params.slug)).toBe(true);
  });
});

describe("catch-all params in a static export", () => {
  test("a list fills the catch-all, a segment at a time, each encoded", () => {
    expect(fillPattern("/docs/:slug+", { slug: ["guide", "a b"] })).toBe("/docs/guide/a%20b");
    expect(fillPattern("/:lang/:rest+", { lang: "it", rest: ["x"] })).toBe("/it/x");
    expect(fillPattern("/docs/:slug*", { slug: [] })).toBe("/docs");
    expect(fillPattern("/:all*", { all: [] })).toBe("/");
    expect(fillPattern("/:all*", { all: ["a", 2] })).toBe("/a/2");
  });

  test("what cannot name a page is refused with the route and the param", () => {
    expect(() => fillPattern("/docs/:slug+", { slug: [] })).toThrow('param "slug" is [...slug], which takes at least one segment');
    expect(() => fillPattern("/docs/:slug+", { slug: "a/b" })).toThrow("give it a list of segments");
    expect(() => fillPattern("/docs/:slug+", { slug: ["a/b"] })).toThrow("contains a path separator");
    expect(() => fillPattern("/docs/:slug+", { slug: [".."] })).toThrow('is the dot segment ".."');
    expect(() => fillPattern("/docs/:slug+", { slug: ["a", ""] })).toThrow("is empty");
    expect(() => fillPattern("/docs/:id", { id: ["a"] })).toThrow("is one segment, not a list");
    expect(() => fillPattern("/docs/:slug+", {})).toThrow('missing param "slug"');
  });

  test("a catch-all page is dynamic: exported from its prerenderPaths, skipped without", () => {
    const page = (module: Partial<Route["module"]>): Route =>
      ({ pattern: "/docs/:slug+", file: "docs/[...slug].tsx", module: { default: () => null, ...module }, layouts: [] }) as Route;
    expect(planExport([page({})]).skipped[0]?.reason).toBe("dynamic params without `export const prerenderPaths`");
    expect(planExport([page({ prerenderPaths: () => [{ slug: ["a"] }] })]).plans[0]?.dynamic).toBe(true);
  });
});

describe("middleware.ts over a catch-all page", () => {
  test.each([
    ["/docs/:slug+", "/docs/secret", true],
    ["/docs/:slug+", "/docs/a/b/c", true],
    ["/docs/:slug+", "/docs", false],
    ["/docs/:slug*", "/docs", true],
    ["/docs/:slug+", "/blog/:x*", false],
    ["/:all*", "/admin", true],
    ["/:all*", "/", true],
    ["/:lang/:rest+", "/admin/:x*", true],
  ])("%s under %s: %p", (route, entry, want) => {
    expect(patternsOverlap(route, entry)).toBe(want);
  });
});

describe("the params a catch-all page is typed with", () => {
  test("RouteParams reads the route as the file names it", () => {
    const docs: RouteParams<"/docs/[...slug]"> = { slug: ["a", "b"] };
    const nested: RouteParams<"/[lang]/docs/[[...rest]]"> = { lang: "it", rest: [] };
    // @ts-expect-error a catch-all is a list, not a string
    const wrong: RouteParams<"/docs/[...slug]"> = { slug: "a" };
    expect([docs.slug, nested.rest, wrong]).toBeDefined();
  });

  test("LoaderContext takes the route, and a bare one keeps 1.2's strings", async () => {
    const loader = async ({ params }: LoaderContext<"/docs/[...slug]">) => ({ path: params.slug.join("/") });
    expect(await loader(loaderContext<"/docs/[...slug]">({ params: { slug: ["a", "b"] } }))).toEqual({ path: "a/b" });
    const plain = ({ params }: LoaderContext) => params.id.toUpperCase();
    expect(plain(loaderContext({ params: { id: "x" } }))).toBe("X");
  });
});

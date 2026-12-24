import { describe, expect, test } from "bun:test";
import { compareRoutes, compileRoutes, matchRoute } from "../src/router";

// The compiled table against the scan it replaced: the same route, the same
// params, for every address - the scan is the definition of which page answers

// a generator with a seed, so that a failure names a case that can be run again
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["a", "b", "docs", "blog", "città", "x y", "u-:id", "%41", "new", "en", "it", "(g)", "a.b", "~", "é"];
const PARAMS = [":id", ":slug", ":lang"];
const RESTS = [":rest+", ":rest*", ":path+"];

function randomTable(next: () => number, size: number) {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const patterns: string[] = [];
  for (let i = 0; i < size; i++) {
    const depth = Math.floor(next() * 4);
    const segments: string[] = [];
    for (let d = 0; d < depth; d++) segments.push(next() < 0.3 ? pick(PARAMS) : pick(WORDS));
    if (next() < 0.2) segments.push(pick(RESTS));
    patterns.push("/" + segments.join("/"));
  }
  // half the tables in the build's order, half as they fell: the order is the caller's
  if (next() < 0.5) patterns.sort(compareRoutes);
  return patterns.map((pattern, i) => ({ pattern, id: i, ...(next() < 0.15 ? { fixed: { lang: "en", id: "fixed" } } : {}) }));
}

function randomPath(next: () => number, table: Array<{ pattern: string }>): string {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const spell = (word: string) => {
    const r = next();
    if (r < 0.15) return encodeURIComponent(word);
    if (r < 0.2) return [...word].map((ch) => "%" + ch.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    return word;
  };
  const value = () => pick(["1", "hello", "a%2Fb", "%", "%zz", "..", ".", "", "x%00", "é", "a b", "%E0%A4%A", "A", "new"]);
  let segments: string[];
  if (table.length && next() < 0.7) {
    // an address made from a pattern of the table, then perhaps bent
    segments = pick(table)
      .pattern.split("/")
      .slice(1)
      .flatMap((s) => {
        if (/^:\w+[+*]$/.test(s)) return Array.from({ length: Math.floor(next() * 4) }, value);
        if (s.startsWith(":") && /^:\w+$/.test(s)) return [value()];
        return [spell(s)];
      });
  } else {
    segments = Array.from({ length: Math.floor(next() * 5) }, () => (next() < 0.5 ? spell(pick(WORDS)) : value()));
  }
  let path = "/" + segments.join("/");
  const bend = next();
  if (bend < 0.1) path += "/";
  else if (bend < 0.15) path += "//";
  else if (bend < 0.2) path = "/" + path;
  else if (bend < 0.23) path = path.slice(1);
  else if (bend < 0.25) path = "";
  return path;
}

describe("the compiled route table answers as the scan did", () => {
  test("random tables and random addresses: the same route and the same params", () => {
    let checked = 0;
    let matched = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const next = rng(seed);
      const table = randomTable(next, 1 + Math.floor(next() * 40));
      const compiled = compileRoutes(table);
      for (let i = 0; i < 150; i++) {
        const path = randomPath(next, table);
        const want = matchRoute(path, table);
        const got = compiled(path);
        if (JSON.stringify(got) !== JSON.stringify(want) || got?.route !== want?.route) {
          throw new Error(`seed ${seed}, ${JSON.stringify(path)} in ${JSON.stringify(table.map((r) => r.pattern))}: the scan says ${JSON.stringify(want)}, the compiled table ${JSON.stringify(got)}`);
        }
        checked++;
        if (want) matched++;
      }
    }
    expect(checked).toBe(60_000);
    // the addresses are not all misses, nor all hits: both sides are exercised
    expect(matched).toBeGreaterThan(10_000);
    expect(matched).toBeLessThan(50_000);
  });

  test("the first of two routes of one address answers, as in the scan", () => {
    const table = [{ pattern: "/a", id: 0 }, { pattern: "/:x", id: 1 }, { pattern: "/a", id: 2 }, { pattern: "/:rest*", id: 3 }];
    const compiled = compileRoutes(table);
    expect(compiled("/a")!.route.id).toBe(0);
    expect(compiled("/b")!.route.id).toBe(1);
    expect(compiled("/b/c")!.route.id).toBe(3);
    expect(compiled("/")!.route.id).toBe(3);
    // a param before a static route of the same address still wins: the order is the table's
    expect(compileRoutes([{ pattern: "/:x" }, { pattern: "/a" }])("/a")!.route.pattern).toBe("/:x");
  });

  test("a static address is found percent-encoded, and an encoded slash is not a separator", () => {
    const compiled = compileRoutes([{ pattern: "/città/a b" }, { pattern: "/a/b" }, { pattern: "/%41" }]);
    expect(compiled("/citt%C3%A0/a%20b")!.route.pattern).toBe("/città/a b");
    expect(compiled("/a%2Fb")).toBeNull();
    expect(compiled("/%41")!.route.pattern).toBe("/%41");
    expect(compiled("/A")).toBeNull();
  });

  test("the fixed params of a route are under what the address says", () => {
    const compiled = compileRoutes([{ pattern: "/en/about", fixed: { lang: "en" } }, { pattern: "/it/:slug", fixed: { lang: "it", slug: "never" } }]);
    expect(compiled("/en/about")!.params).toEqual({ lang: "en" });
    expect(compiled("/it/x")!.params).toEqual({ lang: "it", slug: "x" });
  });
});

// The lists the table keeps are per number of segments. That number is the
// visitor's to choose: past the longest page there is, every depth is one
describe("what the table remembers does not grow with what is asked", () => {
  const table = ["/", "/about", "/blog/:slug", "/docs/:rest+", "/:lang/shop/:id", "/files/:path*"].sort(compareRoutes).map((pattern) => ({ pattern }));

  test("4,000 addresses of 4,000 depths leave it as large as the deepest page made it", () => {
    const match = compileRoutes(table);
    for (const first of ["docs", "files", "blog", "nothing", "%64ocs"]) for (let depth = 1; depth <= 5; depth++) match(`/${first}${"/x".repeat(depth)}`);
    const before = match.remembered();
    expect(before).toBeGreaterThan(0);
    for (let depth = 6; depth < 4006; depth++) {
      for (const first of ["docs", "%64ocs", `p${depth}`]) match(`/${first}${"/x".repeat(depth)}`);
    }
    expect(match.remembered()).toBe(before);
  }, 60_000);

  test("and a deep address is matched as the scan matches it", () => {
    const match = compileRoutes(table);
    for (const depth of [1, 2, 3, 4, 5, 6, 40, 3000]) {
      for (const first of ["docs", "files", "blog", "about", "en", "%64ocs"]) {
        const address = `/${first}${"/x".repeat(depth)}`;
        expect(match(address)).toEqual(matchRoute(address, table));
      }
    }
  });
});

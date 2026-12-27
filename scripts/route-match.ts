// The render service's route table, walked (matchRoute) and compiled
// (compileRoutes): the time of one lookup at 20, 200 and 2,000 routes.
//
//   bun scripts/route-match.ts
//
// Here and not under bench/: it imports the router as it is written, and
// bench/ is a program of its own, without the DOM types the framework's
// sources are checked with - `bun run typecheck` in bench/ failed on it.
//
// A micro-benchmark: 9 rounds of each, the median said. The table is seven
// static pages in ten, a quarter with a [param], the rest catch-alls, in the
// build's order; the addresses are one per route, spread over the table, and
// one in ten that no page answers.
import { compareRoutes, compileRoutes, matchRoute } from "../packages/borgo/src/router";

function table(size: number) {
  const patterns: string[] = [];
  for (let i = 0; i < size; i++) {
    const kind = i % 20;
    if (kind < 14) patterns.push(`/section${i % 37}/page-${i}`);
    else if (kind < 19) patterns.push(`/section${i % 37}/item${i}/:id`);
    else patterns.push(`/docs${i}/:path+`);
  }
  return patterns.sort(compareRoutes).map((pattern) => ({ pattern }));
}

function addresses(routes: Array<{ pattern: string }>): string[] {
  const out = routes.map((r) => r.pattern.replace(/:id/, "42").replace(/:path\+/, "guide/install"));
  for (let i = 0; i < routes.length / 10; i++) out.push(`/nothing/here-${i}`);
  return out;
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;

function time(match: (path: string) => unknown, paths: string[], lookups: number): number {
  const rounds: number[] = [];
  for (let round = 0; round < 9; round++) {
    let hits = 0;
    const start = Bun.nanoseconds();
    for (let i = 0; i < lookups; i++) if (match(paths[i % paths.length]!)) hits++;
    rounds.push((Bun.nanoseconds() - start) / lookups);
    if (hits === 0) throw new Error("no address matched: the benchmark measures nothing");
  }
  return median(rounds);
}

const rows: Array<Record<string, string | number>> = [];
for (const size of [20, 200, 2000]) {
  const routes = table(size);
  const paths = addresses(routes);
  const compiled = compileRoutes(routes);
  for (const path of paths) {
    if (JSON.stringify(compiled(path)) !== JSON.stringify(matchRoute(path, routes))) throw new Error(`${path}: the two disagree`);
  }
  const lookups = size === 2000 ? 5_000 : size === 200 ? 50_000 : 200_000;
  // warm both before either is timed
  time((path) => matchRoute(path, routes), paths, lookups / 10);
  time(compiled, paths, lookups / 10);
  const scan = time((path) => matchRoute(path, routes), paths, lookups);
  const fast = time(compiled, paths, lookups);
  rows.push({ routes: size, "scan ns/lookup": Math.round(scan), "compiled ns/lookup": Math.round(fast), "times faster": Number((scan / fast).toFixed(1)) });
}
console.table(rows);

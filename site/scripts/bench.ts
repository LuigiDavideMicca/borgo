// The benchmark figures the pages show: the newest campaign in
// ../bench/results, cut down to what /benchmarks and the home page draw, and
// written as bench.gen.ts. A run is JSON, not Markdown, so content.ts has
// nothing to say about it; this is the one file the site still generates
// itself. Deterministic: the same run gives the same bytes, and the file is
// only rewritten when it differs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCENARIOS } from "../../bench/lib/scenarios";

const PINNED_RUN = "run-2026-12-05T19-23-16.json";

const siteDir = join(import.meta.dir, "..");
const repoDir = join(siteDir, "..");

export type BenchRow = { app: string; label: string; sweeps: number[]; median: number };
export type BenchScenario = { id: string; title: string; path: string; unit: "req/s" | "KiB"; rows: BenchRow[] };
export type Bench = {
  file: string;
  capturedAt: string;
  finishedAt: string;
  machine: string;
  note: string;
  driftCount: number;
  comparisons: number;
  worstDrift: { app: string; scenario: string; percent: number };
  scenarios: BenchScenario[];
};

const TYPES = `export type BenchRow = { app: string; label: string; sweeps: number[]; median: number };
export type BenchScenario = { id: string; title: string; path: string; unit: "req/s" | "KiB"; rows: BenchRow[] };
`;

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

type RawRun = {
  environment: {
    capturedAt: string;
    host: { osType: string; osRelease: string; cpuModel: string; cpuCount: number; totalMemBytes: number };
    note?: string;
    close?: { finishedAt: string };
  };
  results: Array<{
    app: string;
    manifest: { framework: string };
    status: string;
    pass?: number;
    scenarios: Array<{
      scenario: string;
      status: string;
      load?: { median: { requestsPerSec: number }; runs: Array<{ requestsPerSec: number }> };
      memory?: { bytesPerConnection: number };
    }>;
  }>;
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** relative standard deviation in percent; no figure below two runs */
function rsd(values: number[]): number {
  if (values.length < 2) return NaN;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (mean === 0) return 0;
  const stdev = Math.sqrt(values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1));
  return (stdev / mean) * 100;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

export function readBench(): Bench {
  const resultsDir = join(repoDir, "bench", "results");
  const file = readdirSync(resultsDir)
    .filter((f) => f.startsWith("run-") && f.endsWith(".json"))
    .sort()
    .at(-1);
  if (!file) throw new Error("no run-*.json in bench/results");
  const raw = JSON.parse(read(join(resultsDir, file))) as RawRun;

  // every app is measured once per sweep; keep each sweep's figure, in pass order
  type Cell = { app: string; label: string; pass: number; value: number; noise: number };
  const cells = new Map<string, Cell[]>();
  for (const result of raw.results) {
    if (result.status !== "ok") continue;
    for (const s of result.scenarios) {
      if (s.status !== "ok") continue;
      const value = s.load ? s.load.median.requestsPerSec : s.memory ? s.memory.bytesPerConnection / 1024 : undefined;
      if (value === undefined) continue;
      const noise = s.load ? rsd(s.load.runs.map((r) => r.requestsPerSec)) : NaN;
      const key = `${s.scenario} ${result.app}`;
      const cell = { app: result.app, label: result.manifest.framework, pass: result.pass ?? 0, value, noise };
      cells.set(key, [...(cells.get(key) ?? []), cell]);
    }
  }

  // the report's drift table: two sweeps that disagree by more than the
  // run-to-run noise inside either measured the machine, not the framework
  let comparisons = 0;
  let driftCount = 0;
  let worstDrift = { app: "", scenario: "", percent: 0 };
  let worstSpread = -1;
  const scenarios: BenchScenario[] = [];
  for (const scenario of SCENARIOS) {
    const rows: BenchRow[] = [];
    for (const [key, list] of cells) {
      if (!key.startsWith(`${scenario.id} `)) continue;
      list.sort((a, b) => a.pass - b.pass);
      const sweeps = list.map((c) => round(c.value, 1));
      rows.push({ app: list[0]!.app, label: list[0]!.label, sweeps, median: round(median(sweeps), 2) });
      if (scenario.kind !== "load") continue;
      const values = list.map((c) => c.value);
      const min = Math.min(...values);
      const spread = list.length < 2 || min <= 0 ? 0 : ((Math.max(...values) - min) / min) * 100;
      const noise = Math.max(0, ...list.map((c) => (Number.isFinite(c.noise) ? c.noise : 0)));
      comparisons++;
      if (list.length >= 2 && spread > noise) driftCount++;
      if (spread > worstSpread) {
        worstSpread = spread;
        worstDrift = { app: list[0]!.app, scenario: scenario.id, percent: round(spread, 1) };
      }
    }
    if (rows.length === 0) continue;
    const better = scenario.kind === "load" ? -1 : 1;
    rows.sort((a, b) => better * (a.median - b.median) || (a.app < b.app ? -1 : 1));
    scenarios.push({
      id: scenario.id,
      title: scenario.title,
      path: scenario.path,
      unit: scenario.kind === "load" ? "req/s" : "KiB",
      rows,
    });
  }

  if (
    file === PINNED_RUN &&
    (driftCount !== 11 ||
      comparisons !== 27 ||
      worstDrift.app !== "astro" ||
      worstDrift.scenario !== "ssr-page" ||
      worstDrift.percent !== 7.6)
  ) {
    throw new Error(
      `${file}: drift figures differ from the committed report: ${driftCount} of ${comparisons}, worst ${JSON.stringify(worstDrift)}`,
    );
  }

  const host = raw.environment.host;
  return {
    file,
    capturedAt: raw.environment.capturedAt,
    finishedAt: raw.environment.close?.finishedAt ?? "",
    machine: `${host.cpuModel}, ${host.cpuCount} logical cores, ${(host.totalMemBytes / 1024 ** 3).toFixed(1)} GiB, ${host.osType} ${host.osRelease}`,
    note: raw.environment.note ?? "",
    driftCount,
    comparisons,
    worstDrift,
    scenarios,
  };
}

export function serialize(bench: Bench): string {
  return (
    "// generated by scripts/bench.ts from bench/results - do not edit\n" +
    TYPES +
    "export const bench: {\n  file: string;\n  capturedAt: string;\n  finishedAt: string;\n  machine: string;\n  note: string;\n" +
    "  driftCount: number;\n  comparisons: number;\n  worstDrift: { app: string; scenario: string; percent: number };\n" +
    `  scenarios: BenchScenario[];\n} = ${JSON.stringify(bench, null, 1)};\n`
  );
}

if (import.meta.main) {
  const bench = readBench();
  const out = join(siteDir, "bench.gen.ts");
  const text = serialize(bench);
  // an unchanged file is left alone, so a watcher has nothing to react to
  const changed = !existsSync(out) || readFileSync(out, "utf8") !== text;
  if (changed) writeFileSync(out, text);
  console.log(`bench.gen.ts ${changed ? "written" : "unchanged"}: ${bench.file}, ${bench.scenarios.length} scenarios`);
}

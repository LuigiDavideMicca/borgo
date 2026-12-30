// The benchmark figures the pages show, read by content.ts as a collection of
// data (kind: "data", borgo 1.4.1): each run of ../bench/results is one
// entry, and the schema below cuts it down to what /benchmarks and the home
// page draw, so a 200 kB run is a few hundred figures in .borgo/content.json.
// The build reads it; a page imports only the types of this file, since the
// scenarios it names live outside the site and are not in the image.
import type { StandardSchemaV1 } from "borgo-framework";
import { SCENARIOS } from "../../bench/lib/scenarios";

export type BenchRow = { app: string; label: string; /** the version that was measured */ version: string; sweeps: number[]; median: number };
export type BenchScenario = { id: string; title: string; path: string; unit: "req/s" | "KiB"; rows: BenchRow[] };
export type Bench = {
  capturedAt: string;
  finishedAt: string;
  machine: string;
  /** the borgo that was measured */
  borgo: string;
  /** what drew its pages: "engine" in bench/apps/borgo/bench.json, "" when the run does not say */
  engine: string;
  go: string;
  bun: string;
  node: string;
  connections: number;
  seconds: number;
  memoryConnections: number;
  passes: number;
  note: string;
  driftCount: number;
  comparisons: number;
  worstDrift: { app: string; scenario: string; percent: number };
  scenarios: BenchScenario[];
};

// the run the committed report describes: its drift figures are the report's
// own, and a reduction that disagrees with them fails the build
const PINNED_RUN = "2026-12-05T17:46:38.205Z";
// it ran on the code of 1.1 before the version was written in it, as its note says
const PINNED_BORGO = "1.1";

type RawRun = {
  environment: {
    capturedAt: string;
    host: { osType: string; osRelease: string; cpuModel: string; cpuCount: number; totalMemBytes: number };
    repo?: { borgoVersion?: string };
    versions?: Record<string, string>;
    note?: string;
    close?: { finishedAt: string };
  };
  config?: { connections?: number; durationSeconds?: number; memoryConnections?: number; passes?: number };
  results: Array<{
    app: string;
    frameworkVersion?: string;
    manifest: { framework: string; engine?: string };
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

function reduce(raw: RawRun): Bench {
  // every app is measured once per sweep; keep each sweep's figure, in pass order
  type Cell = { app: string; label: string; version: string; pass: number; value: number; noise: number };
  const cells = new Map<string, Cell[]>();
  for (const result of raw.results) {
    if (result.status !== "ok") continue;
    for (const s of result.scenarios) {
      if (s.status !== "ok") continue;
      const value = s.load ? s.load.median.requestsPerSec : s.memory ? s.memory.bytesPerConnection / 1024 : undefined;
      if (value === undefined) continue;
      const noise = s.load ? rsd(s.load.runs.map((r) => r.requestsPerSec)) : NaN;
      const key = `${s.scenario} ${result.app}`;
      const cell = { app: result.app, label: result.manifest.framework, version: result.frameworkVersion ?? "", pass: result.pass ?? 0, value, noise };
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
      rows.push({ app: list[0]!.app, label: list[0]!.label, version: list[0]!.version, sweeps, median: round(median(sweeps), 2) });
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

  const host = raw.environment.host;
  return {
    capturedAt: raw.environment.capturedAt,
    finishedAt: raw.environment.close?.finishedAt ?? "",
    machine: `${host.cpuModel}, ${host.cpuCount} logical cores, ${(host.totalMemBytes / 1024 ** 3).toFixed(1)} GiB, ${host.osType} ${host.osRelease}`,
    borgo: raw.environment.capturedAt === PINNED_RUN ? PINNED_BORGO : (raw.environment.repo?.borgoVersion ?? "unknown"),
    engine: raw.results.find((r) => r.app === "borgo")?.manifest.engine ?? "",
    go: raw.environment.versions?.go?.match(/go(\d[\d.]*)/)?.[1] ?? "",
    bun: raw.environment.versions?.bun ?? "",
    node: (raw.environment.versions?.node ?? "").replace(/^v/, ""),
    connections: raw.config?.connections ?? 0,
    seconds: raw.config?.durationSeconds ?? 0,
    memoryConnections: raw.config?.memoryConnections ?? 0,
    passes: raw.config?.passes ?? 1,
    note: raw.environment.note ?? "",
    driftCount,
    comparisons,
    worstDrift,
    scenarios,
  };
}

/** content.ts's schema for a run: the whole file in, the figures the pages draw out */
export const benchRun: StandardSchemaV1<unknown, Bench> = {
  "~standard": {
    version: 1,
    vendor: "site",
    validate(value) {
      const run = value as RawRun;
      if (!run?.environment?.host || !Array.isArray(run.results)) return { issues: [{ message: "not a run of bench/run.ts: no environment.host or results" }] };
      const bench = reduce(run);
      if (bench.scenarios.length === 0) return { issues: [{ message: "a run with no scenario measured" }] };
      const { driftCount, comparisons, worstDrift } = bench;
      if (
        bench.capturedAt === PINNED_RUN &&
        (driftCount !== 11 || comparisons !== 27 || worstDrift.app !== "astro" || worstDrift.scenario !== "ssr-page" || worstDrift.percent !== 7.6)
      ) {
        return { issues: [{ message: `drift figures differ from the committed report: ${driftCount} of ${comparisons}, worst ${JSON.stringify(worstDrift)}` }] };
      }
      return { value: bench };
    },
  },
};

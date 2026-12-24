// What packages add, as data: the block `borgo build` prints, for a script -
// `borgo build --json` and `borgo routes --json` carry it under `packages`.
// Read from what the build wrote down (.borgo/packages.json, and
// .borgo/api-packages.json for the Go half): nothing here imports
// packages.ts or runs a line of a package.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONVENTIONS, terminalSafe, type Convention } from "./packages-conventions";

export type PackageReport = {
  name: string;
  // false: mounted in Go and named by no line of packages.ts
  listed: boolean;
  version?: string;
  // the range of borgo the package says it is for
  borgo?: string;
  mount?: string;
  layout?: "own" | "app";
  pages: Array<{ path: string; file: string }>;
  // the names of the settings it adds to the env schema
  settings: string[];
  // what it adds to the policy, by directive - accepted by the app, or the build had refused
  csp: Record<string, string[]>;
  // its tags in every document's head, as written
  head: Array<Record<string, unknown>>;
  style: boolean;
  // the names of its bundler plugins, which run on client modules alone
  bundler: string[];
  // the collections it adds
  content: string[];
  // the conventions it adds entries to
  adds: Convention[];
  // and, of those, the ones served because of packages alone: the app has no file of its own
  makes: Convention[];
  // under .borgo/packages/<name>/
  types: string[];
  admin: Array<{ label: string; href: string; role?: string }>;
  panels: Array<{ id: string; title: string }>;
  // `borgo <name> <command>`, of both halves
  commands: string[];
  agents: boolean;
  // the Go half, as borgogen read it; null when it has none
  go: {
    module?: string;
    prefix?: string;
    routes: string[];
    exports: string[];
    tables: string[];
    migrations: number;
    jobs: string[];
    crons: string[];
    commands: string[];
    middleware: boolean;
    ready: boolean;
  } | null;
};

const PACKAGE_NAME = /^[a-z][a-z0-9-]*$/;

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// every string of a value a package chose, as a terminal and a log may be shown it
function safe<T>(value: T, depth = 0): T {
  if (typeof value === "string") return terminalSafe(value, 2000) as T;
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((one) => safe(one, depth + 1)) as T;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [terminalSafe(key, 200), safe(one, depth + 1)])) as T;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function goHalf(raw: Record<string, unknown>): NonNullable<PackageReport["go"]> {
  return {
    ...(typeof raw.module === "string" ? { module: raw.module } : {}),
    ...(typeof raw.prefix === "string" ? { prefix: raw.prefix } : {}),
    routes: strings(raw.routes),
    exports: strings(raw.exports),
    tables: strings(raw.tables),
    migrations: typeof raw.migrations === "number" ? raw.migrations : 0,
    jobs: strings(raw.jobs),
    crons: strings(raw.crons),
    commands: strings(raw.commands),
    middleware: raw.middleware === true,
    ready: raw.ready === true,
  };
}

// The packages of the build on record, in list order, the ones mounted in Go
// alone after them. [] when the app has none, or was never built
export function packagesData(appDir = process.cwd()): PackageReport[] {
  const file = record(readJson(join(appDir, ".borgo/packages.json")));
  const listed = (file.version === 1 && Array.isArray(file.packages) ? file.packages : []).map(record).filter((pkg) => typeof pkg.name === "string");
  const goFile = readJson(join(appDir, ".borgo/api-packages.json"));
  const go = (Array.isArray(goFile) ? goFile : []).map(record).filter((pkg) => typeof pkg.name === "string");
  const out: PackageReport[] = [];
  for (const pkg of listed) {
    const half = go.find((one) => one.name === pkg.name);
    const adds = CONVENTIONS.filter((key) => pkg[key] === true);
    out.push({
      name: pkg.name as string,
      listed: true,
      ...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
      ...(typeof pkg.borgo === "string" ? { borgo: pkg.borgo } : {}),
      ...(typeof pkg.mount === "string" ? { mount: pkg.mount } : {}),
      ...(pkg.layout === "own" || pkg.layout === "app" ? { layout: pkg.layout } : {}),
      pages: (Array.isArray(pkg.pages) ? pkg.pages : []).map(record).map((page) => ({ path: String(page.path ?? ""), file: String(page.file ?? "") })),
      settings: Object.keys(record(pkg.settings)),
      csp: Object.fromEntries(Object.entries(record(pkg.csp)).map(([directive, sources]) => [directive, strings(sources)])),
      head: (Array.isArray(pkg.head) ? pkg.head : []).map(record),
      style: pkg.style === true,
      bundler: strings(pkg.bundler),
      content: strings(pkg.content),
      adds,
      makes: adds.filter((key) => !existsSync(join(appDir, `${key}.ts`))),
      types: strings(pkg.types),
      admin: (Array.isArray(pkg.admin) ? pkg.admin : []).map(record).map((entry) => ({ label: String(entry.label ?? ""), href: String(entry.href ?? ""), ...(typeof entry.role === "string" ? { role: entry.role } : {}) })),
      panels: (Array.isArray(pkg.panels) ? pkg.panels : []).map(record).map((panel) => ({ id: String(panel.id ?? ""), title: String(panel.title ?? "") })),
      commands: [...new Set([...strings(pkg.commands), ...strings(half?.commands)])],
      agents: pkg.agents === true,
      go: half ? goHalf(half) : null,
    });
  }
  for (const half of go) {
    if (listed.some((pkg) => pkg.name === half.name)) continue;
    const mounted = goHalf(half);
    out.push({ name: half.name as string, listed: false, pages: [], settings: [], csp: {}, head: [], style: false, bundler: [], content: [], adds: [], makes: [], types: [], admin: [], panels: [], commands: mounted.commands, agents: false, go: mounted });
  }
  return safe(out);
}

// The names `borgo <name> <command>` may be asked by: the packages the last
// build wrote down, read as data. A word that is none of them runs no code
// of any package - `borgo help`, a typo, a command of another borgo
export function recordedPackageNames(appDir = process.cwd()): string[] {
  const file = record(readJson(join(appDir, ".borgo/packages.json")));
  const goFile = readJson(join(appDir, ".borgo/api-packages.json"));
  const names = [...(file.version === 1 && Array.isArray(file.packages) ? file.packages : []), ...(Array.isArray(goFile) ? goFile : [])].map((pkg) => record(pkg).name);
  return [...new Set(names.filter((name): name is string => typeof name === "string" && PACKAGE_NAME.test(name)))];
}

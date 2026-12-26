import { errorCodeOf } from "./errors";
import type { PackageReport } from "./packages-report";
// What `borgo build --json` prints: one object on stdout, in place of the
// table. A build that fails prints one too, and exits 1 as it always did.
// The shape is documented in docs/dev-experience.md and carries a version:
// a key is added without moving it, and one that goes or changes meaning moves it.
export const BUILD_REPORT_VERSION = 1;

export type BuiltAsset = {
  // from the app's root: public/assets/client-9f8e7d6c.js
  file: string;
  // "entry": the client entry, with the runtime and react. "chunk": a page's
  // code or one several share. "client-entry": an entry of client/, and
  // "client-chunk" what one imports. "stylesheet", "font"
  kind: "entry" | "chunk" | "client-entry" | "client-chunk" | "stylesheet" | "font";
  bytes: number;
  gzip: number;
  // a font the document preloads
  preloaded?: true;
};

export type BuildReport = {
  version: typeof BUILD_REPORT_VERSION;
  ok: true;
  durationMs: number;
  assets: BuiltAsset[];
  // the Go front
  binary: { file: string; bytes: number };
  // (2.0) what each package adds to this build: the block the table prints,
  // as data. [] in an app without packages
  packages: PackageReport[];
};

// the step that stopped the build: "toolchain" (no go on PATH), "codegen"
// (borgogen, or the go env package), "bundle" (the pages, the client entries,
// the stylesheet - everything `public/assets` is made of), "go" (go build)
export type BuildStep = "toolchain" | "codegen" | "bundle" | "go";

// `code`: the BORGO_E#### of a failure borgo names (docs/errors.md)
export type BuildFailure = { version: typeof BUILD_REPORT_VERSION; ok: false; step: BuildStep; error: string; code?: string };

type Output = { path: string; kind: string; size: number };

export type BuildReportInput = {
  assets: readonly Output[];
  clientAssets: readonly Output[];
  // the emitted names, under public/assets
  stylesheet?: string;
  fonts: readonly string[];
  preloaded: readonly string[];
  binary: { file: string; bytes: number };
  durationMs: number;
  packages?: readonly PackageReport[];
  // a file from the app's root: its bytes, and gzipped; null when it is not there
  size: (file: string) => { bytes: number; gzip: number } | null;
};

// the path a build output has from the app's root, whatever the bundler called it
export const assetFile = (path: string) => path.replaceAll("\\", "/").replace(/^.*?(public\/assets\/)/, "$1");

// entries first, then by size: the order of the table
const bySize = (a: Output, b: Output) => (a.kind === b.kind ? b.size - a.size : a.kind === "entry-point" ? -1 : 1);

export function builtAssets(input: Omit<BuildReportInput, "binary" | "durationMs">): BuiltAsset[] {
  const rows: BuiltAsset[] = [];
  const add = (file: string, kind: BuiltAsset["kind"], preloaded = false) => {
    const s = input.size(file);
    if (s) rows.push({ file, kind, bytes: s.bytes, gzip: s.gzip, ...(preloaded ? { preloaded: true as const } : {}) });
  };
  for (const asset of [...input.assets].sort(bySize)) add(assetFile(asset.path), asset.kind === "entry-point" ? "entry" : "chunk");
  for (const asset of [...input.clientAssets].sort(bySize)) add(assetFile(asset.path), asset.kind === "entry-point" ? "client-entry" : "client-chunk");
  if (input.stylesheet) add(`public/assets/${input.stylesheet}`, "stylesheet");
  for (const name of input.fonts) add(`public/assets/${name}`, name.endsWith(".css") ? "stylesheet" : "font", input.preloaded.includes(name));
  return rows;
}

export function buildReport(input: BuildReportInput): BuildReport {
  return { version: BUILD_REPORT_VERSION, ok: true, durationMs: Math.round(input.durationMs), assets: builtAssets(input), binary: input.binary, packages: [...(input.packages ?? [])] };
}

export function buildFailure(step: BuildStep, error: unknown): BuildFailure {
  const code = errorCodeOf(error) ?? (typeof error === "string" ? /\bBORGO_E\d{4}\b/.exec(error)?.[0] : undefined);
  return { version: BUILD_REPORT_VERSION, ok: false, step, error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) };
}

// The files of the builds before this one, for the tabs that are still open on
// them. public/assets holds what each build wrote, and a build takes away what
// the last one wrote and it did not. A server that is running answers from the
// last one until it is reloaded or restarted, and a tab opened before that
// goes on asking for its files after: so what a server has served stays, for
// one generation, and what was built and never served does not.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const INVENTORY = ".borgo/build-output.json";
// written by borgo start, at its boot and at a reload: the build it serves,
// and the one it served before that
const SERVED = ".borgo/served.json";

const isFiles = (v: unknown): v is string[] => Array.isArray(v) && v.every((f) => typeof f === "string");
function read(path: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// the build that is on disk, "" for none
export function readBuildId(path = INVENTORY): string {
  const { build } = read(path);
  return typeof build === "string" ? build : "";
}

export type Generations = Record<string, string[]>;

// the generations that are on record beside the build itself
function onRecord(path = INVENTORY): Generations {
  const { kept } = read(path);
  return Object.fromEntries(Object.entries(kept && typeof kept === "object" ? kept : {}).filter(([, files]) => isFiles(files))) as Generations;
}

// every file of borgo's in public/assets: the build's, and those of the
// generations kept beside it. null without a record, as readBuildInventory
export function recordedFiles(path = INVENTORY): string[] | null {
  const { files } = read(path);
  return isFiles(files) ? [...new Set([...files, ...Object.values(onRecord(path)).flat()])] : null;
}

// what the next build leaves where it is: of the builds on record, the one
// that is served and the one before it
export function generationsToKeep(path = INVENTORY, served = SERVED): Generations {
  const { build, files } = read(path);
  const all = onRecord(path);
  if (typeof build === "string" && isFiles(files)) all[build] = files;
  const { build: now, before } = read(served);
  return Object.fromEntries(Object.entries(all).filter(([id]) => id === now || id === before));
}

export function markServed(build: string, served = SERVED): void {
  const { build: last, before } = read(served);
  if (!build || last === build) return;
  mkdirSync(".borgo", { recursive: true });
  // whole or not at all: read half, it would name nothing to keep
  writeFileSync(`${served}.tmp`, JSON.stringify({ build, before: last ?? before ?? "" }) + "\n");
  renameSync(`${served}.tmp`, served);
}

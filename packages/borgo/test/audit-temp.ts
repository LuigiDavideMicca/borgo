// Where the audit tests keep their fixtures: ONE folder for a run of a test
// file, removed when the file ends. A run that was killed leaves that one
// folder, and the next run of any of these files removes the ones older than
// an hour.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEMP_PREFIX = "borgo-audit-t-";
const HOUR = 60 * 60 * 1000;

/** Removes what killed runs left: the folders of this prefix not touched for an hour. */
export function sweepTemp(base: string = tmpdir(), now: number = Date.now()): string[] {
  const gone: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(base);
  } catch {}
  for (const name of names) {
    if (!name.startsWith(TEMP_PREFIX)) continue;
    const full = join(base, name);
    try {
      if (now - statSync(full).mtimeMs < HOUR) continue;
      rmSync(full, { recursive: true, force: true });
      gone.push(name);
    } catch {}
  }
  return gone;
}

/** The one folder of this run of a test file, and a new folder inside it for each fixture. */
export function tempParent(file: string, base: string = tmpdir()): { parent: string; dir: (name?: string) => string; remove: () => void } {
  sweepTemp(base);
  const parent = mkdtempSync(join(base, `${TEMP_PREFIX}${file}-`));
  let n = 0;
  return {
    parent,
    dir: (name = "f") => {
      const made = join(parent, `${name}-${n++}`);
      mkdirSync(made);
      return made;
    },
    remove: () => rmSync(parent, { recursive: true, force: true }),
  };
}

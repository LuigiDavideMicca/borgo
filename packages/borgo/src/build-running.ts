// That a borgo build is at work here, from its first line to its last: the
// pages are on record before the Go binary is in its place, and in between
// the two are of two builds. One mark for each build, because two may run at
// once; reload.go reads the same folder.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isReused, parentGone, processStart, readParent, selfStart } from "./parent-watch";

const MARKS = ".borgo/build-running";

// a folder that cannot be read is no licence to go on
export function aBuildRuns(): boolean {
  try {
    return readdirSync(MARKS).length > 0;
  } catch (error) {
    return (error as { code?: string }).code !== "ENOENT";
  }
}

function abandoned(name: string): boolean {
  const pid = Number(/^(\d+)-[0-9a-f-]{36}$/.exec(name)?.[1]);
  if (!pid) return false;
  if (parentGone(pid, readParent(pid, false))) return true;
  try {
    return isReused(pid, JSON.parse(readFileSync(join(MARKS, name), "utf8")), processStart);
  } catch {
    return false;
  }
}

// what it returns is for a build that came to its end. A build takes its own
// mark away, and those of builds that were dead before it began, since all of
// theirs has been written over. One that was killed beside it is another
// matter: what it left may be newer, and the next build answers for it
export function markRunning(): () => void {
  mkdirSync(MARKS, { recursive: true });
  const over = readdirSync(MARKS).filter(abandoned);
  const own = `${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(join(MARKS, own), JSON.stringify(selfStart()), { flag: "wx" });
  return () => {
    for (const name of [own, ...over]) rmSync(join(MARKS, name), { force: true });
  };
}

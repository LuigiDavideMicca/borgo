// The two halves of an app are of one major. To Go borgo 1.x and 2.x are two modules, and an app whose go.mod was left
// on the other one builds, with the borgogen of that one, and starts: nothing in it can say so. So this half does.
// What names no borgo is not judged: a workspace needs no line for it, and a replace keeps the path it replaces.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BorgoError } from "./errors";
import { BORGO_GO_MODULE, majorSuffix } from "./upgrade";

const FIX = "`bunx borgo upgrade --write`, then `go mod tidy`";
const escaped = BORGO_GO_MODULE.replaceAll(".", "\\.");
// a line of go.mod that gives a borgo a version: not a comment, a tool or a replace, and not a module beside it
const REQUIRED = new RegExp(`^[ \\t]*(?:require[ \\t]+)?"?(${escaped}(?:/v\\d+)?)"?[ \\t]+v\\d`, "gm");
// the lines Go writes into every binary it builds, one for each module in it
const BUILT = new RegExp(`dep\\t(${escaped}(?:/v\\d+)?)\\t`, "g");

const own = (): string => (JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string }).version;

// the borgo of another major that is named where this one is not: null where this one is there, or none is
export function otherMajor(text: string, version = own(), lines = REQUIRED): string | null {
  const named = [...text.matchAll(lines)].map((m) => m[1]!);
  return named.length && !named.includes(BORGO_GO_MODULE + majorSuffix(version)) ? named[0]! : null;
}

const goesWith = (version: string) => `borgo-framework ${version} goes with ${BORGO_GO_MODULE}${majorSuffix(version)}`;

// before anything is generated or built
export function refuseOtherMajor(root = process.cwd(), version = own()): void {
  let mod: string;
  try {
    mod = readFileSync(join(root, "go.mod"), "utf8");
  } catch {
    return;
  }
  const other = otherMajor(mod, version);
  if (other) throw new BorgoError("BORGO_E1006", `go.mod requires ${other}, and ${goesWith(version)}: the two halves of the app are of two majors. Run ${FIX} [BORGO_E1006]`);
}

// before a binary is started: the npm half may have been moved since it was built, and go.mod may not be deployed.
// null: nothing to say
export function binaryOfOtherMajor(bin: string, version = own()): string | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(bin);
  } catch {
    return null;
  }
  // found as bytes, since the whole of it as text would be tens of megabytes at every start; the lines stand together
  // and in the order of their names
  const at = bytes.indexOf(`dep\t${BORGO_GO_MODULE}`);
  const other = at === -1 ? null : otherMajor(bytes.toString("latin1", at, at + 4096), version, BUILT);
  return other && `${bin} was built with ${other}, and ${goesWith(version)}: the two halves of the app are of two majors. Run ${FIX}, then \`borgo build\` [BORGO_E1006]`;
}

// The two halves of an app are of one major. To Go borgo 1.x and 2.x are two modules, and an app whose go.mod was left
// on the other one builds, with the borgogen of that one, and starts: nothing in it can say so. So this half does.
// An app that is right is never refused, above all at its start: where there is a doubt, nothing is said.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BorgoError } from "./errors";
import { BORGO_GO_MODULE } from "./upgrade";

const FIX = "`bunx borgo upgrade --write`, then `go mod tidy`";
const OURS = new RegExp(`^${BORGO_GO_MODULE.replaceAll(".", "\\.")}(?:/v\\d+)?$`);

const own = (): string => (JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string }).version;

// the path of the borgo this version goes with; null for a version that says nothing: one that is no version, and the
// 0.0.0 of a snapshot or of a checkout
function pathOf(version: string): string | null {
  const major = /^v?(\d+)\.\d+\.\d+(?:[-+][\w.+-]*)?$/.exec(version)?.[1];
  return !major || major === "0" ? null : BORGO_GO_MODULE + (Number(major) >= 2 ? `/v${major}` : "");
}

// the one of `named` that stands where this major's own should: null where that one is there, or none is
const strangerOf = (named: readonly string[], version: string): string | null => {
  const mine = pathOf(version);
  return mine === null || named.includes(mine) ? null : (named.find((one) => OURS.test(one)) ?? null);
};

type Mod = { required: string[]; indirect: Set<string>; replaced: Set<string> };
// go.mod's require and replace, line by line, in blocks and out of them. An exclude, a retract, a tool or a comment
// that names a borgo requires none
export function readMod(text: string): Mod {
  const mod: Mod = { required: [], indirect: new Set(), replaced: new Set() };
  let block = "";
  for (const raw of text.split(/\r?\n/)) {
    const [line = "", ...note] = raw.split("//");
    const words = line.replaceAll("(", " ( ").replaceAll(")", " ) ").trim().split(/\s+/).filter(Boolean).map((one) => one.replace(/^(["`])(.*)\1$/, "$2"));
    if (words[0] === ")") block = "";
    else if (words[1] === "(") block = words[0]!;
    else if (words.length) {
      const verb = block || words.shift()!;
      if (verb === "require" && words[1]) {
        mod.required.push(words[0]!);
        if (/^\s*indirect\b/.test(note.join("//"))) mod.indirect.add(words[0]!);
      } else if (verb === "replace" && words[0]) mod.replaced.add(words[0]);
    }
  }
  return mod;
}

// The other borgo that go.mod requires for the app itself. In doubt, nothing: one that a package brought (// indirect),
// which borgogen names where it matters, and one that is replaced, by what cannot be told from here
export function otherMajor(text: string, version = own()): string | null {
  const { required, indirect, replaced } = readMod(text);
  const other = strangerOf(required.filter((one) => one === pathOf(version) || !indirect.has(one)), version);
  return other !== null && replaced.has(other) ? null : other;
}

// a workspace that this folder is in, whose own modules need no line in go.mod
function inWorkspace(root: string): boolean {
  if (process.env.GOWORK === "off") return false;
  if (process.env.GOWORK) return true;
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "go.work"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

const goesWith = (version: string) => `borgo-framework ${version} goes with ${pathOf(version)}`;

// before anything is generated or built
export function refuseOtherMajor(root = process.cwd(), version = own()): void {
  let mod: string;
  try {
    mod = readFileSync(join(root, "go.mod"), "utf8");
  } catch {
    return;
  }
  const other = inWorkspace(root) ? null : otherMajor(mod, version);
  if (other) throw new BorgoError("BORGO_E1006", `go.mod requires ${other}, and ${goesWith(version)}: the two halves of the app are of two majors. Run ${FIX} [BORGO_E1006]`);
}

// What Go wrote of the modules in a binary (runtime/debug.BuildInfo): after a head of 32 bytes that begins at a multiple
// of 16, two strings, each after its length - the version of Go, and the lines, between two marks of 16 bytes. The words
// of the head may stand in the binary's own code as well, so what follows them has to be that; and a program may hold
// another program, with a record of its own, so all of them are read. null: none found, or one that is not understood
const HEAD = Buffer.from("\xff Go buildinf:", "latin1");
export function builtModules(bytes: Buffer, mine: string | null = null): string[] | null {
  let found: string[] | null = null;
  for (let at = bytes.indexOf(HEAD); at !== -1; at = bytes.indexOf(HEAD, at + 1)) {
    if (at % 16 !== 0 || !(bytes[at + 15]! & 2)) continue;
    let from = at + 32;
    const next = (): Buffer => {
      let length = 0;
      for (let shift = 0; shift < 28; shift += 7) {
        const byte = bytes[from++] ?? 0;
        length |= (byte & 127) << shift;
        if (byte < 128) break;
      }
      return bytes.subarray(from, (from += length));
    };
    if (!/^(go|devel)/.test(next().toString("latin1"))) continue;
    const lines = next();
    if (lines.length < 33 || lines[lines.length - 17] !== 10) return null;
    // (one with a `=>` line after it is another one's code, by a path or a fork: as in go.mod, not judged)
    const named = [...lines.toString("utf8", 16, lines.length - 16).matchAll(/^(?:mod|dep)\t([^\t\n]+)\t.*(\n=>)?/gm)].filter((one) => !one[2] || !OURS.test(one[1]!) || one[1] === mine).map((one) => one[1]!);
    found = [...(found ?? []), ...named];
  }
  return found;
}

// before a binary is started: the npm half may have been moved since it was built, and go.mod may not be deployed.
// null: nothing to say
export function binaryOfOtherMajor(bin: string, version = own()): string | null {
  let modules: string[] | null;
  try {
    modules = builtModules(readFileSync(bin), pathOf(version));
  } catch {
    return null;
  }
  const other = modules && strangerOf(modules, version);
  return other && `${bin} was built with ${other}, and ${goesWith(version)}: the two halves of the app are of two majors. Run ${FIX}, then \`borgo build\` [BORGO_E1006]`;
}

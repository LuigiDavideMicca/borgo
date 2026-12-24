// The folder a package says is its own: `root` in its record,
// new URL(".", import.meta.url). It is what "the package's own files" means
// wherever a line is drawn - the files a bundler plugin of the package may
// compile besides its declared kinds, the folder its pages, its notes, its
// collections and its dev panels must be in. It is declared, never guessed:
// not from the call stack, not from a package.json nearby, not from a name.
//
// Paths are compared as the disk has them - links and junctions followed -
// and by segments, never as text: /x/kit2 is not inside /x/kit. On Windows,
// where the disk does not tell A from a, neither does the comparison.
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });
const HOW = `root: new URL(".", import.meta.url)`;

export type Rooted = { name: string; root?: string | URL };

const fold = (path: string): string => (process.platform === "win32" ? path.toLowerCase() : path);
const segments = (path: string): string[] => fold(path).split(sep).filter(Boolean);
export const realOf = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};
// both as the disk has them: `inner` is `outer` or below it
export function holds(outer: string, inner: string): boolean {
  const a = segments(outer);
  const b = segments(inner);
  return a.length <= b.length && a.every((part, i) => b[i] === part);
}
const named = (root: string | URL): string => (root instanceof URL ? fileURLToPath(root) : /^file:/.test(root) ? fileURLToPath(root) : resolve(root));

// the root of a record as the disk has it, or null for a record that
// declares none. Refused: one that is not a folder that is there, the app's
// own folder or one above it, a node_modules folder
export function packageRoot(pkg: Rooted, appDir = process.cwd()): string | null {
  if (pkg.root === undefined || pkg.root === null) return null;
  const at = `package ${pkg.name}: root`;
  let said: string;
  try {
    if (typeof pkg.root !== "string" && !(pkg.root instanceof URL)) throw new Error("not a path");
    said = named(pkg.root);
  } catch {
    throw refused("BORGO_E9022", `${at} is the package's own folder, as a path or a file: URL - ${HOW}`);
  }
  if (!existsSync(said) || !statSync(said).isDirectory()) throw refused("BORGO_E9022", `${at} is ${said}, which is not a folder that is there - ${HOW}`);
  const root = realOf(said);
  const linked = fold(root) === fold(said) ? "" : `, a link to ${root}`;
  const app = realOf(appDir);
  if (holds(root, app)) {
    throw refused("BORGO_E9022", `${at} is ${said}${linked}, which is the app's own folder or one above it: a package's root holds the package's files and nothing of the app's - ${HOW}, in a file of the package`);
  }
  if (fold(basename(root)) === "node_modules") throw refused("BORGO_E9022", `${at} is ${said}${linked}, a node_modules folder: every package installed there would be this one's own - name the package's folder`);
  return root;
}

// What a record names of its own files, each inside its root. A record that
// names any and declares no root is refused: there is nothing to hold them to
export function checkRoots(
  list: ReadonlyArray<Rooted & { pages?: { dir: string | URL }; agents?: string | URL; content?: unknown; dev?: { panels?: readonly unknown[] } }>,
  appDir = process.cwd(),
): Map<string, string> {
  const roots = new Map<string, string>();
  for (const pkg of list) {
    const root = packageRoot(pkg, appDir);
    const files: Array<[string, string | URL]> = [];
    if (pkg.pages?.dir !== undefined) files.push(["pages.dir", pkg.pages.dir]);
    if (pkg.agents !== undefined) files.push(["agents", pkg.agents]);
    const more = [...(pkg.content && Object.keys(pkg.content as object).length ? ["content"] : []), ...(pkg.dev?.panels?.length ? ["dev.panels"] : [])];
    if (!root) {
      const needs = [...files.map(([field]) => field), ...more];
      if (needs.length) {
        throw refused(
          "BORGO_E9022",
          `package ${pkg.name} names files of its own (${needs.join(", ")}) and does not say which folder is its own: the record of a package with files declares its root - ${HOW}, in a file at the top of the package - and everything it names is inside it`,
        );
      }
      continue;
    }
    for (const [other, taken] of roots) {
      if (holds(taken, root) || holds(root, taken)) {
        throw refused(
          "BORGO_E9022",
          `package ${pkg.name}: root is ${root}, and the root of package ${other} is ${taken}: ${fold(taken) === fold(root) ? "one folder is one package's" : "one is inside the other"}, so the files of one would be the other's own - each package's root is a folder of its own`,
        );
      }
    }
    roots.set(pkg.name, root);
    for (const [field, value] of files) {
      let said: string;
      try {
        said = named(value);
      } catch {
        continue; // not a path: refused where the field is read
      }
      const file = realOf(said);
      if (!holds(root, file) || fold(file) === fold(root)) {
        throw refused("BORGO_E9022", `package ${pkg.name}: ${field} is ${said}${fold(file) === fold(said) ? "" : `, a link to ${file}`}, outside the package's root ${root}: what a package names of its files is inside the folder it declared as its own`);
      }
    }
  }
  return roots;
}

// `file`, as the disk has it, is inside the root of `pkg` and is not the root itself
export function inRoot(pkg: Rooted, file: string, appDir = process.cwd()): boolean {
  const root = packageRoot(pkg, appDir);
  if (!root) return false;
  const at = realOf(file);
  return holds(root, at) && fold(at) !== fold(root);
}

// the root as the lock writes it: from the app's folder, links followed, with
// / - the same on every machine that has the app laid out the same way. A
// root that cannot be read is written as it was said; the build refuses it
export function rootText(pkg: Rooted, appDir = process.cwd()): string | undefined {
  if (pkg.root === undefined || pkg.root === null) return undefined;
  try {
    const rel = relative(realOf(appDir), realOf(named(pkg.root as string | URL)));
    return isAbsolute(rel) ? rel.replaceAll("\\", "/") : rel.replaceAll("\\", "/") || ".";
  } catch {
    return String(pkg.root);
  }
}

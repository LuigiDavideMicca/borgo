// The packages of an app that come with a react of their own. What a renderer
// of that copy draws says nothing to the one borgo follows (react-contexts.ts):
// a copy loaded before borgo starts is found in the process, one loaded later
// is not, so it is looked for where packages are installed. A package that has
// react inside its own file cannot be seen from outside.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Manifest = Partial<Record<"dependencies" | "optionalDependencies" | "peerDependencies", Record<string, string>>>;
const manifest = (dir: string): Manifest => {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest | null) ?? {};
  } catch {
    return {};
  }
};
// (no app has so many: what stops a folder that is made to go on)
const MOST = 10_000;
// nor names so many that are not there, each looked for up to the root of the disk
const MISSING = 2_000;

/**
 * The packages an app depends on, and those they do, that import a react other
 * than the app's. Each is found as node finds it, from the folder of who asks
 * up to the root of the disk, so a workspace that keeps its packages at its
 * top is read too, and no folder is listed.
 */
export function reactCopies(app: string): string[] {
  const at = new Map<string, string | null>();
  const find = (from: string, name: string): string | null => {
    const place = join(from, "node_modules", name);
    let found = at.get(place);
    if (found === undefined) {
      try {
        found = realpathSync(place);
      } catch {
        found = dirname(from) === from ? null : find(dirname(from), name);
      }
      at.set(place, found);
    }
    return found;
  };
  const top = resolve(app);
  const own = find(top, "react");
  if (!own) return [];
  const others = new Set<string>();
  const looked = new Set([top, own]);
  const next: [dir: string, name: string][] = [[top, ""]];
  let missing = 0;
  for (const [dir, name] of next) {
    const { dependencies, optionalDependencies, peerDependencies } = manifest(dir);
    for (const one of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      const given = find(dir, one);
      if (!given && ++missing > MISSING) return [...others].sort();
      if (one === "react" && given && given !== own) others.add(name);
      if (one === "react" || !given || looked.has(given) || looked.size > MOST) continue;
      looked.add(given);
      next.push([given, one]);
    }
  }
  return [...others].sort();
}

export const copiesSaid = (whose: string[]): string =>
  `${whose.slice(0, 5).join(", ")}${whose.length > 5 ? ` and ${whose.length - 5} more` : ""} ${whose.length === 1 ? "has" : "have"} a react of their own: in what it draws, borgo cannot tell whose page it is, and a question about the visitor may be answered with another's`;

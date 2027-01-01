// `borgo dev` in a monorepo: the packages of the workspace an app imports are
// linked into node_modules and written by the same hands as the app, so a save
// in one is a save of the app's source. Everything else in node_modules is
// installed, and does not change under a running session.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// borgo's own, linked in its repository: the session runs on the copy it
// started with, and a new render service beside an old `borgo dev` is neither
const OWN = new Set(["borgo-framework"]);

const dependenciesOf = (dir: string): string[] => {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
  } catch {
    return [];
  }
};

// the folder a name leads to from here, links followed: this one's
// node_modules, then the ones above it
export function folderOf(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, "node_modules", name);
    if (existsSync(at)) {
      try {
        return realpathSync(at);
      } catch {
        return null;
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

// relative to the app, with forward slashes, in order
export function linkedPackages(app: string): string[] {
  if (!existsSync(app)) return [];
  const root = realpathSync(app);
  const found = new Set<string>();
  const visit = (dir: string) => {
    for (const name of dependenciesOf(dir)) {
      if (OWN.has(name)) continue;
      const folder = folderOf(name, dir);
      if (folder === null || folder === root || found.has(folder) || folder.split(/[\\/]/).includes("node_modules")) continue;
      found.add(folder);
      visit(folder);
    }
  };
  visit(root);
  // one inside the app is the app's own watcher's; on another drive there is no relative path to it.
  // One that holds the app - the workspace's root, taken as a package - holds what its builds write
  // too: watched, every build would be the save that asks for the next
  return [...found]
    .filter((folder) => /^\.\.(?:[\\/]|$)|^[A-Za-z]:/.test(relative(folder, root)))
    .map((folder) => relative(root, folder).replaceAll("\\", "/"))
    .filter((path) => path.startsWith("../"))
    .sort();
}

export function isPackageSource(file: string): boolean {
  const parts = file.replaceAll("\\", "/").split("/");
  if (parts.some((part) => part.startsWith(".") || part === "node_modules" || part === "coverage")) return false;
  // the bundle of another borgo app, written by its own session
  if (parts.some((part, at) => part === "public" && parts[at + 1] === "assets")) return false;
  return /\.(?:[cm]?[jt]sx?|json|css|scss|sass|svg|md)$/i.test(parts.at(-1)!);
}

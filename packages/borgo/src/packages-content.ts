// The collections packages supply (packages.ts), through the pipeline of
// content.ts: a package declares a collection the way the app does - a folder
// of Markdown or of data, a schema, an address - from a folder of its own,
// and the build compiles it with the app's in one pass. So a package's entry
// is rendered, checked, addressed, searched and referenced like any other.
// A collection is named for its package and is never merged into another.
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readAppModule } from "./app-module";
import type { CollectionConfig, ContentConfig } from "./content";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });
const posix = (path: string) => path.replaceAll("\\", "/");
const within = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// what the build needs of a record to compile its collections: its name and
// each collection as declared, the folder still as the package wrote it
export type DeclaredCollections = ReadonlyArray<{ name: string; content?: Readonly<Record<string, unknown>> }>;

const pathOf = (value: unknown): string | null => {
  if (value instanceof URL) return value.protocol === "file:" ? fileURLToPath(value) : null;
  if (typeof value !== "string" || value === "") return null;
  if (/^file:/.test(value)) return fileURLToPath(value);
  return isAbsolute(value) ? value : null;
};

// the folder a package is: the nearest one above `path` that has a package.json
export function packageRootOf(path: string): string | null {
  for (let at = path; ; at = dirname(at)) {
    if (existsSync(join(at, "package.json"))) return at;
    if (dirname(at) === at) return null;
  }
}

// Every collection of every package as content.ts would write it: the folder
// from the app root, with /. Refused: a name that is not the package's, a
// folder that is not an absolute path or a file: URL, one that is a link or
// reaches through one, one outside the package's own folder, and one that is
// the app's
export function packageCollections(list: DeclaredCollections, appDir = process.cwd()): Record<string, CollectionConfig> {
  const out: Record<string, CollectionConfig> = {};
  const app = realpathSync.native(appDir);
  for (const pkg of list) {
    for (const [collection, declared] of Object.entries(pkg.content ?? {})) {
      const at = `package ${pkg.name}: content.${collection}`;
      if (!/^[a-z][a-z0-9-]*$/.test(collection) || (collection !== pkg.name && !collection.startsWith(`${pkg.name}-`))) {
        throw refused("BORGO_E8008", `${at} is not a name of this package - its collections are "${pkg.name}" or start with "${pkg.name}-"`);
      }
      if (!declared || typeof declared !== "object" || Array.isArray(declared)) throw refused("BORGO_E8008", `${at} is a collection as content.ts writes one, { dir: new URL("./content/notes", import.meta.url) }`);
      const col = declared as Record<string, unknown>;
      const key = col.file !== undefined ? "file" : "dir";
      if (col.dir !== undefined && col.file !== undefined) throw refused("BORGO_E8008", `${at} has a dir and a file - a collection is a folder or one file`);
      const written = pathOf(col[key]);
      if (!written) throw refused("BORGO_E8008", `${at}.${key} is a folder of the package, as an absolute path or a file: URL - new URL("./content/notes", import.meta.url)`);
      const said = resolve(written);
      if (!existsSync(said)) throw refused("BORGO_E8008", `${at}.${key} is ${said}, which is not there`);
      if (lstatSync(said).isSymbolicLink()) throw refused("BORGO_E8008", `${at}.${key} is ${said}, a link: what it points at would be published under the package's name - name the folder itself`);
      if (key === "dir" ? !statSync(said).isDirectory() : !statSync(said).isFile()) throw refused("BORGO_E8008", `${at}.${key} is ${said}, which is not a ${key === "dir" ? "folder" : "file"}`);
      const real = realpathSync.native(said);
      const root = packageRootOf(key === "dir" ? real : dirname(real));
      // the folder the package's own package.json is in holds it, links
      // resolved: a path that climbs out of the package, or reaches out of it
      // through a link, names files that are not the package's
      const declaredRoot = packageRootOf(key === "dir" ? said : dirname(said));
      if (!root || !declaredRoot || !within(realpathSync.native(declaredRoot), real)) {
        throw refused("BORGO_E8008", `${at}.${key} is ${said}, which is outside the package's own folder${declaredRoot ? ` ${declaredRoot}` : ""}: a package publishes its own files alone`);
      }
      if (root === app || within(root, app)) throw refused("BORGO_E8008", `${at}.${key} is ${said}, a folder of the app itself: a package's collection is made of the package's files`);
      const fromApp = posix(relative(app, real));
      if (isAbsolute(fromApp) || /^[A-Za-z]:/.test(fromApp)) throw refused("BORGO_E8008", `${at}.${key} is ${said}, on another drive than the app`);
      out[collection] = { ...(col as CollectionConfig), dir: undefined, file: undefined, [key]: fromApp } as CollectionConfig;
      if (out[collection]!.dir === undefined) delete (out[collection] as Record<string, unknown>).dir;
      if (out[collection]!.file === undefined) delete (out[collection] as Record<string, unknown>).file;
    }
  }
  return out;
}

// content.ts's collections and the packages', as one config. A name both
// have is refused: a package's collection is its own
export function withPackageCollections(app: ContentConfig | null, packages: Record<string, CollectionConfig>): ContentConfig | null {
  const names = Object.keys(packages);
  if (!names.length) return app;
  for (const name of names) {
    if (app && Object.hasOwn(app.collections, name)) {
      throw refused("BORGO_E8008", `the collection ${name} is content.ts's and a package's: a package's collection is its own, and never merged into another - rename the app's`);
    }
  }
  return { collections: { ...(app?.collections ?? {}), ...packages } };
}

// what the build reads of packages.ts before the images are made: the folders
// alone, in a process of its own - the schemas are code and stay there
const PICK =
  "(Array.isArray(m.default) ? m.default : []).map((p) => ({ name: p.name, content: Object.fromEntries(Object.entries(p.content ?? {}).map(([k, v]) => " +
  "[k, v && typeof v === 'object' ? { ...(v.dir !== undefined ? { dir: String(v.dir) } : {}), ...(v.file !== undefined ? { file: String(v.file) } : {}), exclude: v.exclude, kind: v.kind } : v])) }))";

export async function readPackageContentFolders(dir = process.cwd()): Promise<Record<string, CollectionConfig>> {
  const read = await readAppModule(dir, "packages.ts", PICK);
  return read ? packageCollections((read.value ?? []) as DeclaredCollections, dir) : {};
}

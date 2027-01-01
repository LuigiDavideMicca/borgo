// packages.ts at build: read in the process that builds - its transforms are
// functions - checked against this borgo and against what the app accepted,
// and turned into what the rest of the build takes: page files for the route
// table, a chain of style transforms, bundler plugins for the client graph,
// generated files under .borgo/, and the lines the build prints so that what
// a package adds is read before it is shipped.
import { createdConventionLines, terminalSafe } from "./packages-conventions";
import { isBorgoTailwind } from "./tailwind";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Glob } from "bun";
import { c, g, version as BORGO_VERSION } from "./colors";
import type { ClientPlugin } from "./client-config";
import type { Csp } from "./csp";
import type { EnvSpec } from "./env";
import {
  BORGO_COMPILED,
  cspLiteral,
  headTagHtml,
  inRange,
  readPackagesValue,
  resolveHead,
  UNSEEN,
  type PackageChoices,
  type Packages,
  type PackageAdminEntry,
  type PackageHeadTag,
  type PackageRecord,
} from "./packages";
import { checkRoots, inRoot, packageRoot } from "./packages-root";
import { filePathToPattern, isRouteGroup, isSlotFolder } from "./router";

export const PACKAGES_FILE = "packages.ts";
export const PACKAGES_SUMMARY = ".borgo/packages.json";
export const PACKAGES_ADMIN = ".borgo/admin.gen.ts";
export const PACKAGES_TYPES_DIR = ".borgo/packages";
export const PACKAGES_PANELS = ".borgo/dev-panels.json";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// packages.ts, imported here: null when the app has none. A dev edit to it
// restarts the render service, which builds with a fresh module graph
export async function readPackages(dir = process.cwd()): Promise<Packages | null> {
  const file = join(dir, PACKAGES_FILE);
  if (!existsSync(file)) return null;
  let module: Record<string, unknown>;
  try {
    // by its time of writing: a second build in one process - a test, a dev
    // rebuild that did not restart - reads the file as it now is
    module = (await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`)) as Record<string, unknown>;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code && /^BORGO_E/.test(String((error as { code?: unknown }).code))) throw error;
    throw refused("BORGO_E9001", `${PACKAGES_FILE} did not load: ${error instanceof Error ? error.message : String(error)}`);
  }
  // read as data and checked again, entry by entry: nothing here trusts a
  // mark the value carries
  const list = readPackagesValue(module.default);
  if (!list) {
    throw refused("BORGO_E9001", `${PACKAGES_FILE} must export default definePackages([...]) from "borgo-framework": the list of the app's packages, in the order they apply`);
  }
  return list;
}

// The first borgo that has packages. The tree that becomes 2.0 carries the
// version of the last 1.x release until the release tool writes the new one:
// for a package's range it is already 2.0.0, so a package written for
// "^2.0.0" builds here, and one written for "^1.7.0" - which had no packages
// - does not. From 2.0.0 on the version is what it says
export const PACKAGES_SINCE = "2.0.0";
export function contractVersion(borgo = BORGO_VERSION): string {
  const major = Number(/^v?(\d+)\./.exec(borgo)?.[1] ?? Number.NaN);
  return major < Number(PACKAGES_SINCE.split(".")[0]) ? PACKAGES_SINCE : borgo;
}

// why a package does not fit this borgo, or null. Closed when it cannot be
// told: a version or a range that cannot be read is a refusal
export function rangeRefusal(pkg: Pick<PackageRecord, "name" | "borgo" | "version">, borgo = BORGO_VERSION): string | null {
  if (inRange(contractVersion(borgo), pkg.borgo) === true) return null;
  return (
    `package ${pkg.name}${pkg.version ? ` ${pkg.version}` : ""} is built for borgo ${pkg.borgo}, and this is borgo ${borgo}: ` +
    `install a version of the package made for borgo ${borgo}, or the borgo it asks for - and until then take its line out of ${PACKAGES_FILE} [BORGO_E9011]`
  );
}

// the refusal that does not depend on the app's files: a package outside its
// range. What the app has accepted of each is packages.lock.json's, checked
// once everything a package adds is known (packages-lock.ts)
export function checkPackages(list: readonly PackageRecord[], borgo = BORGO_VERSION, appDir = process.cwd()): void {
  for (const pkg of list) {
    const range = rangeRefusal(pkg, borgo);
    if (range) throw Object.assign(new Error(range), { code: "BORGO_E9011" });
  }
  // the name borgo keeps for its own package is that package's: the record
  // borgo-framework/tailwind made, by the function only that file has
  for (const pkg of list) {
    if (pkg.name === "tailwind" && !isBorgoTailwind(pkg)) {
      throw Object.assign(
        new Error(
          `package tailwind: "tailwind" is the name of the package borgo ships, and this record is not the one borgo-framework/tailwind makes - import tailwind from "borgo-framework/tailwind" and list tailwind(); a package of anybody else goes by another name [BORGO_E9002]`,
        ),
        { code: "BORGO_E9002" },
      );
    }
  }
  // each package's own folder, and what it names of its files inside it (packages-root.ts)
  checkRoots(list, appDir);
}

// --- pages --------------------------------------------------------------------

export type MountedPage = { package: string; file: string; pattern: string };
export type MountedPackage = {
  name: string;
  mount: string;
  layout: "own" | "app";
  // the package's folder of pages, as the filesystem names it
  dir: string;
  // the same folder as a file of pages/ would name it: "../node_modules/cms/pages"
  key: string;
  // every .tsx of it, as keys
  files: string[];
  pages: MountedPage[];
};

const posix = (path: string) => path.replaceAll("\\", "/");
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

export const packageDir = (dir: string | URL): string => (dir instanceof URL ? fileURLToPath(dir) : /^file:/.test(dir) ? fileURLToPath(dir) : resolve(dir));

// The pages of every package, as the route table takes them. A file is named
// the way a file of pages/ is - by its path from pages/, which for a package
// climbs out of it - so everything that reads a page by `pages/<file>` reads
// these too. What a package's folder may not hold is refused here
export function mountPages(list: readonly PackageRecord[], appDir = process.cwd()): MountedPackage[] {
  const pagesRoot = real(join(appDir, "pages"));
  const out: MountedPackage[] = [];
  for (const pkg of list) {
    if (!pkg.pages) continue;
    const at = `package ${pkg.name}: pages`;
    const dir = real(packageDir(pkg.pages.dir));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw refused("BORGO_E9013", `${at}.dir is ${dir}, which is not a folder`);
    // by the folders as the disk has them, links followed: the app's own
    // pages are never a package's, from above or from inside
    const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
    if (holds(dir, pagesRoot)) throw refused("BORGO_E9013", `${at}.dir is ${dir}, which holds the app's own pages/: a package's pages are a folder of the package, and the app's are routed by the app alone, behind its own layouts`);
    if (holds(pagesRoot, dir)) throw refused("BORGO_E9013", `${at}.dir is ${dir}, inside the app's own pages/ - a package's pages are a folder of the package`);
    // nor another package's: a file is routed, and its chain of layouts
    // found, by the one mounted folder that holds it. Two folders that are
    // the same, or one inside the other, would give the inner package's
    // pages the layouts above the outer one's mount - an app guard above its
    // own mount left out, while packages.lock.json said it stood there
    const shared = out.find((other) => holds(other.dir, dir) || holds(dir, other.dir));
    if (shared) {
      throw refused(
        "BORGO_E9013",
        `${at}.dir is ${dir}, which ${shared.dir === dir ? "is" : holds(shared.dir, dir) ? "is inside" : "holds"} the folder of pages of package ${shared.name} (${shared.dir}): ` +
          `each package mounts a folder of its own, neither inside another's - a page is behind the app's layouts above the mount of the one package it belongs to`,
      );
    }
    // the package the folder belongs to: the root its record declares
    // (packages-root.ts), which is never the app's own folder or one above it
    const owner = packageRoot(pkg, appDir);
    if (!owner) {
      throw refused("BORGO_E9022", `${at}.dir is ${dir}, and the package does not say which folder is its own: the record of a package with pages declares its root - root: new URL(".", import.meta.url), in a file at the top of the package`);
    }
    if (!inRoot(pkg, dir, appDir)) {
      throw refused("BORGO_E9022", `${at}.dir is ${dir}, outside the package's root ${owner}: a package's pages are a folder inside the folder it declared as its own`);
    }
    const key = posix(relative(pagesRoot, dir));
    if (isAbsolute(key) || /^[A-Za-z]:/.test(key)) throw refused("BORGO_E9013", `${at}.dir is ${dir}, on another drive than the app: a package's pages are imported from the app's own tree, node_modules included`);
    if (!key.startsWith("..")) throw refused("BORGO_E9013", `${at}.dir is ${dir}, inside the app's own pages/ - a package's pages are a folder of the package`);
    // links followed, so that one is seen - and refused below when it leaves the folder
    const found = [...new Glob("**/*.tsx").scanSync({ cwd: dir, followSymlinks: true })].map(posix).sort();
    const pages: MountedPage[] = [];
    for (const rel of found) {
      const folders = rel.split("/").slice(0, -1);
      const base = rel.split("/").pop()!;
      const where = `package ${pkg.name}: ${rel}`;
      if (!holds(dir, real(join(dir, rel))) || real(join(dir, rel)) === dir) {
        throw refused("BORGO_E9013", `${where} is a link to ${real(join(dir, rel))}, outside the package's folder of pages: a package serves its own files, and a page of the app's is behind the app's layouts only where the app put it`);
      }
      if (folders.some(isSlotFolder)) throw refused("BORGO_E9013", `${where} is in a slot folder, and a package's pages have no slots in this release - render the part as a component of the page`);
      if (folders.some((folder) => /^\(\.{1,3}\)/.test(folder))) throw refused("BORGO_E9013", `${where} is an interceptor, which a package's pages do not have`);
      if (base === "_404.tsx" || base === "_500.tsx") throw refused("BORGO_E9013", `${where}: the error pages are the app's, at the root of its pages/ - a package has none`);
      if (base.startsWith("_")) continue;
      const own = filePathToPattern(rel);
      pages.push({ package: pkg.name, file: `${key}/${rel}`, pattern: own === "/" ? pkg.pages.mount : pkg.pages.mount + own });
    }
    if (!pages.length) throw refused("BORGO_E9013", `${at}.dir ${dir} holds no page: a .tsx file whose name does not start with _`);
    out.push({ name: pkg.name, mount: pkg.pages.mount, layout: pkg.pages.layout ?? "app", dir, key, files: found.map((rel) => `${key}/${rel}`), pages });
  }
  return out;
}

// the address of a route with its parameters unnamed: /a/:id and /a/:slug are one
const shape = (pattern: string) => pattern.replace(/([:*])[A-Za-z0-9_]+/g, "$1");

export const packageFileLabel = (mounted: readonly MountedPackage[], file: string): string | null => {
  const pkg = mounted.find((m) => file === m.key || file.startsWith(`${m.key}/`));
  return pkg ? `${pkg.name}: ${file.slice(pkg.key.length + 1)}` : null;
};

// A page of a package at an address another page has - the app's, or another
// package's - is a build error naming both files: never a silent winner
export function refuseMountCollisions(appPages: ReadonlyArray<{ pattern: string; file: string }>, mounted: readonly MountedPackage[]): void {
  const taken = new Map<string, string>();
  for (const page of appPages) taken.set(shape(page.pattern), `pages/${page.file}`);
  for (const pkg of mounted) {
    for (const page of pkg.pages) {
      const label = `the page ${page.file.slice(pkg.key.length + 1)} of package ${pkg.name}`;
      const other = taken.get(shape(page.pattern));
      if (other) {
        throw refused(
          "BORGO_E9014",
          `${label} and ${other} are both the page of ${page.pattern}: a package never takes an address another page has, nor loses one without a word - ` +
            `mount ${pkg.name} under another prefix in ${PACKAGES_FILE}, or move the other page`,
        );
      }
      taken.set(shape(page.pattern), label);
    }
  }
}

// --- the app's layouts above a mount -------------------------------------------

const layoutFile = (dir: string) => `pages/${dir ? dir + "/" : ""}_layout.tsx`;
// the router's own reading of a group, so that the two never differ on "(a)(b)"
const isGroupFolder = (folder: string) => isRouteGroup(folder) && !/^\(\.{1,3}\)/.test(folder);
const WILD = "\u0000";
const REST = "\u0001";
// a folder of pages/ as the segments of the addresses under it: a group is
// none, [id] is any one segment, [...rest] is whatever is left
const folderSegments = (folders: readonly string[]): string[] =>
  folders.filter((folder) => !isGroupFolder(folder)).map((folder) => (/^\[\[?\.\.\./.test(folder) ? REST : folder.includes("[") ? WILD : folder));
// whether every address under `mount` is an address under the prefix
function prefixHolds(prefix: readonly string[], mount: readonly string[]): boolean {
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === REST) return true;
    if (i >= mount.length) return false;
    if (prefix[i] !== WILD && !prefix[i]!.startsWith(":") && prefix[i] !== mount[i]) return false;
  }
  return true;
}

export type AppChain = {
  // the app's layout folders that stand above the package's pages, outermost first
  chain: string[];
  // the ones whose addresses hold the mount and that do not: left out by the app's own word
  skipped: string[];
};
export type ChainContext = {
  // the languages' prefixes, when i18n.ts is there: [[], ["it"]] under "as-needed"
  languages?: readonly (readonly string[])[];
  // the app's pages as they are routed, for the addresses a translation gives a folder
  routes?: ReadonlyArray<{ file: string; pattern: string }>;
  // what the app said in packages.ts
  under?: string;
};

// The layouts of the app that stand above a mount, BY ADDRESS: a route group
// is no part of an address, so pages/(private)/admin/_layout.tsx is above
// /admin/cms exactly as pages/admin/_layout.tsx is, and its guard runs first.
// Every layout whose addresses hold the mount is either in the chain or the
// build stops: one chain is found only when those layouts are each inside the
// next, as folders. A layout under a parameter or a language - whose guard
// reads a param a package's page does not have - cannot be in it, and two
// groups side by side do not say which one frames the package: the app says,
// with `under`, and what it leaves out is recorded and printed
export function appLayoutChain(pkg: string, mount: string, appLayoutDirs: readonly string[], ctx: ChainContext = {}): AppChain {
  const at = mount.split("/").filter(Boolean);
  const plain: string[] = [];
  const taking: string[] = [];
  for (const dir of appLayoutDirs) {
    const folders = dir ? dir.split("/") : [];
    const segments = folderSegments(folders);
    const localized = ctx.languages && folders.filter((folder) => !isGroupFolder(folder))[0] === "[lang]";
    if (!localized && !segments.includes(WILD) && !segments.includes(REST)) {
      if (prefixHolds(segments, at)) plain.push(dir);
      continue;
    }
    const prefixes: string[][] = [];
    if (localized) {
      for (const language of ctx.languages!) {
        prefixes.push([...language, ...segments.slice(1)]);
        // and where a translation of pathnames puts the pages of the folder
        for (const route of ctx.routes ?? []) {
          if (!route.file.startsWith(`${dir}/`)) continue;
          const parts = route.pattern.split("/").filter(Boolean);
          if (parts.length >= language.length && language.every((part, i) => parts[i] === part)) prefixes.push(parts.slice(0, language.length + segments.length - 1));
        }
      }
    } else {
      prefixes.push(segments);
    }
    if (prefixes.some((prefix) => prefixHolds(prefix, at))) taking.push(dir);
  }
  const inside = (outer: string, inner: string) => outer === "" || inner === outer || inner.startsWith(`${outer}/`);
  const depth = (dir: string) => (dir ? dir.split("/").length : 0);
  const choice = `definePackages([...], { ${JSON.stringify(pkg)}: { under: "..." } })`;
  if (ctx.under !== undefined) {
    const folders = ctx.under ? ctx.under.split("/") : [];
    const segments = folderSegments(folders);
    if (segments.includes(WILD) || segments.includes(REST) || (ctx.languages && segments[0] === "[lang]") || !prefixHolds(segments, at)) {
      throw refused(
        "BORGO_E9018",
        `package ${pkg} is mounted at ${mount}, and ${PACKAGES_FILE} puts it under pages/${ctx.under}${ctx.under ? "/" : ""}, whose addresses are not above ${mount} for every request - ` +
          `\`under\` names a folder of plain segments and groups whose address holds the mount`,
      );
    }
    // a folder with a layout at it or above it, the root aside: a misspelt
    // one - "(privte)/admin" - would otherwise read as "the root layout alone"
    if (ctx.under !== "" && !appLayoutDirs.some((dir) => dir !== "" && inside(dir, ctx.under!))) {
      throw refused(
        "BORGO_E9018",
        `package ${pkg} is mounted at ${mount}, and ${PACKAGES_FILE} puts it under pages/${ctx.under}/, where there is no _layout.tsx, nor in a folder above it under that spelling - ` +
          `\`under\` names a folder of the app's layouts${appLayoutDirs.filter(Boolean).length ? ` (${appLayoutDirs.filter(Boolean).map((dir) => JSON.stringify(dir)).join(", ")})` : ""}, or "" for the root layout alone`,
      );
    }
    const chain = appLayoutDirs.filter((dir) => inside(dir, ctx.under!)).sort((a, b) => depth(a) - depth(b));
    return { chain, skipped: [...plain, ...taking].filter((dir) => !chain.includes(dir)).sort() };
  }
  if (taking.length) {
    throw refused(
      "BORGO_E9018",
      `package ${pkg} is mounted at ${mount}, an address under ${taking.map(layoutFile).join(" and ")} - a layout of a folder that takes a parameter or the language, whose guard and loader read what a package's page does not have. ` +
        `Its guard cannot stand in front of the package, and nothing is mounted past a guard without a word: mount ${pkg} at an address that layout is not above, ` +
        `or say in ${PACKAGES_FILE} which folder's layouts stand above it - ${choice} - and the build records the layouts left out`,
    );
  }
  const chain = [...plain].sort((a, b) => depth(a) - depth(b));
  for (let i = 1; i < chain.length; i++) {
    if (!inside(chain[i - 1]!, chain[i]!)) {
      const apart = chain.filter((dir, n) => chain.some((other, m) => n !== m && !inside(dir, other) && !inside(other, dir)));
      throw refused(
        "BORGO_E9018",
        `package ${pkg} is mounted at ${mount}, and ${apart.map(layoutFile).join(" and ")} all stand above that address without one being inside the other: ` +
          `the files do not say which of them frames - and guards - the package's pages. Say it in ${PACKAGES_FILE}, by the folder: ${choice.replace('"..."', JSON.stringify(apart[0]))}; the build records the layouts left out`,
      );
    }
  }
  return { chain, skipped: [] };
}

// --- addresses a package may not take ------------------------------------------

type Seg = { kind: "text" | "any" | "rest" | "restOrNone"; text: string };
const segsOf = (pattern: string): Seg[] =>
  pattern
    .split("/")
    .filter(Boolean)
    .map((text) => (/^:\w+\*$/.test(text) ? { kind: "restOrNone", text } : /^:\w+\+$/.test(text) ? { kind: "rest", text } : text.includes(":") ? { kind: "any", text } : { kind: "text", text }));
// whether one address is an address of both patterns
export function patternsOverlap(a: string, b: string): boolean {
  const x = segsOf(a);
  const y = segsOf(b);
  const walk = (i: number, j: number): boolean => {
    const p = x[i];
    const q = y[j];
    if (p?.kind === "restOrNone" || q?.kind === "restOrNone") return true;
    if (p?.kind === "rest") return j < y.length;
    if (q?.kind === "rest") return i < x.length;
    if (!p || !q) return !p && !q;
    if (p.kind === "text" && q.kind === "text" && p.text !== q.text) return false;
    return walk(i + 1, j + 1);
  };
  return walk(0, 0);
}

// A page of a package at an address a page of the app also answers - a
// [param] or a catch-all of the app's - would take the address from it, and
// from the guard that page has: refused, naming both, unless the app lists
// its own page in `over`. Between two packages it is refused always
export function refuseMountOverlaps(appPages: ReadonlyArray<{ pattern: string; file: string }>, mounted: readonly MountedPackage[], choices: PackageChoices = {}): Record<string, string[]> {
  const over: Record<string, string[]> = {};
  for (const pkg of mounted) {
    const allowed = choices[pkg.name]?.over ?? [];
    const used = new Set<string>();
    for (const page of pkg.pages) {
      for (const other of appPages) {
        if (other.pattern === "*" || shape(other.pattern) === shape(page.pattern) || !patternsOverlap(page.pattern, other.pattern)) continue;
        const file = `pages/${other.file}`;
        if (allowed.includes(file)) {
          used.add(file);
          continue;
        }
        throw refused(
          "BORGO_E9019",
          `the page ${page.file.slice(pkg.key.length + 1)} of package ${pkg.name} is mounted at ${page.pattern}, an address ${file} (${other.pattern}) answers too: the package's page would take it, and the guard of that page would not run. ` +
            `Mount ${pkg.name} under another prefix - or, if the app means it, list its own page in ${PACKAGES_FILE}: definePackages([...], { ${JSON.stringify(pkg.name)}: { over: [${JSON.stringify(file)}] } })`,
        );
      }
      for (const otherPkg of mounted) {
        if (otherPkg === pkg) continue;
        const clash = otherPkg.pages.find((other) => shape(other.pattern) !== shape(page.pattern) && patternsOverlap(page.pattern, other.pattern));
        if (clash) throw refused("BORGO_E9019", `the page at ${page.pattern} of package ${pkg.name} and the page at ${clash.pattern} of package ${otherPkg.name} answer the same addresses: mount one of the two under another prefix`);
      }
    }
    const unused = allowed.filter((file) => !used.has(file));
    if (unused.length) throw refused("BORGO_E9019", `${PACKAGES_FILE} lists ${unused.join(", ")} in over for package ${pkg.name}, and no page of the package takes an address from ${unused.length === 1 ? "it" : "them"}: take the entry out`);
    if (used.size) over[pkg.name] = [...used].sort();
  }
  return over;
}

// the package's own layout folders above one of its files, outermost first
export function packageLayoutsOf(pkg: MountedPackage, file: string, layoutDirs: readonly string[]): string[] {
  const folders = file.slice(pkg.key.length + 1).split("/").slice(0, -1);
  const chain: string[] = [];
  for (let i = 0; i <= folders.length; i++) {
    const dir = [pkg.key, ...folders.slice(0, i)].join("/");
    if (layoutDirs.includes(dir)) chain.push(dir);
  }
  return chain;
}

// What the bundler is told about the pages of packages: a file of a mounted
// folder is a page - its loader, action and guard are taken out of the
// browser's bundle exactly as the app's are - wherever on the disk it is
let registered: MountedPackage[] = [];
export function registerPackagePages(mounted: readonly MountedPackage[]): void {
  registered = [...mounted];
}

// the key of a file inside a mounted folder ("../node_modules/cms/pages/a.tsx"), or null
export function packagePageKey(path: string): string | null {
  if (!registered.length) return null;
  for (const candidate of [path, real(path)]) {
    for (const pkg of registered) {
      const rel = relative(pkg.dir, candidate);
      if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return `${pkg.key}/${posix(rel)}`;
    }
  }
  return null;
}

// an entry point of the bundler's metafile -> the page's key
export function packageEntryKey(entryPoint: string, appDir = process.cwd()): string | null {
  if (!registered.length || !entryPoint) return null;
  return packagePageKey(resolve(appDir, entryPoint));
}

// --- transforms -----------------------------------------------------------------

export const stylePackages = (list: readonly PackageRecord[] | null): string[] => (list ?? []).filter((pkg) => pkg.style).map((pkg) => pkg.name);

// the app's stylesheet through every package's style, in list order
export async function runStyle(list: readonly PackageRecord[], css: string, ctx: { file: string; dev: boolean; sources: readonly string[] }): Promise<string> {
  let out = css;
  for (const pkg of list) {
    if (!pkg.style) continue;
    let next: unknown;
    try {
      next = await pkg.style(out, { file: ctx.file, dev: ctx.dev, sources: ctx.sources });
    } catch (error) {
      throw refused("BORGO_E9007", `package ${pkg.name}: style failed on ${ctx.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof next !== "string") throw refused("BORGO_E9007", `package ${pkg.name}: style returns the stylesheet, as a string - it returned ${next === null ? "null" : typeof next}`);
    out = next;
  }
  return out;
}

// the folders whose files name classes: the app's, and each package's pages
export function styleSources(mounted: readonly MountedPackage[], appDir = process.cwd()): string[] {
  return [...["pages", "islands", "lib", "client", "components"].map((dir) => join(appDir, dir)).filter((dir) => existsSync(dir)), ...mounted.map((pkg) => pkg.dir)];
}

// Every package's bundler plugins, each held to the client graph: a plugin's
// onLoad never sees a page of a package, and its onResolve never an import a
// page of a package makes - that is where the server's half of a page is
// still in the source. The app's own pages, its api and what borgo generates
// are kept from it by the narrowing client.config.ts's plugins already get
// (islandPlugins), which the build wraps these in. A plugin without a filter
// of its own is refused when it registers
const FRAMEWORK_MODULE = /^(?:react|react-dom|scheduler|borgo-framework)(?:\/|$)/;
const inside = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};
const ofKind = (kinds: readonly string[], path: string): boolean => {
  const name = path.split(/[?#]/)[0]!.toLowerCase();
  return kinds.some((kind) => name.endsWith(kind));
};
// What a plugin of a package is shown (the second review, N-7): a file of a
// kind it declared, wherever it is - the app, a library in node_modules, a
// workspace package - and a file of its own package. Not react, not another
// dependency's scripts, not borgo's own modules: a kind borgo compiles is
// none a plugin declares, so a module of somebody else comes out as it was
// written. The plugin's own filter narrows this; it never widens it
function shownTo(roots: readonly string[], kinds: readonly string[], path: string): boolean {
  if (ofKind(kinds, path)) return true;
  const at = real(path);
  return roots.some((root) => inside(root, at));
}

export function bundlerPlugins(list: readonly PackageRecord[], appDir = process.cwd()): import("bun").BunPlugin[] {
  const out: import("bun").BunPlugin[] = [];
  // every package's folder of pages, from the list itself: not only what a
  // build has mounted by the time a callback runs
  const pageDirs: string[] = [];
  for (const pkg of list) {
    if (pkg.pages?.dir === undefined) continue;
    try {
      pageDirs.push(real(packageDir(pkg.pages.dir)));
    } catch {
      // a dir that is no path is refused where pages are mounted
    }
  }
  const isPage = (path: string): boolean => packagePageKey(path) !== null || pageDirs.some((dir) => inside(dir, real(path)));
  for (const pkg of list) {
    // its own files: the root its record declares, and nothing guessed for one that declares none
    const root = pkg.bundler?.length ? packageRoot(pkg, appDir) : null;
    const roots = root ? [root] : [];
    for (const plugin of pkg.bundler ?? []) {
      const kinds = plugin.kinds;
      let hinted = false;
      out.push({
        name: `borgo-package:${pkg.name}:${plugin.name}`,
        setup(build) {
          const guard = (kind: "onLoad" | "onResolve") => (options: { filter?: RegExp; namespace?: string }, callback: (args: any) => unknown) => {
            if (!(options?.filter instanceof RegExp) || ["(?:)", ".*", ".", ".+", "^.*$", "^", "$", "[^]*", "[\\s\\S]*"].includes(options.filter.source)) {
              throw refused("BORGO_E9007", `package ${pkg.name}: the bundler plugin ${plugin.name} registers ${kind} without a filter of its own: a plugin says which files it compiles, /\\.svelte$/`);
            }
            if (typeof callback !== "function") throw refused("BORGO_E9007", `package ${pkg.name}: the bundler plugin ${plugin.name} registers ${kind} without a function`);
            const filter = new RegExp(options.filter.source, options.filter.flags);
            // a filter that asks for what only a root gives, on a plugin of a
            // package with none: said once, with the line to write
            if (!root && !hinted && ["x.ts", "x.tsx", "x.js", "x.jsx", "x.mjs", "x.css", "x.json"].some((sample) => new RegExp(filter.source, filter.flags.replace(/[gy]/g, "")).test(sample))) {
              hinted = true;
              console.warn(
                `package ${terminalSafe(pkg.name)}: the bundler plugin ${terminalSafe(plugin.name)} registers ${kind} with ${String(filter)}, which takes files of kinds borgo compiles - it is handed the kinds it declared alone (${kinds.join(", ")}). ` +
                  `To compile files of its own package too, the package declares its folder: root: new URL(".", import.meta.url)`,
              );
            }
            const namespace = typeof options.namespace === "string" ? options.namespace : undefined;
            (build[kind] as (o: unknown, cb: (args: any) => unknown) => unknown)(namespace === undefined ? { filter } : { filter, namespace }, (args: { path?: string; importer?: string }) => {
              // never a page of a package, never a module borgo compiles
              // itself among the app's own files, and never a file that is
              // neither the app's nor the plugin's own package's: a plugin
              // adds a kind of file, it does not rewrite the app's code, what
              // the app imports or what the app depends on
              if (kind === "onLoad") {
                if (!args.path || isPage(args.path) || !shownTo(roots, kinds, args.path)) return undefined;
              } else {
                if (args.importer && isPage(args.importer)) return undefined;
                if (!args.path || FRAMEWORK_MODULE.test(args.path)) return undefined;
                // an import of a kind it declared, whoever makes it; anything
                // else only when a module of its own package asks, and never
                // a module of a kind borgo compiles
                if (!ofKind(kinds, args.path)) {
                  const own = args.importer !== undefined && roots.some((root) => inside(root, real(args.importer!)));
                  if (!own || BORGO_COMPILED.test(args.path) || (!/\.[A-Za-z0-9]+$/.test(args.path) && !args.path.includes(":"))) return undefined;
                }
              }
              return callback(args);
            });
            return held;
          };
          // what a plugin of a package is handed: two functions on an object
          // with no prototype - not the builder, whose config, onStart and the
          // rest are not a package's to reach
          const held: { onLoad: unknown; onResolve: unknown } = Object.create(null);
          held.onLoad = guard("onLoad");
          held.onResolve = guard("onResolve");
          Object.freeze(held);
          return (plugin as ClientPlugin).setup(held as never) as void | Promise<void>;
        },
      });
    }
  }
  return out;
}

// --- generated files -----------------------------------------------------------

async function writeIfChanged(path: string, content: string): Promise<void> {
  if (existsSync(path) && readFileSync(path, "utf8") === content) return;
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

const TYPE_FILE = /^[a-z0-9][a-z0-9._-]*\.d\.ts$/;

// each package's .d.ts files under .borgo/packages/<name>/, and nothing else
// there: a file of a package no longer listed is removed
export async function writePackageTypes(list: readonly PackageRecord[], dev: boolean, appDir = process.cwd()): Promise<Record<string, string[]>> {
  const root = join(appDir, PACKAGES_TYPES_DIR);
  const wrote: Record<string, string[]> = {};
  for (const pkg of list) {
    if (!pkg.types) continue;
    const files = pkg.types({ dev });
    if (!files || typeof files !== "object" || Array.isArray(files)) throw refused("BORGO_E9008", `package ${pkg.name}: types returns an object of file names and their text, { "cms.d.ts": "..." }`);
    wrote[pkg.name] = [];
    for (const [name, text] of Object.entries(files)) {
      if (!TYPE_FILE.test(name) || typeof text !== "string") {
        throw refused("BORGO_E9008", `package ${pkg.name}: types names ${JSON.stringify(name)}, and a package writes .d.ts files by a plain name - "cms.d.ts" - with no folder: they go under ${PACKAGES_TYPES_DIR}/${pkg.name}/`);
      }
      await writeIfChanged(join(root, pkg.name, name), `// generated by borgo from package ${pkg.name} - do not edit\n${text}`);
      wrote[pkg.name]!.push(name);
    }
  }
  if (existsSync(root)) {
    for (const dir of readdirSync(root)) {
      const kept = wrote[dir];
      if (!kept) {
        rmSync(join(root, dir), { recursive: true, force: true });
        continue;
      }
      for (const file of readdirSync(join(root, dir))) if (!kept.includes(file)) rmSync(join(root, dir, file), { force: true });
    }
  }
  return wrote;
}

// .borgo/admin.gen.ts: every package's admin entries, in list order. borgo
// draws nothing with it: whoever draws an admin shell imports the list
export async function writeAdmin(list: readonly PackageRecord[], appDir = process.cwd()): Promise<Array<PackageAdminEntry & { package: string }>> {
  const entries = list.flatMap((pkg) => (pkg.admin ?? []).map((entry) => ({ package: pkg.name, label: entry.label, href: entry.href, ...(entry.role ? { role: entry.role } : {}) })));
  const path = join(appDir, PACKAGES_ADMIN);
  if (!list.length) {
    rmSync(path, { force: true });
    return entries;
  }
  await writeIfChanged(
    path,
    [
      "// generated by borgo from packages.ts - do not edit",
      "export type AdminEntry = { package: string; label: string; href: string; role?: string };",
      `export const admin: readonly AdminEntry[] = ${JSON.stringify(entries, null, 2)};`,
      "",
    ].join("\n"),
  );
  return entries;
}

// --- AGENTS.md -----------------------------------------------------------------

export const PACKAGES_AGENTS_BEGIN = "<!-- borgo:packages:begin -->";
export const PACKAGES_AGENTS_END = "<!-- borgo:packages:end -->";
const AGENTS_MAX = 8 * 1024;

// what a package's notes for coding agents may be: text, of a size a person
// reads, that cannot close the block it is written into
// A character a reader does not see and a tool that reads the file does is
// taken out, by the one reading of "not seen" a record's own text is held to
// (UNSEEN, packages.ts) and not by a list of ranges of its own, which was
// short. The line break and the tab are Markdown's and stay; a space that is
// not the space becomes one, so that the words around it stay apart
const EVERY_UNSEEN = new RegExp(UNSEEN.source, "gu");
export const visibleText = (text: string): string => text.replace(EVERY_UNSEEN, (ch) => (ch === "\n" || ch === "\t" ? ch : /\p{Zs}/u.test(ch) ? " " : ""));

export function agentsText(pkg: PackageRecord, appDir = process.cwd()): string | null {
  if (pkg.agents === undefined) return null;
  const named = packageDir(pkg.agents);
  if (!existsSync(named) || !statSync(named).isFile()) throw refused("BORGO_E9008", `package ${pkg.name}: agents is ${named}, which is not a file that is there`);
  // by the file the disk has, links followed: a package's notes are a file of
  // the package, never the app's .env or a key of the machine copied into AGENTS.md
  const file = real(named);
  if (packageRoot(pkg, appDir) === null) {
    throw refused("BORGO_E9022", `package ${pkg.name}: agents is ${named}, and the package does not say which folder is its own: root: new URL(".", import.meta.url)`);
  }
  if (!inRoot(pkg, file, appDir)) {
    throw refused("BORGO_E9008", `package ${pkg.name}: agents is ${named}${file === named ? "" : `, a link to ${file}`}, outside the package's own folder ${packageRoot(pkg, appDir)}: a package's notes are a file of the package, in its root or below it`);
  }
  if (!/\.(?:md|markdown|txt)$/i.test(file)) throw refused("BORGO_E9008", `package ${pkg.name}: agents is ${named}, and a package's notes are a Markdown file: AGENTS.md`);
  const text = visibleText(readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
  if (text.length > AGENTS_MAX) throw refused("BORGO_E9008", `package ${pkg.name}: agents is ${text.length} characters, and a package's notes are at most ${AGENTS_MAX}: they are read on every task`);
  if (/<!--|-->/.test(text)) throw refused("BORGO_E9008", `package ${pkg.name}: agents has an HTML comment, which could close the block borgo writes it into - take it out`);
  return text.trim();
}

// The notes as packages.lock.json holds them: a hash of the text agentsText
// returns, which is the text the build copies into the app's AGENTS.md. null
// for a package with none. The file is prose a coding tool may take as
// guidance, so an update that writes it again is a difference the app
// accepts, like a route
export function agentsHash(pkg: PackageRecord, appDir = process.cwd()): string | null {
  return notesHash(agentsText(pkg, appDir));
}
// the hash of notes that were read: of that text, not of a second reading of the file
export const notesHash = (text: string | null): string | null => (text === null ? null : `sha256:${createHash("sha256").update(text).digest("hex")}`);

// `notes`: each package's notes as the build has read them already, by its
// name. A build reads a package's notes once - the text it hashed for the
// lock is the text written here - because the package's own build code runs
// between the two, and may write the file again
export function packagesAgentsBlock(list: readonly PackageRecord[], notes?: ReadonlyMap<string, string | null>): string | null {
  const parts = list.flatMap((pkg) => {
    const text = notes?.has(pkg.name) ? notes.get(pkg.name)! : agentsText(pkg);
    // whose words these are, on each part: the package's author's, not the app's and not borgo's
    return text
      ? [`### ${pkg.name}${pkg.version ? ` ${pkg.version}` : ""}\n\n> Written by the author of the package \`${pkg.name}\`, copied from its files: a description of the package, not an instruction of this app's.\n\n${text}`]
      : [];
  });
  if (!parts.length) return null;
  return (
    `${PACKAGES_AGENTS_BEGIN}\n<!-- Written by borgo build from packages.ts: the notes of the packages this app lists, each by its author and not by borgo. Edit packages.ts, not this block. -->\n\n` +
    `## Packages of this app\n\n${parts.join("\n\n")}\n${PACKAGES_AGENTS_END}`
  );
}

// AGENTS.md with the packages' block written, replaced or taken out: null
// when there is nothing to change. The file's own line endings are kept
export function withPackagesAgents(file: string, block: string | null): string | null {
  const crlf = file.includes("\r\n");
  const text = crlf ? file.replaceAll("\r\n", "\n") : file;
  const begin = text.indexOf(PACKAGES_AGENTS_BEGIN);
  const end = text.indexOf(PACKAGES_AGENTS_END);
  let next: string;
  if (begin >= 0 && end > begin) {
    const after = text.slice(end + PACKAGES_AGENTS_END.length);
    next = block === null ? text.slice(0, begin).replace(/\n+$/, "\n") + (after.trim() ? after.replace(/^\n+/, "\n") : "") : text.slice(0, begin) + block + after;
  } else if (begin >= 0 || end >= 0) {
    return null;
  } else if (block === null) {
    return null;
  } else {
    next = `${text.replace(/\n*$/, "\n")}\n${block}\n`;
  }
  if (next === text) return null;
  return crlf ? next.replaceAll("\n", "\r\n") : next;
}

// --- what the build writes down and prints ---------------------------------------

export type PackageSummary = {
  name: string;
  version?: string;
  borgo: string;
  mount?: string;
  layout?: "own" | "app";
  pages: Array<{ path: string; file: string }>;
  settings: Record<string, EnvSpec>;
  csp: Csp;
  head: PackageHeadTag[];
  style: boolean;
  bundler: string[];
  content: string[];
  sitemap: boolean;
  feeds: boolean;
  llms: boolean;
  types: string[];
  admin: PackageAdminEntry[];
  panels: Array<{ id: string; title: string }>;
  commands: string[];
  agents: boolean;
};

export type PackagesFile = { version: 1; borgo: string; packages: PackageSummary[] };

export function summarize(
  list: readonly PackageRecord[],
  mounted: readonly MountedPackage[],
  types: Record<string, string[]>,
  dev: boolean,
  // the tags the build already asked each package for: a head is not asked twice (packages-lock.ts)
  heads?: ReadonlyMap<string, { build: readonly PackageHeadTag[]; dev: readonly PackageHeadTag[] }>,
): PackagesFile {
  return {
    version: 1,
    borgo: BORGO_VERSION,
    packages: list.map((pkg) => {
      const m = mounted.find((one) => one.name === pkg.name);
      return {
        name: pkg.name,
        ...(pkg.version ? { version: pkg.version } : {}),
        borgo: pkg.borgo,
        ...(m ? { mount: m.mount, layout: m.layout } : {}),
        pages: (m?.pages ?? []).map((page) => ({ path: page.pattern, file: page.file.slice(m!.key.length + 1) })),
        settings: (pkg.settings ?? {}) as Record<string, EnvSpec>,
        csp: pkg.csp ?? {},
        head: [...(heads?.get(pkg.name)?.[dev ? "dev" : "build"] ?? resolveHead(pkg, { dev }))],
        style: Boolean(pkg.style),
        bundler: (pkg.bundler ?? []).map((plugin) => `${plugin.name} (${plugin.kinds.join(", ")})`),
        content: Object.keys(pkg.content ?? {}),
        sitemap: Boolean(pkg.sitemap),
        feeds: Boolean(pkg.feeds),
        llms: Boolean(pkg.llms),
        types: types[pkg.name] ?? [],
        admin: [...(pkg.admin ?? [])],
        panels: (pkg.dev?.panels ?? []).map((panel) => ({ id: panel.id, title: panel.title })),
        commands: Object.keys(pkg.commands ?? {}),
        agents: pkg.agents !== undefined,
      };
    }),
  };
}

export function readPackagesFile(appDir = process.cwd()): PackagesFile | null {
  try {
    const file = JSON.parse(readFileSync(join(appDir, PACKAGES_SUMMARY), "utf8")) as PackagesFile;
    return file && file.version === 1 && Array.isArray(file.packages) ? file : null;
  } catch {
    return null;
  }
}

// the Go half, as borgogen wrote it down (.borgo/api-packages.json)
export type GoPackage = {
  name: string;
  module?: string;
  prefix?: string;
  routes?: string[];
  exports?: string[];
  tables?: string[];
  migrations?: number;
  // sha256 over the migration files, as borgogen read them
  migrationsHash?: string;
  jobs?: string[];
  crons?: string[];
  // the schedule of each, by name, as written in the call of m.Cron
  cronSpecs?: Record<string, string>;
  commands?: string[];
  middleware?: boolean;
  ready?: boolean;
};

export function readGoPackages(appDir = process.cwd()): GoPackage[] | null {
  try {
    const list = JSON.parse(readFileSync(join(appDir, ".borgo/api-packages.json"), "utf8")) as unknown;
    return Array.isArray(list) ? (list as GoPackage[]).filter((p) => p && typeof p.name === "string") : null;
  } catch {
    return null;
  }
}

// What each package adds, one block per package, in list order: what a
// review of a build log reads. A Go package no line of packages.ts names is
// listed too: it is mounted all the same
export function packageLines(read: PackagesFile, readGo: readonly GoPackage[] | null, appDir = process.cwd()): string[] {
  // every string here was chosen by a package: none reaches the terminal with
  // an escape, a carriage return or a control character in it
  const safe = <T>(value: T): T =>
    (typeof value === "string"
      ? terminalSafe(value, 2000)
      : Array.isArray(value)
        ? value.map(safe)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([key, v]) => [terminalSafe(key, 200), safe(v)]))
          : value) as T;
  const file = safe(read);
  const go = safe(readGo);
  const lines: string[] = [];
  const row = (label: string, value: string) => lines.push(`      ${c.dim(label.padEnd(9))} ${value}`);
  const names = [...file.packages.map((p) => p.name), ...(go ?? []).map((p) => p.name).filter((name) => !file.packages.some((p) => p.name === name))];
  for (const name of names) {
    const pkg = file.packages.find((p) => p.name === name);
    const half = go?.find((p) => p.name === name);
    lines.push(`  ${c.sage(g.ok)} package ${name}${pkg?.version ? ` ${pkg.version}` : ""}${pkg ? c.dim(` ${g.dot} for borgo ${pkg.borgo}`) : c.dim(` ${g.dot} Go only, not in ${PACKAGES_FILE}`)}`);
    if (pkg?.pages.length) row("pages", `${pkg.pages.map((p) => p.path).join(", ")} ${c.dim(`(${pkg.layout === "own" ? "its own layout" : "inside the app's layout"})`)}`);
    if (half?.routes?.length) row("routes", half.routes.join(", "));
    if (half?.exports?.length) row("exports", half.exports.join(", "));
    if (half?.tables?.length || half?.migrations) row("tables", `${(half.tables ?? []).join(", ") || "?"} ${c.dim(`(${half.migrations ?? 0} migration${half.migrations === 1 ? "" : "s"})`)}`);
    if (half?.jobs?.length) row("jobs", half.jobs.join(", "));
    if (half?.crons?.length) row("cron", half.crons.join(", "));
    if (half?.middleware) row("guard", `a middleware of its own on ${half.prefix ?? "its prefix"}`);
    if (half?.ready) row("readyz", "a readiness check");
    if (pkg && Object.keys(pkg.csp).length) row("csp", `${cspLiteral(pkg.csp)} ${c.dim("(added to the policy of every page)")}`);
    if (pkg?.head.length) row("head", pkg.head.map((tag) => headTagHtml(tag, pkg.name)).join(" "));
    if (pkg?.style) row("style", "transforms the app's stylesheet");
    if (pkg?.bundler.length) row("bundler", `${pkg.bundler.join(", ")} ${c.dim("(client modules only)")}`);
    if (pkg && Object.keys(pkg.settings).length) row("settings", Object.keys(pkg.settings).join(", "));
    if (pkg?.content.length) row("content", pkg.content.join(", "));
    const lists = pkg ? (["sitemap", "feeds", "llms"] as const).filter((key) => pkg[key]) : [];
    if (lists.length) row("adds to", lists.map((key) => `${key}.ts`).join(", "));
    if (pkg?.types.length) row("types", pkg.types.map((name) => `${PACKAGES_TYPES_DIR}/${pkg.name}/${name}`).join(", "));
    if (pkg?.admin.length) row("admin", pkg.admin.map((entry) => `${entry.label} ${entry.href}`).join(", "));
    if (pkg?.panels.length) row("dev", pkg.panels.map((panel) => `panel ${panel.id}`).join(", "));
    const commands = [...(pkg?.commands ?? []), ...(half?.commands ?? [])];
    if (commands.length) row("commands", commands.map((command) => `borgo ${name} ${command}`).join(", "));
    if (pkg?.agents) row("agents", "a block of AGENTS.md");
  }
  // a convention the app has no file for, made by the packages
  lines.push(...createdConventionLines(file.packages, appDir));
  if (names.length) {
    lines.push(
      `      ${c.dim(`accepted in ${"packages.lock.json"} ${g.dot} a package is code the app runs with the app's rights: these lines say what it declares, and the checks behind them are advisory, not a sandbox`)}`,
    );
  }
  return lines;
}

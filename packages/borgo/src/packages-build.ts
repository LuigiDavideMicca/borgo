// packages.ts at build: read in the process that builds - its transforms are
// functions - checked against this borgo and against what the app accepted,
// and turned into what the rest of the build takes: page files for the route
// table, a chain of style transforms, bundler plugins for the client graph,
// generated files under .borgo/, and the lines the build prints so that what
// a package adds is read before it is shipped.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Glob } from "bun";
import { c, g, version as BORGO_VERSION } from "./colors";
import type { ClientPlugin } from "./client-config";
import type { Csp } from "./csp";
import type { EnvSpec } from "./env";
import {
  cspLiteral,
  headTagHtml,
  inRange,
  isPackages,
  resolveHead,
  unacceptedCsp,
  type PackageAdminEntry,
  type PackageHeadTag,
  type PackageRecord,
} from "./packages";
import { filePathToPattern, isSlotFolder } from "./router";

export const PACKAGES_FILE = "packages.ts";
export const PACKAGES_SUMMARY = ".borgo/packages.json";
export const PACKAGES_ADMIN = ".borgo/admin.gen.ts";
export const PACKAGES_TYPES_DIR = ".borgo/packages";
export const PACKAGES_PANELS = ".borgo/dev-panels.json";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// packages.ts, imported here: null when the app has none. A dev edit to it
// restarts the render service, which builds with a fresh module graph
export async function readPackages(dir = process.cwd()): Promise<readonly PackageRecord[] | null> {
  const file = join(dir, PACKAGES_FILE);
  if (!existsSync(file)) return null;
  let module: Record<string, unknown>;
  try {
    // by its time of writing: a second build in one process - a test, a dev
    // rebuild that did not restart - reads the file as it now is
    module = (await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`)) as Record<string, unknown>;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code && /^BORGO_E/.test(String((error as { code?: unknown }).code))) throw error;
    throw refused("BORGO_E8001", `${PACKAGES_FILE} did not load: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPackages(module.default)) {
    throw refused("BORGO_E8001", `${PACKAGES_FILE} must export default definePackages([...]) from "borgo-framework": the list of the app's packages, in the order they apply`);
  }
  return module.default;
}

// why a package does not fit this borgo, or null
export function rangeRefusal(pkg: Pick<PackageRecord, "name" | "borgo" | "version">, borgo = BORGO_VERSION): string | null {
  if (inRange(borgo, pkg.borgo) !== false) return null;
  return (
    `package ${pkg.name}${pkg.version ? ` ${pkg.version}` : ""} is built for borgo ${pkg.borgo}, and this is borgo ${borgo}: ` +
    `install a version of the package made for borgo ${borgo}, or the borgo it asks for - and until then take its line out of ${PACKAGES_FILE} [BORGO_E8011]`
  );
}

// the two refusals that do not depend on the app's files: a package outside
// its range, and additions to the policy the app has not written down
export function checkPackages(list: readonly PackageRecord[], borgo = BORGO_VERSION): void {
  for (const pkg of list) {
    const range = rangeRefusal(pkg, borgo);
    if (range) throw Object.assign(new Error(range), { code: "BORGO_E8011" });
    const missing = unacceptedCsp(pkg);
    if (Object.keys(missing).length) {
      throw refused(
        "BORGO_E8012",
        `package ${pkg.name} adds to the content security policy of every page: ${cspLiteral(missing as Csp)}. ` +
          `Nothing is added until ${PACKAGES_FILE} says the app takes it - import { accept } from "borgo-framework" and write the entry as ` +
          `accept(${pkg.name}(...), { csp: ${cspLiteral(pkg.csp!)} })`,
      );
    }
  }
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
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw refused("BORGO_E8013", `${at}.dir is ${dir}, which is not a folder`);
    const key = posix(relative(pagesRoot, dir));
    if (isAbsolute(key) || /^[A-Za-z]:/.test(key)) throw refused("BORGO_E8013", `${at}.dir is ${dir}, on another drive than the app: a package's pages are imported from the app's own tree, node_modules included`);
    if (!key.startsWith("..")) throw refused("BORGO_E8013", `${at}.dir is ${dir}, inside the app's own pages/ - a package's pages are a folder of the package`);
    const found = [...new Glob("**/*.tsx").scanSync(dir)].map(posix).sort();
    const pages: MountedPage[] = [];
    for (const rel of found) {
      const folders = rel.split("/").slice(0, -1);
      const base = rel.split("/").pop()!;
      const where = `package ${pkg.name}: ${rel}`;
      if (folders.some(isSlotFolder)) throw refused("BORGO_E8013", `${where} is in a slot folder, and a package's pages have no slots in this release - render the part as a component of the page`);
      if (folders.some((folder) => /^\(\.{1,3}\)/.test(folder))) throw refused("BORGO_E8013", `${where} is an interceptor, which a package's pages do not have`);
      if (base === "_404.tsx" || base === "_500.tsx") throw refused("BORGO_E8013", `${where}: the error pages are the app's, at the root of its pages/ - a package has none`);
      if (base.startsWith("_")) continue;
      const own = filePathToPattern(rel);
      pages.push({ package: pkg.name, file: `${key}/${rel}`, pattern: own === "/" ? pkg.pages.mount : pkg.pages.mount + own });
    }
    if (!pages.length) throw refused("BORGO_E8013", `${at}.dir ${dir} holds no page: a .tsx file whose name does not start with _`);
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
          "BORGO_E8014",
          `${label} and ${other} are both the page of ${page.pattern}: a package never takes an address another page has, nor loses one without a word - ` +
            `mount ${pkg.name} under another prefix in ${PACKAGES_FILE}, or move the other page`,
        );
      }
      taken.set(shape(page.pattern), label);
    }
  }
}

// the app's layout folders above a mount, outermost first: "" and "admin" for
// /admin/media. By address, and only folders that are plain segments: a
// route group's layout frames the pages inside the group, which a package's
// pages are not
export function appLayoutsAbove(mount: string, appLayoutDirs: readonly string[]): string[] {
  const segments = mount.split("/").filter(Boolean);
  const chain: string[] = [];
  for (let i = 0; i <= segments.length; i++) {
    const dir = segments.slice(0, i).join("/");
    if (appLayoutDirs.includes(dir)) chain.push(dir);
  }
  return chain;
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
      throw refused("BORGO_E8007", `package ${pkg.name}: style failed on ${ctx.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof next !== "string") throw refused("BORGO_E8007", `package ${pkg.name}: style returns the stylesheet, as a string - it returned ${next === null ? "null" : typeof next}`);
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
export function bundlerPlugins(list: readonly PackageRecord[]): import("bun").BunPlugin[] {
  const out: import("bun").BunPlugin[] = [];
  for (const pkg of list) {
    for (const plugin of pkg.bundler ?? []) {
      out.push({
        name: `borgo-package:${pkg.name}:${plugin.name}`,
        setup(build) {
          const guard = (kind: "onLoad" | "onResolve") => (options: { filter?: RegExp; namespace?: string }, callback: (args: any) => unknown) => {
            if (!(options?.filter instanceof RegExp) || ["(?:)", ".*", ".", ".+", "^.*$"].includes(options.filter.source)) {
              throw refused("BORGO_E8007", `package ${pkg.name}: the bundler plugin ${plugin.name} registers ${kind} without a filter of its own: a plugin says which files it compiles, /\\.svelte$/`);
            }
            return (build[kind] as (o: unknown, cb: (args: any) => unknown) => unknown)(options, (args: { path?: string; importer?: string }) => {
              const subject = kind === "onLoad" ? args.path : args.importer;
              if (subject && packagePageKey(subject) !== null) return undefined;
              return callback(args);
            });
          };
          const held = Object.create(build) as typeof build;
          held.onLoad = guard("onLoad") as typeof build.onLoad;
          held.onResolve = guard("onResolve") as typeof build.onResolve;
          return (plugin as ClientPlugin).setup(held) as void | Promise<void>;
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
    if (!files || typeof files !== "object" || Array.isArray(files)) throw refused("BORGO_E8008", `package ${pkg.name}: types returns an object of file names and their text, { "cms.d.ts": "..." }`);
    wrote[pkg.name] = [];
    for (const [name, text] of Object.entries(files)) {
      if (!TYPE_FILE.test(name) || typeof text !== "string") {
        throw refused("BORGO_E8008", `package ${pkg.name}: types names ${JSON.stringify(name)}, and a package writes .d.ts files by a plain name - "cms.d.ts" - with no folder: they go under ${PACKAGES_TYPES_DIR}/${pkg.name}/`);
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
export function agentsText(pkg: PackageRecord): string | null {
  if (pkg.agents === undefined) return null;
  const file = packageDir(pkg.agents);
  if (!existsSync(file)) throw refused("BORGO_E8008", `package ${pkg.name}: agents is ${file}, which is not there`);
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.length > AGENTS_MAX) throw refused("BORGO_E8008", `package ${pkg.name}: agents is ${text.length} characters, and a package's notes are at most ${AGENTS_MAX}: they are read on every task`);
  if (/<!--|-->/.test(text)) throw refused("BORGO_E8008", `package ${pkg.name}: agents has an HTML comment, which could close the block borgo writes it into - take it out`);
  return text.trim();
}

export function packagesAgentsBlock(list: readonly PackageRecord[]): string | null {
  const parts = list.flatMap((pkg) => {
    const text = agentsText(pkg);
    return text ? [`### ${pkg.name}${pkg.version ? ` ${pkg.version}` : ""}\n\n${text}`] : [];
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

export function summarize(list: readonly PackageRecord[], mounted: readonly MountedPackage[], types: Record<string, string[]>, dev: boolean): PackagesFile {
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
        head: resolveHead(pkg, { dev }),
        style: Boolean(pkg.style),
        bundler: (pkg.bundler ?? []).map((plugin) => plugin.name),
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
  jobs?: string[];
  crons?: string[];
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
export function packageLines(file: PackagesFile, go: readonly GoPackage[] | null): string[] {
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
    if (pkg && Object.keys(pkg.csp).length) row("csp", `${cspLiteral(pkg.csp)} ${c.dim("(accepted in packages.ts)")}`);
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
  return lines;
}

// --- content -------------------------------------------------------------------

// The entries packages supply, as data collections beside content.ts's own in
// .borgo/content.json: read with content.list("cms-posts") like any other. A
// collection is named for its package - "cms" or "cms-..." - and one the app
// already has is refused, never merged into
export async function mergePackageContent(list: readonly PackageRecord[], dev: boolean, appDir = process.cwd(), appHasContent = existsSync(join(appDir, "content.ts"))): Promise<string[]> {
  const path = join(appDir, ".borgo/content.json");
  const withContent = list.filter((pkg) => pkg.content && Object.keys(pkg.content).length);
  if (!withContent.length) {
    // a package's collections of the last build, in an app with no content.ts to write the file again
    if (!appHasContent && existsSync(path)) rmSync(path, { force: true });
    return [];
  }
  const built = (appHasContent && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { collections: {} }) as { collections: Record<string, unknown> };
  const added: string[] = [];
  for (const pkg of withContent) {
    for (const [name, load] of Object.entries(pkg.content!)) {
      const at = `package ${pkg.name}: content.${name}`;
      if (Object.hasOwn(built.collections, name)) throw refused("BORGO_E8008", `${at} is a collection the app's content.ts already has - a package's collection is its own, and never merged into another`);
      const entries = await load({ dev });
      if (!Array.isArray(entries)) throw refused("BORGO_E8008", `${at} returns a list of entries, [{ slug: "hello", data: { title: "Hello" } }]`);
      const seen = new Set<string>();
      built.collections[name] = {
        entries: entries.map((entry, i) => {
          if (!entry || typeof entry.slug !== "string" || !/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(entry.slug) || seen.has(entry.slug)) {
            throw refused("BORGO_E8008", `${at}()[${i}] has the slug ${JSON.stringify(entry?.slug)}: letters, digits, - and _ in segments, once per collection`);
          }
          seen.add(entry.slug);
          const data = entry.data ?? {};
          try {
            if (typeof data !== "object" || Array.isArray(data) || JSON.stringify(data) === undefined) throw new Error("not an object");
          } catch {
            throw refused("BORGO_E8008", `${at}()[${i}].data is an object that JSON can carry`);
          }
          return { collection: name, slug: entry.slug, id: entry.slug.split("/").pop()!, file: `package:${pkg.name}`, data };
        }),
        search: {},
        url: false,
        languages: false,
        kind: "data",
      };
      added.push(name);
    }
  }
  mkdirSync(join(appDir, ".borgo"), { recursive: true });
  writeFileSync(path, JSON.stringify(built));
  return added;
}

// --- dev panels ----------------------------------------------------------------

export const DEV_PANELS_ENTRY = "borgo-panels.js";
const PANEL_FILE = /^borgo-panel(s|-[a-z0-9-]+)\.js$/;

// Under borgo dev alone: each panel's module bundled for the browser, and
// the small script that lists them in a corner of the page, inside a shadow
// root of its own - a panel's styles and the page's never meet. A panel is
// `export default (root: HTMLElement, panel: { id, title }) => void`, and is
// loaded when its tab is opened. A production build removes what a dev build left
export async function buildDevPanels(list: readonly PackageRecord[], dev: boolean, outDir: string): Promise<string[]> {
  if (existsSync(outDir)) for (const file of readdirSync(outDir)) if (PANEL_FILE.test(file)) rmSync(join(outDir, file), { force: true });
  const panels = dev ? list.flatMap((pkg) => (pkg.dev?.panels ?? []).map((panel) => ({ ...panel, package: pkg.name }))) : [];
  if (!panels.length) return [];
  const wrote: string[] = [];
  for (const panel of panels) {
    const entry = packageDir(panel.entry);
    if (!existsSync(entry)) throw refused("BORGO_E8009", `package ${panel.package}: dev.panels ${panel.id}: the entry ${entry} is not there`);
    const result = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify: false, throw: false });
    if (!result.success || !result.outputs[0]) throw refused("BORGO_E8009", `package ${panel.package}: the dev panel ${panel.id} did not build: ${result.logs.map(String).join("\n")}`);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `borgo-panel-${panel.id}.js`), await result.outputs[0].text());
    wrote.push(`borgo-panel-${panel.id}.js`);
  }
  const tabs = panels.map((panel) => ({ id: panel.id, title: panel.title, package: panel.package, src: `/assets/borgo-panel-${panel.id}.js` }));
  writeFileSync(
    join(outDir, DEV_PANELS_ENTRY),
    `// generated by borgo dev from packages.ts - never part of a production build
const panels = ${JSON.stringify(tabs)};
if (!document.querySelector("borgo-dev-panels")) {
  const host = document.createElement("borgo-dev-panels");
  host.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483000";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<style>:host{font:13px/1.4 system-ui,sans-serif}nav{display:flex;gap:4px;justify-content:flex-end}button{font:inherit;padding:4px 10px;border:1px solid #8884;border-radius:6px;background:#1c1c1c;color:#f3f0e8;cursor:pointer}section{display:none;margin-top:6px;padding:12px;min-width:260px;max-width:420px;max-height:60vh;overflow:auto;border:1px solid #8884;border-radius:8px;background:#1c1c1c;color:#f3f0e8}section[data-open]{display:block}</style><section part="panel"></section><nav></nav>';
  const view = root.querySelector("section");
  const nav = root.querySelector("nav");
  let open = "";
  for (const panel of panels) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = panel.title;
    button.dataset.panel = panel.id;
    button.addEventListener("click", async () => {
      if (open === panel.id) { open = ""; view.removeAttribute("data-open"); return; }
      open = panel.id;
      view.textContent = "";
      view.setAttribute("data-open", "");
      view.dataset.panel = panel.id;
      try {
        const module = await import(panel.src);
        if (open === panel.id) await module.default(view, { id: panel.id, title: panel.title });
      } catch (error) {
        view.textContent = "the panel " + panel.id + " of package " + panel.package + " failed: " + (error && error.message ? error.message : error);
      }
    });
    nav.append(button);
  }
  document.documentElement.append(host);
}
`,
  );
  return [...wrote, DEV_PANELS_ENTRY];
}

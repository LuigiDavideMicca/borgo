// packages.lock.json: what the app has accepted of each package, as data. A
// package adds addresses, origins to the policy, tags to every document,
// routes, tables, jobs and commands; all of it is computed by the build from
// what the package declares, and compared here with a file the app keeps in
// its repository. Anything that differs - one page more, another mount, an
// origin, a route - stops the build until `borgo packages accept` writes the
// file again, and the change is read where changes are read: in the diff.
//
// The file is the acceptance, and no value a package can make stands for it:
// it is read from the disk, never from packages.ts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CSP_DIRECTIVES } from "./csp";
import { headTagHtml, resolveHead, type PackageHeadTag, type PackageRecord } from "./packages";
import { rootPackageName, rootText } from "./packages-root";

export const PACKAGES_LOCK = "packages.lock.json";
export const PACKAGES_LOCK_VERSION = 1;

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// everything of one package that changes what a visitor, the database or an
// operator can reach. A key is there only when it has something to say
export type PackageSurface = {
  // pages: where, how framed, and each address
  mount?: string;
  layout?: "app" | "own";
  pages?: string[];
  // the app's layouts that stand above them, and the ones its `under` left out
  behind?: string[];
  notBehind?: string[];
  // the app's own pages it takes addresses from, by the app's `over`
  over?: string[];
  csp?: Record<string, string[]>;
  // the tags written into every document, as written; `headDev` when borgo dev's differ
  head?: string[];
  headDev?: string[];
  settings?: string[];
  commands?: string[];
  content?: string[];
  // each entry with its role as a word of its own: "Users (admin)" for
  // everybody and "Users" for the role admin are two entries
  admin?: { href: string; label: string; role?: string }[];
  // its own folder, from the app's folder, links followed: "node_modules/cms"
  root?: string;
  // the name in the package.json at that folder: which installed package the
  // root is. A root that names react-dom's folder reads "react-dom" here
  rootPackage?: string;
  panels?: string[];
  // what else it does at build or to a convention: "style", "bundler: <plugin> (<kinds>)", "sitemap", "feeds", "llms", "types", "agents"
  adds?: string[];
  // the Go half, as borgogen read it from main.go: prefix, routes, tables, jobs, cron, commands, exports...
  go?: Record<string, unknown>;
};
export type PackagesLock = { version: number; packages: Record<string, PackageSurface> };

// a package's tags in both modes, each asked for once. `head` is a function,
// and a function may answer differently each time it is called: whoever
// compares the tags and then writes them hands the same array to both
export type PackageHeads = { build: readonly PackageHeadTag[]; dev: readonly PackageHeadTag[] };
export const resolveHeads = (pkg: PackageRecord): PackageHeads => ({ build: resolveHead(pkg, { dev: false }), dev: resolveHead(pkg, { dev: true }) });

// what the record alone says, in one mode: the part the boot checks again.
// `tags` is the package's head in that mode when the caller has already asked
// for it - it must not be asked twice (see PackageHeads)
export function recordSurface(pkg: PackageRecord, dev: boolean, tags: readonly PackageHeadTag[] = resolveHead(pkg, { dev })): PackageSurface {
  const out: PackageSurface = {};
  // the package's own folder, from the app's: a package that moves is a difference
  const root = rootText(pkg);
  if (root !== undefined) out.root = root;
  const rootPackage = rootPackageName(pkg);
  if (rootPackage !== undefined) out.rootPackage = rootPackage;
  if (pkg.pages) {
    out.mount = pkg.pages.mount;
    out.layout = pkg.pages.layout ?? "app";
  }
  if (pkg.csp && Object.keys(pkg.csp).length) {
    out.csp = {};
    for (const directive of CSP_DIRECTIVES) if (pkg.csp[directive]?.length) out.csp[directive] = [...pkg.csp[directive]!].sort();
  }
  const head = tags.map((tag) => headTagHtml(tag, pkg.name));
  if (head.length) out.head = head;
  if (pkg.settings && Object.keys(pkg.settings).length) out.settings = Object.keys(pkg.settings).sort();
  if (pkg.commands && Object.keys(pkg.commands).length) out.commands = Object.keys(pkg.commands).sort();
  if (pkg.content && Object.keys(pkg.content).length) out.content = Object.keys(pkg.content).sort();
  if (pkg.admin?.length) out.admin = pkg.admin.map((entry) => ({ href: entry.href, label: entry.label, ...(entry.role ? { role: entry.role } : {}) }));
  if (pkg.dev?.panels?.length) out.panels = pkg.dev.panels.map((panel) => panel.id).sort();
  const adds = [
    ...(pkg.style ? ["style"] : []),
    // with the kinds of file it compiles: the last parenthesis, whatever the name is
    ...(pkg.bundler ?? []).map((plugin) => `bundler: ${plugin.name} (${plugin.kinds.join(", ")})`),
    ...(["sitemap", "feeds", "llms", "types", "agents"] as const).filter((key) => pkg[key] !== undefined),
  ];
  if (adds.length) out.adds = adds;
  return out;
}

// What the server is held to when it starts: the record's surface without
// the path of its root. The path is the build machine's - an image whose
// node_modules was copied with its links followed, or laid out by another
// installer, has the same package at another path, and would never start.
// Which package is at the root (`rootPackage`, the name in its package.json)
// survives the copy and stays in; the path stays in the lock, where a
// package that moves is a difference the app accepts
export function bootText(pkg: PackageRecord, dev: boolean, tags?: readonly PackageHeadTag[]): string {
  const { root: _path, ...held } = recordSurface(pkg, dev, tags);
  return surfaceText(held);
}

// the whole of it: both modes of the head, the pages and what stands above
// them, the Go half
export function packageSurface(
  pkg: PackageRecord,
  more: { pages?: string[]; behind?: string[]; notBehind?: string[]; over?: string[]; go?: Record<string, unknown> | null; heads?: PackageHeads } = {},
): PackageSurface {
  const heads = more.heads ?? resolveHeads(pkg);
  const out = recordSurface(pkg, false, heads.build);
  const headDev = heads.dev.map((tag) => headTagHtml(tag, pkg.name));
  if (JSON.stringify(headDev) !== JSON.stringify(out.head ?? [])) out.headDev = headDev;
  if (more.pages?.length) out.pages = [...more.pages].sort();
  if (pkg.pages) out.behind = more.behind ?? [];
  if (more.notBehind?.length) out.notBehind = more.notBehind;
  if (more.over?.length) out.over = more.over;
  if (more.go) out.go = more.go;
  return out;
}

// keys in one order, whatever wrote them: two surfaces are equal when their text is
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    // no prototype: a key named __proto__ is a key, written and compared
    // like any other, where on a plain object the assignment would set the
    // prototype and the key would be gone from the text
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) out[key] = canonical((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}
export const surfaceText = (surface: unknown): string => JSON.stringify(canonical(surface));

export function readLock(dir = process.cwd()): PackagesLock | null {
  const file = join(dir, PACKAGES_LOCK);
  if (!existsSync(file)) return null;
  let lock: unknown;
  try {
    lock = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw refused("BORGO_E9012", `${PACKAGES_LOCK} is not JSON (${error instanceof Error ? error.message : String(error)}): write it again with \`borgo packages accept\``);
  }
  const l = lock as Partial<PackagesLock> | null;
  if (!l || typeof l !== "object" || l.version !== PACKAGES_LOCK_VERSION || !l.packages || typeof l.packages !== "object" || Array.isArray(l.packages)) {
    throw refused("BORGO_E9012", `${PACKAGES_LOCK} is not a lock this borgo wrote ({ "version": ${PACKAGES_LOCK_VERSION}, "packages": { ... } }): write it again with \`borgo packages accept\``);
  }
  return l as PackagesLock;
}

export function lockText(surfaces: Record<string, PackageSurface>): string {
  const packages: Record<string, unknown> = {};
  for (const name of Object.keys(surfaces).sort()) packages[name] = canonical(surfaces[name]);
  return JSON.stringify({ version: PACKAGES_LOCK_VERSION, packages }, null, 2) + "\n";
}

const short = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text === undefined ? "nothing" : text.length > 400 ? `${text.slice(0, 400)}...` : text;
};

// what differs between what is accepted and what the packages are now, one
// line each: "package cms: mount: accepted "/admin", now "/account""
export function lockDifferences(lock: PackagesLock | null, surfaces: Record<string, PackageSurface>): string[] {
  const out: string[] = [];
  const accepted = lock?.packages ?? {};
  for (const name of Object.keys(surfaces).sort()) {
    const now = canonical(surfaces[name]) as Record<string, unknown>;
    if (!Object.hasOwn(accepted, name)) {
      out.push(`package ${name}: not accepted yet - it adds ${short(now)}`);
      continue;
    }
    const was = canonical(accepted[name]) as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) {
      if (JSON.stringify(was[key]) === JSON.stringify(now[key])) continue;
      // a list: what came and what went, which is what a person checks
      if (Array.isArray(was[key]) && Array.isArray(now[key])) {
        const before = (was[key] as unknown[]).map((v) => JSON.stringify(v));
        const after = (now[key] as unknown[]).map((v) => JSON.stringify(v));
        const added = after.filter((v) => !before.includes(v));
        const gone = before.filter((v) => !after.includes(v));
        out.push(`package ${name}: ${key}: ${[added.length ? `now also ${added.join(", ")}` : "", gone.length ? `accepted and no longer there: ${gone.join(", ")}` : ""].filter(Boolean).join("; ") || "the order changed"}`);
      } else {
        out.push(`package ${name}: ${key}: accepted ${short(was[key])}, now ${short(now[key])}`);
      }
    }
  }
  for (const name of Object.keys(accepted).sort()) {
    if (!Object.hasOwn(surfaces, name)) out.push(`package ${name}: accepted in ${PACKAGES_LOCK}, and no longer a package of this app`);
  }
  return out;
}

// `borgo packages accept` sets `write`: the build then writes the lock where
// it would have compared it. `borgo packages` sets `collect`, and is handed
// the differences where the build would have stopped on them
export const lockMode: { write: boolean; collect: string[] | null } = { write: false, collect: null };

// The gate. Exact in both directions: a package that adds what the lock does
// not have is refused, and so is a lock that takes what no package adds
export function checkLock(surfaces: Record<string, PackageSurface>, dir = process.cwd()): void {
  if (lockMode.write) {
    const text = lockText(surfaces);
    const file = join(dir, PACKAGES_LOCK);
    if (Object.keys(surfaces).length === 0 && !existsSync(file)) return;
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeFileSync(file, text);
    return;
  }
  const lock = readLock(dir);
  if (!lock && Object.keys(surfaces).length === 0) return;
  const differences = lockDifferences(lock, surfaces);
  if (lockMode.collect) {
    lockMode.collect.push(...differences);
    return;
  }
  if (!differences.length) return;
  throw refused(
    "BORGO_E9012",
    `${lock ? `what the packages of this app add is not what ${PACKAGES_LOCK} accepted` : `the app lists packages and has no ${PACKAGES_LOCK}: nothing a package adds is taken until the app accepts it`}:\n` +
      differences.map((line) => `    ${line}`).join("\n") +
      `\n  read it, then run \`borgo packages accept\`, which writes ${PACKAGES_LOCK} - a file of the app's repository, reviewed like its code. Nothing was built`,
  );
}

// `borgo packages accept`: the build of the route table, writing the lock
export async function acceptPackages(dir = process.cwd()): Promise<PackagesLock | null> {
  const { generateManifest } = await import("./build");
  const cwd = process.cwd();
  lockMode.write = true;
  try {
    if (cwd !== dir) process.chdir(dir);
    await generateManifest(false);
  } finally {
    lockMode.write = false;
    if (cwd !== dir) process.chdir(cwd);
  }
  return readLock(dir);
}

// `borgo packages`: what a build would refuse, as lines, with nothing refused
export async function pendingDifferences(): Promise<string[]> {
  const { generateManifest } = await import("./build");
  lockMode.collect = [];
  try {
    await generateManifest(false);
    return lockMode.collect;
  } finally {
    lockMode.collect = null;
  }
}

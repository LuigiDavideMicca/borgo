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
import { headTagHtml, resolveHead, unseen, type PackageHeadTag, type PackageRecord } from "./packages";
import { terminalSafe } from "./packages-conventions";
import { inRootText, rootPackageName, rootText } from "./packages-root";

export const PACKAGES_LOCK = "packages.lock.json";
export const PACKAGES_LOCK_VERSION = 2;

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
  // each variable with what the record declares of it: a default that
  // changes is a difference, as a name that comes or goes is
  settings?: SettingSurface[];
  commands?: string[];
  // each collection with the folder (or the file) it is read from and the
  // addresses its entries are given
  content?: CollectionSurface[];
  // sha256 of the package's notes for coding agents, as the build copies
  // them into the app's AGENTS.md: notes written again are a difference
  agents?: string;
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

// one setting: `type` is written out ("string" when the record leaves it
// out), `optional` and `default` only when the record has them
export type SettingSurface = { name: string; type: string; optional?: true; default?: string | number | boolean };
// one collection: `dir` or `file` from the package's root, with /; `url` when
// it is a pattern, `computedUrl` when it is a function of the package's,
// whose answers the lock cannot say; `kind` and `site` when declared
export type CollectionSurface = { name: string; dir?: string; file?: string; kind?: string; url?: string; computedUrl?: true; site?: string[] };

function settingSurface(name: string, declared: unknown): SettingSurface {
  const spec = (declared && typeof declared === "object" ? declared : {}) as { type?: unknown; optional?: unknown; default?: unknown };
  const out: SettingSurface = { name, type: spec.type === undefined ? "string" : String(spec.type) };
  if (spec.optional) out.optional = true;
  if (spec.default !== undefined) {
    const value = spec.default;
    // as JSON writes it, or as text: a value JSON has no word for - NaN -
    // is never a default that is silently not there. An object or a list is
    // its JSON with the keys in order, so that two different ones are two
    // texts: String() said "[object Object]" of every object. Written here
    // and not asked of the value: a toString or a toJSON of the package's
    // is code, and is said as "(function)"
    out.default =
      typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
        ? value
        : value !== null && typeof value === "object"
          ? dataText(value)
          : String(value);
  }
  return out;
}

// plain data as one text: JSON, the keys of an object in order, and a
// function - which JSON leaves out, or calls when it is named toJSON - as a word
function dataText(value: unknown): string {
  if (typeof value === "function") return '"(function)"';
  if (Array.isArray(value)) return `[${value.map(dataText).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${dataText((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return typeof value === "number" && !Number.isFinite(value) ? JSON.stringify(String(value)) : (JSON.stringify(value) ?? "null");
}

function collectionSurface(pkg: PackageRecord, name: string, declared: unknown): CollectionSurface {
  const out: CollectionSurface = { name };
  // not a collection: said by its name alone, and refused where it is read (packages-content.ts)
  if (!declared || typeof declared !== "object") return out;
  const col = declared as { dir?: unknown; file?: unknown; kind?: unknown; url?: unknown; site?: unknown };
  if (col.dir !== undefined) out.dir = inRootText(pkg, col.dir);
  if (col.file !== undefined) out.file = inRootText(pkg, col.file);
  if (col.kind !== undefined) out.kind = String(col.kind);
  if (typeof col.url === "function") out.computedUrl = true;
  else if (col.url !== undefined) out.url = String(col.url);
  if (col.site !== undefined) out.site = (Array.isArray(col.site) ? col.site : [col.site]).map(String).sort();
  return out;
}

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
  if (pkg.settings && Object.keys(pkg.settings).length) out.settings = Object.keys(pkg.settings).sort().map((name) => settingSurface(name, pkg.settings![name]));
  if (pkg.commands && Object.keys(pkg.commands).length) out.commands = Object.keys(pkg.commands).sort();
  if (pkg.content && Object.keys(pkg.content).length) out.content = Object.keys(pkg.content).sort().map((name) => collectionSurface(pkg, name, pkg.content![name]));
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
  // `agents`: the hash of the package's notes (agentsHash, packages-build.ts).
  // Read from a file, so it is the build's to hand over and no part of what
  // the server computes again as it starts
  more: { pages?: string[]; behind?: string[]; notBehind?: string[]; over?: string[]; go?: Record<string, unknown> | null; heads?: PackageHeads; agents?: string | null } = {},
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
  if (more.agents) out.agents = more.agents;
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
  const text = readFileSync(file, "utf8");
  try {
    lock = JSON.parse(text);
  } catch (error) {
    throw refused("BORGO_E9012", `${PACKAGES_LOCK} is not JSON (${error instanceof Error ? error.message : String(error)}): write it again with \`borgo packages accept\``);
  }
  const l = lock as Partial<PackagesLock> | null;
  if (l && typeof l === "object" && typeof l.version === "number" && l.version !== PACKAGES_LOCK_VERSION) {
    throw refused(
      "BORGO_E9012",
      `${PACKAGES_LOCK} is in format ${terminalSafe(l.version, 20)}, and this borgo reads format ${PACKAGES_LOCK_VERSION}: what it accepted is not compared across formats. Run \`borgo packages accept\`, which says what the packages of this app add and writes the file again - read it, and commit it`,
    );
  }
  if (!l || typeof l !== "object" || l.version !== PACKAGES_LOCK_VERSION || !l.packages || typeof l.packages !== "object" || Array.isArray(l.packages)) {
    throw refused("BORGO_E9012", `${PACKAGES_LOCK} is not a lock this borgo wrote ({ "version": ${PACKAGES_LOCK_VERSION}, "packages": { ... } }): write it again with \`borgo packages accept\``);
  }
  // The file is what a person reviewed, so it is the text borgo writes of
  // what it parsed to, and nothing a parser and a reader take differently: a
  // key written twice, of which the parser keeps the last and the reader saw
  // the first; a key beside "packages". White space is the checkout's and
  // the formatter's, and the order of keys is whoever merged it last: what
  // is compared is the characters outside white space, as a count of each -
  // a key twice or a value spelled with escapes is more of them or others
  if (padded(text)) {
    throw refused(
      "BORGO_E9012",
      `${PACKAGES_LOCK} holds an empty line, or more than ${WIDEST_GAP} spaces in a row outside a string - white space that can push a line of it out of sight of whoever reads the file or a diff of it: write it again with \`borgo packages accept\`, and read what that prints`,
    );
  }
  if (squeezed(text) !== squeezed(lockText(l.packages as Record<string, PackageSurface>))) {
    throw refused(
      "BORGO_E9012",
      `${PACKAGES_LOCK} is not the text borgo writes for what it says - a key twice, a character written as an escape, or something added beside "version" and "packages" - so what a person read in it and what is compared may not be the same thing: write it again with \`borgo packages accept\`, and read what that prints`,
    );
  }
  return l as PackagesLock;
}

// The white space between the tokens of the lock is not compared, so it is
// bounded: no line that is empty before the last token, and no run of spaces
// and tabs longer than any indentation borgo or a formatter writes. A line
// pushed ten thousand lines down or five thousand columns right is the text
// borgo writes to a comparison of tokens, and not to a person
const WIDEST_GAP = 80;
function padded(json: string): boolean {
  const text = json.trimEnd();
  let quoted = false;
  let gap = 0;
  // a line with no token on it: true from a line break until a token is met
  let bare = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === "\n") {
      if (bare) return true;
      bare = true;
      gap = 0;
    } else if (ch === " " || ch === "\t") {
      if (++gap > WIDEST_GAP) return true;
    } else if (ch !== "\r") {
      bare = false;
      gap = 0;
      if (ch === '"') quoted = true;
    }
  }
  return false;
}

// the characters of a JSON text without the white space between its tokens, in one order
function squeezed(json: string): string {
  let out = "";
  let quoted = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i]!;
    if (quoted) {
      out += ch;
      if (ch === "\\") out += json[++i] ?? "";
      else if (ch === '"') quoted = false;
    } else if (ch === '"') {
      quoted = true;
      out += ch;
    } else if (ch !== " " && ch !== "\n" && ch !== "\r" && ch !== "\t") out += ch;
  }
  return [...out].sort().join("");
}

// What a surface says goes to a file a person reads and to a terminal: no
// string of it, and no key, holds a character that is not shown as it is.
// The record's own fields are held where the record is made; this is the
// rest - the names of a package's files, its root, what the Go half listed
function checkShown(surfaces: Record<string, PackageSurface>): void {
  const walk = (value: unknown, name: string, at: string): void => {
    if (typeof value === "string") {
      const odd = unseen(value);
      if (odd) {
        throw refused(
          "BORGO_E9023",
          `package ${terminalSafe(name, 80)}: ${terminalSafe(at, 120)} holds the character ${odd} in ${JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).slice(0, 200)} - ` +
            `a control, a change of the direction text is shown in, or a character with no width. ${PACKAGES_LOCK} is read by a person before it is accepted, and nothing in it is shown otherwise than it is: rename what carries it`,
        );
      }
    } else if (Array.isArray(value)) value.forEach((one) => walk(one, name, at));
    else if (value && typeof value === "object") {
      for (const [key, one] of Object.entries(value)) {
        walk(key, name, at ? `${at}, a key` : "a key");
        walk(one, name, at ? `${at}.${key}` : key);
      }
    }
  };
  for (const [name, surface] of Object.entries(surfaces)) {
    walk(name, name, "its name");
    walk(surface, name, "");
  }
}

export function lockText(surfaces: Record<string, PackageSurface>): string {
  const packages: Record<string, unknown> = {};
  for (const name of Object.keys(surfaces).sort()) packages[name] = canonical(surfaces[name]);
  return JSON.stringify({ version: PACKAGES_LOCK_VERSION, packages }, null, 2) + "\n";
}

const cut = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text === undefined ? "nothing" : text.length > 400 ? `${text.slice(0, 400)}...` : text;
};

// what differs between what is accepted and what the packages are now, one
// line each: "package cms: mount: accepted "/admin", now "/account""
// `whole`: nothing is cut short - what `borgo packages accept` prints, which
// is all a person has to read before the file says it. Every line is safe to
// print, whatever the file somebody wrote holds
export function lockDifferences(lock: PackagesLock | null, surfaces: Record<string, PackageSurface>, whole = false): string[] {
  // in full, a package that is new is many lines: each is made safe by
  // itself, so that the breaks borgo wrote stay breaks and the text is read
  // as lines - made safe whole it was one line of any length, at the one
  // moment a person is asked to read it. A break a package wrote is inside
  // a JSON string, and is written there as an escape
  if (whole) {
    return differences(lock, surfaces, true).map((text) =>
      text
        .split("\n")
        .map((line) => terminalSafe(line, 200_000))
        .join("\n"),
    );
  }
  return differences(lock, surfaces, false).map((line) => terminalSafe(line, 4000));
}
function differences(lock: PackagesLock | null, surfaces: Record<string, PackageSurface>, whole: boolean): string[] {
  const short = whole ? (value: unknown) => JSON.stringify(value) ?? "nothing" : cut;
  const out: string[] = [];
  const accepted = lock?.packages ?? {};
  for (const name of Object.keys(surfaces).sort()) {
    const now = canonical(surfaces[name]) as Record<string, unknown>;
    if (!Object.hasOwn(accepted, name)) {
      out.push(`package ${name}: not accepted yet - it adds ${whole ? JSON.stringify(now, null, 2).replaceAll("\n", "\n  ") : short(now)}`);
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
export const lockMode: { write: boolean; collect: string[] | null; say: ((lines: string[]) => void) | null } = { write: false, collect: null, say: null };

// The gate. Exact in both directions: a package that adds what the lock does
// not have is refused, and so is a lock that takes what no package adds
export function checkLock(surfaces: Record<string, PackageSurface>, dir = process.cwd()): void {
  checkShown(surfaces);
  if (lockMode.write) {
    const text = lockText(surfaces);
    const file = join(dir, PACKAGES_LOCK);
    if (Object.keys(surfaces).length === 0 && !existsSync(file)) return;
    // said before it is written: accepting is reading this. Against the file
    // as it stands; a file that cannot be read - another format, edited by
    // hand - accepted nothing, and everything is said in full
    let before: PackagesLock | null = null;
    let unread: string | null = null;
    try {
      before = readLock(dir);
    } catch (error) {
      unread = `${PACKAGES_LOCK} as it stands is not compared, and everything the packages add is listed: ${terminalSafe(error instanceof Error ? error.message.split("\n")[0] : error, 400)}`;
    }
    const lines = lockDifferences(before, surfaces, true);
    lockMode.say?.(unread ? [unread, ...lines] : lines);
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
// `say` is handed what is about to be accepted - the differences from the
// file as it stands, each in full - before the file is written
export async function acceptPackages(dir = process.cwd(), say?: (lines: string[]) => void): Promise<PackagesLock | null> {
  const { generateManifest } = await import("./build");
  const cwd = process.cwd();
  lockMode.write = true;
  lockMode.say = say ?? null;
  try {
    if (cwd !== dir) process.chdir(dir);
    await generateManifest(false);
  } finally {
    lockMode.write = false;
    lockMode.say = null;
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

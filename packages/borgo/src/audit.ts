// borgo audit: is this app safe to expose. A linter for the mistakes borgo
// knows by name - a protection switched off in a file a production server
// reads, a secret committed or shipped to the browser, a policy written wide,
// a version below a floor - and not a scanner: it runs no code of the app,
// opens no connection, and a clean run says "none of the mistakes on the
// list". Where borgo doctor asks the machine (will it run), this reads the
// files that travel with the app. Every check is a function over an
// injectable AuditEnv, as doctor's are over a DoctorEnv.
//
// No finding carries a secret's value: a file, a line, a name and a mask.
// (docs/design/audit.md, docs/security.md)
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, statSync, writeFileSync, type Dirent, type Stats } from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { asksFill, fillGuards } from "./audit-fill";
import { asWritten, gitWorkTree, hardenedGit, listedRefused, pathRefused, programOutside, typedRoot, walkTyped } from "./child-env";
import { banner, c, g, version as BORGO_VERSION } from "./colors";
import { secretFileReason, SNIFFS } from "./deploy-secrets";
import { declaredFloor, FLOORS, parseVersion, versionAtLeast } from "./doctor";
import { BorgoError } from "./errors";
import { terminalSafe } from "./packages-conventions";
import { containedPath } from "./upgrade";
import { CSP_DEFAULT, cspSetting } from "./util";

export const AUDIT_GROUPS = ["config", "secrets", "csp", "images", "versions", "code", "deps"] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];
export type Severity = "high" | "medium" | "low" | "info";
const SEVERITIES: Severity[] = ["high", "medium", "low", "info"];

// The checks, by the id a finding carries, --accept takes and the docs list.
// An id keeps its meaning; a release may add one.
export const AUDIT_CHECKS: Record<string, { severity: Severity | "as the tool says"; what: string }> = {
  "config/bunfig-preload": { severity: "info", what: "bunfig.toml preloads files: bun runs them before every command started in the folder, borgo's included" },
  "config/session-secret-weak": { severity: "high", what: "SESSION_SECRET is written in a file and is shorter than 32 bytes, or a placeholder" },
  "config/dev-switch": { severity: "high", what: "BORGO_DEV is on in a file a production server reads" },
  "config/csrf-off": { severity: "high", what: "BORGO_CSRF switches both CSRF checks off" },
  "config/cookie-not-secure": { severity: "high", what: "SESSION_SECURE is off: the session cookie travels over plain http" },
  "config/trusted-proxies-all": { severity: "high", what: "BORGO_TRUSTED_PROXIES trusts every address" },
  "config/compose-service-public": { severity: "high", what: "the compose file publishes a service that is not the app on every interface" },
  "config/origin-not-https": { severity: "medium", what: "BORGO_ORIGIN is an http:// address that is not this machine" },
  "config/security-headers-off": { severity: "medium", what: "BORGO_SECURITY_HEADERS drops the security headers and the policy" },
  "config/ws-no-origin": { severity: "medium", what: "BORGO_WS_ALLOW_NO_ORIGIN admits every WebSocket caller that sends no Origin" },
  "config/metrics-open": { severity: "medium", what: "BORGO_METRICS is on and the same server is given no BORGO_METRICS_TOKEN" },
  "config/metrics-token-weak": { severity: "medium", what: "BORGO_METRICS_TOKEN is shorter than 16 bytes, or a placeholder" },
  "config/trusted-proxies-wide": { severity: "medium", what: "BORGO_TRUSTED_PROXIES trusts a range of more than 65,536 addresses in IPv4 (wider than /16), or more than 65,536 networks in IPv6 (wider than /48)" },
  "config/trusted-proxies-private": { severity: "low", what: "BORGO_TRUSTED_PROXIES trusts every private address" },
  "config/compose-port-public": { severity: "low", what: "the compose file publishes the app's port on every interface" },
  "secrets/client-bundle-value": { severity: "high", what: "the value of a server variable is in a file of public/" },
  "secrets/env-tracked": { severity: "high", what: "an environment file is tracked by git" },
  "secrets/file-tracked": { severity: "high", what: "a file that holds keys or sign-ins by its name is tracked by git" },
  "secrets/token-in-file": { severity: "high", what: "a file - tracked by git, or from outside present in the folder - holds a private key or a token of a known shape" },
  "secrets/client-bundle-name": { severity: "medium", what: "the name of a secret variable is in a file of public/assets or public/" },
  "secrets/named-value": { severity: "medium", what: "a tracked configuration file gives a variable named as a secret a literal value" },
  "secrets/env-not-ignored": { severity: "medium", what: "an environment file is neither tracked nor ignored by git" },
  "secrets/env-present": { severity: "medium", what: "a folder audited from outside holds an environment file with values that read as secrets; whether git tracks it was not checked" },
  "secrets/file-present": { severity: "medium", what: "a folder audited from outside holds a file that by its name holds keys or sign-ins; whether git tracks it was not checked" },
  "csp/script-unrestricted": { severity: "high", what: "BORGO_CSP has neither script-src nor default-src" },
  "csp/script-unsafe-inline": { severity: "high", what: "scripts are allowed 'unsafe-inline' with no nonce or hash beside it" },
  "csp/script-unsafe-eval": { severity: "high", what: "scripts are allowed 'unsafe-eval'" },
  "csp/script-wildcard": { severity: "high", what: "scripts are allowed from * or from a whole scheme" },
  "csp/script-data": { severity: "high", what: "scripts are allowed from data: or blob:" },
  "csp/off": { severity: "medium", what: "BORGO_CSP switches the policy off" },
  "csp/wildcard": { severity: "medium", what: "a directive allows * or a whole scheme" },
  "csp/http-source": { severity: "medium", what: "a source is fetched in clear text" },
  "csp/missing-object-src": { severity: "medium", what: "the policy has no object-src and no default-src" },
  "csp/missing-base-uri": { severity: "medium", what: "the policy has no base-uri" },
  "csp/missing-frame-ancestors": { severity: "low", what: "the policy has no frame-ancestors" },
  "csp/script-host-wildcard": { severity: "low", what: "scripts are allowed from every name under a domain" },
  "csp/wildcard-passive": { severity: "low", what: "images, media or fonts are allowed from * or a whole scheme" },
  "csp/package-origins": { severity: "info", what: "the origins a package adds to the policy, from packages.lock.json" },
  "csp/page-origins": { severity: "info", what: "the origins a page or a layout adds to the policy of its pages, as far as its csp export is written out" },
  "images/remote-http": { severity: "medium", what: "runtime.remote fetches pictures in clear text" },
  "images/remote-wildcard": { severity: "medium", what: "runtime.remote allows every name under a domain" },
  "images/remote-private-host": { severity: "medium", what: "runtime.remote names a host of a private network or this machine" },
  "versions/bun-image": { severity: "medium", what: "the Dockerfile builds or runs on a bun below borgo's floor" },
  "versions/go-image": { severity: "medium", what: "the Dockerfile builds on a go below borgo's floor" },
  "versions/react-floor": { severity: "medium", what: "the app asks for a react below borgo's floor" },
  "versions/borgo-major-behind": { severity: "medium", what: "the app asks for a major of borgo-framework that no longer gets fixes" },
  "versions/borgo-halves-differ": { severity: "medium", what: "package.json and go.mod name two different releases of borgo" },
  "versions/go-directive": { severity: "low", what: "the go line of go.mod is below borgo's floor" },
  "versions/image-unpinned": { severity: "low", what: "the Dockerfile builds from an image with no tag, with latest, or with a tag only a build argument says" },
  "code/fill-unguarded": { severity: "medium", what: "a middleware in Go lets the call of a kept component (borgo.IsFill) past the check it makes of everybody else" },
  "deps/npm": { severity: "as the tool says", what: "a known vulnerability of an npm dependency, as bun audit reports it (--deps)" },
  "deps/go": { severity: "as the tool says", what: "a known vulnerability of a Go module, as govulncheck reports it (--deps)" },
};

export type Finding = {
  id: string;
  group: AuditGroup;
  severity: Severity;
  file?: string;
  line?: number;
  message: string;
  fix: string;
  accepted?: { reason: string; date: string };
  // an acceptance is written for this id in this file, and not for this finding: it is new, or what was accepted changed
  changed?: true;
};
// standing: a limit of the check itself, the same in every run that does the group - not something this app is missing
// standing: a limit of the command, said in every run. asked: something this run was told to
// do and could not - a file too large to read, a tool of --deps that did not answer: the run is then not ok
export type NotChecked = { group: AuditGroup; what: string; why: string; standing?: true; asked?: true };

export type AuditEnv = {
  root: string;
  // a file of the app as text, by its path from the root; null when it is not
  // there, is larger than this reads, or its path leads outside the app. Never
  // an absolute path: what a folder names is the folder's, or is not read
  // listed: the path is one the system or git listed, not one a file of the folder wrote
  readFile: (path: string, listed?: boolean) => string | null;
  // the file the user named with --env, wherever it is: the only read that is not the folder's
  readUserFile: (path: string) => string | null;
  // the files met that are larger than this reads, by path
  tooLarge?: () => string[];
  // files of settings that hold NULs or a mark of UTF-16 and lines of plain bytes too: read as bytes
  unsure?: () => string[];
  // from outside: the regular files met that have more than one name (hard links), which were not read
  secondNames?: () => string[];
  // the first bytes of a file of the app
  // listed: the path is one the system or git listed, not one a file of the folder wrote
  // "head": a listed path of which only the start is wanted - nothing is said of it here, the read of the whole says it
  readBytes: (path: string, max: number, listed?: boolean | "head") => Uint8Array | null;
  // from outside: what of the folder was not read, each with its reason - asked: it fails the run
  skip?: (path: string, reason: string, asked?: boolean, folder?: boolean) => void;
  skipped?: () => NotRead[];
  exists: (path: string) => boolean;
  // every file under dir, as paths from dir, up to max of them
  listTree: (dir: string, max: number) => string[];
  // null for both where the app is not in a git work tree
  // refused: why git was not started, where the folder only looks like a repository
  // present: from outside, where git is not started - the regular files of the folder itself, by a
  // bounded walk that follows no link; more: the walk stopped at its bound with files left
  git: { tracked: () => string[] | null; ignored: (paths: string[]) => string[] | null; refused?: () => string | null; present?: () => { files: string[]; more: boolean; max: number } | null };
  which: (cmd: string) => string | null;
  // run in the app's root, with an environment of allowed names and the ones
  // pinned; null when it could not be started
  // err: what the program wrote on its error stream, where it was kept
  // set: written over the developer's environment, which the program otherwise gets whole
  exec: (cmd: string[], timeoutMs: number, set?: Record<string, string>) => { code: number; out: string; err?: string } | null;
  today: () => string;
  // whether a path of the app is a link, which is not followed out of it
  isLink?: (path: string, listed?: boolean) => boolean;
  // the names of the files of one folder of the app, and not of the ones below it
  listDir?: (dir: string) => string[];
  // the paths this reader was asked for and did not read, because they lead out of the folder
  outside?: () => string[];
  // the salt of a new acceptance, 32 hex: random where this is not given
  salt?: () => string;
  // the links met under a folder when it was listed, or the folder itself when it is one: not followed, and to be said
  linksUnder?: (dir: string) => string[];
  // milliseconds, for the bound on how long the tracked files are read
  now?: () => number;
};

const MAX_TEXT = 2 * 1024 * 1024;
const MAX_ASSET = 8 * 1024 * 1024;
const MAX_TRACKED = 20_000;
const MAX_ASSETS = 2_000;
const SNIFFED = 1024 * 1024;
// what one run reads of the files git tracks, in time: the rest is said
const TRACKED_MS = 20_000;
const HITS_PER_FILE = 5;

// THE FIRST BYTES OF A FILE NEVER DECIDE ALONE HOW IT IS READ. A mark of UTF-16 over plain
// ASCII, or zeros in every other place at the top, made a file "two bytes a character": its
// tokens were decoded into nothing and the run was ok - while bun loaded the same file and a
// shell ran it. So a search reads every file as the bytes it is, always, and where there is
// any sign of two bytes a character - a mark, or one NUL anywhere - reads it also as UTF-16 of
// each order and with its NULs taken out. Whatever any reading holds is found.
const utf16Mark = (bytes: Uint8Array): "le" | "be" | null => (bytes.length < 2 ? null : bytes[0] === 0xff && bytes[1] === 0xfe ? "le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "be" : null);

/**
 * Every way the bytes of a file may be text, each as bytes a search for ASCII
 * can read: the bytes as they are, first and always; then, only for a file
 * with a mark of UTF-16 or a NUL in it, its UTF-16 reading in each order (one
 * byte in front of such text makes it the other order's) and the bytes with
 * the mark and the NULs taken out.
 */
export function readings(bytes: Uint8Array): Uint8Array[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const mark = utf16Mark(buffer) !== null;
  if (!mark && !buffer.includes(0)) return [bytes];
  const pairs = Buffer.from(buffer.subarray(0, buffer.length & ~1));
  const le = Buffer.from(pairs.toString("utf16le"), "utf8");
  const be = Buffer.from(Buffer.from(pairs).swap16().toString("utf16le"), "utf8");
  const bare = (mark ? buffer.subarray(2) : buffer).filter((byte) => byte !== 0);
  return [bytes, le, be, bare];
}

/**
 * The one text of a file, for a reader that needs one, and whether that could
 * be told. No NUL: UTF-8 (a mark of either kind in front is not part of the
 * text). NULs, and nowhere three bytes of plain ASCII in a row: UTF-16 of the
 * order its mark or its NULs say - text two bytes a character has a NUL or a
 * byte that is no ASCII between any two of them. Anything else cannot be told:
 * the text is then every reading of the bytes, one after the other (so that a
 * line or a value any of them holds is met), and `unsure` says so.
 */
export function decodeChecked(bytes: Uint8Array): { text: string; unsure: boolean } {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const mark = utf16Mark(buffer);
  const plain = (from: Uint8Array) => {
    const text = Buffer.from(from.buffer, from.byteOffset, from.length).toString("utf8");
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  };
  if (!buffer.includes(0)) return { text: plain(mark ? buffer.subarray(2) : buffer), unsure: false };
  let run = 0;
  let even = 0;
  let odd = 0;
  let mixed = false;
  for (let i = mark ? 2 : 0; i < buffer.length; i++) {
    const byte = buffer[i]!;
    if (byte === 0) i % 2 ? odd++ : even++;
    run = byte >= 0x20 && byte < 0x7f ? run + 1 : 0;
    if (run >= 3) {
      mixed = true;
      break;
    }
  }
  if (mixed) return { text: readings(bytes).map(plain).join("\n"), unsure: true };
  const body = Buffer.from(buffer.subarray(0, buffer.length & ~1));
  const text = ((mark ?? (odd >= even ? "le" : "be")) === "be" ? body.swap16() : body).toString("utf16le");
  return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, unsure: false };
}

/** The text of a file: UTF-8, with or without its mark, or UTF-16 of either order. */
export function decodeText(bytes: Uint8Array): string {
  return decodeChecked(bytes).text;
}

/** own: started inside the folder, one's own project. untrusted: the folder was named from another one. */
export type Trust = "own" | "untrusted";

// The calls this reader makes on the disk, each with the path first: the
// tests of the untrusted mode put a layer here that fails on any path that is
// not the folder's
export type FsLayer = {
  statSync: (path: string) => Stats;
  lstatSync: (path: string) => Stats;
  readFileSync: (path: string) => Buffer;
  readdirSync: (path: string) => Dirent[];
  realpathSync: (path: string) => string;
  readlinkSync: (path: string) => string;
  openSync: (path: string) => number;
  existsSync: (path: string) => boolean;
};
const NODE_FS: FsLayer = {
  statSync: (path) => statSync(path),
  lstatSync: (path) => lstatSync(path),
  readFileSync: (path) => readFileSync(path),
  readdirSync: (path) => readdirSync(path, { withFileTypes: true }),
  realpathSync: (path) => realpathSync(path),
  readlinkSync: (path) => readlinkSync(path),
  openSync: (path) => openSync(path, "r"),
  existsSync: (path) => existsSync(path),
};

// the checks that read what git lists, for the line that says they were not done
// the only folders the walk of a folder audited from outside does not enter: what is installed, and the histories of version control
const NEVER_READ = /^(node_modules|\.git|\.hg|\.svn)$/;
const NEEDS_GIT = ["secrets/token-in-file", "secrets/env-tracked", "secrets/file-tracked", "secrets/named-value", "secrets/env-not-ignored"];
const UNTRUSTED_GIT = `no program is started in a folder audited from outside, git included, so which files are tracked and which are ignored is not known. Not done here: ${NEEDS_GIT.join(", ")}. Run borgo audit inside the project for these - which trusts the project as running git in it does`;

// cwd: where --env paths are read from. maxWalk: how many files of a folder audited from outside are listed
export const realAuditEnv = (root: string = process.cwd(), options: { trust?: Trust; fs?: FsLayer; cwd?: string; maxWalk?: number } = {}): AuditEnv => {
  const trust = options.trust ?? "own";
  const fs = options.fs ?? NODE_FS;
  const windows = process.platform === "win32";
  const fold = (path: string) => (windows ? path.toLowerCase() : path);
  const under = (parent: string, child: string) => fold(child) === fold(parent) || fold(child).startsWith(fold(parent.endsWith(sep) ? parent : parent + sep));
  let top: string | null | undefined;
  const rootReal = (): string | null => {
    if (top === undefined) {
      // From outside the root is the text the walk of the typed path approved, and is not
      // resolved: where a name really leads is never asked. One's own project is resolved,
      // to tell a link that stays inside it from one that leaves
      if (trust === "untrusted") top = resolve(root);
      else {
        try {
          top = fs.realpathSync(root);
        } catch {
          top = null;
        }
      }
    }
    return top;
  };
  const escaped = new Set<string>();
  const large = new Set<string>();
  // files of settings whose encoding could not be told: read as their bytes, and said
  const unsure = new Set<string>();
  const told = (path: string, bytes: Uint8Array): string => {
    const read = decodeChecked(bytes);
    if (read.unsure) unsure.add(path.replaceAll("\\", "/"));
    return read.text;
  };
  // From outside, a regular file with more than one name: a hard link shows the content of
  // a file that may be anywhere on the volume, and nothing tells it from the folder's own
  const twice = new Set<string>();
  const secondName = (path: string, stat: Stats): boolean => {
    if (trust !== "untrusted" || !(stat.nlink > 1)) return false;
    twice.add(path.replaceAll("\\", "/"));
    return true;
  };
  const linksSeen = new Map<string, string[]>();
  // A symbolic link, or a junction of Windows: a name whose real place is another. It is
  // known by reading the name itself - lstat, and readlink, which answers for anything that
  // leads elsewhere - and never by resolving it: to resolve a name is to ask the place it
  // leads to, and on Windows that place may be a share on a host the folder chose
  const isLinkAt = (full: string): boolean => {
    try {
      if (fs.lstatSync(full).isSymbolicLink()) return true;
    } catch {
      return false;
    }
    if (!windows) return false;
    try {
      fs.readlinkSync(full);
      return true;
    } catch {
      return false;
    }
  };
  // what a folder on the way to a file is: plain, a link that stays in the folder, or one that is not followed
  const folders = new Map<string, boolean>();
  /**
   * THE way to a file of the folder, for every read below: a path that a file
   * of the folder - or git, or a walk of it - gave. There is no branch for an
   * absolute path, in either mode. The text is refused first (absolute, a
   * share, a drive, a device, a ..), and nothing is asked of the disk for a
   * refused one; then each name on the way is looked at without following it,
   * and a link is followed only in one's own project and only when it stays
   * inside the folder. null: not read, and kept to be said.
   */
  // listed: the path is one the system or git listed - the name of a file that is there - and
  // not text a file of the folder wrote. A device's name or a trailing dot is then a name like
  // another, and on Windows the path is given to the system as written
  const inside = (path: string, listed = false): string | null => {
    const key = path.replaceAll("\\", "/");
    const no = () => {
      escaped.add(key);
      return null;
    };
    if ((listed ? listedRefused(path) : pathRefused(path)) !== null) return no();
    const real = rootReal();
    if (real === null) return null;
    const base = listed ? asWritten(real) : real;
    const names = path.split(listed && !windows ? /\// : /[\\/]/).filter((name) => name !== "" && name !== ".");
    let at = base;
    for (let i = 0; i < names.length; i++) {
      at = join(at, names[i]!);
      const last = i === names.length - 1;
      const known = last ? undefined : folders.get(at);
      if (known === true) continue;
      if (known === false) return no();
      let link: boolean;
      try {
        fs.lstatSync(at);
        link = isLinkAt(at);
      } catch {
        // not there: nothing to read, and nothing below it either
        return join(base, ...names);
      }
      let ok = !link;
      if (link && trust === "own") {
        try {
          ok = under(real, fs.realpathSync(at).replace(/^\\\\\?\\/, ""));
        } catch {
          ok = false;
        }
      }
      if (!last) folders.set(at, ok);
      if (!ok) return no();
    }
    return at;
  };
  // THE SINK. From outside, whatever in the folder is not read goes through here, with its
  // path and its true reason, and is said in the report: counted, named, and - unless it is
  // one of the few things never read (asked: false) - it makes the run not ok. A skip that
  // does not come here is a way for a folder to end on "ok" with its secrets unread.
  // In one's own project nothing comes here: git says what the files are.
  const unread = new Map<string, { reason: string; asked: boolean; folder: boolean }>();
  const skip = (path: string, reason: string, asked = true, folder = false) => {
    if (trust !== "untrusted") return;
    const key = windows ? path.replaceAll("\\", "/") : path;
    if (!unread.has(key)) unread.set(key, { reason, asked, folder });
  };
  // From outside, in place of git's list: every regular file of the folder, by a walk that
  // follows no link. Left out by name are only what is installed (node_modules) and the
  // histories of version control - never read, and said by path. The names are the ones the
  // system listed: none is refused for how it is written
  let walked: { files: string[]; more: boolean; max: number } | undefined;
  const present = () => {
    if (walked !== undefined) return walked;
    const base = rootReal();
    const max = options.maxWalk ?? MAX_TRACKED;
    const files: string[] = [];
    let more = false;
    let folders = 0;
    const walk = (at: string, prefix: string, depth: number) => {
      if (more) return;
      const here = prefix === "" ? "." : prefix.slice(0, -1);
      if (depth > 40 || ++folders > 50_000) {
        more = true;
        skip(here, "a folder past the bound of the walk (40 levels, 50,000 folders): not listed", true, true);
        return;
      }
      let entries: Dirent[];
      try {
        entries = fs.readdirSync(at);
      } catch {
        skip(here, "a folder that could not be listed", true, true);
        return;
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (more) return;
        const path = `${prefix}${entry.name}`;
        const full = join(at, entry.name);
        if (entry.isSymbolicLink() || isLinkAt(full)) skip(path, "a link: not followed, and what it names is not this folder's");
        else if (entry.isDirectory()) {
          if (NEVER_READ.test(entry.name)) skip(path, entry.name === "node_modules" ? "installed packages (node_modules): never read" : "the history of a version control system: never read", false, true);
          else walk(full, `${path}/`, depth + 1);
        } else if (entry.isFile()) {
          if (files.length >= max) more = true;
          else files.push(path);
        } else skip(path, "not a regular file (a pipe, a socket or a device): not opened");
      }
    };
    if (base !== null) walk(asWritten(base), "", 0);
    return (walked = { files, more, max });
  };
  // git is started only in one's own project, in a work tree found by reading,
  // and then with every setting that names a program off
  let trackedFiles: string[] | null | undefined;
  let tree: ReturnType<typeof gitWorkTree> | undefined;
  const workTree = () => (tree === undefined ? (tree = gitWorkTree(root)) : tree);
  const git = (args: string[]): { code: number; out: string } | null => {
    const found = workTree();
    return found !== null && "top" in found ? hardenedGit(root, args) : null;
  };
  return {
    root,
    readFile: (path, listed = false) => {
      const full = inside(path, listed);
      if (full === null) return null;
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile() || secondName(path, stat)) return null;
        // what is served may be large; a file of configuration over the size its readers stop at
        // is not read at all, and is said: read and then skipped, it was a check switched off in silence
        if (stat.size > (/^public[\\/]/.test(path) ? MAX_ASSET : MAX_TEXT)) {
          large.add(path.replaceAll("\\", "/"));
          return null;
        }
        return told(path, fs.readFileSync(full));
      } catch {
        return null;
      }
    },
    // The file --env names: the user typed it, so it is read from where it was typed - the
    // working directory, never the audited folder - and may be anywhere. Nothing a file of
    // a folder says comes here. One that lands inside a folder audited from outside is a
    // file of that folder, and is read as every other one there: no link, no second name
    readUserFile: (path) => {
      try {
        const full = resolve(options.cwd ?? root, path);
        if (trust === "untrusted") {
          // R4-8: whether the file is in the folder is not asked of the text - a share, a short name, a
          // device path or another case all spell the same file. Every name the path adds to the folder
          // this was started in is read with lstat first: a link at any of them is refused, and so is a
          // file with a second name
          const below = relative(resolve(root), full);
          const within = below !== "" && !below.startsWith("..") && !isAbsolute(below);
          const names = within ? fs : { lstatSync, readlinkSync };
          const walked = walkTyped(options.cwd ?? root, path, "file", names);
          if (!("full" in walked) || walked.nlink > 1) return null;
          const held = names.lstatSync(walked.full);
          if (!held.isFile() || held.size > MAX_ASSET) return null;
          return told(path, (within ? fs.readFileSync : readFileSync)(walked.full));
        }
        const stat = statSync(full);
        if (!stat.isFile() || stat.size > MAX_ASSET) return null;
        return told(path, readFileSync(full));
      } catch {
        return null;
      }
    },
    readBytes: (path, max, how = false) => {
      const listed = how === true;
      const full = inside(path, how !== false);
      if (full === null) {
        if (listed) skip(path, "its path leads out of the folder or through a link: not read");
        return null;
      }
      let fd: number | undefined;
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) {
          if (listed) skip(path, "not a regular file (a pipe, a socket or a device): not opened");
          return null;
        }
        // said by its own line
        if (secondName(path, stat)) return null;
        // asked for whole, and larger than is read: not read in part and passed as read
        if (listed && trust === "untrusted" && stat.size > max) {
          skip(path, `too large: over ${max / 1024 / 1024} MiB, not read`);
          return null;
        }
        fd = fs.openSync(full);
        // of the file's size where it is smaller: a megabyte zeroed for each tracked file was most of a run
        const size = Math.min(max, stat.size);
        const buffer = Buffer.allocUnsafe(size);
        const read = readSync(fd, buffer, 0, size, 0);
        return buffer.subarray(0, read);
      } catch {
        if (listed) skip(path, "a file that could not be opened");
        return null;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },
    exists: (path) => {
      const full = inside(path);
      try {
        return full !== null && fs.existsSync(full);
      } catch {
        return false;
      }
    },
    listTree: (dir, max) => {
      const full = inside(dir);
      if (full === null) return [];
      const out: string[] = [];
      const links: string[] = [];
      linksSeen.set(dir.replaceAll("\\", "/"), links);
      const walk = (at: string, prefix: string) => {
        let entries: Dirent[];
        try {
          entries = fs.readdirSync(at);
        } catch {
          return;
        }
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
          if (out.length >= max) return;
          // a link - a junction too - is not followed: what it names is not of this folder. It is kept, to be said
          if (entry.isSymbolicLink() || isLinkAt(join(at, entry.name))) links.push(`${prefix}${entry.name}`);
          else if (entry.isDirectory()) walk(join(at, entry.name), `${prefix}${entry.name}/`);
          else if (entry.isFile()) out.push(`${prefix}${entry.name}`);
        }
      };
      walk(full, "");
      return out;
    },
    linksUnder: (dir) => {
      const key = dir.replaceAll("\\", "/");
      if (pathRefused(dir) !== null) return [];
      const base = rootReal();
      if (base === null) return [];
      // the folder itself, or one above it inside the app, may be the link
      const parts = key.split("/");
      for (let i = 1; i <= parts.length; i++) if (isLinkAt(join(base, ...parts.slice(0, i)))) return [parts.slice(0, i).join("/")];
      return (linksSeen.get(key) ?? []).map((name) => `${key}/${name}`);
    },
    listDir: (dir) => {
      const full = dir === "" ? rootReal() : inside(dir);
      if (full === null) return [];
      try {
        return fs.readdirSync(full).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
      } catch {
        return [];
      }
    },
    git:
      trust === "untrusted"
        ? { tracked: () => null, ignored: () => null, refused: () => UNTRUSTED_GIT, present }
        : {
            tracked: () => {
              if (trackedFiles !== undefined) return trackedFiles;
              const answer = git(["ls-files", "-z"]);
              if (!answer || answer.code !== 0) return (trackedFiles = null);
              return (trackedFiles = answer.out.split("\0").filter(Boolean));
            },
            ignored: (paths) => {
              if (!paths.length) return [];
              const answer = git(["check-ignore", "--", ...paths]);
              // 0: some are ignored, 1: none is, anything else: no answer
              if (!answer || answer.code > 1) return null;
              return answer.out.split(/\r?\n/).filter(Boolean);
            },
            refused: () => {
              const found = workTree();
              return found !== null && "refused" in found ? found.refused : null;
            },
          },
    // one's own project only: found on a PATH with the folder taken out of it, and run with the
    // developer's whole environment - the tool is theirs, and so are its settings
    which: (cmd) => (trust === "untrusted" ? null : programOutside(root, cmd)),
    exec: (cmd, timeoutMs, set = {}) => {
      if (trust === "untrusted") return null;
      const program = programOutside(root, cmd[0]!);
      if (program === null) return null;
      try {
        const proc = Bun.spawnSync({ windowsHide: true, cmd: [program, ...cmd.slice(1)], cwd: root, stdout: "pipe", stderr: "pipe", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...set } });
        return { code: proc.exitCode ?? 1, out: proc.stdout.toString(), err: proc.stderr.toString().slice(0, 8000) };
      } catch {
        return null;
      }
    },
    today: () => new Date().toISOString().slice(0, 10),
    outside: () => [...escaped],
    tooLarge: () => [...large],
    unsure: () => [...unsure],
    secondNames: () => [...twice],
    skip,
    skipped: () => [...unread].map(([path, held]) => ({ path, ...held })),
    isLink: (path, listed = false) => {
      if ((listed ? listedRefused(path) : pathRefused(path)) !== null) return false;
      const base = rootReal();
      try {
        return base !== null && fs.lstatSync(join(listed ? asWritten(base) : base, path)).isSymbolicLink();
      } catch {
        return false;
      }
    },
    now: () => performance.now(),
  };
};

// ---------------------------------------------------------------------------
// what is shown of a value: never the value

// Nothing of the value: the class its length is in. Two characters of a
// token are its issuer's prefix at best, and a guess's first step at worst
export function maskSecret(value: string): string {
  const n = value.length;
  return n < 16 ? "(under 16 characters)" : n < 32 ? "(16 to 31 characters)" : n < 64 ? "(32 to 63 characters)" : "(64 characters or more)";
}

// A name, a path or a word of a file, or what a tool answered, as a terminal
// may be shown it: what is not printable ASCII - a control, an escape, a
// character that turns the direction of the line - is a "?"
export const safe = (text: string, max = 160) => text.replace(/[^\x20-\x7e]/g, "?").slice(0, max);

// What a finding was found on, for an acceptance to be pinned to: said is
// text with no secret in it; secret is the value, which is never stored
type Evidence = { said: string; secret?: string };
const EVIDENCE = new WeakMap<Finding, Evidence>();
// how many more findings of the same kind the file held past the ones listed: an acceptance counts them too
const MORE = new WeakMap<Finding, number>();

const finding = (id: string, message: string, fix: string, at: { file?: string; line?: number; evidence?: Evidence } = {}, severity?: Severity): Finding => {
  const made: Finding = {
    id,
    group: id.split("/")[0] as AuditGroup,
    severity: severity ?? (AUDIT_CHECKS[id]!.severity as Severity),
    ...(at.file !== undefined ? { file: at.file } : {}),
    ...(at.line !== undefined ? { line: at.line } : {}),
    message,
    fix,
  };
  EVIDENCE.set(made, at.evidence ?? { said: message });
  return made;
};

// ---------------------------------------------------------------------------
// the environment a production server is started from, as far as files say it

// literal: written in single quotes, where a $ is a $. unresolved: the
// variables the value names that no file here sets
export type EnvVars = Map<string, { value: string; line: number; literal?: boolean; unresolved?: string[] }>;
// unit: the sources one server is started from together - the app's own
// environment files, or one service of a compose file with its env_file
type Source = { file: string; vars: EnvVars; production: boolean; unit: string };

/** KEY=value lines, as bun and docker read them: export, quotes, a comment after an unquoted value. */
export function parseEnvFile(text: string): EnvVars {
  const out: EnvVars = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    let value = m[2]!.trim();
    const quote = value[0];
    const quoted = (quote === '"' || quote === "'" || quote === "`") && value.indexOf(quote, 1) > 0;
    if (quoted) value = value.slice(1, value.indexOf(quote!, 1));
    else value = value.replace(/\s+#.*$/, "").trim();
    out.set(m[1]!, { value, line: i + 1, ...(quoted && quote === "'" ? { literal: true } : {}) });
  }
  return out;
}

const PRODUCTION_ENV_FILES = [".env", ".env.production", ".env.local", ".env.production.local"];
const OTHER_ENV_FILES = [".env.development", ".env.development.local", ".env.test", ".env.test.local"];
const COMPOSE_NAME = /^(docker-)?compose(\.[A-Za-z0-9_-]+)*\.ya?ml$/i;
// a file named for development or tests is not what a production server is started from
const NOT_PRODUCTION = /(^|[._-])(dev|development|devel|local|test|tests|testing|e2e|ci|example|sample)([._-]|$)/i;
// without a listing of the folder: the names compose reads by itself, and the usual ones of a deploy
const COMPOSE_GUESSES = ["docker-compose", "compose"].flatMap((base) => ["", ".override", ".prod", ".production", ".staging", ".deploy", ".live"].flatMap((mid) => [`${base}${mid}.yml`, `${base}${mid}.yaml`]));

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function composeDoc(text: string): Dict | null {
  try {
    const value: unknown = Bun.YAML.parse(text);
    // a file of comments, or an empty one, parses: it says nothing
    return value === null || value === undefined ? {} : dict(value);
  } catch {
    return null;
  }
}

// the first line at or after `from` (0-based) that matches; 0 when none does
const lineAfter = (lines: string[], from: number, match: (line: string) => boolean): number => {
  for (let i = Math.max(0, from); i < lines.length; i++) if (match(lines[i]!)) return i + 1;
  return 0;
};
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type PublishedPort = { service: string; app: boolean; target: number | null; everyInterface: boolean; line: number; text: string };

/**
 * The ports a compose file publishes on the box, each with whether it is on
 * every interface. One function over the file's text, for whoever else reads
 * the same thing of it.
 */
export function publishedPorts(text: string): PublishedPort[] {
  const doc = composeDoc(text);
  if (!doc) return [];
  const lines = text.split(/\r?\n/);
  const out: PublishedPort[] = [];
  const open = (ip: string) => ip === "" || ip === "0.0.0.0" || ip === "::" || ip === "[::]" || ip === "*";
  for (const [service, raw] of Object.entries(dict(doc.services) ?? {})) {
    const s = dict(raw);
    if (!s) continue;
    const start = Math.max(0, lineAfter(lines, 0, (l) => new RegExp(`^\\s+["']?${escapeRe(service)}["']?\\s*:`).test(l)) - 1);
    let cursor = start;
    for (const entry of list(s.ports)) {
      let target: number | null = null;
      let ip = "";
      let shown: string;
      const d = dict(entry);
      if (d) {
        target = /^[0-9]{1,5}$/.test(String(d.target)) ? Number(d.target) : null;
        ip = typeof d.host_ip === "string" ? d.host_ip : "";
        shown = `target: ${String(d.target ?? "?")}`;
      } else {
        shown = String(entry);
        // [ip:]published:target[/protocol], or the container's port alone
        const m = /^(?:(.*):)?([^:]*):([0-9]{1,5})(?:-[0-9]{1,5})?(?:\/\w+)?$/.exec(shown.trim());
        if (m) {
          ip = m[1] ?? "";
          target = Number(m[3]);
        } else {
          const alone = /^([0-9]{1,5})(?:-[0-9]{1,5})?(?:\/\w+)?$/.exec(shown.trim());
          target = alone ? Number(alone[1]) : null;
        }
      }
      const needle = d ? `target: ${String(d.target ?? "")}` : shown;
      const line = lineAfter(lines, cursor, (l) => l.includes(needle));
      if (line) cursor = line;
      out.push({ service, app: s.build !== undefined, target, everyInterface: open(ip), line, text: safe(shown, 80) });
    }
  }
  return out;
}

// the values a compose file gives the environment of each of its services
function composeEnv(text: string): Map<string, EnvVars> {
  const services = new Map<string, EnvVars>();
  const doc = composeDoc(text);
  if (!doc) return services;
  const lines = text.split(/\r?\n/);
  for (const [service, raw] of Object.entries(dict(doc.services) ?? {})) {
    const s = dict(raw);
    if (!s) continue;
    const out: EnvVars = new Map();
    services.set(service, out);
    const start = Math.max(0, lineAfter(lines, 0, (l) => new RegExp(`^\\s+["']?${escapeRe(service)}["']?\\s*:`).test(l)) - 1);
    const environment = s.environment;
    const pairs: [string, unknown][] = Array.isArray(environment)
      ? environment.filter((e): e is string => typeof e === "string" && e.includes("=")).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)])
      : Object.entries(dict(environment) ?? {});
    for (const [name, value] of pairs) {
      if (value === null || typeof value === "object" || out.has(name)) continue;
      const line = lineAfter(lines, start, (l) => new RegExp(`^\\s*(?:-\\s*)?["']?${escapeRe(name)}["']?\\s*[:=]`).test(l));
      out.set(name, { value: String(value), line });
    }
  }
  return services;
}

// a path a compose file names, from the app's root: null when it is absolute
// or leaves the app, which is where this command stops reading
function composePath(from: string, named: string): string | null {
  if (named === "" || isAbsolute(named) || /^[A-Za-z]:/.test(named) || /^[~$]/.test(named) || named.includes("${")) return null;
  const joined = posix.normalize(posix.join(posix.dirname(from), named.replaceAll("\\", "/")));
  return joined.startsWith("../") || joined === ".." || joined.startsWith("/") ? null : joined;
}

const MAX_COMPOSE_FILES = 16;
type Compose = { file: string; text: string };

// `${NAME}`, `${NAME:-default}` and `$NAME`, as compose and bun's .env read them
// A value with the variables it names written in, from what the files say.
// unresolved: the names no file sets - the host's to give, and unknown here
export function expandReferences(value: string, lookup: (name: string) => string | undefined, depth = 0): { value: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
  let out = "";
  for (let i = 0; i < value.length; ) {
    if (value[i] !== "$") {
      out += value[i++];
      continue;
    }
    if (value[i + 1] === "$") {
      out += "$";
      i += 2;
      continue;
    }
    let name: string | undefined;
    let op: string | undefined;
    let word: string | undefined;
    let end = i;
    if (value[i + 1] === "{") {
      const m = NAME.exec(value.slice(i + 2));
      let j = i + 2 + (m ? m[0].length : 0);
      const o = /^:?[-?+]/.exec(value.slice(j, j + 2));
      if (m && value[j] === "}") {
        name = m[0];
        end = j + 1;
      } else if (m && o) {
        j += o[0].length;
        const start = j;
        // the word runs to the brace that closes this reference: one inside it has its own
        for (let open = 1; j < value.length; j++) {
          if (value[j] === "$" && value[j + 1] === "{") {
            open++;
            j++;
          } else if (value[j] === "}" && --open === 0) break;
        }
        if (j < value.length) {
          name = m[0];
          op = o[0];
          word = value.slice(start, j);
          end = j + 1;
        }
      }
    } else {
      const m = NAME.exec(value.slice(i + 1));
      if (m) {
        name = m[0];
        end = i + 1 + m[0].length;
      }
    }
    if (name === undefined) {
      out += value[i++];
      continue;
    }
    const whole = value.slice(i, end);
    i = end;
    const found = depth < 4 ? lookup(name) : undefined;
    if (op === ":-" || op === "-") {
      // set nowhere here: the default is what a host that sets nothing runs on
      out += found !== undefined && (op === "-" || found !== "") ? expandInner(found) : expandInner(word ?? "");
    } else if (found === undefined || (op !== undefined && !op.endsWith("?"))) {
      // ${NAME:?message}: the value where it is set; ${NAME:+other} is not read
      unresolved.push(name);
      out += whole;
    } else out += expandInner(found);
  }
  function expandInner(text: string): string {
    const inner = expandReferences(text, lookup, depth + 1);
    unresolved.push(...inner.unresolved);
    return inner.value;
  }
  return { value: out, unresolved };
}

// NAME=value written inside a command: a CMD, a compose command:, a start script, a unit's Environment=
function assignments(text: string, firstLine: number, into: EnvVars, unreadable: Set<string>): void {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i]!) || lines[i]!.length > 4000) continue;
    for (const m of lines[i]!.matchAll(/(?<![A-Za-z0-9_$])([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|[^\s"',\]]*)/g)) {
      if (!WATCHED.includes(m[1]!)) continue;
      const quoted = /^["']/.test(m[2]!);
      const value = quoted ? m[2]!.slice(1, -1) : m[2]!;
      // a value a program writes when the script runs is not one a file says
      if (value.includes("$(") || value.includes("\x60")) unreadable.add(m[1]!);
      else into.set(m[1]!, { value, line: firstLine + i, ...(m[2]![0] === "'" ? { literal: true } : {}) });
    }
  }
}

const INLINE_FILE = /(^|\/)(Dockerfile[^/]*|Containerfile[^/]*|Procfile|[^/]+\.service|(start|run|entrypoint|docker-entrypoint|deploy|serve|launch|boot)[^/]*\.sh)$/i;
const MAX_INLINE = 300;

/**
 * The environment a server is started with, where it is written somewhere
 * else than an environment file: the ENV and ARG of a Dockerfile, its CMD and
 * ENTRYPOINT, the command: of a compose service, the start script of
 * package.json, and - among the files git tracks - systemd units, start
 * scripts, a Procfile and kubernetes manifests. Only the plain NAME=value
 * forms are read; a watched name written another way is said by file.
 */
function inlineSources(env: AuditEnv, composes: Compose[], notChecked: NotChecked[]): Source[] {
  const out: Source[] = [];
  const add = (file: string, vars: EnvVars, text: string, unreadable = new Set<string>()) => {
    if (vars.size) out.push({ file: safe(file), vars, production: true, unit: `inline:${file}` });
    const silent = WATCHED.filter((name) => !vars.has(name) && (unreadable.has(name) || new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text)));
    if (silent.length) notChecked.push({ group: "config", what: `${silent.join(", ")} in ${safe(file)}`, why: "named there in a form this does not read as NAME=value - a value another program gives, a reference to a secret store, a line of code: what the server is given is not checked" });
  };
  const candidates = new Set<string>((env.listDir?.("") ?? ["Dockerfile", "Procfile"]).filter((name) => INLINE_FILE.test(name)));
  const tracked = env.git.tracked() ?? env.git.present?.()?.files ?? [];
  const manifests: string[] = [];
  for (const raw of tracked.slice(0, MAX_TRACKED)) {
    const path = raw.replaceAll("\\", "/");
    if (NOT_PRODUCTION.test(path) || /(^|\/)(node_modules|docs?|examples?|test|tests|fixtures|vendor)\//i.test(path)) continue;
    if (INLINE_FILE.test(path)) candidates.add(path);
    else if (/\.ya?ml$/i.test(path) && !COMPOSE_NAME.test(path.split("/").pop()!) && manifests.length < MAX_INLINE) manifests.push(path);
  }
  for (const file of [...candidates].filter((name) => !NOT_PRODUCTION.test(name)).slice(0, MAX_INLINE)) {
    if (env.isLink?.(file, true)) continue;
    const text = env.readFile(file, true);
    if (text === null || text.length > MAX_TEXT) continue;
    const vars: EnvVars = new Map();
    const unreadable = new Set<string>();
    if (/(^|\/)(Dockerfile|Containerfile)/i.test(file)) {
      // ARG gives a default a later ENV may carry; ENV is what the container runs with
      const args = new Map<string, string>();
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && i < 4000; i++) {
        let line = lines[i]!;
        const first = i;
        while (/\\\s*$/.test(line) && i + 1 < lines.length) line = line.replace(/\\\s*$/, " ") + lines[++i]!;
        const m = /^\s*(ENV|ARG|CMD|ENTRYPOINT)\s+(.*)$/i.exec(line);
        if (!m) continue;
        const word = m[1]!.toUpperCase();
        if (word === "CMD" || word === "ENTRYPOINT") {
          assignments(m[2]!, first + 1, vars, unreadable);
          continue;
        }
        const pairs = [...m[2]!.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S*)/g)].map((p) => [p[1]!, p[2]!.replace(/^(["'])(.*)\1$/, "$2")] as [string, string]);
        // ENV NAME value: the form with a space, one name a line
        const spaced = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/.exec(m[2]!.trim());
        if (!pairs.length && spaced && !spaced[1]!.includes("=")) pairs.push([spaced[1]!, spaced[2]!.trim().replace(/^(["'])(.*)\1$/, "$2")]);
        for (const [name, written] of pairs) {
          const value = expandReferences(written, (n) => vars.get(n)?.value ?? args.get(n)).value;
          // a build argument is not in the environment of the container: it only gives a later ENV its value
          if (word === "ARG") args.set(name, value);
          else if (WATCHED.includes(name)) vars.set(name, { value, line: first + 1 });
        }
      }
    } else assignments(text, 1, vars, unreadable);
    add(file, vars, text, unreadable);
  }
  // the start script of package.json: what `bun start` runs on the server
  try {
    const pkgText = env.readFile("package.json");
    const scripts = dict(dict(JSON.parse(pkgText ?? "null"))?.scripts) ?? {};
    const vars: EnvVars = new Map();
    const unreadable = new Set<string>();
    let said = "";
    for (const name of ["start", "start:prod", "start:production", "prod", "production", "serve"]) {
      if (typeof scripts[name] !== "string") continue;
      said += `${scripts[name]}\n`;
      const line = (pkgText ?? "").split(/\r?\n/).findIndex((l) => l.includes(`"${name}"`)) + 1;
      assignments(scripts[name] as string, line || 1, vars, unreadable);
    }
    for (const v of vars.values()) v.line = v.line || 1;
    add("package.json", vars, said, unreadable);
  } catch {}
  // command: and entrypoint: of a compose service
  for (const { file, text } of composes) {
    const doc = composeDoc(text);
    const lines = text.split(/\r?\n/);
    for (const [service, raw] of Object.entries(dict(doc?.services) ?? {})) {
      const s = dict(raw);
      if (!s) continue;
      const vars: EnvVars = new Map();
      const unreadable = new Set<string>();
      const said = [...list(s.command), ...list(s.entrypoint)].filter((part) => typeof part === "string" || typeof part === "number").join(" ");
      assignments(said, 1, vars, unreadable);
      for (const [name, v] of vars) v.line = lineAfter(lines, 0, (l) => l.includes(`${name}=`)) || 1;
      if (vars.size) out.push({ file, vars, production: true, unit: `${file}#${service}` });
      if (unreadable.size) notChecked.push({ group: "config", what: `${[...unreadable].join(", ")} in the command of ${safe(file)}`, why: "given by a program when the command runs: what the server is given is not checked" });
    }
  }
  // kubernetes, whole or in pieces: - name: X / value: Y, for the watched names
  for (const file of manifests) {
    if (env.isLink?.(file, true)) continue;
    const text = env.readFile(file, true);
    if (text === null || text.length > MAX_TEXT) continue;
    const vars: EnvVars = new Map();
    for (const m of text.matchAll(/-\s*name:\s*["']?([A-Z][A-Z0-9_]*)["']?[ \t]*\r?\n\s*value:[ \t]*(.*)/g)) {
      if (!WATCHED.includes(m[1]!)) continue;
      const value = m[2]!.trim().replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
      vars.set(m[1]!, { value, line: text.slice(0, m.index).split("\n").length });
    }
    add(file, vars, text);
  }
  return out;
}

function sources(env: AuditEnv, extra: string[], notChecked: NotChecked[]): { all: Source[]; composes: Compose[] } {
  const all: Source[] = [];
  for (const file of [...PRODUCTION_ENV_FILES, ...OTHER_ENV_FILES]) {
    const text = env.readFile(file);
    if (text !== null && text.length <= MAX_TEXT) all.push({ file, vars: parseEnvFile(text), production: PRODUCTION_ENV_FILES.includes(file), unit: "env" });
  }
  // the compose file, and the files it names inside the app: include, extends, env_file
  const composes: Compose[] = [];
  const outside = (file: string, key: string, named: unknown, why = "it is outside the app's folder, or a path only the host can say") =>
    notChecked.push({ group: "config", what: `${key} of ${safe(file)}: ${safe(String(named), 120)}`, why: `not read: ${why}` });
  const seen = new Set<string>();
  const envFiles = new Set<string>();
  const queue: string[] = [];
  // every compose file of the root: compose reads compose.yaml before docker-compose.yml,
  // merges an override by itself, and takes any other with -f - which no file here says
  const roots = (env.listDir ? env.listDir("").filter((name) => COMPOSE_NAME.test(name)) : COMPOSE_GUESSES.filter((file) => env.exists(file))).filter((name) => !NOT_PRODUCTION.test(name));
  queue.push(...roots);
  if (roots.length > 1) notChecked.push({ group: "config", what: `the compose files ${roots.slice(0, 8).map((name) => safe(name, 60)).join(", ")}`, why: "which of them one server is started from - the default pair, or a -f chain - is not written in any file: each was read as if it ran, and none as overriding another" });
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    if (seen.size >= MAX_COMPOSE_FILES) {
      notChecked.push({ group: "config", what: `the compose file ${safe(file)}`, why: `not read: more than ${MAX_COMPOSE_FILES} compose files lead to one another` });
      continue;
    }
    seen.add(file);
    const text = env.readFile(file);
    const doc = text === null || text.length > MAX_TEXT ? null : composeDoc(text);
    if (text !== null && text.length <= MAX_TEXT && doc === null) {
      // there, and not read: its ports, its environment and the files it names were not looked at
      notChecked.push({ group: "config", asked: true, what: `the compose file ${safe(file)}`, why: "it does not parse as YAML: nothing of it was read - not what it publishes, not the environment it gives" });
      continue;
    }
    if (text === null || doc === null) {
      notChecked.push({ group: "config", what: `the compose file ${safe(file)}`, why: "not read: it is not there, or is larger than this reads" });
      continue;
    }
    composes.push({ file, text });
    const follow = (key: string, named: unknown) => {
      const path = typeof named === "string" ? composePath(file, named) : null;
      if (path === null) outside(file, key, named);
      else queue.push(path);
    };
    for (const entry of list(doc.include)) {
      const d = dict(entry);
      if (!d) follow("include", entry);
      else {
        for (const path of list(d.path)) follow("include", path);
        if (d.env_file !== undefined || d.project_directory !== undefined) outside(file, "include", "env_file and project_directory of an include", "they move where its variables come from");
      }
    }
    const perService = composeEnv(text);
    for (const [service, raw] of Object.entries(dict(doc.services) ?? {})) {
      const s = dict(raw);
      if (!s) continue;
      const unit = `${file}#${service}`;
      const ext = dict(s.extends);
      if (ext && typeof ext.file === "string") follow(`services.${safe(service, 60)}.extends`, ext.file);
      for (const entry of list(s.env_file)) {
        const named = dict(entry) ? dict(entry)!.path : entry;
        const path = typeof named === "string" ? composePath(file, named) : null;
        const envText = path === null ? null : env.readFile(path);
        if (path === null) outside(file, `services.${safe(service, 60)}.env_file`, named);
        else if (envText === null || envText.length > MAX_TEXT) outside(file, `services.${safe(service, 60)}.env_file`, named, "it is not there, or is larger than this reads");
        else if (!envFiles.has(`${unit}\n${path}`)) {
          envFiles.add(`${unit}\n${path}`);
          all.push({ file: path, vars: parseEnvFile(envText), production: true, unit });
        }
      }
      const vars = perService.get(service);
      if (vars?.size) all.push({ file, vars, production: true, unit });
    }
  }
  all.push(...inlineSources(env, composes, notChecked));
  // an environment file of the root that no list here and no compose file names: said, since nothing says a server does not read it
  const given = new Set(extra.map((file) => file.replaceAll("\\", "/").replace(/^\.\//, "")));
  const unread = (env.listDir?.("") ?? []).filter((name) => ENV_FILE.test(name) && !/\.(example|sample|template|dist)$/i.test(name) && !NOT_PRODUCTION.test(name.replace(/^\.env/, "")) && !all.some((s) => s.file === name) && !given.has(name));
  if (unread.length) notChecked.push({ group: "config", what: `the environment ${unread.length === 1 ? "file" : "files"} ${unread.slice(0, 8).map((name) => safe(name, 60)).join(", ")}`, why: "not read: no compose file names it and it is not one of the names bun loads - if a production server is started from it, give it with --env" });
  for (const file of extra) {
    const text = env.readUserFile(file);
    // named as it was given: a path is not made longer than what was typed
    if (text !== null && text.length <= MAX_TEXT) all.push({ file: safe(file.replaceAll("\\", "/")), vars: parseEnvFile(text), production: true, unit: "env" });
  }

  // what a value names, from what the files say: its own unit first, then the app's own environment files
  const lookupIn = (unit: string) => (name: string) => {
    for (const s of [...all.filter((x) => x.unit === unit), ...all.filter((x) => x.unit === "env" && x.production)].reverse()) {
      const v = s.vars.get(name);
      if (v !== undefined && (v.literal || !v.value.includes("$"))) return v.value;
    }
    return undefined;
  };
  for (const source of all) {
    for (const [, v] of source.vars) {
      if (v.literal || !v.value.includes("$")) continue;
      const expanded = expandReferences(v.value, lookupIn(source.unit));
      if (expanded.unresolved.length) v.unresolved = [...new Set(expanded.unresolved)];
      else v.value = expanded.value;
    }
  }
  return { all, composes };
}

// the variables these checks read: one of them given by a reference no file resolves is said, not passed over
const WATCHED = ["SESSION_SECRET", "SESSION_SECURE", "BORGO_DEV", "BORGO_CSRF", "BORGO_ORIGIN", "BORGO_SECURITY_HEADERS", "BORGO_WS_ALLOW_NO_ORIGIN", "BORGO_METRICS", "BORGO_METRICS_TOKEN", "BORGO_TRUSTED_PROXIES", "BORGO_CSP"];

function unresolvedNotes(all: Source[], notChecked: NotChecked[]): void {
  for (const { file, vars } of all.filter((s) => s.production)) {
    const names = [...vars].filter(([name, v]) => v.unresolved && (WATCHED.includes(name) || SECRET_NAME.test(name))).map(([name]) => name);
    if (!names.length) continue;
    const refs = [...new Set(names.flatMap((name) => vars.get(name)!.unresolved!))];
    notChecked.push({
      group: "config",
      what: `${names.slice(0, 8).map((n) => safe(n, 60)).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""} in ${safe(file)}`,
      why: `given by a reference (${refs.slice(0, 6).map((n) => safe(n, 60)).join(", ")}) that no file here sets: what the host gives is not read`,
    });
  }
}

// how many addresses a prefix of a list of trusted proxies is, as a power of two; null for what is not a prefix
export function prefixBits(entry: string): { family: 4 | 6; bits: number } | null {
  const m = /^([0-9a-f:.]+)(?:\/(\d{1,3}))?$/i.exec(entry.trim());
  if (!m) return null;
  const address = m[1]!.toLowerCase();
  if (address.includes(":")) {
    const prefix = m[2] === undefined ? 128 : Number(m[2]);
    if (prefix > 128) return null;
    // ::ffff:a.b.c.d is IPv4 written in IPv6: the last 32 bits are the address
    if (/^(?:0{0,4}:){2,6}ffff:/.test(address) || address.startsWith("::ffff:")) return { family: 4, bits: Math.min(32, 128 - prefix) };
    return { family: 6, bits: 128 - prefix };
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return null;
  const prefix = m[2] === undefined ? 32 : Number(m[2]);
  return prefix > 32 ? null : { family: 4, bits: 32 - prefix };
}

// Whether the ranges of a list are, together, every address of a family: two
// halves written apart trust as much as 0.0.0.0/0 does. The ranges are laid end
// to end in order, and all is covered when none leaves a gap
export function coversEvery(entries: readonly string[]): 4 | 6 | null {
  const spans: Record<4 | 6, [bigint, bigint][]> = { 4: [], 6: [] };
  for (const entry of entries) {
    const size = prefixBits(entry);
    if (size === null) continue;
    let address = entry.trim().toLowerCase().split("/")[0]!;
    let value = 0n;
    if (size.family === 4) {
      // the last four numbers, also of ::ffff:a.b.c.d
      const parts = address.slice(address.lastIndexOf(":") + 1).split(".").map(Number);
      if (parts.length !== 4 || parts.some((n) => !(n >= 0 && n <= 255))) continue;
      for (const n of parts) value = (value << 8n) | BigInt(n);
    } else {
      if (address.includes(".")) continue;
      const [head, tail] = address.includes("::") ? address.split("::") : [address, null];
      const left = head ? head.split(":") : [];
      const right = tail ? tail.split(":") : [];
      const groups = tail === null ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
      if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) continue;
      for (const group of groups) value = (value << 16n) | BigInt(parseInt(group, 16));
    }
    const count = 1n << BigInt(size.bits);
    const start = (value / count) * count;
    spans[size.family].push([start, start + count]);
  }
  for (const family of [4, 6] as const) {
    let reached = 0n;
    for (const [start, end] of spans[family].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if (start > reached) break;
      if (end > reached) reached = end;
    }
    if (reached >= 1n << (family === 4 ? 32n : 128n)) return family;
  }
  return null;
}

// Go's strconv.ParseBool, which is how both halves read a switch
const TRUE = ["1", "t", "T", "true", "TRUE", "True"];
const FALSE = ["0", "f", "F", "false", "FALSE", "False"];


const PLACEHOLDERS = ["changeme", "change-me", "change_me", "secret", "password", "example", "placeholder", "use-a-long", "your-", "your_", "replace", "xxxxxxxx", "12345678", "abcdefgh", "random-string", "todo", "dummy", "insert"];
const isPlaceholder = (value: string) => {
  const lower = value.toLowerCase();
  return PLACEHOLDERS.some((word) => lower.includes(word)) || new Set(value).size < 6;
};

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

function configChecks(all: Source[], composes: Compose[]): Finding[] {
  const out: Finding[] = [];
  const production = all.filter((s) => s.production);
  for (const { file, vars, unit } of production) {
    const at = (name: string, evidence?: Evidence) => ({ file, line: vars.get(name)!.line || undefined, ...(evidence ? { evidence } : {}) });
    const value = (name: string) => {
      const v = vars.get(name);
      return v === undefined || v.unresolved ? undefined : v.value;
    };
    let v: string | undefined;
    if ((v = value("SESSION_SECRET")) !== undefined) {
      const short = Buffer.byteLength(v) < 32;
      if (short || isPlaceholder(v)) {
        out.push(
          finding(
            "config/session-secret-weak",
            `SESSION_SECRET is ${short ? "shorter than 32 bytes, the least a key is" : "a placeholder, not a key"}: a session cookie signed with it can be forged`,
            "generate one - openssl rand -base64 48 - and set it on the host, not in a file of the repository",
            at("SESSION_SECRET", { said: "SESSION_SECRET", secret: v }),
          ),
        );
      }
    }
    if ((v = value("BORGO_DEV")) !== undefined && TRUE.includes(v)) {
      out.push(finding("config/dev-switch", `BORGO_DEV=${v} is set in a file a production server reads: it is borgo dev's own switch, and a front that hears it serves as dev's - no Secure cookie, every realtime topic open`, "take the line out", at("BORGO_DEV")));
    }
    if ((v = value("BORGO_CSRF")) !== undefined && FALSE.includes(v)) {
      out.push(finding("config/csrf-off", `BORGO_CSRF=${v} switches off both CSRF checks, for every form and every /api route`, "take the line out: unset is on", at("BORGO_CSRF")));
    }
    if ((v = value("SESSION_SECURE")) !== undefined && FALSE.includes(v)) {
      out.push(finding("config/cookie-not-secure", `SESSION_SECURE=${v}: the session cookie has no Secure attribute, and a browser sends it back over plain http`, "SESSION_SECURE=1, with TLS in front of the app", at("SESSION_SECURE")));
    }
    if ((v = value("BORGO_ORIGIN")) !== undefined) {
      const m = /^http:\/\/([^/:?#]+|\[[^\]]+\])/i.exec(v);
      if (m && !LOOPBACK_HOST.test(m[1]!.toLowerCase())) {
        out.push(finding("config/origin-not-https", `BORGO_ORIGIN is http://${safe(m[1]!, 80)}: the site declares itself served in clear text, and with SESSION_SECURE unset its cookies follow`, "serve it over https and write the https:// origin", at("BORGO_ORIGIN")));
      }
    }
    if ((v = value("BORGO_SECURITY_HEADERS")) !== undefined && FALSE.includes(v)) {
      out.push(finding("config/security-headers-off", `BORGO_SECURITY_HEADERS=${v} drops the content security policy and every security header`, "take the line out, and change BORGO_CSP alone if a header must change", at("BORGO_SECURITY_HEADERS")));
    }
    if ((v = value("BORGO_WS_ALLOW_NO_ORIGIN")) !== undefined && TRUE.includes(v)) {
      out.push(finding("config/ws-no-origin", `BORGO_WS_ALLOW_NO_ORIGIN=${v} admits every WebSocket caller that sends no Origin header, not only the client it was set for`, "take the line out, or have the client send an Origin", at("BORGO_WS_ALLOW_NO_ORIGIN")));
    }
    if ((v = value("BORGO_METRICS")) !== undefined && TRUE.includes(v)) {
      // the token that guards /metrics is the one the same server is started
      // with: one of this unit. A token another service is given guards nothing here
      const tokens = production.filter((s) => s.unit === unit).map((s) => s.vars.get("BORGO_METRICS_TOKEN")).filter((t) => t !== undefined);
      const elsewhere = production.filter((s) => s.unit !== unit && s.vars.get("BORGO_METRICS_TOKEN")?.value).map((s) => safe(s.file));
      // empty is unset to the server: os.Getenv(...) != "". A reference the host fills is said under "not checked"
      if (!tokens.some((t) => t.unresolved || t.value !== "")) {
        out.push(
          finding(
            "config/metrics-open",
            `BORGO_METRICS is on and what this server is started from sets no BORGO_METRICS_TOKEN${elsewhere.length ? ` (${[...new Set(elsewhere)].join(", ")} sets one, for another server)` : ""}: /metrics answers whoever reaches the port without a proxy borgo knows in between`,
            "set BORGO_METRICS_TOKEN beside it, unless the port is reachable from your own network alone",
            at("BORGO_METRICS"),
          ),
        );
      }
    }
    if ((v = value("BORGO_METRICS_TOKEN")) !== undefined && v !== "" && (Buffer.byteLength(v) < 16 || isPlaceholder(v))) {
      out.push(finding("config/metrics-token-weak", `BORGO_METRICS_TOKEN is ${Buffer.byteLength(v) < 16 ? "shorter than 16 bytes" : "a placeholder"}: the one thing between /metrics and a caller is a word that can be guessed`, "generate one - openssl rand -hex 24", at("BORGO_METRICS_TOKEN", { said: "BORGO_METRICS_TOKEN", secret: v })));
    }
    if ((v = value("BORGO_TRUSTED_PROXIES")) !== undefined) {
      const entries = v.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
      const sized = entries.map((e) => ({ e, size: prefixBits(e) })).filter((x) => x.size !== null) as { e: string; size: { family: 4 | 6; bits: number } }[];
      const everyone = sized.find(({ size }) => (size.family === 4 ? size.bits === 32 : size.bits === 128));
      // an IPv4 range past a /16, an IPv6 one past a /48: more than 65,536 addresses, or networks
      const wide = sized.filter(({ size }) => (size.family === 4 ? size.bits > 16 : size.bits > 80));
      const count = (size: { family: 4 | 6; bits: number }) => (size.bits <= 32 ? (2 ** size.bits).toLocaleString("en-US") : `2^${size.bits}`);
      const unread = entries.filter((e) => e !== "private" && e !== "none" && prefixBits(e) === null);
      const together = everyone ? null : coversEvery(entries);
      if (together !== null) {
        out.push(finding("config/trusted-proxies-all", `BORGO_TRUSTED_PROXIES holds ranges that are, together, every ${together === 4 ? "IPv4" : "IPv6"} address: every visitor is believed about its own address, which is what limits and logs count by`, "name the proxies in front of the app, by address", at("BORGO_TRUSTED_PROXIES", { said: v })));
      } else if (everyone) {
        out.push(finding("config/trusted-proxies-all", `BORGO_TRUSTED_PROXIES holds ${safe(everyone.e, 40)}, which is every ${everyone.size.family === 4 ? "IPv4" : "IPv6"} address: every visitor is believed about its own address, which is what limits and logs count by`, "name the proxies in front of the app, by address", at("BORGO_TRUSTED_PROXIES", { said: v })));
      } else if (wide.length) {
        out.push(finding("config/trusted-proxies-wide", `BORGO_TRUSTED_PROXIES holds ${wide.slice(0, 4).map(({ e, size }) => `${safe(e, 40)} (${count(size)} addresses)`).join(", ")}: whoever sends from any of them is believed about the visitor's address`, "name the proxies in front of the app, by address, or by the one network they are on", at("BORGO_TRUSTED_PROXIES", { said: v })));
      }
      if (unread.length) out.push(finding("config/trusted-proxies-wide", `BORGO_TRUSTED_PROXIES holds ${unread.slice(0, 4).map((e) => safe(e, 40)).join(", ")}, which this does not read as an address or a range: how much it trusts is not known`, "write each proxy as an address or as address/prefix", at("BORGO_TRUSTED_PROXIES", { said: v }), "low"));
      if (!everyone && entries.includes("private")) {
        out.push(finding("config/trusted-proxies-private", "BORGO_TRUSTED_PROXIES holds private: every private address is believed about X-Forwarded-For, and Docker hands every visitor over from one", "name the proxies in front of the app, by address, if they can be named", at("BORGO_TRUSTED_PROXIES")));
      }
    }
  }
  for (const compose of composes) {
    for (const port of publishedPorts(compose.text)) {
      if (!port.everyInterface) continue;
      const at = { file: compose.file, line: port.line || undefined };
      if (port.app) {
        out.push(finding("config/compose-port-public", `services.${safe(port.service, 60)} publishes ${port.text} on every interface: right when nothing stands in front of the app, a way round the proxy when one does`, `behind a proxy on the same box, write "127.0.0.1:${port.target ?? "<port>"}:${port.target ?? "<port>"}"`, at));
      } else {
        out.push(finding("config/compose-service-public", `services.${safe(port.service, 60)} publishes ${port.text} on every interface: a service beside the app, a database or a cache, answers the internet`, `take the ports: out - the app reaches it by its service name - or write "127.0.0.1:${port.target ?? "<port>"}:${port.target ?? "<port>"}"`, at));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// the policy

export type CspFinding = { id: string; message: string; fix: string };

/** What a policy of the operator's - BORGO_CSP - allows that it should not, or leaves out. */
export function auditCsp(policy: string): CspFinding[] {
  const out: CspFinding[] = [];
  const directives = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...srcs] = part.trim().split(/\s+/).filter(Boolean);
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), srcs);
  }
  const lower = (s: string) => s.toLowerCase();
  const wholeScheme = (s: string) => /^[a-z][a-z0-9+.-]*:$/i.test(s);
  const add = (id: string, message: string, fix: string) => out.push({ id, message, fix });

  // every host: *, and * with a scheme or a port - https://*, *:443, https://*:*
  const anyHost = (s: string) => /^(?:[a-z][a-z0-9+.-]*:\/\/)?\*(?::(?:\d+|\*))?$/.test(s);
  const scriptFrom = directives.has("script-src") ? "script-src" : directives.has("default-src") ? "default-src" : null;
  // script-src-elem and script-src-attr take over from script-src for what they name: each is judged as it
  const scripts = [...(scriptFrom ? [scriptFrom] : []), ...["script-src-elem", "script-src-attr"].filter((name) => directives.has(name))];
  if (scriptFrom === null) add("csp/script-unrestricted", "the policy has neither script-src nor default-src: a script from anywhere runs", "add default-src 'self' and script-src 'self' {nonce}");
  for (const from of scripts) {
    const srcs = directives.get(from)!.map(lower);
    // a nonce or a hash vouches for a script element; nothing vouches for an attribute
    const vouched = from !== "script-src-attr" && srcs.some((s) => s === "{nonce}" || s.startsWith("'nonce-") || /^'sha(256|384|512)-/.test(s));
    const strict = srcs.includes("'strict-dynamic'");
    if (srcs.includes("'unsafe-inline'") && !vouched) add("csp/script-unsafe-inline", `${from} has 'unsafe-inline' with no nonce or hash beside it: any script written into a page runs`, "write {nonce} in its place - borgo fills it for each response");
    if (srcs.includes("'unsafe-hashes'")) add("csp/script-unsafe-inline", `${from} has 'unsafe-hashes': an inline event handler or a javascript: address whose hash is listed runs wherever it is injected`, "take it out, and attach the handler from a script file");
    if (srcs.includes("'unsafe-eval'")) add("csp/script-unsafe-eval", `${from} has 'unsafe-eval': text becomes code`, "take it out; 'wasm-unsafe-eval' if it was for WebAssembly");
    if (!strict) {
      const wide = srcs.filter((s) => anyHost(s) || (wholeScheme(s) && s !== "data:" && s !== "blob:"));
      if (wide.length) add("csp/script-wildcard", `${from} allows ${safe(wide.join(" "), 60)}: a script from any host there runs`, "write each origin out");
      const under = srcs.filter((s) => /^(?:[a-z]+:\/\/)?\*\./.test(s));
      if (under.length) add("csp/script-host-wildcard", `${from} allows ${safe(under.join(" "), 80)}: every name under it, the ones other people can register included`, "write each origin out");
    }
    const data = srcs.filter((s) => s === "data:" || s === "blob:");
    if (data.length) add("csp/script-data", `${from} allows ${data.join(" ")}: a way to run any text as a script`, "take it out; a worker made from a blob is worker-src's to allow");
  }
  const passive = ["img-src", "media-src", "font-src"];
  for (const [name, raw] of directives) {
    const srcs = raw.map(lower);
    const clear = srcs.filter((s) => /^(http|ws):\/\//.test(s) && !LOOPBACK_HOST.test(/^[a-z]+:\/\/([^/:]+|\[[^\]]+\])/.exec(s)?.[1] ?? ""));
    if (clear.length) add("csp/http-source", `${name} allows ${safe(clear.join(" "), 80)}, fetched in clear text: whoever stands between can change what it serves`, "use the https:// (or wss://) origin");
    if (name.startsWith("script-src")) continue;
    const wide = srcs.filter((s) => anyHost(s) || (wholeScheme(s) && !["data:", "blob:"].includes(s)));
    if (!wide.length) continue;
    if (passive.includes(name)) add("csp/wildcard-passive", `${name} allows ${safe(wide.join(" "), 60)}`, "write each origin out, if the list is one you know");
    else if (!(name === scriptFrom && out.some((f) => f.id === "csp/script-wildcard"))) add("csp/wildcard", `${name} allows ${safe(wide.join(" "), 60)}: every host${name === "default-src" ? ", for every kind of fetch the policy does not name" : ""}`, "write each origin out");
  }
  if (!directives.has("object-src") && !directives.has("default-src")) add("csp/missing-object-src", "the policy has no object-src and no default-src: a plugin from anywhere is embedded", "add object-src 'none'");
  if (!directives.has("base-uri")) add("csp/missing-base-uri", "the policy has no base-uri: an injected <base> moves every relative script of the page to another host", "add base-uri 'none'");
  if (!directives.has("frame-ancestors")) add("csp/missing-frame-ancestors", "the policy has no frame-ancestors: X-Frame-Options alone says who may frame the site", "add frame-ancestors 'none', or the origins that may");
  return out;
}

const MAX_PAGES = 2_000;
// a statement that ended without its semicolon: the line closes what it opened
const CLOSED = /[)\]}"'`]\s*$/;
const PAGE_CSP = /^[ \t]*export\s+(?:const|let|var)\s+csp\b/m;
// a csp export that is not a declaration with its value: a function, or a name exported from elsewhere
const PAGE_CSP_CODE = /^[ \t]*export\s+(?:(?:async\s+)?function\s*\*?\s*csp\b|\{[^}]*\bcsp\b[^}]*\})/m;
// a source written out in a csp export: an origin, a host with a wildcard, a whole scheme
const PAGE_SOURCE = /["'`]((?:https?|wss?):\/\/[^"'`\s]+|\*\.[^"'`\s]+|[a-z][a-z0-9+.-]*:)["'`]/gi;

function cspChecks(env: AuditEnv, all: Source[], notChecked: NotChecked[]): Finding[] {
  const out: Finding[] = [];
  // the policy the app would send: what a file sets as the server reads it
  // (cspSetting is the function that does), and borgo's own where none does
  let set = false;
  for (const { file, vars } of all.filter((s) => s.production)) {
    const given = vars.get("BORGO_CSP");
    if (!given) continue;
    set = true;
    // a reference the host fills is said by name under "not checked"
    if (given.unresolved) continue;
    const at = { file, line: given.line || undefined, evidence: { said: given.value } };
    let policy: string | false | null;
    try {
      policy = cspSetting(given.value);
    } catch {
      notChecked.push({ group: "csp", what: `BORGO_CSP in ${safe(file)}`, why: "the server refuses this value when it starts - a single bare word, or what a header cannot carry - so no policy of it was read" });
      continue;
    }
    if (policy === false) {
      out.push(finding("csp/off", `BORGO_CSP=${safe(given.value, 20)} switches the content security policy off: an injected script has nothing between it and the page`, "take the line out: unset is borgo's own policy", at));
      continue;
    }
    for (const f of auditCsp(policy ?? CSP_DEFAULT)) out.push(finding(f.id, policy === null ? `borgo's own policy, which this value asks for: ${f.message}` : f.message, f.fix, at));
  }
  if (!set) {
    for (const f of auditCsp(CSP_DEFAULT)) out.push(finding(f.id, `borgo's own policy, which the app sends when no file sets BORGO_CSP: ${f.message}`, f.fix, { evidence: { said: CSP_DEFAULT } }));
  }

  // what a page or a layout adds for its own pages: read as text, never run
  const pages = env.listTree("pages", MAX_PAGES + 1);
  const pageLinks = env.linksUnder?.("pages") ?? [];
  if (pageLinks.length) notChecked.push({ group: "csp", what: `the csp exports under ${pageLinks.slice(0, 5).map((name) => safe(name)).join(", ")}${pageLinks.length > 5 ? ` and ${pageLinks.length - 5} more` : ""}`, why: "a link that is not followed: the pages it names were not read" });
  if (pages.length > MAX_PAGES) notChecked.push({ group: "csp", what: "the csp exports of pages/", why: `pages/ holds more than ${MAX_PAGES} files: the first ${MAX_PAGES} were read` });
  for (const page of pages.slice(0, MAX_PAGES)) {
    if (!/\.(tsx?|jsx?|mdx)$/.test(page)) continue;
    const file = `pages/${page}`;
    const text = env.readFile(file);
    const m = text === null ? null : PAGE_CSP.exec(text);
    if (text !== null && m === null && PAGE_CSP_CODE.test(text)) notChecked.push({ group: "csp", what: `the csp export of ${safe(file)}`, why: "it is a function, or a name exported from another place: code, which this command does not run - borgo build checks what it gives, and refuses 'unsafe-*' and a bare wildcard there" });
    if (text === null || m === null) continue;
    // the declaration: to the end of its statement, or as far as a page's export goes
    let end = m.index;
    for (let depth = 0; end < text.length && end < m.index + 4000; end++) {
      const ch = text[end]!;
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
      else if (depth <= 0 && (ch === ";" || (ch === "\n" && CLOSED.test(text.slice(m.index, end))))) break;
    }
    const declared = text.slice(m.index, end);
    const line = text.slice(0, m.index).split("\n").length;
    const written = [...new Set([...declared.matchAll(PAGE_SOURCE)].map((s) => s[1]!))];
    // a template with a hole in it is code, not an origin written out
    const origins = written.filter((s) => !s.includes("${"));
    if (origins.length && origins.length < written.length) notChecked.push({ group: "csp", what: `the csp export of ${safe(file)}`, why: "some of its sources are put together by code, which this command does not run: only the ones written out are listed" });
    if (!origins.length) {
      notChecked.push({ group: "csp", what: `the csp export of ${safe(file)}`, why: "no source is written out in it: it is code, which this command does not run - borgo build checks it, and refuses 'unsafe-*' and a bare wildcard there" });
      continue;
    }
    out.push(finding("csp/page-origins", `adds to the policy of its pages: ${safe(origins.join(" "), 300)}`, "nothing to fix if these are the origins the page needs", { file: safe(file), line, evidence: { said: origins.join(" ") } }));
    const clear = origins.filter((s) => /^(http|ws):\/\//i.test(s) && !LOOPBACK_HOST.test(/^[a-z]+:\/\/([^/:]+|\[[^\]]+\])/i.exec(s)?.[1]?.toLowerCase() ?? ""));
    if (clear.length) out.push(finding("csp/http-source", `the csp export allows ${safe(clear.join(" "), 120)}, fetched in clear text: whoever stands between can change what it serves`, "use the https:// (or wss://) origin", { file: safe(file), line, evidence: { said: clear.join(" ") } }));
  }

  const lock = env.readFile("packages.lock.json");
  if (lock !== null && lock.length <= MAX_TEXT) {
    try {
      const packages = dict(dict(JSON.parse(lock))?.packages) ?? {};
      for (const [name, surface] of Object.entries(packages)) {
        const csp = dict(dict(surface)?.csp);
        if (!csp) continue;
        const said = Object.entries(csp)
          .filter(([, srcs]) => Array.isArray(srcs) && srcs.length)
          .map(([directive, srcs]) => `${safe(directive, 30)} ${safe((srcs as unknown[]).map(String).join(" "), 200)}`);
        if (said.length) out.push(finding("csp/package-origins", `the package ${safe(name, 60)} adds to the policy of its pages: ${said.join("; ")}`, "nothing to fix if these are the origins you accepted: borgo packages says when they change", { file: "packages.lock.json" }));
      }
    } catch {
      notChecked.push({ group: "csp", asked: true, what: "the origins packages add (packages.lock.json)", why: "the file does not parse as JSON" });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// secrets

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL)/i;
// names a value is also searched under in what the browser downloads, where the value itself has to be there: whole words only
const SECRET_WORD = /(^|_)(PASS|PWD|KEY|SIGNING)(_|$)/i;
const NOT_A_SECRET_NAME = /(header|name|algorithm|algo|endpoint|url|uri|path|file|length|expiry|ttl|type|prefix|field|param)$/i;
const CREDENTIALS_URL = /:\/\/[^/\s:@]+:[^/\s@]+@/;
const BORGO_SECRET_NAMES = ["SESSION_SECRET", "SESSION_SECRET_PREVIOUS", "BORGO_INTERNAL_KEY", "BORGO_METRICS_TOKEN", "BORGO_REALTIME_BUS_KEY", "BORGO_DEV_SECRET"];

const classes = (value: string) => Number(/[a-z]/.test(value)) + Number(/[A-Z]/.test(value)) + Number(/[0-9]/.test(value)) + Number(/[^A-Za-z0-9]/.test(value));

// a literal that reads as a secret and not as a word, a path, an address or a reference
function literalSecret(value: string, min = 16): boolean {
  if (value.length < min || /\s/.test(value) || /[$<>{}]/.test(value) || isPlaceholder(value)) return false;
  if (CREDENTIALS_URL.test(value)) return true;
  if (value.includes("://") || /^[.~]?\//.test(value)) return false;
  return classes(value) >= 3 || (value.length >= 32 && classes(value) >= 2);
}

const CONFIG_FILE = /(^|\/)(kubeconfig|\.kube\/config|\.env\.(example|sample|template|dist)|[^/]+\.(ya?ml|toml|ini|conf|cfg|service|sh|properties)|Dockerfile[^/]*)$/i;
const ASSET_TEXT = /\.(m?js|css|html?|json|map|txt|xml|svg|webmanifest)$/i;
const ENV_FILE = /(^|\/)(\.env(\..+)?|\.envrc|[^/]+\.env)$/i;

// The forms a value is looked for in what the browser downloads: as it is,
// and as the encodings a bundler or a careless line of code gives it. A value
// cut in two, reversed, encrypted or encoded inside a longer text is none of
// these, and passes
export function encodedForms(value: string): { form: string; text: string }[] {
  const bytes = Buffer.from(value, "utf8");
  const hex = bytes.toString("hex");
  const forms = [
    { form: "", text: value },
    { form: "base64", text: bytes.toString("base64").replace(/=+$/, "") },
    { form: "base64url", text: bytes.toString("base64url") },
    { form: "hex", text: hex },
    { form: "hex", text: hex.toUpperCase() },
    { form: "URL-encoded", text: encodeURIComponent(value) },
    { form: "JSON-escaped", text: JSON.stringify(value).slice(1, -1) },
  ];
  return forms.filter((f, i) => forms.findIndex((g) => g.text === f.text) === i);
}

// The shapes of a token beyond the ones borgo deploy push refuses by: each is
// the format its vendor publishes (docs/design/audit.md lists where), and each
// is one that is a secret almost every time it matches.
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/([^\s:@/"'\x60]+):([^\s@/"'\x60]+)@(\[[^\]\s]*\]|[^\s"'\x60/?:]+)[^\s"'\x60/?]*/i;
const DB_KIND = "a database address with its password";
// the same of a web address: a user, a password written out, a host. A key alone before the @ - a Sentry DSN - is none
const WEB_URL = /\bhttps?:\/\/([^\s:@/"'\x60]+):([^\s@/"'\x60]+)@(\[[^\]\s]*\]|[^\s"'\x60/?:]+)/i;
const WEB_KIND = "a web address with its password";
// ENV NAME value, the form of a Dockerfile with a space where the others have a sign
const DOCKER_ENV = /^\s*ENV\s+([A-Za-z_][A-Za-z0-9_]*)\s+["']?([^"'\s#]+)["']?\s*$/;
const DOCKERFILE = /(^|\/)Dockerfile[^/]*$/i;

// What the blocks of a key file say it holds: true when every block is a
// public key or a certificate, each whole, and nothing in the text names a
// private key. No block at all - the binary form, an empty file, a block cut
// short - is not known to be public, and the file stays what its name says
const PUBLIC_BLOCK = /^(?:(?:RSA |EC )?PUBLIC KEY|(?:TRUSTED |X509 )?CERTIFICATE|(?:NEW )?CERTIFICATE REQUEST)$/;
export function pemIsPublicOnly(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("latin1");
  if (/PRIVATE KEY/.test(text)) return false;
  let blocks = 0;
  let rest = text;
  for (let at = rest.indexOf("-----BEGIN "); at >= 0; at = rest.indexOf("-----BEGIN ")) {
    const begin = /^-----BEGIN ([A-Z0-9 ]{1,40})-----/.exec(rest.slice(at, at + 64));
    if (!begin || !PUBLIC_BLOCK.test(begin[1]!)) return false;
    const end = rest.indexOf(`-----END ${begin[1]}-----`, at);
    if (end < 0) return false;
    blocks++;
    rest = rest.slice(end + begin[1]!.length + 14);
  }
  return blocks > 0;
}

// A value written to stand for one: a run of x, a word that says so, or the
// example a vendor's own documentation prints - which is in a thousand
// repositories and opens nothing. The examples are written in two pieces, so
// that this file is not itself a finding of a scanner
const MADE_UP_RUN = /([xX*#.?0])\1{7,}/;
const MADE_UP_WORD = /example|dummy|your[-_]|[-_]here|placeholder|changeme|paste|sample|redacted|(?:1234567890abcdef){2}/i;
const DOCUMENTED = ["ABC-DEF1234ghIkl-" + "zyx57W2v1u123ew11", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_" + "adQssw5c", "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/" + "K1SZFPTOtr/KBHBeksoGMGw=="];
const madeUp = (text: string) => MADE_UP_RUN.test(text) || MADE_UP_WORD.test(text) || DOCUMENTED.some((example) => text.includes(example));

// the password a developer gives the database of their own machine
const DEV_PASSWORD = /dev|test|local|pass|pw|admin|root|postgres|mysql|mongo|redis|secret|demo/i;
// what says a value is a key: a name of one before it on its line, or the value being what a name is set to
const KEY_NAME = /key|token|secret|bearer|auth|credential|passw/i;
const SET_TO = /[=:]\s*["'\x60]?$/;
const asKey = (before: string) => KEY_NAME.test(before) || SET_TO.test(before);

// How much a shape says by itself decides how much has to be said around it.
// A value of letters of both cases and digits that change class as a random
// one does (three of five neighbours, where a name made of words changes at one
// of five) is a key wherever it is written whole: an argument of a call, an
// item of a list, a line of notes. One made of words needs the name of a key
// before it. Neither is one where it is a piece of something longer: a class
// of a stylesheet, an anchor, a step of a path, the stem of a file's name
function mixed(body: string): boolean {
  if ((body.match(/[-_]/g) ?? []).length > 2) return false;
  const letters = body.replace(/[-_]/g, "");
  const kind = (c: string) => (c >= "0" && c <= "9" ? 0 : c === c.toLowerCase() ? 1 : 2);
  let changes = 0;
  for (let i = 1; i < letters.length; i++) if (kind(letters[i]!) !== kind(letters[i - 1]!)) changes++;
  return letters.length >= 32 && changes >= 0.4 * (letters.length - 1);
}
// after: what follows the match, the first 700 characters of it
type Around = { before: string; line: string; file: string; after: string };
const written = (m: RegExpExecArray, at: Around) => !/[.\/#]$/.test(at.before) && !/^(?:\.[A-Za-z]|\/)/.test(at.line.slice(at.before.length + m[0].length));

// A Google key the browser is given on purpose, and only that: the apiKey of
// a Firebase web configuration (in a file that holds the rest of one), the
// key of an app's google-services file, the address of a Maps script or
// embed, reCAPTCHA. A key under another name in the same file, or in a call
// to a Maps web service (geocode, places), is a server's
const PUBLIC_GOOGLE_LINE = /maps\/api\/js\b|maps\/embed|maps\/api\/staticmap|recaptcha|gtag\(/i;
const publicGoogle = (at: Around) =>
  PUBLIC_GOOGLE_LINE.test(at.line) || (/(?:\bapiKey|\bcurrent_key)["']?\s*[:=]\s*["'\x60]?$/.test(at.before) && /authdomain|firebaseapp\.com|messagingsenderid|mobilesdk_app_id/.test(at.file));

// GitHub's tokens end in a checksum, the CRC-32 of the thirty characters after
// the prefix written in base 62 on six: one that holds was issued by GitHub,
// whatever words it happens to spell. One that does not hold is still reported
// by its prefix and length - the format is GitHub's to change - unless it
// reads as a placeholder
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const GITHUB_ISSUED = "a GitHub token whose checksum holds";
function githubChecksum(token: string): boolean {
  const body = token.slice(4, 34);
  let n = Bun.hash.crc32(body);
  let digits = "";
  for (; n > 0; n = Math.floor(n / 62)) digits = BASE62[n % 62] + digits;
  return digits.padStart(6, "0") === token.slice(34);
}
// a web token that opens nothing: expired, or of the role every visitor has
function spentWebToken(token: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
    return (typeof payload.exp === "number" && payload.exp * 1000 < Date.now()) || payload.role === "anon";
  } catch {
    return false;
  }
}

// m: the match; before: its line up to it; line: its whole line; file: the whole text, in lower case
type ShapeAlso = (m: RegExpExecArray, at: Around) => boolean;
const TOKEN_SHAPES: [string, RegExp, ShapeAlso?][] = [
  [GITHUB_ISSUED, /\bgh[pousr]_[A-Za-z0-9]{36}\b/, (m) => githubChecksum(m[0])],
  ["a private key", SNIFFS.find(([kind]) => kind === "a private key")![1], (m, at) => !madeUp(at.line.slice(at.before.length + m[0].length))],
  ...SNIFFS.filter(([kind]) => kind !== "a private key"),
  ["an AWS secret access key", /aws_?secret_?access_?key["']?\s*[=:]\s*["']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/i],
  // AIza and thirty-five more, no more and no fewer, is the whole of a key as Google issues them, and needs
  // no name beside it; a longer run after AIza is one only beside the name of a key or as what a name is set to
  ["a Google API key", /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{30,}/, (m, at) => !publicGoogle(at) && (asKey(at.before) || (m[0].length === 39 && written(m, at)))],
  ["a GitLab token", /(?<![A-Za-z0-9_-])gl(?:pat|dt|rt|cbt|ptt|soat)-[A-Za-z0-9_-]{20,}/],
  ["a Slack webhook address", /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{20,}/],
  ["a Stripe webhook secret", /(?<![A-Za-z0-9_])whsec_[A-Za-z0-9]{24,}/],
  ["an npm token", /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{30,}/],
  ["a SendGrid key", /(?<![A-Za-z0-9_])SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/],
  ["an sk- API key", /(?<![A-Za-z0-9_-])sk-(?:[a-z]+-)?(?:[a-z0-9]+-)?([A-Za-z0-9_-]{40,})/, (m, at) => classes(m[1]!.replace(/[-_]/g, "")) >= 3 && (/^sk-(proj|ant|svcacct|admin|or)-/.test(m[0]) || (written(m, at) && (mixed(m[1]!) || KEY_NAME.test(at.before))))],
  ["a JSON web token", /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/, (m) => !spentWebToken(m[0])],
  [DB_KIND, DB_URL, (m) => m[2]!.length >= 8 && m[2] !== m[1] && !/[$<>{}*%]/.test(m[2]!) && !isPlaceholder(m[2]!) && !(LOOPBACK_HOST.test(m[3]!.toLowerCase()) && (DEV_PASSWORD.test(m[2]!) || m[2]!.toLowerCase().includes(m[1]!.toLowerCase())))],
  ["a Docker access token", /(?<![A-Za-z0-9_])dckr_pat_[A-Za-z0-9_-]{27,}/],
  ["a DigitalOcean token", /(?<![A-Za-z0-9_])do[pors]_v1_[A-Za-z0-9]{40,}/],
  ["an age secret key", /AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{50,}/],
  ["a Telegram bot token", /(?:(?<![0-9A-Za-z])|(?<=\/bot))\d{6,10}:([A-Za-z0-9_-]{30,45})(?![A-Za-z0-9_-])/, (m, at) => classes(m[1]!.replace(/[-_]/g, "")) >= 3 && (/telegram|bot[_-]?token|\/bot\d/.test(at.file) || /^\d{8,10}:AA[A-Za-z0-9_-]{33}$/.test(m[0]))],
  ["an Azure storage account key", /AccountKey=[A-Za-z0-9+/]{86,88}={0,2}/],
  [WEB_KIND, WEB_URL, (m) => m[2]!.length >= 8 && m[2] !== m[1] && !/[$<>{}*%]/.test(m[2]!) && !isPlaceholder(m[2]!) && !(LOOPBACK_HOST.test(m[3]!.toLowerCase()) && (DEV_PASSWORD.test(m[2]!) || m[2]!.toLowerCase().includes(m[1]!.toLowerCase())))],
  // the account's name opens nothing alone: it is one with the thirty-two of its token on its line or the next
  // the SID is the shape; the token beside it - later on its line or on the next, within 300 characters of each - is
  // looked for in what follows the one SID. As one pattern with two open runs it was cubic on a line of SIDs
  ["a Twilio account SID with its auth token", /(?<![A-Za-z0-9])AC[0-9a-f]{32}(?![A-Za-z0-9])/, (_m, at) => /(?<![A-Za-z0-9])[0-9a-f]{32}(?![A-Za-z0-9])/.test(at.after.split("\n", 2).map((line) => line.slice(0, 300)).join("\n"))],
  ["a Mailgun key", /(?<![A-Za-z0-9_-])key-[0-9a-f]{32}(?![A-Za-z0-9])/, written],
];

const EVERY_SHAPE = TOKEN_SHAPES.map(([kind, shape, also]) => [kind, new RegExp(shape.source, shape.flags.includes("g") ? shape.flags : `${shape.flags}g`), also] as const);

/** Every shape a file is searched for, as it is run: for the test that times each on hostile lines. */
export const tokenShapes = (): readonly (readonly [kind: string, shape: RegExp])[] => EVERY_SHAPE.map(([kind, shape]) => [kind, shape] as const);
/** The search itself, as a file's bytes meet it - every shape with what else it asks: for the same test. */
export const tokenIn = (bytes: Uint8Array): { kind: string; line: number } | null => tokenShape(bytes);

// The first thing in these bytes that reads as a token: the kind and the line.
// Every match of a shape is tried, in order, until one is a token: a first one
// that is an example or a class of a stylesheet does not hide the next. file is
// the whole text the bytes are a part of, in lower case, for the shapes that
// mean something only by what the file speaks of
const OUT_OF_TIME = Symbol("out of time");
// expired: the clock of the run, looked at between one shape and the next and every few
// candidates of one - a file must not hold a run past its bound. Thrown: OUT_OF_TIME
function tokenShape(bytes: Uint8Array, file?: string, expired?: () => boolean): { kind: string; line: number } | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("latin1");
  const whole = file ?? text.toLowerCase();
  for (const [kind, shape, also] of EVERY_SHAPE) {
    if (expired?.()) throw OUT_OF_TIME;
    let tried = 0;
    for (const m of text.matchAll(shape)) {
      if (expired !== undefined && (++tried & 63) === 0 && expired()) throw OUT_OF_TIME;
      const start = text.lastIndexOf("\n", m.index - 1) + 1;
      const end = text.indexOf("\n", m.index);
      const line = text.slice(start, end < 0 ? text.length : end);
      if (kind !== DB_KIND && kind !== WEB_KIND && kind !== GITHUB_ISSUED && madeUp(m[0])) continue;
      if (also && !also(m, { before: text.slice(start, m.index), line, file: whole, after: text.slice(m.index + m[0].length, m.index + m[0].length + 700) })) continue;
      return { kind, line: text.slice(0, m.index).split("\n").length };
    }
  }
  return null;
}

const NOT_TEXT = "by name and by first bytes alike a picture, a font, an archive, a document or a program: never read";
// name: the endings a format is written under. A file is left out only when both say the same format
const BINARY_FORMATS: [name: string, endings: RegExp | null, magic: (number[] | string)[], at?: [number, string]][] = [
  ["png", /^png$/, [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]],
  ["jpeg", /^jpe?g$/, [[0xff, 0xd8, 0xff]]],
  ["gif", /^gif$/, ["GIF87a", "GIF89a"]],
  ["webp", /^webp$/, ["RIFF"], [8, "WEBP"]],
  ["pdf", /^pdf$/, ["%PDF-"]],
  ["zip", /^(zip|jar|war|docx|xlsx|pptx|odt|ods|epub|apk|whl|nupkg|vsix)$/, [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06]]],
  ["gzip", /^(gz|tgz)$/, [[0x1f, 0x8b, 0x08]]],
  ["woff", /^woff$/, ["wOFF"]],
  ["woff2", /^woff2$/, ["wOF2"]],
  ["ico", /^ico$/, [[0x00, 0x00, 0x01, 0x00]]],
  ["wasm", /^wasm$/, [[0x00, 0x61, 0x73, 0x6d]]],
  ["sqlite", /^(sqlite3?|db)$/, ["SQLite format 3\0"]],
  // a program is also written under no ending at all: null stands for that
  ["elf", /^(so|o|node|elf|bin)$/, [[0x7f, 0x45, 0x4c, 0x46]]],
  ["pe", /^(exe|dll|node|sys)$/, ["MZ"]],
  ["mach-o", /^(dylib|node|o|bin)$/, [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]]],
];
// the names without an ending that a tool reads as text
const TEXT_BY_NAME = /^(dockerfile|containerfile|makefile|procfile|jenkinsfile|caddyfile|vagrantfile|gemfile|rakefile|brewfile|justfile)/i;

/**
 * The closed list of what is not text, told by two things that must agree:
 * the ending of the name and the first bytes. A script that begins with the
 * bytes of a picture is read; so is a picture's name over text.
 */
export function binaryKind(path: string, start: Uint8Array): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ending = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  const bare = dot === -1 && !TEXT_BY_NAME.test(name) && secretFileReason(path) === null;
  const has = (sig: number[] | string, at = 0) => {
    const bytes = typeof sig === "string" ? [...Buffer.from(sig, "latin1")] : sig;
    return start.length >= at + bytes.length && bytes.every((byte, i) => start[at + i] === byte);
  };
  for (const [kind, endings, magic, also] of BINARY_FORMATS) {
    const program = kind === "elf" || kind === "mach-o";
    if (!(endings!.test(ending) || (program && bare))) continue;
    if (magic.some((sig) => has(sig)) && (also === undefined || has(also[1], also[0]))) return kind;
  }
  return null;
}

function secretChecks(env: AuditEnv, all: Source[], notChecked: NotChecked[]): Finding[] {
  const out: Finding[] = [];

  // 1. a server value, or a secret's name, in what the browser downloads
  const servedLinks = () => [...new Set([...(env.linksUnder?.("public/assets") ?? []), ...(env.linksUnder?.("public") ?? [])])];
  if (!env.exists("public/assets") && !servedLinks().length) notChecked.push({ group: "secrets", what: "the client bundle", why: "public/assets is not there: run borgo build, then borgo audit" });
  if (env.exists("public") || servedLinks().length) {
    const values: { name: string; value: string; file: string; line: number }[] = [];
    const names = new Set(BORGO_SECRET_NAMES);
    for (const { file, vars } of all) {
      for (const [name, v] of vars) {
        if (/^BORGO_PUBLIC_/.test(name)) continue;
        if (SECRET_NAME.test(name) && name.length >= 8) names.add(name);
        if (v.value.length < 12 || v.unresolved) continue;
        if (((SECRET_NAME.test(name) || (SECRET_WORD.test(name) && !/PUBLIC/i.test(name))) && !isPlaceholder(v.value)) || CREDENTIALS_URL.test(v.value) || literalSecret(v.value, 24)) values.push({ name, value: v.value, file, line: v.line });
      }
    }
    const word = [...names].map((name) => ({ name, re: new RegExp(`(?<![A-Za-z0-9_])${escapeRe(name)}(?![A-Za-z0-9_])`) }));
    // everything under public/ is served: the bundle in assets/ first, then the rest, whatever a file is named
    const served = [...env.listTree("public/assets", MAX_ASSETS + 1).map((asset) => `assets/${asset}`), ...env.listTree("public", MAX_ASSETS + 1).filter((asset) => !asset.startsWith("assets/"))];
    if (served.length > MAX_ASSETS) notChecked.push({ group: "secrets", what: "the client bundle", why: `public/ holds more than ${MAX_ASSETS} files: the first ${MAX_ASSETS} were read` });
    const unread: string[] = [];
    const clock = env.now ?? (() => performance.now());
    const began = clock();
    for (const asset of served.slice(0, MAX_ASSETS)) {
      const file = `public/${asset}`;
      if (clock() - began > TRACKED_MS) {
        notChecked.push({ group: "secrets", what: "the client bundle", why: `stopped at the bound of ${TRACKED_MS / 1000} seconds, before ${safe(file)}: the files after it were not read` });
        break;
      }
      if (env.isLink?.(file)) continue;
      const text = env.readFile(file);
      if (text === null) {
        unread.push(safe(file));
        continue;
      }
      const lineOf = (index: number) => text.slice(0, index).split("\n").length;
      for (const v of values) {
        for (const { form, text: needle } of encodedForms(v.value)) {
          const index = text.indexOf(needle);
          if (index < 0) continue;
          out.push(
            finding(
              "secrets/client-bundle-value",
              `the value of ${safe(v.name, 60)} (${safe(v.file)}:${v.line}), ${maskSecret(v.value)},${form ? ` written as ${form},` : ""} is in this file, which every visitor downloads`,
              "rotate it now - it is published - and read it in a loader or in api/, never in code a page ships; a value the browser needs is a BORGO_PUBLIC_ variable",
              { file: safe(file), line: lineOf(index), evidence: { said: `${v.name} ${form}`, secret: v.value } },
            ),
          );
          break;
        }
      }
      for (const { name, re } of ASSET_TEXT.test(asset) ? word : []) {
        const m = re.exec(text);
        if (m) out.push(finding("secrets/client-bundle-name", `the name ${safe(name, 60)} is in this file: code that reads a secret variable reached the client bundle`, "read it in a loader, an action or api/ - they are taken out of what the browser gets", { file: safe(file), line: lineOf(m.index) }));
      }
    }
    const links = servedLinks();
    if (links.length) notChecked.push({ group: "secrets", what: `${links.slice(0, 5).map((name) => safe(name)).join(", ")}${links.length > 5 ? ` and ${links.length - 5} more` : ""} in what is served`, why: "a link that is not followed: the server serves what it names, and this command did not read it - a value there is not found" });
    if (unread.length) notChecked.push({ group: "secrets", what: `${unread.length} served ${unread.length === 1 ? "file" : "files"}: ${unread.slice(0, 5).join(", ")}${unread.length > 5 ? ` and ${unread.length - 5} more` : ""}`, why: `not read: larger than ${MAX_ASSET / 1024 / 1024} MiB, or not a file this can open - a value in it is not found` });
  }

  // 2. what git holds
  const fromGit = env.git.tracked();
  // from outside git is not started: the files that are there are read in its place
  const walked = fromGit === null ? (env.git.present?.() ?? null) : null;
  if (fromGit === null && walked === null) {
    notChecked.push({ group: "secrets", what: "the files git tracks", why: env.git.refused?.() ? `git was not started here: ${env.git.refused()}` : "this folder is not in a git work tree, or git did not answer" });
    return out;
  }
  const tracked = fromGit ?? walked!.files;
  const there = walked !== null;
  const unknown = " - present in the folder; whether git tracks it was not checked";
  if (walked !== null) {
    notChecked.push({
      group: "secrets",
      what: "what git tracks and ignores",
      why: `git is not started in a folder audited from outside: the files of the folder were listed in its place - ${walked.files.length} of them, what a build wrote included - and what of them was not read is said line by line; so a finding is of a file that is present, tracked or not. secrets/env-tracked and secrets/file-tracked are reported as secrets/env-present and secrets/file-present, one level lower; secrets/env-not-ignored is not done: run borgo audit inside the project for it`,
    });
    if (walked.more) notChecked.push({ group: "secrets", asked: true, what: "the files of the folder", why: `the folder holds more than ${walked.max} files, or folders past the bound of the walk: the first ${walked.files.length} were read and the rest were not - a secret in one of those is not found` });
  }
  if (tracked.length > MAX_TRACKED) notChecked.push({ group: "secrets", what: "the files git tracks", why: `${tracked.length} files are tracked: the first ${MAX_TRACKED} were read, and the other ${tracked.length - MAX_TRACKED} were not` });
  const now = env.now ?? (() => performance.now());
  const started = now();
  const expired = () => now() - started > TRACKED_MS;
  const links: string[] = [];
  const cut: string[] = [];
  const named = (paths: string[]) => `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;
  let read = 0;
  let opened = 0;
  for (const raw of tracked.slice(0, MAX_TRACKED)) {
    if (now() - started > TRACKED_MS) {
      notChecked.push({ group: "secrets", what: there ? "the files of the folder" : "the files git tracks", why: `stopped at the bound of ${TRACKED_MS / 1000} seconds: ${read} of ${tracked.length} files were read`, ...(there ? { asked: true as const } : {}) });
      break;
    }
    read++;
    // a backslash is a separator on Windows only: elsewhere it is a character of a name
    const path = process.platform === "win32" ? raw.replaceAll("\\", "/") : raw;
    const shown = safe(path);
    const byName = secretFileReason(path);
    // a key file by its name whose every block is a public key or a certificate is not one: its header is read.
    // One cut at the size read could hold a private block further down, and keeps its name's verdict
    const keyBytes = byName !== null && /by its extension/.test(byName) && !env.isLink?.(path, true) ? env.readBytes(path, SNIFFED, "head") : null;
    const reason = keyBytes !== null && keyBytes.length < SNIFFED && pemIsPublicOnly(keyBytes) ? null : byName;
    if (there) {
      // lower certainty: the file is here, and whether it is in the history is not known
      if (reason === "an environment file") {
        const text = env.isLink?.(path, true) ? null : env.readBytes(path, SNIFFED, "head");
        const secret = (text === null ? [] : readings(text)).some((reading) => {
          const body = Buffer.from(reading).toString("utf8");
          return body.split(/\r?\n/).some((line) => {
          const set = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\s#]*)/.exec(line);
          return set !== null && ((SECRET_NAME.test(set[1]!) && !/PUBLIC/i.test(set[1]!) && literalSecret(set[2]!)) || tokenShape(Buffer.from(set[2]!, "latin1"), body.toLowerCase()) !== null);
          });
        });
        if (secret) out.push(finding("secrets/env-present", `an environment file with values that read as secrets is present in the folder; whether git tracks it was not checked: if it does, what it holds is in every clone and stays in the history`, `inside the project: git rm --cached ${shown} if it is tracked, add it to .gitignore, and rotate what it held`, { file: shown, evidence: { said: `env-present ${createHash("sha256").update(text ?? new Uint8Array()).digest("hex")}` } }));
      } else if (reason !== null && !/git's own|the build's/.test(reason) && reason !== "a database file") {
        out.push(finding("secrets/file-present", `present in the folder, and by its name ${reason}; whether git tracks it was not checked`, `inside the project: git rm --cached ${shown} if it is tracked, and rotate what it held`, { file: shown }));
      }
    } else if (reason === "an environment file") {
      // accepted as it is: the pin is of what the file holds, which every clone holds too
      const held = env.isLink?.(path, true) ? null : env.readBytes(path, SNIFFED, true);
      out.push(finding("secrets/env-tracked", "an environment file is tracked by git: what it holds is in every clone and stays in the history", `git rm --cached ${shown}, add it to .gitignore, and rotate what it held`, { file: shown, evidence: { said: `env-tracked ${createHash("sha256").update(held ?? new Uint8Array()).digest("hex")}` } }));
    } else if (reason !== null && !/git's own|the build's/.test(reason) && reason !== "a database file") {
      out.push(finding("secrets/file-tracked", `tracked by git, and by its name ${reason}`, `git rm --cached ${shown} and rotate what it held, or accept it with a reason if it is not what its name says`, { file: shown }));
    }
    // a link is a name for another file: what it names is read where it is, if git tracks it, and not through the link
    if (env.isLink?.(path, true)) {
      links.push(shown);
      continue;
    }
    let head: Uint8Array | null;
    if (there) {
      // From outside every file is met, and every file is read as the bytes it is - a NUL in it
      // does not make it unread: the shapes looked for are ASCII. Left out is only what is, by
      // its name AND by its first bytes, a picture, a font, an archive or a program - and it is said
      const start = env.readBytes(path, 16, "head");
      if (start !== null && binaryKind(path, start) !== null) {
        env.skip?.(path, NOT_TEXT, false);
        continue;
      }
      // whole, up to the size read; past it the file is said, and fails the run
      head = env.readBytes(path, MAX_ASSET, true);
    } else head = env.readBytes(path, SNIFFED, true);
    if (head === null) continue;
    opened++;
    if (head.length === 0) continue;
    if (!there && head.length >= SNIFFED) cut.push(shown);
    // every reading of the file (see readings): what any of them holds is found, once
    const fix = "take it out of the file and out of the history, and rotate it: a secret that was pushed is published";
    const hits: Finding[] = [];
    const seenHits = new Set<string>();
    const seenNames = new Set<string>();
    let more = 0;
    let timeUp = false;
    try {
    for (const bytes of readings(head)) {
    const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("latin1").toLowerCase();
    const sniff = (_name: string, part: Uint8Array) => tokenShape(part, whole, expired);
    const first = sniff(path, bytes);
    if (first) {
      // every line that holds one, up to a few: one key taken out must not leave the next unseen
      let any = false;
      const fileLines = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("latin1").split("\n");
      for (let i = 0; i < fileLines.length; i++) {
        if (fileLines[i]!.length < 8) continue;
        const hit = sniff(path, Buffer.from(fileLines[i]!, "latin1"));
        if (!hit) continue;
        any = true;
        // the same line in another reading is the same finding: told by what of it is plain text
        const key = `${hit.kind}\n${fileLines[i]!.replace(/[^\x20-\x7e]/g, "").trim()}`;
        if (seenHits.has(key)) continue;
        seenHits.add(key);
        if (hits.length >= HITS_PER_FILE) more++;
        else hits.push(finding("secrets/token-in-file", `holds what reads as ${hit.kind}${there ? unknown : ""}`, fix, { file: shown, line: i + 1, evidence: { said: hit.kind, secret: fileLines[i]!.trim() } }));
      }
      if (!any && !seenHits.has(first.kind) && seenHits.add(first.kind)) hits.push(finding("secrets/token-in-file", `holds what reads as ${first.kind}${there ? unknown : ""}`, fix, { file: shown, line: first.line, evidence: { said: first.kind } }));
    }
    if (!CONFIG_FILE.test(path) || (!there && head.length >= SNIFFED)) continue;
    const lines = Buffer.from(bytes).toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // a line of a minified file is not a setting
      if (lines[i]!.length > 1000) continue;
      // NAME: value or NAME=value, alone on its line - a comma or a comment may follow - or, in a script, NAME=value in front of a command
      const set = /^\s*(?:-\s*)?(?:export\s+|ENV\s+|Environment=)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?([^"'\s#]+)["']?\s*,?\s*(?:#.*)?$/.exec(lines[i]!) ?? (/\.sh$/i.test(path) ? /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=["']?([^"'\s#]+)["']?\s+[^\s#]/.exec(lines[i]!) : null) ?? (DOCKERFILE.test(path) ? DOCKER_ENV.exec(lines[i]!) : null);
      const m = set === null ? null : ([set[0], set[1]!, set[2]!.replace(/,$/, "")] as const);
      // a name that ends as what describes a secret - its header, its algorithm, its endpoint - names none; a test key of Stripe opens nothing
      if (!m || !SECRET_NAME.test(m[1]) || /PUBLIC/i.test(m[1]) || NOT_A_SECRET_NAME.test(m[1]) || /^[srp]k_test_/.test(m[2]) || !literalSecret(m[2])) continue;
      if (seenNames.has(`${m[1]}=${m[2]}`)) continue;
      seenNames.add(`${m[1]}=${m[2]}`);
      out.push(finding("secrets/named-value", `${safe(m[1]!, 60)} is given a literal value, ${maskSecret(m[2]!)}, ${there ? "in a file of the folder; whether git tracks it was not checked" : "in a tracked file"}`, "set it on the host and name it here by reference (${NAME}), and rotate it if it was real", { file: shown, line: i + 1, evidence: { said: m[1]!, secret: m[2]! } }));
    }
    }
    } catch (error) {
      if (error !== OUT_OF_TIME) throw error;
      timeUp = true;
    }
    if (more && hits.length) {
      hits[hits.length - 1]!.message += ` (and ${more} more in this file, not listed)`;
      MORE.set(hits[hits.length - 1]!, more);
    }
    out.push(...hits);
    if (timeUp) {
      // the bound of the run, met inside a file: what was found so far stands, the rest is said
      notChecked.push({ group: "secrets", what: there ? "the files of the folder" : "the files git tracks", why: `ran out of time in ${shown}: the bound of ${TRACKED_MS / 1000} seconds was met while it was being read - ${read - 1} of ${tracked.length} files were read before it`, ...(there ? { asked: true as const } : {}) });
      break;
    }
  }
  if (links.length) notChecked.push({ group: "secrets", ...(there ? { asked: true as const } : {}), what: `${links.length} ${there ? "" : "tracked "}${links.length === 1 ? "link" : "links"}: ${named(links)}`, why: "a link is not followed: what it names is read only where git tracks it under its own name" });
  if (cut.length) notChecked.push({ group: "secrets", what: `${cut.length} tracked ${cut.length === 1 ? "file" : "files"} past the first MiB: ${named(cut)}`, why: "the first MiB of a file is read, and the rest of these was not" });

  // a run that read no file of the folder has found nothing because it looked at nothing
  if (there && opened === 0) notChecked.push({ group: "secrets", asked: true, what: "the files of the folder", why: "no file of the folder was read: nothing can be said of what it holds" });

  // 3. an environment file one `git add .` away from the history: git's own question, not asked from outside
  if (there) return out;
  const here = [...PRODUCTION_ENV_FILES, ...OTHER_ENV_FILES].filter((file) => ENV_FILE.test(file) && env.exists(file) && !tracked.includes(file));
  const ignored = env.git.ignored(here);
  if (ignored !== null) {
    for (const file of here.filter((f) => !ignored.map((p) => p.replaceAll("\\", "/")).includes(f)).sort()) {
      out.push(finding("secrets/env-not-ignored", "an environment file that git neither tracks nor ignores: the next `git add .` commits it", `add ${file} to .gitignore`, { file }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// pictures of other sites

const privateV4 = (a: number, b: number): string | null => {
  if (a === 127 || a === 0) return "this machine";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return "an address of a private network";
  if (a === 169 && b === 254) return "a link-local address, where a cloud keeps its credentials";
  return null;
};

// A host is first made the address it is - 0177.0.0.1, 127.1, 2130706433 and
// [::ffff:7f00:1] are all this machine - by the parser a fetch uses, and then judged
export function privateHost(host: string): string | null {
  let name = host.trim().replace(/^\*{1,2}\./, "").toLowerCase().replace(/\.$/, "");
  const bare = name.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  try {
    name = new URL(`http://${bare.includes(":") ? `[${bare}]` : name}/`).hostname;
  } catch {
    if (bare.includes(":")) return "an address this does not read";
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (v4) return privateV4(Number(v4[1]), Number(v4[2]));
  if (name.startsWith("[")) {
    // the eight groups, with the run of zeros written out
    const [head, tail] = name.slice(1, -1).split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const groups = (tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]).map((g) => parseInt(g, 16));
    if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return "an address this does not read";
    const zeros = (n: number) => groups.slice(0, n).every((g) => g === 0);
    if (zeros(7) && groups[7]! <= 1) return "this machine";
    if ((groups[0]! & 0xfe00) === 0xfc00 || (groups[0]! & 0xffc0) === 0xfe80) return "a private or local address";
    // an IPv4 address carried in an IPv6 one: mapped, compatible, or through the 64:ff9b::/96 translation
    if ((zeros(5) && groups[5] === 0xffff) || zeros(6) || (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0))) return privateV4(groups[6]! >> 8, groups[6]! & 0xff);
    return null;
  }
  if (name === "localhost" || name.endsWith(".localhost")) return "this machine";
  if (!name.includes(".") || /\.(local|internal|lan|intranet|corp|home\.arpa)$/.test(name)) return "a name only a private network answers";
  return null;
}

function imageChecks(env: AuditEnv, notChecked: NotChecked[]): Finding[] {
  const out: Finding[] = [];
  const record = env.readFile(".borgo/images.json");
  if (record === null) {
    if (env.exists("images.ts")) notChecked.push({ group: "images", what: "runtime.remote of images.ts", why: ".borgo/images.json is not there: images.ts is code, and this command runs none - run borgo build, then borgo audit" });
    return out;
  }
  let patterns: unknown[] = [];
  try {
    patterns = list(dict(dict(JSON.parse(record))?.remote)?.patterns);
  } catch {
    notChecked.push({ group: "images", asked: true, what: "runtime.remote of images.ts", why: ".borgo/images.json does not parse: run borgo build" });
    return out;
  }
  const at = { file: env.exists("images.ts") ? "images.ts" : ".borgo/images.json" };
  for (const raw of patterns.slice(0, 256)) {
    const p = dict(raw);
    if (!p || typeof p.hostname !== "string") continue;
    const host = safe(p.hostname, 80);
    if (String(p.protocol ?? "").toLowerCase().replace(/:$/, "") === "http") out.push(finding("images/remote-http", `runtime.remote fetches pictures from http://${host} in clear text: whoever stands between chooses the picture`, "name the https:// address", at));
    if (/^\*{1,2}\./.test(p.hostname.trim())) out.push(finding("images/remote-wildcard", `runtime.remote allows ${host}: every name under it, the ones other people can make included, is a picture this server fetches and serves as its own`, "name each host pictures come from", at));
    const why = privateHost(p.hostname);
    if (why) out.push(finding("images/remote-private-host", `runtime.remote names ${host}, ${why}: the front refuses a private address at fetch time, so the pattern serves nothing - or names something that was not meant to be reachable from /_image`, "take the pattern out, or name the public host", at));
  }
  return out;
}

// ---------------------------------------------------------------------------
// versions the app declares and ships on

// a tag says as many numbers as it says: "1.27" is not below 1.27.5
function tagBelow(tag: string, floor: string): boolean {
  const said = tag.split(".").map(Number);
  const min = parseVersion(floor);
  if (!min || said.some((n) => !Number.isInteger(n))) return false;
  for (let i = 0; i < Math.min(said.length, 3); i++) if (said[i] !== min[i]) return said[i]! < min[i]!;
  return false;
}

// The lowest version a range of package.json takes: ">=18", "^18", "18.x",
// "<19" (which takes anything below), an npm: alias, and the lowest branch of
// an alternation. null where it names no version - a tag, a workspace, a URL
export function lowestOfRange(range: string): string | null {
  const text = range.trim().replace(/^npm:(?:@[^/]+\/)?[^@]+@/, "");
  let lowest: string | null = null;
  for (const branch of text.split("||").map((b) => b.trim())) {
    const m = /^(>=|>|\^|~|=|<=|<)?\s*v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?(?:\s|$)/.exec(branch);
    if (!m) return null;
    const part = (s?: string) => (s === undefined || /[xX*]/.test(s) ? 0 : Number(s));
    const floor = m[1] === "<" || m[1] === "<=" ? "0.0.0" : `${Number(m[2])}.${part(m[3])}.${part(m[4])}`;
    if (lowest === null || !versionAtLeast(floor, lowest)) lowest = floor;
  }
  return lowest;
}

// a tag that moves and says no version: alpine, canary, slim, lts - alone or joined
const MOVING_TAG = /^(latest|canary|alpine|slim|debian|distroless|edge|nightly|stable|lts|current|main|master|next|beta|dev|bookworm|bullseye|trixie)(-[a-z0-9]+)*$/i;

function versionChecks(env: AuditEnv, notChecked: NotChecked[] = []): Finding[] {
  const out: Finding[] = [];
  const lineOf = (text: string, re: RegExp) => {
    const m = re.exec(text);
    return m ? text.slice(0, m.index).split("\n").length : undefined;
  };
  const pkgText = env.readFile("package.json") ?? "";
  let deps: Record<string, unknown> = {};
  try {
    const pkg = dict(JSON.parse(pkgText));
    deps = { ...(dict(pkg?.devDependencies) ?? {}), ...(dict(pkg?.dependencies) ?? {}) };
  } catch {}
  const floorOf = (name: string) => (typeof deps[name] === "string" ? declaredFloor(deps[name] as string) : null);

  const lock = env.readFile("bun.lock") ?? "";
  const locked = /"react":\s*\["react@(\d+\.\d+\.\d+)/.exec(lock)?.[1];
  const asksReact = typeof deps.react === "string" ? (deps.react as string) : null;
  const react = locked ?? (asksReact === null ? null : lowestOfRange(asksReact));
  if (!locked && asksReact !== null && react === null) notChecked.push({ group: "versions", what: "the version of react", why: `package.json asks for "${safe(asksReact, 60)}", which names no version, and no bun.lock says which one is installed` });
  if (react && !versionAtLeast(react, FLOORS.react)) {
    out.push(finding("versions/react-floor", `${locked ? `bun.lock holds react ${react}` : react === "0.0.0" ? `package.json asks for react "${safe(asksReact ?? "", 60)}", which takes any version below it` : `package.json asks for react from ${react}`}, below the ${FLOORS.react} borgo-framework is built and tested against`, `bun add react@^${FLOORS.react} react-dom@^${FLOORS.react}`, { file: "package.json", line: lineOf(pkgText, /"react"\s*:/) }));
  }

  const own = parseVersion(BORGO_VERSION);
  const asked = floorOf("borgo-framework");
  const askedParts = asked ? parseVersion(asked) : null;
  if (own && askedParts && askedParts[0]! < own[0]!) {
    out.push(finding("versions/borgo-major-behind", `package.json asks for borgo-framework from ${asked}, and this is borgo ${BORGO_VERSION}: fixes are made in the latest release and are not carried back`, "move to the current major: bunx borgo upgrade prints the plan", { file: "package.json", line: lineOf(pkgText, /"borgo-framework"\s*:/) }));
  }

  const goMod = env.readFile("go.mod");
  if (goMod !== null) {
    const half = /github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?\s+v(\d+\.\d+\.\d+)/.exec(goMod);
    const goHalf = half ? parseVersion(half[1]!) : null;
    if (goHalf && askedParts && (goHalf[0] !== askedParts[0] || goHalf[1] !== askedParts[1])) {
      out.push(finding("versions/borgo-halves-differ", `go.mod requires borgo v${half![1]} and package.json asks for borgo-framework from ${asked}: the two halves are released, and fixed, together`, goHalf[0] === askedParts[0] ? `bring both to the same release: go get github.com/LuigiDavideMicca/borgo${goHalf[0]! > 1 ? `/v${goHalf[0]}` : ""}@latest and bun add borgo-framework@^${goHalf[0]}` : "bring both to the same major: bunx borgo upgrade --write, then go mod tidy", { file: "go.mod", line: lineOf(goMod, /github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?\s+v/) }));
    }
    // "go 1.21 // a note", "go 1.21rc1": the number is read, whatever follows it on the line
    const directive = /^go\s+(\d+(?:\.\d+){0,2})(?:(?:rc|beta|alpha)\d*|-[0-9A-Za-z.-]+)?[ \t]*(?:\/\/.*)?$/m.exec(goMod);
    if (directive && !versionAtLeast(directive[1]!, FLOORS.go)) {
      out.push(finding("versions/go-directive", `go.mod says go ${directive[1]}, below the ${FLOORS.go} borgo's own module asks for`, `go mod edit -go=${FLOORS.go}`, { file: "go.mod", line: lineOf(goMod, /^go\s+\d/m) }));
    }
  }

  const dockerfile = env.readFile("Dockerfile");
  if (dockerfile !== null) {
    const lines = dockerfile.split(/\r?\n/);
    const args = new Map<string, string>();
    const stages = new Set<string>();
    for (let i = 0; i < lines.length && i < 2000; i++) {
      const arg = /^\s*ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(\S+))?/i.exec(lines[i]!);
      if (arg) {
        if (arg[2] !== undefined) args.set(arg[1]!, arg[2].replace(/^["']|["']$/g, ""));
        continue;
      }
      const from = /^\s*(?:FROM\s+(?:--platform=\S+\s+)?|COPY\s+(?:--\S+\s+)*--from=)(\S+)(?:\s+AS\s+(\S+))?/i.exec(lines[i]!);
      if (!from) continue;
      // an image named through a build argument is the argument's default, where it has one
      let unset = false;
      const image = from[1]!.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}|\$([A-Za-z_]\w*)/g, (whole, braced: string | undefined, fallback: string | undefined, bare: string | undefined) => {
        const value = args.get(braced ?? bare!) ?? fallback;
        if (value === undefined) unset = true;
        return value ?? whole;
      });
      const stage = stages.has(image.toLowerCase()) || /^\d+$/.test(image);
      if (from[2]) stages.add(from[2].toLowerCase());
      if (stage || image === "scratch") continue;
      const tag = /^[^@]*?(?::([^/:@]+))?(@sha256:[0-9a-f]{64})?$/i.exec(image);
      const why = unset ? "a tag only a build argument says, with no default in the file" : tag?.[2] ? null : tag?.[1] === undefined ? "no tag, which is latest" : tag[1] === "latest" ? "the tag latest" : MOVING_TAG.test(tag[1]) ? `the tag ${safe(tag[1], 30)}, which names no version` : null;
      if (why) {
        out.push(finding("versions/image-unpinned", `the image ${safe(from[1]!, 80)} has ${why}: what the app is built on changes without a change of this file, and the versions below it are not ones this can read`, "name a version - oven/bun:1.5, golang:1.27 - or a digest", { file: "Dockerfile", line: i + 1, evidence: { said: from[1]! } }));
        if (unset) continue;
      }
      const bun = /(?:^|\/)oven\/bun:(\d+(?:\.\d+){0,2})/.exec(image)?.[1];
      const go = /(?:^|\/)golang:(\d+(?:\.\d+){0,2})/.exec(image)?.[1];
      // "1", "1-alpine": a major only. It is not below the floor's major, and which release it is nobody can say from the file
      for (const [name, version, floor] of [["bun", bun, FLOORS.bun], ["go", go, FLOORS.go]] as const) {
        if (version && !version.includes(".") && !tagBelow(version, floor)) notChecked.push({ group: "versions", what: `the ${name} of the image ${safe(image, 80)}`, why: `the tag names a major version only: which release it is changes with every pull, and it is not compared with the floor ${floor}` });
      }
      if (bun && tagBelow(bun, FLOORS.bun)) out.push(finding("versions/bun-image", `the image ${safe(image, 80)} is bun ${bun}, below borgo's floor ${FLOORS.bun}: the render service of production would run on it`, `oven/bun:${FLOORS.bun.split(".").slice(0, 2).join(".")} or later`, { file: "Dockerfile", line: i + 1 }));
      if (go && tagBelow(go, FLOORS.go)) out.push(finding("versions/go-image", `the image ${safe(image, 80)} is go ${go}, below borgo's floor ${FLOORS.go}: the front would be built with a go that no longer gets its fixes`, `golang:${FLOORS.go.split(".").slice(0, 2).join(".")} or later`, { file: "Dockerfile", line: i + 1 }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// known vulnerabilities: asked of the tools that keep the lists

// the JSON values written one after another on a stream, as govulncheck -json writes them
function jsonStream(text: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" && depth > 0 && --depth === 0 && start >= 0) {
      try {
        out.push(JSON.parse(text.slice(start, i + 1)));
      } catch {}
      start = -1;
    }
  }
  return out;
}

const TOOL_TIMEOUT = 120_000;

/// The two settings of go that audit writes over the developer's own: no
// toolchain is fetched and run because a go.mod names one, and no C compiler
// is started, while an audit runs. Every other setting of go - the proxy, the
// list of vulnerabilities, the private modules - is the developer's, as it is
// when they type govulncheck themselves
export const GO_SET: Record<string, string> = { GOTOOLCHAIN: "local", CGO_ENABLED: "0" };

// What a tool wrote on its error stream when it did not do its work, as a
// sentence of the report: its lines that say something, the folder's own path
// taken out, as text a terminal may be shown
function toolSaid(env: AuditEnv, err: string | undefined): string {
  if (!err) return "";
  let text = err
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(For details on|There are errors with|note:)/.test(line))
    .join("; ");
  for (const root of new Set([env.root + sep, env.root.replaceAll("\\", "/") + "/", env.root.replaceAll("/", "\\") + "\\", env.root])) text = text.replaceAll(root, "");
  return text ? `. It said: ${safe(text, 300)}` : "";
}

// a line of configuration as a report may show it: the user and password of an address, and what a token is given, are not for it
const lineShown = (line: string) =>
  safe(
    line
      .replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'\x60]*@/g, "$1***@")
      .replace(/((?:_authToken|_auth|_password|token|password|username)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, "$1***"),
    160,
  );

/**
 * Who bun audit asked, as far as the project's files say it: the lines of its
 * .npmrc and bunfig.toml that name a registry, as they are written less the
 * credentials. Said, never decided on: the tool was started whatever they say.
 */
function registrySaid(env: AuditEnv): string {
  const lines: string[] = [];
  for (const file of [".npmrc", "bunfig.toml"]) {
    if (!env.exists(file)) continue;
    const text = env.readFile(file);
    if (text === null) {
      lines.push(`${file}: there, and not read here (too large, or a link)`);
      continue;
    }
    const hits = text
      .split(/\r\n|\r|\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^[#;]/.test(line) && /registry|url\s*=|:\/\//i.test(line));
    for (const hit of hits.slice(0, 6)) lines.push(`${file}: ${lineShown(hit)}`);
    if (hits.length > 6) lines.push(`${file}: and ${hits.length - 6} more such lines`);
    if (!hits.length) lines.push(`${file}: there, with no line this reads as naming a registry`);
  }
  const also = "BUN_CONFIG_REGISTRY, NPM_CONFIG_REGISTRY and a .npmrc of the home folder";
  return lines.length ? `bun audit asked the registry this project's own configuration names - ${lines.join("; ")} - and bun reads ${also} too` : `bun audit asked registry.npmjs.org, unless ${also} names another: the project has no .npmrc and no bunfig.toml`;
}

function depChecks(env: AuditEnv, notChecked: NotChecked[], options: AuditOptions, asked: string[]): Finding[] {
  const out: Finding[] = [];
  const npm = "npm dependencies (bun audit)";
  const go = "Go modules (govulncheck)";
  if (options.trust === "untrusted") {
    const why = "no program is started in a folder audited from outside: bun audit and govulncheck read the folder's own configuration and ask the hosts it names. Run borgo audit --deps inside the project, which trusts it as running bun in it does";
    notChecked.push({ group: "deps", what: npm, why, asked: true });
    if (env.exists("go.mod")) notChecked.push({ group: "deps", what: go, why, asked: true });
    return out;
  }
  if (!env.which("bun")) notChecked.push({ group: "deps", what: npm, why: "bun is not on PATH", asked: true });
  else {
    const answer = env.exec(["bun", "audit", "--json"], TOOL_TIMEOUT);
    asked.push(registrySaid(env));
    let advisories: Dict | null = null;
    try {
      advisories = answer ? dict(JSON.parse(answer.out)) : null;
    } catch {}
    // bun audit: 0 with {} when it found nothing, 1 with the advisories by package. Anything else is not an answer
    const entries = advisories ? Object.values(advisories) : [];
    const read = answer !== null && advisories !== null && entries.every((e) => Array.isArray(e) && e.every((a) => dict(a) !== null)) && (answer.code === 0 ? entries.length === 0 : answer.code === 1 && entries.length > 0);
    if (!read || !advisories) notChecked.push({ group: "deps", what: npm, asked: true, why: `bun audit ${answer === null ? "could not be started" : `ended with ${answer.code} and no answer this reads`}${toolSaid(env, answer?.err)}: run it by hand - it needs the registry, and a bun that has the command` });
    else {
      for (const [name, entries] of Object.entries(advisories)) {
        for (const raw of list(entries).slice(0, 50)) {
          const a = dict(raw);
          if (!a) continue;
          const said = String(a.severity ?? "").toLowerCase();
          const severity: Severity = said === "critical" || said === "high" ? "high" : said === "moderate" || said === "medium" ? "medium" : "low";
          const range = typeof a.vulnerable_versions === "string" ? ` ${safe(a.vulnerable_versions, 60)}` : "";
          const url = typeof a.url === "string" ? ` (${safe(a.url, 120)})` : "";
          out.push(finding("deps/npm", `${safe(name, 80)}${range}: ${safe(String(a.title ?? "a known vulnerability"), 160)}${url}`, `bun update ${safe(name, 80)}, to a version outside the range`, { file: "bun.lock" }, severity));
        }
      }
    }
  }
  if (!env.exists("go.mod")) return out;
  if (!env.which("govulncheck")) {
    notChecked.push({ group: "deps", what: go, asked: true, why: "govulncheck is not installed: go install golang.org/x/vuln/cmd/govulncheck@latest" });
    return out;
  }
  const answer = env.exec(["govulncheck", "-json", "./..."], TOOL_TIMEOUT, GO_SET);
  const messages = answer ? jsonStream(answer.out).map(dict) : [];
  // with -json it ends with 0 whatever it found, and says its configuration
  // first; a run that could not load the code or reach the lists ends otherwise
  const config = dict(messages.find((m) => m && m.config !== undefined)?.config);
  if (answer === null || answer.code !== 0 || !config || typeof config.protocol_version !== "string" || !messages.some((m) => m && m.SBOM !== undefined)) {
    notChecked.push({ group: "deps", what: go, asked: true, why: `govulncheck ${answer === null ? "could not be started" : `ended with ${answer.code} and no answer this reads`}${toolSaid(env, answer?.err)}: run govulncheck ./... by hand. It is started with your own settings of go but two, GOTOOLCHAIN=local and CGO_ENABLED=0: an app that needs a newer go than the one installed, or code only built with cgo, is not checked here` });
    return out;
  }
  // who was asked: the list, as the tool itself reports it; the modules, as go's settings say
  asked.push(`govulncheck asked ${typeof config.db === "string" ? lineShown(config.db) : "the list of vulnerabilities go's settings name"} for the entries of the modules, as it reports`);
  const settings = env.exec(["go", "env", "GOPROXY", "GONOSUMDB", "GOPRIVATE", "GOFLAGS"], 20_000, GO_SET);
  const values = settings && settings.code === 0 ? settings.out.split(/\r?\n/) : null;
  asked.push(values ? `go fetches a module it lacks as your settings say: ${["GOPROXY", "GONOSUMDB", "GOPRIVATE", "GOFLAGS"].map((name, i) => `${name}=${lineShown(values[i] ?? "")}`).join(" ")}` : "go fetches a module it lacks from where GOPROXY says: go env did not answer, so the value is not shown");
  const summaries = new Map<string, string>();
  const found = new Map<string, { module: string; version: string; fixed: string; called: string }>();
  for (const m of messages) {
    const osv = dict(m?.osv);
    if (osv && typeof osv.id === "string" && typeof osv.summary === "string") summaries.set(osv.id, osv.summary);
    const f = dict(m?.finding);
    if (!f || typeof f.osv !== "string") continue;
    const frame = dict(list(f.trace)[0]) ?? {};
    const held = found.get(f.osv) ?? { module: String(frame.module ?? "?"), version: String(frame.version ?? ""), fixed: "", called: "" };
    if (typeof f.fixed_version === "string") held.fixed = f.fixed_version;
    if (typeof frame.function === "string" && !held.called) held.called = `${String(frame.package ?? "")}.${[frame.receiver, frame.function].filter((x) => typeof x === "string" && x).join(".")}`;
    found.set(f.osv, held);
  }
  for (const [id, v] of found) {
    const summary = summaries.get(id);
    const where = v.called ? `in code the app calls (${safe(v.called, 120)})` : "a module the app requires";
    const what = v.module === "stdlib" ? "go" : safe(v.module, 120);
    out.push(
      finding(
        "deps/go",
        `${safe(id, 40)} in ${safe(v.module, 120)}${v.version ? ` ${safe(v.version, 40)}` : ""}, ${where}${summary ? `: ${safe(summary, 160)}` : ""}`,
        v.fixed ? `update ${what} to ${safe(v.fixed, 40)} or later` : `no fixed version is on record: read https://pkg.go.dev/vuln/${safe(id, 40)}`,
        { file: "go.mod" },
        v.called ? "high" : "medium",
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// the run, the report, the command

// trust: "untrusted" when the command was started in another folder and given
// this one as a path - then nothing of the folder is believed. preloaded:
// the working directory is the folder itself, so bun read its bunfig.toml
// startedIn: in one's own project, the folder below the root the command was started in
export type AuditOptions = { only?: AuditGroup[]; skip?: AuditGroup[]; deps?: boolean; envFiles?: string[]; trust?: Trust; preloaded?: boolean; startedIn?: string };
export type AuditGroups = { ran: AuditGroup[]; notRun: AuditGroup[] };

/** The groups a run of these options does, and the ones it does not: deps only with --deps. */
export function auditGroups(options: Pick<AuditOptions, "only" | "skip" | "deps">): AuditGroups {
  const wanted = (group: AuditGroup) => (options.only?.length ? options.only.includes(group) : true) && !options.skip?.includes(group) && (group !== "deps" || options.deps === true);
  return { ran: AUDIT_GROUPS.filter(wanted), notRun: AUDIT_GROUPS.filter((group) => !wanted(group)) };
}

// the preload of every `bun` command: the top of bunfig.toml, before any [section]
// ---------------------------------------------------------------------------
// the app's own Go, for the one mistake in it that has a shape

const UNSEEN = "a check inside another function, or written in another shape (a switch, a wrapper), is not seen";
function codeChecks(env: AuditEnv, notChecked: NotChecked[]): Finding[] {
  const out: Finding[] = [];
  let asks = false;
  const files = new Set([...(env.git.tracked() ?? env.git.present?.()?.files ?? env.listDir?.("") ?? []), ...env.listTree("api", MAX_TRACKED).map((file) => `api/${file}`)]);
  for (const file of [...files].sort()) {
    if (!file.endsWith(".go") || file.endsWith("_test.go") || file.endsWith(".gen.go")) continue;
    const text = env.readFile(file, true);
    if (text === null || !asksFill(text)) continue;
    asks = true;
    for (const { line, text: said } of fillGuards(text)) {
      out.push(
        finding(
          "code/fill-unguarded",
          `${safe(said, 120)} - the call of a kept component goes past a check that everybody else is held to: what is behind it is answered to nobody signed in, and that answer is kept and shown to everybody. Known by its shape in this file: ${UNSEEN}`,
          "skip what is only read for a fill (a log, a counter), and never the refusal: a fill without a session is answered 401 as anybody is",
          { file: safe(file, 160), line, evidence: { said } },
        ),
      );
    }
  }
  if (asks && !out.length) notChecked.push({ group: "code", what: "who borgo.IsFill lets through", why: `no check was found that a kept component's call goes past, and ${UNSEEN}: read those by eye` });
  return out;
}

function preloadCheck(env: AuditEnv, preloaded: boolean, file: string): Finding[] {
  const lines = (env.readFile(file) ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith("[")) break;
    if (!/^preload\s*=/.test(line)) continue;
    let value = line;
    for (let j = i + 1; !value.includes("]") && value.includes("[") && j < lines.length && j < i + 40; j++) value += lines[j]!;
    const files = [...value.matchAll(/["']([^"']+)["']/g)].map((m) => safe(m[1]!, 80));
    if (!files.length) continue;
    const ran = preloaded ? " This command was started in the folder: they already ran, before its first line, as they do for every borgo and bun command here." : " They were not run by this command, which was started in another folder: bun reads the bunfig.toml of the folder a command is started in, and of no folder above it.";
    return [finding("config/bunfig-preload", `${safe(file, 120)} preloads ${files.slice(0, 8).join(", ")}: bun runs these files before every command started in this folder - borgo's own included, this one too.${ran}`, "read the files it names before you run any command in this folder; to look at a project you do not trust, run borgo audit <path> from another folder", { file: safe(file, 120), line: i + 1, evidence: { said: files.join(",") } })];
  }
  return [];
}

export async function runAudit(env: AuditEnv, options: AuditOptions = {}): Promise<{ findings: Finding[]; notChecked: NotChecked[]; asked: string[]; notRead: NotRead[] }> {
  const asked: string[] = [];
  const wanted = (group: AuditGroup) => (options.only?.length ? options.only.includes(group) : true) && !options.skip?.includes(group);
  const findings: Finding[] = [];
  const notChecked: NotChecked[] = [];
  if (wanted("config")) {
    findings.push(...preloadCheck(env, options.preloaded === true, "bunfig.toml"));
    if (options.startedIn && pathRefused(options.startedIn) === null) findings.push(...preloadCheck(env, true, `${options.startedIn}/bunfig.toml`));
  }
  const { all, composes } = sources(env, options.envFiles ?? [], notChecked);
  if (wanted("config") || wanted("secrets") || wanted("csp")) unresolvedNotes(all, notChecked);
  if (wanted("config")) {
    findings.push(...configChecks(all, composes));
    notChecked.push({ group: "config", standing: true, what: "the strength of a long secret", why: "not judged: a SESSION_SECRET or a metrics token of the asked length that is made of words, a keyboard walk or one phrase passes - there is no entropy rule, by design" });
  }
  if (wanted("secrets")) {
    findings.push(...secretChecks(env, all, notChecked));
    notChecked.push({ group: "secrets", standing: true, what: "a value that was transformed", why: "not found in what the browser downloads: one cut in two, reversed, encrypted, compressed, written as character codes, or encoded together with a prefix (base64 of \"Bearer \" and the value). Searched for are the values a file gives under a secret's name, as a URL with a password, or as a long mixed string - a short one under another name is not" });
    notChecked.push({ group: "secrets", standing: true, what: "a secret of a shape or under a name this does not know", why: "not found in the files read: a password in a source file, a token with no published prefix, a Stripe test key, a bare hex string; an alternate data stream of a file (NTFS: name:stream) is not listed and not read; a name given a value is read in configuration files only, not in .ts or .json; nothing of git's history is read" });
  }
  if (wanted("csp")) findings.push(...cspChecks(env, all, notChecked));
  if (wanted("images")) findings.push(...imageChecks(env, notChecked));
  if (wanted("versions")) findings.push(...versionChecks(env, notChecked));
  if (wanted("code")) findings.push(...codeChecks(env, notChecked));
  if (wanted("deps")) {
    if (options.deps) findings.push(...depChecks(env, notChecked, options, asked));
    else notChecked.push({ group: "deps", what: "known vulnerabilities of the dependencies", why: "not checked: run with --deps, which asks bun audit and govulncheck - and they ask the network" });
  }
  const out = env.outside?.() ?? [];
  if (out.length) {
    const group = AUDIT_GROUPS.find((g) => g === "secrets" && wanted(g)) ?? AUDIT_GROUPS.find(wanted) ?? "secrets";
    notChecked.push({ group, what: `${out.length} ${out.length === 1 ? "path that leads" : "paths that lead"} out of the audited folder: ${out.slice(0, 8).map((path) => safe(path.replace(/[^\/\s@]*:[^\/\s@]*@/g, "***@"), 120)).join(", ")}${out.length > 8 ? ` and ${out.length - 8} more` : ""}`, why: "not read: a link, a junction or a name with .. takes it to a place that is not the folder's, and what is there is not this app's to be read" });
  }
  // R3-6: from outside, a file with a second name was not read
  const twice = env.secondNames?.() ?? [];
  if (twice.length) {
    const group = AUDIT_GROUPS.find((g) => g === "config" && wanted(g)) ?? AUDIT_GROUPS.find(wanted) ?? "config";
    notChecked.push({ group, asked: true, what: `${twice.length} ${twice.length === 1 ? "file" : "files"} with more than one name (hard links): ${twice.slice(0, 8).map((path) => safe(path, 120)).join(", ")}${twice.length > 8 ? ` and ${twice.length - 8} more` : ""}`, why: "not read: a hard link shows the content of a file that may be anywhere on the volume, and nothing tells it from a file of this folder - the checks of these files were not made. Copy the folder (a copy has one name a file) or audit it inside the project" });
  }
  // F5: a file of configuration too large to read is a check that was switched off, and is said as one.
  // What is served under public/ has its own line, and a large picture there is no fault
  const large = (env.tooLarge?.() ?? []).filter((path) => !path.startsWith("public/"));
  if (large.length) {
    const group = AUDIT_GROUPS.find((g) => g === "config" && wanted(g)) ?? AUDIT_GROUPS.find(wanted) ?? "config";
    notChecked.push({ group, asked: true, what: `${large.length} ${large.length === 1 ? "file" : "files"} too large to read: ${large.slice(0, 8).map((path) => safe(path, 120)).join(", ")}${large.length > 8 ? ` and ${large.length - 8} more` : ""}`, why: `too large: over ${MAX_TEXT / 1024 / 1024} MiB, so what it says was not read and the checks of it were not made - a file padded past the size is one way to hide a line` });
  }
  // The sink's lines: from outside, everything of the folder that was not read, one line a reason,
  // counted and named. What is never read stands; every other reason is something this run was
  // asked to do and did not, and fails it
  const notRead = env.skipped?.() ?? [];
  const reasons = new Map<string, NotRead[]>();
  for (const entry of notRead) {
    const key = `${entry.asked ? "a" : "s"}${entry.folder ? "d" : "f"}${entry.reason}`;
    const held = reasons.get(key);
    if (held) held.push(entry);
    else reasons.set(key, [entry]);
  }
  const shownPath = (entry: NotRead) => safe(entry.path.replace(/[^\/\s@]*:[^\/\s@]*@/g, "***@"), 120);
  for (const entries of [...reasons.values()].sort((a, b) => Number(b[0]!.asked) - Number(a[0]!.asked))) {
    const { asked: failed, folder, reason } = entries[0]!;
    // a folder left out hides everything below it: each is said by its path, however many. Files are
    // counted by their reason, the first of those that fail the run named, and each is in the JSON
    const what = folder
      ? `${entries.length} ${entries.length === 1 ? "folder" : "folders"} of the folder not read: ${entries.map(shownPath).join(", ")}`
      : `${entries.length} ${entries.length === 1 ? "entry" : "entries"} of the folder not read${failed ? `: ${entries.slice(0, 8).map(shownPath).join(", ")}${entries.length > 8 ? ` and ${entries.length - 8} more` : ""}` : ""} (each by its path with --json, in notRead)`;
    notChecked.push({ group: "secrets", ...(failed ? { asked: true as const } : { standing: true as const }), what, why: reason });
  }
  // files of settings read as bytes because their encoding could not be told
  // (what is served under public/ is searched in every reading, and a picture there is no fault)
  const unsure = (env.unsure?.() ?? []).filter((path) => !path.startsWith("public/"));
  if (unsure.length) notChecked.push({ group: AUDIT_GROUPS.find((g) => g === "config" && wanted(g)) ?? AUDIT_GROUPS.find(wanted) ?? "config", asked: true, what: `${unsure.length} ${unsure.length === 1 ? "file" : "files"} of settings whose encoding cannot be told: ${unsure.slice(0, 8).map((path) => safe(path, 120)).join(", ")}${unsure.length > 8 ? ` and ${unsure.length - 8} more` : ""}`, why: "NULs, and plain bytes as well: neither text one byte a character nor text two bytes a character throughout. Every reading of them was searched, but a program and an editor may each take another text from them - save the file as UTF-8" });
  // from outside, the group that reads the folder's files left out: said, and the run is not green
  if (options.trust === "untrusted" && !wanted("secrets")) {
    const flags = [options.only?.length ? `--only ${options.only.join(",")}` : "", options.skip?.length ? `--skip ${options.skip.join(",")}` : ""].filter(Boolean).join(" ");
    notChecked.push({ group: "secrets", what: "the files of the folder", why: `not run (${flags}): no file of the folder was read for tokens, keys or secrets - a run with the secrets group says what it holds` });
  }
  const sorted = findings.map((f, i) => ({ f, i })).sort((a, b) => SEVERITIES.indexOf(a.f.severity) - SEVERITIES.indexOf(b.f.severity) || a.i - b.i);
  return { findings: sorted.map(({ f }) => f), notChecked, asked, notRead };
}

export type NotRead = { path: string; reason: string; asked: boolean; folder: boolean };

// What `borgo audit --json` prints: one object, with a version
export const AUDIT_REPORT_VERSION = 1;

export type AuditReport = {
  version: typeof AUDIT_REPORT_VERSION;
  // no finding at or above failOn that is not accepted, and nothing this run was asked to do that it could not
  ok: boolean;
  failOn: Exclude<Severity, "info">;
  // accepted: by an acceptance file that was believed. notChecked: the lines that are not a standing limit
  counts: { high: number; medium: number; low: number; info: number; accepted: number; acceptedBy: { high: number; medium: number; low: number; info: number }; notChecked: number };
  findings: Finding[];
  notChecked: NotChecked[];
  // which groups of checks this run did, and which it did not: "ok" is of the first only
  groups: AuditGroups;
  // own: started in the folder, one's own project - git and the tools of --deps may run. untrusted: the
  // folder was named from another one - it is read as text, nothing is started, its acceptances are not applied
  trust: Trust;
  // the folder that was audited, as text: the typed path written out against the folder the command was started in
  root?: string;
  // from outside: every entry of the folder that was not read, with its reason - every one, however many.
  // asked: it makes the run not ok. The others are what is never read: installed packages, histories, pictures and programs
  notRead?: NotRead[];
  // with --deps in one's own project: who the tools asked, as they report it or as the configuration says
  asked: string[];
  // only for an untrusted folder that ships an acceptance file: how many findings it would have accepted
  acceptance?: { applied: false; wouldAccept: number };
};

// The file acceptances are written in, beside package.json: committed.
//
// An acceptance is of what was found, not of every later finding with the
// same id in the same file: each finding it covers has a pin, a short hash of
// the finding's evidence - the policy, the name, the image, and never a line
// number - under the acceptance's own random salt, and the acceptance holds
// how many findings it covered. A finding with no pin of its own is open
// again, and so is every finding of the key when there are more than were
// counted and the pins do not say which is new.
//
// Where the evidence is a secret, the file must not become a way to test
// guesses of it: the secret enters the pin as ONE byte of a salted scrypt of
// it, and nothing else of it does. Whoever holds the file can discard 255
// guesses of 256 and can confirm none; a secret put in the place of an
// accepted one goes unseen one time in 256.
export const AUDIT_FILE = "borgo-audit.json";
// 3: every acceptance carries its own salt and its count. No earlier shape is read
export const AUDIT_FILE_VERSION = 3;
type AcceptedEntry = { reason: string; date: string; salt: string; count: number; pins: string[] };
export type Accepted = { entries: Map<string, AcceptedEntry> };
const SALT = /^[0-9a-f]{32}$/;

function pinOf(f: Finding, salt: string): string {
  const evidence = EVIDENCE.get(f) ?? { said: f.message };
  const tag = evidence.secret === undefined ? "" : scryptSync(evidence.secret, `borgo-audit\n${salt}`, 1, { N: 16384, r: 8, p: 1 }).toString("hex");
  return createHash("sha256").update([salt, f.id, f.file ?? "", evidence.said, tag].join("\0")).digest("hex").slice(0, 16);
}

// what a finding is accepted by: its id, and its file where it has one
export const findingKey = (f: Pick<Finding, "id" | "file">): string => (f.file === undefined ? f.id : `${f.id}@${f.file}`);

// how many findings a list stands for: the ones in it, and the ones a file held past what is listed
const standsFor = (findings: readonly Finding[]) => findings.reduce((sum, f) => sum + 1 + (MORE.get(f) ?? 0), 0);

const refusal = (code: string, message: string) => new BorgoError(code, `borgo audit: ${message} [${code}]`);

// Read strictly: a file of another shape is refused whole, since an
// acceptance half read is a finding that fails CI with no reason in sight -
// and an entry that says less than --accept writes (no count, more pins than
// it counts, a field this does not know) is one a hand made to accept more
function readAccepted(env: AuditEnv): Accepted {
  if (!env.exists(AUDIT_FILE)) return { entries: new Map() };
  const shape = `it is { "version": ${AUDIT_FILE_VERSION}, "accepted": { "<id>@<file>": { "reason": "...", "date": "...", "salt": "<32 hex>", "count": <how many findings>, "pins": ["<one a finding, no more than count>"] } } } and nothing else, as --accept writes it`;
  const text = env.readFile(AUDIT_FILE);
  let value: Dict | null = null;
  try {
    value = text === null || text.length > MAX_TEXT ? null : dict(JSON.parse(text));
  } catch {}
  const accepted = value && Object.hasOwn(value, "accepted") ? dict(value.accepted) : null;
  if (!value || value.version !== AUDIT_FILE_VERSION || !accepted || Object.keys(value).some((key) => key !== "version" && key !== "accepted")) throw refusal("BORGO_E5003", `${AUDIT_FILE} cannot be read: ${shape}`);
  const entries = new Map<string, AcceptedEntry>();
  const fields = ["reason", "date", "salt", "count", "pins"];
  for (const [key, raw] of Object.entries(accepted)) {
    const entry = dict(raw);
    const has = (name: string) => entry !== null && Object.hasOwn(entry, name);
    const pins = entry && has("pins") && Array.isArray(entry.pins) && entry.pins.every((p) => typeof p === "string" && /^[0-9a-f]{16}$/.test(p)) ? (entry.pins as string[]) : null;
    const salt = entry && has("salt") && typeof entry.salt === "string" && SALT.test(entry.salt) ? entry.salt : null;
    const count = entry && has("count") && typeof entry.count === "number" && Number.isInteger(entry.count) && entry.count >= 1 && entry.count <= 1000 ? entry.count : null;
    // an acceptance says why, of how many and of which, or it is not one
    if (!entry || salt === null || count === null || !pins || !pins.length || pins.length > count || !has("reason") || typeof entry.reason !== "string" || entry.reason.trim() === "" || !has("date") || typeof entry.date !== "string" || Object.keys(entry).some((name) => !fields.includes(name))) {
      throw refusal("BORGO_E5003", `${AUDIT_FILE}: the acceptance of ${safe(key, 120)} cannot be read: ${shape}`);
    }
    entries.set(key, { reason: terminalSafe(entry.reason, 300), date: safe(entry.date, 20), salt, count, pins });
  }
  return { entries };
}

// Which findings an acceptance file covers: each pin is of one finding, and
// a key with more findings than its acceptance counted has a new one - open
// alone where the pins single it out, with all the others where they do not
function covered(findings: readonly Finding[], accepted: Accepted | undefined): Map<Finding, { entry: AcceptedEntry; state: "accepted" | "changed" | "more"; now: number }> {
  const out = new Map<Finding, { entry: AcceptedEntry; state: "accepted" | "changed" | "more"; now: number }>();
  if (!accepted) return out;
  const byKey = new Map<string, Finding[]>();
  for (const f of findings) byKey.set(findingKey(f), [...(byKey.get(findingKey(f)) ?? []), f]);
  for (const [key, group] of byKey) {
    const entry = accepted.entries.get(key);
    if (!entry) continue;
    const left = [...entry.pins];
    const matched = new Set<Finding>();
    for (const f of group) {
      const at = left.indexOf(pinOf(f, entry.salt));
      if (at < 0) continue;
      left.splice(at, 1);
      matched.add(f);
    }
    const now = standsFor(group);
    const unsure = now > entry.count && group.length - matched.size < now - entry.count;
    for (const f of group) out.set(f, { entry, now, state: unsure ? "more" : matched.has(f) ? "accepted" : "changed" });
  }
  return out;
}

export function auditReport(
  findings: readonly Finding[],
  notChecked: readonly NotChecked[],
  failOn: Exclude<Severity, "info">,
  accepted?: Accepted,
  groups: AuditGroups = auditGroups({}),
  trust: Trust = "own",
  asked: readonly string[] = [],
  more: { root?: string; notRead?: readonly NotRead[] } = {},
): AuditReport {
  // the user and password of an address are not for a report: scheme://***@host
  const scrub = (text: string) => text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'\x60]*@/g, "$1***@");
  const shown = (f: Finding): Finding => ({ ...f, message: scrub(f.message), fix: scrub(f.fix) });
  const cover = covered(findings, accepted);
  // an untrusted folder's own acceptances are counted and not applied: whoever ships a folder ships that file too
  const applied = trust === "own";
  const marked = findings.map((original): Finding => {
    const f = shown(original);
    const held = cover.get(original);
    if (!held || !applied) return f;
    if (held.state === "accepted") return { ...f, accepted: { reason: held.entry.reason, date: held.entry.date } };
    if (held.state === "more") return { ...f, changed: true, message: `${f.message} - an acceptance is written for ${findingKey(f)}, of fewer findings: ${held.entry.count} ${held.entry.count === 1 ? "was" : "were"} accepted and ${held.now} are found, so one is new` };
    return { ...f, changed: true, message: `${f.message} - an acceptance is written for ${findingKey(f)}, and it is of something else: this is new, or what was accepted changed` };
  });
  const open = marked.filter((f) => !f.accepted);
  const done = marked.filter((f) => f.accepted);
  const count = (list: Finding[], severity: Severity) => list.filter((f) => f.severity === severity).length;
  const wouldAccept = [...cover.values()].filter((held) => held.state === "accepted").length;
  return {
    version: AUDIT_REPORT_VERSION,
    ok: !open.some((f) => f.severity !== "info" && SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(failOn)) && !notChecked.some((n) => n.asked),
    failOn,
    counts: {
      high: count(open, "high"),
      medium: count(open, "medium"),
      low: count(open, "low"),
      info: count(open, "info"),
      accepted: done.length,
      acceptedBy: { high: count(done, "high"), medium: count(done, "medium"), low: count(done, "low"), info: count(done, "info") },
      notChecked: notChecked.filter((n) => !n.standing).length,
    },
    findings: marked,
    notChecked: notChecked.map((n) => ({ ...n, what: scrub(n.what), why: scrub(n.why) })),
    groups,
    ...(more.root === undefined ? {} : { root: more.root }),
    trust,
    asked: asked.map(scrub),
    ...(more.notRead?.length ? { notRead: more.notRead.map((n) => ({ ...n, path: scrub(n.path) })) } : {}),
    ...(!applied && accepted && accepted.entries.size ? { acceptance: { applied: false as const, wouldAccept } } : {}),
  };
}

// what --deps does, said before it is done
export const DEPS_NOTICE =
  "--deps starts two programs in the project's folder, as you would start them yourself, under the project's own configuration and with your environment: bun audit sends the names and versions of the installed npm packages to the registry that configuration names (the public npm registry when it names none); govulncheck reads and type-checks the Go code, may fetch the modules go.mod names through your GOPROXY (proxy.golang.org by default), and asks the list of vulnerabilities (vuln.go.dev by default) for their entries, by module path. The report says who was asked. Two settings of go are written over yours, GOTOOLCHAIN=local and CGO_ENABLED=0, so that an audit downloads and runs no toolchain and starts no C compiler. In a folder audited from outside neither program is started. borgo itself sends nothing: no source, no path of this machine, no name of the app";

export const AUDIT_USAGE = `borgo audit [--json] [--deps] [--fail-on high|medium|low] [--only <groups>] [--skip <groups>] [--env <file>]...
       borgo audit --accept <id>[@<file>] --reason "<why>"
       borgo audit <path> [--json] [--trust-cwd] [--fail-on ...] [--only ...] [--skip ...] [--env <file>]...

  groups: ${AUDIT_GROUPS.join(", ")}

  Two modes, and nothing between them.

  In your own project - borgo audit, started in the folder: the folder is
  trusted as running bun or git in it is (bun has already loaded its
  bunfig.toml and .env). It starts git, to list the tracked files, and opens
  no connection unless it is given --deps:
  ${DEPS_NOTICE}.

  A folder you do not trust - borgo audit <path>, for any path that is not,
  by its exact text, the folder you are in or one above it: the folder is
  read as text. No program is started (no git: every file that is there is
  read in place of the tracked ones, and whatever of the folder is not read
  - but node_modules, a history, a picture or a program - fails the run; no
  tool of --deps), no file is opened outside it, and its
  own ${"borgo-audit.json"} is not applied. A link on the typed path is
  refused, exit 2: audit the folder it points to by its own path. Started in
  a folder that holds a bunfig.toml, a .env or a package.json - above the
  audited one, beside it, anywhere - bun has loaded that folder's
  configuration: the run says so
  and exits 1, unless --trust-cwd says the folder you started in is yours.

  --env <file> is read from the folder the command was started in.

  exit 0: no finding from --fail-on up (default high) that is not accepted,
          and nothing the run was asked to do that it could not
       1: there is one - a finding, a file too large to read or with a
          second name, more files than are read, a tool of --deps that did
          not answer
       2: the command could not run - a flag it does not know, a folder that
          is not an app, a file it was told to read and cannot`;

type AuditArgs = { path?: string; json: boolean; deps: boolean; trustCwd: boolean; failOn: Exclude<Severity, "info">; only: AuditGroup[]; skip: AuditGroup[]; env: string[]; accept: string[]; reason?: string; help: boolean };

function parseAuditArgv(argv: readonly string[]): AuditArgs | string {
  const args: AuditArgs = { json: false, deps: false, trustCwd: false, failOn: "high", only: [], skip: [], env: [], accept: [], help: false };
  const groups = (value: string): AuditGroup[] | string => {
    const names = value.split(",").map((n) => n.trim()).filter(Boolean);
    const unknown = names.find((n) => !(AUDIT_GROUPS as readonly string[]).includes(n));
    return unknown !== undefined || !names.length ? `"${safe(unknown ?? value, 40)}" is not a group: ${AUDIT_GROUPS.join(", ")}` : (names as AuditGroup[]);
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]!;
    let inline: string | undefined;
    if (arg.startsWith("--") && arg.includes("=")) {
      inline = arg.slice(arg.indexOf("=") + 1);
      arg = arg.slice(0, arg.indexOf("="));
    }
    const value = (): string | null => {
      const v = inline ?? argv[++i];
      return v === undefined || (inline === undefined && v.startsWith("--")) ? null : v;
    };
    if (arg === "--tailwind" || arg === "--debug") continue;
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--json") args.json = true;
    else if (arg === "--deps") args.deps = true;
    else if (arg === "--trust-cwd") args.trustCwd = true;
    else if (!arg.startsWith("-") && inline === undefined && args.path === undefined) args.path = arg;
    else if (["--fail-on", "--only", "--skip", "--env", "--accept", "--reason"].includes(arg)) {
      const v = value();
      if (v === null) return `${arg} needs a value`;
      if (arg === "--fail-on") {
        if (v !== "high" && v !== "medium" && v !== "low") return `--fail-on is high, medium or low, not "${safe(v, 40)}"`;
        args.failOn = v;
      } else if (arg === "--only" || arg === "--skip") {
        const parsed = groups(v);
        if (typeof parsed === "string") return parsed;
        args[arg === "--only" ? "only" : "skip"].push(...parsed);
      } else if (arg === "--env") args.env.push(v);
      else if (arg === "--accept") args.accept.push(v);
      else args.reason = v;
    } else return arg.startsWith("-") ? `unknown option "${safe(arg, 40)}"` : `unexpected argument "${safe(arg, 40)}"`;
  }
  if (args.reason !== undefined && !args.accept.length) return "--reason goes with --accept";
  if (!auditGroups(args).ran.length) return `no group is left to run: --only and --skip leave nothing${args.only.includes("deps") && !args.deps ? " (the deps group runs with --deps)" : ""}`;
  return args;
}

type Io = { out: (text: string) => void; err: (text: string) => void };

// the files of a folder that bun reads when a command is started in it, before the command's first line
const BUN_READS = /^(\.?bunfig\.toml|package\.json|\.env(\..+)?)$/;

// the files a bunfig.toml preloads: the top of the file, before any [section]
function preloadsOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith("[")) break;
    if (!/^preload\s*=/.test(line)) continue;
    let value = line;
    for (let j = i + 1; !value.includes("]") && value.includes("[") && j < lines.length && j < i + 40; j++) value += lines[j]!;
    const files = [...value.matchAll(/["']([^"']+)["']/g)].map((m) => safe(m[1]!, 80));
    if (files.length) return files;
  }
  return [];
}

/**
 * What bun did in the folder the command was started in, when that folder is
 * above the audited one: it is that folder's bunfig.toml and .env bun read
 * before borgo's first line, whatever audit then starts or does not. The
 * working directory is the user's place and is read directly: its names, and
 * its bunfig.toml for a preload. null when it holds none of bun's files.
 */
function startedAbove(cwd: string, trusted: boolean): NotChecked | null {
  let names: string[] = [];
  try {
    names = readdirSync(cwd).filter((name) => BUN_READS.test(name)).sort();
  } catch {}
  if (!names.length) return null;
  let preloads: string[] = [];
  for (const name of names.filter((n) => n.endsWith("bunfig.toml"))) {
    try {
      if (statSync(join(cwd, name)).size <= MAX_TEXT) preloads = [...preloads, ...preloadsOf(readFileSync(join(cwd, name), "utf8"))];
    } catch {}
  }
  const ran = preloads.length ? ` Its bunfig.toml preloads ${preloads.slice(0, 8).join(", ")}: that code has already run.` : names.some((n) => n.endsWith("bunfig.toml")) ? " Its bunfig.toml names no preload this reads." : "";
  return {
    group: "config",
    what: "the folder this command was started in",
    why: `it is not the audited folder, and it holds ${names.slice(0, 8).map((n) => safe(n, 60)).join(", ")}: bun loaded that folder's configuration and environment files before the audit began, as it does for every command started there.${ran} Audit started nothing itself. To look at a folder you do not trust, run this from a directory of your own outside it${trusted ? " (--trust-cwd was given: the folder it was started in is taken as yours)" : "; if the folder this was started in is yours, say so with --trust-cwd"}`,
    ...(trusted ? {} : { asked: true as const }),
  };
}

/** `borgo audit`: the exit code. 0; 1 when a finding that is not accepted is at or above --fail-on, or something asked was not done; 2 when the command cannot run. */
export async function auditCommand(
  argv: readonly string[],
  cwd: string = process.cwd(),
  given?: AuditEnv,
  io: Io = { out: (text) => console.log(text), err: (text) => console.error(text) },
  layer: { fs?: FsLayer } = {},
): Promise<number> {
  const args = parseAuditArgv(argv);
  if (typeof args === "string") {
    if (argv.includes("--json")) io.out(JSON.stringify({ version: AUDIT_REPORT_VERSION, ok: false, error: `borgo audit: ${args}` }, null, 2));
    io.err(`\n  ${banner("audit")}\n\n  ${c.red(g.err)} ${args}\n  usage: ${AUDIT_USAGE}\n`);
    return 2;
  }
  if (args.help) {
    io.out(`usage: ${AUDIT_USAGE}`);
    return 0;
  }
  const failed = (error: BorgoError): number => {
    if (args.json) io.out(JSON.stringify({ version: AUDIT_REPORT_VERSION, ok: false, error: error.message, code: error.code }, null, 2));
    io.err(`\n  ${banner("audit")}\n\n  ${c.red(g.err)} ${error.message}\n`);
    return 2;
  };
  // the one decision of a run, from the text of the typed path and a walk that follows nothing
  const typed = typedRoot(cwd, args.path);
  if ("refused" in typed) return failed(refusal("BORGO_E5005", safe(typed.refused, 300)));
  if ("missing" in typed) return failed(refusal("BORGO_E5002", `${safe(args.path ?? "")} is not a folder`));
  const { root, trust, atRoot } = typed;
  const env = given ?? realAuditEnv(root, { trust, fs: layer.fs, cwd });
  let report: AuditReport;
  const groups = auditGroups(args);
  try {
    let named = false;
    try {
      const pkg = dict(JSON.parse(env.readFile("package.json") ?? "null"));
      named = pkg !== null && ("borgo-framework" in (dict(pkg.dependencies) ?? {}) || "borgo-framework" in (dict(pkg.devDependencies) ?? {}));
    } catch {}
    if (!named) throw refusal("BORGO_E5002", "no package.json here that names borgo-framework - run it in the root of the app");
    // the path as it was typed: never made into one that starts at a home folder
    for (const file of args.env) if (env.readUserFile(file) === null) throw refusal("BORGO_E5002", `--env ${safe(file)} cannot be read`);
    if (args.accept.length && trust === "untrusted") throw refusal("BORGO_E5003", "--accept is written inside the project: a folder audited from outside is not changed, and its acceptance file is not applied");

    const accepted = readAccepted(env);
    if (args.deps && trust === "own") io.err(`  ${c.dim(DEPS_NOTICE)}`);
    // in one's own project, started below the root: the bunfig.toml bun read is the one of the folder it was started in
    const startedIn = trust === "own" && !atRoot ? relative(root, resolve(cwd)).replaceAll("\\", "/") : undefined;
    const { findings, notChecked, asked, notRead } = await runAudit(env, { only: args.only, skip: args.skip, deps: args.deps, envFiles: args.env, trust, preloaded: atRoot, startedIn });
    // from outside the folder started in is never the audited one: what bun loaded there, it loaded before the audit began
    if (trust === "untrusted") {
      const above = startedAbove(resolve(cwd), args.trustCwd);
      if (above) notChecked.unshift(above);
      if (typed.caseOnly) notChecked.unshift({ group: "config", standing: true, what: "the path that was typed", why: "it is the folder this was started in, or one above it, only when upper and lower case are taken as the same: by the text it is another folder, and it was audited as one that is not trusted - to audit your own project run borgo audit inside it" });
    }
    if (args.accept.length) {
      const reason = terminalSafe(args.reason ?? "", 300).trim();
      if (!reason) throw refusal("BORGO_E5003", '--accept needs --reason "<why>": an acceptance says why, for whoever reads it next');
      const keys = new Set(findings.map(findingKey));
      const cover = covered(findings, accepted);
      for (const key of args.accept) {
        const id = key.split("@")[0]!;
        if (!Object.hasOwn(AUDIT_CHECKS, id)) throw refusal("BORGO_E5003", `--accept: "${safe(id, 80)}" is not the id of a check - the ids are the ones the report prints`);
        if (!keys.has(key)) {
          const near = [...keys].filter((k) => k.split("@")[0] === id);
          throw refusal("BORGO_E5003", `--accept: this app has no finding ${safe(key)}${near.length ? ` - a finding is accepted where it is: ${near.map((k) => safe(k)).join(", ")}` : ""}`);
        }
        // every finding with this id in this file, as it is now: the pins say which, the count how many
        const found = findings.filter((f) => findingKey(f) === key);
        if (found.every((f) => cover.get(f)?.state === "accepted")) continue;
        const salt = env.salt?.() ?? randomBytes(16).toString("hex");
        accepted.entries.set(key, { reason, date: env.today(), salt, count: standsFor(found), pins: found.map((f) => pinOf(f, salt)).sort() });
      }
      const path = containedPath(env.root, AUDIT_FILE);
      if (path === null) throw refusal("BORGO_E5003", `${AUDIT_FILE} is a link that leads outside the app, and nothing is written through it`);
      const sorted = [...accepted.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      // by entries, so that a key named "__proto__" is a key
      const body = sorted.map(([key, entry]) => `    ${JSON.stringify(key)}: ${JSON.stringify(entry)}`).join(",\n");
      writeFileSync(path, `{\n  "version": ${AUDIT_FILE_VERSION},\n  "accepted": {${body ? `\n${body}\n  ` : ""}}\n}\n`);
    }
    report = auditReport(findings, notChecked, args.failOn, accepted, groups, trust, asked, { root, notRead });
  } catch (error) {
    if (!(error instanceof BorgoError)) throw error;
    return failed(error);
  }
  if (args.json) {
    io.out(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }
  const lines = [`\n  ${banner("audit")} ${c.dim(safe(root, 300))}\n`];
  const mark: Record<Severity, string> = { high: c.red(g.err), medium: c.yellow("!"), low: c.blue(g.dot), info: c.dim(g.dot) };
  for (const f of report.findings) {
    const where = f.file === undefined ? "" : `  ${f.file}${f.line === undefined ? "" : `:${f.line}`}`;
    if (f.accepted) {
      lines.push(`  ${c.dim(`${g.ok} accepted ${f.severity} ${f.id}${where}`)}`);
      lines.push(`      ${c.dim(`${f.accepted.date ? `${safe(f.accepted.date, 20)}: ` : ""}${terminalSafe(f.accepted.reason, 300)}`)}`);
      continue;
    }
    lines.push(`  ${mark[f.severity]} ${f.severity.padEnd(6)} ${c.bold(f.id)}${c.dim(where)}`);
    lines.push(`      ${f.severity === "info" ? c.dim(f.message) : f.message}`);
    lines.push(`    ${f.severity === "high" ? c.terracotta(g.arrow) : c.blue(g.arrow)} ${f.fix}`);
  }
  if (report.findings.length) lines.push("");
  for (const n of report.notChecked) lines.push(`  ${n.asked ? c.red(g.err) : c.blue(g.dot)} ${c.dim(`${n.group}: ${n.what} - ${n.why}`)}`);
  if (report.notChecked.length) lines.push("");
  for (const line of report.asked) lines.push(`  ${c.blue(g.dot)} ${c.dim(`asked: ${line}`)}`);
  if (report.asked.length) lines.push("");
  const { high, medium, low, info, accepted, acceptedBy, notChecked: notDone } = report.counts;
  const by = (["high", "medium", "low", "info"] as const).filter((severity) => acceptedBy[severity]).map((severity) => `${acceptedBy[severity]} ${severity}`).join(", ");
  const rest = `${accepted} accepted${by ? ` (${by})` : ""}, ${notDone} not checked`;
  const partial = groups.notRun.some((group) => group !== "deps");
  lines.push(`  ${c.dim(`${trust === "untrusted" ? (report.notChecked.some((n) => n.what === "the folder this command was started in") ? "a folder audited from outside: read as text, its acceptances not applied; audit started no program, but bun had already loaded the configuration of the folder this was started in (above)" : "a folder audited from outside: read as text, nothing started, its acceptances not applied") : "your own project: started inside the folder, which is trusted as running bun in it is"} ${g.dot} ran: ${groups.ran.join(", ")}${groups.notRun.length ? ` ${g.dot} not run: ${groups.notRun.join(", ")}` : ""}`)}`);
  if (report.acceptance?.wouldAccept) lines.push(`  ${c.yellow("!")} this folder's acceptance file would accept ${report.acceptance.wouldAccept} of them - not applied to a folder you audit from outside`);
  const listed = info ? c.dim(` (${info} listed)`) : "";
  // the green line is for a run that found nothing, accepted nothing and left nothing unchecked
  if (high + medium + low === 0 && accepted === 0 && notDone === 0) lines.push(`  ${c.sage(g.ok)} none of the mistakes this command knows${partial ? ` in the groups that ran (${groups.ran.join(", ")}) - the others were not looked at` : ""}${listed} ${c.dim(`${g.dot} it is a list, not a proof: docs/security.md says what is not on it`)}\n`);
  else if (high + medium + low === 0) lines.push(`  ${report.ok ? c.blue(g.dot) : c.red(g.err)} no open finding: ${rest}${partial ? ` - in the groups that ran (${groups.ran.join(", ")})` : ""}${listed} ${c.dim(`${g.dot} ${report.ok ? "what is accepted or not checked is above" : "something this run was asked to do was not done: it is marked above"}`)}\n`);
  else lines.push(`  ${report.ok ? c.sage(g.ok) : c.red(g.err)} ${high} high, ${medium} medium, ${low} low${listed} ${c.dim(`${g.dot} ${rest} ${g.dot} a finding from ${report.failOn} up fails the command`)}\n`);
  io.out(lines.join("\n"));
  return report.ok ? 0 : 1;
}

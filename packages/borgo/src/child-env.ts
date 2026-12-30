// What `borgo audit` gives a program it starts in the developer's own
// project, and the one rule for a path that a file of a folder names.
//
// bun loads the .env files of the working directory into this process before
// borgo's first line, so process.env is partly the project's. In one's own
// project that is trusted, as running bun or git there is; audit's git still
// gets a short environment made here, with a home that comes from the system
// and not from a variable, so that a read-only listing of files stays one.
// In a folder audited from outside nothing is started at all: none of this
// module's programs runs there.
// (docs/design/audit.md, "Two modes")
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

/**
 * Why a path written in a file of a folder is not one of that folder, told
 * from its text alone - before any call that would touch the disk or a
 * network share: null when the text is a plain relative path. On Windows a
 * path that begins with two slashes names another host, and asking for it
 * signs in there.
 */
export function pathRefused(path: string): string | null {
  if (path === "") return "it is empty";
  if (path.includes("\0")) return "it holds a NUL";
  if (/^[\\/]{2}/.test(path)) return "it names a share of another host or a device (it begins with two slashes)";
  if (/^[\\/]/.test(path) || isAbsolute(path)) return "it is absolute";
  if (/^[A-Za-z]:/.test(path)) return "it begins with a drive letter";
  const segments = path.split(/[\\/]/);
  if (segments.includes("..")) return "it holds a .. segment";
  // Windows drops the dots and spaces a name ends with: ".. " and "sub." are then other names than the ones written
  if (segments.some((segment) => segment !== "." && /[. ]$/.test(segment))) return "a name in it ends with a dot or a space";
  // a colon inside a name is a stream of a file or a drive; a device name opens the device wherever it is written
  if (segments.some((segment) => segment.includes(":"))) return "a name in it holds a colon";
  if (segments.some((segment) => /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)\s*(\..*)?$/i.test(segment))) return "a name in it is a device's";
  return null;
}

// The names audit's git gets from this process: where programs are, and what
// Windows needs to start one. Each is a name the system sets for every
// session; a .env cannot replace it, since bun keeps what the shell has.
// Nothing here is a setting of git, a home folder or a credential
const FROM_SYSTEM = ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];

/** The home folder as the system knows it, never as a variable says it. */
export function systemHome(): string {
  try {
    return userInfo().homedir;
  } catch {
    return tmpdir();
  }
}

/**
 * The environment of audit's git: the system's names above, a home folder
 * taken from the system (HOME and USERPROFILE both), and `set`. No GIT_*, no
 * XDG_CONFIG_HOME, no HOME of the environment: by name, whatever their value
 * and wherever they came from.
 */
export function gitEnv(root: string, set: Record<string, string> = {}, from: Record<string, string | undefined> = process.env): Record<string, string> {
  const wanted = new Set(FROM_SYSTEM.map((name) => name.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    if (value === undefined || !wanted.has(name.toUpperCase())) continue;
    out[name] = name.toUpperCase() === "PATH" ? safePath(root, value) : value;
  }
  const home = systemHome();
  return { ...out, HOME: home, USERPROFILE: home, ...set };
}

const inside = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
const real = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * A PATH with the folder taken out of it: an entry inside the folder - its
 * node_modules/.bin, which bun puts first for a command started through bunx
 * or a script - an empty one and a relative one are dropped, so a program
 * planted in the project under the name of git or bun is not the one found.
 */
export function safePath(root: string, path: string): string {
  const top = real(root) ?? resolve(root);
  return path
    .split(delimiter)
    .filter((entry) => {
      if (entry === "" || !isAbsolute(entry)) return false;
      const place = real(entry) ?? resolve(entry);
      return !inside(top.toLowerCase(), place.toLowerCase()) && !inside(resolve(root).toLowerCase(), resolve(entry).toLowerCase());
    })
    .join(delimiter);
}

/** Where a program is, on the PATH without the folder: null when it is not there. */
export function programOutside(root: string, name: string, from: Record<string, string | undefined> = process.env): string | null {
  const path = Object.entries(from).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  return Bun.which(name, { PATH: safePath(root, path), cwd: tmpdir() });
}

export type WorkTree = { top: string } | { refused: string } | null;

/**
 * The work tree a folder is in, found by reading and not by asking git, so
 * that git is started only where a repository was meant: null outside one;
 * refused, with the reason, for a folder that only looks like a repository
 * (HEAD, objects and refs beside the app's files) and for a `.git` file that
 * points out of the folder to a place that does not name it back. Called for
 * one's own project only: a folder audited from outside is never asked.
 */
export function gitWorkTree(root: string): WorkTree {
  let dir = real(root);
  if (dir === null) return null;
  for (;;) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      if (isDir(dotGit)) return { top: dir };
      let named = "";
      try {
        if (statSync(dotGit).size > 4096) return { refused: ".git is a file of a size no git writes" };
        named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1] ?? "";
      } catch {}
      if (!named) return { refused: ".git is a file that names no gitdir" };
      // by its text, before anything is asked of the disk: a share of another host is not asked whether it is there
      if (/^[\\/]{2}/.test(named) || named.includes("\0")) return { refused: ".git is a file whose gitdir names a share of another host or a device: it was not looked at" };
      const target = real(isAbsolute(named) ? named : resolve(dir, named));
      if (target === null) return { refused: ".git is a file whose gitdir is not there" };
      if (inside(dir, target)) return { top: dir };
      // a linked work tree: the place it points to names this .git file back, which only
      // a repository that made the work tree itself does
      let back = "";
      try {
        back = readFileSync(join(target, "gitdir"), "utf8").trim();
      } catch {}
      const backReal = back && !/^[\\/]{2}/.test(back) ? real(isAbsolute(back) ? back : resolve(target, back)) : null;
      if (backReal !== null && backReal === real(dotGit)) return { top: dir };
      // a submodule: its gitdir is in the modules of a repository this folder is inside
      const modules = /^(.*[\\/])\.git[\\/]modules[\\/]/.exec(target)?.[1];
      if (modules && inside(real(modules) ?? modules, dir)) return { top: dir };
      return { refused: ".git is a file whose gitdir leads out of the folder, to a place that does not name this folder as its work tree" };
    }
    // what git takes for a bare repository: started here, it would read this folder's config
    if (existsSync(join(dir, "HEAD")) && isDir(join(dir, "objects")) && isDir(join(dir, "refs"))) {
      return { refused: "the folder holds HEAD, objects and refs: git would take it for a repository of its own, and read its config" };
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Every setting of git that names a program, for the two commands asked
// (ls-files, check-ignore) and for any that reads the index: off, on the
// command line, where it wins over the repository's config, the user's, and
// GIT_CONFIG_COUNT. What was checked, and what cannot run for these two
// commands, is listed in docs/design/audit.md. It does not cover the FILES a
// config names (core.excludesFile, an include): git opens those, and in one's
// own project that is the project's business.
export const GIT_HARDENING = [
  "--no-pager",
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  `core.hooksPath=${NULL_DEVICE}`,
  "-c",
  "safe.bareRepository=explicit",
  "-c",
  "core.pager=cat",
  "-c",
  "core.sshCommand=false",
  "-c",
  "core.gitProxy=",
  "-c",
  "core.askPass=",
  "-c",
  "credential.helper=",
  "-c",
  "protocol.allow=never",
];

/** git, read-only, in one's own project: null when it could not be started. */
export function hardenedGit(root: string, args: readonly string[], timeoutMs = 20_000): { code: number; out: string } | null {
  const program = programOutside(root, "git");
  if (program === null) return null;
  try {
    const proc = Bun.spawnSync({ windowsHide: true,
      cmd: [program, ...GIT_HARDENING, ...args],
      cwd: root,
      stdout: "pipe",
      stderr: "ignore",
      timeout: timeoutMs,
      env: gitEnv(root, { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" }),
    });
    return { code: proc.exitCode ?? 1, out: proc.stdout.toString() };
  } catch {
    return null;
  }
}

/**
 * The folder a run audits and how far it is trusted, decided from the TEXT of
 * the path the user typed and from a walk of its names that follows nothing.
 *
 * - no path: the folder the command was started in, one's own.
 * - a path that, written out against that folder, is the folder itself or one
 *   above it (`.`, `..`): one's own - those names are the user's own way here.
 * - any other path: untrusted. Each name the path adds below the last folder
 *   it shares with the working directory is read with lstat and readlink,
 *   never resolved: a link, a junction or a mount point at any of them is
 *   refused by name. A folder must not decide, by what it puts at a name,
 *   which folder was typed - or that it is the caller's own.
 *
 * Nothing here resolves a path: where a name really leads is never asked.
 */
export type TypedRoot =
  // caseOnly: the path is the working directory or a folder above it only when case is ignored
  | { root: string; trust: "own" | "untrusted"; atRoot: boolean; belowCwd: boolean; caseOnly?: true }
  | { refused: string }
  | { missing: string };

type NameReader = { lstatSync: (path: string) => { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean; nlink?: number }; readlinkSync: (path: string) => string };

/**
 * The names a typed path adds below the last folder it shares - by the exact
 * text - with the working directory, read one at a time with lstat and
 * readlink: the path written out, or the link or the missing name it stopped
 * at. Nothing is resolved, and nothing is opened.
 */
export function walkTyped(cwd: string, given: string, last: "folder" | "file", fs: NameReader = { lstatSync, readlinkSync }): { full: string; nlink: number } | { refused: string } | { missing: string } {
  const here = resolve(cwd);
  const full = resolve(here, given);
  const windows = process.platform === "win32";
  const top = parse(full).root;
  const names = full.slice(top.length).split(sep).filter(Boolean);
  const mine = parse(here).root === top ? here.slice(top.length).split(sep).filter(Boolean) : null;
  // the names shared with the working directory are the user's own way here, links of theirs included
  let shared = 0;
  if (mine !== null) while (shared < names.length && shared < mine.length && names[shared] === mine[shared]) shared++;
  let at = mine === null ? top : join(top, ...names.slice(0, shared));
  let nlink = 1;
  for (let i = shared; i < names.length; i++) {
    at = join(at, names[i]!);
    let stat: ReturnType<NameReader["lstatSync"]>;
    try {
      stat = fs.lstatSync(at);
    } catch {
      return { missing: at };
    }
    let isLink = stat.isSymbolicLink();
    if (!isLink && windows) {
      try {
        fs.readlinkSync(at);
        isLink = true;
      } catch {}
    }
    if (isLink) return { refused: `${names[i]} is a link (${at}): audit the folder it points to by its own path` };
    const end = i === names.length - 1;
    if (end && last === "file" ? !stat.isFile() : !stat.isDirectory()) return { missing: at };
    if (end) nlink = stat.nlink ?? 1;
  }
  return { full, nlink };
}

export function typedRoot(cwd: string, given: string | undefined, fs: NameReader = { lstatSync, readlinkSync }): TypedRoot {
  const here = resolve(cwd);
  if (given === undefined) return { root: here, trust: "own", atRoot: true, belowCwd: false };
  if (given === "" || given.includes("\0")) return { refused: "the path is empty or holds a NUL" };
  const full = resolve(here, given);
  // The folder itself, or one above it: by the exact text. A path that is one of these
  // only when case is ignored is not: on a folder that tells case apart it is another folder
  const above = full.endsWith(sep) ? full : full + sep;
  if (full === here || here.startsWith(above)) return { root: full, trust: "own", atRoot: full === here, belowCwd: false };
  const folded = (text: string) => text.toLowerCase();
  const caseOnly = folded(full) === folded(here) || folded(here).startsWith(folded(above));
  const walked = walkTyped(cwd, given, "folder", fs);
  if (!("full" in walked)) return walked;
  const below = here.endsWith(sep) ? here : here + sep;
  return { root: full, trust: "untrusted", atRoot: false, belowCwd: full.startsWith(below), ...(caseOnly ? { caseOnly: true as const } : {}) };
}

/**
 * Why a path that the system or git LISTED is not read - a name of a file
 * that is there, not text a file of the folder wrote. A device's name, a
 * trailing dot or a space is then a file's name like another (on Windows it
 * is opened by a path the system takes as written, `\\?\`). What is still
 * refused is what leads elsewhere: absolute, a share, a drive, a `..`, and on
 * Windows a colon, which names a stream. null: read it.
 */
export function listedRefused(path: string): string | null {
  if (path === "") return "it is empty";
  if (path.includes("\0")) return "it holds a NUL";
  if (/^[\\/]/.test(path) || isAbsolute(path)) return "it is absolute";
  const windows = process.platform === "win32";
  if (windows && /^[A-Za-z]:/.test(path)) return "it begins with a drive letter";
  const segments = path.split(windows ? /[\\/]/ : /\//);
  if (segments.includes("..")) return "it holds a .. segment";
  if (windows && segments.some((segment) => segment.includes(":"))) return "a name in it holds a colon";
  return null;
}

/** On Windows, the path as the system takes it when it is written out in full: no name in it is a device's, no dot or space is dropped. */
export function asWritten(path: string): string {
  if (process.platform !== "win32" || path.startsWith("\\\\?\\")) return path;
  if (/^[A-Za-z]:\\/.test(path)) return `\\\\?\\${path}`;
  if (/^\\\\[^?.\\]/.test(path)) return `\\\\?\\UNC\\${path.slice(2)}`;
  return path;
}

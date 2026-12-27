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
    const proc = Bun.spawnSync({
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
  | { root: string; trust: "own" | "untrusted"; atRoot: boolean; belowCwd: boolean }
  | { refused: string }
  | { missing: string };

export function typedRoot(
  cwd: string,
  given: string | undefined,
  fs: { lstatSync: (path: string) => { isSymbolicLink(): boolean; isDirectory(): boolean }; readlinkSync: (path: string) => string } = { lstatSync, readlinkSync },
): TypedRoot {
  const here = resolve(cwd);
  if (given === undefined) return { root: here, trust: "own", atRoot: true, belowCwd: false };
  if (given === "" || given.includes("\0")) return { refused: "the path is empty or holds a NUL" };
  const full = resolve(here, given);
  const up = relative(full, here);
  // the folder itself, or one above it: by the text alone
  if (up === "" || (!up.startsWith("..") && !isAbsolute(up))) return { root: full, trust: "own", atRoot: up === "", belowCwd: false };
  const windows = process.platform === "win32";
  const fold = (text: string) => (windows ? text.toLowerCase() : text);
  const top = parse(full).root;
  const names = full.slice(top.length).split(sep).filter(Boolean);
  const mine = fold(parse(here).root) === fold(top) ? here.slice(top.length).split(sep).filter(Boolean) : null;
  // the names shared with the working directory are the user's own way here, links of theirs included
  let shared = 0;
  if (mine !== null) while (shared < names.length && shared < mine.length && fold(names[shared]!) === fold(mine[shared]!)) shared++;
  let at = mine === null ? top : join(top, ...names.slice(0, shared));
  for (let i = shared; i < names.length; i++) {
    at = join(at, names[i]!);
    let stat: { isSymbolicLink(): boolean; isDirectory(): boolean };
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
    if (!stat.isDirectory()) return { missing: at };
  }
  const down = relative(here, full);
  return { root: full, trust: "untrusted", atRoot: false, belowCwd: !down.startsWith("..") && !isAbsolute(down) };
}

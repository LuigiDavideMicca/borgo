// What a program borgo starts is given, when the folder it works in is not
// to be believed: an environment made from a short list of names, and git
// with every setting that can name a program switched off.
//
// bun loads the .env files of the working directory into this process before
// borgo's first line, so process.env is partly the app's: a GIT_CONFIG_COUNT,
// a GOFLAGS or an NPM_TOKEN written there would reach every child. Nothing
// here hands process.env on.
// (docs/design/audit.md, "What audit executes")
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

// the names a child needs to find its programs, its home and its temporary folder: nothing that carries a credential
const ALLOWED = [
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "USERNAME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

// the files bun reads into the environment of a command started in a folder
const BUN_ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local", ".env.development", ".env.development.local", ".env.test", ".env.test.local"];

/** The variables the .env files of a folder set, as bun loads them: name to the values written. */
export function dotenvValues(root: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of BUN_ENV_FILES) {
    let text: string;
    try {
      const path = join(root, file);
      if (!statSync(path).isFile() || statSync(path).size > 1024 * 1024) continue;
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.()]*)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let value = m[2]!.trim();
      const quote = value[0];
      if ((quote === '"' || quote === "'" || quote === "`") && value.indexOf(quote, 1) > 0) value = value.slice(1, value.indexOf(quote, 1));
      else value = value.replace(/\s+#.*$/, "").trim();
      const key = m[1]!.toUpperCase();
      out.set(key, (out.get(key) ?? new Set()).add(value));
    }
  }
  return out;
}

// the same value the folder's .env writes: it came from there, or cannot be told
// from it. A value written with a reference or an escape is one bun fills in,
// so what this process holds cannot be compared with it: the name is the app's
function cameFromApp(fromApp: Map<string, Set<string>>, name: string, value: string): boolean {
  const written = fromApp.get(name.toUpperCase());
  if (!written) return false;
  return written.has(value) || [...written].some((text) => text.includes("$") || text.includes("\\"));
}

/**
 * The environment of a child: the allowed names, and of those only the ones
 * the folder's own .env files did not give this process. `more` adds names
 * the caller's environment may pass (GOPATH, say) under the same rule; `set`
 * is written over everything.
 */
export function allowedEnv(root: string, more: readonly string[] = [], set: Record<string, string> = {}, from: Record<string, string | undefined> = process.env): Record<string, string> {
  const fromApp = dotenvValues(root);
  const wanted = new Set([...ALLOWED, ...more].map((name) => name.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    if (value === undefined || !wanted.has(name.toUpperCase())) continue;
    if (cameFromApp(fromApp, name, value)) continue;
    out[name] = name.toUpperCase() === "PATH" ? safePath(root, value) : value;
  }
  return { ...out, ...set };
}

/** An environment as it is, less the names matching `drop` that the folder's own .env files gave it. */
export function withoutAppEnv(root: string, drop: RegExp, from: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const fromApp = dotenvValues(root);
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(from)) {
    if (value !== undefined && drop.test(name) && cameFromApp(fromApp, name, value)) continue;
    out[name] = value;
  }
  return out;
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
 * points out of the folder to a place that does not name it back.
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
      const target = real(isAbsolute(named) ? named : resolve(dir, named));
      if (target === null) return { refused: ".git is a file whose gitdir is not there" };
      if (inside(dir, target)) return { top: dir };
      // a linked work tree: the place it points to names this .git file back, which only
      // a repository that made the work tree itself does
      let back = "";
      try {
        back = readFileSync(join(target, "gitdir"), "utf8").trim();
      } catch {}
      const backReal = back ? real(isAbsolute(back) ? back : resolve(target, back)) : null;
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
// commands, is listed in docs/design/audit.md.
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

/** git, read-only, in a folder that is not believed: null when it could not be started or is not to be. */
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
      env: allowedEnv(root, [], { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" }),
    });
    return { code: proc.exitCode ?? 1, out: proc.stdout.toString() };
  } catch {
    return null;
  }
}

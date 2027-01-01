import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import { c, g } from "./colors";
import { renderBunWarning } from "./doctor";
import { readContentFolders } from "./content-run";
import { isReused, parentGone, processStart, readParent, selfStart, watchParent, type StartToken } from "./parent-watch";
import { SESSION_FILES } from "./dev-graph";
import { isPackageSource, linkedPackages } from "./linked-packages";
import {
  encodeChanged,
  frontTopology,
  goBinName,
  goFrontEnv,
  INTERNAL_KEY_HEADER,
  pickRenderPort,
  renderEnv,
  runBorgogen,
  stopTree,
  UNKNOWN_CHANGE,
} from "./util";
import { goBuildEnv } from "./go-build";
import { INTARSIO_FLAG } from "./ssr-string/switches";
import { writeRoutes } from "./ts-routes";
import { BUNDLE_MS_HEADER, DEV_TIMED_ENV, createStepTimer, timingLine } from "./dev-timings";

const serverEntry = fileURLToPath(new URL("serve-entry.ts", import.meta.url));

// every file in the window rides the rebuild: the client ignores an update
// naming a page other than the one on screen, so the last file alone would
// silently drop a "Save All"
export function createChangeBatcher(
  delayMs: number,
  flush: (side: string, files: string[]) => void,
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Map<string, Set<string>>();
  return (file: string, side: string) => {
    let files = pending.get(side);
    if (!files) pending.set(side, (files = new Set()));
    files.add(file);
    const timer = timers.get(side);
    if (timer) clearTimeout(timer);
    timers.set(
      side,
      setTimeout(() => {
        timers.delete(side);
        pending.delete(side);
        flush(side, [...files]);
      }, delayMs),
    );
  };
}

// One rebuild at a time, in the order the saves came - and never one more
// than the saves need. A go build can take longer than the pause between two
// saves, and a rebuild reads what is on disk when it runs, not what was
// there when it was asked for: queued one per save, the rebuild that waited
// built the very bytes the one before it had just built, and from then on
// every rebuild ran one save late, with a page saved meanwhile waiting out a
// whole go build that changed nothing (measured on windows, e2e/fastrefresh:
// 12 s behind an "api binary unchanged" before the page's own 5). So:
//
//   - a save of a side whose rebuild is still waiting joins it, with its files;
//   - a save of the side being rebuilt tells that rebuild, through its
//     signal, that what it builds is no longer what is on disk. It may give
//     up; the rebuild queued for the save carries its files too, so nothing
//     the browser has to be told about is lost either way.
export function createRebuildQueue(
  run: (side: string, files: string[], signal: AbortSignal) => Promise<unknown>,
  report: (error: unknown) => void = (error) => console.error(error),
): (side: string, files: string[]) => void {
  type Job = { side: string; files: Set<string>; controller: AbortController };
  const waiting: Job[] = [];
  let running: Job | null = null;
  const drain = async () => {
    if (running) return;
    while ((running = waiting.shift() ?? null)) {
      try {
        await run(running.side, [...running.files], running.controller.signal);
      } catch (error) {
        // errors must not poison the chain, or every later rebuild is skipped
        report(error);
      }
    }
  };
  return (side, files) => {
    const queued = waiting.find((job) => job.side === side);
    if (queued) {
      for (const file of files) queued.files.add(file);
      return;
    }
    const job: Job = { side, files: new Set(files), controller: new AbortController() };
    if (running?.side === side) {
      job.files = new Set([...running.files, ...files]);
      running.controller.abort();
    }
    waiting.push(job);
    void drain();
  };
}

// windows delivers a straggler event for a write already rebuilt. `forget`:
// after a failed rebuild the "save again" the user is told to make writes
// identical bytes, and the dedup would swallow it.
//
// `since` and `times`: windows also delivers a "change" for a file that was
// only READ, when the read moved a last-access time gone stale - ntfs keeps
// it to the hour (measured with one three hours old: readFileSync of an
// untouched file, one event; a second read, none). The build reads every
// source file, so in a session long enough one save of a page was followed
// by "i18n.ts changed", "feeds.ts, fonts.ts... changed", each a restart of
// the render service and a reload of the page being edited, and a go build
// by "db/db.go, api/users.go... changed, rebuilding api". The first event
// for a file has no hash to compare with: there, a file neither written nor
// replaced since the session began (`since`, on the clock of the same disk)
// is one that was read. Its ctime is asked too - a file restored with its
// old mtime is a change
export function createContentDedup(
  read: (file: string) => Uint8Array | Buffer,
  { since, times }: { since?: number; times?: (file: string) => { mtimeMs: number; ctimeMs: number } } = {},
) {
  const lastSeen = new Map<string, string>();
  const untouched = (file: string): boolean => {
    if (since === undefined || !times) return false;
    try {
      const { mtimeMs, ctimeMs } = times(file);
      return mtimeMs < since && ctimeMs < since;
    } catch {
      return false;
    }
  };
  return {
    isUnchanged(file: string): boolean {
      try {
        const hash = String(Bun.hash(read(file)));
        const known = lastSeen.get(file);
        if (known === hash) return true;
        lastSeen.set(file, hash);
        if (known === undefined && untouched(file)) return true;
      } catch {
        // deleted: forget, or recreating it with identical content (git stash
        // pop) would never rebuild
        lastSeen.delete(file);
      }
      return false;
    },
    // what the event read is not always what the save wrote: a file is emptied
    // and then written, and linux may tell of both in one event, read in
    // between. Two saves read empty were "unchanged", and the second one was
    // never on screen. So a rebuild about to begin reads its files again, and
    // it is that text the next event is compared with
    taken(file: string) {
      try {
        lastSeen.set(file, String(Bun.hash(read(file))));
      } catch {
        lastSeen.delete(file);
      }
    },
    forget() {
      lastSeen.clear();
    },
  };
}
// output dirs are ignored only at the root: an app dir sharing a name stays watched
export const ignored = /(^|[\\/])(node_modules|\.git)([\\/]|$)|^(\.borgo|public|dist)([\\/]|$)|(borgo|env)\.gen\.go$|\.borgo-(check\.ts|tmp|bak)$/;

// The app's own write targets, read from .gitignore: an app that stores
// uploads, a sqlite file or a cache inside its own directory storms this
// watcher - measured, twenty uploads overflowed the event queue, and an
// overflow forces a full rebuild that restarts the front server with
// requests in flight. .gitignore is already the list of "not source", so
// honouring it costs the app nothing to declare.
//
// Deliberately literal: a plain name (`uploads`, `tmp`), a bare extension
// glob (`*.db`) and folders by how their name begins (`tmp-*/`), nothing else. A watcher that half-understands gitignore's
// grammar would ignore a directory the developer is editing in, and silence
// is the one failure this must not have.
export function gitignoredMatcher(text: string): (file: string) => boolean {
  const roots = new Set<string>();
  const extensions = new Set<string>();
  let begins: string[] = [];
  const taken: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("!")) taken.push(line.slice(1).replace(/^\//, ""));
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const extension = /^\*(\.[A-Za-z0-9]+)$/.exec(line);
    if (extension) {
      extensions.add(extension[1].toLowerCase());
      continue;
    }
    const folders = /^\/?([A-Za-z0-9._-]+)\*\/$/.exec(line);
    if (folders) {
      begins.push(folders[1]!);
      continue;
    }
    if (line.includes("*") || line.includes("?") || line.includes("[")) continue;
    const name = line.replace(/^\//, "").replace(/\/+$/, "");
    if (!name || name.includes("/")) continue;
    roots.add(name);
  }
  // (one of them is taken back, or may be: all of them stay watched)
  begins = begins.filter((name) => !taken.some((one) => one.startsWith(name) || /^[^/]*[*?[]/.test(one)));
  if (!roots.size && !extensions.size && !begins.length) return () => false;
  return (file: string) => {
    const path = file.replaceAll("\\", "/");
    const first = path.split("/")[0]!;
    if (first && roots.has(first)) return true;
    // (what is in such a folder: a file of that name is not one)
    if (first.length < path.length && begins.some((name) => first.startsWith(name))) return true;
    const dot = path.lastIndexOf(".");
    return dot > 0 && extensions.has(path.slice(dot).toLowerCase());
  };
}

function readGitignore(): (file: string) => boolean {
  try {
    return gitignoredMatcher(readFileSync(".gitignore", "utf8"));
  } catch {
    return () => false;
  }
}

// the files bun reads into the environment at the app's root, whichever
// NODE_ENV picks among them
export const ENV_FILE = /^\.env(\.(local|development|production|test))?$/;

// what the watcher never rebuilds for: borgo's own outputs, and what the
// app's .gitignore names (found by hunt 3) - except the env files, which a
// .gitignore names as it should and which are watched all the same
export function watchIgnores(file: string, gitignored: (file: string) => boolean): boolean {
  if (ENV_FILE.test(file)) return false;
  return ignored.test(file) || gitignored(file);
}

// what the app's env files hold, read by a bun started in the same directory
// with `base` as its environment - bun's own parser, precedence and
// expansion, not a second reading of the format that could disagree with it.
// Against the same bun without the files: windows adds variables of its own
// to an environment that lacks them
async function envFileValues(cwd: string, base: Record<string, string>): Promise<Record<string, string>> {
  const probe = async (flags: string[]) => {
    // after a marker: a preload of the app's bunfig.toml may print first
    const proc = Bun.spawn([process.execPath, ...flags, "-e", "process.stdout.write('\\0' + JSON.stringify(process.env))"], { windowsHide: true,
      cwd,
      env: base,
      stdout: "pipe",
      stderr: "ignore",
    });
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    const at = text.lastIndexOf("\0");
    if (at < 0) throw new Error("a bun started to read them printed nothing");
    return JSON.parse(text.slice(at + 1)) as Record<string, string>;
  };
  const [read, without] = await Promise.all([probe([]), probe(["--no-env-file"])]);
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(read)) if (without[name] !== value) values[name] = value;
  return values;
}

const defined = (env: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));

// the env files' variables as bun would read them into `env`: their names
// first, from an environment that names none of them, then their values with
// the rest of `env` there for what they expand. `owned` are the names `env`
// holds from the files, which the files may take away
export async function readEnvFiles(cwd: string, env: Record<string, string | undefined>, owned: Set<string>): Promise<Record<string, string>> {
  const minimal: Record<string, string> = {};
  for (const name of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "NODE_ENV"]) if (env[name] !== undefined) minimal[name] = env[name]!;
  const names = Object.keys(await envFileValues(cwd, minimal));
  const base = defined(env);
  for (const name of [...names, ...owned]) delete base[name];
  return envFileValues(cwd, base);
}

// which of the env files' variables `env` holds from them: the ones whose
// value is the files'. Another value is the shell's, which wins over the
// files in bun and keeps winning here
export function envFileOwnership(env: Record<string, string | undefined>, files: Record<string, string>): Set<string> {
  return new Set(Object.keys(files).filter((name) => env[name] === files[name]));
}

// `env` without what bun read into it from the env files, for a command of
// production started with no NODE_ENV: bun had taken .env.development for it,
// and handed on, those values and .env's read as the shell's, which wins over
// .env.production. A bun started with the result and NODE_ENV=production reads
// the files for itself. NODE_ENV is left out of the asking, since .env may be
// what set it. Two buns' time, so only where a file depends on the mode
export async function envOutsideFiles(cwd: string, env: Record<string, string | undefined>): Promise<Record<string, string | undefined>> {
  if (![".env.development", ".env.production"].some((file) => existsSync(`${cwd}/${file}`))) return env;
  const { NODE_ENV: mode, ...rest } = env;
  let files: Record<string, string>;
  try {
    files = await readEnvFiles(cwd, rest, new Set());
  } catch {
    return env;
  }
  // a mode of the shell's own: bun read the right files the first time
  if (mode?.trim() && files.NODE_ENV !== mode) return env;
  const out = { ...env };
  for (const name of envFileOwnership(env, files)) delete out[name];
  return out;
}

// the env files read again, applied to `env` as bun applies them at start:
// a variable the shell set is left as it is, one the files dropped is
// removed. Names only in what it returns - a value may be a secret
export function applyEnvFiles(
  env: Record<string, string | undefined>,
  owned: Set<string>,
  files: Record<string, string>,
): { changed: string[]; shadowed: string[] } {
  const changed: string[] = [];
  const shadowed: string[] = [];
  for (const name of owned) {
    if (name in files) continue;
    delete env[name];
    owned.delete(name);
    changed.push(name);
  }
  for (const [name, value] of Object.entries(files)) {
    if (!owned.has(name) && env[name] !== undefined) {
      if (env[name] !== value) shadowed.push(name);
      continue;
    }
    if (env[name] !== value) changed.push(name);
    env[name] = value;
    owned.add(name);
  }
  return { changed: changed.sort(), shadowed: shadowed.sort() };
}

// which rebuild a changed file asks for. A .sql file is go's: migrations
// are embedded into the binary, so a new one applies only once the api is
// rebuilt (found by the verifier of phase 6)
export function watchedSide(file: string, contentDirs: readonly string[] = []): "api" | "css" | "app" | "env" | null {
  if (ENV_FILE.test(file)) return "env";
  // the Markdown of content.ts, the images beside it and the files of its data collections are read by the build
  if (
    /\.(md|jpe?g|png|webp|avif|json|jsonc|ya?ml|toml)$/i.test(file) &&
    contentDirs.some((dir) => {
      const at = file.replaceAll("\\", "/");
      const named = dir.replace(/\/+$/, "");
      // a folder of content.ts, or the one file a collection names
      return at === named || at.startsWith(`${named}/`);
    })
  )
    return "app";
  if (/\.(go|sql)$/.test(file)) return "api";
  // every file of client/ goes into its entries' bundle, a stylesheet too:
  // the css swap compiles style.scss alone
  if (/^client[\\/]/.test(file)) return "app";
  // so does one beside the islands: an island of another framework imports its own
  if (/^islands[\\/].+\.css$/.test(file)) return "app";
  if (/\.(scss|css)$/.test(file)) return "css";
  if (/\.(tsx?|html)$/.test(file)) return "app";
  // a component of vue, svelte or jsx, wherever it sits, is compiled into an
  // entry of client/. Not every .js: an app may write one at run time, and a
  // watcher storm is what .gitignore is read for
  if (/\.(jsx|vue|svelte)$/.test(file)) return "app";
  // fonts.ts's files are read by the build the render service runs at boot
  if (/\.(woff2?|ttf|otf)$/i.test(file)) return "app";
  // images/ is made into sizes by the build
  if (/^images[\\/].+\.(jpe?g|png|webp|avif|gif)$/i.test(file)) return "app";
  // messages/<lang>.json are read by the render service at boot
  if (/^messages[\\/][^\\/]+\.json$/.test(file)) return "app";
  // which components React Compiler is asked for, and where "@/..." leads
  if (file === "react-compiler.json" || file === "tsconfig.json") return "app";
  return null;
}

const ofRoutes = (file: string) => /^api[\\/][^\\/]+(?<!\.d|\.test)\.ts$/.test(file);

// every rebuild a changed file asks for: env.ts is the pages' environment
// and the source of the go side's env package, so it rebuilds both
export function rebuildSides(file: string, contentDirs: readonly string[] = []): ("api" | "css" | "app" | "env")[] {
  const side = watchedSide(file, contentDirs);
  if (!side) return [];
  // env.ts, and the routes of api/*.ts, which the front mounts
  return file === "env.ts" || ofRoutes(file) ? [side, "api"] : [side];
}

// A folder renamed, moved away or sent to the recycle bin is one event, and it
// names the folder: nothing says which files went with it, and a folder's name
// asks for no rebuild. So the folders holding files the build reads are kept,
// each with the sides those files ask for: a folder that is gone answers from
// here, one that is there is read
export function createDirectoryIndex(root: string, sides: (file: string) => readonly string[]) {
  const known = new Map<string, Set<string>>();
  const saw = (file: string, asked: readonly string[]) => {
    if (!asked.length) return;
    for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
      const dir = file.slice(0, at);
      let held = known.get(dir);
      if (!held) known.set(dir, (held = new Set()));
      for (const side of asked) held.add(side);
    }
  };
  // a link is not followed: it may lead back up, and the watcher follows none
  const walk = (dir: string, enter: (dir: string) => boolean) => {
    let entries;
    try {
      entries = readdirSync(`${root}/${dir}`, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (enter(path)) walk(path, enter);
      } else if (entry.isFile()) saw(path, sides(path));
    }
  };
  return {
    saw,
    scan: (from = "", enter: (dir: string) => boolean = () => true) => walk(from, enter),
    // what an event naming `dir` asks for, when it names a folder
    sidesOf(dir: string, enter: (dir: string) => boolean = () => true): string[] {
      const before = known.get(dir);
      for (const name of [...known.keys()]) if (name === dir || name.startsWith(`${dir}/`)) known.delete(name);
      walk(dir, enter);
      return [...(known.get(dir) ?? before ?? [])];
    },
  };
}

// One dev session per directory. Two share public/assets and rename each
// other's chunks mid-build; the loser reports ENOENT on a file that existed
// a millisecond earlier, which reads as a bundler bug and is not one (found
// by an app that accumulated five of them). The port guard below catches the
// same-port case; this catches the rest.
export const DEV_LOCK = ".borgo/dev.lock";
export const DEV_FILE = ".borgo/dev.json";
export const DEV_FILE_VERSION = 1;

// the running session, said in a file: its process, its ports, the address a
// browser opens and the one its errors are read at. Returns what removes it -
// only if the file is still this session's
export function writeDevFile(
  root: string,
  session: { pid: number; port: number; apiPort: number; renderPort: number; secret?: string },
  now = new Date(),
): () => void {
  const file = join(root, DEV_FILE);
  const url = `http://localhost:${session.port}`;
  mkdirSync(dirname(file), { recursive: true });
  // the secret is what a tool that is not a browser reads the errors with
  // (X-Borgo-Dev): the file is the user's alone where the system has such a
  // thing - a new file, made closed, never one that was there and open
  const forget = () => {
    for (const name of SESSION_FILES) {
      try {
        unlinkSync(join(dirname(file), name));
      } catch {}
    }
  };
  forget();
  try {
    unlinkSync(file);
  } catch {}
  writeFileSync(
    file,
    `${JSON.stringify({ version: DEV_FILE_VERSION, ...session, url, errors: `${url}/__borgo/dev/errors.json`, startedAt: now.toISOString() }, null, 2)}\n`,
    { mode: 0o600, flag: "wx" },
  );
  try {
    chmodSync(file, 0o600);
  } catch {}
  return () => {
    try {
      if ((JSON.parse(readFileSync(file, "utf8")) as { pid?: number }).pid !== session.pid) return;
      unlinkSync(file);
      forget();
    } catch {}
  };
}

// a session writes its own start into the lock: a live pid that started
// otherwise is the pid reused, not the session (isReused)
export function readDevLock(
  text: string,
  isAlive: (pid: number) => boolean,
  self: number,
  startOf: (pid: number) => StartToken | null,
): { pid: number; port: string; apiPort: string } | null {
  let held: { pid?: unknown; port?: unknown; apiPort?: unknown; start?: unknown };
  try {
    held = JSON.parse(text);
  } catch {
    return null; // a torn lock is not a session
  }
  if (typeof held.pid !== "number" || held.pid === self || !isAlive(held.pid)) return null;
  if (isReused(held.pid, held.start, startOf)) return null;
  return {
    pid: held.pid,
    port: String(held.port ?? "?"),
    apiPort: String(held.apiPort ?? "?"),
  };
}

// through the reading parent-watch already hardened, not a bare probe: a
// signal refused with EPERM means a process we may not touch, which is a
// LIVE one, and a bare try/catch reads that as dead. Uncertainty answers
// "alive" here for the same reason it does there - the expensive mistake is
// taking a directory another session is building in, not refusing one time
// too many. dev-parent-watch.test.ts pins the absence of the bare probe.
const pidAlive = (pid: number): boolean => !parentGone(pid, readParent(pid, false));

// Writes the lock only if no file is there; a file in the way is removed
// once, as the stale lock it was judged to be, and the write tried again.
// False when the second attempt finds one too.
export function takeDevLock(path: string, contents: string, remove: (path: string) => void = unlinkSync): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, contents, { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (attempt === 0) {
        try {
          remove(path);
        } catch {}
      }
    }
  }
  return false;
}

export async function dev() {
  // from the command to an app that answers: said once it does
  const sessionStarted = performance.now();
  const timer = createStepTimer();
  // what the rebuild in hand came to: a line with its timings is for one that
  // replaced something, and says nothing over a failure already told
  let outcome: "done" | "unchanged" | "failed" = "done";
  // "ready in" is said once, the first time the app answers: at the start,
  // or after the save that fixed what refused it
  let saidReady = false;
  // the launcher is a shell bun did not start, so bun's job object does not
  // reach this process: a force-killed terminal on windows delivers no signal
  // and this poll is the only thing that frees both ports. Windows never
  // reparents, and gives a freed pid to anybody: the watch holds the launcher
  // itself (parent-watch.ts), and goes by the pid where it cannot
  watchParent(process.ppid, () => process.exit(0));

  // the render service is spawned with this very bun, process.execPath: a
  // bin shim's bun below the floor is named here rather than run unnoticed
  const oldBun = renderBunWarning();
  if (oldBun) console.error(`  ${c.yellow("!")} ${oldBun}`);

  // read before this process sets anything of its own, and beside the first
  // go build rather than in front of it
  const envAtStart = { ...process.env };
  const envOwned = readEnvFiles(process.cwd(), envAtStart, new Set())
    .then((files) => envFileOwnership(envAtStart, files))
    .catch(() => new Set<string>());

  const goBin = `.borgo/${goBinName()}`;
  const goNext = `.borgo/next-${goBinName()}`;
  const frontPort = process.env.PORT || "3000";
  const apiPort = process.env.API_PORT || "3501";
  // go answers frontPort, the front server process is the render service on
  // its own loopback port, and both hold this boot's key. That port is the one
  // named or a free one, never a fixed default - where two projects' sessions
  // met. A named port that already answers is refused below, after the lock,
  // with the other two
  process.env.BORGO_RENDER_PORT = String(await pickRenderPort(process.env));
  const topology = frontTopology(process.env);
  // where the front server process actually listens, key included: this
  // orchestrator's own pokes (css, reload, readiness) go there directly and
  // never through the front - they are not the browser's to reach
  const renderBase = `http://127.0.0.1:${topology.renderPort}`;
  const renderHeaders: Record<string, string> = { [INTERNAL_KEY_HEADER]: topology.key };
  // the go front's internal listener, same key: what the browsers are told
  // goes there, and its dev channel tells them (dev_channel.go)
  const goBase = `http://127.0.0.1:${apiPort}`;
  let goProc: Subprocess | null = null;
  let frontProc: Subprocess | null = null;
  let reload = false;

  // before either port is touched: a session already in this directory is a
  // refusal whatever ports it holds, because the collision is the build
  // directory and not the socket
  try {
    const held = readDevLock(readFileSync(DEV_LOCK, "utf8"), pidAlive, process.pid, processStart);
    if (held) {
      console.error(
        `  ${c.red(g.err)} another borgo dev is already running in this directory` +
          ` ${c.dim(`${g.dot} pid ${held.pid}, ports ${held.port}/${held.apiPort}`)}\n` +
          `  two sessions share public/assets and rename each other's chunks mid-build.\n` +
          `  stop it, or if it is gone: delete ${DEV_LOCK}`,
      );
      process.exit(1);
    }
  } catch {
    // no lock, or an unreadable one: this session takes the directory
  }
  mkdirSync(".borgo", { recursive: true });
  // taken exclusively: read-then-write let two sessions started together
  // both find no lock and both write one. What is in the way by now is a
  // stale lock the check above already judged, removed once - and if the
  // second attempt still finds a file, another session wrote it meanwhile
  const lock = JSON.stringify({ pid: process.pid, port: frontPort, apiPort, start: selfStart() });
  if (!takeDevLock(DEV_LOCK, lock)) {
    console.error(
      `  ${c.red(g.err)} another borgo dev took this directory at the same moment` +
        `\n  two sessions share public/assets and rename each other's chunks mid-build. Start one.`,
    );
    process.exit(1);
  }
  const dropLock = () => {
    try {
      // only ours: a session that replaced a stale lock must not delete the
      // live one that replaced it in turn
      const mine = readDevLock(readFileSync(DEV_LOCK, "utf8"), () => true, -1, () => null);
      if (mine?.pid === process.pid) unlinkSync(DEV_LOCK);
    } catch {}
  };
  process.on("exit", dropLock);
  // .borgo/dev.json: where this session is, for a tool or an agent that
  // wants to ask it something - /__borgo/dev/errors.json on `url`. Written
  // when the session has the directory, removed when it ends
  const devSecret = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const dropDevFile = writeDevFile(process.cwd(), { pid: process.pid, port: Number(frontPort), apiPort: Number(apiPort), renderPort: Number(topology.renderPort), secret: devSecret });
  process.on("exit", dropDevFile);
  // registered here, before anything is started: a ctrl-c during the first
  // go build exits through the handlers below, and the children it had
  // already started were left to notice by themselves that nobody was there.
  // Also fires on uncaught exceptions
  process.on("exit", () => {
    goProc?.kill();
    frontProc?.kill();
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      dropLock();
      process.exit(0);
    });
  }

  // asked by answering, not by binding: windows SO_REUSEADDR semantics let a
  // second `borgo dev` bind an already-held port and print the full happy
  // banner - two sessions, undefined which one the browser reached, and the
  // only hint a misleading "stale api process" line (measured). a port that
  // ANSWERS http is a session; refuse before starting half of one
  for (const [port, name] of [
    [frontPort, "front server"],
    [apiPort, "api"],
    [String(topology.renderPort), "render service"],
  ] as const) {
    try {
      await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(500) });
    } catch {
      continue; // nothing answered: the port is ours
    }
    console.error(
      `  port ${port} already answers http - another dev session (or app) is the ${name} there.\n` +
        `  stop it, or run with ${name === "api" ? "API_PORT" : name === "render service" ? "BORGO_RENDER_PORT" : "PORT"}=<free port>. \`bunx borgo doctor\` names the holder.`,
    );
    process.exit(1);
  }

  // either process may be mid-restart: keep knocking. The render service
  // takes the css poke (it compiles); the go front takes what the browsers
  // are told
  const poke = async (base: string, path: string): Promise<Response | null> => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        return await fetch(`${base}/__borgo/dev/${path}`, {
          method: "POST",
          headers: renderHeaders,
          // every fetch carrying the boot key stays on loopback: a redirect is
          // an answer, never a place to send the key on to (found by the
          // verifier of hunt 3's fixes)
          redirect: "manual",
          signal: AbortSignal.timeout(2_000),
        });
      } catch {}
      await Bun.sleep(250);
    }
    return null;
  };
  const notifyFront = (path: string) => poke(renderBase, path);
  const notifyGo = (path: string) => poke(goBase, path);
  // a page left open by the session before this one has its code and its token
  const openedAt = Date.now();

  // a reload before the api listens lands the browser on a dead backend
  const apiReady = async (proc: Subprocess) => {
    const deadline = Date.now() + 30_000;
    let exited = false;
    proc.exited.then(() => (exited = true));
    while (Date.now() < deadline && !exited) {
      try {
        // with the key: a probe without it is logged by the internal listener as
        // a stranger refused, once per restart
        // 127.0.0.1, as server.ts says of the same listener: it is bound to the
        // v4 address, and "localhost" is ::1 first to some resolvers
        await fetch(`http://127.0.0.1:${apiPort}/`, { signal: AbortSignal.timeout(1_000), headers: renderHeaders, redirect: "manual" });
        return true;
      } catch {}
      await Bun.sleep(100);
    }
    return false;
  };

  // the lock was written as this session began, on the disk the app is on:
  // its time is that disk's word for "since the session began"
  let sessionStart: number | undefined;
  try {
    sessionStart = statSync(DEV_LOCK).mtimeMs;
  } catch {
    // no reading of it: every first event is a change, as before
  }
  const dedup = createContentDedup(readFileSync, { since: sessionStart, times: statSync });

  // a process that exits before it answers refused to start: what it printed
  // is the reason, and until a save fixes it nothing serves the app
  const notRunning = (who: string, code: number | string | null, retriedOn: string) =>
    console.error(
      `  ${c.red(g.err)} the app is not running: the ${who} refused to start (exit ${code}) - fix what it says above.\n` +
        `  ${c.dim(`${g.dot} borgo dev starts it again when you save ${retriedOn}`)}`,
    );
  const apiFiles = ".env, env.ts, or a .go or .sql file";

  // a build given up for a newer save (createRebuildQueue): said, since
  // "rebuilding api" followed by nothing reads as a hang
  const superseded = () => {
    console.log(`  ${c.dim(`${g.dot} saved again - building that instead`)}`);
    return false;
  };

  // build to a scratch name while the old api keeps serving; windows can hold
  // the old file briefly after exit. True when an api is running afterwards.
  // `signal`: aborted while the code is generated or built, the build is
  // stopped and nothing is replaced - false, and the rebuild queued for the
  // save that aborted it does the work. Past the build it runs to the end:
  // the old api is being replaced, and half of that is no api at all
  let liveGoHash = "";
  const startGo = async (force = false, signal?: AbortSignal): Promise<boolean> => {
    // checked like the cli's build checks it: a borgogen-only failure with
    // a clean go build restarted the api with STALE types - the drift the
    // generator exists to make impossible. the api keeps serving; the types
    // wait for the fix, and the line says which of the two is stale
    const generated = await timer.time("codegen", () => runBorgogen({ fresh: true, signal }));
    if (signal?.aborted) return superseded();
    if (!generated) {
      outcome = "failed";
      console.error(`  ${c.red(g.err)} code generation failed (api types or the go env package) - the api restarts, but generated code is stale until the next good save`);
    }
    const build = Bun.spawn(["go", "build", "-o", goNext, "."], { windowsHide: true,
      env: goBuildEnv(process.env, { symbols: true }),
      stdout: "inherit",
      stderr: "inherit",
    });
    const stopBuild = () => stopTree(build);
    signal?.addEventListener("abort", stopBuild, { once: true });
    const built = await timer.time("go build", () => build.exited);
    signal?.removeEventListener("abort", stopBuild);
    if (signal?.aborted) return superseded();
    if (built !== 0) {
      outcome = "failed";
      console.error(
        goProc
          ? `  ${c.red(g.err)} go build failed, the previous api keeps serving...`
          : `  ${c.red(g.err)} go build failed - the app is not running until it builds`,
      );
      return goProc !== null;
    }
    // a torn read at event time poisons the source-hash dedup; go builds are
    // deterministic, so the binary is the reliable dedup. A changed
    // environment restarts the same binary
    const nextHash = String(Bun.hash(readFileSync(goNext)));
    if (!force && nextHash === liveGoHash && goProc && goProc.exitCode === null) {
      // silence after "rebuilding api" read as a hang: say why nothing follows
      console.error(`  ${c.dim(`${g.dot} api binary unchanged - the running api keeps serving`)}`);
      if (outcome === "done") outcome = "unchanged";
      return true;
    }
    liveGoHash = nextHash;
    const apiStep = goProc ? "api restart" : "api start";
    const apiFrom = performance.now();
    // dropping the reference before the kill marks this exit as ours
    const previous = goProc;
    goProc = null;
    previous?.kill();
    await previous?.exited;
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(goNext, goBin);
        break;
      } catch (error) {
        if (attempt >= 20) {
          // our api is already dead: a stale process holds the binary. The
          // dedup must let the "save again" through, it writes identical bytes
          dedup.forget();
          liveGoHash = "";
          console.error(
            `  ${c.red(g.err)} cannot replace ${goBin}: a stale api process still holds it.\n` +
              `  kill it (its name is "${goBinName().replace(/\.exe$/, "")}") and save again — the api is down until then.`,
          );
          outcome = "failed";
          return false;
        }
        await Bun.sleep(100);
      }
    }
    const proc = Bun.spawn([goBin], { windowsHide: true,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        ...goFrontEnv(topology),
        // this is borgo dev: as the front, go lets the browser's fast-refresh
        // channel through, and says why a csrf refusal was one
        BORGO_DEV: "1",
        ...(reload ? { BORGO_RELOAD: "1" } : {}),
        // the api watches this pid: a force-killed session leaves no stale process
        BORGO_PARENT_PID: String(process.pid),
      },
    });
    goProc = proc;
    let booting = true;
    // without this a go front that dies on its own leaves the port dark in silence
    proc.exited.then((code) => {
      if (goProc !== proc) return;
      goProc = null;
      // the gesture this message instructs is an editor save - which writes
      // identical bytes, which the content-hash dedup swallowed: the user
      // saved, nothing rebuilt, nothing said, and the api stayed dead
      // (measured). the stale-binary path above forgets for the same reason
      dedup.forget();
      liveGoHash = "";
      // an exit before it answered is a refusal, said once below
      if (booting) return;
      console.error(
        `  ${c.red(g.err)} the go front exited on its own (${code}) - the page is down until you save ${apiFiles} to rebuild and restart it`,
      );
    });
    const ready = await apiReady(proc);
    timer.add(apiStep, performance.now() - apiFrom);
    booting = false;
    if (!ready) {
      outcome = "failed";
      if (proc.exitCode !== null || proc.signalCode !== null) {
        await proc.exited;
        notRunning("api", proc.exitCode ?? proc.signalCode, apiFiles);
        return false;
      }
      console.error(`  ${c.red(g.err)} api is not answering on :${apiPort}`);
    }
    if (reload && ready) await notifyGo("reload");
    return goProc === proc;
  };

  // a restart for a clean module graph; the browser hot-applies on reconnect
  const startFront = async (changed?: string[]): Promise<boolean> => {
    // detached BEFORE the kill, as the api's restart does: the exit handler
    // below asks "am I still the render service?", and while frontProc still
    // pointed at the process being replaced the answer was yes - so every
    // hot restart printed "exited on its own (143)" for a kill this very line
    // had just sent, training the reader to ignore the one message that
    // means the render service really died
    const renderStep = frontProc ? "render restart" : "render start";
    const renderFrom = performance.now();
    const previous = frontProc;
    frontProc = null;
    previous?.kill();
    await previous?.exited;
    // not "bun": killing a PATH shim leaves the real server on the port
    const proc = Bun.spawn([process.execPath, serverEntry, ...process.argv.filter((arg) => arg === INTARSIO_FLAG)], { windowsHide: true,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        // bun's fetch pool (default 256) is read at boot, and a proxied event
        // stream holds a slot for its whole life; overridable on purpose
        BUN_CONFIG_MAX_HTTP_REQUESTS: "16384",
        ...process.env,
        ...renderEnv(topology),
        BORGO_DEV: "1",
        BORGO_DEV_SECRET: devSecret,
        ...(reload ? { BORGO_RELOAD: "1" } : {}),
        ...(changed?.length ? { BORGO_CHANGED: encodeChanged(changed) } : {}),
        BORGO_PARENT_PID: String(process.pid),
        // the lines "ready in" and "rebuilt in" are this session's to print
        [DEV_TIMED_ENV]: "1",
      },
    });
    frontProc = proc;
    let booting = true;
    // symmetric with the api's own-exit notice: the front dying on its own
    // was 28 seconds of silence under a "ready" banner (measured), healed
    // only by the next edit. the dedup forgets for the same reason the api
    // path does - the instructed gesture is a save of identical bytes
    proc.exited.then((code) => {
      if (frontProc !== proc) return;
      frontProc = null;
      dedup.forget();
      if (booting) return;
      console.error(
        `  ${c.red(g.err)} the render service exited on its own (${code}) - pages answer 503 until you save any page or style to restart it`,
      );
    });
    // the fs noise of the boot must land inside the busy window
    const deadline = Date.now() + 30_000;
    let exited = false;
    let answered = false;
    let fallback = false;
    let bundleMs = 0;
    proc.exited.then(() => (exited = true));
    while (Date.now() < deadline && !exited) {
      try {
        const res = await fetch(`${renderBase}/healthz`, { headers: renderHeaders, redirect: "manual", signal: AbortSignal.timeout(1_000) });
        answered = true;
        fallback = res.headers.has("x-borgo-fallback");
        bundleMs = Number(res.headers.get(BUNDLE_MS_HEADER)) || 0;
        break;
      } catch {}
      await Bun.sleep(100);
    }
    booting = false;
    // the build of the pages is the render service's own, and says its time:
    // what is left of the wait is the process starting and loading the app
    const waited = performance.now() - renderFrom;
    if (bundleMs) timer.add("bundle", Math.min(bundleMs, waited));
    timer.add(renderStep, waited - Math.min(bundleMs, waited));
    const retriedOn = ".env, env.ts, a page or a style";
    if (!answered || fallback) outcome = "failed";
    if (!answered && exited) {
      await proc.exited;
      notRunning("render service", proc.exitCode ?? proc.signalCode, retriedOn);
      return false;
    }
    // serve() threw and serve-entry answers with its error instead: no banner
    // was printed, and the next boot that works must print it
    if (fallback) {
      console.error(
        `  ${c.red(g.err)} the render service could not start - every page shows the error above.\n` +
          `  ${c.dim(`${g.dot} borgo dev starts it again when you save ${retriedOn}`)}`,
      );
      return true;
    }
    reload = true;
    return true;
  };

  // a front server parked on a build error cannot hot-swap: restart it. A
  // swap that compiled is told to the browsers by the go front
  const swapCss = async (changed: string[]) => {
    const from = performance.now();
    const res = await notifyFront("css");
    if (res?.headers.get("x-borgo-fallback")) return startFront(changed);
    if (res?.ok) await notifyGo("css");
    else outcome = "failed";
    timer.add("css", performance.now() - from);
  };

  // the render service prints "ready": it is started only once the go front
  // it stands behind is running
  const start = async () => {
    // the go front reads the settings of images.ts at boot, and the build that
    // writes them runs in the render service, started after it: on a fresh clone
    // there were none, and an app calling ServeImagesFrom was refused its boot
    if (existsSync("images.ts")) {
      try {
        await (await import("./build")).writeRuntimeImages(undefined, true);
      } catch {
        // the build of the pages says what is wrong with images.ts
      }
    }
    if (await startGo()) {
      await startFront();
      await notifyGo(`reload?since=${openedAt}`);
    }
    if (outcome !== "failed" && goProc && frontProc) {
      saidReady = true;
      console.log(`  ${c.sage(g.ok)} ${timingLine("ready", performance.now() - sessionStarted, timer.take()).replace(/^ready in (\S+)/, (_, t) => `ready in ${c.bold(t)}`)}\n`);
    }
    timer.take();
  };

  let busy = 0;

  const waitingForApi = () =>
    console.error(`  ${c.dim(`${g.dot} the app is not running until the api starts - save ${apiFiles} once it is fixed`)}`);

  const rebuild: Record<string, (files: string[], signal: AbortSignal) => Promise<unknown>> = {
    api: async (_files, signal) => {
      if ((await startGo(false, signal)) && !frontProc) await startFront();
    },
    css: async (files) => {
      if (frontProc) return swapCss(files);
      if (goProc) return startFront(files);
      waitingForApi();
    },
    app: async (files) => {
      // the table of the routes in TypeScript, which the render service reads
      // as it starts. One that cannot be read is said by the api's side, next
      if (files.some(ofRoutes) && !(await writeRoutes().then(() => true, () => false))) return;
      if (goProc) return startFront(files);
      // env.ts rebuilds the api next, which starts the render service too
      if (!files.includes("env.ts")) waitingForApi();
    },
    // bun read the env files into this process when it started: read again,
    // they reach the next api and render service
    env: async (_files, signal) => {
      const owned = await envOwned;
      let files: Record<string, string>;
      try {
        files = await readEnvFiles(process.cwd(), process.env, owned);
      } catch (error) {
        console.error(`  ${c.red(g.err)} the env files could not be read again: ${error instanceof Error ? error.message : error} - restart borgo dev to pick them up`);
        return;
      }
      const { changed, shadowed } = applyEnvFiles(process.env, owned, files);
      for (const name of shadowed) {
        console.error(`  ${c.yellow("!")} ${name} is set in the shell that started borgo dev, which wins over the env files`);
      }
      if (!changed.length && goProc && frontProc) {
        console.error(`  ${c.dim(`${g.dot} no variable changed - nothing restarts`)}`);
        return;
      }
      if (changed.length) console.log(`  ${c.dim(`${g.dot} environment: ${changed.join(", ")} changed`)}`);
      if (await startGo(true, signal)) await startFront();
    },
  };

  // the first build takes tens of seconds on a fresh clone, and the watcher
  // is there from its beginning: a page saved meanwhile is rebuilt after it,
  // where a watcher started once the app was ready never heard of it
  busy++;
  const started = start().finally(() => setTimeout(() => busy--, 1_000));
  // awaited below, and by every rebuild: until then a failure is not unhandled
  started.catch(() => {});

  const enqueue = createRebuildQueue(async (side, files, signal) => {
    busy++;
    try {
      await started;
      timer.take();
      outcome = "done";
      const from = performance.now();
      await rebuild[side](files, signal);
      const steps = timer.take();
      // a build given up for a newer save, or one that failed, has said so
      const came: string = outcome;
      if (!signal.aborted && came !== "failed" && steps.length && goProc && frontProc) {
        const what = !saidReady ? "ready" : came === "unchanged" ? `${side} checked` : `${side} rebuilt`;
        saidReady = true;
        console.log(`  ${c.sage(g.ok)} ${timingLine(what, performance.now() - from, steps)}`);
      }
    } finally {
      setTimeout(() => busy--, 1_000);
    }
  });

  const schedule = createChangeBatcher(100, (side, files) => {
    const named = files.map((f) => (f === UNKNOWN_CHANGE ? "(events lost)" : f)).join(", ");
    console.log(`  ${c.terracotta(g.change)} ${named} ${c.dim(`changed, rebuilding ${side}`)}`);
    for (const file of files) if (file !== UNKNOWN_CHANGE) dedup.taken(file);
    enqueue(side, files);
  });

  let gitignored = readGitignore();
  // content.ts's folders: read again when it changes. One outside the app -
  // the docs of the repository, ../docs - gets a watcher of its own
  let contentDirs: string[] = [];
  const outsideWatchers = new Map<string, ReturnType<typeof watch>>();
  const readContentDirs = async () => {
    let dirs: string[] = [];
    try {
      dirs = Object.values((await readContentFolders())?.collections ?? {}).map((col) => {
        if (col.file === undefined) return col.dir!.replace(/^\.\//, "").replace(/\/+$/, "");
        // a collection of one file: the file itself inside the app; outside
        // it, the folder it is in, which is what a watcher can be given
        const file = col.file.replace(/^\.\//, "");
        return file.startsWith("../") ? file.slice(0, file.lastIndexOf("/")) : file;
      });
    } catch {
      // the build says what is wrong with content.ts; the watcher keeps the folders it had
      return;
    }
    contentDirs = dirs;
    const outside = new Set(dirs.filter((dir) => dir.startsWith("../")));
    for (const [dir, w] of outsideWatchers) if (!outside.has(dir)) (w.close(), outsideWatchers.delete(dir));
    for (const dir of outside) {
      if (outsideWatchers.has(dir)) continue;
      try {
        const w = watch(dir, { recursive: true }, (_, file) => {
          if (!file) return;
          const normalized = `${dir}/${file.replaceAll("\\", "/")}`;
          if (watchedSide(normalized, contentDirs) !== "app" || dedup.isUnchanged(normalized)) return;
          schedule(normalized, "app");
        });
        w.on("error", () => {});
        outsideWatchers.set(dir, w);
      } catch {}
    }
  };
  await readContentDirs();
  // the packages of the workspace the app imports, each with a watcher of its
  // own: a save in one is a save of the app's source
  const packageWatchers = new Map<string, ReturnType<typeof watch>>();
  const watchPackages = () => {
    const linked = new Set(linkedPackages("."));
    for (const [dir, w] of packageWatchers) if (!linked.has(dir)) (w.close(), packageWatchers.delete(dir));
    for (const dir of linked) {
      if (packageWatchers.has(dir)) continue;
      try {
        const w = watch(dir, { recursive: true }, (_, file) => {
          if (!file || !isPackageSource(file)) return;
          const normalized = `${dir}/${file.replaceAll("\\", "/")}`;
          if (!dedup.isUnchanged(normalized)) schedule(normalized, "app");
        });
        w.on("error", () => {});
        packageWatchers.set(dir, w);
      } catch {}
    }
  };
  watchPackages();
  const entered = (dir: string) => !watchIgnores(dir, gitignored);
  const directories = createDirectoryIndex(".", (file) => (watchIgnores(file, gitignored) ? [] : rebuildSides(file, contentDirs)));
  directories.scan("", entered);
  const watcher = watch(".", { recursive: true }, (event, file) => {
    if (file === ".gitignore") gitignored = readGitignore();
    if (file === "content.ts") void readContentDirs();
    if (file === "package.json") watchPackages();
    if (file && watchIgnores(file, gitignored)) return;
    if (!file) {
      // events lost: unless it was our own rebuild writing, force a full reload
      if (!busy) schedule(UNKNOWN_CHANGE, "app");
      return;
    }
    const normalized = file.replaceAll("\\", "/");
    const sides = rebuildSides(normalized, contentDirs);
    // a folder's name asks for nothing by itself; "change" is only something in it
    if (sides.length === 0) {
      if (event === "rename") for (const side of directories.sidesOf(normalized, entered)) schedule(normalized, side);
      return;
    }
    directories.saw(normalized, sides);
    if (sides[0] !== "css" && dedup.isUnchanged(normalized)) return;
    for (const side of sides) schedule(normalized, side);
  });
  // an emitter with no listener for "error" throws it: a directory removed
  // under the watcher, or a platform limit reached, ended the whole session
  // with a stack. Said, and the next change that is seen still rebuilds
  watcher.on("error", (error) => {
    console.error(`  ${c.yellow("!")} the file watcher reported ${error instanceof Error ? error.message : String(error)} - a change it missed needs a save to be seen`);
  });

  await started;
}

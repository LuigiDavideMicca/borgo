// borgo deploy push <host>: the documented deploy - the app's tree copied to a
// box, `docker compose up` there - as one command, with a release kept per
// push so that a bad one is undone.
//
// What it does and does not do, since it runs commands on a server:
//
//   - it speaks to the box through the system's own ssh and nothing else: the
//     keys, the agent and ~/.ssh/config are ssh's, and no password, key or
//     token passes through this process, its arguments or its output;
//   - the host's key is verified, always: StrictHostKeyChecking=yes is given
//     on the command line, over whatever a config file says, and the one
//     looser setting, accept-new, is a flag that is printed when it is used;
//   - it uploads the files git tracks in the app's folder - never one git
//     ignores or does not know unless told, never a file that holds secrets
//     by its name, and not at all when one holds them by its bytes - and
//     refuses a tree with uncommitted changes unless told, so what is on the
//     box is a commit;
//   - a step is acted on only when the box said how it ended: a connection
//     that drops concludes nothing, deletes nothing and leaves the lock;
//   - the lock is its owner's, and a release that current, previous or a
//     switch in progress names is never deleted, checked on the box;
//   - every value that reaches a remote command line is held to a pattern
//     with no character a shell reads, checked before a connection is made;
//   - the new release is built before anything running is touched, started
//     with docker's own wait for health, and named current only once it is
//     up; one that does not come up is stopped and the one before it started
//     again.
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { withoutAppEnv } from "./child-env";
import { composeFacts } from "./deploy-compose";
import { ignoreVerdict, parseIgnore, secretFileReason, sniffSecret, type SecretHit } from "./deploy-secrets";

export { composeService } from "./deploy-compose";
export { isSecretFile } from "./deploy-secrets";

export const PUSH_USAGE =
  "borgo deploy push <host> [--path /srv/<app>] [--dry-run] [--allow-dirty] [--include-untracked] [--allow-secrets-in-tree]\n" +
  "         [--rollback [--to <release>]] [--list] [--adopt] [--keep <n>] [--wait <seconds>] [--project <name>]\n" +
  "         [--preview <name> --preview-port <port> [--preview-env <file on the box>] [--remove]]\n" +
  "         [--port <ssh port>] [--identity <key file>] [--accept-new-host-key] [--unlock]";

export class PushError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${message} [${code}]`);
    this.name = "PushError";
    this.code = code;
  }
}

export type PushOptions = {
  host: string;
  // where the app lives on the box: /srv/<name of package.json> when left out
  path?: string;
  // the compose project: the last segment of path when left out, which is
  // the name `docker compose up` gave it when the tree was copied by hand
  project?: string;
  port?: number;
  identity?: string;
  preview?: string;
  previewPort?: number;
  // a file of the box a preview reads its environment from, in place of one of its own
  previewEnv?: string;
  // files git does not track travel too, each printed by name
  includeUntracked?: boolean;
  // a tracked file whose bytes read as a secret does not stop the push
  allowSecretsInTree?: boolean;
  // take over a deployment the folder already holds and this command did not make
  adopt?: boolean;
  remove: boolean;
  dryRun: boolean;
  allowDirty: boolean;
  acceptNewHostKey: boolean;
  rollback: boolean;
  to?: string;
  list: boolean;
  unlock: boolean;
  keep: number;
  wait: number;
};

// a host as ssh takes one: a name or an alias of ~/.ssh/config, with a user
// in front when it has one. Never a leading dash, which ssh would read as an
// option, and no character a shell or ssh's own parser gives a meaning to
const HOST = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const REMOTE_PATH = /^\/[A-Za-z0-9._/-]{1,200}$/;
const PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PREVIEW = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const RELEASE_ID = /^[0-9]{14}-[0-9a-f]{7,40}(?:-dirty)?$/;

const refuse = (message: string): never => {
  throw new PushError("BORGO_E8003", message);
};

export function checkHost(host: string): string {
  if (!HOST.test(host)) {
    refuse(
      `"${host.slice(0, 80)}" is not a host: a name, an address or an alias of ~/.ssh/config, with user@ in front when it has one - ` +
        "letters, digits, dots and dashes, never a leading dash",
    );
  }
  return host;
}

export function checkRemotePath(path: string): string {
  if (!REMOTE_PATH.test(path) || path.split("/").some((s) => s === "." || s === "..") || path.includes("//") || path.endsWith("/")) {
    refuse(`--path "${path.slice(0, 120)}" is not a folder of the box: an absolute path of letters, digits, dots, dashes and underscores, as /srv/my-app`);
  }
  if (path.split("/").length < 3) refuse(`--path "${path}" is a top folder of the box: name the app's own folder, as /srv/my-app`);
  return path;
}

const projectOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 63) || "borgo-app";

type Parsed = { ok: true; options: PushOptions } | { ok: false; reason: string };

// the arguments after `borgo deploy push`
export function parsePushArgv(argv: readonly string[]): Parsed {
  const o: PushOptions = { host: "", remove: false, dryRun: false, allowDirty: false, acceptNewHostKey: false, rollback: false, list: false, unlock: false, keep: 5, wait: 120 };
  const positionals: string[] = [];
  const flags: Record<string, keyof PushOptions> = {
    "--dry-run": "dryRun",
    "--allow-dirty": "allowDirty",
    "--accept-new-host-key": "acceptNewHostKey",
    "--rollback": "rollback",
    "--list": "list",
    "--remove": "remove",
    "--unlock": "unlock",
    "--include-untracked": "includeUntracked",
    "--allow-secrets-in-tree": "allowSecretsInTree",
    "--adopt": "adopt",
  };
  const valued = ["--path", "--project", "--port", "--identity", "--preview", "--preview-port", "--preview-env", "--to", "--keep", "--wait"];
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--tailwind") continue;
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (flags[name] && !arg.includes("=")) {
      (o as Record<string, unknown>)[flags[name]!] = true;
      continue;
    }
    if (valued.includes(name)) {
      if (seen.has(name)) return { ok: false, reason: `${name} is given twice` };
      seen.add(name);
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (value === undefined || value === "" || value.startsWith("-")) return { ok: false, reason: `${name} needs a value` };
      const whole = (low: number, high: number): number | null => (/^[0-9]{1,6}$/.test(value) && Number(value) >= low && Number(value) <= high ? Number(value) : null);
      switch (name) {
        case "--path":
          o.path = value;
          break;
        case "--project":
          o.project = value;
          break;
        case "--identity":
          o.identity = value;
          break;
        case "--preview":
          o.preview = value;
          break;
        case "--to":
          o.to = value;
          break;
        case "--preview-env":
          o.previewEnv = value;
          break;
        case "--port":
        case "--preview-port": {
          const n = whole(1, 65535);
          if (n === null) return { ok: false, reason: `${name} is a port, 1 to 65535` };
          if (name === "--port") o.port = n;
          else o.previewPort = n;
          break;
        }
        case "--keep": {
          const n = whole(1, 50);
          if (n === null) return { ok: false, reason: "--keep is how many releases stay on the box, 1 to 50" };
          o.keep = n;
          break;
        }
        case "--wait": {
          const n = whole(5, 3600);
          if (n === null) return { ok: false, reason: "--wait is the seconds a release has to come up healthy, 5 to 3600" };
          o.wait = n;
          break;
        }
      }
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, reason: `unknown option "${arg}"` };
    positionals.push(arg);
  }
  if (positionals.length === 0) return { ok: false, reason: "missing host: the box the app is pushed to, as ssh names it" };
  if (positionals.length > 1) return { ok: false, reason: `unexpected argument "${positionals[1]}"` };
  o.host = positionals[0]!;
  const modes = [o.rollback, o.list, o.remove, o.unlock].filter(Boolean).length;
  if (modes > 1) return { ok: false, reason: "--rollback, --list, --remove and --unlock are one at a time" };
  if (o.to !== undefined && !o.rollback) return { ok: false, reason: "--to names the release --rollback goes back to" };
  if (o.remove && o.preview === undefined) return { ok: false, reason: "--remove takes a preview away: name it with --preview" };
  if (o.previewPort !== undefined && o.preview === undefined) return { ok: false, reason: "--preview-port is the port of a --preview" };
  if (o.previewEnv !== undefined && o.preview === undefined) return { ok: false, reason: "--preview-env is the environment file of a --preview" };
  return { ok: true, options: o };
}

// ---- ssh ---------------------------------------------------------------

// killed: this process stopped ssh at its time limit, and the code says nothing
export type RemoteResult = { code: number; stdout: string; stderr: string; killed?: boolean };
// runs one script on the box, with bytes on its standard input when given
export type Transport = (script: string, stdin?: Uint8Array, onLine?: (line: string) => void) => Promise<RemoteResult>;

// the arguments ssh is started with. Nothing here is a credential: keys are
// read by ssh from its agent and its files. BatchMode means it never asks for
// a password either, so none can be typed into a prompt this process relays
export function sshArgv(o: Pick<PushOptions, "host" | "port" | "identity" | "acceptNewHostKey">, command: string): string[] {
  checkHost(o.host);
  if (o.identity !== undefined && (o.identity.startsWith("-") || /[\u0000-\u001f]/.test(o.identity))) refuse("--identity is the path of a key file");
  return [
    "-o", "BatchMode=yes",
    // on the command line, which wins over every config file: a config that
    // says "no" for this host does not make this push unverified
    "-o", `StrictHostKeyChecking=${o.acceptNewHostKey ? "accept-new" : "yes"}`,
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=4",
    // the box is handed nothing of this machine: no agent, no forwarded port
    "-o", "ForwardAgent=no",
    "-o", "ClearAllForwardings=yes",
    "-T",
    ...(o.port !== undefined ? ["-p", String(o.port)] : []),
    ...(o.identity !== undefined ? ["-i", o.identity, "-o", "IdentitiesOnly=yes"] : []),
    "--",
    o.host,
    command,
  ];
}

// a script as one argument a login shell of any kind passes on whole. The
// scripts below are written without a single quote, and this checks it
export function remoteCommand(script: string): string {
  if (script.includes("'")) throw new Error("a remote script has a single quote in it");
  return `sh -c '${script}'`;
}

// The two ways a program of this machine does not start at all, as refusals
// that name the fix: it is not in PATH, or - on Windows - the name leads to a
// .cmd or .bat, which the runtime will not hand an argument cmd.exe would
// read as its own (every script of a push has some). Told by the error's
// code and by what the name resolves to, both; anything else is thrown as it
// came. Nothing is tried again another way: a command line for
// cmd.exe is never written here.
function started<T>(program: "ssh" | "git", name: string, env: Record<string, string | undefined>, start: () => T): T {
  try {
    return start();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    // asked of the PATH the program was started with, under whatever spelling the system gives the name
    const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
    const found = Bun.which(name, path === undefined ? undefined : { PATH: path });
    if (code === "ENOENT" && found === null) {
      throw new PushError(
        "BORGO_E8019",
        `${name} is not a program this machine finds in PATH, and nothing was pushed: ` +
          (program === "ssh"
            ? "a push reaches the box with this machine's own ssh. Install the OpenSSH client - on Windows it is an optional feature of the system, elsewhere the package openssh-client - and push again"
            : "a push uploads the files git lists. Install git, and push again"),
      );
    }
    if (code === "ERR_INVALID_ARG_VALUE" && process.platform === "win32" && found !== null && /\.(?:cmd|bat)$/i.test(found)) {
      throw new PushError(
        "BORGO_E8019",
        `${program} on this machine is ${found}, a script cmd.exe runs, and nothing was pushed: what a push says to ${program} cannot be handed to one safely, since cmd.exe reads characters in it as its own. ` +
          `Put a real ${program}.exe ahead of it in PATH${program === "ssh" ? " - Windows has one in C:\\Windows\\System32\\OpenSSH" : ""} - and push again`,
      );
    }
    throw error;
  }
}

export function sshTransport(
  o: Pick<PushOptions, "host" | "port" | "identity" | "acceptNewHostKey">,
  ssh: readonly string[] = ["ssh"],
  timeoutMs = 45 * 60_000,
  // the environment ssh is started in: this process's own, where its agent is named
  env: Record<string, string | undefined> = process.env,
): Transport {
  return async (script, stdin, onLine) => {
    const argv = [...ssh, ...sshArgv(o, remoteCommand(script))];
    const proc = started("ssh", ssh[0]!, env, () =>
      Bun.spawn(argv, {
        stdin: stdin ? new Blob([stdin as BlobPart]) : "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env,
      }),
    );
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      proc.kill();
    }, timeoutMs);
    const read = async (stream: ReadableStream<Uint8Array>, live: boolean): Promise<string> => {
      let text = "";
      let pending = "";
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        const piece = decoder.decode(chunk, { stream: true });
        text += piece;
        if (!live || !onLine) continue;
        pending += piece;
        const lines = pending.split("\n");
        pending = lines.pop()!;
        for (const line of lines) onLine(line.replace(/\r$/, ""));
      }
      if (live && onLine && pending) onLine(pending);
      return text;
    };
    try {
      const [stdout, stderr, code] = await Promise.all([read(proc.stdout, true), read(proc.stderr, true), proc.exited]);
      return { code: killed ? 255 : code, stdout, stderr, killed };
    } finally {
      clearTimeout(timer);
    }
  };
}

// what ssh said when it would not connect, as a refusal that names the fix
export function sshFailure(host: string, result: RemoteResult): PushError | null {
  if (result.code !== 255) return null;
  const said = result.stderr;
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key/i.test(said)) {
    return new PushError(
      "BORGO_E8005",
      `the key ${host} presents is not the one this machine knows it by, and nothing was pushed. Either the box was reinstalled or something stands between you and it: ` +
        "compare the fingerprint with the box's own (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub, read on its console), and only then remove the old line with ssh-keygen -R",
    );
  }
  if (/Host key verification failed|No .* host key is known/i.test(said)) {
    return new PushError(
      "BORGO_E8005",
      `this machine does not know the key of ${host}, and nothing was pushed. Connect once by hand - ssh ${host} - and compare the fingerprint it shows with the box's own before saying yes; ` +
        "or pass --accept-new-host-key to take the key it presents now, on trust, and hold it to that key from then on. There is no flag that skips the check",
    );
  }
  return new PushError(
    "BORGO_E8006",
    `ssh could not reach or sign in to ${host}, and nothing was pushed: ${said.trim().split("\n").slice(-2).join(" ").slice(0, 300) || "it said nothing"}. ` +
      "The push signs in with a key ssh finds by itself (its agent, ~/.ssh/config, or --identity) and never asks for a password: ssh " +
      host +
      " must work from this terminal without a prompt",
  );
}

// ---- what is uploaded ----------------------------------------------------

export type PackedFile = { path: string; mode: number; bytes: Uint8Array; link?: string };
export type Manifest = { version: 1; id: string; commit: string; dirty: boolean; created: string; files: Record<string, string> };

function git(dir: string, args: string[]): { ok: boolean; out: string } {
  // the developer's own repository, with their settings and credentials: only the GIT_
  // names this process got from the app's .env files are kept from git (child-env.ts)
  const run = started("git", "git", process.env, () => Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 60_000, env: withoutAppEnv(dir, /^GIT_/i) }));
  return { ok: run.exitCode === 0, out: run.stdout.toString() };
}

export type Tree = {
  commit: string;
  // a tracked file differs from the commit, or an untracked one travels
  dirty: boolean;
  changed: string[];
  files: PackedFile[];
  // left on this machine, and why: a secret by its name, or .borgodeployignore
  skipped: { path: string; why: string }[];
  // files git neither tracks nor ignores: they stay here unless asked for
  untracked: string[];
  shippedUntracked: string[];
  // files that travel whose bytes read as a secret
  secrets: SecretHit[];
};

export const IGNORE_FILE = ".borgodeployignore";

// The app's tree as a push sends it: the files git tracks, as they are on
// disk now. A file git does not track stays here unless includeUntracked,
// whatever a status.showUntrackedFiles of the machine says: git is asked for
// each list by its own flag, never through a setting.
export function readTree(dir: string, options: { includeUntracked?: boolean } = {}): Tree {
  if (!git(dir, ["rev-parse", "--is-inside-work-tree"]).out.trim().startsWith("true")) {
    throw new PushError(
      "BORGO_E8001",
      "this folder is not in a git repository. borgo deploy push uploads the files git tracks, so that what runs on the box is a commit and what git ignores - node_modules, .env, the build - stays here: git init, commit, and push again",
    );
  }
  const head = git(dir, ["rev-parse", "HEAD"]);
  if (!head.ok) throw new PushError("BORGO_E8001", "the repository has no commit yet: commit the app, and push again");
  const commit = head.out.trim();
  const status = git(dir, ["status", "--porcelain", "--untracked-files=all", "--", "."])
    .out.split("\n")
    .filter((line) => line.trim() !== "");
  const changed = status.filter((line) => !line.startsWith("??"));
  const tracked = git(dir, ["ls-files", "-z", "-c", "--", "."]);
  const others = git(dir, ["ls-files", "-z", "-o", "--exclude-standard", "--", "."]);
  if (!tracked.ok || !others.ok) throw new PushError("BORGO_E8001", "git could not list the files of this folder");
  const trackedPaths = [...new Set(tracked.out.split("\0"))].filter(Boolean).sort();
  const untracked = [...new Set(others.out.split("\0"))].filter(Boolean).sort();
  const modes = new Map<string, string>();
  for (const line of git(dir, ["ls-files", "-z", "-s", "--", "."]).out.split("\0")) {
    const m = /^(\d{6}) [0-9a-f]+ \d\t(.*)$/s.exec(line);
    if (m) modes.set(m[2]!, m[1]!);
  }
  let rules: ReturnType<typeof parseIgnore> = [];
  try {
    rules = parseIgnore(readFileSync(join(dir, IGNORE_FILE), "utf8"));
  } catch {}
  const root = resolve(dir);
  const files: PackedFile[] = [];
  const skipped: Tree["skipped"] = [];
  const shippedUntracked: string[] = [];
  const secrets: SecretHit[] = [];
  let total = 0;
  const isTracked = new Set(trackedPaths);
  for (const path of [...trackedPaths, ...(options.includeUntracked ? untracked.filter((p) => !isTracked.has(p)) : [])].sort()) {
    if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path) || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
      throw new PushError("BORGO_E8010", `${JSON.stringify(path)} is not a path this push uploads: no backslash, no control character, no . or .. segment - rename the file`);
    }
    const verdict = ignoreVerdict(rules, path);
    if (verdict === "ignore") {
      skipped.push({ path, why: IGNORE_FILE });
      continue;
    }
    const why = secretFileReason(path);
    if (why !== null && verdict !== "ship") {
      skipped.push({ path, why });
      continue;
    }
    const full = join(dir, path);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue; // deleted in the working tree
    }
    if (stat.isSymbolicLink() || modes.get(path) === "120000") {
      const target = stat.isSymbolicLink() ? readlinkSync(full) : readFileSync(full, "utf8");
      checkLink(root, path, target);
      files.push({ path, mode: 0o777, bytes: new Uint8Array(), link: target });
      if (!isTracked.has(path)) shippedUntracked.push(path);
      continue;
    }
    if (!stat.isFile()) continue;
    const bytes = new Uint8Array(readFileSync(full));
    total += bytes.length;
    if (total > MAX_UPLOAD) {
      throw new PushError("BORGO_E8010", `the files of this tree are more than ${MAX_UPLOAD >> 20} MiB: something large is tracked that the box does not need - name it in ${IGNORE_FILE}, or take it out of the repository`);
    }
    const hit = sniffSecret(path, bytes);
    if (hit) secrets.push(hit);
    const executable = modes.has(path) ? modes.get(path) === "100755" : process.platform !== "win32" && (stat.mode & 0o111) !== 0;
    files.push({ path, mode: executable ? 0o755 : 0o644, bytes });
    if (!isTracked.has(path)) shippedUntracked.push(path);
  }
  return { commit, dirty: changed.length > 0 || shippedUntracked.length > 0, changed: [...changed, ...shippedUntracked.map((p) => `?? ${p}`)], files, skipped, untracked, shippedUntracked, secrets };
}

// A link travels as a link, so on the box it names whatever its text names
// there. It is taken only when that is a file of this same tree: a relative
// target that stays under the app's folder - the folder itself, with its
// separator, not one beside it that begins with the same letters - and that
// reaches its file through no other link, which could lead anywhere later.
export function checkLink(root: string, path: string, target: string): void {
  const out = (): never => {
    throw new PushError("BORGO_E8010", `${path} is a link that leads out of the app, or through another link (${target.slice(0, 80)}): on the box it would name a file of the box's - replace it with the file`);
  };
  if (target === "" || target.startsWith("/") || /^[A-Za-z]:/.test(target) || target.includes("\\") || /[\u0000-\u001f]/.test(target) || target.length > 100) out();
  const lands = resolve(root, path, "..", target);
  if (lands !== root && !lands.startsWith(root + sep)) out();
  // every folder on the way from the link, and the target itself: none a link
  const from = resolve(root, path, "..");
  let at = from;
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    at = resolve(at, segment);
    if (segment === "..") continue;
    // only the look is tried: the refusal is thrown outside it, or the catch
    // that is for "nothing there" would take the refusal too
    let found;
    try {
      found = lstatSync(at);
    } catch {
      break; // nothing there: a link to nothing names nothing on the box either
    }
    if (found.isSymbolicLink()) out();
  }
  // and the folders the link itself sits in, from the root down
  let dirAt = root;
  for (const segment of path.split("/").slice(0, -1)) {
    dirAt = join(dirAt, segment);
    let found;
    try {
      found = lstatSync(dirAt);
    } catch {
      break;
    }
    if (found.isSymbolicLink()) out();
  }
}

export const MAX_UPLOAD = 512 * 1024 * 1024;

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export function manifestOf(id: string, tree: Pick<Tree, "commit" | "dirty" | "files">, created: Date): Manifest {
  const files: Record<string, string> = {};
  for (const f of tree.files) files[f.path] = f.link !== undefined ? `link:${f.link}` : sha256(f.bytes);
  return { version: 1, id, commit: tree.commit, dirty: tree.dirty, created: created.toISOString(), files };
}

// a manifest the box sent back: read as what it is, text from another
// machine, and taken only in the shape this command writes
export function readManifest(text: string): Manifest | null {
  if (text.length > 16 * 1024 * 1024) return null;
  try {
    const m = JSON.parse(text) as Manifest;
    if (!m || m.version !== 1 || typeof m.id !== "string" || !RELEASE_ID.test(m.id) || typeof m.commit !== "string" || !m.files || typeof m.files !== "object") return null;
    const files: Record<string, string> = {};
    for (const [path, hash] of Object.entries(m.files)) {
      if (typeof hash !== "string" || !/^(?:[0-9a-f]{64}|link:.{1,100})$/.test(hash) || /[\u0000-\u001f]/.test(path)) return null;
      files[path] = hash;
    }
    return { version: 1, id: m.id, commit: m.commit.slice(0, 64).replace(/[^0-9a-f]/g, ""), dirty: m.dirty === true, created: String(m.created).slice(0, 40), files };
  } catch {
    return null;
  }
}

export type Diff = { added: string[]; changed: string[]; removed: string[]; same: number };

export function diffManifests(from: Manifest | null, to: Manifest): Diff {
  const d: Diff = { added: [], changed: [], removed: [], same: 0 };
  const old = from?.files ?? {};
  for (const [path, hash] of Object.entries(to.files)) {
    if (!Object.hasOwn(old, path)) d.added.push(path);
    else if (old[path] !== hash) d.changed.push(path);
    else d.same++;
  }
  for (const path of Object.keys(old)) if (!Object.hasOwn(to.files, path)) d.removed.push(path);
  return d;
}

// ---- tar -------------------------------------------------------------------

const encoder = new TextEncoder();

// one ustar header: a name longer than 100 bytes is split at a slash into
// the prefix field, and one that does not fit either way is refused
function tarHeader(path: string, size: number, mode: number, mtime: number, link?: string): Uint8Array {
  const raw = encoder.encode(path);
  let name = raw;
  let prefix = new Uint8Array();
  if (raw.length > 100) {
    let at = -1;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 0x2f && i <= 155 && raw.length - i - 1 <= 100) at = i;
    }
    if (at < 0) throw new PushError("BORGO_E8010", `${path} is too long a path for the archive a push sends (100 bytes of name after 155 of folders): shorten it`);
    prefix = raw.slice(0, at);
    name = raw.slice(at + 1);
  }
  const header = new Uint8Array(512);
  const put = (text: string | Uint8Array, at: number, length: number) => {
    const bytes = typeof text === "string" ? encoder.encode(text) : text;
    if (bytes.length > length) throw new PushError("BORGO_E8010", `${path} does not fit the archive a push sends`);
    header.set(bytes, at);
  };
  const octal = (n: number, length: number) => n.toString(8).padStart(length - 1, "0") + "\0";
  put(name, 0, 100);
  put(octal(mode, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(mtime, 12), 136, 12);
  put("        ", 148, 8);
  put(link !== undefined ? "2" : "0", 156, 1);
  if (link !== undefined) put(link, 157, 100);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of header) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return header;
}

// the release as the bytes sent to the box: a gzipped tar of the files
export function packRelease(files: readonly PackedFile[], mtime: Date): Uint8Array {
  const parts: Uint8Array[] = [];
  const seconds = Math.floor(mtime.getTime() / 1000);
  for (const f of files) {
    parts.push(tarHeader(f.path, f.link !== undefined ? 0 : f.bytes.length, f.mode, seconds, f.link));
    if (f.link !== undefined) continue;
    parts.push(f.bytes);
    const pad = (512 - (f.bytes.length % 512)) % 512;
    if (pad) parts.push(new Uint8Array(pad));
  }
  parts.push(new Uint8Array(1024));
  const tar = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    tar.set(p, at);
    at += p.length;
  }
  return Bun.gzipSync(tar);
}

// ---- the plan ----------------------------------------------------------------

export type Target = {
  // the app's folder on the box, or the preview's under it
  path: string;
  project: string;
  // the compose files of a release, from its own folder
  composeFiles: string[];
  preview?: { name: string; port: number; containerPort: number; service: string };
  // the file compose reads its variables from: <path>/.env unless a preview names another
  envFile?: string;
};

const COMPOSE_NAMES = ["docker-compose.yml", "compose.yml", "docker-compose.yaml", "compose.yaml"];
export const PREVIEW_OVERRIDE = ".borgo-deploy/preview.yml";

// the file a preview is started with besides the app's own: its port on
// loopback in place of the app's, and the two settings that keep a copy from
// being taken for the site
export function previewOverride(service: string, port: number, containerPort: number): string {
  return [
    "# written by borgo deploy push --preview: this copy's port, on loopback for a proxy,",
    "# in place of the app's own; kept out of search engines; the hosts of redirects.ts off",
    "services:",
    `  ${service}:`,
    "    ports: !override",
    `      - "127.0.0.1:${port}:${containerPort}"`,
    "    environment:",
    '      BORGO_NOINDEX: "1"',
    '      BORGO_HOSTS: "off"',
    "",
  ].join("\n");
}

export function resolveTarget(o: PushOptions, dir: string, appName: string): Target {
  checkHost(o.host);
  const base = checkRemotePath(o.path ?? `/srv/${projectOf(appName)}`);
  const project = o.project ?? projectOf(basename(base));
  if (!PROJECT.test(project)) refuse(`--project "${project.slice(0, 80)}" is not a compose project name: lower-case letters, digits, dashes and underscores, a letter or a digit first, 63 at most`);
  const compose = COMPOSE_NAMES.find((name) => existsSync(join(dir, name)));
  if (!compose || !existsSync(join(dir, "Dockerfile"))) {
    throw new PushError(
      "BORGO_E8004",
      `the app has no ${compose ? "Dockerfile" : "docker-compose.yml"}: a push builds and starts the app with docker compose on the box. ` +
        "bunx borgo deploy init compose writes the compose file; the Dockerfile is the scaffold's - commit both, and push again",
    );
  }
  const facts = composeFacts(readFileSync(join(dir, compose), "utf8"));
  // a mount beside the compose file is a folder of one release: what the app
  // writes there is gone at the next push, and deleted when the release is
  if (facts.relativeBinds.length > 0 && !o.list && !o.unlock && !o.remove && !o.rollback) {
    throw new PushError(
      "BORGO_E8016",
      `${compose} mounts a folder beside itself for the app to write in, and a push would start every release with that folder empty and delete it with the release:\n` +
        facts.relativeBinds.map((l) => `    ${l}`).join("\n") +
        `\n  give the data a named volume (data:/data, and data: under volumes:) or an absolute path of the box (${base}/data:/data) - a deployment made by hand kept ./data in ${base}/data, which is that path. ` +
        "A mount that is read only (./Caddyfile:/etc/caddy/Caddyfile:ro) is a file of the release and stays as it is",
    );
  }
  if (o.preview === undefined) {
    if (o.previewEnv !== undefined) refuse("--preview-env is the environment file of a --preview");
    return { path: base, project, composeFiles: [compose] };
  }
  if (!PREVIEW.test(o.preview)) refuse(`--preview "${o.preview.slice(0, 80)}" is not a name: lower-case letters, digits and dashes, 31 at most, as pr-42`);
  // the copy's project is the site's with the name after it, whole: cut to
  // fit, two previews - or a preview and the site - could be one project
  const previewProject = `${project}-preview-${o.preview}`;
  if (previewProject.length > 63) {
    refuse(`the compose project of this preview, ${previewProject}, is ${previewProject.length} characters and a project name has 63: give the site a shorter --project, or the preview a shorter name`);
  }
  const path = `${base}/previews/${o.preview}`;
  if (o.remove) return { path, project: previewProject, composeFiles: [compose, PREVIEW_OVERRIDE], preview: { name: o.preview, port: 0, containerPort: 0, service: "" } };
  if (!facts.app) {
    throw new PushError(
      "BORGO_E8004",
      `${compose} has no service with build: and a published port that this command can read, and a preview needs both to give the copy a port of its own: ` +
        "write the service as borgo deploy init compose does, or run the copy by hand as the staging recipe shows",
    );
  }
  const shared = [...facts.opaque, ...facts.shared];
  if (shared.length > 0 && !o.list && !o.unlock && !o.rollback) {
    throw new PushError(
      "BORGO_E8015",
      `a preview is a second copy of ${compose} under another project, and this file names things two copies would have in common - the copy would read and write the site's own:\n` +
        shared.map((l) => `    ${l}`).join("\n") +
        "\n  a volume without name: or external:, and no folder of the box mounted for writing, belong to the project and so to the copy alone. Until the file says that, run the copy by hand as the staging recipe shows",
    );
  }
  if (o.previewPort === undefined) {
    throw new PushError("BORGO_E8003", "a preview listens on a port of its own on the box's loopback, for the proxy in front: name it with --preview-port, as --preview-port 3101");
  }
  if (o.previewPort === facts.app.containerPort) refuse(`--preview-port ${o.previewPort} is the app's own port: the copy needs another`);
  let envFile: string | undefined;
  if (o.previewEnv !== undefined) {
    if (!REMOTE_PATH.test(o.previewEnv) || o.previewEnv.split("/").some((s) => s === "." || s === "..") || o.previewEnv.includes("//") || o.previewEnv.endsWith("/")) {
      refuse(`--preview-env "${o.previewEnv.slice(0, 120)}" is not a file of the box: an absolute path of letters, digits, dots, dashes and underscores, as /srv/my-app/preview.env`);
    }
    envFile = o.previewEnv;
  }
  return { path, project: previewProject, composeFiles: [compose, PREVIEW_OVERRIDE], preview: { name: o.preview, port: o.previewPort, ...facts.app }, envFile };
}

export function releaseId(now: Date, commit: string, dirty: boolean): string {
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `${stamp}-${commit.slice(0, 10)}${dirty ? "-dirty" : ""}`;
}

// ---- the scripts the box runs -----------------------------------------------
// Each is plain sh, with no single quote, and with nothing in it but values
// the patterns above let through. Each says how it ended in a line of its
// own - borgo:<word> - and the command acts on those lines alone: an answer
// without one is a connection that ended, and nothing is concluded from it.
//
// Three rules hold on the box, whatever the command on the other side asks:
//   - the lock is a folder with its owner's token in it, and only a script
//     that carries the token works under it or removes it;
//   - a release is deleted through drop(), which reads current, previous and
//     starting at that moment and leaves alone a release any of them names;
//   - `starting` names a release from before `up` until the pointers are
//     written, so a switch that was cut short is seen, not guessed.

export const LOCK_TOKEN = /^[0-9a-f]{32}$/;

const compose = (t: Target) => `docker compose $E -p ${t.project} ${t.composeFiles.map((f) => `-f ${f}`).join(" ")}`;
const head = (t: Target, token = "") =>
  [
    `P=${t.path}`,
    `R=$P/releases`,
    `L=$P/.deploy-lock`,
    `T=${token}`,
    `F=${t.envFile ?? "$P/.env"}`,
    `E=""`,
    `if [ -f "$F" ]; then E="--env-file $F"; fi`,
    `mine() { [ -n "$T" ] && [ "$(cat "$L/owner" 2>/dev/null || true)" = "$T" ]; }`,
    `unlock() { if mine; then rm -rf "$L"; fi; }`,
    `named() { cat "$P/$1" 2>/dev/null || true; }`,
    `drop() { if [ "$1" = "$(named current)" ] || [ "$1" = "$(named previous)" ] || [ "$1" = "$(named starting)" ]; then echo "borgo:kept=$1"; else rm -rf "$R/$1"; fi; }`,
  ].join("\n");
// a script that works under the lock stops when the lock is not its own
const HELD = `if ! mine; then echo "borgo:lock-lost"; exit 49; fi`;

const STATE = (t: Target) =>
  [
    `echo "borgo:current=$(named current)"`,
    `echo "borgo:previous=$(named previous)"`,
    `echo "borgo:starting=$(named starting)"`,
    `if [ -f "$F" ]; then echo "borgo:env=yes"; else echo "borgo:env=no"; fi`,
    `for f in docker-compose.yml compose.yml docker-compose.yaml compose.yaml Dockerfile package.json; do if [ -f "$P/$f" ]; then echo "borgo:legacy=$f"; fi; done`,
    `if [ -d "$L" ] && ! mine; then echo "borgo:lock=yes"; echo "borgo:lock-since=$(cat "$L/since" 2>/dev/null || true)"; fi`,
    `for d in "$R"/*/; do if [ -d "$d" ]; then echo "borgo:release=$(basename "$d")"; fi; done`,
    // containers of this project that no release of this folder started
    `if [ ! -f "$P/current" ] && command -v docker >/dev/null 2>&1; then echo "borgo:running=$(docker ps -q --filter label=com.docker.compose.project=${t.project} 2>/dev/null | wc -l | tr -d " ")"; fi`,
    `C=$(named current)`,
    `if [ -n "$C" ] && [ -f "$R/$C/.borgo-release.json" ]; then echo "borgo:manifest-begin"; cat "$R/$C/.borgo-release.json"; echo; echo "borgo:manifest-end"; fi`,
    `echo "borgo:state-read"`,
  ].join("\n");

export const scripts = {
  // reads, and changes nothing: what a dry run and --list ask
  state: (t: Target) => [`set -u`, head(t), STATE(t)].join("\n"),
  // the same, after checking the box can do the rest and taking the lock
  prepare: (t: Target, token: string) =>
    [
      `set -u`,
      head(t, token),
      `if ! command -v docker >/dev/null 2>&1; then echo "borgo:no-docker"; exit 41; fi`,
      `V=$(docker compose version --short 2>/dev/null || true)`,
      `if [ -z "$V" ]; then echo "borgo:no-compose"; exit 42; fi`,
      `echo "borgo:compose=$V"`,
      `if ! mkdir -p "$R"; then echo "borgo:no-folder"; exit 47; fi`,
      `if ! mkdir "$L" 2>/dev/null; then echo "borgo:locked"; echo "borgo:lock-since=$(cat "$L/since" 2>/dev/null || true)"; exit 43; fi`,
      `printf "%s\\n" "$T" > "$L/owner"`,
      `date -u +%Y-%m-%dT%H:%M:%SZ > "$L/since"`,
      // an upload that was cut short left its half here: no other upload runs under the lock
      `for d in "$R"/*.part; do if [ -d "$d" ]; then rm -rf "$d"; fi; done`,
      STATE(t),
      `echo "borgo:prepared"`,
    ].join("\n"),
  // the archive on standard input, unpacked beside the releases and moved
  // among them whole: a release folder is complete or is not there
  upload: (t: Target, token: string, id: string) =>
    [
      `set -u`,
      head(t, token),
      HELD,
      `rm -rf "$R/${id}.part"`,
      `if ! mkdir -p "$R/${id}.part" || ! tar -xzf - -C "$R/${id}.part"; then rm -rf "$R/${id}.part"; echo "borgo:upload-failed"; exit 51; fi`,
      `if ! mv "$R/${id}.part" "$R/${id}"; then rm -rf "$R/${id}.part"; echo "borgo:upload-failed"; exit 51; fi`,
      `echo "borgo:uploaded"`,
    ].join("\n"),
  // a preview's environment: the file it was told, which must be there, or a
  // secret of its own made on the box the first time and never sent
  previewEnv: (t: Target, token: string) =>
    [
      `set -u`,
      head(t, token),
      HELD,
      t.envFile !== undefined
        ? `if [ ! -f "$F" ]; then echo "borgo:no-preview-env"; exit 52; fi`
        : `if [ ! -f "$F" ]; then ( umask 077; printf "SESSION_SECRET=%s\\n" "$(head -c 48 /dev/urandom | base64 | tr -d "\\n")" > "$F" ) || { echo "borgo:env-failed"; exit 53; }; echo "borgo:env-made"; fi`,
      `echo "borgo:env-ready"`,
    ].join("\n"),
  build: (t: Target, token: string, id: string) =>
    [`set -u`, head(t, token), HELD, `if ! cd "$R/${id}" || ! ${compose(t)} build; then echo "borgo:build-failed"; exit 50; fi`, `echo "borgo:built"`].join("\n"),
  // start `id`; name it current once it is up; if it does not come up, stop
  // it and start the release that was current again
  switchTo: (t: Target, token: string, id: string, wait: number, rebuild: boolean) =>
    [
      `set -u`,
      head(t, token),
      HELD,
      `OLD=$(named current)`,
      `up() { cd "$R/$1" && ${compose(t)} up -d --remove-orphans --wait --wait-timeout ${wait} $2; }`,
      `point() { printf "%s\\n" "$2" > "$P/$1.tmp" && mv -f "$P/$1.tmp" "$P/$1"; }`,
      `point starting ${id}`,
      `if up ${id} "${rebuild ? "--build" : ""}"; then`,
      `  if [ -n "$OLD" ] && [ "$OLD" != "${id}" ]; then point previous "$OLD"; fi`,
      `  point current ${id}`,
      `  rm -f "$P/starting"`,
      `  echo "borgo:switched"`,
      `  exit 0`,
      `fi`,
      `echo "borgo:not-up"`,
      `if [ -n "$OLD" ] && [ "$OLD" != "${id}" ] && [ -d "$R/$OLD" ]; then`,
      `  if up "$OLD" "--build"; then rm -f "$P/starting"; echo "borgo:rolled-back=$OLD"; exit 44; fi`,
      `  echo "borgo:rollback-failed=$OLD"`,
      `  exit 45`,
      `fi`,
      `if [ -n "$OLD" ]; then echo "borgo:left-as-it-is"; exit 45; fi`,
      `cd "$R/${id}" && ${compose(t)} down --remove-orphans || true`,
      `rm -f "$P/starting"`,
      `echo "borgo:nothing-before"`,
      `exit 46`,
    ].join("\n"),
  // what is no longer kept - each only if nothing names it - and the lock
  finish: (t: Target, token: string, remove: readonly string[]) => [`set -u`, head(t, token), HELD, ...remove.map((id) => `drop ${id}`), `unlock`, `echo "borgo:done"`].join("\n"),
  // the lock given back by the push that holds it, and by no other
  release: (t: Target, token: string) => [`set -u`, head(t, token), `unlock`, `echo "borgo:done"`].join("\n"),
  // --unlock: a person takes away a lock whoever left it
  unlock: (t: Target) => [`set -u`, head(t), `if [ -d "$L" ]; then echo "borgo:lock-since=$(cat "$L/since" 2>/dev/null || true)"; rm -rf "$L"; echo "borgo:unlocked"; else echo "borgo:no-lock"; fi`].join("\n"),
  // a preview taken away: its containers, the volumes its project made, its
  // folder. Never `down -v`, which removes what the compose file names
  // whoever made it: only the volumes that carry this project's label
  removePreview: (t: Target) =>
    [
      `set -u`,
      head(t),
      `if ! docker compose -p ${t.project} down --remove-orphans; then echo "borgo:down-failed"; exit 48; fi`,
      `for v in $(docker volume ls -q --filter label=com.docker.compose.project=${t.project}); do docker volume rm "$v" || echo "borgo:volume-kept=$v"; done`,
      `cd / && rm -rf "$P"`,
      `echo "borgo:removed"`,
    ].join("\n"),
};

export type RemoteState = {
  current: string;
  previous: string;
  // a switch to this release began and its end was never written
  starting: string;
  env: boolean;
  // files of a tree copied by hand, in the folder itself
  legacy: string[];
  // containers of the project, counted only where no release is current
  running: number;
  locked: boolean;
  lockSince: string;
  releases: string[];
  manifest: Manifest | null;
  composeVersion: string;
};

// what the box said of itself: every value is text from another machine,
// and is taken only if it has the shape this command writes
export function readState(stdout: string): RemoteState {
  const s: RemoteState = { current: "", previous: "", starting: "", env: false, legacy: [], running: 0, locked: false, lockSince: "", releases: [], manifest: null, composeVersion: "" };
  const lines = stdout.replace(/\r/g, "").split("\n");
  const begin = lines.indexOf("borgo:manifest-begin");
  const end = lines.indexOf("borgo:manifest-end");
  if (begin >= 0 && end > begin) s.manifest = readManifest(lines.slice(begin + 1, end).join("\n"));
  for (const [i, line] of lines.entries()) {
    if (begin >= 0 && i > begin && i < end) continue;
    const m = /^borgo:([a-z-]+)=(.*)$/.exec(line);
    if (!m) continue;
    const [, key, value] = m as unknown as [string, string, string];
    if (key === "current" && RELEASE_ID.test(value)) s.current = value;
    if (key === "previous" && RELEASE_ID.test(value)) s.previous = value;
    if (key === "starting" && RELEASE_ID.test(value)) s.starting = value;
    if (key === "env") s.env = value === "yes";
    if (key === "legacy" && /^[A-Za-z.-]{1,30}$/.test(value)) s.legacy.push(value);
    if (key === "running" && /^[0-9]{1,6}$/.test(value)) s.running = Number(value);
    if (key === "lock") s.locked = value === "yes";
    if (key === "lock-since" && /^[0-9TZ:-]{1,24}$/.test(value)) s.lockSince = value;
    if (key === "release" && RELEASE_ID.test(value)) s.releases.push(value);
    if (key === "compose") s.composeVersion = /^v?([0-9]{1,4}\.[0-9]{1,4}(?:\.[0-9]{1,4})?)/.exec(value)?.[1] ?? "";
  }
  s.releases.sort();
  return s;
}

// the releases a push takes away after it: the oldest past keep, and never
// the one that runs or the one it would go back to. The box checks each
// again when it deletes
export function prunable(state: Pick<RemoteState, "releases">, keepIds: readonly string[], keep: number): string[] {
  const kept = new Set(keepIds.filter(Boolean));
  const others = state.releases.filter((id) => !kept.has(id));
  const room = Math.max(0, keep - kept.size);
  return others.slice(0, Math.max(0, others.length - room));
}

const olderThan = (version: string, major: number, minor: number): boolean => {
  const [a, b] = version.split(".").map(Number) as [number, number];
  return a < major || (a === major && b < minor);
};

// ---- the command -------------------------------------------------------------

export type PushDeps = {
  dir?: string;
  transport?: Transport;
  log?: (line: string) => void;
  now?: () => Date;
  appName?: string;
  // the lock's owner: 32 hex digits, made here for each run
  token?: string;
};

const tailOf = (r: RemoteResult): string =>
  (r.stderr.trim() || r.stdout.trim())
    .split("\n")
    .filter((l) => !l.startsWith("borgo:"))
    .slice(-6)
    .join("\n")
    .slice(0, 1200) || "it said nothing";

const said = (r: RemoteResult, word: string): boolean => r.stdout.replace(/\r/g, "").split("\n").some((l) => l === `borgo:${word}` || l.startsWith(`borgo:${word}=`));

// The answer of a script that ended without saying how: the connection
// dropped, ssh was killed, or the box cut the session. What the step left is
// not known, so nothing is concluded and nothing is undone: no release is
// deleted, and the lock stays for a person to take away.
function cutShort(step: string, host: string, r: RemoteResult): PushError {
  return new PushError(
    "BORGO_E8013",
    `the connection to ${host} ended during ${step} (${r.killed ? "the step was stopped here after its time limit" : `ssh exit ${r.code}`}), and what the step left on the box is not known. ` +
      `Nothing was deleted or undone for it, and the lock is left in place so no other push builds on a state nobody has looked at. ` +
      `borgo deploy push ${host} --list shows the releases, which is current and whether a switch was cut short; when no push is running, --unlock removes the lock, ` +
      `and a new push or --rollback then puts the box in a state that is known.\n${tailOf(r)}`,
  );
}

function refusedByBox(step: string, host: string, r: RemoteResult): PushError {
  if (said(r, "no-docker") || said(r, "no-compose")) {
    return new PushError("BORGO_E8007", `${host} has no ${said(r, "no-docker") ? "docker" : "docker compose"}: a push builds and starts the app with it. Install Docker Engine with the compose plugin on the box, and push again`);
  }
  if (said(r, "locked")) {
    const since = readState(r.stdout).lockSince;
    return new PushError(
      "BORGO_E8008",
      `another push to ${host} is running, or one ended without finishing: its lock${since ? `, taken ${since},` : ""} is still there and nothing was changed. ` +
        `A lock is never taken over by itself. If nobody else is pushing, borgo deploy push ${host} --list shows what the box holds and --unlock removes the lock`,
    );
  }
  if (said(r, "lock-lost")) {
    return new PushError(
      "BORGO_E8018",
      `the lock of this push on ${host} was removed while it ran - an --unlock from elsewhere - and it stopped at ${step} without touching anything more. Nothing was deleted. borgo deploy push ${host} --list shows what the box holds`,
    );
  }
  return new PushError("BORGO_E8012", `${step} failed on ${host} (exit ${r.code}), and nothing that runs there was changed: ${tailOf(r)}`);
}

export async function deployPush(o: PushOptions, deps: PushDeps = {}): Promise<number> {
  const dir = deps.dir ?? ".";
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = (deps.now ?? (() => new Date()))();
  const token = deps.token ?? randomBytes(16).toString("hex");
  if (!LOCK_TOKEN.test(token)) throw new Error("a lock token is 32 hex digits");
  let appName = deps.appName ?? "borgo-app";
  if (deps.appName === undefined) {
    try {
      appName = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name ?? appName;
    } catch {}
  }
  const target = resolveTarget(o, dir, appName);
  const run = deps.transport ?? sshTransport(o);
  const where = `${o.host}:${target.path}`;
  const relay = (line: string) => !line.startsWith("borgo:") && log(`    ${line}`);
  if (o.acceptNewHostKey) log(`  ! --accept-new-host-key: a key ${o.host} presents for the first time is taken on trust, and kept`);

  // a script that only reads, or that is the first to speak to the box: ssh
  // that never got there is a refusal of its own, and nothing was touched
  const first = async (step: string, script: string, done: string, onLine?: (line: string) => void): Promise<RemoteResult> => {
    const r = await run(script, undefined, onLine);
    if (r.code === 0 && said(r, done)) return r;
    if (!r.stdout.includes("borgo:")) {
      const ssh = sshFailure(o.host, r);
      if (ssh) throw ssh;
    }
    if (said(r, "no-docker") || said(r, "no-compose") || said(r, "locked") || said(r, "no-folder") || said(r, "down-failed")) throw refusedByBox(step, o.host, r);
    if (r.code === 255 || r.killed) throw cutShort(step, o.host, r);
    throw refusedByBox(step, o.host, r);
  };
  // the lock given back: by its owner's token, so never another push's
  const release = async (): Promise<void> => {
    await run(scripts.release(target, token)).catch(() => {});
  };
  const noteState = (s: RemoteState) => {
    if (s.starting && s.starting !== s.current) {
      log(`  ! a switch to ${s.starting} was cut short: the containers may be that release's, while current says ${s.current || "nothing"}. A push or --rollback starts one release and writes the pointers again`);
    }
    if (s.locked) log(`  ! a push holds the lock${s.lockSince ? `, since ${s.lockSince}` : ""}: if none is running, --unlock removes it`);
  };

  if (o.unlock) {
    const r = await first("removing the lock", scripts.unlock(target), "unlocked").catch((error) => {
      if (error instanceof PushError && error.code === "BORGO_E8012") return null;
      throw error;
    });
    log(r ? `  the lock of ${where}${readState(r.stdout).lockSince ? `, taken ${readState(r.stdout).lockSince},` : ""} is removed` : `  ${where} has no lock`);
    return 0;
  }

  if (o.list) {
    const s = readState((await first("reading the box", scripts.state(target), "state-read")).stdout);
    log(`  ${where}${target.preview ? `  (preview ${target.preview.name})` : ""}`);
    if (s.releases.length === 0) log("  no release yet");
    for (const id of s.releases) {
      const notes = [id === s.current ? "current" : "", id === s.previous ? "previous" : "", id === s.starting && id !== s.current ? "a switch to it was cut short" : ""].filter(Boolean);
      log(`  ${id === s.current ? "*" : " "} ${id}${notes.length ? `  ${notes.join(", ")}` : ""}`);
    }
    noteState(s);
    return 0;
  }

  if (o.remove) {
    if (o.dryRun) {
      log(`  would stop preview ${target.preview!.name} on ${o.host}, remove the volumes its project ${target.project} made, and remove ${target.path}`);
      return 0;
    }
    const r = await first("removing the preview", scripts.removePreview(target), "removed", relay);
    for (const line of r.stdout.split("\n")) {
      const kept = /^borgo:volume-kept=([A-Za-z0-9_.-]{1,200})$/.exec(line.trim());
      if (kept) log(`  ! volume ${kept[1]} could not be removed`);
    }
    log(`  preview ${target.preview!.name} is gone from ${o.host}: its containers, the volumes of project ${target.project} and ${target.path}`);
    return 0;
  }

  if (o.rollback) {
    const s = readState((await first("reading the box", scripts.state(target), "state-read")).stdout);
    if (o.to !== undefined && !RELEASE_ID.test(o.to)) refuse(`--to "${o.to.slice(0, 80)}" is not a release: --list shows them`);
    // after a switch that was cut short, going back is starting again the
    // release the pointer still names
    const interrupted = s.starting !== "" && s.starting !== s.current && s.current !== "";
    const to = o.to ?? (interrupted ? s.current : s.previous);
    if (!to || !s.releases.includes(to) || (to === s.current && !interrupted)) {
      throw new PushError("BORGO_E8011", `${where} has no ${o.to ? `release ${o.to} other than the one that runs` : "release before the one that runs"} to go back to: borgo deploy push ${o.host} --list shows what is kept`);
    }
    noteState(s);
    if (o.dryRun) {
      log(`  would go back on ${where}: ${interrupted ? s.starting : s.current || "nothing"} -> ${to}`);
      log(`  would run, in ${target.path}/releases/${to}: docker compose -p ${target.project} up -d --build --remove-orphans --wait`);
      return 0;
    }
    await first("preparing the box", scripts.prepare(target, token), "prepared");
    const r = await run(scripts.switchTo(target, token, to, o.wait, true), undefined, relay);
    if (r.code === 0 && said(r, "switched")) {
      await release();
      log(`  ${where} runs ${to} again${s.current && s.current !== to ? `; ${s.current} is kept, and is what --rollback goes to next` : ""}`);
      return 0;
    }
    if (said(r, "lock-lost")) throw refusedByBox("the switch", o.host, r);
    if (r.code !== 255 && !r.killed && (said(r, "rolled-back") || said(r, "rollback-failed") || said(r, "left-as-it-is") || said(r, "nothing-before"))) {
      await release();
      throw startFailure(o.host, to, r);
    }
    throw cutShort(`the switch to ${to}`, o.host, r);
  }

  // a push
  const tree = readTree(dir, { includeUntracked: o.includeUntracked });
  if (tree.dirty && !o.allowDirty) {
    throw new PushError(
      "BORGO_E8002",
      `the tree has changes that are not committed, and nothing was pushed:\n${tree.changed.slice(0, 12).map((l) => `    ${l}`).join("\n")}${tree.changed.length > 12 ? `\n    and ${tree.changed.length - 12} more` : ""}\n` +
        "  commit or stash them, so that what runs on the box is a commit - or pass --allow-dirty to push the files as they are now, marked -dirty",
    );
  }
  const secretsFound = () =>
    new PushError(
      "BORGO_E8014",
      `files of the tree hold what reads as a secret, and nothing was pushed:\n${tree.secrets.slice(0, 12).map((h) => `    ${h.path}:${h.line}  ${h.kind}`).join("\n")}${tree.secrets.length > 12 ? `\n    and ${tree.secrets.length - 12} more` : ""}\n` +
        "  a secret in the tree would be in every release folder and in the image's build context. Take it out of the file and into the box's .env; a file that only looks like one (a test fixture, a page of docs) is named in .borgodeployignore to stay here, or the whole check is passed over with --allow-secrets-in-tree",
    );
  if (tree.secrets.length > 0 && !o.allowSecretsInTree && !o.dryRun) throw secretsFound();
  const id = releaseId(now, tree.commit, tree.dirty);
  const files: PackedFile[] = [...tree.files];
  if (target.preview) {
    files.push({ path: PREVIEW_OVERRIDE, mode: 0o644, bytes: encoder.encode(previewOverride(target.preview.service, target.preview.port, target.preview.containerPort)) });
  }
  const manifest = manifestOf(id, { ...tree, files }, now);
  files.push({ path: ".borgo-release.json", mode: 0o644, bytes: encoder.encode(`${JSON.stringify(manifest, null, 1)}\n`) });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const bytes = files.reduce((n, f) => n + f.bytes.length, 0);

  const describe = (s: RemoteState) => {
    const d = diffManifests(s.manifest, manifest);
    log(`  ${where}${target.preview ? `  (preview ${target.preview.name}, 127.0.0.1:${target.preview.port})` : ""}`);
    log(`  release ${id}  ${s.current ? `after ${s.current}` : "the first here"}`);
    log(`  ${files.length} files, ${(bytes / 1024).toFixed(0)} KiB: ${d.added.length} new, ${d.changed.length} changed, ${d.removed.length} gone, ${d.same} as they were`);
    return d;
  };
  // what does not travel, and what travels that git does not know, by name
  const describeTree = () => {
    for (const { path, why } of tree.skipped) log(`  never uploaded: ${path}  (${why})`);
    for (const path of tree.shippedUntracked) log(`  ! uploaded though git does not track it (--include-untracked): ${path}`);
    if (tree.untracked.length > 0 && !o.includeUntracked) {
      for (const path of tree.untracked.slice(0, 20)) log(`  not uploaded, git does not track it: ${path}`);
      if (tree.untracked.length > 20) log(`  and ${tree.untracked.length - 20} more that git does not track`);
      log(`  a push uploads tracked files: git add what the app needs, or pass --include-untracked`);
    }
    if (tree.dirty) log(`  ! pushed with uncommitted changes: ${tree.changed.length} path${tree.changed.length === 1 ? "" : "s"}`);
  };
  // a folder that already holds a deployment nobody pushed: taken over only when told
  const adoption = (s: RemoteState): string | null => {
    if (s.current || s.releases.length > 0 || (s.legacy.length === 0 && s.running === 0)) return null;
    return (
      `${where} already holds a deployment this command did not make: ` +
      [s.legacy.length > 0 ? `${s.legacy.join(", ")} in the folder itself` : "", s.running > 0 ? `${s.running} running container${s.running === 1 ? "" : "s"} of compose project ${target.project}` : ""].filter(Boolean).join(", and ") +
      `. A push under this project replaces those containers with its own and keeps the project's named volumes; what the old tree kept in folders beside its compose file stays in ${target.path}, where an absolute path in the compose file reaches it`
    );
  };
  const describeEnv = (s: RemoteState) => {
    if (target.preview) {
      if (target.envFile) {
        log(`  the copy's environment is ${target.envFile} on the box, as --preview-env says${target.envFile === `${target.path.replace(/\/previews\/[^/]+$/, "")}/.env` ? " - ! that is the site's own file: the copy has the site's secrets, and its database if the file names one" : ""}`);
      } else {
        log(`  the copy's environment is ${target.path}/.env alone - a SESSION_SECRET of its own, made on the box - and nothing of the site's .env: what else it needs is written there, or given with --preview-env <file on the box>`);
      }
    } else if (!s.env) {
      log(`  ! ${target.path}/.env is not on the box: a compose file that requires a secret from it stops at the build. Copy it once: scp .env ${o.host}:${target.path}/.env`);
    }
  };

  if (o.dryRun) {
    const s = readState((await first("reading the box", scripts.state(target), "state-read")).stdout);
    const d = describe(s);
    for (const path of d.added) log(`    + ${path}`);
    for (const path of d.changed) log(`    ~ ${path}`);
    for (const path of d.removed) log(`    - ${path}`);
    describeTree();
    for (const hit of tree.secrets) log(`  ! reads as a secret: ${hit.path}:${hit.line}  ${hit.kind}`);
    if (tree.secrets.length > 0 && !o.allowSecretsInTree) log(`  ! a push would be refused for ${tree.secrets.length === 1 ? "it" : "them"} [BORGO_E8014]`);
    log(`  on the box, in order:`);
    log(`    unpack into ${target.path}/releases/${id}`);
    const env = target.envFile ?? `${target.path}/.env`;
    if (target.preview && !target.envFile && !s.env) log(`    make ${env} with a SESSION_SECRET of the copy's own`);
    const withEnv = s.env || target.preview ? ` --env-file ${env}` : "";
    log(`    docker compose${withEnv} -p ${target.project} ${target.composeFiles.map((f) => `-f ${f}`).join(" ")} build`);
    log(`    docker compose${withEnv} -p ${target.project} ${target.composeFiles.map((f) => `-f ${f}`).join(" ")} up -d --remove-orphans --wait --wait-timeout ${o.wait}`);
    log(`    ${target.path}/current: ${s.current || "(none)"} -> ${id}${s.current ? `; previous: ${s.current}` : ""}`);
    const gone = prunable(s, [id, s.current], o.keep);
    for (const old of gone) log(`    remove release ${old}`);
    describeEnv(s);
    const adopt = adoption(s);
    if (adopt) log(`  ! ${adopt}. ${o.adopt ? "--adopt: this push would take it over" : "A push would be refused without --adopt [BORGO_E8017]"}`);
    noteState(s);
    if (s.locked) log(`  ! this push would be refused until the lock is gone [BORGO_E8008]`);
    log(`  nothing was changed: this was a dry run`);
    return 0;
  }

  const s = readState((await first("preparing the box", scripts.prepare(target, token), "prepared")).stdout);
  // from here the lock is this push's. A step that ends by its own word is
  // acted on; one that ends without a word (cutShort) leaves everything
  try {
    if (target.preview && olderThan(s.composeVersion || "0.0", 2, 24)) {
      throw new PushError("BORGO_E8007", `docker compose on ${o.host} is ${s.composeVersion || "of a version it does not say"}, and a preview needs 2.24 or later to give the copy its own port: update the compose plugin`);
    }
    const adopt = adoption(s);
    if (adopt && !o.adopt) {
      throw new PushError("BORGO_E8017", `${adopt}. Nothing was pushed. Look at it - docker compose -p ${target.project} ps on the box, and --dry-run here - and push again with --adopt to take it over`);
    }
    if (adopt) log(`  ! --adopt: ${adopt}`);
    describe(s);
    describeTree();
    noteState(s);
  } catch (error) {
    await release();
    throw error;
  }
  const step = async (name: string, script: string, done: string, failed: string[], stdin?: Uint8Array, onLine?: (line: string) => void): Promise<RemoteResult | { failure: RemoteResult }> => {
    const r = await run(script, stdin, onLine);
    if (r.code === 0 && said(r, done)) return r;
    if (said(r, "lock-lost")) throw refusedByBox(name, o.host, r);
    if (r.code !== 255 && !r.killed && failed.some((word) => said(r, word))) return { failure: r };
    throw cutShort(name, o.host, r);
  };
  // the new release taken away again after a step said it failed - the box
  // keeps it all the same if a pointer names it - and the lock given back
  const undo = async (): Promise<void> => {
    await run(scripts.finish(target, token, [id])).catch(() => {});
  };

  const up = await step("the upload", scripts.upload(target, token, id), "uploaded", ["upload-failed"], packRelease(files, now));
  if ("failure" in up) {
    await release();
    throw refusedByBox("the upload", o.host, up.failure);
  }
  if (target.preview) {
    const env = await step("the preview's environment", scripts.previewEnv(target, token), "env-ready", ["no-preview-env", "env-failed"]);
    if ("failure" in env) {
      await undo();
      if (said(env.failure, "no-preview-env")) {
        throw new PushError("BORGO_E8015", `--preview-env ${target.envFile} is not a file on ${o.host}, and nothing was started: write the copy's environment there first - its own database, its own keys`);
      }
      throw refusedByBox("making the preview's .env", o.host, env.failure);
    }
    if (said(env, "env-made")) log(`  the copy has a SESSION_SECRET of its own, made on the box in ${target.path}/.env`);
  }
  describeEnv(s);
  log(`  building on ${o.host}`);
  const built = await step("the build", scripts.build(target, token, id), "built", ["build-failed"], undefined, relay);
  if ("failure" in built) {
    // nothing that runs was touched: the release is taken away again
    await undo();
    throw refusedByBox("the build", o.host, built.failure);
  }
  log(`  starting ${id}`);
  const started = await step(`the start of ${id}`, scripts.switchTo(target, token, id, o.wait, false), "switched", ["rolled-back", "rollback-failed", "left-as-it-is", "nothing-before"], undefined, relay);
  if ("failure" in started) {
    await undo();
    throw startFailure(o.host, id, started.failure);
  }
  const gone = prunable({ releases: [...s.releases, id].sort() }, [id, s.current], o.keep);
  const done = await run(scripts.finish(target, token, gone));
  if (done.code !== 0 || !said(done, "done")) {
    log(`  ! ${id} runs, but the tidying after it did not finish (${tailOf(done).split("\n").pop()}): old releases or the lock may be left - --list shows, --unlock removes the lock`);
  }
  log(`  ${where} runs ${id}${s.current ? `; ${s.current} is kept for --rollback` : ""}`);
  return 0;
}

function startFailure(host: string, id: string, r: RemoteResult): PushError {
  const tail = tailOf(r);
  const back = /^borgo:rolled-back=(.+)$/m.exec(r.stdout.replace(/\r/g, ""))?.[1];
  if (back && RELEASE_ID.test(back)) {
    return new PushError("BORGO_E8009", `${id} did not come up healthy on ${host}, so it was stopped and ${back} started again: the site runs what it ran before.\n${tail}`);
  }
  if (said(r, "rollback-failed") || said(r, "left-as-it-is")) {
    return new PushError(
      "BORGO_E8009",
      `${id} did not come up healthy on ${host}, and the release before it did not start again either: the site may be down. On the box: docker compose ps and docker compose logs in the release folder say why; ` +
        `borgo deploy push ${host} --rollback tries the release current names once more.\n${tail}`,
    );
  }
  return new PushError("BORGO_E8009", `${id} did not come up healthy on ${host}, and there was no release before it to start again: it was stopped.\n${tail}`);
}

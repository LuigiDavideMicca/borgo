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
//   - it uploads the files git lists in the app's folder - never one git
//     ignores, never a .env - and refuses a tree with uncommitted changes
//     unless told, so what is on the box is a commit;
//   - every value that reaches a remote command line is held to a pattern
//     with no character a shell reads, checked before a connection is made;
//   - the new release is built before anything running is touched, started
//     with docker's own wait for health, and named current only once it is
//     up; one that does not come up is stopped and the one before it started
//     again.
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const PUSH_USAGE =
  "borgo deploy push <host> [--path /srv/<app>] [--dry-run] [--allow-dirty] [--rollback [--to <release>]] [--list]\n" +
  "         [--preview <name> --preview-port <port> [--remove]] [--keep <n>] [--wait <seconds>] [--project <name>]\n" +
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
  };
  const valued = ["--path", "--project", "--port", "--identity", "--preview", "--preview-port", "--to", "--keep", "--wait"];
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
  return { ok: true, options: o };
}

// ---- ssh ---------------------------------------------------------------

export type RemoteResult = { code: number; stdout: string; stderr: string };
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

export function sshTransport(
  o: Pick<PushOptions, "host" | "port" | "identity" | "acceptNewHostKey">,
  ssh: readonly string[] = ["ssh"],
  timeoutMs = 45 * 60_000,
  // the environment ssh is started in: this process's own, where its agent is named
  env: Record<string, string | undefined> = process.env,
): Transport {
  return async (script, stdin, onLine) => {
    const proc = Bun.spawn([...ssh, ...sshArgv(o, remoteCommand(script))], {
      stdin: stdin ? new Blob([stdin as BlobPart]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env,
    });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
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
      return { code, stdout, stderr };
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

// a file that holds secrets by its name: never uploaded, whatever git says of it
export const isSecretFile = (path: string): boolean => {
  const name = path.split("/").pop()!.toLowerCase();
  if (/^\.env(\..+)?$/.test(name)) return !/^\.env\.(example|sample|template|dist)$/.test(name);
  return /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) || /\.(pem|key|p12|pfx)$/.test(name);
};

function git(dir: string, args: string[]): { ok: boolean; out: string } {
  const run = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  return { ok: run.exitCode === 0, out: run.stdout.toString() };
}

export type Tree = { commit: string; dirty: boolean; changed: string[]; files: PackedFile[]; skipped: string[] };

// the app's tree as git lists it: tracked files and new ones it does not
// ignore, as they are on disk now
export function readTree(dir: string): Tree {
  if (!git(dir, ["rev-parse", "--is-inside-work-tree"]).out.trim().startsWith("true")) {
    throw new PushError(
      "BORGO_E8001",
      "this folder is not in a git repository. borgo deploy push uploads the files git lists, so that what runs on the box is a commit and what git ignores - node_modules, .env, the build - stays here: git init, commit, and push again",
    );
  }
  const head = git(dir, ["rev-parse", "HEAD"]);
  if (!head.ok) throw new PushError("BORGO_E8001", "the repository has no commit yet: commit the app, and push again");
  const commit = head.out.trim();
  const changed = git(dir, ["status", "--porcelain", "--", "."])
    .out.split("\n")
    .filter((line) => line.trim() !== "");
  const listed = git(dir, ["ls-files", "-z", "-c", "-o", "--exclude-standard", "--", "."]);
  if (!listed.ok) throw new PushError("BORGO_E8001", "git could not list the files of this folder");
  const modes = new Map<string, string>();
  for (const line of git(dir, ["ls-files", "-z", "-s", "--", "."]).out.split("\0")) {
    const m = /^(\d{6}) [0-9a-f]+ \d\t(.*)$/s.exec(line);
    if (m) modes.set(m[2]!, m[1]!);
  }
  const files: PackedFile[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const path of [...new Set(listed.out.split("\0"))].filter(Boolean).sort()) {
    if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path) || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
      throw new PushError("BORGO_E8010", `${JSON.stringify(path)} is not a path this push uploads: no backslash, no control character, no . or .. segment - rename the file`);
    }
    if (isSecretFile(path)) {
      skipped.push(path);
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
      const lands = resolve(dir, path, "..", target);
      if (target.startsWith("/") || /^[A-Za-z]:/.test(target) || target.includes("\\") || /[\u0000-\u001f]/.test(target) || target.length > 100 || !lands.startsWith(resolve(dir))) {
        throw new PushError("BORGO_E8010", `${path} is a link that leads out of the app (${target.slice(0, 80)}): on the box it would name a file of the box's - replace it with the file`);
      }
      files.push({ path, mode: 0o777, bytes: new Uint8Array(), link: target });
      continue;
    }
    if (!stat.isFile()) continue;
    const bytes = new Uint8Array(readFileSync(full));
    total += bytes.length;
    if (total > MAX_UPLOAD) {
      throw new PushError("BORGO_E8010", `the files git lists here are more than ${MAX_UPLOAD >> 20} MiB: something large is not in .gitignore - git ls-files -co --exclude-standard shows what a push uploads`);
    }
    const executable = modes.has(path) ? modes.get(path) === "100755" : process.platform !== "win32" && (stat.mode & 0o111) !== 0;
    files.push({ path, mode: executable ? 0o755 : 0o644, bytes });
  }
  return { commit, dirty: changed.length > 0, changed, files, skipped };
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

// the service of the compose file that is the app, and the port it listens
// on in its container: the one with `build:`, read without a yaml parser
// from the file `borgo deploy init compose` writes and files shaped like it
export function composeService(text: string): { service: string; containerPort: number } | null {
  const lines = text.replace(/\r/g, "").split("\n");
  const start = lines.findIndex((l) => /^services:\s*$/.test(l));
  if (start < 0) return null;
  let service: string | null = null;
  let found: { service: string; containerPort: number | null } | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !line.startsWith("#")) break;
    const head = /^ {2}([A-Za-z0-9][A-Za-z0-9_.-]*):\s*$/.exec(line);
    if (head) {
      if (found) break;
      service = head[1]!;
      continue;
    }
    if (!service) continue;
    if (/^ {4}build:/.test(line)) found = { service, containerPort: null };
    const port = /^\s+-\s*["']?(?:[0-9.]+:)?(?:[0-9]+:)?([0-9]{1,5})(?:\/tcp)?["']?\s*$/.exec(line);
    if (port && found && found.containerPort === null) found.containerPort = Number(port[1]);
  }
  return found && found.containerPort ? { service: found.service, containerPort: found.containerPort } : null;
}

export function resolveTarget(o: PushOptions, dir: string, appName: string): Target {
  checkHost(o.host);
  const base = checkRemotePath(o.path ?? `/srv/${projectOf(appName)}`);
  const project = o.project ?? projectOf(basename(base));
  if (!PROJECT.test(project)) refuse(`--project "${project.slice(0, 80)}" is not a compose project name: lower-case letters, digits, dashes and underscores, a letter or a digit first`);
  const compose = COMPOSE_NAMES.find((name) => existsSync(join(dir, name)));
  if (!compose || !existsSync(join(dir, "Dockerfile"))) {
    throw new PushError(
      "BORGO_E8004",
      `the app has no ${compose ? "Dockerfile" : "docker-compose.yml"}: a push builds and starts the app with docker compose on the box. ` +
        "bunx borgo deploy init compose writes the compose file; the Dockerfile is the scaffold's - commit both, and push again",
    );
  }
  if (o.preview === undefined) return { path: base, project, composeFiles: [compose] };
  if (!PREVIEW.test(o.preview)) refuse(`--preview "${o.preview.slice(0, 80)}" is not a name: lower-case letters, digits and dashes, 31 at most, as pr-42`);
  const found = composeService(readFileSync(join(dir, compose), "utf8"));
  if (!found) {
    throw new PushError(
      "BORGO_E8004",
      `${compose} has no service with build: and a published port that this command can read, and a preview needs both to give the copy a port of its own: ` +
        "write the service as borgo deploy init compose does, or run the copy by hand as the staging recipe shows",
    );
  }
  if (o.remove) return { path: `${base}/previews/${o.preview}`, project: `${project}-preview-${o.preview}`.slice(0, 63), composeFiles: [compose, PREVIEW_OVERRIDE], preview: { name: o.preview, port: 0, ...found } };
  if (o.previewPort === undefined) {
    throw new PushError("BORGO_E8003", "a preview listens on a port of its own on the box's loopback, for the proxy in front: name it with --preview-port, as --preview-port 3101");
  }
  if (o.previewPort === found.containerPort) refuse(`--preview-port ${o.previewPort} is the app's own port: the copy needs another`);
  return {
    path: `${base}/previews/${o.preview}`,
    project: `${project}-preview-${o.preview}`.slice(0, 63),
    composeFiles: [compose, PREVIEW_OVERRIDE],
    preview: { name: o.preview, port: o.previewPort, ...found },
  };
}

export function releaseId(now: Date, commit: string, dirty: boolean): string {
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `${stamp}-${commit.slice(0, 10)}${dirty ? "-dirty" : ""}`;
}

// ---- the scripts the box runs -----------------------------------------------
// Each is plain sh, with no single quote, and with nothing in it but values
// the patterns above let through.

const compose = (t: Target) => `docker compose $E -p ${t.project} ${t.composeFiles.map((f) => `-f ${f}`).join(" ")}`;
const head = (t: Target) => [`P=${t.path}`, `R=$P/releases`, `E=""`, `if [ -f "$P/.env" ]; then E="--env-file $P/.env"; fi`].join("\n");

const STATE = [
  `echo "borgo:current=$(cat "$P/current" 2>/dev/null || true)"`,
  `echo "borgo:previous=$(cat "$P/previous" 2>/dev/null || true)"`,
  `if [ -f "$P/.env" ]; then echo "borgo:env=yes"; else echo "borgo:env=no"; fi`,
  `if [ -f "$P/docker-compose.yml" ] || [ -f "$P/package.json" ]; then echo "borgo:legacy=yes"; fi`,
  `if [ -d "$P/.deploy-lock" ]; then echo "borgo:lock=yes"; fi`,
  `for d in "$R"/*/; do if [ -d "$d" ]; then echo "borgo:release=$(basename "$d")"; fi; done`,
  `C=$(cat "$P/current" 2>/dev/null || true)`,
  `if [ -n "$C" ] && [ -f "$R/$C/.borgo-release.json" ]; then echo "borgo:manifest-begin"; cat "$R/$C/.borgo-release.json"; echo; echo "borgo:manifest-end"; fi`,
].join("\n");

export const scripts = {
  // reads, and changes nothing: what a dry run and --list ask
  state: (t: Target) => [`set -u`, head(t), STATE].join("\n"),
  // the same, after checking the box can do the rest and taking the lock
  prepare: (t: Target) =>
    [
      `set -u`,
      head(t),
      `if ! command -v docker >/dev/null 2>&1; then echo "borgo:no-docker"; exit 41; fi`,
      `V=$(docker compose version --short 2>/dev/null || true)`,
      `if [ -z "$V" ]; then echo "borgo:no-compose"; exit 42; fi`,
      `echo "borgo:compose=$V"`,
      `mkdir -p "$R" || exit 47`,
      `if ! mkdir "$P/.deploy-lock" 2>/dev/null; then echo "borgo:locked"; exit 43; fi`,
      STATE,
    ].join("\n"),
  // the archive on standard input, unpacked beside the releases and moved
  // among them whole: a release folder is complete or is not there
  upload: (t: Target, id: string) =>
    [`set -eu`, head(t), `rm -rf "$R/${id}.part"`, `mkdir -p "$R/${id}.part"`, `tar -xzf - -C "$R/${id}.part"`, `mv "$R/${id}.part" "$R/${id}"`, `echo "borgo:uploaded"`].join("\n"),
  // a preview's own secret, made on the box the first time and never sent
  previewEnv: (t: Target) =>
    [
      `set -eu`,
      head(t),
      `if [ ! -f "$P/.env" ]; then ( umask 077; printf "SESSION_SECRET=%s\\n" "$(head -c 48 /dev/urandom | base64 | tr -d "\\n")" > "$P/.env" ); echo "borgo:env-made"; fi`,
    ].join("\n"),
  build: (t: Target, id: string) => [`set -eu`, head(t), `cd "$R/${id}"`, `${compose(t)} build`, `echo "borgo:built"`].join("\n"),
  // start `id`; name it current once it is up; if it does not come up, stop
  // it and start the release that was current again
  switchTo: (t: Target, id: string, wait: number, rebuild: boolean) =>
    [
      `set -u`,
      head(t),
      `OLD=$(cat "$P/current" 2>/dev/null || true)`,
      `up() { cd "$R/$1" && ${compose(t)} up -d --remove-orphans --wait --wait-timeout ${wait} $2; }`,
      `point() { printf "%s\\n" "$2" > "$P/$1.tmp" && mv -f "$P/$1.tmp" "$P/$1"; }`,
      `if up ${id} "${rebuild ? "--build" : ""}"; then`,
      `  if [ -n "$OLD" ] && [ "$OLD" != "${id}" ]; then point previous "$OLD"; fi`,
      `  point current ${id}`,
      `  echo "borgo:switched"`,
      `  exit 0`,
      `fi`,
      `echo "borgo:not-up"`,
      `if [ -n "$OLD" ] && [ "$OLD" != "${id}" ] && [ -d "$R/$OLD" ]; then`,
      `  if up "$OLD" "--build"; then echo "borgo:rolled-back=$OLD"; exit 44; fi`,
      `  echo "borgo:rollback-failed=$OLD"`,
      `  exit 45`,
      `fi`,
      `cd "$R/${id}" && ${compose(t)} down --remove-orphans || true`,
      `echo "borgo:nothing-before"`,
      `exit 46`,
    ].join("\n"),
  // what is no longer kept, and the lock
  finish: (t: Target, remove: readonly string[]) =>
    [`set -u`, head(t), ...remove.map((id) => `rm -rf "$R/${id}"`), `rmdir "$P/.deploy-lock" 2>/dev/null || true`, `echo "borgo:done"`].join("\n"),
  unlock: (t: Target) => [`set -u`, head(t), `rmdir "$P/.deploy-lock" 2>/dev/null || true`, `echo "borgo:done"`].join("\n"),
  // a preview taken away: its containers, its volumes, its folder
  removePreview: (t: Target) =>
    [
      `set -u`,
      head(t),
      `C=$(cat "$P/current" 2>/dev/null || true)`,
      `if [ -n "$C" ] && [ -d "$R/$C" ]; then cd "$R/$C" && ${compose(t)} down -v --remove-orphans || exit 48; fi`,
      `cd / && rm -rf "$P"`,
      `echo "borgo:removed"`,
    ].join("\n"),
};

export type RemoteState = { current: string; previous: string; env: boolean; legacy: boolean; locked: boolean; releases: string[]; manifest: Manifest | null; composeVersion: string };

// what the box said of itself: every value is text from another machine,
// and is taken only if it has the shape this command writes
export function readState(stdout: string): RemoteState {
  const s: RemoteState = { current: "", previous: "", env: false, legacy: false, locked: false, releases: [], manifest: null, composeVersion: "" };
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
    if (key === "env") s.env = value === "yes";
    if (key === "legacy") s.legacy = value === "yes";
    if (key === "lock") s.locked = value === "yes";
    if (key === "release" && RELEASE_ID.test(value)) s.releases.push(value);
    if (key === "compose") s.composeVersion = /^v?([0-9]{1,4}\.[0-9]{1,4}(?:\.[0-9]{1,4})?)/.exec(value)?.[1] ?? "";
  }
  s.releases.sort();
  return s;
}

// the releases a push takes away after it: the oldest past keep, and never
// the one that runs or the one it would go back to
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
};

function remoteFailed(step: string, host: string, r: RemoteResult): never {
  const ssh = sshFailure(host, r);
  if (ssh) throw ssh;
  const out = r.stdout + r.stderr;
  if (out.includes("borgo:no-docker") || out.includes("borgo:no-compose")) {
    throw new PushError("BORGO_E8007", `${host} has no ${out.includes("borgo:no-docker") ? "docker" : "docker compose"}: a push builds and starts the app with it. Install Docker Engine with the compose plugin on the box, and push again`);
  }
  if (out.includes("borgo:locked")) {
    throw new PushError(
      "BORGO_E8008",
      `another push to ${host} is running, or one ended without finishing: its lock is still there and nothing was changed. If nobody else is pushing, borgo deploy push ${host} --unlock removes it`,
    );
  }
  throw new PushError(
    "BORGO_E8012",
    `${step} failed on ${host} (exit ${r.code}), and nothing that runs there was changed: ${(r.stderr.trim() || r.stdout.trim()).split("\n").filter((l) => !l.startsWith("borgo:")).slice(-6).join("\n").slice(0, 1200) || "it said nothing"}`,
  );
}

export async function deployPush(o: PushOptions, deps: PushDeps = {}): Promise<number> {
  const dir = deps.dir ?? ".";
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = (deps.now ?? (() => new Date()))();
  let appName = deps.appName ?? "borgo-app";
  if (deps.appName === undefined) {
    try {
      appName = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name ?? appName;
    } catch {}
  }
  const target = resolveTarget(o, dir, appName);
  const run = deps.transport ?? sshTransport(o);
  const where = `${o.host}:${target.path}`;
  if (o.acceptNewHostKey) log(`  ! --accept-new-host-key: a key ${o.host} presents for the first time is taken on trust, and kept`);

  const state = async (script: string): Promise<RemoteState> => {
    const r = await run(script);
    if (r.code !== 0) remoteFailed("reading the box", o.host, r);
    return readState(r.stdout);
  };

  if (o.unlock) {
    const r = await run(scripts.unlock(target));
    if (r.code !== 0) remoteFailed("removing the lock", o.host, r);
    log(`  the lock of ${where} is removed`);
    return 0;
  }

  if (o.list) {
    const s = await state(scripts.state(target));
    log(`  ${where}${target.preview ? `  (preview ${target.preview.name})` : ""}`);
    if (s.releases.length === 0) log("  no release yet");
    for (const id of s.releases) log(`  ${id === s.current ? "*" : " "} ${id}${id === s.current ? "  current" : id === s.previous ? "  previous" : ""}`);
    if (s.locked) log("  a push holds the lock");
    return 0;
  }

  if (o.remove) {
    if (o.dryRun) {
      log(`  would stop preview ${target.preview!.name} on ${o.host}, delete its volumes and remove ${target.path}`);
      return 0;
    }
    const r = await run(scripts.removePreview(target), undefined, (line) => !line.startsWith("borgo:") && log(`    ${line}`));
    if (r.code !== 0) remoteFailed("removing the preview", o.host, r);
    log(`  preview ${target.preview!.name} is gone from ${o.host}: its containers, its volumes and ${target.path}`);
    return 0;
  }

  if (o.rollback) {
    const s = await state(scripts.state(target));
    const to = o.to ?? s.previous;
    if (o.to !== undefined && !RELEASE_ID.test(o.to)) refuse(`--to "${o.to.slice(0, 80)}" is not a release: --list shows them`);
    if (!to || !s.releases.includes(to) || to === s.current) {
      throw new PushError("BORGO_E8011", `${where} has no ${o.to ? `release ${o.to} other than the one that runs` : "release before the one that runs"} to go back to: borgo deploy push ${o.host} --list shows what is kept`);
    }
    if (o.dryRun) {
      log(`  would go back on ${where}: ${s.current || "nothing"} -> ${to}`);
      log(`  would run, in ${target.path}/releases/${to}: docker compose -p ${target.project} up -d --build --remove-orphans --wait`);
      return 0;
    }
    const lock = await run(scripts.prepare(target));
    if (lock.code !== 0) remoteFailed("preparing the box", o.host, lock);
    try {
      const r = await run(scripts.switchTo(target, to, o.wait, true), undefined, (line) => !line.startsWith("borgo:") && log(`    ${line}`));
      if (r.code !== 0) throw startFailure(o.host, to, r);
    } finally {
      await run(scripts.unlock(target));
    }
    log(`  ${where} runs ${to} again; ${s.current} is kept, and is what --rollback goes to next`);
    return 0;
  }

  // a push
  const tree = readTree(dir);
  if (tree.dirty && !o.allowDirty) {
    throw new PushError(
      "BORGO_E8002",
      `the tree has changes that are not committed, and nothing was pushed:\n${tree.changed.slice(0, 12).map((l) => `    ${l}`).join("\n")}${tree.changed.length > 12 ? `\n    and ${tree.changed.length - 12} more` : ""}\n` +
        "  commit or stash them, so that what runs on the box is a commit - or pass --allow-dirty to push the files as they are now, marked -dirty",
    );
  }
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

  if (o.dryRun) {
    const s = await state(scripts.state(target));
    const d = describe(s);
    for (const path of d.added) log(`    + ${path}`);
    for (const path of d.changed) log(`    ~ ${path}`);
    for (const path of d.removed) log(`    - ${path}`);
    for (const path of tree.skipped) log(`    never uploaded: ${path}`);
    log(`  on the box, in order:`);
    log(`    unpack into ${target.path}/releases/${id}`);
    if (target.preview && !s.env) log(`    make ${target.path}/.env with a SESSION_SECRET of the copy's own`);
    log(`    docker compose -p ${target.project} ${target.composeFiles.map((f) => `-f ${f}`).join(" ")}${s.env || target.preview ? ` --env-file ${target.path}/.env` : ""} build`);
    log(`    docker compose -p ${target.project} up -d --remove-orphans --wait --wait-timeout ${o.wait}`);
    log(`    ${target.path}/current: ${s.current || "(none)"} -> ${id}${s.current ? `; previous: ${s.current}` : ""}`);
    const gone = prunable(s, [id, s.current], o.keep);
    for (const old of gone) log(`    remove release ${old}`);
    if (!s.env && !target.preview) log(`  ! ${target.path}/.env is not on the box: a compose file that requires a secret from it stops at the build. Copy it once: scp .env ${o.host}:${target.path}/.env`);
    if (s.legacy && s.releases.length === 0) log(`  ! ${target.path} holds a tree copied by hand: its containers are replaced by this project's, its volumes kept; the old files can be deleted after`);
    if (s.locked) log(`  ! a push holds the lock: this one would be refused until it ends`);
    log(`  nothing was changed: this was a dry run`);
    return 0;
  }

  const prepared = await run(scripts.prepare(target));
  if (prepared.code !== 0) remoteFailed("preparing the box", o.host, prepared);
  const s = readState(prepared.stdout);
  let uploaded = false;
  try {
    if (target.preview && olderThan(s.composeVersion || "0.0", 2, 24)) {
      throw new PushError("BORGO_E8007", `docker compose on ${o.host} is ${s.composeVersion || "of a version it does not say"}, and a preview needs 2.24 or later to give the copy its own port: update the compose plugin`);
    }
    describe(s);
    for (const path of tree.skipped) log(`  never uploaded: ${path}`);
    if (tree.dirty) log(`  ! pushed with uncommitted changes: ${tree.changed.length} path${tree.changed.length === 1 ? "" : "s"}`);
    const up = await run(scripts.upload(target, id), packRelease(files, now));
    if (up.code !== 0) remoteFailed("the upload", o.host, up);
    uploaded = true;
    if (target.preview) {
      const env = await run(scripts.previewEnv(target));
      if (env.code !== 0) remoteFailed("making the preview's .env", o.host, env);
      if (env.stdout.includes("borgo:env-made")) log(`  the copy has a SESSION_SECRET of its own, made on the box in ${target.path}/.env`);
    } else if (!s.env) {
      log(`  ! ${target.path}/.env is not on the box: copy it once with scp .env ${o.host}:${target.path}/.env if the app needs one`);
    }
    log(`  building on ${o.host}`);
    const built = await run(scripts.build(target, id), undefined, (line) => !line.startsWith("borgo:") && log(`    ${line}`));
    if (built.code !== 0) {
      // nothing that runs was touched: the release is taken away again
      await run(scripts.finish(target, [id]));
      uploaded = false;
      remoteFailed("the build", o.host, built);
    }
    log(`  starting ${id}`);
    const started = await run(scripts.switchTo(target, id, o.wait, false), undefined, (line) => !line.startsWith("borgo:") && log(`    ${line}`));
    if (started.code !== 0) {
      await run(scripts.finish(target, [id]));
      uploaded = false;
      throw startFailure(o.host, id, started);
    }
    const gone = prunable({ releases: [...s.releases, id].sort() }, [id, s.current], o.keep);
    const done = await run(scripts.finish(target, gone));
    uploaded = false;
    if (done.code !== 0) log(`  ! the old releases could not be removed: ${done.stderr.trim().slice(0, 200)}`);
    log(`  ${where} runs ${id}${s.current ? `; ${s.current} is kept for --rollback` : ""}`);
    return 0;
  } catch (error) {
    await run(uploaded ? scripts.finish(target, [id]) : scripts.unlock(target)).catch(() => {});
    throw error;
  }
}

function startFailure(host: string, id: string, r: RemoteResult): PushError {
  const ssh = sshFailure(host, r);
  if (ssh) return ssh;
  const tail = (r.stderr.trim() || r.stdout.trim()).split("\n").filter((l) => !l.startsWith("borgo:")).slice(-6).join("\n").slice(0, 1200);
  const back = /^borgo:rolled-back=(.+)$/m.exec(r.stdout)?.[1];
  if (back && RELEASE_ID.test(back)) {
    return new PushError("BORGO_E8009", `${id} did not come up healthy on ${host}, so it was stopped and ${back} started again: the site runs what it ran before.\n${tail}`);
  }
  if (r.stdout.includes("borgo:rollback-failed")) {
    return new PushError(
      "BORGO_E8009",
      `${id} did not come up healthy on ${host}, and the release before it did not start again either: the site may be down. On the box: docker compose ps and docker compose logs in the release folder say why.\n${tail}`,
    );
  }
  return new PushError("BORGO_E8009", `${id} did not come up healthy on ${host}, and there was no release before it to start again: it was stopped.\n${tail}`);
}

// The link: what joins the render service to the front. Two loopback ports
// and a key minted per boot in 1.x; with BORGO_LINK_DIR, two sockets in a
// directory both halves mount - <dir>/render.sock is this process's,
// <dir>/api.sock the front's - so the halves can be two containers and
// nothing listens on a routable address. link.go is the front's side of
// every rule here, with the same codes.
import { chmodSync, closeSync, lstatSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

export const LINK_RENDER_SOCKET = "render.sock";
export const LINK_API_SOCKET = "api.sock";
// what a socket address holds on macOS and the BSDs, the smaller of the two
export const LINK_MAX_PATH = 103;
// the front's internal listener, as a name: a url carries no socket, so the
// api is addressed by this origin and linkFetch sends such a request down
// <dir>/api.sock. Nothing resolves it and nothing can: .invalid is reserved
// for names that never do (RFC 6761), so a request for it that misses the
// wrapped fetch - a replaced global, a child process - reaches no resolver's
// answer, where a name under .internal is any private dns's to give.
export const LINK_API_ORIGIN = "http://api.sock.borgo.invalid";
const KEY_MIN_LEN = 32;

export type Link = { dir: string; render: string; api: string };
type Env = Record<string, string | undefined>;
type Platform = { supported?: boolean };

// a mode says nothing about who opens a file on Windows: the link is refused
// there and the loopback ports stay
const supportedHere = () => process.platform !== "win32";

// the front says on every request of the link that it serves TLS itself
// (front.go frontTLSHeader; a client's own is deleted there, and this is read
// past the key). In one container the render service reads BORGO_TLS_CERT
// off the environment it shares with the front; in two it has only this.
export const frontServesTLS = (req: Request): boolean => req.headers.get("x-borgo-front-tls") === "1";

// the attributes of the cookie the render service mints, with Secure on them
export const secureCookieAttrs = (attrs: string): string => (/;\s*Secure\b/i.test(attrs) ? attrs : `${attrs}; Secure`);

// whose a directory of the link, or a socket in it, may be: this process's user, or root
export const linkOwnerAllowed = (owner: number, me: number): boolean => owner === me || owner === 0;

export function linkFromEnv(env: Env, platform: Platform = {}): Link | null {
  const named = env.BORGO_LINK_DIR;
  if (!named) return null;
  if (!(platform.supported ?? supportedHere())) {
    throw new Error(
      "borgo: BORGO_LINK_DIR is not available on this system: the modes that keep other users out of the directory and its sockets mean nothing here. Unset it, and the two halves are joined over loopback as before [BORGO_E3120]",
    );
  }
  if (!isAbsolute(named)) {
    throw new Error(`borgo: BORGO_LINK_DIR: "${named}" is not an absolute path: the two halves must name one directory whatever each was started from [BORGO_E3120]`);
  }
  const dir = normalize(named).replace(/[\\/]+$/, "") || named;
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(dir);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      throw new Error(`borgo: BORGO_LINK_DIR: ${dir} does not exist: create it, owned by the user both halves run as, mode 0700 [BORGO_E3120]`);
    }
    throw new Error(`borgo: BORGO_LINK_DIR: ${dir}: ${(error as { code?: string }).code ?? "cannot be read"} [BORGO_E3120]`);
  }
  if (!info.isDirectory()) throw new Error(`borgo: BORGO_LINK_DIR: ${dir} is not a directory [BORGO_E3120]`);
  const link = { dir, render: join(dir, LINK_RENDER_SOCKET), api: join(dir, LINK_API_SOCKET) };
  for (const path of [link.render, link.api]) {
    const bytes = Buffer.byteLength(path);
    if (bytes > LINK_MAX_PATH) {
      throw new Error(`borgo: BORGO_LINK_DIR: ${path} is ${bytes} bytes, and a socket's address holds ${LINK_MAX_PATH}: name a shorter directory [BORGO_E3122]`);
    }
  }
  // another user's directory is one its owner can swap the sockets in, whatever its mode
  const me = process.geteuid?.();
  if (process.platform !== "win32" && me !== undefined && !linkOwnerAllowed(info.uid, me)) {
    throw new Error(
      `borgo: BORGO_LINK_DIR: ${dir} belongs to uid ${info.uid}, and this process runs as uid ${me}: the owner of the directory can replace the sockets in it. chown it to the user both halves run as, or to root [BORGO_E3121]`,
    );
  }
  if (process.platform !== "win32" && (info.mode & 0o022) !== 0) {
    throw new Error(
      `borgo: BORGO_LINK_DIR: ${dir} is writable by group or others (mode ${(info.mode & 0o777).toString(8).padStart(4, "0")}): whoever can create a file there can stand in for either half. chmod 700, owned by the user both halves run as [BORGO_E3121]`,
    );
  }
  return link;
}

// BORGO_INTERNAL_KEY, or the one line of BORGO_INTERNAL_KEY_FILE: "" when
// neither is set. The key is never quoted in a refusal.
export function internalKeyFromEnv(env: Env): string {
  const file = env.BORGO_INTERNAL_KEY_FILE;
  if (!file) return env.BORGO_INTERNAL_KEY ?? "";
  const refuse = (why: string): never => {
    throw new Error(`borgo: BORGO_INTERNAL_KEY_FILE: ${file}: ${why} [BORGO_E3124]`);
  };
  // the file is the link's alone (front.go internalKey has the reason)
  if (!env.BORGO_LINK_DIR?.trim()) {
    refuse("a key in a file is for two halves joined by BORGO_LINK_DIR, which is not set. With both halves under one borgo start the key is minted at every boot: unset the variable");
  }
  let raw = "";
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > 4096) refuse("not a file that holds a key");
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as Error).message.includes("BORGO_E3124")) throw error;
    refuse((error as { code?: string }).code ?? "cannot be read");
  }
  const key = raw.replace(/[\r\n]+$/, "");
  if (/[\r\n]/.test(key)) refuse("the key is one line, and this file has more");
  if (Buffer.byteLength(key) < KEY_MIN_LEN) {
    refuse(`the key is ${Buffer.byteLength(key)} bytes, and the link needs at least ${KEY_MIN_LEN} bytes (openssl rand -base64 48)`);
  }
  if (env.BORGO_INTERNAL_KEY && env.BORGO_INTERNAL_KEY !== key) refuse("BORGO_INTERNAL_KEY is set as well and the two differ: unset one");
  return key;
}

// what both halves print at boot, so a mismatch between two containers is read off two lines
export const keyFingerprint = (key: string): string => new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 8);

// Whether the link is on is decided once, by the server that reads the
// switches (util.ts renderSwitches), and left here for everything else in the
// process: go-call.ts reads this mark and never the environment, so the two
// cannot disagree, and a process that has the variables without having
// started a server - a child the app spawned - has no mark and sends nothing.
const LINK_MARK = Symbol.for("borgo.link");
type Mark = { origin: string; fetch: typeof fetch };
const marks = globalThis as unknown as Record<symbol, Mark | undefined>;

export function installLink(link: Link): void {
  const wrapped = linkFetch(globalThis.fetch, link);
  globalThis.fetch = wrapped;
  // the export calls keep this one, whatever the global becomes later
  marks[LINK_MARK] = { origin: LINK_API_ORIGIN, fetch: wrapped };
}
export const linkInstalled = (): boolean => marks[LINK_MARK] !== undefined;
export const linkOff = (): void => {
  delete marks[LINK_MARK];
};

// fetch, with the requests for the api's name sent down its socket
export function linkFetch(real: typeof fetch, link: Link): typeof fetch {
  const over = (input: Parameters<typeof fetch>[0]): boolean => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return url === LINK_API_ORIGIN || url.startsWith(`${LINK_API_ORIGIN}/`);
  };
  // whose the front's socket is, before the key is sent down it. Bun reads no
  // peer credentials, so the owner of the file stands in for the process that
  // listens: asked by path, at most once a second, and it does not see a
  // file swapped in between - the directory's owner and mode keep others out
  let checked = 0;
  const frontIsOurs = () => {
    const me = process.geteuid?.();
    if (process.platform === "win32" || me === undefined || Date.now() - checked < 1_000) return;
    let owner: number;
    try {
      owner = statSync(link.api).uid;
    } catch {
      return; // nothing there: the fetch says so itself
    }
    if (owner !== me) {
      throw new Error(`borgo: the socket ${link.api} belongs to uid ${owner}, and this process is uid ${me}: nothing was sent on it. Somebody replaced the front's socket [BORGO_E3125]`);
    }
    checked = Date.now();
  };
  const wrapped = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!over(input)) return real(input, init);
    try {
      frontIsOurs();
    } catch (error) {
      return Promise.reject(error);
    }
    return real(input, { ...init, unix: link.api } as RequestInit);
  };
  return Object.assign(wrapped, real) as typeof fetch;
}

const answers = (path: string): Promise<boolean> =>
  Bun.connect({ unix: path, socket: { open: (socket) => void socket.end(), data() {}, error() {} } }).then(
    () => true,
    () => false,
  );

// what a dial of a socket file says: "" when somebody answered, the error's
// code otherwise ("ETIMEDOUT" for one that neither answered nor refused in a second)
type Probe = (path: string) => Promise<string>;
const probe: Probe = (path) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve("ETIMEDOUT"), 1_000)));
  const dial = Bun.connect({ unix: path, socket: { open: (socket) => void socket.end(), data() {}, error() {} } }).then(
    () => "",
    (error) => String((error as { code?: string }).code ?? "UNKNOWN"),
  );
  return Promise.race([dial, late]).finally(() => clearTimeout(timer));
};

// before this process binds path: a socket file whose dial is refused was
// left by a process that is gone and is removed; one that answers is another
// render service's and is never unlinked under it, and neither is one that
// does not answer in time - a process that is stopped or busy is there; a
// file that is no socket is somebody's, refused and left.
// Bun has no flock: two render services started at the same moment on one
// stale file can still both remove and bind, and the one that lost the name
// finds out from keepSocket and ends. The front holds a lock (link.go).
export async function claimSocket(path: string, dial: Probe = probe): Promise<void> {
  // asked first: a socket somebody serves cannot always be looked at (windows
  // answers EACCES), and it is the one case nothing may be removed in
  const said = await dial(path);
  if (said === "") throw new Error(`borgo: ${path} is already served by another process: two render services cannot share one BORGO_LINK_DIR [BORGO_E3123]`);
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(path);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT") return;
    throw new Error(`borgo: ${path} cannot be looked at (${code}): nothing was removed [BORGO_E3123]`);
  }
  // windows reports a socket file as none of these, and has no link outside the tests
  const socket = process.platform === "win32" ? !(info.isFile() || info.isDirectory() || info.isSymbolicLink()) : info.isSocket();
  if (!socket) {
    throw new Error(`borgo: ${path} is in the way and is not a socket: nothing was removed. The directory of BORGO_LINK_DIR is for the two sockets alone [BORGO_E3123]`);
  }
  if (said !== "ECONNREFUSED" && said !== "ENOENT") {
    throw new Error(
      `borgo: ${path} did not answer and was not refused either (${said}): a process holds it, stopped or busy, and its socket is not removed under it. Stop that process, or remove the file by hand once it is gone [BORGO_E3123]`,
    );
  }
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") {
      throw new Error(`borgo: the socket file ${path} was left by a process that is gone, and cannot be removed: ${(error as { code?: string }).code} [BORGO_E3123]`);
    }
  }
}

// after the bind: the name must go on leading to the file this process made.
// When it does not - somebody removed the socket, or bound their own over it -
// this process listens where nobody can reach it, and says so and ends
// rather than look healthy
// which file a path names. The number of a file that was removed is given to
// the next one made - ext4 and tmpfs do it at once - so two files are told
// apart by when they were made as well. Only where the system says it: one
// that does not gives a zero, or the time of the last change, which a chmod
// moves. A file older than its last change has a time of its own, and a socket
// of borgo's is one: its mode is set after the bind (ownerOnly)
type Whose = { file: string; born: bigint; dated: boolean };
const whose = (path: string): Whose => {
  const info = lstatSync(path, { bigint: true });
  return { file: `${info.dev}:${info.ino}`, born: info.birthtimeNs, dated: info.birthtimeNs > 0n && info.birthtimeNs < info.ctimeNs };
};

export function keepSocket(path: string, lost: (why: string) => void, every = 5_000): ReturnType<typeof setInterval> {
  const mine = (() => {
    try {
      return whose(path);
    } catch {
      return null;
    }
  })();
  const timer = setInterval(() => {
    if (!mine) return;
    let now: Whose | null = null;
    try {
      now = whose(path);
    } catch {}
    if (now && now.file === mine.file && (!mine.dated || now.born === mine.born)) return;
    clearInterval(timer);
    lost(`borgo: ${path} is no longer the socket this render service listens on: ${now ? "another process bound its own there" : "the file is gone"}. Nothing reaches this process any more [BORGO_E3123]`);
  }, every);
  timer.unref?.();
  return timer;
}

// binds with the socket its owner's alone from the moment it exists: the
// file is created with what the umask leaves, so it is narrowed for the bind
export function ownerOnly<T>(path: string, bind: () => T): T {
  const old = process.platform === "win32" ? 0 : process.umask(0o177);
  try {
    const bound = bind();
    if (process.platform !== "win32") chmodSync(path, 0o600);
    return bound;
  } finally {
    if (process.platform !== "win32") process.umask(old);
  }
}

// which half `borgo start` is asked to be. One half alone has no supervisor
// to mint a key for both, and no loopback to share: it needs the directory
// and the operator's key.
export function linkStartMode(args: readonly string[], env: Env, platform: Platform = {}): { mode: "both" | "front" | "render"; link: Link | null } {
  const front = args.includes("--front");
  const render = args.includes("--render");
  if (front && render) throw new Error("borgo start: --front and --render are each one half of the app: name one, or neither for both in one command");
  const link = linkFromEnv(env, platform);
  if (link && Number(env.BORGO_RENDER_PROCESSES) > 1) {
    throw new Error("borgo: BORGO_RENDER_PROCESSES above 1 beside BORGO_LINK_DIR: the directory holds one render socket. Run more render containers behind more fronts, or unset one of the two");
  }
  if (!front && !render) return { mode: "both", link };
  const flag = front ? "--front" : "--render";
  if (!link) throw new Error(`borgo start ${flag}: BORGO_LINK_DIR is not set. One half alone reaches the other through a directory both mount`);
  if (Buffer.byteLength(internalKeyFromEnv(env)) < KEY_MIN_LEN) {
    throw new Error(
      `borgo start ${flag}: no key of ${KEY_MIN_LEN} bytes or more. One half alone is given the key the other has: BORGO_INTERNAL_KEY_FILE names a secret file with it (openssl rand -base64 48), the same in both containers`,
    );
  }
  return { mode: front ? "front" : "render", link };
}

// systemd's socket activation hands the public socket to the service as
// descriptor 3 (LISTEN_FDS=1, LISTEN_PID the service's pid). The service is
// `borgo start`, and the front is its child, so the socket is handed on -
// to the front, and to nothing else this command starts.
type Who = { pid?: number; ppid?: number; platform?: NodeJS.Platform };
const HANDED = ["LISTEN_FDS", "LISTEN_PID", "LISTEN_FDNAMES"] as const;

// whether the socket is this command's: LISTEN_PID names it, or names its
// parent and that parent is the `borgo start` that re-ran it (it says so in
// BORGO_SUPERVISOR_PID). Anything else is a leftover in the environment.
export function handedSocket(env: Env, who: Who = {}): boolean {
  const { pid = process.pid, ppid = process.ppid, platform = process.platform } = who;
  if (platform === "win32" || !(Number(env.LISTEN_FDS) > 0)) return false;
  const named = Number(env.LISTEN_PID);
  return named === pid || (named === ppid && Number(env.BORGO_SUPERVISOR_PID) === ppid);
}

// for the child that serves on the socket - the front, or the same command
// re-run: the descriptor at its number, and LISTEN_PID rewritten to this
// command's pid, which is the only name the child accepts beside its own
// (inherit.go; the child is told who its supervisor is in BORGO_PARENT_PID or
// BORGO_SUPERVISOR_PID). When the socket is not this command's nothing is
// passed and the variables are left as they are, for the front to refuse aloud.
export function handOn(env: Env, stdin: "inherit" | "ignore" = "ignore", who: Who = {}): { stdio?: ["inherit" | "ignore", "inherit", "inherit", number]; env: Record<string, string> } {
  if (!handedSocket(env, who)) return { env: {} };
  return { stdio: [stdin, "inherit", "inherit", 3], env: { LISTEN_FDS: "1", LISTEN_PID: String(who.pid ?? process.pid) } };
}

// for every other child - a render process, anything that is not the front:
// the environment without the three names, and descriptor 3 of the child
// pointed at nothing, so that the public socket is not open in a process
// that renders pages
export function keptFromOthers<E extends Env>(env: E, stdin: "inherit" | "ignore" = "ignore", who: Who = {}): { stdio?: ["inherit" | "ignore", "inherit", "inherit", "ignore"]; env: Env } {
  const rest: Env = { ...env };
  for (const name of HANDED) delete rest[name];
  return handedSocket(env, who) ? { stdio: [stdin, "inherit", "inherit", "ignore"], env: rest } : { env: rest };
}

// once the socket is handed on, this command has no use for it: its copy is
// closed and the names are gone from its environment, so nothing started
// later - by a loader, a job, the app - can inherit either
export function letGoOfHandedSocket(env: Env = process.env, who: Who = {}): void {
  if (!handedSocket(env, who)) return;
  try {
    closeSync(3);
  } catch {}
  for (const name of HANDED) delete env[name];
}

// BORGO_FRONT_DOWN_EXIT, in the front's own grammar for BORGO_RENDER_DOWN_EXIT:
// "90s", "2m", ten seconds or more; unset or 0 is never
export function frontDownExit(env: Env): number {
  const v = env.BORGO_FRONT_DOWN_EXIT;
  if (!v || v === "0") return 0;
  const m = /^(\d+)(s|m)$/.exec(v);
  const ms = m ? Number(m[1]) * (m[2] === "m" ? 60_000 : 1_000) : 0;
  if (ms < 10_000) throw new Error(`borgo: BORGO_FRONT_DOWN_EXIT: invalid value "${v}" (want ten seconds or more, as "90s" or "2m"; 0 or unset means the render service never exits for a front that is down)`);
  return ms;
}

// the render half's watch on the front: its socket not answering for `after`
// ms in a row ends this process, so that the orchestrator restarts the pair
// from a known state - the mirror of the front's BORGO_RENDER_DOWN_EXIT
export function watchFront(link: Link, after: number, down: (why: string) => void, every = Math.max(1_000, Math.floor(after / 6))): ReturnType<typeof setInterval> {
  let since = 0;
  return setInterval(async () => {
    if (await answers(link.api)) {
      since = 0;
      return;
    }
    since ||= Date.now();
    if (Date.now() - since >= after) down(`the front has not answered on ${link.api} for ${Math.round((Date.now() - since) / 1000)} s`);
  }, every);
}

// what the render service prints of its two ends. Joined by BORGO_LINK_DIR
// it listens on no port and the api is a socket file: the banner printed
// http://127.0.0.1:1 and a name that never resolves, and neither is there
export function renderBanner(link: Link | null, port: number | string, api: string): { what: string; where: string; note: string }[] {
  if (link) {
    return [
      { what: "render ", where: link.render, note: "a socket, no port, behind the go front" },
      { what: "api    ", where: link.api, note: "the front's internal listener, a socket" },
    ];
  }
  return [
    { what: "render ", where: `http://127.0.0.1:${port}`, note: "loopback, behind the go front" },
    { what: "api    ", where: api, note: "the front's internal listener" },
  ];
}

// borgo doctor: every check is a pure function over an injectable DoctorEnv
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { banner, c, g, version as BORGO_VERSION } from "./colors";
import { patternToKey } from "./localized";
import { inRange } from "./packages";
import { contractVersion } from "./packages-build";
import { terminalSafe } from "./packages-conventions";
import { API_TYPES, PACKAGE_TYPES_INCLUDE, PAGE_TYPES, filesOfTsc, missingGeneratedTypes } from "./packages-types";
import { copiesSaid, reactCopies } from "./react-copies";
import { filePathToPattern, isRouteGroup, isSlotFolder, routeGroups, slotFolder } from "./router";
// @ts-ignore javascript
import { PINNED_REACT, pinReason } from "./ssr-string/pinned.js";
import { askedWords, ENGINE_RECORD, followBuild } from "./engine-record";
import { rendererSwitches } from "./ssr-string/switches";
import { BORGO_GO_MODULE, majorSuffix } from "./upgrade";

// info: bad news worth printing that is not a broken environment; never counts
// towards the exit code, never renders red
// `code`: the BORGO_E#### of a failure borgo names (docs/errors.md)
export type Check = { name: string; ok: boolean; detail: string; fix?: string; info?: boolean; code?: string };

export type DoctorEnv = {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  which: (cmd: string) => string | null;
  exec: (cmd: string[]) => { code: number; out: string };
  exists: (path: string) => boolean;
  mtime: (path: string) => number | null;
  listDir: (dir: string) => string[];
  // every file under dir, at any depth, as paths relative to dir
  listTree: (dir: string) => string[];
  readFile: (path: string) => string | null;
  resolve: (spec: string) => string | null;
  openForWrite: (path: string) => "ok" | "busy";
  probeWrite: (dir: string) => "ok" | "denied";
  diskFree: (path: string) => number | null;
  isPortFree: (port: number) => Promise<boolean>;
  // the bun this process runs on: the one borgo dev and borgo start run the
  // render service on, since both spawn process.execPath or are it
  self: { version: string; path: string };
  // packages.ts as it is now, read in a process of its own: each package's
  // name, range and version. Absent, the build's record is read in its place
  packages?: () => Promise<Array<{ name: string; borgo: string; version?: string }> | null>;
  // what the app's own tsc reads for its tsconfig.json; absent or null, the
  // text of the file is judged in its place
  filesOfTsc?: () => Set<string> | null;
  // the borgo this is, for the ranges of packages; this package's own when absent
  borgoVersion?: string;
};

// the nearest existing ancestor, since borgo creates these directories on
// demand: what fails a read-only checkout is the mkdir, the parent's permission
export function probeTarget(dir: string, exists: (path: string) => boolean): string {
  let target = dir;
  while (target && !exists(target)) {
    const parent = dirname(target);
    if (parent === target) break;
    target = parent;
  }
  return target || ".";
}

// whether the probe could be written, that question only: a directory that
// takes the write and refuses the delete is not a read-only checkout
export function probeWriteWith(
  probe: string,
  write: (path: string) => void,
  remove: (path: string) => void,
): "ok" | "denied" {
  try {
    write(probe);
    return "ok";
  } catch {
    return "denied";
  } finally {
    // a probe that cannot be removed is not the answer, and throwing here would replace it
    try {
      remove(probe);
    } catch {}
  }
}

// so a residue is identified by reading it, not by trusting its name
export const PROBE_MARK = "borgo doctor write probe\n";

const PROBE_NAME = /^\.borgo-doctor-[0-9]+$/;

// residues of runs killed between the write and the removal (two adjacent
// syscalls, but the name carries the pid so a residue never heals, and one in
// public/assets is served at a public url and exported). a diagnostic removes
// only what it can prove it wrote: exact name, content equal to the mark, and
// only in a directory doctor was already writing into - the empty residues
// older versions wrote are left alone
export function sweepProbes(
  dir: string,
  names: string[],
  read: (path: string) => string | null,
  remove: (path: string) => void,
): string[] {
  const swept: string[] = [];
  for (const name of names) {
    if (!PROBE_NAME.test(name)) continue;
    const path = join(dir, name);
    if (read(path) !== PROBE_MARK) continue;
    try {
      remove(path);
      swept.push(path);
    } catch {}
  }
  return swept;
}

export const realEnv = (): DoctorEnv => ({
  filesOfTsc: () => filesOfTsc(process.cwd()),
  packages: async () => {
    const { readAppModule } = await import("./app-module");
    const read = await readAppModule(process.cwd(), "packages.ts", "(Array.isArray(m.default) ? m.default : []).map((p) => ({ name: p.name, borgo: p.borgo, version: p.version }))");
    return (read?.value ?? null) as Array<{ name: string; borgo: string; version?: string }> | null;
  },
  platform: process.platform,
  env: process.env,
  self: { version: Bun.version, path: process.execPath },
  which: (cmd) => Bun.which(cmd),
  exec: (cmd) => {
    try {
      const proc = Bun.spawnSync({ windowsHide: true, cmd, stdout: "pipe", stderr: "pipe" });
      return { code: proc.exitCode ?? 1, out: proc.stdout.toString() };
    } catch {
      return { code: 1, out: "" };
    }
  },
  exists: existsSync,
  mtime: (path) => {
    try {
      return statSync(path).mtimeMs;
    } catch {
      return null;
    }
  },
  listDir: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
  listTree: (dir) => {
    try {
      return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/"));
    } catch {
      return [];
    }
  },
  readFile: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  resolve: (spec) => {
    try {
      return Bun.resolveSync(spec, process.cwd());
    } catch {
      return null;
    }
  },
  // the pid stays in the name: two doctors on one fixed name collide on the
  // write with EPERM, the same code a real denial raises (96 times in 3000 on windows)
  probeWrite: (dir) => {
    const target = probeTarget(dir, existsSync);
    const answer = probeWriteWith(
      join(target, `.borgo-doctor-${process.pid}`),
      (path) => writeFileSync(path, PROBE_MARK),
      unlinkSync,
    );
    sweepProbes(
      target,
      (() => {
        try {
          return readdirSync(target);
        } catch {
          return [];
        }
      })(),
      (path) => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return null;
        }
      },
      unlinkSync,
    );
    return answer;
  },
  diskFree: (path) => {
    try {
      const fs = statfsSync(path);
      return fs.bavail * fs.bsize;
    } catch {
      return null;
    }
  },
  // a running executable cannot be opened for write on windows: the lock that
  // makes dev's binary swap fail with EPERM
  openForWrite: (path) => {
    try {
      closeSync(openSync(path, "r+"));
      return "ok";
    } catch (error) {
      return (error as { code?: string }).code === "ENOENT" ? "ok" : "busy";
    }
  },
  // no host: the wildcard bind collides with a holder on any interface. pinned
  // to 127.0.0.1 it misses the common case on windows: a server bound to 0.0.0.0
  // without SO_EXCLUSIVEADDRUSE (go's net.Listen, so borgo's own api) lets a
  // loopback-only bind succeed, and the port reads back "free"
  isPortFree: (port) =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(false));
      server.listen({ port, exclusive: true }, () => server.close(() => resolve(true)));
    }),
});

export function parseVersion(s: string): number[] | null {
  const m = s.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function versionAtLeast(version: string, min: string): boolean {
  const a = parseVersion(version);
  const b = parseVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// the floors are the versions the ci floor column runs, not a hope: engines.bun
// and the go directive of every module say the same numbers
const MIN_BUN = "1.5.0";
const MIN_GO = "1.27.5";
// the peer range of react and react-dom in borgo-framework's package.json
const MIN_REACT = "19.3.1";
// the one copy of the three numbers: borgo audit holds what an app declares
// and ships on to the same floors (audit.ts)
export const FLOORS = { bun: MIN_BUN, go: MIN_GO, react: MIN_REACT } as const;
// enough for node_modules, a go build cache and the emitted bundle
const MIN_FREE_BYTES = 512 * 1024 * 1024;

const bunInstall = (platform: string) =>
  platform === "win32"
    ? 'powershell -c "irm bun.sh/install.ps1 | iex"'
    : "curl -fsSL https://bun.sh/install | bash";

const packageJson = (d: DoctorEnv): Record<string, unknown> | null => {
  const raw = d.readFile("package.json");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

// the comparators that put a floor under a range; a ceiling or a form with no
// single floor is refused by name rather than read for the first number in it
export const SUPPORTED_RANGES = ">=1.5.0, >1.5.0, ^1.5.0, ~1.5.0 or 1.5.0, optionally followed by an upper bound";

// the lowest version a range admits, or null when it declares no floor we read:
// a ceiling like "<1.5.0" must not become a requirement nobody wrote. hyphen
// and two-comparator ranges both begin with their floor, so the first token is read
export function declaredFloor(range: string): string | null {
  // an alternation's floor is the lowest branch, not the first: "^2 || ^1.2"
  // read left to right fails every machine the app is happy on
  if (range.includes("||")) return null;
  const first = range.trim().split(/\s+/)[0] ?? "";
  const m = first.match(/^(?:>=|>|\^|~|=)?v?(\d+)\.(\d+)(?:\.(\d+))?$/);
  // ">1.4.2" is read as a floor of 1.4.2: the one error it can produce is a
  // green check on the exact release excluded, where no floor drops the declaration
  return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3] ?? 0)}` : null;
}

// a declared floor below borgo's is not a relaxation, it is a green check on
// a bun that `borgo build` will fail on, so the higher of the two wins
export function bunMinimum(d: DoctorEnv): { min: string; source: string; unreadable?: string } {
  const engines = packageJson(d)?.engines as { bun?: string } | undefined;
  const declared = typeof engines?.bun === "string" ? engines.bun.trim() : "";
  if (!declared) return { min: MIN_BUN, source: "borgo" };
  const floor = declaredFloor(declared);
  if (!floor) {
    return {
      min: MIN_BUN,
      source: "borgo",
      unreadable: `engines.bun is "${declared}", which borgo does not read as a minimum`,
    };
  }
  if (!versionAtLeast(floor, MIN_BUN)) return { min: MIN_BUN, source: "borgo" };
  return { min: floor, source: "package.json engines.bun" };
}

// a range borgo could not read is a note, not a failure: the check fell back
// to borgo's own minimum, and only the operator can say whether that was meant
export function checkEnginesBun(d: DoctorEnv): Check | null {
  const { unreadable } = bunMinimum(d);
  if (!unreadable) return null;
  return {
    name: "engines.bun",
    ok: false,
    info: true,
    detail: `${unreadable} ${g.dot} checked against borgo's own ${MIN_BUN} instead`,
    fix: `write it as one of: ${SUPPORTED_RANGES}`,
  };
}

// an npm-installed bun is a wrapper under node_modules: it runs, but the bin
// shims it spawns cannot find bun and fail with "bun is not installed"
const underNodeModules = (path: string) => /[\\/]node_modules[\\/]/.test(path);

// npm and nvm-for-windows install .cmd/.ps1/.bat wrappers; the official installer writes only bun.exe
const isCmdShim = (path: string) => /\.(cmd|bat|ps1)$/i.test(path);

export function checkBun(d: DoctorEnv): Check {
  const name = "bun";
  const found = d.which("bun");
  if (!found) {
    return { name, ok: false, detail: "not found on PATH", fix: `install it: ${bunInstall(d.platform)}` };
  }
  if (d.platform === "win32" && !d.which("bun.exe")) {
    return {
      name,
      ok: false,
      detail: `resolves to a shim (${found}) but bun.exe is not on PATH`,
      fix: `use the official installer instead of npm: ${bunInstall(d.platform)}`,
    };
  }
  if (underNodeModules(found)) {
    return {
      name,
      ok: false,
      detail: `an npm-installed shim (${found}) shadows the real bun on PATH`,
      fix: `remove the "bun" npm package, then install it properly: ${bunInstall(d.platform)}`,
    };
  }
  const ver = d.exec(["bun", "--version"]);
  const version = ver.code === 0 ? ver.out.trim() : "";
  if (!version) {
    return { name, ok: false, detail: `${found} did not answer --version`, fix: `reinstall it: ${bunInstall(d.platform)}` };
  }
  const { min, source } = bunMinimum(d);
  if (!versionAtLeast(version, min)) {
    return {
      name,
      ok: false,
      detail: `${version} is older than the required ${min} (${source})`,
      fix: "bun upgrade",
    };
  }
  return { name, ok: true, detail: `${version} ${g.dot} ${found}` };
}

// the shim resolves *and* a real bun.exe is elsewhere on PATH: everything works
// until something spawns a bin shim, so a note, reported apart from the version check
export function checkBunShim(d: DoctorEnv): Check | null {
  const found = d.which("bun");
  if (!found || !isCmdShim(found)) return null;
  const real = d.which("bun.exe");
  if (!real || real === found) return null;
  return {
    name: "bun on PATH",
    ok: false,
    info: true,
    detail: `${found} shadows ${real}`,
    fix: `put the directory of ${real} ahead of it on PATH, or remove the shim`,
  };
}

// found the hard way: a stale bun in ~/.bun answered every BIN SHIM while a
// current one answered `bun --version` on PATH - so the floor check passed
// and `bun run start` still transpiled with the old bun (1.3.14 emitted the
// jsxDEV transform where 1.4 emits production: measured, and against the
// production react-dom it was a render crash). bunx-style shims exec
// ~/.bun/bin/bun directly, so that copy is load-bearing whether or not PATH
// ever mentions it
const samePath = (a: string, b: string, platform: NodeJS.Platform) => {
  const norm = (p: string) => p.replaceAll("\\", "/");
  return platform === "win32"
    ? norm(a).toLowerCase() === norm(b).toLowerCase()
    : norm(a) === norm(b);
};

export function checkSecondBun(d: DoctorEnv): Check | null {
  const name = "a second bun";
  const home = d.env.USERPROFILE ?? d.env.HOME;
  if (!home) return null;
  const sep = d.platform === "win32" ? "\\" : "/";
  const shimBun = `${home}${sep}.bun${sep}bin${sep}bun${d.platform === "win32" ? ".exe" : ""}`;
  if (!d.exists(shimBun)) return null;
  const onPath = d.which(d.platform === "win32" ? "bun.exe" : "bun");
  if (onPath && samePath(onPath, shimBun, d.platform)) return null;
  const ver = d.exec([shimBun, "--version"]);
  const version = ver.code === 0 ? ver.out.trim() : "";
  if (!version) {
    return {
      name,
      ok: false,
      info: true,
      detail: `${shimBun} exists but did not answer --version - the bin shims that exec it will fail the same way`,
      fix: `reinstall it: ${bunInstall(d.platform)}`,
    };
  }
  const { min, source } = bunMinimum(d);
  if (!versionAtLeast(version, min)) {
    return {
      name,
      ok: false,
      detail: `${shimBun} is ${version}, older than the required ${min} (${source}) - bin shims (borgo included) exec THIS bun, not the one on PATH`,
      fix: `"${shimBun}" upgrade`,
    };
  }
  const pathVer = d.exec(["bun", "--version"]);
  const pathVersion = pathVer.code === 0 ? pathVer.out.trim() : "";
  if (pathVersion && pathVersion !== version) {
    return {
      name,
      ok: false,
      info: true,
      detail: `${version} in ~${sep}.bun and ${pathVersion} on PATH - bin shims run the first, everything else the second`,
      fix: "keep them equal: `bun upgrade` for each, or remove one install",
    };
  }
  return null;
}

// The bun that runs borgo is not always the one the shell calls bun. A bin
// shim - node_modules/.bin/borgo, bunx - execs the bun.exe it finds, and on
// Windows that was ~/.bun/bin's 1.4.2 while `bun --version` answered an npm
// shim's 1.4.5: the floor check passed, and the render service ran below it.
// So the bun this process runs on is checked itself: it is the one borgo dev
// and borgo start run the render service on
export function checkRenderBun(d: DoctorEnv): Check {
  const name = "render bun";
  const { version, path } = d.self;
  const { min, source } = bunMinimum(d);
  if (!versionAtLeast(version, min)) {
    return {
      name,
      ok: false,
      detail: `${path} is ${version}, older than the required ${min} (${source}) - borgo runs on it, and the render service of borgo dev and borgo start with it, whatever bun --version says`,
      fix: `"${path}" upgrade, or start borgo with the bun you upgraded: bun run dev`,
    };
  }
  const shell = d.exec(["bun", "--version"]);
  const shellVersion = shell.code === 0 ? shell.out.trim() : "";
  if (shellVersion && shellVersion !== version) {
    return {
      name,
      ok: false,
      info: true,
      detail: `${version} (${path}) runs borgo and its render service, and ${shellVersion} answers bun on PATH`,
      fix: "keep them equal: `bun upgrade` for each, or remove one install",
    };
  }
  return { name, ok: true, detail: `${version} ${g.dot} ${path}` };
}

// one line for borgo dev and borgo start, at boot, when the bun they run the
// render service on is below the floor: no spawn, no PATH, nothing slow
export function renderBunWarning(version: string = Bun.version, path: string = process.execPath, min: string = MIN_BUN): string | null {
  if (versionAtLeast(version, min)) return null;
  return `bun ${version} (${path}) runs the render service, older than borgo's ${min} ${g.dot} borgo doctor says which bun is where`;
}

// borgo needs no node; a plugin, a lint step or a playwright install might
export function checkNode(d: DoctorEnv): Check {
  const name = "node";
  const found = d.which("node");
  if (!found) {
    return {
      name,
      ok: false,
      info: true,
      detail: "not found on PATH",
      fix: "only needed if a tool you use asks for it - borgo does not: https://nodejs.org",
    };
  }
  const ver = d.exec(["node", "--version"]);
  const version = ver.code === 0 ? ver.out.trim().replace(/^v/, "") : "";
  return {
    name,
    ok: true,
    info: true,
    detail: version ? `${version} ${g.dot} ${found}` : found,
  };
}

// not having docker is a perfectly good state to be in; knowing before `borgo deploy` is not
export function checkDocker(d: DoctorEnv): Check {
  const name = "docker";
  const found = d.which("docker");
  if (!found) {
    return {
      name,
      ok: false,
      info: true,
      detail: "not installed",
      fix: "only needed for the scaffold's Dockerfile: https://docs.docker.com/get-docker/",
    };
  }
  // asks the daemon, not the registry: it fails fast when nothing is listening
  const ver = d.exec(["docker", "version", "--format", "{{.Server.Version}}"]);
  const server = ver.code === 0 ? ver.out.trim().split("\n")[0]?.trim() : "";
  if (!server) {
    return {
      name,
      ok: false,
      info: true,
      detail: `${found} is installed but the daemon is not reachable`,
      fix: d.platform === "linux" ? "sudo systemctl start docker" : "start docker desktop",
    };
  }
  return { name, ok: true, info: true, detail: `server ${server} ${g.dot} ${found}` };
}

// a read-only checkout, a synced folder, an antivirus holding public/assets:
// every one surfaces later as a build that fails halfway with an errno nobody reads
export function checkWritable(d: DoctorEnv): Check | null {
  if (!d.exists("package.json")) return null;
  const name = "write access";
  const targets = [".borgo", "public/assets", "dist"];
  const denied = targets.filter((dir) => d.probeWrite(dir) === "denied");
  if (denied.length) {
    return {
      name,
      ok: false,
      detail: `cannot write to ${denied.join(", ")}`,
      fix:
        d.platform === "win32"
          ? `check the folder is not read-only or synced-locked: icacls ${denied[0]}`
          : `chmod u+w ${denied[0]} (or fix its owner)`,
    };
  }
  return { name, ok: true, detail: `${targets.join(", ")} writable` };
}

const humanBytes = (bytes: number) => {
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
};

export function checkDisk(d: DoctorEnv): Check | null {
  const free = d.diskFree(".");
  // an fs that cannot answer is not a problem to report
  if (free === null) return null;
  const name = "disk space";
  if (free < MIN_FREE_BYTES) {
    return {
      name,
      ok: false,
      detail: `${humanBytes(free)} free, a build wants at least ${humanBytes(MIN_FREE_BYTES)}`,
      fix: "free up space - node_modules, the go build cache and public/assets all land here",
    };
  }
  return { name, ok: true, detail: `${humanBytes(free)} free` };
}

const PLAYWRIGHT_PKGS = ["@playwright/test", "playwright"];

const playwrightBrowsersDir = (d: DoctorEnv): string => {
  const override = d.env.PLAYWRIGHT_BROWSERS_PATH;
  // the documented "0" means: keep them inside the package itself
  if (override === "0") return "node_modules/playwright-core/.local-browsers";
  if (override) return override;
  if (d.platform === "win32") return `${d.env.LOCALAPPDATA ?? ""}/ms-playwright`;
  const home = d.env.HOME ?? "";
  return d.platform === "darwin" ? `${home}/Library/Caches/ms-playwright` : `${home}/.cache/ms-playwright`;
};

// only for apps that use it: ~400 MB of browsers is not something to nag a plain app about
export function checkPlaywright(d: DoctorEnv): Check | null {
  const pkg = packageJson(d);
  if (!pkg) return null;
  const deps = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...((pkg.devDependencies as Record<string, string>) ?? {}),
  };
  const dep = PLAYWRIGHT_PKGS.find((p) => p in deps);
  if (!dep) return null;
  const name = "playwright";
  const dir = playwrightBrowsersDir(d);
  const installed = d.listDir(dir).filter((entry) => !entry.startsWith("."));
  if (!installed.length) {
    return {
      name,
      ok: false,
      detail: `${dep} is a dependency but no browsers are installed in ${dir}`,
      fix: "bunx playwright install",
    };
  }
  return { name, ok: true, detail: `${installed.length} browsers ${g.dot} ${dir}` };
}

export function checkGo(d: DoctorEnv): Check {
  const name = "go";
  const found = d.which("go");
  // as with bun, a go.mod below borgo's floor does not lower it
  const declared = d.readFile("go.mod")?.match(/^go\s+(\d+(?:\.\d+){0,2})/m)?.[1];
  const required = declared && versionAtLeast(declared, MIN_GO) ? declared : MIN_GO;
  if (!found) {
    return { name, ok: false, detail: "not found on PATH", fix: `install go >= ${required}: https://go.dev/dl` };
  }
  const ver = d.exec(["go", "version"]);
  const version = ver.code === 0 ? ver.out.match(/go(\d+\.\d+(?:\.\d+)?)/)?.[1] : undefined;
  if (!version) {
    return { name, ok: false, detail: `${found} did not answer \`go version\``, fix: `reinstall go: https://go.dev/dl` };
  }
  if (!versionAtLeast(version, required)) {
    return { name, ok: false, detail: `go${version} is older than the required go >= ${required}`, fix: "update go: https://go.dev/dl" };
  }
  return { name, ok: true, detail: `go${version} ${g.dot} ${found}` };
}

export function parseNetstatPid(out: string, port: number): string | null {
  // the state column is localized ("LISTENING", "IN ASCOLTO", "ABHÖREN"): a
  // listening row is recognised by shape, local address on the port and foreign :0
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s/);
    if (!m || Number(m[1]) !== port) continue;
    const pid = line.trim().split(/\s+/).pop();
    if (pid && /^\d+$/.test(pid)) return pid;
  }
  return null;
}

export function portHolder(d: DoctorEnv, port: number): { pid: string; name: string } | null {
  if (d.platform === "win32") {
    const pid = parseNetstatPid(d.exec(["netstat", "-ano", "-p", "tcp"]).out, port);
    if (!pid) return null;
    const task = d.exec(["tasklist", "/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
    return { pid, name: task.out.match(/^"([^"]+)"/)?.[1] ?? "unknown" };
  }
  const out = d.exec(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]).out;
  const line = out.split("\n").find((l) => /LISTEN/.test(l));
  if (!line) return null;
  const [name, pid] = line.trim().split(/\s+/);
  return pid && /^\d+$/.test(pid) ? { pid, name } : null;
}

// the bun front server, and the go api binary: `api` in dev (.borgo/api) and
// dist/api in a build. lsof truncates long command names, so short image names
const OWN_IMAGES = new Set(["bun", "api", "borgo"]);

// by image name alone: every bun on the machine is called bun, so this decides
// which advice to print, never whether the occupied port counts
export function looksLikeOwnImage(image: string): boolean {
  const base = image.replaceAll("\\", "/").split("/").pop() ?? image;
  return OWN_IMAGES.has(base.toLowerCase().replace(/\.exe$/, ""));
}

export async function checkPort(d: DoctorEnv, port: number, label: string, envVar: string): Promise<Check> {
  const name = `port ${port} (${label})`;
  if (await d.isPortFree(port)) return { name, ok: true, detail: "free" };
  const holder = portHolder(d, port);
  if (!holder) {
    return { name, ok: false, detail: "in use", fix: `free it, or set ${envVar} to another port` };
  }
  const kill = d.platform === "win32" ? `taskkill /F /PID ${holder.pid}` : `kill ${holder.pid}`;
  // an occupied port is a failure whoever holds it: recognising the image is
  // worth a line of advice, printed as the condition it is, never as a fact
  const advice = looksLikeOwnImage(holder.name)
    ? `nothing to fix if that is your own borgo ${g.dot} otherwise ${kill}`
    : kill;
  return {
    name,
    ok: false,
    detail: `in use by ${holder.name} (pid ${holder.pid})`,
    fix: `${advice} ${g.dot} or set ${envVar} to another port`,
  };
}

// `Number(raw)` handed straight to net.listen throws on `abc` (ERR_INVALID_ARG_VALUE)
// and on 70000 (RangeError), killing the diagnostic. 0 is refused too: it binds,
// but names no port, and `borgo dev` would wait forever on localhost:0
export function resolvePort(raw: string | undefined, fallback: number): number | null {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

export async function checkPortSetting(
  d: DoctorEnv,
  envVar: string,
  fallback: number,
  label: string,
): Promise<Check> {
  const raw = d.env[envVar];
  const port = resolvePort(raw, fallback);
  if (port === null) {
    return {
      name: `port (${label})`,
      ok: false,
      detail: `${envVar} is ${JSON.stringify(raw)}, which is not a port between 1 and 65535`,
      fix: `set ${envVar} to a port number, or unset it to use ${fallback}`,
    };
  }
  return checkPort(d, port, label, envVar);
}

export function checkApiBinary(d: DoctorEnv): Check {
  const name = "api binary";
  const image = "api" + (d.platform === "win32" ? ".exe" : "");
  const bin = `.borgo/${image}`;
  if (!d.exists(bin)) return { name, ok: true, detail: "no dev binary yet" };
  // only windows locks a running executable against replacement; open(r+) on
  // a running elf would report a false ETXTBSY "busy"
  if (d.platform !== "win32") return { name, ok: true, detail: `${bin} swappable` };
  if (d.openForWrite(bin) === "busy") {
    // the probe establishes only that the file will not open for writing now,
    // not what holds it: an antivirus, a sync client or a lost write permission
    // all look like a running api. during a healthy `borgo dev` the holder is
    // dev's own api, which dev kills before the rename and retries for two
    // seconds, so this is a note: unlike a port, the verified fact stops
    // nothing on its own
    return {
      name,
      ok: false,
      info: true,
      detail: `${bin} cannot be opened for writing`,
      fix: `nothing to fix if borgo dev is running ${g.dot} otherwise something still holds it: taskkill /F /IM ${image}`,
    };
  }
  return { name, ok: true, detail: `${bin} swappable` };
}

// the routes a generated .borgo/api-types.d.ts declares, by their keys
const declaredRoutes = (text: string): string[] => {
  const block = /interface ApiRoutes \{([\s\S]*?)\n  \}/.exec(text);
  return block ? [...block[1]!.matchAll(/^\s+"([A-Z]+ \/[^"]*)":/gm)].map((m) => m[1]!) : [];
};

export function checkApiTypes(d: DoctorEnv): Check | null {
  const name = "api types";
  const types = ".borgo/api-types.d.ts";
  if (!d.exists("api")) {
    // a file kept from a template or a copied app, declaring routes nobody
    // serves: every api() call to them typechecks
    const routes = d.exists(types) ? declaredRoutes(d.readFile(types) ?? "") : [];
    if (!routes.length) return null;
    return {
      name,
      ok: false,
      detail: `${types} declares ${routes.length === 1 ? routes[0] : `${routes.length} routes, ${routes[0]} the first,`} and there is no api/`,
      fix: "borgo build or borgo dev rewrites it for an app with no api",
    };
  }
  const fix = "go tool borgogen (borgo dev and borgo build run it for you)";
  const generated = d.mtime(types);
  if (generated === null) return { name, ok: false, detail: `${types} is missing`, fix };
  // the whole tree: borgogen reads every .go file under api/, at any depth,
  // but the tests and what the go tool itself passes by
  for (const file of d.listTree("api")) {
    // and the routes written in TypeScript, in files at its top
    const routes = /^[^/]+\.ts$/.test(file) && (d.readFile(`api/${file}`) ?? "").includes("borgo-framework/server");
    if ((!file.endsWith(".go") && !routes) || file.endsWith("_test.go") || /(^|\/)([._]|testdata\/)/.test(file)) continue;
    const changed = d.mtime(`api/${file}`);
    if (changed !== null && changed > generated + 1000) {
      return { name, ok: false, detail: `api/${file} is newer than ${types}`, fix };
    }
  }
  return { name, ok: true, detail: "fresh" };
}

// a route written in TypeScript runs where the pages are rendered: one that
// anybody may call as often as they like is a way to slow every page
export function checkTypeScriptRoutes(d: DoctorEnv): Check | null {
  let records: { runtime?: string; pattern?: string; session?: string; limit?: unknown; permit?: unknown }[];
  try {
    records = JSON.parse(d.readFile(".borgo/api-routes.json") ?? "").routes;
  } catch {
    return null;
  }
  if (!Array.isArray(records)) return null;
  const routes = records.filter((r) => r?.runtime === "ts");
  if (!routes.length) return null;
  const name = "typescript routes";
  const open = routes.filter((r) => r.session !== "required" && !r.limit && !r.permit).map((r) => r.pattern);
  if (!open.length) return { name, ok: true, detail: `${routes.length}, each with a limit, a session or a permission` };
  return { name, ok: false, info: true, detail: `${open.slice(0, 3).join(", ")}${open.length > 3 ? ` and ${open.length - 3} more` : ""}: anybody may call ${open.length === 1 ? "it" : "them"}, without limit`, fix: 'limit: "60/1m" in the route, or session: "required"' };
}

// a member of a workspace has its packages in the root's folder, or in both
const installed = (d: DoctorEnv) => d.exists("node_modules") || d.resolve("borgo-framework/package.json") !== null;

export function checkNodeModules(d: DoctorEnv): Check | null {
  if (!d.exists("package.json")) return null;
  const name = "node_modules";
  if (!installed(d)) return { name, ok: false, detail: "missing", fix: "bun install" };
  return { name, ok: true, detail: "present" };
}

const pkgVersion = (d: DoctorEnv, path: string | null): string | null => {
  if (!path) return null;
  const raw = d.readFile(path);
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
};

export function checkDeps(d: DoctorEnv): Check | null {
  if (!d.exists("package.json") || !installed(d)) return null;
  const name = "app deps";
  const framework = pkgVersion(d, d.resolve("borgo-framework/package.json"));
  if (!framework) {
    return { name, ok: false, detail: "borgo-framework is not installed", fix: "bun install" };
  }
  const react = pkgVersion(d, d.resolve("react/package.json"));
  const reactDom = pkgVersion(d, d.resolve("react-dom/package.json"));
  if (!react || !reactDom) {
    return { name, ok: false, detail: "react and react-dom must both be installed", fix: "bun install" };
  }
  if (react !== reactDom) {
    return {
      name,
      ok: false,
      detail: `react ${react} and react-dom ${reactDom} differ`,
      fix: "align their versions in package.json, then bun install",
    };
  }
  if (!versionAtLeast(react, MIN_REACT)) {
    return {
      name,
      ok: false,
      detail: `react ${react} is older than the required ${MIN_REACT}`,
      code: "BORGO_E6001",
      fix: `bun add react@^${MIN_REACT} react-dom@^${MIN_REACT}`,
    };
  }
  const mod = d.readFile("go.mod") ?? "";
  // 2.x is borgo/v2 to Go, and 1.x borgo: another module, not another version
  const suffix = majorSuffix(framework);
  const paths = [...mod.matchAll(/^[ \t]*(?:require[ \t]+)?(github\.com\/LuigiDavideMicca\/borgo(?:\/v\d+)?)[ \t]+v\d/gm)].map((m) => m[1]!);
  if (paths.length > 0 && !paths.includes(`${BORGO_GO_MODULE}${suffix}`)) {
    return {
      name,
      ok: false,
      detail: `go.mod requires ${paths[0]}, and borgo-framework ${framework} goes with ${BORGO_GO_MODULE}${suffix}`,
      fix: "bunx borgo upgrade --write, then go mod tidy",
    };
  }
  if (d.exists("api") && !/cmd\/borgogen/.test(mod)) {
    return {
      name,
      ok: false,
      detail: "go.mod is missing the borgogen tool directive",
      fix: "add `tool github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen` to go.mod",
    };
  }
  return { name, ok: true, detail: `borgo-framework ${framework}, react ${react}` };
}

// the kinds the build makes sizes of (images-build.ts); a hidden file is not read
const RESIZED_IMAGE = /(^|\/)[^./][^/]*\.(jpe?g|png|webp|avif)$/i;

export function checkImageEncoder(d: DoctorEnv): Check | null {
  if (!d.exists("images")) return null;
  const images = d.listTree("images").filter((p) => RESIZED_IMAGE.test(p)).length;
  if (!images) return null;
  const name = "images";
  const installed = d.resolve("sharp/package.json");
  if (!installed) {
    return {
      name,
      ok: false,
      info: true,
      detail: `images/ holds ${images} image${images === 1 ? "" : "s"} and sharp is not installed: bun makes their sizes, with no avif and a larger jpeg and png`,
      fix: "bun add -d sharp",
    };
  }
  return { name, ok: true, detail: `sharp ${pkgVersion(d, installed) ?? "installed"}` };
}

const CARD_EXPORT = /\bexport\s+(?:const|let|var|function|async\s+function)\s+card\b|\bexport\s*\{[^}]*\bcard\b[^}]*\}/;
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

export function checkCardRenderer(d: DoctorEnv): Check | null {
  if (!d.exists("pages")) return null;
  const withCard = d
    .listTree("pages")
    .filter((p) => /\.[jt]sx?$/.test(p))
    .find((p) => CARD_EXPORT.test(withoutComments(d.readFile(`pages/${p}`) ?? "")));
  if (!withCard) return null;
  const name = "social cards";
  const missing = ["satori", "@resvg/resvg-wasm"].filter((pkg) => !d.resolve(`${pkg}/package.json`));
  if (missing.length) {
    return {
      name,
      ok: false,
      detail: `pages/${withCard} exports a card, and ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not installed: the boot refuses`,
      fix: "bun add satori @resvg/resvg-wasm",
    };
  }
  return { name, ok: true, detail: "satori and @resvg/resvg-wasm installed" };
}

// The page renderer's static-segment transform parses the app's pages with a
// native module, oxc-parser: one optional package per platform and C library
// (@oxc-parser/binding-linux-x64-musl on alpine, -gnu on debian). An install
// that left optional dependencies out, or node_modules copied from another
// platform, has none that loads: pages then load as written - correct, and
// without the transform's speed. `borgo start` says so once; this says it first.
const PARSER_BINDINGS: Record<string, string[]> = {
  linux: ["linux-x64-gnu", "linux-x64-musl", "linux-arm64-gnu", "linux-arm64-musl", "linux-arm-gnueabihf", "linux-arm-musleabihf", "linux-riscv64-gnu", "linux-s390x-gnu"],
  darwin: ["darwin-arm64", "darwin-x64"],
  win32: ["win32-x64-msvc", "win32-arm64-msvc"],
  freebsd: ["freebsd-x64"],
};
// a second react: nothing to the pages, and all to what asks whose page it is (react-contexts.ts)
export function checkReactCopies(d: DoctorEnv, copies: () => string[] = () => reactCopies(process.cwd())): Check | null {
  if (!d.exists("package.json") || !installed(d)) return null;
  const whose = copies();
  if (!whose.length) return null;
  const asks = d.listDir(".").some((dir) => !/^(\.|node_modules$|public$|dist$)/.test(dir) && (/\.[jt]sx?$/.test(dir) ? [dir] : d.listTree(dir).filter((file) => /\.[jt]sx?$/.test(file) && !file.includes("node_modules")).map((file) => `${dir}/${file}`)).some((file) => /borgo-framework\/(?:permissions|keep|cache)\b/.test(d.readFile(file) ?? "")));
  if (!asks) return null;
  return { name: "one react", ok: false, detail: copiesSaid(whose), fix: "one version of react for all: overrides (resolutions) in package.json, then install again" };
}

export function checkPageRenderer(d: DoctorEnv, arch: string = process.arch): Check | null {
  if (!d.exists("node_modules")) return null;
  const name = "page renderer";
  // what `borgo start` would run with: what the build here was made with, or, before there is one, what is asked
  // for. The renderer is opt-in: an app that did not ask is told nothing
  const served = d.readFile(".borgo/build-mode")?.trim() === "production";
  const asked = askedWords([], d.env, d.readFile("package.json"));
  const engine = "mistake" in asked || !served ? asked : followBuild([], d.env, d.exists(ENGINE_RECORD) ? (d.readFile(ENGINE_RECORD) ?? "") : null, d.readFile(".borgo/island-scope"));
  if ("mistake" in engine) {
    const [, detail, fix, code] = /^(.*): ((?:write|run|set|borgo start) .*) \[(BORGO_E\d+)\]$/s.exec(engine.mistake)!;
    return { name, ok: false, detail: detail!, fix: fix!, code: code! };
  }
  const switches = rendererSwitches({ ...d.env, ...engine.words, NODE_ENV: "production" });
  if (engine.said) return { name, ok: false, info: true, detail: engine.said.split(". They are")[0]!, fix: "take BORGO_SSR out of the environment for borgo's renderer" };
  if (switches.renderer !== "string") return null;
  const react = pkgVersion(d, d.resolve("react/package.json"));
  if (!react) return null;
  const unpinned = pinReason(react) as string | null;
  if (unpinned) {
    return { name, ok: false, info: true, detail: `${unpinned}: pages render with react-dom/server`, fix: `nothing is wrong; for borgo's renderer, a react of ${(PINNED_REACT as string[]).join(" or ")}` };
  }
  if (!switches.staticSegments) return { name, ok: true, detail: `borgo's renderer, react ${react}` };
  const parser = d.resolve("oxc-parser/package.json");
  const wanted = (PARSER_BINDINGS[d.platform] ?? []).filter((b) => b.split("-")[1] === arch);
  const found = wanted.filter((b) => d.resolve(`@oxc-parser/binding-${b}/package.json`));
  if (!parser || !found.length) {
    return {
      name,
      ok: false,
      info: true,
      detail: `${parser ? `oxc-parser has no binding installed for ${d.platform} ${arch} (${wanted.map((b) => `@oxc-parser/binding-${b}`).join(" or ") || "none is published"})` : "oxc-parser is not installed"}: the static-segment transform is off and pages load as written`,
      fix: "bun install, on this platform and with optional dependencies",
    };
  }
  return { name, ok: true, detail: `borgo's renderer, react ${react}; oxc-parser ${pkgVersion(d, parser) ?? "installed"} (${found.join(", ")})` };
}

// 2.0 gave a folder in parentheses a meaning, and an app that had one in 1.x
// builds without a word unless its own code links to the old address: said
// here, as a note, for each folder it applies to
export function checkRouteGroups(d: DoctorEnv): Check | null {
  if (!d.exists("pages")) return null;
  const pages = d
    .listTree("pages")
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => p.endsWith(".tsx") && !p.split("/").pop()!.startsWith("_"))
    .sort();
  const groups = [...new Set(pages.flatMap(routeGroups))].sort();
  if (!groups.length) return null;
  const example = pages.find((p) => routeGroups(p).length)!;
  const key = (file: string) => patternToKey(filePathToPattern(file));
  const old = "/" + example.replace(/\.tsx$/, "").replace(/(^|\/)index$/, "");
  return {
    name: "route groups",
    ok: true,
    info: true,
    detail: `${groups.map((group) => `pages/${group}/`).join(" and ")} ${groups.length === 1 ? "is a route group" : "are route groups"}: since 2.0 a folder in parentheses is no part of an address - pages/${example} is ${key(example)}, not ${old}`,
  };
}

// 2.0 gave a folder of pages/ named (@name) a meaning: a slot of
// the layout beside it. The build refuses one beside no layout, and one that
// has no page for a route; an app whose 1.x folder happens to pass both builds
// with the address gone, so the folders are named here, as a note
export function checkSlots(d: DoctorEnv): Check | null {
  if (!d.exists("pages")) return null;
  const folders = new Set<string>();
  for (const file of d.listTree("pages").map((p) => p.replaceAll("\\", "/"))) {
    const parts = file.split("/");
    const at = parts.findIndex((part, i) => i < parts.length - 1 && isSlotFolder(part));
    if (at >= 0 && file.endsWith(".tsx")) folders.add(parts.slice(0, at + 1).join("/"));
  }
  if (!folders.size) return null;
  const all = [...folders].sort();
  const old = "/" + all[0]!.split("/").filter((folder) => !isRouteGroup(folder)).join("/");
  return {
    name: "slots",
    ok: true,
    info: true,
    detail: `${all.map((folder) => `pages/${folder}/`).join(" and ")} ${all.length === 1 ? "is a slot" : "are slots"}: since 2.0 a folder of pages/ named ${slotFolder("name")} is a prop of the layout beside it and no part of an address - ${old} is no page`,
  };
}

// 2.0 gave `export const guard` of a page and of a layout a meaning: it runs
// before the route's loaders. A file that exported that name in 1.x for a
// purpose of its own is called as a guard now, with nothing said by the
// build: each file is listed here, as a note
const GUARD_EXPORT = /\bexport\s+(?:const|let|var|function|async\s+function)\s+guard\b|\bexport\s*\{[^}]*\bguard\b[^}]*\}/;

export function checkGuardExports(d: DoctorEnv): Check | null {
  if (!d.exists("pages")) return null;
  const files = d
    .listTree("pages")
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => p.endsWith(".tsx"))
    .filter((p) => GUARD_EXPORT.test(withoutComments(d.readFile(`pages/${p}`) ?? "")))
    .sort();
  if (!files.length) return null;
  return {
    name: "guards",
    ok: true,
    info: true,
    detail: `${files.map((p) => `pages/${p}`).join(", ")} ${files.length === 1 ? "exports" : "export"} guard: since 2.0 it runs before the loaders and actions of the page, or of every page under the layout, and is not sent to the browser`,
  };
}

// (packages) packages.ts lists third-party code built against a borgo: one
// whose range this borgo is outside of fails here, by name, before a build
// is asked to say it. Read from packages.ts itself where that can be done,
// from the record the last build left otherwise
export async function checkPackages(d: DoctorEnv): Promise<Check | null> {
  if (!d.exists("packages.ts")) return null;
  let list: Array<{ name: string; borgo: string; version?: string }> | null = null;
  let unread = "";
  try {
    list = (await d.packages?.()) ?? null;
  } catch (error) {
    unread = error instanceof Error ? error.message.split("\n")[0]! : String(error);
  }
  if (!list) {
    try {
      const record = JSON.parse(d.readFile(".borgo/packages.json") ?? "null") as { packages?: Array<{ name: string; borgo: string; version?: string }> } | null;
      list = record?.packages ?? null;
    } catch {}
  }
  if (!list) {
    return {
      name: "packages",
      ok: false,
      detail: `packages.ts cannot be read${unread ? `: ${unread}` : ""}`,
      fix: "run `borgo build`, which names what is wrong in it",
      code: "BORGO_E9001",
    };
  }
  if (!list.length) return null;
  const borgo = d.borgoVersion ?? BORGO_VERSION;
  // closed: a range or a version that cannot be read is outside
  const outside = list.filter((pkg) => inRange(contractVersion(borgo), pkg.borgo) !== true);
  const said = list.map((pkg) => `${pkg.name}${pkg.version ? ` ${pkg.version}` : ""} (borgo ${pkg.borgo})`).join(", ");
  if (outside.length) {
    return {
      name: "packages",
      ok: false,
      detail: `${outside.map((pkg) => `${pkg.name}${pkg.version ? ` ${pkg.version}` : ""} is built for borgo ${pkg.borgo}`).join(", ")}, and this is borgo ${borgo}`,
      fix: `install a version of ${outside.map((pkg) => pkg.name).join(", ")} made for borgo ${borgo}, or take the line out of packages.ts until there is one`,
      code: "BORGO_E9011",
    };
  }
  return { name: "packages", ok: true, detail: `${said} ${g.dot} \`borgo build\` prints what each one adds` };
}

// tsc passes over a folder that starts with a dot: the types borgo writes are
// read where tsconfig.json names them, and an app that does not checks its
// pages without them - api() and href() take any string - and says nothing
export function checkGeneratedTypes(d: DoctorEnv): Check | null {
  const written = [API_TYPES, PAGE_TYPES].filter((file) => d.exists(file));
  const text = written.length ? d.readFile("tsconfig.json") : null;
  const missing = text === null ? null : missingGeneratedTypes(text, written, d.filesOfTsc?.() ?? null);
  if (missing === null) return null;
  if (!missing.length) return { name: "generated types", ok: true, detail: `tsconfig.json reads ${written.join(" and ")}` };
  return {
    name: "generated types",
    ok: false,
    detail: `tsconfig.json does not read ${missing.join(" and ")}: tsc passes over a folder that starts with a dot, and checks the pages without these types`,
    fix: `run \`bunx borgo upgrade --write\`, or add ${missing.map((one) => `"${one}"`).join(" and ")} to the include of tsconfig.json`,
  };
}

// (packages) the types packages write are in .borgo/packages/, which no
// "**/*" of a tsconfig reaches: an app that has some and does not name the
// folder checks its pages without them, and says nothing
export function checkPackageTypes(d: DoctorEnv): Check | null {
  if (!d.exists(".borgo/packages")) return null;
  const written = d
    .listTree(".borgo/packages")
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => p.endsWith(".d.ts"))
    // a folder and a file a package named: shown as a terminal may be shown them
    .map((p) => terminalSafe(p, 120))
    .sort();
  if (!written.length) return null;
  const text = d.readFile("tsconfig.json");
  if (text === null) return null;
  const files = d.listTree(".borgo/packages").map((p) => `.borgo/packages/${p.replaceAll("\\", "/")}`).filter((p) => p.endsWith(".d.ts"));
  if (missingGeneratedTypes(text, files, d.filesOfTsc?.() ?? null)?.length === 0) return { name: "package types", ok: true, detail: `tsconfig.json includes the ${written.length} file${written.length === 1 ? "" : "s"} of types the packages write` };
  return {
    name: "package types",
    ok: false,
    detail: `the packages write ${written.map((p) => `.borgo/packages/${p}`).slice(0, 3).join(", ")}${written.length > 3 ? ` and ${written.length - 3} more` : ""}, and tsconfig.json does not include them: the types are not read`,
    fix: `run \`bunx borgo upgrade --write\`, or add "${PACKAGE_TYPES_INCLUDE}" to the include of tsconfig.json`,
    code: "BORGO_E6025",
  };
}

export async function runChecks(env: DoctorEnv): Promise<Check[]> {
  // four checks ask bun its version, each a process: one answer serves them
  const answers = new Map<string, { code: number; out: string }>();
  const d: DoctorEnv = {
    ...env,
    exec: (cmd) => {
      const key = JSON.stringify(cmd);
      const answer = answers.get(key) ?? env.exec(cmd);
      answers.set(key, answer);
      return answer;
    },
  };
  // each check has a code of its own (docs/errors.md), which a failure of it
  // carries in --json; one a check set itself, for a failure it names, stays
  const coded = (code: string, check: Check | null): Check | null => (check === null ? null : { ...check, code: check.code ?? code });
  const results: Array<Check | null> = [
    // toolchain
    coded("BORGO_E6002", checkBun(d)),
    coded("BORGO_E6003", checkRenderBun(d)),
    coded("BORGO_E6004", checkBunShim(d)),
    coded("BORGO_E6005", checkSecondBun(d)),
    coded("BORGO_E6006", checkEnginesBun(d)),
    coded("BORGO_E6007", checkGo(d)),
    coded("BORGO_E6008", checkNode(d)),
    coded("BORGO_E6009", checkDocker(d)),
    // machine
    coded("BORGO_E6010", await checkPortSetting(d, "PORT", 3000, "front")),
    coded("BORGO_E6011", await checkPortSetting(d, "API_PORT", 3501, "api")),
    coded("BORGO_E6012", checkDisk(d)),
    // project
    coded("BORGO_E6013", checkApiBinary(d)),
    coded("BORGO_E6014", checkApiTypes(d)),
    coded("BORGO_E6028", checkTypeScriptRoutes(d)),
    coded("BORGO_E6027", checkGeneratedTypes(d)),
    coded("BORGO_E6015", checkNodeModules(d)),
    coded("BORGO_E6016", checkDeps(d)),
    coded("BORGO_E6017", checkImageEncoder(d)),
    coded("BORGO_E6018", checkCardRenderer(d)),
    coded("BORGO_E6026", checkPageRenderer(d)),
    coded("BORGO_E4213", checkReactCopies(d)),
    coded("BORGO_E6021", checkRouteGroups(d)),
    coded("BORGO_E6022", checkSlots(d)),
    coded("BORGO_E6023", checkGuardExports(d)),
    coded("BORGO_E6024", await checkPackages(d)),
    coded("BORGO_E6025", checkPackageTypes(d)),
    coded("BORGO_E6019", checkWritable(d)),
    coded("BORGO_E6020", checkPlaywright(d)),
  ];
  return results.filter((r): r is Check => r !== null);
}

// a note is never a failure: it stays out of the exit code
export const isFailure = (r: Check) => !r.ok && !r.info;

// What `borgo doctor --json` prints: one object on stdout, in place of the
// list. "note" is a check that has something to say and is not a broken
// environment - it never counts towards the exit code. The shape is
// documented in docs/dev-experience.md and carries a version
export const DOCTOR_REPORT_VERSION = 1;

export type DoctorReport = {
  version: typeof DOCTOR_REPORT_VERSION;
  ok: boolean;
  failed: number;
  notes: number;
  checks: Array<{ name: string; status: "pass" | "note" | "fail"; detail: string; fix?: string; code?: string }>;
  // false outside a borgo app, where the project checks are skipped
  inApp?: boolean;
};

export function doctorReport(results: readonly Check[], inApp?: boolean): DoctorReport {
  const failed = results.filter(isFailure).length;
  return {
    version: DOCTOR_REPORT_VERSION,
    ok: failed === 0,
    failed,
    notes: results.filter((r) => !r.ok && r.info).length,
    checks: results.map((r) => ({
      name: r.name,
      status: r.ok ? ("pass" as const) : r.info ? ("note" as const) : ("fail" as const),
      detail: r.detail,
      ...(!r.ok && r.fix ? { fix: r.fix } : {}),
      ...(!r.ok && r.code ? { code: r.code } : {}),
    })),
    ...(inApp === undefined ? {} : { inApp }),
  };
}

export async function doctor(d: DoctorEnv = realEnv(), { json = false }: { json?: boolean } = {}): Promise<number> {
  if (json) {
    const report = doctorReport(await runChecks(d), d.exists("package.json"));
    console.log(JSON.stringify(report, null, 2));
    return report.failed ? 1 : 0;
  }
  console.log(`\n  ${banner("doctor")}\n`);
  const results = await runChecks(d);
  const width = Math.max(...results.map((r) => r.name.length));
  for (const r of results) {
    // a note is neither green nor red, so an absent docker cannot read as a broken machine
    const mark = r.ok ? c.sage(g.ok) : r.info ? c.blue(g.dot) : c.red(g.err);
    const detail = r.ok || r.info ? c.dim(r.detail) : r.detail;
    console.log(`  ${mark} ${r.name.padEnd(width)}  ${detail}`);
    if (!r.ok && r.fix) {
      const arrow = r.info ? c.blue(g.arrow) : c.terracotta(g.arrow);
      console.log(`    ${arrow} ${r.fix}`);
    }
  }
  if (!d.exists("package.json")) {
    console.log(`\n  ${c.dim("not inside a borgo app, project checks skipped")}`);
  }
  const failed = results.filter(isFailure).length;
  const notes = results.filter((r) => !r.ok && r.info).length;
  const noted = notes ? c.dim(` (${notes} ${notes === 1 ? "note" : "notes"})`) : "";
  console.log(
    failed
      ? `\n  ${c.red(g.err)} ${failed} of ${results.length} checks failed${noted}\n`
      : `\n  ${c.sage(g.ok)} all ${results.length} checks passed${noted}\n`,
  );
  return failed ? 1 : 0;
}

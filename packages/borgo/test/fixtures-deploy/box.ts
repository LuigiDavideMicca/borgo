// The box of the deploy push tests: a folder of this machine, an ssh that is
// a script running the command here (fake-ssh.ts) and a docker that writes
// down what it was asked. No socket is opened and no real host is named.
// The script is run by the bun that runs the tests (process.execPath), not by
// the name "bun": where that name is a .cmd of npm, Bun.spawn refuses to hand
// it a script, as it should.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeYml } from "../../src/deploy";
import { deployPush, PushError, sshTransport, type PushOptions, type RemoteResult } from "../../src/deploy-push";

export const SECRET = "s3cr3t-VALUE-that-must-never-leave-0123456789abcdef";
export const sh = Bun.which("sh");
export const hasGit = Bun.which("git") !== null;
// the "box" runs sh scripts: where there is no sh (a bare Windows) these are skipped, and said so
export const boxed = sh !== null && hasGit;

export const roots: string[] = [];
export const sweep = () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
};

// a path sh and the patterns of the command both take: /c/Users/... on Windows
export const posix = (p: string) => (process.platform === "win32" ? `/${p[0]!.toLowerCase()}${p.slice(2).replace(/\\/g, "/")}` : p);

export const git = (dir: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};

export type Box = {
  app: string;
  box: string;
  path: string;
  options: (extra?: Partial<PushOptions>) => PushOptions;
  push: (extra?: Partial<PushOptions>, env?: Record<string, string>) => Promise<{ code: number; out: string; error?: PushError }>;
  // what the stand-in ssh and docker are started with
  env: Record<string, string>;
  // one script run on the box as ssh would, outside any push
  run: (script: string, env?: Record<string, string>) => Promise<RemoteResult>;
  sshLog: () => string[][];
  // every docker command but the reads (ps, version)
  dockerAll: () => string[];
  dockerLog: () => string[];
  running: () => string;
  read: (rel: string) => string;
};

export function makeBox(): Box {
  const root = mkdtempSync(join(tmpdir(), "borgo-push-"));
  roots.push(root);
  const app = join(root, "app");
  const box = join(root, "box");
  const bin = join(root, "bin");
  for (const d of [app, box, bin, join(app, "pages"), join(app, "node_modules", "x")]) mkdirSync(d, { recursive: true });
  // written with unix line ends whatever the checkout made of it: sh reads it
  writeFileSync(join(bin, "docker"), readFileSync(join(import.meta.dir, "docker"), "utf8").replace(/\r\n/g, "\n"));
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "my-app", scripts: { start: "borgo start" } }));
  writeFileSync(join(app, "Dockerfile"), "FROM scratch\nCOPY . .\n");
  writeFileSync(join(app, "docker-compose.yml"), composeYml({ name: "my-app", port: "3000", apiPort: "3501", secret: "x".repeat(40), database: true, background: false }));
  writeFileSync(join(app, "pages", "index.tsx"), "export default () => <h1>one</h1>;\n");
  writeFileSync(join(app, ".gitignore"), "node_modules\n.env\ndist\n");
  writeFileSync(join(app, ".env"), `SESSION_SECRET=${SECRET}\n`);
  writeFileSync(join(app, "node_modules", "x", "index.js"), "module.exports = 1;\n");
  git(app, "init", "-q");
  git(app, "add", "-A");
  git(app, "commit", "-q", "-m", "one");
  const path = `${posix(box)}/srv/my-app`;
  const env = {
    FAKE_SSH_LOG: join(root, "ssh.log"),
    FAKE_DOCKER_LOG: posix(join(root, "docker.log")),
    FAKE_RUNNING: posix(join(root, "running")),
    FAKE_BIN: bin,
    FAKE_VOLUMES: posix(join(root, "volumes")),
  };
  writeFileSync(env.FAKE_SSH_LOG, "");
  writeFileSync(join(root, "docker.log"), "");
  writeFileSync(join(root, "running"), "");
  writeFileSync(join(root, "volumes"), "");
  const options = (extra: Partial<PushOptions> = {}): PushOptions => ({
    host: "deploy@box.test",
    path,
    remove: false,
    dryRun: false,
    allowDirty: false,
    acceptNewHostKey: false,
    rollback: false,
    list: false,
    unlock: false,
    keep: 5,
    wait: 30,
    ...extra,
  });
  let tick = 0;
  return {
    app,
    box,
    path,
    options,
    async push(extra = {}, more = {}) {
      const o = options(extra);
      const lines: string[] = [];
      try {
        // every push a second later than the one before: the ids are in order
        const now = new Date(Date.UTC(2026, 11, 24, 10, 0, tick++));
        const code = await deployPush(o, { dir: app, log: (l) => lines.push(l), now: () => now, transport: sshTransport(o, [process.execPath, join(import.meta.dir, "fake-ssh.ts")], 60_000, { ...process.env, ...env, ...more }) });
        return { code, out: lines.join("\n") };
      } catch (error) {
        if (!(error instanceof PushError)) throw error;
        return { code: 1, out: lines.join("\n"), error };
      }
    },
    sshLog: () =>
      readFileSync(env.FAKE_SSH_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]),
    env,
    run: (script, more = {}) => sshTransport(options(), [process.execPath, join(import.meta.dir, "fake-ssh.ts")], 60_000, { ...process.env, ...env, ...more })(script),
    dockerLog: () =>
      readFileSync(join(root, "docker.log"), "utf8")
        .split("\n")
        .filter((l) => l !== "" && !l.includes(" docker ps ")),
    dockerAll: () => readFileSync(join(root, "docker.log"), "utf8").split("\n").filter(Boolean),
    running: () => readFileSync(join(root, "running"), "utf8").trim(),
    read: (rel) => readFileSync(join(box, "srv", "my-app", rel), "utf8").trim(),
  };
}

export const edit = (b: Box, text: string, message: string) => {
  writeFileSync(join(b.app, "pages", "index.tsx"), `export default () => <h1>${text}</h1>;\n`);
  git(b.app, "commit", "-q", "-am", message);
};

// every file under dir, with its size: what a run that changes nothing leaves as it was
export const snapshot = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${p} ${statSync(p).size}`);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
};


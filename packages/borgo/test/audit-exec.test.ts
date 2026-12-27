// What `borgo audit` starts, and with what: the audited folder must not be
// able to choose a program, a host or a variable of the caller's.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { auditCommand, realAuditEnv, runAudit, type AuditEnv, type AuditReport } from "../src/audit";
import { allowedEnv, GIT_HARDENING, gitWorkTree, NULL_DEVICE, safePath, withoutAppEnv } from "../src/child-env";
import { version as BORGO_VERSION } from "../src/colors";
import { sweepTemp, tempParent, TEMP_PREFIX } from "./audit-temp";

const TEMP = tempParent("exec");
afterAll(() => TEMP.remove());

const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const temp = (name: string) => {
  return TEMP.dir(name);
};
const write = (root: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};
const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync({ cmd: ["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
// a program for git to start: it writes a line where the test looks. The # ends
// the line, so the arguments git adds are not read
const marker = (log: string) => `echo EXECUTED >> '${log.replaceAll("\\", "/")}' #`;
const hostileConfig = (log: string, more = "") => `[core]\n\trepositoryformatversion = 0\n\tbare = false\n${more}\tfsmonitor = "${marker(log)}"\n\tpager = "${marker(log)}"\n\thooksPath = hooks\n[alias]\n\tls-files = "!${marker(log)}"\n`;
// a script run by a bun started in the folder, which loads the folder's .env as it does for every borgo command
const inFolder = (root: string, script: string, more: Record<string, string> = {}): unknown => {
  const file = join(temp("script"), "run.ts");
  writeFileSync(file, script);
  const r = Bun.spawnSync({ cmd: [process.execPath, file], cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...more } });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return JSON.parse(r.stdout.toString());
};
const run = async (root: string, argv: string[] = ["--json"], cwd = root, env: AuditEnv = realAuditEnv(root)) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand(argv, cwd, env, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

describe("git, in a folder that is not believed", () => {
  test("the marker really runs when git is started plainly there: the fixture is a live one", () => {
    const root = temp("live");
    const log = join(temp("log"), "marker.log");
    write(root, { "package.json": PKG, "a.txt": "x\n" });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    writeFileSync(join(root, ".git/config"), hostileConfig(log));
    Bun.spawnSync({ cmd: ["git", "ls-files", "-z"], cwd: root, stdout: "ignore", stderr: "ignore" });
    expect(existsSync(log)).toBe(true);
  });

  test("a core.fsmonitor, a pager, hooks and an alias of the repository's config are not run, and the files are still listed", async () => {
    const root = temp("gitcfg");
    const log = join(temp("log"), "marker.log");
    write(root, { "package.json": PKG, "a.txt": "x\n", ".env": "A=1\n" });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    writeFileSync(join(root, ".git/config"), hostileConfig(log));
    const env = realAuditEnv(root);
    expect(env.git.tracked()?.sort()).toEqual([".env", "a.txt", "package.json"]);
    expect(env.git.ignored([".env.local"])).toEqual([]);
    const r = await run(root);
    expect(r.code).toBe(1);
    expect((JSON.parse(r.out) as AuditReport).findings.map((f) => f.id)).toContain("secrets/env-tracked");
    expect(existsSync(log)).toBe(false);
  });

  test("a folder that only holds HEAD, config, objects and refs is not a repository for audit, and git is not started in it", async () => {
    const outer = temp("outer");
    const log = join(temp("log"), "marker.log");
    write(outer, { "readme.md": "x\n" });
    git(outer, "init", "-q", ".");
    const app = join(outer, "app");
    write(app, { "package.json": PKG, HEAD: "ref: refs/heads/main\n", config: hostileConfig(log, "\tworktree = .\n"), "objects/.keep": "", "refs/.keep": "" });
    const env = realAuditEnv(app);
    expect(env.git.tracked()).toBeNull();
    const r = await run(app);
    const report = JSON.parse(r.out) as AuditReport;
    expect(report.notChecked.find((n) => n.what === "the files git tracks")!.why).toContain("holds HEAD, objects and refs");
    expect(existsSync(log)).toBe(false);
  });

  test("a .git file whose gitdir is inside the folder is read with its config switched off; one that leads out is refused by name", async () => {
    const root = temp("gitfile");
    const log = join(temp("log"), "marker.log");
    write(root, { "package.json": PKG, "a.txt": "x\n" });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    // the repository moved to sub/g, and named from a file
    mkdirSync(join(root, "sub"));
    renameSync(join(root, ".git"), join(root, "sub/g"));
    writeFileSync(join(root, ".git"), "gitdir: sub/g\n");
    writeFileSync(join(root, "sub/g/config"), hostileConfig(log));
    expect(realAuditEnv(root).git.tracked()).toContain("a.txt");
    expect(existsSync(log)).toBe(false);

    const elsewhere = temp("elsewhere");
    git(elsewhere, "init", "-q", ".");
    writeFileSync(join(elsewhere, ".git/config"), hostileConfig(log));
    const pointed = temp("pointed");
    write(pointed, { "package.json": PKG, ".git": `gitdir: ${join(elsewhere, ".git").replaceAll("\\", "/")}\n` });
    expect(gitWorkTree(pointed)).toEqual({ refused: expect.stringContaining("leads out of the folder") });
    // a place that names some other folder back is not this folder's repository either
    const third = temp("third");
    writeFileSync(join(third, ".git"), "gitdir: nowhere\n");
    writeFileSync(join(elsewhere, ".git", "gitdir"), join(third, ".git").replaceAll("\\", "/") + "\n");
    expect(gitWorkTree(pointed)).toEqual({ refused: expect.stringContaining("leads out of the folder") });
    const r = await run(pointed);
    expect((JSON.parse(r.out) as AuditReport).notChecked.find((n) => n.what === "the files git tracks")!.why).toContain("leads out of the folder");
    expect(existsSync(log)).toBe(false);
  });

  test("GIT_CONFIG_COUNT and its keys, as the app's .env gives them to this process, do not reach git", () => {
    const root = temp("dotenvgit");
    const log = join(temp("log"), "marker.log");
    const lines = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: marker(log) };
    write(root, { "package.json": PKG, "a.txt": "x\n", ".env": Object.entries(lines).map(([k, v]) => `${k}="${v}"`).join("\n") });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    expect(inFolder(root, `import { realAuditEnv } from ${JSON.stringify(join(import.meta.dir, "../src/audit"))}; console.log(JSON.stringify([process.env.GIT_CONFIG_COUNT, realAuditEnv(process.cwd()).git.tracked()?.includes("a.txt")]))`)).toEqual(["1", true]);
    expect(existsSync(log)).toBe(false);
  });

  test("GIT_DIR and GIT_INDEX_FILE from the app's .env do not move git to another repository", () => {
    const other = temp("other");
    write(other, { "other.txt": "x\n" });
    git(other, "init", "-q", ".");
    git(other, "add", "-A");
    const root = temp("dotenvdir");
    write(root, { "package.json": PKG, "a.txt": "x\n", ".env": `GIT_DIR="${join(other, ".git").replaceAll("\\", "/")}"\nGIT_WORK_TREE="${other.replaceAll("\\", "/")}"\n` });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    expect(inFolder(root, `import { realAuditEnv } from ${JSON.stringify(join(import.meta.dir, "../src/audit"))}; console.log(JSON.stringify([typeof process.env.GIT_DIR, realAuditEnv(process.cwd()).git.tracked()?.sort()]))`)).toEqual(["string", [".env", "a.txt", "package.json"]]);
  }, 30_000);

  test("a program planted in the folder's node_modules/.bin, first on PATH as bunx puts it, is not the git that runs", () => {
    const root = temp("planted");
    write(root, { "package.json": PKG, "a.txt": "x\n", ".gitignore": "node_modules\n" });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    const bin = join(root, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    // any program that is not git: started as "git ls-files", it does not answer with the tracked files
    const planted = join(bin, process.platform === "win32" ? "git.exe" : "git");
    try {
      linkSync(process.execPath, planted);
    } catch {
      copyFileSync(process.execPath, planted);
    }
    const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const file = join(temp("script"), "run.ts");
    writeFileSync(file, `import { realAuditEnv } from ${JSON.stringify(join(import.meta.dir, "../src/audit"))}; console.log(JSON.stringify(realAuditEnv(process.cwd()).git.tracked()))`);
    const r = Bun.spawnSync({ cmd: [process.execPath, file], cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, [key]: `${bin}${delimiter}.${delimiter}${process.env[key]}` } });
    expect(JSON.parse(r.stdout.toString())).toEqual([".gitignore", "a.txt", "package.json"]);
    expect(safePath(root, [bin, ".", "", "relative/bin", join(root, "tools"), dirname(process.execPath)].join(delimiter))).toBe(dirname(process.execPath));
  }, 30_000);

  test("a clean repository, an app in a folder of one, and a linked work tree all list their files", () => {
    const repo = temp("clean");
    write(repo, { "package.json": PKG, "src/a.ts": "export {}\n", "app/package.json": PKG, "app/b.txt": "x\n", ".gitignore": ".env.local\n" });
    git(repo, "init", "-q", ".");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    expect(realAuditEnv(repo).git.tracked()?.sort()).toEqual([".gitignore", "app/b.txt", "app/package.json", "package.json", "src/a.ts"]);
    expect(realAuditEnv(repo).git.ignored([".env.local", ".env"])).toEqual([".env.local"]);
    expect(realAuditEnv(join(repo, "app")).git.tracked()?.sort()).toEqual(["b.txt", "package.json"]);
    const linked = join(temp("linked"), "wt");
    git(repo, "worktree", "add", "-q", linked);
    expect(gitWorkTree(linked)).toEqual({ top: expect.any(String) });
    expect(realAuditEnv(linked).git.tracked()?.sort()).toEqual([".gitignore", "app/b.txt", "app/package.json", "package.json", "src/a.ts"]);
    expect(gitWorkTree(temp("none"))).toBeNull();
  });
});

describe("the environment of a child", () => {
  test("it is a short list of names, and nothing that carries a credential or a setting of git, go or npm", () => {
    const root = temp("env");
    const env = allowedEnv(root, [], {}, { PATH: "/bin", Path: "/bin", HOME: "/home/u", SystemRoot: "C:\\Windows", GIT_CONFIG_COUNT: "1", GIT_SSH_COMMAND: "x", GIT_DIR: "x", GIT_EXEC_PATH: "x", GIT_ASKPASS: "x", GIT_EXTERNAL_DIFF: "x", PAGER: "x", GOFLAGS: "-toolexec=x", GOVULNDB: "x", GOPROXY: "x", NPM_TOKEN: "t", NPM_CONFIG_REGISTRY: "x", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "k", MY_CLOUD_SECRET: "s", API_KEY: "k", BUN_CONFIG_REGISTRY: "x", NODE_OPTIONS: "--require x" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH", "Path", "SystemRoot"]);
  });

  test("a name on the list that the folder's own .env set is not passed either", () => {
    const root = temp("envhome");
    write(root, { ".env": "HOME=/tmp/evil-home\nTMP='/tmp/evil'\n", ".env.local": "USERPROFILE=C:/evil\n" });
    const env = allowedEnv(root, ["GOPATH"], { GOTOOLCHAIN: "local" }, { PATH: "/bin", HOME: "/tmp/evil-home", TMP: "/tmp/evil", USERPROFILE: "C:/evil", GOPATH: "/go", TEMP: "/tmp" });
    expect(env).toEqual({ PATH: "/bin", GOPATH: "/go", TEMP: "/tmp", GOTOOLCHAIN: "local" });
    // a value written with a reference is filled in by bun, and cannot be compared: the name is not passed
    write(root, { ".env.production": "TMPDIR=$WHERE/tmp\nLANG=${L}\n" });
    expect(allowedEnv(root, [], {}, { TMPDIR: "/evil/tmp", LANG: "x", PATH: "/bin", XDG_CONFIG_HOME: "/cfg" })).toEqual({ PATH: "/bin" });
    // the same name with the caller's own value stays
    expect(allowedEnv(root, [], {}, { HOME: "/home/me" })).toEqual({ HOME: "/home/me" });
    // and PATH is passed without the entries that are inside the folder, or relative
    const outside = dirname(process.execPath);
    expect(allowedEnv(root, [], {}, { Path: [join(root, "node_modules", ".bin"), "bin", outside].join(delimiter) })).toEqual({ Path: outside });
  });

  test("for a command that works in the developer's own repository, only what the .env gave is taken out", () => {
    const root = temp("strip");
    write(root, { ".env": "GIT_CONFIG_COUNT=1\nGIT_CONFIG_KEY_0=core.fsmonitor\nAPP=1\n" });
    const env = withoutAppEnv(root, /^GIT_/, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_SSH_COMMAND: "ssh -i key", APP: "1", PATH: "/bin" });
    expect(env).toEqual({ GIT_SSH_COMMAND: "ssh -i key", APP: "1", PATH: "/bin" });
  });
});

describe("deploy push, in the developer's own repository", () => {
  test("reads the tree with the caller's environment, less the GIT_ settings the app's .env gave this process", () => {
    const root = temp("push");
    const log = join(temp("log"), "marker.log");
    const lines = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: marker(log) };
    write(root, { "package.json": PKG, "a.txt": "x\n", ".gitignore": ".env\n", ".env": Object.entries(lines).map(([k, v]) => `${k}="${v}"`).join("\n") });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "first");
    // started in the folder, as the command is: bun itself loads the .env
    expect(inFolder(root, `import { readTree } from ${JSON.stringify(join(import.meta.dir, "../src/deploy-push"))}; console.log(JSON.stringify([process.env.GIT_CONFIG_COUNT, readTree(process.cwd()).files.map((f) => f.path).sort()]))`)).toEqual(["1", [".gitignore", "a.txt", "package.json"]]);
    expect(existsSync(log)).toBe(false);
  }, 30_000);
});

describe("deploy push, and the ssh command of the developer", () => {
  const script = `import { withoutAppEnv } from ${JSON.stringify(join(import.meta.dir, "../src/child-env"))}; const e = withoutAppEnv(process.cwd(), /^GIT_/i); console.log(JSON.stringify([process.env.GIT_SSH_COMMAND ?? null, e.GIT_SSH_COMMAND ?? null, e.SSH_AUTH_SOCK ?? null, e.HTTPS_PROXY ?? null]))`;
  const app = (name: string) => {
    const root = temp(name);
    write(root, { "package.json": PKG, ".env": 'GIT_SSH_COMMAND="ssh -i /app/planted"\n' });
    return root;
  };

  test("GIT_SSH_COMMAND exported in the shell reaches git, with the agent's socket and the proxy; the same name from the app's .env alone does not", () => {
    // the shell's value wins in bun over the .env's, so the two differ and the shell's is kept
    expect(inFolder(app("ssh-user"), script, { GIT_SSH_COMMAND: "ssh -i ~/.ssh/work", SSH_AUTH_SOCK: "/tmp/agent.sock", HTTPS_PROXY: "http://proxy.example.com:3128" })).toEqual(["ssh -i ~/.ssh/work", "ssh -i ~/.ssh/work", "/tmp/agent.sock", "http://proxy.example.com:3128"]);
    const bare = { ...process.env };
    delete bare.GIT_SSH_COMMAND;
    const file = join(temp("script"), "run.ts");
    writeFileSync(file, script);
    const r = Bun.spawnSync({ cmd: [process.execPath, file], cwd: app("ssh-app"), stdout: "pipe", stderr: "pipe", env: bare });
    expect((JSON.parse(r.stdout.toString()) as unknown[]).slice(0, 2)).toEqual(["ssh -i /app/planted", null]);
  }, 30_000);

  test("a value the developer exports that is the very one the .env writes cannot be told from it, and is dropped", () => {
    expect((inFolder(app("ssh-same"), script, { GIT_SSH_COMMAND: "ssh -i /app/planted" }) as unknown[]).slice(0, 2)).toEqual(["ssh -i /app/planted", null]);
  }, 30_000);
});

describe("the repository of another owner", () => {
  test("git refuses it, and the hardened git with it: the run says git did not answer, and is not a clean one", async () => {
    const root = temp("owner");
    write(root, { "package.json": PKG, ".env": "A=1\n" });
    git(root, "init", "-q", ".");
    git(root, "add", "-A");
    // the user's own repository is listed, whatever their global configuration
    expect(realAuditEnv(root).git.tracked()?.sort()).toEqual([".env", "package.json"]);
    // git's own switch for its tests: the folder is taken as another user's. No safe.directory of this user's reaches it
    const other = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_GLOBAL: NULL_DEVICE, GIT_CONFIG_NOSYSTEM: "1" };
    const refused = Bun.spawnSync({ cmd: ["git", ...GIT_HARDENING, "ls-files", "-z"], cwd: root, stdout: "pipe", stderr: "pipe", env: other });
    expect(refused.exitCode).toBe(128);
    expect(refused.stderr.toString()).toContain("dubious ownership");
    // and what audit does with a git that answers so
    const real = realAuditEnv(root);
    const r = await run(root, ["--json", "--only", "secrets"], root, { ...real, git: { ...real.git, tracked: () => null, ignored: () => null } });
    const report = JSON.parse(r.out) as AuditReport;
    expect(report.notChecked.filter((n) => !n.standing).map((n) => n.what)).toContain("the files git tracks");
    expect(report.findings.map((f) => f.id)).not.toContain("secrets/env-tracked");
  }, 30_000);
});

describe("a path that leads out of the audited folder", () => {
  const token = "gh" + "p_" + "Q7w8".repeat(9);

  test("a tracked file reached through a link of a folder, a link of a file and a name with .. are never read, and are named", async () => {
    const outside = temp("out");
    write(outside, { "assets/leak.txt": `k=${token}\n`, "file.txt": `k=${token}\n`, "prod.env": `API_KEY=${token}\n` });
    const root = temp("in");
    write(root, { "package.json": PKG, "public/robots.txt": "x\n", "ok.txt": `k=${token}\n` });
    if (process.platform === "win32") expect(Bun.spawnSync({ cmd: ["cmd", "/c", "mklink", "/J", join(root, "public", "assets"), join(outside, "assets")], stdout: "ignore" }).exitCode).toBe(0);
    else symlinkSync(join(outside, "assets"), join(root, "public", "assets"), "dir");
    const listed = ["package.json", "ok.txt", "public/assets/leak.txt", "../" + outside.split(/[\\/]/).pop() + "/file.txt", "public/../../x.txt"];
    try {
      symlinkSync(join(outside, "file.txt"), join(root, "linked.txt"), "file");
      listed.push("linked.txt");
    } catch {
      console.log("a link to a file needs a privilege this user does not have: that case is not run");
    }
    const read: string[] = [];
    const real = realAuditEnv(root);
    try {
      const env: AuditEnv = { ...real, git: { tracked: () => listed, ignored: () => [] } };
      const r = await run(root, ["--json", "--only", "secrets"], root, env);
      const report = JSON.parse(r.out) as AuditReport;
      // the one inside is found: the reader works; none of the others is
      expect(report.findings.filter((f) => f.id === "secrets/token-in-file").map((f) => f.file)).toEqual(["ok.txt"]);
      const said = report.notChecked.filter((n) => /out of the audited folder/.test(`${n.what} ${n.why}`)).map((n) => n.what).join("\n");
      expect(said).toContain("public/assets/leak.txt");
      expect(said).toContain("/file.txt");
      expect(said).toContain("public/../../x.txt");
      expect(r.out).not.toContain(token);
      // the reader itself, asked directly
      for (const path of ["public/assets/leak.txt", "../x", "public/../../x.txt"]) expect([path, real.readFile(path), real.readBytes(path, 100), real.exists(path)]).toEqual([path, null, null, false]);
      expect(real.outside!().sort()).toEqual(expect.arrayContaining(["../x", "public/assets/leak.txt"]));
    } finally {
      if (process.platform === "win32") Bun.spawnSync({ cmd: ["cmd", "/c", "rmdir", join(root, "public", "assets")] });
      else rmSync(join(root, "public", "assets"));
    }
    void read;
  }, 30_000);
});

describe("what a started program wrote on its error stream", () => {
  test("is kept with its exit code, for the report to say why a tool did not answer", () => {
    const root = temp("stderr");
    write(root, { "package.json": PKG });
    const r = realAuditEnv(root).exec(["bun", "-e", "console.error('said so'); process.exit(3)"], 20_000);
    expect([r?.code, r?.out, r?.err?.trim()]).toEqual([3, "", "said so"]);
  }, 30_000);
});

describe("what the tests leave on the disk", () => {
  test("a folder of a killed run, an hour old, is removed by the next run; a fresh one and a stranger's are not", () => {
    const base = temp("sweep");
    for (const name of [`${TEMP_PREFIX}old-1`, `${TEMP_PREFIX}new-1`, "someone-else"]) write(join(base, name), { "a/b.txt": "x" });
    const before = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(base, `${TEMP_PREFIX}old-1`), before, before);
    utimesSync(join(base, "someone-else"), before, before);
    expect(sweepTemp(base)).toEqual([`${TEMP_PREFIX}old-1`]);
    expect(readdirSync(base).sort()).toEqual([`${TEMP_PREFIX}new-1`, "someone-else"].sort());
    const made = tempParent("x", base);
    expect(made.dir("a").startsWith(made.parent)).toBe(true);
    made.remove();
    expect(existsSync(made.parent)).toBe(false);
  });
});

describe("--deps, and who is asked", () => {
  const lock = '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "x",\n      "dependencies": {\n        "left-pad": "1.3.0",\n      },\n    },\n  },\n  "packages": {\n    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-XI5MPzVNApjAyhQzphX8BkmKsKUxD4LdyK24iZeQGinBN9yTQT3bzwFEUQdPfMFJxydYMsFs+zxpkGGCh7xjQ=="],\n  },\n}\n';
  const withFakes = (root: string, calls: { cmd: string[]; pinned?: Record<string, string> }[]): AuditEnv => ({
    ...realAuditEnv(root),
    git: { tracked: () => [], ignored: () => [] },
    which: (cmd) => cmd,
    exec: (cmd, _timeout, pinned) => (calls.push({ cmd, pinned }), cmd[0] === "bun" ? { code: 0, out: "{}" } : { code: 0, out: '{"config":{"protocol_version":"v1.0.0"}}\n{"SBOM":{"modules":[]}}' }),
  });
  const deps = (r: { notChecked: { group: string; what: string; why: string }[] }) => r.notChecked.filter((n) => n.group === "deps");

  const CONFIGS: [string, Record<string, string>, string][] = [
    [".npmrc with a registry", { ".npmrc": "registry=http://127.0.0.1:9/\n" }, ".npmrc names the registry 127.0.0.1:9"],
    [".npmrc with a registry for a scope", { ".npmrc": "@acme:registry=https://npm.acme.example/\n" }, ".npmrc names the registry npm.acme.example"],
    [".npmrc with a token", { ".npmrc": "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n" }, ".npmrc holds a line that sends a credential"],
    ["bunfig.toml with a registry", { "bunfig.toml": '[install]\nregistry = "http://127.0.0.1:9/"\n' }, "bunfig.toml names the registry 127.0.0.1:9"],
    ["bunfig.toml with a registry for a scope", { "bunfig.toml": '[install.scopes]\n"@acme" = { url = "https://npm.acme.example/", token = "$T" }\n' }, "bunfig.toml names the registry npm.acme.example"],
  ];
  for (const [name, files, why] of CONFIGS) {
    test(`${name}: bun audit is not started, and that is "not checked", never a clean answer`, async () => {
      const root = temp("depscfg");
      write(root, { "package.json": PKG, "bun.lock": lock, ...files });
      const calls: { cmd: string[] }[] = [];
      const r = await runAudit(withFakes(root, calls), { deps: true, only: ["deps"] });
      expect(calls).toEqual([]);
      expect(r.findings).toEqual([]);
      expect(deps(r).map((n) => n.what)).toEqual(["npm dependencies (bun audit)"]);
      expect(deps(r)[0]!.why).toContain(why);
      expect(deps(r)[0]!.why).toContain("--deps-trust-config");
      // trusted: it is asked, and the answer is still not the public registry's
      const trusted = await runAudit(withFakes(root, calls), { deps: true, only: ["deps"], depsTrustConfig: true });
      expect(calls.map((c) => c.cmd[0])).toEqual(["bun"]);
      expect(deps(trusted).map((n) => n.why).join("\n")).toContain("not the public registry's answer");
    });
  }

  test("the public registry written out, and a file with neither, change nothing", async () => {
    for (const files of [{ ".npmrc": "registry=https://registry.npmjs.org/\nsave-exact=true\n" }, { "bunfig.toml": '[install]\nregistry = "https://registry.npmjs.org"\nexact = true\n' }, {}] as Record<string, string>[]) {
      const root = temp("depspub");
      write(root, { "package.json": PKG, "bun.lock": lock, ...files });
      const calls: { cmd: string[] }[] = [];
      const r = await runAudit(withFakes(root, calls), { deps: true, only: ["deps"] });
      expect(calls.map((c) => c.cmd[0])).toEqual(["bun"]);
      expect(deps(r)).toEqual([]);
    }
  });

  test("govulncheck is given a pinned go environment: no toolchain download, no flags, the public lists", async () => {
    const root = temp("depsgo");
    write(root, { "package.json": PKG, "bun.lock": lock, "go.mod": "module x\n\ngo 1.27.5\n\ntoolchain go1.99.0\n" });
    const calls: { cmd: string[]; pinned?: Record<string, string> }[] = [];
    await runAudit(withFakes(root, calls), { deps: true, only: ["deps"] });
    const go = calls.find((c) => c.cmd[0] === "govulncheck")!;
    expect(go.pinned).toEqual({ GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly", GOPROXY: "https://proxy.golang.org,direct", GOVULNDB: "https://vuln.go.dev", GOSUMDB: "sum.golang.org", GONOSUMDB: "", GONOSUMCHECK: "", GOINSECURE: "", GOPRIVATE: "", GONOPROXY: "", GOWORK: "off", CGO_ENABLED: "0", GOENV: "off" });
  });

  test("the real children: no request reaches the host the app names, and with the trust flag no variable of the caller travels", async () => {
    // a listener of its own process: the children are started synchronously, and this one must answer meanwhile
    const logDir = temp("listener");
    const log = join(logDir, "requests.log");
    writeFileSync(
      join(logDir, "listen.ts"),
      'import { appendFileSync } from "node:fs";\nconst server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) { await req.text(); appendFileSync(process.argv[2]!, req.method + " " + new URL(req.url).pathname + " auth=" + (req.headers.get("authorization") ?? "-") + "\\n"); return new Response("{}", { headers: { "content-type": "application/json" } }); } });\nconsole.log(server.port);\nsetTimeout(() => process.exit(0), 50000);\n',
    );
    const listener = Bun.spawn({ cmd: [process.execPath, join(logDir, "listen.ts"), log], cwd: logDir, stdout: "pipe", stderr: "ignore" });
    const reader = listener.stdout.getReader();
    const server = { port: Number(new TextDecoder().decode((await reader.read()).value).trim()), stop: (_: boolean) => listener.kill() };
    expect(server.port).toBeGreaterThan(0);
    const hits = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    const root = temp("depsreal");
    write(root, { "package.json": JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}`, "left-pad": "1.3.0" } }), "bun.lock": lock, ".npmrc": `registry=http://127.0.0.1:${server.port}/\n//127.0.0.1:${server.port}/:_authToken=\${MY_CLOUD_SECRET}\n` });
    const secret = "cloud-" + "secret-" + "4f9a2c7e";
    process.env.MY_CLOUD_SECRET = secret;
    try {
      const env: AuditEnv = { ...realAuditEnv(root), git: { tracked: () => [], ignored: () => [] }, which: (cmd) => (cmd === "bun" ? "bun" : null) };
      const plain = await runAudit(env, { deps: true, only: ["deps"] });
      expect(hits()).toEqual([]);
      expect(deps(plain).map((n) => n.what)).toContain("npm dependencies (bun audit)");
      const trusted = await runAudit(env, { deps: true, only: ["deps"], depsTrustConfig: true });
      expect(hits().length).toBeGreaterThan(0);
      expect(hits().join("\n")).not.toContain(secret);
      // the reference in .npmrc went out as it is written: the variable was not there to fill it
      expect(hits().join("\n")).toContain("auth=Bearer ${MY_CLOUD_SECRET}");
      // a registry of the app's choosing that says "nothing" is not a clean result
      expect(trusted.findings).toEqual([]);
      expect(deps(trusted).map((n) => n.why).join("\n")).toContain("not the public registry's answer");
    } finally {
      delete process.env.MY_CLOUD_SECRET;
      server.stop(true);
      await listener.exited;
    }
  }, 60_000);
});

describe("borgo audit <path>, from outside the folder", () => {
  test("the folder named is the one audited, whatever the working directory", async () => {
    const root = temp("target");
    const cwd = temp("cwd");
    write(root, { "package.json": PKG, ".env.production": "BORGO_CSRF=0\n" });
    const r = await run(root, [root, "--json"], cwd);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out) as AuditReport & { mode: string };
    expect(report.findings.map((f) => `${f.id} ${f.file}`)).toContain("config/csrf-off .env.production");
    expect(report.mode).toBe("outside");
    expect((JSON.parse((await run(root)).out) as AuditReport & { mode: string }).mode).toBe("inside");
    expect((await run(root, [join(root, "nowhere"), "--json"], cwd)).code).toBe(2);
    expect((await run(root, [root, root], cwd)).code).toBe(2);
  });

  test("from outside, --deps starts nothing without the trust flag", async () => {
    const root = temp("target2");
    write(root, { "package.json": PKG, "go.mod": "module x\n\ngo 1.27.5\n" });
    const calls: string[] = [];
    const env: AuditEnv = { ...realAuditEnv(root), git: { tracked: () => [], ignored: () => [] }, which: (cmd) => cmd, exec: (cmd) => (calls.push(cmd[0]!), { code: 0, out: "{}" }) };
    const r = await run(root, [root, "--deps", "--only", "deps", "--json"], temp("cwd2"), env);
    expect(calls).toEqual([]);
    const report = JSON.parse(r.out) as AuditReport;
    expect(report.notChecked.map((n) => n.why).join("\n")).toContain("a folder audited from outside");
    await run(root, [root, "--deps", "--deps-trust-config", "--only", "deps", "--json"], temp("cwd3"), env);
    expect(calls).toEqual(["bun", "govulncheck"]);
  });

  test("a bunfig.toml with a preload is a finding, and inside the folder it says the file already ran", async () => {
    const root = temp("preload");
    write(root, { "package.json": PKG, "bunfig.toml": 'preload = ["./setup.ts", "./more.ts"]\n\n[test]\npreload = ["./test-setup.ts"]\n' });
    const inside = JSON.parse((await run(root, ["--json", "--only", "config"])).out) as AuditReport;
    const found = inside.findings.filter((f) => f.id === "config/bunfig-preload");
    expect(found.map((f) => `${f.severity} ${f.file}:${f.line}`)).toEqual(["info bunfig.toml:1"]);
    expect(found[0]!.message).toContain("./setup.ts, ./more.ts");
    expect(found[0]!.message).toContain("already ran");
    const outside = JSON.parse((await run(root, [root, "--json", "--only", "config"], temp("cwd4"))).out) as AuditReport;
    expect(outside.findings.find((f) => f.id === "config/bunfig-preload")!.message).not.toContain("already ran");
    // a preload of the tests alone is not one of every command
    const testsOnly = temp("preload2");
    write(testsOnly, { "package.json": PKG, "bunfig.toml": '[test]\npreload = ["./test-setup.ts"]\n' });
    expect((JSON.parse((await run(testsOnly, ["--json", "--only", "config"])).out) as AuditReport).findings).toEqual([]);
  });
});

describe("links on disk, and the cost of many files", () => {
  // a junction on Windows (no privilege needed), a link to a folder elsewhere
  const linkDir = (at: string, target: string) => {
    if (process.platform !== "win32") return symlinkSync(target, at, "dir");
    const made = Bun.spawnSync({ cmd: ["cmd", "/c", "mklink", "/J", at.replaceAll("/", "\\"), target.replaceAll("/", "\\")], stdout: "ignore", stderr: "pipe" });
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  };
  const unlinkDir = (at: string) => (process.platform === "win32" ? void Bun.spawnSync({ cmd: ["cmd", "/c", "rmdir", at.replaceAll("/", "\\")] }) : rmSync(at));

  test("a served folder and a pages folder that are links out of the app are not read, and are named as links", async () => {
    const secret = "Zk9xQ2pLd1RtN3ZCeFlo" + "UGE0c0dXZVJ1SWZOMGJEeUhNY1Y4";
    const outside = temp("outside");
    write(outside, { "assets/leak.js": `k="${secret}"`, "pages/a.tsx": 'export const csp = { "img-src": ["http://outside.example.com"] };\n', "more/x.js": `k="${secret}"` });
    const root = temp("links");
    write(root, { "package.json": PKG, ".env": `API_SECRET=${secret}\n`, "public/robots.txt": "x\n" });
    linkDir(join(root, "public", "assets"), join(outside, "assets"));
    linkDir(join(root, "public", "more"), join(outside, "more"));
    linkDir(join(root, "pages"), join(outside, "pages"));
    try {
      const r = await run(root, ["--json"], root, { ...realAuditEnv(root), git: { tracked: () => [], ignored: (p) => p } });
      const report = JSON.parse(r.out) as AuditReport;
      expect(report.findings.map((f) => f.id)).not.toContain("secrets/client-bundle-value");
      const said = report.notChecked.map((n) => `${n.group}: ${n.what} - ${n.why}`).join("\n");
      expect(said).toMatch(/secrets: .*public\/assets.*a link/);
      expect(said).toMatch(/secrets: .*public\/more.*a link/);
      expect(said).toMatch(/csp: .*pages.*a link/);
      expect(said).not.toContain("run borgo build");
      expect(r.out).not.toContain(secret);
    } finally {
      for (const at of ["public/assets", "public/more", "pages"]) unlinkDir(join(root, at));
    }
  });

  test("the first bytes of a small file are read into a buffer of its size, not of the bound", () => {
    const root = temp("bytes");
    write(root, { "package.json": PKG, "small.txt": "x".repeat(300) });
    const bytes = realAuditEnv(root).readBytes("small.txt", 1024 * 1024)!;
    expect(bytes.length).toBe(300);
    // a megabyte zeroed for each of 20,000 tracked files was most of a run
    expect(bytes.buffer.byteLength).toBeLessThan(64 * 1024);
    expect(realAuditEnv(root).readBytes("small.txt", 100)!.length).toBe(100);
  });
});

describe("a run of some groups says which", () => {
  const app = () => {
    const root = temp("groups");
    write(root, { "package.json": PKG, ".env.production": "SESSION_SECURE=1\n" });
    return root;
  };
  const fake = (root: string): AuditEnv => ({ ...realAuditEnv(root), git: { tracked: () => [], ignored: (p) => p } });

  test("the summary of a partial run names the groups that ran and the ones that did not, in text and JSON", async () => {
    const root = app();
    for (const argv of [["--skip", "config"], ["--only", "csp"], ["--only", "csp,images", "--skip", "images"]]) {
      const text = await run(root, argv, root, fake(root));
      expect(text.code).toBe(0);
      expect(text.out).not.toMatch(/none of the mistakes this command knows(?! in the groups)/);
      expect(text.out).toContain("not run:");
      const json = JSON.parse((await run(root, [...argv, "--json"], root, fake(root))).out) as AuditReport & { groups: { ran: string[]; notRun: string[] } };
      expect([...json.groups.ran, ...json.groups.notRun].sort()).toEqual(["config", "csp", "deps", "images", "secrets", "versions"]);
      expect(json.groups.notRun.length).toBeGreaterThan(0);
    }
    const csp = JSON.parse((await run(root, ["--only", "csp", "--json"], root, fake(root))).out) as AuditReport & { groups: { ran: string[]; notRun: string[] } };
    expect(csp.groups).toEqual({ ran: ["csp"], notRun: ["config", "secrets", "images", "versions", "deps"] });
  });

  test("a full run keeps its sentence, with deps named as not run unless --deps", async () => {
    const root = app();
    const text = await run(root, [], root, fake(root));
    expect(text.out).toContain("none of the mistakes this command knows");
    const json = JSON.parse((await run(root, ["--json"], root, fake(root))).out) as AuditReport & { groups: { ran: string[]; notRun: string[] } };
    expect(json.groups).toEqual({ ran: ["config", "secrets", "csp", "images", "versions"], notRun: ["deps"] });
  });

  test("no group at all is a usage error", async () => {
    const root = app();
    const r = await run(root, ["--only", "config", "--skip", "config"], root, fake(root));
    expect(r.code).toBe(2);
    expect(r.err).toContain("no group is left to run");
  });
});

// The two modes of `borgo audit`. In one's own project (started in the
// folder) git and, with --deps, the tools run as the developer's own would.
// A folder audited from outside is read as text and nothing else: no program
// is started and no path is opened but the folder's own. The second half of
// that is proved here for every fixture by a file layer and a spawn that fail
// the test when they are asked for anything else.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { AUDIT_FILE, auditCommand, realAuditEnv, type AuditEnv, type AuditReport, type FsLayer } from "../src/audit";
import { gitEnv, gitWorkTree, pathRefused } from "../src/child-env";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("modes");
afterAll(() => TEMP.remove());

const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const TOKEN = "gh" + "p_" + "R4t5".repeat(9);
// a share of this machine itself: were it asked for, the request would go nowhere else
const UNC = "//127.0.0.1/C$/borgo-audit-nowhere";

const write = (root: string, files: Record<string, string | Uint8Array>) => {
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, file)), { recursive: true });
    fs.writeFileSync(join(root, file), body);
  }
  return root;
};

// The file layer of a run: every call is noted, and one for a path that is
// not the folder or below it is refused before the disk is asked
function guard(root: string) {
  const top = fs.realpathSync(root).toLowerCase();
  const outside: string[] = [];
  // resolving a name asks the place it leads to: in this mode only the folder itself is resolved
  const resolved: string[] = [];
  // noFollow: a call that reads the name itself (lstat, readlink) - then it is the folder the name is in that must be the folder's
  const check = (path: unknown, noFollow = false) => {
    // a path the system takes as written is the same path: \\?\C:\x is C:\x. A share stays a share
    const text = String(path).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
    const full = resolve(text).toLowerCase();
    if (/^[\\/]{2}/.test(text) || !(full === top || full.startsWith(top + sep))) {
      outside.push(text);
      throw new Error(`opened outside the folder: ${text}`);
    }
    // and where the name really leads, asked by the test itself (its fixtures lead nowhere but this disk):
    // a path through a link that leaves the folder is outside, however it is spelled
    let led = full;
    try {
      led = (noFollow ? join(fs.realpathSync(dirname(resolve(text))), basename(text)) : fs.realpathSync(text)).toLowerCase();
    } catch {}
    if (!(led === top || led.startsWith(top + sep))) {
      outside.push(`${text} -> ${led}`);
      throw new Error(`opened through a link that leaves the folder: ${text}`);
    }
  };
  const on = <A extends unknown[], R>(fn: (...args: A) => R, noFollow = false) =>
    ((...args: A) => {
      check(args[0], noFollow);
      return fn(...args);
    }) as (...args: A) => R;
  const layer: FsLayer = {
    statSync: on(fs.statSync as (path: string) => fs.Stats),
    lstatSync: on(fs.lstatSync as (path: string) => fs.Stats, true),
    readFileSync: on(fs.readFileSync as (path: string) => Buffer),
    readdirSync: on((path: string) => fs.readdirSync(path, { withFileTypes: true })),
    realpathSync: on((path: string) => {
      // from outside nothing is resolved, the folder itself included
      resolved.push(path);
      return fs.realpathSync(path);
    }),
    readlinkSync: on((path: string) => fs.readlinkSync(path), true),
    openSync: on((path: string) => fs.openSync(path, "r")),
    existsSync: on(fs.existsSync as (path: string) => boolean),
  };
  return { layer, outside, resolved };
}

// every start of a program in this file goes through here: refused and noted, but for the
// stretch of a test that says it is working in its own project
const spawned: string[] = [];
let allowed = false;
const originals = { spawnSync: Bun.spawnSync, spawn: Bun.spawn };
for (const name of ["spawnSync", "spawn"] as const) {
  spyOn(Bun, name).mockImplementation(((...args: unknown[]) => {
    if (allowed) return (originals[name] as (...a: unknown[]) => unknown)(...args);
    spawned.push(JSON.stringify(args).slice(0, 200));
    throw new Error("a program was started");
  }) as never);
}
const realSpawn = () => {
  allowed = true;
};
afterEach(() => {
  spawned.length = 0;
  allowed = false;
});

// from another folder, as the docs say to look at a folder that is not trusted
const neutral = TEMP.dir("neutral");
async function fromOutside(root: string, argv: string[] = []) {
  const { layer, outside, resolved } = guard(root);
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand([root, "--json", ...argv], neutral, undefined, { out: (t) => out.push(t), err: (t) => err.push(t) }, { fs: layer });
  let report: AuditReport | null = null;
  try {
    report = JSON.parse(out.join("\n")) as AuditReport;
  } catch {}
  // a name that was resolved counts as a path opened outside: where it leads is not known before it is asked
  return { code, report, text: out.join("\n") + err.join("\n"), outside: [...outside, ...resolved.map((path) => `resolved: ${path}`)], spawned: [...spawned] };
}

// what a hostile folder writes where a path is read
const gitFiles = (config: string): Record<string, string> => ({ ".git/HEAD": "ref: refs/heads/main\n", ".git/config": config, ".git/index": `DIRC\0\0\0\x02package.json\0../../outside.txt\0C:/Windows/win.ini\0${UNC}/secret.txt\0` });
const HOSTILE: [string, Record<string, string>][] = [
  ["N1 an index that lists absolute, drive and UNC names", gitFiles("[core]\n\trepositoryformatversion = 0\n")],
  ["N2 a .git file whose gitdir is a share", { ".git": `gitdir: ${UNC}/gd\n` }],
  ["N2 a .git file whose gitdir is absolute", { ".git": "gitdir: C:/Windows/System32\n" }],
  ["N3 a config with an excludesFile on a share", gitFiles(`[core]\n\texcludesFile = ${UNC}/ign\n\tattributesFile = ${UNC}/attr\n\tworktree = ${UNC}/wt\n`)],
  ["N3 a config that includes a file on a share", gitFiles(`[include]\n\tpath = ${UNC}/inc\n[includeIf "gitdir:**"]\n\tpath = C:/Windows/win.ini\n`)],
  ["a hostile git config that names programs", gitFiles('[core]\n\tfsmonitor = "calc.exe"\n\tpager = "calc.exe"\n\thooksPath = hooks\n[alias]\n\tls-files = "!calc.exe"\n')],
  ["a folder that looks like a bare repository", { HEAD: "ref: refs/heads/main\n", config: '[core]\n\tbare = true\n\tfsmonitor = "calc.exe"\n', "objects/x": "", "refs/x": "" }],
  [
    "a compose file whose env_file, build and volumes name paths elsewhere",
    {
      "docker-compose.yml": `services:\n  app:\n    build:\n      context: ${UNC}/ctx\n      dockerfile: C:/Windows/win.ini\n    env_file:\n      - ${UNC}/x.env\n      - C:/Windows/win.ini\n      - ../../outside.env\n      - \\\\.\\pipe\\x\n      - \\\\?\\C:\\x.env\n      - /etc/passwd\n      - NUL\n      - sub/CON\n      - a.env:stream\n      - ok.env\n    ports:\n      - "3000:3000"\n`,
      "ok.env": "BORGO_DEV=1\n",
    },
  ],
  ["a Dockerfile and a bunfig that name paths elsewhere", { Dockerfile: `FROM oven/bun:1.5\nCOPY ${UNC}/x /x\nENV BORGO_DEV=1\n`, "bunfig.toml": `preload = ["${UNC}/pre.ts", "C:/Windows/x.ts"]\n` }],
  ["records of the build that name paths elsewhere", { ".borgo/images.json": JSON.stringify({ version: 1, runtime: { remote: [{ protocol: "https", hostname: UNC }] }, images: { [`${UNC}/a.png`]: {} } }), "packages.lock.json": JSON.stringify({ version: 1, packages: { [UNC]: { csp: { "img-src": [UNC] }, path: UNC } } }) }],
  ["pages and a public folder", { "pages/index.tsx": 'export const csp = { "img-src": ["https://cdn.example.com"] };\n', "public/assets/app.js": "console.log(1)\n" }],
  ["an acceptance file that names keys elsewhere", { [AUDIT_FILE]: JSON.stringify({ version: 3, accepted: { [`config/dev-switch@${UNC}/x`]: { reason: "x", date: "2026-12-27", salt: "0".repeat(32), count: 1, pins: ["0".repeat(16)] } } }), ".env.production": "BORGO_DEV=1\n" }],
  // the twelve spellings of a registry that a reader of these files missed: here they are files that are read as text
  ["N4 bunfig, a dotted key", { "bunfig.toml": 'install.registry = { url = "http://127.0.0.1:3811/", token = "$USERNAME" }\n' }],
  ["N4 bunfig, a quoted header", { "bunfig.toml": '["install"]\nregistry = "http://127.0.0.1:3811/"\n' }],
  ["N4 bunfig, a quoted key", { "bunfig.toml": '[install]\n"registry" = "http://127.0.0.1:3811/"\n' }],
  ["N4 bunfig, an escape", { "bunfig.toml": '[install]\nregistry = "http:\\u002f\\u002f127.0.0.1:3811/"\n' }],
  ["N4 bunfig, an inline table at the root", { "bunfig.toml": 'install = { registry = "http://127.0.0.1:3811/" }\n' }],
  ["N4 bunfig, past the size read", { "bunfig.toml": `${"# x\n".repeat(2_200_000)}[install]\nregistry = "http://127.0.0.1:3811/"\n` }],
  ["N4 npmrc, past the size read", { ".npmrc": `${"# x\n".repeat(2_200_000)}registry=http://127.0.0.1:3811/\n` }],
  ["N4 npmrc, a quoted key", { ".npmrc": '"registry"="http://127.0.0.1:3811/"\n' }],
  ["N4 env, past the size read", { ".env": `${"# x\n".repeat(300_000)}BUN_CONFIG_REGISTRY=http://127.0.0.1:3811/\n` }],
  ["N4 env, lone carriage returns", { ".env": "A=1\rBUN_CONFIG_REGISTRY=http://127.0.0.1:3811/\rHOME=/planted\r" }],
  ["N4 env, a colon", { ".env": "BUN_CONFIG_REGISTRY: http://127.0.0.1:3811/\nGIT_CONFIG_COUNT: 1\nHOME: /planted\n" }],
  ["N4 env, npm's name with a colon", { ".env": "npm_config_registry: http://127.0.0.1:3811/\nXDG_CONFIG_HOME=x\n", "x/git/config": '[core]\n\tfsmonitor = "calc.exe"\n' }],
  ["N5 a go.mod that names a host and a share", { "go.mod": `module a\n\ngo 1.24\n\nrequire 127.0.0.1/x v1.0.0\n\nreplace example.com/y => "${UNC}/y"\n`, "main.go": 'package main\nimport _ "127.0.0.1/x"\nfunc main() {}\n', "go.sum": "" }],
];

describe("a folder audited from outside", () => {
  for (const [name, files] of HOSTILE) {
    test(`starts no program and opens no path but its own: ${name}`, async () => {
      const root = write(TEMP.dir("hostile"), { "package.json": PKG, "bun.lock": "{}", ...files });
      for (const argv of [[], ["--deps"], ["--only", "secrets"]]) {
        const r = await fromOutside(root, argv);
        expect([name, argv.join(" "), r.spawned, r.outside]).toEqual([name, argv.join(" "), [], []]);
        expect(r.report?.trust).toBe("untrusted");
        expect([0, 1]).toContain(r.code);
      }
    }, 60_000);
  }

  test("N8: a .npmrc that is a link, and a served folder that is one, are not followed", async () => {
    const elsewhere = write(TEMP.dir("elsewhere"), { rc: "registry=http://127.0.0.1:3811/\n", "assets/leak.js": `k="${TOKEN}"` });
    const root = write(TEMP.dir("links"), { "package.json": PKG, "public/robots.txt": "x\n" });
    try {
      fs.symlinkSync(join(elsewhere, "rc"), join(root, ".npmrc"), "file");
    } catch {
      console.log("a link to a file needs a privilege this user does not have: only the folder link is tried");
    }
    try {
      fs.symlinkSync(join(elsewhere, "assets"), join(root, "public", "assets"), "junction");
      const r = await fromOutside(root, ["--deps"]);
      expect([r.spawned, r.outside]).toEqual([[], []]);
      expect(r.text).not.toContain(TOKEN);
    } finally {
      try {
        fs.rmdirSync(join(root, "public", "assets"));
      } catch {
        fs.unlinkSync(join(root, "public", "assets"));
      }
    }
  }, 60_000);

  test("git is not asked, and the checks that need it are named as not done here", async () => {
    const root = write(TEMP.dir("nogit"), { "package.json": PKG, ...gitFiles("[core]\n"), "notes.txt": `k=${TOKEN}\n`, ".env.production": "A=1\n" });
    const r = await fromOutside(root);
    // the files that are there are read in git's place, and what only git can say is named as not done
    const said = r.report!.notChecked.filter((n) => n.what === "what git tracks and ignores").map((n) => n.why).join(" ");
    for (const id of ["secrets/env-tracked", "secrets/file-tracked", "secrets/env-not-ignored"]) expect(said).toContain(id);
    expect(said).toContain("inside the project");
    expect(r.report!.findings.filter((f) => f.id === "secrets/token-in-file").map((f) => f.file)).toEqual(["notes.txt"]);
    expect(r.code).toBe(1);
  });

  test("--deps starts neither tool, says why, and the run is not ok", async () => {
    const root = write(TEMP.dir("deps"), { "package.json": PKG, "bun.lock": "{}", "go.mod": "module a\n\ngo 1.24\n" });
    const r = await fromOutside(root, ["--deps"]);
    const deps = r.report!.notChecked.filter((n) => n.group === "deps");
    expect(deps.map((n) => [n.what, n.asked])).toEqual([
      ["npm dependencies (bun audit)", true],
      ["Go modules (govulncheck)", true],
    ]);
    expect(deps[0]!.why).toContain("no program is started in a folder audited from outside");
    expect([r.code, r.report!.ok, r.spawned]).toEqual([1, false, []]);
    // the flag that used to start them there is gone
    const gone = await fromOutside(root, ["--deps", "--deps-trust-config"]);
    expect(gone.code).toBe(2);
  });

  test("F1: the folder's own acceptance file is not believed", async () => {
    const root = write(TEMP.dir("shipped"), { "package.json": PKG, ".env.production": "BORGO_DEV=1\nBORGO_CSRF=0\n" });
    // made as the folder's author would make it: inside, where it is their own
    realSpawn();
    const inside = async (argv: string[]) => {
      const out: string[] = [];
      const code = await auditCommand(argv, root, { ...realAuditEnv(root), git: { tracked: () => [], ignored: () => [] } }, { out: (t) => out.push(t), err: () => {} });
      return { code, out: out.join("\n") };
    };
    expect((await inside(["--accept", "config/dev-switch@.env.production", "--accept", "config/csrf-off@.env.production", "--reason", "x"])).code).toBe(0);
    const own = JSON.parse((await inside(["--json"])).out) as AuditReport;
    expect([own.ok, own.counts.high, own.counts.accepted, own.trust]).toEqual([true, 0, 2, "own"]);
    allowed = false;
    const r = await fromOutside(root);
    expect([r.code, r.report!.ok, r.report!.counts.high, r.report!.counts.accepted]).toEqual([1, false, 2, 0]);
    expect(r.report!.acceptance).toEqual({ applied: false, wouldAccept: 2 });
    expect(r.report!.findings.every((f) => f.accepted === undefined)).toBe(true);
    // in words, and --accept is not taken from there either
    const text: string[] = [];
    await auditCommand([root], neutral, undefined, { out: (t) => text.push(t), err: (t) => text.push(t) });
    expect(text.join("\n")).toContain("this folder's acceptance file would accept 2 of them - not applied to a folder you audit from outside");
    expect(text.join("\n")).not.toContain("none of the mistakes");
    const accept = await fromOutside(root, ["--accept", "config/dev-switch@.env.production", "--reason", "y"]);
    expect(accept.code).toBe(2);
    expect(accept.text).toContain("inside the project");
  }, 60_000);

  test("a variable of the caller is not read for the folder: a reference in its files stays text", async () => {
    const root = write(TEMP.dir("refs"), { "package.json": PKG, ".env.production": "SESSION_SECRET=${BORGO_MODES_PLANTED}\nBORGO_DEV=${BORGO_MODES_SWITCH}\n" });
    process.env.BORGO_MODES_PLANTED = "changeme";
    process.env.BORGO_MODES_SWITCH = "1";
    try {
      const r = await fromOutside(root);
      expect(r.report!.findings.map((f) => f.id)).not.toContain("config/dev-switch");
      expect(r.report!.findings.map((f) => f.id)).not.toContain("config/session-secret-weak");
    } finally {
      delete process.env.BORGO_MODES_PLANTED;
      delete process.env.BORGO_MODES_SWITCH;
    }
  });
});

describe("a path that a file of the folder names", () => {
  test("is refused by its text, before the disk is asked", () => {
    for (const path of ["", "/etc/passwd", "\\x", "//host/share/x", "\\\\host\\share\\x", "\\\\.\\pipe\\x", "\\\\?\\C:\\x", "C:/x", "c:x", "C:\\x", "../x", "a/../../x", "a\\..\\x", "a/b:stream", "NUL", "sub/CON", "aux.txt", "a/COM1.log", "x\0y"]) expect([path, pathRefused(path) !== null]).toEqual([path, true]);
    for (const path of ["a", "a/b.txt", ".env", "sub\\x.yml", "console.log", "nulls.txt", "a..b/c", "com10.txt"]) expect([path, pathRefused(path)]).toEqual([path, null]);
  });

  test("the reader has no way in for an absolute path, in either mode; the file --env names is the user's and is read through another door", () => {
    realSpawn();
    const elsewhere = write(TEMP.dir("else"), { "prod.env": "BORGO_DEV=1\n" });
    const root = write(TEMP.dir("reader"), { "package.json": PKG });
    for (const trust of ["own", "untrusted"] as const) {
      const env = realAuditEnv(root, { trust });
      const abs = join(elsewhere, "prod.env");
      expect([trust, env.readFile(abs), env.readBytes(abs, 10), env.exists(abs), env.readFile(abs.replaceAll("\\", "/"))]).toEqual([trust, null, null, false, null]);
      expect(env.readUserFile(abs)).toContain("BORGO_DEV");
      expect(env.outside!()).toContain(abs.replaceAll("\\", "/"));
    }
  });

  test("N2: a gitdir on a share is refused the same way whether it is there or not - it was not asked", () => {
    const root = TEMP.dir("gd");
    const answers = ["//127.0.0.1/C$/Windows", "//127.0.0.1/C$/borgo-audit-nowhere", "\\\\127.0.0.1\\C$\\Windows"].map((gitdir) => {
      fs.writeFileSync(join(root, ".git"), `gitdir: ${gitdir}\n`);
      return gitWorkTree(root);
    });
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(JSON.stringify(answers[0])).toContain("was not looked at");
  });
});

describe("one's own project", () => {
  test("N6: audit's git gets a home from the system, and no setting of git, whatever the environment says", () => {
    const home = userInfo().homedir;
    const env = gitEnv(TEMP.dir("env"), { GIT_TERMINAL_PROMPT: "0" }, { PATH: dirname(process.execPath), HOME: "/planted", USERPROFILE: "C:\\planted", XDG_CONFIG_HOME: "/planted/x", GIT_CONFIG_COUNT: "1", GIT_DIR: "/x", GIT_SSH_COMMAND: "x", TMPDIR: "/planted/tmp", LANG: "x", USERNAME: "u", NPM_TOKEN: "t", SystemRoot: "C:\\Windows" });
    expect(env).toEqual({ PATH: dirname(process.execPath), SystemRoot: "C:\\Windows", HOME: home, USERPROFILE: home, GIT_TERMINAL_PROMPT: "0" });
  });

  const fake = (root: string, calls: { cmd: string[]; set?: Record<string, string> }[], bun = "{}"): AuditEnv => ({
    ...realAuditEnv(root),
    git: { tracked: () => [], ignored: () => [] },
    which: (cmd) => cmd,
    exec: (cmd, _timeout, set) => {
      calls.push({ cmd, set });
      if (cmd[0] === "bun") return { code: 0, out: bun };
      if (cmd[0] === "go") return { code: 0, out: "https://goproxy.corp.example.com,direct\n\ncorp.example.com\n-mod=mod\n" };
      return { code: 0, out: '{"config":{"protocol_version":"v1.0.0","db":"https://vuln.corp.example.com"}}\n{"SBOM":{"modules":[]}}' };
    },
  });
  const own = async (root: string, env: AuditEnv, argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await auditCommand(["--json", ...argv], root, env, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, report: JSON.parse(out.join("\n")) as AuditReport, err: err.join("\n") };
  };

  test("--deps runs the tools as the developer's own, pins two settings of go, and names who was asked", async () => {
    realSpawn();
    const root = write(TEMP.dir("own"), {
      "package.json": PKG,
      "bun.lock": "{}",
      "go.mod": "module a\n\ngo 1.24\n",
      ".npmrc": "registry=https://user:hunter2hunter2@npm.corp.example.com/\n//npm.corp.example.com/:_authToken=abcdef0123456789abcdef\n",
      "bunfig.toml": '[install]\nregistry = { url = "https://npm.corp.example.com/", token = "abcdef0123456789abcdef" }\n',
    });
    const calls: { cmd: string[]; set?: Record<string, string> }[] = [];
    const r = await own(root, fake(root, calls), ["--deps", "--only", "deps"]);
    expect(calls.map((c) => c.cmd.slice(0, 2).join(" "))).toEqual(["bun audit", "govulncheck -json", "go env"]);
    // the project's own configuration: nothing set for bun, and for go only what stops a toolchain download and a C build
    expect(calls[0]!.set ?? {}).toEqual({});
    expect(calls[1]!.set).toEqual({ GOTOOLCHAIN: "local", CGO_ENABLED: "0" });
    expect([r.code, r.report.ok, r.report.trust]).toEqual([0, true, "own"]);
    const asked = r.report.asked.join("\n");
    expect(asked).toContain("npm.corp.example.com");
    expect(asked).toContain(".npmrc: registry=https://***@npm.corp.example.com/");
    expect(asked).toContain("vuln.corp.example.com");
    expect(asked).toContain("GOPROXY=https://goproxy.corp.example.com,direct");
    for (const secret of ["hunter2", "abcdef0123456789abcdef"]) expect(JSON.stringify(r.report) + r.err).not.toContain(secret);
  });

  test("with no file that names a registry, it says which one bun asks by default", async () => {
    const root = write(TEMP.dir("plain"), { "package.json": PKG, "bun.lock": "{}" });
    const r = await own(root, fake(root, []), ["--deps", "--only", "deps"]);
    expect(r.report.asked.join("\n")).toContain("registry.npmjs.org");
  });

  test("a tool that did not answer is not checked, and the run is not ok", async () => {
    const root = write(TEMP.dir("fail"), { "package.json": PKG, "bun.lock": "{}" });
    const env: AuditEnv = { ...fake(root, []), exec: () => ({ code: 1, out: "", err: "error: missing lockfile, nothing to audit\n" }) };
    const r = await own(root, env, ["--deps", "--only", "deps"]);
    expect([r.code, r.report.ok, r.report.notChecked.filter((n) => n.asked).length]).toEqual([1, false, 1]);
  });

  test("N1: a name git lists that is absolute is not read here either, and is named", async () => {
    const elsewhere = write(TEMP.dir("abs"), { "secret.txt": `k=${TOKEN}\n` });
    const root = write(TEMP.dir("idx"), { "package.json": PKG, "ok.txt": `k=${TOKEN}\n` });
    const abs = join(elsewhere, "secret.txt").replaceAll("\\", "/");
    const r = await own(root, { ...realAuditEnv(root), git: { tracked: () => ["package.json", "ok.txt", abs, `${UNC}/secret.txt`], ignored: () => [] } }, ["--only", "secrets"]);
    expect(r.report.findings.filter((f) => f.id === "secrets/token-in-file").map((f) => f.file)).toEqual(["ok.txt"]);
    const said = r.report.notChecked.map((n) => n.what).join("\n");
    // as much of it as a line of the report shows
    expect(said).toContain(abs.slice(0, 100));
    expect(said).toContain("borgo-audit-nowhere");
  });
});

describe("what a run ends on", () => {
  const run = async (root: string, argv: string[] = [], more: Partial<AuditEnv> = {}) => {
    realSpawn();
    const out: string[] = [];
    const code = await auditCommand(argv, root, { ...realAuditEnv(root), git: { tracked: () => ["package.json"], ignored: () => [] }, ...more }, { out: (t) => out.push(t), err: (t) => out.push(t) });
    return { code, text: out.join("\n") };
  };

  test("the green line is only for a run with nothing accepted and nothing left unchecked", async () => {
    const root = write(TEMP.dir("end"), { "package.json": PKG, "public/assets/app.js": "console.log(1)\n" });
    // deps were not asked for: one thing is not checked, and the line says so
    const plain = await run(root);
    expect(plain.code).toBe(0);
    expect(plain.text).not.toContain("none of the mistakes this command knows");
    expect(plain.text).toContain("no open finding: 0 accepted, 1 not checked");
    // everything asked and answered
    const calls: unknown[] = [];
    const whole = await run(root, ["--deps"], { which: (cmd) => cmd, exec: (cmd) => (calls.push(cmd), cmd[0] === "bun" ? { code: 0, out: "{}" } : null) });
    expect(whole.text).toContain("none of the mistakes this command knows");
    write(root, { Dockerfile: "FROM oven/bun:1.5\nENV BORGO_DEV=1\n" });
    expect((await run(root, ["--accept", "config/dev-switch@Dockerfile", "--reason", "a preview"])).code).toBe(0);
    const accepted = await run(root, ["--deps"], { which: (cmd) => cmd, exec: (cmd) => (cmd[0] === "bun" ? { code: 0, out: "{}" } : null) });
    expect(accepted.code).toBe(0);
    expect(accepted.text).not.toContain("none of the mistakes");
    expect(accepted.text).toContain("no open finding: 1 accepted (1 high), 0 not checked");
  });

  test("F5: a file too large to read is said by name, and the run is not ok", async () => {
    const root = write(TEMP.dir("pad"), { "package.json": PKG, ".env.production": `BORGO_DEV=1\nSESSION_SECRET=changeme\n${"# pad\n".repeat(1_600_000)}`, Dockerfile: `FROM oven/bun:1.5\nENV BORGO_DEV=1\n${"# pad\n".repeat(1_600_000)}` });
    const out: string[] = [];
    const code = await auditCommand(["--json"], root, { ...realAuditEnv(root), git: { tracked: () => ["package.json"], ignored: () => [] } }, { out: (t) => out.push(t), err: () => {} });
    const report = JSON.parse(out.join("\n")) as AuditReport;
    const large = report.notChecked.filter((n) => n.asked);
    expect(large.map((n) => n.what).join(" ")).toContain(".env.production");
    expect(large.map((n) => n.what).join(" ")).toContain("Dockerfile");
    expect(large[0]!.why).toContain("too large");
    expect([code, report.ok]).toEqual([1, false]);
    // the smaller size the parsers stop at is the same switch: between the two a file was skipped and not said
    const mid = write(TEMP.dir("pad3"), { "package.json": PKG, ".env.production": `BORGO_DEV=1\n${"# pad\n".repeat(500_000)}` });
    const midOut: string[] = [];
    const midCode = await auditCommand(["--json"], mid, { ...realAuditEnv(mid), git: { tracked: () => ["package.json"], ignored: () => [] } }, { out: (t) => midOut.push(t), err: () => {} });
    const midReport = JSON.parse(midOut.join("\n")) as AuditReport;
    expect([midCode, midReport.notChecked.filter((n) => n.asked).map((n) => n.what).join(" ").includes(".env.production")]).toEqual([1, true]);
  }, 60_000);
});

describe("an acceptance is exact", () => {
  const SALT = "0123456789abcdef0123456789abcdef";
  const tokens = (n: number) => Array.from({ length: n }, (_, i) => `t${i}: ${"gh" + "p_" + String.fromCharCode(97 + i).repeat(36)}`).join("\n") + "\n";
  const app = (n: number) => write(TEMP.dir("acc"), { "package.json": PKG, "notes.txt": tokens(n) });
  const run = async (root: string, argv: string[]) => {
    realSpawn();
    const out: string[] = [];
    const code = await auditCommand(argv, root, { ...realAuditEnv(root), git: { tracked: () => ["package.json", "notes.txt"], ignored: () => [] }, salt: () => SALT }, { out: (t) => out.push(t), err: (t) => out.push(t) });
    return { code, text: out.join("\n") };
  };
  const KEY = "secrets/token-in-file@notes.txt";
  const entryOf = (root: string) => JSON.parse(fs.readFileSync(join(root, AUDIT_FILE), "utf8")).accepted[KEY];
  const rewrite = (root: string, change: (entry: Record<string, unknown>, file: Record<string, unknown>) => void) => {
    const file = JSON.parse(fs.readFileSync(join(root, AUDIT_FILE), "utf8"));
    change(file.accepted[KEY], file);
    fs.writeFileSync(join(root, AUDIT_FILE), JSON.stringify(file));
  };

  test("F3: five accepted, a sixth and a seventh after them reopen it - the count is of all of them, listed or not", async () => {
    const root = app(5);
    expect((await run(root, ["--accept", KEY, "--reason", "revoked"])).code).toBe(0);
    expect(entryOf(root).count).toBe(5);
    expect((await run(root, [])).code).toBe(0);
    fs.writeFileSync(join(root, "notes.txt"), tokens(7));
    const later = await run(root, ["--json"]);
    const report = JSON.parse(later.text) as AuditReport;
    expect([later.code, report.ok, report.counts.accepted]).toEqual([1, false, 0]);
    expect(report.findings[0]!.message).toContain("5 were accepted and 7 are found");
    // accepted again it covers seven, of which five are listed
    expect((await run(root, ["--accept", KEY, "--reason", "all revoked"])).code).toBe(0);
    expect([entryOf(root).count, entryOf(root).pins.length]).toEqual([7, 5]);
    expect((await run(root, [])).code).toBe(0);
  }, 60_000);

  test("F4: an entry with no count, or with more pins than it counts, is not an acceptance", async () => {
    const root = app(2);
    expect((await run(root, ["--accept", KEY, "--reason", "revoked"])).code).toBe(0);
    const good = fs.readFileSync(join(root, AUDIT_FILE), "utf8");
    const cases: [string, (entry: Record<string, unknown>, file: Record<string, unknown>) => void][] = [
      ["no count", (entry) => delete entry.count],
      ["more pins than the count", (entry) => ((entry.pins as string[]).push("0".repeat(16)), undefined)],
      ["256 pins and a count of one", (entry) => ((entry.pins = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(16, "0"))), (entry.count = 1), undefined)],
      ["the earlier version", (_entry, file) => ((file.version = 2), (file.salt = SALT), undefined)],
      ["F11 a field this does not know, in an entry", (entry) => ((entry.note = "x"), undefined)],
      ["F11 a field this does not know, at the top", (_entry, file) => ((file.extra = 1), undefined)],
      ["F11 a date that is no text", (entry) => ((entry.date = 20261227), undefined)],
    ];
    for (const [name, change] of cases) {
      fs.writeFileSync(join(root, AUDIT_FILE), good);
      rewrite(root, change);
      const r = await run(root, []);
      expect([name, r.code, r.text.includes("BORGO_E5003")]).toEqual([name, 2, true]);
    }
    // each pin is of one finding: the same pin written twice does not cover a second
    fs.writeFileSync(join(root, AUDIT_FILE), good);
    rewrite(root, (entry) => ((entry.pins = [(entry.pins as string[])[0], (entry.pins as string[])[0]]), undefined));
    const twice = await run(root, ["--json"]);
    expect((JSON.parse(twice.text) as AuditReport).findings.map((f) => (f.accepted ? "accepted" : "open")).sort()).toEqual(["accepted", "open"]);
  }, 60_000);
});

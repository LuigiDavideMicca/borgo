// The path the user types. Which mode a run is in is decided from the text of
// that path and from a walk of its names that follows nothing: a folder must
// not be able to decide, by putting a link at a name, what the typed path is.
// These run on Windows (junctions) and on Linux (symbolic links).
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join, sep } from "node:path";
import { auditCommand, type AuditReport, type FsLayer } from "../src/audit";
import { pathRefused, typedRoot } from "../src/child-env";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("typed");
const links: string[] = [];
afterAll(() => {
  // each link itself first: a tree is never removed through one
  for (const path of links.reverse()) {
    try {
      fs.rmdirSync(path);
    } catch {
      try {
        fs.unlinkSync(path);
      } catch {}
    }
  }
  TEMP.remove();
});

const windows = process.platform === "win32";
const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const TOKEN = "gh" + "p_" + "R4t5".repeat(9);

const write = (root: string, files: Record<string, string | Uint8Array>) => {
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, file)), { recursive: true });
    fs.writeFileSync(join(root, file), body);
  }
  return root;
};
// a folder under another name: a junction on Windows, where it needs no privilege, a symbolic link elsewhere
const link = (target: string, path: string) => {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.symlinkSync(target, path, windows ? "junction" : "dir");
  links.push(path);
  return path;
};

// no program is started in this file but where a test says it is in its own project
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
afterEach(() => {
  spawned.length = 0;
  allowed = false;
});

async function run(cwd: string, argv: string[], layer?: FsLayer) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand(argv, cwd, undefined, { out: (t) => out.push(t), err: (t) => err.push(t) }, layer ? { fs: layer } : {});
  let report: (AuditReport & { code?: string; error?: string }) | null = null;
  try {
    report = JSON.parse(out.join("\n"));
  } catch {}
  return { code, report, text: out.join("\n") + "\n" + err.join("\n"), spawned: [...spawned] };
}

describe("a typed path that is, or passes through, a link", () => {
  test("R3-1: the folder named is a link to another folder - refused by name, and the other folder is not read", async () => {
    const victim = write(TEMP.dir("victim"), { "package.json": PKG, ".env.production": "BORGO_DEV=1\n" });
    const repo = write(TEMP.dir("repo"), { "apps/readme.txt": "x\n" });
    link(victim, join(repo, "apps", "web"));
    const neutral = TEMP.dir("neutral");
    for (const typed of [join(repo, "apps", "web"), join("..", repo.split(sep).pop()!, "apps", "web")]) {
      const r = await run(neutral, [typed, "--json"]);
      expect([r.code, r.report?.code, r.spawned]).toEqual([2, "BORGO_E5005", []]);
      expect(r.text).toContain("is a link");
      expect(r.text).toContain("audit the folder it points to by its own path");
      expect(r.text).not.toContain("config/dev-switch");
    }
  });

  test("R3-1: a link on the way to the folder is refused the same way, and names the component", async () => {
    const elsewhere = write(TEMP.dir("else"), { "web/package.json": PKG, "web/.env.production": "BORGO_DEV=1\n" });
    const repo = TEMP.dir("repo2");
    link(elsewhere, join(repo, "apps"));
    const r = await run(TEMP.dir("neutral2"), [join(repo, "apps", "web"), "--json"]);
    expect([r.code, r.report?.code]).toEqual([2, "BORGO_E5005"]);
    expect(r.report!.error).toContain("apps is a link");
    expect(r.text).not.toContain("config/dev-switch");
  });

  test("R3-1: a link to a share is refused by reading the name: the share is not asked", () => {
    if (!windows) return;
    const repo = TEMP.dir("unc");
    // made as a junction to a place on a share of this machine that is not there: were it resolved, the answer would be an error, not a refusal
    try {
      fs.symlinkSync("\\\\127.0.0.1\\C$\\borgo-audit-nowhere", join(repo, "app"), "dir");
      links.push(join(repo, "app"));
    } catch {
      console.log("a directory link to a share needs a privilege this user does not have: not tried");
      return;
    }
    const calls: string[] = [];
    const answer = typedRoot(TEMP.dir("neutral3"), join(repo, "app"), {
      lstatSync: (path) => (calls.push(`lstat ${path}`), fs.lstatSync(path)),
      readlinkSync: (path) => (calls.push(`readlink ${path}`), fs.readlinkSync(path)),
    });
    expect("refused" in answer && answer.refused).toContain("app is a link");
    expect(calls.filter((call) => call.includes("127.0.0.1"))).toEqual([]);
  });

  test("R3-2: a link to the caller's own folder does not make the run the caller's own - no program starts", async () => {
    // (a) app is a link to its own parent, which holds a .git; started in a folder beside it
    const t1 = write(TEMP.dir("t1"), { "package.json": PKG, ".git/HEAD": "ref: refs/heads/main\n", "bun.lock": "{}", "tools/x.txt": "x\n" });
    link(t1, join(t1, "app"));
    const a = await run(join(t1, "tools"), ["../app", "--json", "--deps"]);
    expect([a.code, a.report?.code, a.spawned]).toEqual([2, "BORGO_E5005", []]);
    // (b) the CI layout: a clean app that is mine, a hostile checkout below it with a link back up
    const ci = write(TEMP.dir("ci"), { "package.json": PKG, "pr/package.json": PKG, "pr/.env.production": "BORGO_DEV=1\nBORGO_CSRF=0\n" });
    link(ci, join(ci, "pr", "app"));
    const b = await run(ci, ["pr/app", "--json", "--trust-cwd"]);
    expect([b.code, b.report?.code, b.report?.ok, b.spawned]).toEqual([2, "BORGO_E5005", false, []]);
    const pr = await run(ci, ["pr", "--json", "--trust-cwd"]);
    expect([pr.code, pr.report?.trust, pr.report?.counts.high, pr.spawned]).toEqual([1, "untrusted", 2, []]);
  });

  test("the rule, as a table: own only for no path, the folder itself and the folders above it, by the text", () => {
    const base = TEMP.dir("rule");
    const cwd = write(base, { "a/b/x.txt": "x\n", "a/c/x.txt": "x\n", "a/b/d/x.txt": "x\n" }) && join(base, "a", "b");
    const trust = (given: string | undefined) => {
      const answer = typedRoot(cwd, given);
      return "refused" in answer ? "refused" : "missing" in answer ? "missing" : `${answer.trust}${answer.atRoot ? " at-root" : ""}${answer.belowCwd ? " below-cwd" : ""}`;
    };
    expect(trust(undefined)).toBe("own at-root");
    expect(trust(".")).toBe("own at-root");
    expect(trust(cwd)).toBe("own at-root");
    expect(trust("..")).toBe("own");
    expect(trust("../..")).toBe("own");
    expect(trust(join(base, "a"))).toBe("own");
    expect(trust("d/..")).toBe("own at-root");
    expect(trust("d")).toBe("untrusted below-cwd");
    expect(trust("./d/")).toBe("untrusted below-cwd");
    expect(trust("../c")).toBe("untrusted");
    expect(trust(join(base, "a", "c"))).toBe("untrusted");
    expect(trust("nowhere")).toBe("missing");
    expect(trust("d/x.txt")).toBe("missing");
    expect(trust("d\0")).toBe("refused");
  });

  test("the folder the command is started in may itself be reached through a link of the user's: only what the typed path adds is walked", async () => {
    const real = write(TEMP.dir("home"), { "work/app/package.json": PKG, "work/app/.env.production": "BORGO_CSRF=0\n", "work/mine/x.txt": "x\n" });
    const through = link(real, join(TEMP.dir("links"), "h"));
    const r = await run(join(through, "work", "mine"), ["../app", "--json"]);
    expect([r.code, r.report?.trust, r.report?.findings.map((f) => f.id)]).toEqual([1, "untrusted", ["config/csrf-off"]]);
  });

  test("from outside nothing is resolved, the audited folder included: the root is the text the walk approved", async () => {
    const app = write(TEMP.dir("pin"), { "package.json": PKG, ".env.production": "BORGO_CSRF=0\n", "public/assets/a.js": "x\n" });
    const resolved: string[] = [];
    const layer: FsLayer = {
      statSync: (path) => fs.statSync(path),
      lstatSync: (path) => fs.lstatSync(path),
      readFileSync: (path) => fs.readFileSync(path),
      readdirSync: (path) => fs.readdirSync(path, { withFileTypes: true }),
      realpathSync: (path) => (resolved.push(path), fs.realpathSync(path)),
      readlinkSync: (path) => fs.readlinkSync(path),
      openSync: (path) => fs.openSync(path, "r"),
      existsSync: (path) => fs.existsSync(path),
    };
    const r = await run(TEMP.dir("neutral4"), [app, "--json"], layer);
    expect([r.report?.trust, r.report?.findings.map((f) => f.id), resolved]).toEqual(["untrusted", ["config/csrf-off"], []]);
  });
});

describe("R3-5: started in a folder above the audited one", () => {
  const parent = () => write(TEMP.dir("par"), { "bunfig.toml": 'preload = ["./p.ts"]\n', ".env": "A=1\n", "p.ts": "", "sub/package.json": PKG });

  test("bun read that folder's configuration before the audit began: said, with the preload, and the run is not ok", async () => {
    const par = parent();
    const r = await run(par, ["sub", "--json"]);
    const line = r.report!.notChecked.find((n) => n.what === "the folder this command was started in");
    expect(line?.asked).toBe(true);
    expect(line!.why).toContain("bunfig.toml");
    expect(line!.why).toContain("./p.ts");
    expect(line!.why).toContain(".env");
    expect(line!.why).toContain("from a directory of your own outside it");
    expect([r.code, r.report!.ok, r.report!.trust]).toEqual([1, false, "untrusted"]);
    const text = await run(par, ["sub"]);
    expect(text.text).not.toContain("nothing started");
    expect(text.text).toContain("bun loaded");
  });

  test("--trust-cwd says the folder is the user's: the line stays, and the run is judged by its findings", async () => {
    const par = parent();
    const r = await run(par, ["sub", "--json", "--trust-cwd"]);
    const line = r.report!.notChecked.find((n) => n.what === "the folder this command was started in");
    expect([line?.asked, r.code, r.report!.ok]).toEqual([undefined, 0, true]);
  });

  test("a folder above with none of bun's files says nothing; a folder beside with one of them is said too (R4-6)", async () => {
    const plain = write(TEMP.dir("plain"), { "sub/package.json": PKG, "readme.md": "x\n" });
    const below = await run(plain, ["sub", "--json"]);
    expect(below.report!.notChecked.map((n) => n.what)).not.toContain("the folder this command was started in");
    const par = parent();
    const beside = write(TEMP.dir("beside"), { "bunfig.toml": 'preload = ["./mine.ts"]\n' });
    const r = await run(beside, [join(par, "sub"), "--json"]);
    const line = r.report!.notChecked.find((n) => n.what === "the folder this command was started in");
    expect([line?.asked, line?.why.includes("./mine.ts"), r.code]).toEqual([true, true, 1]);
  });

  test("in one's own project, started below the root: the preload that ran is the one of the folder it was started in", async () => {
    allowed = true;
    const app = write(TEMP.dir("ownsub"), { "package.json": PKG, "bunfig.toml": 'preload = ["./root.ts"]\n', "tools/bunfig.toml": 'preload = ["./tool.ts"]\n' });
    const r = await run(join(app, "tools"), ["..", "--json", "--only", "config"]);
    const preloads = r.report!.findings.filter((f) => f.id === "config/bunfig-preload").map((f) => `${f.file}: ${f.message.includes("already ran") ? "ran" : "not run"}`);
    expect([r.report!.trust, preloads.sort()]).toEqual(["own", ["bunfig.toml: not run", "tools/bunfig.toml: ran"]]);
  });
});

describe("R3-3: --env is the user's path", () => {
  test("it is read from where it was typed, not from the audited folder", async () => {
    const neutral = write(TEMP.dir("envcwd"), { "mine.env": "BORGO_CSRF=0\n" });
    const app = write(TEMP.dir("envapp"), { "package.json": PKG, "mine.env": "BORGO_DEV=1\n" });
    const r = await run(neutral, [app, "--json", "--env", "mine.env"]);
    expect(r.report!.findings.map((f) => f.id)).toEqual(["config/csrf-off"]);
    // one that is only in the audited folder is not found from here
    fs.rmSync(join(neutral, "mine.env"));
    expect((await run(neutral, [app, "--json", "--env", "mine.env"])).code).toBe(2);
  });

  test("one that lands inside a folder audited from outside is read as any file there: a link is refused", async () => {
    const outside = write(TEMP.dir("envout"), { "secret.env": "BORGO_DEV=1\n" });
    const app = write(TEMP.dir("envlink"), { "package.json": PKG, "real.env": "BORGO_CSRF=0\n" });
    try {
      fs.symlinkSync(join(outside, "secret.env"), join(app, "linked.env"), "file");
      links.push(join(app, "linked.env"));
    } catch {
      console.log("a link to a file needs a privilege this user does not have: the folder link is tried instead");
    }
    link(outside, join(app, "conf"));
    const neutral = TEMP.dir("envneutral");
    for (const name of ["linked.env", join("conf", "secret.env")]) {
      if (!fs.existsSync(join(app, name))) continue;
      const r = await run(neutral, [app, "--json", "--env", join(app, name)]);
      expect([name, r.code, r.report?.code]).toEqual([name, 2, "BORGO_E5002"]);
      expect(r.text).not.toContain("config/dev-switch");
    }
    const ok = await run(neutral, [app, "--json", "--env", join(app, "real.env")]);
    expect(ok.report!.findings.map((f) => f.id)).toEqual(["config/csrf-off"]);
  });
});

describe("R3-4: from outside, the files that are there are read without git", () => {
  const gitonly = () =>
    write(TEMP.dir("gitonly"), {
      "package.json": PKG,
      ".env": "PORT=3000\n",
      "config/prod.yaml": `github_token: ${TOKEN}\ndatabase: postgres://app:${"Zq7" + "vN2xLm9Kd4"}@db.corp-internal.net:5432/app\n`,
      "deploy.sh": `#!/bin/sh\nexport API_TOKEN=${"k9Xw" + "3mQ7vT2pLs8Z"}\n./run\n`,
      ".env.staging": `STRIPE_KEY=${"sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc"}\n`,
      "node_modules/x/leak.txt": `k=${TOKEN}\n`,
      ".git/config": `[x]\n\ttoken = ${TOKEN}\n`,
      "dist/out.js": `k="${TOKEN}"\n`,
      "logo.png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]), Buffer.from(TOKEN)]),
    });

  test("the reviewer's folder exits 1 with its four findings, and each says what was not checked about git", async () => {
    const r = await run(TEMP.dir("n5"), [gitonly(), "--json"]);
    const found = r.report!.findings.filter((f) => f.group === "secrets").map((f) => `${f.id} ${f.file}`).sort();
    expect(found).toEqual(["secrets/env-present .env.staging", "secrets/named-value config/prod.yaml", "secrets/named-value deploy.sh", "secrets/token-in-file .env.staging", "secrets/token-in-file config/prod.yaml", "secrets/token-in-file config/prod.yaml", "secrets/token-in-file dist/out.js"]);
    expect([r.code, r.report!.ok, r.spawned]).toEqual([1, false, []]);
    // what was not read is said by path, and is only what is never read
    expect(r.report!.notRead?.map((n) => `${n.path} ${n.asked}`).sort()).toEqual([".git false", "logo.png false", "node_modules false"]);
    for (const f of r.report!.findings.filter((f) => f.id.startsWith("secrets/"))) expect(f.message).toContain("whether git tracks it was not checked");
    const said = r.report!.notChecked.map((n) => `${n.what} ${n.why}`).join("\n");
    expect(said).toContain("the files of the folder were listed");
    expect(said).toContain("secrets/env-not-ignored");
    // no value in any output
    for (const secret of [TOKEN, "Zq7vN2xLm9Kd4", "k9Xw3mQ7vT2pLs8Z", "4eC39HqLyjWDarjtT1zdp7dc"]) expect(r.text).not.toContain(secret);
  });

  test("the walk follows no link: a folder under another name is not read as this one's", async () => {
    const outside = write(TEMP.dir("walkout"), { "notes.txt": `k=${TOKEN}\n` });
    const app = write(TEMP.dir("walk"), { "package.json": PKG, "src/ok.txt": "x\n" });
    link(outside, join(app, "src", "shared"));
    const r = await run(TEMP.dir("n7"), [app, "--json"]);
    // and a link is something of the folder that was not read: said, and the run is not ok
    expect([r.code, r.report!.findings.filter((f) => f.group === "secrets").map((f) => f.file), r.report!.notRead?.map((n) => `${n.path} ${n.asked}`)]).toEqual([1, [], ["src/shared true"]]);
  });

  test("more files than are read is something asked and not done: exit 1", async () => {
    const many: Record<string, string> = { "package.json": PKG };
    for (let i = 0; i < 40; i++) many[`src/f${i}.txt`] = "x\n";
    const app = write(TEMP.dir("many"), many);
    const { realAuditEnv, runAudit, auditReport } = await import("../src/audit");
    const env = realAuditEnv(app, { trust: "untrusted", maxWalk: 25 });
    const result = await runAudit(env, { trust: "untrusted", only: ["secrets"] });
    const line = result.notChecked.find((n) => n.asked);
    expect(line?.why).toContain("more than 25 files");
    expect(auditReport(result.findings, result.notChecked, "high", undefined, undefined, "untrusted").ok).toBe(false);
  });

  test("in one's own project nothing changes: git is asked, and the words are git's", async () => {
    const app = gitonly();
    const { realAuditEnv } = await import("../src/audit");
    const out: string[] = [];
    await auditCommand(["--json", "--only", "secrets"], app, { ...realAuditEnv(app), git: { tracked: () => ["deploy.sh"], ignored: () => [] } }, { out: (t) => out.push(t), err: () => {} });
    const report = JSON.parse(out.join("\n")) as AuditReport;
    expect(report.findings.map((f) => `${f.id} ${f.message.includes("tracked file")}`)).toContain("secrets/named-value true");
    expect(report.findings.map((f) => f.id)).not.toContain("secrets/env-present");
  });
});

describe("R3-6: a hard link", () => {
  test("from outside, a file with a second name is not read as the folder's, and is named; the run is not ok", async () => {
    const outside = write(TEMP.dir("hlout"), { "secret.env": "BORGO_DEV=1\nSESSION_SECRET=changeme\n" });
    const app = write(TEMP.dir("hl"), { "package.json": PKG });
    try {
      fs.linkSync(join(outside, "secret.env"), join(app, ".env.production"));
    } catch {
      console.log("this volume makes no hard link: not tried");
      return;
    }
    const r = await run(TEMP.dir("n6"), [app, "--json"]);
    expect(r.report!.findings.map((f) => f.id)).not.toContain("config/dev-switch");
    const line = r.report!.notChecked.find((n) => n.what.includes("more than one name"));
    expect([line?.asked, line?.what.includes(".env.production"), r.code]).toEqual([true, true, 1]);
    // in one's own project it is read: the folder is trusted
    allowed = true;
    const own = await run(app, ["--json", "--only", "config"]);
    expect(own.report!.findings.map((f) => f.id)).toContain("config/dev-switch");
  });
});

describe("R3-7: names refused by their text", () => {
  test("a trailing dot or space in a name, and every device name", () => {
    for (const path of [".. ", "sub/.. /outside.env", "sub./in.env", "sub/in.env.", ". ./outside.env", "...", "a /b", "COM\u00b9", "com\u00b2.txt", "LPT\u00b3", "nul .txt", "NUL.", "aux .log", "sub/COM0", "CONIN$", "a/conout$.txt"]) expect([path, pathRefused(path) !== null]).toEqual([path, true]);
    for (const path of ["a.b/c", ".env", "sub/.hidden", "a b/c d.txt", "common/x", "null.txt", "lpt/x", "com10", "a..b"]) expect([path, pathRefused(path)]).toEqual([path, null]);
  });
});

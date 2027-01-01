// The walk that stands in for git in a folder audited from outside. Its one
// rule: whatever in the folder was not read is counted, named with its true
// reason, and - unless it is one of the few things never read, said by path -
// makes the run not ok. A folder must not be able to exit 0 by making its
// files unreadable, oddly named, large, or dressed as something else.
// These run on Windows and on Linux.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { auditCommand, realAuditEnv, type AuditEnv, type AuditReport, type FsLayer } from "../src/audit";
import { typedRoot } from "../src/child-env";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";

const windows = process.platform === "win32";
const TEMP = tempParent("walk");
const links: string[] = [];
const odd: string[] = [];
// a path the system takes as written: on Windows a device name or a trailing dot is then a file's name
const long = (path: string) => (windows && !path.startsWith("\\\\") ? `\\\\?\\${path}` : path);
afterAll(() => {
  for (const path of links.reverse()) {
    try {
      fs.rmdirSync(path);
    } catch {
      try {
        fs.unlinkSync(path);
      } catch {}
    }
  }
  // names an ordinary delete does not take
  for (const path of odd.reverse()) {
    try {
      fs.chmodSync(path, 0o700);
    } catch {}
    try {
      fs.rmSync(long(path), { recursive: true, force: true });
    } catch {}
  }
  TEMP.remove();
});

const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const GH = "gh" + "p_" + "R4t5".repeat(9);
const STRIPE = "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc";

const write = (root: string, files: Record<string, string | Uint8Array>) => {
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(long(dirname(join(root, file))), { recursive: true });
    fs.writeFileSync(long(join(root, file)), body);
  }
  return root;
};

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

const realLayer = (): FsLayer => ({
  statSync: (path) => fs.statSync(path),
  lstatSync: (path) => fs.lstatSync(path),
  readFileSync: (path) => fs.readFileSync(path),
  readdirSync: (path) => fs.readdirSync(path, { withFileTypes: true }),
  realpathSync: (path) => fs.realpathSync(path),
  readlinkSync: (path) => fs.readlinkSync(path),
  openSync: (path) => fs.openSync(path, "r"),
  existsSync: (path) => fs.existsSync(path),
});

async function outside(root: string, argv: string[] = [], layer?: FsLayer, cwd = TEMP.dir("neutral")) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand([root, "--json", ...argv], cwd, undefined, { out: (t) => out.push(t), err: (t) => err.push(t) }, layer ? { fs: layer } : {});
  const report = JSON.parse(out.join("\n")) as AuditReport & { code?: string };
  const secrets = (report.findings ?? []).filter((f) => f.group === "secrets").map((f) => `${f.id} ${f.file}`).sort();
  const asked = (report.notChecked ?? []).filter((n) => n.asked).map((n) => `${n.what} - ${n.why}`);
  const standing = (report.notChecked ?? []).filter((n) => !n.asked).map((n) => `${n.what} - ${n.why}`);
  return { code, report, secrets, asked, standing, text: out.join("\n") + err.join("\n"), spawned: [...spawned] };
}

describe("R4-2: a NUL does not make a file unread", () => {
  test("a script and a config with a NUL in a comment are read as the bytes they are", async () => {
    const app = write(TEMP.dir("zb2"), {
      "package.json": PKG,
      "deploy.sh": `#!/bin/sh\n# \0 build\nexport API_TOKEN=${GH}\n`,
      "config/prod.yaml": `# note \0\ngithub: ${GH}\nstripe: ${STRIPE}\n`,
      ".env": `# \0\nSTRIPE_SECRET_KEY=${STRIPE}\n`,
    });
    const r = await outside(app);
    expect(r.secrets).toContain("secrets/token-in-file deploy.sh");
    expect(r.secrets.filter((s) => s === "secrets/token-in-file config/prod.yaml").length).toBe(2);
    expect(r.secrets).toContain("secrets/token-in-file .env");
    expect([r.code, r.report.ok]).toEqual([1, false]);
  });

  test("a picture is left out only when its name and its first bytes both say so - and is still named; anything else is read", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...Buffer.from(`IHDR ${GH}`)]);
    const app = write(TEMP.dir("magic"), {
      "package.json": PKG,
      "logo.png": png,
      // the first bytes of a picture under a name that is read as text by what uses it
      "notes.txt": png,
      "staging.env": `GIF89a=1\nSTRIPE_SECRET_KEY=${STRIPE}\n`,
      // a name that says picture over bytes that are not one
      "fake.png": `k=${GH}\n`,
    });
    const r = await outside(app);
    expect(r.secrets).toEqual(["secrets/env-present staging.env", "secrets/token-in-file fake.png", "secrets/token-in-file notes.txt", "secrets/token-in-file staging.env"]);
    // counted in the text, by its path in the JSON, and not a failure
    expect(r.report.notRead).toEqual([{ path: "logo.png", reason: expect.stringContaining("by name and by first bytes alike"), asked: false, folder: false }]);
    expect(r.standing.join("\n")).toContain("1 entry of the folder not read");
  });
});

describe("R4-3: a name the system listed is a file's name", () => {
  // a file named nul alone cannot be made on Windows, by any spelling: there it is the device
  const names = ["con.yaml", "com1.env", "src/aux/prod.yaml", "prn/deep/x.yaml", "conf./leak.yaml", "dir /leak.yaml", "leak.yaml.", "notes ", ...(windows ? [] : ["nul", "a:b.yaml", "back\\slash.yaml"])];

  test("from outside, files and folders with a device's name, or one that ends in a dot or a space, are read", async () => {
    const app = TEMP.dir("inner");
    odd.push(app);
    write(app, { "package.json": PKG, ...Object.fromEntries(names.map((name) => [name, `token: ${GH}\n`])) });
    // the fixture is what it says: the system lists these names
    expect(fs.readdirSync(long(app)).sort()).toEqual([...new Set(["package.json", ...names.map((name) => name.split("/")[0]!)])].sort());
    const r = await outside(app);
    expect(r.secrets.filter((s) => s.startsWith("secrets/token-in-file")).map((s) => s.slice("secrets/token-in-file ".length))).toEqual([...names].sort());
    expect(r.text).not.toContain("out of the audited folder");
    expect(r.code).toBe(1);
  });

  test("in one's own project, a name git lists is read too - and a path that leads out is still not", async () => {
    allowed = true;
    const app = TEMP.dir("innerown");
    odd.push(app);
    write(app, { "package.json": PKG, "aux.yaml": `token: ${GH}\n`, "src/aux/settings.yaml": `token: ${GH}\n`, "leak.yaml.": `token: ${GH}\n` });
    const out: string[] = [];
    const env: AuditEnv = { ...realAuditEnv(app), git: { tracked: () => ["package.json", "aux.yaml", "src/aux/settings.yaml", "leak.yaml.", "../outside.txt", "/etc/passwd", "C:/Windows/win.ini", "//127.0.0.1/C$/x"], ignored: () => [] } };
    await auditCommand(["--json", "--only", "secrets"], app, env, { out: (t) => out.push(t), err: () => {} });
    const report = JSON.parse(out.join("\n")) as AuditReport;
    expect(report.findings.filter((f) => f.id === "secrets/token-in-file").map((f) => f.file).sort()).toEqual(["aux.yaml", "leak.yaml.", "src/aux/settings.yaml"]);
    const out4 = report.notChecked.find((n) => n.what.includes("out of the audited folder"));
    // C:/ is a drive on Windows and a folder's name elsewhere
    expect(out4?.what).toContain(windows ? "4 paths" : "3 paths");
    expect(out4?.what).not.toContain("aux");
  });
});

describe("R4-4: what a build wrote is read from outside", () => {
  test("build, dist, out, target, coverage and the dot folders of tools are read; only what is installed and a history are left out, by path", async () => {
    const read = ["build/src/server.ts", "dist/.env", "out/a.js", "target/b.txt", "coverage/c.txt", ".next/d.js", ".turbo/e.txt", ".cache/f.txt", ".borgo/g.json", "public/assets/h.js", "packages/api/build/i.ts"];
    const app = write(TEMP.dir("hide2"), {
      "package.json": PKG,
      ...Object.fromEntries(read.map((name) => [name, `const t = "${GH}";\n`])),
      "node_modules/x/leak.txt": `k=${GH}\n`,
      "packages/api/node_modules/y/leak.txt": `k=${GH}\n`,
      ".git/config": `[x]\n\ttoken = ${GH}\n`,
      "vendor/.svn/z": `k=${GH}\n`,
    });
    const r = await outside(app);
    expect(r.secrets.filter((s) => s.startsWith("secrets/token-in-file")).map((s) => s.slice("secrets/token-in-file ".length))).toEqual([...read].sort());
    const left = r.standing.join("\n");
    for (const path of ["node_modules", "packages/api/node_modules", ".git", "vendor/.svn"]) expect(left).toContain(path);
    expect(r.asked.join("\n")).not.toContain("node_modules");
  });
});

describe("R4-5: what cannot be read is said, and fails the run", () => {
  const app = () => write(TEMP.dir("perm"), { "package.json": PKG, "secret/prod.yaml": `t: ${GH}\n`, "config/prod.yaml": `t: ${GH}\n`, "ok.txt": "x\n" });

  test("a folder that cannot be listed and a file that cannot be opened: each named with that reason, asked, exit 1", async () => {
    const root = app();
    const layer = realLayer();
    const real = { readdir: layer.readdirSync, open: layer.openSync };
    layer.readdirSync = (path) => {
      if (path.replaceAll("\\", "/").endsWith("/secret")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return real.readdir(path);
    };
    layer.openSync = (path) => {
      if (path.replaceAll("\\", "/").endsWith("config/prod.yaml")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return real.open(path);
    };
    const r = await outside(root, [], layer);
    const asked = r.asked.join("\n");
    expect(asked).toContain("secret");
    expect(asked).toContain("could not be listed");
    expect(asked).toContain("config/prod.yaml");
    expect(asked).toContain("could not be opened");
    expect([r.code, r.report.ok, r.secrets]).toEqual([1, false, []]);
  });

  test("an entry that is neither a file nor a folder is named, asked", async () => {
    const root = app();
    const layer = realLayer();
    const real = layer.readdirSync;
    layer.readdirSync = (path) => {
      const entries = real(path);
      const pipe = { name: "deploy.sh", isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false, isFIFO: () => true } as unknown as fs.Dirent;
      return path.replaceAll("\\", "/").endsWith("/config") ? [...entries, pipe] : entries;
    };
    const r = await outside(root, [], layer);
    expect(r.asked.join("\n")).toContain("config/deploy.sh");
    expect(r.asked.join("\n")).toContain("not a regular file");
    expect(r.code).toBe(1);
  });

  test("a root of which nothing could be listed read zero files: never ok", async () => {
    const root = app();
    const layer = realLayer();
    layer.readdirSync = () => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    };
    const r = await outside(root, [], layer);
    expect(r.asked.join("\n")).toContain("no file of the folder was read");
    expect([r.code, r.report.ok]).toEqual([1, false]);
  });

  test("a link in the folder is not followed, and is named, asked", async () => {
    const elsewhere = write(TEMP.dir("else"), { "x.txt": "x\n" });
    const root = app();
    fs.symlinkSync(elsewhere, join(root, "shared"), windows ? "junction" : "dir");
    links.push(join(root, "shared"));
    const r = await outside(root);
    expect(r.asked.join("\n")).toContain("shared");
    expect(r.asked.join("\n")).toContain("a link");
    expect(r.code).toBe(1);
  });

  test("on a system that has them: a folder and a file with no permission, and a FIFO", async () => {
    if (windows || process.getuid?.() === 0) return;
    const root = app();
    odd.push(join(root, "secret"), join(root, "config", "prod.yaml"));
    allowed = true;
    Bun.spawnSync({ cmd: ["mkfifo", join(root, "deploy.sh")] });
    allowed = false;
    fs.chmodSync(join(root, "secret"), 0o000);
    fs.chmodSync(join(root, "config", "prod.yaml"), 0o000);
    try {
      const r = await outside(root);
      const asked = r.asked.join("\n");
      for (const name of ["secret", "config/prod.yaml", "deploy.sh"]) expect(asked).toContain(name);
      expect([r.code, r.report.ok, r.spawned]).toEqual([1, false, []]);
    } finally {
      fs.chmodSync(join(root, "secret"), 0o700);
      fs.chmodSync(join(root, "config", "prod.yaml"), 0o600);
    }
  });
});

describe("R4-7: a long file", () => {
  test("a token past the first MiB is found from outside; a file past the size read is asked, and nothing says tracked", async () => {
    const app = write(TEMP.dir("big"), {
      "package.json": PKG,
      "big.js": `${"// padding of a line that says nothing at all, again and again\n".repeat(19_000)}const t = "${GH}";\n`,
      "huge.js": `${"// padding of a line that says nothing at all, again and again\n".repeat(150_000)}const t = "${GH}";\n`,
    });
    const r = await outside(app);
    expect(r.secrets).toEqual(["secrets/token-in-file big.js"]);
    expect(r.asked.join("\n")).toContain("huge.js");
    expect(r.asked.join("\n")).toContain("too large");
    expect(r.text).not.toMatch(/tracked (file|link)/);
    expect(r.code).toBe(1);
  }, 60_000);
});

describe("R4-1: one's own only on the exact text", () => {
  test("a path that is the folder only when case is ignored is a folder that is not trusted, and the run says how to audit one's own", async () => {
    const base = write(TEMP.dir("cs"), { "App/package.json": PKG, "App/sub/x.txt": "x\n" });
    const cwd = join(base, "App", "sub");
    const exact = typedRoot(cwd, "..");
    expect("trust" in exact && exact.trust).toBe("own");
    if (!windows) return;
    // on an ordinary Windows volume this is the same folder: strict, and said
    for (const typed of [join("..", "..", "APP"), join(base, "app"), cwd.toUpperCase(), base.toLowerCase()]) {
      const answer = typedRoot(cwd, typed);
      expect([typed, "trust" in answer && answer.trust, "trust" in answer && answer.caseOnly]).toEqual([typed, "untrusted", true]);
    }
    const r = await outside(join("..", "..", "APP"), [], undefined, cwd);
    expect(r.report.trust).toBe("untrusted");
    expect(r.standing.join("\n")).toContain("to audit your own project run borgo audit inside it");
    expect(r.spawned).toEqual([]);
  });
});

describe("R4-6: the folder the command is started in", () => {
  test("wherever it is - beside the audited folder too - its bun configuration was loaded: said, asked, and never 'nothing started'", async () => {
    const par = write(TEMP.dir("par3"), { "tools/bunfig.toml": 'preload = ["./evil.ts"]\n', "tools/evil.ts": "", "apps/web/package.json": PKG });
    const r = await outside(join("..", "apps", "web"), [], undefined, join(par, "tools"));
    const line = r.asked.find((l) => l.startsWith("the folder this command was started in"));
    expect(line).toContain("./evil.ts");
    expect([r.code, r.report.ok]).toEqual([1, false]);
    const text: string[] = [];
    await auditCommand([join("..", "apps", "web")], join(par, "tools"), undefined, { out: (t) => text.push(t), err: (t) => text.push(t) });
    expect(text.join("\n")).not.toContain("nothing started");
    // elsewhere altogether, with a package.json of its own
    const mine = write(TEMP.dir("mine"), { "package.json": "{}" });
    const far = await outside(join(par, "apps", "web"), [], undefined, mine);
    expect([far.code, far.asked.some((l) => l.startsWith("the folder this command was started in"))]).toEqual([1, true]);
    const said = await outside(join(par, "apps", "web"), ["--trust-cwd"], undefined, mine);
    expect([said.code, said.report.ok, said.standing.some((l) => l.startsWith("the folder this command was started in"))]).toEqual([0, true, true]);
    // a folder with none of bun's files says nothing
    const none = await outside(join(par, "apps", "web"));
    expect([none.code, none.text.includes("the folder this command was started in")]).toEqual([0, false]);
  });
});

describe("R4-8: --env into a folder that is not trusted, by any spelling", () => {
  test("a link at any name of the path is refused before the file is read", async () => {
    const outdir = write(TEMP.dir("outdir"), { "secret.env": "BORGO_DEV=1\n" });
    const app = write(TEMP.dir("envl"), { "package.json": PKG, "real.env": "BORGO_CSRF=0\n" });
    fs.symlinkSync(outdir, join(app, "ldir"), windows ? "junction" : "dir");
    links.push(join(app, "ldir"));
    const spellings = [join(app, "ldir", "secret.env"), ...(windows ? [`\\\\?\\${join(app, "ldir", "secret.env")}`, `\\\\.\\${join(app, "ldir", "secret.env")}`, join(app, "ldir", "secret.env").toUpperCase()] : [join(app, ".", "sub", "..", "ldir", "secret.env")])];
    for (const spelling of spellings) {
      const r = await outside(app, ["--env", spelling]);
      expect([spelling, r.code, r.report.code]).toEqual([spelling, 2, "BORGO_E5002"]);
      expect(r.text).not.toContain("config/dev-switch");
    }
    try {
      fs.linkSync(join(outdir, "secret.env"), join(app, "hl.env"));
      const hard = await outside(app, ["--env", windows ? `\\\\?\\${join(app, "hl.env")}` : join(app, "hl.env")]);
      expect([hard.code, hard.text.includes("config/dev-switch")]).toEqual([2, false]);
    } catch (error) {
      if (!(error instanceof Error) || !/EPERM|ENOTSUP|EXDEV/.test(String((error as { code?: string }).code))) throw error;
    }
    const plain = await outside(app, ["--env", join(app, "real.env")]);
    expect(plain.report.findings.map((f) => f.id)).toContain("config/csrf-off");
  });
});

describe("R4-9: the folder that was audited", () => {
  test("is in the JSON and in the first line of the text, in both modes", async () => {
    const app = write(TEMP.dir("root"), { "package.json": PKG, "sub/x.txt": "x\n" });
    const r = await outside(app);
    expect(r.report.root).toBe(app);
    allowed = true;
    const text: string[] = [];
    await auditCommand([".."], join(app, "sub"), { ...realAuditEnv(app), git: { tracked: () => [], ignored: () => [] } }, { out: (t) => text.push(t), err: (t) => text.push(t) });
    expect(text.join("\n").split("\n").slice(0, 4).join("\n")).toContain(app);
  });
});

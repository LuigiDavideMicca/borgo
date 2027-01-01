// After a file is read: how its bytes are taken as text. The first bytes of a
// file never decide alone - a mark of UTF-16 over plain ASCII, or NULs at the
// top, must not turn the tokens below them into text nobody scans. And what a
// run from outside did not look at is said: every skipped folder by path, a
// group left out by --only, a file that does not parse.
// These run on Windows and on Linux.
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { auditCommand, realAuditEnv, tokenIn, tokenShapes, type AuditEnv, type AuditReport } from "../src/audit";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";
import { bestAnew } from "./patience";

const TEMP = tempParent("readings");
afterAll(() => TEMP.remove());

const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const GH = "gh" + "p_" + "R4t5".repeat(9);
const STRIPE = "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc";
const SCRIPT = `#!/bin/sh\nSTRIPE_KEY=${STRIPE}\nexport API_TOKEN=${GH}\n./run\n`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];

const bytes = (...parts: (string | number[] | Uint8Array)[]) => Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))));
const utf16 = (text: string, order: "le" | "be" = "le") => (order === "le" ? Buffer.from(text, "utf16le") : Buffer.from(Buffer.from(text, "utf16le")).swap16());

const write = (root: string, files: Record<string, string | Uint8Array>) => {
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, file)), { recursive: true });
    fs.writeFileSync(join(root, file), body);
  }
  return root;
};

type Run = { code: number; report: AuditReport; tokens: string[]; ids: string[]; asked: string[]; standing: string[]; plain: string[]; text: string };
async function run(argv: string[], cwd: string, env?: AuditEnv, json = true): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand(json ? [...argv, "--json"] : argv, cwd, env, { out: (t) => out.push(t), err: (t) => err.push(t) });
  const report = (json ? JSON.parse(out.join("\n")) : { findings: [], notChecked: [] }) as AuditReport;
  const line = (n: { what: string; why: string }) => `${n.what} - ${n.why}`;
  return {
    code,
    report,
    tokens: [...new Set(report.findings.filter((f) => f.id === "secrets/token-in-file").map((f) => f.file!))].sort(),
    ids: report.findings.map((f) => `${f.id} ${f.file ?? ""}`.trim()),
    asked: report.notChecked.filter((n) => n.asked).map(line),
    standing: report.notChecked.filter((n) => n.standing).map(line),
    plain: report.notChecked.filter((n) => !n.asked && !n.standing).map(line),
    text: out.join("\n") + err.join("\n"),
  };
}
const outside = (root: string, argv: string[] = [], json = true) => run([root, ...argv], TEMP.dir("neutral"), undefined, json);
// one's own project, with git's list given: the files as git would name them
const own = (root: string, tracked: string[]) => run([], root, { ...realAuditEnv(root), git: { tracked: () => tracked, ignored: () => [] } });

describe("R5-1: the first bytes never decide alone how a file is read", () => {
  const files: Record<string, string | Uint8Array> = {
    "package.json": PKG,
    // a mark of UTF-16, a newline, then an ordinary script: bash runs it, and no byte of it is two bytes a character
    "deploy.sh": bytes([0xff, 0xfe], "\n", SCRIPT),
    "be.sh": bytes([0xfe, 0xff], "\n", SCRIPT),
    // the mark directly in front of the first line
    "tight.sh": bytes([0xff, 0xfe], SCRIPT),
    // what reads as UTF-16 by its start - a zero in every other place - and is ASCII below
    "config/prod.yaml": bytes("/\0".repeat(256), "\n", `github_token: ${GH}\n`),
    // the same below the first window
    "config/late.yaml": bytes("# plain\n".repeat(200), "/\0".repeat(256), "\n", `github_token: ${GH}\n`),
    // and text that IS two bytes a character, with its mark and without, in both orders
    "u16/le.yaml": bytes([0xff, 0xfe], utf16(`github_token: ${GH}\n`)),
    "u16/be.yaml": bytes([0xfe, 0xff], utf16(`github_token: ${GH}\n`, "be")),
    "u16/nobom.yaml": utf16(`# 設定ファイル：本番環境の秘密鍵と接続先\n# 中文說明：這個文件保存生產環境的密鑰\ngithub_token: ${GH}\n`),
    "u16/nobom-be.yaml": utf16(`# 設定ファイル：本番環境の秘密鍵と接続先\ngithub_token: ${GH}\n`, "be"),
    // one byte in front: every pair is then the other order's
    "u16/shifted.yaml": bytes("#", utf16(`\ngithub_token: ${GH}\n`)),
    "ok.txt": "nothing here\n",
  };
  const all = ["be.sh", "config/late.yaml", "config/prod.yaml", "deploy.sh", "tight.sh", "u16/be.yaml", "u16/le.yaml", "u16/nobom-be.yaml", "u16/nobom.yaml", "u16/shifted.yaml"];

  test("from outside, every one of them is found, and none twice", async () => {
    const r = await outside(write(TEMP.dir("bom"), files));
    expect(r.tokens).toEqual(all);
    expect([r.code, r.report.ok]).toEqual([1, false]);
    // one finding a token: the readings of a file do not each report it
    const gh = r.report.findings.filter((f) => f.id === "secrets/token-in-file" && f.file === "u16/le.yaml");
    expect(gh.length).toBe(1);
    expect(r.report.findings.filter((f) => f.id === "secrets/token-in-file" && f.file === "deploy.sh").length).toBe(2);
    expect(r.text).not.toContain(GH);
    expect(r.text).not.toContain(STRIPE);
  });

  test("tracked in one's own project, the same", async () => {
    const root = write(TEMP.dir("bomown"), files);
    const r = await own(root, Object.keys(files));
    expect(r.tokens).toEqual(all);
    expect(r.code).toBe(1);
  });

  test("a name given a value is read under a mark too", async () => {
    const r = await outside(write(TEMP.dir("named"), { "package.json": PKG, "deploy.sh": bytes([0xff, 0xfe], "\n", "#!/bin/sh\nexport DB_PASSWORD=k9Xw3mQ7vT2pLs8Z\n./run\n"), "conf.yaml": bytes("/\0".repeat(256), "\napi_secret: k9Xw3mQ7vT2pLs8Z\n") }));
    expect(r.ids.filter((id) => id.startsWith("secrets/named-value")).sort()).toEqual(["secrets/named-value conf.yaml", "secrets/named-value deploy.sh"]);
    expect(r.text).not.toContain("k9Xw3mQ7vT2pLs8Z");
  });

  test("an environment file under a mark is the file bun loads: its secrets and its settings are read", async () => {
    const env = bytes([0xff, 0xfe], "\n", `STRIPE_SECRET_KEY=${STRIPE}\nBORGO_DEV=1\n`);
    const r = await outside(write(TEMP.dir("bomenv"), { "package.json": PKG, ".env.production": env }));
    expect(r.ids).toContain("secrets/env-present .env.production");
    expect(r.ids).toContain("secrets/token-in-file .env.production");
    expect(r.ids).toContain("config/dev-switch .env.production");
    expect(r.code).toBe(1);
    const tight = await outside(write(TEMP.dir("bomenv2"), { "package.json": PKG, ".env.production": bytes([0xfe, 0xff], "BORGO_DEV=1\n") }));
    expect(tight.ids).toContain("config/dev-switch .env.production");
  });

  test("a file of settings whose encoding cannot be told is read as its bytes, and said: the run is not ok", async () => {
    const r = await outside(write(TEMP.dir("mixed"), { "package.json": PKG, ".env.production": bytes("/\0".repeat(256), "\nBORGO_DEV=1\n") }));
    expect(r.ids).toContain("config/dev-switch .env.production");
    expect(r.asked.join("\n")).toContain(".env.production");
    expect(r.asked.join("\n")).toContain("encoding");
    expect(r.code).toBe(1);
    // text that is two bytes a character throughout is told, and read as what it is, with no line
    const clean = await outside(write(TEMP.dir("clean16"), { "package.json": PKG, ".env.production": bytes([0xff, 0xfe], utf16("BORGO_DEV=1\nPORT=3000\n")) }));
    expect(clean.ids).toContain("config/dev-switch .env.production");
    expect(clean.asked.join("\n")).not.toContain("encoding");
  });

  test("a file of configuration that does not parse is named, and the run is not ok: it is not taken as absent", async () => {
    const r = await outside(write(TEMP.dir("noparse"), { "package.json": PKG, "compose.yaml": "services:\n  app:\n    ports: [\"0.0.0.0:3000:3000\"\n  - {{{\n", "packages.lock.json": "{ not json" }));
    const asked = r.asked.join("\n");
    expect(asked).toContain("compose.yaml");
    expect(asked).toContain("does not parse");
    expect([r.code, r.report.ok]).toEqual([1, false]);
  });
});

describe("R5-2: no shape can hold a run", () => {
  const MIB = 1024 * 1024;
  const fill = (unit: string) => unit.repeat(Math.ceil(MIB / unit.length)).slice(0, MIB);
  const hex = "0123456789abcdef0123456789abcdef";
  // its own prefix, again and again; every class of character a shape uses; near-matches inside near-matches
  const hostile: Record<string, string> = {
    "twilio SIDs": fill(`AC${hex} `),
    "twilio SIDs, a line each": fill(`AC${hex}\n`),
    "hex runs": fill(`${hex} `),
    "ghp_": fill("ghp_"),
    "github_pat_": fill("github_pat_"),
    "sk-": fill("sk-"),
    "sk-proj-": fill("sk-proj-a1B2"),
    "sk_live_": fill("sk_live_"),
    "key-": fill("key-"),
    "key- and hex": fill(`key-${hex.slice(0, 31)} `),
    "AKIA": fill("AKIA"),
    "AIza": fill("AIza"),
    "xoxb-": fill("xoxb-1-"),
    "eyJ": fill("eyJa.eyJb."),
    "BEGIN": fill("-----BEGIN "),
    "BEGIN PRIVATE": fill("-----BEGIN RSA PRIVATE KEY-----\n"),
    "https://u:": fill("https://user:"),
    "https://u:p": fill("https://u:pppppppp"),
    "postgres://": fill("postgres://u:pw"),
    "digits:": fill("123456789:"),
    "digits:AA": fill("123456789:AAa1"),
    "SG.": fill("SG.a1."),
    "glpat-": fill("glpat-"),
    "npm_": fill("npm_"),
    "dckr_pat_": fill("dckr_pat_"),
    "hooks": fill("https://hooks.slack.com/services/T0/"),
    "a": fill("a"),
    "A": fill("A"),
    "0": fill("0"),
    "f": fill("f"),
    "-": fill("-"),
    "_": fill("_"),
    ".": fill("."),
    "/": fill("/"),
    ":": fill(":"),
    "@": fill("@"),
    "=": fill("="),
    " ": fill(" "),
    "+": fill("+"),
    "mixed": fill("a1B2-_"),
    "words": fill("token secret key "),
  };
  const budget = process.env.CI ? 1000 : 250;

  test("every shape, alone, on a megabyte of each hostile line: under the budget", async () => {
    const shapes = tokenShapes();
    expect(shapes.length).toBeGreaterThan(20);
    const worst: [number, string, string][] = [];
    for (const [kind, shape] of shapes) {
      let slowest: [number, string] = [0, ""];
      for (const [name, line] of Object.entries(hostile)) {
        const started = performance.now();
        let n = 0;
        for (const _ of line.matchAll(shape)) if (++n > 100_000) break;
        let took = performance.now() - started;
        // (one that was over is measured again, each time in a process that has not met it)
        if (took > budget)
          took = Math.min(took, await bestAnew(budget, () => Bun.sleep(budget), `const shape = ${shape}, line = ${JSON.stringify(line)};\nrun = () => { let n = 0; for (const _ of line.matchAll(shape)) if (++n > 100_000) break; };`));
        if (took > slowest[0]) slowest = [took, name];
      }
      worst.push([Math.round(slowest[0]), kind, slowest[1]]);
    }
    if (process.env.SHAPE_TIMES) console.log(worst.sort((a, b) => b[0] - a[0]).map(([ms, kind, on]) => `${String(ms).padStart(5)} ms  ${kind}  (${on})`).join("\n"));
    expect(worst.filter(([ms]) => ms > budget)).toEqual([]);
  }, 300_000);

  test("the search itself - every shape with what else it asks of a match - on each hostile megabyte: under the budget a shape", () => {
    const shapes = tokenShapes().length;
    const slow: [number, string][] = [];
    for (const [name, line] of Object.entries(hostile)) {
      const started = performance.now();
      tokenIn(Buffer.from(line, "latin1"));
      const took = performance.now() - started;
      if (process.env.SHAPE_TIMES) console.log(`${String(Math.round(took)).padStart(5)} ms all shapes on  ${name}`);
      if (took > budget * shapes) slow.push([Math.round(took), name]);
    }
    expect(slow).toEqual([]);
  }, 300_000);

  test("the reviewer's file - one line, a megabyte of SIDs - ends, from outside, well inside the time a run has", async () => {
    const app = write(TEMP.dir("redos"), { "package.json": PKG, "one.js": hostile["twilio SIDs"]!, "two.js": hostile["twilio SIDs, a line each"]! });
    const started = performance.now();
    const r = await outside(app);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(typeof r.report.ok).toBe("boolean");
  }, 60_000);

  test("the time a run has is looked at inside a file too: it ends as asked, naming the file", async () => {
    const app = write(TEMP.dir("clock"), { "package.json": PKG, "a.txt": `k=${GH}\n` });
    let calls = 0;
    // the clock jumps past the bound once the first file is being read
    const env: AuditEnv = { ...realAuditEnv(app, { trust: "untrusted" }), now: () => (++calls <= 2 ? 0 : 60_000) };
    const out: string[] = [];
    const code = await auditCommand([app, "--json", "--only", "secrets"], TEMP.dir("neutral"), env, { out: (t) => out.push(t), err: () => {} });
    const report = JSON.parse(out.join("\n")) as AuditReport;
    const line = report.notChecked.find((n) => n.asked && n.why.includes("ran out of time in a.txt"));
    expect(line).toBeDefined();
    expect(code).toBe(1);
  });
});

describe("R5-3: what was not read is listed whole", () => {
  test("every skipped folder is in the text by its path, files are counted by kind, and the JSON holds every one", async () => {
    const files: Record<string, string | Uint8Array> = { "package.json": PKG };
    for (let i = 1; i <= 12; i++) files[`p${i}/node_modules/config.yaml`] = `t: ${GH}\n`;
    for (let i = 0; i < 520; i++) files[`img/p${i}.png`] = bytes(PNG, `IHDR ${GH}`);
    const app = write(TEMP.dir("park"), files);
    const r = await outside(app);
    expect(r.report.notRead?.length).toBe(532);
    expect(r.report.notRead?.some((n) => n.path === "img/p519.png")).toBe(true);
    expect((r.report as { notReadMore?: number }).notReadMore).toBeUndefined();
    const text = (await outside(app, [], false)).text;
    for (let i = 1; i <= 12; i++) expect(text).toContain(`p${i}/node_modules`);
    expect(text).toContain("520");
    expect(text).toContain("--json");
    expect(text).not.toContain("img/p7.png");
  }, 60_000);
});

describe("R5-4: from outside, a run that leaves the secrets group out says so and is not green", () => {
  const app = () => write(TEMP.dir("only"), { "package.json": PKG, "deploy.sh": SCRIPT });
  for (const argv of [["--only", "csp"], ["--skip", "secrets"], ["--only", "images,versions"]]) {
    test(argv.join(" "), async () => {
      const r = await outside(app(), argv);
      const line = r.plain.find((l) => l.startsWith("the files of the folder"));
      expect(line).toContain(`not run (${argv.join(" ")})`);
      expect(r.report.counts.notChecked).toBeGreaterThan(0);
      const text = (await outside(app(), argv, false)).text;
      expect(text).toContain("the files of the folder");
      expect(text).not.toContain("none of the mistakes this command knows");
    });
  }
  test("with the group run, no such line", async () => {
    const r = await outside(app(), ["--only", "secrets"]);
    expect(r.plain.some((l) => l.includes("not run ("))).toBe(false);
  });
});

describe("R5-5: what the walk cannot list is said", () => {
  test("the standing line names the alternate data streams of NTFS", async () => {
    const r = await outside(write(TEMP.dir("ads"), { "package.json": PKG, "README.md": "x\n" }));
    expect(r.standing.join("\n")).toContain("alternate data stream");
  });
});

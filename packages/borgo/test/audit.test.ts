import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AUDIT_CHECKS,
  AUDIT_FILE,
  AUDIT_GROUPS,
  AUDIT_REPORT_VERSION,
  auditCommand,
  auditCsp,
  maskSecret,
  parseEnvFile,
  publishedPorts,
  realAuditEnv,
  runAudit,
  type AuditEnv,
  type AuditReport,
} from "../src/audit";
import { version as BORGO_VERSION } from "../src/colors";
import { unknownArg } from "../src/deploy";
import { FLOORS } from "../src/doctor";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// The secrets of the fixture are put together here, so that no file of this
// repository holds a line that reads as one
const SECRETS = {
  weakSession: "change" + "me",
  shortSession: "s3cr3t-" + "short",
  stripe: "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc9Xq2",
  github: "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
  aws: "AKIA" + "IOSFODNN7EXAMPL9",
  dbPassword: "Tr0ub4dor&3-" + "horse-battery",
  deployPassword: "Zx9!" + "kQ2%mW7@pL4^vB8&",
  key: "-----BEGIN " + "PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END " + "PRIVATE KEY-----\n",
};

type Fixture = { root: string; tracked: string[]; ignored: string[] };

function app(files: Record<string, string>, tracked: string[], ignored: string[] = []): Fixture {
  const root = mkdtempSync(join(tmpdir(), "borgo-audit-"));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return { root, tracked, ignored };
}

// the real reading of files, with git answered by the fixture and no tool to run
const envOf = (fixture: Fixture, more: Partial<AuditEnv> = {}): AuditEnv => ({
  ...realAuditEnv(fixture.root),
  git: { tracked: () => fixture.tracked, ignored: (paths) => paths.filter((p) => fixture.ignored.includes(p)) },
  which: () => null,
  exec: () => null,
  today: () => "2026-12-27",
  ...more,
});

const [major, minor] = BORGO_VERSION.split(".");

function badApp(): Fixture {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "bad", dependencies: { "borgo-framework": "^0.30.0", react: "^18.2.0", "react-dom": "^18.2.0" } }),
    "go.mod": "module bad\n\ngo 1.21\n\nrequire github.com/LuigiDavideMicca/borgo v0.29.0\n",
    Dockerfile: "FROM golang:1.21 AS build\nCOPY --from=oven/bun:1.1 /usr/local/bin/bun /usr/local/bin/bun\nFROM oven/bun:1.1-slim\n",
    ".env": `API_TOKEN=${SECRETS.github}\n`,
    ".env.production": [
      `SESSION_SECRET=${SECRETS.weakSession}`,
      "BORGO_DEV=1",
      "BORGO_CSRF=0",
      "SESSION_SECURE=0",
      "BORGO_SECURITY_HEADERS=0",
      "BORGO_TRUSTED_PROXIES=10.0.0.0/8,0.0.0.0/0",
      "BORGO_WS_ALLOW_NO_ORIGIN=1",
      "BORGO_METRICS=1",
      "BORGO_ORIGIN=http://shop.example.com",
      `BORGO_CSP="default-src *; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: https: http://cdn.example.com *.example.net; img-src *; connect-src https:"`,
      `STRIPE_SECRET_KEY=${SECRETS.stripe}`,
      `DATABASE_URL=postgres://app:${SECRETS.dbPassword}@db.internal/app`,
      "",
    ].join("\n"),
    ".env.local": "BORGO_CSP=0\n",
    "docker-compose.yml": [
      "services:",
      "  app:",
      "    build: .",
      "    ports:",
      '      - "3000:3000"',
      "    environment:",
      "      BORGO_TRUSTED_PROXIES: private",
      `      SESSION_SECRET: ${SECRETS.shortSession}`,
      "      BORGO_CSP: \"img-src 'self'\"",
      "  db:",
      "    image: postgres:17",
      "    ports:",
      '      - "5432:5432"',
      "",
    ].join("\n"),
    "public/assets/client-1a2b3c.js": `const k="${SECRETS.stripe}";console.log("STRIPE_SECRET_KEY is read here")`,
    "deploy/id_rsa": "not a key, a name\n",
    "deploy/keys.txt": `the key:\n${SECRETS.key}`,
    "notes.md": `# notes\n\nthe bucket key is ${SECRETS.aws}\n`,
    "deploy/site.yml": `host: example.com\nDEPLOY_PASSWORD: "${SECRETS.deployPassword}"\n`,
    ".borgo/images.json": JSON.stringify({
      remote: {
        patterns: [
          { protocol: "http", hostname: "img.example.com", port: 80, pathname: "/", query: false },
          { protocol: "https", hostname: "*.example.com", port: 443, pathname: "/", query: false },
          { protocol: "https", hostname: "10.0.0.5", port: 443, pathname: "/", query: false },
        ],
      },
    }),
    "packages.lock.json": JSON.stringify({ version: 2, packages: { analytics: { csp: { "script-src": ["https://plausible.example"], "connect-src": ["https://plausible.example"] } } } }),
  };
  return app(files, [".env", "package.json", "go.mod", "Dockerfile", "docker-compose.yml", "deploy/id_rsa", "deploy/keys.txt", "notes.md", "deploy/site.yml", "packages.lock.json"]);
}

function cleanApp(): Fixture {
  const strong = "pV7n" + "Qx2LrT9sYc4HdK8wZb3MfJ6uGa1EoN5iXq0CvB7tRy2U";
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "clean", engines: { bun: `>=${FLOORS.bun}` }, dependencies: { "borgo-framework": `^${BORGO_VERSION}`, react: `^${FLOORS.react}`, "react-dom": `^${FLOORS.react}` } }),
    "go.mod": `module clean\n\ngo ${FLOORS.go}\n\nrequire github.com/LuigiDavideMicca/borgo v${major}.${minor}.0\n`,
    Dockerfile: `FROM golang:${FLOORS.go.split(".").slice(0, 2).join(".")} AS build\nCOPY --from=oven/bun:${FLOORS.bun.split(".").slice(0, 2).join(".")} /usr/local/bin/bun /usr/local/bin/bun\nFROM gcr.io/distroless/base\n`,
    ".gitignore": ".env\n.env.*\n!.env.example\nnode_modules\n",
    ".env": `SESSION_SECRET=${strong}\nDB_PATH=app.db\n`,
    ".env.example": "PORT=3000\n# SESSION_SECRET=use-a-long-random-string\nSESSION_SECRET=use-a-long-random-string-of-48-bytes\nAPI_TOKEN=<your token>\n",
    ".env.production": [
      "SESSION_SECURE=1",
      "BORGO_ORIGIN=https://shop.example.com",
      "BORGO_TRUSTED_PROXIES=203.0.113.7",
      "BORGO_METRICS=1",
      "BORGO_METRICS_TOKEN=${METRICS_TOKEN}",
      "BORGO_CSP=\"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data: https://media.example.com; style-src 'self' 'unsafe-inline'; script-src 'self' {nonce} 'unsafe-inline'\"",
      "",
    ].join("\n"),
    "docker-compose.yml": ["services:", "  app:", "    build: .", "    ports:", '      - "127.0.0.1:3000:3000"', "    env_file: .env", "  db:", "    image: postgres:17", "    environment:", "      POSTGRES_PASSWORD: ${DB_PASSWORD}", ""].join("\n"),
    "public/assets/client-1a2b3c.js": 'console.log("hello", "https://shop.example.com")',
    "pages/index.tsx": "export default () => <h1>hi</h1>;\n",
    ".borgo/images.json": JSON.stringify({ remote: { patterns: [{ protocol: "https", hostname: "media.example.com", port: 443, pathname: "/uploads/", query: false }] } }),
  };
  return app(files, ["package.json", "go.mod", "Dockerfile", ".gitignore", ".env.example", "docker-compose.yml", "pages/index.tsx"], [".env", ".env.production"]);
}

async function command(fixture: Fixture, argv: string[], more: Partial<AuditEnv> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await auditCommand(argv, fixture.root, envOf(fixture, more), { out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the catalogue of checks", () => {
  test("an id is group/name, of a group there is, with one of four severities", () => {
    for (const [id, check] of Object.entries(AUDIT_CHECKS)) {
      expect(id).toMatch(/^[a-z]+\/[a-z0-9-]+$/);
      expect(AUDIT_GROUPS).toContain(id.split("/")[0] as (typeof AUDIT_GROUPS)[number]);
      expect(["high", "medium", "low", "info", "as the tool says"]).toContain(check.severity);
      expect(check.what.length).toBeGreaterThan(10);
    }
    expect(AUDIT_GROUPS).toEqual(["config", "secrets", "csp", "images", "versions", "deps"]);
  });

  test("every id is in the table of docs/security.md with its severity, and the table has no other", () => {
    const docs = readFileSync(join(import.meta.dir, "../../../docs/security.md"), "utf8");
    const rows = [...docs.matchAll(/^\| `([a-z]+\/[a-z0-9-]+)` \| ([a-z ]+) \|/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(rows.sort()).toEqual(Object.entries(AUDIT_CHECKS).map(([id, check]) => `${id} ${check.severity}`).sort());
  });
});

describe("an app with every mistake", () => {
  const fixture = badApp();

  test("every check of the catalogue but the two of --deps finds its mistake", async () => {
    const { findings } = await runAudit(envOf(fixture), {});
    const found = [...new Set(findings.map((f) => f.id))].sort();
    expect(found).toEqual(Object.keys(AUDIT_CHECKS).filter((id) => !id.startsWith("deps/")).sort());
    for (const finding of findings) {
      expect(finding.severity).toBe(AUDIT_CHECKS[finding.id]!.severity as typeof finding.severity);
      expect(finding.group).toBe(finding.id.split("/")[0] as typeof finding.group);
      expect(finding.message.length).toBeGreaterThan(10);
      expect(finding.fix.length).toBeGreaterThan(5);
    }
  });

  test("a finding names its file and its line", async () => {
    const { findings } = await runAudit(envOf(fixture), {});
    const at = (id: string) => findings.filter((f) => f.id === id).map((f) => `${f.file}:${f.line}`);
    expect(at("config/dev-switch")).toEqual([".env.production:2"]);
    expect(at("config/session-secret-weak")).toEqual([".env.production:1", "docker-compose.yml:8"]);
    expect(at("config/compose-service-public")).toEqual(["docker-compose.yml:13"]);
    expect(at("config/compose-port-public")).toEqual(["docker-compose.yml:5"]);
    expect(at("secrets/token-in-file")).toContain("notes.md:3");
    expect(at("secrets/token-in-file")).toContain("deploy/keys.txt:2");
    expect(at("secrets/named-value")).toEqual(["deploy/site.yml:2"]);
    expect(at("secrets/env-tracked")).toEqual([".env:undefined"]);
    expect(at("secrets/env-not-ignored")).toEqual([".env.local:undefined", ".env.production:undefined"]);
    expect(at("secrets/client-bundle-value")).toEqual(["public/assets/client-1a2b3c.js:1"]);
    expect(at("csp/off")).toEqual([".env.local:1"]);
  });

  test("no secret is in anything the command prints or writes", async () => {
    const outputs: string[] = [];
    for (const argv of [[], ["--json"], ["--fail-on", "low"], ["--only", "secrets", "--json"]]) {
      const r = await command(fixture, argv);
      expect(r.code).toBe(1);
      outputs.push(r.out, r.err);
    }
    const accepted = await command(fixture, ["--accept", "config/session-secret-weak@.env.production", "--reason", "rotated on the host"]);
    expect(accepted.code).toBe(1);
    outputs.push(accepted.out, accepted.err, readFileSync(join(fixture.root, AUDIT_FILE), "utf8"));
    rmSync(join(fixture.root, AUDIT_FILE));
    const all = outputs.join("\n");
    expect(all.length).toBeGreaterThan(2000);
    for (const [name, secret] of Object.entries(SECRETS)) {
      const body = name === "key" ? secret.split("\n")[1]! : secret;
      expect(all.includes(body)).toBe(false);
      // nor its beginning, past the two characters a mask shows
      if (body.length >= 12) expect(all.includes(body.slice(0, 8))).toBe(false);
      expect(all.includes(body.slice(-6))).toBe(false);
    }
  });

  test("--json is one object with its version, and exit 1", async () => {
    const r = await command(fixture, ["--json"]);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out) as AuditReport;
    expect(report.version).toBe(AUDIT_REPORT_VERSION);
    expect(AUDIT_REPORT_VERSION).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.failOn).toBe("high");
    expect(report.counts.high).toBeGreaterThan(10);
    expect(report.counts.accepted).toBe(0);
    expect(Object.keys(report).sort()).toEqual(["counts", "failOn", "findings", "notChecked", "ok", "version"]);
    expect(report.notChecked.map((n) => n.group)).toEqual(["deps"]);
    // the worst first
    const order = ["high", "medium", "low", "info"];
    const severities = report.findings.map((f) => order.indexOf(f.severity));
    expect(severities).toEqual([...severities].sort((a, b) => a - b));
  });

  test("--only and --skip choose the groups", async () => {
    const only = JSON.parse((await command(fixture, ["--only", "csp,images", "--json"])).out) as AuditReport;
    expect([...new Set(only.findings.map((f) => f.group))].sort()).toEqual(["csp", "images"]);
    const skip = JSON.parse((await command(fixture, ["--skip", "csp", "--skip", "secrets", "--json"])).out) as AuditReport;
    expect([...new Set(skip.findings.map((f) => f.group))].sort()).toEqual(["config", "images", "versions"]);
    expect((await command(fixture, ["--only", "nope"])).code).toBe(1);
  });

  test("--fail-on moves the line: the low findings of one group alone", async () => {
    const low = await command(fixture, ["--only", "versions", "--fail-on", "low", "--json"]);
    expect(low.code).toBe(1);
    const images = await command(fixture, ["--only", "images"]);
    // medium findings, and the line is at high
    expect(images.code).toBe(0);
    expect((await command(fixture, ["--only", "images", "--fail-on", "medium"])).code).toBe(1);
    expect((await command(fixture, ["--fail-on", "terrible"])).code).toBe(1);
  });
});

describe("an app with none", () => {
  const fixture = cleanApp();

  test("zero findings, exit 0, and what was not checked is said", async () => {
    const { findings, notChecked } = await runAudit(envOf(fixture), {});
    expect(findings).toEqual([]);
    expect(notChecked).toEqual([{ group: "deps", what: "known vulnerabilities of the dependencies", why: "not checked: run with --deps, which asks bun audit and govulncheck" }]);
    const text = await command(fixture, []);
    expect(text.code).toBe(0);
    expect(text.out).toContain("not checked: run with --deps");
    const json = await command(fixture, ["--json", "--fail-on", "low"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({ version: 1, ok: true, findings: [], counts: { high: 0, medium: 0, low: 0, info: 0, accepted: 0 } });
  });

  test("without a build, or outside git, the checks that need them say so and find nothing", async () => {
    const bare = app({ "package.json": JSON.stringify({ name: "bare", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }), "images.ts": "export default {}\n", ".env": "A=1\n" }, []);
    const { findings, notChecked } = await runAudit(envOf(bare, { git: { tracked: () => null, ignored: () => null } }), {});
    expect(findings).toEqual([]);
    expect(notChecked.map((n) => `${n.group}: ${n.what}`)).toEqual([
      "secrets: the client bundle",
      "secrets: the files git tracks",
      "images: runtime.remote of images.ts",
      "deps: known vulnerabilities of the dependencies",
    ]);
  });

  test("outside an app the command refuses, with its code", async () => {
    const nowhere = app({ "readme.txt": "x" }, []);
    const r = await command(nowhere, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain("BORGO_E5002");
    const json = await command(nowhere, ["--json"]);
    expect(JSON.parse(json.out)).toMatchObject({ version: 1, ok: false, code: "BORGO_E5002" });
  });
});

describe("accepting a finding", () => {
  test("an accepted finding stays in the report and leaves the exit code", async () => {
    const fixture = app({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }), ".env.production": "BORGO_CSRF=0\n" }, ["package.json"], [".env.production"]);
    expect((await command(fixture, [])).code).toBe(1);
    const accept = await command(fixture, ["--accept", "config/csrf-off@.env.production", "--reason", "an api for machines only, no cookie", "--json"]);
    expect(accept.code).toBe(0);
    expect(JSON.parse(readFileSync(join(fixture.root, AUDIT_FILE), "utf8"))).toEqual({
      version: 1,
      accepted: { "config/csrf-off@.env.production": { reason: "an api for machines only, no cookie", date: "2026-12-27" } },
    });
    const report = JSON.parse(accept.out) as AuditReport;
    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ high: 0, accepted: 1 });
    expect(report.findings[0]).toMatchObject({ id: "config/csrf-off", accepted: { reason: "an api for machines only, no cookie", date: "2026-12-27" } });
    const text = await command(fixture, []);
    expect(text.code).toBe(0);
    expect(text.out).toContain("accepted");
    expect(text.out).toContain("an api for machines only, no cookie");
  });

  test("one place is accepted, not the id: the same mistake in another file still fails", async () => {
    const fixture = app(
      { "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }), ".env.production": "BORGO_CSRF=0\n", ".env.local": "BORGO_CSRF=false\n" },
      ["package.json"],
      [".env.production", ".env.local"],
    );
    expect((await command(fixture, ["--accept", "config/csrf-off@.env.production", "--reason", "known"])).code).toBe(1);
    // the id alone does not name a finding that has a file
    const bare = await command(fixture, ["--accept", "config/csrf-off", "--reason", "known"]);
    expect(bare.code).toBe(1);
    expect(bare.err).toContain("BORGO_E5003");
  });

  test("a reason is required, the id is one of the catalogue, and the file is read strictly", async () => {
    const fixture = app({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }), ".env.production": "BORGO_CSRF=0\n" }, ["package.json"], [".env.production"]);
    for (const argv of [
      ["--accept", "config/csrf-off@.env.production"],
      ["--accept", "config/csrf-off@.env.production", "--reason", "  "],
      ["--accept", "config/no-such-check@.env.production", "--reason", "x"],
      ["--accept", "config/csrf-off@../outside", "--reason", "x"],
    ]) {
      const r = await command(fixture, argv);
      expect(r.code).toBe(1);
      expect(r.err).toContain("BORGO_E5003");
      expect(existsSync(join(fixture.root, AUDIT_FILE))).toBe(false);
    }
    writeFileSync(join(fixture.root, AUDIT_FILE), "{ not json");
    const broken = await command(fixture, []);
    expect(broken.code).toBe(1);
    expect(broken.err).toContain("BORGO_E5003");
    // an entry without a reason accepts nothing
    writeFileSync(join(fixture.root, AUDIT_FILE), JSON.stringify({ version: 1, accepted: { "config/csrf-off@.env.production": { reason: "" } } }));
    expect((await command(fixture, [])).code).toBe(1);
  });
});

describe("--deps", () => {
  const fixture = cleanApp();
  const bunAnswer = JSON.stringify({
    lodash: [{ id: 1094500, url: "https://github.com/advisories/GHSA-xxxx", title: "Prototype Pollution in lodash", severity: "critical", vulnerable_versions: "<4.17.21" }],
    marked: [{ id: 7, url: "https://github.com/advisories/GHSA-yyyy", title: "ReDoS", severity: "moderate", vulnerable_versions: "<4.0.10" }],
  });
  const goAnswer = [
    { config: { protocol_version: "v1.0.0" } },
    { osv: { id: "GO-2025-0001", summary: "Request smuggling in net/http" } },
    { finding: { osv: "GO-2025-0001", fixed_version: "v1.27.6", trace: [{ module: "stdlib", version: "v1.27.5", package: "net/http", function: "ReadRequest" }] } },
    { finding: { osv: "GO-2025-0001", fixed_version: "v1.27.6", trace: [{ module: "stdlib", version: "v1.27.5", package: "net/http" }] } },
    { finding: { osv: "GO-2025-0002", fixed_version: "v0.40.0", trace: [{ module: "golang.org/x/net", version: "v0.39.0" }] } },
  ]
    .map((o) => JSON.stringify(o, null, 2))
    .join("\n");

  test("what the two tools answer is folded into the report", async () => {
    const calls: string[][] = [];
    const env: Partial<AuditEnv> = {
      which: (cmd) => `/usr/bin/${cmd}`,
      exec: (cmd) => {
        calls.push(cmd);
        return cmd[0] === "bun" ? { code: 1, out: bunAnswer } : { code: 3, out: goAnswer };
      },
    };
    const { findings, notChecked } = await runAudit(envOf(fixture, env), { deps: true });
    expect(calls).toEqual([
      ["bun", "audit", "--json"],
      ["govulncheck", "-json", "./..."],
    ]);
    expect(notChecked).toEqual([]);
    expect(findings.map((f) => `${f.id} ${f.severity} ${f.message}`)).toEqual([
      "deps/npm high lodash <4.17.21: Prototype Pollution in lodash (https://github.com/advisories/GHSA-xxxx)",
      "deps/go high GO-2025-0001 in stdlib v1.27.5, in code the app calls (net/http.ReadRequest): Request smuggling in net/http",
      "deps/npm medium marked <4.0.10: ReDoS (https://github.com/advisories/GHSA-yyyy)",
      "deps/go medium GO-2025-0002 in golang.org/x/net v0.39.0, a module the app requires",
    ]);
    expect(findings[1]!.fix).toContain("v1.27.6");
  });

  test("a tool that is missing, or answers what is not read, is said by name and nothing is found for it", async () => {
    const missing = await runAudit(envOf(fixture), { deps: true });
    expect(missing.findings).toEqual([]);
    expect(missing.notChecked.map((n) => n.what)).toEqual(["npm dependencies (bun audit)", "Go modules (govulncheck)"]);
    expect(missing.notChecked[1]!.why).toContain("govulncheck is not installed");
    const odd = await runAudit(envOf(fixture, { which: (cmd) => cmd, exec: () => ({ code: 1, out: "error: could not reach the registry" }) }), { deps: true });
    expect(odd.findings).toEqual([]);
    expect(odd.notChecked.map((n) => n.what)).toEqual(["npm dependencies (bun audit)", "Go modules (govulncheck)"]);
  });

  test("without go.mod, govulncheck is not asked", async () => {
    const noGo = app({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }) }, ["package.json"]);
    const calls: string[] = [];
    await runAudit(envOf(noGo, { which: (cmd) => cmd, exec: (cmd) => (calls.push(cmd[0]!), { code: 0, out: "{}" }) }), { deps: true, only: ["deps"] });
    expect(calls).toEqual(["bun"]);
  });
});

describe("the pieces", () => {
  test("a mask shows a length, and two characters of a long value only", () => {
    expect(maskSecret("abc")).toBe("(3 characters)");
    expect(maskSecret("abcdefghijklmno")).toBe("(15 characters)");
    expect(maskSecret("abcdefghijklmnop")).toBe("ab… (16 characters)");
  });

  test("an environment file: quotes, export, comments, and the line of each", () => {
    const vars = parseEnvFile('# a comment\nA=1\nexport B="two words" # said\n\nC=\'x#y\'\nD=plain # tail\nnot a line\nE=\n');
    expect([...vars].map(([k, v]) => `${k}=${v.value}@${v.line}`)).toEqual(["A=1@2", "B=two words@3", "C=x#y@5", "D=plain@6", "E=@8"]);
  });

  test("the ports a compose file publishes, and on which interface", () => {
    const text = [
      "services:",
      "  app:",
      "    build: .",
      "    ports:",
      '      - "3000:3000"',
      '      - "127.0.0.1:9000:9000"',
      "      - 8080",
      '      - "[::1]:7000:7000"',
      '      - "0.0.0.0:6000:6000/tcp"',
      "      - target: 5000",
      "        published: 5000",
      "      - target: 4000",
      "        published: 4000",
      "        host_ip: 127.0.0.1",
      "  db:",
      "    image: postgres",
      "    ports: ['${DB_PORT}:5432']",
      "",
    ].join("\n");
    expect(publishedPorts(text).map((p) => `${p.service}${p.app ? "*" : ""} ${p.target} ${p.everyInterface ? "every" : "one"}`)).toEqual([
      "app* 3000 every",
      "app* 9000 one",
      "app* 8080 every",
      "app* 7000 one",
      "app* 6000 every",
      "app* 5000 every",
      "app* 4000 one",
      "db 5432 every",
    ]);
    expect(publishedPorts("not: [yaml")).toEqual([]);
  });

  test("a policy: what borgo's own says is not a finding, and a nonce switches unsafe-inline off", () => {
    const own = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; script-src 'self'";
    expect(auditCsp(own)).toEqual([]);
    expect(auditCsp("default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src {nonce} 'strict-dynamic' 'unsafe-inline' https:")).toEqual([]);
    expect(auditCsp("default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline'").map((f) => f.id)).toEqual(["csp/script-unsafe-inline"]);
    expect(auditCsp("default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval' https://cdn.example.com").map((f) => f.id)).toEqual([]);
    expect(auditCsp("img-src 'self'").map((f) => f.id).sort()).toEqual(["csp/missing-base-uri", "csp/missing-frame-ancestors", "csp/missing-object-src", "csp/script-unrestricted"]);
    expect(auditCsp("DEFAULT-SRC 'self'; base-uri 'none'; frame-ancestors 'none'; SCRIPT-SRC 'UNSAFE-EVAL'").map((f) => f.id)).toEqual(["csp/script-unsafe-eval"]);
  });

  test("the flags are ones the command knows", async () => {
    const fixture = cleanApp();
    expect((await command(fixture, ["--nope"])).code).toBe(1);
    expect((await command(fixture, ["extra"])).code).toBe(1);
    expect((await command(fixture, ["--help"])).code).toBe(0);
    // cli.ts hands every argument to the command itself
    expect(unknownArg("audit", ["--fail-on", "low"])).toBeNull();
  });

  test("an environment file named with --env is read too, and one that is not there is refused", async () => {
    const fixture = cleanApp();
    const outside = app({ "prod.env": "BORGO_DEV=true\n" }, []);
    const r = await command(fixture, ["--env", join(outside.root, "prod.env"), "--json"]);
    expect(r.code).toBe(1);
    expect((JSON.parse(r.out) as AuditReport).findings.map((f) => f.id)).toEqual(["config/dev-switch"]);
    expect((await command(fixture, ["--env", join(outside.root, "missing.env")])).code).toBe(1);
  });
});

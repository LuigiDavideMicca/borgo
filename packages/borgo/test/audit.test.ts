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
  auditReport,
  auditCsp,
  encodedForms,
  expandReferences,
  maskSecret,
  prefixBits,
  safe,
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
import { CSP_DEFAULT } from "../src/util";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("audit");
afterAll(() => TEMP.remove());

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
  const root = TEMP.dir();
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
    "bunfig.toml": 'preload = ["./setup.ts"]\n',
    Dockerfile: "FROM alpine AS tools\nFROM golang:1.21 AS build\nCOPY --from=oven/bun:1.1 /usr/local/bin/bun /usr/local/bin/bun\nFROM oven/bun:1.1-slim\n",
    "api/middleware.go": 'package api\n\nimport "github.com/LuigiDavideMicca/borgo/v2"\n\nfunc check(w http.ResponseWriter, r *http.Request) {\n\tif !borgo.IsFill(r) {\n\t\thttp.Error(w, "no", 401)\n\t}\n}\n',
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
    ".env.local": "BORGO_CSP=0\nBORGO_TRUSTED_PROXIES=10.0.0.0/8\n",
    "pages/index.tsx": 'import { defineCsp } from "borgo-framework";\n\nexport const csp = defineCsp({ "img-src": ["http://img.example.org"] });\n\nexport default () => null;\n',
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
      "      BORGO_METRICS_TOKEN: abc123",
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
    "go.mod": `module clean\n\ngo ${FLOORS.go}\n\nrequire github.com/LuigiDavideMicca/borgo/v2 v${major}.${minor}.0\n`,
    Dockerfile: `FROM golang:${FLOORS.go.split(".").slice(0, 2).join(".")} AS build\nCOPY --from=oven/bun:${FLOORS.bun.split(".").slice(0, 2).join(".")} /usr/local/bin/bun /usr/local/bin/bun\nFROM gcr.io/distroless/base-debian12:nonroot\n`,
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
    expect(AUDIT_GROUPS).toEqual(["config", "secrets", "csp", "images", "versions", "code", "deps"]);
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
    // the two "present" checks are of a folder audited from outside, where git is not asked: test/audit-typed-path.test.ts
    expect(found).toEqual(Object.keys(AUDIT_CHECKS).filter((id) => !id.startsWith("deps/") && !id.endsWith("-present")).sort());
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
    expect(at("config/compose-service-public")).toEqual(["docker-compose.yml:14"]);
    expect(at("config/metrics-open")).toEqual([".env.production:8"]);
    expect(at("config/metrics-token-weak")).toEqual(["docker-compose.yml:10"]);
    expect(at("config/trusted-proxies-all")).toEqual([".env.production:6"]);
    expect(at("config/trusted-proxies-wide")).toEqual([".env.local:2"]);
    expect(at("csp/page-origins")).toEqual(["pages/index.tsx:3"]);
    expect(at("versions/image-unpinned")).toEqual(["Dockerfile:1"]);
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
      // nor its beginning: a mask shows none of it
      if (body.length >= 12) expect(all.includes(body.slice(0, 8))).toBe(false);
      if (body.length >= 16) expect(all.includes(body.slice(0, 5))).toBe(false);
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
    expect(Object.keys(report).sort()).toEqual(["asked", "counts", "failOn", "findings", "groups", "notChecked", "ok", "root", "trust", "version"]);
    expect(report.notChecked.filter((n) => !n.standing).map((n) => n.group)).toEqual(["deps"]);
    // the limits of the checks themselves are lines of the run too
    expect(report.notChecked.filter((n) => n.standing).map((n) => n.group)).toEqual(["config", "secrets", "secrets"]);
    // the worst first
    const order = ["high", "medium", "low", "info"];
    const severities = report.findings.map((f) => order.indexOf(f.severity));
    expect(severities).toEqual([...severities].sort((a, b) => a - b));
  });

  test("--only and --skip choose the groups", async () => {
    const only = JSON.parse((await command(fixture, ["--only", "csp,images", "--json"])).out) as AuditReport;
    expect([...new Set(only.findings.map((f) => f.group))].sort()).toEqual(["csp", "images"]);
    const skip = JSON.parse((await command(fixture, ["--skip", "csp", "--skip", "secrets", "--json"])).out) as AuditReport;
    expect([...new Set(skip.findings.map((f) => f.group))].sort()).toEqual(["code", "config", "images", "versions"]);
    expect((await command(fixture, ["--only", "nope"])).code).toBe(2);
  });

  test("--fail-on moves the line: the low findings of one group alone", async () => {
    const low = await command(fixture, ["--only", "versions", "--fail-on", "low", "--json"]);
    expect(low.code).toBe(1);
    const images = await command(fixture, ["--only", "images"]);
    // medium findings, and the line is at high
    expect(images.code).toBe(0);
    expect((await command(fixture, ["--only", "images", "--fail-on", "medium"])).code).toBe(1);
    expect((await command(fixture, ["--fail-on", "terrible"])).code).toBe(2);
  });
});

describe("an app with none", () => {
  const fixture = cleanApp();

  test("zero findings, exit 0, and what was not checked is said", async () => {
    const { findings, notChecked } = await runAudit(envOf(fixture), {});
    expect(findings).toEqual([]);
    // what the host gives by reference is said, and is not a finding
    expect(notChecked.filter((n) => !n.standing).map((n) => `${n.group}: ${n.what}`)).toEqual([
      "config: BORGO_METRICS_TOKEN in .env.production",
      "config: POSTGRES_PASSWORD in docker-compose.yml",
      "deps: known vulnerabilities of the dependencies",
    ]);
    expect(notChecked.find((n) => n.what.startsWith("BORGO_METRICS_TOKEN"))!.why).toContain("METRICS_TOKEN");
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
    expect(notChecked.filter((n) => !n.standing).map((n) => `${n.group}: ${n.what}`)).toEqual([
      "secrets: the client bundle",
      "secrets: the files git tracks",
      "images: runtime.remote of images.ts",
      "deps: known vulnerabilities of the dependencies",
    ]);
  });

  test("outside an app the command refuses, with its code", async () => {
    const nowhere = app({ "readme.txt": "x" }, []);
    const r = await command(nowhere, []);
    expect(r.code).toBe(2);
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
    const written = JSON.parse(readFileSync(join(fixture.root, AUDIT_FILE), "utf8"));
    expect(written).toEqual({
      version: 3,
      accepted: { "config/csrf-off@.env.production": { reason: "an api for machines only, no cookie", date: "2026-12-27", salt: expect.stringMatching(/^[0-9a-f]{32}$/), count: 1, pins: [expect.stringMatching(/^[0-9a-f]{16}$/)] } },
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
    expect(bare.code).toBe(2);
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
      expect(r.code).toBe(2);
      expect(r.err).toContain("BORGO_E5003");
      expect(existsSync(join(fixture.root, AUDIT_FILE))).toBe(false);
    }
    writeFileSync(join(fixture.root, AUDIT_FILE), "{ not json");
    const broken = await command(fixture, []);
    expect(broken.code).toBe(2);
    expect(broken.err).toContain("BORGO_E5003");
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
    { SBOM: { go_version: "go1.27.5", modules: [] } },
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
        return cmd[0] === "bun" ? { code: 1, out: bunAnswer } : { code: 0, out: goAnswer };
      },
    };
    const { findings, notChecked } = await runAudit(envOf(fixture, env), { deps: true });
    expect(calls).toEqual([
      ["bun", "audit", "--json"],
      ["govulncheck", "-json", "./..."],
      // to say which proxy go was set to use
      ["go", "env", "GOPROXY", "GONOSUMDB", "GOPRIVATE", "GOFLAGS"],
    ]);
    expect(notChecked.filter((n) => n.group === "deps")).toEqual([]);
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
    const deps = (r: { notChecked: { group: string; what: string; why: string }[] }) => r.notChecked.filter((n) => n.group === "deps");
    expect(deps(missing).map((n) => n.what)).toEqual(["npm dependencies (bun audit)", "Go modules (govulncheck)"]);
    expect(deps(missing)[1]!.why).toContain("govulncheck is not installed");
    const odd = await runAudit(envOf(fixture, { which: (cmd) => cmd, exec: () => ({ code: 1, out: "error: could not reach the registry" }) }), { deps: true });
    expect(odd.findings).toEqual([]);
    expect(deps(odd).map((n) => n.what)).toEqual(["npm dependencies (bun audit)", "Go modules (govulncheck)"]);
  });

  test("without go.mod, govulncheck is not asked", async () => {
    const noGo = app({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } }) }, ["package.json"]);
    const calls: string[] = [];
    await runAudit(envOf(noGo, { which: (cmd) => cmd, exec: (cmd) => (calls.push(cmd[0]!), { code: 0, out: "{}" }) }), { deps: true, only: ["deps"] });
    expect(calls).toEqual(["bun"]);
  });
});

describe("the pieces", () => {
  test("a mask is the class of a length, and no character of the value", () => {
    expect(maskSecret("abc")).toBe("(under 16 characters)");
    expect(maskSecret("abcdefghijklmno")).toBe("(under 16 characters)");
    expect(maskSecret("abcdefghijklmnop")).toBe("(16 to 31 characters)");
    expect(maskSecret("q".repeat(32))).toBe("(32 to 63 characters)");
    expect(maskSecret("q".repeat(64))).toBe("(64 characters or more)");
    for (const value of ["Zq", "Zq7!xK2mW9pL4vB8", "Zq".repeat(40)]) expect(maskSecret(value)).not.toMatch(/[Zq]/);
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
    expect((await command(fixture, ["--nope"])).code).toBe(2);
    expect((await command(fixture, ["extra"])).code).toBe(2);
    expect((await command(fixture, ["--help"])).code).toBe(0);
    // cli.ts hands every argument to the command itself
    expect(unknownArg("audit", ["--fail-on", "low"])).toBeNull();
  });

  test("an environment file named with --env is read too, and one that is not there is refused", async () => {
    const fixture = cleanApp();
    const outside = app({ "prod.env": "BORGO_DEV=true\n" }, []);
    const r = await command(fixture, ["--env", join(outside.root, "prod.env"), "--json"]);
    expect(r.code).toBe(1);
    const found = (JSON.parse(r.out) as AuditReport).findings;
    expect(found.map((f) => f.id)).toEqual(["config/dev-switch"]);
    // the path is the one typed, with nothing put in front of it
    expect(found[0]!.file).toBe(join(outside.root, "prod.env").replaceAll("\\", "/"));
    const missing = await command(fixture, ["--env", "elsewhere/missing.env"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("--env elsewhere/missing.env cannot be read");
    expect(missing.err).not.toContain(fixture.root);
  });
});

// ---------------------------------------------------------------------------
// what a clean run must not be wrong about

const pkg = JSON.stringify({ name: "a", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
const small = (files: Record<string, string>, tracked: string[] = ["package.json"]) => app({ "package.json": pkg, ...files }, tracked, [".env", ".env.production", ".env.local"]);
const ids = async (fixture: Fixture, more: Partial<AuditEnv> = {}, options: Parameters<typeof runAudit>[1] = {}) => {
  const r = await runAudit(envOf(fixture, more), options);
  return { ids: r.findings.map((f) => f.id).sort(), findings: r.findings, notChecked: r.notChecked.filter((n) => n.group !== "deps" && !n.standing) };
};

describe("a value given by reference", () => {
  test("a reference the files resolve is read as what it resolves to", async () => {
    const r = await ids(small({ ".env": `WEAK=${SECRETS.weakSession}\n`, ".env.production": "SESSION_SECRET=${WEAK}\n" }));
    expect(r.ids).toEqual(["config/session-secret-weak"]);
    expect(r.notChecked.filter((n) => n.group === "config")).toEqual([]);
  });

  test("a default is what a host that sets nothing runs on", async () => {
    const r = await ids(small({ ".env.production": `SESSION_SECRET=\${HOST_SECRET:-${SECRETS.weakSession}}\n` }));
    expect(r.ids).toEqual(["config/session-secret-weak"]);
  });

  test("only a reference no file resolves is passed over, and it is said by name", async () => {
    const r = await ids(small({ ".env.production": "SESSION_SECRET=${HOST_SECRET}\nBORGO_CSP=$HOST_CSP\nPLAIN=${OTHER}\n" }));
    expect(r.ids).toEqual([]);
    expect(r.notChecked.filter((n) => n.group === "config")).toEqual([
      { group: "config", what: "SESSION_SECRET, BORGO_CSP in .env.production", why: "given by a reference (HOST_SECRET, HOST_CSP) that no file here sets: what the host gives is not read" },
    ]);
  });

  test("a $ in single quotes, or one that names nothing, is a character of the value", async () => {
    // weak, and with a $ in it: read, where a value with a $ used to be skipped whole
    expect((await ids(small({ ".env.production": "SESSION_SECRET='pa$$word'\n" }))).ids).toEqual(["config/session-secret-weak"]);
    expect((await ids(small({ ".env.production": "SESSION_SECRET=short$\n" }))).ids).toEqual(["config/session-secret-weak"]);
    expect((await ids(small({ ".env.production": "SESSION_SECRET=a$$b\n" }))).ids).toEqual(["config/session-secret-weak"]);
  });

  test("the grammar: braces, bare names, defaults, $$, and what stays unknown", () => {
    const known: Record<string, string> = { A: "one", B: "${A}-two", EMPTY: "" };
    const lookup = (name: string) => known[name];
    expect(expandReferences("x-${A}-$A", lookup)).toEqual({ value: "x-one-one", unresolved: [] });
    expect(expandReferences("${B}", lookup)).toEqual({ value: "one-two", unresolved: [] });
    expect(expandReferences("${NONE:-fallback} ${EMPTY:-f2} ${EMPTY-f3} ${A:-f4}", lookup)).toEqual({ value: "fallback f2  one", unresolved: [] });
    expect(expandReferences("cost: $$5 and ${NONE}", lookup)).toEqual({ value: "cost: $5 and ${NONE}", unresolved: ["NONE"] });
    expect(expandReferences("${A:?must} ${NONE:?must} ${A:+other}", lookup).unresolved).toEqual(["NONE", "A"]);
    // a variable that names itself ends
    expect(expandReferences("${LOOP}", (name) => (name === "LOOP" ? "${LOOP}" : undefined)).unresolved).toEqual(["LOOP"]);
  });
});

describe("secrets in tracked files and in the bundle", () => {
  const token = (n: number) => "gh" + "p_" + String(n).repeat(36).slice(0, 36);

  test("every line that holds a token is a finding, up to five, and the rest is counted", async () => {
    const text = [1, 2, 3, 4, 5, 6, 7].map((n) => `token ${n}: ${token(n)}`).join("\n");
    const r = await ids(small({ "notes.txt": `${text}\n`, "one.txt": `x\n${token(8)}\n` }, ["package.json", "notes.txt", "one.txt"]), {}, { only: ["secrets"] });
    const hits = r.findings.filter((f) => f.id === "secrets/token-in-file");
    expect(hits.map((f) => `${f.file}:${f.line}`)).toEqual(["notes.txt:1", "notes.txt:2", "notes.txt:3", "notes.txt:4", "notes.txt:5", "one.txt:2"]);
    expect(hits[4]!.message).toContain("and 2 more in this file");
    expect(hits[5]!.message).not.toContain("more in this file");
  });

  test("a file past the first MiB is named as cut", async () => {
    const r = await ids(small({ "big.txt": "a line\n".repeat(160_000), "small.txt": "x\n" }, ["package.json", "big.txt", "small.txt"]), {}, { only: ["secrets"] });
    expect(r.notChecked.map((n) => n.what)).toContain("1 tracked file past the first MiB: big.txt");
  });

  test("a server value is found in the bundle as base64, base64url, hex, URL-encoded and JSON-escaped text", async () => {
    const value = '~~~Kp7?"x/Yw+3\\nR9~zQ4&vT1=mE8';
    const forms = encodedForms(value);
    expect(forms.map((f) => f.form)).toEqual(["", "base64", "base64url", "hex", "hex", "URL-encoded", "JSON-escaped"]);
    expect(new Set(forms.map((f) => f.text)).size).toBe(7);
    for (const { form, text } of forms) {
      const fixture = small({ ".env": `API_SECRET='${value}'\n`, "public/assets/app.js": `var a="${form === "" || form === "JSON-escaped" ? "x" : ""}";\nvar b=\`${text.replaceAll("\\", "\\\\")}\`;` });
      if (form === "") continue;
      // the JSON-escaped form is what a bundler writes into a string
      if (form === "JSON-escaped") writeFileSync(join(fixture.root, "public/assets/app.js"), `var a="x";\nvar b="${text}";`);
      const r = await ids(fixture, {}, { only: ["secrets"] });
      expect(r.findings.map((f) => `${f.id} ${f.file}:${f.line}`)).toEqual(["secrets/client-bundle-value public/assets/app.js:2"]);
      expect(r.findings[0]!.message).toContain(`written as ${form}`);
      expect(r.findings[0]!.message).not.toContain(text.slice(0, 6));
    }
    // and the value cut in two is not found: the docs say so
    const split = small({ ".env": `API_SECRET='${value}'\n`, "public/assets/app.js": `var b="${value.slice(0, 10)}"+"x"` });
    expect((await ids(split, {}, { only: ["secrets"] })).ids).toEqual([]);
  });
});

describe("the policy the app would send", () => {
  test("with no BORGO_CSP it is borgo's own, read by the function the server reads it with, and it has no finding", async () => {
    expect(auditCsp(CSP_DEFAULT)).toEqual([]);
    expect((await ids(small({}), {}, { only: ["csp"] })).ids).toEqual([]);
    expect((await ids(small({ ".env.production": "BORGO_CSP=true\n" }), {}, { only: ["csp"] })).ids).toEqual([]);
    expect((await ids(small({ ".env.production": "BORGO_CSP=false\n" }), {}, { only: ["csp"] })).ids).toEqual(["csp/off"]);
  });

  test("a value the server refuses at start is said, not read as a policy", async () => {
    const r = await ids(small({ ".env.production": "BORGO_CSP=flase\n" }), {}, { only: ["csp"] });
    expect(r.ids).toEqual([]);
    expect(r.notChecked.map((n) => n.what)).toEqual(["BORGO_CSP in .env.production"]);
  });

  test("a page's csp export: its origins are listed, clear text is a finding, and code is said to be unread", async () => {
    const r = await ids(
      small({
        "pages/shop/index.tsx": 'export const csp = defineCsp({\n  "connect-src": ["https://api.example.com", "ws://live.example.com"],\n  "img-src": ["http://localhost:9000"],\n});\nexport default () => null;\n',
        "pages/_layout.tsx": "import { origins } from '../origins';\nexport const csp = defineCsp(origins)\nexport default () => null;\n",
        "pages/plain.tsx": "// export const csp is not here\nexport default () => null;\n",
      }),
      {},
      { only: ["csp"] },
    );
    expect(r.findings.map((f) => `${f.id} ${f.file}:${f.line}`).sort()).toEqual(["csp/http-source pages/shop/index.tsx:1", "csp/page-origins pages/shop/index.tsx:1"]);
    expect(r.findings.find((f) => f.id === "csp/page-origins")!.message).toContain("https://api.example.com ws://live.example.com http://localhost:9000");
    expect(r.findings.find((f) => f.id === "csp/http-source")!.message).toContain("ws://live.example.com,");
    expect(r.notChecked.map((n) => n.what)).toEqual(["the csp export of pages/_layout.tsx"]);
  });
});

describe("/metrics and the token that guards it", () => {
  const compose = (app: string[], other: string[] = []) => ["services:", "  app:", "    build: .", "    environment:", ...app.map((l) => `      ${l}`), "  worker:", "    image: worker:1", "    environment:", "      A: b", ...other.map((l) => `      ${l}`), ""].join("\n");

  test("a token given to another service does not guard this one", async () => {
    const r = await ids(small({ "docker-compose.yml": compose(["BORGO_METRICS: 1"], ["BORGO_METRICS_TOKEN: w8Kq2mZx7Lp4Vb9Tn3Rc6Yh1"]) }), {}, { only: ["config"] });
    expect(r.ids).toEqual(["config/metrics-open"]);
    expect(r.findings[0]!.message).toContain("docker-compose.yml sets one, for another server");
  });

  test("a token of the same server guards it, from its environment or its env_file", async () => {
    expect((await ids(small({ "docker-compose.yml": compose(["BORGO_METRICS: 1", "BORGO_METRICS_TOKEN: w8Kq2mZx7Lp4Vb9Tn3Rc6Yh1"]) }), {}, { only: ["config"] })).ids).toEqual([]);
    const viaFile = ["services:", "  app:", "    build: .", "    env_file: [ops/app.env]", "    environment:", "      BORGO_METRICS: 1", ""].join("\n");
    expect((await ids(small({ "docker-compose.yml": viaFile, "ops/app.env": "BORGO_METRICS_TOKEN=w8Kq2mZx7Lp4Vb9Tn3Rc6Yh1\n" }), {}, { only: ["config"] })).ids).toEqual([]);
    expect((await ids(small({ ".env": "BORGO_METRICS_TOKEN=w8Kq2mZx7Lp4Vb9Tn3Rc6Yh1\n", ".env.production": "BORGO_METRICS=true\n" }), {}, { only: ["config"] })).ids).toEqual([]);
  });

  test("an empty token is no token, a short one is weak, and one the host gives is said", async () => {
    expect((await ids(small({ ".env.production": "BORGO_METRICS=1\nBORGO_METRICS_TOKEN=\n" }), {}, { only: ["config"] })).ids).toEqual(["config/metrics-open"]);
    expect((await ids(small({ ".env.production": "BORGO_METRICS=1\nBORGO_METRICS_TOKEN=letmein\n" }), {}, { only: ["config"] })).ids).toEqual(["config/metrics-token-weak"]);
    const host = await ids(small({ ".env.production": "BORGO_METRICS=1\nBORGO_METRICS_TOKEN=${TOKEN}\n" }), {}, { only: ["config"] });
    expect(host.ids).toEqual([]);
    expect(host.notChecked.map((n) => n.what)).toEqual(["BORGO_METRICS_TOKEN in .env.production"]);
  });
});

describe("the proxies that are trusted", () => {
  test("a prefix is a number of addresses", () => {
    const table: [string, unknown][] = [
      ["0.0.0.0/0", { family: 4, bits: 32 }],
      ["10.0.0.0/8", { family: 4, bits: 24 }],
      ["192.168.1.0/24", { family: 4, bits: 8 }],
      ["203.0.113.7", { family: 4, bits: 0 }],
      ["::/0", { family: 6, bits: 128 }],
      ["2001:db8::/32", { family: 6, bits: 96 }],
      ["2001:db8::1", { family: 6, bits: 0 }],
      ["::ffff:0.0.0.0/96", { family: 4, bits: 32 }],
      ["::ffff:10.0.0.0/104", { family: 4, bits: 24 }],
      ["10.0.0.0/33", null],
      ["::/129", null],
      ["private", null],
      ["proxy.internal", null],
    ];
    for (const [entry, bits] of table) expect([entry, prefixBits(entry)]).toEqual([entry, bits as ReturnType<typeof prefixBits>]);
  });

  test("everything is high, more than a /16 or a /48 is a finding with its count, and a proxy's own network is none", async () => {
    const of = async (value: string) => (await ids(small({ ".env.production": `BORGO_TRUSTED_PROXIES=${value}\n` }), {}, { only: ["config"] })).findings.map((f) => `${f.id} ${f.severity}`);
    expect(await of("0.0.0.0/0")).toEqual(["config/trusted-proxies-all high"]);
    expect(await of("203.0.113.7, ::/0")).toEqual(["config/trusted-proxies-all high"]);
    expect(await of("::ffff:0.0.0.0/96")).toEqual(["config/trusted-proxies-all high"]);
    expect(await of("0.0.0.0/1")).toEqual(["config/trusted-proxies-wide medium"]);
    expect(await of("10.0.0.0/8")).toEqual(["config/trusted-proxies-wide medium"]);
    expect(await of("172.16.0.0/15")).toEqual(["config/trusted-proxies-wide medium"]);
    expect(await of("172.16.0.0/16")).toEqual([]);
    expect(await of("2001:db8::/47")).toEqual(["config/trusted-proxies-wide medium"]);
    expect(await of("2001:db8::/48,192.168.1.0/24,203.0.113.7,none")).toEqual([]);
    expect(await of("proxy.internal/99")).toEqual(["config/trusted-proxies-wide low"]);
    const wide = await ids(small({ ".env.production": "BORGO_TRUSTED_PROXIES=10.0.0.0/8,2001:db8::/32\n" }), {}, { only: ["config"] });
    expect(wide.findings[0]!.message).toContain("10.0.0.0/8 (16,777,216 addresses), 2001:db8::/32 (2^96 addresses)");
  });
});

describe("what a compose file names", () => {
  test("include, extends and env_file are followed inside the app", async () => {
    const r = await ids(
      small({
        "docker-compose.yml": ["include:", "  - ops/db.yml", "  - path: ops/cache.yml", "services:", "  app:", "    build: .", "    extends:", "      file: ops/base.yml", "      service: base", "    env_file:", "      - ops/app.env", "      - path: ops/more.env", "        required: false", ""].join("\n"),
        "ops/db.yml": ["services:", "  db:", "    image: postgres:17", "    ports:", '      - "5432:5432"', ""].join("\n"),
        "ops/cache.yml": ["services:", "  cache:", "    image: redis:8", "    ports: ['6379:6379']", ""].join("\n"),
        "ops/base.yml": ["services:", "  base:", "    environment:", "      BORGO_CSRF: 'false'", ""].join("\n"),
        "ops/app.env": "BORGO_DEV=1\n",
        "ops/more.env": "SESSION_SECURE=0\n",
      }),
      {},
      { only: ["config"] },
    );
    expect(r.findings.map((f) => `${f.id} ${f.file}:${f.line}`).sort()).toEqual([
      "config/compose-service-public ops/cache.yml:4",
      "config/compose-service-public ops/db.yml:5",
      "config/cookie-not-secure ops/more.env:1",
      "config/csrf-off ops/base.yml:4",
      "config/dev-switch ops/app.env:1",
    ]);
    expect(r.notChecked).toEqual([]);
  });

  test("what leads outside the app, or is not there, is not read and is said by name", async () => {
    const outside = app({ "other.yml": ["services:", "  db:", "    image: x:1", "    ports: ['1:1']", ""].join("\n"), "prod.env": "BORGO_DEV=1\n" }, []);
    const r = await ids(
      small({
        "docker-compose.yml": ["include:", "  - ../other.yml", `  - ${join(outside.root, "other.yml").replaceAll("\\", "/")}`, "  - ops/gone.yml", "services:", "  app:", "    build: .", "    extends:", "      file: ${BASE_FILE}", "      service: base", "    env_file:", "      - ../prod.env", `      - ${join(outside.root, "prod.env").replaceAll("\\", "/")}`, "      - ops/gone.env", ""].join("\n"),
      }),
      {},
      { only: ["config"] },
    );
    expect(r.ids).toEqual([]);
    expect(r.notChecked.map((n) => n.what.replace(outside.root.replaceAll("\\", "/"), "<abs>"))).toEqual([
      "include of docker-compose.yml: ../other.yml",
      "include of docker-compose.yml: <abs>/other.yml",
      "services.app.extends of docker-compose.yml: ${BASE_FILE}",
      "services.app.env_file of docker-compose.yml: ../prod.env",
      "services.app.env_file of docker-compose.yml: <abs>/prod.env",
      "services.app.env_file of docker-compose.yml: ops/gone.env",
      "the compose file ops/gone.yml",
    ]);
  });

  test("compose files that include one another end", async () => {
    const r = await ids(small({ "docker-compose.yml": "include: [a.yml]\nservices: {}\n", "a.yml": "include: [docker-compose.yml, a.yml]\nservices: {}\n" }), {}, { only: ["config"] });
    expect(r.ids).toEqual([]);
    expect(r.notChecked).toEqual([]);
  });
});

describe("the images of a Dockerfile", () => {
  const of = async (dockerfile: string) => (await ids(small({ Dockerfile: dockerfile }), {}, { only: ["versions"] })).findings.map((f) => `${f.id}:${f.line}`);

  test("no tag, latest, and a tag only a build argument says are findings", async () => {
    expect(await of("FROM node\nFROM node:latest\nFROM registry.example.com:5000/team/app\nARG TAG\nFROM oven/bun:${TAG}\nFROM $BASE\n")).toEqual([
      "versions/image-unpinned:1",
      "versions/image-unpinned:2",
      "versions/image-unpinned:3",
      "versions/image-unpinned:5",
      "versions/image-unpinned:6",
    ]);
  });

  test("a version, a digest, a stage and scratch are none; an argument with a default is its default", async () => {
    const digest = `sha256:${"ab".repeat(32)}`;
    expect(await of(`ARG GO=${FLOORS.go}\nFROM golang:\${GO} AS build\nFROM registry.example.com:5000/team/app:3.2 AS base\nFROM node@${digest}\nFROM build AS again\nCOPY --from=build /a /a\nCOPY --from=0 /a /a\nFROM scratch\n`)).toEqual([]);
    expect(await of("ARG BUN=1.1\nFROM oven/bun:$BUN\n")).toEqual(["versions/bun-image:2"]);
  });
});

describe("an acceptance is of what was found", () => {
  const SALT = "0123456789abcdef0123456789abcdef";
  const fileOf = (fixture: Fixture) => readFileSync(join(fixture.root, AUDIT_FILE), "utf8");

  test("a policy accepted and then changed is open again, and says an acceptance was there", async () => {
    const fixture = small({ ".env.production": "BORGO_CSP=\"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-eval'\"\n" });
    expect((await command(fixture, ["--accept", "csp/script-unsafe-eval@.env.production", "--reason", "the report viewer compiles templates"])).code).toBe(0);
    expect((await command(fixture, [])).code).toBe(0);
    writeFileSync(join(fixture.root, ".env.production"), "BORGO_CSP=\"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-eval' https://cdn.example.com\"\n");
    const later = await command(fixture, ["--json"]);
    expect(later.code).toBe(1);
    const report = JSON.parse(later.out) as AuditReport;
    expect(report.counts).toMatchObject({ high: 1, accepted: 0 });
    expect(report.findings[0]).toMatchObject({ id: "csp/script-unsafe-eval", changed: true });
    expect(report.findings[0]!.message).toContain("what was accepted changed");
    expect(report.findings[0]!.accepted).toBeUndefined();
    // put back, it is the accepted one again
    writeFileSync(join(fixture.root, ".env.production"), "BORGO_CSP=\"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-eval'\"\n");
    expect((await command(fixture, [])).code).toBe(0);
  });

  test("a line that moves is the same finding: the pin has no line number in it", async () => {
    const fixture = small({ ".env.production": "BORGO_CSRF=0\n" });
    expect((await command(fixture, ["--accept", "config/csrf-off@.env.production", "--reason", "machines only"])).code).toBe(0);
    writeFileSync(join(fixture.root, ".env.production"), "# moved\n\nA=1\nBORGO_CSRF=0\n");
    expect((await command(fixture, [])).code).toBe(0);
  });

  test("a second finding of the same id in the same file is not accepted with the first", async () => {
    const one = "gh" + "p_" + "a".repeat(36);
    const two = "gh" + "p_" + "b".repeat(36);
    const fixture = small({ "notes.txt": `old, revoked: ${one}\n` }, ["package.json", "notes.txt"]);
    // of a secret the pin keeps one byte, so under a random salt two tokens share a pin one time in 256: the salt is fixed here
    const fixed = { salt: () => SALT };
    expect((await command(fixture, ["--accept", "secrets/token-in-file@notes.txt", "--reason", "revoked in March, kept for the test"], fixed)).code).toBe(0);
    writeFileSync(join(fixture.root, "notes.txt"), `old, revoked: ${one}\nnew: ${two}\n`);
    const later = await command(fixture, ["--json"], fixed);
    expect(later.code).toBe(1);
    const report = JSON.parse(later.out) as AuditReport;
    expect(report.findings.map((f) => `${f.line} ${f.accepted ? "accepted" : f.changed ? "changed" : "open"}`)).toEqual(["1 accepted", "2 changed"]);
    // accepted again, both are: one entry, two pins
    expect((await command(fixture, ["--accept", "secrets/token-in-file@notes.txt", "--reason", "both revoked"], fixed)).code).toBe(0);
    const written = JSON.parse(fileOf(fixture));
    expect(written.accepted["secrets/token-in-file@notes.txt"].pins.length).toBe(2);
    // written back in the shape of now: no salt of the file, one of each acceptance
    expect([written.version, written.salt]).toEqual([3, undefined]);
  });

  test("an acceptance holds how many findings it covered: one more in the file reopens it, whatever its pin", async () => {
    const one = "gh" + "p_" + "c".repeat(36);
    const two = "gh" + "p_" + "e".repeat(36);
    const fixture = small({ "notes.txt": `old, revoked: ${one}\nnew: ${two}\n` }, ["package.json", "notes.txt"]);
    const fixed = { salt: () => SALT };
    expect((await command(fixture, ["--accept", "secrets/token-in-file@notes.txt", "--reason", "revoked"], fixed)).code).toBe(0);
    const entry = JSON.parse(fileOf(fixture)).accepted["secrets/token-in-file@notes.txt"];
    expect([entry.count, entry.pins.length]).toEqual([2, 2]);
    // more pins than the count is no acceptance at all
    const whole = fileOf(fixture);
    writeFileSync(join(fixture.root, AUDIT_FILE), whole.replace('"count":2', '"count":1'));
    expect((await command(fixture, ["--json"], fixed)).code).toBe(2);
    // one finding was accepted, with its one pin: a pin is of one finding, so the second is open
    writeFileSync(join(fixture.root, AUDIT_FILE), whole.replace('"count":2', '"count":1').replace(/"pins":\["([0-9a-f]{16})","[0-9a-f]{16}"\]/, '"pins":["$1"]'));
    const later = await command(fixture, ["--json"], fixed);
    const report = JSON.parse(later.out) as AuditReport;
    expect([later.code, report.findings.map((f) => (f.accepted ? "accepted" : f.changed ? "changed" : "open")).sort()]).toEqual([1, ["accepted", "changed"]]);
    // accepted again it covers two; one of them taken away is still accepted
    expect((await command(fixture, ["--accept", "secrets/token-in-file@notes.txt", "--reason", "both revoked"], fixed)).code).toBe(0);
    expect(JSON.parse(fileOf(fixture)).accepted["secrets/token-in-file@notes.txt"].count).toBe(2);
    expect((await command(fixture, [], fixed)).code).toBe(0);
    writeFileSync(join(fixture.root, "notes.txt"), `old, revoked: ${one}\n`);
    expect((await command(fixture, [], fixed)).code).toBe(0);
    // a count that is no count is not read as none
    writeFileSync(join(fixture.root, AUDIT_FILE), fileOf(fixture).replace('"count":2', '"count":"many"'));
    expect((await command(fixture, [], fixed)).code).toBe(2);
  });

  test("an acceptance with no count is not one", async () => {
    const one = "gh" + "p_" + "d".repeat(36);
    const fixture = small({ "notes.txt": `old, revoked: ${one}\n` }, ["package.json", "notes.txt"]);
    const fixed = { salt: () => SALT };
    expect((await command(fixture, ["--accept", "secrets/token-in-file@notes.txt", "--reason", "revoked"], fixed)).code).toBe(0);
    writeFileSync(join(fixture.root, AUDIT_FILE), fileOf(fixture).replace(/"count":1,?/, ""));
    expect(fileOf(fixture)).not.toContain("count");
    expect((await command(fixture, [], fixed)).code).toBe(2);
  });

  test("a secret that is replaced is a new finding, and the file holds nothing of either", async () => {
    const fixture = small({ ".env.production": `SESSION_SECRET=${SECRETS.weakSession}\n` });
    const fixed = { salt: () => SALT };
    expect((await command(fixture, ["--accept", "config/session-secret-weak@.env.production", "--reason", "a preview box, wiped nightly"], fixed)).code).toBe(0);
    const first = fileOf(fixture);
    writeFileSync(join(fixture.root, ".env.production"), `SESSION_SECRET=${SECRETS.shortSession}\n`);
    expect((await command(fixture, [], fixed)).code).toBe(1);
    expect((await command(fixture, ["--accept", "config/session-secret-weak@.env.production", "--reason", "still the preview box"])).code).toBe(0);
    for (const text of [first, fileOf(fixture)]) {
      for (const secret of [SECRETS.weakSession, SECRETS.shortSession]) {
        expect(text.includes(secret)).toBe(false);
        expect(text.includes(secret.slice(0, 4))).toBe(false);
        expect(text).not.toContain("characters");
      }
      // the keys of the file, and no other
      expect(Object.keys(JSON.parse(text)).sort()).toEqual(["accepted", "version"]);
      expect(Object.keys(JSON.parse(text).accepted["config/session-secret-weak@.env.production"]).sort()).toEqual(["count", "date", "pins", "reason", "salt"]);
    }
  });

  test("of a secret the pin keeps one byte: under another salt the same acceptance is another pin", async () => {
    const pins: string[] = [];
    for (const salt of [SALT, "f".repeat(32)]) {
      const fixture = small({ ".env.production": `SESSION_SECRET=${SECRETS.weakSession}\n` });
      await command(fixture, ["--accept", "config/session-secret-weak@.env.production", "--reason", "x"], { salt: () => salt });
      pins.push(JSON.parse(fileOf(fixture)).accepted["config/session-secret-weak@.env.production"].pins[0]);
    }
    expect(pins[0]).not.toBe(pins[1]);
  });

  test("a file of the wrong shape is refused whole, with exit 2", async () => {
    const fixture = small({ ".env.production": "BORGO_CSRF=0\n" });
    const good = { reason: "r", date: "2026-12-27", pins: ["0123456789abcdef"] };
    const shapes: unknown[] = [
      [],
      "accepted",
      null,
      { version: 1, accepted: {} },
      { version: 2, accepted: {} },
      { version: 2, salt: "short", accepted: {} },
      { version: 2, salt: SALT },
      { version: 2, salt: SALT, accepted: [] },
      { version: 2, salt: SALT, accepted: { "config/csrf-off@.env.production": "yes" } },
      { version: 2, salt: SALT, accepted: { "config/csrf-off@.env.production": { ...good, reason: "" } } },
      { version: 2, salt: SALT, accepted: { "config/csrf-off@.env.production": { ...good, pins: "all" } } },
      { version: 2, salt: SALT, accepted: { "config/csrf-off@.env.production": { ...good, pins: [1] } } },
      { version: 2, salt: SALT, accepted: { "config/csrf-off@.env.production": { reason: "r" } } },
      { version: 3, accepted: { "config/csrf-off@.env.production": good } },
      { version: 3, accepted: { "config/csrf-off@.env.production": { ...good, salt: "short" } } },
      { version: 3 },
      { version: 4, accepted: {} },
    ];
    for (const shape of shapes) {
      writeFileSync(join(fixture.root, AUDIT_FILE), JSON.stringify(shape));
      const r = await command(fixture, ["--json"]);
      expect([JSON.stringify(shape), r.code]).toEqual([JSON.stringify(shape), 2]);
      expect(JSON.parse(r.out)).toMatchObject({ ok: false, code: "BORGO_E5003" });
    }
    // an acceptance nobody wrote: a key that is a property of every object accepts nothing
    writeFileSync(join(fixture.root, AUDIT_FILE), `{"version":3,"accepted":{"__proto__":{"reason":"r","date":"","pins":[]},"constructor":{"reason":"r","date":"","pins":[]}}}`);
    const proto = await command(fixture, ["--json"]);
    expect(proto.code).toBe(2);
    expect(({} as Record<string, unknown>).reason).toBeUndefined();
  });
});

describe("what is printed", () => {
  test("safe leaves no control, escape or direction character", () => {
    const hostile = "a\u001b[31mred\u001b[0m\u0007\r\n\t\u202Egnp.exe\u2066\u200F\u0000\u009b";
    const out = safe(hostile);
    expect(out).toMatch(/^[\x20-\x7e]*$/);
    expect(out).toBe("a?[31mred?[0m?????gnp.exe????");
    expect(safe("x".repeat(500)).length).toBe(160);
  });

  test("a tracked file with an escape and a direction mark in its name, and a reason with one, print as plain text", async () => {
    const name = "docs/\u001b[2Jkey\u202Etxt.pem";
    const fixture = small({ ".env.production": "BORGO_CSRF=0\n" }, ["package.json", name]);
    await command(fixture, ["--accept", "config/csrf-off@.env.production", "--reason", "fine \u001b[31m\u202Enow"]);
    for (const argv of [[], ["--json"]]) {
      const r = await command(fixture, argv);
      expect(r.out).toContain("secrets/file-tracked");
      expect(r.out).not.toMatch(/\u001b\[2J|\u202E|\\u202[eE]|\\u001b\[2J/);
      expect(r.out).toContain("fine now");
    }
  });

  test("what a tool answers is printed the same way", async () => {
    const fixture = small({});
    const bun = JSON.stringify({ "evil\u001b[2J\u202Epkg": [{ title: "bad \u001b]0;title\u0007 thing\u202E", severity: "high", vulnerable_versions: "<1\u001b[0m", url: "https://x.example/\u202Ea" }] });
    const r = await ids(fixture, { which: (cmd) => (cmd === "bun" ? "bun" : null), exec: () => ({ code: 1, out: bun }) }, { deps: true, only: ["deps"] });
    expect(r.ids).toEqual(["deps/npm"]);
    expect(`${r.findings[0]!.message}${r.findings[0]!.fix}`).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe("--deps, on what the tools really answer", () => {
  const fixtures = join(import.meta.dir, "fixtures/audit");
  const bunReal = readFileSync(join(fixtures, "bun-audit.json"), "utf8");
  const goReal = readFileSync(join(fixtures, "govulncheck.json"), "utf8");
  const fixture = small({ "go.mod": `module a\n\ngo ${FLOORS.go}\n` });
  const run = (bun: { code: number; out: string; err?: string } | null, go: { code: number; out: string; err?: string } | null) =>
    ids(fixture, { which: (cmd) => cmd, exec: (cmd) => (cmd[0] === "bun" ? bun : go) }, { deps: true, only: ["deps"] }).then(async (r) => ({ ...r, notChecked: (await runAudit(envOf(fixture, { which: (cmd) => cmd, exec: (cmd) => (cmd[0] === "bun" ? bun : go) }), { deps: true, only: ["deps"] })).notChecked }));

  test("the captured answers hold nothing of the machine they were captured on", () => {
    for (const text of [bunReal, goReal]) expect(text).not.toMatch(/\b[A-Z]:[\\/](?!AV|AC|PR|UI|S:|C:|I:|A:)[A-Za-z]|\/Users\/|\/home\/|\\Users|AppData/);
  });

  test("bun audit --json of bun 1.5 and govulncheck -json of 1.10 are read", async () => {
    const r = await run({ code: 1, out: bunReal }, { code: 0, out: goReal });
    expect(r.notChecked).toEqual([]);
    const npm = r.findings.filter((f) => f.id === "deps/npm");
    expect(npm.map((f) => `${f.severity} ${f.message.split(":")[0]}`).sort()).toEqual(["high lodash <4.17.21", "high lodash >=4.0.0 <=4.17.23", "high minimist >=1.0.0 <1.2.6", "medium lodash >=4.0.0 <4.17.21", "medium lodash >=4.0.0 <=4.17.22"]);
    const go = r.findings.filter((f) => f.id === "deps/go");
    // one finding an entry of the list, however many of its lines name it
    expect(new Set(go.map((f) => f.message.split(" ")[0])).size).toBe(go.length);
    expect(go.length).toBeGreaterThan(3);
    const called = go.filter((f) => f.severity === "high");
    expect(called.length).toBeGreaterThan(0);
    expect(called[0]!.message).toContain("in code the app calls (golang.org/x/text/language.Parse");
    expect(go.some((f) => f.severity === "medium" && f.message.includes("a module the app requires"))).toBe(true);
    for (const f of go) expect(f.fix).toMatch(/^update (go|golang\.org\/x\/text) to v[0-9.]+ or later$/);
  });

  test("a tool that failed, was cut short, or answered something else is 'not checked', never a clean answer", async () => {
    const cases: [string, { code: number; out: string } | null, { code: number; out: string } | null][] = [
      ["could not start", null, null],
      ["failed with an empty object", { code: 2, out: "{}" }, { code: 1, out: goReal }],
      ["says 1 and lists nothing", { code: 1, out: "{}" }, { code: 0, out: "" }],
      ["an error object", { code: 1, out: '{"error":"ENOTFOUND registry.npmjs.org"}' }, { code: 0, out: '{"config":{"protocol_version":"v1.0.0"}}' }],
      ["a list", { code: 0, out: "[]" }, { code: 0, out: goReal.slice(0, 200) }],
      ["cut in the middle", { code: 1, out: bunReal.slice(0, 300) }, { code: 0, out: '{"progress":{"message":"Fetching"}}' }],
      ["0 with advisories", { code: 0, out: bunReal }, { code: 3, out: goReal }],
    ];
    for (const [name, bun, go] of cases) {
      const r = await run(bun, go);
      expect([name, r.findings.length, r.notChecked.map((n) => n.what)]).toEqual([name, 0, ["npm dependencies (bun audit)", "Go modules (govulncheck)"]]);
    }
    const clean = await run({ code: 0, out: "{}\n" }, { code: 0, out: goReal.slice(0, goReal.indexOf('"finding"') - 4) });
    expect([clean.findings.length, clean.notChecked]).toEqual([0, []]);
  });

  test("a tool that could not do its work says why on its error stream: the sentence is in the report, and the answer is never a clean one", async () => {
    // what govulncheck 1.10 and bun 1.5 really wrote, each on a throwaway module made for it
    const config = '{\n  "config": {\n    "protocol_version": "v1.0.0",\n    "scanner_name": "govulncheck",\n    "scanner_version": "v1.10.0",\n    "db": "https://vuln.go.dev",\n    "db_last_modified": "2026-12-16T21:59:06Z",\n    "go_version": "go1.27.4",\n    "scan_level": "symbol",\n    "scan_mode": "source"\n  }\n}\n';
    const here = fixture.root;
    const cases: [string, number, string, string][] = [
      ["a go.mod that asks a newer go", 1, "govulncheck: loading packages: err: exit status 1: stderr: go: go.mod requires go >= 1.99 (running go 1.27.4; GOTOOLCHAIN=local)\n", "go.mod requires go >= 1.99 (running go 1.27.4; GOTOOLCHAIN=local)"],
      ["the same, had it ended with 0", 0, "govulncheck: loading packages: err: exit status 1: stderr: go: go.mod requires go >= 1.99 (running go 1.27.4; GOTOOLCHAIN=local)\n", "go.mod requires go >= 1.99"],
      ["no Go file", 2, "govulncheck: no packages matched the provided patterns\n", "no packages matched the provided patterns"],
      ["code that does not build", 1, `govulncheck: loading packages: \nThere are errors with the provided package patterns:\n\n${here}\\main.go:2:15: undefined: undefined_thing\n\nFor details on package patterns, see https://pkg.go.dev/cmd/go#hdr-Package_lists_and_patterns.\n`, "main.go:2:15: undefined: undefined_thing"],
      ["a module that cannot be fetched", 1, `govulncheck: loading packages: \nThere are errors with the provided package patterns:\n\nmain.go:2:8: module lookup disabled by GOPROXY=off\n${here}\\main.go:2:8: could not import golang.org/x/text/language (invalid package name: "")\n`, "module lookup disabled by GOPROXY=off"],
    ];
    for (const [name, code, err, sentence] of cases) {
      const r = await run({ code: 0, out: "{}\n" }, { code, out: config, err });
      const why = r.notChecked.filter((n) => n.what === "Go modules (govulncheck)").map((n) => n.why).join("");
      expect([name, r.findings.length, why.includes(sentence), why.includes(here)]).toEqual([name, 0, true, false]);
    }
    const bun = await run({ code: 1, out: "", err: "error: missing lockfile, nothing to audit\nnote: run 'bun install' first\n" }, { code: 0, out: goReal });
    expect(bun.notChecked.filter((n) => n.what === "npm dependencies (bun audit)").map((n) => n.why).join("")).toContain("missing lockfile, nothing to audit");
    // what a tool says is shown as text of a terminal, and an address in it without its user and password
    const odd = await run({ code: 1, out: "", err: "error: \x1b[31mGET https://user:hunter2hunter2@registry.example.com/x\x1b[0m failed\n" }, { code: 0, out: goReal });
    const said = JSON.stringify(auditReport(odd.findings, odd.notChecked, "high"));
    expect(said).not.toContain("hunter2");
    expect(said).not.toContain("\\u001b");
  });

  test("the command says what --deps sends before it runs them, and the usage says it too", async () => {
    const order: string[] = [];
    const code = await auditCommand(["--deps", "--only", "deps", "--json"], fixture.root, envOf(fixture, { which: (cmd) => cmd, exec: (cmd) => (order.push(`run ${cmd[0]}`), cmd[0] === "bun" ? { code: 0, out: "{}" } : { code: 0, out: goReal }) }), {
      out: () => order.push("report"),
      err: (text) => order.push(text.includes("names and versions of the installed npm packages") && text.includes("vuln.go.dev") ? "notice" : "other"),
    });
    expect(code).toBe(1);
    expect(order).toEqual(["notice", "run bun", "run govulncheck", "run go", "report"]);
    const help = await command(fixture, ["--help"]);
    expect(help.out).toContain("vuln.go.dev");
    expect(help.out).toContain("npm registry");
    expect(help.out).not.toContain("--deps-trust-config");
    expect(help.out).toContain("GOTOOLCHAIN=local");
    expect(help.out).toContain("borgo audit <path>");
    expect(help.out).toContain("exit 0");
  });
});

describe("files made to be expensive, or to be read as something else", () => {
  test("a tracked link is not followed, and is named", async () => {
    const fixture = small({ "real.txt": "x\n" }, ["package.json", "real.txt", "link-to-home", "deep/link2"]);
    const read: string[] = [];
    const real = realAuditEnv(fixture.root);
    const r = await ids(fixture, { isLink: (path) => path.includes("link"), readBytes: (path, max) => (read.push(path), real.readBytes(path, max)) }, { only: ["secrets"] });
    expect(read.sort()).toEqual(["package.json", "real.txt"]);
    expect(r.notChecked.map((n) => n.what)).toContain("2 tracked links: link-to-home, deep/link2");
  });

  test("the real reader tells a link from a file", () => {
    const fixture = small({ "real.txt": "x\n" });
    const env = realAuditEnv(fixture.root);
    expect(env.isLink!("real.txt")).toBe(false);
    expect(env.isLink!("missing.txt")).toBe(false);
    expect(env.isLink!("../outside")).toBe(false);
  });

  test("20,000 tracked files are read in bounded time, and past them the rest is said", async () => {
    const tracked = Array.from({ length: 20_500 }, (_, i) => `src/f${i}.ts`);
    const fixture = small({}, tracked);
    const bytes = new TextEncoder().encode("export const a = 1;\n".repeat(40));
    let reads = 0;
    const started = performance.now();
    const r = await ids(fixture, { readBytes: () => (reads++, bytes), isLink: () => false }, { only: ["secrets"] });
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(reads).toBe(20_000);
    expect(r.notChecked.map((n) => n.why)).toContain("20500 files are tracked: the first 20000 were read, and the other 500 were not");
  }, 30_000);

  test("a run that takes too long stops at its bound and says how far it got", async () => {
    const tracked = Array.from({ length: 300 }, (_, i) => `src/f${i}.ts`);
    let clock = 0;
    let reads = 0;
    const r = await ids(small({}, tracked), { now: () => (clock += 250), readBytes: () => (reads++, new Uint8Array([120])), isLink: () => false }, { only: ["secrets"] });
    expect(reads).toBeLessThan(100);
    expect(r.notChecked.map((n) => n.why).join("\n")).toMatch(/ran out of time in \S+: the bound of 20 seconds was met while it was being read - \d+ of 300 files were read before it/);
  });

  test("YAML that grows when it is read costs no more than a moment", () => {
    const laughs = ["a: &a [x,x,x,x,x,x,x,x,x]", ...Array.from({ length: 9 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(9).fill(`*${String.fromCharCode(97 + i)}`).join(",")}]`)].join("\n");
    const merges = ["base: &base {a: 1, b: 2}", ...Array.from({ length: 2000 }, (_, i) => `m${i}: &m${i} {<<: *${i ? `m${i - 1}` : "base"}, k${i}: ${i}}`), "services:", "  app:", "    <<: *m1999", "    build: .", "    ports: ['80:80']"].join("\n");
    const wideMerge = `base: &b {${Array.from({ length: 500 }, (_, i) => `k${i}: ${i}`).join(", ")}}\nservices:\n${Array.from({ length: 500 }, (_, i) => `  s${i}: {<<: [*b, *b, *b, *b], image: x}`).join("\n")}\n`;
    const deep = `${"[".repeat(50_000)}${"]".repeat(50_000)}`;
    const selfish = "a: &a\n  b: *a\nservices:\n  app:\n    build: .\n    ports: ['80:80']\n";
    for (const [name, text] of Object.entries({ laughs, merges, wideMerge, deep, selfish })) {
      const started = performance.now();
      const ports = publishedPorts(text);
      expect([name, performance.now() - started < 5_000]).toEqual([name, true]);
      expect(Array.isArray(ports)).toBe(true);
    }
  }, 30_000);

  test("__proto__ and constructor are names like any other, in every file that is read", async () => {
    const fixture = small({
      "package.json": `{"name":"a","__proto__":{"dependencies":{"x":"1"}},"constructor":{"prototype":{"polluted":1}},"dependencies":{"borgo-framework":"^${BORGO_VERSION}","__proto__":{"polluted":2}}}`,
      "packages.lock.json": '{"version":2,"packages":{"__proto__":{"csp":{"script-src":["https://proto.example"]}},"constructor":{"csp":{"__proto__":["https://c.example"],"img-src":["https://i.example"]}}}}',
      ".borgo/images.json": '{"remote":{"patterns":[{"__proto__":{"hostname":"10.0.0.1"}},{"protocol":"http","hostname":"a.example.com","constructor":1}]},"__proto__":{"remote":{}}}',
      "docker-compose.yml": "services:\n  __proto__:\n    image: x:1\n    ports: ['1:1']\n    environment:\n      __proto__: x\n      constructor: y\n      BORGO_DEV: 1\n  constructor:\n    build: .\n    ports: ['2:2']\n",
      ".env.production": "__proto__=1\nconstructor=2\nBORGO_CSRF=0\n",
    });
    const r = await ids(fixture);
    expect(r.ids).toEqual(["config/compose-port-public", "config/compose-service-public", "config/csrf-off", "config/dev-switch", "csp/package-origins", "csp/package-origins", "images/remote-http"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).hostname).toBeUndefined();
    const text = await command(fixture, []);
    expect(text.code).toBe(1);
    expect(text.out).toContain("services.__proto__ publishes");
  });
});

// what a mutation pass found no test for: each of these fails when its line is taken out
describe("limits and failures that are said", () => {
  test("a source in clear text in BORGO_CSP itself is a finding", async () => {
    const r = await ids(small({ ".env.production": "BORGO_CSP=\"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self' http://img.example.com http://localhost:9000\"\n" }), {}, { only: ["csp"] });
    expect(r.findings.map((f) => `${f.id} ${f.file}:${f.line}`)).toEqual(["csp/http-source .env.production:1"]);
    expect(r.findings[0]!.message).toContain("img-src allows http://img.example.com,");
  });

  test("a policy given by a reference the host fills is not read as a policy, nor as one the server refuses", async () => {
    const r = await runAudit(envOf(small({ ".env.production": "BORGO_CSP=$HOST_CSP\n" })), { only: ["csp"] });
    expect(r.findings).toEqual([]);
    expect(r.notChecked.map((n) => `${n.group}: ${n.what}`)).toEqual(["config: BORGO_CSP in .env.production"]);
  });

  test("more compose files than it follows, pages than it reads, assets than it reads: each is said", async () => {
    const chain: Record<string, string> = { "docker-compose.yml": "include: [c0.yml]\nservices: {}\n" };
    for (let i = 0; i < 20; i++) chain[`c${i}.yml`] = `include: [c${i + 1}.yml]\nservices: {}\n`;
    const composes = await ids(small(chain), {}, { only: ["config"] });
    expect(composes.notChecked.map((n) => n.why)).toContain("not read: more than 16 compose files lead to one another");

    const fixture = small({ "public/assets/a.js": "x" });
    const real = realAuditEnv(fixture.root);
    const many = (dir: string, max: number) => (dir === "pages" ? Array.from({ length: 2001 }, (_, i) => `p${i}.txt`).slice(0, max) : dir === "public/assets" ? Array.from({ length: 2001 }, (_, i) => `a${i}.bin`).slice(0, max) : real.listTree(dir, max));
    const r = await ids(fixture, { listTree: many });
    const said = r.notChecked.map((n) => `${n.what}: ${n.why}`);
    expect(said).toContain("the client bundle: public/ holds more than 2000 files: the first 2000 were read");
    expect(said).toContain("the csp exports of pages/: pages/ holds more than 2000 files: the first 2000 were read");
    // the files the listing names and that cannot be opened are said too, by name
    expect(said.find((line) => line.startsWith("2000 served files: public/assets/a0.bin"))).toContain("not read");
    expect(said.length).toBe(3);
  });

  test("a lock or a record of images that does not parse is said, not read as empty", async () => {
    const r = await ids(small({ "packages.lock.json": "{ not json", ".borgo/images.json": "{ nor this", "images.ts": "export default {}\n" }));
    expect(r.ids).toEqual([]);
    expect(r.notChecked.map((n) => n.what)).toEqual(["the client bundle", "the origins packages add (packages.lock.json)", "runtime.remote of images.ts"]);
  });

  test("a weak token says which way it is weak", async () => {
    const short = await ids(small({ ".env.production": "BORGO_METRICS_TOKEN=k9Qz\n" }), {}, { only: ["config"] });
    expect(short.findings[0]!.message).toContain("shorter than 16 bytes");
    const word = await ids(small({ ".env.production": "BORGO_METRICS_TOKEN=changeme-changeme-changeme\n" }), {}, { only: ["config"] });
    expect(word.findings[0]!.message).toContain("a placeholder");
  });

  test("the pin of a finding with no secret in it is salted too", async () => {
    const pins: string[] = [];
    for (const salt of ["0".repeat(32), "1".repeat(32)]) {
      const fixture = small({ ".env.production": "BORGO_CSRF=0\n" });
      await command(fixture, ["--accept", "config/csrf-off@.env.production", "--reason", "x"], { salt: () => salt });
      pins.push(JSON.parse(readFileSync(join(fixture.root, AUDIT_FILE), "utf8")).accepted["config/csrf-off@.env.production"].pins[0]);
    }
    expect(pins[0]).not.toBe(pins[1]);
  });

  test("a variable of a compose file whose line is not found has no line, not a wrong one", async () => {
    const r = await ids(small({ "docker-compose.yml": "services:\n  app:\n    build: .\n    environment: {BORGO_DEV: 1,\n      BORGO_CSRF: 'false'}\n" }), {}, { only: ["config"] });
    expect(r.findings.map((f) => `${f.id}:${f.line}`).sort()).toEqual(["config/csrf-off:5", "config/dev-switch:undefined"]);
  });
});

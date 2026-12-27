// The inputs an independent review found `borgo audit` silent on: each is now a
// finding, or a line under "not checked" that names the file. One row a case.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditCommand, auditCsp, expandReferences, realAuditEnv, type AuditReport } from "../src/audit";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("misses");
afterAll(() => TEMP.remove());

type Files = Record<string, string | Uint8Array>;
const PKG = (more: Record<string, unknown> = {}, deps: Record<string, string> = {}) => JSON.stringify({ name: "x", ...more, dependencies: { "borgo-framework": `^${BORGO_VERSION}`, ...deps } });
const STRONG = "Zk9xQ2pLd1RtN3ZCeFlo" + "UGE0c0dXZVJ1SWZOMGJEeUhNY1Y4";
const utf16 = (text: string, bom = true) => new Uint8Array(Buffer.from((bom ? "\ufeff" : "") + text, "utf16le"));

async function audit(files: Files, options: { git?: boolean; argv?: string[] } = {}): Promise<{ ids: string[]; at: string[]; notChecked: string[]; text: string; code: number; root: string }> {
  const root = TEMP.dir();
  for (const [file, body] of Object.entries({ "package.json": PKG(), ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  }
  if (options.git) {
    Bun.spawnSync({ cmd: ["git", "init", "-q", "."], cwd: root, stderr: "ignore" });
    Bun.spawnSync({ cmd: ["git", "-c", "core.autocrlf=false", "add", "-f", "-A"], cwd: root, stderr: "ignore" });
  }
  return again(root, options.argv);
}
async function again(root: string, argv: string[] = []) {
  let out = "";
  const code = await auditCommand(["--json", ...argv], root, realAuditEnv(root), { out: (t) => (out += t), err: () => {} });
  const report = JSON.parse(out) as AuditReport;
  return {
    ids: (report.findings ?? []).map((f) => f.id),
    at: (report.findings ?? []).map((f) => `${f.id}@${f.file ?? ""}${f.accepted ? " accepted" : ""}${(f as { changed?: boolean }).changed ? " changed" : ""}`),
    notChecked: (report.notChecked ?? []).map((n) => `${n.group}: ${n.what} - ${n.why}`),
    text: out,
    code,
    root,
  };
}

const compose = (env: string) => `services:\n  app:\n    build: .\n${env}`;

describe("the production environment, wherever a file says it", () => {
  const CASES: [string, Files, string[], { git?: boolean }?][] = [
    ["docker-compose.prod.yml alone", { "docker-compose.prod.yml": compose("    environment:\n      SESSION_SECRET: changeme\n      BORGO_DEV: '1'\n") }, ["config/session-secret-weak@docker-compose.prod.yml", "config/dev-switch@docker-compose.prod.yml"]],
    ["docker-compose.override.yml beside the base", { "docker-compose.yml": compose(""), "docker-compose.override.yml": "services:\n  app:\n    environment:\n      BORGO_CSRF: '0'\n" }, ["config/csrf-off@docker-compose.override.yml"]],
    ["compose.yaml beside docker-compose.yml", { "docker-compose.yml": compose(""), "compose.yaml": compose("    environment:\n      BORGO_DEV: '1'\n") }, ["config/dev-switch@compose.yaml"]],
    ["compose.production.yaml", { "compose.production.yaml": compose("    environment:\n      - BORGO_CSRF=0\n") }, ["config/csrf-off@compose.production.yaml"]],
    ["Dockerfile ENV, both forms", { Dockerfile: "FROM oven/bun:1.5\nENV SESSION_SECRET=changeme\nENV BORGO_DEV=1\nENV BORGO_CSRF 0\n" }, ["config/session-secret-weak@Dockerfile", "config/dev-switch@Dockerfile", "config/csrf-off@Dockerfile"]],
    ["Dockerfile ENV with two on a line", { Dockerfile: 'FROM oven/bun:1.5\nENV NODE_ENV=production BORGO_DEV="1"\n' }, ["config/dev-switch@Dockerfile"]],
    ["Dockerfile ARG default carried into ENV", { Dockerfile: "FROM oven/bun:1.5\nARG SESSION_SECRET=changeme\nENV SESSION_SECRET=$SESSION_SECRET\n" }, ["config/session-secret-weak@Dockerfile"]],
    ["Dockerfile ARG of another name carried into ENV", { Dockerfile: "FROM oven/bun:1.5\nARG SECRET_DEFAULT=changeme\nENV SESSION_SECRET=${SECRET_DEFAULT}\n" }, ["config/session-secret-weak@Dockerfile"]],
    ["the switch in the compose file that sorts last", { "compose.yaml": compose(""), "docker-compose.yml": compose("    environment:\n      BORGO_DEV: '1'\n") }, ["config/dev-switch@docker-compose.yml"]],
    ["Dockerfile CMD", { Dockerfile: 'FROM oven/bun:1.5\nCMD ["sh","-c","BORGO_CSRF=0 ./app"]\n' }, ["config/csrf-off@Dockerfile"]],
    ["Dockerfile ENTRYPOINT, shell form", { Dockerfile: "FROM oven/bun:1.5\nENTRYPOINT BORGO_DEV=1 ./app\n" }, ["config/dev-switch@Dockerfile"]],
    ["Dockerfile.prod", { "Dockerfile.prod": "FROM oven/bun:1.5\nENV BORGO_DEV=1\n" }, ["config/dev-switch@Dockerfile.prod"]],
    ["compose command:", { "docker-compose.yml": compose("    command: sh -c 'BORGO_DEV=1 BORGO_CSRF=0 ./app'\n") }, ["config/dev-switch@docker-compose.yml", "config/csrf-off@docker-compose.yml"]],
    ["compose entrypoint: as a list", { "docker-compose.yml": compose('    entrypoint: ["env", "BORGO_CSRF=0", "./app"]\n') }, ["config/csrf-off@docker-compose.yml"]],
    ["package.json start script", { "package.json": PKG({ scripts: { start: "BORGO_DEV=1 BORGO_CSRF=0 borgo start" } }) }, ["config/dev-switch@package.json", "config/csrf-off@package.json"]],
    ["a systemd unit", { "deploy/app.service": "[Service]\nEnvironment=SESSION_SECRET=changeme\nEnvironment=\"BORGO_DEV=1\" BORGO_CSRF=0\n" }, ["config/session-secret-weak@deploy/app.service", "config/dev-switch@deploy/app.service", "config/csrf-off@deploy/app.service"], { git: true }],
    ["a kubernetes manifest", { "k8s/deploy.yaml": "apiVersion: apps/v1\nkind: Deployment\nspec:\n  containers:\n  - env:\n    - name: SESSION_SECRET\n      value: changeme\n    - name: BORGO_DEV\n      value: '1'\n" }, ["config/session-secret-weak@k8s/deploy.yaml", "config/dev-switch@k8s/deploy.yaml"], { git: true }],
    ["a manifest fragment with no apiVersion", { "deploy/env.yaml": "spec:\n  containers:\n  - env:\n    - name: SESSION_SECRET\n      value: changeme\n    - name: BORGO_DEV\n      value: '1'\n" }, ["config/session-secret-weak@deploy/env.yaml", "config/dev-switch@deploy/env.yaml"], { git: true }],
    ["a start script", { "scripts/start.sh": "#!/bin/sh\nexport BORGO_CSRF=0\nBORGO_DEV=1 exec ./app\n" }, ["config/csrf-off@scripts/start.sh", "config/dev-switch@scripts/start.sh"], { git: true }],
    ["a Procfile", { Procfile: "web: BORGO_DEV=1 ./app\n" }, ["config/dev-switch@Procfile"], { git: true }],
    ["UTF-16 .env.production with a byte order mark", { ".env.production": utf16("BORGO_DEV=1\nSESSION_SECRET=changeme\n") }, ["config/dev-switch@.env.production", "config/session-secret-weak@.env.production"]],
    ["UTF-16 .env.production without one", { ".env.production": utf16("BORGO_DEV=1\nSESSION_SECRET=changeme\n", false) }, ["config/dev-switch@.env.production"]],
    ["UTF-16 big endian", { ".env.production": new Uint8Array(Buffer.from("\ufeffBORGO_DEV=1\n", "utf16le").swap16()) }, ["config/dev-switch@.env.production"]],
    ["UTF-8 with a byte order mark", { ".env.production": "\ufeffBORGO_DEV=1\n" }, ["config/dev-switch@.env.production"]],
    ["a nested default whose inner name is weak", { ".env.production": "B=changeme\nSESSION_SECRET=${A:-${B}}\n" }, ["config/session-secret-weak@.env.production"]],
  ];
  for (const [name, files, expected, options] of CASES) {
    test(name, async () => {
      const r = await audit(files, options);
      for (const id of expected) expect(r.at).toContain(id);
    });
  }

  test("a dev script, a dev compose file's name and a test Dockerfile stage are not a production server", async () => {
    const r = await audit(
      {
        "package.json": PKG({ scripts: { dev: "BORGO_DEV=1 borgo dev", test: "BORGO_CSRF=0 bun test" } }),
        "scripts/dev.sh": "BORGO_DEV=1 bun dev\n",
        "scripts/start-dev.sh": "BORGO_DEV=1 bun dev\n",
        "test/start.sh": "BORGO_CSRF=0 ./app\n",
        "docs/notes.sh": "BORGO_DEV=1\n",
        "docker-compose.dev.yml": compose("    environment:\n      BORGO_DEV: '1'\n"),
        "compose.test.yaml": compose("    environment:\n      BORGO_CSRF: '0'\n"),
        "Dockerfile.dev": "FROM oven/bun:1.5\nENV BORGO_DEV=1\n",
        // a build argument is not in the environment of the container that runs
        Dockerfile: "FROM oven/bun:1.5\nARG BORGO_DEV=1\nRUN BORGO_CSRF=0 bun test\n",
      },
      { git: true },
    );
    expect(r.ids.filter((id) => id.startsWith("config/"))).toEqual([]);
  });

  test("a nested default whose inner name is strong is not a false alarm", async () => {
    expect(expandReferences("${A:-${B}}", (name) => (name === "B" ? STRONG : undefined))).toEqual({ value: STRONG, unresolved: [] });
    expect(expandReferences("x${A:-${B:-${C}}}y", (name) => (name === "C" ? "c" : undefined)).value).toBe("xcy");
    expect(expandReferences("${A:-a}b}", () => undefined).value).toBe("ab}");
    const r = await audit({ ".env.production": `B=${STRONG}\nSESSION_SECRET=\${A:-\${B}}\n` });
    expect(r.ids).not.toContain("config/session-secret-weak");
  });

  test("several compose files: which of them a -f chain puts together is said as not known", async () => {
    const r = await audit({ "docker-compose.yml": compose(""), "docker-compose.prod.yml": compose("") });
    expect(r.notChecked.join("\n")).toContain("which of them one server is started from");
    const one = await audit({ "docker-compose.yml": compose("") });
    expect(one.notChecked.join("\n")).not.toContain("which of them one server is started from");
  });

  test("a watched name in a form that is not KEY=value is named under not checked", async () => {
    const r = await audit({ "k8s/deploy.yaml": "apiVersion: apps/v1\nkind: Deployment\nspec:\n  containers:\n  - env:\n    - name: SESSION_SECRET\n      valueFrom:\n        secretKeyRef: { name: app, key: session }\n", "deploy/run.sh": 'BORGO_DEV="$(cat /etc/dev)" ./app\n' }, { git: true });
    const said = r.notChecked.join("\n");
    expect(said).toContain("SESSION_SECRET in k8s/deploy.yaml");
    expect(said).toContain("BORGO_DEV in deploy/run.sh");
  });
});

describe("what a run cannot see is said in the run", () => {
  test("an environment file no list and no compose file names is listed by name", async () => {
    const r = await audit({ ".env.prod": "SESSION_SECRET=changeme\nBORGO_DEV=1\n", "prod.env": "BORGO_DEV=1\n", ".env.example": "BORGO_DEV=1\n" });
    const said = r.notChecked.join("\n");
    expect(said).toMatch(/config: the environment files? \.env\.prod, prod\.env - not read/);
    expect(said).toContain("--env");
    expect(said).not.toContain(".env.example,");
    // named by a compose file, or given with --env, it is read and not listed
    const read = await again(r.root, ["--env", ".env.prod", "--env", "prod.env"]);
    expect(read.ids).toContain("config/dev-switch");
    expect(read.notChecked.join("\n")).not.toMatch(/the environment files? \.env\.prod/);
  });

  test("the standing limits of the configuration and secrets checks are lines of every run that does them", async () => {
    const r = await audit({ "public/assets/a.js": "x" }, { git: true });
    const said = r.notChecked.join("\n");
    expect(said).toContain("config: the strength of a long secret");
    expect(said).toContain("secrets: a value that was transformed");
    expect(said).toContain("secrets: a secret of a shape or under a name this does not know");
    const only = await again(r.root, ["--only", "csp"]);
    expect(only.notChecked.join("\n")).not.toContain("the strength of a long secret");
  });
});

describe("a policy written wide, in the forms that passed", () => {
  const ids = (policy: string) => auditCsp(`${policy}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`).map((f) => f.id);
  const CASES: [string, string[]][] = [
    ["default-src 'self'; script-src https://*", ["csp/script-wildcard"]],
    ["default-src 'self'; script-src *:443", ["csp/script-wildcard"]],
    ["default-src 'self'; script-src https://*:*", ["csp/script-wildcard"]],
    ["default-src 'self'; script-src http://*", ["csp/script-wildcard", "csp/http-source"]],
    ["default-src 'self'; script-src 'self'; script-src-attr 'unsafe-inline'", ["csp/script-unsafe-inline"]],
    ["default-src 'self'; script-src 'self'; script-src-attr 'unsafe-inline' 'sha256-abc='", ["csp/script-unsafe-inline"]],
    ["default-src 'self'; script-src 'self' 'unsafe-hashes' 'sha256-abc='", ["csp/script-unsafe-inline"]],
    ["default-src 'self'; script-src 'self'; script-src-elem * 'unsafe-inline'", ["csp/script-unsafe-inline", "csp/script-wildcard"]],
    ["default-src 'self'; script-src 'self'; script-src-elem 'self' data:", ["csp/script-data"]],
    ["default-src 'self'; script-src 'self'; script-src-elem 'self' 'unsafe-eval'", ["csp/script-unsafe-eval"]],
    ["default-src 'self'; script-src 'self'; script-src-elem https://*.example.com", ["csp/script-host-wildcard"]],
    ["default-src https://*; script-src 'self'", ["csp/wildcard"]],
    ["default-src 'self'; script-src 'self'; connect-src *:443", ["csp/wildcard"]],
    ["default-src 'self'; script-src 'self'; img-src https://*", ["csp/wildcard-passive"]],
  ];
  for (const [policy, expected] of CASES) test(policy, () => expect(ids(policy).sort()).toEqual([...expected].sort()));

  test("the strict forms stay clean", () => {
    expect(ids("default-src 'self'; script-src 'self' {nonce}")).toEqual([]);
    expect(ids("default-src 'self'; script-src 'self'; script-src-elem 'self' https://cdn.example.com; script-src-attr 'none'")).toEqual([]);
  });
});

describe("a page's csp export, in the forms that were silent", () => {
  test("export let, a re-export and a function are said; a template with a hole is not listed as an origin", async () => {
    const r = await audit({
      "pages/a.tsx": 'export let csp = { "img-src": ["https://img.example.com"] };\n',
      "pages/b.tsx": 'export { csp } from "../lib/csp";\n',
      "pages/c.tsx": "const csp = build();\nexport { csp };\n",
      "pages/d.tsx": 'export function csp() { return { "img-src": ["https://fn.example.com"] }; }\n',
      "pages/e.tsx": "const h = host();\nexport const csp = { 'img-src': [`http://${h}`] };\n",
      "pages/f.tsx": 'export var csp = { "connect-src": ["http://plain.example.com"] };\n',
    });
    expect(r.at).toContain("csp/page-origins@pages/a.tsx");
    expect(r.at).toContain("csp/http-source@pages/f.tsx");
    const said = r.notChecked.join("\n");
    for (const page of ["pages/b.tsx", "pages/c.tsx", "pages/d.tsx", "pages/e.tsx"]) expect(said).toContain(`the csp export of ${page}`);
    expect(r.text).not.toContain("http://${h}");
    expect(r.at).not.toContain("csp/http-source@pages/e.tsx");
  });
});

describe("a server value in what the browser downloads", () => {
  const ENV = { ".env": `API_SECRET=${STRONG}\n` };
  test("public/ outside assets/, a file of any extension and a UTF-16 file are searched", async () => {
    const r = await audit({ ...ENV, "public/assets/app.js": "x", "public/config.js": `k="${STRONG}"`, "public/assets/data.bin": `\u0000\u0001${STRONG}\u0002`, "public/assets/chunk.jsonp": `k("${STRONG}")`, "public/assets/u.js": utf16(`k="${STRONG}"`, false) });
    for (const file of ["public/config.js", "public/assets/data.bin", "public/assets/chunk.jsonp", "public/assets/u.js"]) expect(r.at).toContain(`secrets/client-bundle-value@${file}`);
    expect(r.text).not.toContain(STRONG);
  });

  test("public/ is searched where there is no build yet, and the missing build is still said", async () => {
    const r = await audit({ ...ENV, "public/config.js": `k="${STRONG}"` });
    expect(r.at).toContain("secrets/client-bundle-value@public/config.js");
    expect(r.notChecked.join("\n")).toContain("public/assets is not there");
  });

  test("a file larger than what is read is named under not checked", async () => {
    const r = await audit({ ...ENV, "public/assets/app.js": `k="${STRONG}";/*${"x".repeat(9 * 1024 * 1024)}*/` });
    expect(r.ids).not.toContain("secrets/client-bundle-value");
    expect(r.notChecked.join("\n")).toMatch(/public\/assets\/app\.js.*larger than 8 MiB/);
  });
});

// each from the format its vendor publishes (docs/design/audit.md has the table); the values are made up, and put together here
test("digits, a colon and a run of one case are not a Telegram token: a time and a digest are written so", async () => {
  const r = await audit({ "src/cache.ts": `export const key = "1700000000:${"0123456789abcdef".repeat(2)}abc";\nexport const other = "123456:${"abcdefghijklmnopqrstuvwxyzabcdefghi"}";\n` }, { git: true });
  expect(r.ids).not.toContain("secrets/token-in-file");
});

const TOKENS: [string, string][] = [
  // AWS's own documented pair, the one with EXAMPLE in it, is not a finding: see audit-tokens.test.ts
  ["an AWS access key id", "AKIA" + "Q7RT2MNB4VXC9KLZ"],
  ["an AWS secret access key", "aws_secret_access_key = " + "q7Rt2mNb4VxC9kLz/" + "H3jP6sW8yA1dF5gU0oIeTrM"],
  ["a Google API key", "AIza" + "SyQ7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0"],
  ["a GitHub token", "ghp_" + "A1b2".repeat(9)],
  ["a GitHub fine-grained token", "github_pat_" + "A1b2C3d4E5f6G7h8I9j0K1" + "_" + "A1b2".repeat(14) + "abc"],
  ["a GitLab token", "glpat-" + "a1B2c3D4e5F6g7H8i9J0"],
  ["a Slack token", "xoxb-" + "1234567890-1234567890-" + "abcdefghijklmnopqrstuvwx"],
  ["a Slack webhook address", "https://hooks.slack.com/services/" + "T04Q7RT2M/B05NB4VXC/" + "abcdefghijklmnopqrstuvwx"],
  ["a Stripe live key", "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc"],
  ["a Stripe restricted live key", "rk_live_" + "4eC39HqLyjWDarjtT1zdp7dc"],
  ["a Stripe webhook secret", "whsec_" + "abcdefghijklmnopqrstuvwxyz012345"],
  ["an npm token", "npm_" + "a1B2".repeat(9)],
  // the lengths below are the vendors' examples, not their rule: a token of another length is one too
  ["an npm token", "npm_" + "a1B2".repeat(11)],
  ["a Google API key", "AIza" + "SyQ7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0oIeT"],
  ["a Stripe webhook secret", "whsec_" + "abcdefghijklmnopqrstuvwx"],
  ["a DigitalOcean token", "dop_v1_" + "0123456789abcdefGHIJ".repeat(3)],
  ["a Telegram bot token", "123456:" + "QRS-TUV5678mnOpq-" + "cba24X9y8z765fg22"],
  ["a GitLab token", "glpat-" + "a1B2c3D4e5F6g7H8i9J0" + ".01.0a1b2c3d4"],
  ["a SendGrid key", "SG." + "a1B2c3D4e5F6g7H8i9J0kL" + "." + "a1B2".repeat(10) + "abc"],
  ["an sk- API key", "sk-proj-" + "a1B2".repeat(12)],
  ["a JSON web token", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" + "." + "eyJyb2xlIjoic2VydmljZV9yb2xlIn0" + "." + "c2lnbmF0dXJlc2lnbmF0dXJlc2lnbmF0dXJl"],
  ["a private key", "-----BEGIN OPENSSH " + "PRIVATE KEY-----"],
  ["a private key", "-----BEGIN ENCRYPTED " + "PRIVATE KEY-----"],
  ["a database address with its password", "postgres://app:" + "s3cretPassw0rd" + "@db.example.com:5432/app"],
  ["a database address with its password", "mongodb+srv://app:" + "s3cretPassw0rd" + "@cluster0.example.net/app"],
  ["a Docker access token", "dckr_pat_" + "a1B2".repeat(6) + "a1B"],
  ["a Docker access token", "dckr_pat_" + "a1B2".repeat(7)],
  ["an age secret key", "AGE-SECRET-KEY-1" + "QQQQ".repeat(14)],
  ["an Azure storage account key", "AccountKey=" + "a1B2".repeat(22) + "=="],
  ["a DigitalOcean token", "dop_v1_" + "0123456789abcdef".repeat(4)],
  ["an age secret key", "AGE-SECRET-KEY-1" + "QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L".repeat(2).slice(0, 58)],
  ["a Telegram bot token", "123456789:AAH" + "a1B2".repeat(8)],
  ["an Azure storage account key", "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=" + "a1B2".repeat(21) + "a1==" ],
];

describe("an image whose tag names a major version only", () => {
  for (const image of ["oven/bun:1-alpine", "golang:1", "docker.io/oven/bun:1"]) {
    test(`${image} is said: which release it is changes with every pull`, async () => {
      const r = await audit({ Dockerfile: `FROM ${image}\n` }, { argv: ["--only", "versions"] });
      expect(r.notChecked.filter((n) => n.includes("names a major version only")).length).toBe(1);
    });
  }
  test("a tag with a minor version is compared, and is not said", async () => {
    const r = await audit({ Dockerfile: "FROM oven/bun:1.5-alpine\nFROM golang:1.27\n" }, { argv: ["--only", "versions"] });
    expect(r.notChecked.filter((n) => n.includes("names a major version only"))).toEqual([]);
  });
});

describe("the shapes of a token in a tracked file", () => {
  for (const [kind, token] of TOKENS) {
    test(`${kind} (${token.slice(0, 9)}...)`, async () => {
      // a key of Google or an sk- one is read beside a name that says key; a Telegram token where the file speaks of Telegram
      const name = /Google|sk-/.test(kind) ? "apiKey" : /Telegram/.test(kind) ? "telegramBot" : "k";
      const r = await audit({ "src/config.ts": `export const ${name} = "${token}";\n` }, { git: true });
      expect(r.at).toContain("secrets/token-in-file@src/config.ts");
      // never the value: the secret part of each is in none of what is printed
      expect(r.text).not.toContain(token.slice(-20));
    });
  }

  test("what is close to a shape and is not one stays quiet", async () => {
    const quiet = ["sk_test_" + "4eC39HqLyjWDarjtT1zdp7dc", "postgres://app:app@db:5432/app", "postgres://user:password@localhost/app", "postgres://app:${DB_PASSWORD}@db/app", "AIza-too-short", "npm_install", "sk-button-primary-large", "eyJ0eXAiOiJKV1QifQ", "the class sk-spinner-wrapper-container-element-outer-inner is css", "xoxb-", "glpat-short"];
    const r = await audit({ "src/config.ts": quiet.map((q, i) => `export const k${i} = "${q}";`).join("\n") + "\n" }, { git: true });
    expect(r.ids.filter((id) => id.startsWith("secrets/token"))).toEqual([]);
  });

  test("a token in a UTF-16 file is found", async () => {
    const r = await audit({ "notes.txt": utf16("token: ghp_" + "A1b2".repeat(9) + "\n") }, { git: true });
    expect(r.at).toContain("secrets/token-in-file@notes.txt");
  });
});

describe("where pictures may come from, in every spelling of a host", () => {
  const images = (patterns: unknown[]) => ({ ".borgo/images.json": JSON.stringify({ remote: { patterns } }) });
  const PRIVATE = ["[::1]", "::1", "[fd00::1]", "::ffff:127.0.0.1", "[::ffff:7f00:1]", "0177.0.0.1", "0x7f.0.0.1", "127.1", "2130706433", "localhost.", "LOCALHOST", "192.168.1.1.", "[::]", "0", "fe80::1", "[fe80::1%25eth0]", "169.254.169.254", "metadata.google.internal.", "10.1", "0xA.0.0.1", "[::ffff:10.0.0.1]", "[64:ff9b::7f00:1]"];
  for (const host of PRIVATE) {
    test(host, async () => {
      const r = await audit(images([{ protocol: "https", hostname: host }]));
      expect(r.ids).toContain("images/remote-private-host");
    });
  }
  test("public hosts, with and without a last dot, are not private", async () => {
    const r = await audit(images(["example.com", "example.com.", "8.8.8.8", "[2606:4700::1111]", "1.1.1.1."].map((hostname) => ({ protocol: "https", hostname }))));
    expect(r.ids.filter((id) => id.startsWith("images/"))).toEqual([]);
  });
  test("** under a name is a wildcard; HTTP and http: are clear text", async () => {
    const r = await audit(images([{ protocol: "https", hostname: "**.example.com" }, { protocol: "HTTP", hostname: "a.example.com" }, { protocol: "http:", hostname: "b.example.org" }]));
    expect(r.ids.filter((id) => id === "images/remote-wildcard").length).toBe(1);
    expect(r.ids.filter((id) => id === "images/remote-http").length).toBe(2);
  });
});

describe("versions, as they are written", () => {
  for (const range of ["<20", "<=19.3.0", "^99.0.0 || ^18.2.0", ">=18", "18", "^18", "<19", "19.x", "npm:react@18.2.0", "~18.2", ">=18.0.0", "^18.2.0 || ^19.3.1", "18.x || 19.x"]) {
    test(`react ${range} is below the floor`, async () => {
      const r = await audit({ "package.json": PKG({}, { react: range }) });
      expect(r.ids).toContain("versions/react-floor");
    });
  }
  for (const range of ["latest", "*", "next", "workspace:*", "github:facebook/react"]) {
    test(`react ${range} names no version: said, not passed`, async () => {
      const r = await audit({ "package.json": PKG({}, { react: range }) });
      expect(r.ids).not.toContain("versions/react-floor");
      expect(r.notChecked.join("\n")).toContain("the version of react");
    });
  }
  test("a react at the floor, and one the lockfile holds, say nothing", async () => {
    const { FLOORS } = await import("../src/doctor");
    const r = await audit({ "package.json": PKG({}, { react: `^${FLOORS.react}` }) });
    expect(r.ids).not.toContain("versions/react-floor");
    expect(r.notChecked.join("\n")).not.toContain("the version of react");
  });
  for (const line of ["go 1.21 // old", "go 1.21rc1", "go 1.21\t", "go 1.21.0-rc.1"]) {
    test(`go.mod "${line}"`, async () => {
      const r = await audit({ "go.mod": `module x\n\n${line}\n` });
      expect(r.ids).toContain("versions/go-directive");
    });
  }
  for (const from of ["oven/bun:alpine", "oven/bun:canary", "oven/bun:slim", "golang:alpine", "oven/bun:canary-alpine", "node:lts"]) {
    test(`FROM ${from} is not pinned`, async () => {
      const r = await audit({ Dockerfile: `FROM ${from}\n` });
      expect(r.ids).toContain("versions/image-unpinned");
    });
  }
  test("a tag with a version, with or without a variant, is pinned", async () => {
    const r = await audit({ Dockerfile: "FROM oven/bun:1.5-alpine\nFROM golang:1.27.5-bookworm\nFROM gcr.io/distroless/base-debian12:nonroot-amd64@sha256:" + "a".repeat(64) + "\n" });
    expect(r.ids).not.toContain("versions/image-unpinned");
  });
});

describe("what is printed of an address", () => {
  test("the user and password of an origin, a page source and a compose name are never in the output", async () => {
    const token = "tok3n" + "Va1ue9";
    const r = await audit({
      ".env.production": `BORGO_ORIGIN=http://${token}@example.com\nBORGO_CSP=default-src 'self' http://u:${token}@cdn.example.com\n`,
      "pages/a.tsx": `export const csp = { "img-src": ["http://user:${token}@img.example.com"] };\n`,
      "docker-compose.yml": `services:\n  "db://x:${token}@h":\n    image: postgres:16\n    env_file: "https://u:${token}@files.example.com/prod.env"\n    ports:\n      - "5432:5432"\n`,
    });
    expect(r.ids).toContain("config/origin-not-https");
    expect(r.ids).toContain("config/compose-service-public");
    expect(r.notChecked.join("\n")).toContain("https://***@files.example.com/prod.env");
    expect(r.text).not.toContain(token);
    const text = await (async () => {
      let out = "";
      await auditCommand([], r.root, realAuditEnv(r.root), { out: (t) => (out += t), err: (t) => (out += t) });
      return out;
    })();
    expect(text).not.toContain(token);
    expect(text).toContain("example.com");
  });
});

describe("acceptances written on two branches", () => {
  const files = { ".env.production": "BORGO_CSRF=0\nSESSION_SECURE=0\n" };
  const read = (root: string) => JSON.parse(readFileSync(join(root, "borgo-audit.json"), "utf8")) as { version: number; salt?: string; accepted: Record<string, { salt?: string; pins: string[] }> };

  test("each acceptance carries its own salt, so a merge that keeps both entries keeps both acceptances", async () => {
    const one = await audit(files);
    const two = await audit(files);
    await again(one.root, ["--accept", "config/csrf-off@.env.production", "--reason", "machines only"]);
    await again(two.root, ["--accept", "config/cookie-not-secure@.env.production", "--reason", "behind a proxy that ends TLS"]);
    const [a, b] = [read(one.root), read(two.root)];
    expect(a.version).toBe(3);
    expect(a.salt).toBeUndefined();
    expect(a.accepted["config/csrf-off@.env.production"]!.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(a.accepted["config/csrf-off@.env.production"]!.salt).not.toBe(b.accepted["config/cookie-not-secure@.env.production"]!.salt);
    // the merge: both branches made the file, and the two entries are kept
    writeFileSync(join(one.root, "borgo-audit.json"), JSON.stringify({ version: 3, accepted: { ...a.accepted, ...b.accepted } }));
    const merged = await again(one.root);
    expect(merged.at).toContain("config/csrf-off@.env.production accepted");
    expect(merged.at).toContain("config/cookie-not-secure@.env.production accepted");
  });

});

describe("accepting a tracked environment file", () => {
  test("the acceptance is of the file as it is: a line added to it opens the finding again", async () => {
    const first = await audit({ ".env": "A=1\n" }, { git: true });
    expect(first.at).toContain("secrets/env-tracked@.env");
    const accepted = await again(first.root, ["--accept", "secrets/env-tracked@.env", "--reason", "holds no secret"]);
    expect(accepted.at).toContain("secrets/env-tracked@.env accepted");
    expect((await again(first.root)).at).toContain("secrets/env-tracked@.env accepted");
    writeFileSync(join(first.root, ".env"), "A=1\nSTRIPE=" + "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc" + "\n");
    const later = await again(first.root);
    expect(later.at).toContain("secrets/env-tracked@.env changed");
    expect(later.code).toBe(1);
  });
});

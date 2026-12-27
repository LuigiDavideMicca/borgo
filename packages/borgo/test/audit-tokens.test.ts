// The shapes of a token, tried on what is one and on what only looks like one:
// every match of a shape is tried, and the ordinary lines of a repository -
// cache keys, digests, examples of a vendor's documentation, keys that are
// public by design - are not findings.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { auditCommand, realAuditEnv, type AuditReport } from "../src/audit";
import { version as BORGO_VERSION } from "../src/colors";
import { tempParent } from "./audit-temp";

const TEMP = tempParent("tokens");
afterAll(() => TEMP.remove());

const PKG = JSON.stringify({ name: "x", dependencies: { "borgo-framework": `^${BORGO_VERSION}` } });
// tracked: the names git is said to list - no git is started
async function audit(files: Record<string, string>, tracked: string[] = Object.keys(files), argv: string[] = []) {
  const root = TEMP.dir();
  for (const [file, body] of Object.entries({ "package.json": PKG, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  }
  let out = "";
  const code = await auditCommand(["--json", ...argv], root, { ...realAuditEnv(root), git: { tracked: () => ["package.json", ...tracked], ignored: (paths) => paths } }, { out: (t) => (out += t), err: () => {} });
  const report = JSON.parse(out) as AuditReport;
  return { code, text: out, report, found: report.findings.map((f) => `${f.id}@${f.file ?? ""}:${f.line ?? ""} ${f.message.replace(/^holds what reads as /, "")}`), ids: report.findings.map((f) => `${f.severity} ${f.id}`) };
}

// numbers that are the same at every run
let seed = 20261227;
const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
const of = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[next() % alphabet.length]).join("");
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const b64u = (n: number) => of(ALNUM + "-_", n);
const hex = (n: number) => of("0123456789abcdef", n);
const b64json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

// one of each kind, made here: [kind, a real-looking one, what looks like it and is not, the line it is written on]
const AS_KEY = (v: string) => `export const apiKey = "${v}";`;
const PLAIN = (v: string) => `export const k = "${v}";`;
const SHAPES: [string, string, string, (v: string) => string][] = [
  ["an AWS access key id", "AKIA" + "Q7RT2MNB4VXC9KLZ", "AKIA" + "IOSFODNN7EXAMPLE", PLAIN],
  ["an AWS secret access key", "aws_secret_access_key = " + "q7Rt2mNb4VxC9kLz/" + "H3jP6sW8yA1dF5gU0oIeTrM", "aws_secret_access_key = " + "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY", (v) => v],
  ["a Google API key", "AIza" + "SyQ7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0", "AIza" + "SyDummyKeyForTestingPurposesOnly12345", AS_KEY],
  ["a GitHub token", "ghp_" + "Q7Rt2mNb4VxC".repeat(3), "ghp_" + "x".repeat(36), PLAIN],
  ["a GitLab token", "glpat-" + "q7Rt2mNb4VxC9kLzH3jP", "glpat-" + "x".repeat(20), PLAIN],
  ["a Slack token", "xoxb-" + "2048576310-4096152620-" + "q7Rt2mNb4VxC9kLzH3jP6sW8", "xoxb-" + "your-token-here-000000000000", PLAIN],
  ["a Slack webhook address", "https://hooks.slack.com/services/" + "T04Q7RT2M/B05NB4VXC/" + "q7Rt2mNb4VxC9kLzH3jP6sW8", "https://hooks.slack.com/services/" + "T00000000/B00000000/" + "X".repeat(24), PLAIN],
  ["a Stripe live key", "sk_live_" + "q7Rt2mNb4VxC9kLzH3jP6sW8", "sk_live_" + "x".repeat(24), PLAIN],
  ["a Stripe webhook secret", "whsec_" + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU", "whsec_" + "x".repeat(32), PLAIN],
  ["an npm token", "npm_" + "q7Rt2mNb4VxC".repeat(3), "npm_" + "x".repeat(36), PLAIN],
  ["a SendGrid key", "SG." + "q7Rt2mNb4VxC9kLzH3jP6s" + "." + "W8yA1dF5gU0oIeTrMq7Rt2mNb4VxC9kLzH3jP6sW8yA", "SG." + "x".repeat(22) + "." + "x".repeat(43), PLAIN],
  ["an sk- API key", "sk-proj-" + "q7Rt2mNb4VxC".repeat(4), "sk-" + "your-api-key-here-" + "x".repeat(30), AS_KEY],
  ["a JSON web token", b64json({ alg: "HS256", typ: "JWT" }) + "." + b64json({ role: "service_role", iss: "app" }) + "." + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0oIeTrMq7Rt", b64json({ alg: "HS256" }) + "." + b64json({ exp: 1516239022 }) + "." + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0oIeTrMq7Rt", PLAIN],
  ["a private key", "-----BEGIN OPENSSH " + "PRIVATE KEY-----", "-----BEGIN " + "PRIVATE KEY----- (paste yours here)", (v) => v],
  ["a database address with its password", "postgres://app:" + "q7Rt2mNb4VxC" + "@db.example.com:5432/app", "postgres://user:password@localhost:5432/app", PLAIN],
  ["a Docker access token", "dckr_pat_" + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1", "dckr_pat_" + "x".repeat(27), PLAIN],
  ["a DigitalOcean token", "dop_v1_" + "0a1b2c3d4e5f6789".repeat(4), "dop_v1_" + "0".repeat(64), PLAIN],
  ["an age secret key", "AGE-SECRET-KEY-1" + "QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L".repeat(2).slice(0, 58), "AGE-SECRET-KEY-1" + "X".repeat(58), PLAIN],
  ["a Telegram bot token", "7049213856:AAH" + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU", "123456:" + "ABC-DEF1234ghIkl-" + "zyx57W2v1u123ew11", (v) => `TELEGRAM_BOT_TOKEN=${v}`],
  ["an Azure storage account key", "AccountKey=" + "q7Rt2mNb4VxC9kLzH3jP6s".repeat(4) + "==", "AccountKey=" + "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/" + "K1SZFPTOtr/KBHBeksoGMGw==", PLAIN],
];

describe("every match of a shape is tried, not the first", () => {
  for (const [kind, real, decoy, line] of SHAPES) {
    test(`${kind}: found alone, and on the third line after one that only looks like it`, async () => {
      const alone = await audit({ "src/a.ts": `${line(real)}\n` });
      expect(alone.found).toEqual([`secrets/token-in-file@src/a.ts:1 ${kind}`]);
      const after = await audit({ "src/a.ts": `// e.g. ${line(decoy)}\n\n${line(real)}\n` });
      expect(after.found).toEqual([`secrets/token-in-file@src/a.ts:3 ${kind}`]);
      // and the two on one line
      const beside = await audit({ "src/a.ts": `${line(decoy)} // ${line(real)}\n` });
      expect(beside.found).toEqual([`secrets/token-in-file@src/a.ts:1 ${kind}`]);
      expect(after.text).not.toContain(real.slice(-16));
    });
    test(`${kind}: what only looks like it is not a finding`, async () => {
      expect((await audit({ "src/a.ts": `${line(decoy)}\n` })).found).toEqual([]);
    });
  }

  test("the review's three: a comment with an example, then the real one", async () => {
    const db = await audit({ "src/x.ts": `// e.g. postgres://user:password@localhost:5432/app\n\nconst url = "postgres://app:${"q7Rt2mNb4VxC"}@db.internal:5432/app";\n` });
    expect(db.found).toEqual(["secrets/token-in-file@src/x.ts:3 a database address with its password"]);
    const telegram = await audit({ "src/x.ts": `// 1699999999:${hex(34)}\n\nconst TELEGRAM = "7049213856:AAH${"q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU"}";\n` });
    expect(telegram.found).toEqual(["secrets/token-in-file@src/x.ts:3 a Telegram bot token"]);
    const sk = await audit({ "src/x.ts": `.sk-${"a".repeat(44)} { color: red }\n\nconst OPENAI_API_KEY = "sk-proj-${"q7Rt2mNb4VxC".repeat(4)}";\n` });
    expect(sk.found).toEqual(["secrets/token-in-file@src/x.ts:3 an sk- API key"]);
  });
});

describe("the ordinary lines of a repository are not findings", () => {
  const lines: [string, string, string][] = [];
  const add = (what: string, ext: string, ...made: string[]) => made.forEach((line) => lines.push([what, ext, line]));
  for (let i = 0; i < 8; i++) add("a time and a digest in base64url: a cache key", "ts", `const cacheKey = "${1712345000 + i}:${b64u(43)}";`);
  for (let i = 0; i < 6; i++) add("a time and a hex digest", "txt", `${1699999000 + i}:sha256:${hex(64)}`, `{"etag": "${1700000000 + i}:${hex(40)}"}`);
  for (let i = 0; i < 6; i++) add("a number and an id of 32", "json", `{"cursor": "${100000 + i * 7919}:${of(ALNUM, 32)}"}`);
  add("a line of a stack trace", "txt", "at Object.<anonymous> (app.js:1234567:AbCdEfGhIjKlMnOpQrStUvWxYz012345)");
  add("classes of a stylesheet", "css", ".sk-folding-cube .sk-cube:before { content: '' }", ".sk-toolbar-button-group-container-Wrapper2-outer-element { display: flex }");
  add("a locale", "ts", 'import sk from "./locales/sk-SK/messages.json";', 'const files = ["sk-SK-checkout-paymentMethods-translations-2024Q1-reviewed.json"];');
  add("the example of jwt.io", "md", "Authorization: Bearer " + "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" + "." + "eyJzdWIiOiIxMjM0NTY3ODkwIiwiaWF0IjoxNTE2MjM5MDIyfQ" + "." + "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c");
  add("a token of a test, long expired", "test.ts", `const expired = "${b64json({ alg: "HS256" })}.${b64json({ exp: 1516239022 })}.${b64u(43)}";`, `expect(decode("${b64json({ alg: "none" })}.${b64json({ sub: "test" })}.")).toThrow();`);
  add("a key that is public by design: the anon role", "ts", `export const SUPABASE_ANON = "${b64json({ alg: "HS256", typ: "JWT" })}.${b64json({ role: "anon", iss: "supabase" })}.${b64u(43)}";`);
  add("a key that is public by design: a Firebase web configuration", "ts", `const firebaseConfig = { apiKey: "AIza${"Sy" + of(ALNUM, 33)}", authDomain: "x.firebaseapp.com", appId: "1:1234567890:web:${hex(22)}" };`);
  add("a key that is public by design: a Maps script", "html", `<script src="https://maps.googleapis.com/maps/api/js?key=AIza${"Sy" + of(ALNUM, 33)}&callback=init"></script>`);
  add(
    "the placeholders of a README",
    "md",
    "export OPENAI_API_KEY=sk-" + "x".repeat(48),
    "OPENAI_API_KEY=sk-" + "1234567890abcdef".repeat(3),
    "OPENAI_API_KEY=sk-your-api-key-here",
    "GOOGLE_API_KEY=AIza" + "SyDummyKeyForTestingPurposesOnly12345",
    "NPM_TOKEN=npm_" + "x".repeat(36),
    "GH_TOKEN=ghp_" + "x".repeat(36),
    "AWS_ACCESS_KEY_ID=AKIA" + "IOSFODNN7EXAMPLE",
    "aws_secret_access_key = wJalrXUtnFEMI/" + "K7MDENG/bPxRfiCYEXAMPLEKEY",
    "TELEGRAM_BOT_TOKEN=123456:" + "ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    "STRIPE_WEBHOOK_SECRET=whsec_" + "x".repeat(32),
    "glpat-" + "x".repeat(20),
    "SG." + "x".repeat(22) + "." + "x".repeat(43),
    "xoxb-" + "your-token-here-000000000000",
    "sk_live_" + "x".repeat(24),
    "-----BEGIN " + "PRIVATE KEY----- (paste yours here)",
  );
  add("the database of a developer's own machine", "md", "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app", "DATABASE_URL=postgresql://app:app_dev_pw@localhost:5432/app_dev", "REDIS_URL=redis://default:devpassword@redis:6379", "DATABASE_URL=postgres://test:test1234@127.0.0.1:5433/test");
  add("the key every Azurite has", "yml", "      AZURE_STORAGE_CONNECTION_STRING: DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=" + "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/" + "K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://azurite:10000/devstoreaccount1;");
  add("names with a secret's word that are not secrets", "yml", "      secretName: borgo-production-tls-secret", "    tokenEndpoint: https://auth.example.com/oauth2/v1/token", "    api_key_header: X-Api-Key-Header-Name", "    password_hash_algorithm: argon2id-v19-m65536-t3-p4", "  TOKEN_EXPIRY: 3600");
  add("an example of an environment file", "env.example", "API_KEY=your-api-key-here", "SESSION_SECRET=change-me-to-a-long-random-string", "STRIPE_SECRET_KEY=sk_test_" + "4eC39HqLyjWDarjtT1zdp7dc", "SECRET_KEY_BASE=" + "0".repeat(64));
  add("digests and ids", "lock", `    "pkg@1.0.0": ["pkg@1.0.0", "", {}, "sha512-${of(ALNUM + "+/", 86)}=="],`, `github.com/example/mod v1.0.0 h1:${of(ALNUM + "+/", 43)}=`, `    image: postgres:16@sha256:${hex(64)}`, `{"id": "${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}"}`);

  test("each on a file of its own, all tracked: no finding of the secrets group", async () => {
    const files: Record<string, string> = {};
    lines.forEach(([, ext, line], i) => (files[ext === "env.example" ? `ex${i}/.env.example` : `fa/l${String(i).padStart(3, "0")}.${ext}`] = `${line}\n`));
    const r = await audit(files, Object.keys(files), ["--only", "secrets"]);
    const what = (found: string) => lines[Number(/(?:ex|fa\/l)(\d+)/.exec(found)![1])]![0];
    expect(r.found.map((found) => `${what(found)}: ${found}`)).toEqual([]);
    expect(lines.length).toBeGreaterThan(60);
  });
});

describe("the same shapes, where they are a secret", () => {
  test("a Telegram token is one where the file speaks of Telegram or of a bot's token", async () => {
    const token = "7049213856:AAH" + "q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU";
    for (const text of [`TELEGRAM_BOT_TOKEN=${token}\n`, `const url = "https://api.telegram.org/bot${token}/sendMessage";\n`, `# the bot\nBOT_TOKEN: ${token}\n`]) expect([text.slice(0, 20), (await audit({ "deploy/notes.txt": text })).found.length]).toEqual([text.slice(0, 20), 1]);
    // with no such word in the file, only the form the tokens are seen in: eight to ten digits, AA, thirty-three more
    expect((await audit({ "src/cache.ts": `const cacheKey = "${token}";\n` })).found.length).toBe(1);
    expect((await audit({ "src/cache.ts": `const cacheKey = "${token.replace(":AAH", ":xQH")}";\nconst other = "123456:${token.slice(11)}";\n` })).found).toEqual([]);
  });

  test("an sk- key and a Google key are ones beside a name of a key, a token or a secret", async () => {
    const sk = "sk-" + "q7Rt2mNb4VxC".repeat(4);
    const google = "AIza" + "SyQ7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0";
    for (const line of [`OPENAI_API_KEY=${sk}`, `headers: { Authorization: "Bearer ${sk}" }`, `const secret = "${sk}"`, `const k = "${sk}";`, `call("sk-proj-${sk.slice(3)}")`, `GOOGLE_API_KEY=${google}`, `const serverKey = "${google}";`, `const k = "${google}";`]) expect([line.slice(0, 24), (await audit({ "src/a.ts": `${line}\n` })).found.length]).toEqual([line.slice(0, 24), 1]);
    for (const line of [`.${sk} { color: red }`, `const files = ["${sk}.json"];`, `see https://example.org/${google} for the map`]) expect([line.slice(0, 24), (await audit({ "src/a.ts": `${line}\n` })).found]).toEqual([line.slice(0, 24), []]);
  });

  test("a database on the same machine with a password that is not a developer's word is still one", async () => {
    expect((await audit({ "src/a.ts": `const url = "postgres://app:${"q7Rt2mNb4VxC"}@localhost:5432/app";\n` })).found.length).toBe(1);
    expect((await audit({ "src/a.ts": `const url = "postgres://app:app_dev_pw@db.example.com:5432/app";\n` })).found.length).toBe(1);
  });

  test("a web token that is not expired and is of no public role is one; a key block with its body is one", async () => {
    const live = `${b64json({ alg: "HS256" })}.${b64json({ exp: 4102444800, sub: "svc" })}.${"q7Rt2mNb4VxC9kLzH3jP6sW8yA1dF5gU0oIeTrMq7Rt"}`;
    expect((await audit({ "src/a.ts": `const t = "${live}";\n` })).found.length).toBe(1);
    expect((await audit({ "deploy/key.txt": "-----BEGIN " + "PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END " + "PRIVATE KEY-----\n" })).found.length).toBe(1);
  });
});

describe("a name given a value, in the forms a configuration file writes", () => {
  const V = "q7Rt2mNb4VxC9kLzH3jP6sW8";
  const rows: [string, string, string][] = [
    ["a comma after it", "app.yaml", `api_secret: "${V}",`],
    ["a command after it, in a script", "deploy.sh", `API_TOKEN="${V}" ./run`],
    ["a command after it, unquoted", "deploy.sh", `API_TOKEN=${V} bun run start`],
    ["a kubeconfig, by its name", "kubeconfig", `users:\n- user:\n    token: ${V}${V}`],
    ["a kubeconfig, by its folder", ".kube/config", `users:\n- user:\n    token: ${V}${V}`],
  ];
  for (const [name, file, text] of rows) {
    test(name, async () => {
      const r = await audit({ [file]: `${text}\n` }, [file], ["--only", "secrets"]);
      expect(r.found.map((f) => f.split(" ")[0]!.replace(/:\d+$/, ""))).toContain(`secrets/named-value@${file}`);
      expect(r.text).not.toContain(V);
    });
  }
  test("a sentence after a name is not a value with a command", async () => {
    const r = await audit({ "notes.yaml": `password: ${V} is not what we use any more\ntoken_note: see the vault\n` }, ["notes.yaml"], ["--only", "secrets"]);
    expect(r.found).toEqual([]);
  });
});

describe("a server value in what the browser downloads, under more names", () => {
  for (const [name, value, found] of [
    ["ADMIN_PASS", "Tr0ub4dor&3xyzQ", true],
    ["DB_PWD", "hunter2hunter2hunter2", true],
    ["JWT_KEY", "q7rt2mnb4vxc9klzh3jp6sw8ya1df5gu", true],
    ["WEBHOOK_SIGNING", "q7Rt2mNb4VxC9kLz", true],
    // under twelve characters a value is not searched for: it is too likely to be a word of the page
    ["SMTP_PASSWORD", "shortpw1", false],
    ["PUBLIC_KEYBOARD_LAYOUT", "qwerty-international", false],
  ] as const) {
    test(`${name} of ${value.length} characters: ${found ? "found" : "not searched"}`, async () => {
      const r = await audit({ ".env": `${name}=${value}\n`, "public/assets/app.js": `const k="${value}";` }, [], ["--only", "secrets"]);
      expect(r.found.filter((f) => f.startsWith("secrets/client-bundle-value")).length).toBe(found ? 1 : 0);
    });
  }
});

describe("ranges of trusted proxies that add up", () => {
  for (const [value, id] of [
    ["0.0.0.0/1,128.0.0.0/1", "high config/trusted-proxies-all"],
    ["128.0.0.0/1, 0.0.0.0/2, 64.0.0.0/2", "high config/trusted-proxies-all"],
    ["::/1,8000::/1", "high config/trusted-proxies-all"],
    ["0.0.0.0/0", "high config/trusted-proxies-all"],
    ["0.0.0.0/1", "medium config/trusted-proxies-wide"],
    ["10.0.0.0/8,11.0.0.0/8", "medium config/trusted-proxies-wide"],
  ] as const) {
    test(value, async () => {
      const r = await audit({ ".env.production": `BORGO_TRUSTED_PROXIES=${value}\n` }, [], ["--only", "config"]);
      expect(r.ids.filter((i) => i.includes("proxies"))).toEqual([id]);
    });
  }
});

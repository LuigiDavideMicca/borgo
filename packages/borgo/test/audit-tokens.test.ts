// The shapes of a token, tried on what is one and on what only looks like one:
// every match of a shape is tried, and the ordinary lines of a repository -
// cache keys, digests, examples of a vendor's documentation, keys that are
// public by design - are not findings.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { auditCommand, pemIsPublicOnly, realAuditEnv, type AuditReport } from "../src/audit";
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

// The lines a key leaks on, as a repository has them: an argument of a call, an
// item of a list, a line of notes. The values are made here, at random
describe("a key where a program or a note writes it", () => {
  // the generator above loses its low bits past 2^53 and repeats a letter of a 64-letter alphabet: these values
  // have to look like keys, so they come from one that keeps its bits (mulberry32), the same at every run
  let state = 0x2026c0de;
  const fair = () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const of = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[Math.floor(fair() * alphabet.length)]).join("");
  const sk = () => "sk-" + of(ALNUM, 48);
  const google = () => "AIza" + of(ALNUM + "-_", 35);
  const telegram = () => `7${of("0123456789", 9)}:AA${of(ALNUM + "-_", 33)}`;
  const leaks: [string, string][] = [
    ["01-config.yaml", `openai:\n  model: gpt\n  credential: ${sk()}\n`],
    ["02-settings.json", `{\n  "openaiApiKey": "${sk()}"\n}\n`],
    ["03-llm.ts", `export const client = new OpenAI("${sk()}");\n`],
    ["04-run.sh", `curl -s -H "Authorization: Bearer ${sk()}" https://api.vendor.test/v1/x\n`],
    ["05-notes.md", `prod value, do not lose:\n\n${sk()}\n`],
    ["06-keys.yaml", `openai_keys:\n  - ${sk()}\n  - ${sk()}\n`],
    ["07-settings.py", `OPENAI = os.environ.get("OPENAI", "${sk()}")\n`],
    ["08-client.go", `var c = openai.NewClient("${sk()}")\n`],
    ["09-export.sh", `export OPENAI_API_KEY=${sk()}\n`],
    ["10-word.env.txt", `OPENAI_API_KEY=${sk()} # not the example one, this is production\n`],
    ["11-maps.ts", `const GEOCODE = "${google()}";\n`],
    ["12-fcm.json", `{\n  "fcm_server_key": "${google()}", "sender": "firebase-adminsdk"\n}\n`],
    ["13-geocode.ts", `await fetch(\`https://maps.googleapis.com/maps/api/geocode/json?address=\${a}&key=${google()}\`);\n`],
    ["14-youtube.py", `yt = build("youtube", "v3", developerKey="${google()}")\n`],
    ["15-google.yaml", `google:\n  - ${google()}\n`],
    ["16-translate.go", `client, _ := translate.NewClient(ctx, option.WithAPIKey("${google()}"))\n`],
    ["17-gemini.js", `const genAI = new GoogleGenerativeAI("${google()}");\n`],
    ["18-bot.py", `updater = Updater("${telegram()}")\n`],
    ["19-alert.sh", `curl -s "https://api.telegram.org/bot${telegram()}/sendMessage" -d chat_id=1\n`],
    ["20-ci.yaml", `alerts:\n  chat: "${telegram()}"\n`],
  ];

  test("the twenty lines of the third review: every one is found", async () => {
    const r = await audit(Object.fromEntries(leaks), leaks.map(([file]) => file), ["--only", "secrets"]);
    const hit = new Set(r.report.findings.map((f) => f.file));
    expect(leaks.map(([file]) => file).filter((file) => !hit.has(file))).toEqual([]);
  });

  test("what only begins like one is still no finding, with no name of a key near it", async () => {
    const wordy = [
      `const files = ["sk-SK-checkout-paymentMethods-translations-2024Q1-reviewed"];`,
      `import sk from "sk-SK-checkout-paymentMethods-translations-2024Q1-reviewed";`,
      `<div class="sk-Spinner2-wrapper-outerElement-Container3-fadeInAnimation">`,
      `story: "sk-Button-Primary-Large-WithIcon-Disabled-Hover-State-Dark-Theme-V2"`,
      `  - sk-live-migration-step-2024-Q1-rollout-plan-for-the-Checkout-team`,
      `see /docs/${"sk-" + of(ALNUM, 48)}/index.html`,
      `.${"sk-" + of(ALNUM, 48)} { color: red }`,
      `#${"sk-" + of(ALNUM, 48)}`,
      `const page = "${"sk-" + of(ALNUM, 48)}.html";`,
      `https://example.org/${"AIza" + of(ALNUM, 35)}/tiles`,
      `const id = "x${"AIza" + of(ALNUM, 35)}";`,
      `register("${"AIza" + of(ALNUM, 44)}");`,
    ];
    const files = Object.fromEntries(wordy.map((line, i) => [`w/l${i}.txt`, `${line}\n`]));
    const r = await audit(files, Object.keys(files), ["--only", "secrets"]);
    expect(r.found).toEqual([]);
  });

  test("a Google key is public only in what is plainly a page's own configuration", async () => {
    const key = () => "AIza" + of(ALNUM + "-_", 35);
    const quiet = {
      "web/firebase.ts": `export const firebaseConfig = {\n  apiKey: "${key()}",\n  authDomain: "x.firebaseapp.com",\n  projectId: "x",\n};\n`,
      "web/map.html": `<script src="https://maps.googleapis.com/maps/api/js?key=${key()}&callback=init"></script>\n`,
      "web/embed.html": `<iframe src="https://www.google.com/maps/embed/v1/place?key=${key()}&q=Rome"></iframe>\n`,
      "android/google-services.json": `{ "client": [{ "client_info": { "mobilesdk_app_id": "1:1:android:1" }, "api_key": [{ "current_key": "${key()}" }] }] }\n`,
    };
    expect((await audit(quiet, Object.keys(quiet), ["--only", "secrets"])).found).toEqual([]);
    const loud = {
      "server/fcm.json": `{ "fcm_server_key": "${key()}", "sender": "firebase-adminsdk" }\n`,
      "server/geo.ts": `await fetch(\`https://maps.googleapis.com/maps/api/geocode/json?address=\${a}&key=${key()}\`);\n`,
      "server/places.py": `r = requests.get("https://maps.googleapis.com/maps/api/place/details/json", params={"key": "${key()}"})\n`,
      // a server key in a file that also holds the page's configuration
      "server/both.ts": `const firebaseConfig = { apiKey: "${key()}", authDomain: "x.firebaseapp.com" };\nconst translate = new Translate("${key()}");\n`,
    };
    const r = await audit(loud, Object.keys(loud), ["--only", "secrets"]);
    expect(r.report.findings.map((f) => `${f.file}:${f.line}`).sort()).toEqual(["server/both.ts:2", "server/fcm.json:1", "server/geo.ts:1", "server/places.py:1"]);
  });

  test("a GitHub token whose checksum holds is one whatever words it is made of; one that only looks made up is not", async () => {
    const base62 = (n: number) => {
      let out = "";
      for (; n > 0; n = Math.floor(n / 62)) out = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[n % 62] + out;
      return out.padStart(6, "0");
    };
    const body = "exampleQ7Rt2mNb4VxC9kLzH3jP6sW";
    expect(body.length).toBe(30);
    const issued = "ghp_" + body + base62(Bun.hash.crc32(body));
    const found = await audit({ "a.txt": `${issued}\n` });
    expect(found.found.map((f) => f.replace(/^.*?: ?/, ""))).toEqual([`secrets/token-in-file@a.txt:1 a GitHub token whose checksum holds`].map((f) => f.replace(/^.*?: ?/, "")));
    expect(found.found[0]).toContain("a GitHub token whose checksum holds");
    // the same words with a checksum that does not hold: a placeholder, as before
    expect((await audit({ "a.txt": `ghp_${body}000000\n` })).found).toEqual([]);
    // and a token with no such word is one whether or not the checksum holds: the format may change
    const plain = await audit({ "a.txt": `ghp_${of(ALNUM, 36)}\n` });
    expect(plain.found.length).toBe(1);
    expect(plain.found[0]).not.toContain("checksum");
  });
});

describe("a second pair, held out: the fourth review's thirty lines and its hundred ordinary files", () => {
  // made here at every run from the same numbers; nothing below was issued by anybody
  let state = 0x48e1d0ff;
  const fair = () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const A62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const UPD = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const URLSAFE = B64.slice(0, 62) + "_-";
  const rnd = (n: number, alphabet = A62) => Array.from({ length: n }, () => alphabet[Math.floor(fair() * alphabet.length)]).join("");
  const hx = (n: number) => rnd(n, "0123456789abcdef");
  const b64 = (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(fair() * 256))).toString("base64");
  const uuid = () => `${hx(8)}-${hx(4)}-4${hx(3)}-a${hx(3)}-${hx(12)}`;
  // GitHub's form: thirty characters and the CRC-32 of them on six, in base 62
  const gh = (prefix: string, good = true) => {
    const body = rnd(30);
    let n = Bun.hash.crc32(body);
    let digits = "";
    for (; n > 0; n = Math.floor(n / 62)) digits = A62[n % 62] + digits;
    digits = digits.padStart(6, "0");
    const turned = digits.split("").reverse().join("");
    return `${prefix}_${body}${good ? digits : turned === digits ? rnd(6) : turned}`;
  };
  const jwt = (exp: number) => `${b64json({ alg: "HS256", typ: "JWT" })}.${b64json({ sub: "svc-deploy", role: "admin", exp })}.${rnd(43)}`;
  const pem = (kind: string, sep = "\n") => `-----BEGIN ${kind}-----${sep}${[0, 1, 2, 3, 4, 5].map(() => b64(48)).join(sep)}${sep}-----END ${kind}-----`;
  const tg = () => `7${rnd(9, "0123456789")}:AA${rnd(33, URLSAFE)}`;

  const leaks: [string, string][] = [
    [".env.staging", `AWS_ACCESS_KEY_ID=AKIA${rnd(16, UPD)}\nAWS_SECRET_ACCESS_KEY=${rnd(40, B64)}\n`],
    ["config/app.yaml", `stripe:\n  publishable: pk_live_${rnd(30)}\n  secret: sk_live_${rnd(50)}\n`],
    ["config/pay.json", `{"stripe": {"restricted": "rk_live_${rnd(50)}"}}\n`],
    ["config/settings.toml", `[github]\ntoken = "${gh("ghp")}"\n`],
    ["src/gh.ts", `const octokit = new Octokit({ auth: "github_pat_${rnd(22)}_${rnd(59)}" });\n`],
    ["cmd/main.go", `\tclient := slack.New("xoxb-${rnd(12, "0123456789")}-${rnd(13, "0123456789")}-${rnd(24)}")\n`],
    ["scripts/sync.py", `GH = "${gh("gho", false)}"\nr = requests.get(url, headers={"Authorization": "token " + GH})\n`],
    ["lib/mail.rb", `sg = SendGrid::API.new(api_key: 'SG.${rnd(22)}.${rnd(43)}')\n`],
    ["deploy/push.sh", `curl -sS -H "Authorization: Bearer ${jwt(2145916800)}" https://api.corp-internal.net/v2/deploy\n`],
    ["docker/Dockerfile", `FROM oven/bun:1\nARG NPM_TOKEN=npm_${rnd(36)}\nRUN bun install\n`],
    ["docker/Dockerfile.worker", `FROM oven/bun:1\nENV TWILIO_ACCOUNT_SID AC${hx(32)}\nENV TWILIO_AUTH_TOKEN ${hx(32)}\n`],
    [".github/workflows/deploy.yml", `jobs:\n  notify:\n    runs-on: ubuntu-latest\n    env:\n      TELEGRAM_BOT_TOKEN: ${tg()}\n    steps: []\n`],
    ["scripts/hook.sh", `curl -X POST -d '{"text":"deployed"}' https://hooks.slack.com/services/T${rnd(10, UPD)}/B${rnd(10, UPD)}/${rnd(24)}\n`],
    ["src/db.ts", `export const pool = new Pool({ connectionString: "postgres://svc_orders:${rnd(24)}@db-prod.internal.corp.net:5432/orders" });\n`],
    ["src/key.ts", `export const DEPLOY_KEY = \`${pem("OPENSSH PRIVATE KEY")}\`;\n`],
    ["config/maps.py", `GEOCODE_KEY = "AIza${rnd(35, URLSAFE)}"\n`],
    ["terraform/main.tf", `provider "aws" {\n  access_key = "AKIA${rnd(16, UPD)}"\n  secret_key = "${rnd(40, B64)}"\n}\n`],
    ["k8s/secret.yaml", `apiVersion: v1\nkind: Secret\nstringData:\n  password: "${rnd(18)}"\n`],
    ["src/openai.py", `client = OpenAI(api_key="sk-proj-${rnd(48)}T3BlbkFJ${rnd(48)}")\n`],
    ["notes/todo.md", `- prod stripe: sk_live_${rnd(50)} (rotate after launch)\n`],
    ["config/redis.yaml", `cache:\n  url: redis://default:${rnd(22)}@redis-prod.corp.net:6379/0\n`],
    [".npmrc", `//registry.npmjs.org/:_authToken=npm_${rnd(36)}\n`],
    ["src/anthropic.ts", `const k = "sk-ant-api03-${rnd(93, URLSAFE)}AA";\n`],
    ["lib/sms.rb", `client = Twilio::REST::Client.new("AC${hx(32)}", "${hx(32)}")\n`],
    ["scripts/mail.sh", `curl -s --user "api:key-${hx(32)}" https://api.mailgun.net/v3/mg.corp.net/messages -F to=ops@corp.net\n`],
    ["config/gitlab.yml", `gitlab:\n  token: glpat-${rnd(20)}\n`],
    ["src/tg.go", `\tbot, err := tgbotapi.NewBotAPI("${tg()}")\n`],
    ["ci/Jenkinsfile", `sh "docker login -u ci-bot -p dckr_pat_${rnd(27)}"\n`],
    ["src/url.ts", `const res = await fetch("https://deploy:${rnd(20)}@artifacts.corp.net/api/v1/releases");\n`],
    ["config/google.json", `{"type": "service_account", "project_id": "corp-prod", "private_key": "${pem("PRIVATE KEY", "\\n")}\\n", "client_email": "svc@corp-prod.iam.gserviceaccount.com"}\n`],
  ];

  const ordinary: [string, string][] = [];
  const add = (ext: string, text: string) => ordinary.push([`src/o${String(ordinary.length).padStart(3, "0")}.${ext}`, `${text}\n`]);
  for (let i = 0; i < 10; i++) add("yaml", `artifacts:\n  - name: app-${i}.tar.gz\n    sha256: ${hx(64)}`);
  for (let i = 0; i < 10; i++) add("json", `{"id": "${uuid()}", "tenant": "${uuid()}", "kind": "order"}`);
  for (let i = 0; i < 5; i++) add("yml", `steps:\n  - uses: actions/checkout@${hx(40)} # v4\n  - uses: oven-sh/setup-bun@${hx(40)}`);
  for (let i = 0; i < 5; i++) add("txt", `${hx(40)} refs/heads/main\n${hx(40)}\trefs/tags/v1.${i}.0`);
  for (let i = 0; i < 10; i++) add("json", `{"node_modules/pkg-${i}": {"version": "1.${i}.0", "resolved": "https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-1.${i}.0.tgz", "integrity": "sha512-${b64(64)}"}}`);
  for (let i = 0; i < 10; i++) add(i % 2 ? "css" : "html", i % 2 ? `.logo{background:url(data:image/png;base64,iVBORw0KGgo${b64(300)})}` : `<img alt="" src="data:image/png;base64,iVBORw0KGgo${b64(300)}">`);
  for (let i = 0; i < 10; i++) {
    add("js", `!function(e,t){"use strict";var n=${JSON.stringify(rnd(8))},r={"chunk-${hx(8)}":"${hx(20)}","vendors~main":"${hx(20)}"};e.__webpack_require__=function(o){return t[o]||(t[o]={i:o,l:!1,exports:{}}),r[n+o]};var sk_live_handler=function(a){return a.token_type+":"+a.access_token_expires_in},AKIAHelper=${i};}(window,{});`);
  }
  const written = [
    "API_KEY=your-api-key-here",
    `STRIPE_SECRET_KEY=sk_test_${rnd(24)}`,
    `const token = "ghp_${"x".repeat(36)}"; // example`,
    "AWS_ACCESS_KEY_ID=" + "AKIA" + "IOSFODNN7EXAMPLE" + "\nAWS_SECRET_ACCESS_KEY=" + "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY",
    "DATABASE_URL=postgres://user:password@localhost:5432/app_dev",
    "SECRET_KEY=changeme",
    "env:\n  GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
    "password: <your-password>",
    'curl -H "Authorization: Bearer $TOKEN" https://api.example.com/v1/me',
    'expect(mask("sk_live_example")).toBe("sk_live_***")',
  ];
  written.forEach((text, i) => add(["env.example", "env.sample", "ts", "md", "md", "md", "yml", "yaml", "sh", "ts"][i]!, text));
  for (let i = 0; i < 10; i++) {
    add(
      "css",
      [
        `.sk-spinner-wave-rect${i}{animation:sk-wave-stretch-delay 1.2s infinite ease-in-out}`,
        `.token-${hx(6)}{color:#${hx(6)};--secret-shadow:0 0 ${i}px rgba(0,0,0,.4)}`,
        ".md\\:hover\\:bg-gradient-to-r.from-indigo-500.via-purple-500.to-pink-500{--tw-gradient-stops:var(--tw-gradient-from),var(--tw-gradient-to)}",
        `@font-face{font-family:Inter;src:url(/fonts/inter-${hx(16)}.woff2) format("woff2")}`,
        `.css-${rnd(7, "abcdefghijklmnopqrstuvwxyz0123456789")}-MuiButtonBase-root-MuiButton-root{padding:${i}px}`,
      ][i % 5]!,
    );
  }
  const misc = [
    `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-${b64(32)}' 'nonce-${b64(16)}'">`,
    `<script src="https://cdn.jsdelivr.net/npm/lib@1/dist/lib.min.js" integrity="sha384-${b64(48)}" crossorigin="anonymous"></script>`,
    '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap" rel="stylesheet">',
    `const firebaseConfig = { apiKey: "AIza${rnd(35)}", authDomain: "corp-app.firebaseapp.com", projectId: "corp-app", messagingSenderId: "${rnd(12, "0123456789")}" };`,
    `<script async src="https://maps.googleapis.com/maps/api/js?key=AIza${rnd(35)}&callback=initMap"></script>`,
    `<div class="g-recaptcha" data-sitekey="6L${rnd(38)}"></div>`,
    `const stripe = Stripe("pk_live_${rnd(40)}");`,
    `Sentry.init({ dsn: "https://${hx(32)}@o${rnd(6, "0123456789")}.ingest.sentry.io/${rnd(7, "0123456789")}" });`,
    `// old session, expired: ${jwt(1500000000)}`,
    pem("PUBLIC KEY"),
  ];
  misc.forEach((text, i) => add(["html", "html", "html", "ts", "html", "html", "ts", "ts", "ts", "pem"][i]!, text));
  const more = [
    `"pkg-a@1.2.3": ["pkg-a@1.2.3", "", {}, "sha512-${b64(64)}"],`,
    `github.com/corp/lib v1.4.2 h1:${b64(32)}\ngithub.com/corp/lib v1.4.2/go.mod h1:${b64(32)}`,
    `[[package]]\nname = "serde"\nversion = "1.0.0"\nchecksum = "${hx(64)}"`,
    `services:\n  web:\n    image: nginx@sha256:${hx(64)}`,
    `ETag: "W/${hx(32)}"\nX-Request-Id: ${uuid()}`,
    `metadata:\n  uid: ${uuid()}\n  resourceVersion: "${rnd(9, "0123456789")}"`,
    'production:\n  secret_key_base: <%= ENV["SECRET_KEY_BASE"] %>',
    "database:\n  password: ${DB_PASSWORD}\n  user: app",
    "session_secret_length: 32\ntoken_ttl_seconds: 3600\npassword_min_length: 12",
    '{"password": "Password", "token": "Token", "secret_question": "Secret question", "api_key_label": "API key"}',
  ];
  more.forEach((text, i) => add(["lock", "sum", "lock", "yaml", "txt", "yaml", "yml", "yaml", "yaml", "json"][i]!, text));

  const secrets = (r: Awaited<ReturnType<typeof audit>>) => r.report.findings.filter((f) => f.group === "secrets");

  test("the thirty lines: every file has its finding", async () => {
    expect(leaks.length).toBe(30);
    const r = await audit(Object.fromEntries(leaks));
    const files = new Set(secrets(r).map((f) => f.file));
    expect(leaks.map(([file]) => file).filter((file) => !files.has(file))).toEqual([]);
    // and no value of one is in what is printed
    for (const [, body] of leaks) for (const value of body.match(/[A-Za-z0-9_+/=-]{24,}/g) ?? []) expect(r.text).not.toContain(value);
  });

  test("the four the review found missed, each by its own rule", async () => {
    const r = await audit(Object.fromEntries(leaks.filter(([file]) => ["docker/Dockerfile.worker", "lib/sms.rb", "scripts/mail.sh", "src/url.ts"].includes(file))));
    expect(secrets(r).map((f) => `${f.id} ${f.file}:${f.line} ${f.message.replace(/^holds what reads as /, "").replace(/ is given a literal value.*/, "")}`).sort()).toEqual([
      "secrets/named-value docker/Dockerfile.worker:3 TWILIO_AUTH_TOKEN",
      "secrets/token-in-file docker/Dockerfile.worker:2 a Twilio account SID with its auth token",
      "secrets/token-in-file lib/sms.rb:1 a Twilio account SID with its auth token",
      "secrets/token-in-file scripts/mail.sh:1 a Mailgun key",
      "secrets/token-in-file src/url.ts:1 a web address with its password",
    ]);
  });

  test("what only looks like one of the four is no finding", async () => {
    const r = await audit({
      Dockerfile: "FROM oven/bun:1\nENV NODE_ENV production\nENV PATH /usr/local/bin:$PATH\nENV API_TOKEN_FILE /run/secrets/token\nENV SESSION_SECRET ${SESSION_SECRET}\nENV SECRET_KEY changeme\nENV JWT_SECRET_ALGORITHM HS256\n",
      "a.ts": `fetch("https://user:password@proxy.corp.net:8080/x");\nfetch("https://USERNAME:PASSWORD@host.corp.net/");\nfetch(\`https://\${user}:\${pass}@host.corp.net/\`);\nfetch("https://x-access-token:$GITHUB_TOKEN@github.com/corp/repo.git");\nfetch("https://admin:admin12345@localhost:8443/");\nfetch("https://host.corp.net:8443/a@b");\nfetch("https://ci:hunter2@artifacts.corp.net/");\nSentry.init({ dsn: "https://${hx(32)}@o1.ingest.sentry.io/2" });\n`,
      "b.sh": `# the account alone opens nothing\nSID=AC${hx(32)}\ncurl https://api.twilio.com/2010-04-01/Accounts/AC${hx(32)}/Messages.json\n`,
      "c.css": `.cache-key-${hx(32)}{color:red}\n#key-${hx(40)}{top:0}\n.key-${hx(31)}{top:0}\n`,
      "d.yaml": `build:\n  commit: ${hx(40)}\n  account: AC-${hx(8)}\n  digest: ${hx(32)}\n`,
    });
    expect(secrets(r).map((f) => `${f.id} ${f.file}:${f.line}`)).toEqual([]);
  });

  test("the hundred ordinary files: no finding of the secrets group but the key file named by its extension", async () => {
    expect(ordinary.length).toBe(100);
    const r = await audit(Object.fromEntries(ordinary));
    expect(secrets(r).filter((f) => !f.file?.endsWith(".pem")).map((f) => `${f.id} ${f.file}:${f.line} ${f.message.slice(0, 60)}`)).toEqual([]);
  });

  // The loop of the tracked files does not yet ask pemIsPublicOnly: once it does, this passes as written -
  // take the word "failing" away then
  test.failing("a file named .pem that holds only a public key is no finding", async () => {
    const r = await audit(Object.fromEntries(ordinary.filter(([file]) => file.endsWith(".pem"))));
    expect(secrets(r).map((f) => f.id)).toEqual([]);
  });

  test("what the blocks of a key file say it is", () => {
    const block = (kind: string) => pem(kind);
    const table: [string, string, boolean][] = [
      ["a public key", block("PUBLIC KEY"), true],
      ["an RSA public key", block("RSA PUBLIC KEY"), true],
      ["a certificate", block("CERTIFICATE"), true],
      ["a chain of certificates", `${block("CERTIFICATE")}\n${block("CERTIFICATE")}\n`, true],
      ["a certificate and its public key, with text between", `subject=CN=x\n${block("CERTIFICATE")}\n# and\r\n${block("PUBLIC KEY")}`, true],
      ["a certificate request", block("CERTIFICATE REQUEST"), true],
      ["a private key", block("PRIVATE KEY"), false],
      ["an RSA private key", block("RSA PRIVATE KEY"), false],
      ["an EC private key", block("EC PRIVATE KEY"), false],
      ["an OpenSSH private key", block("OPENSSH PRIVATE KEY"), false],
      ["an encrypted private key", block("ENCRYPTED PRIVATE KEY"), false],
      ["a certificate with its private key", `${block("CERTIFICATE")}\n${block("PRIVATE KEY")}`, false],
      ["a private key after a public one", `${block("PUBLIC KEY")}\n${block("EC PRIVATE KEY")}`, false],
      ["a block of a kind this does not know", block("PGP PRIVATE KEY BLOCK"), false],
      ["a header with no end", "-----BEGIN PUBLIC KEY-----\nMIIB", false],
      ["no block at all", "just words\n", false],
      ["nothing", "", false],
    ];
    for (const [name, text, expected] of table) expect([name, pemIsPublicOnly(Buffer.from(text, "latin1"))]).toEqual([name, expected]);
    // the binary form has no header to read: it stays what its name says
    expect(pemIsPublicOnly(new Uint8Array([0x30, 0x82, 0x01, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x00, 0xff]))).toBe(false);
    // as much of the file as is read may end inside a block: only what is whole is believed
    expect(pemIsPublicOnly(Buffer.from(`${block("PUBLIC KEY")}\n-----BEGIN PRIVATE KEY-----\nMIIE`, "latin1"))).toBe(false);
  });
});

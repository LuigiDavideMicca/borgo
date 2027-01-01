// What borgo deploy push never uploads, and what it refuses to: a file that
// holds secrets by its name, a file whose bytes look like a key, and the
// paths the app's own .borgodeployignore names.

// A reason when the path is one a push leaves on this machine, by its name
// alone; null for a file that ships. The names are compared in lower case.
export function secretFileReason(path: string): string | null {
  const segments = path.toLowerCase().split("/");
  const name = segments[segments.length - 1]!;
  const dirs = segments.slice(0, -1);
  for (const dir of dirs) {
    if (dir === ".git") return "git's own folder";
    if (dir === ".borgo") return "the build's and the dev server's own folder";
    if (dir === ".aws" || dir === ".ssh" || dir === ".gnupg" || dir === ".azure" || dir === ".kube") return `a ${dir} folder holds credentials`;
  }
  if (dirs[dirs.length - 1] === ".docker" && name === "config.json") return "docker's sign-ins";
  if (/^\.env(\..+)?$/.test(name)) return /^\.env\.(example|sample|template|dist)$/.test(name) ? null : "an environment file";
  if (name === ".envrc" || /\.env$/.test(name)) return "an environment file";
  if ([".npmrc", ".yarnrc", ".yarnrc.yml", ".netrc", "_netrc", ".git-credentials", ".pgpass", ".my.cnf", ".htpasswd", ".pypirc"].includes(name)) return "a file tools keep sign-ins in";
  if (/^id_[a-z0-9_]+$/.test(name)) return "a private key by its name";
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk|kdbx)$/.test(name)) return "a key or a key store by its extension";
  if (/\.(sqlite3?|db)(-wal|-shm|-journal)?$/.test(name)) return "a database file";
  if (/^(credentials|client_secret[^/]*|service[-_]?account[^/]*|[^/]*[-_]credentials)\.json$/.test(name)) return "a credentials file by its name";
  if (/^secrets?\.(json|ya?ml|toml|txt)$/.test(name)) return "a secrets file by its name";
  if (/\.tfstate(\.backup)?$/.test(name) || /\.tfvars$/.test(name)) return "terraform state or variables";
  return null;
}

export const isSecretFile = (path: string): boolean => secretFileReason(path) !== null;

// What the first megabyte of a file holds that looks like a secret: the kind
// and the line, never the bytes. The patterns are the few that are a secret
// almost every time they match.
export const SNIFFS: [string, RegExp][] = [
  ["a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ["an AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ["a Slack token", /\bxox[abprs]-[0-9A-Za-z-]{20,}/],
  ["a service account's key file", /"type"\s*:\s*"service_account"/],
  ["a Stripe live key", /\b[sr]k_live_[0-9A-Za-z]{20,}\b/],
];
const SNIFFED = 1024 * 1024;

export type SecretHit = { path: string; line: number; kind: string };

export function sniffSecret(path: string, bytes: Uint8Array): SecretHit | null {
  if (bytes.length === 0) return null;
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, SNIFFED)).toString("latin1");
  for (const [kind, pattern] of SNIFFS) {
    const m = pattern.exec(text);
    if (m) return { path, line: text.slice(0, m.index).split("\n").length, kind };
  }
  return null;
}

// ---- .borgodeployignore ------------------------------------------------------
// One pattern a line, as .gitignore writes them, in the part of it a list of
// paths needs: # a comment, a trailing / for a folder, a leading / for the
// app's root, * within a name, ** across folders, and ! in front to ship a
// file the list of names above would leave here (a seed database, say).

export type IgnoreRule = { negated: boolean; match: (path: string) => boolean; text: string };

function globToRegExp(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

export function parseIgnore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    let line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1);
    const folder = line.endsWith("/");
    if (folder) line = line.slice(0, -1);
    const anchored = line.startsWith("/") || line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (line === "") continue;
    const body = globToRegExp(line);
    const re = new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${folder ? "/.*" : "(?:/.*)?"}$`);
    rules.push({ negated, text: raw.trim(), match: (path) => re.test(path) });
  }
  return rules;
}

// the last rule that names the path decides, as in .gitignore: "ignore" keeps
// it here, "ship" sends it over the list of names, null says nothing of it
export function ignoreVerdict(rules: readonly IgnoreRule[], path: string): "ignore" | "ship" | null {
  let verdict: "ignore" | "ship" | null = null;
  for (const rule of rules) if (rule.match(path)) verdict = rule.negated ? "ship" : "ignore";
  return verdict;
}

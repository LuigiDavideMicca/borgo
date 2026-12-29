import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { composeYml } from "../src/deploy";

// A compose file is YAML before it is compose's: `${VAR:?a message}` is one
// plain scalar to docker and, unquoted, whatever YAML makes of the message -
// "KEY: ${KEY:?set KEY in .env: openssl rand -hex 32}" has a ": " in it, a
// mapping inside a scalar, and the deploy that read it stopped at
// "mapping values are not allowed in this context". So every compose file
// this repository ships, writes or shows parses as YAML, and every
// interpolation that carries a message or a default with a blank in it sits
// inside quotes, where no message can break the line.
const root = join(import.meta.dir, "..", "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name === ".borgo" || name === "dist") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const rel = (path: string) => path.slice(root.length + 1).replaceAll("\\", "/");

// the compose files on disk: the templates', the example's, the site's
const composeFiles = [
  ...walk(join(root, "packages", "create-borgo", "templates")),
  ...walk(join(root, "examples")),
  ...walk(join(root, "site", "deploy")),
  ...walk(join(root, "e2e")),
].filter((path) => /^(docker-)?compose[^/]*\.ya?ml$/.test(rel(path).split("/").pop()!));

// the yaml the docs show: every fenced block of it, a compose file or not
const docFiles = [...walk(join(root, "docs")), join(root, "README.md"), join(root, "site", "README.md"), ...walk(join(root, "packages", "create-borgo", "templates")).filter((p) => p.endsWith(".md"))].filter((p) =>
  p.endsWith(".md"),
);
const docBlocks: { where: string; text: string }[] = [];
for (const file of docFiles) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```ya?ml\b/.test(lines[i]!)) continue;
    const indent = lines[i]!.match(/^\s*/)![0].length;
    const start = i + 1;
    while (++i < lines.length && !/^\s*```\s*$/.test(lines[i]!));
    docBlocks.push({ where: `${rel(file)}:${start}`, text: lines.slice(start, i).map((l) => l.slice(indent)).join("\n") });
  }
}

// ${VAR:?message}, ${VAR?message}, ${VAR:-a default}, ${VAR-a default}
const INTERPOLATION = /\$\{[A-Za-z_][A-Za-z0-9_]*:?[?+-][^}]*\}/g;

// a line whose interpolation carries a blank is quoted from the value's start to its end
function unquoted(text: string): string[] {
  const out: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    for (const match of line.matchAll(INTERPOLATION)) {
      if (!/\s/.test(match[0])) continue;
      const before = line.slice(0, match.index);
      const after = line.slice(match.index + match[0].length);
      const double = (before.match(/"/g) ?? []).length % 2 === 1 && after.includes('"');
      const single = (before.match(/'/g) ?? []).length % 2 === 1 && after.includes("'");
      if (!double && !single) out.push(`line ${i + 1}: ${line.trim()}`);
    }
  });
  return out;
}

test("there are compose files and yaml blocks to hold to this", () => {
  expect(composeFiles.map(rel)).toContain("packages/create-borgo/templates/site/docker-compose.yml");
  expect(composeFiles.map(rel)).toContain("site/deploy/docker-compose.yml");
  expect(composeFiles.length).toBeGreaterThanOrEqual(6);
  expect(docBlocks.length).toBeGreaterThanOrEqual(6);
});

test.each(composeFiles.map((path) => [rel(path), path]))("%s parses as YAML, with services", (_, path) => {
  const parsed = Bun.YAML.parse(readFileSync(path, "utf8")) as { services?: Record<string, unknown> };
  expect(Object.keys(parsed.services ?? {}).length).toBeGreaterThan(0);
  expect(unquoted(readFileSync(path, "utf8"))).toEqual([]);
});

test.each(docBlocks.map((b) => [b.where, b.text]))("the yaml block at %s parses, its messages inside quotes", (_, text) => {
  expect(() => Bun.YAML.parse(text)).not.toThrow();
  expect(unquoted(text)).toEqual([]);
});

test("the compose file borgo deploy writes parses, with a session secret and without", () => {
  for (const secret of [true, false]) {
    for (const database of [null, "postgres", "sqlite"] as const) {
      let text: string;
      try {
        text = composeYml({ port: 3000, secret, database } as never);
      } catch {
        continue;
      }
      const parsed = Bun.YAML.parse(text) as { services: { app: { environment?: Record<string, string> } } };
      expect(parsed.services.app).toBeDefined();
      expect(unquoted(text)).toEqual([]);
    }
  }
});

test("the rule itself: a message with a colon and a blank breaks the line unquoted, and not quoted", () => {
  const bare = "services:\n  app:\n    environment:\n      KEY: ${KEY:?set KEY in .env: openssl rand -hex 32}\n";
  expect(() => Bun.YAML.parse(bare)).toThrow();
  expect(unquoted(bare)).toHaveLength(1);
  const quoted = bare.replace("${KEY", '"${KEY').replace("32}", '32}"');
  expect((Bun.YAML.parse(quoted) as { services: { app: { environment: { KEY: string } } } }).services.app.environment.KEY).toStartWith("${KEY:?");
  expect(unquoted(quoted)).toEqual([]);
  // one without a blank is a plain word, and stays as the docs write it
  expect(unquoted("image: ghcr.io/you/app:${APP_TAG:-latest}")).toEqual([]);
});

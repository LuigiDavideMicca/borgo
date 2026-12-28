// A template ships .borgo/api-types.d.ts so the api client is typed before
// the first `bun run dev`. A file that declares a route the template does not
// serve - the sample GET /api/hello of a template that has no hello.go - types
// a loader's call to it and answers it 404: the file must be the template's
// own routes, and nothing else. CI's scaffold step diffs borgogen's output on
// a real scaffold; this holds the same line on every `bun test`, offline.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_API_TYPES } from "../../borgo/src/util";

const repo = join(import.meta.dir, "..", "..", "..");
const templates = join(repo, "packages", "create-borgo", "templates");
const read = (...p: string[]) => readFileSync(join(...p), "utf8").replaceAll("\r\n", "\n");

// the keys of ApiRoutes in a generated file
function declaredRoutes(types: string): string[] {
  const block = /interface ApiRoutes \{([\s\S]*?)\n {2}\}/.exec(types);
  if (!block) throw new Error("no ApiRoutes in the file");
  return [...block[1]!.matchAll(/^\s+"([A-Z]+ \/[^"]*)":/gm)].map((m) => m[1]!).sort();
}

// what the template's api/ mounts: a //borgo:route directive, or borgo.Handle
// with a literal pattern
function servedRoutes(apiDir: string): string[] {
  const routes: string[] = [];
  for (const file of readdirSync(apiDir).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"))) {
    const source = read(apiDir, file);
    for (const m of source.matchAll(/^\/\/borgo:route\s+([A-Z]+ \/\S*)\s*$/gm)) routes.push(m[1]!);
    for (const m of source.matchAll(/\bborgo\.Handle\(\s*"([A-Z]+ \/[^"]*)"/g)) routes.push(m[1]!);
  }
  return routes.sort();
}

const names = readdirSync(templates, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

describe("the api types every template ships", () => {
  test("there are templates to check", () => {
    expect(names).toEqual(["base", "full", "minimal", "site"]);
  });

  // a site has no api/: the types of no routes, byte for byte what borgo
  // build writes for an app without one, and a typecheck that is tsc alone -
  // borgogen has no package to read until the site adds one
  test("site: no api/, the types of no routes, and tsc alone", () => {
    expect(existsSync(join(templates, "site", "api"))).toBe(false);
    expect(read(templates, "site", "_borgo", "api-types.d.ts")).toBe(NO_API_TYPES);
    const pkg = JSON.parse(read(templates, "site", "package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts.typecheck).toBe("tsc --noEmit");
  });

  for (const name of names.filter((n) => n !== "site")) {
    test(`${name}: declares exactly the routes its api/ serves`, () => {
      const declared = declaredRoutes(read(templates, name, "_borgo", "api-types.d.ts"));
      expect(declared).toEqual(servedRoutes(join(templates, name, "api")));
    });

    // the template's typecheck regenerates first: a committed file older
    // than the Go it describes cannot hide a type error from it
    test(`${name}: bun run typecheck generates the types before it checks them`, () => {
      const pkg = JSON.parse(read(templates, name, "package.json")) as { scripts: Record<string, string> };
      expect(pkg.scripts.typecheck).toBe("go tool borgogen && tsc --noEmit");
    });
  }

  // borgogen itself, on the templates whose api needs nothing but borgo: the
  // shipped file is byte for byte what it writes. full's needs a sqlite
  // driver the checkout does not carry, and the scaffold step in CI covers it
  const hasGo = Bun.which("go") !== null;
  for (const name of ["base", "minimal"]) {
    test.skipIf(!hasGo)(`${name}: the shipped file is borgogen's output`, () => {
      const work = mkdtempSync(join(tmpdir(), `create-borgo-types-${name}-`));
      try {
        mkdirSync(join(work, "api"));
        for (const file of readdirSync(join(templates, name, "api"))) {
          writeFileSync(join(work, "api", file), read(templates, name, "api", file));
        }
        writeFileSync(
          join(work, "go.mod"),
          `module ${name}app\n\ngo 1.27.5\n\nrequire github.com/LuigiDavideMicca/borgo/v2 v2.0.0\n\nrequire golang.org/x/image ${readFileSync(join(repo, "go.mod"), "utf8").match(/golang\.org\/x\/image (v\S+)/)![1]} // indirect\n\nreplace github.com/LuigiDavideMicca/borgo/v2 => ${repo.replaceAll("\\", "/")}\n`,
        );
        writeFileSync(join(work, "go.sum"), readFileSync(join(repo, "go.sum")));
        const proc = Bun.spawnSync({ cmd: ["go", "run", "github.com/LuigiDavideMicca/borgo/v2/cmd/borgogen"], cwd: work, stdout: "pipe", stderr: "pipe" });
        if (proc.exitCode !== 0) throw new Error(`borgogen failed:\n${proc.stderr.toString()}`);
        expect(read(work, ".borgo", "api-types.d.ts")).toBe(read(templates, name, "_borgo", "api-types.d.ts"));
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }, 180_000);
  }
});

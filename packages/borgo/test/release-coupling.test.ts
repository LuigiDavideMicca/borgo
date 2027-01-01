import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compileCss } from "../src/build";

const repo = join(import.meta.dir, "../../..");
const readPkg = (path: string) =>
  JSON.parse(readFileSync(join(repo, path), "utf8")) as {
    version: string;
    devDependencies?: Record<string, string>;
  };

// `^x.y.z` on a 0.x line means ">=x.y.z <0.(y+1).0": a caret does not cross a
// minor before 1.0. That is the whole hazard below.
function caretReaches(range: string, version: string): boolean {
  const parse = (s: string) => s.replace(/^\^/, "").split(".").map(Number);
  const [lo0, lo1, lo2] = parse(range);
  const [v0, v1, v2] = parse(version);
  if ([lo0, lo1, lo2, v0, v1, v2].some((n) => !Number.isInteger(n))) return false;
  const atLeast = v0 > lo0 || (v0 === lo0 && (v1 > lo1 || (v1 === lo1 && v2 >= lo2)));
  if (!atLeast) return false;
  // below 1.0 the caret is pinned to the minor, above it to the major
  return lo0 === 0 ? v0 === 0 && v1 === lo1 : v0 === lo0;
}

describe("caretReaches", () => {
  test("models npm's 0.x caret, which does not cross a minor", () => {
    expect(caretReaches("^0.20.1", "0.20.1")).toBe(true);
    expect(caretReaches("^0.20.1", "0.20.9")).toBe(true);
    expect(caretReaches("^0.20.1", "0.21.0")).toBe(false);
    expect(caretReaches("^0.20.1", "0.20.0")).toBe(false);
    expect(caretReaches("^0.21.0", "0.21.3")).toBe(true);
    // and the ordinary 1.x caret, for when borgo gets there
    expect(caretReaches("^1.2.0", "1.9.0")).toBe(true);
    expect(caretReaches("^1.2.0", "2.0.0")).toBe(false);
  });
});

// The tailwind package of packages.ts drives the postcss plugin, not @tailwindcss/cli:
// the cli drags in @parcel/watcher, whose postinstall compiles a native watcher
// from source, and the first thing a new user sees is `Blocked 1 postinstall`.
// The scaffolder installs @tailwindcss/postcss + postcss and deliberately does
// NOT install the cli - packages/create-borgo/test/cli.test.ts asserts its
// absence. That makes the two packages a matched pair: a scaffold whose
// borgo-framework resolves to a release that predates the postcss path finds
// neither the plugin nor the cli, and `--tailwind` throws on the first build.
describe("the tailwind path and the version that ships it", () => {
  test("the framework asks for @tailwindcss/postcss and names it when missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-tw-"));
    const cwd = process.cwd();
    const saved = process.env.BORGO_TAILWIND;
    process.chdir(dir);
    process.env.BORGO_TAILWIND = "1";
    try {
      writeFileSync(join(dir, "style.css"), '@import "tailwindcss";');
      // Tailwind is the package the app lists (2.0): this tree's own, by path
      const src = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "../src", file)).href);
      writeFileSync(join(dir, "packages.ts"), `import { definePackages } from ${src("index.ts")};\nimport tailwind from ${src("tailwind.ts")};\nexport default definePackages([tailwind()]);\n`);
      // nothing installed here: no @tailwindcss/postcss, no postcss, no cli
      await expect(compileCss(false)).rejects.toThrow("@tailwindcss/postcss");
    } finally {
      process.chdir(cwd);
      if (saved === undefined) delete process.env.BORGO_TAILWIND;
      else process.env.BORGO_TAILWIND = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a scaffold made from this tree can resolve this tree's framework", () => {
    const framework = readPkg("packages/borgo/package.json").version;
    const scaffolder = readPkg("packages/create-borgo/package.json").version;
    // create-borgo stamps `^{{version}}` with its OWN version into the template
    // package.json, so the two must stay on the same minor. Publishing a
    // framework minor without the matching create-borgo means every new
    // scaffold silently installs the previous framework - and with it, a
    // `--tailwind` that cannot find the tool the scaffolder just installed.
    expect(caretReaches(`^${scaffolder}`, framework)).toBe(true);
  });

  test("the manifest release-please releases from agrees with both", () => {
    const manifest = JSON.parse(
      readFileSync(join(repo, ".release-please-manifest.json"), "utf8"),
    ) as Record<string, string>;
    // one version for the module, the framework and the scaffolder
    expect(Object.keys(manifest)).toEqual(["."]);
    const version = readPkg("packages/borgo/package.json").version;
    expect(readPkg("packages/create-borgo/package.json").version).toBe(version);
    // a new major is in the tree before its release: Go takes no path ending
    // in /v2 at a version that is not v2, so the two change in one commit
    const nextMajor = `${Number(manifest["."]!.split(".")[0]) + 1}.0.0`;
    expect([manifest["."], nextMajor]).toContain(version);
  });

  // one release-please package, so one version, one tag and one github
  // release: two packages meant a create-borgo at its own version unless the
  // release PR was told otherwise, and a second release nobody wanted. Every
  // file that carries the version is one the release PR writes
  test("the release PR writes the version into every file that carries it", () => {
    const config = JSON.parse(readFileSync(join(repo, "release-please-config.json"), "utf8")) as {
      packages: Record<string, { "release-type": string; "include-component-in-tag": boolean; "changelog-path": string; "extra-files": Array<{ type: string; path: string; jsonpath?: string }> }>;
      plugins?: unknown;
    };
    expect(Object.keys(config.packages)).toEqual(["."]);
    expect(config.plugins).toBeUndefined();
    const root = config.packages["."];
    expect(root["include-component-in-tag"]).toBe(false);
    expect(root["changelog-path"]).toBe("packages/borgo/CHANGELOG.md");
    const written = root["extra-files"].map((f) => `${f.type}:${f.path}:${f.jsonpath ?? ""}`).sort();
    expect(written).toEqual([
      "generic:borgo.go:",
      "generic:examples/tasks/go.mod:",
      "generic:imagecodec/go.mod:",
      "generic:saml/go.mod:",
      "json:packages/borgo/package.json:$.version",
      "json:packages/create-borgo/package.json:$.version",
    ]);
    // the generic updater rewrites the lines that carry its marker, and only those
    const marked = readFileSync(join(repo, "borgo.go"), "utf8")
      .split(String.fromCharCode(10))
      .map((line) => line.trimEnd())
      .filter((line) => line.includes("x-release-please-version"));
    const version = readPkg("packages/borgo/package.json").version;
    expect(marked).toEqual(['const Version = "' + version + '" // x-release-please-version']);
    // borgo/imagecodec is a module of its own, tagged imagecodec/vX.Y.Z by
    // hand beside vX.Y.Z: it requires the borgo of its own release. So is
    // borgo/saml; borgo/ldap requires no borgo, and is only tagged
    for (const module of ["imagecodec", "saml"]) {
      const required = readFileSync(join(repo, module, "go.mod"), "utf8")
        .split(String.fromCharCode(10))
        .map((line) => line.trim())
        .filter((line) => line.includes("x-release-please-version"));
      expect(required).toEqual(["github.com/LuigiDavideMicca/borgo/v2 v" + version + " // x-release-please-version"]);
    }
    // the example requires borgo and imagecodec at the version imagecodec
    // requires: left behind, go build asks for a tidy and ci fails
    const example = readFileSync(join(repo, "examples/tasks/go.mod"), "utf8")
      .split(String.fromCharCode(10))
      .map((line) => line.trim())
      .filter((line) => line.includes("x-release-please-version"));
    expect(example).toEqual([
      "github.com/LuigiDavideMicca/borgo/imagecodec/v2 v" + version + " // x-release-please-version",
      "github.com/LuigiDavideMicca/borgo/v2 v" + version + " // x-release-please-version",
    ]);
  });

  test("the templates depend on the framework through that caret, not a pin", () => {
    for (const template of ["base", "full", "minimal"]) {
      const path = join(repo, "packages/create-borgo/templates", template, "package.json");
      if (!existsSync(path)) continue;
      const raw = readFileSync(path, "utf8");
      // the literal the scaffolder substitutes; a hard-coded version here
      // would freeze every scaffold on whatever was current when it was typed
      expect(raw).toContain('"borgo-framework": "{{version}}"');
    }
  });
});

function workflowTriggers(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^"?on"?:/.test(line));
  if (start < 0) return [];
  const inline = lines[start].replace(/^"?on"?:\s*/, "").replace(/#.*/, "").trim();
  if (inline) return inline.replace(/[[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean);
  const keys: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const key = line.match(/^ {2}([\w-]+):/);
    if (key) keys.push(key[1]);
  }
  return keys;
}

describe("npm publishing", () => {
  test("only a workflow run by hand publishes to npm", () => {
    const dir = join(repo, ".github/workflows");
    const publishing = readdirSync(dir)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => ({ name, yaml: readFileSync(join(dir, name), "utf8") }))
      .filter(({ yaml }) => /\b(npm|bun|pnpm|yarn)\s+publish\b/.test(yaml));
    // an empty list would pass the loop below by reading nothing
    expect(publishing.map(({ name }) => name)).toEqual(["publish.yml"]);
    for (const { yaml } of publishing) expect(workflowTriggers(yaml)).toEqual(["workflow_dispatch"]);
  });

  test("workflowTriggers reads both forms of on:", () => {
    expect(workflowTriggers("on:\n  release:\n    types: [published]\n  workflow_dispatch:\njobs:\n")).toEqual([
      "release",
      "workflow_dispatch",
    ]);
    expect(workflowTriggers("on: [push, workflow_dispatch]\n")).toEqual(["push", "workflow_dispatch"]);
  });
});

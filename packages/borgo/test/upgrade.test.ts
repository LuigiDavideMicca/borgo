import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stylesheetPipeline, tailwindFlagNotice } from "../src/build";
import { unknownArg } from "../src/deploy";
import { managedBlock, AGENTS_BEGIN, AGENTS_END } from "../src/agents-block";
import {
  compareVersions,
  currentVersion,
  helperBase,
  loadSteps,
  parseVersion,
  parseUpgradeArgv,
  replaceScript,
  stepApplies,
  upgrade,
  UpgradeApp,
  UPGRADE_REPORT_VERSION,
  type Step,
} from "../src/upgrade";
import { firstImportOffset } from "../src/upgrade/steps/2.0-30-stylesheet";
import { PACKAGES_LOCK_JSON, PACKAGES_TS } from "../src/upgrade/steps/2.0-35-tailwind-package";

const repo = join(import.meta.dir, "../../..");
const cli = join(import.meta.dir, "../src/cli.ts");
const BORGO = "github.com/LuigiDavideMicca/borgo";
const hasGo = Bun.spawnSync(["go", "version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

let base: string;
let borgogen: string;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "borgo-upgrade-"));
  // the build's own check of what 2.0 removed from Go: borgogen, built once
  borgogen = join(base, process.platform === "win32" ? "borgogen.exe" : "borgogen");
  if (hasGo) {
    const built = Bun.spawnSync(["go", "build", "-o", borgogen, "./cmd/borgogen"], { cwd: repo, stdout: "pipe", stderr: "pipe", timeout: 240_000 });
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  }
}, 250_000);
afterAll(() => rmSync(base, { recursive: true, force: true }));

function app(name: string, files: Record<string, string>): string {
  const root = join(base, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const crlf = (text: string) => text.replace(/\r?\n/g, "\r\n");

function snapshot(root: string): Record<string, string> {
  const all: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else all[full.slice(root.length + 1).replaceAll("\\", "/")] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return all;
}

// an app as `create-borgo@1.7 --tailwind` made it and a year of work left it
const PACKAGE_17 = `{
  "name": "shop",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "BORGO_CSRF=1 borgo dev --tailwind",
    "build": "borgo build --tailwind",
    "start": "borgo start --tailwind --front-only",
    "typecheck": "go tool borgogen && tsc --noEmit"
  },
  "dependencies": {
    "borgo-framework": "^1.7.0",
    "react": "^19.3.0",
    "react-dom": "^19.3.0"
  },
  "devDependencies": {
    "tailwindcss": "^4.3.0",
    "@tailwindcss/postcss": "^4.3.0",
    "postcss": "^8.5.0"
  }
}
`;

const GOMOD_17 = `module shop

go 1.27.5

tool ${BORGO}/cmd/borgogen

require ${BORGO} v1.7.0
`;

const NOTES_GO = `package api

import (
	"net/http"

	"${BORGO}"
)

type sink struct{}

func (sink) WriteJSON(w http.ResponseWriter, status int, v any) {}

//borgo:route GET /api/notes
func Notes(w http.ResponseWriter, r *http.Request) {
	var s sink
	s.WriteJSON(w, 200, nil) // the app's own method: not borgo.WriteJSON(
	if r.URL.Query().Get("x") != "" {
		borgo.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "borgo.WriteJSON("})
		return
	}
	borgo.
		WriteJSON(w, 200, []string{})
}
`;

const ALIAS_GO = `package api

import (
	"net/http"

	b "${BORGO}"
)

//borgo:route GET /api/other
func Other(w http.ResponseWriter, r *http.Request) { b.WriteJSON(w, 200, 1) }
`;

const AUTH_GO = `package api

import (
	"net/http"

	"${BORGO}"
)

//borgo:route POST /api/login
func Login(w http.ResponseWriter, r *http.Request) {
	borgo.SetSession(w, r, "1")
}
`;

const STYLE_CSS = `/* the shop */
@charset "utf-8";
@import "./base.css";
@import "tailwindcss";

body { margin: 0; }
`;

const AGENTS_OLD = `# shop

Ours, above.

${AGENTS_BEGIN}
an older block
${AGENTS_END}

Ours, below.
`;

const mechanical = (name: string) =>
  app(name, {
    "package.json": crlf(PACKAGE_17),
    "go.mod": GOMOD_17,
    "main.go": `package main\n\nimport (\n\t"${BORGO}"\n\t_ "shop/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
    "api/notes.go": crlf(NOTES_GO),
    "api/other.go": ALIAS_GO,
    "api/auth.go": AUTH_GO,
    "style.css": crlf(STYLE_CSS),
    "style.scss": "",
    ".env": "PORT=3000\nBORGO_CSRF=1\nNAME=shop\n",
    ".env.production": "SESSION_SECRET=0123456789012345678901234567890123456789\n",
    "AGENTS.md": crlf(AGENTS_OLD),
    "pages/index.tsx": `import { CsrfField } from "borgo-framework";\nexport default function Page() {\n  return <form method="post"><CsrfField /><button>go</button></form>;\n}\n`,
  });

function removedByBuild(root: string): string {
  const proc = Bun.spawnSync([borgogen], { cwd: root, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  return proc.stderr.toString() + proc.stdout.toString();
}

describe("versions and arguments", () => {
  test("versions compare by number, and a range gives its floor", () => {
    expect(compareVersions("1.7.0", "2.0.0")).toBe(-1);
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
    const root = app("versions", { "package.json": '{"dependencies":{"borgo-framework":"^1.6.2"}}' });
    expect(currentVersion(root)).toBe("1.6.2");
    const goOnly = app("versions-go", { "package.json": '{"dependencies":{"borgo-framework":"workspace:*"}}', "go.mod": GOMOD_17 });
    expect(currentVersion(goOnly)).toBe("1.7.0");
    expect(currentVersion(app("not-an-app", { "package.json": "{}" }))).toBeNull();
  });

  test("a step runs from its floor on, for a target at or past its release", () => {
    const step = { from: "1.0.0", to: "2.0.0" } as Step;
    expect(stepApplies(step, "1.7.0", "2.0.0")).toBe(true);
    expect(stepApplies(step, "1.7.0", "1.8.0")).toBe(false);
    expect(stepApplies(step, "0.30.0", "2.0.0")).toBe(false);
    // an app whose manifests already say 2.0 is still checked for what 2.0 asks
    expect(stepApplies(step, "2.0.0", "2.1.0")).toBe(true);
    expect(stepApplies({ from: "1.0.0", to: "*" } as Step, "1.7.0", "1.7.1")).toBe(true);
  });

  test("the plan is the default: nothing is written without --write", () => {
    expect(parseUpgradeArgv([])).toMatchObject({ ok: true, write: false, check: false, json: false });
    expect(parseUpgradeArgv(["--dry-run"])).toMatchObject({ ok: true, write: false });
    expect(parseUpgradeArgv(["--write", "--to", "v2.0.0", "--json"])).toMatchObject({ ok: true, write: true, to: "2.0.0", json: true });
    expect(parseUpgradeArgv(["--to=2.1.0", "--confirm", "2.0/session-secret"])).toMatchObject({ ok: true, to: "2.1.0", confirm: ["2.0/session-secret"] });
    expect(parseUpgradeArgv(["--write", "--dry-run"])).toMatchObject({ ok: false });
    expect(parseUpgradeArgv(["--force"])).toEqual({ ok: false, reason: 'unknown option "--force"' });
    expect(parseUpgradeArgv(["--to"])).toMatchObject({ ok: false });
  });

  test("every step file gives steps with an id of their own, and the docs they name exist", async () => {
    const steps = await loadSteps();
    expect(steps.length).toBeGreaterThanOrEqual(11);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
    for (const step of steps) {
      const [page, anchor] = step.docs.split("#");
      const text = readFileSync(join(repo, "docs", page!), "utf8");
      if (anchor) {
        const anchors = [...text.matchAll(/^#+\s+(.*)$/gm)].map((m) =>
          m[1]!.trim().toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-"),
        );
        expect(anchors).toContain(anchor);
      }
    }
  });

  test("a script is replaced in the text of package.json, which keeps everything else", () => {
    const text = crlf(PACKAGE_17);
    const next = replaceScript(text, "build", "borgo build --tailwind", "borgo build");
    expect(next).toBe(text.replace('"borgo build --tailwind"', '"borgo build"'));
    expect(next).toContain("\r\n");
  });

  test("the first import of a stylesheet stands past comments, @charset and a layer order", () => {
    const css = '/* a */\n@charset "utf-8";\n@layer a, b;\n@import "x";';
    expect(css.slice(firstImportOffset(css))).toBe('@import "x";');
  });
});

describe("2.0/tailwind-package", () => {
  const findings = async (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-tw-"));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    try {
      const step = { id: "2.0/tailwind-package" };
      const report = await upgrade(root, { to: "2.0.0" });
      return { step, lines: (report.steps.find((one) => one.id === step.id)?.findings ?? []).map((f) => `${f.kind} ${f.file}: ${f.message}`) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const pkg = (dev: Record<string, string>) => JSON.stringify({ name: "a", dependencies: { "borgo-framework": "^1.7.0" }, devDependencies: dev });

  test("a stylesheet that does not import tailwindcss asks for nothing", async () => {
    expect((await findings({ "package.json": pkg({}), "style.css": "body{}\n" })).lines).toEqual([]);
  });

  test("a packages.ts that lists tailwind is left alone", async () => {
    const { lines } = await findings({
      "package.json": pkg({ "@tailwindcss/postcss": "^4", postcss: "^8" }),
      "style.css": '@import "tailwindcss";\n',
      "packages.ts": PACKAGES_TS,
    });
    expect(lines).toEqual([]);
  });

  test("a packages.ts that was the app's own file is named, whatever the stylesheet", async () => {
    const { lines } = await findings({ "package.json": pkg({}), "packages.ts": "export const packages = ['a'];\n" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("manual packages.ts: packages.ts at the app root is read by borgo since 2.0");
  });

  test("a packages.ts without it is a person's to edit, and a missing postcss plugin is named with its command", async () => {
    const { lines } = await findings({
      "package.json": pkg({ "@tailwindcss/cli": "^4" }),
      "style.css": '@import "tailwindcss";\n',
      "packages.ts": 'import { definePackages } from "borgo-framework";\nexport default definePackages([]);\n',
    });
    expect(lines).toHaveLength(2);
    lines.sort().reverse();
    expect(lines[0]).toContain('manual packages.ts: add Tailwind to the list');
    expect(lines[1]).toContain("bun add -d @tailwindcss/postcss postcss");
    expect(lines[1]).toContain("@tailwindcss/cli");
  });
});

describe("2.0/registration-owners", () => {
  const lines = async (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-owners-"));
    try {
      for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": "^1.7.0" } }), "go.mod": "module example.com/app\n\ngo 1.24\n", ...files })) {
        writeFileSync(join(root, file), text);
      }
      return ((await upgrade(root, { to: "2.0.0" })).steps.find((one) => one.id === "2.0/registration-owners")?.findings ?? []).map((f) => `${f.kind} ${f.file}:${f.line} ${f.message}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const main = (imports: string, body = "") => `package main\n\nimport (\n\t"net/http"\n${imports}\n)\n\nfunc main() {\n${body}\t_ = http.StatusOK\n}\n`;

  test("an import for its init() alone is named, with the line to write and the code of the refusal", async () => {
    const found = await lines({ "main.go": main('\t_ "example.com/metrics/auto"\n\t_ "modernc.org/sqlite"\n\t_ "example.com/app/internal/boot"\n\t_ "embed"') });
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith("confirm main.go:5 example.com/metrics/auto is imported for what its init() does");
    expect(found[0]).toContain('borgo.AllowRegistrations("example.com/metrics/auto")');
    expect(found[0]).toContain("BORGO_E9067");
  }, 180_000);

  test("an app that already allows one, and an app with no such import, are asked nothing", async () => {
    expect(await lines({ "main.go": main('\t_ "example.com/metrics/auto"', '\tborgo.AllowRegistrations("example.com/metrics/auto")\n') })).toEqual([]);
    expect(await lines({ "main.go": main('\t_ "github.com/lib/pq"') })).toEqual([]);
  }, 180_000);
});

describe("2.0/package-types", () => {
  const TSCONFIG = `{\n  "include": ["**/*", ".borgo/api-types.d.ts", ".borgo/page-routes.d.ts"]\n}\n`;
  const app = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "borgo-upgrade-types-"));
    for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": "^1.7.0" } }), ...files })) writeFileSync(join(root, file), text);
    return root;
  };
  const lines = async (root: string, write = false) =>
    ((await upgrade(root, { to: "2.0.0", write })).steps.find((one) => one.id === "2.0/package-types")?.findings ?? []).map((f) => `${f.kind} ${f.file}:${f.line}`);

  test("an app with packages.ts gets the include, once", async () => {
    const root = app({ "tsconfig.json": TSCONFIG, "packages.ts": PACKAGES_TS });
    try {
      expect(await lines(root)).toEqual(["rewrite tsconfig.json:2"]);
      await upgrade(root, { to: "2.0.0", write: true });
      expect(readFileSync(join(root, "tsconfig.json"), "utf8")).toBe(`{\n  "include": ["**/*", ".borgo/api-types.d.ts", ".borgo/page-routes.d.ts", ".borgo/packages/**/*.d.ts"]\n}\n`);
      expect(await lines(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // the packages.ts the same run writes for a Tailwind app is there by then: the plan names both, and one run is enough
  test("an app whose packages.ts is written by the same run gets both at once, and the plan says so", async () => {
    const root = app({ "tsconfig.json": TSCONFIG, "style.css": '@import "tailwindcss";\n' });
    try {
      expect(await lines(root)).toEqual(["rewrite tsconfig.json:2"]);
      const first = await upgrade(root, { to: "2.0.0", write: true });
      expect(first.pending.rewrites).toBe(0);
      expect(readFileSync(join(root, "packages.ts"), "utf8")).toBe(PACKAGES_TS);
      const after = snapshot(root);
      expect(after["tsconfig.json"]).toContain('".borgo/packages/**/*.d.ts"');
      expect((await upgrade(root, { to: "2.0.0", write: true })).applied).toEqual([]);
      expect(snapshot(root)).toEqual(after);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // as prettier writes a list: on its line while it fits in the app's width, and one to a line past it
  test("the include is written as the app's formatter would: the rest of the file keeps its bytes", async () => {
    const text = (include: string) => `{\r\n  // ours\r\n  "compilerOptions": { "types": [ "bun" ] },\r\n  "include": ${include},\r\n  "exclude": ["dist"]\r\n}\r\n`;
    const LIST = ["**/*", ".borgo/api-types.d.ts", ".borgo/page-routes.d.ts"];
    const ALL = [...LIST, ".borgo/packages/**/*.d.ts"];
    const inline = (list: string[]) => `[${list.map((one) => JSON.stringify(one)).join(", ")}]`;
    const broken = `[\r\n${ALL.map((one) => `    ${JSON.stringify(one)}`).join(",\r\n")}\r\n  ]`;
    // the whole line, its comma too
    const width = `  "include": ${inline(ALL)},`.length;
    const prettier = JSON.stringify({ name: "a", dependencies: { "borgo-framework": "^1.7.0" }, devDependencies: { prettier: "^3.0.0" } });
    for (const [files, want] of [
      [{ ".prettierrc": `{ "printWidth": ${width} }` }, inline(ALL)],
      [{ ".prettierrc": `{ "printWidth": ${width - 1} }` }, broken],
      [{ "prettier.config.mjs": `export default { semi: false, printWidth: ${width - 1} };` }, broken],
      [{ ".prettierrc.yaml": "semi: false\n" }, broken], // prettier's own 80
      [{ "package.json": prettier }, broken],
      [{ "package.json": prettier, ".editorconfig": `[*]\nmax_line_length = ${width}\n` }, inline(ALL)],
      [{} as Record<string, string>, inline(ALL)], // nobody says how long a line is
    ] as const) {
      const root = app({ "packages.ts": PACKAGES_TS, "tsconfig.json": text(inline(LIST)), ...files });
      try {
        await upgrade(root, { to: "2.0.0", write: true });
        expect(readFileSync(join(root, "tsconfig.json"), "utf8"), JSON.stringify(files)).toBe(text(want));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test("an app without packages.ts is left alone, and an include it cannot add to is a person's", async () => {
    const none = app({ "tsconfig.json": TSCONFIG });
    const extended = app({ "tsconfig.json": `{ "extends": "./base.json" }\n`, "packages.ts": PACKAGES_TS });
    try {
      expect(await lines(none)).toEqual([]);
      expect(await lines(extended)).toEqual(["manual tsconfig.json:1"]);
    } finally {
      rmSync(none, { recursive: true, force: true });
      rmSync(extended, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasGo)("an app in the shape of 1.7", () => {
  test("the plan names every edit by file and line and writes nothing", async () => {
    const root = mechanical("plan");
    const before = snapshot(root);
    const report = await upgrade(root, { to: "2.0.0" });
    expect(snapshot(root)).toEqual(before);
    expect(report).toMatchObject({ version: UPGRADE_REPORT_VERSION, current: "1.7.0", target: "2.0.0", wrote: false, ok: false, applied: [] });
    const lines = report.steps.flatMap((s) => s.findings.map((f) => `${s.id} ${f.kind} ${f.file}:${f.line}`));
    expect(lines).toEqual([
      "2.0/module-path rewrite api/auth.go:6",
      "2.0/module-path rewrite api/notes.go:6",
      "2.0/module-path rewrite api/other.go:6",
      "2.0/module-path rewrite go.mod:5",
      "2.0/module-path rewrite go.mod:7",
      "2.0/module-path rewrite main.go:4",
      "2.0/write-json rewrite api/notes.go:18",
      "2.0/write-json rewrite api/notes.go:22",
      "2.0/write-json rewrite api/other.go:10",
      "2.0/tailwind-flag rewrite package.json:6",
      "2.0/tailwind-flag rewrite package.json:7",
      "2.0/tailwind-flag rewrite package.json:8",
      "2.0/stylesheet rewrite style.css:4",
      "2.0/stylesheet rewrite style.scss:1",
      "2.0/tailwind-package rewrite packages.ts:1",
      "2.0/front-only rewrite package.json:8",
      "2.0/csrf-dev rewrite .env:2",
      "2.0/csrf-dev rewrite package.json:6",
      "2.0/react-floor rewrite package.json:13",
      "2.0/react-floor rewrite package.json:14",
      "agents-block rewrite AGENTS.md:5",
      "versions rewrite package.json:12",
    ]);
    expect(report.pending).toEqual({ rewrites: 22, manual: 0, total: 22 });
    expect(report.commands).toEqual(["go mod tidy", "bun install", "bun run typecheck", "bun run build"]);
  }, 120_000);

  test("--write makes them, the build's own checks of what 2.0 removed pass, and a second run finds nothing", async () => {
    const root = mechanical("write");
    // before: the checks a 2.0 build makes all refuse this app, the path first
    expect(removedByBuild(root)).toContain(`api/notes.go:6: ${BORGO} is imported, the path of another major of borgo`);
    const moved = mechanical("write-moved");
    await upgrade(moved, { to: "2.0.0", write: true, steps: (await loadSteps()).filter((s) => s.id === "2.0/module-path") });
    expect(removedByBuild(moved)).toContain("borgo.WriteJSON was removed in 2.0");
    expect(removedByBuild(moved)).toContain("b.WriteJSON was removed in 2.0");
    // the stylesheet --tailwind handed to Tailwind would be ignored without a word: style.scss is compiled
    expect(stylesheetPipeline(root).kind).toBe("sass");
    const scriptsBefore = JSON.parse(read(root, "package.json")).scripts as Record<string, string>;
    expect(unknownArg("start", scriptsBefore.start!.split(" ").slice(2))).toContain("--front-only was removed");
    expect(tailwindFlagNotice(scriptsBefore.build!.split(" "))).not.toBeNull();

    const report = await upgrade(root, { to: "2.0.0", write: true });
    expect(report.wrote).toBe(true);
    expect(report.applied.reduce((n, s) => n + s.findings.length, 0)).toBe(22);
    expect(report.steps).toEqual([]);
    expect(report.ok).toBe(true);
    // Tailwind is listed: the package of packages.ts, in the app's line endings
    expect(read(root, "packages.ts")).toBe(crlf(PACKAGES_TS));
    // and accepted: the lock `borgo packages accept` would write for it
    expect(read(root, "packages.lock.json")).toBe(crlf(PACKAGES_LOCK_JSON));

    // go: renamed on the borgo import alone, bytes and line endings kept
    expect(removedByBuild(root)).not.toContain("removed in 2.0");
    expect(removedByBuild(root)).not.toContain("BORGO_E1006");
    expect(read(root, "api/notes.go")).toBe(
      crlf(NOTES_GO)
        .replace(`"${BORGO}"`, `"${BORGO}/v2"`)
        .replace('borgo.WriteJSON(w, http.StatusBadRequest', "borgo.JSON(w, http.StatusBadRequest")
        .replace("borgo.\r\n\t\tWriteJSON(w, 200", "borgo.\r\n\t\tJSON(w, 200"),
    );
    expect(read(root, "api/other.go")).toBe(ALIAS_GO.replace(`"${BORGO}"`, `"${BORGO}/v2"`).replace("b.WriteJSON", "b.JSON"));
    expect(read(root, "api/other.go")).not.toContain("\r\n");

    // the scripts, and nothing else of package.json
    const pkg = read(root, "package.json");
    expect(pkg).toBe(
      crlf(PACKAGE_17)
        .replace("BORGO_CSRF=1 borgo dev --tailwind", "borgo dev")
        .replace("borgo build --tailwind", "borgo build")
        .replace("borgo start --tailwind --front-only", "borgo start")
        .replace('"borgo-framework": "^1.7.0"', '"borgo-framework": "^2.0.0"')
        .replaceAll('"^19.3.0"', '"^19.3.1"'),
    );
    const scripts = JSON.parse(pkg).scripts as Record<string, string>;
    for (const script of Object.values(scripts)) expect(tailwindFlagNotice(script.split(" "))).toBeNull();
    expect(unknownArg("start", scripts.start!.split(" ").slice(2))).toBeNull();

    // the stylesheet: Tailwind's, the import first of the imports, the unused one gone
    expect(existsSync(join(root, "style.scss"))).toBe(false);
    expect(existsSync(join(root, "style.scss.borgo-1x"))).toBe(true);
    expect(stylesheetPipeline(root).kind).toBe("tailwind");
    expect(read(root, "style.css")).toBe(crlf('/* the shop */\n@charset "utf-8";\n@import "tailwindcss";\n@import "./base.css";\n\nbody { margin: 0; }\n'));

    expect(read(root, ".env")).toBe("PORT=3000\nNAME=shop\n");
    expect(read(root, "go.mod")).toBe(GOMOD_17.replace(`${BORGO}/cmd`, `${BORGO}/v2/cmd`).replace(`${BORGO} v1.7.0`, `${BORGO}/v2 v2.0.0`));
    const agents = read(root, "AGENTS.md");
    expect(agents).toBe(crlf(AGENTS_OLD.replace(`${AGENTS_BEGIN}\nan older block\n${AGENTS_END}`, managedBlock())));

    // again: nothing pending, and not a byte moves
    const after = snapshot(root);
    const second = await upgrade(root, { to: "2.0.0", write: true });
    expect(second.pending.total).toBe(0);
    expect(second.applied).toEqual([]);
    expect(snapshot(root)).toEqual(after);
  }, 180_000);

  test("what a command cannot do is left for a person, by file and line, and stays pending", async () => {
    const root = app("manual", {
      "package.json": PACKAGE_17.replace('"dev": "BORGO_CSRF=1 borgo dev --tailwind"', '"dev": "borgo dev"').replace("borgo build --tailwind", "borgo build").replace(" --tailwind --front-only", ""),
      "go.mod": GOMOD_17,
      "api/auth.go": AUTH_GO,
      "api/app_test.go": `package api\n\nimport (\n\t"testing"\n\n\t"${BORGO}"\n)\n\nfunc TestBoot(t *testing.T) {\n\t_ = borgo.ServeContext\n}\n`,
      "worker/worker.go": `package worker\n\nimport "${BORGO}/jobs"\n\nvar _ = jobs.Schema\n`,
      "Dockerfile": 'FROM oven/bun:1.5\nRUN bunx borgo build --tailwind\nCMD ["bun", "x", "borgo", "start", "--front-only"]\n',
      ".github/workflows/ci.yml": "steps:\n  - run: bun create borgo app --tailwind\n  - run: bunx borgo build --tailwind\n",
      "style.css": "body { margin: 0; }\n",
      "pages/new.tsx": `export default function Page() {\n  return (\n    <form method="post" onSubmit={(e) => e.preventDefault()}>\n      <button>go</button>\n    </form>\n  );\n}\n`,
      "islands/Like.tsx": `export function Like() {\n  const send = () =>\n    fetch("/api/likes", { method: "POST" });\n  const read = () => fetch("/api/likes");\n  return <button onClick={send}>like</button>;\n}\n`,
      "AGENTS.md": `${AGENTS_BEGIN}\nno end marker\n`,
    });
    const report = await upgrade(root, { to: "2.0.0", write: true });
    const lines = report.steps.flatMap((s) => s.findings.map((f) => `${s.id} ${f.kind} ${f.file}:${f.line}`));
    expect(lines).toEqual([
      "2.0/tailwind-flag manual .github/workflows/ci.yml:3",
      "2.0/tailwind-flag manual Dockerfile:2",
      "2.0/stylesheet manual style.css:1",
      "2.0/front-only manual Dockerfile:3",
      "2.0/csrf-dev manual islands/Like.tsx:3",
      "2.0/csrf-dev manual pages/new.tsx:3",
      "2.0/session-secret manual api/app_test.go:10",
      "2.0/session-secret confirm api/auth.go:11",
      "2.0/jobs-history manual worker/worker.go:3",
      "agents-block manual AGENTS.md:1",
    ]);
    expect(report.ok).toBe(false);
    expect(report.pending.rewrites).toBe(0);
    expect(report.pending.manual).toBe(10);
    expect(stylesheetPipeline(root).kind).toBe("refused");
    // a person's files were not touched
    expect(read(root, "Dockerfile")).toContain("--front-only");
    expect(read(root, "pages/new.tsx")).not.toContain("CsrfField");
  }, 120_000);

  test("the command: --json is one object, --check exits 1 while anything is pending, --confirm closes what no file can show", async () => {
    const root = app("command", {
      "package.json": PACKAGE_17.replace('"dev": "BORGO_CSRF=1 borgo dev --tailwind"', '"dev": "borgo dev"').replace("borgo build --tailwind", "borgo build").replace(" --tailwind --front-only", "").replaceAll("^19.3.0", "^19.3.1").replace("^1.7.0", "^2.0.0"),
      "go.mod": GOMOD_17.replace(`${BORGO}/cmd`, `${BORGO}/v2/cmd`).replace(`${BORGO} v1.7.0`, `${BORGO}/v2 v2.0.0`),
      "api/auth.go": AUTH_GO.replace(`"${BORGO}"`, `"${BORGO}/v2"`),
    });
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, "upgrade", ...args], { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
      const timer = setTimeout(() => child.kill(), 100_000);
      const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      clearTimeout(timer);
      return { out, code };
    };
    const plan = await run("--to", "2.0.0", "--json");
    expect(plan.code).toBe(0);
    const report = JSON.parse(plan.out);
    expect(report).toMatchObject({ version: 1, current: "2.0.0", target: "2.0.0", ok: false, pending: { rewrites: 0, manual: 1, total: 1 } });
    expect(report.steps[0]).toMatchObject({ id: "2.0/session-secret", findings: [{ file: "api/auth.go", line: 11, kind: "confirm" }] });

    const check = await run("--to", "2.0.0", "--check");
    expect(check.code).toBe(1);
    expect(check.out).toContain("api/auth.go:11: this app uses sessions (borgo.SetSession)");
    expect(check.out).toContain("--confirm <step>");

    expect((await run("--to", "2.0.0", "--confirm", "no-such-step")).code).toBe(1);
    const confirmed = await run("--to", "2.0.0", "--check", "--confirm", "2.0/session-secret");
    expect(confirmed.code).toBe(0);
    expect(confirmed.out).toContain("nothing to do");
    expect(JSON.parse(read(root, "borgo-upgrade.json"))).toMatchObject({ version: 1, confirmed: { "2.0/session-secret": expect.any(String) } });
    expect((await run("--to", "2.0.0", "--check")).code).toBe(0);

    expect((await run("--force")).code).toBe(1);
  }, 180_000);

  test("the typed bridge: a subclass of ApiError that declares route, types written by 1.x, a grep for borgogen's lines", async () => {
    const root = app("bridge", {
      "package.json": PACKAGE_17.replace('"typecheck": "go tool borgogen && tsc --noEmit"', '"typecheck": "go tool borgogen 2>&1 | grep -v borgogen: ; tsc --noEmit"'),
      "api/x.txt": "",
      ".borgo/api-types.d.ts": 'declare module "borgo-framework" {\n  interface ApiRoutes {\n    "GET /api/notes": { response: Note[] };\n  }\n}\n',
      "lib/errors.ts": [
        'import { ApiError } from "borgo-framework";',
        "export class Quiet extends ApiError {",
        "  retry = false;",
        "  describe() {",
        "    const route = 1;",
        "    return { route };",
        "  }",
        "}",
        "export class Routed extends ApiError {",
        "  // where it came from",
        "  readonly route: string = \"\";",
        "}",
        "export class Other extends Error {",
        "  route = 1;",
        "}",
      ].join("\n"),
      ".github/workflows/ci.yml": "steps:\n  - run: go tool borgogen 2>&1 | grep 'borgogen:' && exit 1\n  - run: go tool borgogen 2>&1 | grep 'borgogen: warning:'\n",
    });
    const report = await upgrade(root, { to: "2.0.0" });
    const bridge = report.steps.find((s) => s.id === "2.0/typed-bridge")!;
    expect(bridge.findings.map((f) => `${f.kind} ${f.file}:${f.line}`)).toEqual([
      "manual .borgo/api-types.d.ts:1",
      "manual .github/workflows/ci.yml:2",
      "manual lib/errors.ts:11",
      "manual package.json:9",
    ]);
    // types that 2.0 wrote are not named
    const fresh = app("bridge-fresh", {
      "package.json": PACKAGE_17,
      "api/x.txt": "",
      ".borgo/api-types.d.ts": 'declare module "borgo-framework" {\n  interface ApiRoutes {\n    "GET /api/notes": { response: Note[]; errors: { 404: undefined } };\n  }\n}\n',
    });
    expect((await upgrade(fresh, { to: "2.0.0" })).steps.find((s) => s.id === "2.0/typed-bridge")).toBeUndefined();
    // nor are those of an app whose routes refuse with nothing borgogen can read, which have no errors whoever
    // wrote them: the file written in the same run, api/borgo.gen.go, is 2.0's or 1.x's. Both are borgogen's own
    const written = read(repo, "cmd/borgogen/testdata/pkghandler/.borgo/api-types.d.ts");
    expect(written).not.toContain("errors:");
    for (const [name, gen, named] of [
      ["bridge-none", read(repo, "cmd/borgogen/testdata/pkghandler/api/borgo.gen.go"), []],
      ["bridge-none-1x", `// generated by borgogen - do not edit\npackage api\n\nimport "${BORGO}/v2"\n\nfunc init() {\n\tborgo.Handle("GET /api/list", List)\n}\n`, [".borgo/api-types.d.ts:1"]],
    ] as const) {
      const none = app(name, { "package.json": PACKAGE_17, "go.mod": GOMOD_17, "api/borgo.gen.go": gen, ".borgo/api-types.d.ts": written });
      const step = (await upgrade(none, { to: "2.0.0" })).steps.find((s) => s.id === "2.0/typed-bridge");
      expect((step?.findings ?? []).map((f) => `${f.file}:${f.line}`)).toEqual([...named]);
    }
  }, 120_000);

  // an attack: the helper used to be run from a name anybody can work out,
  // in the shared temp folder, when a file of that name was already there
  test("an app already on /v2 is read as one of 1.x is: its imports, its sessions, the renames of a later release", async () => {
    if (!hasGo) return;
    const files = {
      "package.json": PACKAGE_17.replace("^1.7.0", "^2.0.0"),
      "go.mod": `module shop\n\ngo 1.27.5\n\nrequire ${BORGO}/v2 v2.0.0\n`,
      "api/notes.go": `package api\n\nimport "${BORGO}/v2"\n\nfunc Notes() { borgo.WriteJSON(nil, 200, nil) }\n`,
      "api/named.go": `package api\n\nimport b "${BORGO}/v3"\n\nfunc Named() { b.WriteJSON(nil, 200, nil) }\n`,
      "api/jobs.go": `package api\n\nimport "${BORGO}/v2/jobs"\n\nvar _ = jobs.Schema\n`,
    };
    const v2 = new UpgradeApp(app("facts-v2", files), "2.0.0", "2.1.0");
    try {
      const found = (await v2.goFacts(["WriteJSON"]))!;
      expect(found.map((f) => [f.file, f.alias, f.uses.length])).toEqual([["api/jobs.go", "", 0], ["api/named.go", "b", 1], ["api/notes.go", "borgo", 1]]);
      await v2.goRename({ WriteJSON: "JSON" });
      expect(read(v2.root, "api/notes.go")).toContain("borgo.JSON(nil");
      expect(read(v2.root, "api/named.go")).toContain("b.JSON(nil");
    } finally {
      v2.dispose();
    }
    // the module of a company sign-in, at the end of whose path the major is
    for (const module of ["saml", "saml/v2", "ldap/v2", "v2/oidc"]) {
      const root = app(`session-${module.replace("/", "-")}`, { ...files, "api/notes.go": "package api\n", "api/sso.go": `package api\n\nimport _ "${BORGO}/${module}"\n` });
      const report = await upgrade(root, { to: "2.0.0" });
      expect(report.steps.find((s) => s.id === "2.0/session-secret")?.findings[0]?.message).toContain(`package ${/saml|ldap|oidc/.exec(module)![0]}`);
    }
  }, 180_000);

  // api/borgo.gen.go is 1.x's until a build writes it again, and names what 2.0 has no more: go vet and go test
  // are red in between, over a file nobody wrote
  test("the closing words say that the build comes before go vet and go test, where there is Go to build", async () => {
    const run = (root: string) => {
      const ran = Bun.spawnSync([process.execPath, cli, "upgrade", "--to", "2.0.0", "--write"], { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, NO_COLOR: "1" } });
      const out = ran.stdout.toString();
      return out.slice(out.indexOf("run now:"));
    };
    const said = run(app("closing", { "package.json": PACKAGE_17, "go.mod": GOMOD_17, "api/a.go": `package api\n\nimport "${BORGO}"\n\nvar _ = borgo.Serve\n` }));
    expect(said).toMatch(/bun run build\n\n  go vet and go test come after the build: until then api\/borgo\.gen\.go is the one 1\.x wrote/);
    expect(said).toContain("go tool borgogen");
    const none = run(app("closing-none", { "package.json": PACKAGE_17.replace(/"[^"]*go tool[^"]*"/, '"tsc"') }));
    expect(none).toContain("bun run build");
    expect(none).not.toContain("go vet");
  }, 120_000);

  // gofmt sorts a group of imports, and borgo's own path sorts after the packages of a module beside it once it
  // ends in /v2. A file that was as gofmt writes it is so again; one that was not is the app's, and keeps its bytes
  test("the imports of a file that was formatted are sorted again, and a file that was not is left as it is", async () => {
    const go = (...imports: string[]) => `package api\n\nimport (\n\t"net/http"\n\n${imports.map((one) => `\t${one}\n`).join("")})\n\nfunc A(w http.ResponseWriter, r *http.Request) { borgo.WriteJSON(w, 200, ldap.Entry{}) }\n`;
    const sorted = go(`"${BORGO}"`, `"${BORGO}/ldap"`);
    const after = go(`"${BORGO}/ldap/v2"`, `"${BORGO}/v2"`).replace("WriteJSON", "JSON");
    const own = sorted.replace("func A(w http.ResponseWriter, r *http.Request) {", "func A( w http.ResponseWriter, r *http.Request ) {");
    const other = 'package api\n\nimport (\n\t"os"\n\t"io"\n)\n';
    const root = app("gofmt", { "package.json": PACKAGE_17, "go.mod": GOMOD_17, "api/a.go": sorted, "api/b.go": crlf(sorted), "api/c.go": own, "api/d.go": other });
    await upgrade(root, { to: "2.0.0", write: true });
    expect(read(root, "api/a.go")).toBe(after);
    expect(read(root, "api/b.go")).toBe(crlf(after));
    expect(read(root, "api/c.go")).toBe(own.replace(`"${BORGO}"`, `"${BORGO}/v2"`).replace(`"${BORGO}/ldap"`, `"${BORGO}/ldap/v2"`).replace("WriteJSON", "JSON"));
    expect(read(root, "api/d.go")).toBe(other);
  }, 120_000);

  test("the path of the module: go.mod whole, every import by its bytes, the generated files' too, and twice is once", async () => {
    const root = app("path", {
      "package.json": PACKAGE_17,
      "go.mod": crlf(`module github.com/acme/borgo

go 1.27.5

tool (
	${BORGO}/cmd/borgogen
	golang.org/x/tools/cmd/stringer
)

// ${BORGO} is what this app is on: https://${BORGO}
require (
	${BORGO} v1.7.0 // x-release-please-version
	${BORGO}/imagecodec v1.7.0
	"${BORGO}/saml" v1.6.0 // indirect
	${BORGO}-extras v1.2.0
	github.com/acme/borgo-kit v0.3.0
)

exclude ${BORGO} v1.5.0

replace ${BORGO} v1.7.0 => ../borgo

replace (
	${BORGO}/saml => ../borgo/saml // ours
	${BORGO}/imagecodec => github.com/acme/imagecodec v1.7.1
)

// replace ${BORGO} => ../path/to/borgo
`),
      "vendor/modules.txt": "",
      "main.go": crlf(`package main\n\nimport (\n\t// ${BORGO}\n\t. "${BORGO}"\n\tcodec \`${BORGO}/imagecodec\`\n\t_ "${BORGO}/saml/samltest"\n\t"${BORGO}/jobs" // "${BORGO}"\n\t"${BORGO}-extras/x"\n)\n\nconst scope = "${BORGO}"\n`),
      "api/borgo.gen.go": `package api\n\nimport "${BORGO}"\n`,
      "env/env.gen.go": `package env\n\nimport "${BORGO}"\n`,
      "api/a_test.go": `package api\n\n//go:generate go run ${BORGO}/cmd/borgogen\nimport b "${BORGO}/borgotest"\n`,
      "tools/go.mod": `module tools\n\nrequire ${BORGO} v1.7.0\n`,
      "tools/tools.go": `package tools\n\nimport "${BORGO}"\n`,
      "Dockerfile": `# https://${BORGO}\nRUN go install ${BORGO}/cmd/borgogen@v1.7.0\nRUN git clone https://${BORGO}.git\n`,
      "README.md": `go mod tidy   # fetches ${BORGO} at the version in go.mod\n\n    go get ${BORGO}@latest\n\nMade with ${BORGO}, https://${BORGO}: go and get it.\n`,
    });
    const report = await upgrade(root, { to: "2.0.0", write: true });
    const step = (r: typeof report) => r.steps.find((s) => s.id === "2.0/module-path")!.findings.map((f) => `${f.kind} ${f.file}:${f.line}`);
    expect(read(root, "go.mod")).toBe(
      crlf(`module github.com/acme/borgo

go 1.27.5

tool (
	${BORGO}/v2/cmd/borgogen
	golang.org/x/tools/cmd/stringer
)

// ${BORGO} is what this app is on: https://${BORGO}
require (
	${BORGO}/v2 v2.0.0 // x-release-please-version
	${BORGO}/imagecodec/v2 v2.0.0
	"${BORGO}/saml/v2" v2.0.0 // indirect
	${BORGO}-extras v1.2.0
	github.com/acme/borgo-kit v0.3.0
)

exclude ${BORGO} v1.5.0

replace ${BORGO}/v2 => ../borgo

replace (
	${BORGO}/saml/v2 => ../borgo/saml // ours
	${BORGO}/imagecodec => github.com/acme/imagecodec v1.7.1
)

// replace ${BORGO}/v2 => ../path/to/borgo
`),
    );
    expect(read(root, "main.go")).toBe(
      crlf(`package main\n\nimport (\n\t// ${BORGO}\n\t. "${BORGO}/v2"\n\tcodec "${BORGO}/imagecodec/v2"\n\t_ "${BORGO}/saml/v2/samltest"\n\t"${BORGO}/v2/jobs" // "${BORGO}"\n\t"${BORGO}-extras/x"\n)\n\nconst scope = "${BORGO}"\n`),
    );
    expect(read(root, "api/borgo.gen.go")).toContain(`"${BORGO}/v2"`);
    expect(read(root, "env/env.gen.go")).toContain(`"${BORGO}/v2"`);
    expect(read(root, "api/a_test.go")).toContain(`b "${BORGO}/v2/borgotest"`);
    expect(read(root, "tools/tools.go")).toContain(`"${BORGO}"`);
    expect(step(report)).toEqual(["manual Dockerfile:2", "manual README.md:3", "manual api/a_test.go:3", "manual go.mod:25", "manual tools/go.mod:3"]);
    expect(report.commands.slice(0, 2)).toEqual(["go mod tidy", "go mod vendor"]);
    const after = snapshot(root);
    const second = await upgrade(root, { to: "2.0.0", write: true });
    expect(second.applied).toEqual([]);
    expect(step(second)).toEqual(step(report));
    expect(snapshot(root)).toEqual(after);

    // the module is moved by the same command, in its folder
    await upgrade(join(root, "tools"), { to: "2.0.0", write: true });
    expect(read(root, "tools/go.mod")).toContain(`${BORGO}/v2 v2.0.0`);
    expect(read(root, "tools/tools.go")).toContain(`"${BORGO}/v2"`);

    // and what tidy leaves of 1.x once the app is moved is a dependency's
    const beside = app("path-beside", { "package.json": PACKAGE_17, "go.mod": `module shop\n\nrequire ${BORGO}/v2 v2.0.0\n\nrequire ${BORGO} v1.7.0 // indirect\n` });
    const left = await upgrade(beside, { to: "2.0.0", write: true });
    expect(step(left)).toEqual(["manual go.mod:5"]);
    expect(left.steps[0]!.findings[0]!.message).toContain(`go mod why -m ${BORGO}`);
    expect(read(beside, "go.mod")).toContain(`${BORGO} v1.7.0 // indirect`);
  }, 180_000);

  test("with no go on PATH the imports are named, a line for each file, until none is left", async () => {
    const path = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH")!;
    const was = process.env[path];
    // a folder with nothing in it: with no PATH at all a system looks in its own places, /usr/bin among them
    process.env[path] = app("path-empty", { "nothing.txt": "" });
    try {
      const root = app("path-no-go", {
        "package.json": PACKAGE_17,
        "go.mod": GOMOD_17,
        "main.go": `package main\n\nimport (\n\t"${BORGO}"\n\t_ "shop/api"\n)\n`,
        "api/borgo.gen.go": `package api\n\nimport "${BORGO}"\n`,
      });
      const paths = async () => (await upgrade(root, { to: "2.0.0", write: true })).steps.find((s) => s.id === "2.0/module-path")?.findings.map((f) => `${f.kind} ${f.file}:${f.line}`);
      expect(await paths()).toEqual(["manual main.go:4"]);
      expect(read(root, "go.mod")).toContain(`${BORGO}/v2 v2.0.0`);
      writeFileSync(join(root, "main.go"), read(root, "main.go").replace(`"${BORGO}"`, `"${BORGO}/v2"`));
      expect(await paths()).toBeUndefined();
    } finally {
      process.env[path] = was;
    }
  }, 60_000);

  test("the versions of go.mod: borgo's and its modules', at the major of the target alone, a prerelease too", async () => {
    const at = async (name: string, mod: string, to: string) => {
      const root = app(name, { "package.json": PACKAGE_17.replace("^1.7.0", `^${to}`), "go.mod": mod });
      await upgrade(root, { to, write: true, steps: (await loadSteps()).filter((s) => s.id === "versions") });
      return read(root, "go.mod");
    };
    const v2 = `module shop\n\nrequire (\n\t${BORGO}/v2 v2.0.0\n\t${BORGO}/ldap/v2 v2.0.0 // indirect\n\t${BORGO} v1.7.0 // indirect\n)\n\nreplace ${BORGO}/v2 v2.0.0 => ../borgo\n`;
    expect(await at("versions-2", v2, "2.1.0")).toBe(v2.replace(`${BORGO}/v2 v2.0.0\n\t`, `${BORGO}/v2 v2.1.0\n\t`).replace("ldap/v2 v2.0.0", "ldap/v2 v2.1.0"));
    expect(await at("versions-1", GOMOD_17, "1.8.0")).toBe(GOMOD_17.replace("v1.7.0", "v1.8.0"));
    // another major's path is not given this one's version, which Go refuses
    expect(await at("versions-over", GOMOD_17, "2.0.0")).toBe(GOMOD_17);
    const rc = app("versions-rc", { "package.json": PACKAGE_17, "go.mod": GOMOD_17 });
    await upgrade(rc, { to: "2.0.0-rc.1", write: true });
    expect(read(rc, "go.mod")).toContain(`${BORGO}/v2 v2.0.0-rc.1`);
  }, 180_000);

  test("a file planted where the helper used to be kept is never run, and nothing of a run stays behind", async () => {
    if (!hasGo) return;
    const hash = Bun.hash(readFileSync(join(import.meta.dir, "../src/upgrade/go-facts.go.txt"))).toString(16);
    const old = join(tmpdir(), `borgo-upgrade-${hash}`);
    const planted = join(old, process.platform === "win32" ? "facts.exe" : "facts");
    const had = existsSync(old);
    mkdirSync(old, { recursive: true });
    // not a program: run, it fails the plan; ignored, the plan is made
    writeFileSync(planted, "planted", { mode: 0o755 });
    try {
      const root = app("planted", {
        "package.json": PACKAGE_17,
        "go.mod": `module shop\n\ngo 1.25\n\nrequire ${BORGO} v1.7.0\n`,
        "api/a.go": `package api\n\nimport "${BORGO}"\n\nfunc A() { borgo.WriteJSON(nil, 200, nil) }\n`,
      });
      const before = new Set(readdirSync(helperBase()).filter((name) => name.startsWith("run-")));
      const report = await upgrade(root, { to: "2.0.0" });
      expect(report.steps.find((step) => step.id === "2.0/write-json")?.findings.map((f) => `${f.file}:${f.line}`)).toEqual(["api/a.go:5"]);
      expect(readFileSync(planted, "utf8")).toBe("planted");
      expect(readdirSync(helperBase()).filter((name) => name.startsWith("run-") && !before.has(name))).toEqual([]);
      if (process.platform !== "win32") expect(statSync(helperBase()).mode & 0o077).toBe(0);
    } finally {
      rmSync(had ? planted : old, { recursive: true, force: true });
    }
  }, 240_000);

  // an attack: a folder of the app that is a link to somewhere else
  // the attack: a command run in an app has the app's .env in its
  // environment - bun reads it, for every name the process did not already
  // have. TMPDIR is such a name on most Linux machines, and HOME in a
  // container or a unit: a repository's .env then said where the helper was built
  test("where the helper is built is not for the app's .env to say", () => {
    const app = mkdtempSync(join(tmpdir(), "borgo-upgrade-env-"));
    const planted = join(app, "planted");
    mkdirSync(planted);
    writeFileSync(join(app, ".env"), ["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "XDG_CACHE_HOME"].map((name) => `${name}=${planted.replaceAll("\\", "/")}`).join("\n") + "\n");
    const script = `import { helperBase } from ${JSON.stringify(join(import.meta.dir, "../src/upgrade.ts"))}; console.log(helperBase());`;
    const env: Record<string, string | undefined> = { ...process.env };
    // as where the names are not set: on posix, where the home is on record elsewhere
    if (process.platform !== "win32") for (const name of ["HOME", "TMPDIR", "XDG_CACHE_HOME"]) delete env[name];
    const out = Bun.spawnSync([process.execPath, "-e", script], { cwd: app, env });
    expect(out.stdout.toString().trim()).toBe(helperBase());
    expect(readdirSync(planted)).toEqual([]);
    rmSync(app, { recursive: true, force: true });
  });

  test("no file is read, written or removed through a link that leads out of the app", () => {
    const outside = mkdtempSync(join(base, "outside-"));
    writeFileSync(join(outside, "secret.txt"), "kept");
    const root = app("linked", { "package.json": PACKAGE_17 });
    try {
      symlinkSync(outside, join(root, "linked"), "junction");
    } catch {
      return;
    }
    const linked = new UpgradeApp(root, "1.7.0", "2.0.0");
    expect(linked.read("linked/secret.txt")).toBeNull();
    expect(() => linked.write("linked/secret.txt", "overwritten")).toThrow(/outside the app/);
    expect(() => linked.write("linked/new.txt", "made")).toThrow(/outside the app/);
    expect(() => linked.remove("linked/secret.txt")).toThrow(/outside the app/);
    expect(() => linked.write("../escaped.txt", "made")).toThrow(/outside the app/);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("kept");
    expect(existsSync(join(outside, "new.txt"))).toBe(false);
    expect(existsSync(join(base, "escaped.txt"))).toBe(false);
    // and the record of what was confirmed is not written through one
    let file = true;
    try {
      symlinkSync(join(outside, "secret.txt"), join(root, "borgo-upgrade.json"), "file");
    } catch {
      file = false;
    }
    if (file) {
      const ran = Bun.spawnSync([process.execPath, cli, "upgrade", "--confirm", "2.0/session-secret", "--to", "2.0.0"], { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
      expect(ran.exitCode).toBe(1);
      expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("kept");
    }
  }, 60_000);

  test("the Go helper reads no .go file that is a link, and writes through none", async () => {
    if (!hasGo) return;
    const outside = mkdtempSync(join(base, "outside-go-"));
    const text = `package api\n\nimport "${BORGO}"\n\nfunc A() { borgo.WriteJSON(nil, 200, nil) }\n`;
    writeFileSync(join(outside, "far.go"), text);
    const root = app("linked-go", { "package.json": PACKAGE_17, "go.mod": `module shop\n\ngo 1.25\n\nrequire ${BORGO} v1.7.0\n`, "api/near.go": text });
    try {
      symlinkSync(join(outside, "far.go"), join(root, "api", "far.go"), "file");
    } catch {
      return;
    }
    const report = await upgrade(root, { to: "2.0.0", write: true });
    expect(report.applied.find((step) => step.id === "2.0/write-json")?.findings.map((f) => f.file)).toEqual(["api/near.go"]);
    expect(readFileSync(join(outside, "far.go"), "utf8")).toBe(text);
    expect(read(root, "api/near.go")).toContain("borgo.JSON(");
  }, 240_000);

  test("a version is the whole of what was given, not a part of it", () => {
    expect(parseVersion("2.0.0")).toEqual([2, 0, 0]);
    expect(parseVersion("^1.7.0")).toEqual([1, 7, 0]);
    expect(parseVersion("v2.0.0-rc.1")).toEqual([2, 0, 0]);
    expect(parseVersion("2.0.0; rm -rf x")).toBeNull();
    expect(parseVersion("x2.0.0y")).toBeNull();
    expect(parseVersion("../1.2.3/..")).toBeNull();
    expect(parseUpgradeArgv(["--to", "2.0.0 --write"]).ok).toBe(false);
  });

  // data loss: one script with --tailwind was enough to delete style.scss
  test("style.scss is never deleted: set aside when every script that runs borgo passed --tailwind, left and said otherwise", async () => {
    const css = '@import "tailwindcss";\n';
    const some = app("scss-some", {
      "package.json": PACKAGE_17.replace('"build": "borgo build --tailwind"', '"build": "borgo build"'),
      "style.css": css,
      "style.scss": "body { color: red }\n",
    });
    const left = (await upgrade(some, { to: "2.0.0" })).steps.find((step) => step.id === "2.0/stylesheet")!.findings;
    expect(left.map((f) => `${f.kind} ${f.file}`)).toEqual(["manual style.scss"]);
    expect(left[0]!.message).toContain('"build"');
    const kept = await upgrade(some, { to: "2.0.0", write: true });
    expect(read(some, "style.scss")).toBe("body { color: red }\n");
    expect(read(some, "style.css")).toBe(css);
    // still a person's to settle, and still said
    expect(kept.steps.find((step) => step.id === "2.0/stylesheet")!.findings.every((f) => f.kind === "manual")).toBe(true);

    const every = app("scss-every", { "package.json": PACKAGE_17, "style.css": css, "style.scss": "body { color: red }\n" });
    const plan = await upgrade(every, { to: "2.0.0" });
    expect(plan.steps.find((step) => step.id === "2.0/stylesheet")!.findings[0]!.message).toContain("style.scss.borgo-1x");
    const done = await upgrade(every, { to: "2.0.0", write: true });
    expect(existsSync(join(every, "style.scss"))).toBe(false);
    expect(read(every, "style.scss.borgo-1x")).toBe("body { color: red }\n");
    expect(done.steps.find((step) => step.id === "2.0/stylesheet")).toBeUndefined();
    // a name already taken is not written over
    writeFileSync(join(every, "style.scss"), "again\n");
    expect(new UpgradeApp(every, "1.7.0", "2.0.0").setAside("style.scss", ".borgo-1x")).toBe("style.scss.borgo-1x.2");
    expect(read(every, "style.scss.borgo-1x")).toBe("body { color: red }\n");
    expect(read(every, "style.scss.borgo-1x.2")).toBe("again\n");
  }, 120_000);

  test("the routes of 2.0: groups, slots and guard are named by file and line, nothing is rewritten, and a decision is confirmed", async () => {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "routes", scripts: { build: "borgo build" }, dependencies: { "borgo-framework": "^1.7.0", react: "^19.3.1", "react-dom": "^19.3.1" } }, null, 2) + "\n",
      "pages/index.tsx": 'export default () => <a href="/(shop)/cart">cart</a>;\n',
      "pages/(shop)/cart.tsx": "export default () => null;\n",
      "pages/(shop)/about.tsx": "export default () => null;\n",
      "pages/about.tsx": "export default () => null;\n",
      "pages/@alice/index.tsx": "export default () => null;\n",
      "pages/app/_layout.tsx": "// export const guard = 1;\nexport const guard = () => null;\nexport default ({ children }: { children: unknown }) => children;\n",
      "pages/app/(@side)/default.tsx": "export default () => null;\n",
      "pages/(@old)/index.tsx": "export default () => null;\n",
      "pages/app/index.tsx": "export default () => null;\n",
      "lib/nav.ts": 'import { guard } from "../pages/app/_layout";\nexport const links = ["/(shop)/cart", "/cart"];\nexport { guard };\n',
    };
    const root = app("routes", files);
    const before = Object.fromEntries(Object.keys(files).map((file) => [file, read(root, file)]));
    const report = await upgrade(root, { to: "2.0.0", write: true });
    // nothing of it is a rewrite
    for (const file of Object.keys(files)) if (file !== "package.json") expect(read(root, file)).toBe(before[file]!);
    const of = (id: string) => report.steps.find((step) => step.id === id)!.findings.map((f) => `${f.kind} ${f.file}:${f.line}`).sort();
    expect(of("2.0/route-groups")).toEqual(["confirm pages/(shop)/about.tsx:1", "manual lib/nav.ts:2", "manual pages/about.tsx:1", "manual pages/index.tsx:1"].sort());
    // pages/@alice/ is a folder of an address, as it was: nothing is said of it
    expect(of("2.0/slots")).toEqual(["confirm pages/app/(@side)/default.tsx:1", "manual pages/(@old)/index.tsx:1"]);
    expect(of("2.0/guard-export")).toEqual(["confirm pages/app/_layout.tsx:2", "manual lib/nav.ts:1"]);
    const said = (id: string) => report.steps.find((step) => step.id === id)!.findings.map((f) => f.message).join("\n");
    expect(said("2.0/route-groups")).toContain("BORGO_E4004");
    expect(said("2.0/route-groups")).toContain("BORGO_E4007");
    expect(said("2.0/route-groups")).toContain("/cart");
    expect(said("2.0/slots")).toContain("BORGO_E4005");
    expect(said("2.0/slots")).toContain("/(@old)");
    expect(said("2.0/slots")).not.toContain("@alice");
    expect(said("2.0/route-groups")).not.toContain("(@");
    // a decision taken is said once, and the question is not asked again
    for (const id of ["2.0/route-groups", "2.0/slots", "2.0/guard-export"]) {
      const out = Bun.spawnSync([process.execPath, cli, "upgrade", "--to", "2.0.0", "--confirm", id], { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
      expect(out.exitCode).toBe(0);
    }
    const after = await upgrade(root, { to: "2.0.0" });
    const kinds = (id: string) => (after.steps.find((step) => step.id === id)?.findings ?? []).map((f) => f.kind);
    expect(kinds("2.0/route-groups")).not.toContain("confirm");
    expect(kinds("2.0/slots")).toEqual(["manual"]);
    expect(kinds("2.0/guard-export")).toEqual(["manual"]);
    // an app with none of the three is asked nothing
    const plain = app("routes-none", { "package.json": files["package.json"]!, "pages/index.tsx": "export default () => null;\n", "pages/docs/[slug].tsx": "export default () => null;\n" });
    const none = await upgrade(plain, { to: "2.0.0" });
    for (const id of ["2.0/route-groups", "2.0/slots", "2.0/guard-export"]) expect(none.steps.find((step) => step.id === id)).toBeUndefined();
  }, 120_000);

  test("outside an app it says so and exits 1", async () => {
    const root = app("empty", { "package.json": "{}" });
    await expect(upgrade(root, { to: "2.0.0" })).rejects.toThrow("not the root of a borgo app");
  });
});

describe("2.0/renderer", () => {
  const CLEAN = PACKAGE_17.replace('"dev": "BORGO_CSRF=1 borgo dev --tailwind"', '"dev": "borgo dev"').replace("borgo build --tailwind", "borgo build").replace(" --tailwind --front-only", "");
  test("BORGO_SSR=string is respelled borgo where a command can; an install without optional dependencies, a render that writes to its module and a test of a page's chunks are a person's", async () => {
    const root = app("renderer", {
      "package.json": CLEAN.replace('"start": "borgo start"', '"start": "BORGO_SSR=string borgo start"'),
      "go.mod": GOMOD_17,
      ".env": "PORT=3000\nBORGO_SSR=string\n",
      ".env.production": 'export BORGO_SSR="string"\r\nA=1\r\n',
      "Dockerfile": "FROM oven/bun:1.5\nENV BORGO_SSR=string\nRUN bun install --production --omit=optional\nRUN bun install --production\n",
      "compose.yml": "services:\n  web:\n    environment:\n      BORGO_SSR: string\n      BORGO_SSR_STATS: /tmp/r\n      - BORGO_SSR=react\n",
      "pages/index.tsx": "let renders = 0;\nlet label = \"a\";\nconst fixed = 1;\nexport default function Page() {\n  renders++;\n  return <p>{renders}{label}{fixed}</p>;\n}\n",
      "pages/about.tsx": "let cached: string | null = null;\nexport async function loader() {\n  cached ??= \"x\";\n  return { cached };\n}\nexport default function About() {\n  const same = cached === null;\n  return <p>{String(same)}</p>;\n}\n",
      "e2e/stream.e2e.ts": 'const res = await fetch("/");\n// text/html\nconst reader = res.body!.getReader();\n',
      "e2e/sse.e2e.ts": 'const reader = (await fetch("/api/events")).body!.getReader();\n',
    });
    expect(read(root, "package.json")).toContain("BORGO_SSR=string borgo start");
    const dry = await upgrade(root, { to: "2.0.0" });
    const mine = (report: typeof dry) => report.steps.filter((s) => s.id === "2.0/renderer").flatMap((s) => s.findings.map((f) => `${f.kind} ${f.file}:${f.line}`));
    expect(mine(dry)).toEqual([
      "rewrite .env:2",
      "rewrite .env.production:1",
      "manual Dockerfile:2",
      "manual Dockerfile:3",
      "manual compose.yml:4",
      "confirm e2e/stream.e2e.ts:3",
      "rewrite package.json:8",
      "confirm pages/about.tsx:3",
      "confirm pages/index.tsx:5",
    ]);
    const wrote = await upgrade(root, { to: "2.0.0", write: true });
    expect(read(root, "package.json")).toContain('"start": "BORGO_SSR=borgo borgo start"');
    expect(read(root, ".env")).toBe("PORT=3000\nBORGO_SSR=borgo\n");
    expect(read(root, ".env.production")).toBe('export BORGO_SSR="borgo"\r\nA=1\r\n');
    // a person's files are not touched, and stay pending
    expect(read(root, "Dockerfile")).toContain("ENV BORGO_SSR=string");
    expect(mine(wrote)).toEqual(["manual Dockerfile:2", "manual Dockerfile:3", "manual compose.yml:4", "confirm e2e/stream.e2e.ts:3", "confirm pages/about.tsx:3", "confirm pages/index.tsx:5"]);
    // what no file can show is closed by --confirm; the lines of the Dockerfile are not
    writeFileSync(join(root, "borgo-upgrade.json"), JSON.stringify({ version: 1, confirmed: { "2.0/renderer": "2026-12-24" } }));
    const confirmed = await upgrade(root, { to: "2.0.0" });
    expect(mine(confirmed)).toEqual(["manual Dockerfile:2", "manual Dockerfile:3", "manual compose.yml:4"]);
  }, 120_000);

  test("an app with none of it has nothing from the step", async () => {
    const root = app("renderer-clean", { "package.json": CLEAN, "go.mod": GOMOD_17, "pages/index.tsx": "const a = 1;\nexport default function Page() {\n  let n = 0;\n  n++;\n  return <p>{n + a}</p>;\n}\n" });
    const report = await upgrade(root, { to: "2.0.0" });
    expect(report.steps.filter((s) => s.id === "2.0/renderer")).toEqual([]);
  }, 120_000);
});

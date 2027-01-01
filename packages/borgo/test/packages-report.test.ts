import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport, BUILD_REPORT_VERSION } from "../src/build-report";
import { packagesData, recordedPackageNames } from "../src/packages-report";

const made: string[] = [];
const app = (files: Record<string, unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-packages-report-"));
  made.push(dir);
  mkdirSync(join(dir, ".borgo"), { recursive: true });
  for (const [file, value] of Object.entries(files)) writeFileSync(join(dir, file), typeof value === "string" ? value : JSON.stringify(value));
  return dir;
};
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const SUMMARY = {
  version: 1,
  borgo: "2.0.0",
  packages: [
    {
      name: "stats",
      version: "1.2.0",
      borgo: "^2.0.0",
      mount: "/stats",
      layout: "own",
      pages: [{ path: "/stats", file: "../stats/pages/index.tsx" }],
      settings: { STATS_SITE: { type: "string" } },
      csp: { "script-src": ["https://s.example"] },
      head: [{ tag: "script", src: "https://s.example/s.js" }],
      style: true,
      bundler: ["stats-plugin"],
      content: ["stats-notes"],
      sitemap: true,
      feeds: false,
      llms: true,
      types: ["stats.d.ts"],
      admin: [{ label: "Stats", href: "/stats", role: "admin" }],
      panels: [{ id: "stats", title: "Views" }],
      commands: ["where"],
      agents: true,
    },
  ],
};
const GO = [
  { name: "stats", module: "example.com/stats", prefix: "/api/stats", routes: ["GET /api/stats"], tables: ["stats_views"], migrations: 1, jobs: ["stats.rollup"], commands: ["prune"], middleware: true },
  { name: "mailer", prefix: "/api/mail", routes: ["POST /api/mail/send"], ready: true },
];

describe("the packages block as data", () => {
  test("a listed package with its Go half, then the ones mounted in Go alone", () => {
    const dir = app({ ".borgo/packages.json": SUMMARY, ".borgo/api-packages.json": GO, "llms.ts": "" });
    expect(packagesData(dir)).toEqual([
      {
        name: "stats",
        listed: true,
        version: "1.2.0",
        borgo: "^2.0.0",
        mount: "/stats",
        layout: "own",
        pages: [{ path: "/stats", file: "../stats/pages/index.tsx" }],
        settings: ["STATS_SITE"],
        csp: { "script-src": ["https://s.example"] },
        head: [{ tag: "script", src: "https://s.example/s.js" }],
        style: true,
        bundler: ["stats-plugin"],
        content: ["stats-notes"],
        adds: ["sitemap", "llms"],
        // the app has an llms.ts of its own, and no sitemap.ts
        makes: ["sitemap"],
        types: ["stats.d.ts"],
        admin: [{ label: "Stats", href: "/stats", role: "admin" }],
        panels: [{ id: "stats", title: "Views" }],
        commands: ["where", "prune"],
        agents: true,
        go: { module: "example.com/stats", prefix: "/api/stats", routes: ["GET /api/stats"], exports: [], tables: ["stats_views"], migrations: 1, jobs: ["stats.rollup"], crons: [], commands: ["prune"], middleware: true, ready: false },
      },
      {
        name: "mailer",
        listed: false,
        pages: [],
        settings: [],
        csp: {},
        head: [],
        style: false,
        bundler: [],
        content: [],
        adds: [],
        makes: [],
        types: [],
        admin: [],
        panels: [],
        commands: [],
        agents: false,
        go: { prefix: "/api/mail", routes: ["POST /api/mail/send"], exports: [], tables: [], migrations: 0, jobs: [], crons: [], commands: [], middleware: false, ready: true },
      },
    ]);
  });

  test("no build on record, or a file of another shape, is no package", () => {
    expect(packagesData(app({}))).toEqual([]);
    expect(packagesData(app({ ".borgo/packages.json": "{ not json", ".borgo/api-packages.json": { nope: true } }))).toEqual([]);
    expect(packagesData(app({ ".borgo/packages.json": { version: 9, packages: SUMMARY.packages } }))).toEqual([]);
  });

  test("a string a package chose carries no escape sequence and no line break into a log", () => {
    const hostile = { ...SUMMARY.packages[0], version: "1.0\u001b[2J\u001b[31m", admin: [{ label: "Stats\r\n  + package trusted 9.9.9", href: "/stats" }], head: [{ tag: "meta", name: "stats:x", content: "a\u0007b\u202ec" }] };
    const [pkg] = packagesData(app({ ".borgo/packages.json": { ...SUMMARY, packages: [hostile] } }));
    expect(pkg!.version).toBe("1.0");
    expect(pkg!.admin[0]!.label).toBe("Stats    + package trusted 9.9.9");
    expect(pkg!.head[0]!.content).toBe("a bc");
    expect(JSON.stringify(pkg)).not.toMatch(/\\u001b|\\r|\\n|\\u202e/);
  });

  test("borgo build --json carries it, and the version of the report does not move", () => {
    const packages = packagesData(app({ ".borgo/packages.json": SUMMARY }));
    const report = buildReport({ assets: [], clientAssets: [], fonts: [], preloaded: [], binary: { file: "dist/api", bytes: 1 }, durationMs: 1, size: () => null, packages });
    expect(report.packages.map((pkg) => pkg.name)).toEqual(["stats"]);
    expect(report.version).toBe(1);
    expect(BUILD_REPORT_VERSION).toBe(1);
  });
});

describe("borgo <word>", () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const MARK = "imported.txt";
  // a packages.ts that leaves a mark when anything imports it
  const PACKAGES_TS = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(MARK)}, "packages.ts was imported");\nexport default [];\n`;
  const borgo = (dir: string, ...args: string[]) => {
    const done = Bun.spawnSync(["bun", cli, ...args], { cwd: dir, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" }, timeout: 60_000 });
    return { code: done.exitCode, out: `${done.stdout}${done.stderr}` };
  };

  test("the names are read as data, and only names a package may have", () => {
    const dir = app({ ".borgo/packages.json": SUMMARY, ".borgo/api-packages.json": [...GO, { name: "../evil" }, { name: 7 }] });
    expect(recordedPackageNames(dir)).toEqual(["stats", "mailer"]);
    expect(recordedPackageNames(app({}))).toEqual([]);
  });

  test("a word that is no package of the build on record imports no packages.ts: help, a typo, a name the build did not write", () => {
    const dir = app({ "packages.ts": PACKAGES_TS, ".borgo/packages.json": SUMMARY });
    for (const word of ["help", "biuld", "mailer", "stat"]) {
      // (asked for, and not a mistake)
      const asked = word === "help";
      const { code, out } = borgo(dir, word);
      expect(out).toContain("usage: borgo <dev|build|start|");
      expect(code).toBe(asked ? 0 : 1);
      expect(existsSync(join(dir, MARK))).toBe(false);
    }
  });

  test("with no build on record nothing of a package runs, and the usage says why a package's command is not known", () => {
    const dir = app({ "packages.ts": PACKAGES_TS });
    const { code, out } = borgo(dir, "stats", "where");
    expect(code).toBe(1);
    expect(out).toContain("is known once `borgo build` or `borgo dev` has run");
    expect(existsSync(join(dir, MARK))).toBe(false);
  });

  test("the name of a recorded package is what runs the app's packages.ts", () => {
    const dir = app({ "packages.ts": PACKAGES_TS, ".borgo/packages.json": SUMMARY });
    borgo(dir, "stats", "where");
    expect(existsSync(join(dir, MARK))).toBe(true);
  });
});

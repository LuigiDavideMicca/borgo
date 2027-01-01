import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILD_REPORT_VERSION, buildFailure, buildReport } from "../src/build-report";
import { unknownArg } from "../src/deploy";
import { DOCTOR_REPORT_VERSION, doctor, doctorReport, realEnv, type Check, type DoctorEnv } from "../src/doctor";

const cli = join(import.meta.dir, "../src/cli.ts");

async function run(args: string[], cwd: string) {
  const child = Bun.spawn([process.execPath, cli, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", BORGO_HOST: "127.0.0.1" } });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { out, err, code };
}

describe("borgo doctor --json", () => {
  const checks: Check[] = [
    { name: "bun", ok: true, detail: "1.5.0" },
    { name: "docker", ok: false, info: true, detail: "not installed", fix: "install it to build images" },
    { name: "go", ok: false, detail: "not on PATH", fix: "install go" },
  ];

  test("each check is pass, note or fail, with its detail and its fix", () => {
    expect(doctorReport(checks)).toEqual({
      version: DOCTOR_REPORT_VERSION,
      ok: false,
      failed: 1,
      notes: 1,
      checks: [
        { name: "bun", status: "pass", detail: "1.5.0" },
        { name: "docker", status: "note", detail: "not installed", fix: "install it to build images" },
        { name: "go", status: "fail", detail: "not on PATH", fix: "install go" },
      ],
    });
    expect(DOCTOR_REPORT_VERSION).toBe(1);
  });

  test("a note alone is not a failure", () => {
    const report = doctorReport(checks.slice(0, 2));
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
  });

  test("the flag is one doctor knows, and build knows it too", () => {
    expect(unknownArg("doctor", ["--json"])).toBeNull();
    expect(unknownArg("build", ["--json"])).toBeNull();
    expect(unknownArg("start", ["--json"])).toBe('unknown option "--json"');
  });

  test("stdout is one JSON object and the exit code is the one doctor always gave", async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    let code: number;
    const real = realEnv();
    // outside an app: the project checks are skipped, as they are without the flag
    const env: DoctorEnv = { ...real, exists: () => false };
    try {
      code = await doctor(env, { json: true });
    } finally {
      console.log = log;
    }
    const report = JSON.parse(lines.join("\n"));
    expect(report.version).toBe(1);
    expect(Array.isArray(report.checks)).toBe(true);
    expect(report.checks.length).toBeGreaterThan(0);
    expect(report.inApp).toBe(false);
    expect(code).toBe(report.failed ? 1 : 0);
    expect(report.ok).toBe(report.failed === 0);
    for (const check of report.checks) expect(["pass", "note", "fail"]).toContain(check.status);
  }, 60_000);
});

describe("borgo build --json", () => {
  test("the report lists what was written, by kind, with bytes and gzip", () => {
    const sizes: Record<string, { bytes: number; gzip: number }> = {
      "public/assets/client-aaaa.js": { bytes: 1000, gzip: 400 },
      "public/assets/index-bbbb.js": { bytes: 300, gzip: 100 },
      "public/assets/widget-cccc.js": { bytes: 50, gzip: 40 },
      "public/assets/style-dddd.css": { bytes: 20, gzip: 10 },
      "public/assets/inter-eeee.woff2": { bytes: 9000, gzip: 9001 },
    };
    const report = buildReport({
      assets: [
        { path: "C:\\app\\public\\assets\\index-bbbb.js", kind: "chunk", size: 300 },
        { path: "C:\\app\\public\\assets\\client-aaaa.js", kind: "entry-point", size: 1000 },
      ],
      clientAssets: [{ path: "/app/public/assets/widget-cccc.js", kind: "entry-point", size: 50 }],
      stylesheet: "style-dddd.css",
      fonts: ["inter-eeee.woff2"],
      preloaded: ["inter-eeee.woff2"],
      binary: { file: "dist/api", bytes: 123456 },
      durationMs: 1234.6,
      size: (file) => sizes[file] ?? null,
    });
    expect(report).toEqual({
      version: BUILD_REPORT_VERSION,
      ok: true,
      durationMs: 1235,
      assets: [
        { file: "public/assets/client-aaaa.js", kind: "entry", bytes: 1000, gzip: 400 },
        { file: "public/assets/index-bbbb.js", kind: "chunk", bytes: 300, gzip: 100 },
        { file: "public/assets/widget-cccc.js", kind: "client-entry", bytes: 50, gzip: 40 },
        { file: "public/assets/style-dddd.css", kind: "stylesheet", bytes: 20, gzip: 10 },
        { file: "public/assets/inter-eeee.woff2", kind: "font", bytes: 9000, gzip: 9001, preloaded: true },
      ],
      binary: { file: "dist/api", bytes: 123456 },
      // (2.0) a key added: the version does not move
      packages: [],
    });
    expect(BUILD_REPORT_VERSION).toBe(1);
  });

  test("a failure names the step that failed and what it said", () => {
    expect(buildFailure("bundle", new Error("no pages/ directory here"))).toEqual({ version: 1, ok: false, step: "bundle", error: "no pages/ directory here" });
    expect(buildFailure("go", "go build failed")).toEqual({ version: 1, ok: false, step: "go", error: "go build failed" });
  });

  test("a build that fails still exits 1, with the failure as the one JSON object on stdout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-build-json-"));
    try {
      const { out, err, code } = await run(["build", "--json"], dir);
      expect(code).toBe(1);
      const report = JSON.parse(out);
      expect(report.version).toBe(1);
      expect(report.ok).toBe(false);
      expect(typeof report.step).toBe("string");
      expect(typeof report.error).toBe("string");
      // what a person reads is still said, on the other stream
      expect(err.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

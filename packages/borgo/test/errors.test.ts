import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildFailure } from "../src/build-report";
import { checkClientConfig } from "../src/client-config";
import { REMOVED_FLAGS } from "../src/deploy";
import { describeError, thrownOf } from "../src/dev-errors";
import { doctorReport } from "../src/doctor";
import { BorgoError, errorAnchor, errorCodeOf, ERRORS } from "../src/errors";
import { overlayPanel } from "../src/overlay";
import { stylesheetPipeline } from "../src/build";

const repo = join(import.meta.dir, "../../..");
const docs = readFileSync(join(repo, "docs/errors.md"), "utf8");

// every BORGO_E#### written anywhere in the code of the framework
function codesIn(dir: string, accept: (name: string) => boolean, deep: boolean): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) {
        if (deep && !["node_modules", "testdata", ".git"].includes(entry.name)) walk(full);
      } else if (accept(entry.name)) {
        for (const code of readFileSync(full, "utf8").match(/BORGO_E\d{4}/g) ?? []) found.set(code, [...(found.get(code) ?? []), full]);
      }
    }
  };
  walk(dir);
  return found;
}

describe("the registry of error codes", () => {
  const codes = Object.keys(ERRORS);

  test("a code is BORGO_E and four digits, written once", () => {
    for (const code of codes) expect(code).toMatch(/^BORGO_E\d{4}$/);
    // an object literal keeps the last of two keys alike without a word: read the file
    const source = readFileSync(join(import.meta.dir, "../src/errors.ts"), "utf8");
    const written = [...source.matchAll(/^\s*(BORGO_E\d{4}):/gm)].map((m) => m[1]!);
    expect(written).toEqual(codes);
    expect(new Set(written).size).toBe(written.length);
    for (const entry of Object.values(ERRORS)) {
      expect(entry.meaning.length).toBeGreaterThan(10);
      expect(entry.meaning).not.toContain("\n");
    }
  });

  test("every code has its section in docs/errors.md, and the page has no section for a code that is not one", () => {
    const sections = [...docs.matchAll(/^## (BORGO_E\d{4})\s*$/gm)].map((m) => m[1]!);
    expect(sections).toEqual(codes);
    expect(errorAnchor("BORGO_E1001")).toBe("errors.md#borgo_e1001");
  });

  test("every code the framework writes is in the registry, and every code of the registry is written somewhere", () => {
    const ts = codesIn(join(import.meta.dir, "../src"), (name) => name.endsWith(".ts") && name !== "errors.ts", true);
    const go = codesIn(repo, (name) => name.endsWith(".go") && !name.endsWith("_test.go"), false);
    const gen = codesIn(join(repo, "cmd"), (name) => name.endsWith(".go") && !name.endsWith("_test.go"), true);
    // package migrate refuses the migrations of a mounted package (BORGO_E805x)
    const migrate = codesIn(join(repo, "migrate"), (name) => name.endsWith(".go") && !name.endsWith("_test.go"), false);
    const used = new Set([...ts.keys(), ...go.keys(), ...gen.keys(), ...migrate.keys()]);
    for (const code of used) expect(codes).toContain(code);
    for (const code of codes) expect([...used]).toContain(code);
  });
});

describe("where a code is carried", () => {
  test("an error's own, or the one its message ends with", () => {
    expect(errorCodeOf(new BorgoError("BORGO_E4001", "x"))).toBe("BORGO_E4001");
    expect(errorCodeOf(new Error("refused [BORGO_E1003]"))).toBe("BORGO_E1003");
    expect(errorCodeOf(new Error("refused"))).toBeUndefined();
    expect(errorCodeOf(Object.assign(new Error("x"), { code: "ENOENT" }))).toBeUndefined();
  });

  test("the removals of 2.0 and the stylesheet refusals say theirs", () => {
    expect(REMOVED_FLAGS.start!["--front-only"]).toEndWith("[BORGO_E1002]");
    const refused = stylesheetPipeline(join(import.meta.dir, "fixtures/no-such-app"));
    expect(refused.kind).toBe("none");
  });

  test("a refusal of client.config.ts carries BORGO_E4001, and build --json reports it as code", () => {
    let thrown: unknown;
    try {
      checkClientConfig({ plugin: [] });
    } catch (error) {
      thrown = error;
    }
    expect(errorCodeOf(thrown)).toBe("BORGO_E4001");
    expect(buildFailure("bundle", thrown)).toMatchObject({ ok: false, step: "bundle", code: "BORGO_E4001" });
    expect(buildFailure("bundle", new Error("x [BORGO_E1004]"))).toMatchObject({ code: "BORGO_E1004" });
    expect(buildFailure("codegen", "code generation failed")).not.toHaveProperty("code");
  });

  test("doctor --json gives a failing check its code", () => {
    const report = doctorReport([
      { name: "react", ok: false, detail: "react 19.3.0 is older than the required 19.3.1", fix: "bun add", code: "BORGO_E6001" },
      { name: "bun", ok: true, detail: "1.5.0", code: "BORGO_E6001" },
    ]);
    expect(report.checks[0]).toMatchObject({ status: "fail", code: "BORGO_E6001" });
    expect(report.checks[1]).not.toHaveProperty("code");
  });

  test("the overlay and errors.json show it, with the docs section it has", () => {
    const record = describeError(process.cwd(), thrownOf(new Error("style.css ... [BORGO_E1004]")), { kind: "build" });
    expect(record.code).toBe("BORGO_E1004");
    expect(record.docs).toBe("node_modules/borgo-framework/docs/errors.md#borgo_e1004");
    expect(overlayPanel(record)).toContain("<b>BORGO_E1004</b>");
  });
});

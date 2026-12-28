import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkGeneratedTypes, type DoctorEnv } from "../src/doctor";
import { missingGeneratedTypes } from "../src/packages-types";
import { upgrade } from "../src/upgrade";

// tsc passes over a folder that starts with a dot, so the types borgo writes
// are read only where tsconfig.json names them: an app of before a file
// existed checks its pages without it, and says nothing
const BOTH = [".borgo/api-types.d.ts", ".borgo/page-routes.d.ts"];
const OLD = `{\n  // mine\n  "include": ["**/*", ".borgo/api-types.d.ts"]\n}\n`;

describe("which of the generated types a tsconfig leaves out", () => {
  test("a wildcard does not reach them, a name, the folder or a pattern under it does", () => {
    expect(missingGeneratedTypes(`{ "include": ["**/*"] }`, BOTH)).toEqual(BOTH);
    expect(missingGeneratedTypes(OLD, BOTH)).toEqual([".borgo/page-routes.d.ts"]);
    for (const one of [".borgo", "./.borgo/", ".borgo/*.d.ts", ".borgo/**/*"]) expect(missingGeneratedTypes(`{ "include": ["**/*", "${one}"] }`, BOTH)).toEqual([]);
    expect(missingGeneratedTypes(`{ "include": ["src"], "files": ["./.borgo/api-types.d.ts", ".borgo/page-routes.d.ts"] }`, BOTH)).toEqual([]);
  });
  test("no include is every file but these; one that is another config's to say is not judged", () => {
    expect(missingGeneratedTypes(`{ "compilerOptions": {} }`, BOTH)).toEqual(BOTH);
    expect(missingGeneratedTypes(`{ "extends": "./base.json" }`, BOTH)).toBeNull();
    expect(missingGeneratedTypes(`{ "files": [], "references": [{ "path": "./app" }] }`, BOTH)).toBeNull();
    expect(missingGeneratedTypes(`{ nope`, BOTH)).toBeNull();
  });
});

describe("borgo doctor", () => {
  const env = (tsconfig: string | null, there: string[]) => ({ exists: (path: string) => there.includes(path), readFile: (path: string) => (path === "tsconfig.json" ? tsconfig : null) }) as unknown as DoctorEnv;
  test("fails for a file that is there and is not read, by name, with the command that mends it", () => {
    const failing = checkGeneratedTypes(env(OLD, BOTH))!;
    expect(failing).toMatchObject({ name: "generated types", ok: false });
    expect(failing.detail).toContain(".borgo/page-routes.d.ts");
    expect(failing.detail).not.toContain("api-types");
    expect(failing.fix).toContain("bunx borgo upgrade --write");
  });
  test("says nothing of a file not written yet, of an app without a tsconfig, or of one it cannot judge", () => {
    expect(checkGeneratedTypes(env(OLD, [BOTH[0]!]))).toMatchObject({ ok: true });
    expect(checkGeneratedTypes(env(OLD, []))).toBeNull();
    expect(checkGeneratedTypes(env(null, BOTH))).toBeNull();
    expect(checkGeneratedTypes(env(`{ "extends": "./base.json" }`, BOTH))).toBeNull();
  });
});

describe("2.0/generated-types", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const app = (tsconfig: string, files: Record<string, string> = { "api/ping.go": "package api\n" }) => {
    const root = mkdtempSync(join(tmpdir(), "borgo-generated-types-"));
    roots.push(root);
    for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ name: "a", dependencies: { "borgo-framework": "^1.7.0" } }), "tsconfig.json": tsconfig, ...files })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  const found = async (root: string, write = false) =>
    ((await upgrade(root, { to: "2.0.0", write })).steps.find((one) => one.id === "2.0/generated-types")?.findings ?? []).map((f) => `${f.kind} ${f.file}:${f.line}`);

  test("adds the ones missing in the file's own hand, once", async () => {
    const root = app(OLD);
    expect(await found(root)).toEqual(["rewrite tsconfig.json:3"]);
    expect(readFileSync(join(root, "tsconfig.json"), "utf8")).toBe(OLD);
    await found(root, true);
    expect(readFileSync(join(root, "tsconfig.json"), "utf8")).toBe(OLD.replace('api-types.d.ts"]', 'api-types.d.ts", ".borgo/page-routes.d.ts"]'));
    expect(await found(root)).toEqual([]);
  });
  test("the api's are asked of an app with an api, and an include that is not there is a person's line", async () => {
    expect(await found(app(`{ "include": [".borgo/page-routes.d.ts"] }`, {}))).toEqual([]);
    expect(await found(app(`{ "compilerOptions": {} }`))).toEqual(["manual tsconfig.json:1"]);
    expect(await found(app(`{ "extends": "./base.json" }`))).toEqual([]);
  });
});

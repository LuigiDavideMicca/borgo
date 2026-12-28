import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkGeneratedTypes, type DoctorEnv } from "../src/doctor";
import { folderOf } from "../src/linked-packages";
import { filesOfTsc, missingGeneratedTypes, tsconfigWith } from "../src/packages-types";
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
    for (const one of [".borgo/*.d.ts", ".borgo/**/*", "**/.borgo/*", "${configDir}/.borgo/*"]) expect(missingGeneratedTypes(`{ "include": ["**/*", "${one}"] }`, BOTH)).toEqual([]);
    expect(missingGeneratedTypes(`{ "include": ["src"], "files": ["./.borgo/api-types.d.ts", ".borgo/page-routes.d.ts"] }`, BOTH)).toEqual([]);
  });
  test("no include is every file but these; one that is another config's to say is not judged", () => {
    expect(missingGeneratedTypes(`{ "compilerOptions": {} }`, BOTH)).toEqual(BOTH);
    expect(missingGeneratedTypes(`{ "extends": "./base.json" }`, BOTH)).toBeNull();
    expect(missingGeneratedTypes(`{ "files": [], "references": [{ "path": "./app" }] }`, BOTH)).toBeNull();
    expect(missingGeneratedTypes(`{ nope`, BOTH)).toBeNull();
  });
});

// bun resolves a package by installing it where there is no node_modules, and
// not in its test runner: asked in a process of its own, as doctor's is
test.skipIf(folderOf("typescript", tmpdir()) !== null)("an app with no TypeScript installed is told by its text: none is fetched", async () => {
  const alone = mkdtempSync(join(tmpdir(), "borgo-no-tsc-"));
  const asked: string[] = [];
  const registry = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (asked.push(new URL(req.url).pathname), new Response("{}", { status: 404 })) });
  try {
    writeFileSync(join(alone, "tsconfig.json"), `{ "include": ["**/*"] }`);
    writeFileSync(join(alone, "ask.ts"), `import { filesOfTsc } from ${JSON.stringify(join(import.meta.dir, "../src/packages-types.ts"))};\nconsole.log(filesOfTsc(${JSON.stringify(alone)}));\n`);
    const ran = Bun.spawn({ cmd: [process.execPath, "ask.ts"], cwd: alone, env: { ...process.env, BUN_CONFIG_REGISTRY: registry.url.href, BUN_INSTALL_CACHE_DIR: join(alone, "cache") }, stdout: "pipe", stderr: "pipe" });
    expect((await new Response(ran.stdout).text()).trim()).toBe("null");
    expect(asked).toEqual([]);
  } finally {
    registry.stop(true);
    rmSync(alone, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}, 60_000);

test("a second include in another spelling is what tsc reads: the text is not written, though the files are read", () => {
  const text = `{ "include": ["a.ts"], "\\u0069nclude": [".borgo/*"] }`;
  expect(missingGeneratedTypes(text, BOTH)).toEqual([]);
  expect(tsconfigWith(tmpdir(), text, [BOTH[1]!], [BOTH[1]!])).toBeNull();
});

describe("against the tsc of the app", () => {
  // under the repository, whose typescript is the nearest
  const root = mkdtempSync(join(import.meta.dir, "../../../examples/tasks", "borgo-tsconfig-"));
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, text] of Object.entries({ ".borgo/page-routes.d.ts": "", ".borgo/packages/cms/a.d.ts": "", "a.ts": "", "src/b.ts": "", "base.json": `{ "include": ["**/*", ".borgo/*"] }`, "strict.json": `{ "exclude": [".borgo"] }`, "app/tsconfig.json": `{ "include": ["../.borgo/*"] }` })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const FILES = [".borgo/page-routes.d.ts", ".borgo/packages/cms/a.d.ts"];
  // each asked of tsc, and of the text alone, for an app with no tsc in it
  const CASES: { include?: string[]; exclude?: string[]; files?: string[] }[] = [
    ...[".borgo", "./.borgo/", ".borgo/**", ".borgo/*", ".borgo/**/*", "**/.borgo/*", "**/.borgo/**/*", "${configDir}/.borgo/*", ".borgo/page-routes.d.ts", ".borgo/packages", ".borgo/packages/", ".borgo/packages/**/*.d.ts", ".borgo/packages/*", ".borgo/p?ge*", "*", ".*/*", "src/../.borgo/*"].map((one) => ({ include: ["**/*", one] })),
    ...[".borgo", "**/*.d.ts", ".borgo/packages", "node_modules", "**/.*", "?borgo", ".borgo/page*"].map((one) => ({ include: ["**/*", ".borgo/**/*"], exclude: [one] })),
    { files: ["a.ts", "./.borgo/page-routes.d.ts"] },
    {},
  ];
  test("what is missing is what tsc does not read, and the text says the same", () => {
    for (const config of CASES) {
      const text = JSON.stringify(config);
      writeFileSync(join(root, "tsconfig.json"), text);
      const read = filesOfTsc(root);
      const refused = config.include?.includes(".borgo/**") === true;
      expect(read === null, text).toBe(refused);
      if (read) expect(missingGeneratedTypes(text, FILES, read), text).toEqual(FILES.filter((file) => !read.has(file)));
      if (!text.includes("..")) expect(missingGeneratedTypes(text, FILES), text).toEqual(refused ? FILES : FILES.filter((file) => !read!.has(file)));
    }
  }, 120_000);
  test("the config it extends and the ones it refers to count", () => {
    const missing = (text: string) => (writeFileSync(join(root, "tsconfig.json"), text), missingGeneratedTypes(text, [FILES[0]!], filesOfTsc(root)));
    expect(missing(`{ "extends": "./base.json" }`)).toEqual([]);
    expect(missing(`{ "extends": "./base.json", "include": ["src"] }`)).toEqual([FILES[0]!]);
    expect(missing(`{ "extends": "./strict.json", "include": ["**/*", ".borgo/*"] }`)).toEqual([FILES[0]!]);
    expect(missing(`{ "files": [], "references": [{ "path": "./app" }] }`)).toEqual([]);
  }, 60_000);
  test("a line is offered only where, written, tsc reads the file", () => {
    const with_ = (text: string) => (writeFileSync(join(root, "tsconfig.json"), text), tsconfigWith(root, text, [FILES[0]!], [FILES[0]!]));
    expect(with_(`{ "include": ["src"] }`)).toBe(`{ "include": ["src", ".borgo/page-routes.d.ts"] }`);
    // the config it extends leaves the folder out: the line would say it is there, and it would not be
    expect(with_(`{ "extends": "./strict.json", "include": ["src"] }`)).toBeNull();
    expect(with_(`{ "extends": "./base.json" }`)).toBeNull();
  }, 60_000);
});

describe("the line is written in the include that is read", () => {
  const X = ".borgo/page-routes.d.ts";
  const none = mkdtempSync(join(tmpdir(), "borgo-tsconfig-text-"));
  afterAll(() => rmSync(none, { recursive: true, force: true }));
  test("the root's, the last of two, and past a mark at the start", () => {
    for (const [text, last] of [
      ['{ "typeAcquisition": { "include": ["jest"] }, "include": ["a.ts"] }', '"a.ts"'],
      ['{ "include": ["a.ts"], "typeAcquisition": { "include": ["jest"] } }', '"a.ts"'],
      ['{ "compilerOptions": { "paths": { "include": ["x"] } }, "include": ["a.ts"] }', '"a.ts"'],
      ['{ "include": ["a.ts"], "include": ["b.ts"] }', '"b.ts"'],
      ['\ufeff{ "include": ["a.ts"] }', '"a.ts"'],
      ['{ // "include": ["no"]\n "include": ["a.ts" /* ] */, ], }', '"a.ts"'],
    ] as const) {
      expect(tsconfigWith(none, text, [X], [X]), text).toBe(text.replace(last, `${last}, "${X}"`));
    }
  });
  test("and nowhere, where the root has none to add to", () => {
    for (const text of ['{ "typeAcquisition": { "include": ["jest"] } }', '{ "include": ["a.ts"], "include": "src" }', '{ "include": ["src" ', "[]", "", '{ "include": ["**/*"], "exclude": [".borgo"] }', '{ "include": ["src/**"] }']) {
      expect(tsconfigWith(none, text, [X], [X]), text).toBeNull();
    }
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
  test("a nested include is not the app's: a person's line, and the file as it was", async () => {
    const nested = `{ "typeAcquisition": { "include": ["jest"] } }`;
    const root = app(nested);
    expect(await found(root, true)).toEqual(["manual tsconfig.json:1"]);
    expect(readFileSync(join(root, "tsconfig.json"), "utf8")).toBe(nested);
    const both = app(`{ "typeAcquisition": { "include": ["jest"] }, "include": ["a.ts"] }`);
    expect(await found(both, true)).toEqual([]);
    expect(readFileSync(join(both, "tsconfig.json"), "utf8")).toStartWith(`{ "typeAcquisition": { "include": ["jest"] }, "include": ["a.ts", `);
  });
});

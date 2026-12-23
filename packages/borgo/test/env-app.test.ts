import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envOutsideFiles } from "../src/dev";
import { hasGo } from "../src/go-build";
import {
  appEnvMetas,
  clientEnvDefine,
  clientEnvDrift,
  clientEnvDriftWarning,
  clientEnvFingerprint,
  clientEnvRefusal,
  envRefusal,
} from "../src/env-app";
import type { EnvMeta as EnvMetaShape } from "../src/env";

const appWith = (envTs?: string) => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-env-"));
  if (envTs !== undefined) writeFileSync(join(dir, "env.ts"), envTs);
  return dir;
};

// the temp app cannot resolve "borgo-framework", so its env.ts imports the
// source by absolute url - same defineEnv, same object shape
const defineImport = `import { defineEnv } from ${JSON.stringify(
  new URL("../src/env.ts", import.meta.url).href,
)};`;

describe("appEnvMetas", () => {
  test("no env.ts means no schema, not an error", async () => {
    expect(await appEnvMetas(appWith())).toEqual({ metas: [], envExports: [], otherExports: [] });
  });

  test("every exported borgo env is found, other exports are named apart", async () => {
    const dir = appWith(`${defineImport}
export const env = defineEnv({ server: { A: { default: "x" } } }, {});
export const other = defineEnv({ server: { B: {} } }, {});
export const notEnv = 42;
export function alsoNot() {}
`);
    const app = await appEnvMetas(dir);
    expect(app.metas).toHaveLength(2);
    expect(app.metas.flatMap((m) => m.failures)).toEqual(["B: missing (expected a string)"]);
    expect(app.envExports.toSorted()).toEqual(["env", "other"]);
    expect(app.otherExports.toSorted()).toEqual(["alsoNot", "notEnv"]);
  });

  // export const env + export default env is ONE schema: counted twice it
  // double-reported every failure and false-refused the build as two schemas
  test("the same proxy exported twice is one schema with two export names", async () => {
    const dir = appWith(`${defineImport}
export const env = defineEnv({ server: { A: {} } }, {});
export default env;
`);
    const app = await appEnvMetas(dir);
    expect(app.metas).toHaveLength(1);
    expect(app.metas[0].failures).toHaveLength(1);
    expect(app.envExports.toSorted()).toEqual(["default", "env"]);
  });

  // the event that never happens: an env.ts whose import never completes
  // froze build, rebuilds and boot forever - spawnSync stops the event loop
  test(
    "an env.ts that never finishes importing is refused by name, not waited on forever",
    async () => {
      const dir = appWith(`${defineImport}
await new Promise(() => {});
export const env = defineEnv({}, {});
`);
      await expect(appEnvMetas(dir)).rejects.toThrow("did not finish importing");
    },
    20_000,
  );

  test("an edited env.ts is read as it is, not as it was - the cache is busted", async () => {
    const dir = appWith(`${defineImport}
export const env = defineEnv({ server: { A: {} } }, {});
`);
    expect((await appEnvMetas(dir)).metas.flatMap((m) => m.failures)).toHaveLength(1);
    // rewritten healthy: a second read must see the new file
    writeFileSync(
      join(dir, "env.ts"),
      `${defineImport}
export const env = defineEnv({ server: { A: { default: "x" } } }, {});
`,
    );
    expect((await appEnvMetas(dir)).metas.flatMap((m) => m.failures)).toHaveLength(0);
  });

  // found adversarially: the schema used to travel on stdout, and one
  // console.log in env.ts - the most natural debugging gesture - broke boot
  // and build with a bare JSON SyntaxError that never named env.ts
  test("a console.log in env.ts is forwarded, and the schema still arrives", async () => {
    const dir = appWith(`${defineImport}
console.log("debug: loading env schema");
process.stdout.write("partial ");
export const env = defineEnv({ server: { A: { default: "x" } } }, {});
`);
    const { metas } = await appEnvMetas(dir);
    expect(metas).toHaveLength(1);
    expect(metas[0].failures).toEqual([]);
  });

  test("an env.ts that exits at import time is named, not parsed", async () => {
    const dir = appWith(`${defineImport}
process.exit(0);
`);
    await expect(appEnvMetas(dir)).rejects.toThrow("schema never came back");
  });

  // the memo hashes env.ts alone; fresh is how a dev rebuild sees edits to
  // the files env.ts imports
  test("fresh bypasses the memo when env.ts itself did not change", async () => {
    const dir = appWith(`${defineImport}
import { min } from "./rules.ts";
export const env = defineEnv({ server: { K: { validate: (raw) => { if (raw.length < min) throw new Error("too short"); return raw; } } } }, { K: "abc" });
`);
    const { writeFileSync: write } = await import("node:fs");
    const { join: j } = await import("node:path");
    write(j(dir, "rules.ts"), "export const min = 1;");
    expect((await appEnvMetas(dir)).metas.flatMap((m) => m.failures)).toHaveLength(0);
    write(j(dir, "rules.ts"), "export const min = 100;");
    // the memo answers stale by design; fresh reads the world as it is
    expect((await appEnvMetas(dir)).metas.flatMap((m) => m.failures)).toHaveLength(0);
    expect((await appEnvMetas(dir, { fresh: true })).metas.flatMap((m) => m.failures)).toHaveLength(1);
  });

  test("a schema mistake in env.ts throws as itself", async () => {
    const dir = appWith(`${defineImport}
export const env = defineEnv({ client: { NOT_PREFIXED: {} } }, {});
`);
    await expect(appEnvMetas(dir)).rejects.toThrow("BORGO_PUBLIC_");
  });

  // borgo start reads env.ts in the process that serves: what comes back, and
  // what is said of a file that does not load, is what a process of its own says
  describe("read in this process", () => {
    test("the same answer as a process of its own", async () => {
      const source = `${defineImport}
export const env = defineEnv({ server: { A: { default: "x" }, B: {} }, client: { BORGO_PUBLIC_C: { type: "number", default: 3 } } }, {});
export default env;
export const notEnv = 42;
`;
      const here = await appEnvMetas(appWith(source), { here: true });
      expect(here).toEqual(await appEnvMetas(appWith(source)));
      expect(here.metas).toHaveLength(1);
      expect(here.otherExports).toEqual(["notEnv"]);
    });

    test("a schema mistake throws as itself, under the same name", async () => {
      const dir = appWith(`${defineImport}\nexport const env = defineEnv({ client: { NOT_PREFIXED: {} } }, {});\n`);
      const error = (await appEnvMetas(dir, { here: true }).catch((e) => e)) as Error;
      expect(error.message).toStartWith("borgo: env.ts refused to load:");
      expect(error.message).toContain("BORGO_PUBLIC_");
    });

    test("a process.exit() in it is named, and is not a clean exit", async () => {
      const dir = appWith("process.exit(0);\n");
      const script = `const { appEnvMetas } = await import(${JSON.stringify(new URL("../src/env-app.ts", import.meta.url).href)}); await appEnvMetas(${JSON.stringify(dir)}, { here: true });`;
      const proc = Bun.spawnSync([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe", timeout: 20_000 });
      expect(proc.stderr.toString()).toContain("schema never came back");
      expect(proc.exitCode).toBe(1);
    });
  });
});

describe("the two refusals", () => {
  test("envRefusal names every failure at once, and stays quiet when healthy", () => {
    expect(envRefusal([])).toBeNull();
    expect(
      envRefusal([
        { failures: ["A: missing"], clientFailures: [], clientNames: [], clientValues: {}, serverSpecs: {} },
        { failures: ["B: bad"], clientFailures: [], clientNames: [], clientValues: {}, serverSpecs: {} },
      ]),
    ).toContain("2 variables");
  });

  test("clientEnvRefusal fires only on client failures - the build does not own server secrets", () => {
    const serverBroken = [
      { failures: ["SECRET: missing"], clientFailures: [], clientNames: [], clientValues: {}, serverSpecs: {} },
    ];
    expect(clientEnvRefusal(serverBroken)).toBeNull();
    const clientBroken = [
      {
        failures: ["BORGO_PUBLIC_X: missing"],
        clientFailures: ["BORGO_PUBLIC_X: missing"],
        clientNames: ["BORGO_PUBLIC_X"],
        clientValues: {},
        serverSpecs: {},
      },
    ];
    expect(clientEnvRefusal(clientBroken)).toContain("BORGO_PUBLIC_X");
  });
});

describe("the define the build ships", () => {
  test("one object, defined even with no schema - the wall holds before the first variable exists", () => {
    expect(clientEnvDefine([])).toEqual({ __BORGO_CLIENT_ENV__: "{}" });
  });

  // found adversarially: two exported schemas declaring one client variable
  // resolved by export order, the last one winning in silence
  test("one client variable in two exported schemas refuses the build by name", () => {
    const meta = (value: string): EnvMetaShape => ({
      failures: [],
      clientFailures: [],
      clientNames: ["BORGO_PUBLIC_NAME"],
      clientValues: { BORGO_PUBLIC_NAME: value },
      serverSpecs: {},
    });
    expect(() => clientEnvDefine([meta("first"), meta("second")])).toThrow(
      "one variable, one source of truth",
    );
  });

  test("client values ride as json, undefined optionals drop out", () => {
    const define = clientEnvDefine([
      {
        failures: [],
        clientFailures: [],
        clientNames: ["BORGO_PUBLIC_A", "BORGO_PUBLIC_B"],
        clientValues: { BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: undefined },
        serverSpecs: {},
      },
    ]);
    expect(JSON.parse(define.__BORGO_CLIENT_ENV__)).toEqual({ BORGO_PUBLIC_A: "x" });
  });
});

// the build froze one set of values into the bundle and `borgo start` renders
// with the environment it was launched with: a value that differs between the
// two hydrates against markup it did not produce (React #418), in silence
describe("client env drift between the build and the boot", () => {
  const meta = (clientValues: Record<string, unknown>): EnvMetaShape => ({
    failures: [],
    clientFailures: [],
    clientNames: Object.keys(clientValues),
    clientValues,
    serverSpecs: {},
  });

  test("the record names every client variable and carries no value", () => {
    const record = clientEnvFingerprint([meta({ BORGO_PUBLIC_NAME: "secret-looking", BORGO_PUBLIC_N: 3 })]);
    expect(Object.keys(record).toSorted()).toEqual(["BORGO_PUBLIC_N", "BORGO_PUBLIC_NAME"]);
    expect(JSON.stringify(record)).not.toContain("secret-looking");
  });

  test("the same values are no drift", () => {
    const record = clientEnvFingerprint([meta({ BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: undefined })]);
    expect(clientEnvDrift(record, [meta({ BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: undefined })])).toEqual([]);
    expect(clientEnvDriftWarning(record, [meta({ BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: undefined })])).toBeNull();
  });

  test("a changed, an added and a removed variable are each named", () => {
    const record = clientEnvFingerprint([meta({ BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: "y", BORGO_PUBLIC_GONE: 1 })]);
    const now = [meta({ BORGO_PUBLIC_A: "x", BORGO_PUBLIC_B: "z", BORGO_PUBLIC_NEW: true })];
    expect(clientEnvDrift(record, now)).toEqual(["BORGO_PUBLIC_B", "BORGO_PUBLIC_GONE", "BORGO_PUBLIC_NEW"]);
    const warning = clientEnvDriftWarning(record, now)!;
    expect(warning).toContain("BORGO_PUBLIC_B, BORGO_PUBLIC_GONE, BORGO_PUBLIC_NEW");
    expect(warning).toContain("borgo build");
    expect(warning).not.toContain('"z"');
  });

  test('a value of another type is drift: 1 and "1" render differently', () => {
    const record = clientEnvFingerprint([meta({ BORGO_PUBLIC_N: 1 })]);
    expect(clientEnvDrift(record, [meta({ BORGO_PUBLIC_N: "1" })])).toEqual(["BORGO_PUBLIC_N"]);
  });

  test("a build that recorded nothing - an older borgo - warns about nothing", () => {
    expect(clientEnvDriftWarning(null, [meta({ BORGO_PUBLIC_A: "x" })])).toBeNull();
  });
});

describe("the client shim", () => {
  // the client bundle replaces env.ts with this: same export names, zero
  // schema - server defaults, validators and names were measured shipping
  // verbatim in a served asset when the module bundled as written
  test("re-exports every env name, default included, and carries no schema", async () => {
    const { envClientShim } = await import("../src/env-app");
    const shim = envClientShim({ metas: [], envExports: ["env", "default"], otherExports: [] });
    expect(shim).toContain('from "borgo-framework/internal"');
    expect(shim).toContain("export const env = $borgoEnv;");
    expect(shim).toContain("export default $borgoEnv;");
    expect(shim).not.toContain("defineEnv");
    expect(shim).not.toContain("server");
    // and it parses: `export const env = env` was this generator's own
    // first bug, caught by asking the transpiler instead of the eye
    expect(() => new Bun.Transpiler({ loader: "ts" }).transformSync(shim)).not.toThrow();
  });
});

// the commands of production, run from a shell that names no NODE_ENV: bun
// has read .env.development by the time borgo runs, and the values of
// .env.production must be the ones that count all the same

const cli = join(import.meta.dir, "..", "src", "cli.ts");
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const hasReact = existsSync(join(APP_HOST, "node_modules/react"));
let dir = "";

beforeAll(() => {
  if (!hasReact) return;
  dir = mkdtempSync(join(APP_HOST, "borgo-env-mode-"));
  mkdirSync(join(dir, "pages"));
  const files: Record<string, string> = {
    "env.ts":
      'import { defineEnv } from "borgo-framework";\nconst text = { type: "string", default: "said-nowhere" } as const;\n' +
      "export const env = defineEnv({ client: { BORGO_PUBLIC_A: text, BORGO_PUBLIC_B: text, BORGO_PUBLIC_C: text, BORGO_PUBLIC_D: text } });\n",
    "pages/index.tsx": 'import { env } from "../env";\nexport default () => <p>{env.BORGO_PUBLIC_A}{env.BORGO_PUBLIC_B}{env.BORGO_PUBLIC_C}{env.BORGO_PUBLIC_D}</p>;\n',
    "index.html": "<!doctype html><html><head></head><body><div id=\"root\"><!--app--></div></body></html>",
    ".env": "BORGO_PUBLIC_A=a-of-env\nBORGO_PUBLIC_C=c-of-env\nBORGO_PUBLIC_D=d-of-env\n",
    ".env.development": "BORGO_PUBLIC_A=a-of-development\nBORGO_PUBLIC_B=b-of-development\n",
    ".env.production": "BORGO_PUBLIC_A=a-of-production\nBORGO_PUBLIC_D=d-of-production\n",
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// there is no go side here: start stops at the binary it does not find, build
// at the go build, each with the assets written by then
async function built(command: string): Promise<string[]> {
  for (const out of ["public", ".borgo"]) rmSync(join(dir, out), { recursive: true, force: true });
  const env: Record<string, string> = { BORGO_PUBLIC_C: "c-of-shell" };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(BORGO_|NODE_ENV$|BUN_CONFIG_)/.test(k)) env[k] = v;
  const proc = Bun.spawn([process.execPath, cli, command], { cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect([code, `${out}${err}`]).toEqual([1, expect.stringMatching(/run `borgo build` first|go build failed/)]);
  const assets = join(dir, "public", "assets");
  const js = readdirSync(assets).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(assets, f), "utf8")).join("\n");
  return [...new Set(js.match(/[a-d]-of-[a-z]+|said-nowhere/g))].sort();
}

const PRODUCTION = ["a-of-production", "c-of-shell", "d-of-production", "said-nowhere"];

test.skipIf(!hasReact)("borgo start reads .env.production, not .env.development, and the shell wins over both", async () => {
  expect(await built("start")).toEqual(PRODUCTION);
}, 120_000);

test.skipIf(!hasReact || !hasGo())("and so does borgo build", async () => {
  expect(await built("build")).toEqual(PRODUCTION);
}, 120_000);

test("a NODE_ENV of the shell's own is left with everything beside it", async () => {
  const at = mkdtempSync(join(tmpdir(), "borgo-env-mode-"));
  try {
    writeFileSync(join(at, ".env.development"), "A=same\n");
    const base = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, A: "same" };
    expect(await envOutsideFiles(at, { ...base, NODE_ENV: "production" })).toEqual({ ...base, NODE_ENV: "production" });
    expect(await envOutsideFiles(at, base)).toEqual({ PATH: base.PATH, SYSTEMROOT: base.SYSTEMROOT });
    // .env said the mode: bun had read .env.development before it knew
    writeFileSync(join(at, ".env"), "NODE_ENV=production\n");
    expect(await envOutsideFiles(at, { ...base, NODE_ENV: "production" })).not.toHaveProperty("A");
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}, 30_000);

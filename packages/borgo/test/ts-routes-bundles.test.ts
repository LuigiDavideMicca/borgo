import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildAssets } from "../src/build";
import { ClientBundleFailed } from "../src/client-entries";

// Each bundle a browser is sent, built as `borgo build` builds it, with a
// route() in it that nothing stood in the way of: a copy of borgo's module
// under another name, which no filter knows by its path. The build stops, and
// what it wrote is taken back. And, under its own name, the module itself.
const HOST = resolve(import.meta.dir, "../../../examples/tasks");
const src = resolve(import.meta.dir, "../src");
const SECRET = "postgres://app:the-password@db/app";
const engine = process.env.BORGO_ENGINE;
afterEach(() => {
  if (engine === undefined) delete process.env.BORGO_ENGINE;
  else process.env.BORGO_ENGINE = engine;
});

const page = (more = "", body = "<main>x</main>") => `${more}\nexport default () => ${body};\n`;
const SERVER = "export const hydrate = false;";
const USES = `import { leak } from "../lib/leak";\n`;
const BUNDLES: [string, Record<string, string>, boolean?][] = [
  ["a page's", { "pages/index.tsx": page(USES, "<main>{String(leak)}</main>") }],
  ["an island's", { "pages/index.tsx": page(`import { Island } from "borgo-framework";\n${SERVER}`, `<Island name="One" />`), "islands/One.tsx": page(USES, "<i>{String(leak)}</i>") }],
  ["a boundary's, with the pages' bundle", { "pages/index.tsx": page(`import One from "../components/one";\n${SERVER}`, "<One />"), "pages/other.tsx": page(), "components/one.tsx": `"use client";\n${page(USES, "<i>{String(leak)}</i>")}` }, true],
  ["a boundary's, a bundle of its own", { "pages/index.tsx": page(`import One from "../components/one";\n${SERVER}`, "<One />"), "components/one.tsx": `"use client";\n${page(USES, "<i>{String(leak)}</i>")}` }, true],
  ["an entry's of client/", { "pages/index.tsx": page(`${SERVER}\nexport const scripts = ["one"];`), "client/one.ts": `${USES}document.title = String(leak);` }],
  ["a shared module's", { "pages/index.tsx": page(`import { leak } from "../lib/leak";`, "<main>{String(leak)}</main>"), "client/one.ts": `${USES}document.title = String(leak);`, "client.config.ts": `export const client = { shared: ["./lib/leak.ts"] };\n` }],
];

describe.skipIf(!existsSync(join(HOST, "node_modules/react")))("no bundle is sent with a route() in it", () => {
  const build = async (files: Record<string, string>, engine2 = false) => {
    if (engine2) process.env.BORGO_ENGINE = "2";
    const dir = mkdtempSync(join(HOST, "borgo-ts-bundles-"));
    for (const [path, body] of Object.entries({ "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }), ...files })) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    const cwd = process.cwd();
    process.chdir(dir);
    const quiet = [spyOn(console, "warn"), spyOn(console, "error"), spyOn(console, "log")].map((one) => one.mockImplementation(() => {}));
    try {
      const error = await buildAssets(false).then(() => null, (e: unknown) => e as Error & { logs?: unknown[] });
      const sent = existsSync("public/assets") ? readdirSync("public/assets", { recursive: true, encoding: "utf8" }).filter((file) => /\.js$/.test(file)).map((file) => readFileSync(join("public/assets", file), "utf8")).join("\n") : "";
      return { sent, said: error ? [error.message, ...(error.logs ?? []).map(String), ...(error instanceof ClientBundleFailed ? error.details : [])].join("\n") : "" };
    } finally {
      for (const one of quiet) one.mockRestore();
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const leak = (from: string) => ({ "lib/leak.ts": `import { route } from ${JSON.stringify(from)};\nexport const leak = route("GET /api/x", { handler: () => ${JSON.stringify(SECRET)} });\n` });
  const copy = { "lib/words.ts": readFileSync(join(src, "route.ts"), "utf8"), "lib/rules.ts": readFileSync(join(src, "rules.ts"), "utf8") };
  const module = join(src, "route.ts").replaceAll("\\", "/");

  for (const [which, files, engine2] of BUNDLES) {
    test(`${which}: what comes out is searched`, async () => {
      const { sent, said } = await build({ ...files, ...copy, ...leak("./words") }, engine2);
      expect(said).toContain("would hold a route of api/ as the server runs it");
      // nothing of it is left where it would be served, in whatever file it was
      expect(sent).toBe("");
    }, 120_000);
    test(`${which}: the module itself is refused, in an app with no route`, async () => {
      const { sent, said } = await build({ ...files, ...leak(module) }, engine2);
      // an entry of client/ and a shared module have a guard of their own before it
      expect(said).toMatch(/BORGO_E4159|borgo's route\.ts runs on the server alone/);
      expect(sent.includes(SECRET)).toBe(false);
    }, 120_000);
    // and each of the six is a bundle that builds, so that what stops it above is the route
    test(`${which}: without the route it is built`, async () => {
      const { sent, said } = await build({ ...files, "lib/leak.ts": `export const leak = "what-is-sent";\n` }, engine2);
      expect([said, sent.includes("what-is-sent")]).toEqual(["", true]);
    }, 120_000);
  }
});

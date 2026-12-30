import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AssetChannelRefused, buildAssets } from "../src/build";
import { writeRoutes } from "../src/ts-routes";

// A page that calls a route of api/*.ts by its import, in an app whose browser code takes something else from
// borgo-framework: borgo dev keeps the libraries in files of their own, by the names the app takes of each, and a file
// of routes was read as it is on the disk - which asks for no such name - for all of borgo-framework's
const HOST = resolve(import.meta.dir, "../../../examples/tasks");
const engine = process.env.BORGO_ENGINE;
let dir = "";
const cwd = process.cwd();
afterEach(() => {
  if (engine === undefined) delete process.env.BORGO_ENGINE;
  else process.env.BORGO_ENGINE = engine;
  process.chdir(cwd);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const files = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" } }),
  "api/slug.ts": `import { field, route, shape } from "borgo-framework/server";
export const makeSlug = route("POST /api/slug", { input: shape({ title: field.text({ max: 60 }) }), handler: ({ input }) => ({ slug: input.title }) });
`,
  "pages/index.tsx": `import { makeSlug } from "../api/slug";
import { navigate } from "borgo-framework";
export default () => <main><button onClick={async () => navigate("/" + (await makeSlug({ title: "Hi" })).slug)}>go</button></main>;
`,
};

const run = async (written: Record<string, string>, dev: boolean, engine2: boolean) => {
  if (engine2) process.env.BORGO_ENGINE = "2";
  else delete process.env.BORGO_ENGINE;
  dir = mkdtempSync(join(HOST, "borgo-ts-page-"));
  for (const [path, body] of Object.entries(written)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  process.chdir(dir);
  const quiet = [spyOn(console, "warn"), spyOn(console, "error"), spyOn(console, "log")].map((one) => one.mockImplementation(() => {}));
  const error = await writeRoutes().then(() => buildAssets(dev)).then(() => null, (e: unknown) => e);
  for (const one of quiet) one.mockRestore();
  return error instanceof AssetChannelRefused ? error.lines : error === null ? [] : [String(error)];
};

describe.skipIf(!existsSync(join(HOST, "node_modules/react")))("a page that imports a route of api/*.ts and borgo-framework", () => {
  for (const dev of [true, false]) {
    for (const engine2 of [false, true]) {
      const which = `${dev ? "borgo dev" : "borgo build"}, ${engine2 ? "Intarsio" : "react-dom"}`;
      test(which, async () => expect(await run(files, dev, engine2)).toEqual([]), 60_000);
      // and all of borgo-framework in one name, whose own refusals show an address beside a source
      test(`${which}, import * as`, async () => {
        const page = 'import * as borgo from "borgo-framework";\nexport default () => <button onClick={() => borgo.navigate("/")}>{Object.keys(borgo).length}</button>;\n';
        expect(await run({ "tsconfig.json": files["tsconfig.json"], "pages/index.tsx": page }, dev, engine2)).toEqual([]);
      }, 60_000);
    }
  }
});

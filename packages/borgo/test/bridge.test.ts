// The bridge of a build on the TypeScript side: where it is read, that every
// call of api() says it, and that a tab of another build is one whose client
// entry has another name - which is what makes its next navigation a full load
// (mount.ts, ownBuild). The Go side is bridge_test.go, the two together
// e2e/two-builds.e2e.ts
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { makeApiClient } from "../src/api";
import { bridgeDefine, builtBridge, sourceBridge } from "../src/bridge";
import { writeBuildInventory } from "../src/build";
import { requestApiClient } from "../src/util";

const HEX = "0123456789ab";
const dirs: string[] = [];
const temp = (under = tmpdir()) => {
  dirs.push(mkdtempSync(join(under, ".bridge-")));
  return dirs.at(-1)!;
};
afterEach(() => {
  globalThis.__BORGO_BRIDGE__ = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a bridge is read where borgogen and the build wrote it, and what is none is none", async () => {
  const root = temp();
  expect([sourceBridge(root), builtBridge(root)]).toEqual(["", ""]);
  mkdirSync(join(root, ".borgo"));
  const said = (text: string) => (writeFileSync(join(root, ".borgo", "api-routes.json"), text), sourceBridge(root));
  expect(said(`{"version":1,"bridge":"${HEX}","routes":[]}`)).toBe(HEX);
  for (const text of ["", "null", "[]", '{"routes":[]}', '{"bridge":7}', '{"bridge":"0123456789AB"}', `{"bridge":"${HEX}' -X=main.x=y"}`]) expect(said(text)).toBe("");
  const inventory = join(root, ".borgo", "build-output.json");
  await writeBuildInventory([], null, inventory);
  expect(builtBridge(root)).toBe("");
  await writeBuildInventory([], null, inventory, {}, null, null, null, null, null, HEX);
  expect(builtBridge(root)).toBe(HEX);
});

test("a call says the bridge of its build, from a browser as from a loader, and nothing where there is none", async () => {
  const seen: (string | null)[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (seen.push(req.headers.get("x-borgo-bridge")), Response.json({})) });
  const base = `http://127.0.0.1:${server.port}`;
  const calls = async () => {
    await (makeApiClient(base) as (route: string, o?: object) => Promise<unknown>)("POST /api/x", { body: {} });
    await (requestApiClient(base, {}, null, undefined, 0) as (route: string) => Promise<unknown>)("GET /api/x");
  };
  try {
    await calls();
    globalThis.__BORGO_BRIDGE__ = HEX;
    await calls();
  } finally {
    server.stop(true);
  }
  expect(seen).toEqual([null, null, HEX, HEX]);
});

test("two builds that differ in their bridge alone have client entries of two names", async () => {
  const root = temp(import.meta.dir);
  // the page's chunk calls the api; the entry only imports the page
  writeFileSync(join(root, "client.ts"), 'globalThis.pages = { "/": () => import("./page") };');
  writeFileSync(join(root, "page.ts"), 'import { makeApiClient } from "../../src/api"; export const api = makeApiClient(location.origin);');
  const entry = async (bridge: string) => {
    const built = await Bun.build({ entrypoints: [join(root, "client.ts")], splitting: true, minify: true, define: bridgeDefine(bridge), naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" } });
    const text = (await Promise.all(built.outputs.map((o) => o.text()))).join("");
    return { name: basename(built.outputs.find((o) => o.kind === "entry-point")!.path), text };
  };
  const [one, two, none] = [await entry(HEX), await entry("ba9876543210"), await entry("")];
  expect(one.name).toBe((await entry(HEX)).name);
  expect(one.name).not.toBe(two.name);
  expect(one.text).toContain(HEX);
  // a build that names none ships no word of it
  expect(none.text).not.toContain("Borgo-Bridge");
});

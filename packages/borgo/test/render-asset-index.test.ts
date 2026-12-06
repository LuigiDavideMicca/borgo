import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The render service walked public/ at every production boot - a stat and a
// content type per file - to fill a map it never read: behind the go front
// public/ is the front's alone (static.go builds the index that is served
// from), and serve() refuses to start anywhere else. Pinned in the source,
// as the rest of render mode is (render-mode.test.ts): the index is not
// built in render mode, and its one reader is the branch render mode skips.
const server = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8").replaceAll("\r\n", "\n");

test("the render service builds no asset index behind the go front", () => {
  expect(server).toContain(
    'const assetIndex: Map<string, AssetInfo> =\n    dev || render ? new Map() : buildAssetIndex("public", undefined, buildOutputs);',
  );
  // one call in the whole file, and that is the one above
  expect(server.match(/buildAssetIndex\(/g)?.length).toBe(1);
  // render is decided before the index is: the switch, not a later reassignment
  const decided = server.indexOf("const render = switches.render;");
  expect(decided).toBeGreaterThan(-1);
  expect(server.indexOf("const assetIndex")).toBeGreaterThan(decided);
  // and serve() runs in no other mode
  expect(server).toContain("if (!switches.render) {\n    throw new Error(");
});

test("the index has one reader, inside the branch render mode never enters", () => {
  // the declaration and one read
  expect(server.match(/\bassetIndex\b/g)?.length).toBe(2);
  const branch = server.indexOf('if (!render && (req.method === "GET" || req.method === "HEAD")) {');
  const read = server.indexOf("findAsset(assetIndex, assetPath)");
  // the branch ends where the page middleware's comment begins
  const after = server.indexOf("// middleware.ts, in front of all three doors a page has");
  expect(branch).toBeGreaterThan(-1);
  expect(read).toBeGreaterThan(branch);
  expect(after).toBeGreaterThan(read);
  // nothing between the branch and its end closes it early: the braces from
  // its opening to the read are all still open ones of its own
  const between = server.slice(branch, read);
  const depth = (between.match(/\{/g)?.length ?? 0) - (between.match(/\}/g)?.length ?? 0);
  expect(depth).toBeGreaterThanOrEqual(2);
});

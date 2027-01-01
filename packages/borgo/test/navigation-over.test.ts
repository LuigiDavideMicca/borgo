// A server page shown over another one (docs/design/navigation-format.md, 7.8): what the build writes of it, and which
// links open there. What it does is e2e/navigation-over.e2e.ts's
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { generateManifest } from "../src/build";
import { planBoundaries } from "../src/boundaries-build";
import { addressesOf, navigationDefine, readNavigation, writeNavigation } from "../src/navigation-build";
import { overs } from "../src/navigation-over";

const SERVER = "export const hydrate = false;\n";
const page = "export default function P() { return null; }";

describe("the build of an app with one", () => {
  const cwd = process.cwd();
  const env = { BORGO_ENGINE: process.env.BORGO_ENGINE, BORGO_NAVIGATION: process.env.BORGO_NAVIGATION };
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const text = (path: string) => Bun.file(join(dir, path)).text();
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-over-"));
    await write("pages/index.tsx", SERVER + page);
    await write("pages/photos/_layout.tsx", "export default function L({ children, modal }) { return [children, modal]; }");
    await write("pages/photos/index.tsx", SERVER + page);
    await write("pages/photos/map.tsx", page);
    await write("pages/photos/plan.tsx", page);
    await write("pages/photos/[id].tsx", SERVER + page);
    await write("pages/photos/(@modal)/default.tsx", page);
    await write("pages/photos/(@modal)/(.)[id].tsx", page);
    await write("pages/photos/(@modal)/(.)map.tsx", page);
    process.chdir(dir);
    Object.assign(process.env, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });
  }, 30_000);
  afterAll(() => {
    process.chdir(cwd);
    for (const [name, was] of Object.entries(env)) was === undefined ? delete process.env[name] : (process.env[name] = was);
    rmSync(dir, { recursive: true, force: true });
  });

  test("it is refused without the switch, in words that name it", async () => {
    for (const off of [{ BORGO_NAVIGATION: "" }, { BORGO_ENGINE: "" }]) {
      Object.assign(process.env, off);
      await expect(generateManifest()).rejects.toThrow(/\(\.\)\[id\]\.tsx intercepts pages\/photos\/\[id\]\.tsx, which says hydrate = false.*BORGO_ENGINE=2 and BORGO_NAVIGATION=1.*\[BORGO_E4006\]/);
      Object.assign(process.env, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" });
    }
  }, 30_000);

  test("with it: from the server pages under the layout to the server page, and nothing of it is in the hydrated pages' bundle", async () => {
    const { overs, serverPages } = await generateManifest();
    expect(overs).toEqual([{ file: "photos/(@modal)/(.)[id].tsx", target: "photos/[id].tsx", layout: "photos/_layout.tsx", slot: "modal", ways: [{ from: ["/photos", "/photos/:id"], to: ["/photos/:id"] }] }]);
    expect(serverPages.map((one) => one.file).sort()).toEqual(["index.tsx", "photos/[id].tsx", "photos/index.tsx"]);
    const [manifest, client] = [await text(".borgo/routes.gen.tsx"), await text(".borgo/client-routes.gen.ts")];
    expect([manifest.includes("(.)[id]"), manifest.includes("(.)map"), client.includes("(.)[id]"), client.includes("(.)map")]).toEqual([true, true, false, true]);
  }, 30_000);

  test("from hydrated pages alone it is refused, with the switch too: nothing would ever show it", async () => {
    await write("pages/photos/index.tsx", page);
    await write("pages/photos/list/_layout.tsx", "export default function L({ children, modal }) { return [children, modal]; }");
    await write("pages/photos/list/index.tsx", page);
    await write("pages/photos/list/(@modal)/default.tsx", page);
    await write("pages/photos/list/(@modal)/(..)[id].tsx", page);
    await expect(generateManifest()).rejects.toThrow(/list\/\(@modal\)\/\(\.\.\)\[id\]\.tsx intercepts pages\/photos\/\[id\]\.tsx, .* every page under its layout hydrates.*\[BORGO_E4006\]/);
    rmSync(join(dir, "pages/photos/list"), { recursive: true, force: true });
    await write("pages/photos/index.tsx", SERVER + page);
  }, 30_000);

  test("the pages it may be shown over have one client component more, and no other page has", async () => {
    const pages = ["index.tsx", "photos/index.tsx"].map((file) => ({ file, roots: [`pages/${file}`] }));
    const plan = await planBoundaries(dir, ".borgo", pages, { ordered: true, places: ["photos/index.tsx"] });
    expect([...plan.entries.keys()]).toEqual(["photos/index.tsx"]);
    expect(plan.classified.pages["photos/index.tsx"]!.modules).toEqual([{ file: fileURLToPath(new URL("../src/navigation-place.ts", import.meta.url)), names: ["Place"] }]);
    expect((await planBoundaries(dir, ".borgo", pages, { ordered: true })).entries.size).toBe(0);
    // a link that opens over the page is React's from the start: such a page does not wait to be near, and another does
    await write("components/Near.tsx", '"use client";\nexport const hydrate = "visible";\nexport const Near = () => null;');
    for (const file of ["pages/near.tsx", "pages/photos/near.tsx"]) await write(file, `import { Near } from "${file.includes("photos") ? "../" : ""}../components/Near";\n${SERVER}export default () => <Near />;`);
    const both = await planBoundaries(dir, ".borgo", ["near.tsx", "photos/near.tsx"].map((file) => ({ file, roots: [`pages/${file}`] })), { ordered: true, places: ["photos/near.tsx"] });
    expect(["near.tsx", "photos/near.tsx"].map((file) => both.classified.pages[file]!.waits)).toEqual([true, undefined]);
    for (const file of ["pages/near.tsx", "pages/photos/near.tsx", "components/Near.tsx"]) rmSync(join(dir, file));
  }, 30_000);
});

test("the addresses of a route, as the browser is told of them", () => {
  const is = (pattern: string, ...paths: string[]) => paths.filter((path) => new RegExp(addressesOf([pattern])).test(path));
  expect(is("/photos/:id", "/photos/1", "/photos/1/", "/photos/a b", "/photos", "/photos/1/2", "/x/photos/1")).toEqual(["/photos/1", "/photos/1/", "/photos/a b"]);
  expect(is("/docs/:rest+", "/docs/a", "/docs/a/b", "/docs", "/docsa")).toEqual(["/docs/a", "/docs/a/b"]);
  expect(is("/docs/:rest*", "/docs", "/docs/", "/docs/a/b", "/docsa")).toEqual(["/docs", "/docs/", "/docs/a/b"]);
  expect(is("/", "/", "/a", "//")).toEqual(["/"]);
  // (a name of a folder is a name, whatever it means to a RegExp)
  expect(is("/a.b/(x)+/$", "/a.b/(x)+/$", "/aXb/(x)+/$", "/a.b/x/$")).toEqual(["/a.b/(x)+/$"]);
  const { may } = overs([[addressesOf(["/photos", "/photos/:id"]), addressesOf(["/photos/:id"])]]);
  expect([may("/photos?q=1", "/photos/%31"), may("/photos/2", "/photos/1"), may("/two", "/photos/1"), may("/photos", "/photos"), may("/photos", "/%")]).toEqual([true, true, false, false, false]);
});

test("the record of a build says what is shown, and a bundle whether there is any", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-over-"));
  try {
    const record = { build: "0123456789abcdef", client: "nav-abc123.js", overs: { "a/_layout.tsx@modal a/b.tsx": "a/(@modal)/(.)b.tsx" }, routes: {}, templates: {} };
    writeNavigation(dir, record);
    expect(readNavigation(dir)).toEqual(record);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect([navigationDefine(true), navigationDefine(true, true)].map((one) => one["globalThis.__BORGO_OVERS__"])).toEqual(["false", "true"]);
});

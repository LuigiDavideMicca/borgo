import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkPackages, type DoctorEnv } from "../src/doctor";
import { definePackage } from "../src/packages";
import { mergePackageContent } from "../src/packages-content";
import { buildDevPanels, DEV_PANELS_ENTRY } from "../src/packages-panels";
import { packageCommands } from "../src/packages-cli";
import { packagesRuntime } from "../src/packages-runtime";
import { definePackages } from "../src/packages";
import { parseContent } from "../src/content-runtime";

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-packages-tools-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const doctorEnv = (over: Partial<DoctorEnv>): DoctorEnv =>
  ({ exists: (path: string) => path === "packages.ts", readFile: () => null, borgoVersion: "2.0.0", ...over }) as DoctorEnv;

describe("borgo doctor and the packages", () => {
  test("no packages.ts, no check", async () => {
    expect(await checkPackages(doctorEnv({ exists: () => false }))).toBeNull();
  });

  test("a package whose range holds this borgo passes, and is named", async () => {
    const check = await checkPackages(doctorEnv({ packages: async () => [{ name: "cms", borgo: "^2.0.0", version: "1.2.0" }] }));
    expect(check).toMatchObject({ name: "packages", ok: true });
    expect(check!.detail).toContain("cms 1.2.0 (borgo ^2.0.0)");
  });

  test("a range this borgo is outside of fails, with the code of the build's refusal", async () => {
    const check = await checkPackages(doctorEnv({ packages: async () => [{ name: "cms", borgo: "^3.0.0" }, { name: "ok", borgo: "*" }] }));
    expect(check).toMatchObject({ ok: false, code: "BORGO_E8011" });
    expect(check!.detail).toBe("cms is built for borgo ^3.0.0, and this is borgo 2.0.0");
    expect(check!.fix).toContain("install a version of cms made for borgo 2.0.0");
  });

  test("a packages.ts that cannot be read falls back on the build's record, and fails without one", async () => {
    const broken = async () => {
      throw new Error("packages.ts did not load");
    };
    const recorded = await checkPackages(
      doctorEnv({ packages: broken, readFile: (path) => (path === ".borgo/packages.json" ? JSON.stringify({ packages: [{ name: "cms", borgo: "^1.0.0" }] }) : null) }),
    );
    expect(recorded).toMatchObject({ ok: false, code: "BORGO_E8011" });
    expect(await checkPackages(doctorEnv({ packages: broken }))).toMatchObject({ ok: false, code: "BORGO_E8001" });
  });
});

describe("the collections of a package", () => {
  const notes = definePackage({ name: "cms", borgo: "*", content: { "cms-notes": () => [{ slug: "a", data: { title: "A" } }, { slug: "b/c" }] } });

  test("are written beside the app's own, as data", async () => {
    const dir = tmp();
    mkdirSync(join(dir, ".borgo"));
    writeFileSync(join(dir, ".borgo/content.json"), JSON.stringify({ collections: { posts: { entries: [] } } }));
    expect(await mergePackageContent([notes], false, dir, true)).toEqual(["cms-notes"]);
    const built = parseContent(readFileSync(join(dir, ".borgo/content.json"), "utf8")) as unknown as { collections: Record<string, { entries: Array<Record<string, unknown>>; kind: string }> };
    expect(Object.keys(built.collections)).toEqual(["posts", "cms-notes"]);
    expect(built.collections["cms-notes"]!.kind).toBe("data");
    expect(built.collections["cms-notes"]!.entries).toEqual([
      { collection: "cms-notes", slug: "a", id: "a", file: "package:cms", data: { title: "A" } },
      { collection: "cms-notes", slug: "b/c", id: "c", file: "package:cms", data: {} },
    ]);
  });

  test("never merge into a collection of the app's, and never under a name that is not the package's", async () => {
    const dir = tmp();
    mkdirSync(join(dir, ".borgo"));
    writeFileSync(join(dir, ".borgo/content.json"), JSON.stringify({ collections: { "cms-notes": { entries: [] } } }));
    expect(mergePackageContent([notes], false, dir, true)).rejects.toThrow(/already has[\s\S]*BORGO_E8008/);
    expect(() => definePackage({ name: "cms", borgo: "*", content: { posts: () => [] } })).toThrow(/"cms-posts"[\s\S]*BORGO_E8008|BORGO_E8008/);
  });

  test("a slug twice, or data JSON cannot carry, is refused by entry", async () => {
    const twice = definePackage({ name: "cms", borgo: "*", content: { cms: () => [{ slug: "a" }, { slug: "a" }] } });
    expect(mergePackageContent([twice], false, tmp(), false)).rejects.toThrow(/content\.cms\(\)\[1\][\s\S]*BORGO_E8008/);
  });

  test("the file a package left is removed when no package has a collection and the app has no content.ts", async () => {
    const dir = tmp();
    await mergePackageContent([notes], false, dir, false);
    expect(existsSync(join(dir, ".borgo/content.json"))).toBe(true);
    await mergePackageContent([], false, dir, false);
    expect(existsSync(join(dir, ".borgo/content.json"))).toBe(false);
  });
});

describe("dev panels", () => {
  const dir = tmp();
  writeFileSync(join(dir, "panel.ts"), "export default (root: HTMLElement) => { root.textContent = 'views'; };\n");
  const pkg = definePackage({ name: "stats", borgo: "*", dev: { panels: [{ id: "stats-views", title: "Views", entry: pathToFileURL(join(dir, "panel.ts")) }] } });

  test("borgo dev bundles each panel and the script that lists them; a production build removes them", async () => {
    const out = join(dir, "assets");
    expect(await buildDevPanels([pkg], true, out)).toEqual(["borgo-panel-stats-views.js", DEV_PANELS_ENTRY]);
    const lister = readFileSync(join(out, DEV_PANELS_ENTRY), "utf8");
    expect(lister).toContain('"src":"/assets/borgo-panel-stats-views.js"');
    expect(lister).toContain("attachShadow");
    expect(readFileSync(join(out, "borgo-panel-stats-views.js"), "utf8")).toContain("views");
    expect(await buildDevPanels([pkg], false, out)).toEqual([]);
    expect(existsSync(join(out, DEV_PANELS_ENTRY))).toBe(false);
    expect(existsSync(join(out, "borgo-panel-stats-views.js"))).toBe(false);
  });

  test("the document loads the lister under borgo dev alone", () => {
    const list = definePackages([pkg]);
    expect(packagesRuntime(list, { dev: true, origin: "" }).headHtml).toContain('<script type="module" src="/assets/borgo-panels.js" data-borgo-dev></script>');
    expect(packagesRuntime(list, { dev: false, origin: "" }).headHtml).toBe("");
  });

  test("an entry that is not there is refused by package and panel", async () => {
    const gone = definePackage({ name: "stats", borgo: "*", dev: { panels: [{ id: "stats-views", title: "Views", entry: pathToFileURL(join(dir, "nope.ts")) }] } });
    expect(buildDevPanels([gone], true, join(dir, "assets2"))).rejects.toThrow(/package stats: dev\.panels stats-views[\s\S]*BORGO_E8009/);
  });
});

describe("borgo <package> <command>", () => {
  test("the commands of both halves, by package", () => {
    const pkg = definePackage({ name: "stats", borgo: "*", commands: { where: () => 0 } });
    const go = [{ name: "stats", commands: ["prune"] }, { name: "mail", commands: [] }] as unknown as Parameters<typeof packageCommands>[1];
    expect(packageCommands([pkg], go)).toEqual([
      { name: "stats", ts: ["where"], go: ["prune"] },
      { name: "mail", ts: [], go: [] },
    ]);
  });
});

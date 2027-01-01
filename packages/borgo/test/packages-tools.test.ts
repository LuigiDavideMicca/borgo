import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkPackageTypes, checkPackages, type DoctorEnv } from "../src/doctor";
import { appName, createdConventionLines, terminalSafe } from "../src/packages-conventions";
import { PACKAGE_TYPES_INCLUDE, coversPackageTypes, tsconfigInclude, withPackageTypes } from "../src/packages-types";
import { definePackage } from "../src/packages";
import { buildContent } from "../src/content-run";
import { packageCollections, readPackageContentFolders, withPackageCollections } from "../src/packages-content";
import { buildDevPanels, DEV_PANELS_DIR } from "../src/packages-panels";
import { DEV_PANELS_CLIENT, devPanels, panelKey } from "../src/dev-panels";
import { packageCommands } from "../src/packages-cli";
import { packagesRuntime } from "../src/packages-runtime";
import { bootText } from "../src/packages-lock";
import type { PackageRecord } from "../src/packages";
import { definePackages } from "../src/packages";
import { parseContent } from "../src/content-runtime";

// what the build writes into the manifest of each record: the boot takes no list without it
const checkedOf = (list: readonly PackageRecord[], dev: boolean) => Object.fromEntries(list.map((one) => [one.name, bootText(one, dev)]));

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
    expect(check).toMatchObject({ ok: false, code: "BORGO_E9011" });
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
    expect(recorded).toMatchObject({ ok: false, code: "BORGO_E9011" });
    expect(await checkPackages(doctorEnv({ packages: broken }))).toMatchObject({ ok: false, code: "BORGO_E9001" });
  });
});

describe("the collections of a package", () => {
  // an app and a package beside it, each a folder with a package.json
  const world = () => {
    const root = tmp();
    const app = join(root, "app");
    const pkg = join(root, "cms");
    mkdirSync(join(app, ".borgo"), { recursive: true });
    mkdirSync(join(pkg, "content", "notes"), { recursive: true });
    writeFileSync(join(app, "package.json"), "{}");
    writeFileSync(join(pkg, "package.json"), "{}");
    writeFileSync(join(pkg, "content", "notes", "hello.md"), "---\ntitle: Hello\n---\n\nSome **bold** words.\n");
    return { root, app, pkg };
  };
  const src = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "../src", file)).href);
  const packagesTs = (pkg: string, body: string) =>
    `import { definePackage, definePackages } from ${src("index.ts")};\nconst at = (p) => new URL(p, ${JSON.stringify(pathToFileURL(pkg + "/").href)});\nexport default definePackages([definePackage({ name: "cms", borgo: "*", root: at("."), content: ${body} })]);\n`;

  test("are written from the app root, as content.ts writes its own", () => {
    const { app, pkg } = world();
    const cols = packageCollections([{ name: "cms", root: pkg, content: { "cms-notes": { dir: pathToFileURL(join(pkg, "content", "notes")), search: true } } }], app);
    expect(cols).toEqual({ "cms-notes": { dir: "../cms/content/notes", search: true } });
  });

  test("go through the pipeline of content.ts: Markdown rendered, a title, a search index, with no content.ts in the app", async () => {
    const { app, pkg } = world();
    writeFileSync(join(app, "packages.ts"), packagesTs(pkg, `{ "cms-notes": { dir: at("./content/notes"), search: true } }`));
    const folders = withPackageCollections(null, await readPackageContentFolders(app));
    expect(Object.keys(folders!.collections)).toEqual(["cms-notes"]);
    const files = await buildContent({}, "public/assets", app);
    expect(files.some((file) => file.includes("cms-notes"))).toBe(true);
    const built = parseContent(readFileSync(join(app, ".borgo/content.json"), "utf8")) as unknown as { collections: Record<string, { entries: Array<{ slug: string; title: string; html: string }> }> };
    const entry = built.collections["cms-notes"]!.entries[0]!;
    expect(entry.slug).toBe("hello");
    expect(entry.title).toBe("Hello");
    expect(entry.html).toContain("<strong>bold</strong>");
  }, 60_000);

  test("are compiled with the app's own, and a name both have is refused", async () => {
    const { app, pkg } = world();
    mkdirSync(join(app, "content", "posts"), { recursive: true });
    writeFileSync(join(app, "content", "posts", "one.md"), "# One\n");
    writeFileSync(join(app, "content.ts"), `import { defineContent } from ${src("index.ts")};\nexport const content = defineContent({ collections: { posts: { dir: "content/posts" } } });\n`);
    writeFileSync(join(app, "packages.ts"), packagesTs(pkg, `{ "cms-notes": { dir: at("./content/notes") } }`));
    await buildContent({}, "public/assets", app);
    const built = JSON.parse(readFileSync(join(app, ".borgo/content.json"), "utf8")) as { collections: Record<string, unknown> };
    expect(Object.keys(built.collections).sort()).toEqual(["cms-notes", "posts"]);
    expect(() => withPackageCollections({ collections: { "cms-notes": { dir: "content/posts" } } }, { "cms-notes": { dir: "../cms/content/notes" } })).toThrow(/never merged into another[\s\S]*BORGO_E9008/);
  }, 60_000);

  test("a name that is not the package's, a relative folder and a folder of the app are refused", () => {
    const { app, pkg } = world();
    const dir = pathToFileURL(join(pkg, "content", "notes"));
    expect(() => packageCollections([{ name: "cms", root: pkg, content: { posts: { dir } } }], app)).toThrow(/not a name of this package[\s\S]*BORGO_E9008/);
    expect(() => packageCollections([{ name: "cms", root: pkg, content: { cms: { dir: "content/notes" } } }], app)).toThrow(/an absolute path or a file: URL[\s\S]*BORGO_E9008/);
    mkdirSync(join(app, "content"), { recursive: true });
    expect(() => packageCollections([{ name: "cms", root: pkg, content: { cms: { dir: pathToFileURL(join(app, "content")) } } }], app)).toThrow(/outside the package's own folder[\s\S]*BORGO_E9008/);
    // a root that would hold the app's folder is refused before any collection is read
    expect(() => packageCollections([{ name: "cms", root: app, content: { cms: { dir: pathToFileURL(join(app, "content")) } } }], app)).toThrow(/root[\s\S]*BORGO_E9022/);
    expect(() => packageCollections([{ name: "cms", content: { cms: { dir } } }], app)).toThrow(/root: new URL[\s\S]*BORGO_E9022/);
    expect(() => definePackage({ name: "cms", borgo: "*", content: { posts: { dir } } })).toThrow(/BORGO_E9008/);
    expect(() => definePackage({ name: "cms", borgo: "*", content: { cms: (() => []) as never } })).toThrow(/as content\.ts writes one[\s\S]*BORGO_E9008/);
  });

  test("a folder that is a link out of the package is refused", () => {
    const { root, app, pkg } = world();
    const outside = join(root, "secrets");
    mkdirSync(outside);
    writeFileSync(join(outside, "key.md"), "# key\n");
    try {
      symlinkSync(outside, join(pkg, "content", "linked"), "junction");
    } catch {
      return; // a machine that cannot make links
    }
    expect(() => packageCollections([{ name: "cms", root: pkg, content: { cms: { dir: pathToFileURL(join(pkg, "content", "linked")) } } }], app)).toThrow(/BORGO_E9008/);
    // and a path that climbs out of the package by itself
    writeFileSync(join(root, "package.json"), "{}");
    expect(() => packageCollections([{ name: "cms", root: pkg, content: { cms: { dir: join(pkg, "..", "secrets") } } }], app)).toThrow(/a folder of the app itself|outside the package[\s\S]*BORGO_E9008/);
  });
});

describe("dev panels", () => {
  const dir = tmp();
  // the panel is a file of the package, which node_modules holds: an entry among the app's own files is refused
  mkdirSync(join(dir, "node_modules", "stats"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "stats", "package.json"), `{"name":"stats"}`);
  writeFileSync(join(dir, "node_modules", "stats", "panel.ts"), "export default (root: HTMLElement) => { root.textContent = 'views'; };\n");
  const pkg = definePackage({ name: "stats", borgo: "*", root: join(dir, "node_modules", "stats"), dev: { panels: [{ id: "stats-views", title: "Views", entry: pathToFileURL(join(dir, "node_modules", "stats", "panel.ts")) }] } });

  test("borgo dev bundles each panel beside the generated files, never among the public assets; a production build removes them", async () => {
    mkdirSync(join(dir, "public", "assets"), { recursive: true });
    writeFileSync(join(dir, "public", "assets", "borgo-panels.js"), "old");
    expect(await buildDevPanels([pkg], true, dir)).toEqual([{ id: "stats-views", title: "Views", package: "stats" }]);
    expect(readFileSync(join(dir, DEV_PANELS_DIR, "stats-views.js"), "utf8")).toContain("views");
    expect(JSON.parse(readFileSync(join(dir, DEV_PANELS_DIR, "index.json"), "utf8"))).toEqual([{ id: "stats-views", title: "Views", package: "stats" }]);
    expect(readdirSync(join(dir, "public", "assets"))).toEqual([]);
    expect(await buildDevPanels([pkg], false, dir)).toEqual([]);
    expect(existsSync(join(dir, DEV_PANELS_DIR))).toBe(false);
  });

  test("the document loads the bar of the dev tools under borgo dev alone", () => {
    const list = definePackages([pkg]);
    expect(packagesRuntime(list, { dev: true, origin: "", checked: checkedOf(list, true) }).headHtml).toContain('<script type="module" src="/__borgo/dev/panels.js" data-borgo-dev></script>');
    expect(packagesRuntime(list, { dev: false, origin: "", checked: checkedOf(list, false) }).headHtml).toBe("");
  });

  test("an entry that is not there is refused by package and panel", async () => {
    const gone = definePackage({ name: "stats", borgo: "*", dev: { panels: [{ id: "stats-views", title: "Views", entry: pathToFileURL(join(dir, "nope.ts")) }] } });
    expect(buildDevPanels([gone], true, tmp())).rejects.toThrow(/package stats: dev\.panels stats-views[\s\S]*BORGO_E9009/);
  });

  describe("who is served them", () => {
    const TOKEN = "t".repeat(32);
    const ask = (path: string, headers: Record<string, string> = {}, behindFront = true, method = "GET") => {
      const url = new URL(`http://127.0.0.1:3000${path}`);
      return devPanels(new Request(url, { method, headers: { host: "127.0.0.1:3000", ...headers } }), url, { root: dir, behindFront, token: TOKEN });
    };
    const DEV = { "x-borgo-dev-caller": "1" };

    test("not an address of the panels is nobody's here", () => {
      expect(ask("/__borgo/dev/errors.json", DEV)).toBeNull();
      expect(ask("/assets/borgo-panels.js", DEV)).toBeNull();
    });

    test("a caller the front did not say is the developer is told 403 for the bar, the list and a module", async () => {
      await buildDevPanels([pkg], true, dir);
      const key = panelKey("stats-views", TOKEN);
      for (const path of ["/__borgo/dev/panels.js", "/__borgo/dev/panels.json", `/__borgo/dev/panels/stats-views.js?k=${key}`]) {
        expect(ask(path, { "x-borgo-dev": TOKEN })!.status).toBe(403);
        // a page of another site, and a name that is not a loopback one
        expect(ask(path, { ...DEV, "x-borgo-dev": TOKEN, "sec-fetch-site": "cross-site" })!.status).toBe(403);
        expect(ask(path, { ...DEV, "x-borgo-dev": TOKEN, host: "dev.example.com" })!.status).toBe(403);
        // with no front before it, a proxy's header says a proxy is there
        expect(ask(path, { "x-borgo-dev": TOKEN, "x-forwarded-for": "203.0.113.9" }, false)!.status).toBe(403);
        expect(ask(path, { ...DEV, "x-borgo-dev": TOKEN }, true, "POST")!.status).toBe(405);
      }
    });

    test("the list asks for the session's token, and gives each module an address with a key of its own", async () => {
      await buildDevPanels([pkg], true, dir);
      expect(ask("/__borgo/dev/panels.json", DEV)!.status).toBe(403);
      expect(ask("/__borgo/dev/panels.json", { ...DEV, "x-borgo-dev": "x".repeat(32) })!.status).toBe(403);
      const answer = ask("/__borgo/dev/panels.json", { ...DEV, "x-borgo-dev": TOKEN })!;
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      const key = panelKey("stats-views", TOKEN);
      expect(await answer.json()).toEqual({ version: 1, panels: [{ id: "stats-views", title: "Views", package: "stats", src: `/__borgo/dev/panels/stats-views.js?k=${key}` }] });
      expect(key).not.toContain(TOKEN);
    });

    test("a module is given by its key, and nothing else of the folder by any", async () => {
      await buildDevPanels([pkg], true, dir);
      const key = panelKey("stats-views", TOKEN);
      const module = ask(`/__borgo/dev/panels/stats-views.js?k=${key}`, DEV)!;
      expect(module.status).toBe(200);
      expect(module.headers.get("content-type")).toContain("text/javascript");
      expect(await module.text()).toContain("views");
      expect(ask("/__borgo/dev/panels/stats-views.js", DEV)!.status).toBe(403);
      expect(ask(`/__borgo/dev/panels/stats-views.js?k=${panelKey("stats-views", "other")}`, DEV)!.status).toBe(403);
      expect(ask(`/__borgo/dev/panels/index.js?k=${panelKey("index", TOKEN)}`, DEV)!.status).toBe(404);
      expect(ask(`/__borgo/dev/panels/..%2F..%2Fpackage.js?k=${key}`, DEV)!.status).toBe(404);
    });

    test("the bar is borgo's own script: it names no package, and asks for the list with the page's token", async () => {
      const bar = await ask("/__borgo/dev/panels.js", DEV)!.text();
      expect(bar).toBe(DEV_PANELS_CLIENT);
      expect(bar).not.toContain("stats");
      expect(bar).toContain('"X-Borgo-Dev": token');
      expect(bar).toContain("view.attachShadow");
    });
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

describe("the types packages write, and tsconfig.json", () => {
  const TEMPLATE = `{\n  "compilerOptions": { "strict": true },\n  // the generated types, named: "**/*" skips a folder that starts with a dot\n  "include": ["**/*", ".borgo/api-types.d.ts"],\n  "exclude": ["node_modules"]\n}\n`;
  const LINES = `{\r\n  "include": [\r\n    "**/*", // every file\r\n    ".borgo/api-types.d.ts"\r\n  ]\r\n}\r\n`;

  test("the include is read past comments and trailing commas", () => {
    expect(tsconfigInclude(TEMPLATE)).toEqual(["**/*", ".borgo/api-types.d.ts"]);
    expect(tsconfigInclude(`{ "include": ["a", /* b */ "https://x//y",], }`)).toEqual(["a", "https://x//y"]);
    expect(tsconfigInclude(`{ "compilerOptions": {} }`)).toBeNull();
  });

  test("a pattern that reaches the folder covers it, and the app's own files do not", () => {
    expect(coversPackageTypes(["**/*", ".borgo/api-types.d.ts"])).toBe(false);
    // ".borgo" has a dot in it: to tsc the name of a file, and there is none
    for (const one of [".borgo", ".borgo/**", ".borgo/packages/*"]) expect(coversPackageTypes(["**/*", one])).toBe(false);
    for (const one of [PACKAGE_TYPES_INCLUDE, "./.borgo/packages/", ".borgo/**/*", ".borgo/packages/**/*"]) expect(coversPackageTypes(["**/*", one])).toBe(true);
  });

  test("the pattern is added at the end of the list, in the file's own hand", () => {
    expect(withPackageTypes(TEMPLATE)).toBe(TEMPLATE.replace('".borgo/api-types.d.ts"]', '".borgo/api-types.d.ts", ".borgo/packages/**/*.d.ts"]'));
    expect(withPackageTypes(LINES)).toBe(LINES.replace('".borgo/api-types.d.ts"\r\n', '".borgo/api-types.d.ts",\r\n    ".borgo/packages/**/*.d.ts"\r\n'));
    expect(tsconfigInclude(withPackageTypes(LINES)!)).toEqual(["**/*", ".borgo/api-types.d.ts", PACKAGE_TYPES_INCLUDE]);
    expect(withPackageTypes(`{ "include": [] }`)).toBe(`{ "include": [".borgo/packages/**/*.d.ts"] }`);
    expect(withPackageTypes(`{ // "include": ["x"]\n "extends": "./base.json" }`)).toBeNull();
  });

  test("doctor fails when packages write types the tsconfig does not include, with the fix", () => {
    const env = (tsconfig: string | null, files: string[]) =>
      ({ exists: (path: string) => path === ".borgo/packages", listTree: () => files, readFile: (path: string) => (path === "tsconfig.json" ? tsconfig : null) }) as unknown as DoctorEnv;
    expect(checkPackageTypes(env(TEMPLATE, []))).toBeNull();
    expect(checkPackageTypes(env(null, ["cms/cms.d.ts"]))).toBeNull();
    const failing = checkPackageTypes(env(TEMPLATE, ["cms\\cms.d.ts"]))!;
    expect(failing).toMatchObject({ ok: false, code: "BORGO_E6025" });
    expect(failing.detail).toContain(".borgo/packages/cms/cms.d.ts");
    expect(failing.fix).toContain("borgo upgrade --write");
    expect(checkPackageTypes(env(withPackageTypes(TEMPLATE), ["cms/cms.d.ts"]))).toMatchObject({ ok: true });
  });
});

describe("an app with no sitemap.ts, feeds.ts or llms.ts", () => {
  // a package adds the addresses of its own pages, and no others: it mounts some
  const home = tmp();
  mkdirSync(join(home, "pages"), { recursive: true });
  writeFileSync(join(home, "package.json"), "{}");
  const pkg = definePackage({
    name: "cms",
    borgo: "*",
    pages: { dir: pathToFileURL(join(home, "pages")), mount: "/cms" },
    sitemap: () => [{ path: "/cms/hello" }],
    feeds: () => [{ feed: "/feed.xml", title: "Hello", path: "/cms/hello", date: "2026-01-02" }],
    llms: () => [{ title: "Hello", path: "/cms/hello" }],
  });
  const list = definePackages([pkg]);

  test("the packages' entries make the file, of their entries alone, where an origin is known", async () => {
    const made = packagesRuntime(list, { dev: false, origin: "https://a.example", checked: checkedOf(list, false) });
    const sitemap = made.sitemap(undefined)!;
    expect(sitemap.routes).toBe(false);
    expect(await sitemap.entries!({} as never)).toEqual([{ path: "/cms/hello" }]);
    const feeds = made.feeds(undefined)!;
    expect(feeds.feeds.map((feed) => feed.path)).toEqual(["/feeds/cms.xml"]);
    expect(await feeds.feeds[0]!.items({} as never)).toEqual([{ title: "Hello", url: "/cms/hello", date: "2026-01-02" }]);
    const llms = made.llms(undefined)!;
    expect(typeof llms.title).toBe("string");
    expect(await (llms.sections as (ctx: never) => Promise<unknown>)({} as never)).toEqual([{ title: "cms", links: [{ title: "Hello", url: "/cms/hello" }] }]);
    expect(made.notes).toEqual([]);
  });

  test("without an origin nothing is made, and the boot is told what to set", () => {
    const made = packagesRuntime(list, { dev: false, origin: null, checked: checkedOf(list, false) });
    expect(made.sitemap(undefined)).toBeUndefined();
    expect(made.feeds(undefined)).toBeUndefined();
    expect(made.llms(undefined)).toBeUndefined();
    expect(made.notes).toHaveLength(3);
    expect(made.notes[0]).toContain("cms adds to sitemap.ts, which the app does not have");
    expect(made.notes[0]).toContain("BORGO_ORIGIN");
  });

  test("the app's own file is added to, as before", async () => {
    const made = packagesRuntime(list, { dev: false, origin: null, checked: checkedOf(list, false) });
    const own = made.sitemap({ entries: () => [{ path: "/mine" }] })!;
    expect(await own.entries!({} as never)).toEqual([{ path: "/mine" }, { path: "/cms/hello" }]);
    expect(made.notes).toEqual([]);
  });

  test("the build says which files the packages make", () => {
    const dir = tmp();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@acme/shop" }));
    writeFileSync(join(dir, "llms.ts"), "");
    const lines = createdConventionLines([{ name: "cms", sitemap: true, feeds: true, llms: true }, { name: "stats", sitemap: true }], dir).join("\n");
    expect(lines).toContain("/sitemap.xml is made by packages cms, stats");
    expect(lines).toContain("/feeds/cms.xml is made by package cms");
    expect(lines).not.toContain("llms.txt");
    expect(createdConventionLines([{ name: "cms" }], dir)).toEqual([]);
    expect(appName(dir)).toBe("shop");
  });
});

describe("a string of a package on a terminal", () => {
  test("carries no escape sequence, control character, line break or hidden character", () => {
    expect(terminalSafe("cms\u001b[2J\u001b[31mred\u001b]0;title\u0007 ok\r\nnext\u202egnp.exe\u200b")).toBe("cmsred ok  nextgnp.exe");
    expect(terminalSafe("x".repeat(300)).length).toBe(200);
  });
});

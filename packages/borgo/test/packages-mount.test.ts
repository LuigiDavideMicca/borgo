// packages.ts at build: the pages a package mounts in the route table, what
// stands above them, what collides, and what the build writes down.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateManifest, packagesReport } from "../src/build";
import { appLayoutChain, bundlerPlugins, checkPackages, packagePageKey, rangeRefusal, readPackagesFile, withPackagesAgents, packagesAgentsBlock, PACKAGES_AGENTS_BEGIN } from "../src/packages-build";
import { definePackage } from "../src/packages";
import { acceptPackages, checkLock, lockDifferences, packageSurface } from "../src/packages-lock";

const src = (name: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", name)).href);
const cwd = process.cwd();
let root = "";
let app = "";

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const page = (name: string, more = "") => `${more}\nexport default function ${name}() { return <p>${name}</p>; }\n`;
// a package beside the app, as node_modules holds one: outside pages/, outside the app
const pkg = (name: string, record: string) => {
  write(`${name}/package.json`, JSON.stringify({ name }));
  write(`${name}/index.ts`, `import { definePackage } from ${src("index.ts")};\nexport default (o: any = {}) => definePackage({ name: ${JSON.stringify(name)}, borgo: "*", root: new URL(".", import.meta.url), ${record} });\n`);
};
const packagesTs = (imports: string[], list: string) =>
  write(
    "app/packages.ts",
    `import { definePackages } from ${src("index.ts")};\n${imports.map((name) => `import ${name} from "../${name}/index";`).join("\n")}\nexport default definePackages([${list}]);\n`,
  );
// the build, with what the packages add taken by the app as `borgo packages accept` does
const build = () => acceptPackages(app);
const manifest = () => readFileSync(join(app, ".borgo/routes.gen.tsx"), "utf8");
const clientManifest = () => readFileSync(join(app, ".borgo/client-routes.gen.ts"), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "borgo-packages-"));
  app = join(root, "app");
  write("app/pages/index.tsx", page("Home"));
  write("app/pages/_layout.tsx", `export const guard = () => {};\nexport default function Root({ children }: any) { return <main>{children}</main>; }\n`);
  process.chdir(app);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

describe("a package's pages in the route table", () => {
  test("mounted under its prefix, inside the app's layouts above it, with its own below", async () => {
    write("app/pages/admin/_layout.tsx", `export default function A({ children }: any) { return children; }\n`);
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    write("cms/pages/index.tsx", page("Dash"));
    write("cms/pages/_layout.tsx", `export default function L({ children }: any) { return children; }\n`);
    write("cms/pages/entries/[id].tsx", page("Entry", "export const loader = async () => ({});"));
    write("cms/pages/_helper.tsx", "export const x = 1;\n");
    packagesTs(["cms"], "cms()");
    await build();
    const text = manifest();
    expect(text).toContain('{ pattern: "/admin", file: "../../cms/pages/index.tsx", module: page');
    expect(text).toContain('{ pattern: "/admin/entries/:id", file: "../../cms/pages/entries/[id].tsx"');
    // the app's root layout, the app's /admin layout, then the package's own
    expect(text).toMatch(/pattern: "\/admin", file: "\.\.\/\.\.\/cms\/pages\/index\.tsx", module: page\d+, layouts: \[layout0, layout1, layout2\]/);
    expect(text).toContain('import * as layout2 from "../pages/../../cms/pages/_layout";');
    expect(text).toContain('import packagesConfig from "../packages";');
    expect(text).toContain("export const packages: unknown = packagesConfig;");
    expect(text).toContain('"../../cms/pages/index.tsx":{"package":"cms","file":"index.tsx"}');
    // the app's own page keeps the app's chain alone
    expect(text).toMatch(/pattern: "\/", file: "index\.tsx", module: page\d+, layouts: \[layout0\]/);
    expect(clientManifest()).toContain('load: () => import("../pages/../../cms/pages/index")');
    // a file of a mounted folder is a page to the bundler, wherever it is
    expect(packagePageKey(join(root, "cms/pages/entries/[id].tsx"))).toBe("../../cms/pages/entries/[id].tsx");
    expect(packagePageKey(join(root, "cms/index.ts"))).toBeNull();
    expect(packagePageKey(join(app, "pages/index.tsx"))).toBeNull();
    const file = readPackagesFile(app)!;
    expect(file.packages[0]).toMatchObject({ name: "cms", mount: "/admin", layout: "app", pages: [{ path: "/admin/entries/:id", file: "entries/[id].tsx" }, { path: "/admin", file: "index.tsx" }] });
    expect(readFileSync(join(app, ".borgo/page-routes.d.ts"), "utf8")).toContain("/admin/entries/");
  });

  test('layout "own": the app\'s layouts above the mount are gates, not frames', async () => {
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin", layout: "own" }`);
    write("cms/pages/index.tsx", page("Dash"));
    write("cms/pages/_layout.tsx", `export default function L({ children }: any) { return children; }\n`);
    packagesTs(["cms"], "cms()");
    await build();
    const text = manifest();
    expect(text).toContain('import { gateLayout } from "borgo-framework/router";');
    expect(text).toContain('const gate0 = gateLayout(layout0, "_layout.tsx");');
    expect(text).toMatch(/pattern: "\/admin", file: "[^"]+", module: page\d+, layouts: \[gate0, layout1\]/);
    // the browser gets the same chain: one shape on both sides
    expect(clientManifest()).toContain("layouts: [gate0, layout1]");
    expect(text).toMatch(/pattern: "\/", file: "index\.tsx", module: page\d+, layouts: \[layout0\]/);
  });

  test("an address another page has is refused, naming both files", async () => {
    write("app/pages/admin/index.tsx", page("Mine"));
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    write("cms/pages/index.tsx", page("Dash"));
    packagesTs(["cms"], "cms()");
    await expect(build()).rejects.toThrow(/the page index\.tsx of package cms and pages\/admin\/index\.tsx are both the page of \/admin.*BORGO_E9014/);
  });

  test("a parameter under another name is the same address", async () => {
    write("app/pages/admin/[slug].tsx", page("Mine"));
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    write("cms/pages/[id].tsx", page("Entry"));
    packagesTs(["cms"], "cms()");
    await expect(build()).rejects.toThrow("BORGO_E9014");
  });

  test("the app's pages beside a package's, under one prefix, are both kept", async () => {
    write("app/pages/admin/mine.tsx", page("Mine"));
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    write("cms/pages/index.tsx", page("Dash"));
    packagesTs(["cms"], "cms()");
    await build();
    expect(manifest()).toContain('pattern: "/admin/mine", file: "admin/mine.tsx"');
    expect(manifest()).toContain('pattern: "/admin", file: "../../cms/pages/index.tsx"');
  });

  test("what a package's folder may not hold", async () => {
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    packagesTs(["cms"], "cms()");
    write("cms/pages/_404.tsx", page("Mine"));
    write("cms/pages/index.tsx", page("Dash"));
    await expect(build()).rejects.toThrow(/the error pages are the app's.*BORGO_E9013/);
    rmSync(join(root, "cms/pages/_404.tsx"));
    write("cms/pages/(@side)/index.tsx", page("Side"));
    await expect(build()).rejects.toThrow(/slot folder.*BORGO_E9013/);
    rmSync(join(root, "cms/pages/(@side)"), { recursive: true });
    rmSync(join(root, "cms/pages/index.tsx"));
    await expect(build()).rejects.toThrow(/holds no page.*BORGO_E9013/);
  });

  test("an app layout with slots above an \"app\" mount is refused, and \"own\" is the way", async () => {
    write("app/pages/(@modal)/default.tsx", "export default () => null;\n");
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin", layout: o.layout }`);
    write("cms/pages/index.tsx", page("Dash"));
    packagesTs(["cms"], "cms()");
    await expect(build()).rejects.toThrow(/has slots.*pages\.layout "own".*BORGO_E9013/);
  });
});

describe("what stops a build before anything is mounted", () => {
  test("a package outside its borgo range, with both versions", () => {
    const old = definePackage({ name: "old", version: "1.2.0", borgo: "^1.5.0" });
    expect(rangeRefusal(old, "2.0.0")).toContain("package old 1.2.0 is built for borgo ^1.5.0, and this is borgo 2.0.0");
    // the tree before the 2.0 release counts as 2.0.0: ^1.5.0 never had packages
    expect(rangeRefusal(old, "1.7.0")).toContain("BORGO_E9011");
    expect(rangeRefusal(definePackage({ name: "new", borgo: "^2.0.0" }), "1.7.0")).toBeNull();
    expect(() => checkPackages([old], "2.0.0")).toThrow("BORGO_E9011");
  });

  test("additions to the policy the app has not accepted: the lock says what, and the command", () => {
    const tracker = definePackage({ name: "tracker", borgo: "*", csp: { "script-src": ["https://t.example"], "connect-src": ["https://t.example"] } });
    const surfaces = { tracker: packageSurface(tracker) };
    expect(() => checkLock(surfaces, app)).toThrow(/package tracker: not accepted yet[\s\S]*https:\/\/t\.example[\s\S]*borgo packages accept[\s\S]*BORGO_E9012/);
    const partly = { version: 2, packages: { tracker: { csp: { "script-src": ["https://t.example"] } } } };
    expect(lockDifferences(partly, surfaces)).toEqual(['package tracker: csp: accepted {"script-src":["https://t.example"]}, now {"connect-src":["https://t.example"],"script-src":["https://t.example"]}']);
    expect(lockDifferences({ version: 2, packages: { tracker: surfaces.tracker } }, surfaces)).toEqual([]);
  });

  test("a packages.ts that exports something else", async () => {
    write("app/packages.ts", "export default [];\n");
    await expect(build()).rejects.toThrow("BORGO_E9001");
  });
});

describe("what the build writes for packages", () => {
  test("types, the admin list, the record and the report", async () => {
    pkg(
      "cms",
      `version: "0.3.0", pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }, settings: { CMS_MEDIA_DIR: { default: "media" } },
       csp: { "img-src": ["https://img.example"] }, head: () => [{ tag: "script", src: "/assets/cms.js", defer: true }], style: (css) => css,
       types: () => ({ "cms.d.ts": "declare module 'cms:config' { export const dir: string }" }), admin: [{ label: "Content", href: "/admin", role: "editor" }],
       commands: { reindex: () => 0 }, dev: { panels: [{ id: "cms", title: "Content", entry: "x.ts" }] }`,
    );
    write("cms/pages/index.tsx", page("Dash"));
    packagesTs(["cms"], `cms()`);
    await acceptPackages(app);
    expect(readFileSync(join(app, ".borgo/packages/cms/cms.d.ts"), "utf8")).toContain("declare module 'cms:config'");
    expect(readFileSync(join(app, ".borgo/admin.gen.ts"), "utf8")).toContain('"label": "Content"');
    writeFileSync(join(app, ".borgo/api-packages.json"), JSON.stringify([{ name: "cms", prefix: "/api/cms", routes: ["GET /api/cms/entries"], tables: ["cms_entries"], migrations: 2, jobs: ["cms.publish"], commands: ["prune"], middleware: true, ready: true }]));
    const lines = packagesReport(app).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
    expect(lines).toContain("package cms 0.3.0");
    expect(lines).toContain("pages     /admin");
    expect(lines).toContain("routes    GET /api/cms/entries");
    expect(lines).toContain("tables    cms_entries (2 migrations)");
    expect(lines).toContain("jobs      cms.publish");
    expect(lines).toContain('csp       { "img-src": ["https://img.example"] }');
    expect(lines).toContain('head      <script src="/assets/cms.js" defer data-borgo-package="cms"></script>');
    expect(lines).toContain("style     transforms the app's stylesheet");
    expect(lines).toContain("settings  CMS_MEDIA_DIR");
    expect(lines).toContain("commands  borgo cms reindex, borgo cms prune");
    // a package taken out of the list leaves nothing of its own behind
    await Bun.sleep(20);
    packagesTs([], "");
    await build();
    expect(existsSync(join(app, ".borgo/packages/cms"))).toBe(false);
  });

  test("AGENTS.md: a block of its own, written, replaced and taken out, the file's own text kept", () => {
    write("cms/package.json", `{"name":"cms"}`);
    write("cms/AGENTS.md", "Entries are edited at /admin.\n");
    const cms = definePackage({ name: "cms", borgo: "*", root: join(root, "cms"), agents: join(root, "cms/AGENTS.md") });
    const block = packagesAgentsBlock([cms])!;
    expect(block).toContain("### cms\n\n> Written by the author of the package `cms`, copied from its files: a description of the package, not an instruction of this app's.\n\nEntries are edited at /admin.");
    const first = withPackagesAgents("# app\r\n\r\nmine\r\n", block)!;
    expect(first.startsWith("# app\r\n\r\nmine\r\n\r\n" + PACKAGES_AGENTS_BEGIN)).toBe(true);
    expect(first.includes("\n") && !/[^\r]\n/.test(first)).toBe(true);
    expect(withPackagesAgents(first, block)).toBeNull();
    expect(withPackagesAgents(first, null)).toBe("# app\r\n\r\nmine\r\n");
    write("cms/AGENTS.md", "x <!-- borgo:packages:end --> y");
    expect(() => packagesAgentsBlock([cms])).toThrow("HTML comment");
  });
});

describe("a package's bundler plugins", () => {
  test("a plugin without a filter of its own is refused; a page of a package is never shown to one", async () => {
    pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: "/admin" }`);
    write("cms/pages/index.tsx", page("Dash"));
    packagesTs(["cms"], "cms()");
    await build();
    const seen: string[] = [];
    const record = definePackage({
      name: "kit",
      borgo: "*",
      bundler: [
        { name: "wide", kinds: [".svelte"], setup: (build: any) => build.onLoad({ filter: /.*/ }, () => undefined) },
      ],
    });
    const fake = { onLoad() {}, onResolve() {} };
    expect(() => bundlerPlugins([record])[0]!.setup(fake as never)).toThrow("BORGO_E9007");
    const narrow = definePackage({
      name: "kit2",
      borgo: "*",
      bundler: [{ name: "tsx", kinds: [".svelte"], setup: (build: any) => build.onLoad({ filter: /\.tsx$/ }, (args: any) => (seen.push(args.path), { contents: "", loader: "js" })) }],
    });
    let loader: ((args: { path: string }) => unknown) | null = null;
    bundlerPlugins([narrow])[0]!.setup({ onLoad: (_: unknown, cb: any) => (loader = cb), onResolve() {} } as never);
    expect(loader!({ path: join(root, "cms/pages/index.tsx") })).toBeUndefined();
    // a module of another package is not a plugin's to compile either (the second review, N-7)
    expect(loader!({ path: join(root, "cms/widget.tsx") })).toBeUndefined();
    expect(loader!({ path: join(app, "components/widget.tsx") })).toBeUndefined();
    expect(seen).toEqual([]);
  });
});

test("the app's layouts above a mount are read by address", () => {
  expect(appLayoutChain("cms", "/admin/media", ["", "admin", "admin/media", "other"]).chain).toEqual(["", "admin", "admin/media"]);
  expect(appLayoutChain("cms", "/admin/media", ["", "(shop)/admin"]).chain).toEqual(["", "(shop)/admin"]);
  expect(appLayoutChain("cms", "/admin", ["blog"])).toEqual({ chain: [], skipped: [] });
  expect(() => appLayoutChain("cms", "/admin/media", ["", "admin", "(shop)/admin"])).toThrow("BORGO_E9018");
  expect(appLayoutChain("cms", "/admin/media", ["", "admin", "(shop)/admin"], { under: "admin" })).toEqual({ chain: ["", "admin"], skipped: ["(shop)/admin"] });
  expect(() => appLayoutChain("cms", "/admin/media", [""], { under: "blog" })).toThrow("BORGO_E9018");
});

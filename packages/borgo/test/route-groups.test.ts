import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateManifest, groupAddressRefs, refuseUnroutable } from "../src/build";
import { href } from "../src/href";
import { defineI18n } from "../src/i18n";
import { isLocalized, localizeRoutes } from "../src/localized";
import { compareRoutes, filePathToPattern, isRouteGroup, matchRoute, routeGroups } from "../src/router";
import { formatRoutes, routeTable } from "../src/routes";
import { checkRouteGroups, isFailure, type DoctorEnv } from "../src/doctor";

// 2.0: a folder of pages/ whose name is in parentheses holds pages and a
// layout and is no segment of their addresses

describe("a folder in parentheses is no segment of the address", () => {
  const cases: Array<[string, string]> = [
    ["(marketing)/about.tsx", "/about"],
    ["(marketing)/index.tsx", "/"],
    ["(app)/tasks/[id].tsx", "/tasks/:id"],
    ["tasks/(detail)/[id].tsx", "/tasks/:id"],
    ["(a)/(b)/deep.tsx", "/deep"],
    ["(a)/x/(b)/index.tsx", "/x"],
    ["(docs)/docs/[...slug].tsx", "/docs/:slug+"],
    ["(docs)/[[...rest]].tsx", "/:rest*"],
    ["(site)/[lang]/about.tsx", "/:lang/about"],
    ["[lang]/(site)/about.tsx", "/:lang/about"],
    // a file is a page, whatever its name: only a folder is a group
    ["(x).tsx", "/(x)"],
    ["docs/(x).tsx", "/docs/(x)"],
    // parentheses around nothing, or inside a longer name, are a name like any other
    ["()/a.tsx", "/()/a"],
    ["a(b)/c.tsx", "/a(b)/c"],
    ["(a)(b)/c.tsx", "/(a)(b)/c"],
  ];
  for (const [file, pattern] of cases) {
    test(`${file} -> ${pattern}`, () => expect(filePathToPattern(file)).toBe(pattern));
  }

  test("the groups of a file, outermost first", () => {
    expect(routeGroups("(a)/x/(b)/index.tsx")).toEqual(["(a)", "(b)"]);
    expect(routeGroups("about.tsx")).toEqual([]);
    expect(routeGroups("(x).tsx")).toEqual([]);
  });

  // (@name) is a slot of the layout beside it (slots.test.ts): in parentheses
  // and no part of an address, as a group, but no group - it holds no pages
  test("a group's name does not start with @: that folder is a slot", () => {
    for (const folder of ["(@side)", "(@)", "(@ side)", "(@a-b)"]) expect([folder, isRouteGroup(folder)]).toEqual([folder, false]);
    for (const folder of ["(a@b)", "(a)", "(a b)"]) expect([folder, isRouteGroup(folder)]).toEqual([folder, true]);
    // an interceptor's folder is neither: its marker is followed by a name
    for (const folder of ["(.)photo", "(..)cart", "(..)(..)x"]) expect([folder, isRouteGroup(folder)]).toEqual([folder, false]);
    expect(routeGroups("(app)/(@side)/(wide)/index.tsx")).toEqual(["(app)", "(wide)"]);
  });

  test("the order requests try the routes in does not know the groups", () => {
    const files = ["(shop)/[slug].tsx", "(marketing)/about.tsx", "(docs)/docs/[...path].tsx", "index.tsx"];
    const routes = files.map((file) => ({ file, pattern: filePathToPattern(file) })).sort((a, b) => compareRoutes(a.pattern, b.pattern));
    expect(routes.map((r) => r.pattern)).toEqual(["/", "/about", "/:slug", "/docs/:path+"]);
    expect(matchRoute("/about", routes)!.route.file).toBe("(marketing)/about.tsx");
    expect(matchRoute("/shoes", routes)!.route.file).toBe("(shop)/[slug].tsx");
    expect(matchRoute("/docs/a/b", routes)!.params).toEqual({ path: ["a", "b"] });
    expect(matchRoute("/(marketing)/about", routes)).toBeNull();
  });
});

describe("two files of one address stop the build", () => {
  const page = (file: string) => ({ file, pattern: filePathToPattern(file) });

  test("a page in each of two groups", () => {
    expect(() => refuseUnroutable([page("(marketing)/about.tsx"), page("(app)/about.tsx")], () => {})).toThrow(
      "pages/(app)/about.tsx and pages/(marketing)/about.tsx are both the page of /about",
    );
  });

  test("a page in a group and one outside it, and the fix is in the message", () => {
    let message = "";
    try {
      refuseUnroutable([page("index.tsx"), page("(marketing)/index.tsx")], () => {});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("pages/(marketing)/index.tsx and pages/index.tsx are both the page of /");
    expect(message).toContain("a folder in parentheses is a route group");
    expect(message).toContain("move or delete one of the two");
  });

  test("two params of different names at one place are one address", () => {
    expect(() => refuseUnroutable([page("(a)/[id].tsx"), page("(b)/[slug].tsx")], () => {})).toThrow("are both the page of /:slug");
  });

  test("two files outside any group are said, as 1.x said them, and built", () => {
    const said: string[] = [];
    refuseUnroutable([page("a.tsx"), page("a/index.tsx")], (line) => said.push(line));
    expect(said.join("\n")).toContain("both route /a");
  });
});

describe("a group and pages/[lang]/, in both orders", () => {
  const i18n = defineI18n({ languages: ["en", "it"], pathnames: { "/about": { it: "/chi-sono" }, "/work/[slug]": { it: "/lavori/[slug]" } } });
  const routesOf = (files: string[]) =>
    localizeRoutes(files.map((file) => ({ file, pattern: filePathToPattern(file) })), i18n).map((r) => [r.pattern, r.file, r.i18n?.lang]);

  test("is the file under pages/[lang]/, whichever folder is outside", () => {
    expect(isLocalized("(site)/[lang]/about.tsx")).toBe(true);
    expect(isLocalized("[lang]/(site)/about.tsx")).toBe(true);
    expect(isLocalized("(site)/[lang].tsx")).toBe(true);
    expect(isLocalized("(site)/about.tsx")).toBe(false);
    expect(isLocalized("x/(site)/[lang]/about.tsx")).toBe(false);
  });

  test("the group outside: (site)/[lang]/", () => {
    expect(routesOf(["(site)/[lang]/about.tsx", "(site)/[lang]/index.tsx", "(site)/[lang]/work/[slug].tsx"])).toEqual([
      ["/en", "(site)/[lang]/index.tsx", "en"],
      ["/en/about", "(site)/[lang]/about.tsx", "en"],
      ["/it", "(site)/[lang]/index.tsx", "it"],
      ["/it/chi-sono", "(site)/[lang]/about.tsx", "it"],
      ["/en/work/:slug", "(site)/[lang]/work/[slug].tsx", "en"],
      ["/it/lavori/:slug", "(site)/[lang]/work/[slug].tsx", "it"],
    ]);
  });

  test("the group inside: [lang]/(site)/, and two groups under one language", () => {
    expect(routesOf(["[lang]/(site)/about.tsx", "[lang]/(shop)/work/[slug].tsx", "[lang]/(site)/index.tsx"])).toEqual([
      ["/en", "[lang]/(site)/index.tsx", "en"],
      ["/en/about", "[lang]/(site)/about.tsx", "en"],
      ["/it", "[lang]/(site)/index.tsx", "it"],
      ["/it/chi-sono", "[lang]/(site)/about.tsx", "it"],
      ["/en/work/:slug", "[lang]/(shop)/work/[slug].tsx", "en"],
      ["/it/lavori/:slug", "[lang]/(shop)/work/[slug].tsx", "it"],
    ]);
  });

  test("two groups that hold one translated address are refused by name", () => {
    const plain = defineI18n({ languages: ["en", "it"], pathnames: {} });
    const both = ["[lang]/(a)/about.tsx", "(b)/[lang]/about.tsx"].map((file) => ({ file, pattern: filePathToPattern(file) }));
    expect(() => localizeRoutes(both, plain)).toThrow("one address, one page");
  });
});

describe("href() and borgo routes", () => {
  test("href takes the address, which has no group in it", () => {
    expect(href("/tasks/[id]" as never, { id: 7 } as never)).toBe("/tasks/7");
  });

  test("borgo routes shows the group in the file and in the layouts, not in the address", () => {
    const Page = () => null;
    const report = routeTable({
      routes: [{ pattern: "/about", file: "(marketing)/about.tsx", module: { default: Page }, layouts: [] }],
      notFound: null,
      pageMiddleware: null,
      layoutFiles: { "(marketing)/about.tsx": ["_layout.tsx", "(marketing)/_layout.tsx"] },
      localePrefixNever: false,
      apiRoutes: null,
      goCover: null,
      preloads: { entry: [], pages: {} },
      assetNames: {},
      clientEntries: {},
      buildMode: null,
      size: () => null,
    });
    expect(report.pages[0]!.path).toBe("/about");
    expect(report.pages[0]!.file).toBe("pages/(marketing)/about.tsx");
    expect(report.pages[0]!.layouts).toEqual(["pages/_layout.tsx", "pages/(marketing)/_layout.tsx"]);
    const line = formatRoutes(report, (s) => s).find((l) => l.includes("pages/(marketing)/about.tsx"))!;
    expect(line.trim().startsWith("/about ")).toBe(true);
    expect(line).toContain("pages/_layout.tsx > pages/(marketing)/_layout.tsx");
  });
});

describe("an address written as 1.x routed the folder", () => {
  test("is found in the app's own files, by file and line, with what to write", () => {
    const refs = groupAddressRefs(
      ["(shop)/cart.tsx", "(shop)/items/[id].tsx", "about.tsx"],
      new Map([
        ["pages/about.tsx", 'export default () => <a href="/(shop)/cart">cart</a>;\nconst b = `/(shop)/items/3`;\nconst ok = "/cart";\n'],
        ["redirects.ts", 'export const redirects = [{ from: "/old", to: "/%28shop%29/cart" }];\n'],
        ["lib/math.ts", "const n = (shop) / 2;\nconst m = 10 /(shop)/ 2;\nconst other = \"https://example.com/(shop)/cart\";\n"],
        ["lib/moved.ts", 'export const redirects = [{ from: "/(shop)/[...rest]", to: "/[...rest]", status: 308 }];\n'],
      ]),
    );
    expect(refs).toEqual([
      { file: "pages/about.tsx", line: 1, found: "/(shop)/cart", group: "(shop)", write: "/cart" },
      { file: "pages/about.tsx", line: 2, found: "/(shop)/items/3", group: "(shop)", write: "/items/3" },
      { file: "redirects.ts", line: 1, found: "/%28shop%29/cart", group: "(shop)", write: "/cart" },
    ]);
  });
});

describe("borgo build with groups", () => {
  const cwd = process.cwd();
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const page = "export default function P() { return null; }";
  const layout = "export default function L({ children }) { return children; }";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-groups-"));
    await write("pages/_layout.tsx", layout);
    await write("pages/(marketing)/_layout.tsx", layout);
    await write("pages/(marketing)/index.tsx", page);
    await write("pages/(marketing)/about.tsx", page);
    await write("pages/(app)/_layout.tsx", layout);
    await write("pages/(app)/tasks/[id].tsx", page);
    await write("pages/(app)/(wide)/_layout.tsx", layout);
    await write("pages/(app)/(wide)/board.tsx", page);
    await write("pages/docs/(guide)/[...slug].tsx", page);
    await write("pages/_404.tsx", page);
    process.chdir(dir);
    await generateManifest();
  }, 30_000);

  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const text = (path: string) => Bun.file(join(dir, path)).text();

  test("the server's table: the address without the group, the file with it, the group's layout in the chain", async () => {
    const manifest = await text(".borgo/routes.gen.tsx");
    expect(manifest).toContain('import * as layout1 from "../pages/(app)/_layout";');
    expect(manifest).toMatch(/\{ pattern: "\/about", file: "\(marketing\)\/about\.tsx", module: page\d+, layouts: \[layout3, layout2\] \}/);
    expect(manifest).toMatch(/\{ pattern: "\/", file: "\(marketing\)\/index\.tsx", module: page\d+, layouts: \[layout3, layout2\] \}/);
    expect(manifest).toMatch(/\{ pattern: "\/tasks\/:id", file: "\(app\)\/tasks\/\[id\]\.tsx", module: page\d+, layouts: \[layout3, layout1\] \}/);
    expect(manifest).toMatch(/\{ pattern: "\/board", file: "\(app\)\/\(wide\)\/board\.tsx", module: page\d+, layouts: \[layout3, layout1, layout0\] \}/);
    expect(manifest).toMatch(/\{ pattern: "\/docs\/:slug\+", file: "docs\/\(guide\)\/\[\.\.\.slug\]\.tsx"/);
    expect(manifest).not.toContain('pattern: "/(');
    // the 404 page is the app's, under the root layout alone
    expect(manifest).toContain('file: "_404.tsx", module: notFoundPage, layouts: [layout3] }');
    expect(manifest).toContain('"(app)/(wide)/board.tsx":["_layout.tsx","(app)/_layout.tsx","(app)/(wide)/_layout.tsx"]');
  });

  test("the browser's table and the typed addresses agree", async () => {
    const client = await text(".borgo/client-routes.gen.ts");
    expect(client).toContain('{ pattern: "/about", file: "(marketing)/about.tsx", hydrate: true, load: () => import("../pages/(marketing)/about"), layouts: [layout3, layout2] }');
    expect(client).toContain('{ pattern: "/board", file: "(app)/(wide)/board.tsx", hydrate: true, load: () => import("../pages/(app)/(wide)/board"), layouts: [layout3, layout1, layout0] }');
    const types = await text(".borgo/page-routes.d.ts");
    for (const key of ['"/"', '"/about"', '"/board"', '"/tasks/[id]"', '"/docs/[...slug]"']) expect(types).toContain(`    ${key}: true;`);
    expect(types).not.toContain('"/(');
  });

  test("the same address in two groups stops the build, naming both files", async () => {
    await write("pages/(app)/about.tsx", page);
    await expect(generateManifest()).rejects.toThrow("pages/(app)/about.tsx and pages/(marketing)/about.tsx are both the page of /about");
    rmSync(join(dir, "pages/(app)/about.tsx"));
  }, 30_000);

  test("a link to the address 1.x gave the folder stops the build, with the line and what to write", async () => {
    await write("pages/(app)/tasks/index.tsx", 'export default function P() { return <a href="/(marketing)/about">about</a>; }');
    let message = "";
    await generateManifest().catch((error) => (message = (error as Error).message));
    expect(message).toContain("pages/(app)/tasks/index.tsx:1");
    expect(message).toContain("/(marketing)/about");
    expect(message).toContain("write /about");
    expect(message).toContain("pages/(marketing)/ is a route group since 2.0");
    rmSync(join(dir, "pages/(app)/tasks/index.tsx"));
    await generateManifest();
  }, 30_000);
});

describe("borgo doctor says which folders are groups", () => {
  const env = (files: string[]) => ({ exists: (path: string) => path === "pages" && files.length > 0, listTree: () => files }) as unknown as DoctorEnv;

  test("a note per app, naming each folder and one page with its address", () => {
    const check = checkRouteGroups(env(["(marketing)/about.tsx", "(marketing)/_layout.tsx", "(app)/tasks/[id].tsx", "index.tsx"]))!;
    expect(check.name).toBe("route groups");
    expect(isFailure(check)).toBe(false);
    expect(check.detail).toContain("pages/(app)/ and pages/(marketing)/");
    expect(check.detail).toContain("pages/(app)/tasks/[id].tsx is /tasks/[id], not /(app)/tasks/[id]");
    expect(check.detail).toContain("since 2.0");
  });

  test("an app without one is told nothing", () => {
    expect(checkRouteGroups(env(["about.tsx", "(x).tsx"]))).toBeNull();
    expect(checkRouteGroups(env([]))).toBeNull();
  });
});

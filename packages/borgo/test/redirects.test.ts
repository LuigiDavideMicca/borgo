import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateManifest, readRedirects } from "../src/build";
import { writeStaticRedirects } from "../src/export";
import { compileRedirects, defineRedirects, fillTarget, patternsIntersect, staticHostRedirects, type Redirect } from "../src/redirects";

const r = (from: string, to: string, status: Redirect["status"] = 308, override?: boolean): Redirect => ({
  from,
  to,
  status,
  ...(override === undefined ? {} : { override }),
});

describe("each entry", () => {
  test.each([
    [r("old", "/new"), "from must be a path starting with /"],
    [r("/old/", "/new"), "empty segment"],
    [r("/a//b", "/new"), "empty segment"],
    [r("/old?x=1", "/new"), "no query"],
    [r("/old#x", "/new"), "no query, fragment"],
    [r("/a/../b", "/new"), "dot segment"],
    [r("/api/v1", "/api/v2"), "/api is borgo's own"],
    [r("/api", "/x"), "/api is borgo's own"],
    [r("/__borgo/routes", "/x"), "/__borgo is borgo's own"],
    [r("/healthz", "/x"), "/healthz is borgo's own"],
    [r("/assets/app.js", "/x"), "/assets is borgo's own"],
    [r("/assets", "/x"), "/assets is borgo's own"],
    [r("/caf%C3%A9", "/x"), "written decoded"],
    [r("/:slug", "/x"), "params are written [name]"],
    [r("/a/[...rest]/b", "/x"), "must be the last one"],
    [r("/a/[x]/[x]", "/x"), `names the param "x" twice`],
    [r("/a/[x", "/x"), "bracket the router does not read"],
    [r("/old", ""), "to must be a path"],
    [r("/old", "new"), "to must start with one /"],
    [r("/old", "//evil.example"), "to must start with one /"],
    [r("/old", "/a b"), "space"],
    [r("/old", "javascript:alert(1)"), "to must start with one /"],
    [r("/old/[slug]", "https://[slug].example.com/"), "names no host a param cannot change"],
    [r("/old/[slug]", "https://user@example.com/[slug]"), "names no host"],
    [r("/old/[slug]", "/new?id=[slug]"), "params go in the path of to"],
    [r("/old/[slug]", "/new/[other]"), "to uses [other], which from does not name"],
    [r("/old/[slug]", "/new/[...slug]"), "keep the same form"],
    [r("/old/[...path]", "/new/[path]"), "keep the same form"],
    [r("/b", "/a/../b"), "to has a dot segment"],
    [r("/b", "/./b"), "to has a dot segment"],
    [r("/c", "/x/%2e%2e/c"), "to has a dot segment"],
    [r("/c", "https://example.com/x/%2E./c"), "to has a dot segment"],
    [r("/old", "/new", 303 as Redirect["status"]), "status must be 301, 302, 307 or 308"],
    [{ from: "/old", to: "/new" } as Redirect, "status must be 301"],
    [r("/old", "/new", 308, "yes" as unknown as boolean), "override is true or left out"],
  ])("%o is refused: %s", (entry, message) => {
    expect(() => defineRedirects([entry])).toThrow(message);
  });

  test("the error names the entry", () => {
    expect(() => defineRedirects([r("/a", "/b"), r("/c", "//d")])).toThrow('redirects[1] ("/c")');
  });

  test.each([
    r("/old", "/new"),
    r("/", "/en", 307),
    r("/blog/[slug]", "/articles/[slug]", 301),
    r("/docs/[...path]", "/guide/[...path]"),
    r("/docs/[[...path]]", "/guide/[[...path]]", 302),
    r("/docs/[...path]", "/guide/[[...path]]"),
    r("/old", "https://example.com/new?ref=old#top"),
    r("/people/[name]", "https://example.com/team/[name]"),
    r("/café", "/coffee"),
    r("/feed.xml", "/rss.xml"),
    r("/v1", "/v1.2/notes"),
  ])("%o is accepted", (entry) => {
    expect(defineRedirects([entry])).toEqual([entry]);
  });
});

describe("against the pages", () => {
  const pages = ["/", "/about", "/blog/:slug", "/:lang/blog/:slug", "/docs/:path*"];

  test("a from that is also a page is refused, naming the page", () => {
    expect(() => compileRedirects([r("/about", "/team")], pages)).toThrow("is also the page /about");
    expect(() => compileRedirects([r("/blog/[id]", "/posts/[id]")], pages)).toThrow("is also the page /blog/:slug");
    expect(() => compileRedirects([r("/it/blog/hello", "/en/blog/hello", 307)], pages)).toThrow("is also the page /:lang/blog/:slug");
    expect(() => compileRedirects([r("/docs/a/b", "/x")], pages)).toThrow("is also the page /docs/:path*");
    expect(() => compileRedirects([r("/docs", "/x")], pages)).toThrow("is also the page /docs/:path*");
  });

  test("override says the redirect wins on purpose", () => {
    expect(compileRedirects([r("/it/blog/hello", "/en/blog/hello", 307, true)], pages)).toEqual([
      { from: "/it/blog/hello", to: "/en/blog/hello", status: 307, override: true },
    ]);
  });

  test("an address no page has is accepted without override", () => {
    expect(compileRedirects([r("/blog/a/b", "/x"), r("/old", "/about")], pages)).toHaveLength(2);
  });

  test("a from that is a file of public/ is refused: the file is served first", () => {
    const files = (p: string) => p === "/feed.xml";
    expect(() => compileRedirects([r("/feed.xml", "/rss.xml")], [], files)).toThrow("public/feed.xml is a file, and a file is served before the table is read");
    expect(compileRedirects([r("/atom.xml", "/rss.xml")], [], files)).toHaveLength(1);
  });

  test("two entries with one from are refused", () => {
    expect(() => compileRedirects([r("/a/[x]", "/b"), r("/a/[y]", "/c")], [])).toThrow("redirects[1] (\"/a/[y]\"): from is the address of redirects[0] too");
  });

  test("the table is ordered as pages are: a static from before a param, a param before a catch-all", () => {
    const out = compileRedirects([r("/a/[...rest]", "/z"), r("/a/[x]", "/y"), r("/a/b", "/w")], []);
    expect(out.map((e) => e.from)).toEqual(["/a/b", "/a/:x", "/a/:rest+"]);
  });
});

describe("loops", () => {
  test.each([
    [[r("/a", "/a")], "/a -> /a"],
    [[r("/a", "/b"), r("/b", "/a")], "/a -> /b -> /a"],
    [[r("/a", "/b"), r("/b", "/c"), r("/c", "/a")], "/a -> /b -> /c -> /a"],
    [[r("/a/[x]", "/b/[x]"), r("/b/[y]", "/a/[y]")], "/a/borgo-sample -> /b/borgo-sample -> /a/borgo-sample"],
    [[r("/a/[...p]", "/[...p]"), r("/[x]", "/a/[x]")], "loop"],
    [[r("/a", "/a?again=1")], "/a -> /a"],
    [[r("/x/[[...p]]", "/x")], "/x/borgo-sample -> /x -> /x"],
  ])("%o is a loop", (entries, message) => {
    expect(() => compileRedirects(entries, [])).toThrow(message);
  });

  test.each([
    [[r("/docs/[...p]", "/docs/x/[...p]")], "never ends - /docs/[...p] sends its own addresses back to itself"],
    [[r("/d/[[...p]]", "/d/[[...p]]/x")], "never ends - /d/[[...p]]"],
    [[r("/a/[x]", "/b/[x]/y"), r("/b/[...p]", "/a/[...p]")], "never ends"],
  ])("%o grows the address on every hop", (entries, message) => {
    expect(() => compileRedirects(entries, [])).toThrow(message);
  });

  test("an entry that sends one address on, and is reached once, is no loop", () => {
    expect(compileRedirects([r("/a/[x]", "/b/[x]"), r("/b/[x]", "/c/[x]")], [])).toHaveLength(2);
  });

  test("a chain that ends is not a loop", () => {
    expect(compileRedirects([r("/a", "/b"), r("/b", "/c")], [])).toHaveLength(2);
  });

  test("a redirect to another host ends the chain", () => {
    expect(compileRedirects([r("/a", "https://example.com/a")], [])).toHaveLength(1);
  });
});

describe("patternsIntersect", () => {
  test.each([
    ["/a", "/a", true],
    ["/a", "/b", false],
    ["/a/:x", "/a/b", true],
    ["/a/:x", "/a", false],
    ["/a/:x+", "/a", false],
    ["/a/:x*", "/a", true],
    ["/a/:x+", "/a/b/c", true],
    ["/:x", "/a/b", false],
    ["/:x+", "/a/b", true],
    ["/a/:x+", "/b/:y+", false],
    ["/a/:x+", "/:y/b/:z*", true],
    ["/", "/:x*", true],
    ["/", "/:x+", false],
    ["/", "/", true],
  ] as const)("%s and %s: %p", (a, b, want) => {
    expect(patternsIntersect(a, b)).toBe(want);
    expect(patternsIntersect(b, a)).toBe(want);
  });
});

describe("fillTarget", () => {
  test.each([
    ["/new/[slug]", { slug: "hello" }, "/new/hello"],
    ["/new/[slug]", { slug: "a b/c" }, "/new/a%20b%2Fc"],
    ["/guide/[...path]", { path: ["a", "b"] }, "/guide/a/b"],
    ["/guide/[[...path]]", { path: [] }, "/guide"],
    ["/[[...path]]", { path: [] }, "/"],
    ["https://example.com/t/[name]?x=1", { name: "ana" }, "https://example.com/t/ana?x=1"],
  ])("%s with %o is %s", (to, params, want) => {
    expect(fillTarget(to, params)).toBe(want);
  });
});

describe("redirects.ts at build", () => {
  const dirs: string[] = [];
  const app = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-redirects-"));
    dirs.push(dir);
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    return dir;
  };
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("no redirects.ts is no table", async () => {
    expect(await readRedirects(app({}))).toBeNull();
  });

  test("a list computed from content files when the build runs", async () => {
    const dir = app({
      "content/first.md": "",
      "content/second.md": "",
      "redirects.ts": [
        'import { readdirSync } from "node:fs";',
        "export const redirects = readdirSync(\"content\").sort().map((f) => ({",
        '  from: "/posts/" + f.replace(/\\.md$/, ""),',
        '  to: "/blog/" + f.replace(/\\.md$/, ""),',
        "  status: 301,",
        "}));",
      ].join("\n"),
    });
    expect(await readRedirects(dir)).toEqual([
      { from: "/posts/first", to: "/blog/first", status: 301 },
      { from: "/posts/second", to: "/blog/second", status: 301 },
    ]);
  });

  test("a file that throws fails the build with its own error", async () => {
    const dir = app({ "redirects.ts": 'throw new Error("content folder missing");' });
    await expect(readRedirects(dir)).rejects.toThrow("content folder missing");
  });

  test("a file that prints, before and after the list, is read all the same", async () => {
    const dir = app({
      "redirects.ts": [
        'console.log("reading content");',
        'export const redirects = [{ from: "/old", to: "/new", status: 308 }];',
        'console.log("[1,2,3]");',
        "setTimeout(() => console.log('late'), 10);",
      ].join("\n"),
    });
    expect(await readRedirects(dir)).toEqual([{ from: "/old", to: "/new", status: 308 }]);
  });

  test("a file that ends the process before it is read says so, with what it printed", async () => {
    const dir = app({ "redirects.ts": 'console.log("bye"); process.exit(0);' });
    await expect(readRedirects(dir)).rejects.toThrow("redirects.ts did not load: it ended without a word, after printing bye");
  });

  test("a file that exports no list fails the build saying what to export", async () => {
    const dir = app({ "redirects.ts": "export const redirect = [];" });
    await expect(readRedirects(dir)).rejects.toThrow("redirects.ts must export const redirects");
  });
});

describe("borgo build writes the table for the front", () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "borgo-redirects-build-"));
  const src = (name: string) => join(import.meta.dir, "../src", name).replaceAll("\\", "/");
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("an article missing in a language goes to the default language's, and the whole list reaches the manifest", async () => {
    write("i18n.ts", `import { defineI18n } from "${src("i18n.ts")}";\nexport const i18n = defineI18n({ languages: ["en", "it"] });\n`);
    write("pages/[lang]/blog/[slug].tsx", "export default function Post() { return null; }");
    write("pages/index.tsx", "export default function Home() { return null; }");
    write("content/en/hello.md", "");
    write("content/en/only-english.md", "");
    write("content/it/hello.md", "");
    write(
      "redirects.ts",
      [
        `import { existsSync, readdirSync } from "node:fs";`,
        `import { defineRedirects } from "${src("redirects.ts")}";`,
        `const untranslated = readdirSync("content/en").map((f) => f.slice(0, -3)).filter((slug) => !existsSync(\`content/it/\${slug}.md\`));`,
        `export const redirects = defineRedirects([`,
        `  { from: "/news/[...path]", to: "/en/blog/[...path]", status: 308 },`,
        `  ...untranslated.map((slug) => ({ from: \`/it/blog/\${slug}\`, to: \`/en/blog/\${slug}\`, status: 307 as const, override: true })),`,
        `]);`,
      ].join("\n"),
    );
    process.chdir(dir);
    await generateManifest();
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    const line = manifest.split("\n").find((l) => l.startsWith("export const redirects"));
    expect(JSON.parse(line!.replace(/^export const redirects: unknown = /, "").replace(/;$/, ""))).toEqual([
      { from: "/it/blog/only-english", to: "/en/blog/only-english", status: 307, override: true },
      { from: "/news/:path+", to: "/en/blog/[...path]", status: 308 },
    ]);
  }, 30_000);

  test("a redirect over a page without override fails the build", async () => {
    write("redirects.ts", `export const redirects = [{ from: "/it/blog/hello", to: "/en/blog/hello", status: 307 }];`);
    process.chdir(dir);
    await expect(generateManifest()).rejects.toThrow("is also the page /it/blog/:slug - the redirect would win, so say so with override: true");
  }, 30_000);

  test("an app without redirects.ts gets no export at all", async () => {
    rmSync(join(dir, "redirects.ts"));
    process.chdir(dir);
    await generateManifest();
    expect(await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text()).not.toContain("redirects");
  }, 30_000);
});

describe("borgo export writes _redirects", () => {
  const table = compileRedirects(
    [
      r("/old", "/new"),
      r("/blog/[slug]", "/articles/[slug]", 301),
      r("/docs/[...path]", "/guide/[...path]"),
      r("/wiki/[[...path]]", "/guide/[[...path]]", 302),
      r("/it/blog/hello", "/en/blog/hello", 307, true),
      r("/café", "https://example.com/über"),
    ],
    ["/en/blog/:slug", "/it/blog/:slug"],
  );

  test("in the format static hosts read, a redirect over a page forced", () => {
    expect(staticHostRedirects(table).split("\n")).toEqual([
      "/caf%C3%A9 https://example.com/%C3%BCber 308",
      "/it/blog/hello /en/blog/hello 307!",
      "/old /new 308",
      "/blog/:slug /articles/:slug 301",
      "/docs/* /guide/:splat 308",
      "/wiki /guide 302",
      "/wiki/* /guide/:splat 302",
      "",
    ]);
  });

  test("ahead of the _redirects the app ships in public/", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-export-redirects-"));
    try {
      writeFileSync(join(dir, "_redirects"), "/mine /theirs 302\n");
      writeStaticRedirects(dir, [{ from: "/old", to: "/new", status: 308 }]);
      expect(readFileSync(join(dir, "_redirects"), "utf8")).toBe("/old /new 308\n/mine /theirs 302\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

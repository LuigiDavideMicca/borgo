import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateManifest, readRedirects, readRedirectsFile } from "../src/build";
import { writeStaticRedirects } from "../src/export";
import { checkTrailingSlash, compileHosts, compileRedirects, defineHosts, defineRedirects, fillTarget, hostMatches, patternsIntersect, slashed, staticHostRedirects, type Redirect } from "../src/redirects";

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
    [r("/img/[name].png", "/gallery"), "part text and part param"],
    [r("/img/v[n]", "/gallery"), "part text and part param"],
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

describe("hosts", () => {
  test("lines and a canonical name, compiled", () => {
    expect(
      compileHosts({
        redirects: [
          { from: "WWW.Example.com.", to: "https://example.com/", status: 308 },
          { from: "*.example.dev", to: "https://example.com", status: 301 },
        ],
        canonical: { to: "https://Example.com", status: 308 },
      }),
    ).toEqual({
      redirects: [
        { from: "www.example.com", to: "https://example.com", status: 308 },
        { from: "*.example.dev", to: "https://example.com", status: 301 },
      ],
      canonical: { to: "https://example.com", status: 308 },
    });
    expect(defineHosts({})).toEqual({});
    // without a to, the canonical name is BORGO_ORIGIN, read where the app runs
    expect(compileHosts({ canonical: { status: 308 } })).toEqual({ redirects: [], canonical: { status: 308 } });
  });

  const line = (from: unknown, to: unknown = "https://example.com", status: unknown = 308) => ({ redirects: [{ from, to, status }] });
  test.each([
    [line("https://www.example.com"), "a host name alone"],
    [line("www.example.com:8080"), "a host name alone"],
    [line("www.example.com/x"), "a host name alone"],
    [line("*"), "as the first label only"],
    [line("*.com"), "not under a top-level domain"],
    [line("a.*.example.com"), "as the first label only"],
    [line("localhost"), "ip address or localhost"],
    [line("127.0.0.1"), "ip address or localhost"],
    [line("[::1]"), "a host name alone"],
    [line("café.example"), "xn-- form"],
    [line(""), "from is a host name"],
    [line("www.example.com", "example.com"), "is not an origin"],
    [line("www.example.com", "ftp://example.com"), "is an http(s) origin"],
    [line("www.example.com", "https://example.com/new"), "is an origin alone"],
    [line("www.example.com", "https://example.com?x=1"), "is an origin alone"],
    [line("www.example.com", "https://user@example.com"), "no user or password"],
    [line("www.example.com", "https://example.com", 303), "status must be 301, 302, 307 or 308"],
    [{ redirects: [{ from: "a.example.com", to: "https://b.example.com", status: 308 }, { from: "b.example.com", to: "https://a.example.com", status: 308 }] }, "is sent on by the line for"],
    [{ redirects: [{ from: "*.example.com", to: "https://www.example.com", status: 308 }] }, "is sent on by the line for *.example.com"],
    [{ redirects: [{ from: "example.com", to: "https://www.example.com", status: 308 }], canonical: { to: "https://example.com", status: 308 } }, "hosts.canonical: https://example.com is sent on"],
    [{ redirects: [line("a.example.com").redirects[0], line("A.example.com").redirects[0]] }, "is named twice"],
    [{ canonical: "https://example.com" }, "hosts.canonical is { to, status }"],
    [{ hosts: [] }, "hosts is not an option"],
    [[], "pass { redirects?"],
  ] as [unknown, string][])("refuses %j", (hosts, why) => {
    expect(() => compileHosts(hosts)).toThrow(why);
  });

  test("a wildcard covers the names under a domain, never the domain or a look-alike", () => {
    expect(hostMatches("*.example.com", "a.example.com")).toBe(true);
    expect(hostMatches("*.example.com", "a.b.example.com")).toBe(true);
    expect(hostMatches("*.example.com", "example.com")).toBe(false);
    expect(hostMatches("*.example.com", "evilexample.com")).toBe(false);
    expect(hostMatches("www.example.com", "www.example.com")).toBe(true);
  });
});

describe("trailingSlash", () => {
  test("one of two words", () => {
    expect(checkTrailingSlash("always")).toBe("always");
    expect(checkTrailingSlash("never")).toBe("never");
    expect(() => checkTrailingSlash(true)).toThrow('trailingSlash is "never"');
    expect(() => checkTrailingSlash("Always")).toThrow('trailingSlash is "never"');
  });

  test("a page's address ends in a slash, a file's and the root keep theirs", () => {
    expect(slashed("/about", "always")).toBe("/about/");
    expect(slashed("/about?x=1#y", "always")).toBe("/about/?x=1#y");
    expect(slashed("https://example.com/it/chi-siamo", "always")).toBe("https://example.com/it/chi-siamo/");
    expect(slashed("https://example.com/", "always")).toBe("https://example.com/");
    expect(slashed("/", "always")).toBe("/");
    expect(slashed("/feed.xml", "always")).toBe("/feed.xml");
    expect(slashed("/about/", "always")).toBe("/about/");
    expect(slashed("/about", "never")).toBe("/about");
    expect(slashed("/about", null)).toBe("/about");
  });
});

describe("redirects.ts with hosts and a trailing slash", () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "borgo-hosts-build-"));
  const src = (name: string) => join(import.meta.dir, "../src", name).replaceAll("\\", "/");
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("reach the manifest, and the client hears of the slash", async () => {
    write("pages/index.tsx", "export default function Home() { return null; }");
    write(
      "redirects.ts",
      [
        `import { defineHosts } from "${src("redirects.ts")}";`,
        `export const hosts = defineHosts({ redirects: [{ from: "www.example.com", to: "https://example.com", status: 308 }] });`,
        `export const trailingSlash = "always";`,
      ].join("\n"),
    );
    const read = await readRedirectsFile(dir);
    expect(read).toEqual({ redirects: null, hosts: { redirects: [{ from: "www.example.com", to: "https://example.com", status: 308 }] }, trailingSlash: "always" });
    process.chdir(dir);
    await generateManifest();
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    expect(manifest).toContain(`export const hosts: unknown = {"redirects":[{"from":"www.example.com","to":"https://example.com","status":308}]};`);
    expect(manifest).toContain(`export const trailingSlash: unknown = "always";`);
    expect(manifest).not.toContain("export const redirects");
    expect(await Bun.file(join(dir, ".borgo/client.tsx")).text()).toContain("notFound, flushSync, trailingSlash: true });");
    // and the go front reads them at boot, before the render service says anything
    expect(JSON.parse(await Bun.file(join(dir, ".borgo/site.json")).text())).toEqual({
      hosts: { redirects: [{ from: "www.example.com", to: "https://example.com", status: 308 }] },
      trailingSlash: "always",
    });
  }, 30_000);

  test("a build without them leaves no site file behind", async () => {
    write("redirects.ts", `export const redirects = [{ from: "/old", to: "/", status: 308 }];`);
    process.chdir(dir);
    await generateManifest();
    expect(existsSync(join(dir, ".borgo/site.json"))).toBe(false);
  }, 30_000);

  test("a file that exports nothing borgo reads fails the build saying what to export", async () => {
    write("redirects.ts", "export const trailing = 1;");
    await expect(readRedirectsFile(dir)).rejects.toThrow("or hosts = defineHosts");
    write("redirects.ts", `export const trailingSlash = "sometimes";`);
    await expect(readRedirectsFile(dir)).rejects.toThrow('trailingSlash is "never"');
  }, 30_000);
});

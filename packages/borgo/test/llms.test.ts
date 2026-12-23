import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Marked } from "marked";
import { writeSiteFiles } from "../src/export";
import { defineFeeds } from "../src/feeds";
import { defineI18n } from "../src/i18n";
import { defineLlms, llmsFullText, nestedContent, type LlmsConfig } from "../src/llms";
import { LLMS_TYPE, originsNeeded, refuseSiteFileConflicts, siteFileRoutes, siteFilePaths, type SiteFiles } from "../src/metadata-routes";
import { defineSitemap } from "../src/sitemap";

const ch = (code: number) => String.fromCharCode(code);
const context = { api: {} as never, apiUrl: "http://127.0.0.1:1/api" };
const routes = [{ pattern: "/" }, { pattern: "/docs/:slug" }];

const base: LlmsConfig = {
  origin: "https://example.com",
  title: "Borgo",
  summary: "A self-hosted React framework with a Go front.",
  sections: [
    {
      title: "Docs",
      links: [
        { title: "Getting started", url: "/docs/start", description: "Install and run the first app", content: "# Start\n\nRun `bun create borgo`." },
        { title: "Pages", url: "/docs/pages" },
      ],
    },
    { title: "Optional", links: [{ title: "Source", url: "https://github.com/example/borgo" }] },
  ],
};

const answer = async (files: SiteFiles, path: string) => {
  const handler = siteFileRoutes(files).match(path);
  if (!handler) return null;
  const res = await handler(context);
  return { type: res.headers.get("content-type"), body: await res.text(), status: res.status };
};

describe("llms.ts", () => {
  test.each([
    [{ ...base, title: "" }, "title is empty"],
    [{ ...base, title: `Borgo${ch(10)}## Injected` }, "title has a line break"],
    [{ ...base, summary: `one${ch(10)}two` }, "summary has a line break"],
    [{ ...base, details: "Prose.\n## A section of its own" }, "a heading that would end the prose"],
    [{ ...base, details: `Prose.${ch(13)}## After a lone return` }, "a heading that would end the prose"],
    [{ ...base, details: "Every task\nhas an address\n---\nmore" }, 'has a line of - under "Every task"'],
    [{ ...base, details: "Prose.\n\nMore\n===" }, "a heading that would end the prose"],
    [{ ...base, origin: "https://example.com/docs" }, "origin"],
    [{ ...base, sections: "docs" }, "sections is a list"],
    [{ ...base, sections: [{ title: "Docs", links: [{ title: "x" }] }] }, "url is a path of the site"],
    [{ ...base, sections: [{ title: "Docs", links: [{ title: `x${ch(13)}`, url: "/" }] }] }, "has a line break or a control character"],
    [{ ...base, full: "yes" }, "full is true, false"],
    [{ ...base, tags: ["docs"] }, "there is none without revalidate"],
  ])("%#: refused where it is written: %s", (config, message) => {
    expect(() => defineLlms(config as never)).toThrow(message);
  });

  test("answered at /llms.txt as llmstxt.org writes it: the title, the summary, a list of links per section", async () => {
    const got = await answer({ routes, llms: defineLlms(base) }, "/llms.txt");
    expect(got!.type).toBe(LLMS_TYPE);
    expect(got!.body).toBe(
      [
        "# Borgo",
        "",
        "> A self-hosted React framework with a Go front.",
        "",
        "## Docs",
        "",
        "- [Getting started](https://example.com/docs/start): Install and run the first app",
        "- [Pages](https://example.com/docs/pages)",
        "",
        "## Optional",
        "",
        "- [Source](https://github.com/example/borgo)",
        "",
      ].join("\n"),
    );
  });

  test("/llms-full.txt only with full: true, every link with its text", async () => {
    expect(await answer({ routes, llms: defineLlms(base) }, "/llms-full.txt")).toBeNull();
    const got = await answer({ routes, llms: defineLlms({ ...base, full: true }) }, "/llms-full.txt");
    expect(got!.body).toContain("### Getting started\n\nSource: https://example.com/docs/start\n\nInstall and run the first app\n\n#### Start\n\nRun `bun create borgo`.\n");
    expect(got!.body).toContain("### Pages\n\nSource: https://example.com/docs/pages\n");
  });

  test("a link's text or address cannot close the link early, and a path is written under the origin", async () => {
    const llms = defineLlms({ ...base, sections: () => [{ title: "Docs", links: [{ title: "a ] b [c](https://evil.example)", url: "/docs/a b(c)" }] }] });
    const got = await answer({ routes, llms }, "/llms.txt");
    expect(got!.body).toContain("- [a \\] b \\[c\\](https://evil.example)](https://example.com/docs/a%20b%28c%29)");
  });

  test("sections() is called as nobody and checked each time: a bad link is a failure, never a link dropped", async () => {
    let calls = 0;
    const llms = defineLlms({
      ...base,
      sections: (ctx) => {
        calls++;
        expect(Object.keys(ctx).sort()).toEqual(["api", "apiUrl"]);
        return [{ title: "Docs", links: [{ title: "Bad", url: "javascript:alert(1)" }] }];
      },
    });
    await expect(answer({ routes, llms }, "/llms.txt")).rejects.toThrow(/a path or an http\(s\) address/);
    expect(calls).toBe(1);
  });

  test("the origin is its own, else sitemap.ts's, else i18n.ts's, else BORGO_ORIGIN's, and never the request's", async () => {
    const { origin: _, ...noOrigin } = base;
    const fromSitemap = await answer({ routes, llms: defineLlms(noOrigin), sitemap: defineSitemap({ origin: "https://sitemap.example" }) }, "/llms.txt");
    expect(fromSitemap!.body).toContain("(https://sitemap.example/docs/start)");
    const fromI18n = await answer({ routes, llms: defineLlms(noOrigin), i18n: defineI18n({ languages: ["en"], origin: "https://i18n.example" }) }, "/llms.txt");
    expect(fromI18n!.body).toContain("(https://i18n.example/docs/start)");
    const fromRuntime = await answer({ routes, llms: defineLlms(noOrigin), i18n: defineI18n({ languages: ["en"] }), origin: "https://hosted.example" }, "/llms.txt");
    expect(fromRuntime!.body).toContain("(https://hosted.example/docs/start)");
    // a declared origin wins over BORGO_ORIGIN, at every step of the chain
    const declared = await answer({ routes, llms: defineLlms(noOrigin), sitemap: defineSitemap({ origin: "https://sitemap.example" }), origin: "https://hosted.example" }, "/llms.txt");
    expect(declared!.body).toContain("(https://sitemap.example/docs/start)");
    // none anywhere: the boot refuses, naming BORGO_ORIGIN; the build only says so
    expect(() => siteFileRoutes({ routes, llms: defineLlms(noOrigin) })).toThrow(/llms.ts: no origin - .* or BORGO_ORIGIN where the app runs/);
    expect(originsNeeded({ routes, llms: defineLlms(noOrigin) })).toEqual(["llms.ts"]);
    expect(originsNeeded({ routes, llms: defineLlms(noOrigin), origin: "https://hosted.example" })).toEqual([]);
    expect(() => refuseSiteFileConflicts({ routes, llms: defineLlms(noOrigin) }, () => false, () => false)).not.toThrow();
  });

  test("declared to the front with its own policy, both files", () => {
    const { policies } = siteFileRoutes({ routes, llms: defineLlms({ ...base, full: true, revalidate: 600, tags: ["docs"] }) });
    expect(policies).toEqual([
      { pattern: "/llms.txt", module: { revalidate: 600, tags: ["docs"] } },
      { pattern: "/llms-full.txt", module: { revalidate: 600, tags: ["docs"] } },
    ]);
    expect(siteFilePaths({ routes, llms: defineLlms(base) })).toEqual(["/llms.txt"]);
  });

  test("a file of public/, a page or a feed at its address fails the build", () => {
    const llms = defineLlms({ ...base, full: true });
    expect(() => refuseSiteFileConflicts({ routes, llms }, (p) => p === "/llms.txt", () => false)).toThrow(/llms.ts: public\/llms.txt is a file too/);
    expect(() => refuseSiteFileConflicts({ routes: [...routes, { pattern: "/llms-full.txt" }], llms }, () => false, () => false)).toThrow(/llms.ts: \/llms-full.txt is also the address of a page/);
    expect(() => defineFeeds({ origin: "https://example.com", feeds: [{ path: "/llms.txt", title: "x", items: () => [] }] })).toThrow(/an address of llms.ts/);
  });
});

describe("borgo export writes llms.txt", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("both files, from the same code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-llms-"));
    dirs.push(dir);
    const { written } = await writeSiteFiles(dir, { routes, llms: defineLlms({ ...base, full: true }) }, context, new Set(["/"]), () => null);
    expect(written).toEqual([
      { path: "/llms.txt", note: "llms.ts" },
      { path: "/llms-full.txt", note: "llms.ts" },
    ]);
    expect(readFileSync(join(dir, "llms.txt"), "utf8")).toStartWith("# Borgo\n");
    expect(readFileSync(join(dir, "llms-full.txt"), "utf8")).toContain("Run `bun create borgo`.");
  });
});

describe("what the data says stays text", () => {
  const forged = defineLlms({
    ...base,
    full: true,
    sections: () => [
      {
        title: "Docs <b>",
        links: [
          {
            title: "*bold* `code` <img src=x>",
            url: "/docs/a",
            description: "see [here](https://evil.example) and <script>",
            content: ["# Start", "## Injected section", "### Injected link", "```", "## inside code", "```", "#hashtag stays"].join("\n"),
          },
        ],
      },
    ],
  });

  test("a title and a description escape every character markdown reads as markup", async () => {
    const body = (await answer({ routes, llms: forged }, "/llms.txt"))!.body;
    const bs = String.fromCharCode(92);
    expect(body).toContain(`## Docs ${bs}<b${bs}>`);
    expect(body).toContain(`- [${bs}*bold${bs}* ${bs}\`code${bs}\` ${bs}<img src=x${bs}>](https://example.com/docs/a): see ${bs}[here${bs}](https://evil.example) and ${bs}<script${bs}>`);
  });

  test("a link's content cannot start a section or a link of llms-full.txt: its headings move three levels down, code as it is", async () => {
    const body = (await answer({ routes, llms: forged }, "/llms-full.txt"))!.body;
    const lines = body.split("\n");
    // the one ## line besides the section is inside the fenced code, where it is code
    expect(lines.filter((l) => /^## /.test(l))).toEqual([`## Docs ${String.fromCharCode(92)}<b${String.fromCharCode(92)}>`, "## inside code"]);
    expect(lines.filter((l) => /^### /.test(l))).toHaveLength(1);
    expect(body).toContain("#### Start\n##### Injected section\n###### Injected link\n```\n## inside code\n```\n#hashtag stays");
  });
});

describe("the fences of a page's markdown, as markdown reads them", () => {
  const F = "```";

  test("a line that opens with code in backticks opens no fence", () => {
    expect(nestedContent(`${F}npm i${F} installs it\n# Title`)).toBe(`${F}npm i${F} installs it\n#### Title`);
  });

  test("a line with a language closes none: the code after it is still code", () => {
    const text = `${F}md\n${F}js\n# comment\n${F}`;
    expect(nestedContent(`${text}\n# Title`)).toBe(`${text}\n#### Title`);
  });

  test("a fence left open ends with its page, not with the file", () => {
    const text = llmsFullText({ title: "T" }, [
      { title: "S", links: [{ title: "A", href: "/a", content: `text\n${F}${F}js\ncode` }, { title: "B", href: "/b" }] },
    ]);
    expect(text).toContain(`\ncode\n${F}${F}\n\n### B\n`);
  });
});

// marked, which reads the same grammar, is the judge of both halves: what is
// taken for a heading is one, and what is let through holds none
describe("a heading written with a line of signs under it", () => {
  const headings = (text: string) => new Marked().lexer(text).filter((t) => t.type === "heading").map((t) => (t as { depth: number }).depth);

  test("moves down in /llms-full.txt with the page's other headings", () => {
    const text = nestedContent("Guide\n=====\n\ntext\n\nInstall it\non linux\n---\n\nx\n\n## Last\n");
    expect(text).toBe("#### Guide\n\ntext\n\n##### Install it on linux\n\nx\n\n##### Last\n");
    expect(headings(text)).toEqual([4, 5, 5]);
  });

  const prose = [
    "a\n\n---\n\nb",
    "- a\n---\nb",
    "- a\n  b\n---",
    "- a\n\n  b\n---",
    "1. a\n---",
    "text\n- a\n---",
    "> a\n---",
    "| a | b |\n| - | - |\n| 1 | 2 |\n---",
    "a | b\n--- | ---\n1 | 2",
    "```yaml\na: 1\n---\nb: 2\n```\n---",
    "    code\n---",
    "***\n---",
    "a\n--- b",
    "a\n= =",
  ];
  test.each(prose)("%j holds none, and is left as it is", (text) => {
    expect(headings(text)).toEqual([]);
    expect(nestedContent(text)).toBe(text);
    expect(() => defineLlms({ ...base, details: text })).not.toThrow();
  });

  test.each(["a\n---", "a\nb\n  ===  ", "- a\n\nb\n---", "> a\n\nb\n-", "```\nx\n```\nb\n---", "a\n    b\n---", "x\n\n***\na\n==="])("%j holds one", (text) => {
    expect(headings(text)).toHaveLength(1);
    expect(headings(nestedContent(text))[0]!).toBeGreaterThan(3);
    expect(() => defineLlms({ ...base, details: text })).toThrow("a heading that would end the prose");
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { docsCommand, docsDir, headingsOf, listDocs, searchDocs } from "../src/docs-cli";
import { copyDocs } from "../scripts/copy-docs";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "borgo-docs-"));
  mkdirSync(join(dir, "docs/design"), { recursive: true });
  writeFileSync(join(dir, "docs/README.md"), "# borgo docs\n\nThe index.\n");
  writeFileSync(
    join(dir, "docs/security.md"),
    "# Security\n\n## CSRF protection\n\ntext\n\n```bash\n# not a heading\n```\n\n### Rate limiting a route: borgo.Limit\n",
  );
  writeFileSync(join(dir, "docs/pages-and-routing.md"), "# Pages and routing\r\n\r\n## Cached pages\r\n");
  writeFileSync(join(dir, "docs/logo.png"), "not markdown");
  writeFileSync(join(dir, "docs/design/notes.md"), "# Design notes\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const quiet = <T>(run: () => T): { result: T; out: string } => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    return { result: run(), out: lines.join("\n") };
  } finally {
    console.log = log;
  }
};

describe("the docs inside the package", () => {
  test("the pack copies the pages, Markdown only, and nothing under them", () => {
    const to = join(dir, "packed");
    const pages = copyDocs(join(dir, "docs"), to);
    expect(pages).toEqual(["README.md", "pages-and-routing.md", "security.md"]);
    expect(readdirSync(to).sort()).toEqual(["README.md", "pages-and-routing.md", "security.md"]);
    // again: what a page that was deleted left behind goes
    writeFileSync(join(to, "stale.md"), "old");
    copyDocs(join(dir, "docs"), to);
    expect(existsSync(join(to, "stale.md"))).toBe(false);
  });

  test("the package ships them: files names docs, and prepack makes the copy", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8"));
    expect(pkg.files).toContain("docs");
    expect(pkg.scripts.prepack).toContain("copy-docs");
    // the copy is made at pack time and never committed
    expect(readFileSync(join(import.meta.dir, "../../../.gitignore"), "utf8")).toContain("packages/borgo/docs");
  });

  test("in a checkout the repository's own pages answer", () => {
    const found = docsDir();
    expect(found).not.toBeNull();
    expect(existsSync(join(found!, "getting-started.md"))).toBe(true);
    expect(docsDir(join(dir, "nowhere/at/all"))).toBeNull();
  });
});

describe("borgo docs", () => {
  test("headings are read outside code blocks, with their line", () => {
    const text = readFileSync(join(dir, "docs/security.md"), "utf8");
    expect(headingsOf("security.md", text)).toEqual([
      { file: "security.md", line: 1, level: 1, heading: "Security" },
      { file: "security.md", line: 3, level: 2, heading: "CSRF protection" },
      { file: "security.md", line: 11, level: 3, heading: "Rate limiting a route: borgo.Limit" },
    ]);
  });

  test("with no words it prints the folder and every page with its title", () => {
    expect(listDocs(join(dir, "docs"))).toEqual([
      { file: "README.md", title: "borgo docs" },
      { file: "pages-and-routing.md", title: "Pages and routing" },
      { file: "security.md", title: "Security" },
    ]);
    const { result, out } = quiet(() => docsCommand([], join(dir, "docs"), dir));
    expect(result).toBe(0);
    expect(out).toContain("docs/");
    expect(out).toContain("security.md");
    expect(out).toContain("Pages and routing");
  });

  test("with words it finds the headings that hold all of them, whatever the case", () => {
    expect(searchDocs(join(dir, "docs"), ["csrf"])).toEqual([{ file: "security.md", line: 3, level: 2, heading: "CSRF protection" }]);
    expect(searchDocs(join(dir, "docs"), ["rate", "LIMIT"]).map((h) => h.line)).toEqual([11]);
    // the page's name narrows: "cached" in the page about routing
    expect(searchDocs(join(dir, "docs"), ["routing", "cached"]).map((h) => `${h.file}:${h.line}`)).toEqual(["pages-and-routing.md:3"]);
    expect(searchDocs(join(dir, "docs"), ["websocket"])).toEqual([]);
    const { result, out } = quiet(() => docsCommand(["csrf"], join(dir, "docs"), dir));
    expect(result).toBe(0);
    expect(out).toContain("docs/security.md:3");
    expect(out).toContain("## CSRF protection");
  });

  test("nothing found, no docs, an unknown option: exit 1, and it says which", () => {
    expect(quiet(() => docsCommand(["websocket"], join(dir, "docs"), dir)).result).toBe(1);
    const none = quiet(() => docsCommand([], null, dir));
    expect(none.result).toBe(1);
    expect(none.out).toContain("borgo-framework");
    const bad = quiet(() => docsCommand(["--all"], join(dir, "docs"), dir));
    expect(bad.result).toBe(1);
    expect(bad.out).toContain('unknown option "--all"');
  });
});

// the docs as Markdown (docs-md.ts), and the groups the site cuts them into
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { servedMarkdown, writeDocs } from "./docs-md";

const docs = join(import.meta.dir, "../../docs");
const out = mkdtempSync(join(tmpdir(), "borgo-docs-md-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

test("a link between pages holds, one that leaves the docs is on GitHub, the index is /docs, and code is left alone", () => {
  const pages = new Set(["docs/deploy.md"]);
  const blob = "https://github.com/LuigiDavideMicca/borgo/blob/main/";
  expect(servedMarkdown("[a](deploy.md#x) [b](../README.md#y) [c](design/mirror.md) [d](README.md) [e](https://x.dev) [f](#z) [g](/docs)", pages)).toBe(
    `[a](deploy.md#x) [b](${blob}README.md#y) [c](${blob}docs/design/mirror.md) [d](/docs) [e](https://x.dev) [f](#z) [g](/docs)`,
  );
  expect(servedMarkdown("`T[x](w)` [`a`](../a.go)", pages)).toBe(`\`T[x](w)\` [\`a\`](${blob}a.go)`);
  expect(servedMarkdown("```md\n[a](../x.md)\n```\n", pages)).toBe("```md\n[a](../x.md)\n```\n");
});

test("every page is written, and every relative link of one leads to another", () => {
  const count = writeDocs(docs, out);
  expect(count).toBe(readdirSync(docs).filter((name) => name.endsWith(".md")).length - 1);
  for (const name of readdirSync(out)) {
    const text = readFileSync(join(out, name), "utf8").replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]+`/g, "");
    for (const [, path] of text.matchAll(/\]\((?![a-z][a-z0-9+.-]*:|#|\/)([^)#\s]+)/gi)) expect(existsSync(join(out, path!)), `${name}: ${path}`).toBe(true);
  }
});

test("the site's groups are those of docs/README.md, each starting at the same page", () => {
  const index = readFileSync(join(docs, "README.md"), "utf8").replaceAll("\r\n", "\n");
  const said = [...index.matchAll(/^## (.+)\n[\s\S]*?\n\| --- \| --- \|\n\| \[[^\]]+\]\(([^)]+)\.md\)/gm)].map(([, name, slug]) => [slug, name]);
  const source = readFileSync(join(import.meta.dir, "../lib/docs.ts"), "utf8");
  const table = /GROUP_STARTS[^{]*\{([\s\S]*?)\n\};/.exec(source)![1]!;
  const cut = [...table.matchAll(/^\s*"?([\w.-]+)"?: "([^"]+)"/gm)].map(([, slug, name]) => [slug, name]).filter(([, name]) => name !== "More");
  expect(said.length).toBeGreaterThan(5);
  expect(cut).toEqual(said);
});

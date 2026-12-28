// Every page of the docs as the Markdown it is written in, beside the page:
// /docs/deploy is the page and /docs/deploy.md its text. Written to
// public/docs before a build and before dev, from ../docs, and not committed.
// A link from one page to another holds as it is; one that leaves the docs is
// its file on GitHub.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

const BLOB = "https://github.com/LuigiDavideMicca/borgo/blob/main/";

export function servedMarkdown(text: string, pages: ReadonlySet<string>): string {
  // code is left as written: what looks like a link in it is not one
  return text
    .split(/(^```[\s\S]*?^```[^\n]*$|`[^`\n]+`)/m)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/\]\((?![a-z][a-z0-9+.-]*:|#|\/)([^)#\s]+)(#[^)\s]*)?\)/gi, (whole, path: string, hash = "") => {
            const file = posix.normalize(`docs/${path}`);
            if (file === "docs/README.md") return `](/docs${hash})`;
            return pages.has(file) ? whole : `](${BLOB}${file}${hash})`;
          }),
    )
    .join("");
}

export function writeDocs(from: string, to: string): number {
  const names = readdirSync(from).filter((name) => name.endsWith(".md") && name !== "README.md");
  const pages = new Set(names.map((name) => `docs/${name}`));
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const name of names) writeFileSync(join(to, name), servedMarkdown(readFileSync(join(from, name), "utf8").replaceAll("\r\n", "\n"), pages));
  return names.length;
}

if (import.meta.main) {
  const site = join(import.meta.dir, "..");
  console.log(`docs-md: ${writeDocs(join(site, "../docs"), join(site, "public/docs"))} pages into public/docs`);
}

// prepack: the docs of this version go into the package, so that
// node_modules/borgo-framework/docs/ is the documentation of the borgo that
// is installed. Markdown only, the pages of docs/ and nothing under it: no
// images, no design notes. The copy is not committed (.gitignore), is made
// again by every pack and removed after it (postpack, --clean).
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export function copyDocs(from: string, to: string): string[] {
  if (!existsSync(from)) throw new Error(`copy-docs: ${from} is not there - pack from a checkout of the repository`);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const pages = readdirSync(from, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  for (const name of pages) copyFileSync(join(from, name), join(to, name));
  return pages;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  // postpack: the copy has gone into the tarball, and in a checkout it would
  // go on answering `borgo docs` with the pages of the day it was made
  if (process.argv.includes("--clean")) {
    rmSync(join(root, "docs"), { recursive: true, force: true });
    process.exit(0);
  }
  const pages = copyDocs(join(root, "../../docs"), join(root, "docs"));
  console.log(`copy-docs: ${pages.length} pages into packages/borgo/docs`);
}

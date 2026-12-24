// `borgo docs`: where the documentation of the installed version is, and
// which page says what. The npm package carries its docs as Markdown
// (node_modules/borgo-framework/docs/), so what is read is what this borgo
// does, not what the newest one does.
//
//   borgo docs            the folder, and every page with its title
//   borgo docs <words>    the headings that hold every word, with file and line
//
// Exit 0; 1 when the docs are not there, or when no heading matches.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { banner, c, g } from "./colors";

export const DOCS_USAGE = "borgo docs [words of a heading]";

// the package's own copy; in a checkout of the repository, where nothing was
// packed, the pages themselves
export function docsDir(packageRoot = resolve(import.meta.dir, "..")): string | null {
  for (const dir of [join(packageRoot, "docs"), join(packageRoot, "../../docs")]) {
    if (existsSync(join(dir, "README.md"))) return dir;
  }
  return null;
}

export type DocPage = { file: string; title: string };
export type DocHeading = { file: string; line: number; level: number; heading: string };

function pagesOf(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort((a, b) => (a === "README.md" ? -1 : b === "README.md" ? 1 : a.localeCompare(b)));
}

// the headings of a page, outside its code blocks: a "# comment" of a shell example is not one
export function headingsOf(file: string, text: string): DocHeading[] {
  const found: DocHeading[] = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) found.push({ file, line: i + 1, level: m[1]!.length, heading: m[2]! });
  });
  return found;
}

export function listDocs(dir: string): DocPage[] {
  return pagesOf(dir).map((file) => {
    const first = headingsOf(file, readFileSync(join(dir, file), "utf8")).find((h) => h.level === 1);
    return { file, title: first?.heading ?? file.replace(/\.md$/, "") };
  });
}

// every heading that holds every word, whatever the case; a page's name counts as part of its headings
export function searchDocs(dir: string, words: readonly string[]): DocHeading[] {
  const wanted = words.map((w) => w.toLowerCase()).filter(Boolean);
  if (!wanted.length) return [];
  const hits: DocHeading[] = [];
  for (const file of pagesOf(dir)) {
    const name = file.replace(/\.md$/, "").toLowerCase();
    for (const heading of headingsOf(file, readFileSync(join(dir, file), "utf8"))) {
      const hay = `${name} ${heading.heading.toLowerCase()}`;
      // a word found only in the page's name would list the whole page: one of them is in the heading itself
      if (wanted.every((w) => hay.includes(w)) && wanted.some((w) => heading.heading.toLowerCase().includes(w))) hits.push(heading);
    }
  }
  return hits;
}

export function docsCommand(argv: readonly string[], dir: string | null = docsDir(), cwd = process.cwd()): number {
  const words = argv.filter((arg) => arg !== "--tailwind" && arg !== "--debug");
  const bad = words.find((arg) => arg.startsWith("-"));
  console.log(`\n  ${banner("docs")}\n`);
  if (bad) {
    console.log(`  ${c.red(g.err)} unknown option "${bad}"\n  usage: ${DOCS_USAGE}\n`);
    return 1;
  }
  if (!dir) {
    console.log(`  ${c.red(g.err)} the docs are not in this copy of borgo-framework - they ship with the package from 2.0 on: bun add borgo-framework@latest\n`);
    return 1;
  }
  const shown = (relative(cwd, dir) || ".").replaceAll("\\", "/");
  const where = shown.startsWith("..") ? dir.replaceAll("\\", "/") : shown;
  if (!words.length) {
    const pages = listDocs(dir);
    console.log(`  ${c.sage(g.ok)} ${where}/ ${c.dim(`${g.dot} ${pages.length} pages, the docs of this version`)}\n`);
    const width = Math.max(...pages.map((p) => p.file.length));
    for (const page of pages) console.log(`  ${page.file.padEnd(width)}  ${c.dim(page.title)}`);
    console.log(`\n  ${c.dim(`borgo docs <words> finds the headings that hold them`)}\n`);
    return 0;
  }
  const hits = searchDocs(dir, words);
  if (!hits.length) {
    console.log(`  ${c.red(g.err)} no heading holds ${words.map((w) => JSON.stringify(w)).join(" and ")} ${c.dim(`${g.dot} borgo docs lists the pages`)}\n`);
    return 1;
  }
  const width = Math.max(...hits.map((h) => `${h.file}:${h.line}`.length));
  for (const hit of hits) console.log(`  ${`${where}/${hit.file}:${hit.line}`.padEnd(width + where.length + 1)}  ${"#".repeat(hit.level)} ${hit.heading}`);
  console.log("");
  return 0;
}

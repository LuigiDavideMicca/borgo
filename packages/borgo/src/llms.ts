// llms.ts at the app root: /llms.txt, the markdown index of the site that
// llmstxt.org describes - a title, a summary, and sections of links - and,
// when asked, /llms-full.txt with the text of every link that brings it. The
// render service answers them, the go front caches them as it caches a page,
// and borgo export writes them as files.
import { readIsrPolicy } from "./isr";
import { originRefusal, type SitemapContext } from "./sitemap";

export const LLMS_PATH = "/llms.txt";
export const LLMS_FULL_PATH = "/llms-full.txt";

export type LlmsLink = {
  // the text of the link: one line
  title: string;
  // a path of the site, written under the origin, or an http(s) address
  url: string;
  // what the link is, after it: one line
  description?: string;
  // the text the link leads to, as markdown: written into /llms-full.txt
  content?: string;
};

export type LlmsSection = {
  // the heading of the section: one line. "Optional" is llmstxt.org's name
  // for the links a reader may skip when it has little room
  title: string;
  links: readonly LlmsLink[];
};

export type LlmsContext = SitemapContext;

// a line or a paragraph of the head: as written, or computed for the site
// being answered (sites.ts), called as nobody when the file is written. The
// function may be async, as sections is: a summary read from the api, a
// version from a file
type PerSite = string | ((context: LlmsContext) => string | Promise<string>);

export type LlmsConfig = {
  // https://example.com; sitemap.ts's, then i18n.ts's, when absent
  origin?: string;
  // the name of the site: the one # heading
  title: PerSite;
  // the short version, the > line under the title
  summary?: PerSite;
  // more prose before the sections: paragraphs and lists, no heading
  details?: PerSite;
  // the sections of links, or a function returning them, called as nobody
  sections: readonly LlmsSection[] | ((context: LlmsContext) => readonly LlmsSection[] | Promise<readonly LlmsSection[]>);
  // also /llms-full.txt, with the content of every link that has one
  full?: boolean;
  // as a page's: absent, the files are computed on every request
  revalidate?: number | "manual";
  tags?: readonly string[];
};

export type Llms = LlmsConfig;

const hasControl = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
// a value of one line: a line break in it would start a heading or a link of its own
export const lineRefusal = (value: unknown): string | null =>
  typeof value !== "string" || value.trim() === "" ? "is empty" : hasControl(value) || /[\u2028\u2029]/.test(value) ? "has a line break or a control character" : null;

// ``` or ~~~ and what follows it, the info string of an opening one
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const closes = (fence: string, line: RegExpExecArray) => line[1]![0] === fence[0] && line[1]!.length >= fence.length && line[2]!.trim() === "";
// what is no line of a paragraph: a list, a quote, code, a table, html
const OTHER_BLOCK = /^(?: {4}|\t| {0,3}(?:[-*+](?:\s|$)|\d{1,9}[.)]\s|[>|<]|#{1,6}(?:\s|$)|(?=[^|]*\|)[ :|-]+$))/;
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;

// the headings markdown writes with a line of = or - under a paragraph: the
// paragraph's first line and the line of signs. Only a paragraph at the top of
// the page, where a line of - under a list or a table is a rule
function underlined(lines: readonly string[]): { from: number; to: number; level: 1 | 2 }[] {
  const found: { from: number; to: number; level: 1 | 2 }[] = [];
  let fence: string | null = null;
  let start = -1;
  // a list, a quote or a table goes on to the next blank line, a list past it while the lines are indented
  let other = false;
  let list = false;
  for (const [i, line] of lines.entries()) {
    const mark = FENCE.exec(line);
    if (fence !== null) {
      if (mark && closes(fence, mark)) fence = null;
      continue;
    }
    if (mark || line.trim() === "") {
      if (mark) fence = mark[1]!;
      start = -1;
      other = false;
      continue;
    }
    const signs = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    if (signs && start >= 0) {
      found.push({ from: start, to: i, level: signs[1]![0] === "=" ? 1 : 2 });
      start = -1;
      continue;
    }
    if (RULE.test(line)) {
      start = -1;
      other = false;
      continue;
    }
    if (OTHER_BLOCK.test(line) && !(start >= 0 && /^(?: {4}|\t)/.test(line))) {
      other = !/^ {0,3}#/.test(line);
      list = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s/.test(line);
      start = -1;
    } else if (start < 0 && !other && !(list && /^\s/.test(line))) {
      list = false;
      start = i;
    }
  }
  return found;
}

// prose with no line that markdown reads as a heading: one would start a section of its own
function proseRefusal(value: unknown): string | null {
  if (typeof value !== "string") return "is a string";
  if ([...value].some((ch) => ch.charCodeAt(0) < 0x20 && ch !== "\n" && ch !== "\r" && ch !== "\t")) return "has a control character";
  // a \r alone ends a line too
  const lines = value.split(/\r\n?|\n/);
  if (lines.some((line) => /^ {0,3}#/.test(line))) return "has a line that starts with #, a heading that would end the prose";
  const heading = underlined(lines)[0];
  if (heading) return `has a line of ${heading.level === 1 ? "=" : "-"} under ${JSON.stringify(lines[heading.from]!.trim().slice(0, 60))}, a heading that would end the prose - a blank line between them makes it a rule`;
  return null;
}

// the shape, where llms.ts is written; the sections are checked when they are computed
export function defineLlms(config: LlmsConfig): Llms {
  if (!config || typeof config !== "object") throw new Error("defineLlms: pass { title, summary?, sections }");
  if (config.title === undefined) throw new Error("llms.ts: title is empty - it is the name of the site, one line");
  checkLlmsShape(config);
  return { ...config };
}

// also what the build asks of the module's data, its functions dropped
export function checkLlmsShape(config: Record<string, unknown> | LlmsConfig): void {
  const c = config as Record<string, unknown>;
  if (c.origin !== undefined) {
    const why = originRefusal(c.origin);
    if (why) throw new Error(`llms.ts: origin ${why}`);
  }
  // a function is checked on what it returns, when the file is written; the
  // build reads the module's data, where a function is dropped
  if (c.title !== undefined && typeof c.title !== "function") {
    const title = lineRefusal(c.title);
    if (title) throw new Error(`llms.ts: title ${title} - it is the name of the site, one line`);
  }
  if (c.summary !== undefined && typeof c.summary !== "function") {
    const why = lineRefusal(c.summary);
    if (why) throw new Error(`llms.ts: summary ${why} - it is one line, the > under the title`);
  }
  if (c.details !== undefined && typeof c.details !== "function") {
    const why = proseRefusal(c.details);
    if (why) throw new Error(`llms.ts: details ${why}`);
  }
  // the build reads the module's data, where a function is dropped: absent there is not absent here
  if (c.sections !== undefined && typeof c.sections !== "function") checkSections(c.sections, "llms.ts: sections");
  if (c.full !== undefined && typeof c.full !== "boolean") throw new Error("llms.ts: full is true, false or left out");
  const policy = readIsrPolicy({ revalidate: c.revalidate, tags: c.tags });
  if (typeof policy === "string") throw new Error(`llms.ts: ${policy}`);
  if (c.tags !== undefined && c.revalidate === undefined) throw new Error("llms.ts: tags name what drops a cached copy, and there is none without revalidate");
}

// the sections as llms.ts returned them, refused by name when one is not one
export function checkSections(value: unknown, at: string): asserts value is readonly LlmsSection[] {
  if (!Array.isArray(value)) throw new Error(`${at} is a list of { title, links }`);
  value.forEach((section: LlmsSection, i) => {
    const where = `${at}[${i}]`;
    if (!section || typeof section !== "object") throw new Error(`${where} is not an object { title, links }`);
    const title = lineRefusal(section.title);
    if (title) throw new Error(`${where}: title ${title}`);
    if (!Array.isArray(section.links)) throw new Error(`${where}: links is a list of { title, url, description? }`);
    section.links.forEach((link: LlmsLink, j) => {
      const here = `${where}.links[${j}]`;
      if (!link || typeof link !== "object") throw new Error(`${here} is not an object { title, url }`);
      const why = lineRefusal(link.title);
      if (why) throw new Error(`${here}: title ${why}`);
      if (typeof link.url !== "string") throw new Error(`${here}: url is a path of the site or an http(s) address`);
      if (link.description !== undefined) {
        const d = lineRefusal(link.description);
        if (d) throw new Error(`${here}: description ${d}`);
      }
      if (link.content !== undefined && typeof link.content !== "string") throw new Error(`${here}: content is markdown, a string`);
    });
  });
}

// every character markdown reads as markup in a line of text, escaped: what
// the data says is shown as written, never as a link, an emphasis, code or html
const inline = (text: string) => text.replace(/[\\`*_[\]<>#|]/g, (ch) => `\\${ch}`);
// an address markdown reads to its end: a ) or a space would close the link
const linkTarget = (href: string) => href.replace(/[()\s<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

// a page's markdown under its ### heading: its own headings moved three levels
// down, so none of them can be a ## section or a ### link of this file. Fenced
// code is left as it is: a # there is code, not a heading. A fence the page
// leaves open is closed here, or every page after it would be its code
export function nestedContent(content: string): string {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  // written with a # first, from the last so the numbers of the others hold
  for (const { from, to, level } of underlined(lines).reverse()) {
    lines.splice(from, to - from + 1, `${"#".repeat(level)} ${lines.slice(from, to).map((line) => line.trim()).join(" ")}`);
  }
  let fence: string | null = null;
  const text = lines
    .map((line) => {
      const opens = FENCE.exec(line);
      if (opens) {
        if (fence === null) fence = opens[1]!;
        else if (closes(fence, opens)) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line.replace(/^ {0,3}(#{1,6})(?=\s|$)/, (_, hashes: string) => "#".repeat(Math.min(6, hashes.length + 3)));
    })
    .join("\n");
  return fence === null ? text : `${text}\n${fence}`;
}

export type ResolvedSection = { title: string; links: Array<{ title: string; href: string; description?: string; content?: string }> };

// the head as it is written for one answer: the functions called, and what
// they return refused as the strings would have been
export type ResolvedLlms = { title: string; summary?: string; details?: string };

export async function resolveLlmsHead(config: Llms, context: LlmsContext): Promise<ResolvedLlms> {
  const value = async (v: PerSite | undefined) => (typeof v === "function" ? await v(context) : v);
  // one after the other, in the order they are written: three calls of the
  // api at once is not what a file read once an hour needs
  const title = await value(config.title);
  const t = lineRefusal(title);
  if (t) throw new Error(`llms.ts: title ${t} - it is the name of the site, one line`);
  const summary = await value(config.summary);
  if (summary !== undefined) {
    const why = lineRefusal(summary);
    if (why) throw new Error(`llms.ts: summary ${why} - it is one line, the > under the title`);
  }
  const details = await value(config.details);
  if (details !== undefined) {
    const why = proseRefusal(details);
    if (why) throw new Error(`llms.ts: details ${why}`);
  }
  return { title: title as string, ...(summary !== undefined ? { summary } : {}), ...(details !== undefined ? { details } : {}) };
}

function head(config: ResolvedLlms): string {
  let out = `# ${inline(config.title.trim())}\n`;
  if (config.summary !== undefined) out += `\n> ${inline(config.summary.trim())}\n`;
  // the app's own prose, from llms.ts: markdown as written, refused a heading
  if (config.details !== undefined && config.details.trim() !== "") out += `\n${config.details.trim().replace(/\r\n?/g, "\n")}\n`;
  return out;
}

// /llms.txt: the title, the summary, the details, and a list of links per section
export function llmsText(config: ResolvedLlms, sections: readonly ResolvedSection[]): string {
  let out = head(config);
  for (const section of sections) {
    out += `\n## ${inline(section.title.trim())}\n\n`;
    for (const link of section.links) {
      out += `- [${inline(link.title.trim())}](${linkTarget(link.href)})${link.description !== undefined ? `: ${inline(link.description.trim())}` : ""}\n`;
    }
  }
  return out;
}

// /llms-full.txt: the same head, and every link of every section with its text
export function llmsFullText(config: ResolvedLlms, sections: readonly ResolvedSection[]): string {
  let out = head(config);
  for (const section of sections) {
    out += `\n## ${inline(section.title.trim())}\n`;
    for (const link of section.links) {
      out += `\n### ${inline(link.title.trim())}\n\nSource: ${linkTarget(link.href)}\n`;
      if (link.description !== undefined) out += `\n${inline(link.description.trim())}\n`;
      if (link.content !== undefined && link.content.trim() !== "") out += `\n${nestedContent(link.content.trim())}\n`;
    }
  }
  return out;
}

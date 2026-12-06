// build-time content generator: reads the framework's docs, changelog,
// version and newest benchmark campaign from the repository and writes
// content.gen.ts, the one module the pages import. deterministic: the same
// sources give the same bytes, and the file is only rewritten when it differs.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import http from "highlight.js/lib/languages/http";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import nginx from "highlight.js/lib/languages/nginx";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { SCENARIOS } from "../../bench/lib/scenarios";

// links the docs carry that point nowhere, as "file.md -> link". an entry
// here is printed as a warning; anything broken and not listed fails the build
const KNOWN_BROKEN: string[] = [];

// docs/README.md lists the pages in reading order but as one flat table, so
// the sidebar groups are cut here: a group starts at the named page and runs,
// in the README's order, until the next start
const GROUP_STARTS: Record<string, string> = {
  "getting-started": "Start here",
  "pages-and-routing": "Pages and data",
  "auth-and-sessions": "Access and state",
  "dev-experience": "Development",
  deploy: "Production",
  "faq-and-troubleshooting": "Reference",
};
const LAST_GROUP = "More";
// listed in the README, but history rather than reading: moved to the end
const GROUPED_LAST = new Set(["migration-0.30"]);

const REPO = "https://github.com/LuigiDavideMicca/borgo";
const RAW = "https://raw.githubusercontent.com/LuigiDavideMicca/borgo/main";
const PINNED_RUN = "run-2026-12-05T19-23-16.json";

const siteDir = join(import.meta.dir, "..");
const repoDir = join(siteDir, "..");
const docsDir = join(repoDir, "docs");

export type TocEntry = { id: string; text: string; depth: 2 | 3 };
export type DocPage = {
  slug: string;
  title: string;
  description: string;
  group: string;
  order: number;
  minutes: number;
  html: string;
  toc: TocEntry[];
};
export type SearchEntry = { slug: string; page: string; heading: string; id: string; text: string };
export type Release = { version: string; date: string; url: string; html: string };
export type BenchRow = { app: string; label: string; sweeps: number[]; median: number };
export type BenchScenario = { id: string; title: string; path: string; unit: "req/s" | "KiB"; rows: BenchRow[] };
export type Bench = {
  file: string;
  capturedAt: string;
  finishedAt: string;
  machine: string;
  note: string;
  driftCount: number;
  comparisons: number;
  worstDrift: { app: string; scenario: string; percent: number };
  scenarios: BenchScenario[];
};
export type Content = {
  docs: DocPage[];
  docGroups: { name: string; slugs: string[] }[];
  searchIndex: SearchEntry[];
  releases: Release[];
  version: string;
  bench: Bench;
  warnings: string[];
};

const TYPES = `export type TocEntry = { id: string; text: string; depth: 2 | 3 };
export type DocPage = {
  slug: string;
  title: string;
  description: string;
  group: string;
  order: number;
  minutes: number;
  html: string;
  toc: TocEntry[];
};
export type SearchEntry = { slug: string; page: string; heading: string; id: string; text: string };
export type Release = { version: string; date: string; url: string; html: string };
export type BenchRow = { app: string; label: string; sweeps: number[]; median: number };
export type BenchScenario = { id: string; title: string; path: string; unit: "req/s" | "KiB"; rows: BenchRow[] };
`;

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("http", http);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

const LANGUAGE: Record<string, string> = {
  bash: "bash",
  sh: "bash",
  shell: "bash",
  css: "css",
  diff: "diff",
  dockerfile: "dockerfile",
  go: "go",
  http: "http",
  ini: "ini",
  toml: "ini",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  json: "json",
  nginx: "nginx",
  sql: "sql",
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  html: "xml",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
};

// raw html the docs may use on purpose; any other tag in prose is text
const RAW_HTML = new Set(["details", "summary", "br", "kbd", "sub", "sup"]);

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

/** github-slugger: the ids GitHub gives headings, which the docs' links rely on */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /g, "-");
    let id = base;
    let n = seen.get(base) ?? 0;
    while (seen.has(id)) id = `${base}-${++n}`;
    seen.set(base, n);
    seen.set(id, seen.get(id) ?? 0);
    return id;
  };
}

/** the text a reader sees, with no markup and no code blocks */
function plain(tokens: Token[] | undefined): string {
  let out = "";
  for (const token of tokens ?? []) {
    const t = token as Tokens.Generic;
    if (t.type === "code" || t.type === "html" || t.type === "hr" || t.type === "def") continue;
    if (t.type === "br" || t.type === "space") out += " ";
    else if (t.type === "list") out += (t.items as Tokens.ListItem[]).map((item) => plain(item.tokens)).join(" ") + " ";
    else if (t.type === "table") {
      const table = t as Tokens.Table;
      out += [table.header, ...table.rows].map((row) => row.map((cell) => plain(cell.tokens)).join(" ")).join(" ") + " ";
    } else if (t.tokens) out += plain(t.tokens) + (t.type === "paragraph" || t.type === "heading" ? " " : "");
    else if (typeof t.text === "string") out += t.text;
  }
  return out;
}

const unescape = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const plainText = (tokens: Token[] | undefined) => unescape(plain(tokens)).replace(/\s+/g, " ").trim();

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return cut.slice(0, at > max / 2 ? at : max).replace(/[\s,;:(—-]+$/, "") + "…";
}

type LinkCheck = { file: string; link: string; slug: string; fragment: string };
type RenderContext = {
  /** repository-relative posix path of the markdown file being rendered */
  file: string;
  /** false for the changelog: its headings carry no id and no anchor */
  anchors: boolean;
  ids: WeakMap<object, string>;
  checks: LinkCheck[];
  failures: string[];
  pages: Set<string>;
};

let ctx: RenderContext;

function resolveLink(href: string): { href: string; attrs: string } {
  if (href.startsWith("#")) {
    const slug = ctx.file.startsWith("docs/") ? ctx.file.slice(5, -3) : "";
    if (slug && slug !== "README") ctx.checks.push({ file: ctx.file, link: href, slug, fragment: href.slice(1) });
    return { href, attrs: "" };
  }
  if (/^https?:\/\//i.test(href)) {
    const host = new URL(href).hostname;
    const own =
      href === REPO || href.startsWith(`${REPO}/`) || href.startsWith(`${REPO}#`) || host === "luigimicca.com" || host.endsWith(".luigimicca.com");
    return { href, attrs: own ? ' rel="noopener"' : ' rel="noopener" target="_blank"' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { href, attrs: "" };

  const hash = href.indexOf("#");
  const path = hash < 0 ? href : href.slice(0, hash);
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  const target = posix.normalize(posix.join(posix.dirname(ctx.file), decodeURI(path)));
  const suffix = fragment ? `#${fragment}` : "";
  if (target.startsWith("../")) {
    ctx.failures.push(`${ctx.file} -> ${href} (leaves the repository)`);
    return { href, attrs: "" };
  }
  const page = target.match(/^docs\/([^/]+)\.md$/);
  if (page) {
    const slug = page[1]!;
    if (slug === "README") return { href: `/docs${suffix}`, attrs: "" };
    if (!ctx.pages.has(slug)) ctx.failures.push(`${ctx.file} -> ${href} (no such page)`);
    else if (fragment) ctx.checks.push({ file: ctx.file, link: href, slug, fragment });
    return { href: `/docs/${slug}${suffix}`, attrs: "" };
  }
  const onDisk = join(repoDir, target);
  if (!existsSync(onDisk)) {
    ctx.failures.push(`${ctx.file} -> ${href} (no such file in the repository)`);
    return { href, attrs: "" };
  }
  const kind = statSync(onDisk).isDirectory() ? "tree" : "blob";
  return { href: `${REPO}/${kind}/main/${target.replace(/\/$/, "")}${suffix}`, attrs: ' rel="noopener"' };
}

const markdown = new Marked({
  gfm: true,
  renderer: {
    heading(token) {
      const { depth } = token;
      const inner = this.parser.parseInline(token.tokens);
      const id = ctx.ids.get(token);
      if (!ctx.anchors || depth < 2 || depth > 4 || id === undefined) return `<h${depth}>${inner}</h${depth}>\n`;
      const said = inner.replace(/<[^>]+>/g, "").replace(/"/g, "&quot;");
      return `<h${depth} id="${id}">${inner}<a class="anchor" href="#${id}" aria-label="Link to the section ${said}">#</a></h${depth}>\n`;
    },
    link({ href, title, tokens }) {
      const link = resolveLink(href);
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(link.href)}"${titleAttr}${link.attrs}>${this.parser.parseInline(tokens)}</a>`;
    },
    image({ href, title, text }) {
      const src = /^[a-z][a-z0-9+.-]*:/i.test(href)
        ? href
        : `${RAW}/${posix.normalize(posix.join(posix.dirname(ctx.file), href))}`;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text)}"${titleAttr} loading="lazy">`;
    },
    code({ text, lang }) {
      const name = (lang ?? "").trim().split(/\s+/)[0]!.toLowerCase() || "text";
      const grammar = LANGUAGE[name];
      const body = grammar ? hljs.highlight(text, { language: grammar, ignoreIllegals: true }).value : escapeHtml(text);
      return `<pre class="code" data-lang="${escapeHtml(name)}"><code>${body}</code></pre>\n`;
    },
    html({ text }) {
      return text
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<\/?([a-zA-Z][\w-]*)[^>]*>|[<>]/g, (tag, name?: string) =>
          name && RAW_HTML.has(name.toLowerCase()) ? tag : escapeHtml(tag),
        );
    },
  },
});

// a table scrolls inside its own box on a narrow screen. code is escaped, so
// the only literal <table> in the output is one the renderer wrote
const render = (tokens: Token[]) =>
  markdown
    .parser(tokens)
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .trim();

function eachHeading(tokens: Token[], visit: (heading: Tokens.Heading) => void) {
  markdown.walkTokens(tokens, (token) => {
    if (token.type === "heading") visit(token as Tokens.Heading);
  });
}

type Rendered = {
  title: string;
  description: string;
  html: string;
  toc: TocEntry[];
  ids: Set<string>;
  sections: { heading: string; id: string; text: string }[];
  words: number;
};

function renderDoc(file: string, source: string, shared: Pick<RenderContext, "checks" | "failures" | "pages">): Rendered {
  const tokens = markdown.lexer(source);
  const ids = new WeakMap<object, string>();
  const slug = slugger();
  const idSet = new Set<string>();
  const toc: TocEntry[] = [];
  eachHeading(tokens, (heading) => {
    const text = plainText(heading.tokens);
    const id = slug(text);
    if (heading.depth === 1) return;
    ids.set(heading, id);
    idSet.add(id);
    if (heading.depth === 2 || heading.depth === 3) toc.push({ id, text, depth: heading.depth });
  });

  const h1 = tokens.findIndex((t) => t.type === "heading" && (t as Tokens.Heading).depth === 1);
  if (h1 < 0) throw new Error(`${file}: no H1`);
  const title = plainText((tokens[h1] as Tokens.Heading).tokens);
  const body = Object.assign(
    tokens.filter((_, i) => i !== h1),
    { links: tokens.links },
  ) as TokensList;
  const firstParagraph = body.find((t) => t.type === "paragraph");

  // one search section for the page's opening, then one per h2/h3; an h4
  // and below belongs to the section above it
  const sections: Rendered["sections"] = [{ heading: "", id: "", text: "" }];
  for (const token of body) {
    if (token.type === "heading" && (token.depth === 2 || token.depth === 3)) {
      sections.push({ heading: plainText(token.tokens), id: ids.get(token)!, text: "" });
    } else {
      const section = sections.at(-1)!;
      if (section.text.length < 400) section.text = `${section.text} ${plainText([token])}`.trim();
    }
  }
  for (const section of sections) section.text = clip(section.text, 140);

  ctx = { file, anchors: true, ids, ...shared };
  const html = render(body);
  return {
    title,
    description: clip(plainText(firstParagraph ? [firstParagraph] : []), 160),
    html,
    toc,
    ids: idSet,
    sections,
    words: plainText(body).split(" ").filter(Boolean).length + codeWords(body),
  };
}

function codeWords(tokens: Token[]): number {
  let words = 0;
  markdown.walkTokens(tokens, (token) => {
    if (token.type === "code") words += token.text.split(/\s+/).filter(Boolean).length;
  });
  return words;
}

function readDocs(warnings: string[]) {
  const files = readdirSync(docsDir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort();
  const pages = new Set(files.map((f) => f.slice(0, -3)));

  // the README's table is the reading order
  const listed: string[] = [];
  for (const line of read(join(docsDir, "README.md")).split("\n")) {
    const row = line.match(/^\|\s*\[[^\]]+\]\((?:\.\/)?([^)#/]+)\.md\)\s*\|/);
    if (row && pages.has(row[1]!) && !listed.includes(row[1]!)) listed.push(row[1]!);
  }
  const groups: { name: string; slugs: string[] }[] = [];
  for (const slug of listed) {
    if (GROUPED_LAST.has(slug)) continue;
    const start = GROUP_STARTS[slug];
    if (start || groups.length === 0) groups.push({ name: start ?? LAST_GROUP, slugs: [] });
    groups.at(-1)!.slugs.push(slug);
  }
  const rest = [
    ...[...pages].filter((slug) => !listed.includes(slug)),
    ...listed.filter((slug) => GROUPED_LAST.has(slug)),
  ];
  if (rest.length > 0) groups.push({ name: LAST_GROUP, slugs: rest });

  const shared = { checks: [] as LinkCheck[], failures: [] as string[], pages };
  const rendered = new Map<string, Rendered>();
  for (const slug of pages) rendered.set(slug, renderDoc(`docs/${slug}.md`, read(join(docsDir, `${slug}.md`)), shared));

  for (const check of shared.checks) {
    if (!rendered.get(check.slug)!.ids.has(check.fragment)) {
      shared.failures.push(`${check.file} -> ${check.link} (no heading with that id)`);
    }
  }
  const failures = [...new Set(shared.failures)];
  const fatal = failures.filter((failure) => {
    const known = KNOWN_BROKEN.includes(failure.replace(/ \([^)]*\)$/, ""));
    if (known) warnings.push(`known broken link: ${failure}`);
    return !known;
  });
  if (fatal.length > 0) {
    throw new Error(`broken links in the docs:\n${fatal.map((f) => `  ${f}`).join("\n")}`);
  }

  const docs: DocPage[] = [];
  const searchIndex: SearchEntry[] = [];
  for (const group of groups) {
    for (const slug of group.slugs) {
      const page = rendered.get(slug)!;
      docs.push({
        slug,
        title: page.title,
        description: page.description,
        group: group.name,
        order: docs.length,
        minutes: Math.max(1, Math.round(page.words / 220)),
        html: page.html,
        toc: page.toc,
      });
      for (const section of page.sections) {
        searchIndex.push({ slug, page: page.title, heading: section.heading, id: section.id, text: section.text });
      }
    }
  }
  return { docs, docGroups: groups, searchIndex };
}

function readReleases(): Release[] {
  const file = "packages/borgo/CHANGELOG.md";
  const source = read(join(repoDir, file));
  const releases: Release[] = [];
  const heading = /^## (?:\[(\d+\.\d+\.\d+[^\]]*)\]\(([^)]+)\)|(\d+\.\d+\.\d+\S*))(?: \((\d{4}-\d{2}-\d{2})\))?\s*$/gm;
  const marks = [...source.matchAll(heading)];
  marks.forEach((mark, i) => {
    const version = (mark[1] ?? mark[3])!;
    const body = source.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? source.length);
    ctx = { file, anchors: false, ids: new WeakMap(), checks: [], failures: [], pages: new Set() };
    const html = render(markdown.lexer(body));
    if (ctx.failures.length > 0) throw new Error(`broken links in the changelog:\n  ${ctx.failures.join("\n  ")}`);
    releases.push({ version, date: mark[4] ?? "", url: mark[2] ?? `${REPO}/releases/tag/v${version}`, html });
  });
  if (releases.length === 0) throw new Error(`${file}: no release headings found`);
  return releases;
}

type RawRun = {
  environment: {
    capturedAt: string;
    host: { osType: string; osRelease: string; cpuModel: string; cpuCount: number; totalMemBytes: number };
    note?: string;
    close?: { finishedAt: string };
  };
  results: Array<{
    app: string;
    manifest: { framework: string };
    status: string;
    pass?: number;
    scenarios: Array<{
      scenario: string;
      status: string;
      load?: { median: { requestsPerSec: number }; runs: Array<{ requestsPerSec: number }> };
      memory?: { bytesPerConnection: number };
    }>;
  }>;
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** relative standard deviation in percent; no figure below two runs */
function rsd(values: number[]): number {
  if (values.length < 2) return NaN;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (mean === 0) return 0;
  const stdev = Math.sqrt(values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1));
  return (stdev / mean) * 100;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

function readBench(): Bench {
  const resultsDir = join(repoDir, "bench", "results");
  const file = readdirSync(resultsDir)
    .filter((f) => f.startsWith("run-") && f.endsWith(".json"))
    .sort()
    .at(-1);
  if (!file) throw new Error("no run-*.json in bench/results");
  const raw = JSON.parse(read(join(resultsDir, file))) as RawRun;

  // every app is measured once per sweep; keep each sweep's figure, in pass order
  type Cell = { app: string; label: string; pass: number; value: number; noise: number };
  const cells = new Map<string, Cell[]>();
  for (const result of raw.results) {
    if (result.status !== "ok") continue;
    for (const s of result.scenarios) {
      if (s.status !== "ok") continue;
      const value = s.load ? s.load.median.requestsPerSec : s.memory ? s.memory.bytesPerConnection / 1024 : undefined;
      if (value === undefined) continue;
      const noise = s.load ? rsd(s.load.runs.map((r) => r.requestsPerSec)) : NaN;
      const key = `${s.scenario} ${result.app}`;
      const cell = { app: result.app, label: result.manifest.framework, pass: result.pass ?? 0, value, noise };
      cells.set(key, [...(cells.get(key) ?? []), cell]);
    }
  }

  // the report's drift table: two sweeps that disagree by more than the
  // run-to-run noise inside either measured the machine, not the framework
  let comparisons = 0;
  let driftCount = 0;
  let worstDrift = { app: "", scenario: "", percent: 0 };
  let worstSpread = -1;
  const scenarios: BenchScenario[] = [];
  for (const scenario of SCENARIOS) {
    const rows: BenchRow[] = [];
    for (const [key, list] of cells) {
      if (!key.startsWith(`${scenario.id} `)) continue;
      list.sort((a, b) => a.pass - b.pass);
      const sweeps = list.map((c) => round(c.value, 1));
      rows.push({ app: list[0]!.app, label: list[0]!.label, sweeps, median: round(median(sweeps), 2) });
      if (scenario.kind !== "load") continue;
      const values = list.map((c) => c.value);
      const min = Math.min(...values);
      const spread = list.length < 2 || min <= 0 ? 0 : ((Math.max(...values) - min) / min) * 100;
      const noise = Math.max(0, ...list.map((c) => (Number.isFinite(c.noise) ? c.noise : 0)));
      comparisons++;
      if (list.length >= 2 && spread > noise) driftCount++;
      if (spread > worstSpread) {
        worstSpread = spread;
        worstDrift = { app: list[0]!.app, scenario: scenario.id, percent: round(spread, 1) };
      }
    }
    if (rows.length === 0) continue;
    const better = scenario.kind === "load" ? -1 : 1;
    rows.sort((a, b) => better * (a.median - b.median) || (a.app < b.app ? -1 : 1));
    scenarios.push({
      id: scenario.id,
      title: scenario.title,
      path: scenario.path,
      unit: scenario.kind === "load" ? "req/s" : "KiB",
      rows,
    });
  }

  if (
    file === PINNED_RUN &&
    (driftCount !== 11 ||
      comparisons !== 27 ||
      worstDrift.app !== "astro" ||
      worstDrift.scenario !== "ssr-page" ||
      worstDrift.percent !== 7.6)
  ) {
    throw new Error(
      `${file}: drift figures differ from the committed report: ${driftCount} of ${comparisons}, worst ${JSON.stringify(worstDrift)}`,
    );
  }

  const host = raw.environment.host;
  return {
    file,
    capturedAt: raw.environment.capturedAt,
    finishedAt: raw.environment.close?.finishedAt ?? "",
    machine: `${host.cpuModel}, ${host.cpuCount} logical cores, ${(host.totalMemBytes / 1024 ** 3).toFixed(1)} GiB, ${host.osType} ${host.osRelease}`,
    note: raw.environment.note ?? "",
    driftCount,
    comparisons,
    worstDrift,
    scenarios,
  };
}

export function build(): Content {
  const warnings: string[] = [];
  const { docs, docGroups, searchIndex } = readDocs(warnings);
  const pkg = JSON.parse(read(join(repoDir, "packages", "borgo", "package.json"))) as { version: string };
  return { docs, docGroups, searchIndex, releases: readReleases(), version: pkg.version, bench: readBench(), warnings };
}

export function serialize(content: Content): string {
  const value = (data: unknown) => JSON.stringify(data, null, 1);
  return (
    "// generated by scripts/content.ts from docs/, packages/borgo and bench/results - do not edit\n" +
    TYPES +
    `export const docs: DocPage[] = ${value(content.docs)};\n` +
    `export const docGroups: { name: string; slugs: string[] }[] = ${value(content.docGroups)};\n` +
    `export const searchIndex: SearchEntry[] = ${value(content.searchIndex)};\n` +
    `export const releases: Release[] = ${value(content.releases)};\n` +
    `export const version: string = ${value(content.version)};\n` +
    "export const bench: {\n  file: string;\n  capturedAt: string;\n  finishedAt: string;\n  machine: string;\n  note: string;\n" +
    "  driftCount: number;\n  comparisons: number;\n  worstDrift: { app: string; scenario: string; percent: number };\n" +
    `  scenarios: BenchScenario[];\n} = ${value(content.bench)};\n`
  );
}

if (import.meta.main) {
  const started = performance.now();
  const content = build();
  for (const warning of content.warnings) console.warn(`warning: ${warning}`);
  const out = join(siteDir, "content.gen.ts");
  const text = serialize(content);
  // an unchanged file is left alone, so a watcher has nothing to react to
  const changed = !existsSync(out) || readFileSync(out, "utf8") !== text;
  if (changed) writeFileSync(out, text);
  console.log(
    `content.gen.ts ${changed ? "written" : "unchanged"}: ${content.docs.length} pages, ` +
      `${content.docs.reduce((n, d) => n + d.toc.length, 0)} toc entries, ${content.searchIndex.length} search entries, ` +
      `${content.releases.length} releases, borgo ${content.version}, ${content.bench.file} ` +
      `(${Math.round(performance.now() - started)} ms)`,
  );
}

// The bytes of /sitemap.xml, /robots.txt and the feeds, from values already
// checked. Every string an app hands over is escaped here, and a character
// XML 1.0 cannot carry at all, escaped or not, is replaced.
import type { RobotsConfig, RobotsRule } from "./robots";
import type { FeedAuthor } from "./feeds";

const REPLACEMENT = String.fromCodePoint(0xfffd);

// XML 1.0's Char production: tab, newline, return, and the rest of unicode
// but the C0 controls, the lone surrogates, U+FFFE and U+FFFF
export function xmlChars(s: string): string {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const ok = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000;
    out += ok ? ch : REPLACEMENT;
  }
  return out;
}

export function xmlEscape(s: string): string {
  return xmlChars(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[ch]!);
}

// "]]>" is the one sequence a section cannot hold: it is split across two
export function xmlCdata(s: string): string {
  return `<![CDATA[${xmlChars(s).split("]]>").join("]]]]><![CDATA[>")}]]>`;
}

// what a path may hold unescaped: RFC 3986's pchar and the slash
const PATH_SAFE = /[A-Za-z0-9\-._~!$&'()*+,;=:@/]/;
const HEX2 = /^[0-9A-Fa-f]{2}$/;
const utf8 = new TextEncoder();

// A path as a browser's address bar would send it: what is already a valid
// escape is kept, every other byte outside the path's own characters is
// escaped. /café and /caf%C3%A9 come out the same
export function encodePath(path: string): string {
  let out = "";
  const chars = [...path];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === "%" && HEX2.test((chars[i + 1] ?? "") + (chars[i + 2] ?? ""))) {
      out += "%" + (chars[i + 1]! + chars[i + 2]!).toUpperCase();
      i += 2;
    } else if (PATH_SAFE.test(ch)) {
      out += ch;
    } else {
      // a lone surrogate is encoded as U+FFFD, as a browser does
      for (const b of utf8.encode(ch)) out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

// --- the sitemap -------------------------------------------------------------

export type SitemapUrl = {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: number;
  // hreflang -> absolute address
  alternates?: Array<[string, string]>;
};

// the protocol's own limits, per file: sitemaps.org
export const SITEMAP_LIMITS = { urls: 50_000, bytes: 50 * 1024 * 1024 };

const URLSET_OPEN =
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n';
const URLSET_CLOSE = "</urlset>\n";

// 0.5, 1.0, 0.85: a plain decimal, never 1e-7
const decimal = (n: number) => {
  const s = String(Number(n.toFixed(4)));
  return s.includes(".") ? s : s + ".0";
};

function urlXml(u: SitemapUrl): string {
  let x = `<url><loc>${xmlEscape(u.loc)}</loc>`;
  if (u.lastmod) x += `<lastmod>${xmlEscape(u.lastmod)}</lastmod>`;
  if (u.changefreq) x += `<changefreq>${xmlEscape(u.changefreq)}</changefreq>`;
  if (u.priority !== undefined) x += `<priority>${decimal(u.priority)}</priority>`;
  for (const [lang, href] of u.alternates ?? []) {
    x += `<xhtml:link rel="alternate" hreflang="${xmlEscape(lang)}" href="${xmlEscape(href)}"/>`;
  }
  return x + "</url>\n";
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

// The files of a sitemap: one urlset while it fits in one file, otherwise
// parts of at most limits.urls addresses and limits.bytes bytes each, and an
// index naming them. partUrl is the absolute address of part n, from 1
export function sitemapFiles(
  urls: readonly SitemapUrl[],
  partUrl: (n: number) => string,
  limits: { urls: number; bytes: number } = SITEMAP_LIMITS,
): { index: string | null; parts: string[] } {
  const frame = bytes(URLSET_OPEN) + bytes(URLSET_CLOSE);
  const parts: Array<{ body: string[]; size: number; lastmod?: string }> = [];
  let current = { body: [] as string[], size: frame, lastmod: undefined as string | undefined };
  for (const u of urls) {
    const x = urlXml(u);
    const size = bytes(x);
    if (frame + size > limits.bytes) throw new Error(`sitemap: the entry for ${u.loc} alone is over the ${limits.bytes} bytes a sitemap file may be`);
    if (current.body.length >= limits.urls || current.size + size > limits.bytes) {
      parts.push(current);
      current = { body: [], size: frame, lastmod: undefined };
    }
    current.body.push(x);
    current.size += size;
    if (u.lastmod && (!current.lastmod || Date.parse(u.lastmod) > Date.parse(current.lastmod))) current.lastmod = u.lastmod;
  }
  parts.push(current);
  const files = parts.map((p) => URLSET_OPEN + p.body.join("") + URLSET_CLOSE);
  if (parts.length === 1) return { index: null, parts: files };
  if (parts.length > limits.urls) throw new Error(`sitemap: ${parts.length} files are more than one index may name`);
  const index =
    '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    parts
      .map((p, i) => `<sitemap><loc>${xmlEscape(partUrl(i + 1))}</loc>${p.lastmod ? `<lastmod>${xmlEscape(p.lastmod)}</lastmod>` : ""}</sitemap>\n`)
      .join("") +
    "</sitemapindex>\n";
  return { index, parts: files };
}

// --- robots.txt ----------------------------------------------------------------

const asList = (v: string | readonly string[] | undefined): readonly string[] => (v === undefined ? [] : typeof v === "string" ? [v] : v);

// Next's output, line for line: a group per rule, the sitemaps after them
export function robotsText(config: RobotsConfig, ownSitemap: string | null): string {
  const rules: readonly RobotsRule[] = Array.isArray(config.rules) ? config.rules : [config.rules as RobotsRule];
  let out = "";
  for (const rule of rules) {
    const agents = asList(rule.userAgent);
    for (const agent of agents.length ? agents : ["*"]) out += `User-Agent: ${agent}\n`;
    const allow = asList(rule.allow);
    const disallow = asList(rule.disallow);
    for (const path of allow) out += `Allow: ${encodePath(path)}\n`;
    for (const path of disallow) out += `Disallow: ${encodePath(path)}\n`;
    // a group with no rule is read differently by different crawlers; this one line means "nothing is disallowed" to all
    if (!allow.length && !disallow.length) out += "Disallow:\n";
    if (rule.crawlDelay !== undefined) out += `Crawl-delay: ${rule.crawlDelay}\n`;
    out += "\n";
  }
  if (config.host) out += `Host: ${config.host}\n`;
  const sitemaps = config.sitemap === false ? [] : config.sitemap === undefined ? (ownSitemap ? [ownSitemap] : []) : asList(config.sitemap);
  for (const url of sitemaps) out += `Sitemap: ${new URL(url).href}\n`;
  return out;
}

// --- feeds -----------------------------------------------------------------------

export type FeedChannel = {
  format: "rss" | "atom";
  title: string;
  description?: string;
  // absolute: the page the feed is of, and the feed itself
  link: string;
  self: string;
  lang?: string;
  author?: FeedAuthor;
};

export type ResolvedItem = {
  title: string;
  url: string;
  id: string;
  // permalink: the id is the address
  idIsUrl: boolean;
  date: Date;
  updated?: Date;
  summary?: string;
  content?: string;
  author?: FeedAuthor;
};

const authorName = (a: FeedAuthor) => (typeof a === "string" ? a : a.name);

function atomAuthor(a: FeedAuthor): string {
  if (typeof a === "string") return `<author><name>${xmlEscape(a)}</name></author>`;
  return `<author><name>${xmlEscape(a.name)}</name>${a.email ? `<email>${xmlEscape(a.email)}</email>` : ""}${a.url ? `<uri>${xmlEscape(a.url)}</uri>` : ""}</author>`;
}

// RSS's <author> is an email address; a name alone goes in dc:creator
function rssAuthor(a: FeedAuthor): string {
  if (typeof a !== "string" && a.email) return `<author>${xmlEscape(`${a.email} (${a.name})`)}</author>`;
  return `<dc:creator>${xmlEscape(authorName(a))}</dc:creator>`;
}

const newest = (items: readonly ResolvedItem[]): Date | null =>
  items.reduce<Date | null>((max, i) => {
    const d = i.updated ?? i.date;
    return !max || d > max ? d : max;
  }, null);

export function rssXml(channel: FeedChannel, items: readonly ResolvedItem[], now: Date): string {
  const built = newest(items) ?? now;
  let x =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">\n' +
    "<channel>\n" +
    `<title>${xmlEscape(channel.title)}</title>\n` +
    `<link>${xmlEscape(channel.link)}</link>\n` +
    `<description>${xmlEscape(channel.description ?? channel.title)}</description>\n` +
    (channel.lang ? `<language>${xmlEscape(channel.lang)}</language>\n` : "") +
    `<lastBuildDate>${built.toUTCString()}</lastBuildDate>\n` +
    `<atom:link href="${xmlEscape(channel.self)}" rel="self" type="application/rss+xml"/>\n`;
  for (const item of items) {
    x +=
      "<item>" +
      `<title>${xmlEscape(item.title)}</title>` +
      `<link>${xmlEscape(item.url)}</link>` +
      `<guid isPermaLink="${item.idIsUrl}">${xmlEscape(item.id)}</guid>` +
      `<pubDate>${item.date.toUTCString()}</pubDate>` +
      (item.summary !== undefined ? `<description>${xmlEscape(item.summary)}</description>` : "") +
      (item.content !== undefined ? `<content:encoded>${xmlCdata(item.content)}</content:encoded>` : "") +
      (item.author ?? channel.author ? rssAuthor((item.author ?? channel.author)!) : "") +
      "</item>\n";
  }
  return x + "</channel>\n</rss>\n";
}

export function atomXml(channel: FeedChannel, items: readonly ResolvedItem[], now: Date): string {
  const updated = newest(items) ?? now;
  let x =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<feed xmlns="http://www.w3.org/2005/Atom"${channel.lang ? ` xml:lang="${xmlEscape(channel.lang)}"` : ""}>\n` +
    `<title>${xmlEscape(channel.title)}</title>\n` +
    (channel.description !== undefined ? `<subtitle>${xmlEscape(channel.description)}</subtitle>\n` : "") +
    `<link href="${xmlEscape(channel.link)}" rel="alternate" type="text/html"/>\n` +
    `<link href="${xmlEscape(channel.self)}" rel="self" type="application/atom+xml"/>\n` +
    `<id>${xmlEscape(channel.self)}</id>\n` +
    `<updated>${updated.toISOString()}</updated>\n` +
    (channel.author ? atomAuthor(channel.author) + "\n" : "");
  for (const item of items) {
    x +=
      "<entry>" +
      `<title>${xmlEscape(item.title)}</title>` +
      `<link href="${xmlEscape(item.url)}" rel="alternate"/>` +
      `<id>${xmlEscape(item.id)}</id>` +
      `<published>${item.date.toISOString()}</published>` +
      `<updated>${(item.updated ?? item.date).toISOString()}</updated>` +
      (item.author ? atomAuthor(item.author) : "") +
      (item.summary !== undefined ? `<summary>${xmlEscape(item.summary)}</summary>` : "") +
      (item.content !== undefined ? `<content type="html">${xmlEscape(item.content)}</content>` : "") +
      "</entry>\n";
  }
  return x + "</feed>\n";
}

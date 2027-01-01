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
const ALL_SAFE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]*$/;
export function encodePath(path: string): string {
  if (ALL_SAFE.test(path)) return path;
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
  // the extensions: every address absolute, every value checked
  images?: string[];
  videos?: SitemapVideoXml[];
  news?: SitemapNewsXml;
};

export type SitemapVideoXml = {
  thumbnail: string;
  title: string;
  description: string;
  content?: string;
  player?: string;
  duration?: number;
  expires?: string;
  rating?: number;
  views?: number;
  published?: string;
  tags?: string[];
  familyFriendly?: boolean;
  restriction?: { relationship: string; countries: string[] };
  requiresSubscription?: boolean;
  uploader?: { name: string; info?: string };
  platform?: { relationship: string; platforms: string[] };
  live?: boolean;
};

export type SitemapNewsXml = { name: string; language: string; date: string; title: string };

// the protocol's own limits, per file: sitemaps.org
export const SITEMAP_LIMITS = { urls: 50_000, bytes: 50 * 1024 * 1024 };

// the extensions' namespaces, declared by a file whose entries use them and by no other
const EXTENSIONS = {
  image: ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"',
  video: ' xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"',
  news: ' xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"',
} as const;
type Extension = keyof typeof EXTENSIONS;
const EXTENSION_NAMES = Object.keys(EXTENSIONS) as Extension[];

const urlsetOpen = (used: ReadonlySet<Extension>) =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"' +
  EXTENSION_NAMES.filter((name) => used.has(name))
    .map((name) => EXTENSIONS[name])
    .join("") +
  ">\n";
const URLSET_OPEN = urlsetOpen(new Set());
const URLSET_CLOSE = "</urlset>\n";

const extensionsOf = (u: SitemapUrl): Extension[] => [
  ...(u.images?.length ? (["image"] as const) : []),
  ...(u.videos?.length ? (["video"] as const) : []),
  ...(u.news ? (["news"] as const) : []),
];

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
  for (const image of u.images ?? []) x += `<image:image><image:loc>${xmlEscape(image)}</image:loc></image:image>`;
  for (const video of u.videos ?? []) x += videoXml(video);
  if (u.news) {
    x +=
      `<news:news><news:publication><news:name>${xmlEscape(u.news.name)}</news:name><news:language>${xmlEscape(u.news.language)}</news:language></news:publication>` +
      `<news:publication_date>${xmlEscape(u.news.date)}</news:publication_date><news:title>${xmlEscape(u.news.title)}</news:title></news:news>`;
  }
  return x + "</url>\n";
}

const yesNo = (b: boolean) => (b ? "yes" : "no");

// the elements in the order the extension's schema lists them
function videoXml(v: SitemapVideoXml): string {
  const el = (name: string, text: string, attrs = "") => `<video:${name}${attrs}>${xmlEscape(text)}</video:${name}>`;
  let x = "<video:video>" + el("thumbnail_loc", v.thumbnail) + el("title", v.title) + el("description", v.description);
  if (v.content !== undefined) x += el("content_loc", v.content);
  if (v.player !== undefined) x += el("player_loc", v.player);
  if (v.duration !== undefined) x += el("duration", String(v.duration));
  if (v.expires !== undefined) x += el("expiration_date", v.expires);
  if (v.rating !== undefined) x += el("rating", decimal(v.rating));
  if (v.views !== undefined) x += el("view_count", String(v.views));
  if (v.published !== undefined) x += el("publication_date", v.published);
  for (const tag of v.tags ?? []) x += el("tag", tag);
  if (v.familyFriendly !== undefined) x += el("family_friendly", yesNo(v.familyFriendly));
  if (v.restriction) x += el("restriction", v.restriction.countries.join(" "), ` relationship="${xmlEscape(v.restriction.relationship)}"`);
  if (v.requiresSubscription !== undefined) x += el("requires_subscription", yesNo(v.requiresSubscription));
  if (v.uploader) x += el("uploader", v.uploader.name, v.uploader.info ? ` info="${xmlEscape(v.uploader.info)}"` : "");
  if (v.platform) x += el("platform", v.platform.platforms.join(" "), ` relationship="${xmlEscape(v.platform.relationship)}"`);
  if (v.live !== undefined) x += el("live", yesNo(v.live));
  return x + "</video:video>";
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
  type Part = { body: string[]; size: number; lastmod?: string; used: Set<Extension> };
  const parts: Part[] = [];
  const empty = (): Part => ({ body: [], size: frame, lastmod: undefined, used: new Set() });
  // what the namespaces an entry needs add to a file that does not declare them yet
  const declared = (names: readonly Extension[], used: ReadonlySet<Extension>) => names.reduce((n, name) => n + (used.has(name) ? 0 : bytes(EXTENSIONS[name])), 0);
  let current = empty();
  for (const u of urls) {
    const x = urlXml(u);
    const needs = extensionsOf(u);
    const size = bytes(x);
    if (frame + declared(needs, new Set()) + size > limits.bytes) throw new Error(`sitemap: the entry for ${u.loc} alone is over the ${limits.bytes} bytes a sitemap file may be`);
    if (current.body.length >= limits.urls || current.size + declared(needs, current.used) + size > limits.bytes) {
      parts.push(current);
      current = empty();
    }
    current.size += declared(needs, current.used) + size;
    for (const name of needs) current.used.add(name);
    current.body.push(x);
    if (u.lastmod && (!current.lastmod || Date.parse(u.lastmod) > Date.parse(current.lastmod))) current.lastmod = u.lastmod;
  }
  parts.push(current);
  const files = parts.map((p) => urlsetOpen(p.used) + p.body.join("") + URLSET_CLOSE);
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
  format: "rss" | "atom" | "json";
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

// JSON Feed 1.1, https://www.jsonfeed.org/version/1.1/: the same channel and
// items as an object. Every string an app hands over is a JSON string, written
// by JSON.stringify, which escapes the quotes, the controls and a lone
// surrogate; nothing is put into the text by hand
const jsonAuthor = (a: FeedAuthor): { name: string; url?: string } => (typeof a === "string" ? { name: a } : { name: a.name, ...(a.url ? { url: a.url } : {}) });

export function jsonFeed(channel: FeedChannel, items: readonly ResolvedItem[]): string {
  const feed = {
    version: "https://jsonfeed.org/version/1.1",
    title: channel.title,
    home_page_url: channel.link,
    feed_url: channel.self,
    ...(channel.description !== undefined ? { description: channel.description } : {}),
    ...(channel.lang ? { language: channel.lang } : {}),
    ...(channel.author ? { authors: [jsonAuthor(channel.author)] } : {}),
    items: items.map((item) => ({
      id: item.id,
      url: item.url,
      title: item.title,
      // the format wants one of the two contents in every item: one with no
      // html is written with its summary, or its title, as its text
      ...(item.content !== undefined ? { content_html: item.content } : { content_text: item.summary ?? item.title }),
      ...(item.summary !== undefined ? { summary: item.summary } : {}),
      date_published: item.date.toISOString(),
      ...(item.updated ? { date_modified: item.updated.toISOString() } : {}),
      ...(item.author ? { authors: [jsonAuthor(item.author)] } : {}),
    })),
  };
  return JSON.stringify(feed, null, 2) + "\n";
}

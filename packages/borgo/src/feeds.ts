// feeds.ts at the app root: RSS 2.0, Atom and JSON Feed 1.1 feeds, one per declaration, or
// one per language of i18n.ts for a path that starts with /[lang]. The render
// service answers them, the go front caches them as it caches a page, and
// every document links the ones of its language from its head.
import { readIsrPolicy } from "./isr";
import { LLMS_FULL_PATH, LLMS_PATH } from "./llms";
import { RESERVED_PATHS } from "./redirects";
import { addressPatternRefusal, originRefusal, type SitemapContext } from "./sitemap";
import type { Site } from "./sites";
import type { TenantFact } from "./tenants";

export type FeedAuthor = string | { name: string; email?: string; url?: string };

export type FeedItem = {
  title: string;
  // a path of the site or an http(s) address
  url: string;
  // when it was published
  date: Date | string;
  updated?: Date | string;
  // plain text
  summary?: string;
  // html, the whole of it, written with absolute addresses: a reader has no page to resolve a path against
  content?: string;
  author?: FeedAuthor;
  // stable across edits to url; url when absent
  id?: string;
};

export type FeedContext = SitemapContext & {
  // the language of the copy being written, for a path that starts with /[lang]
  lang?: string;
};

// the site, in an app with sites.ts: a feed's title is often its name
type PerLanguage = string | ((context: { lang?: string; site?: Site } & TenantFact) => string);

export type FeedFormat = "rss" | "atom" | "json";

export type FeedDeclaration = {
  // /feed.xml, or /[lang]/blog/feed.xml for one feed per language
  path: string;
  // "rss" when absent; "json" is JSON Feed 1.1
  format?: FeedFormat;
  title: PerLanguage;
  description?: PerLanguage;
  // the page the feed is the feed of, a path or an address; / or /[lang] when absent
  link?: string;
  // the author of every item that names none; an Atom feed needs one or the other
  author?: FeedAuthor;
  items: (context: FeedContext) => readonly FeedItem[] | Promise<readonly FeedItem[]>;
  // a <link rel="alternate"> in the head of every document of its language; true when absent
  head?: boolean;
  revalidate?: number | "manual";
  tags?: readonly string[];
};

export type FeedsConfig = {
  // https://example.com; i18n.ts's origin when absent
  origin?: string;
  feeds: readonly FeedDeclaration[];
};

export type Feeds = FeedsConfig;

export const LANG_SEGMENT = "/[lang]";

// addresses borgo answers itself whenever the files that declare them exist
export const SITEMAP_PATH = "/sitemap.xml";
export const ROBOTS_PATH = "/robots.txt";
export const SITEMAP_PARTS_DIR = "/sitemaps";

export function feedPathRefusal(path: unknown): string | null {
  const shape = addressPatternRefusal(path);
  if (shape) return shape;
  const p = path as string;
  const rest = p.startsWith(LANG_SEGMENT + "/") ? p.slice(LANG_SEGMENT.length) : p;
  if (/[[\]]/.test(rest)) return "names a param - a feed has one address, and [lang] as its first segment is the one param it takes";
  if (p.includes("%")) return "is written decoded";
  if (rest === "/") return "is the home page";
  const reserved = RESERVED_PATHS.find((r) => rest === r || rest.startsWith(r + "/") || p === r || p.startsWith(r + "/"));
  if (reserved) return `is under ${reserved}, which is borgo's own`;
  if (p === SITEMAP_PATH || p === ROBOTS_PATH || p === SITEMAP_PARTS_DIR || p.startsWith(SITEMAP_PARTS_DIR + "/")) return "is an address of sitemap.ts or robots.ts";
  if (p === LLMS_PATH || p === LLMS_FULL_PATH) return "is an address of llms.ts";
  return null;
}

function checkAuthor(author: unknown, at: string): void {
  if (author === undefined) return;
  if (typeof author === "string") {
    if (author.trim() === "") throw new Error(`${at} is empty`);
    return;
  }
  const a = author as { name?: unknown; email?: unknown; url?: unknown };
  if (!a || typeof a !== "object" || typeof a.name !== "string" || a.name.trim() === "") throw new Error(`${at} is a name, or { name, email?, url? }`);
  if (a.email !== undefined && (typeof a.email !== "string" || !/^[^\s@<>()"]+@[^\s@<>()"]+$/.test(a.email))) throw new Error(`${at}.email is not an address`);
  if (a.url !== undefined && (typeof a.url !== "string" || !/^https?:\/\/[^\s]+$/i.test(a.url))) throw new Error(`${at}.url is not an http(s) address`);
}

export function checkFeedsShape(config: FeedsConfig | Record<string, unknown>): void {
  const c = config as FeedsConfig;
  if (!c || typeof c !== "object" || !Array.isArray(c.feeds)) throw new Error("feeds.ts: pass { origin?, feeds: [...] }");
  if (c.origin !== undefined) {
    const why = originRefusal(c.origin);
    if (why) throw new Error(`feeds.ts: origin ${why}`);
  }
  const seen = new Set<string>();
  c.feeds.forEach((feed, i) => {
    const at = `feeds.ts: feeds[${i}]${typeof feed?.path === "string" ? ` (${JSON.stringify(feed.path)})` : ""}`;
    if (!feed || typeof feed !== "object") throw new Error(`${at} is not an object { path, title, items }`);
    const why = feedPathRefusal(feed.path);
    if (why) throw new Error(`${at}: path ${why}`);
    if (seen.has(feed.path)) throw new Error(`${at}: path is declared twice`);
    seen.add(feed.path);
    if (feed.format !== undefined && feed.format !== "rss" && feed.format !== "atom" && feed.format !== "json") throw new Error(`${at}: format is "rss", "atom" or "json"`);
    // functions are dropped when the build reads the module: absent there is not a mistake
    for (const name of ["title", "description"] as const) {
      const v = (feed as Record<string, unknown>)[name];
      if (v !== undefined && typeof v !== "string" && typeof v !== "function") throw new Error(`${at}: ${name} is a string or a function of { lang, site }`);
    }
    if (feed.link !== undefined && (typeof feed.link !== "string" || !(/^\/(?!\/)/.test(feed.link) || /^https?:\/\//i.test(feed.link)) || /\s/.test(feed.link))) {
      throw new Error(`${at}: link is a path of the site or an http(s) address`);
    }
    checkAuthor(feed.author, `${at}: author`);
    if (feed.head !== undefined && typeof feed.head !== "boolean") throw new Error(`${at}: head is true, false or left out`);
    const policy = readIsrPolicy({ revalidate: feed.revalidate, tags: feed.tags });
    if (typeof policy === "string") throw new Error(`${at}: ${policy}`);
    if (feed.tags !== undefined && feed.revalidate === undefined) throw new Error(`${at}: tags name what drops a cached copy, and there is none without revalidate`);
  });
}

export function defineFeeds(config: FeedsConfig): Feeds {
  checkFeedsShape(config);
  config.feeds.forEach((feed, i) => {
    if (feed.title === undefined) throw new Error(`feeds.ts: feeds[${i}]: title is required`);
    if (typeof feed.items !== "function") throw new Error(`feeds.ts: feeds[${i}]: items is a function returning the items`);
  });
  return { ...config, feeds: [...config.feeds] };
}

export { checkAuthor as checkFeedAuthor };

// sitemap.ts at the app root: the addresses search engines are told about.
// Every page without a param is listed on its own; entries() adds the rest
// and may replace one of those. The render service answers /sitemap.xml from
// it, and the go front caches the answer as it caches a page.
import type { ApiClient } from "./api";
import type { Site } from "./sites";
import type { TenantFact } from "./tenants";
import { readIsrPolicy } from "./isr";

export type ChangeFrequency = "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";

// an image of the page, for the image extension of the protocol: its
// address, a path of the site or an http(s) address
export type SitemapImage = string | { url: string };

// who may, or may not, be shown a video
export type SitemapVideoRestriction = { relationship: "allow" | "deny"; countries: readonly string[] };
export type SitemapVideoPlatform = { relationship: "allow" | "deny"; platforms: ReadonlyArray<"web" | "mobile" | "tv"> };

// a video of the page, for the video extension: the three texts a result is
// shown with, and where the file or its player is
export type SitemapVideo = {
  // the picture a result shows: a path of the site or an http(s) address
  thumbnail: string;
  // at most 100 characters
  title: string;
  // at most 2048 characters
  description: string;
  // the media file itself, and a player of it: one of the two at least
  content?: string;
  player?: string;
  // seconds, 1 to 28800
  duration?: number;
  // the day it stops being available
  expires?: Date | string;
  // 0.0 to 5.0
  rating?: number;
  views?: number;
  published?: Date | string;
  // at most 32
  tags?: readonly string[];
  // false for a video only shown with safe search off
  familyFriendly?: boolean;
  // ISO 3166 codes: the countries it may, or may not, be shown in
  restriction?: SitemapVideoRestriction;
  requiresSubscription?: boolean;
  // a name, or a name and the page about them
  uploader?: string | { name: string; info?: string };
  platform?: SitemapVideoPlatform;
  live?: boolean;
};

// the page as a news article, for the news extension
export type SitemapNews = {
  // the publication as its site names it, and the language of the article:
  // two or three letters, zh-cn or zh-tw. A page of pages/[lang]/ may leave
  // the language out, and is written in the language of each address
  publication: { name: string; language?: string };
  // when the article was first published
  date: Date | string;
  title: string;
};

export type SitemapEntry = {
  // a path of the site: /blog/hello. Under i18n.ts a page of pages/[lang]/ is
  // named without its language, as i18n.href names it, and listed once per language
  path: string;
  // the languages a page of pages/[lang]/ exists in; every language when absent
  languages?: readonly string[];
  // hreflang -> path or url, for a page outside pages/[lang]/ that has versions elsewhere
  alternates?: Readonly<Record<string, string>>;
  lastModified?: Date | string;
  changeFrequency?: ChangeFrequency;
  priority?: number;
  // new in 2.0, the extensions of the protocol: the images and the videos of
  // the page, 1000 images at most, and the page as a news article
  images?: readonly SitemapImage[];
  videos?: readonly SitemapVideo[];
  news?: SitemapNews;
};

export type SitemapContext = {
  // the api, called as nobody: no cookie and no session reach it
  api: ApiClient;
  apiUrl: string;
  // in an app with sites.ts: the site whose file this is, written under its origin
  site?: Site;
} & TenantFact;

export type SitemapConfig = {
  // https://example.com, what every address is written under; i18n.ts's origin when absent
  origin?: string;
  // the pages without params, listed on their own; true when absent
  routes?: boolean;
  // addresses left out of that list, written as pages are named: /login, /admin/[...rest]
  exclude?: readonly string[];
  entries?: (context: SitemapContext) => readonly SitemapEntry[] | Promise<readonly SitemapEntry[]>;
  // as a page's: absent, the sitemap is computed on every request
  revalidate?: number | "manual";
  tags?: readonly string[];
  // IndexNow: the key served at /<key>.txt, and what borgo indexnow submits
  // the sitemap's addresses under. Nothing is sent unless that command runs
  indexNow?: { key: string };
};

export type Sitemap = SitemapConfig;

// IndexNow's grammar for a key: 8 to 128 of letters, digits and dashes
export function indexNowKeyRefusal(key: unknown): string | null {
  if (typeof key !== "string" || !/^[A-Za-z0-9-]{8,128}$/.test(key)) return "is 8 to 128 letters, digits and dashes - openssl rand -hex 16 writes one";
  return null;
}

// where the key file is served: at the root, as IndexNow looks for it by default
export const indexNowKeyPath = (key: string) => `/${key}.txt`;

export const CHANGE_FREQUENCIES: readonly string[] = ["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"];

// https://example.com, or a reason. Never taken from a request: an address
// built from the Host header is an address a client chose
export function originRefusal(origin: unknown): string | null {
  if (typeof origin !== "string") return "must be a string, https://example.com";
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return `${JSON.stringify(origin)} is not a url - write a scheme and a host, https://example.com`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return `${JSON.stringify(origin)} must be http or https`;
  if (url.username || url.password) return `${JSON.stringify(origin)} carries credentials`;
  if (origin.replace(/\/+$/, "") !== url.origin) {
    return `${JSON.stringify(origin)} must be a scheme and a host only, written as ${JSON.stringify(url.origin)} - no path, query, upper case or default port`;
  }
  return null;
}

// a pattern an exclude entry may be: the grammar of a page's address
export function addressPatternRefusal(address: unknown): string | null {
  if (typeof address !== "string" || !address.startsWith("/")) return "must be a path starting with /";
  if (address !== "/" && (address.endsWith("/") || address.includes("//"))) return "has an empty segment";
  if (/[?#\\\s]/.test(address) || [...address].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return "is a path only - no query, fragment, backslash, space or control character";
  }
  const segments = address.split("/");
  if (segments.some((s) => s === "." || s === "..")) return "has a dot segment";
  const bare = address.replace(/\[\[\.\.\.\w+\]\]|\[\.\.\.\w+\]|\[\w+\]/g, "");
  if (/[[\]]/.test(bare)) return "has a bracket the router does not read - [name], [...name] and [[...name]] are the three forms";
  const rest = segments.findIndex((s) => s.startsWith("[...") || s.startsWith("[[..."));
  if (rest >= 0 && rest !== segments.length - 1) return "a [...param] or [[...param]] segment must be the last one";
  return null;
}

// what may be read without a request: the shape, where sitemap.ts is
// written. The entries are checked when they are computed
export function defineSitemap(config: SitemapConfig): Sitemap {
  if (!config || typeof config !== "object") throw new Error("defineSitemap: pass { origin?, exclude?, entries? }");
  checkSitemapShape(config);
  return { ...config };
}

// also what the build asks of the module's data, its functions dropped
export function checkSitemapShape(config: Record<string, unknown> | SitemapConfig): void {
  const c = config as Record<string, unknown>;
  if (c.origin !== undefined) {
    const why = originRefusal(c.origin);
    if (why) throw new Error(`sitemap.ts: origin ${why}`);
  }
  if (c.routes !== undefined && typeof c.routes !== "boolean") throw new Error("sitemap.ts: routes is true, false or left out");
  if (c.exclude !== undefined) {
    if (!Array.isArray(c.exclude)) throw new Error("sitemap.ts: exclude is a list of addresses, /login or /admin/[...rest]");
    c.exclude.forEach((address, i) => {
      const why = addressPatternRefusal(address);
      if (why) throw new Error(`sitemap.ts: exclude[${i}] ${JSON.stringify(address)} ${why}`);
    });
  }
  if (c.entries !== undefined && typeof c.entries !== "function") throw new Error("sitemap.ts: entries is a function returning the entries");
  const policy = readIsrPolicy({ revalidate: c.revalidate, tags: c.tags });
  if (typeof policy === "string") throw new Error(`sitemap.ts: ${policy}`);
  if (c.tags !== undefined && c.revalidate === undefined) throw new Error("sitemap.ts: tags name what drops a cached copy, and there is none without revalidate");
  if (c.indexNow !== undefined) {
    const n = c.indexNow as { key?: unknown } | null;
    if (!n || typeof n !== "object" || Array.isArray(n) || Object.keys(n).some((k) => k !== "key")) throw new Error("sitemap.ts: indexNow is { key }");
    const why = indexNowKeyRefusal(n.key);
    if (why) throw new Error(`sitemap.ts: indexNow.key ${why}`);
  }
}

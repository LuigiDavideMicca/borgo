// /sitemap.xml, /robots.txt and the feeds, as the render service answers
// them: the addresses they live at, what each says to the go front's cache,
// and the bytes. Absolute addresses are written under an origin the app
// declared, never under the Host a request carried.
import { BorgoError } from "./errors";
import type { FeedAuthor, FeedDeclaration, FeedFormat, FeedItem, Feeds } from "./feeds";
import { checkFeedAuthor, LANG_SEGMENT, ROBOTS_PATH, SITEMAP_PATH } from "./feeds";
import { languagePrefix, localizedPath, xDefault, type I18n, type RouteI18n } from "./i18n";
import { checkSections, LLMS_FULL_PATH, LLMS_PATH, llmsFullText, llmsText, resolveLlmsHead, type Llms, type ResolvedSection } from "./llms";
import type { Site } from "./sites";
import { placeFact } from "./tenants";
import { keyToPattern } from "./localized";
import { atomXml, encodePath, jsonFeed, robotsText, rssXml, sitemapFiles, SITEMAP_LIMITS, xmlEscape, type ResolvedItem, type SitemapNewsXml, type SitemapUrl, type SitemapVideoXml } from "./metadata-xml";
import { patternsIntersect, slashed, type CompiledRedirect, type TrailingSlash } from "./redirects";
import type { Robots } from "./robots";
import { canonicalPath, compareRoutes, matchRoute, safeLang } from "./router";
import { CHANGE_FREQUENCIES, indexNowKeyPath, originRefusal, type Sitemap, type SitemapContext, type SitemapEntry } from "./sitemap";

export { LLMS_FULL_PATH, LLMS_PATH, ROBOTS_PATH, SITEMAP_PATH };
// the parts of a sitemap over one file's limits: /sitemaps/1.xml, /sitemaps/2.xml;
// every address of one segment under /sitemaps/ is the sitemap's
export const SITEMAP_PART_PATTERN = "/sitemaps/:part";
const PART = /^\/sitemaps\/([1-9][0-9]{0,8})\.xml$/;

export const SITEMAP_TYPE = "application/xml; charset=utf-8";
export const ROBOTS_TYPE = "text/plain; charset=utf-8";
// llmstxt.org's files are markdown; text/plain is what a browser and a crawler both show as text
export const LLMS_TYPE = "text/plain; charset=utf-8";
const FEED_TYPE = { rss: "application/rss+xml", atom: "application/atom+xml", json: "application/feed+json" } as const;

type RouteInfo = { pattern: string; i18n?: RouteI18n; fixed?: Record<string, string> };

export type SiteFiles = {
  routes: readonly RouteInfo[];
  i18n?: I18n | null;
  sitemap?: Sitemap | null;
  robots?: Robots | null;
  feeds?: Feeds | null;
  llms?: Llms | null;
  redirects?: readonly CompiledRedirect[] | null;
  // BORGO_ORIGIN, read where the app runs: the origin of last resort
  origin?: string | null;
  // redirects.ts's trailingSlash: the sitemap spells a page as the site does
  trailingSlash?: TrailingSlash | null;
  // in an app with sites.ts: the site these files are written for, whose
  // origin is the one origin they know
  site?: Site | null;
  // the set the front's policy table is made from in an app with tenants:
  // the addresses, and no tenant to write a title for
  template?: boolean;
};

// The origin a product its users host themselves is reached at is known
// only where it runs. Read from the environment at boot, never from a
// request: a Host header is whatever the client wrote, and a sitemap or a
// card cached under one would carry it to every visitor after
export const ORIGIN_ENV = "BORGO_ORIGIN";

export function runtimeOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env[ORIGIN_ENV];
  if (raw === undefined || raw === "") return null;
  const why = originRefusal(raw);
  if (why) throw new Error(`${ORIGIN_ENV}: ${why}`);
  return raw.replace(/\/+$/, "");
}

// What is wrong with an origin a production server writes its links under,
// or null: plain http, which a crawler and a feed reader then follow without
// tls, and an address of this machine, which leads every reader back to their
// own. Said, not refused: a staging copy on a private name may mean it
export function weakOrigin(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || /^127\./.test(host) || host === "::1" || host === "0.0.0.0") {
    return "names this machine, which every reader takes for their own";
  }
  if (url.protocol === "http:") return "is plain http, which readers then follow without tls";
  return null;
}

// what a refusal for a missing origin says to set
export const SET_ORIGIN = `or ${ORIGIN_ENV} where the app runs`;

// the origin a file writes its addresses under: its own, else i18n.ts's,
// else BORGO_ORIGIN's
export function siteOrigin(own: string | undefined, i18n: I18n | null | undefined, runtime?: string | null): string | null {
  const origin = (own || i18n?.origin || runtime || "").replace(/\/+$/, "");
  return origin || null;
}

// the files that will need BORGO_ORIGIN at boot, for the build to say so:
// the build itself no longer refuses them, as the origin may be known only
// where the app runs
export function originsNeeded(files: SiteFiles): string[] {
  return [
    ...(files.sitemap && !siteOrigin(files.sitemap.origin, files.i18n, files.origin) ? ["sitemap.ts"] : []),
    ...(files.feeds && !siteOrigin(files.feeds.origin, files.i18n, files.origin) ? ["feeds.ts"] : []),
    ...(files.llms && !llmsOrigin(files) ? ["llms.ts"] : []),
  ];
}

const absolute = (origin: string, path: string) => origin + canonicalPath(encodePath(path));

// --- the sitemap -------------------------------------------------------------

type Meta = Pick<SitemapUrl, "lastmod" | "changefreq" | "priority">;
// an entry's extensions, checked: a news article may still wait for the language of the address it is written at
type Media = { images?: string[]; videos?: SitemapVideoXml[]; news?: Omit<SitemapNewsXml, "language"> & { language?: string } };
type Listed = { meta: Meta; media?: Media } & ({ langs: Map<string, string> } | { path: string; alternates?: Array<[string, string]> });

const hasControl = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

const ISO_DAY_OR_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;

// a date both formats can write: a real day of the calendar - 2026-02-31 is
// not one, and Date would move it to March - and a year of four digits
function checkedDate(value: unknown): Date | null {
  // a Date, a day or an ISO time, and nothing Date would read in the server's zone or roll over
  if (typeof value === "string" && !ISO_DAY_OR_TIME.test(value)) return null;
  // a Date that was handed over is read once, for its instant, by Date's own
  // method, and what is kept is a Date made here: one whose toISOString or
  // toUTCString is somebody else's would write that text into a feed as it is
  let d: Date | null = null;
  if (typeof value === "string") d = new Date(value);
  else if (value instanceof Date) {
    try {
      d = new Date(Date.prototype.getTime.call(value));
    } catch {
      d = null;
    }
  }
  if (!d || Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999) return null;
  const day = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  if (day) {
    const [y, m, dd] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const check = new Date(Date.UTC(2000, m - 1, dd));
    check.setUTCFullYear(y);
    if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== dd) return null;
  }
  return d;
}

// a date in the W3C datetime the protocol reads: a day as written, anything else as UTC
function w3cDate(value: unknown, at: string, name: string, refuse: (message: string) => Error = (m) => new Error(m)): string {
  const d = checkedDate(value);
  if (!d) throw refuse(`${at}: ${name} ${value instanceof Date ? "is an invalid Date" : `${JSON.stringify(value)} is not a date`} - a Date, 2026-12-07 or an ISO time with its zone, 2026-12-07T10:00:00Z, years 1 to 9999`);
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : d.toISOString();
}

const lastmodOf = (value: unknown, at: string): string => w3cDate(value, at, "lastModified");

function metaOf(entry: SitemapEntry, at: string): Meta {
  const meta: Meta = {};
  if (entry.lastModified !== undefined) meta.lastmod = lastmodOf(entry.lastModified, at);
  if (entry.changeFrequency !== undefined) {
    if (!CHANGE_FREQUENCIES.includes(entry.changeFrequency)) throw new Error(`${at}: changeFrequency is one of ${CHANGE_FREQUENCIES.join(", ")}`);
    meta.changefreq = entry.changeFrequency;
  }
  if (entry.priority !== undefined) {
    if (typeof entry.priority !== "number" || !(entry.priority >= 0 && entry.priority <= 1)) throw new Error(`${at}: priority is a number from 0.0 to 1.0`);
    meta.priority = entry.priority;
  }
  return meta;
}

function pathRefusal(path: unknown): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return "path must be a path of the site, starting with one /";
  if (/[?#\\]/.test(path) || hasControl(path)) return "path is a path only - no query, fragment, backslash or control character";
  if (path.split("/").some((s) => s === "." || s === ".." || /^(%2e){1,2}$/i.test(s) || /^\.%2e$|^%2e\.$/i.test(s))) return "path has a dot segment";
  return null;
}

// every <url> of the sitemap, in the order of the pages, then of entries()
export function sitemapUrls(files: SiteFiles, entries: unknown): SitemapUrl[] {
  const sitemap = files.sitemap;
  if (!sitemap) return [];
  const i18n = files.i18n ?? null;
  const origin = siteOrigin(sitemap.origin, i18n, files.origin);
  if (!origin) throw new Error(`sitemap.ts: no origin - set origin in sitemap.ts or in i18n.ts, ${SET_ORIGIN}`);
  if (!Array.isArray(entries)) throw new Error("sitemap.ts: entries() must return a list of { path, ... }");
  const excludes = (sitemap.exclude ?? []).map((a) => ({ pattern: keyToPattern(a) }));
  const redirected = (files.redirects ?? []).map((r) => ({ pattern: r.from }));
  const listed = new Map<string, Listed>();
  const idOf = (kind: "k" | "p", path: string) => `${kind}:${canonicalPath(encodePath(path))}`;
  // a page's address, spelled as the front answers it
  const page = (path: string) => slashed(absolute(origin, path), files.trailingSlash);

  if (sitemap.routes !== false) {
    for (const route of files.routes) {
      if (route.pattern.includes(":") || matchRoute(route.pattern, redirected)) continue;
      if (matchRoute(route.pattern, excludes)) continue;
      if (route.i18n) {
        if (matchRoute(route.i18n.key, excludes)) continue;
        const id = idOf("k", route.i18n.key);
        const entry = listed.get(id) ?? { meta: {}, langs: new Map<string, string>() };
        (entry as { langs: Map<string, string> }).langs.set(route.i18n.lang, route.pattern);
        listed.set(id, entry);
      } else {
        listed.set(idOf("p", route.pattern), { meta: {}, path: route.pattern });
      }
    }
  }

  const own = files.routes.filter((r) => !r.i18n);
  const localizedAddresses = files.routes.filter((r) => r.i18n);
  const keys = i18n
    ? [...new Set(localizedAddresses.map((r) => r.i18n!.key))].map((key) => ({ key, pattern: keyToPattern(key) })).sort((a, b) => compareRoutes(a.pattern, b.pattern))
    : [];
  const seen = new Set<string>();
  entries.forEach((raw, i) => {
    const entry = raw as SitemapEntry;
    const at = `sitemap.ts: entries()[${i}]${typeof entry?.path === "string" ? ` (${JSON.stringify(entry.path)})` : ""}`;
    if (!entry || typeof entry !== "object") throw new Error(`${at} is not an object { path, ... }`);
    const why = pathRefusal(entry.path);
    if (why) throw new Error(`${at}: ${why}`);
    const meta = metaOf(entry, at);
    if (entry.languages !== undefined && !i18n) throw new Error(`${at}: languages names the languages of a page of pages/[lang]/, and there is no i18n.ts`);
    if (entry.languages !== undefined && entry.alternates !== undefined) throw new Error(`${at}: languages and alternates both - languages for a page of pages/[lang]/, alternates for any other`);
    const keyHit = i18n && entry.alternates === undefined ? matchRoute(entry.path, keys) : null;
    const ownHit = entry.languages === undefined || i18n?.localePrefix === "never" ? matchRoute(entry.path, own) : null;
    // an address with its language in it would come out as /en/en/...
    const full = i18n ? matchRoute(entry.path, localizedAddresses) : null;
    const moreSpecific = (a: string, b: { route: { pattern: string } } | null) => !b || compareRoutes(a, b.route.pattern) < 0;
    if (full && moreSpecific(full.route.pattern, keyHit) && moreSpecific(full.route.pattern, ownHit)) {
      throw new Error(`${at}: ${entry.path} is an address in ${full.route.i18n!.lang} - name the page without its language, as i18n.href does, and list its languages`);
    }
    // the more specific of the two names the page; a tie is the localized one
    const localized = keyHit && (!ownHit || compareRoutes(keyHit.route.pattern, ownHit.route.pattern) <= 0);
    let id: string;
    let record: Listed;
    if (localized) {
      const langs = entry.languages ?? i18n!.languages;
      if (!Array.isArray(langs) || langs.length === 0) throw new Error(`${at}: languages is a list of at least one of ${i18n!.languages.join(", ")}`);
      for (const lang of langs) {
        if (!i18n!.languages.includes(lang)) throw new Error(`${at}: languages names ${JSON.stringify(lang)}, which is not one of i18n.ts's ${i18n!.languages.join(", ")}`);
      }
      if (new Set(langs).size !== langs.length) throw new Error(`${at}: languages names a language twice`);
      const params = keyHit!.params as Record<string, string | string[]>;
      id = idOf("k", entry.path);
      record = { meta, langs: new Map(langs.map((lang) => [lang, localizedPath(i18n!, lang, keyHit!.route.key, params)])) };
    } else {
      // under localePrefix "never" a page is one address in every language,
      // which is listed once with nothing to point to: the languages a list
      // like content.sitemap's names are checked and have no more to say
      if (entry.languages !== undefined && i18n?.localePrefix === "never") {
        const langs = entry.languages;
        if (!Array.isArray(langs) || langs.some((lang) => !i18n.languages.includes(lang))) {
          throw new Error(`${at}: languages is a list of ${i18n.languages.join(", ")}`);
        }
      } else if (entry.languages !== undefined) throw new Error(`${at}: languages is for a page of pages/[lang]/, and ${entry.path} names none - write it without its language`);
      if (!ownHit) throw new Error(`${at}: ${entry.path} is the address of no page`);
      id = idOf("p", entry.path);
      record = { meta, path: entry.path, ...(entry.alternates !== undefined ? { alternates: alternatesOf(entry.alternates, origin, at) } : {}) };
    }
    if (seen.has(id)) throw new Error(`${at}: ${entry.path} is listed twice`);
    seen.add(id);
    const media = mediaOf(entry, origin, at);
    if (media) {
      const languages = "langs" in record ? record.langs.size : 0;
      if (media.news && languages > 1 && media.news.language !== undefined) {
        throw coded(NEWS, `${at}: news.publication.language is ${JSON.stringify(media.news.language)} and the page is listed in ${languages} languages - leave it out, and each address is written in its own language, or list one with languages: [${JSON.stringify(media.news.language)}]`);
      }
      if (media.news && languages === 0 && media.news.language === undefined) {
        throw coded(NEWS, `${at}: news.publication.language is required - ${NEWS_LANGUAGE}; only a page of pages/[lang]/ may leave it out`);
      }
      record.media = media;
    }
    listed.set(id, record);
  });

  const urls: SitemapUrl[] = [];
  for (const record of listed.values()) {
    const { news, ...shown } = record.media ?? {};
    if ("path" in record) {
      urls.push({ loc: page(record.path), ...record.meta, ...(record.alternates ? { alternates: record.alternates } : {}), ...shown, ...(news ? { news: { ...news, language: news.language! } } : {}) });
      continue;
    }
    const langs = i18n!.languages.filter((lang) => record.langs.has(lang));
    // a page in one language has nothing to point to
    let alternates: Array<[string, string]> | undefined;
    if (langs.length > 1) {
      alternates = langs.map((lang) => [lang, page(record.langs.get(lang)!)]);
      if (record.langs.has(i18n!.defaultLanguage)) alternates.push(["x-default", page(xDefault(i18n!, record.langs.get(i18n!.defaultLanguage)!))]);
    }
    for (const lang of langs) {
      urls.push({
        loc: page(record.langs.get(lang)!),
        ...record.meta,
        ...(alternates ? { alternates } : {}),
        ...shown,
        ...(news ? { news: { ...news, language: news.language ?? newsLanguage(lang) } } : {}),
      });
    }
  }
  // the news extension's own limit, and what a news sitemap is: the articles of the last two days
  const articles = urls.filter((u) => u.news).length;
  if (articles > NEWS_LIMIT) {
    throw coded(NEWS, `sitemap.ts: entries() names ${articles} news articles, and a sitemap may hold ${NEWS_LIMIT} - give news to the articles of the last two days only, which is what a news crawler reads`);
  }
  return urls;
}

// --- the extensions: images, videos, news ------------------------------------

const IMAGES = "BORGO_E4110";
const VIDEO = "BORGO_E4111";
const NEWS = "BORGO_E4112";
const IMAGE_LIMIT = 1000;
const NEWS_LIMIT = 1000;
const VIDEO_TAGS = 32;
const NEWS_LANGUAGE = "the article's language as two or three letters (en, it), or zh-cn or zh-tw";

const coded = (code: string, message: string) => new BorgoError(code, `${message} [${code}]`);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], code: string, at: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw coded(code, `${at} has "${key}", which is none of ${keys.join(", ")}`);
  }
}

// a path of the site or an http(s) address, refused under the extension's code
function mediaHref(value: unknown, origin: string, code: string, at: string): string {
  if (typeof value !== "string") throw coded(code, `${at} is a path of the site or an http(s) address`);
  try {
    return hrefOf(value, origin, at);
  } catch (error) {
    throw coded(code, (error as Error).message);
  }
}

// the language of an address as the news extension spells one: the first
// subtag, but for the two Chinese it tells apart
function newsLanguage(lang: string): string {
  const lower = lang.toLowerCase();
  if (lower === "zh-cn" || lower === "zh-hans" || lower.startsWith("zh-hans-")) return "zh-cn";
  if (lower === "zh-tw" || lower === "zh-hant" || lower.startsWith("zh-hant-")) return "zh-tw";
  return lower.split("-")[0]!;
}

function mediaOf(entry: SitemapEntry, origin: string, at: string): Media | null {
  const media: Media = {};
  if (entry.images !== undefined) {
    const images: unknown = entry.images;
    if (!Array.isArray(images) || images.length === 0 || images.length > IMAGE_LIMIT) {
      throw coded(IMAGES, `${at}: images is a list of 1 to ${IMAGE_LIMIT} addresses, each a path of the site or an http(s) address${Array.isArray(images) && images.length > IMAGE_LIMIT ? ` - it has ${images.length}` : ""}`);
    }
    media.images = images.map((image: unknown, i) => {
      const here = `${at}: images[${i}]`;
      if (isObject(image)) {
        onlyKeys(image, ["url"], IMAGES, here);
        return mediaHref(image.url, origin, IMAGES, `${here}.url`);
      }
      return mediaHref(image, origin, IMAGES, here);
    });
  }
  if (entry.videos !== undefined) {
    const videos: unknown = entry.videos;
    if (!Array.isArray(videos) || videos.length === 0) throw coded(VIDEO, `${at}: videos is a list of at least one { thumbnail, title, description, content or player }`);
    media.videos = videos.map((video: unknown, i) => videoOf(video, origin, `${at}: videos[${i}]`));
  }
  if (entry.news !== undefined) media.news = newsOf(entry.news, at);
  return media.images || media.videos || media.news ? media : null;
}

const VIDEO_KEYS = ["thumbnail", "title", "description", "content", "player", "duration", "expires", "rating", "views", "published", "tags", "familyFriendly", "restriction", "requiresSubscription", "uploader", "platform", "live"];
const VIDEO_PLATFORMS = ["web", "mobile", "tv"];

function videoOf(value: unknown, origin: string, at: string): SitemapVideoXml {
  const refuse = (message: string) => coded(VIDEO, message);
  if (!isObject(value)) throw refuse(`${at} is not an object { thumbnail, title, description, content or player }`);
  onlyKeys(value, VIDEO_KEYS, VIDEO, at);
  const text = (name: string, max: number): string => {
    const v = value[name];
    if (typeof v !== "string" || v.trim() === "" || [...v].length > max) throw refuse(`${at}: ${name} is a text of 1 to ${max} characters`);
    return v;
  };
  const flag = (name: string): boolean | undefined => {
    const v = value[name];
    if (v !== undefined && typeof v !== "boolean") throw refuse(`${at}: ${name} is true or false`);
    return v as boolean | undefined;
  };
  const relationship = (v: Record<string, unknown>, name: string): string => {
    if (v.relationship !== "allow" && v.relationship !== "deny") throw refuse(`${at}: ${name}.relationship is "allow" or "deny"`);
    return v.relationship;
  };
  const out: SitemapVideoXml = {
    thumbnail: mediaHref(value.thumbnail, origin, VIDEO, `${at}: thumbnail`),
    title: text("title", 100),
    description: text("description", 2048),
  };
  if (value.content === undefined && value.player === undefined) throw refuse(`${at}: content or player is required - the address of the media file, or of a player of it`);
  if (value.content !== undefined) out.content = mediaHref(value.content, origin, VIDEO, `${at}: content`);
  if (value.player !== undefined) out.player = mediaHref(value.player, origin, VIDEO, `${at}: player`);
  if (value.duration !== undefined) {
    const n = value.duration;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 28800) throw refuse(`${at}: duration is a whole number of seconds from 1 to 28800`);
    out.duration = n;
  }
  if (value.expires !== undefined) out.expires = w3cDate(value.expires, at, "expires", refuse);
  if (value.rating !== undefined) {
    const n = value.rating;
    if (typeof n !== "number" || !(n >= 0 && n <= 5)) throw refuse(`${at}: rating is a number from 0.0 to 5.0`);
    out.rating = n;
  }
  if (value.views !== undefined) {
    const n = value.views;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw refuse(`${at}: views is a whole number, 0 or more`);
    out.views = n;
  }
  if (value.published !== undefined) out.published = w3cDate(value.published, at, "published", refuse);
  if (value.tags !== undefined) {
    const tags = value.tags;
    if (!Array.isArray(tags) || tags.length > VIDEO_TAGS || tags.some((t) => typeof t !== "string" || t.trim() === "")) {
      throw refuse(`${at}: tags is a list of at most ${VIDEO_TAGS} texts, none empty`);
    }
    out.tags = [...(tags as string[])];
  }
  const familyFriendly = flag("familyFriendly");
  if (familyFriendly !== undefined) out.familyFriendly = familyFriendly;
  if (value.restriction !== undefined) {
    const r = value.restriction;
    if (!isObject(r)) throw refuse(`${at}: restriction is { relationship, countries }`);
    onlyKeys(r, ["relationship", "countries"], VIDEO, `${at}: restriction`);
    const rel = relationship(r, "restriction");
    if (!Array.isArray(r.countries) || r.countries.length === 0 || r.countries.some((c) => typeof c !== "string" || !/^[A-Z]{2}$/.test(c))) {
      throw refuse(`${at}: restriction.countries is a list of at least one ISO 3166 code, two capital letters each: ["IT", "FR"]`);
    }
    out.restriction = { relationship: rel, countries: [...(r.countries as string[])] };
  }
  const requiresSubscription = flag("requiresSubscription");
  if (requiresSubscription !== undefined) out.requiresSubscription = requiresSubscription;
  if (value.uploader !== undefined) {
    const u = value.uploader;
    const name = typeof u === "string" ? u : isObject(u) ? u.name : undefined;
    if (typeof name !== "string" || name.trim() === "" || [...name].length > 255) throw refuse(`${at}: uploader is a name of 1 to 255 characters, or { name, info? }`);
    if (isObject(u)) onlyKeys(u, ["name", "info"], VIDEO, `${at}: uploader`);
    out.uploader = { name, ...(isObject(u) && u.info !== undefined ? { info: mediaHref(u.info, origin, VIDEO, `${at}: uploader.info`) } : {}) };
  }
  if (value.platform !== undefined) {
    const p = value.platform;
    if (!isObject(p)) throw refuse(`${at}: platform is { relationship, platforms }`);
    onlyKeys(p, ["relationship", "platforms"], VIDEO, `${at}: platform`);
    const rel = relationship(p, "platform");
    if (!Array.isArray(p.platforms) || p.platforms.length === 0 || p.platforms.some((x) => !VIDEO_PLATFORMS.includes(x as string)) || new Set(p.platforms).size !== p.platforms.length) {
      throw refuse(`${at}: platform.platforms is a list of "web", "mobile" and "tv", each once`);
    }
    out.platform = { relationship: rel, platforms: [...(p.platforms as string[])] };
  }
  const live = flag("live");
  if (live !== undefined) out.live = live;
  return out;
}

function newsOf(value: unknown, at: string): NonNullable<Media["news"]> {
  const refuse = (message: string) => coded(NEWS, message);
  if (!isObject(value)) throw refuse(`${at}: news is { publication: { name, language }, date, title }`);
  onlyKeys(value, ["publication", "date", "title"], NEWS, `${at}: news`);
  const publication = value.publication;
  if (!isObject(publication)) throw refuse(`${at}: news.publication is { name, language }`);
  onlyKeys(publication, ["name", "language"], NEWS, `${at}: news.publication`);
  if (typeof publication.name !== "string" || publication.name.trim() === "") throw refuse(`${at}: news.publication.name is the publication's name, as its own site writes it`);
  const language = publication.language;
  if (language !== undefined && (typeof language !== "string" || !/^([a-z]{2,3}|zh-cn|zh-tw)$/.test(language))) {
    throw refuse(`${at}: news.publication.language ${JSON.stringify(language)} is not ${NEWS_LANGUAGE}`);
  }
  if (typeof value.title !== "string" || value.title.trim() === "") throw refuse(`${at}: news.title is the article's title`);
  return {
    name: publication.name,
    ...(language !== undefined ? { language: language as string } : {}),
    date: w3cDate(value.date, at, "news.date", refuse),
    title: value.title,
  };
}

function alternatesOf(value: unknown, origin: string, at: string): Array<[string, string]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${at}: alternates is { hreflang: path or address }`);
  return Object.entries(value as Record<string, unknown>).map(([lang, href]) => {
    if (lang !== "x-default" && !safeLang(lang)) throw new Error(`${at}: alternates key ${JSON.stringify(lang)} is not a language tag or x-default`);
    return [lang, hrefOf(href, origin, `${at}: alternates.${lang}`)];
  });
}

// a path of the site under the origin, or an http(s) address as it is
function hrefOf(value: unknown, origin: string, at: string): string {
  if (typeof value === "string" && /^https?:\/\//i.test(value)) {
    if (/\s/.test(value) || hasControl(value)) throw new Error(`${at} has a space or a control character`);
    try {
      return new URL(value).href;
    } catch {
      throw new Error(`${at} ${JSON.stringify(value)} is not an address`);
    }
  }
  const why = pathRefusal(value);
  if (why) throw new Error(`${at}: ${why.replace(/^path/, "a path or an http(s) address")}`);
  return absolute(origin, value as string);
}

// --- feeds -----------------------------------------------------------------------

// prefix: what the language's addresses start with, "" for the default
// language where i18n.ts leaves its prefix out
export type FeedAddress = { path: string; feed: FeedDeclaration; lang?: string; prefix?: string };

// every address a feed answers at: one, or one per language
export function feedAddresses(feeds: Feeds | null | undefined, i18n: I18n | null | undefined): FeedAddress[] {
  return (feeds?.feeds ?? []).flatMap((feed) => {
    if (!feed.path.startsWith(LANG_SEGMENT + "/")) return [{ path: feed.path, feed }];
    if (!i18n) throw new Error(`feeds.ts: ${feed.path} is one feed per language, and there is no i18n.ts to name them`);
    return i18n.languages.map((lang) => ({ path: `${languagePrefix(i18n, lang)}${feed.path.slice(LANG_SEGMENT.length)}`, feed, lang, prefix: languagePrefix(i18n, lang) }));
  });
}

const placeOf = (context: SitemapContext): Site | null => context.site ?? (context as { tenant?: Site }).tenant ?? null;

const textOf = (value: FeedDeclaration["title"] | undefined, lang: string | undefined, at: string, required: boolean, site?: Site | null): string | undefined => {
  const text = typeof value === "function" ? value({ ...(lang ? { lang } : {}), ...placeFact(site) } as Parameters<typeof value>[0]) : value;
  if (text === undefined && !required) return undefined;
  if (typeof text !== "string" || text.trim() === "") throw new Error(`${at} is empty`);
  return text;
};

function dateOf(value: unknown, at: string): Date {
  const d = checkedDate(value);
  if (!d) throw new Error(`${at} ${JSON.stringify(value)} is not a date - a Date, 2026-12-07 or an ISO time with its zone, years 1 to 9999`);
  return d;
}

export function resolveItems(raw: unknown, origin: string, format: FeedFormat, at: string): ResolvedItem[] {
  if (!Array.isArray(raw)) throw new Error(`${at}: items() must return a list of { title, url, date }`);
  return raw.map((value, i) => {
    const item = value as FeedItem;
    const where = `${at}: items()[${i}]`;
    if (!item || typeof item !== "object") throw new Error(`${where} is not an object { title, url, date }`);
    if (typeof item.title !== "string" || item.title.trim() === "") throw new Error(`${where}: title is empty`);
    const url = hrefOf(item.url, origin, `${where}: url`);
    if (item.id !== undefined) {
      if (typeof item.id !== "string" || item.id.trim() === "" || hasControl(item.id)) throw new Error(`${where}: id is a non-empty string`);
      // atom:id is an IRI: tag:example.com,2026:post-1, urn:uuid:..., an address
      if (format === "atom" && !/^[A-Za-z][A-Za-z0-9+.-]*:[^\s]+$/.test(item.id)) throw new Error(`${where}: id ${JSON.stringify(item.id)} is not a URI, which Atom requires - tag:example.com,2026:post-1, or leave it out for the url`);
    }
    for (const name of ["summary", "content"] as const) {
      if (item[name] !== undefined && typeof item[name] !== "string") throw new Error(`${where}: ${name} is a string`);
    }
    checkFeedAuthor(item.author, `${where}: author`);
    return {
      title: item.title,
      url,
      id: item.id ?? url,
      idIsUrl: item.id === undefined,
      date: dateOf(item.date, `${where}: date`),
      ...(item.updated !== undefined ? { updated: dateOf(item.updated, `${where}: updated`) } : {}),
      ...(item.summary !== undefined ? { summary: item.summary } : {}),
      ...(item.content !== undefined ? { content: item.content } : {}),
      ...(item.author !== undefined ? { author: item.author as FeedAuthor } : {}),
    };
  });
}

export async function feedBody(address: FeedAddress, origin: string, context: SitemapContext, now = new Date()): Promise<string> {
  const { feed, lang } = address;
  const at = `feeds.ts: ${address.path}`;
  const format = feed.format ?? "rss";
  const items = resolveItems(await feed.items({ ...context, ...(lang ? { lang } : {}) }), origin, format, at);
  if (format === "atom" && !feed.author && items.some((i) => !i.author)) {
    throw new Error(`${at}: an Atom feed names an author for every entry - set author on the feed, or on every item`);
  }
  const template = feed.link ?? (lang ? "/[lang]" : "/");
  const link = (address.prefix === undefined ? template : template.replace("/[lang]", address.prefix)).replace("[lang]", lang ?? "") || "/";
  const channel = {
    format,
    title: textOf(feed.title, lang, `${at}: title`, true, placeOf(context))!,
    description: textOf(feed.description, lang, `${at}: description`, false, placeOf(context)),
    link: hrefOf(link, origin, `${at}: link`),
    self: absolute(origin, address.path),
    ...(lang ? { lang } : {}),
    ...(feed.author ? { author: feed.author } : {}),
  };
  if (format === "json") return jsonFeed(channel, items);
  return format === "atom" ? atomXml(channel, items, now) : rssXml(channel, items, now);
}

// <link rel="alternate"> for the documents: the feeds of one language, for
// the page's head, and those of none, written once into the shell
export function feedLinks(files: SiteFiles): { shell: string; byLanguage: Record<string, Array<Record<string, string>>> } {
  const origin = siteOrigin(files.feeds?.origin, files.i18n, files.origin);
  const byLanguage: Record<string, Array<Record<string, string>>> = {};
  let shell = "";
  if (!files.feeds || !origin || files.template) return { shell, byLanguage };
  for (const address of feedAddresses(files.feeds, files.i18n)) {
    if (address.feed.head === false) continue;
    const link = {
      rel: "alternate",
      type: FEED_TYPE[address.feed.format ?? "rss"],
      title: textOf(address.feed.title, address.lang, `feeds.ts: ${address.path}: title`, true, files.site)!,
      href: absolute(origin, address.path),
    };
    if (address.lang) (byLanguage[address.lang] ??= []).push(link);
    else shell += `<link rel="alternate" type="${link.type}" title="${xmlEscape(link.title)}" href="${xmlEscape(link.href)}">`;
  }
  return { shell, byLanguage };
}

// --- llms.txt ----------------------------------------------------------------------

// the origin llms.ts writes under: its own, else sitemap.ts's, else i18n.ts's,
// else BORGO_ORIGIN's - the one chain, and never a request's Host
export const llmsOrigin = (files: SiteFiles): string | null => siteOrigin(files.llms?.origin || files.sitemap?.origin, files.i18n, files.origin);

// the sections llms.ts returns, every address made absolute under the origin
export async function llmsSections(llms: Llms, origin: string, context: SitemapContext): Promise<ResolvedSection[]> {
  const raw = typeof llms.sections === "function" ? await llms.sections(context) : llms.sections;
  checkSections(raw, typeof llms.sections === "function" ? "llms.ts: sections()" : "llms.ts: sections");
  return raw.map((section, i) => ({
    title: section.title,
    links: section.links.map((link, j) => ({
      title: link.title,
      href: hrefOf(link.url, origin, `llms.ts: sections[${i}].links[${j}].url`),
      ...(link.description !== undefined ? { description: link.description } : {}),
      ...(link.content !== undefined ? { content: link.content } : {}),
    })),
  }));
}

// --- the routes --------------------------------------------------------------------

export type SiteFileRoutes = {
  // for the go front's policy table, as pages are declared
  policies: Array<{ pattern: string; module: { revalidate?: unknown; tags?: unknown } }>;
  // what answers the address, or null when it is not one of these
  match(pathname: string): ((context: SitemapContext) => Promise<Response>) | null;
};

export function siteFileRoutes(files: SiteFiles, limits = SITEMAP_LIMITS): SiteFileRoutes {
  const policies: SiteFileRoutes["policies"] = [];
  const sitemapOrigin = files.sitemap ? siteOrigin(files.sitemap.origin, files.i18n, files.origin) : null;
  if (files.sitemap && !sitemapOrigin) throw new Error(`sitemap.ts: no origin - every address of a sitemap is absolute: set origin in sitemap.ts or in i18n.ts, ${SET_ORIGIN}`);
  const feedOrigin = files.feeds ? siteOrigin(files.feeds.origin, files.i18n, files.origin) : null;
  if (files.feeds && !feedOrigin) throw new Error(`feeds.ts: no origin - every address of a feed is absolute: set origin in feeds.ts or in i18n.ts, ${SET_ORIGIN}`);
  const robots = files.robots ? robotsText(files.robots, sitemapOrigin ? sitemapOrigin + SITEMAP_PATH : null) : null;
  const feeds = new Map(feedAddresses(files.feeds, files.i18n).map((a) => [canonicalPath(encodePath(a.path)), a]));
  const llmsAt = files.llms ? llmsOrigin(files) : null;
  if (files.llms && !llmsAt) throw new Error(`llms.ts: no origin - every address of llms.txt is absolute: set origin in llms.ts, in sitemap.ts or in i18n.ts, ${SET_ORIGIN}`);

  const keyFile = files.sitemap?.indexNow ? indexNowKeyPath(files.sitemap.indexNow.key) : null;

  if (robots !== null) policies.push({ pattern: ROBOTS_PATH, module: { revalidate: "manual" } });
  // the key is the file's whole text, the same until the next build
  if (keyFile) policies.push({ pattern: keyFile, module: { revalidate: "manual" } });
  if (files.sitemap) {
    const { revalidate, tags } = files.sitemap;
    policies.push({ pattern: SITEMAP_PATH, module: { revalidate, tags } }, { pattern: SITEMAP_PART_PATTERN, module: { revalidate, tags } });
  }
  for (const [, address] of feeds) policies.push({ pattern: address.path, module: { revalidate: address.feed.revalidate, tags: address.feed.tags } });
  if (files.llms) {
    const { revalidate, tags } = files.llms;
    policies.push({ pattern: LLMS_PATH, module: { revalidate, tags } });
    if (files.llms.full) policies.push({ pattern: LLMS_FULL_PATH, module: { revalidate, tags } });
  }

  const reply = (body: string, type: string, status = 200) => new Response(body, { status, headers: { "Content-Type": type } });

  const sitemapAnswer = async (part: number | null, context: SitemapContext) => {
    const sitemap = files.sitemap!;
    const entries = sitemap.entries ? await sitemap.entries(context) : [];
    const urls = sitemapUrls(files, entries);
    const { index, parts } = sitemapFiles(urls, (n) => `${sitemapOrigin}/sitemaps/${n}.xml`, limits);
    if (part === null) return reply(index ?? parts[0]!, SITEMAP_TYPE);
    if (index === null || part > parts.length) return reply("not found", ROBOTS_TYPE, 404);
    return reply(parts[part - 1]!, SITEMAP_TYPE);
  };

  // the site these files are written for rides in every context, whoever calls
  const withSite = (answer: ((context: SitemapContext) => Promise<Response>) | null) =>
    answer && files.site ? (context: SitemapContext) => answer({ ...context, ...placeFact(files.site) }) : answer;

  return {
    policies,
    match: (pathname) => withSite(matchFile(pathname)),
  };

  function matchFile(pathname: string): ((context: SitemapContext) => Promise<Response>) | null {
    {
      const path = canonicalPath(encodePath(pathname));
      if (path === ROBOTS_PATH && robots !== null) return async () => reply(robots, ROBOTS_TYPE);
      if (keyFile && path === keyFile) return async () => reply(files.sitemap!.indexNow!.key, ROBOTS_TYPE);
      if (files.sitemap) {
        if (path === SITEMAP_PATH) return (context) => sitemapAnswer(null, context);
        // a 404 too, never a page's: the front caches all of /sitemaps/:part under the sitemap's policy
        if (/^\/sitemaps\/[^/]+$/.test(path)) {
          const part = PART.exec(path);
          if (!part) return async () => reply("not found", ROBOTS_TYPE, 404);
          return (context) => sitemapAnswer(Number(part[1]), context);
        }
      }
      const feed = feeds.get(path);
      if (feed) {
        const type = `${FEED_TYPE[feed.feed.format ?? "rss"]}; charset=utf-8`;
        return async (context) => reply(await feedBody(feed, feedOrigin!, context), type);
      }
      const llms = files.llms;
      if (llms && (path === LLMS_PATH || (path === LLMS_FULL_PATH && llms.full))) {
        const write = path === LLMS_PATH ? llmsText : llmsFullText;
        return async (context) => reply(write(await resolveLlmsHead(llms, context), await llmsSections(llms, llmsAt!, context)), LLMS_TYPE);
      }
      return null;
    }
  }
}

// the policy table the go front reads: these addresses first, as the render
// service answers them ahead of its router. The front takes the first entry a
// path matches, and a page that could match one decided its policy otherwise
export function policyRoutes<R extends { pattern: string }, S extends { pattern: string }>(routes: readonly R[], siteFiles: readonly S[]): Array<R | S> {
  return [...siteFiles, ...routes];
}

// every address these files answer at, for the build's checks: the
// sitemap's parts as their pattern
export function siteFilePaths(files: SiteFiles): string[] {
  return [
    ...(files.robots ? [ROBOTS_PATH] : []),
    ...(files.sitemap ? [SITEMAP_PATH, SITEMAP_PART_PATTERN] : []),
    ...(files.sitemap?.indexNow ? [indexNowKeyPath(files.sitemap.indexNow.key)] : []),
    ...feedAddresses(files.feeds, files.i18n).map((a) => a.path),
    ...(files.llms ? [LLMS_PATH, ...(files.llms.full ? [LLMS_FULL_PATH] : [])] : []),
  ];
}

// The build's refusals: an address one of these files answers at that a page,
// a file of public/ or a redirect would also answer at. A page that merely
// could match - a [slug] or a catch-all - steps aside for them, as it would
// for a file; a page written for that very address is a conflict. A missing
// origin is not one of them: BORGO_ORIGIN may give it at boot, and the boot
// is what refuses a file left without one (originsNeeded says it at build)
export function refuseSiteFileConflicts(
  files: SiteFiles,
  isPublicFile: (path: string) => boolean,
  publicDirHolds: (dir: string) => boolean,
): void {
  const owner = (path: string) =>
    path === ROBOTS_PATH
      ? "robots.ts"
      : path === SITEMAP_PATH || path === SITEMAP_PART_PATTERN || (files.sitemap?.indexNow && path === indexNowKeyPath(files.sitemap.indexNow.key))
        ? "sitemap.ts"
        : path === LLMS_PATH || path === LLMS_FULL_PATH
          ? "llms.ts"
          : "feeds.ts";
  const seen = new Set<string>();
  const shape = (p: string) => p.replace(/:\w+/g, ":");
  for (const path of siteFilePaths(files)) {
    if (seen.has(path)) throw new Error(owner(path) === "feeds.ts" ? `feeds.ts: ${path} is the address of two feeds` : `feeds.ts: ${path} is the address of a feed and of ${owner(path)}`);
    seen.add(path);
    const label = path === SITEMAP_PART_PATTERN ? "/sitemaps/<name>, every one of which is sitemap.ts's," : path;
    if (path === SITEMAP_PART_PATTERN ? publicDirHolds("/sitemaps") : isPublicFile(path)) {
      throw new Error(`${owner(path)}: public${path === SITEMAP_PART_PATTERN ? "/sitemaps/" : path} is a file too, and a file of public/ is served first - delete it, or ${owner(path)}`);
    }
    for (const route of files.routes) {
      const exact = shape(route.pattern) === shape(path) || (!route.pattern.includes(":") && patternsIntersect(route.pattern, path));
      if (exact) throw new Error(`${owner(path)}: ${label} is also the address of a page (${route.pattern}) - one address, one answer`);
    }
    for (const redirect of files.redirects ?? []) {
      if (!redirect.override && patternsIntersect(redirect.from, path)) {
        throw new Error(`${owner(path)}: redirects.ts sends ${label} elsewhere (from ${redirect.from}) - the redirect would win, so say so with override: true, or drop it`);
      }
    }
  }
}

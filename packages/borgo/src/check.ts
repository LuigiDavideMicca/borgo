// `borgo check`: a production build looked at the way a crawler and a phone
// look at it. It starts the app on this machine - or takes the address of
// one already running - reads its sitemap, follows every link of the site
// from there, and reports what a release should not ship: an address that
// answers an error, a redirect that leads to another redirect, a page with no
// canonical, no og:title or og:image, a site in several languages with a
// page that names none of the others. With Playwright in the app, it also
// opens every page in Chromium at 360, 393 and 430 pixels - the widths of
// the phones people carry - and reports a page wider than the screen, and
// what the browser said the Content-Security-Policy refused.
//
// Exit codes, for CI: 0 nothing wrong (warnings allowed), 1 something wrong
// (an error, or a warning under --strict), 2 the check could not run.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { banner, c, g } from "./colors";
import { blocks, readLimited, unescapeXml } from "./indexnow";
import { bridgeNotes } from "./openapi";
import { appQuestions, mistakeLine, themeLine } from "./permission-calls";
import { staleGuards } from "./route-attributes";
import { INTARSIO_FLAG } from "./ssr-string/switches";
import { startEnv } from "./util";

export type Severity = "error" | "warning";
export type Finding = { severity: Severity; kind: string; url: string; detail: string };

export type CheckOptions = {
  // the address the site answers on, the origin and nothing more
  target: string;
  maxPages: number;
  browser: "auto" | "off" | "require";
  widths: number[];
  strict: boolean;
  // how many requests are in flight at once
  concurrency?: number;
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
  // addresses the app does not answer and something in front of it does - a
  // counter the reverse proxy serves at /_u/: never asked for, never reported.
  // "/_u/" is everything under it, "/_u/script.js" that address alone
  ignore?: readonly string[];
  // the site of a process that serves several (sites.ts), by the name it
  // answers under: sent as the Host of every request, and the name the
  // browser is sent to, resolved to the target
  host?: string;
  // a link to a section that is not there: "warn" when absent, an "error", or not looked at ("off")
  fragments?: "error" | "warn" | "off";
  // the site's id, for the report
  site?: string;
  // origins the site writes its addresses under, beside the target's and the
  // one its sitemap names
  origins?: readonly string[];
};

export type CheckReport = {
  target: string;
  // with --site, --host or --all-sites: the site checked, and the name it was asked under
  site?: string;
  host?: string;
  pages: string[];
  findings: Finding[];
  browser: "ran" | "skipped" | "off";
  browserNote?: string;
  errors: number;
  warnings: number;
};

export type CheckArgv =
  | {
      ok: true;
      url?: string;
      maxPages: number;
      browser: "auto" | "off" | "require";
      strict: boolean;
      json: boolean;
      widths: number[];
      help: boolean;
      ignore: string[];
      site?: string;
      host?: string;
      allSites: boolean;
      fragments: "error" | "warn" | "off";
    }
  | { ok: false; reason: string };

export const CHECK_USAGE =
  "borgo check [http://127.0.0.1:3000] [--max-pages 500] [--widths 360,393,430] [--no-browser | --browser] [--ignore /_u/] [--fragments error|warn|off] [--site <id> | --host <name> | --all-sites] [--strict] [--json] [--intarsio]";
export const PHONE_WIDTHS = [360, 393, 430];
const TIMEOUT_MS = 20_000;
const HTML_BYTES = 10 * 1024 * 1024;
const SITEMAP_BYTES = 50 * 1024 * 1024;
const MAX_HOPS = 10;

export function parseCheckArgv(argv: readonly string[]): CheckArgv {
  let url: string | undefined;
  let maxPages = 500;
  let browser: "auto" | "off" | "require" = "auto";
  let strict = false;
  let json = false;
  let help = false;
  let widths = PHONE_WIDTHS;
  const ignore: string[] = [];
  let site: string | undefined;
  let host: string | undefined;
  let allSites = false;
  let fragments: "error" | "warn" | "off" = "warn";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => (arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i]);
    if (arg === "--tailwind" || arg === "--debug" || arg === INTARSIO_FLAG) continue;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--strict") strict = true;
    else if (arg === "--json") json = true;
    else if (arg === "--no-browser") browser = "off";
    else if (arg === "--browser") browser = "require";
    else if (arg === "--max-pages" || arg.startsWith("--max-pages=")) {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1 || n > 100_000) return { ok: false, reason: "--max-pages is a whole number from 1 to 100000" };
      maxPages = n;
    } else if (arg === "--widths" || arg.startsWith("--widths=")) {
      const list = (value() ?? "").split(",").map((w) => Number(w.trim()));
      if (!list.length || list.some((w) => !Number.isInteger(w) || w < 200 || w > 4000)) return { ok: false, reason: "--widths is a list of widths in pixels, from 200 to 4000: 360,393,430" };
      widths = list;
    } else if (arg === "--ignore" || arg.startsWith("--ignore=")) {
      const list = (value() ?? "").split(",").map((p) => p.trim()).filter(Boolean);
      const bad = list.find((p) => ignoreRefusal(p));
      if (!list.length || bad !== undefined) return { ok: false, reason: `--ignore is a path of the site, or the start of one ending in /: /_u/${bad !== undefined ? ` - got ${JSON.stringify(bad)}` : ""}` };
      ignore.push(...list);
    } else if (arg === "--site" || arg.startsWith("--site=")) {
      site = value() ?? "";
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(site)) return { ok: false, reason: "--site is the id of a site of sites.ts: --site react" };
    } else if (arg === "--host" || arg.startsWith("--host=")) {
      host = (value() ?? "").toLowerCase();
      if (!HOST_NAME.test(host)) return { ok: false, reason: "--host is a name a site answers under, with no scheme, port or path: --host react.example.com" };
    } else if (arg === "--fragments" || arg.startsWith("--fragments=")) {
      const how = value();
      if (how !== "error" && how !== "warn" && how !== "off") return { ok: false, reason: "--fragments is error, warn or off: what a link to a section that is not there is" };
      fragments = how;
    } else if (arg === "--all-sites") allSites = true;
    else if (arg.startsWith("-")) return { ok: false, reason: `unknown option "${arg}"` };
    else if (url === undefined) {
      let parsed: URL;
      try {
        parsed = new URL(arg);
      } catch {
        return { ok: false, reason: `${JSON.stringify(arg)} is not an address` };
      }
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return { ok: false, reason: "the address is http or https, without credentials" };
      url = parsed.origin;
    } else return { ok: false, reason: `unexpected argument "${arg}"` };
  }
  if ([site !== undefined, host !== undefined, allSites].filter(Boolean).length > 1) return { ok: false, reason: "--site, --host and --all-sites each say which site: give one" };
  return { ok: true, url, maxPages, browser, strict, json, widths, help, ignore, ...(site !== undefined ? { site } : {}), ...(host !== undefined ? { host } : {}), allSites, fragments };
}

// a host name as a request states it: letters, digits, hyphens and dots
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

// why a path is not one --ignore takes, or null
export function ignoreRefusal(path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//")) return "is a path starting with /";
  if (/[?#\\\s*]/.test(path)) return "is a path alone - no query, fragment, blank or wildcard";
  if (path === "/") return "is the whole site";
  return null;
}

// whether a path is one of the ignored: under a prefix that ends in /, or the address itself
export const ignoredPath = (pathname: string, ignore: readonly string[]): boolean =>
  ignore.some((p) => (p.endsWith("/") ? pathname.startsWith(p) || pathname === p.slice(0, -1) : pathname === p));

export type SiteTarget = { id: string; origin: string; host?: string };

// The sites of the app in this folder, as the build wrote them for the front
// (.borgo/site.json): each with the name --site asks it under, the first of
// its hosts. Null in an app without sites.ts, or one never built
export function readSites(dir = process.cwd()): { default: string; list: SiteTarget[] } | null {
  let parsed: { sites?: { default?: unknown; list?: Array<{ id?: unknown; origin?: unknown; hosts?: unknown }> } };
  try {
    parsed = JSON.parse(readFileSync(join(dir, ".borgo", "site.json"), "utf8"));
  } catch {
    return null;
  }
  const list: SiteTarget[] = [];
  for (const s of parsed.sites?.list ?? []) {
    if (typeof s.id !== "string" || typeof s.origin !== "string") return null;
    const host = Array.isArray(s.hosts) ? s.hosts.find((h): h is string => typeof h === "string" && HOST_NAME.test(h)) : undefined;
    list.push({ id: s.id, origin: s.origin, ...(host ? { host } : {}) });
  }
  if (!list.length || typeof parsed.sites?.default !== "string") return null;
  return { default: parsed.sites.default, list };
}

// ---------------------------------------------------------------------------
// what a page says of itself

export type PageFacts = {
  canonical?: string;
  hreflang: { lang: string; href: string }[];
  og: Record<string, string>;
  noindex: boolean;
  // <meta name="viewport">: without one a phone lays the page out 980px wide
  viewport: boolean;
  // addresses of the page's own links and resources, as written
  links: { href: string; kind: "a" | "img" | "script" | "link" }[];
  // what a #fragment can land on: every id, and the name of every <a name>
  ids: Set<string>;
};

// HTMLRewriter hands an attribute as it is written, character references
// and all, and React writes & as &amp; in every one: /search?q=a&amp;page=2
// is /search?q=a&page=2 to a browser, and was another address to the crawl
const NAMED_REFERENCES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: String.fromCharCode(160) };
export const decodeAttribute = (value: string): string =>
  value.replace(/&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]+));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED_REFERENCES[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });

// read with Bun's HTMLRewriter: a parser, not a pattern, so a link in a
// comment or a script's text is not a link
export async function pageFacts(html: string): Promise<PageFacts> {
  const facts: PageFacts = { hreflang: [], og: {}, noindex: false, viewport: false, links: [], ids: new Set() };
  const rewriter = new HTMLRewriter()
    .on("[id]", {
      element(e) {
        const id = decodeAttribute(e.getAttribute("id") ?? "");
        if (id) facts.ids.add(id);
      },
    })
    .on("a[name]", {
      element(e) {
        const name = decodeAttribute(e.getAttribute("name") ?? "");
        if (name) facts.ids.add(name);
      },
    })
    .on("a[href]", {
      element(e) {
        facts.links.push({ href: decodeAttribute(e.getAttribute("href")!), kind: "a" });
      },
    })
    .on("img[src]", {
      element(e) {
        facts.links.push({ href: decodeAttribute(e.getAttribute("src")!), kind: "img" });
      },
    })
    .on("script[src]", {
      element(e) {
        facts.links.push({ href: decodeAttribute(e.getAttribute("src")!), kind: "script" });
      },
    })
    .on("link[href]", {
      element(e) {
        const rel = (e.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
        const href = decodeAttribute(e.getAttribute("href")!);
        if (rel.includes("canonical")) facts.canonical ??= href;
        else if (rel.includes("alternate") && e.getAttribute("hreflang")) facts.hreflang.push({ lang: e.getAttribute("hreflang")!, href });
        else if (rel.includes("stylesheet") || rel.includes("icon") || rel.includes("modulepreload") || rel.includes("manifest")) facts.links.push({ href, kind: "link" });
      },
    })
    .on("meta", {
      element(e) {
        const property = (e.getAttribute("property") ?? e.getAttribute("name") ?? "").toLowerCase();
        const content = decodeAttribute(e.getAttribute("content") ?? "");
        if (property.startsWith("og:")) facts.og[property] ??= content;
        if (property === "robots" && /\bnoindex\b/i.test(content)) facts.noindex = true;
        if (property === "viewport" && /width\s*=\s*device-width/i.test(content)) facts.viewport = true;
      },
    });
  await rewriter.transform(new Response(html)).text();
  return facts;
}

// ---------------------------------------------------------------------------
// the crawl

type Fetched = { status: number; chain: string[]; finalUrl: string; contentType: string; html?: string; error?: string };

// the site's own origins: the target's, and the origin its sitemap and its
// pages write their absolute addresses with - a production origin, read
// here from a copy on this machine. An address of one is read from the target
class Site {
  origins = new Set<string>();
  // the address a browser is sent to: the target's, or the site's own name on the target's port
  browserBase: string;
  constructor(
    readonly target: string,
    readonly ignore: readonly string[] = [],
    host?: string,
  ) {
    this.origins.add(target);
    this.browserBase = target;
    if (host) {
      const at = new URL(target);
      at.hostname = host;
      this.browserBase = at.origin;
      this.origins.add(at.origin);
      this.origins.add(`https://${host}`);
      this.origins.add(`http://${host}`);
    }
  }
  own(url: URL) {
    return this.origins.has(url.origin);
  }
  // an address of the site that something in front of the app answers (--ignore)
  ignored(local: string): boolean {
    return this.ignore.length > 0 && ignoredPath(new URL(local).pathname, this.ignore);
  }
  // the address in a browser, for a page of the target
  inBrowser(url: string): string {
    return url.startsWith(this.target) ? this.browserBase + url.slice(this.target.length) : url;
  }
  // the address on the target, or null for another site's
  local(raw: string, base: string): string | null {
    let url: URL;
    try {
      url = new URL(raw, base);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!this.own(url)) return null;
    url.hash = "";
    return this.target + url.pathname + url.search;
  }
}

// what the browser of the check may ask for. `loopbackOnly`: an address of
// this machine, by a loopback name or address, and what is no request at all
export function browserMayAsk(address: string, loopbackOnly: boolean): boolean {
  if (!loopbackOnly) return true;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return true;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

async function follow(url: string, fetcher: NonNullable<CheckOptions["fetcher"]>, site: Site, method: "GET" | "HEAD"): Promise<Fetched> {
  const chain: string[] = [];
  let at = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetcher(at, { method, redirect: "manual", headers: { Accept: method === "GET" ? "text/html,*/*;q=0.8" : "*/*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      return { status: 0, chain, finalUrl: at, contentType: "", error: (error as Error).message };
    }
    if (res.status === 405 && method === "HEAD") {
      await res.body?.cancel().catch(() => {});
      return follow(url, fetcher, site, "GET");
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      chain.push(at);
      const next = site.local(location, at);
      if (!next) {
        let off: string;
        try {
          off = new URL(location, at).href;
        } catch {
          return { status: 0, chain, finalUrl: at, contentType: "", error: `it redirects to ${JSON.stringify(location.slice(0, 200))}, which is no address` };
        }
        // a redirect off the site: where it leads is another site's to answer
        return { status: res.status, chain, finalUrl: off, contentType: "" };
      }
      // or to what is in front of the app
      if (site.ignored(next)) return { status: res.status, chain, finalUrl: next, contentType: "" };
      at = next;
      continue;
    }
    const contentType = res.headers.get("content-type") ?? "";
    let html: string | undefined;
    if (method === "GET" && res.status === 200 && contentType.includes("text/html")) {
      try {
        html = new TextDecoder().decode(await readLimited(res, HTML_BYTES, at));
      } catch (error) {
        return { status: res.status, chain, finalUrl: at, contentType, error: (error as Error).message };
      }
    } else await res.body?.cancel().catch(() => {});
    return { status: res.status, chain, finalUrl: at, contentType, html };
  }
  return { status: 0, chain, finalUrl: at, contentType: "", error: `more than ${MAX_HOPS} redirects` };
}

// the sitemap's addresses, an index's parts followed. None is no finding by
// itself: a site may have no sitemap. One that fails, or breaks off, is
async function sitemapUrls(site: Site, fetcher: NonNullable<CheckOptions["fetcher"]>, findings: Finding[]): Promise<string[]> {
  const failed = (url: string, detail: string) => {
    findings.push({ severity: "error", kind: "sitemap", url: shown(url, site), detail });
    return null;
  };
  // the text, null for one that answers no 200, and false for one already reported
  const read = async (url: string): Promise<string | null | false> => {
    const res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (!res || res.status !== 200) {
      await res?.body?.cancel().catch(() => {});
      return res && res.status >= 500 ? (failed(url, `the sitemap answers ${res.status}`), false) : null;
    }
    try {
      return new TextDecoder().decode(await readLimited(res, SITEMAP_BYTES, url));
    } catch (error) {
      failed(url, `the sitemap could not be read: ${(error as Error).message}`);
      return false;
    }
  };
  const root = await read(`${site.target}/sitemap.xml`);
  if (!root) return [];
  const locs = (xml: string, tag: string) => blocks(xml, tag).flatMap((b) => blocks(b, "loc").slice(0, 1).map(unescapeXml));
  // the origin the sitemap writes is the site's own: the first address's,
  // and no other's - taking every one made "an address of another site" a
  // warning nothing could raise, and asked this site for the other's paths
  for (const loc of [...locs(root, "sitemap"), ...locs(root, "url")].slice(0, 1)) {
    try {
      site.origins.add(new URL(loc).origin);
    } catch {}
  }
  const texts = [root];
  for (const part of locs(root, "sitemap").slice(0, 1000)) {
    const local = site.local(part, site.target);
    const text = local ? await read(local) : null;
    if (text === false) continue;
    if (text === null) findings.push({ severity: "error", kind: "sitemap", url: part, detail: "a part of the sitemap index does not answer 200" });
    else texts.push(text);
  }
  const out: string[] = [];
  for (const text of texts) {
    for (const loc of locs(text, "url")) {
      const local = site.local(loc, site.target);
      if (local) out.push(local);
      else findings.push({ severity: "warning", kind: "sitemap", url: loc, detail: "the sitemap lists an address of another site" });
    }
  }
  return out;
}

const shown = (url: string, site: Site) => {
  for (const base of [site.target, site.browserBase]) if (url.startsWith(base)) return url.slice(base.length) || "/";
  return url;
};

// the id a fragment names, or null for one that names none: an empty one,
// #top, which every document has, and a text directive (#:~:text=)
export function fragmentId(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "" || raw.startsWith(":~:") || raw.toLowerCase() === "top") return null;
  const id = raw.split(":~:")[0]!;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

// runs what take hands out, at most n at a time, until it hands out nothing
// and nothing is running: a job may add to what take has left. A slow job
// holds its own place, and not the others'
function pool(n: number, take: () => (() => Promise<void>) | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    let running = 0;
    const fill = () => {
      while (running < n) {
        const job = take();
        if (!job) break;
        running++;
        job().then(() => {
          running--;
          fill();
        }, reject);
      }
      if (!running) resolve();
    };
    fill();
  });
}

export async function runCheck(options: CheckOptions): Promise<CheckReport> {
  const base = options.fetcher ?? fetch;
  // one site of several: every request states the name the site answers under
  const fetcher: NonNullable<CheckOptions["fetcher"]> = options.host
    ? (url, init) => base(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), Host: options.host! } })
    : base;
  const log = options.log ?? (() => {});
  const site = new Site(options.target, options.ignore ?? [], options.host);
  for (const origin of options.origins ?? []) site.origins.add(origin.replace(/\/+$/, ""));
  const findings: Finding[] = [];
  const add = (severity: Severity, kind: string, url: string, detail: string) => findings.push({ severity, kind, url: shown(url, site), detail });
  // addresses left to what is in front of the app, counted for the log
  const left = new Set<string>();
  const leftOut = (local: string) => {
    if (!site.ignored(local)) return false;
    left.add(local);
    return true;
  };
  // every link that names a #fragment: the page it is on, the page it leads to, the id
  const fragments: { from: string; to: string; id: string; href: string }[] = [];

  const listed = (await sitemapUrls(site, fetcher, findings)).filter((url) => !leftOut(url));
  const fromSitemap = new Set(listed);
  log(listed.length ? `${listed.length} addresses in the sitemap` : "no sitemap.xml: the crawl starts at /");

  // pages are crawled; every other address of the site is only asked for
  // the sitemap of every site lists "/", which the crawl starts at anyway:
  // one page of --max-pages, not two
  const queue: string[] = [...new Set([options.target + "/", ...listed])];
  const queued = new Set(queue);
  // links past the room the crawl keeps for pages: counted, so that a crawl
  // that dropped one never reports as if it had read the site
  let pagesQueued = queue.length;
  let dropped = 0;
  const checked = new Map<string, Promise<Fetched>>();
  const pages: string[] = [];
  const read = new Set<string>();
  const facts = new Map<string, PageFacts>();
  // who links to an address, for the report
  const linkedFrom = new Map<string, string>();
  // the files the pages use: asked for once the pages are read
  const resources: string[] = [];
  const ask = (url: string, method: "GET" | "HEAD") => {
    let p = checked.get(url);
    if (!p) {
      p = follow(url, fetcher, site, method);
      checked.set(url, p);
    }
    return p;
  };

  const visit = async (url: string) => {
    const got = await ask(url, "GET");
    const where = linkedFrom.get(url);
    const from = where ? ` (linked from ${shown(where, site)})` : fromSitemap.has(url) ? " (in the sitemap)" : "";
    if (got.error || got.status === 0) {
      add("error", "broken", url, `does not answer: ${got.error ?? "no response"}${from}`);
      return;
    }
    if (got.chain.length > 1) add("warning", "redirect-chain", url, `${got.chain.length} redirects before an answer: ${[...got.chain, got.finalUrl].map((u) => shown(u, site)).join(" -> ")}`);
    if (fromSitemap.has(url) && got.chain.length > 0) add("warning", "sitemap", url, `the sitemap lists an address that redirects to ${shown(got.finalUrl, site)}`);
    if (got.status >= 400) {
      add("error", "broken", url, `answers ${got.status}${from}`);
      return;
    }
    if (!got.html) return;
    const final = got.finalUrl;
    // what is asked of the page is in its facts: the crawl of a large site
    // held the html of every page to its end
    const text = got.html;
    got.html = undefined;
    if (read.has(final)) return;
    read.add(final);
    pages.push(final);
    const f = await pageFacts(text);
    facts.set(final, f);
    for (const link of f.links) {
      if (/^(mailto|tel|javascript|data|blob):/i.test(link.href)) continue;
      const local = site.local(link.href, final);
      if (!local || leftOut(local)) continue;
      if (link.kind === "a" && link.href.includes("#")) {
        const id = fragmentId(link.href.slice(link.href.indexOf("#")));
        if (id !== null) fragments.push({ from: final, to: link.href.startsWith("#") ? final : local, id, href: link.href });
      }
      // a link to a place on this page asks for nothing
      if (link.href.startsWith("#")) continue;
      if (!linkedFrom.has(local)) linkedFrom.set(local, final);
      if (link.kind === "a") {
        if (queued.has(local)) continue;
        if (pagesQueued < options.maxPages * 4) {
          queued.add(local);
          queue.push(local);
          pagesQueued++;
        } else dropped++;
      } else if (!queued.has(local)) {
        queued.add(local);
        resources.push(local);
      }
    }
    for (const alt of f.hreflang) {
      const local = site.local(alt.href, final);
      if (local && !leftOut(local) && !queued.has(local)) {
        queued.add(local);
        linkedFrom.set(local, final);
        queue.push(local);
      }
    }
    const image = f.og["og:image"];
    if (image) {
      const local = site.local(image, final);
      if (local && !leftOut(local) && !queued.has(local)) {
        queued.add(local);
        linkedFrom.set(local, final);
        resources.push(local);
      }
    }
  };

  const concurrency = Math.max(1, options.concurrency ?? 8);
  let visited = 0;
  await pool(concurrency, () => {
    if (visited >= queue.length || visited >= options.maxPages) return undefined;
    const url = queue[visited++]!;
    return () => visit(url);
  });
  const unvisited = queue.length - visited + dropped;
  if (unvisited) {
    add("warning", "limit", options.target + "/", `stopped after ${options.maxPages} pages, ${unvisited} more not visited: --max-pages raises it`);
  }
  log(`${pages.length} pages read`);
  if (left.size) log(`${left.size} address${left.size === 1 ? "" : "es"} not asked for (--ignore)`);

  // the files the pages use: asked for, never parsed
  let asked = 0;
  await pool(concurrency, () => {
    const url = resources[asked++];
    if (url === undefined) return undefined;
    return async () => {
      const got = await ask(url, "HEAD");
      const where = linkedFrom.get(url);
      const from = where ? ` (used by ${shown(where, site)})` : "";
      if (got.error || got.status === 0) add("error", "broken", url, `does not answer: ${got.error ?? "no response"}${from}`);
      else if (got.status >= 400) add("error", "broken", url, `answers ${got.status}${from}`);
      else if (got.chain.length > 1) add("warning", "redirect-chain", url, `${got.chain.length} redirects before an answer${from}`);
    };
  });

  // a link that names a place on a page: the page was read, and has an
  // element with that id. Asked only of pages the crawl read - one past
  // --max-pages, or one that is no document, says nothing either way
  const namedTwice = new Set<string>();
  for (const { from, to, id, href } of options.fragments === "off" ? [] : fragments) {
    const got = await checked.get(to);
    if (!got) continue;
    const target = facts.get(got.finalUrl);
    if (!target || target.ids.has(id)) continue;
    const key = `${from} ${got.finalUrl} ${id}`;
    if (namedTwice.has(key)) continue;
    namedTwice.add(key);
    const where = got.finalUrl === from ? "this page" : shown(got.finalUrl, site);
    add(options.fragments === "error" ? "error" : "warning", "fragment", from, `the link ${href} names #${id}, and ${where} has no element with that id`);
  }

  // the canonicals the crawl did not meet, asked for together
  const canonicals = [...facts].flatMap(([url, f]) => {
    const local = f.canonical && !f.noindex ? site.local(f.canonical, url) : null;
    return local && !site.ignored(local) && !checked.has(local) ? [local] : [];
  });
  await pool(concurrency, () => {
    const url = canonicals.pop();
    return url === undefined ? undefined : async () => void ((await ask(url, "GET")).html = undefined);
  });

  // what each page says of itself
  const multilingual = [...facts.values()].some((f) => f.hreflang.length > 0);
  for (const [url, f] of facts) {
    if (!f.viewport) add("warning", "viewport", url, "no <meta name=\"viewport\" content=\"width=device-width\">: a phone lays the page out 980px wide and shrinks it");
    if (f.noindex) continue;
    if (!f.canonical) add("warning", "canonical", url, "no <link rel=\"canonical\">");
    else {
      const local = site.local(f.canonical, url);
      if (local && !site.ignored(local)) {
        const got = await ask(local, "GET");
        if (got.status !== 200 || got.chain.length) add("warning", "canonical", url, `the canonical ${shown(local, site)} answers ${got.chain.length ? "with a redirect" : got.status || "nothing"}`);
      }
    }
    if (multilingual && f.hreflang.length === 0) add("warning", "hreflang", url, "the site names its languages with hreflang, and this page names none");
    for (const key of ["og:title", "og:image"]) if (!f.og[key]) add("warning", "og", url, `no ${key}`);
  }

  let browser: CheckReport["browser"] = "off";
  let browserNote: string | undefined;
  if (options.browser !== "off" && pages.length) {
    const ran = await browserChecks(pages, options.widths, site, add, log);
    browser = ran.ok ? "ran" : "skipped";
    browserNote = ran.note;
  }

  const sorted = findings.sort((a, b) => (a.severity === b.severity ? a.url.localeCompare(b.url) : a.severity === "error" ? -1 : 1));
  return {
    target: options.target,
    ...(options.site ? { site: options.site } : {}),
    ...(options.host ? { host: options.host } : {}),
    pages: pages.map((p) => shown(p, site)),
    findings: sorted,
    browser,
    browserNote,
    errors: sorted.filter((f) => f.severity === "error").length,
    warnings: sorted.filter((f) => f.severity === "warning").length,
  };
}

// ---------------------------------------------------------------------------
// the phone widths, in Chromium

type Playwright = { chromium: { launch(o?: object): Promise<any> } };

// the app's own Playwright: playwright, @playwright/test or playwright-core,
// whichever it has. borgo depends on none of them
async function loadPlaywright(): Promise<Playwright | null> {
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    try {
      const path = Bun.resolveSync(name, process.cwd());
      const mod = (await import(path)) as Partial<Playwright> & { default?: Partial<Playwright> };
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (chromium) return { chromium };
    } catch {}
  }
  return null;
}

// what a page reports from inside: the policy's refusals as the browser
// fires them, before any script of the page runs
const LISTEN_CSP = `window.__borgoCsp = [];
document.addEventListener("securitypolicyviolation", (e) => {
  window.__borgoCsp.push({ directive: e.effectiveDirective || e.violatedDirective, blocked: e.blockedURI || "inline", source: e.sourceFile || "", line: e.lineNumber || 0 });
});`;

// how much wider than the screen the page is, and the first elements that
// reach past its edge
const MEASURE = `(() => {
  const width = document.documentElement.clientWidth || window.innerWidth;
  const scroll = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
  const past = [];
  if (scroll > width + 1) {
    for (const el of document.body ? document.body.querySelectorAll("*") : []) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > width + 1 && getComputedStyle(el).position !== "fixed") {
        // the outermost of a branch that overflows: its children say nothing more
        if (!past.some((p) => p.el.contains(el))) past.push({ el, right: Math.round(r.right) });
        if (past.length >= 3) break;
      }
    }
  }
  return { width, scroll, past: past.map((p) => name(p.el) + " (to " + p.right + "px)") };
})()`;

// pages open at once: most of a page's time is spent waiting for it to settle
const TABS = 4;

async function browserChecks(
  pages: string[],
  widths: number[],
  site: Site,
  add: (severity: Severity, kind: string, url: string, detail: string) => void,
  log: (line: string) => void,
): Promise<{ ok: boolean; note?: string }> {
  const pw = await loadPlaywright();
  if (!pw) return { ok: false, note: "Playwright is not installed in this app (bun add -d @playwright/test, bunx playwright install chromium)" };
  let browser: any;
  try {
    // one site of several: the browser asks for the site's own name, which is
    // made to resolve to the target, so the server sees the Host a visitor sends
    const named = site.browserBase !== site.target;
    browser = await pw.chromium.launch({
      headless: true,
      ...(named ? { args: [`--host-resolver-rules=MAP ${new URL(site.browserBase).hostname} ${new URL(site.target).hostname}`] } : {}),
    });
  } catch (error) {
    return { ok: false, note: `Chromium could not start (bunx playwright install chromium): ${String((error as Error).message).split("\n")[0]}` };
  }
  try {
    for (const width of widths) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
      await context.addInitScript(LISTEN_CSP);
      // a check an agent's tool started (borgo mcp) is this machine's alone:
      // what a page names elsewhere - a script, an image, a redirect - is not fetched
      if (process.env.BORGO_CHECK_LOOPBACK_ONLY === "1") {
        await context.route(
          (url: URL) => !browserMayAsk(url.href, true),
          (route: any) => route.abort("blockedbyclient"),
        );
      }
      // what --ignore leaves to the proxy is not asked of the app here either:
      // answered empty, so a counter's script is no 404 in the console
      if (site.ignore.length) {
        await context.route(
          (url: URL) => url.origin === site.browserBase && ignoredPath(url.pathname, site.ignore),
          (route: any) =>
            route.request().resourceType() === "script"
              ? route.fulfill({ status: 200, contentType: "text/javascript", body: "" })
              : route.fulfill({ status: 204, body: "" }),
        );
      }
      let next = 0;
      const one = (target: string) => async () => {
        const url = site.inBrowser(target);
        const page = await context.newPage();
        const consoleCsp: string[] = [];
        const errors: string[] = [];
        page.on("console", (m: any) => {
          if (m.type() !== "error") return;
          const text = String(m.text());
          if (/content security policy/i.test(text)) consoleCsp.push(text);
          else errors.push(text);
        });
        page.on("pageerror", (e: Error) => errors.push(e.message));
        try {
          await page.goto(url, { waitUntil: "load", timeout: TIMEOUT_MS });
          // (a page whose client components wait to be near is looked at as it is once they are live: boundary-wait.ts)
          await page.evaluate("self.__bw && void dispatchEvent(new Event('keydown'))");
          // what hydration lays out after load
          await page.waitForTimeout(250);
          const m = (await page.evaluate(MEASURE)) as { width: number; scroll: number; past: string[] };
          if (m.scroll > m.width + 1) add("error", "overflow", url, `${m.scroll - m.width}px wider than a ${width}px screen${m.past.length ? `: ${m.past.join(", ")}` : ""}`);
          const violations = (await page.evaluate("window.__borgoCsp || []")) as { directive: string; blocked: string; source: string; line: number }[];
          const seen = new Set<string>();
          for (const v of violations) {
            const line = `${v.directive} refused ${v.blocked}${v.source ? ` (${shown(v.source, site)}${v.line ? `:${v.line}` : ""})` : ""}`;
            if (!seen.has(line)) add("error", "csp", url, line);
            seen.add(line);
          }
          if (!violations.length) for (const text of new Set(consoleCsp)) add("error", "csp", url, text.slice(0, 300));
          // once per page: the same error at every width says nothing more
          if (width === widths[0]) for (const text of new Set(errors)) add("warning", "console", url, text.slice(0, 300));
        } catch (error) {
          add("error", "browser", url, `did not load at ${width}px: ${String((error as Error).message).split("\n")[0]}`);
        } finally {
          await page.close();
        }
      };
      await pool(TABS, () => {
        const target = pages[next++];
        return target === undefined ? undefined : one(target);
      });
      await context.close();
      log(`${pages.length} pages at ${width}px`);
    }
  } finally {
    await browser.close();
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// the command

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

function stopTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill("SIGTERM");
}

// `borgo start` of this app, on this machine and ports nobody else holds:
// the production build, served the way it will be
async function startHere(log: (line: string) => void, flags: string[]): Promise<{ target: string; stop: () => void } | { error: string }> {
  const port = await freePort();
  // a port just given back may be handed out again
  let apiPort = await freePort();
  while (apiPort === port) apiPort = await freePort();
  const out: string[] = [];
  const child = spawn(process.execPath, [import.meta.dir + "/cli.ts", "start", ...flags], { windowsHide: true,
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      // with these set start is one process and not two, and it goes with
      // this one if this one is killed
      ...startEnv(process.env),
      BORGO_SUPERVISOR_PID: String(process.pid),
      NODE_ENV: "production",
      BORGO_HOST: "127.0.0.1",
      PORT: String(port),
      API_PORT: String(apiPort),
    },
  });
  const keep = (b: Buffer) => {
    out.push(...b.toString().split("\n"));
    if (out.length > 40) out.splice(0, out.length - 40);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  const target = `http://127.0.0.1:${port}`;
  log(`starting the production build on ${target}`);
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (child.exitCode !== null) return { error: `borgo start exited with ${child.exitCode}:\n${out.join("\n")}` };
    try {
      if ((await fetch(`${target}/readyz`, { signal: AbortSignal.timeout(1_000) })).ok) break;
    } catch {}
    if (Date.now() > deadline) {
      stopTree(child);
      return { error: `the app did not answer /readyz in 180 seconds:\n${out.join("\n")}` };
    }
    await Bun.sleep(300);
  }
  return { target, stop: () => stopTree(child) };
}

export async function check(argv: readonly string[]): Promise<number> {
  const parsed = parseCheckArgv(argv);
  const quiet = parsed.ok && parsed.json;
  if (!quiet) console.log(`\n  ${banner("check")}\n`);
  if (!parsed.ok) {
    console.log(`  ${c.red(g.err)} ${parsed.reason}`);
    console.log(`  usage: ${CHECK_USAGE}\n`);
    return 2;
  }
  if (parsed.help) {
    console.log(`  usage: ${CHECK_USAGE}\n`);
    return 0;
  }
  const log = (line: string) => {
    if (!quiet) console.log(`  ${c.dim(line)}`);
  };
  // which sites: one named by its id or by a name it answers under, every
  // one of sites.ts, or the one the target answers as it is asked
  let wanted: Array<{ site?: string; host?: string; origin?: string }> = [{}];
  if (parsed.host) wanted = [{ host: parsed.host }];
  if (parsed.site !== undefined || parsed.allSites) {
    const sites = readSites();
    const flag = parsed.allSites ? "--all-sites" : "--site";
    if (!sites) {
      console.log(`  ${c.red(g.err)} ${flag}: this folder has no .borgo/site.json with sites in it - the app has no sites.ts, or was never built; --host <name> names a site from anywhere\n`);
      return 2;
    }
    const chosen = parsed.allSites ? sites.list : sites.list.filter((s) => s.id === parsed.site);
    if (!chosen.length) {
      console.log(`  ${c.red(g.err)} --site: ${JSON.stringify(parsed.site)} is not a site of sites.ts (want one of ${sites.list.map((s) => s.id).join(", ")})\n`);
      return 2;
    }
    // a site with no name of its own - an origin on this machine - is the one a loopback request gets
    wanted = chosen.map((s) => ({ site: s.id, origin: s.origin, ...(s.host ? { host: s.host } : {}) }));
  }
  // the app of this folder, before anything of it answers: a guard the
  // generated file does not mount, and a question whose answer nobody reads
  const questions = await appQuestions();
  const local = [
    ...staleGuards().map((s) => `${s.file}:${s.line} //borgo:route ${s.route} is not in api/borgo.gen.go: a binary built from it serves the route without that guard. Run borgo build [BORGO_E3140]`),
    ...questions.mistakes.map(mistakeLine),
  ];
  for (const line of local) console.error(`  ${c.red(g.err)} ${line}`);
  let target = parsed.url;
  let stop = () => {};
  if (!target) {
    const started = await startHere(log, argv.filter((arg) => arg === INTARSIO_FLAG));
    if ("error" in started) {
      console.log(`  ${c.red(g.err)} ${started.error}\n`);
      return 2;
    }
    ({ target, stop } = started);
  }
  const reports: CheckReport[] = [];
  try {
    for (const one of wanted) {
      const named = one.site ?? one.host;
      if (named && wanted.length > 1) log(`the site ${named}${one.host && one.site ? `, asked as ${one.host}` : ""}`);
      const home = await fetch(target + "/", { redirect: "manual", headers: one.host ? { Host: one.host } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: Error) => error);
      if (home instanceof Error) {
        console.log(`  ${c.red(g.err)} ${target} does not answer: ${home.message}\n`);
        return 2;
      }
      await home.body?.cancel().catch(() => {});
      // a name no site answers under is told so by the front, in one line
      if (one.host && home.status === 421) {
        console.log(`  ${c.red(g.err)} ${target} answers no site under the name ${one.host}\n`);
        return 2;
      }
      reports.push(
        await runCheck({
          target,
          maxPages: parsed.maxPages,
          browser: parsed.browser,
          widths: parsed.widths,
          strict: parsed.strict,
          log,
          ignore: parsed.ignore,
          fragments: parsed.fragments,
          ...(one.host ? { host: one.host } : {}),
          ...(one.site ? { site: one.site } : {}),
          ...(one.origin ? { origins: [one.origin] } : {}),
        }),
      );
    }
  } finally {
    stop();
  }
  // one report as it always was; several under "sites", with the totals
  const errors = reports.reduce((n, r) => n + r.errors, 0);
  const warnings = reports.reduce((n, r) => n + r.warnings, 0);
  const whole = parsed.allSites ? { target, sites: reports, errors, warnings } : reports[0]!;
  const unran = reports.find((r) => r.browser !== "ran");
  if (parsed.browser === "require" && unran) {
    if (quiet) console.log(JSON.stringify(whole, null, 2));
    else console.log(`  ${c.red(g.err)} --browser: ${unran.browserNote ?? "the browser checks did not run"}\n`);
    return 2;
  }
  const failed = errors > 0 || local.length > 0 || (parsed.strict && warnings > 0);
  if (quiet) {
    console.log(JSON.stringify(whole, null, 2));
    return failed ? 1 : 0;
  }
  for (const report of reports) {
    const of = reports.length > 1 ? `${(report.site ?? report.host ?? "").padEnd(10)} ` : "";
    for (const f of report.findings) {
      const mark = f.severity === "error" ? c.red(g.err) : c.dim("!");
      console.log(`  ${mark} ${of}${f.kind.padEnd(14)} ${f.url}  ${c.dim(f.detail)}`);
    }
    if (report.browser === "skipped") console.log(`  ${c.dim("!")} ${of}${"browser".padEnd(14)} ${c.dim(`skipped: ${report.browserNote}`)}`);
  }
  // what borgogen could not follow in the api of this folder: said, never counted
  for (const { pattern, note } of bridgeNotes()) console.log(`  ${c.dim("!")} ${"typed bridge".padEnd(14)} ${pattern}  ${c.dim(note)}`);
  // nor is a theme asked for in an app without theme.ts: the crawl counts the page that answers 500 for it
  for (const one of questions.themes) console.log(`  ${c.dim("!")} ${"theme".padEnd(14)} ${c.dim(themeLine(one))}`);
  // nor is a permission asked with the imported can where one is handed over
  for (const { file, line, column, said } of questions.imported) console.log(`  ${c.dim("!")} ${"permission".padEnd(14)} ${file}:${line}:${column}  ${c.dim(said)}`);
  const pages = reports.reduce((n, r) => n + r.pages.length, 0);
  const summary = `${reports.length > 1 ? `${reports.length} sites, ` : ""}${pages} pages, ${errors} errors, ${warnings} warnings${local.length ? `, ${local.length} errors in the sources` : ""}${reports.every((r) => r.browser === "ran") ? `, checked at ${parsed.widths.join(", ")}px` : ""}`;
  console.log(`\n  ${failed ? c.red(g.err) : c.sage(g.ok)} ${summary}\n`);
  return failed ? 1 : 0;
}

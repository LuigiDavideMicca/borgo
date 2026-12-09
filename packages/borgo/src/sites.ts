// sites.ts at the app root: more than one site from one process. Each site
// has an id, the host names it answers under and the origin its addresses
// are written under - the canonical links, the sitemap, robots.txt, the
// feeds, the cards, llms.txt - and data of its own the pages read with
// useSite(). The go front decides which site a request is for from its Host,
// against this table and nothing else, and states it to the render service.
// Browser-safe: a component may import the table to link one site from
// another, and nothing here reads the environment or the disk.
import { originRefusal } from "./sitemap";

// what the go front states the site of a request in: believed in render mode
// only, where the front deleted any client's own spelling first
export const SITE_HEADER = "X-Borgo-Site";

// the surrogate key and cache tag every shared answer of a site carries:
// borgo.RevalidateTag("site:react") drops every copy of that site
export const SITE_TAG_PREFIX = "site:";

export type SiteAnalytics = {
  // the script: a path of the site, /_u/script.js, or an https address
  src: string;
  // its attributes: data-*, and crossorigin, referrerpolicy, integrity
  attributes?: Readonly<Record<string, string>>;
};

export type SiteDeclaration<D = unknown> = {
  // https://react.example.com: every absolute address of the site is written under it
  origin: string;
  // the names the site answers under; the origin's host when absent. A name
  // listed here is the site's own: answered, never redirected
  hosts?: readonly string[];
  // anything JSON can carry - a name, colours, an analytics id - read with
  // useSite() on the server and in the browser. Sent to the browser: no secret
  data?: D;
  // a script every document of the site loads in its head, with the
  // document's nonce: a visit counter with this site's id
  analytics?: SiteAnalytics;
};

export type SitesConfig<I extends string = string, D = unknown> = {
  // the site of a request on a loopback name - a health check, a local run -
  // and of borgo export; the first of sites when absent
  default?: NoInfer<I>;
  sites: Readonly<Record<I, SiteDeclaration<D>>>;
};

// one site, as a page, a loader and the files of the site see it
export type Site<D = unknown> = {
  id: string;
  origin: string;
  data: D;
};

export type SiteEntry<D = unknown> = Site<D> & {
  hosts: readonly string[];
  analytics?: SiteAnalytics;
};

export type Sites<I extends string = string, D = unknown> = {
  readonly default: I;
  readonly ids: readonly I[];
  readonly sites: Readonly<Record<I, SiteEntry<D>>>;
  // the site of an id, or null: a link from one site to another
  get(id: string): SiteEntry<D> | null;
};

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const ANALYTICS_ATTRIBUTES = ["crossorigin", "referrerpolicy", "integrity"];

// why a host name is not one a site may list, or null
export function siteHostRefusal(host: unknown): string | null {
  if (typeof host !== "string" || host === "") return "is a host name, react.example.com";
  if (host !== host.toLowerCase()) return `${JSON.stringify(host)} is written in lower case`;
  if (/[/:?#@\s\\*]/.test(host)) return `${JSON.stringify(host)} is a host name alone - no scheme, port, path, user or wildcard`;
  if (host === "localhost" || host.endsWith(".localhost") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return `${JSON.stringify(host)} is this machine, which every request on loopback is - those are the default site's`;
  }
  if (!HOST.test(host)) return `${JSON.stringify(host)} is not a host name - letters, digits and hyphens, an idn in its xn-- form`;
  return null;
}

function analyticsOf(value: unknown, at: string): SiteAnalytics {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${at} is { src, attributes? }`);
  const { src, attributes, ...rest } = value as SiteAnalytics & Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`${at}: ${unknown.join(", ")} is not an option - src and attributes are`);
  if (typeof src !== "string" || /[\s"'<>\\\u0000-\u001f\u007f]/.test(src)) throw new Error(`${at}: src is a path of the site or an https address, with no space, quote or angle bracket`);
  const path = src.startsWith("/") && !src.startsWith("//");
  if (!path) {
    let url: URL;
    try {
      url = new URL(src);
    } catch {
      throw new Error(`${at}: src ${JSON.stringify(src)} is a path of the site, /_u/script.js, or an https address`);
    }
    if (url.protocol !== "https:" || url.username || url.password) throw new Error(`${at}: src ${JSON.stringify(src)} is an https address, with no user or password`);
  }
  const attrs: Record<string, string> = {};
  if (attributes !== undefined) {
    if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) throw new Error(`${at}: attributes is { "data-website-id": "..." }`);
    for (const [name, v] of Object.entries(attributes)) {
      if (!/^data-[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && !ANALYTICS_ATTRIBUTES.includes(name)) {
        throw new Error(`${at}: attribute ${JSON.stringify(name)} - a data-* name in lower case, or ${ANALYTICS_ATTRIBUTES.join(", ")}: an event handler or a src of its own is not an analytics setting`);
      }
      if (typeof v !== "string" || /[\u0000-\u001f\u007f]/.test(v)) throw new Error(`${at}: attribute ${name} is a string of one line`);
      attrs[name] = v;
    }
  }
  return { src, ...(attributes !== undefined ? { attributes: attrs } : {}) };
}

// data the browser is sent as JSON must come back as it went
function dataRefusal(data: unknown): string | null {
  if (data === undefined) return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(data);
  } catch (error) {
    return `is not JSON (${error instanceof Error ? error.message : error})`;
  }
  if (text === undefined) return "is not JSON";
  const back = JSON.stringify(JSON.parse(text));
  if (back !== text) return "is not JSON";
  const walk = (v: unknown): boolean =>
    v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))
      ? true
      : Array.isArray(v)
        ? v.every(walk)
        : typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype
          ? Object.values(v as object).every(walk)
          : false;
  return walk(data) ? null : "holds a value JSON does not carry as it is - a function, a Date, a class, undefined or NaN";
}

// The table, checked where it is written: a mistake here sends a request to
// the wrong site, so it fails at once instead of in a page later.
export function defineSites<const I extends string, D = unknown>(config: SitesConfig<I, D>): Sites<I, D> {
  if (!config || typeof config !== "object" || !config.sites || typeof config.sites !== "object" || Array.isArray(config.sites)) {
    throw new Error("defineSites: pass { sites: { family: { origin, hosts?, data? } }, default? }");
  }
  const { sites: declared, default: def, ...rest } = config as SitesConfig<I, D> & Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`defineSites: ${unknown.join(", ")} is not an option - sites and default are`);
  const ids = Object.keys(declared) as I[];
  if (ids.length === 0) throw new Error("defineSites: sites is empty - name at least one");
  const owner = new Map<string, string>();
  const origins = new Map<string, string>();
  const sites = {} as Record<I, SiteEntry<D>>;
  for (const id of ids) {
    const at = `defineSites: sites.${id}`;
    if (!ID.test(id)) throw new Error(`defineSites: ${JSON.stringify(id)} is not a site id - a lower-case letter, then letters, digits and hyphens, at most 32`);
    const site = declared[id] as SiteDeclaration<D> & Record<string, unknown>;
    if (!site || typeof site !== "object") throw new Error(`${at} is { origin, hosts?, data?, analytics? }`);
    const { origin, hosts, data, analytics, ...extra } = site;
    const others = Object.keys(extra);
    if (others.length) throw new Error(`${at}: ${others.join(", ")} is not an option - origin, hosts, data and analytics are`);
    const why = originRefusal(origin);
    if (why) throw new Error(`${at}: origin ${why}`);
    const clean = (origin as string).replace(/\/+$/, "");
    const originHost = new URL(clean).hostname;
    if (origins.has(clean)) throw new Error(`${at}: origin ${clean} is sites.${origins.get(clean)}'s too - one origin, one site`);
    origins.set(clean, id);
    if (hosts !== undefined && (!Array.isArray(hosts) || hosts.length === 0)) throw new Error(`${at}: hosts is a list of host names, ["react.example.com"]`);
    const names = hosts === undefined ? (siteHostRefusal(originHost) ? [] : [originHost]) : [...hosts];
    for (const host of names) {
      const refusal = siteHostRefusal(host);
      if (refusal) throw new Error(`${at}: host ${refusal}`);
      if (owner.has(host)) throw new Error(`${at}: ${host} is ${owner.get(host) === id ? "listed twice" : `sites.${owner.get(host)}'s too - a name answers for one site`}`);
      owner.set(host, id);
    }
    if (hosts !== undefined && !siteHostRefusal(originHost) && !names.includes(originHost)) {
      throw new Error(`${at}: hosts leaves out ${originHost}, the host of its own origin - every address the site writes would lead to a name it does not answer`);
    }
    const bad = dataRefusal(data);
    if (bad) throw new Error(`${at}: data ${bad} - it is sent to the browser as JSON`);
    sites[id] = {
      id,
      origin: clean,
      hosts: names,
      data: (data === undefined ? null : data) as D,
      ...(analytics !== undefined ? { analytics: analyticsOf(analytics, `${at}: analytics`) } : {}),
    };
  }
  const chosen = (def ?? ids[0]) as I;
  if (!ids.includes(chosen)) throw new Error(`defineSites: default ${JSON.stringify(def)} is not one of ${ids.join(", ")}`);
  return {
    default: chosen,
    ids,
    sites,
    get: (id: string) => (Object.prototype.hasOwnProperty.call(sites, id) ? sites[id as I] : null),
  };
}

// the part of a site a page is told, and the browser with it
export const sitePayload = <D>(entry: SiteEntry<D>): Site<D> => ({ id: entry.id, origin: entry.origin, data: entry.data });

// what the build hands the go front: the names and the origins, nothing the
// pages read
export type CompiledSites = { default: string; list: Array<{ id: string; origin: string; hosts: string[] }> };

export function compileSites(sites: Sites): CompiledSites {
  return { default: sites.default, list: sites.ids.map((id) => ({ id, origin: sites.sites[id]!.origin, hosts: [...sites.sites[id]!.hosts] })) };
}

// the tag every shared answer of a site carries
export const siteTag = (id: string) => SITE_TAG_PREFIX + id;

// the analytics tag of a site, for the head of every document it serves; the
// shell's own script tags get the document's nonce
export function analyticsTag(analytics: SiteAnalytics | undefined, escape: (s: string) => string): string {
  if (!analytics) return "";
  const attrs = Object.entries(analytics.attributes ?? {})
    .map(([name, value]) => ` ${name}="${escape(value)}"`)
    .join("");
  return `<script defer src="${escape(analytics.src)}"${attrs}></script>`;
}

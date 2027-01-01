// A site in more than one language: the languages and the translated
// addresses (i18n.ts at the app root, defineI18n), the language of a page
// and its alternates. Shared by the server, the build and the browser:
// nothing here imports react or touches the disk.
import type { Messages } from "./messages";
import { safeLang, type RouteParams } from "./router";
import { originRefusal } from "./sitemap";

// --- the configuration --------------------------------------------------------

// next-intl's pathnames, as they are: an address as the pages under
// pages/[lang]/ name it, and the address of each language. A string is the
// same address in every language; a language left out keeps the key.
export type Pathnames<L extends string> = Record<string, string | Partial<Record<L, string>>>;

export type I18nConfig<L extends string = string, P extends Pathnames<L> = Pathnames<L>> = {
  languages: readonly L[];
  // the language of a page that names none, and the x-default alternate;
  // the first of languages when absent
  defaultLanguage?: L;
  pathnames?: P;
  // https://example.com: alternates are written as absolute addresses, which
  // search engines want for hreflang. Without it they are paths of the site
  origin?: string;
  // next-intl's name. "always", the default: every address starts with its
  // language, pages/[lang]/. "never": no address names one, and each request
  // is in the language chosen for it - borgo.SetLanguage in api/middleware.go,
  // then the cookie, then Accept-Language, then defaultLanguage. For an app
  // behind a sign-in, not for a site search engines list in each language.
  // "as-needed" (2.0): as "always", but the default language's addresses
  // carry no language - /about is its page, /it/chi-sono Italian's - and an
  // address that names the default language is sent to the one without it
  localePrefix?: "always" | "as-needed" | "never";
  // with "never": the cookie holding a visitor's choice, or false for none.
  // With "always" and detect: the cookie detect reads, set by the app's
  // language switcher and never by borgo
  cookie?: string | false;
  // with "always": an address with no language in it - /about, / - is sent
  // to the same page in the visitor's language, by the sources in order (the
  // cookie, the country, Accept-Language), else defaultLanguage. Off when
  // absent, where such an address is a page of its own or a 404
  detect?: boolean | DetectConfig<L> | null;
};

// where detect looks for the visitor's language, in the order given
export type DetectSource = "cookie" | "country" | "accept-language";
export const DETECT_SOURCES: readonly DetectSource[] = ["cookie", "country", "accept-language"];

export type DetectConfig<L extends string = string> = {
  // ["cookie", "country", "accept-language"] with countries, else without "country"
  order?: readonly DetectSource[];
  // ISO 3166-1 alpha-2 in upper case -> a language: { IT: "it", MX: "es" }.
  // The country is the go front's (borgo.Country): a CDN's header or a GeoIP file
  countries?: Readonly<Record<string, L>>;
};

// the cookie a visitor's choice is kept in, when i18n.ts names none
export const LANGUAGE_COOKIE = "borgo_lang";

// what the go front states the language it decided in, under "never": believed
// in render mode only, where the front deleted any client's own spelling
export const LANGUAGE_HEADER = "X-Borgo-Language";

export type I18n<L extends string = string, P extends Pathnames<L> = Pathnames<L>> = {
  readonly languages: readonly L[];
  readonly defaultLanguage: L;
  readonly pathnames: P;
  readonly origin: string;
  readonly localePrefix: "always" | "as-needed" | "never";
  // the cookie of a visitor's choice under "never", or the one detect reads
  // under "always"; "" for none
  readonly cookie: string;
  // under "always": how an address with no language is sent to one; null for not at all
  readonly detect?: { readonly order: readonly DetectSource[]; readonly countries: Readonly<Record<string, L>> } | null;
  // the address of a page in a language, from its key: an address as the
  // pages under pages/[lang]/ name it, a key of pathnames or any other
  //   i18n.href("es", "/work/[slug]", { slug: "ferry" }) -> /es/proyectos/ferry
  href<K extends (keyof P & string) | (string & {})>(lang: L, key: K, params?: RouteParams<K & string>): string;
};

const KEY_PARAM = /\[\[\.\.\.(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\]/g;

// the configuration, checked: a mistake here moves every address of the
// site, so it fails where it is written instead of in a 404 later
export function defineI18n<const L extends string, const P extends Pathnames<L> = {}>(config: I18nConfig<L, P>): I18n<L, P> {
  const languages = [...config.languages];
  // what is refused here the build refuses, which reads the same file: a page of a production build does not ask again,
  // and is not sent the words (build.ts, buildDefine)
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (languages.length === 0) throw new Error("defineI18n: languages is empty - list the languages of the site, the default first");
    for (const lang of languages) {
      if (typeof lang !== "string" || !safeLang(lang) || lang !== lang.toLowerCase()) {
        throw new Error(`defineI18n: ${JSON.stringify(lang)} is not a language tag in lower case, such as "en" or "pt-br" - it is the first segment of every address`);
      }
    }
    if (new Set(languages).size !== languages.length) throw new Error("defineI18n: a language is listed twice");
  }
  const defaultLanguage = (config.defaultLanguage ?? languages[0]) as L;
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (!languages.includes(defaultLanguage)) throw new Error(`defineI18n: defaultLanguage ${JSON.stringify(defaultLanguage)} is not one of languages`);
  }
  const pathnames = (config.pathnames ?? {}) as P;
  if (globalThis.__BORGO_BROWSER__ !== true) {
    for (const [key, value] of Object.entries(pathnames)) {
      const wanted = paramShape(key);
      if (!key.startsWith("/")) throw new Error(`defineI18n: pathnames key ${JSON.stringify(key)} must start with /`);
      const each = typeof value === "string" ? Object.fromEntries(languages.map((l) => [l, value])) : value;
      for (const [lang, path] of Object.entries(each as Record<string, string>)) {
        if (!languages.includes(lang as L)) throw new Error(`defineI18n: pathnames[${JSON.stringify(key)}] names ${JSON.stringify(lang)}, which is not one of languages`);
        if (typeof path !== "string" || !path.startsWith("/")) throw new Error(`defineI18n: pathnames[${JSON.stringify(key)}].${lang} must be a path starting with /`);
        if (paramShape(path) !== wanted) {
          throw new Error(`defineI18n: pathnames[${JSON.stringify(key)}].${lang} is ${JSON.stringify(path)} - it must have the params of the key, ${wanted || "none"}`);
        }
      }
    }
  }
  const origin = (config.origin ?? "").replace(/\/+$/, "");
  if (globalThis.__BORGO_BROWSER__ !== true) {
    // the sitemap and the feeds fall back to it, and refuse it no differently
    const refusal = config.origin === undefined || config.origin === "" ? null : originRefusal(config.origin);
    if (refusal) throw new Error(`defineI18n: origin ${refusal}`);
  }
  const localePrefix = config.localePrefix ?? "always";
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (localePrefix !== "always" && localePrefix !== "as-needed" && localePrefix !== "never") {
      throw new Error(`defineI18n: localePrefix is "always", "as-needed" or "never"`);
    }
    if (localePrefix === "never" && Object.keys(pathnames).length) {
      throw new Error('defineI18n: pathnames translates addresses, and with localePrefix: "never" no address is in a language - leave pathnames out');
    }
  }
  const detect = detectOf(config.detect, localePrefix, languages);
  if (globalThis.__BORGO_BROWSER__ !== true) {
    // "" is what defineI18n itself gives a prefixed site, read back by the build
    if (config.cookie !== undefined && config.cookie !== "" && config.cookie !== false && localePrefix !== "never" && !detect) {
      throw new Error(`defineI18n: cookie is the visitor's choice under localePrefix: "never" - with a prefix, the address is the choice, and the cookie is read only by detect`);
    }
  }
  const cookieWanted = localePrefix === "never" || (detect?.order.includes("cookie") ?? false);
  const cookie = cookieWanted && config.cookie !== false && config.cookie !== "" ? (config.cookie ?? LANGUAGE_COOKIE) : "";
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (detect?.order.includes("cookie") && !cookie) throw new Error('defineI18n: detect reads the cookie, and cookie is false - leave "cookie" out of detect.order, or name the cookie');
    // a cookie's name is a token: nothing that ends the header or the pair
    if (cookie && !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/.test(cookie)) throw new Error(`defineI18n: cookie ${JSON.stringify(config.cookie)} is not a cookie name - letters, digits and !#$%&'*+-.^_\`|~`);
  }
  const i18n: I18n<L, P> = {
    languages,
    defaultLanguage,
    pathnames,
    origin,
    localePrefix,
    cookie,
    detect,
    href: (lang, key, params) => localizedPath(i18n as I18n, lang, key, (params ?? {}) as Record<string, string | string[]>),
  };
  return i18n;
}

// The x-default of a page: its address in the default language - or, where
// detect sends an address with no language to the visitor's, that address,
// the default language's without its prefix, as next-intl writes it: the one
// that chooses for whoever follows it
export function xDefault(i18n: Pick<I18n, "defaultLanguage" | "detect" | "localePrefix">, path: string): string {
  if (!i18n.detect || i18n.localePrefix !== "always") return path;
  const prefix = `/${i18n.defaultLanguage}`;
  if (path === prefix) return "/";
  return path.startsWith(prefix + "/") ? path.slice(prefix.length) : path;
}

// detect, checked and with its defaults: the order, and the countries
function detectOf<L extends string>(value: unknown, localePrefix: string, languages: readonly L[]): I18n<L>["detect"] {
  if (value === undefined || value === false || value === null) return null;
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (localePrefix === "as-needed") {
      throw new Error('defineI18n: detect sends an address with no language to the visitor\'s, and with localePrefix: "as-needed" an address with no language is the default language\'s own page - leave detect out, or prefix every language');
    }
    if (localePrefix !== "always") throw new Error('defineI18n: detect sends an address with no language to one, and with localePrefix: "never" no address names one - each request is in its language already');
  }
  const config = (value === true ? {} : value) as DetectConfig<L>;
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("defineI18n: detect is true, or { order?, countries? }");
    const unknown = Object.keys(config).filter((k) => k !== "order" && k !== "countries");
    if (unknown.length) throw new Error(`defineI18n: detect.${unknown[0]} is not an option - order and countries are`);
  }
  const countries: Record<string, L> = {};
  if (config.countries !== undefined) {
    if (globalThis.__BORGO_BROWSER__ !== true && (!config.countries || typeof config.countries !== "object" || Array.isArray(config.countries))) throw new Error('defineI18n: detect.countries is { IT: "it", MX: "es" }');
    for (const [country, lang] of Object.entries(config.countries)) {
      if (globalThis.__BORGO_BROWSER__ !== true && !/^[A-Z]{2}$/.test(country)) throw new Error(`defineI18n: detect.countries: ${JSON.stringify(country)} is not a country - two upper-case letters, ISO 3166-1, as borgo.Country says it`);
      if (globalThis.__BORGO_BROWSER__ !== true && !languages.includes(lang as L)) throw new Error(`defineI18n: detect.countries.${country} is ${JSON.stringify(lang)}, which is not one of languages`);
      countries[country] = lang as L;
    }
  }
  const order = config.order ?? (Object.keys(countries).length ? DETECT_SOURCES : DETECT_SOURCES.filter((s) => s !== "country"));
  if (globalThis.__BORGO_BROWSER__ !== true) {
    if (!Array.isArray(order) || order.length === 0) throw new Error(`defineI18n: detect.order is a list of ${DETECT_SOURCES.join(", ")}`);
    for (const source of order) {
      if (!DETECT_SOURCES.includes(source)) throw new Error(`defineI18n: detect.order names ${JSON.stringify(source)} - ${DETECT_SOURCES.join(", ")} are the sources`);
    }
    if (new Set(order).size !== order.length) throw new Error("defineI18n: detect.order names a source twice");
    if (order.includes("country") && !Object.keys(countries).length) throw new Error("defineI18n: detect.order reads the country, and detect.countries says no language of any");
  }
  return { order: [...order], countries };
}

// the params of a path, as a comparable string: "slug" and "...rest"
function paramShape(path: string): string {
  return [...path.matchAll(KEY_PARAM)]
    .map((m) => (m[1] ? `[[...${m[1]}]]` : m[2] ? `[...${m[2]}]` : m[3]!))
    .sort()
    .join(",");
}

// the address of a key in a language, its params filled
export function localizedPath(i18n: I18n, lang: string, key: string, params: Record<string, string | string[]>): string {
  const entry = i18n.pathnames[key];
  const template = entry === undefined ? key : typeof entry === "string" ? entry : ((entry as Record<string, string>)[lang] ?? key);
  const filled = template.replace(KEY_PARAM, (_, optional?: string, rest?: string, one?: string) => {
    const name = (optional ?? rest ?? one)!;
    const value = params[name];
    if (one) {
      if (typeof value !== "string" || value === "") throw new Error(`href: ${key} needs the param "${name}"`);
      return encodeURIComponent(value);
    }
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    if (rest && list.length === 0) throw new Error(`href: ${key} needs at least one segment in "${name}"`);
    return list.map((v) => encodeURIComponent(v)).join("/");
  });
  const path = filled.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  // no address names a language: the same page is the same address in all of them
  if (i18n.localePrefix === "never") return path;
  return `${languagePrefix(i18n, lang)}${path === "/" ? "" : path}` || "/";
}

// What an address in a language starts with: "/it" - and nothing for the
// default language under "as-needed", whose addresses carry none
export function languagePrefix(i18n: Pick<I18n, "defaultLanguage" | "localePrefix">, lang: string): string {
  return i18n.localePrefix === "as-needed" && lang === i18n.defaultLanguage ? "" : `/${lang}`;
}

// Under "as-needed" the default language has one address for each page, the
// one without the language: /en and everything under it is sent there, for
// good, before any page is asked - a catch-all of the default language
// would otherwise answer /en/about as a page of its own. Written as entries
// of redirects.ts, which is how the front learns them: it knows redirects
// and needs to know nothing of this
export function asNeededRedirects(i18n: Pick<I18n, "defaultLanguage" | "localePrefix">): Array<{ from: string; to: string; status: 308; override: true }> {
  if (i18n.localePrefix !== "as-needed") return [];
  return [
    { from: `/${i18n.defaultLanguage}`, to: "/", status: 308, override: true },
    { from: `/${i18n.defaultLanguage}/[...rest]`, to: "/[...rest]", status: 308, override: true },
  ];
}

// --- the page's language, as the server and the browser both hold it ------------

// what a localized route carries: the language it answers in, and the key
// its address was made from
export type RouteI18n = { lang: string; key: string };

// What the server tells the browser about the page's language: the language,
// the messages it ships and a version naming them, and the same page in the
// other languages. In the document and in a client navigation's props, which
// leave the messages out when the browser holds that version already.
export type I18nPayload = {
  lang: string;
  version?: string;
  messages?: Messages;
  // language -> path, for a localized route; with "x-default"
  alternates?: Record<string, string>;
  // what the head's alternates are written under: i18n.ts's origin
  origin?: string;
  // the feeds of feeds.ts in this language, as head links
  feeds?: Array<Record<string, string>>;
};

// the alternates of a localized route: every language's address of the same
// page, and x-default, the default language's
export function routeAlternates(i18n: I18n, route: RouteI18n, params: Record<string, string | string[]>): Record<string, string> {
  const own: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(params)) if (k !== "lang") own[k] = v;
  const out: Record<string, string> = {};
  for (const lang of i18n.languages) out[lang] = localizedPath(i18n, lang, route.key, own);
  out["x-default"] = xDefault(i18n, out[i18n.defaultLanguage]!);
  return out;
}

// the head of a page in a language: apart, since every hydrated page runs it
// and few ship the configuration above
export { localizeHead } from "./localize-head";

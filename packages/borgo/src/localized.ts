// The routes of pages/[lang]/ once i18n.ts names the languages: one route per
// language and per address, with the address translated by pathnames. Read
// by the build, which writes the routes out; nothing here runs per request.
import { languagePrefix, type I18n } from "./i18n";
import { bracketsToParams, compareRoutes, filePathToPattern, matchRoute, withoutGroups } from "./router";

export const LOCALIZED_DIR = "[lang]";

// /work/[slug] -> /work/:slug, the router's spelling of a key
export const keyToPattern = bracketsToParams;

export type PageFile = { file: string; pattern: string };

export type LocalizedRoute = {
  file: string;
  pattern: string;
  // the language this address is in, and the key it was made from
  i18n?: { lang: string; key: string };
  // params the address fixes: the language, and those of a pathnames key
  // that names one address of a dynamic page
  fixed?: Record<string, string>;
};

// a route group is no segment: pages/(site)/[lang]/ and pages/[lang]/(site)/
// are both pages/[lang]/ to an address
const innerFile = (grouped: string) => {
  const file = withoutGroups(grouped);
  return file === `${LOCALIZED_DIR}.tsx` ? "index.tsx" : file.slice(LOCALIZED_DIR.length + 1);
};
export const isLocalized = (grouped: string) => {
  const file = withoutGroups(grouped);
  return file.startsWith(`${LOCALIZED_DIR}/`) || file === `${LOCALIZED_DIR}.tsx`;
};

// every page, with the ones under pages/[lang]/ expanded. A key of pathnames
// that names no page, two addresses that would be one, a translation that
// lands on another page's address: refused here, by name, before a route
// table exists to hide them in
export function localizeRoutes(pages: PageFile[], i18n: I18n): LocalizedRoute[] {
  // no address is in a language: a page of pages/[lang]/ would be one per
  // language at an address the language is chosen in by the request, twice
  if (i18n.localePrefix === "never") {
    const prefixed = pages.find((p) => isLocalized(p.file));
    if (prefixed) {
      throw new Error(
        `i18n.ts: localePrefix is "never", and pages/${prefixed.file} is a page of pages/${LOCALIZED_DIR}/ - no address names a language here, each request is in the one chosen for it: move the page out of pages/${LOCALIZED_DIR}/`,
      );
    }
    return pages;
  }
  const localized = pages
    .filter((p) => isLocalized(p.file))
    .map((p) => ({ file: p.file, inner: filePathToPattern(innerFile(p.file)) }))
    .sort((a, b) => compareRoutes(a.inner, b.inner));
  const keysOf = new Map<string, Array<{ key: string; params: Record<string, string> }>>();
  const inner = localized.map((p) => ({ pattern: p.inner, file: p.file }));
  for (const key of Object.keys(i18n.pathnames)) {
    const pattern = keyToPattern(key);
    let owner = inner.find((p) => p.pattern === pattern);
    let params: Record<string, string> = {};
    if (!owner && pattern === key) {
      // a catch-all is no page a key can name one address of: it is the
      // frame of addresses nobody named, a 404 under the language first of all
      const m = matchRoute(key, inner);
      if (m && !Object.values(m.params).some(Array.isArray)) {
        owner = m.route;
        params = m.params as Record<string, string>;
      }
    }
    if (!owner) {
      throw new Error(`i18n.ts: pathnames key ${JSON.stringify(key)} names no page under pages/${LOCALIZED_DIR}/ - a key is the address as those pages route it, without the language`);
    }
    const list = keysOf.get(owner.file) ?? [];
    list.push({ key, params });
    keysOf.set(owner.file, list);
  }

  const out: LocalizedRoute[] = [];
  const seen = new Map<string, string>();
  const claim = (route: LocalizedRoute) => {
    const shape = route.pattern.replace(/:\w+/g, ":");
    const other = seen.get(shape);
    if (other) {
      throw new Error(`i18n.ts: ${route.pattern} is the address of both ${other} and ${route.i18n ? `${route.i18n.key} in ${route.i18n.lang}` : `pages/${route.file}`} - one address, one page`);
    }
    seen.set(shape, route.i18n ? `${route.i18n.key} in ${route.i18n.lang}` : `pages/${route.file}`);
    out.push(route);
  };
  for (const page of pages) {
    if (!isLocalized(page.file)) {
      claim({ file: page.file, pattern: page.pattern });
      continue;
    }
    const own = localized.find((p) => p.file === page.file)!;
    const keys = keysOf.get(page.file) ?? [{ key: patternToKey(own.inner), params: {} }];
    for (const { key, params } of keys) {
      for (const lang of i18n.languages) {
        const entry = i18n.pathnames[key];
        const translated = entry === undefined ? key : typeof entry === "string" ? entry : ((entry as Record<string, string>)[lang] ?? key);
        const path = `${languagePrefix(i18n, lang)}${translated === "/" ? "" : translated}` || "/";
        claim({ file: page.file, pattern: keyToPattern(path), i18n: { lang, key }, fixed: { ...params, lang } });
      }
    }
  }
  return out.sort((a, b) => compareRoutes(a.pattern, b.pattern));
}

// /work/:slug -> /work/[slug]
export const patternToKey = (pattern: string) =>
  pattern.replace(/:(\w+)([+*]?)/g, (_, name: string, rest: string) => (rest === "+" ? `[...${name}]` : rest === "*" ? `[[...${name}]]` : `[${name}]`));

// The render service's half of i18n: the language of the page being
// rendered, and what the browser is told about it.
import { routeAlternates, type I18n, type I18nPayload, type RouteI18n } from "./i18n";
import type { RouteParamValues } from "./router";

export type I18nRuntime = {
  config: I18n;
};

export function i18nRuntime(config: I18n): I18nRuntime {
  return { config };
}

// The language a page is rendered in: the one its address is in; then, for
// a page outside pages/[lang]/ - _404.tsx under /es/..., a page of its own -
// the first segment of the address when it is a language; then the copy a
// page with `languages` was asked for; then the default.
export function pageLanguage(runtime: I18nRuntime, req: Request, route: { i18n?: RouteI18n; module: { languages?: unknown } }): string {
  const { languages, defaultLanguage } = runtime.config;
  if (route.i18n) return route.i18n.lang;
  const first = new URL(req.url).pathname.split("/")[1]?.toLowerCase() ?? "";
  if ((languages as readonly string[]).includes(first)) return first;
  const declared = route.module.languages;
  if (Array.isArray(declared) && declared.length) {
    const asked = (req.headers.get("accept-language") ?? "").toLowerCase();
    const tags = declared.map((t) => String(t).toLowerCase());
    const chosen = negotiate(asked, tags) ?? tags[0]!;
    return closest(chosen, languages) ?? defaultLanguage;
  }
  return defaultLanguage;
}

// the browser's order of preference, first match wins: the tag itself, or
// the same language of another region. In production the go front has
// already replaced the header with the one tag of the copy being rendered
function negotiate(header: string, tags: string[]): string | null {
  const wanted = header
    .split(",")
    .map((part) => {
      const [tag = "", ...params] = part.split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1 };
    })
    .filter((w) => w.tag && w.tag !== "*" && w.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const hit = closest(tag, tags);
    if (hit) return hit;
  }
  return null;
}

function closest(tag: string, among: readonly string[]): string | null {
  if (among.includes(tag)) return tag;
  const primary = tag.split("-")[0];
  return among.find((t) => t.split("-")[0] === primary) ?? null;
}

// what the document or the props carry about the page's language
export function pagePayload(runtime: I18nRuntime, lang: string, route: { i18n?: RouteI18n }, params: RouteParamValues): I18nPayload {
  return {
    lang,
    ...(route.i18n ? { alternates: routeAlternates(runtime.config, route.i18n, params), origin: runtime.config.origin } : {}),
  };
}

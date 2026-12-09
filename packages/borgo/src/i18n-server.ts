// The render service's half of i18n: the messages read from messages/ at
// boot, the language of the page being rendered, and what the browser is
// told about it.
import { slashed, type TrailingSlash } from "./redirects";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LANGUAGE_HEADER, localizedPath, routeAlternates, type I18n, type I18nPayload, type RouteI18n } from "./i18n";
import { createTranslator, messageParity, shippedMessages, type Messages, type ParityProblem, type Translate } from "./messages";
import { matchRoute, type RouteParamValues } from "./router";

export type I18nRuntime = {
  config: I18n;
  messages: Record<string, Messages>;
  // a version per language and set of namespaces, computed once
  versions: Map<string, string>;
  missing?: (key: string, why: string) => void;
  // the <link rel="alternate"> of feeds.ts's feeds in each language
  feeds?: Record<string, Array<Record<string, string>>>;
  // BORGO_ORIGIN, what the alternates are written under when i18n.ts names no origin
  origin?: string;
  // redirects.ts's trailingSlash: the alternates are spelled as the site spells its pages
  trailingSlash?: TrailingSlash;
};

// messages/<lang>.json for every language i18n.ts names. A file that is not
// JSON refuses the boot, naming it: a site that boots with one language's
// messages silently empty shows keys to every visitor of that language.
// A language without a file has none, and every key shows as itself.
export function readMessages(dir: string, languages: readonly string[], warn: (line: string) => void = console.warn): Record<string, Messages> {
  const out: Record<string, Messages> = {};
  for (const lang of languages) {
    const file = join(dir, `${lang}.json`);
    if (!existsSync(file)) {
      if (existsSync(dir)) warn(`  borgo i18n: ${file} does not exist - every message of ${lang} shows as its key`);
      out[lang] = {};
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`${file} is not JSON: ${error instanceof Error ? error.message : error}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} must hold an object of messages`);
    out[lang] = parsed as Messages;
  }
  return out;
}

export function i18nRuntime(
  config: I18n,
  {
    dir = "messages",
    dev = false,
    feeds,
    origin,
    trailingSlash,
  }: { dir?: string; dev?: boolean; feeds?: Record<string, Array<Record<string, string>>>; origin?: string | null; trailingSlash?: TrailingSlash | null } = {},
): I18nRuntime {
  const said = new Set<string>();
  return {
    config,
    ...(feeds ? { feeds } : {}),
    ...(origin ? { origin } : {}),
    ...(trailingSlash === "always" ? { trailingSlash } : {}),
    messages: readMessages(dir, config.languages),
    versions: new Map(),
    missing: dev
      ? (key, why) => {
          if (said.has(key)) return;
          said.add(key);
          console.warn(`  borgo i18n: ${key}: ${why}`);
        }
      : undefined,
  };
}

// The language a page is rendered in: the one its address is in; then, for
// a page outside pages/[lang]/ - _404.tsx under /es/..., a page of its own -
// the first segment of the address when it is a language; then the copy a
// page with `languages` was asked for; then the default.
//
// Under localePrefix "never" no address is in a language: the request is in
// the one the go front decided - borgo.SetLanguage, the cookie, the browser,
// the default - stated in a header believed in render mode only; without the
// front, the same order less SetLanguage, decided here. A page with
// `languages` is in one of its own.
export function pageLanguage(runtime: I18nRuntime, req: Request, route: { i18n?: RouteI18n; module: { languages?: unknown } }, render = false): string {
  const { languages, defaultLanguage } = runtime.config;
  if (runtime.config.localePrefix === "never") {
    const decided = requestLanguage(runtime.config, req, render);
    const declared = route.module.languages;
    if (!Array.isArray(declared) || !declared.length) return decided;
    const tags = declared.map((t) => String(t).toLowerCase());
    if (closest(decided, tags)) return decided;
    // the page is not written in it: what the browser asks for among the page's own
    const chosen = negotiate((req.headers.get("accept-language") ?? "").toLowerCase(), tags) ?? tags[0]!;
    return closest(chosen, languages) ?? defaultLanguage;
  }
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

// the language of a request under "never", among i18n.ts's own and no other
export function requestLanguage(config: I18n, req: Request, render: boolean): string {
  const languages = config.languages as readonly string[];
  const stated = render ? req.headers.get(LANGUAGE_HEADER) : null;
  for (const tag of [stated, config.cookie ? cookieOf(req.headers.get("cookie") ?? "", config.cookie) : null]) {
    const hit = tag ? closest(tag.trim().toLowerCase(), languages) : null;
    if (hit) return hit;
  }
  return negotiate((req.headers.get("accept-language") ?? "").toLowerCase().slice(0, 512), [...languages]) ?? config.defaultLanguage;
}

// one cookie's value out of a Cookie header, the first of that name, as go reads it
function cookieOf(header: string, name: string): string | null {
  for (const pair of header.split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return null;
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

// What the document or the props carry about the page's language. The
// messages go unless the browser said it holds this version already.
export function pagePayload(
  runtime: I18nRuntime,
  lang: string,
  route: { i18n?: RouteI18n; module?: { messages?: unknown } },
  params: RouteParamValues,
  held?: string | null,
): I18nPayload {
  const namespaces = route.module?.messages;
  const id = `${lang}|${Array.isArray(namespaces) ? namespaces.join(",") : "*"}`;
  const messages = shippedMessages(runtime.messages[lang] ?? {}, namespaces);
  let version = runtime.versions.get(id);
  if (!version) {
    version = Bun.hash(`${lang}\n${JSON.stringify(messages)}`).toString(36);
    runtime.versions.set(id, version);
  }
  return {
    lang,
    version,
    ...(held === version ? {} : { messages }),
    ...(route.i18n ? { alternates: slashedAll(routeAlternates(runtime.config, route.i18n, params), runtime.trailingSlash), origin: runtime.config.origin || runtime.origin || "" } : {}),
    ...(runtime.feeds?.[lang]?.length ? { feeds: runtime.feeds[lang] } : {}),
  };
}

const slashedAll = (alternates: Record<string, string>, trailingSlash: TrailingSlash | undefined): Record<string, string> =>
  trailingSlash ? Object.fromEntries(Object.entries(alternates).map(([lang, path]) => [lang, slashed(path, trailingSlash)])) : alternates;

// the t() of a loader and an action: every message of the language, on the server only
export function serverTranslator(runtime: I18nRuntime, lang: string): Translate {
  return createTranslator(lang, runtime.messages[lang] ?? {}, { missing: runtime.missing });
}

// borgo i18n check: every language's file against the default language's
export function checkMessageFiles(config: I18n, dir = "messages"): ParityProblem[] {
  const problems: ParityProblem[] = [];
  const files: Record<string, Messages> = {};
  for (const lang of config.languages) {
    if (!existsSync(join(dir, `${lang}.json`))) {
      problems.push({ lang, key: `${dir}/${lang}.json`, problem: "does not exist" });
      continue;
    }
    try {
      files[lang] = readMessages(dir, [lang])[lang]!;
    } catch (error) {
      problems.push({ lang, key: `${dir}/${lang}.json`, problem: error instanceof Error ? error.message : String(error) });
    }
  }
  if (!files[config.defaultLanguage]) return problems;
  return [...problems, ...messageParity(files, config.defaultLanguage)];
}

// --- an address with no language in it ----------------------------------------------

// the language detect chooses for a request, among i18n.ts's own: the sources
// in the order i18n.ts gives them, then the default. A value that is not one
// of the languages - nor the same language of another region - is skipped
export function detectLanguage(config: I18n, req: Request, country: string): string {
  const languages = config.languages as readonly string[];
  for (const source of config.detect?.order ?? []) {
    let tag: string | null = null;
    if (source === "cookie" && config.cookie) tag = cookieOf(req.headers.get("cookie") ?? "", config.cookie)?.trim().toLowerCase() ?? null;
    else if (source === "country") tag = (config.detect!.countries as Record<string, string>)[country] ?? null;
    else if (source === "accept-language") tag = negotiate((req.headers.get("accept-language") ?? "").toLowerCase().slice(0, 512), [...languages]);
    const hit = tag ? closest(tag, languages) : null;
    if (hit) return hit;
  }
  return config.defaultLanguage;
}

type Localized = { pattern: string; i18n?: RouteI18n };

const isCatchAll = (pattern: string) => /\/:\w+[+*]$/.test(pattern);

// Where detect sends an address with no language in it, or null: the same
// page in the chosen language, read as an address of any language with its
// prefix left off - /about and /chi-sono are both the about page - and
// spelled as the chosen language spells it. A catch-all of pages/[lang]/
// answers what no page does, in that language. Null when the address names a
// language already, or names no page of pages/[lang]/: never a redirect to an
// address that would be sent on again
export function detectedAddress(
  config: I18n,
  routes: readonly Localized[],
  pathname: string,
  lang: string,
  trailingSlash?: TrailingSlash | null,
): string | null {
  if (!config.detect || config.localePrefix !== "always") return null;
  const first = pathname.split("/")[1]?.toLowerCase() ?? "";
  if ((config.languages as readonly string[]).includes(first)) return null;
  const localized = routes.filter((r): r is Localized & { i18n: RouteI18n } => Boolean(r.i18n));
  const stripped = (r: Localized & { i18n: RouteI18n }) => ({ route: r, pattern: r.pattern.slice(1 + r.i18n.lang.length) || "/" });
  const ranked = [lang, config.defaultLanguage, ...config.languages.filter((l) => l !== lang && l !== config.defaultLanguage)];
  const candidates = [
    ...ranked.flatMap((l) => localized.filter((r) => r.i18n.lang === l && !isCatchAll(r.pattern)).map(stripped)),
    ...localized.filter((r) => r.i18n.lang === lang && isCatchAll(r.pattern)).map(stripped),
  ];
  const hit = matchRoute(pathname, candidates);
  if (!hit) return null;
  const params: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(hit.params)) if (k !== "lang") params[k] = v as string | string[];
  const route = hit.route.route;
  let target: string;
  try {
    target = localizedPath(config, lang, route.i18n.key, params);
  } catch {
    return null;
  }
  return slashed(target, trailingSlash);
}

// The page policies the render service declares to the go front, which
// owns the shared html cache (isr.go). What a page exports about being
// shareable is read here, in the process that imports the page module;
// keying, storing, replaying, invalidating and persisting are the front's.
//
// the property that must never fail is the guard, so it is built first and
// everything else sits behind it: a page enters the cache only if it was
// rendered from an anonymised request, came back 200, set no cookie under
// any spelling, and its bytes carry no per-request residue - the same
// requestResidue() the exporter asks, one implementation, no drift. the one
// exception is the csp nonce: a file cannot change, so the exporter refuses
// it, but a live server re-mints it on every replay instead. a page
// that fails the guard is served fresh every time and says so once in the
// log; the failure direction is always "no caching", never "shared what was
// personal".
//
// production only, like the asset index: dev rebuilds under stable names and
// a cached page would fight the reload the dev channel just asked for.

// the grammar mirrors prerender's: a flag on the page module, read at serve
// time, never involving borgogen. `revalidate` is seconds - how long a copy
// is fresh - or "manual": never stale by clock, dropped only by
// borgo.Revalidate / borgo.RevalidateTag. `tags` names the data the page
// depends on, so one RevalidateTag("posts") drops every page that declared it.
// `languages` is for a cached page written in more than one: the front
// keeps one shared copy for each tag listed, serves a visitor the one their
// browser asks for (the first, when it asks for none of them), and renders
// each with `Accept-Language` set to that one tag.
import type { Theme } from "./theme";
import { safeLang } from "./router";

export type IsrPolicy = { seconds: number | "manual"; tags: string[]; languages?: string[]; query?: string[] };

// how many names of the query a page may say it reads
const MAX_QUERY_NAMES = 32;

// how many copies one address may hold; isr.go's maxPolicyLanguages
const MAX_LANGUAGES = 64;

// a value of the page's as a line of the log can hold it: bounded, and never
// throwing, for one that json cannot say
function told(value: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {}
  text ??= Array.isArray(value) ? "an array that is no json" : `a ${typeof value}`;
  return text.length > 160 ? `${text.slice(0, 160)}...` : text;
}

// null: the page opted out (no revalidate export). a string: the page opted
// in wrongly, and the reason is named - serving would hide the typo forever
export function readIsrPolicy(module: {
  revalidate?: unknown;
  tags?: unknown;
  languages?: unknown;
  cacheQuery?: unknown;
}): IsrPolicy | string | null {
  const { revalidate, tags, languages, cacheQuery } = module;
  if (revalidate === undefined) return null;
  let seconds: number | "manual";
  if (revalidate === "manual") {
    seconds = "manual";
  } else if (typeof revalidate === "number" && Number.isFinite(revalidate) && revalidate > 0) {
    seconds = revalidate;
  } else {
    return `revalidate must be a positive number of seconds or "manual", got ${told(revalidate)}`;
  }
  let spoken: { languages?: string[]; query?: string[] } = {};
  if (languages !== undefined) {
    if (
      !Array.isArray(languages) ||
      languages.length === 0 ||
      languages.length > MAX_LANGUAGES ||
      // 35 bytes and subtags of at most 8: isr.go's languageTag, which is
      // the side that keys on it
      languages.some((tag) => typeof tag !== "string" || safeLang(tag) === null || tag.length > 35 || tag.split("-").some((part) => part.length > 8))
    ) {
      return `languages must be an array of 1 to ${MAX_LANGUAGES} language tags such as "en" or "pt-BR", got ${told(languages)}`;
    }
    spoken = { languages: [...new Set(languages.map((tag: string) => tag.toLowerCase()))] };
  }
  // cacheQuery: the names of the query the page reads. The front keys the
  // copy on those and renders it with those; a parameter the page did not
  // name is in neither. A name is a parameter's as written, so one that
  // would need encoding - or could end a pair - is none
  if (cacheQuery !== undefined) {
    if (
      !Array.isArray(cacheQuery) ||
      cacheQuery.length > MAX_QUERY_NAMES ||
      cacheQuery.some((name) => typeof name !== "string" || !/^[A-Za-z0-9_.~\[\]-]{1,64}$/.test(name)) ||
      new Set(cacheQuery).size !== cacheQuery.length
    ) {
      return `cacheQuery must be an array of at most ${MAX_QUERY_NAMES} different query names such as "page" - letters, digits, _ . ~ - and [], or [] for a page that reads none - got ${told(cacheQuery)}`;
    }
    spoken = { ...spoken, query: [...(cacheQuery as string[])] } as typeof spoken;
  }
  if (tags === undefined) return { seconds, tags: [], ...spoken };
  if (!areTags(tags)) return `tags must be an array of non-empty strings, got ${told(tags)}`;
  // trimmed AND unicode-normalized, symmetrically with normalizeTag on the
  // invalidation side: a page tagged " news " was stored under "news" and
  // RevalidateTag(" news ") - the spelling its author sees in their own
  // source - dropped 0, silently; NFD "café" against NFC "café" the same
  return { seconds, tags: tags.map((t: string) => normalizeTag(t)), ...spoken };
}

function areTags(tags: unknown): tags is string[] {
  try {
    return Array.isArray(tags) && !tags.some((t) => typeof t !== "string" || t.trim() === "");
  } catch {
    return false;
  }
}

// the one spelling of a tag, on both sides of the bridge: what the page
// declares and what Go sends must meet on equal bytes, whatever the editor's
// whitespace or unicode normal form did to either
export const normalizeTag = (tag: string): string => tag.trim().normalize("NFC");

// What an uncached page says it reads. The front keeps no copy of it, and
// compares these with what a mutation invalidated (borgo.InvalidateTags): the
// browser that shows the page then reads it again. Before 2.0 nothing read
// the export here, so an app may have one of its own that means something
// else: what is no short list of names is taken for that, and not a word is
// said. A page that meant it is told by the browser, under borgo dev, when a
// mutation of its data finds no tag (mutation.ts)
const MAX_READ_TAGS = 256;
const MAX_READ_TAG = 512;
function tagsRead(tags: unknown): string[] {
  if (!areTags(tags) || tags.length > MAX_READ_TAGS || tags.some((tag) => tag.length > MAX_READ_TAG)) return [];
  return tags.map(normalizeTag);
}

// a page as this file needs to see it: its url pattern and the module it
// was imported from
type RouteLike = {
  pattern: string;
  module: { revalidate?: unknown; tags?: unknown; languages?: unknown; cacheQuery?: unknown; guard?: unknown; hydrate?: unknown };
  // the layouts around it: one with a guard export guards the page
  layouts?: ReadonlyArray<{ guard?: unknown }>;
  anyHost?: boolean;
};

// A page behind a guard is kept in one case: the app has live components
// (borgo-framework/keep), and the page is drawn by the server alone. The front
// then asks the guards for each visitor, before a byte of the copy (isr_live.go);
// a copy that turned out to have no live part is not kept (keep-server.ts)
const askedFirst = (route: RouteLike): boolean =>
  route.module.hydrate === false && (((globalThis as Record<symbol, unknown>)[Symbol.for("borgo.keep")] as { lives: Map<string, unknown> } | undefined)?.lives.size ?? 0) > 0;

const hasGuardExport = (route: RouteLike) =>
  (route.module.guard !== undefined && route.module.guard !== null) || (route.layouts ?? []).some((layout) => layout.guard !== undefined && layout.guard !== null);

// what the render service declares to the go front, which owns the page
// cache in the new topology: every route's policy, read once. an invalid
// opt-in is reported by name here as it would have been by policyFor, and
// travels as "not cacheable" - the typo must not be hidden by a cache it
// never entered
// theme: in an app with theme.ts, the theme a copy without a borgo_theme
// cookie is painted in. The front keeps one copy of the page per theme its
// visitors chose, and the default's under the page's own key
export type IsrPolicyEntry = { pattern: string; seconds: number | "manual" | null; tags: string[]; languages?: string[]; anyHost?: true; theme?: Theme; query?: string[]; notFound?: true; guarded?: true };

// The name the shared copy of the 404 page is asked for and kept under: one
// of the two processes' own (isr.go's notFoundSharedPath), which the front
// answers 404 to anybody else
export const NOT_FOUND_SHARED_PATH = "/__borgo/not-found";

// The policy of pages/_404.tsx, when it exports revalidate: the page says its
// answer is the same for everybody, and the front keeps one copy of it per
// site, language and theme for every address no route answers. Null when it
// exports none - the 404 page is then rendered for each request, as it always
// was - and when what it exports is no policy, which is said
export function notFoundPolicy(
  module: { revalidate?: unknown; tags?: unknown; languages?: unknown; cacheQuery?: unknown } | null | undefined,
  theme: Theme | null,
  warn: (line: string) => void = (line) => console.error(line),
  // the app has a middleware.ts: the front would answer with the copy before
  // the middleware ran, so nothing is kept - as a page it guards is never shared
  guarded = false,
  // (2.0) a layout around _404.tsx, or the page, has a guard export
  guardExport = false,
): IsrPolicyEntry | null {
  if (!module) return null;
  const read = readIsrPolicy(module);
  if (read === null) return null;
  if (guardExport) {
    warn("_404.tsx exports revalidate, and a guard export guards it (its own, or a layout's above it) - rendered for each request, never kept");
    return null;
  }
  if (guarded) {
    warn("_404.tsx exports revalidate, and the app has a middleware.ts that decides before a page is drawn - rendered for each request, never kept");
    return null;
  }
  if (typeof read === "string") {
    warn(`_404.tsx: ${read} - rendered for each request, never kept`);
    return null;
  }
  return {
    pattern: NOT_FOUND_SHARED_PATH,
    seconds: read.seconds,
    tags: read.tags,
    ...(read.languages ? { languages: read.languages } : {}),
    ...(theme ? { theme } : {}),
    notFound: true,
  };
}

// the first cached page with a tag that starts as borgo's own do
export const borrowsTag = (entries: IsrPolicyEntry[], prefix: string): IsrPolicyEntry | undefined =>
  entries.find((entry) => entry.seconds !== null && entry.tags.some((tag) => tag.startsWith(prefix)));

// The table with theme.ts's default on every cacheable page: a page is
// painted in the theme of its visitor, so its copies are too. Not on what
// no theme changes - the sitemap, the feeds, a card
export function themedPolicies(entries: IsrPolicyEntry[], pages: ReadonlySet<string>, theme: Theme | null): IsrPolicyEntry[] {
  if (!theme) return entries;
  return entries.map((entry) => (entry.seconds !== null && pages.has(entry.pattern) ? { ...entry, theme } : entry));
}

export function isrPolicyTable(
  routes: ReadonlyArray<RouteLike>,
  warn: (line: string) => void = (line) => console.error(line),
  // whether middleware.ts guards a page of this pattern. The go front answers
  // a cached copy without asking this process anything - that is the cache's
  // whole point - so a shared copy of a guarded page would be served past the
  // guard. Such a page is never shared: the failure direction is "served
  // fresh", never "served to somebody the guard would have refused"
  guarded: (pattern: string) => boolean = () => false,
  // why a page that opted in may still not be shared, or null: under
  // i18n.ts's localePrefix "never", a page whose language is the request's
  // and which keeps one copy for all of them
  unshared: (route: RouteLike) => string | null = () => null,
): IsrPolicyEntry[] {
  return routes.map((route) => {
    const read = readIsrPolicy(route.module);
    const uncached = (): IsrPolicyEntry => ({
      pattern: route.pattern,
      seconds: null,
      tags: tagsRead(route.module.tags),
    });
    if (typeof read === "string") {
      warn(`${route.pattern}: ${read} - served fresh, never cached`);
      return uncached();
    }
    if (read === null) return uncached();
    const asked = askedFirst(route) && (guarded(route.pattern) || hasGuardExport(route));
    if (!asked && guarded(route.pattern)) {
      warn(
        `${route.pattern}: exports revalidate but middleware.ts guards it - served fresh, never cached, because the go front's cache would serve a copy without running the guard (a guard in api/middleware.go runs before the cache)`,
      );
      return uncached();
    }
    // (2.0) a guard export, the page's or a layout's above it, is a guard like
    // middleware.ts's: a kept copy would be served without it having run
    if (!asked && hasGuardExport(route)) {
      warn(
        `${route.pattern}: exports revalidate but a guard export guards it (the page's, or a layout's above it) - served fresh, never cached, because the go front's cache would serve a copy without running the guard (a guard in api/middleware.go runs before the cache)`,
      );
      return uncached();
    }
    const why = unshared(route);
    if (why) {
      warn(`${route.pattern}: exports revalidate but ${why} - served fresh, never cached`);
      return uncached();
    }
    return {
      pattern: route.pattern,
      seconds: read.seconds,
      tags: read.tags,
      ...(read.languages ? { languages: read.languages } : {}),
      ...(read.query ? { query: read.query } : {}),
      ...(route.anyHost ? { anyHost: true as const } : {}),
      ...(asked ? { guarded: true as const } : {}),
    };
  });
}

// set on a shared render whose suspense onError fired: react completes such
// a render as a 200 serving its fallback, and the front's storability guard
// cannot see that from the bytes. It travels as a header, so the front can
// refuse a degraded document rather than share it (isr.go, unstorable)
export const RENDER_ERRORED_HEADER = "X-Borgo-Render-Errored";

// The cards of the pages, as the render service serves them: which pages have
// one, the policies the go front caches them under, the metas a document
// names its card with, and the answer at /og/<path>.png.
import { errorText, isUndecided } from "./undecided";
import { cardOf, cardOrigin, cardPagePath, cardPath, cardPatterns, CARD_PREFIX, CARD_REVALIDATE, CARD_SIZE, CARD_TYPE, checkCard, isCard, withCardMetas, type Card, type CardContext } from "./card";
import { CardBusy, CardRefused, drawCard } from "./card-render";
import type { I18n } from "./i18n";
import { SET_ORIGIN } from "./metadata-routes";
import { encodePath } from "./metadata-xml";
import { patternsIntersect, type CompiledRedirect } from "./redirects";
import { canonicalPath, matchRoute, routeGuards, trimTrailingSlashes, splitLayoutData, type Head, type HeadContext, type Route, type RouteParamValues } from "./router";
import type { Sitemap } from "./sitemap";

// layout: the index in route.layouts of the layout whose card it is, null for the page's own
type CardRoute = { route: Route; card: Card; origin: string; layout: number | null };

export type CardWiring = {
  routes: readonly Route[];
  i18n?: I18n | null;
  sitemap?: Sitemap | null;
  redirects?: readonly CompiledRedirect[] | null;
  // BORGO_ORIGIN, the origin of last resort; in an app with sites.ts, the
  // origin of the site these cards are drawn for, and the only one
  origin?: string | null;
  // sites.ts: each site draws its own cards, kept apart by host
  perSite?: boolean;
  // why no card is served for a page of this pattern, or null
  routeGuard: (pattern: string) => string | null;
  // whether api/middleware.go covers this page path, decoded
  pathGuard: (path: string) => boolean;
  isPublicFile: (path: string) => boolean;
  publicDirHolds: (dir: string) => boolean;
  warn: (line: string) => void;
};

export type CardRoutes = {
  any: boolean;
  // anyHost: a card is drawn at its page's origin, whatever Host asked -
  // but for an app with sites.ts, where the host names the site
  policies: Array<{ pattern: string; module: { revalidate?: unknown; tags?: unknown }; anyHost: boolean }>;
  // the head of a document, with its card's metas when it has one
  head(route: Route, pathname: string, head: Head, props: Record<string, unknown>, context: Omit<HeadContext, "layouts">, params: RouteParamValues): Head;
  // the page a card address names, or why there is none
  resolve(pathname: string, search: string): { route: Route; params: RouteParamValues; card: Card; layout: number | null; path: string; origin: string } | { missing: string } | null;
};

const contextOf = (props: Record<string, unknown>, context: Omit<HeadContext, "layouts">, params: RouteParamValues): [Record<string, unknown>, CardContext] => {
  const { page, layouts } = splitLayoutData(props);
  return [page, { ...context, layouts, params }];
};

// a layout's card is drawn with that layout's props, as the layout is rendered with them
const cardProps = (layout: number | null, props: Record<string, unknown>, context: Omit<HeadContext, "layouts">, params: RouteParamValues): [Record<string, unknown>, CardContext] => {
  const [page, ctx] = contextOf(props, context, params);
  return [layout === null ? page : (ctx.layouts[layout] ?? {}), ctx];
};

export function cardAlt(card: Card, props: Record<string, unknown>, context: CardContext): string {
  const alt = typeof card.alt === "function" ? card.alt(props, context) : card.alt;
  if (typeof alt !== "string" || alt.trim() === "") throw new Error("alt returned no text");
  return alt;
}

export function cardRoutes(w: CardWiring): CardRoutes {
  const cards = new Map<Route, CardRoute>();
  for (const route of w.routes) {
    const found = cardOf(route);
    if (!found) continue;
    const { card, layout } = found;
    const at = layout === null ? `pages/${route.file}: card` : `the _layout.tsx above pages/${route.file}: card`;
    if (!isCard(card)) throw new Error(`${at} is made with defineCard from "borgo-framework"`);
    checkCard(card, at);
    if (w.perSite && card.origin !== undefined) {
      throw new Error(`${at}: origin - with sites.ts, and with tenants, a card is drawn at the origin of the site or the tenant it is asked for; leave origin out of defineCard`);
    }
    const origin = cardOrigin(card, w.i18n?.origin, w.sitemap?.origin, w.origin);
    if (!origin) throw new Error(`${at}: a card is named by an absolute address - set origin in its defineCard, in i18n.ts or in sitemap.ts, ${SET_ORIGIN}`);
    // (2.0) `export const guard`, on the page or on a layout above it, is a
    // guard like the two the wiring knows of
    const guard = routeGuards(route).length > 0 ? "a guard export covers it" : w.routeGuard(route.pattern);
    if (guard) {
      // a layout's card is a default: the guarded pages under it simply have none
      if (layout === null) w.warn(`pages/${route.file} has a card and ${guard}: no card is served for it, since a card is drawn and cached without running the guard`);
      continue;
    }
    cards.set(route, { route, card, origin, layout });
  }

  if (cards.size) {
    if (w.isPublicFile(cardPath("/")) || w.publicDirHolds(CARD_PREFIX)) {
      throw new Error(`public/og.png or public/og/ holds files, and ${CARD_PREFIX}/ is the address of the cards of the pages - move them`);
    }
    for (const route of w.routes) {
      const head = route.pattern.split("/")[1] ?? "";
      if (route.pattern === `${CARD_PREFIX}.png` || (head === CARD_PREFIX.slice(1) && route.pattern !== CARD_PREFIX)) {
        throw new Error(`pages/${route.file} answers under ${CARD_PREFIX}/, which is the address of the cards of the pages - one address, one answer`);
      }
    }
    for (const redirect of w.redirects ?? []) {
      if (redirect.override) continue;
      if (patternsIntersect(redirect.from, `${CARD_PREFIX}/:rest+`) || patternsIntersect(redirect.from, cardPath("/"))) {
        throw new Error(`redirects.ts sends ${redirect.from} elsewhere, and ${CARD_PREFIX}/ is the address of the cards of the pages - say so with override: true, or drop it`);
      }
    }
  }

  const policies: CardRoutes["policies"] = [];
  for (const { route, card } of cards.values()) {
    const page = route.module as { revalidate?: unknown; tags?: unknown };
    const module = card.revalidate !== undefined
      ? { revalidate: card.revalidate, tags: card.tags }
      : page.revalidate !== undefined
        ? { revalidate: page.revalidate, tags: card.tags ?? page.tags }
        : { revalidate: CARD_REVALIDATE, tags: card.tags };
    for (const pattern of cardPatterns(route.pattern)) policies.push({ pattern, module, anyHost: !w.perSite });
  }

  const decoded = (path: string) => {
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  };
  // said once per page: a card that cannot say what it shows is a document without one
  const warned = new Set<string>();

  return {
    any: cards.size > 0,
    policies,
    head(route, pathname, head, props, context, params) {
      const entry = cards.get(route);
      if (!entry) return head;
      const canonical = canonicalPath(encodePath(pathname));
      const path = canonical.length > 1 ? canonical[0] + trimTrailingSlashes(canonical.slice(1)) : canonical;
      // a middleware.ts rewrite renders this page at another page's address
      if (matchRoute(path, w.routes as Route[])?.route !== route || w.pathGuard(decoded(path))) return head;
      try {
        const [page, ctx] = cardProps(entry.layout, props, context, params);
        return withCardMetas(head, entry.origin + cardPath(path), entry.card.size ?? CARD_SIZE, cardAlt(entry.card, page, ctx));
      } catch (error) {
        if (!warned.has(route.file)) {
          warned.add(route.file);
          w.warn(`pages/${route.file}: its card is named by no document - ${(error as Error).message}`);
        }
        return head;
      }
    },
    resolve(pathname, search) {
      if (!cards.size || (pathname !== cardPath("/") && !pathname.startsWith(`${CARD_PREFIX}/`))) return null;
      // one copy per card: a query would be a new copy, drawn again, for every spelling
      if (search) return { missing: "a card's address has no query" };
      const path = cardPagePath(pathname);
      if (!path) return { missing: "no card is named here" };
      const hit = matchRoute(path, w.routes as Route[]);
      const entry = hit ? cards.get(hit.route) : undefined;
      if (!hit || !entry) return { missing: "the page here has no card" };
      if (w.pathGuard(decoded(path))) return { missing: "api/middleware.go guards the page" };
      return { route: hit.route, params: hit.params, card: entry.card, layout: entry.layout, path, origin: entry.origin };
    },
  };
}

export type CardAnswerWiring = {
  runLoader: (req: Request, route: Route, params: RouteParamValues) => Promise<Record<string, unknown> | Response>;
  contextFor: (req: Request, route: Route, params: RouteParamValues) => Omit<HeadContext, "layouts">;
  root: string;
  publicDir: string;
  warn: (line: string) => void;
  // what the loader's request carries that the front stated: the site of sites.ts
  headers?: Record<string, string>;
};

// a card that failed is not drawn again for a minute: the front caches no 500, and every
// request would run the loader and the drawing again
const FAILURE_MEMORY_MS = 60_000;
const recentFailures = new Map<string, number>();
const remember = (key: string) => {
  recentFailures.delete(key);
  recentFailures.set(key, Date.now());
  if (recentFailures.size > 512) recentFailures.delete(recentFailures.keys().next().value!);
};

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });

// the card at its address, drawn as nobody: the page's loader runs on a
// request of its own, with no cookie, no session and nothing of who asked
export async function answerCard(req: Request, url: URL, cards: CardRoutes, w: CardAnswerWiring): Promise<Response | null> {
  const found = cards.resolve(url.pathname, url.search);
  if (!found) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return text("method not allowed", 405, { Allow: "GET, HEAD" });
  if ("missing" in found) return text(`not found: ${found.missing}`, 404);
  // at the origin, not at the Host this request named: nothing of who asked reaches the loader
  const asked = new Request(found.origin + found.path, w.headers ? { headers: w.headers } : undefined);
  const key = found.origin + found.path + (w.headers?.["X-Borgo-Tenant"]?.split(".")[1] ?? "");
  const failed = recentFailures.get(key);
  if (failed !== undefined && Date.now() - failed < FAILURE_MEMORY_MS) return text("the card was not drawn", 500);
  try {
    const loaded = await w.runLoader(asked, found.route, found.params);
    if (loaded instanceof Response) return text("not found: the page's loader answered this address with no document", 404);
    const [page, context] = cardProps(found.layout, loaded, w.contextFor(asked, found.route, found.params), found.params);
    const png = await drawCard(found.card, page, context, { root: w.root, publicDir: w.publicDir });
    return new Response(png as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": CARD_TYPE } });
  } catch (error) {
    if (error instanceof CardBusy) return text("busy drawing other cards", 503, { "Retry-After": "1" });
    if (isUndecided(error)) return text(errorText(error), 503, { "Retry-After": "1" });
    remember(key);
    w.warn(`pages/${found.route.file}: the card of ${found.path} was not drawn - ${error instanceof CardRefused ? "" : "it threw: "}${(error as Error).message}`);
    return text("the card was not drawn", 500);
  }
}

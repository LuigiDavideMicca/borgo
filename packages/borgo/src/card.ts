// A page's social card: the image a link to the page shows where it is shared,
// drawn from JSX with the page's own props. The render service answers it at
// /og/<the page's path>.png and the go front caches it; every document of the
// page names it in og:image, under an origin the app declared.
import type { ReactElement } from "react";
import type { Font } from "./fonts";
import { readIsrPolicy } from "./isr";
import type { Head, HeadContext, Route, RouteParamValues } from "./router";
import { originRefusal } from "./sitemap";

export type CardContext = HeadContext & { params: RouteParamValues };

export type CardSize = { width: number; height: number };

export type CardDeclaration<P = any> = {
  // the card, as JSX: a subset of html and css, flexbox, drawn by satori
  render: (props: P, context: CardContext) => ReactElement;
  // what the image says, for whoever cannot see it: og:image:alt
  alt: string | ((props: P, context: CardContext) => string);
  // 1200 x 630 when absent
  size?: CardSize;
  // families of fonts.ts the card draws its text in
  fonts?: readonly Font[];
  // https://example.com; i18n.ts's, then sitemap.ts's, when absent
  origin?: string;
  // how long the front keeps a card: the page's when absent, else an hour
  revalidate?: number | "manual";
  tags?: readonly string[];
};

export type Card<P = any> = CardDeclaration<P> & { readonly kind: "borgo-card" };

export const CARD_SIZE: CardSize = { width: 1200, height: 630 };
export const CARD_MAX_SIDE = 4096;
export const CARD_REVALIDATE = 3600;
export const CARD_TYPE = "image/png";
// every card answers under here: /og.png is the root page's, /og/blog/hello.png /blog/hello's
export const CARD_PREFIX = "/og";

export function checkCard(card: unknown, at = "defineCard"): void {
  if (!card || typeof card !== "object") throw new Error(`${at}: pass { render, alt, size?, fonts? }`);
  const c = card as Record<string, unknown>;
  if (typeof c.render !== "function") throw new Error(`${at}: render is a function of the page's props returning the card's JSX`);
  if (typeof c.alt !== "function" && (typeof c.alt !== "string" || c.alt.trim() === "")) {
    throw new Error(`${at}: alt says what the card shows, as a string or a function of the page's props`);
  }
  if (c.size !== undefined) {
    const s = c.size as Record<string, unknown> | null;
    const side = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= CARD_MAX_SIDE;
    if (!s || typeof s !== "object" || !side(s.width) || !side(s.height)) {
      throw new Error(`${at}: size is { width, height }, whole pixels from 1 to ${CARD_MAX_SIDE}`);
    }
  }
  if (c.fonts !== undefined) {
    const ok = Array.isArray(c.fonts) && c.fonts.every((f) => f && typeof f === "object" && (f as Font).declaration && Array.isArray((f as Font).declaration.src));
    if (!ok) throw new Error(`${at}: fonts is a list of families of fonts.ts, [sans]`);
  }
  if (c.origin !== undefined) {
    const why = originRefusal(c.origin);
    if (why) throw new Error(`${at}: origin ${why}`);
  }
  const policy = readIsrPolicy({ revalidate: c.revalidate, tags: c.tags });
  if (typeof policy === "string") throw new Error(`${at}: ${policy}`);
}

export function defineCard<P = Record<string, unknown>>(declaration: CardDeclaration<P>): Card<P> {
  checkCard(declaration);
  return { ...declaration, kind: "borgo-card" };
}

export const isCard = (value: unknown): value is Card =>
  Boolean(value) && typeof value === "object" && (value as { kind?: unknown }).kind === "borgo-card";

// the card's address of a page's path, canonical and percent-encoded as the router writes it
export const cardPath = (pagePath: string): string => (pagePath === "/" ? `${CARD_PREFIX}.png` : `${CARD_PREFIX}${pagePath}.png`);

// the page's path of a card's address, or null when it names no card
export function cardPagePath(pathname: string): string | null {
  if (pathname === `${CARD_PREFIX}.png`) return "/";
  if (!pathname.startsWith(`${CARD_PREFIX}/`) || !pathname.endsWith(".png")) return null;
  const page = pathname.slice(CARD_PREFIX.length, -".png".length);
  // /og/.png and /og/blog/.png name no page, and the router would read them as / and /blog
  if (page === "/" || page.endsWith("/") || page.includes("//")) return null;
  return page;
}

// the patterns of the go front's policy table that a page's cards answer at.
// A param in the last segment holds the .png, as the front matches it
export function cardPatterns(pattern: string): string[] {
  if (pattern === "/") return [`${CARD_PREFIX}.png`];
  const segments = pattern.split("/");
  const last = segments[segments.length - 1]!;
  if (/^:\w+\*$/.test(last)) {
    const bare = segments.slice(0, -1).join("/");
    return [`${CARD_PREFIX}${bare}/${last.slice(0, -1)}+`, cardPath(bare || "/")];
  }
  if (last.startsWith(":")) return [`${CARD_PREFIX}${pattern}`];
  return [cardPath(pattern)];
}

// the page's own card, else the innermost layout's above it
export function cardOf(route: Route): { card: unknown; layout: number | null } | null {
  const own = (route.module as { card?: unknown }).card;
  if (own !== undefined) return { card: own, layout: null };
  for (let i = route.layouts.length - 1; i >= 0; i--) {
    const card = (route.layouts[i] as { card?: unknown } | undefined)?.card;
    if (card !== undefined) return { card, layout: i };
  }
  return null;
}

export function cardOrigin(card: Card, ...declared: Array<string | undefined | null>): string | null {
  const origin = [card.origin, ...declared].find((o) => typeof o === "string" && o !== "");
  return origin ? origin.replace(/\/+$/, "") : null;
}

// the metas a document names its card with. The page's own og:image wins, whole
const OWN = new Set(["og:image", "og:image:url", "og:image:secure_url"]);

export function withCardMetas(head: Head, url: string, size: CardSize, alt: string): Head {
  const meta = head.meta ?? [];
  const named = (key: string) => meta.some((m) => String(m.property ?? m.name ?? "").toLowerCase() === key);
  if (meta.some((m) => OWN.has(String(m.property ?? "").toLowerCase()))) return head;
  const card: Array<Record<string, string>> = [
    { property: "og:image", content: url },
    { property: "og:image:type", content: CARD_TYPE },
    { property: "og:image:width", content: String(size.width) },
    { property: "og:image:height", content: String(size.height) },
    { property: "og:image:alt", content: alt },
  ];
  if (!named("twitter:card")) card.push({ name: "twitter:card", content: "summary_large_image" });
  if (!named("twitter:image")) card.push({ name: "twitter:image", content: url }, { name: "twitter:image:alt", content: alt });
  return { ...head, meta: [...meta, ...card] };
}

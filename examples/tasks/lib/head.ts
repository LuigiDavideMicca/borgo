import type { Head, HeadContext } from "borgo-framework";
import { i18n } from "@/i18n";

// What every page's head owes a crawler and a shared link, beside its title:
// a canonical address, under the origin i18n.ts declares and never the Host
// a request carried; a title and a picture for the link's preview; and its
// language, on a site whose other pages name theirs. `borgo check --strict`
// holds every page of the example to it.
const ORIGIN = i18n.origin ?? "";

// the picture of a page that draws no card of its own: public/preview.png
const preview = [{ property: "og:image", content: `${ORIGIN}/preview.png` }];

type Extra = Pick<Head, "meta" | "links" | "lang"> & {
  // the page, or a layout over it, exports a card: borgo names it in og:image
  card?: boolean;
};

// a page outside pages/[lang]/: written in English, at one address
export function pageHead(title: string, path: string, extra: Extra = {}): Head {
  const address = ORIGIN + path;
  return {
    title,
    ...(extra.lang ? { lang: extra.lang } : {}),
    meta: [...(extra.meta ?? []), { property: "og:title", content: title }, ...(extra.card ? [] : preview)],
    links: [
      ...(extra.links ?? []),
      { rel: "canonical", href: address },
      { rel: "alternate", hreflang: extra.lang ?? "en", href: address },
    ],
  };
}

// a page under pages/[lang]/: its address is its language's among the
// alternates, and the hreflang links are borgo's - or the page's own, when
// it is not written in every language
export function localizedHead(title: string, { lang, alternates }: HeadContext, extra: Extra = {}): Head {
  const path = alternates?.[lang ?? ""];
  return {
    title,
    meta: [...(extra.meta ?? []), { property: "og:title", content: title }, ...(extra.card ? [] : preview)],
    links: [...(extra.links ?? []), ...(path ? [{ rel: "canonical", href: ORIGIN + path }] : [])],
  };
}

# A site in several languages

Three languages, the addresses translated, a visitor sent to theirs, and nothing found under a language answered in it. The mechanisms are on their own page, [a site in several languages](i18n.md); this is the shape of a site built with them, and it is the shape of [luigimicca.com](https://luigimicca.com) moved from next-intl.

**The languages and the addresses** are `i18n.ts`, and next-intl's `pathnames` go into it as they are:

```ts no-check
// i18n.ts
import { defineI18n } from "borgo-framework";

export const i18n = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  origin: "https://example.com",
  pathnames: {
    "/": "/",
    "/services": { en: "/services", es: "/servicios", it: "/servizi" },
    "/work/[slug]": { en: "/work/[slug]", es: "/proyectos/[slug]", it: "/progetti/[slug]" },
    "/blog/[slug]": "/blog/[slug]",
  },
});
```

**The messages** move as they are: `messages/en.json`, `messages/es.json` and `messages/it.json` are read by `useT()`, `getTranslations({ namespace })` in a page is the loader's `t` or `head`'s, `t.rich` and `t.raw` are there under the same names, and the parity test becomes `borgo i18n check` in CI.

**The pages** move from `app/[locale]/` to `pages/[lang]/`, one file per page as before: `app/[locale]/services/page.tsx` is `pages/[lang]/services/index.tsx`, `app/[locale]/work/[slug]/page.tsx` is `pages/[lang]/work/[slug].tsx`, and the layout of `app/[locale]/layout.tsx` is `pages/[lang]/_layout.tsx`. `generateStaticParams` is `prerenderPaths`, asked once per language with `lang` in its context, for a static export; for a server, `revalidate = "manual"` keeps one shared copy per address.

**Nothing found under a language** is a catch-all that answers nothing, so the visitor gets `_404.tsx` in that language - the language of an address's first segment is the 404's:

```tsx
// pages/[lang]/[...rest].tsx
import { notFound } from "borgo-framework";

export const hydrate = false;

export async function loader() {
  return notFound();
}

export default function Unknown() {
  return null;
}
```

**The visitor's language** for an address without one - `/` above all - is, from 1.4, two lines of `i18n.ts`: `cookie: "NEXT_LOCALE"` and `detect: { countries: { IT: "it", SM: "it", VA: "it" } }`, which send `/`, `/about` and every other address with no language to the same page in the language of the switcher's cookie, then of the country, then of the browser, then the default ([an address with no language in it](i18n.md#an-address-with-no-language-in-it), and the whole move in [porting a Next.js site](porting-from-nextjs.md)). By hand, it is a `middleware.ts` that runs on those addresses only, so that every page under a language stays cacheable:

```ts
// middleware.ts
import { redirect, type PageMiddleware } from "borgo-framework";
import { i18n } from "@/i18n";

type Language = (typeof i18n.languages)[number];
const known = (tag: string | undefined): tag is Language => (i18n.languages as readonly string[]).includes(tag ?? "");
const byCountry: Record<string, Language> = { IT: "it", SM: "it", VA: "it" };

export const matcher = ["/"];

export const middleware: PageMiddleware = (request, { country = "" }) => {
  const chosen = /(?:^|;\s*)lang=([a-z-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
  const browser = (request.headers.get("accept-language") ?? "").slice(0, 2).toLowerCase();
  const lang = known(chosen) ? chosen : (byCountry[country] ?? (known(browser) ? browser : i18n.defaultLanguage));
  return redirect(i18n.href(lang, "/"), 307);
};
```

`country` is [the visitor's country](middleware-and-authorization.md#the-visitors-country) as the Go front decided it, the same on any host: from the header of the CDN in front when the request came through a proxy you trust - `BORGO_COUNTRY_HEADER=CF-IPCountry` behind Cloudflare - and from a GeoIP file on the machine when there is no CDN, or when it did not say - `BORGO_GEOIP_DB`, a [DB-IP Lite](middleware-and-authorization.md#a-geoip-database) file a cron job renews each month. Configure neither and it is `""`, and the browser decides. Never read the CDN's header from `request` yourself: a client that reaches the server around the CDN writes it too, and the front believes it only from a proxy `BORGO_TRUSTED_PROXIES` names.

`307`, not `308`: the answer depends on who asks, and a permanent redirect is kept by the browser for good. A `Set-Cookie` the language switcher writes when a visitor picks a language is what makes the first line ever match.

**The head** needs nothing for the languages: every page under `pages/[lang]/` gets its `hreflang` alternates and its `x-default`, and `<html lang>`. A page that exists in fewer languages - an article not translated - writes its own alternates and the automatic ones step aside. The canonical address is the page's to write, from the same table:

```tsx
import type { Head, HeadContext } from "borgo-framework";
import { i18n } from "@/i18n";

export const head = (props: { title: string }, { lang }: HeadContext): Head => ({
  title: props.title,
  links: [{ rel: "canonical", href: i18n.origin + i18n.href(i18n.languages.find((l) => l === lang) ?? i18n.defaultLanguage, "/about") }],
});
```

**An app, not a site.** next-intl's setup "without i18n routing" - no `[locale]` segment, the language read in `i18n/request.ts` from a cookie or the user's settings - is `localePrefix: "never"` in `i18n.ts`, and [its own section](i18n.md#an-app-without-a-language-in-its-addresses). The pages stay where they are, out of `pages/[lang]/`; `cookie: "NEXT_LOCALE"` keeps the choice visitors already made, under next-intl's name for it; what `getRequestConfig` read from the session is a line of `api/middleware.go` calling `borgo.SetLanguage`; and the messages, `useT()` and `borgo i18n check` move as above.

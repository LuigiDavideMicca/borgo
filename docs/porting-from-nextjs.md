# Porting a Next.js site

A recipe for one kind of app: a public site in several languages built on Next.js's App Router with next-intl - pages rendered ahead of time, a Markdown blog, social cards, a contact form, a booking embed, a sitemap and feeds - moved to borgo. It is written against luigimicca.com (Next 16.4, next-intl, Tailwind v4), feature by feature: what the Next site uses, what borgo has in its place, and what changes on the way. New in 1.4.

## The pages themselves

An App Router page moves nearly as it is, in an app with [Intarsio](intarsio.md): `create-borgo` asks for it. A server component stays one, a file with `"use client"` stays one, and what changes is where the data comes from:

```tsx no-check
// app/tasks/page.tsx, in Next.js
import { db } from "@/lib/db";
import { Filter } from "./filter"; // begins with "use client"

export const metadata = { title: "Tasks" };

export default async function Page() {
  const tasks = await db.task.findMany();
  return <Filter><ul>{tasks.map((t) => <li key={t.id}>{t.title}</li>)}</ul></Filter>;
}
```

```tsx no-check
// pages/tasks.tsx, in borgo
import { useApi } from "borgo-framework";
import { Filter } from "@/components/filter"; // begins with "use client"

export const hydrate = false; // says that this is a server page
export const head = { title: "Tasks" };

async function Tasks() {
  const api = useApi();
  const tasks = (await api("GET /api/tasks")).tasks ?? [];
  return <Filter><ul>{tasks.map((t) => <li key={t.id}>{t.title}</li>)}</ul></Filter>;
}

export default () => <Tasks />;
```

The query goes into a Go handler, `GET /api/tasks`, and its types come back by themselves; or into a [route in TypeScript](typed-bridge.md#routes-in-typescript) where it needs an npm package.

| Next.js | borgo | What changes |
| --- | --- | --- |
| `async` server components | the same, on a page with `export const hydrate = false` | A page without that line hydrates whole. Hooks before the first `await` |
| `"use client"` | the same | A component may add [`export const hydrate = "visible"`](client-navigation.md#react-only-when-a-component-is-near), and React waits until it is near |
| `"use server"`, Server Actions | a page's [`action`](pages-and-routing.md#form-actions), and [`useMutation`](mutations.md) from a client component | A change goes to an address you wrote |
| `params`, `searchParams` | a [loader](pages-and-routing.md#loaders) hands them to the page: `({ params }) => ({ id: params.id })` | A page is given what its loader returns, and nothing else |
| `notFound()`, `redirect()` in a component | returned from the loader, or from a [`guard`](middleware-and-authorization.md#guards-export-const-guard) | A component cannot answer for the page |
| `loading.tsx`, `<Suspense>` | [`<Suspense>`](pages-and-routing.md#streaming-ssr) | It works, and such a page is drawn by `react-dom/server` and not by Intarsio |
| `"use cache"`, `cacheTag`, `revalidateTag` | [`keep`](kept-components.md) for a component, `revalidate` and `tags` for a page, `borgo.RevalidateTag` in Go | A component that reads the visitor's session is never kept by mistake |
| Partial Prerendering | a kept page with a [`live`](kept-components.md#live-a-part-of-a-kept-page-that-is-each-visitors) part | |
| `<Link>`, `useRouter()` | `<a>`, `navigate()` | Between server pages, a document each time unless [`"navigation": true`](client-navigation.md#going-between-server-pages-without-a-document) |
| `cookies()`, `headers()` | the loader's `request`, or `session` in a `live` part | |

## The site's features

| Next.js, as the site uses it | borgo | What changes |
| --- | --- | --- |
| `app/[locale]/…/page.tsx`, `generateStaticParams` | `pages/[lang]/…` and [`revalidate`](pages-and-routing.md#cached-pages) - or `prerenderPaths` for [`borgo export`](deploy.md#static-export) | A page is rendered on its first request and kept by the front; no build step renders every page |
| next-intl's `defineRouting`: `locales`, `defaultLocale`, `localePrefix: 'always'`, `pathnames` | [`i18n.ts`](i18n.md): `languages`, `defaultLanguage`, `pathnames` in the same shape | The `pathnames` object moves as it is |
| `proxy.ts`: the switcher's cookie, then the country (`CF-IPCountry`), then `en`, for every address without a language | `i18n.ts`'s [`detect`](i18n.md#an-address-with-no-language-in-it): `cookie: "NEXT_LOCALE"`, `detect: { order: ["cookie", "country"], countries: { IT: "it", … } }` | `proxy.ts` goes. `/about` goes to `/it/chi-sono`, the translated address, where the proxy sent it to `/it/about` for next-intl to redirect again |
| `localeDetection: false`, `localeCookie: false` | `detect` reads the cookie and never writes it | The switcher keeps writing `NEXT_LOCALE`; nothing else does |
| `alternateLinks: false`, `hreflang` per page in `generateMetadata` | the [alternates](i18n.md#the-alternates) every page of `pages/[lang]/` gets, `x-default` the address with no language under `detect`, as next-intl writes it | A post in fewer languages writes its own alternates in `head`, and the automatic ones step aside |
| `getTranslations`, `useTranslations`, `messages/*.json` | [`useT()`](i18n.md#messages), `t` in the loader's and `head`'s context; the files move as they are | `borgo i18n check` in CI compares them |
| `redirects()` in `next.config.ts`, computed from `content/blog` | [`redirects.ts`](pages-and-routing.md#redirects), run at build from the app root | An untranslated post's address in a language it lacks is a line each, `override: true`, as [the recipe](recipe-moving-addresses.md) has it |
| `headers()`: HSTS, `nosniff`, `X-Frame-Options`, a CSP with `'unsafe-inline'` because of Next's inline scripts | borgo's [headers](security.md#security-headers) and a [nonce on every script](security.md#content-security-policy), by default | `'unsafe-inline'` goes from `script-src`. HSTS is `SESSION_SECURE`, or the reverse proxy's |
| Cal.com's booking embed: a queue shim that writes `embed.js` into the head, an iframe of `cal.eu` | the contact page's [`csp`](security.md#a-pages-own-sources): `script-src https://app.cal.com`, `frame-src https://cal.eu https://app.eu.cal.com` | Each host written out: `*.cal.com` is refused. No `'strict-dynamic'` - the embed loads by its origin |
| `opengraph-image.tsx` per page, `lib/og-fonts.ts` | a page's [`card`](social-cards.md), drawn from JSX with the page's props; card fonts in [`fonts.ts`](fonts.md#the-files-of-a-card) | The address moves - [below](#the-card-addresses) |
| `app/[locale]/blog/rss.xml/route.ts` | [`feeds.ts`](sitemaps-and-feeds.md#feeds), `/[lang]/blog/rss.xml`, one per language | The address can stay the same |
| `app/sitemap.ts`, `app/robots.ts` | [`sitemap.ts`](sitemaps-and-feeds.md#the-sitemap), [`robots.ts`](sitemaps-and-feeds.md#robotstxt) | A page of `pages/[lang]/` is listed once per language with its alternates, with no line written for it |
| `lib/blog.ts`: `gray-matter` and `marked`, topics, pages of the archive, a table of contents | [`content.ts`](content.md): collections, frontmatter checked by a schema, the table of contents, highlighted code, images in sizes | Topics and pages of the archive are a filter of the collection, in the page - [the recipe](recipe-next-blog.md) |
| `scripts/indexnow.mjs` | [`borgo indexnow`](sitemaps-and-feeds.md#indexnow) | The script goes |
| `app/api/contact/route.ts`: Resend, a rate limit in memory, a honeypot | a Go route: `borgo.Bind`, `borgo.Limit`, the mail sent from the handler - [the recipe](recipe-contact-form.md) | The recipe queues the mail on Postgres; a site without a database sends it from the handler |
| `@vercel/analytics` | a visit counter by its script - `index.html`, or one site's [`analytics`](sites.md#analytics-per-site) - and [the access log](recipe-counting-visits.md) | |
| `JsonLd`: `<script type="application/ld+json">` through `dangerouslySetInnerHTML` | the same component, in the body | A data block is not run, and no policy applies to it |
| `next/font` | [`fonts.ts`](fonts.md), `borgo font add` | A fallback face fitted to each font |
| `next/image` | [`images/`](images.md) and `<Image>` - [the recipe](recipe-next-image.md) | Every image is made at build |
| `remotePatterns` | [`runtime.remote`](images.md#a-picture-from-another-site) of `images.ts` | The same idea, by a list: `<Image src="https://…">` is fetched and resized by `/_image`. No `dangerouslyAllowSVG`, no `dangerouslyAllowLocalIP`: an SVG and a private address are never fetched |
| `ThemeProvider`, `ThemeToggle` | [`theme.ts`](theme.md), `useTheme()`, `<ThemeToggle />` | No script in the head; the toggle works without JavaScript |
| `global-error.tsx`, `[locale]/not-found.tsx`, `[locale]/[...rest]` | `_500.tsx`, `_404.tsx`, `pages/[lang]/[...rest].tsx` returning `notFound()` | `_404.tsx` takes its language from the first segment |
| Tailwind v4 through PostCSS | `create-borgo --tailwind` when the app is made, or `@import "tailwindcss";` first in `style.css` - [dev experience](dev-experience.md) | |
| a clock that renders the time | `useHydrated()` | The server's time is not the visitor's |
| Vitest and Testing Library | [`borgo-framework/testing`](testing.md) for loaders and actions; components stay plain React tests | |

## Languages: proxy.ts becomes four lines

```ts
// i18n.ts
import { defineI18n } from "borgo-framework";

export const i18n = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  origin: "https://luigimicca.com",
  // the switcher's cookie, as next-intl named it: kept, so a choice made on
  // the Next site is still read after the move
  cookie: "NEXT_LOCALE",
  detect: {
    order: ["cookie", "country"],
    countries: { ES: "es", MX: "es", AR: "es", CO: "es", CL: "es", PE: "es", IT: "it", SM: "it", VA: "it" },
  },
  pathnames: {
    "/services": { es: "/servicios", it: "/servizi" },
    "/about": { es: "/sobre-mi", it: "/chi-sono" },
    "/work/[slug]": { es: "/proyectos/[slug]", it: "/progetti/[slug]" },
  },
});
```

The order is the proxy's: the cookie, then the country, then the default; add `"accept-language"` before the default to read the browser too. The country is the front's - `BORGO_COUNTRY_HEADER=CF-IPCountry` behind Cloudflare, with the proxy in `BORGO_TRUSTED_PROXIES`, or a GeoIP file. `app/page.tsx`, the root page, goes: `/` is an address with no language, and `detect` answers it.

## The card addresses

Next serves a page's card at the page's address plus `/opengraph-image`, often with a hash in the query; borgo serves it at `/og/<address>.png`, with none. Two things move:

- **The scripts that build a card's address** - `scripts/linkedin-image.mjs`, `scripts/bluesky-post.mjs` - write `/og/en/blog/slug.png`, or read `og:image` from the page, which is the card's address on both sides.
- **The addresses LinkedIn, Bluesky and X already hold** are sent on by `redirects.ts`, without their query:

  ```ts
  // redirects.ts
  import { defineRedirects } from "borgo-framework";

  export const redirects = defineRedirects([
    { from: "/opengraph-image", to: "/og/en.png", status: 301, keepQuery: false },
    { from: "/[lang]/opengraph-image", to: "/og/[lang].png", status: 301, keepQuery: false, override: true },
    { from: "/[lang]/[section]/[slug]/opengraph-image", to: "/og/[lang]/[section]/[slug].png", status: 301, keepQuery: false, override: true },
  ]);
  ```

  `override: true` because `pages/[lang]/[...rest].tsx` is a page at every address under a language, these included.

## Checking it

`e2e/fixtures/i18n-detect` is this site in small, and `e2e/i18n-detect.e2e.ts` checks the move: an address without a language for a visitor with a cookie, a country and a browser, for a crawler with none - one hop, never a loop -, the alternates, the switcher's cookie, the old card addresses, and the Cal.com embed under the nonce-only policy with no violation reported.

## What does not move

- **Speed Insights** - the Core Web Vitals of real visitors - is, since 1.4, `BORGO_VITALS`.
- **React's own protocol.** There is no Flight: a library that needs it, or `"use server"`, does not work. [Why](why.md#why-an-engine-of-its-own).
- **`@view-transition { navigation: auto }`** in the stylesheet works between documents, which is how a visitor goes between server pages by default. With `"navigation": true`, and between pages that hydrate, ask for [`viewTransition`](client-navigation.md#view-transitions) as well.
- **The Vercel platform**: preview deployments, the edge network, its firewall. borgo is [deployed](deploy.md) where you run it, [behind a CDN](cdn.md) if you want one.

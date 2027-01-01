# Light and dark: theme.ts

What this covers: a site painted light, dark or as the visitor's system says, chosen by the visitor and right from the first byte - no script in the head, no flash of the wrong colours, with JavaScript off too. `theme.ts`, the `borgo_theme` cookie, `useTheme()` and `<ThemeToggle />`, what a cached page does with them, a theme of the app's own that follows the hour, further axes such as density, a choice kept on an account, and the limits. New in 1.4.

## Why it is built in

Every site built on borgo so far wrote this by hand, and most wrote it the usual way: a small script in the `<head>` that reads `localStorage` and sets an attribute on `<html>` before the first paint. It works, and it costs three things. The script blocks the first paint while it runs. It needs a nonce or a hash to pass the [Content-Security-Policy](security.md), or it is a file of `public/` that the browser asks for before it shows anything. And the server never knows the theme, so what it renders - an icon, the state of a toggle - is wrong for half the visitors until the page hydrates.

The other way is to keep the choice in a cookie and read it on the server. The document then leaves already saying which theme it is in, and a page that ships no JavaScript is painted right as well. This is the way borgo builds in.

## The file

```ts
// theme.ts, at the root of the app
import { defineTheme } from "borgo-framework";

export const theme = defineTheme({ default: "system" });
```

With `theme.ts` in place, every document the app renders is told the visitor's theme on its `<html>`:

```html
<html lang="en" data-theme="dark" style="color-scheme:dark">
```

- **`data-theme`** is `light`, `dark` or `system`: what the visitor chose, or `default` when they never chose. `default` is `"system"` when absent. The other options, [`migrateFrom` and `sync`](#a-choice-kept-before-themets-and-other-tabs), [`themes`](#a-theme-that-follows-the-hour) and [`axes`](#density-contrast-and-other-axes), are off unless set.
- **`color-scheme`** is `light`, `dark`, or `light dark` for `system`: what the browser draws its own parts in - form controls, scrollbars, the page behind the content - and what the CSS function `light-dark()` picks from.

The choice lives in one cookie, `borgo_theme`, holding one of the three words, kept for a year, `Path=/` and `SameSite=Lax`, and not `HttpOnly`, since the page writes it too. It is `Secure` when the server sets it under [`SESSION_SECURE`](auth-and-sessions.md), as `borgo_csrf` is, and when the page sets it over https. A value that is none of the three is the default.

## The stylesheet

With `color-scheme` set on `<html>`, `light-dark()` does the work, `system` included - the browser answers it from `prefers-color-scheme`:

```scss
:root {
  --paper: light-dark(#fbf6ec, #14161c);
  --ink: light-dark(#2b2420, #ece6dc);
}

body {
  background: var(--paper);
  color: var(--ink);
}
```

A stylesheet that needs more than colours - an image swapped, a shadow taken away - reads the attribute, and the media query for `system`:

```scss
:root[data-theme="dark"] .hero {
  background-image: url("/night.svg");
}

@media (prefers-color-scheme: dark) {
  :root[data-theme="system"] .hero {
    background-image: url("/night.svg");
  }
}
```

The `color-scheme` is written as a `style` attribute, which the default policy allows (`style-src 'self' 'unsafe-inline'`). A policy without `'unsafe-inline'` for styles drops the attribute: the stylesheet then says it itself, `:root[data-theme="dark"] { color-scheme: dark }` and the same for the other two. A `style` the shell's own `<html>` carries is kept, after the one borgo writes, so the app's word wins.

## Changing it

`<ThemeToggle />` is three buttons, Light, Dark and System, the one in use marked `aria-pressed="true"`. It is a form: on a page that ships no JavaScript a button posts it to `/_theme`, which sets the cookie and sends the visitor back to the page they were on, now in that theme. Drawn as it is in a [server page](pages-and-routing.md#server-pages) or its layout, that is all it is, and it costs no code:

```tsx no-check
// pages/_layout.tsx
import { ThemeToggle } from "borgo-framework";

<ThemeToggle />
```

In a client component the same buttons repaint the page at once and post nothing:

```tsx
// components/theme-toggle.tsx
"use client";

import { ThemeToggle as Buttons } from "borgo-framework";

export function ThemeToggle() {
  return <Buttons labels={{ system: "Auto" }} />;
}
```

React comes with it, [about 66 kB](client-navigation.md#use-client-in-a-server-page) as it is sent. Where the toggle is the only live piece of most pages, the form alone may be the better one: it works in every browser, at the price of loading the page again.

So it is on a page that hydrates whole, and in an [island](client-navigation.md#islands), `<Island name="ThemeToggle" />` with the component as the default export of `islands/ThemeToggle.tsx`: how an app without Intarsio does it.

Its props, all optional: `labels`, the words on the buttons, English when absent; `label`, the accessible name of the group, `"Theme"`; `className`; and `back`, the path the form sends a visitor without JavaScript back to - the page they posted from, read from its `Referer`, when absent, and `/` when that is unknown or another site's.

For a control of your own, `useTheme()` gives the theme and the setter, on the server and in the browser. The setter needs the browser, so the component is a client one:

```tsx
"use client";

import { useTheme } from "borgo-framework";

export function Switch() {
  const { theme, setTheme } = useTheme();
  return (
    <button type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
      {theme === "dark" ? "Light" : "Dark"}
    </button>
  );
}
```

Call it at the top of the component, never in a callback: `batch.then(() => useTheme())` is run by whoever settles the batch, and in another visitor's page it answers with that visitor's theme.

`useTheme()` also says `resolved`, new in 1.6: `"light"` or `"dark"`, what the theme is drawn in now, `system` answered by the visitor's system. The server cannot know that, so for `system` it is `undefined` on the server and while the page hydrates, and is the word right after.

`setTheme(null)`, new in 1.6, takes the choice back: the cookie is removed and the page is painted in the default.

`setTheme` is also exported on its own, for code outside a component. It writes the cookie, sets `data-theme` and `color-scheme` on `<html>`, and every `useTheme()` on the page renders again. On the server `useTheme()` reads the theme the document was rendered in; in the browser it reads `<html>`, which the server wrote, so hydration sees the same word on both sides. In an app without `theme.ts` it throws, saying so, and a page that draws it answers `500`: `borgo dev`, `borgo build` and `borgo check` name each file that calls it.

A server component reads the theme with the same hook, to draw one thing or another, and none of it is sent:

```tsx
import { useTheme } from "borgo-framework";

export function Chart() {
  const { theme } = useTheme();
  return <img src={theme === "dark" ? "/chart-dark.svg" : "/chart-light.svg"} alt="Visits by month" />;
}
```

What it drew stays when a client component changes the theme: the page is not asked for again. Where both can happen, let the stylesheet choose.

A loader is told it too, as `theme` in its context - `undefined` in an app without `theme.ts`.

Mind `system`: the server cannot know what the visitor's system says, so a component or a loader that picks an image for `system` picks one for both, and the stylesheet chooses.

## A choice kept on an account

A site whose visitors sign in often keeps the theme with their other settings, so that every device is painted the same. `borgo.SetTheme`, new in 1.6, says it in [`api/middleware.go`](middleware-and-authorization.md), as [`borgo.SetLanguage`](i18n.md#an-app-without-a-language-in-its-addresses) says the language:

```go
// api/middleware.go
type Settings struct {
	Theme string `json:"theme"`
}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s, ok := borgo.GetSession[Settings](r); ok {
			r = borgo.SetTheme(r, s.Theme)
		}
		next.ServeHTTP(w, r)
	})
}
```

- **It comes before the cookie**, and replaces it: the page is painted in the account's theme from its first byte, on a browser that never chose or chose otherwise, its loaders read that theme, and the answer sets `borgo_theme`, so the browser is still right after the visitor signs out.
- **A cached page** is served from the copy in that theme. The cookie goes on that visitor's answer alone, never into the copy, and on no answer a cache further out may keep.
- **A word `theme.ts` does not have is ignored**, `""` too, and the cookie decides. In an app without `theme.ts` the call does nothing; so it does for `/api`, for a file and for `/_theme`.
- **Save a choice on the account when it is made.** The account's word wins on the next page, so a toggle that only calls `setTheme` is undone there.

A client navigation reads the cookie again once the new page is on screen, so somebody who signed in through a form of the app is repainted without a reload.

## A theme that follows the hour

New in 1.6. `themes` adds themes of the app's own to the three. Each says between which two hours of the visitor's clock it is dark; it is light the rest of the day:

```ts
// theme.ts
import { defineTheme } from "borgo-framework";

export const theme = defineTheme({
  default: "hour",
  // dark from 20:00 to 5:00; 20.5 is half past eight
  themes: { hour: { dark: [20, 5] } },
});
```

`"hour"` is then a theme like the others: a value of the cookie, a word for `setTheme` and `SetTheme`, a button of `<ThemeToggle />` (named by `labels.hour`), a copy of a cached page. The build writes its name into `.borgo/page-routes.d.ts`, so `Theme` knows it.

The server does not know the visitor's hour, so in such an app - and in no other - every page carries a script of about 540 bytes in its head, under the page's nonce. It runs before the first paint, again every 30 seconds, and when the tab is looked at again. On `<html>` it writes:

- **`data-resolved`**, `light` or `dark`, whatever the theme is, `system` included: one attribute for a stylesheet to read.
- **`color-scheme`**, `light` or `dark`, for a theme of the app's own, so `light-dark()` needs nothing more.

```html
<html data-theme="hour" data-resolved="dark" style="color-scheme:dark">
```

Without JavaScript the page keeps what the server wrote, `color-scheme: light dark` and no `data-resolved`: the visitor's system decides. The same happens under a [`BORGO_CSP`](security.md) that allows neither the nonce nor inline scripts. A stylesheet that reads the attribute covers both:

```scss
:root[data-resolved="dark"] .hero {
  background-image: url("/night.svg");
}

@media (prefers-color-scheme: dark) {
  :root:not([data-resolved]) .hero {
    background-image: url("/night.svg");
  }
}
```

A name is lower case letters, digits and hyphens, 32 at most. The build refuses another, and hours that are not two different ones from 0 up to 24.

## Density, contrast and other axes

New in 1.6. `axes` names other choices that must be on the page before it is drawn, each a list of values with the default first:

```ts
// theme.ts
import { defineTheme } from "borgo-framework";

export const theme = defineTheme({
  axes: { density: ["comfortable", "compact"], contrast: ["system", "more"] },
});
```

Each is an attribute of `<html>`, `data-density="compact"`, written by the server from a cookie of its own, `borgo_theme_density`: no script, and right without JavaScript. `setTheme({ density: "compact" })` chooses one, `setTheme({ density: null })` goes back to its default, and `useTheme().axes.density` reads it. On the server it is `borgo.SetTheme(r, s.Theme, "density=compact")`. `sync` tells the other tabs of these too.

**What they cost a cached page.** One copy is kept for each combination visitors use: four themes, two densities and two contrasts are up to 16 copies of a page, times its languages, in a cache of 512. The build refuses a `theme.ts` whose combinations are more than 32. Declare as an axis what changes the first paint, and keep the rest in the page.

## A choice kept before theme.ts, and other tabs

Two options, new in 1.4.1 and off unless set:

```ts
// theme.ts
import { defineTheme } from "borgo-framework";

export const theme = defineTheme({
  default: "system",
  // the localStorage key the site's old toggle kept the choice in
  migrateFrom: "my-site:theme",
  // a choice made in one tab repaints the others
  sync: true,
});
```

**`migrateFrom`** is for a site that had a toggle before it had `theme.ts`, and kept the choice in `localStorage`, where the server never reads. A visitor who chose dark then would be painted in the default until they chose again. With `migrateFrom`, the first page that loads borgo's script - a page that hydrates, or one with a client component or an island - reads that one entry: if it holds `light`, `dark` or `system`, as the word itself or as JSON writes a string (`"dark"`, the way a state library keeps it), and the visitor has no `borgo_theme` cookie yet, the word becomes the cookie and the page is repainted in it; the entry is then removed, cookie or not, so it happens once. Hydration reads the word the server rendered and then moves to the choice, without a mismatch. An entry that holds anything else is not read as a theme and is left where it is, and no other key is touched. That one first page is painted in the default until the script runs - the flash the old script-in-the-head site did not have, once per visitor - and every page after it is right from the first byte. A `hydrate = false` page without an island loads no script, and the carrying waits for a page that does. Take the option out when the old visitors have come back: it costs one read of `localStorage` per page load.

**`sync`** repaints a visitor's other tabs of the site when they choose in one: `setTheme`, and so `<ThemeToggle />`, says the choice on a [`BroadcastChannel`](https://developer.mozilla.org/docs/Web/API/BroadcastChannel) named `borgo_theme`, which only documents of the same origin can open, and a tab that hears a choice `theme.ts` has paints it and tells its `useTheme()`s; anything else on the channel is ignored. Nothing is sent to the server. Like `migrateFrom` it lives in borgo's script: a tab showing a page without one changes when it next loads a page, as every tab does without `sync`, since the cookie is the same for all of them. A browser without `BroadcastChannel` does the same.

Both are settings the browser acts on, so the build writes them into the scripts it generates.

## The form post

`POST /_theme` is answered by the render service ahead of `middleware.ts` and every page, in an app with `theme.ts` only. It takes a form of `theme` - `light`, `dark`, `system` or a theme of the app's own - and an optional `back`, at most 4 kB, and answers `303` to the page with the cookie set. Refused, with no cookie: a theme that is none of them (`400`), a bigger body (`413`), a post another site's page made, by the browser's own word (`Sec-Fetch-Site`, or the `Origin` against the host asked: `403`), and any other method (`405`). `back` and the `Referer` are taken only as a path of this site: `//evil.example`, `/\evil.example`, another origin and a control character are no path, and the answer goes to `/`.

**A reserved path.** With `theme.ts`, `/_theme` is borgo's: the build refuses a page that answers there exactly (`pages/_theme/index.tsx` - a file starting with `_` is no page, a folder is), a redirect from it, and a file `public/_theme`. A `[slug]` page steps aside for it, as for a file.

**Not behind `middleware.ts`, on purpose.** The post is answered before `middleware.ts` runs: it sets one of three words in a cookie of the visitor's own and reads nothing of the app, so a page guard has nothing to guard there, and a guard that sent a visitor to `/login` would break the toggle on every public page. `api/middleware.go` still stands in front of it, as in front of every request the front passes to the render service its `Matcher` covers: a rate limit or a block list there reaches it.

It needs no CSRF token. The worst a forged post could do is change a visitor's colours, the browser's word already refuses another site's post, and a token would make every page that draws the toggle unshareable by the page cache - a page holding a `<CsrfField />` is [never cached](pages-and-routing.md#cached-pages).

## Cached pages

A page with `revalidate` is one copy the go front serves to everybody, rendered as nobody: no cookie reaches it. Painted in the default, it would be wrong for every visitor who chose otherwise - the very flash this exists to remove. So in an app with `theme.ts` the front keeps up to three copies of each page, one per theme - more with [`themes`](#a-theme-that-follows-the-hour) and [`axes`](#density-contrast-and-other-axes) - and serves each visitor the one their `borgo_theme` cookie names:

- The copy of a visitor without the cookie, or with a value that is none of the three, or with the default itself, is the default's, under the page's own key. On most sites that is nearly every visitor, and the one copy most of them share.
- The other two are made the first time somebody asks for them, rendered with one cookie, `borgo_theme`, that the front writes itself from one of the three words. Nothing else of the visitor's reaches the render: not their session, not their other cookies, not the value as they wrote it.
- An invalidation by path or by tag drops every theme of a page, and every language of each.
- Every answer of such a page says `Vary: Cookie`, the copy of the default too: a cache further out must not hand one visitor's theme to another.

The combinations `theme.ts` declares, three without `themes` and `axes` and 32 at most, are the bound per page and language: another spelling of a cookie is the default's copy, never a copy of its own. The sitemap, the feeds and the cards depend on no theme and stay one copy each.

**Not at a CDN.** Under [`BORGO_CDN`](cdn.md) a page of an app with `theme.ts` is never handed to the CDN: the common CDNs leave `Cookie` out of their key whatever `Vary` says, so one visitor's theme would be served to everybody. Its answers stay `private, no-store`, and the app's own cache keeps the copies. The files of the build still go to a CDN under [`BORGO_ASSET_ORIGIN`](cdn.md), and so do the sitemap, the feeds and the cards.

**With languages.** A page kept per language, under `languages` or `i18n.ts`'s `localePrefix: "never"`, is kept per language and per theme: up to three copies for each of its languages, each rendered told both.

The alternative was to render every cached page in `system` and leave the rest to a stylesheet media query. That paints a visitor who chose dark on a light system light, or needs a script in the head to correct it - the two things this is here to remove.

## borgo export

A static export is rendered without a cookie, so every page is in the default, and the form post has no server to answer it. A page that loads borgo's script - one that hydrates, or a server page with a client component or an island - reads the cookie `setTheme` kept as soon as that script runs, before it hydrates: `<html>` is repainted in the visitor's choice, and every `useTheme()` moves to it once hydrated, without a mismatch. Until the script runs the page is in the default, so a dark visitor can see it flash; a server page with neither loads no script and stays in the default. A site that is exported and offers a toggle wants the toggle in a client component.

## Limits

- **A theme is light or dark in the end.** One of the app's own is dark between two hours and light the rest; a palette such as sepia is an [axis](#density-contrast-and-other-axes) the stylesheet reads.
- **A loader is told the theme, not the axes.** What depends on an axis is the stylesheet's, or `useTheme()`'s.
- **`system` is the browser's to resolve.** The server renders `system` as `system`; what the visitor's system says is known only in the browser, by CSS and by `matchMedia`.
- **A page restored from the back-forward cache** reads the cookie again since 1.6 and is repainted. A server page without a client component or an island has no script to do it, and stays as it was left until it is loaded again.
- **Up to three times the renders** for a cached page whose visitors use all three themes, and three times its copies in the cache's 512.

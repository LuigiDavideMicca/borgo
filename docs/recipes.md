# Recipes

What borgo deliberately does not ship, each built from what it does ship. A recipe is a page of its own, and says which parts are borgo's and which are yours. Their pages are [server pages](pages-and-routing.md#server-pages) unless they say otherwise.

## A background job

[The recipe](recipe-background-job.md): a loop started from `main`, for work that is not on a schedule and needs no queue.

## Password reset by mail

[The recipe](recipe-password-reset.md): the reset built by hand from the core alone; since 2.0 [package `account`](account.md) does it.

## A contact form

[The recipe](recipe-contact-form.md): a form anyone may fill in, which sends its owner a letter through a [job](jobs.md).

## A route another origin may call

[The recipe](recipe-cross-origin-route.md): a preflight and the headers, for one route and one origin you name.

## File storage beyond local disk

[The recipe](recipe-file-storage.md): where the files of `borgo.Uploads` go, on a mounted volume or in a store of your own.

## Being found: canonical addresses, robots, a sitemap, a feed

[The recipe](recipe-being-found.md): the canonical address, `robots.txt`, a sitemap and a feed.

## A staging copy of the app

[The recipe](recipe-staging-copy.md): a second instance with an address, a database and a password of its own, that no search engine lists.

## Counting visits without following anyone

[The recipe](recipe-counting-visits.md): the access log read by a script, Umami beside the app, or the proxy's log cut down: no cookie.

## Moving addresses: redirects.ts

[The recipe](recipe-moving-addresses.md): the old addresses of a site that moved, in one file.

## A site in several languages

[The recipe](recipe-several-languages.md): three languages, translated addresses, a visitor sent to theirs.

## Fonts from Google Fonts, served by the app

[The recipe](recipe-google-fonts.md): what `next/font/google` does, with the files in the app.

## Every module of a folder

[The recipe](recipe-import-glob.md): `import.meta.glob`, on the server and in the browser.

## Images from next/image

[The recipe](recipe-next-image.md): the same photographs in the sizes each screen takes, made at build.

## Social cards from next/og

[The recipe](recipe-next-og.md): `opengraph-image.tsx` and `ImageResponse`, as a page's `card`.

## Widgets in Vue, Solid and Svelte

[The recipe](recipe-widgets.md): the three beside React on one page, each with its own compiler, and plain DOM code.

## A web component

[The recipe](recipe-web-component.md): a custom element, on a page React hydrates and on one that ships no React.

## A blog or docs from scripts/content.ts

[The recipe](recipe-content-script.md): a site with a Markdown script of its own, moved to [`content.ts`](content.md).

## A Markdown blog from Next.js

[The recipe](recipe-next-blog.md): `gray-matter`, `marked` or MDX and next-intl, moved to [`content.ts`](content.md).

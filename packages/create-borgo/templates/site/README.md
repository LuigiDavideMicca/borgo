# {{name}}

A public website on [borgo](https://borgo.luigimicca.com): pages rendered on the server by React, shipped with no JavaScript, cached by the Go server in front of them, and painted in the visitor's theme from the first byte.

This is the `site` template: a home page, an about page and a blog whose words live in one module, `lib/content.ts`. Everything a site is found and shared by is already wired - a font served by the site itself, images made at build, a social card per page, a sitemap, `robots.txt` and a feed. Replace the words, the colours and the picture, and it is yours.

## Prerequisites

- [Bun](https://bun.sh) >= 1.5.0
- [Go](https://go.dev) >= 1.27.5

## Setup

```bash
bun install
go mod tidy   # fetches github.com/LuigiDavideMicca/borgo/v2 at the version in go.mod
bun run dev
```

Open http://localhost:3000. The scaffold wrote a `.env` with `BORGO_ORIGIN=http://localhost:3000`: the address the sitemap, the feed and the cards are written under. On the server it is the site's real address, `https://example.com` - see `.env.example`.

## Commands

- `bun run dev` - the site with watch, fast refresh and css hot swap
<!-- if intarsio -->
- `bun run build` - the stylesheet, the font, the images and the code of the theme buttons into `public/assets/`, and the Go binary into `dist/`
<!-- if react -->
- `bun run build` - the stylesheet, the font, the images and the islands into `public/assets/`, and the Go binary into `dist/`
<!-- end -->
- `bun run start` - run from the build output, with the page cache on
- `bun run reload` - move the running server to a new build of its pages, without closing the site (a change in Go takes a restart)
- `bun run doctor` - diagnose the environment, with a fix beside each failing check
- `bun run typecheck` - `tsc` over the site

There is no `export`: the pages are cached by the server, which a folder of static files cannot do, and the theme is read by the server before it paints. The [static export](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/deploy.md#static-export) is for pages without `revalidate`.

<!-- if intarsio -->
The pages are drawn by [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's engine: `"borgo": { "engine": "intarsio" }` in `package.json`. `"use client"` components need it.
<!-- if react -->
The pages are drawn by `react-dom/server`: `"borgo": { "engine": "react" }` in `package.json`. [Intarsio](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/intarsio.md), borgo's own engine, is one word away there.
<!-- end -->

## Deploy

`docker compose up -d` builds the `Dockerfile` (a small `oven/bun:slim` runtime and a static Go binary) and serves the site on port 3000 of this machine's loopback, for the reverse proxy in front (`deploy/Caddyfile`) to reach: TLS, the access log and the visitor's address are the proxy's, so nothing else reaches the site directly. It needs one thing, `BORGO_ORIGIN` in the `.env` beside the compose file: copy `.env.example`, and put the site's address in it. The image installs what `bun.lock` names, so commit it. No volume and no secret: a site keeps nothing.

`deploy/Caddyfile` is the block for a Caddy in front: https with a certificate Caddy renews itself, an access log cut down to what counts visits without following anyone, and the line that turns the visit counter on.

## Layout

- `pages/` - one file per address: `index.tsx` is `/`, `about.tsx` is `/about`, `blog/index.tsx` is `/blog` and `blog/[slug].tsx` is every post. Each exports `hydrate = false`, so it ships no JavaScript, and `revalidate = 3600`, so the Go front renders it once and serves the copy for an hour. `_layout.tsx` is the frame of every page, `_404.tsx` the page of an address that names nothing.
- `lib/content.ts` - the site's name, its description and the posts, as plain data. Swap it for files, a CMS or an api: the pages only read its exports.
<!-- if intarsio -->
- `theme.ts` and `components/ThemeToggle.tsx` - light, dark or the visitor's system. The choice is the `borgo_theme` cookie, read on the server, so `<html>` arrives saying `data-theme` and `color-scheme` and `style.scss` paints it with `light-dark()`. The toggle works without JavaScript (a form post) and, with it, without a reload. A cached page is kept in one copy per theme.
<!-- if react -->
- `theme.ts` and `islands/ThemeToggle.tsx` - light, dark or the visitor's system. The choice is the `borgo_theme` cookie, read on the server, so `<html>` arrives saying `data-theme` and `color-scheme` and `style.scss` paints it with `light-dark()`. The toggle works without JavaScript (a form post) and, as an island, without a reload. A cached page is kept in one copy per theme.
<!-- end -->
- `fonts.ts` and `fonts/` - one family, Newsreader, served by the site under a hashed name with a fallback face fitted to it. `bunx borgo font add` downloads another.
- `images/` and `<Image>` - `images/hero.jpg` is made at build into AVIF, WebP and JPEG at every width, and shown as a `<picture>` that keeps its box while it loads.
- `lib/head.ts` - the head of every page: its title and description, the same for a shared link's preview, and its canonical address under `BORGO_ORIGIN`. `bunx borgo check --strict` passes on the site as it is made.
- `lib/card.tsx` - the social card of every page, drawn from JSX at `/og/<path>.png`; a post draws its own with its title.
- `sitemap.ts`, `robots.ts`, `feeds.ts` - `/sitemap.xml`, `/robots.txt` and the Atom feed `/feed.xml`, written under `BORGO_ORIGIN` and cached by the front.
- `index.html` - the shell every page renders into. The visit counter is a line in it, commented out: Umami on your own server at the site's own `/_u/`, no cookie, no IP address kept. The [recipe](https://github.com/LuigiDavideMicca/borgo/blob/main/docs/recipes.md#counting-visits-without-following-anyone) has the rest.
- `main.go` - the Go entry point, `borgo.Serve()`. A site needs no api of its own; the day it does, add `api/` and import it there.

---

borgo is built by [Luigi Micca](https://luigimicca.com).

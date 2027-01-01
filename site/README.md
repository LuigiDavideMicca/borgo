# The site of borgo

[borgo.luigimicca.com](https://borgo.luigimicca.com) is a borgo app. It is built on the published packages, `borgo-framework` from npm and the Go module from its tag, the way anybody's app is, and not on the checkout it lives in.

- **Pages** (`pages/`): every one exports `hydrate = false`, so there is no page bundle, and all but the two error pages are rendered once and shared (`revalidate`). Their links are written with `href`, which `tsc` checks against `pages/`, and their canonical address and structured data come from the `origin` and the `jsonLd` of `head`.
- **Islands** (`islands/`) are the five things that move: the live strip under the village (`Pulse`, one event stream from Go), the typed-bridge demonstration (`Bridge`), the form whose rules live in Go (`Gate`), the docs search (`Search`), and the choice of colours (`ThemeToggle`).
- **The Go half** (`api/`) is three routes: who is reading (`/api/status`, `/api/pulse`) and the form's handler (`/api/greet`), which answers a bad form with `borgo.Invalid`.
- **The docs and the changelog** are not written here. `content.ts` names `../docs` and `../packages/borgo/CHANGELOG.md` as collections: the build renders them, colours their code, writes the search index, and stops on a link that leads nowhere. `lib/docs.ts` cuts the docs into the sidebar's groups, `scripts/docs-md.ts` writes each page's Markdown beside it (`/docs/deploy.md`, which `llms.txt` links), and `lib/releases.ts` cuts the changelog into releases. The two blocks of code on the home page are Markdown too, in `content/snippets/`.
- **The benchmarks** are JSON, read by `content.ts` as a collection of data (`kind: "data"`): every run in `../bench/results` is an entry, which the schema in `lib/bench.ts` cuts down to the figures the pages draw, and the pages show the newest. The site generates no file of its own.
- **The colours** are `theme.ts`: light, dark or the visitor's system setting, kept in the `borgo_theme` cookie and written on `<html>` by the server, so there is nothing to correct after the first paint.
- **What a browser runs** beside the islands: `client/site.ts`, a client entry (the copy buttons, the menu, the sections that appear as they are scrolled to), and `public/phase.js`, which gives the village the visitor's own hour before the first paint: the sky, the sun or the moon on its arc, the lit windows, the hands of the clock.
- **What borgo gives a public site**, used here as any app would: `fonts.ts` serves Newsreader from the site itself, the showcase screenshots in `images/` are made into AVIF and WebP at build time, every page has a card drawn by `lib/card.tsx` (the docs one each), `sitemap.ts` (with its IndexNow key) and `robots.ts` write what crawlers read, `llms.ts` what a language model reads, `feeds.ts` an Atom feed of the releases at `/releases.xml`, and `redirects.ts` the addresses people guess.
- **The village** in the hero is one inline SVG (`components/Scene.tsx`).

```bash
cp .env.example .env # BORGO_ORIGIN: the address the links are written under
bun install
bun run dev          # http://localhost:3000
bun run build
bun test scripts     # the benchmark figures, and every link written by hand into the docs
bun run typecheck
```

The site does not know its own address: `BORGO_ORIGIN` supplies it wherever the site runs, and the server refuses to start without it.

The image is built from the root of the repository, because the pages are made from it:

```bash
docker build -f site/Dockerfile -t borgo-site .
docker run --rm -p 127.0.0.1:3000:3000 -e BORGO_ORIGIN=http://localhost:3000 borgo-site
```

`deploy/` holds what runs it in production: a compose file with one container, which sets the origin and turns on `/metrics` and the Web Vitals, and the block its reverse proxy needs, which keeps `/metrics` off the internet and answers Umami's counter at `/_u/`. The `site` workflow builds the image, starts it, asks it for its pages, and only then pushes it.

After a deploy, `BORGO_ORIGIN=https://borgo.luigimicca.com bunx borgo indexnow` tells the search engines which addresses changed; it remembers what it sent in `.borgo/indexnow.json`, on the machine that runs it.

`bun scripts/site-icons.ts`, run from the repository root, redraws the icons from the two SVGs.

# The site of borgo

[borgo.luigimicca.com](https://borgo.luigimicca.com) is a borgo app. It is built on the published packages, `borgo-framework` from npm and the Go module from its tag, the way anybody's app is, and not on the checkout it lives in.

- **Pages** (`pages/`): every one exports `hydrate = false`, so there is no page bundle (two small hand-written scripts in `public/` do the copy button, the theme and the sky), and all but the two error pages are rendered once and shared (`revalidate`).
- **Islands** (`islands/`) are the four things that move: the live strip under the village (`Pulse`, one event stream from Go), the typed-bridge demonstration (`Bridge`), the form whose rules live in Go (`Gate`), and the docs search (`Search`).
- **The Go half** (`api/`) is three routes: who is reading (`/api/status`, `/api/pulse`) and the form's handler (`/api/greet`), which answers a bad form with `borgo.Invalid`.
- **The docs, the changelog and the benchmarks** are not written here. `scripts/content.ts` builds them from `../docs`, `../packages/borgo/CHANGELOG.md` and the newest run in `../bench/results` into `content.gen.ts`, checks every link the docs make, and fails the build on one that leads nowhere. `scripts/static.ts` writes the search index from the same content.
- **What borgo 1.3 gives a public site**, used here as any app would: `fonts.ts` serves Newsreader from the site itself, the showcase screenshots in `images/` are made into AVIF and WebP at build time, every page has a card drawn by `lib/card.tsx` (the docs one each), `sitemap.ts` and `robots.ts` write what crawlers read, `feeds.ts` an Atom feed of the releases at `/releases.xml`, and `redirects.ts` the addresses people guess.
- **The village** in the hero is one inline SVG (`components/Scene.tsx`). `public/phase.js` gives it the visitor's own hour: the sky, the sun or the moon on its arc, the lit windows, the hands of the clock.

```bash
bun install
bun run dev          # http://localhost:3000
bun test scripts     # the content, and every link into it
```

The image is built from the root of the repository, because the pages are made from it:

```bash
docker build -f site/Dockerfile -t borgo-site .
docker run --rm -p 3000:3000 borgo-site
```

`deploy/` holds what runs it in production: a compose file with one container, and the block its reverse proxy needs. The `site` workflow builds the image, starts it, asks it for its pages, and only then pushes it.

`bun scripts/site-icons.ts`, run from the repository root, redraws the icons from the two SVGs.

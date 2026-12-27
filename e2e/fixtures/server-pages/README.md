# server-pages

The app of `e2e/server-pages.e2e.ts`: pages that export `hydrate = false`,
built and served with `BORGO_ENGINE=2`. Such a page is rendered as server
components by borgo's own renderer - an `async` component is awaited,
`cache()` runs a function once per request - and each `<Island>` on it is a
root of its own, with an id scope of its own, so `useId` in two islands never
gives the same id and gives the browser the id the server wrote.

The spec serves the same build a second time with `BORGO_SSR=react`, and
compares the documents.

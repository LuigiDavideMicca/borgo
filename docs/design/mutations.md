# Design note: `useMutation`

Status: **built**, for 2.0 (`packages/borgo/src/mutation.ts`, `invalidate.go`; documented in [mutations](../mutations.md)).

borgo has one data layer: the page's loader, whose answer is the page's props, read again by `revalidate()`. This adds a way to write to it, and no second one: no store of queries, no keys.

## The order of changes

What is shown is `updates.reduce(apply, server)`: the changes not yet covered, in the order `run` was called, over the server's last value. Taking a snapshot before each call and putting it back is the usual alternative, and it is wrong as soon as two calls overlap: the snapshot of the first does not hold the second.

A change leaves the list

1. at once, when it is refused, aborted or gets no answer;
2. when accepted, with the first server value **asked for after the answer came**. The runtime notes when the props on screen were asked for; a page whose reading began earlier - another event's `revalidate()`, a navigation, a prefetch - does not cover the change, since it may have been read before the write.

Rule 2 has no second render between the old value and the new one: whether a change is covered is computed while rendering, from the value being rendered. A value that no reading of the page brought (a socket's, held in state) covers a change as soon as it differs from the value at the time of the answer, unless a reading is on its way. Changes live beside the value and not in the component that called `run`, so unmounting takes nothing with it that another component shows. StrictMode and transitions need no case of their own: the list is an external store, and updates are pure.

What cannot be told: a page read after the server stored a change and before its answer arrived already holds it, and the change is applied over it once more until the answer. Hence "write updates that are harmless twice".

## What the browser and the server tell each other

Request, on the call itself: `X-Borgo-Held: /tasks /tasks/:id` - the route patterns of the page on screen, the one being opened and those fetched ahead, at most 32, without addresses, params or queries. The patterns are in the client bundle already. A page with no runtime sends its path, as `=/tasks/7`.

Answer, written by `borgo.InvalidateTags`: `X-Borgo-Stale: 0` - positions in that list; `-` for none; `*` where nothing could be compared.

So the browser learns, for each page it named, one bit: whether the tags **this handler, on this call,** invalidated meet the tags that page's source lists. Not the tags, not how many there were, not whether a cached copy existed. A visitor may name a page they cannot open and learn that bit about it; it is a fact of the source and holds no data. A handler that refuses the call before `InvalidateTags` tells nothing.

Three alternatives were left out. Names in the header would show `customer:acme` to whoever opens the network panel. Hashes of names can be guessed from a list, keyed ones need a key all instances and restarts share, and either lets a reader link pages that share a tag. Having the browser send tags to drop is the hole this feature is known for elsewhere: here `X-Borgo-Held` is read to write one header and is never passed to an invalidation.

Failures lean towards reading once too often: an unknown route, a table that cannot be read, a page that arrived while the call was out are all stale. The exception is a page without client navigation, where reading again is a reload that loses what was typed: that happens only on the server's word.

## Costs

The hook is about 1.8 kB gzipped on a page that already calls `api()`, 3.3 kB on one that does not. The part inside the runtime (what is held, when it was read; about 0.2 kB of that) is behind `__BORGO_MUTATIONS__`, which the build answers `false` for an app none of whose sources names `borgo-framework/mutation`. `client-bundle.test.ts` holds both numbers. A page of an installed package that imports it in an app that does not is not found by that look; the hook then works without the runtime's help, and reads the page again whenever any tag was invalidated.

## Known limits

- An aborted call may be stored after the page was read again. Nothing tells the browser.
- A page `middleware.ts` rewrote is named by its own route when it is on screen, and by its address while only fetched ahead: such an answer may be used, up to its 10 seconds.
- An intercepted page (`(.)segment`) that is open is what `revalidate()` reads again, not the page under it.
- A copy kept by a CDN or by a mirror is purged after the answer: a page read through one in that moment may still be the old one.

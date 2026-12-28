# Design note: `useMutation`

Status: **built**, for 2.0 (`packages/borgo/src/mutation.ts`, `invalidate.go`; documented in [mutations](../mutations.md)).

borgo has one data layer: the page's loader, whose answer is the page's props, read again by `revalidate()`. This adds a way to write to it, and no second one: no store of queries, no keys.

## Whose a change is

A change, a call and its error belong to the data of a page and not to a component: React keeps one component from `/notes/1` to `/notes/2`. The runtime renders each page inside a context that says of which address its props are and when they were asked for (`PageFrame`, `internal.ts`), and the hooks keep what they hold under it. By context and not from a variable of the runtime, so that it always goes with the props it is about: a page rendered once more while another is being put on screen, or under a modal that has just opened, still reads its own.

What was held is let go of when the address changes, and coming back starts from the server's word. It is let go of at the same address too after a form answered with a redirect, and after `resubscribe()`: **a change of user.** The session is an HttpOnly cookie, so the browser cannot see it change; these two are the ways it happens without a load, and the second is already what an app calls for its sockets. The call itself goes on, with the cookie it was sent with. An app that signs a visitor out with a call of its own, stays at the same address and calls neither shows the change until the answer.

## The order of changes

What is shown is `updates.reduce(apply, server)`: the changes not yet covered, in the order `run` was called, over the server's last value. Taking a snapshot before each call and putting it back is the usual alternative, and it is wrong as soon as two calls overlap: the snapshot of the first does not hold the second.

A change leaves the list

1. at once, when it is refused, aborted or gets no answer;
2. when accepted, with the first server value **asked for after the answer came**. The runtime notes when the props on screen were asked for; a page whose reading began earlier - another event's `revalidate()`, a navigation, a prefetch - does not cover the change, since it may have been read before the write.

Rule 2 has no second render between the old value and the new one: whether a change is covered is computed while rendering, from the value being rendered and the time that came with it. What else differs in a page asked for earlier says nothing of the change. A value that no reading of the page brought (a socket's, held in state) covers a change as soon as it differs from the value at the time of the answer. Changes live beside the value and not in the component that called `run`, so unmounting takes nothing with it that another component shows. An update that throws is left out from then on, and told once. StrictMode and transitions need no case of their own: the list is an external store, and updates are pure.

**The same call.** A call is joined only when it is the last one sent on the same data - by any hook that shares the `useShown`, with every call of a hook that names no data counted in between - still on its way, and equal in all that reaches the server. In doubt it is sent: a call too many is seen, one swallowed is not. Giving up is each caller's own; the call is aborted with the last of them.

What cannot be told: a page read after the server stored a change and before its answer arrived already holds it, and the change is applied over it once more until the answer. Hence "write updates that are harmless twice".

## Reading again

Asked for by nobody, so it may cost nobody anything. `revalidate()` is the app's word, and where it cannot be kept the browser loads the page; this reading changes the data of the page on screen or changes nothing: on a failure, a redirect, a newer build, another policy or another page, the page stays and stays marked, and is read at the next answer. It waits for a navigation or a form on its way, gives up for one that starts, and never puts back a page older than the one on screen. A page under a modal is marked and read with the modal, or when it closes.

One reading at a time, and one for all who ask before it starts. The first answer is followed by one at once; while other calls are out the next waits for them, a second at most. So twenty calls sent together are two or three readings, and the accepted changes stay on screen meanwhile.

Without the runtime - a page of islands - reading again is a reload, which would end the calls that are out: it waits until there is none, nor one sent from the answer of the last.

## What the browser and the server tell each other

Request, on the call itself: `X-Borgo-Held: /tasks /tasks/:id` - the route patterns of the page on screen, the one under it, the one being opened and those fetched ahead, at most 32, without addresses, params or queries. These patterns are in the client bundle already. A page with no runtime sends its path, as `=/tasks/7`.

Answer, written by `borgo.InvalidateTags`: `X-Borgo-Stale: 0` - positions in that list; `-` for none of them; `*` where nothing could be compared; `none` where the handler named no tag, so nothing changed.

`-` is not the last word on a page that shows a change of this very call: it reads that data by definition, so it has forgotten a tag, and is read again.

So the browser learns, for each page it named, one bit: whether the tags **this handler, on this call,** invalidated meet the tags that page's source lists. Not the tags, not how many there were, not whether a cached copy existed. A visitor may name a page they cannot open and learn that bit about it; it is a fact of the source and holds no data. In the same way, whoever may call a handler that invalidates can ask whether a route exists, since an unknown one is stale and a known one without the tag is not; that is accepted, and is the only thing said of the patterns of `hydrate = false` pages, which are not in the bundle. A handler that refuses the call before `InvalidateTags` tells nothing.

Three alternatives were left out. Names in the header would show `customer:acme` to whoever opens the network panel. Hashes of names can be guessed from a list, keyed ones need a key all instances and restarts share, and either lets a reader link pages that share a tag. Having the browser send tags to drop is the hole this feature is known for elsewhere: here `X-Borgo-Held` is read to write one header and is never passed to an invalidation.

Nor are they in the JavaScript. A page's `tags` export, and what else it says to the cache, is taken out of the page the browser is sent (`withoutServerWords`, `build.ts`). Where the page itself reads the value it stays, since the page shows it; a form that cannot be taken out, `export const { tags } = make()`, is named in the build's output.

What is sent has a bounded cost: at most 32 patterns, each compared by name, or one address of at most 1 kB, which is matched against the routes. Anything else is answered `*`.

Failures lean towards reading once too often: an unknown route, a table that cannot be read, a page that arrived while the call was out are all stale. The exception is a page without client navigation, where reading again is a reload that loses what was typed: not when the handler says nothing.

## Costs

The hook is 3.2 kB gzipped on a page that already calls `api()`, 4.9 kB on one that does not. 1.1 kB of it is inside the runtime (what is held, when it was read, reading it again), behind `__BORGO_MUTATIONS__`, which the build answers `false` for an app that does not import `borgo-framework/mutation`. The build guesses that from the text of the sources, passing over what it cannot read, and then asks the graph of the bundle; where the two differ it bundles the pages again. `client-bundle.test.ts` holds the numbers.

## Known limits

- An aborted call may be stored after the page was read again. Nothing tells the browser.
- A page `middleware.ts` rewrote is named by its own route when it is on screen, and by its address while only fetched ahead: such an answer may be used, up to its 10 seconds.
- An intercepted page (`(.)segment`) that is open is what `revalidate()`, the app's own call, reads again, not the page under it.
- With several instances, the page may be read again from another instance's old copy: `InvalidateTags` drops those of its own process. The browser cannot tell, since a copy does not say its age, and takes it for the server's word: the accepted change goes from the screen until that copy expires. It takes a page with `revalidate` and more than one instance; there, invalidate on every instance ([more than one instance](../more-than-one-instance.md)), or do not cache the page people change.
- A copy kept by a CDN or by a mirror is purged after the answer: a page read through one in that moment may still be the old one.

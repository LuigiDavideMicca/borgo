# Performance

Where borgo's speed comes from, mechanically: what work has been moved out of the request path, what the network is asked to carry, and where the streams push back. No throughput numbers on this page — it is about the machinery, and every claim on it is something you can go read in the source; the one table of unit costs, [near the end](#unit-costs-measured-on-the-13-branch), names the benchmark in the repository that produced each row. Where borgo will lose is at the end, in as much detail as the rest. The numbers live in [bench/](../bench/), a harness written so that somebody who does not trust us can rerun it, with its committed results rendered as [a page](https://luigidavidemicca.github.io/borgo/) — republished by CI on every push to `main` — that is itself a borgo app ([source](../bench/site/)).

If you are looking for the shape of the system first, read [architecture](architecture.md); this page assumes it.

## Work moved out of the request path

The cheapest request is the one that finds everything already computed. borgo's boot sequence exists mostly to make that true.

**The HTML shell is cut up once.** `index.html` is read at boot and split into the exact pieces a render concatenates: the part before `<!--app-->`, that part split again at `</head>` in two versions (with and without the shell's `<title>`, so a page that sets its own does not end up with two), the tail split at the props slot, and two prebuilt tails for pages that ship no JavaScript. Injecting a page's `<head>` is then a join of three strings that already exist. The naive alternative — a regex rewrite of the shell head per request — is the kind of thing that costs nothing on a single request and shows up under load.

**The asset index is built once.** In production, one recursive walk of `public/` records, for every file, its content type, whether it is worth compressing, whether a `.br` and a `.gz` sibling exist, and the byte length the build recorded for it — and reads into memory the build's own hashed outputs first, then every other file of up to 1 MiB, up to 64 MiB in all. Serving a static file is then a map lookup plus a `stat` of the file and one of the sibling chosen: no directory read, and no file opened for what is held in memory. The `stat` stays on purpose — it settles whether the file still exists, whether it changed under the index, and whether a precompressed sibling has since been deleted, and the ETag and the cache policy are worked out from what it returns. The bytes held are sent only while the `stat` finds the length, modification time and mode they were read with; anything else is read from the disk, where a name is judged again as it resolves, so a symlink retargeted after boot outside `public/` or at a hidden file answers `404`. What the `stat` cannot see is a file replaced by one of the same length with the same modification time — what `cp -p`, `rsync -t`, `tar` and docker's `COPY` produce when they carry a date across: the bytes held at boot go on being served until the process restarts. That was always true of the build's outputs, whose names change with their content; since 1.4 it is true of every held file of `public/`, so restart after changing `public/` in place. On Windows, where a `stat` costs tens of microseconds and was most of the time of a file from memory, a `stat` that found a held file unchanged is taken as still true for 100 ms: a file replaced or deleted there is noticed up to 100 ms late, which is what a request arriving 100 ms earlier would have seen, and the bytes, the length and the ETag sent are always the held copy's together. A file written after boot is not in the index and falls back to a live lookup, so nothing breaks; it costs more.

**The route table is decided at build time.** `pages/` is scanned by `borgo build`, not by the server. The generated manifest already holds each route's pattern, its module, its resolved layout chain, and whether it uses islands — and the array is already sorted so static segments come before dynamic ones, and catch-alls after both; a page under `pages/[lang]/` is already one entry per language. Matching a request is a walk of that array with no sorting, no filesystem access and no layout resolution.

**The environment is read once.** Ports, the API base URL, the render deadline, the body limit, the CSP template, whether CSRF is enforced — all resolved at boot into closures the handler captures, on both halves. No `process.env` lookups on any request path a browser reaches, and no chance of a request seeing a half-parsed limit.

**Compression happens at build time where it can.** `borgo build` writes `.gz` and `.br` siblings next to every compressible asset — gzip at maximum level, brotli at maximum quality with a size hint — and keeps them only when they are actually smaller. At request time the server picks a variant and sends it, from memory for the build's hashed outputs and off disk for the rest. Nothing is compressed per request that could have been compressed once.

**Metrics reuse the match the request already did.** The route pattern is the label a Prometheus histogram wants, and it is the one the front's own match of the request returned, so turning `BORGO_METRICS=1` on does not add a scan of the route table. A file served from `public/` skips the histogram, and asset paths and `/favicon.ico` skip the request line `borgo dev` prints; the access log, when `BORGO_ACCESS_LOG` turns it on, records them like any other request.

## Static assets

A static request in production answers from the index, with three things attached: `ETag`, `Last-Modified`, and `Content-Length`.

The ETag is derived from the file's size and mtime, and it is **per variant** — the brotli sibling has a different tag from the identity file, because the same URL negotiates to different bytes depending on `Accept-Encoding`. That matters more than it sounds: a shared tag across encodings is how a cache ends up handing brotli bytes to a client that asked for identity. It is a **weak** tag, `W/"…"`, and deliberately so: size and mtime are weak evidence — two files of equal length share the first half, and every tool that copies a file with its date (`cp -p`, `rsync -t`, docker's `COPY`) carries the second across — so the header stops claiming an equality it cannot check. `If-None-Match` compares weakly, so the `304` below still works; what a weak tag gives up is `If-Range`, which is the one place a wrong match would splice new bytes onto an old prefix.

```http
GET /assets/client-a1b2c3d4.js
If-None-Match: W/"i5-mt4ppeo5-br"

304 Not Modified
```

A `304` costs a map lookup, the `stat` and a header comparison. No body is sent, and for a build output held in memory no file is opened. `If-Modified-Since` is honored too, but only when there is no `If-None-Match` to decide first, as RFC 9110 requires.

Content-hashed build outputs are served `public, max-age=31536000, immutable`, so a returning browser does not even revalidate them — and `immutable` is a claim about bytes, so it is made only while the file on disk still has the byte length the build recorded for that name; a file swapped under its hashed name falls back to `no-cache`. A production build names everything it emits after its content — the entry bundle and the stylesheet as well as the split chunks — and your `index.html` goes on referencing `/assets/client.js` and `/assets/style.css`: the server resolves those names against the build's own record when it boots, so nothing in your HTML carries a hash you would have to maintain. A dev build keeps the plain names, since the dev server rebuilds behind a document it already sent. Anything borgo cannot vouch for is served `no-cache`, which costs one bodyless `304` per asset per navigation. A generated service worker is deliberately `no-cache` too: a heuristically cached `sw.js` would make every deploy lag behind by however long the browser felt like holding it.

One class of file is not served at all, whatever the index says: a file whose own name starts with a dot (`.DS_Store`, which carries the listing of its directory; `.gitkeep`; an `.env` somebody dropped into `public/`), and anything under a dot-directory (`public/.git/config`). Both answer `404`. The single exemption is `/.well-known/` as the first path segment, exact case, because RFC 8615 is a standard whose whole point is being fetched — ACME http-01 renews your certificate through it. A nested `.well-known` is not the standard's and is refused like any other dot-directory. `borgo export` applies the same rule before copying `public/`, and the `precache.json` a service worker installs from lists only what the build emitted, never a dotfile.

Range requests get one subtlety right that matters for correctness rather than speed. `If-Range` makes a range conditional on the client still holding the representation it started downloading, and RFC 9110 requires a *strong* validator on both sides before a range may be honoured. Because a borgo asset URL negotiates to different bytes per encoding, the mismatch is not exotic — a resume arriving without the original `Accept-Encoding` is asking for a slice of the brotli file to be filled from the identity one — and because borgo's validators are weak, every `If-Range` on an asset gets the full file instead, still streamed off disk, never buffered through memory. A bare `Range` with no `If-Range` is untouched, so media seeking is unaffected; the cost is confined to interrupted downloads, and it is the direction the RFC requires.

## Compression, on both sides

**Go pools its gzip writers.** A `gzip.Writer` carries roughly 800 KB of deflate window and hash tables; allocating one per response would dominate everything else the handler does. `borgo.Serve` keeps them in a `sync.Pool`, and a finished writer is reset to point at `io.Discard` before being parked — so a completed request is not kept alive by the pool, and a stray late write cannot land in someone else's stream.

**Small responses stay identity.** The Go middleware buffers the first kilobyte before deciding: under that, the gzip header and trailer eat most of the saving, so the response ships uncompressed. The same threshold governs buffered JSON on the Bun side. A `Vary: Accept-Encoding` is set regardless of the decision, because a cache that stored an identity response without it would serve those bytes to gzip-capable clients too.

**Nothing is compressed twice, and nothing is compressed to cross loopback.** An `/api/*` response is written by the process that answered the port, so there is nothing in the path that could inflate it. A loader's call from the render service to the Go API asks for `Accept-Encoding: identity`: Bun's `fetch` would otherwise ask for gzip by itself, and the answer would be deflated in Go and inflated on the thread that renders, between two processes on 127.0.0.1. On the page path the front's transport asks for no encoding the browser did not ask for, and forwards what comes back untouched — a proxy that inflated a compressed document and re-sent it as identity would pay for the decompress and throw the compression away.

**Pre-encoded and streaming responses pass through.** The Go middleware detects `text/event-stream` and an existing `Content-Encoding` at `WriteHeader` time and switches to passthrough, so an event stream is never buffered waiting to reach a compression threshold, and `Flush` on a still-buffering response commits it as identity immediately rather than holding it. Both readings are of the *whole* header, under every spelling of the key: a handler that added `text/plain` before `text/event-stream`, or assigned `h["content-type"]` through the map, used to walk past the gate and get gzip put over its stream — the browser folds the key and reads every line, so borgo does too. The reverse mistake is covered as well: an empty `Content-Encoding` value names no coding, so `["", "br"]` is read as br and left alone rather than compressed twice and mislabelled. `1xx` responses pass straight through, trailers survive whatever the body length, and a `204`/`304` is never given an encoding over zero bytes.

**A `Content-Length` the handler declared is kept honest, not trusted.** Under gzip it is deleted — it describes the uncompressed body. Under identity, a second contradictory line is dropped (the first is the one `net/http` sized the body by; two of them make a client drop the connection with no status), and a length the body has already outgrown at commit is deleted before the header leaves, instead of reaching a client that then reads a truncated body as `unexpected EOF`. Either way the mismatch is logged, once per response — `Content-Length N but wrote M bytes` — and `M` is what the wire accepted, not what the handler offered, so a client that hung up mid-download is not reported as an application bug.

**Documents are gzipped, not brotli'd.** Brotli's compression ratio is worth paying for once at build time; it is not worth paying for on every server-rendered document. A document whose render has nothing pending when React hands it over — no Suspense boundary still waiting — is joined into one body and deflated by one `Bun.gzipSync` call, and leaves with its `Content-Length`: for the benchmark's 2 kB page that is a fifth of the time the streamed path took for a gzip client, and one piece for the front to read instead of five. A document with a boundary still pending goes through gzip with a sync flush per chunk, which is what keeps streamed Suspense boundaries arriving progressively instead of pooling behind the compressor.

## Streaming with real backpressure

Server rendering produces a stream, and borgo pulls it rather than pushing it.

This is the path of a document with a Suspense boundary still pending; one that is complete when React hands it over is already whole in memory, and is sent as one body. `documentStream` implements `pull`: React is asked for its next chunk only when the consumer has room for it. A slow client therefore throttles the render instead of letting a whole document pile up in memory ahead of a socket that is not draining. When the consumer goes away — the tab closed, the request aborted — the stream's `cancel` calls `return()` on React's iterator, which ends the render rather than letting it finish a page nobody will read.

Compression is where that property is usually lost, and borgo goes out of its way to keep it. Node's gzip pushes output from a `data` event that cannot consult the consumer's queue, so the pump does the waiting instead: before each read it parks while `desiredSize` is at or below zero, and wakes from the consumer's next `pull`. Without that, the moment a response was compressed — which in production is every document — the render would be drained as fast as zlib accepts writes and the backpressure would be decorative.

Two smaller versions of the same idea:

- A `HEAD` renders for real, because its status and headers have to be honest, and then cancels the body. The render stops; it does not keep going into a stream with no reader.
- A request whose client has already hung up answers `499` and builds nothing. The alternative is expensive in exactly the wrong situation: a client that declares a long body and disconnects would otherwise buy a full `_500` render — loader, API round trip, document — per abandoned upload.

## What the browser is asked to download

**A server page sends the code of what moves, and nothing else.** On a page that exports `hydrate = false`, in an app with [Intarsio](intarsio.md), a component is sent only if its module begins with `"use client"`: the page, its layouts, the components that ask for data and the libraries they use stay on the server. The first client component brings React, about 66 kB in all [as it is sent](client-navigation.md#use-client-in-a-server-page), and each other one its own code alone. A page without any sends no script.

**Loader and action code never ships.** That holds for a page that hydrates whole too. Such pages are transpiled for the client build with the `loader`, `action`, `prerender` and `prerenderPaths` exports eliminated and unused imports trimmed. A page can import your database module at the top of the file and the browser receives none of it — not the call, not the import, not the transitive dependency. CI greps the built assets for a sentinel to keep that honest.

**One chunk per page that hydrates.** The client route manifest maps each pattern to a dynamic `import()`, and the build runs with splitting on, so the initial document carries the runtime, React and your layouts, and each page's code arrives when that page is first visited. Navigating fetches the chunk and the loader data in parallel. The entry of a server page with client components is likewise its own. On the first load the document names its page's chunk, and the chunks the entry and that chunk import, in `<link rel="modulepreload">` tags in its head, from the chunk graph the build records: the browser fetches them beside the entry instead of one after another once each has run, which was three fetches in a row before hydration. A `hydrate = false` page names none, and a `hydrate = "visible"` page only the entry's, since its own chunk waits for the scroll.

**What only some apps use is not in every bundle.** The slots of a layout and the navigations they intercept are code of the client runtime, and so is the list of other sites an `<Image>` may name. The build knows whether the app has them: for an app without a slot under any hydrated page it answers the runtime's question at build time (`__BORGO_SLOTS__`), the bundler folds every branch behind it, and none of that code is in the bundle; the entries it generates register the list of other sites only where `images.ts` has one, and nothing of the runtime images where it turns none on. The same goes for what a source may ask for: `resume` of a subscription, and `art` or `focus` of an `<Image>`. The build reads the app's sources for them, then the modules its bundle was made of, a package's included, and bundles again where it finds one; a page that was built without and is asked for it all the same throws and says so. And what a server or the build has already said in full - why a prop of `<Image>` or a line of `i18n.ts` is refused - a production page says by its first words, with its error code. A page of an app that uses nothing newer downloads no more of borgo than it did under 1.7.0, and a test holds it to that: `packages/borgo/test/client-bundle.test.ts` bundles the two generated entries, looks by name for what must not be in them, and compares the weight of borgo's own code with `client-bundle.budget.json`, which records it and the weight at 1.7.0. What an app imports from `borgo-framework` is in neither entry, so `page-weight.test.ts` builds an app and weighs four of its pages, every file, against what they weighed under 1.7.0. A change that every page pays for is a number that moves in a diff.

**A page with nothing live in it sends no JavaScript at all.** `export const hydrate = false` leaves the page out of the client manifest, and the render skips the props script and the client entry tag:

```tsx
export const hydrate = false;

export default function About() {
  return (
    <main>
      <h1>About</h1>
      <p>Nothing on this page needs a runtime.</p>
    </main>
  );
}
```

That page ships HTML and CSS. The props are not serialized at all — not sent and not built — and the client entry is not referenced, so the browser never requests it. If such a page contains an `<Island>`, it gets a second, smaller entry for the island markers alone, 1.5 kB; React comes [when an island wants it](client-navigation.md#islands), and on a page whose islands are all `client="visible"` not before one is near. The same goes for a [server page](client-navigation.md#react-only-when-a-component-is-near) whose `"use client"` components all say `export const hydrate = "visible"`: on a page with one button far below the fold, 1.8 kB of script instead of about 66 (Brotli) until the visitor comes near. In a page's own file `export const hydrate = "visible"` keeps the full page bundle but defers the hydration work until the page scrolls into view. [Client navigation and hydration](client-navigation.md#partial-hydration) covers the three modes.

**Navigation transfers data, not documents.** Between server pages it does so [when the app asks for it](client-navigation.md#going-between-server-pages-without-a-document): the values of the next page, and none of its code. Without that a link loads a document. Between pages that hydrate whole, a client-side navigation asks the same URL with `?__borgo=props` and gets the loader's return value as JSON — no shell, no markup, no re-render of anything the browser already has. The response is `private, no-store`, because it carries session-shaped data.

**Prefetching is budgeted.** Links scrolled into view get their route chunk prefetched — the chunk only, because that is a static file and prefetching it costs the server nothing. Loader props are prefetched on a *settled* hover (a short intent delay, so a pointer crossing a long list does not fire one loader per anchor it passes) and immediately on focus or touch, which are deliberate already. Prefetched props live in a small cache with a short TTL and a hard entry cap, and an entry that is evicted without being used has its response body cancelled — an abandoned prefetch would otherwise hold its socket open until the tab closed. A form submission clears the whole cache, because a mutation invalidates any loader data prefetched before it.

**Fonts arrive with the document and move nothing when they land.** The files of [`fonts.ts`](fonts.md) are served from the app under hashed names, cached for a year, and the ones marked `preload` are requested from the head, beside the stylesheet, instead of after the browser has found a node set in them. Until a font arrives the text is drawn in a system face the build has scaled and given the font's line box, measured from the font file itself, so the swap does not reflow the page: the layout shift a web font costs is the one a page usually pays for nothing.

**Images are made at build, in the size and format the screen takes.** The images of [`images/`](images.md) are made by the build at widths from 64 to 2560 pixels, or [a ladder of the app's own](images.md#the-widths-and-the-qualities), in AVIF, WebP and their own kind, and `<Image>` offers them in a `<picture>`, so a phone downloads the 640-pixel AVIF where an `<img>` of the original sends it every byte: on a 3936 × 2216 camera JPEG of 1.7 MB, the 1920-pixel version is 41 KB in AVIF and 91 KB in JPEG. Below the fold they are lazy and decoded off the main thread; `priority` preloads the page's main image and fetches it first; `width` and `height` are always written, so the box is reserved and the page does not move when the bytes arrive. The work is the build's - 5.8 seconds for that image, once, then read from a cache - and nothing is decoded or encoded while a request waits.

## Realtime

**An SSE hub renders each frame once.** `Publish` encodes the event and its JSON payload into wire bytes a single time, then hands the same byte slice to every subscriber's channel. The cost of a broadcast is one encode plus one channel send per subscriber, not one encode per subscriber.

The sends are non-blocking against a small per-subscriber buffer: a client too slow to keep up skips messages rather than blocking the publisher and, through it, every other subscriber (a hub [that is kept](realtime.md#a-hub-that-can-be-resumed) has no such buffer: its streams read from the history, late if they must, and the publisher waits for none). Each write arms a short deadline so one blackholed connection cannot pin its goroutine forever, and the connection's server-wide read and write deadlines are cleared when the stream opens, so a stream is not killed by a timeout meant for slow requests. An open stream costs its handler's goroutine and nothing more: the client leaving and the server shutting down end it through callbacks on the request's context and on the server, not through a goroutine of its own waiting on both.

**WebSocket topics are a relay, and the relay is dumb on purpose.** A publish serializes the message once and writes it to every socket on the topic from the process that holds them — since 0.30 the Go process, so `borgo.Push` is a call with no hop at all. There is no per-message business logic in the path — that belongs in Go routes, reachable over `/api/*`. A socket's writer takes everything queued for it at once and hands the kernel the frames together, up to 16 KiB or 256 frames a write, in the order they were queued: a burst of sixty-four events is a handful of system calls, not sixty-four. The bound is small on purpose — a close decided while the writer is busy goes out after at most one such write, and a peer that stops reading fails the write deadline over at most that much. A topic busy enough for those writes to be the server's whole work can have its events [sent a few at a time](realtime.md#a-busy-topic).

**The event stream is not buffered anywhere, and one line of it is not decoration.** `borgo.SSE` writes a `:ok` comment — an SSE frame every client ignores — before it returns the stream to your handler, and without it a stream that stays quiet until its first real event leaves the browser hanging on `fetch()` for exactly that long. The `X-Accel-Buffering: no` header asks nginx and friends for the same favour, but they are the intermediaries you might not have. The one that used to be unavoidable was borgo's own: the stream crossed a Bun front server whose single socket deadline bounded the response write as well as the request read, which took a mechanism of its own to work around. It no longer crosses anything — the process that answers the public port is the one your handler runs in — and the write deadline that could cut it (`BORGO_WRITE_TIMEOUT`, a minute on the public port) is cleared by an event stream at its first byte, and `borgo.SSE` then bounds each of its own writes at 10 seconds. [Realtime](realtime.md#server-sent-events) has the handler side.

## The Go side

The `borgo` package imports nothing outside the Go standard library but `golang.org/x/image`, for pictures. The `golang.org/x/tools` requirement in `go.mod` belongs to `borgogen`, which is a build-time tool and never links into your API binary; what you deploy is `net/http` plus your code. There is no router library, no ORM you did not choose, no dependency injection container resolving graphs at startup.

`borgo.Serve` mounts a plain `http.ServeMux` with method patterns — the standard library's own matcher, which is a trie, so the Go half of the routing is not the linear scan the page side is. Around it sit borgo's own wrappers and the middleware the app registered — the request's id and the counters, the security headers, the deadlines, the in-flight cap, the body limit — and, nearest the handlers, gzip and a panic recovery that answers `500` only while the response is still uncommitted, so a handler that panicked halfway through a streamed body is logged rather than having garbage appended to it.

`borgo.JSON` encodes the whole value, into a pooled buffer, before it commits a status, which buys two things: an unencodable value becomes a logged `500` instead of a truncated `200`, and the response can state an honest `Content-Length` instead of falling into chunked encoding.

The timeout matrix is chosen rather than defaulted. `ReadHeaderTimeout` is set, because slow-header clients are a cheap denial of service. Read and write timeouts are a minute on the public port, and they measure silence rather than the whole request: every read of a body and every write of a response moves them forward, so a slow upload or a long streaming response that keeps making progress is never cut, and an event stream keeps its own deadlines. `borgo.Bind`'s reader limit bounds how much a body may carry. `IdleTimeout` reclaims kept-alive connections. All of them are overridable — see [request limits and timeouts](security.md#request-limits-and-timeouts).

For anything genuinely cacheable, `borgo.Cache` writes the header and lets a proxy do the work:

```go
//borgo:route GET /api/tasks
func ListTasks(w http.ResponseWriter, r *http.Request) {
	borgo.Cache(w, 60*time.Second, 10*time.Minute)
	borgo.JSON(w, http.StatusOK, TaskList{Tasks: tasks})
}
```

It downgrades itself to `private` when the response carries a `Set-Cookie`, which keeps a shared cache from storing a personalized response — and since 0.21 the order no longer matters. The check used to run once, inside `Cache`, so `Cache` then `SetSession` emitted `public` on a response that ended up carrying a session cookie, and RFC 9111 §3.5 lists `public` as exactly the directive that lets a shared cache store a `Set-Cookie` response. Now the guard runs again where every header is staged at once, on the way out of the handler: on a response carrying any `Set-Cookie` — read under every spelling of the key — `public` becomes `private`, `s-maxage` is dropped, and a bare `private` is added if nothing else says it. `max-age` is left alone, because it is legitimate for a private cache and `private` beside it already bars the shared one. [Caching](auth-and-sessions.md#caching) covers the rule.

## Cached pages: incremental regeneration

A page that exports `revalidate` opts its rendered HTML into a shared cache — [pages and routing](pages-and-routing.md#cached-pages) covers the authoring side; this is what the mechanism does and refuses to do.

**Shared by construction.** The copy is rendered from an anonymised request — cookies, `Authorization` and `Accept-Encoding` removed, method forced to GET — so whatever a loader would personalise from is simply not there. The finished response is then still refused, loudly and per page, if it was not a 200 (a 5xx is a failure and not a refusal, below), set a cookie under any spelling, or carries per-request bytes (the same `requestResidue` check `borgo export` runs). The failure direction is always *no caching*, never *shared what was personal*: a refused page serves fresh on every request with `X-Borgo-Cache: bypass` and one log line naming the reason.

**One render per key, whatever the burst.** Concurrent misses on one key await a single in-flight render. A stale copy — past its `revalidate` seconds — is served immediately with `X-Borgo-Cache: stale` while one background render replaces it, so the window expiring never turns into a thundering herd, and a regeneration that *fails* leaves the last good copy serving, said once in the log: a render service that does not answer, or a page that answers 5xx because its loader threw. The page is asked for again five seconds later at the earliest, and so is one that failed before it had any copy - under `"manual"` too, with each visitor given a render of their own meanwhile.

**Invalidation is the data's, not the clock's, when you want it.** `borgo.Revalidate(path)` and `borgo.RevalidateTag(tag)` reach the cache directly: it lives in the process your handler runs in, so dropping the pages that depend on the data you just wrote is a function call, not a round trip. (It used to ride an internal topic to the Bun front, which is why the publish endpoint still refuses that topic by name rather than acknowledging an invalidation nothing can act on.) `revalidate = "manual"` makes that the *only* way a copy leaves.

**The replay is cheap, and the csp survives it.** The stored copy is one identity representation; gzip is negotiated per replay like any render, compressed once at store time for pages that allow it, through writers and buffers the cache keeps in pools of its own. Pages whose scripts carry a CSP nonce are the exception twice over: a frozen nonce would be [no CSP at all](security.md#csp-on-cached-pages), so the stored copy keeps its render's nonce as a substitution key and every replay swaps in a fresh one — body and header together. The gzip is made once for these pages too: each nonce sits in it uncompressed, in a block of its own, so a replay copies the stored bytes, writes its 32 characters in their places and the checksum at the end, and compresses nothing.

**Warm restarts.** Copies persist under `.borgo/cache/html` (`BORGO_CACHE_DIR` moves it), each with the id of the build that rendered it. A restart on the same build boots with its cache warm and serves without rendering; a new build sweeps every old copy at boot, the same story hashed asset names tell. The write is fire-and-forget behind the response — a disk that stops taking writes costs the persistence, never the request.

**The honest limits.** The cache is per instance: two borgo processes behind a load balancer each hold their own copies, and `borgo.Revalidate` drops the pages in *this* one — for multiple instances you need to reach each, or accept the clock as the bound. The cache is bounded at 512 entries (the key includes the query string, so an attacker varying queries meets LRU eviction, not unbounded growth). And it is still your server doing the serving — a CDN edge in front of a cacheable page is faster than any of this; what ISR buys is dynamic data with render-once economics, no edge required. With `BORGO_CDN=1` the same copies tell a CDN it may keep them, under `s-maxage` and the page's tags, and `borgo.Revalidate` reaches the CDN as a purge: [behind a CDN](cdn.md) has the setup and the table of what every kind of response says to a cache.

## The dev loop

New in 2.0, `borgo dev` says what it spent. Once the app answers it prints the time from the command, with its steps, and every save ends in a line of the same shape:

```text
ready in 9.8s (codegen 410ms, go build 7.9s, api start 520ms, bundle 610ms, render start 380ms)
pages/about.tsx changed, rebuilding app
app rebuilt in 720ms (bundle 410ms, render restart 310ms)
api/ping.go changed, rebuilding api
api rebuilt in 2.1s (codegen 300ms, go build 1.3s, api restart 480ms)
```

The figures above show the shape and are not a measurement. The steps are the ones the session runs: `codegen` is borgogen and the Go env package, `go build` the compiler and the linker, `api start` or `api restart` the old process stopped and the new one answering, `bundle` the render service's build of the pages, `render start` or `render restart` the rest of its boot, `css` a stylesheet compiled in place. A Go save whose binary comes out the same restarts nothing and says `api checked in`.

`bench/dev-loop.ts` measures the same loop from outside, with nothing read from what borgo prints: the clock starts when `borgo dev` is spawned, or when a file is written, and stops at the first response that shows it.

```bash
bun bench/dev-loop.ts                 # examples/tasks, 5 runs of each
bun bench/dev-loop.ts --runs 9 --json
```

| what | how it is measured |
| --- | --- |
| time to ready | `borgo dev` spawned to the first `200` of a page; Go build cache and `node_modules` warm, one session thrown away first |
| page edit | `pages/about.tsx` written to a `GET /about` that carries the edit |
| Go edit | `api/ping.go` written to a `GET /api/ping` that carries the edit |

**A save of a page or of a layout, to the screen.** A 2.0 session keeps what a save could not have changed - the answers of the config modules, the built content, the compiled Sass - and draws a layout in place, where 1.x loaded the page again. Measured in a browser on `examples/tasks`, from the write of the file to the edit on screen, seven saves of each in a run, two runs of each side taken in turns:

| | page edit, median (range) | layout edit, median (range) | what was typed in the page |
| --- | --- | --- | --- |
| before | 2487 ms (2288-2928), 2344 ms (1696-9768) | 2516 ms (2004-3189), 5163 ms (2207-11460) | lost by a layout edit, 14 of 14 |
| 2.0, nothing kept between two saves | 1229 ms (1190-1378), 1418 ms (1225-2498) | 1221 ms (1191-1269), 1288 ms (1186-2573) | kept, 14 of 14 |
| 2.0 | 728 ms (709-922), 823 ms (757-1666) | 716 ms (708-907), 779 ms (701-1729) | kept, 14 of 14 |

The machine is the laptop below, and other work was running on it all along, so the milliseconds are not a baseline and the second run of each side shows how far that moves them. The two rows of 2.0 were taken in turns, and say what keeping the answers is worth; the first row is of another hour and a heavier load, so its distance from them is not a measure of the gain. That the state is kept does not depend on any of it.

**Not yet a baseline.** The one run made so far was on a laptop that was running other test suites and benchmarks at the same time - an 11th Gen Intel Core i7-1165G7, 8 threads, 32 GB, Windows 11 Pro, Bun 1.5.0, Go 1.27.5, `examples/tasks` - and its figures say more about that load than about borgo: time to ready 15.1, 15.7, 22.0, 46.8 and 54.9 s (median 22.0 s); a page edit 5.4, 6.1, 6.1, 10.3 and 15.0 s (median 6.1 s); a Go edit 55.8 and 89.0 s, two runs before the script's deadline stopped it. They are written here so that nobody takes them for the number: run the script on a machine at rest, and put its medians in this place.

## Islands of another framework

What [`adapters`](adapter-islands.md) cost, on a laptop other work was running on, two rounds of nine starts and 2,000 requests each: read the ratios.

| what | before | after |
| --- | --- | --- |
| the browser's bundles of the example, an app without adapters (gzipped or not) | 32 files, 316 kB | the same code, 316 kB, the same to the byte |
| the start of an app without adapters, until `/readyz` answers | 284 and 227 ms | 248 and 296 ms: noise |
| a page of it, through the go front | 0.70 and 0.55 ms | 0.59 and 0.66 ms: noise |
| the start of an app with Svelte, Vue and Solid | | 266 and 286 ms |
| a page with one Svelte island | | 0.68 and 0.56 ms |
| a page with eight islands of the three | | 0.93 and 0.78 ms |

What the browser downloads, gzipped, once for a page however many islands it has: the loader, 2 kB, and the runtime of each framework the page draws - Solid 6.7 kB, Svelte 25 kB, Vue 28.5 kB. A `hydrate = false` page without a React island downloads no React, which is 69 kB.

## Unit costs measured on the 1.7 branch

The same laptop as below, at other work: read the ratios.

| what | before | after |
| --- | --- | --- |
| gzip of one replay of a cached page with a nonce, 64 kB and 150 kB (pages of borgo's own site) | 534 µs and 995 µs, 19.2 kB and 51.6 kB sent | 6 µs and 10 µs, 17.6 kB and 45.6 kB sent |
| a cached 8.8 kB page with a nonce through the whole public chain (`BenchmarkFrontCachedPageNonced`) | 31 µs | 7 µs |
| the browser's bundle of a page with a `defineForm` only its action reads | the schema and the parser, 2 kB gzipped | neither |

## Unit costs measured on the 1.3 branch

Nine changes went into the 1.3 branch after a study of where 1.2 spent its time. Each is one commit with a test that holds the behaviour and a benchmark that stays in the repository; the numbers are from those benchmarks on one laptop (i7-1165G7, Windows 11, Go 1.27, Bun 1.4) that was running other work, so the allocation counts are exact and the times are not — a ratio under two should be read as "no worse". None of the four campaign scenarios in [bench/](../bench/) measures most of these paths: the harness sends no `Accept-Encoding`, its page has no loader and no `revalidate`, and its route table has two entries.

| what | benchmark | before | after |
| --- | --- | --- | --- |
| replay of a cached 8.8 kB page with a nonce, gzip client | `BenchmarkIsrReplayNoncedGzip` | 129 µs, 843,805 B, 38 allocations | 15 µs, about 900 B, 19 allocations |
| the same, identity client | `BenchmarkIsrReplayNoncedIdentity` | 29,036 B, 16 allocations | 10,092 B, 14 allocations |
| a 2 kB page through the front's proxy, client and renderer in the same process | `BenchmarkProxiedPage` | 49,700 B per request | 17,000 B per request |
| `borgo.JSON` of a 9.5 kB list | `BenchmarkJSONList9kB` | 9,995 B, 9 allocations | 511 B, 8 allocations |
| a loader's 9.5 kB answer from the internal listener | `BenchmarkLoaderAnswer9kBGzip` against `…Identity` | 71 µs, 137 allocations (gzip) | 38 µs, 133 allocations (identity) |
| the render service's `jsonResponse` to a gzip client, 1.6 kB and 22 kB | a script, not kept: `jsonResponse` called 3,000 times | 133 µs and 242 µs | 21 µs and 116 µs |
| the route lookups of one page request, page last in the table: 3, 30, 200 routes | `BenchmarkPageRouteLookup3`, `30`, `200` | 1.4 µs, 9.4 µs, 62 µs; 18, 180, 1,200 allocations | 60 ns, 43 ns, 45 ns; no allocation |
| the same with 200 patterns as deep as the path | `BenchmarkPageRouteLookup200OfOneDepth` | 51 µs, 1,200 allocations | 1.8 µs, no allocation |
| the whole public chain around a 27-byte JSON answer, no socket | `BenchmarkFrontHello`, `…FromABrowser` | 39 and 43 allocations, 2,890 B and 3,002 B | 30 and 31 allocations, 2,234 B and 2,250 B |
| a burst of 8, 64 and 256 small frames to one WebSocket over loopback, until the last byte is read | `BenchmarkWSBurst` | 351 µs, 2.5 ms, 8.1 ms | 71 µs, 179 µs, 535 µs |
| the render service's boot walk of `public/`: 50, 500, 5,000 files | a script, not kept: `buildAssetIndex` | 2.4 ms, 11 ms, 116 ms | not made |

What each one is:

- **Cached pages.** A hit on a page whose scripts carry a nonce made a `gzip.Writer` of its own and three copies of the page. The cache pools its writers and their output buffers, and writes the stored page around the nonce. The compressed bytes are the ones the old code produced; a test compares them.
- **The proxy's copy buffer.** `httputil.ReverseProxy` allocates 32 KiB per response without a `BufferPool`. It has one.
- **`borgo.JSON`.** Encodes into a pooled buffer instead of a slice per response; a buffer that grew past 64 KiB is dropped rather than kept. The bytes are `json.Marshal`'s and a newline, as before; a test compares them over thirty values.
- **The loader hop.** `Accept-Encoding: identity` from the render service's own API client, and nowhere else. The saving on the render service's side — the inflate — was not separable from the noise of a loopback `fetch` here; the row above is the Go side alone.
- **`jsonResponse`.** `Bun.gzipSync` in place of `node:zlib`'s `gzipSync`. The output unzips to the same payload; it is the same bytes on the payloads tried up to 24 kB and one byte shorter on a 345 kB one.
- **The route table.** Compiled when it is read, read once per page request. The previous matcher is kept in the tests, and the compiled table agrees with it on 180,000 generated paths and under a fuzz target.
- **The public chain.** One copy of the request for its id, its label and its upload collector instead of three; the security headers written with one allocation instead of one each; `Accept-Encoding`, `Content-Type` and `Vary` walked in place instead of split into slices. No header, value or order changed.
- **WebSocket bursts.** One write call per burst of queued frames, bounded as described under [Realtime](#realtime). A socket that is not a TCP connection is written a frame at a time, as before.
- **The render service's asset index.** Not built behind the Go front, where nothing read it.

Looked at in the same study and left for 1.4: answering a complete document as one buffered body, holding in memory the files in `public/` the build did not vouch for, remembering a file's `stat` for a window, the watcher goroutine of an event stream, `modulepreload` for a route's chunk, and more than one render process. The next section is what became of them.

## Unit costs measured on the 1.4 branch

The rest of that list, on the same laptop, which was busier still: a `stat` of a file in the temporary directory took between 9 and 65 ms during these runs, against the 28 µs the study measured, so on the static rows only the allocations and the "after" times, which no longer stat, mean anything. Each row is a benchmark in the repository.

| what | benchmark | before | after |
| --- | --- | --- | --- |
| a 2.2 kB document with nothing pending, through `renderPage`, gzip client | `packages/borgo/test/bench/document.bench.ts` | 2.1 to 3.3 ms, in 5 pieces | 0.42 to 0.47 ms, in 1 piece |
| the same, identity client | the same | 0.44 to 0.48 ms, in 4 pieces | 0.34 to 0.52 ms, in 1 piece |
| a 31.6 kB file of `public/` the build did not write | `BenchmarkStaticUnvouched31kB` | 34,668 B, 28 allocations, opened from disk | 914 B, 22 allocations, from memory |
| a 31.6 kB output of the build, held in memory since 1.0 | `BenchmarkStaticVouched31kB` | 34,089 B, 24 allocations | 914 B, 22 allocations; 9 to 17 µs on Windows |
| the same two with a `stat` on every request, as on Linux | `…StatEach` | | 1,375 to 1,398 B, 25 allocations |
| an open event stream, a thousand at once | `BenchmarkSSEOpenStreams` | 1 goroutine and about 3.5 KiB of stack per stream, 36 allocations to open | no goroutine, no stack, 43 allocations to open |
| the scripts the example's `/` needs to hydrate, all arrived, each script answered 150 ms late | `e2e/modulepreload.e2e.ts`, against the same document with its links taken out | 1,019 ms | 443 ms |

- **Complete documents.** When React's `allReady` has already settled as the render resolves, nothing is pending: the body is gathered, joined to the shell's head and tail, and sent with its length. The bytes are the stream's; a test renders each page both ways and compares them, headers included. A page with a boundary still pending streams as before.
- **Files of `public/`.** Held up to 1 MiB each, after the build's outputs, under the same budget. The live `stat` still decides whether the held copy is the file's, so a file replaced on disk is read from disk; the tests replace and delete held files under the index.
- **The `stat` on Windows.** A `stat` that found a held file unchanged is taken as true for 100 ms; elsewhere every request still stats.
- **The copy buffer.** The front's wrappers hid the connection's `io.ReaderFrom`, so `io.Copy` allocated up to 32 KiB per file response. The file goes down through the proxy's pooled buffers, through every wrapper's `Write`, so the write deadline moves on each piece as before.
- **Event streams.** The request's context and the server's shutdown latch call the stream's end themselves (`context.AfterFunc`, a callback registered on the latch), and the stream takes both back when it ends.
- **`modulepreload`.** From the chunk graph `Bun.build` reports, recorded in `.borgo/build-output.json` under `modules`.

### More than one render process

New in 1.7, and one unless `BORGO_RENDER_PROCESSES` says otherwise. On the example app a second process renders 1.5 times the pages where each asks the api for rows, and 1.8 times where it does not; [the table](deploy.md#more-than-one-core-for-the-pages) has the numbers up to four, and `bench/results/spikes/render-processes-1.7` the scripts.

- **Balancing.** The front sends each request to the process with the fewest in flight, and in turn among equals. A streaming page counts until it ends. Nothing a render keeps between requests belongs to a visitor, so none is tied to a process.
- **One page cache.** It is the front's, so a page is rendered once for all of them, under the same single flight.
- **One supervisor.** A process that dies takes the app down with it, as the only one always did, and what restarts the app starts them all: an instance never goes on with fewer than it was given.
- **The cost.** Each holds the module graph of the app and its own caches of cards and fonts, about 95 MB under load for the example. `borgo dev` stays at one.

## The page renderer

Since 2.0 `borgo start` can render pages with [borgo's own renderer](architecture.md#the-page-renderer), which is called Intarsio, and with `react-dom/server` only the pages it does not take. It is opt-in: [`borgo build --intarsio`, or one line of `package.json`](intarsio.md#turn-it-on), turns it on, and without it (or with `BORGO_SSR=react`) every page is `react-dom/server`'s, as in 1.x. That stays the default until what the renderer costs a boot and what it does to the slowest requests under load are settled on more than the one machine below. `BORGO_SSR_STATIC=1` adds the static-segment transform, which is not the default; the last paragraphs of this section say why with its numbers.

What 2.0 costs and gains against 1.7, on the finished 2.0 and an idle laptop, 31 December 2026: one app written the 1.x way, built by 1.7.0 and by 2.0, the servers side by side and taking turns, 15 rounds of six seconds, the median with the lowest and the highest round in parentheses. A second server of 1.7 ran beside the first, and came out within 1% of its pages a second.

| through the front | 1.7 | 2.0, `react-dom/server` | 2.0, Intarsio |
|---|---|---|---|
| `/page` (2.5 kB), 64 connections pushing: pages per second | 6,206 (6,000–6,296) | 5,945 (5,864–6,051) | 8,008 (7,870–8,255) |
| median latency | 10.1 ms (10.0–10.5) | 10.3 ms (10.1–10.5) | 7.8 ms (7.4–7.9) |
| 99th percentile | 13.5 ms (13.2–16.1) | 15.8 ms (15.4–16.4) | 11.6 ms (11.2–12.0) |
| 99.9th percentile | 20.8 ms (20.0–22.2) | 18.0 ms (16.9–20.2) | 12.9 ms (12.4–16.3) |
| `/page`, 3,114 a second offered, half of what 1.7 carries: median | 2.2 ms (2.1–2.3) | 2.3 ms (2.3–2.4) | 2.4 ms (2.3–2.4) |
| 99th percentile | 6.9 ms (6.5–8.0) | 7.6 ms (7.0–8.5) | 5.8 ms (5.6–6.1) |
| 99.9th percentile | 11.2 ms (8.0–25.1) | 10.5 ms (8.6–28.5) | 8.7 ms (7.0–16.5) |
| a page with one api call and nothing else, 8 connections: pages per second | 7,881 (7,669–9,410) | 6,920 (6,602–7,924) | 7,631 (7,412–8,793) |
| 99th percentile | 2.7 ms (2.4–2.8) | 3.5 ms (3.3–3.7) | 2.7 ms (2.4–2.8) |

- **With Intarsio 2.0 serves 29% more normal pages a second than 1.7**, and the slowest visitors wait less.
- **Without it, 2.0 is slower than 1.7**: about 4% on a normal page, and 13% on a page with almost nothing in it. That is 7 to 26 millionths of a second a page, the price of the checks 2.0 makes for each request (whose it is, how many a client address may have at once, what a visitor who left still has running). The more a page draws the less it weighs, and a page served from the cache never pays it.
- **With Intarsio a page with almost nothing in it is about level**, 3% under.

The renderers alone, before the release: when it was chosen, every row was measured three ways, with the transform as the third. All of it on one machine, with the load generator beside the server and other work running on it at the time: an 11th Gen Intel Core i7-1165G7 (4 cores, 8 threads), 32 GB, Windows 11 Pro, Bun 1.5.0, React 19.3.1, oha 1.15.0. The page is the bench app's `/page` (`bench/apps/borgo`, a 2.4 kB document: a nav, twenty rows, one hydrated component); the three servers run side by side from one build and take turns, round by round. A figure is the median of 27 rounds — three sessions of nine — with the lowest and the highest round in parentheses. Read the ranges before the medians: on a machine that is doing other things, one round in ten is an outlier for all three, and all of them are slower than on the idle one above.

| `/page`, through the front | `BORGO_SSR=react` (the default) | `BORGO_SSR=borgo` | with `BORGO_SSR_STATIC=1` |
|---|---|---|---|
| 64 connections pushing: requests per second | 2,856 (1,732–3,255) | 4,748 (2,103–5,314) | 4,988 (2,334–5,515) |
| median latency | 20.5 ms (19.2–32.2) | 12.0 ms (11.2–19.4) | 11.5 ms (10.8–16.8) |
| 99th percentile | 49.8 ms (36.5–165) | 37.0 ms (23.9–190) | 34.2 ms (23.3–220) |
| 99.9th percentile | 67.8 ms (42.9–573) | 65.1 ms (29.6–291) | 51.5 ms (30.2–318) |
| half of what `react-dom/server` carries (1,239 to 1,489 requests per second offered): median | 2.9 ms (2.5–773) | 2.6 ms (2.4–1,244) | 2.5 ms (2.2–34.9) |
| 99th percentile | 16.7 ms (6.8–1,213) | 13.1 ms (5.4–1,993) | 11.8 ms (5.7–652) |
| 99.9th percentile | 26.0 ms (11.2–1,246) | 26.1 ms (7.8–2,021) | 24.2 ms (8.2–680) |
| four fifths of it (1,982 to 2,382 offered): median | 3.4 ms (2.5–27.3) | 2.9 ms (2.0–102) | 2.8 ms (1.9–8.7) |
| 99th percentile | 22.1 ms (12.6–453) | 17.6 ms (7.4–887) | 16.4 ms (5.7–176) |
| 99.9th percentile | 31.1 ms (15.6–472) | 30.8 ms (10.1–914) | 28.4 ms (8.4–193) |
| all of it (2,477 to 2,977 offered): requests per second served | 2,776 (1,826–2,976) | 2,935 (2,466–2,975) | 2,940 (2,421–2,976) |
| median | 10.5 ms (1.6–923) | 3.0 ms (2.4–87.7) | 3.0 ms (2.4–118) |
| 99th percentile | 94.2 ms (17.0–1,549) | 17.0 ms (9.3–264) | 15.2 ms (8.2–538) |
| 99.9th percentile | 104 ms (21.9–1,565) | 26.4 ms (11.7–283) | 28.7 ms (11.3–561) |
| garbage collections while serving 95,000 pages at 2,000 a second | 782 | 577 | 557 |
| time stopped in them, in total | 5.1 s | 3.8 s | 3.0 s |
| from `borgo start` to the first page, three sessions | 239, 378, 374 ms | 227, 332, 368 ms | 273, 365, 412 ms |
| memory of the process tree after 200 pages | 81.0 MB (80.1–82.7) | 78.9 MB (78.2–80.7) | 79.7 MB (78.5–80.3) |

The fixed loads are offered whether or not the last request has come back, and the latencies are counted from the moment a request was due, so a server that falls behind shows it. What the table says:

- **On a busy machine one render thread serves two thirds more pages** (on the idle one above, a third more), and the median page is back in 12 ms where it took 20 with 64 connections waiting.
- **At every load `react-dom/server` can carry, the tail is at or under its own — and at half load that is as far as these numbers go.** In the table the 99th percentile is lower in each of the four rows, by a quarter at low load and by a factor of five where `react-dom/server` is at its limit and this renderer is not yet; the 99.9th is lower in three and level in one (26.1 ms against 26.0, at half load). Because half load is where the two are closest, it was measured twice more, the default against `BORGO_SSR=react` alone, with rounds of eight seconds, while the machine was busier still (its 99th percentiles were five to ten times the table's, for both). Over all five sessions, 45 rounds a cell, `react-dom/server` → the default:

  | offered | median | 99th | 99.9th | rounds in which the renderer's 99th was the lower |
  |---|---|---|---|---|
  | half | 3.4 → 2.7 ms | 40.3 → 24.9 ms | 58.5 → 47.2 ms | 28 of 45 |
  | four fifths | 4.0 → 3.0 ms | 51.3 → 33.1 ms | 76.8 → 55.3 ms | 31 of 45 |
  | all | 139.5 → 3.3 ms | 247.5 → 41.0 ms | 256.7 → 56.8 ms | 40 of 45 |

  Every pooled cell is lower. Session by session the answer at half load is not one answer: the renderer's median 99th percentile was the lower one in two sessions of five and the higher in three (9.3 → 10.3 ms, 107.5 → 116.2, 222.3 → 333.2), with single rounds anywhere between 5 ms and 2.8 s for both. At that load neither renderer is short of processor, and the tail is this machine's other work; nothing in these numbers, or in the collector's log below, says the renderer adds to it, and nothing here can show that it takes from it. From four fifths up it is not close: lower in four sessions of five at four fifths, in all five at the limit.

  Half load was measured again after the fixes of the security review (own-property tests on every prop loop, the renderer's element types known by identity, a second field read for a context without a provider), five more sessions of nine interleaved rounds, 8-second windows at 1,450 requests a second, on the same machine with more of its other work running — `react-dom/server`'s median at that load was 11 ms where it had been 3. The default's median 99th percentile was the lower one in **all five** sessions (104.8 → 82.2 ms, 349.3 → 50.0, 133.0 → 84.4, 170.9 → 80.2, 375.5 → 154.6), and in 34 of the 45 rounds (6, 8, 7, 6 and 7 of nine; a sign test of "no difference" gives 0.0004); pooled, 241.4 ms (31.0–4,170) against 84.4 (28.6–3,634). The 99.9th: lower in all five sessions and in 32 of 45 rounds (0.003), pooled 282.7 (43.0–4,204) against 122.2 (43.6–3,822). The median: 11.3 ms against 3.3, lower in 38 of 45. No request failed in either column. These sessions say more than the five before them because the machine was busier, not quieter: with less processor to spare, the renderer that needs less of it queues less. They do not show what the tail is on an idle machine, where the earlier sessions put the two within each other's ranges.
- **The collector has less to do.** A string per page instead of a tree of small objects: a quarter fewer collections, a quarter less time stopped. The longest single pauses (around 90 to 110 ms, in all three columns, in the same windows) are other processes taking the cores while a collection held the world.
- **A boot costs nothing.** The renderer is not loaded when the server starts. The first page, and those that arrive in the next few milliseconds, are rendered by `react-dom/server` — the same bytes — while the renderer loads behind them and checks itself against it: 13, 18 and 18 ms in the three sessions (single boots from 10 to 28), in steps that let requests through; it was ready 240, 354 and 381 ms after the start. The boot figures are three sessions of nine starts each, as noisy as the rest; the default was the fastest of the three columns in every session.
- **Memory** is lower, by about a megabyte. The render service after 200 pages, three sessions of nine boots each: 64.5 MB (64.0–67.5), 64.9 (64.6–67.3) and 64.6 (64.2–66.5) with `react-dom/server`; 63.6 (63.3–65.9), 63.8 (63.3–65.8) and 63.4 (63.1–65.6) with the default. Where it comes from, in one process that renders 200 pages of a 40-row table and then collects (nine pairs): with the renderer loaded the heap holds about 1,900 more objects (14,483 against 12,582: its functions and their strings — `engine.js` is 96 kB of source, the rest of `ssr-string` 34 kB) and is no larger (2.32 MB live against 2.42), and the process grew by 11.3 MB (9.1–12.8) while rendering where `react-dom/server`'s grew by 26.0 (22.8–28.4), because a page is one string and not a tree of small objects. Its tables are bounded: attribute names, style names, tag names and the prop names of server pages stop growing at 4,096 entries each, and the refusals are one entry per route that was handed back; a request's `cache()` store is let go when the request ends. In those three sessions the first page after `borgo start` came after 368, 369 and 382 ms with `react-dom/server` and 386, 357 and 408 with the default, single boots from 302 to 696: no difference these numbers can show.

`borgo build` does not know about any of it: the client bundles of the example app are the same bytes as on the commit before the renderer arrived.

Without the front and the document around it, `packages/borgo/test/bench/renderer.bench.ts` renders six small pages of the example (98 to 464 bytes, the ones that take no props) in one process: 5.8 to 10.2 times `react-dom/server`'s renders per second (medians of nine interleaved rounds; `/hydration`, 464 bytes: 26,516 a second (14,219–31,183) against 154,646 (91,966–163,843)), and 11.4 to 29.4 times with the transform. Pages that small flatter a renderer; a request is mostly not the render, which is why the table above says 1.7 and not 8.

**Why the transform is not the default.** It is the faster column in most rows above, and it is the slower one in the row that decided: the boot. The transform replaces the source of the app's modules as the render process loads them, and Bun offers one way to do that, a loader plugin, which every `.tsx` and `.jsx` of the app then goes through. Loading the example's 35 pages in a process of their own, nine runs each: 65 ms (52–93) as Bun loads them by itself; 85 ms (60–159) through the plugin with the files unchanged; 120 ms (63–235) through the plugin from the transform's cache, the modules being larger for carrying both forms of their markup; plus 8 to 10 ms to install it. What can be removed has been — the parser is never loaded by a boot, since `borgo build` leaves the transform's results in `.borgo/ssr-segments.json` and a file missing from it is loaded as written and transformed afterwards — and what is left is the plugin itself. So it is a switch: for an app that restarts rarely and renders much, `BORGO_SSR_STATIC=1` at build and at start buys the third column for some tens of milliseconds of boot.

## What borgo does not optimize

The list below is where borgo will lose, and to whom.

**Rendered documents are not cached unless the page opts in.** A document without a `revalidate` export goes out `private, no-store`, because it embeds the props of whoever asked for it — the [page cache](#cached-pages-incremental-regeneration) exists only for pages that declared themselves shareable, and it lives in your server's memory, not at an edge. A framework that serves a prerendered page from a CDN edge still beats borgo on a cacheable marketing page; `borgo export` for the genuinely static, `revalidate` for the shared-but-live, and `borgo.Cache` on API routes are the answers, and none of them is a CDN - but since 1.4 a `revalidate` page can be put [behind one](cdn.md), and the build's files with it.

**Images of the app only, and fonts as given.** The build makes the sizes of the images of `images/`, and of nothing else. A picture of `public/`, of `images/` or of the store named at run time is resized by [`/_image`](images.md#a-picture-named-at-run-time) when it is first asked for, once runtime images are on - made once, at a width of the list, and kept; one from another host is served as it is. The ladder of widths and the qualities are the same for every image. [Fonts](fonts.md) are served as the files you give it: a `.ttf` is not converted to `.woff2` and nothing is cut into subsets.

**The page route table is compiled, and is not a trie.** The render service finds a page without a param in a map and tries the others by depth and first segment ([architecture](architecture.md#honest-limits) has the figures). The Go front, which asks the same table whether a path is a page, under which pattern it is counted and whether it may be cached, reads it once per request from a compiled copy — every pattern split when the table arrives, patterns grouped by their number of segments — but within one depth it is still a walk in the table's order. Perfectly fine at the scale a `pages/` directory reaches; a framework with a compiled radix trie wins on an app with a thousand routes.

**Streamed documents are gzipped through a pooled stream.** Both halves pool: Go its writers, and the render service a small pool of zlib streams reused across documents (a fresh stream's native init and teardown showed plainly in the profile of the bench ssr page before the pool). A finished document flushes its gzip trailer without ending the transform, resets the native stream, and parks it — capped at 32 streams, ~26MB at the ceiling, reached only after a burst of that many concurrent compressed documents; a stream any failure touched dies instead of parking.

**The API hop is a real HTTP round trip.** Every call of a server component or a loader serializes JSON in Go, crosses loopback, and parses it in Bun. A monolith calls a function. Six sequential API calls on one page cost six round trips — use `Promise.all`, and [`cache()`](pages-and-routing.md#asking-once-per-request) for a question two components ask — and no amount of framework tuning removes the boundary, because the boundary is the design.

**No component caching in SSR, except in server pages.** Every document renders the whole tree: there is no memoized subtree and no partial rendering. Since 2.0 a [server page](client-navigation.md#server-pages) drawn by [Intarsio](intarsio.md) may hold components whose output is kept, with [`keep`](api-reference.md#borgo-frameworkkeep). What that saves is the data behind the component more than its drawing: a list of five rows costs about as much to look up as to draw. And a page that is kept whole but for a menu asks the render service for the menu alone: [live parts](kept-components.md).

**A page with a part that comes later is not drawn by Intarsio.** Where a `<Suspense>` of a server page is still waiting as the page is ready, [`react-dom/server` draws it](pages-and-routing.md#streaming-ssr): right, and at that renderer's speed.

**Loader data is not streamed on client navigations between pages that hydrate.** One JSON payload, fetched in parallel with the route chunk. Streaming is applied to the initial SSR, where it matters most; a navigation waits for the whole loader result before rendering.

**The islands of React are one download.** On a `hydrate = false` page it waits for the first island that is to live, and then brings the code of every island of the app. On a page React hydrates, island code is in the client entry.

**Broadcast fan-out is a loop under a mutex.** The SSE hub holds one mutex while it offers the frame to every subscriber's channel. Correct and cheap for hundreds of connected clients; it is not a message bus, and at tens of thousands of subscribers you want one.

**One render process per instance, unless asked for more.** [`BORGO_RENDER_PROCESSES`](deploy.md#more-than-one-core-for-the-pages) runs several behind the one front. With the default, every page of an instance is rendered on one JavaScript thread, so a page-heavy instance is bounded by one core while the Go front has the others. Past one machine, run more instances behind your reverse proxy, each on its own public port.

**HTTP/2 and TLS are opt-in, and not free.** Since 2.0 the front [serves both itself](deploy.md#tls-and-http2-at-the-front) when given a certificate; unset, they are the reverse proxy's job as before and nothing on the request path changed. Go's HTTP/2 serves fewer requests a second on one connection than HTTP/1.1 does on many, and no number on this page was measured over it.

**Dev is not the thing to measure.** In development React is built unminified, precompression is skipped, the asset index is not built, every module carries react-refresh instrumentation, and the render service restarts on every code change. Benchmark `borgo start` against a `borgo build`, or you are measuring the dev loop.

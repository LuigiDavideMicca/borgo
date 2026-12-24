# Design note: taking the connection, and sending a file without copying it, through borgo's writers

Status: **built in 2.0: option A**, chosen by the owner. It covers row S7 of the 2.0 gap list. The code is `hijack.go`; what an app author reads is [taking the connection](../realtime.md#taking-the-connection). The options are kept below as they were weighed, with A's text brought in line with what was built; [what differs from the proposal](#built-and-what-differs-from-the-proposal) is at the end.

Measurements are of 24 December 2026, Go 1.27.5, on loopback; the Linux ones on kernel 6.18.

## What 1.x does, and why

"Can a Go handler hijack the connection or use sendfile? Partially. `http.ResponseController` (flush, deadlines) works through borgo's middleware via `Unwrap`, and that is what SSE uses. Direct `http.Hijacker` casts and `io.ReaderFrom` (sendfile) don't survive a compressing wrapper — an inherent trade-off, not an oversight. If a route truly needs a raw connection, register it on your own `http.Server` beside borgo's" (`docs/faq-and-troubleshooting.md:34-35`).

A handler's `http.ResponseWriter` is not the connection's. It is wrapped by the recovery writer and the gzip writer (`borgo.Middleware`, `borgo.go:254-258`), and on the public port also by the status, security-header and progress-deadline writers (`metrics.go:179`, `security.go:333`, `front_deadlines.go:99`). Each implements `Write`, `WriteHeader`, `Flush` and `Unwrap`, and nothing else, on purpose:

- **`Hijack` is left out because a blind one is wrong.** The gzip writer holds the status, a snapshot of the headers and up to 1 KiB of body before anything reaches the wire (`gzip.go:139-153`, `:440-455`). "A handler cannot take over a connection whose headers are staged and whose body may already be a gzip stream" (`gzip.go:157-159`), and `borgo.go:326-330` says what a right one would be: "a Hijack that refuses once bytes are buffered or committed, not a blind forward".
- **`ReadFrom` is left out because the gzip writer must see the bytes** to decide, at the 1,024th, whether to compress (`gzip.go:17`, `:440-466`).

Two things the FAQ does not say, checked for this note:

- **The blind hijack exists anyway.** `ResponseController.Hijack` walks `Unwrap` to the connection and succeeds. A probe handler under `borgo.Middleware` set a cookie, called `WriteHeader(201)`, wrote 32 bytes, then hijacked: the call returned `nil`, the staged status, cookie and body were dropped without a word, and a `Write` to the old writer afterwards also returned `nil`. The type assertion `w.(http.Hijacker)` is `false`; the unguarded path is open. borgo's own relay uses that path, correctly, because it hijacks before writing anything (`websocket_conn.go:138`).
- **For files the compression is already out of the way.** The gzip writer passes through, at `WriteHeader`, any response that is bodyless, an event stream, already encoded, a range, or *one that accepts ranges* (`gzip.go:185-198`). `http.ServeContent` and `http.ServeFile` always set `Accept-Ranges`. So a file served that way — `Uploads`' downloads (`uploads.go:390`), an app's own `http.ServeFile` — is never compressed on the fly; it is copied, 32 KiB at a time, through five `Write` methods that add nothing to it. borgo's built assets mostly do not come this way: the ones the build vouched for are held in memory (`static.go:949-972`).

## What changed for an app author

```go no-check
// a handler that takes the connection: a protocol of its own, a library's websocket
func tunnel(w http.ResponseWriter, r *http.Request) {
	if why := borgo.OriginRefusal(r); why != "" { // the relay's own same-origin rule
		http.Error(w, why, http.StatusForbidden)
		return
	}
	conn, rw, err := borgo.Hijack(w) // or w.(http.Hijacker).Hijack(): the same guard
	if err != nil {
		// borgo.ErrCommitted: this handler already wrote, set a status or staged a cookie
		// borgo.ErrBodyUnread: the request has a body that was not read to its end
		// borgo.ErrTooManyHijacked: BORGO_MAX_HIJACKED are held already
		// http.ErrNotSupported: an HTTP/2 stream has no connection to take
		// http.ErrServerClosed: the server is shutting down
		http.Error(w, "cannot upgrade", http.StatusInternalServerError)
		return
	}
	defer conn.Close()
	// the connection is the handler's: deadlines, framing and closing included
}
```

For files, nothing to write: `http.ServeFile`, `http.ServeContent` with an `*os.File`, `Uploads` downloads from its own folder and an asset of `public/` read from the disk use the kernel's copy where the connection allows it.

## Options

### A (built): a guarded `Hijack` on every writer; `ReadFrom` forwarded only where the gzip writer has already stepped aside

**Hijack.** Each of the five writers gains a `Hijack` method, so the type assertion and `ResponseController` both arrive at the same place — the unguarded path is closed by being replaced. The method:

1. refuses with `ErrCommitted` if any writer on the way has a status, a staged header snapshot, a buffered byte, has flushed, or if a `Set-Cookie` is staged in the header — the test the code comment asks for. An informational `1xx` already sent is allowed.
2. refuses with `ErrBodyUnread` if the request has a body that was not read to its end (below), and with an error that is `http.ErrServerClosed` while the server shuts down.
3. refuses with `ErrTooManyHijacked` past `BORGO_MAX_HIJACKED` (1,000 unless set; `0` for no limit), counted like `BORGO_MAX_SOCKETS` (`realtime_cap.go:36`): a taken connection has left every deadline borgo owns, so their number is bounded. Its `Close` gives the place back; one dropped without `Close` gives it back when it is collected.
4. marks every writer as taken, so that their deferred work does nothing: the gzip writer's `finish`, the recovery writer's commit, the security headers. A `Write` or a `Flush` on the old writer answers `http.ErrHijacked`. The request is recorded once, when the handler returns, in the counters, the access log and the trace: status `101`, and `hijacked: true` in the access log.
5. returns the connection, whose deadlines net/http cleared as it handed it over; the progress writer arms none again.
6. keeps the connection, by a weak pointer, with the server it came to: the server's `Shutdown` closes what its handlers took and still hold, which net/http does not.

A panic after a successful hijack is logged, counted and closes the connection; there is no response left to send a `500` on. `borgo.Hijack(w)` is the same call for code that prefers a function, and `borgo.OriginRefusal(r)` exports the relay's rule (`websocket.go:547`) — because the CSRF check does not cover a `GET` upgrade, and a hand-written websocket endpoint without an origin check is readable by any site the visitor opens.

**Files.** The gzip writer and the four others gain `ReadFrom`. It takes the kernel path only when all of these hold; otherwise it is `io.CopyBuffer` through `Write` with the pooled buffer, which is what happens today:

- the gzip writer is already in passthrough (decided at `WriteHeader`, as above), with a `Content-Length`;
- the source is an `*os.File`, or the `io.LimitedReader` over one that `ServeContent` passes;
- the connection's own writer offers `ReadFrom` — which the probe shows is true for HTTP/1.1 and false for every HTTP/2 stream.

The progress writer forwards in pieces of 32 KiB, moving the write deadline before each, so a download that keeps arriving is never cut and one that stops is — the rule `front_deadlines.go` holds for `Write`. 32 KiB and not the megabyte first proposed: it is what one `Write` of a copied download carried, so the reader slow enough to be cut and the one that is not are the same two readers as in 1.7; a megabyte asked of a client reading a few KiB a second would not arrive inside one write timeout. The gzip writer never hands the kernel more than the `Content-Length` the response declared: the kernel's copy is not counted against it as a `Write` is, and bytes past it would be read by the client as the start of the next response. The status writer counts the bytes `ReadFrom` returns. What reaches the wire is the same bytes with the same headers.

**What it buys, measured.** One 256 MiB file over loopback, `http.ServeFile`, the writer as the connection gives it against the same writer behind a wrapper that hides `ReadFrom`:

| Connection | Raw writer | Wrapped writer (today) |
| --- | --- | --- |
| HTTP/1.1, clear, Linux | 1,149 MiB/s; kernel CPU 257 ms, user 25 ms per download | 1,069 MiB/s; kernel 355 ms, user 38 ms |
| HTTP/1.1 over TLS, Linux | 555 MiB/s; 471 + 366 ms | 523 MiB/s; 500 + 386 ms |
| HTTP/1.1, clear, Windows | 470 MiB/s in one run, 634 in the next | 578, then 555: no difference that repeats |
| HTTP/2 over TLS | no `ReadFrom` to forward to | 189 MiB/s |

(CPU is server and client together, so the server's share of the saving is larger than the ratio shown.) The honest reading: over clear HTTP/1.1 — borgo behind a proxy, the deployment `borgo deploy init` writes — a large download costs about a quarter less kernel time and runs 7% faster. Over TLS the kernel cannot be handed the file, because the bytes must be encrypted in the process, and the difference is noise. Over HTTP/2 there is nothing to gain. So this is worth having for apps that serve large files from disk behind a proxy, and worth nothing if the front [terminates TLS itself](front-http2-tls-split.md).

**Cost.** Hijack: about 150 lines of Go across the five writers, the cap, the two exported functions, the record-once path; tests about 250. Files: about 120 lines and 200 of tests. Four days together. No dependency.

**Performance, and what stays equal.** A handler that neither hijacks nor serves a file from disk takes no new branch on its response: the methods exist and are not called. A request that has a body has its body watched for one question - was it read to its end - by a type that shares the recovery writer's allocation, so it costs one indirect call a `Read` and no allocation. One thing does change shape and must be measured: an app's `io.Copy(w, src)` now finds a `ReadFrom` on borgo's writer and calls it, where before it copied with its own buffer; for anything that is not a file on a passthrough response the method does the same copy through the same `Write`s with a pooled buffer, which removes an allocation of up to 32 KiB per call rather than adding work (the saving `docs/performance.md:238` recorded for assets). The gate: `BenchmarkStaticVouched31kB`, `BenchmarkStaticUnvouched31kB`, `BenchmarkStaticBrotli` and `BenchmarkStaticNotModified` against 1.7, plus two new ones written first and run on 1.7 for a baseline — a 64 MiB `ServeFile` through `borgo.Middleware`, and an `io.Copy` of a 1 MiB non-file reader. The table above becomes a script in `bench/tools`.

**Security surface, and how it is closed.**

- *Today's surface shrinks.* The silent, unguarded hijack is replaced by one that refuses after a write.
- *A taken connection is outside everything:* no deadline, no body cap, no security headers, no CSRF rule, not in `BORGO_MAX_INFLIGHT`. Closed as far as a framework can: the cap, the gauge (`borgo_hijacked_connections`), the origin helper, and the documentation's first sentence — from `Hijack` on, the handler is a server.
- *Smuggling through a half-taken connection:* bytes the client sent after the request's headers are in the returned `bufio.Reader`, as in net/http; borgo adds no buffer of its own between them. A request with a body is refused (`ErrCommitted`'s sibling, `ErrBodyUnread`) unless the handler read it, so that a body cannot be reinterpreted as a second protocol's first frame.
- *The file path sends exactly what `ServeContent` chose:* the range, the length and the name are decided before `ReadFrom` is called; the kernel path changes how the bytes move, not which. Path traversal and symlink rules stay where they are, in whoever opened the file.
- *Deadlines:* the 32 KiB pieces keep the slow-reader cut. Without them a client that stops reading a 4 GiB file would hold a connection with no deadline.

**Operations.** `borgo_hijacked_connections` and `borgo_hijacked_connections_max` (gauges), `borgo_hijacks_total{result="ok|committed|body|cap|shutdown|unsupported"}`, and the access log's `101` and `hijacked: true` for a taken connection. Requests served by the kernel path are counted with their bytes like any other; nothing in analytics changes. Failure mode worth knowing: behind HTTP/2 (if the front serves TLS) `Hijack` always answers `ErrNotSupported` — browsers open websockets over HTTP/1.1 on the same port regardless (checked in three engines for the note linked above), other clients may not.

**What breaks from 1.x.** One thing, deliberately: a handler that wrote and then hijacked through `ResponseController` used to succeed and lose its response; it now gets `ErrCommitted`. Upgrading line: *"`w.(http.Hijacker)` and `borgo.Hijack(w)` now work in a borgo handler, and refuse once the handler has written (`borgo.ErrCommitted`) — a hijack after a write used to succeed and drop what was written. `http.ServeFile` and `Uploads` downloads use sendfile on clear HTTP/1.1 connections."*

### B: the guarded `Hijack` only

As A without the file path. Three quarters of the value for a bit more than half of the code: it closes the silent failure, makes websocket libraries that assert `http.Hijacker` work under borgo's middleware, and leaves files as they are — which costs nothing that anyone measured as a problem. If the front is going to terminate TLS, this is all of A that still matters.

### C: a door around the writers

`borgo.HandleRaw("GET /api/tunnel", h)` mounts a handler outside the gzip, recovery and security-header writers, with the connection's own `ResponseWriter`. Simple, and it gives sendfile and hijack for free on those routes. But it makes a class of routes that silently lack the panic recovery, the cookie/cache guard (`borgo.go:331-344`), the headers and the counters; the unguarded `ResponseController` path stays open everywhere else; and "which of my routes are raw" becomes a thing to audit. Not recommended.

### D: stay as 1.x

Keep the FAQ's answer — a second `http.Server` beside borgo's — and correct its text: `ResponseController.Hijack` does succeed, unguarded, and should not be used after a write.

## What the recommended option does not do

- No hijack on HTTP/2, no websocket over HTTP/2.
- No websocket implementation for app handlers: `/ws` and `Push` remain borgo's realtime; `Hijack` is for a library or a protocol of the app's own.
- No sendfile over TLS or HTTP/2 (no kernel TLS), none for compressed responses, none for borgo's built assets (in memory already), none for a storage that is not a local file (S3 streams as now).
- No splice for proxied bodies: pages from the render service are copied as today.
- No deadline, cap or header on a connection once taken, beyond the count.
- It does not make `Hijack` work in a page action or a TypeScript route: those run in the render service.

## Test plan

- Hijack before any write: succeeds, by assertion and by `ResponseController`, on the api-only server and on the front; counted once; logged once.
- After `WriteHeader`, after a `Write` under and over the gzip threshold, after `Flush`, after a staged header only (a cookie set, nothing written): each `ErrCommitted`, and the staged response then completes normally.
- After a `103`: allowed. On HTTP/2: `ErrNotSupported`. With an unread body: `ErrBodyUnread`.
- The cap; a panic after a hijack; a handler that returns without closing the connection.
- A third-party websocket library's upgrade under `borgo.Middleware`, as an example test.
- Files: the bytes on the wire for `ServeFile` — whole, a range, several ranges, `HEAD`, `If-None-Match`, a gzip-accepting client — compared with a recording made on 1.7; the same through the front.
- That the kernel path is taken when it should be (a `net.Conn` test double that records `ReadFrom`) and not when gzip is active, the source is not a file, or the stream is HTTP/2.
- The slow reader: a client that reads 1 KiB/s keeps the download; one that stops is cut at the write timeout.
- The bench gate above.

## Attack list for the security round

1. Hijack races: two goroutines of one handler, one writing and one hijacking; a hijack during `Flush`.
2. A response split across the hijack: can any staged byte (a header, a cookie, a gzip header) reach the wire after the connection is the handler's?
3. Request smuggling: a pipelined second request, or a body, behind an upgrade request; `Content-Length` and `Transfer-Encoding` on an upgrade.
4. Cross-site websocket hijacking against an example handler that forgot `OriginRefusal`: does `borgo doctor` or the docs' example make the omission visible?
5. Exhaustion: `BORGO_MAX_HIJACKED` connections held open and silent; the same from one address.
6. The file path: a range that ends past the file; a file truncated or replaced while it is being sent; a symlink swapped after `Open`; a `Content-Length` the handler set that disagrees with the file.
7. Slow loris on downloads: thousands of clients each reading one byte a minute of a large file.
8. The record-once path: a hijacked request counted twice, or never, or with the staged status.

## Size and dependencies

**Small** (B alone is smaller). No dependency on the new renderer or on packages. If [TLS in the front](front-http2-tls-split.md) is taken, do the hijack half first — that note's websocket result relies on the relay's hijack, which this makes the guarded path too.

## The decision

The question was whether 2.0 gets **A** (a guarded `Hijack` through every writer, and sendfile for files on clear HTTP/1.1), **B** (the guarded `Hijack` only), **C** (a `HandleRaw` door around the writers — not recommended), or **D** (nothing, with the FAQ corrected). The owner chose **A**.

## Built, and what differs from the proposal

- **Pieces of 32 KiB, not 1 MiB**, for the reason given under A. The table of measurements above is of the raw writer against a writer that hides `ReadFrom`; it was not repeated with the pieces, and the bench gate named under A has not been run yet: both are owed before the numbers are quoted for 2.0.
- **A taken connection is recorded as `101` with `hijacked: true`**, always. The proposal had the status depend on whether the handler then writes a `101`; what a handler writes to a connection it owns is not something a writer can see.
- **The shutdown closes taken connections**, and a hijack during a shutdown is refused. The proposal bounded them by the count alone. One case is declared and not closed: on a server borgo did not start (`&http.Server{Handler: borgo.Middleware(mux)}`), the shutdown is armed by the first connection a handler takes on it, and that first one, taken while `Shutdown` is already running, is not closed by it — net/http offers no way to ask whether a server is shutting down. `Serve` and `ServeContext` arm their servers before the first request.
- **The body that decides `ErrBodyUnread` is the connection's**: where a middleware read the body whole and handed the handler a copy, the writer nearest the connection is the one that answers.
- **The relay takes its sockets through the same guard** and is not a handler's hijack: counted against `BORGO_MAX_SOCKETS`, not against `BORGO_MAX_HIJACKED`, and recorded as in 1.7.
- **An unvouched asset of `public/` read from the disk** takes the kernel path too, through the front's writers; the proposal listed built assets as out of scope, and the vouched ones, held in memory, still are.
- **The refusals have codes**: `BORGO_E3101` to `BORGO_E3104`, and `borgo upgrade` has the step `2.0/hijack-after-write`, which names every `.Hijack()` call for a person to look at.
- **After the security review** (fixed, each with its test in `hijack_review_test.go`): a taken connection gives its place in `BORGO_MAX_INFLIGHT` back and stops its handler timeout at the hijack, also when the handler serves it before returning; one client address holds a tenth of `BORGO_MAX_HIJACKED` and each taken connection counts against `BORGO_MAX_CONNECTIONS_PER_CLIENT` (`borgo.ErrTooManyFromClient`, `BORGO_E3105`); an upgrade carried by the front's or a mirror's `ReverseProxy` and the relay's own handshake are not a handler's hijack and send the staged `Set-Cookie` on the `101`; a `Hijack` that panics in `net/http` leaks no place; an empty file leaves the response uncommitted; only a regular file takes the kernel path in pieces; the shutdown closes taken connections together, two seconds at most for each; the attempt survives a third-party writer that has both `Hijack` and `Unwrap`; `borgo upgrade` names library upgrades and reverse proxies.
- **Two limits stated and not closed.** A third-party writer with a `Hijack` and **no `Unwrap`** between two of borgo's writers hides the writer under it: the attempt begins again there as a handler's, so the relay behind such a wrapper is counted against `BORGO_MAX_HIJACKED` and recorded as taken. Nothing identifies the writer underneath without `Unwrap`, and the wrappers in common use (chi, httpsnoop) have one. And `ErrBodyUnread` believes the `io.EOF` of the body the nearest recovery writer saw: on `&http.Server{Handler: outer(borgo.Middleware(mux))}` an outer middleware that replaced `r.Body` with a reader ending early lets a handler hijack with the rest of the body still on the connection. Only the sender's own connection is desynchronised, borgo's own body wrappers pass the real end through, and the connection's true body is not reachable from a writer once somebody replaced it - so it is documented here and left.
- **Not built here:** the script in `bench/tools` for the table, the two new benchmarks, and the example test with a third-party websocket library — the test in its place upgrades as those libraries do (asserts `http.Hijacker`, checks for early bytes, writes its own `101`) with no dependency added. The attack list above is the security round's.

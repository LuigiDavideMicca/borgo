# API reference and stability audit

Every public surface borgo has, catalogued from the source, with a stability marker on each entry. This page exists for two reasons: so you can tell at a glance whether something you are about to depend on is a promise or an experiment, and so the project can see how much unfinished surface stands between here and 1.0.

The rules those markers will mean once 1.0 ships are in [api stability](api-stability.md). What borgo will and will not grow into is in [VISION.md](../VISION.md).

## How to read this

| Marker | Meaning |
| --- | --- |
| **stable** | We intend to keep it, with this name and this shape, through all of 1.x. |
| **provisional** | Shipped and usable, but the name or the signature may still change in a minor. Use it; expect a migration note. 1.4 made stable everything earlier minors and 1.4 itself had marked so; 2.0 marks its new packages - `mail`, `account`, `totp`, `passkey` - and its additions to `jobs`. |
| **deprecated** | Still works exactly as before, with a named replacement. Removed only in a major, after at least two minors carrying the warning: see [api stability](api-stability.md#deprecation-policy). |
| **internal** | Exported for mechanical reasons — the generated code imports it, or a sibling module needs it. Not for application use, not covered by the stability promise, may change in any release. |

Anything not listed here is not public, whatever its capitalization.

What is catalogued below: the Go exports (struct fields and interface methods included), the TypeScript exports across six entry points, the environment variables, the `borgo` subcommands plus `create-borgo` and `borgogen`, and the file conventions. Deliberately without totals — no test counts any of them, so a number here would go stale between two commits while the tables underneath stayed right. The [findings](#findings) at the end say what to do about each entry still marked internal.

## Go: `github.com/LuigiDavideMicca/borgo`

The module is the repository root. It has zero runtime dependencies; `golang.org/x/tools` is required only by `cmd/borgogen`.

### Routing and server

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Handle(pattern string, h http.HandlerFunc)` | Registers a handler under a `"METHOD /path"` pattern. Panics on a malformed pattern, a nil handler, a duplicate, or a call after `Serve`. | stable |
| `HandleCrossSite(pattern string, h http.HandlerFunc)` | New in 1.6. `Handle` for a `POST` any site may send: the CSRF check lets it through, and the request comes with no cookies and no session. Panics on another method. See [a route other sites may post to](security.md#a-route-other-sites-may-post-to). | stable |
| `Serve()` | Mounts every registered route, adds `GET /healthz` unless an app route claims it, listens: under `borgo start` or `borgo dev` on `PORT`, the public port, with `API_PORT` on loopback for the render service; with no render service, an api-only app, on `API_PORT` on every interface, handles signals and graceful shutdown. Blocks, and calls `log.Fatal` if the listener fails. | stable |
| `ServeContext(ctx) error` | The same server, ended by cancelling `ctx` and returning the error instead of exiting. For embedding in a larger program, and for tests. | stable |
| `Middleware(h http.Handler) http.Handler` | The chain `Serve` installs around its own routes — panic recovery, gzip, and the guard that makes a response carrying `Set-Cookie` say `Cache-Control: private` as its headers commit. For an app mounting borgo handlers on a mux of its own; `Serve` is defined in terms of it. | stable |
| `CheckEnv() error` | The startup validation `Serve` and `ServeContext` run: `BORGO_HASH_SLOTS`, `SESSION_SECURE`, the push variables, `SESSION_SECRET` length — and since 2.0 its absence in production, in an app that [uses sessions](auth-and-sessions.md#sessions) — and since 1.1 `BORGO_HOST`, `BORGO_MAX_INFLIGHT`, `BORGO_HANDLER_TIMEOUT`, `BORGO_ACCESS_LOG`, `BORGO_LOG_FORMAT`, `BORGO_SHUTDOWN_DELAY` and the keys of `SESSION_SECRET_PREVIOUS`, and since 1.3 `BORGO_COUNTRY_HEADER`, `BORGO_COUNTRY_ORDER` and `BORGO_GEOIP_DB`, whose file it reads. It also refuses a malformed `BORGO_SECURITY_HEADERS`, `BORGO_CSP`, `BORGO_HSTS`, `BORGO_PERMISSIONS_POLICY`, `BORGO_NOINDEX`, `BORGO_LOGIN_ATTEMPTS`, `BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS` and `BORGO_WS_ALLOW_NO_ORIGIN`. For an embedder that never calls either and still wants a typo to fail at boot rather than on the first request. | stable |
| `Hijack(w http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error)` | New in 2.0. Takes the connection of a response nothing was written on - the same guard `w.(http.Hijacker).Hijack()` and `http.ResponseController` reach in a borgo handler. From there on the handler is a server: no deadline, body cap, security header or in-flight count follows the connection; it is counted against `BORGO_MAX_HIJACKED`, its `Close` gives the place back, and the server's shutdown closes it. The connection is a wrapper with a `NetConn()` for the one underneath. Refuses with `ErrCommitted`, `ErrBodyUnread`, `ErrTooManyHijacked`, `ErrTooManyFromClient`, an error that is `http.ErrServerClosed` during a shutdown, or one that is `http.ErrNotSupported` on HTTP/2; the response is untouched after a refusal. See [taking the connection](realtime.md#taking-the-connection). | stable |
| `OriginRefusal(r *http.Request) string` | New in 2.0. Why the request's `Origin` is not this server, or `""`: the rule `/ws` admits a handshake by, for a handler that upgrades a connection itself - the CSRF check does not cover a `GET`. The scheme a proxy states is believed from `BORGO_TRUSTED_PROXIES` alone; no `Origin` is a refusal unless `BORGO_WS_ALLOW_NO_ORIGIN` admits it. | stable |
| `ErrCommitted` | What `Hijack` answers once the response has begun: a status, a body byte, a flush, or a staged `Set-Cookie`. [`BORGO_E3101`](errors.md#borgo_e3101). | stable |
| `ErrBodyUnread` | What `Hijack` answers for a request whose body was not read to its end. [`BORGO_E3102`](errors.md#borgo_e3102). | stable |
| `ErrTooManyHijacked` | What `Hijack` answers when the process holds `BORGO_MAX_HIJACKED` taken connections. [`BORGO_E3103`](errors.md#borgo_e3103). | stable |
| `ErrTooManyFromClient` | What `Hijack` answers when the client's address holds its share of taken connections: a tenth of `BORGO_MAX_HIJACKED`, or `BORGO_MAX_CONNECTIONS_PER_CLIENT` with its sockets and streams. Answer `429`. [`BORGO_E3105`](errors.md#borgo_e3105). | stable |
| `Version` | The released version this binary was built from, kept honest by a test that reads the release manifest. | stable |

`Serve` was provisional in 0.20 only in its *shape*: returning nothing and calling `log.Fatal` made it impossible to embed or to exercise from a test. 0.21 added `ServeContext` beside it rather than changing it, so both are stable and `Serve` stays the one you want when the process exists to be the server.

### Readiness, logs and metrics

New in 1.1. See [deploy](deploy.md#health-and-metrics) for what each is for.

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Ready(name string, check func(ctx context.Context) error)` | Registers something the app cannot serve without: `GET /readyz` answers `503` for as long as `check` returns an error, panics, or takes more than two seconds. The check runs on every probe, so it has to be a ping and not a query. Call `Ready` from `init` or `main`, before `Serve`; it panics on an empty name, a nil check, or a name registered twice. | stable |
| `RequestID(r *http.Request) string` | The id of the request: the one in the `X-Request-Id` response header and in the access log. A call a loader or an action makes on the internal listener carries the id of the page request it belongs to. Empty for a request borgo did not receive itself — a handler called from a test. | stable |
| `Log(r *http.Request) *slog.Logger` | The default `slog` logger with `request_id` on every record it writes, and since 1.4 `trace_id`; the default logger itself when the request has neither. | stable |
| `LogContext(ctx context.Context) *slog.Logger` | New in 1.5.0. `Log` for code that holds a context and no request - a goroutine a handler started, a job, a sweep: the `request_id` and `trace_id` the context carries, under the same names; the default logger itself for a context no request made, and for `nil`. `Log(r)` is `LogContext(r.Context())`. See [request ids and logs](deploy.md#request-ids-and-logs). | stable |
| `TraceID(r *http.Request) string` | New in 1.4. The W3C trace id of the request, 32 lower-case hex digits: a trusted proxy's `traceparent`, or a new trace. The `trace_id` of the access log and of `Log(r)`; a call a loader or an action makes carries its page request's. Empty for a request borgo did not receive itself. See [traces and Server-Timing](deploy.md#traces-and-server-timing). | stable |
| `Traceparent(r *http.Request) string` | New in 1.4. The `traceparent` for a call this request makes to another service, `00-<trace id>-<span id>-<flags>`, so that the call is a child of the request's span. Empty when the request has no trace. The request's own `Traceparent` and `Tracestate` headers say the same. | stable |
| `OnPanic(f func(r *http.Request, v any, stack []byte))` | Registers a function that is told when a handler panics, in addition to the log line and the `500` borgo writes. There is one hook: a second call replaces the first. It runs on the request's goroutine before the `500` is written; a hook that panics is logged and the `500` is still written. | stable |
| `NewCounter(name, help string) *Counter` | A counter of the app's own, written out after borgo's on `/metrics`. The name is lower-case letters, digits and underscores; one that starts with `borgo_`, or is made twice, panics. | stable |
| `Counter` | What `NewCounter` returns: `Inc()` counts one, `Add(n int64)` counts `n`, and a negative `n` is ignored. | stable |
| `NewGauge(name, help string, read func() int64)` | New in 1.6. A number that goes up and down, read at each scrape of `/metrics`. Names as for `NewCounter`. | stable |
| `NewGauges(name, help, label string, read func(ctx) (map[string]int64, error))` | New in 1.6. `NewGauge` with one number per value of a label - jobs waiting per kind - for at most 100 values; the smallest past that are summed under `other`. An error, a panic or more than two seconds leaves the gauge out of that scrape. See [health and metrics](deploy.md#health-and-metrics). | stable |
| `NewHistogram(name, help string, buckets ...float64) *Histogram`, `(*Histogram).Observe(v float64)` | New in 1.6. Counts values under the given upper bounds, 1 to 50 of them in ascending order, for a p95 on `/metrics`. `Observe` allocates nothing. | stable |

### Responses

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `JSON[T any](w, status int, v T)` | Writes `v` as a JSON response. The type parameter is what `borgogen` reads to type the route's response for TypeScript. | stable |
| `Error(w, status int, v any)` | Writes `v` as a JSON response the typed bridge never reads: what an error helper that takes its status as a parameter calls, so a refusal does not join the type of every route that can refuse. | stable |
| `Bind[T any](r) (T, error)` | Decodes the request body as JSON into `T`, capped at 1 MB. Requires `Content-Type: application/json` — a missing header is rejected like a wrong one. Since 1.5.0 a NUL character (U+0000) in any string of the value - a field, an element, a map's key or value, at any depth - is refused, naming the field: no text a person types holds one, and Postgres refuses it. `[]byte` and `json.RawMessage` are bytes, not text, and carry one as sent. Types the route's request body for TypeScript. | stable |
| `BindMax[T any](r, limit int64) (T, error)` | `Bind` with an explicit byte cap; `limit <= 0` disables it. | stable |
| `BindValid[T any](r) (T, error)` | `Bind`, then the form's own judgement: a `T` with a `Validate() error` method, on the value or on its pointer, is asked after decoding, and what it returns is the error. For a `T` without one, `BindValid` is `Bind`. `borgogen` reads it as it reads `Bind`. | stable |
| `Invalid` | `map[string]string`, a refusal that names fields: each field mapped to what is wrong with it. An `error`; `BindError` and `Signup` write it as 422 `{"error": "some fields are not acceptable", "fields": {...}}`. | stable |
| `(Invalid).OrNil() error` | What `Validate` returns: `nil` when the map is empty. An empty `Invalid` returned directly is a non-nil error. | stable |
| `BindError(w, err error)` | Answers a `Bind` error with the right status: 413 oversized, 415 missing or non-JSON content type, 400 otherwise - since 1.5.0 a NUL character (U+0000) in any text of the body among them, with the field named. An `Invalid` from `BindValid` is a 422 `{error, fields}`, and a `Refuse` its own status and body. The same for `BindMultipart`, where 413 also covers the parser's limits (1000 parts, about 18 MiB of text), 415 is a content type that is neither `multipart/form-data` nor JSON, and 500 is a form type no part can fill, or an upload the server could not write to disk; since 1.6 also a file `Receive` read whole and its store did not take. | stable |
| `BindMultipart[T any](r) (T, error)` | Decodes a `multipart/form-data` body into a struct, capped at 32 MiB: text parts into string, bool, integer, float and `[]string` fields by their json name, files into `File`, `*File` or `[]File`. A JSON body is read too, with every `File` zero: the client sends one when the form holds no file. Types the route's request body with the files as `Blob`. A field type no part can fill is a 500 on every request, named in the log. | stable |
| `BindMultipartMax[T any](r, limit int64) (T, error)` | `BindMultipart` with an explicit byte cap; `limit <= 0` disables it - then a request's file parts go to the temporary directory for as long as the client sends, so on a route anyone can reach a stranger can fill the disk: keep no cap for uploaders a sign-in trusts. | stable |
| `Uploads{Dir, Types}` | Stores uploaded files in `Dir` (created 0700) and serves them back. `Types` lists the sniffed media types accepted; empty accepts any. | stable |
| `(*Uploads).Save(f File) (Stored, error)` | Sniffs the bytes, stores the file under a random key, returns what it learned. `ErrNoUpload` for an empty field, `ErrUploadType` for a type `Types` does not list; a failed write leaves nothing. | stable |
| `(*Uploads).Serve(w, r, s Stored)` | Answers with the file after the caller's authorization: sniffed type, `nosniff`, `Cache-Control: private, no-cache`, a sandboxing CSP, inline only for PNG, JPEG, GIF and WebP. Ranges and conditionals work, and the file is never compressed, whole or in part, so a resumed download counts the bytes it received; an unknown key, or one naming a link, is a 404. | stable |
| `(*Uploads).ServePreview(w, r, s Stored)` | `Serve` for a file a page shows in a frame: a PDF goes out `inline`, with `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` in place of the sandbox, so a page from the same origin may frame it and no other may. Every other type is served exactly as `Serve` serves it. | stable |
| `(*Uploads).Remove(key string) error` | Deletes a stored file; a missing one is not an error, a key `Save` could not have made is. | stable |
| `Stored{Key, Name, Type, Size}` | What `Save` returns and `Serve` takes: keep it beside the file's owner. `Name` is the client's, cleaned for display; `Type` is sniffed. | stable |
| `ReadEnv(vars []EnvVar) (map[string]any, error)` | Reads the app's server variables with `env.ts`'s rules and messages, for the generated `env/env.gen.go`; not written by hand. See [the Go half](environment.md#the-go-half-reads-the-same-contract). | stable |
| `EnvVar{Name, Type, Optional, Default, Validated}` | One server variable of `env.ts`, as the generated package declares it. | stable |
| `(*Uploads).SaveReader(name string, r io.Reader, max int64) (Stored, error)` | `Save` for bytes that did not arrive in a form — a file the server fetched or generated — with the same sniffing, `Types` and random key. Takes at most `max` bytes, and the limit is not optional: one byte more is `ErrUploadTooLarge`, and nothing is left behind. | stable |
| `ErrNoUpload`, `ErrUploadType` | The two refusals of `Save` a handler answers itself, usually with 400 and 415. | stable |
| `ErrUploadTooLarge` | `SaveReader`'s refusal of more bytes than it was told to take, usually a 413. Since 1.4 `Receive`'s too, and `BindError` answers it 413 and `ErrUploadType` 415. | stable |
| `Uploads.Store` | New in 1.4. A [`storage.Store`](storage.md) the files are kept in, in place of `Dir`: the sniffing, `Types`, the keys and `Serve`'s headers are the same. `Serve` answers 503 when the store does not. | stable |
| `Uploads.Prefix` | New in 1.5.0. The folder of the store, or of `Dir`, the files are kept in: `"avatars/"`. Lower-case letters, digits, dots, dashes and underscores in segments joined by slashes; refused otherwise. `Stored.Key` never carries it. See [folders, and copies of a file](storage.md#folders-and-copies-of-a-file). | stable |
| `(*Uploads).SaveContext(ctx, f File) (Stored, error)`, `(*Uploads).SaveReaderContext(ctx, name, r, max) (Stored, error)` | New in 1.5.0. `Save` and `SaveReader` with a context the store writes with: a client that leaves ends the write, and nothing is kept. | stable |
| `(*Uploads).SaveAs(ctx, key, name string, r io.Reader, max int64) (Stored, error)` | New in 1.5.0. `SaveReaderContext` under a key the app chose - a file's key and a suffix, `<key>.640` - for a copy of a file it keeps; written again whole when made again. `Serve`, `ServePreview`, `SignedURL` and `Remove` take such keys. | stable |
| `Uploads.MaxSize` | New in 1.4. The most bytes one file may have, for `Receive`; 0 is what `BORGO_MAX_BODY` allows. | stable |
| `(*Uploads).Receive(w, r) (*Received, error)` | New in 1.4. Reads a `multipart/form-data` body as it arrives and stores each file as `Save` would, without holding or spilling it; text fields in `Values`. Bounded by `BORGO_MAX_BODY`, `MaxSize`, 1000 parts, 64 files and 1 MiB of text; on any refusal every file it stored is removed. `BindError` answers its errors ([a form received as it streams](storage.md#a-form-received-as-it-streams)). | stable |
| `Received{Values, Files}`, `(*Received).File(field) (Stored, bool)` | New in 1.4. What `Receive` read: text fields, and the stored files by field in order; `File` is the first of a field. | stable |
| `(*Uploads).Open(ctx, key string) (storage.Object, error)` | New in 1.6. Reads back a file `Save` kept, from `Dir` or the store, below `Prefix`; the caller closes it. `storage.ErrNotFound` for a file that is not there and for a key `Serve` would answer 404. See [folders, and copies of a file](storage.md#folders-and-copies-of-a-file). | stable |
| `(*Uploads).SignedURL(ctx, s Stored, ttl) (string, error)` | New in 1.4. An address the file downloads from without the app until `ttl` (1 s to 7 days), with the sniffed type and `Serve`'s disposition, for a `Store` that signs (`storage.Signer`); `storage.ErrUnsupported` otherwise. A bearer token. | stable |
| `File` | One uploaded file: `Name` and `ContentType` as the client sent them (claims, not evidence), `Size`, and `Open()` for the bytes, valid until the handler returns. | stable |
| `Cache(w, maxAge time.Duration, staleWhileRevalidate ...time.Duration)` | Marks the response publicly cacheable; downgrades to `private` if the response already carries `Set-Cookie`. | stable |
| `NoCache(w)` | Marks the response `no-store`. | stable |

`Cache` was provisional until 1.0 because of the variadic third parameter, which is Go's idiom for "I did not want to define an options type" and cannot grow a second option without another one; 1.0 kept the shape and made it stable ([finding 3](#duplicated-apis)).

### Sessions

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `SetSession(w, v any, maxAge time.Duration) error` | Stores `v` JSON-encoded and HMAC-signed in the `borgo_session` cookie. The expiry is signed too. Errors if the cookie would exceed 4 KB. | stable |
| `GetSession[T any](r) (T, bool)` | Verifies signature and expiry and decodes into `T`. False for missing, tampered, expired — or ambiguous (two valid cookies). | stable |
| `ClearSession(w)` | Deletes the session cookie. | stable |
| `RenewSession[T any](w, r, olderThan, maxAge time.Duration) bool` | Writes the session again, lasting `maxAge` from now, when the one the request carries was issued more than `olderThan` ago; reports whether it wrote one. For a session that lasts for as long as it is used; call it from the app's middleware. A session `CheckSession` refuses is not renewed. | stable |
| `WithSession(r *http.Request, v any) *http.Request` | The request as one made by `v`: `GetSession` on it reads `v`, whatever cookie it carries. For `api/middleware.go` when it has authenticated a request its own way, a bearer token above all. Nothing is checked and no cookie is written. See [a session that did not come in a cookie](auth-and-sessions.md#a-session-that-did-not-come-in-a-cookie). New in 1.1. | stable |
| package `borgotest` | `Request`, `As`, `SetPath`, `Do` and an `Answer` with `Status`, `JSON`, `Cookie`: a handler called from a test as a page calls it. And `borgo-framework/testing`: `loaderContext`, `actionContext`, `refused`, and since 1.3 `messageParity`, the comparison `borgo i18n check` makes ([checking the files](i18n.md#checking-the-files)). See [testing your app](testing.md). New in 1.1. | stable |
| `CheckSession(check func(r *http.Request, s SessionInfo) bool)` | Registers the one check Go runs on every session whose signature and expiry verified, before anything reads it: `GetSession`, `Authed`, and the session handed to the render service. `false`, or a panic (logged), makes the request one without a session; the cookie is not rewritten. Runs at most once per request under `Serve`. Panics on `nil`, on a second registration, and after `Serve`. See [revoking sessions](auth-and-sessions.md#revoking-sessions). | stable |
| `SessionInfo` | What the check sees: `IssuedAt time.Time`, to the millisecond (the Unix epoch for a session written before 0.30), and `Data json.RawMessage`, the stored JSON — decode it, do not modify it. | stable |
| `ErrNoSessionSecret` | Returned by `SetSession` when there is no usable `SESSION_SECRET` — unset, **or set to fewer than 32 bytes**, which `sessionSecret()` reports as absent deliberately so that every guard covering the missing case covers the weak key too. In practice only the unset case reaches a running handler, and since 2.0 only under `borgo dev` or where the boot was not told of the sessions: `Serve` refuses to boot on a short secret, and on an absent one in an app that uses sessions. | stable |
| `UsesSessions(where string)` | New in 2.0. Says the app signs or reads sessions, so that a production boot without `SESSION_SECRET` is refused (`CheckEnv`, and so `Serve` and `ServeContext`) and `borgo dev` warns. `where` is repeated in the refusal. borgogen writes the call into `api/borgo.gen.go` when `api/` uses `SetSession`, `GetSession`, `Authed`, `Auth`, `Signup`, `CheckSession` or the `oidc`, `saml` or `ldap` module; call it yourself, before `Serve`, only for sessions written in a package borgogen does not read. | stable |

### Auth

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Auth[U any]` | Struct wiring an app's user store to ready-made login/logout/register handlers over the session. | stable |
| `Auth.Lookup func(ctx, username) (U, string, error)` | Required. Returns the user and its stored password hash. Any error reads as invalid credentials. | stable |
| `Auth.Register func(ctx, username, hash string) (U, error)` | Optional. Without it, `RegisterHandler` answers 404. Return `ErrUserExists` for a taken name. | stable |
| `Auth.Principal func(u U) any` | Optional, and set it: maps the user to what the session stores and the login and register responses return. Without it the whole user is both, a password hash included. | stable |
| `Auth.MaxAge time.Duration` | Session lifetime; default 7 days. | stable |
| `Auth.Hasher PasswordHasher` | Password hasher; default `DefaultHasher()`. | stable |
| `Auth.Rehash func(ctx, username, hash string) error` | Optional. Stores a new hash for a user whose stored hash is out of date, as judged by the `Hasher` when it is also a `Rehasher`. Called after a successful sign-in, with the verified password hashed afresh; an error is logged and the sign-in stands. | stable |
| `Auth.LimitStore LimitStore` | New in 1.4. Optional. Where `LoginHandler` counts an address's failed sign-ins, under `borgo.login:<address>`, for instances that share the count; nil is the process's own book. Counted before the password is looked at and given back for a sign-in that was not a failure when the store is a `LimitForgiver`; a store that fails refuses the sign-in `503` with `Retry-After: 1`. | stable |
| `Auth.OnEvent func(r *http.Request, e AuthEvent)` | Optional. Told of every sign-in, failed sign-in, refused sign-in, sign-out and new account these handlers see. Runs on the request's goroutine before the response is written; a panic in it is logged and the response is unchanged. | stable |
| `Auth.OnLogout func(r *http.Request, s SessionInfo) error` | New in 1.5.0. Optional. Ends the session on the server, for an app that keeps a record of its sessions: `LogoutHandler` calls it with the session the request carries, signature and expiry verified, before it clears the cookie, and not at all without one. An error or a panic is logged and answered `503` with `Retry-After: 1`, the cookie kept and no `logout` event reported. A borgo session is a signed cookie the server keeps no copy of: without this and a [`CheckSession`](auth-and-sessions.md#revoking-sessions) that refuses what it wrote, a sign-out ends the session in that browser alone. See [ending a session on the server](auth-and-sessions.md#ending-a-session-on-the-server-onlogout). | stable |
| `AuthEvent{Kind, Username, Client, At}` | What `OnEvent` is told. `Username` is what the client sent, cut to 256 bytes and with control characters replaced by spaces — empty for `AuthLoginLimited` and `AuthLogout` — and `Client` is `ClientIP`'s answer for the request. | stable |
| `AuthEventKind` | A string: `AuthLogin` (`"login"`), `AuthLoginFailed` (`"login_failed"`), `AuthLoginLimited` (`"login_limited"`), `AuthLogout` (`"logout"`), `AuthRegistered` (`"registered"`). | stable |
| `Rehasher` | Interface a `PasswordHasher` may also satisfy: `NeedsRehash(hash string) bool`. The default hasher satisfies it, and answers `true` for a PBKDF2 hash with fewer iterations than it uses today. | stable |
| `(*Auth[U]).LoginHandler` | Verifies credentials, starts a session, responds with the principal. 503 + `Retry-After` when the hash queue is saturated; 429 + `Retry-After` for an address that failed `BORGO_LOGIN_ATTEMPTS` times in a minute, until the minute is over. An attempt is counted when it is let in and given back when the password was right; since 1.1 an IPv6 address is counted by its /64. | stable |
| `ClientIP(r *http.Request) string` | The address a request came from, to count or log by: the peer, unless the peer is a proxy named in `BORGO_TRUSTED_PROXIES` — then the last address in `X-Forwarded-For` that is not a trusted proxy. Never the header's first entry, which is the client's own claim. | stable |
| `(*Auth[U]).LogoutHandler` | Calls `OnLogout` when there is one and the request carries a session, then clears the session cookie, 204. | stable |
| `(*Auth[U]).RegisterHandler` | Hashes, creates, starts a session, 201. 409 for a taken username. `Signup` over `Credentials` alone. | stable |
| `Signup[U, S SignupForm](a *Auth[U], register func(ctx, form S, hash string) (U, error)) http.HandlerFunc` | The register handler for a body of the app's shape: any struct embedding `Credentials`, decoded with `Bind` and handed to `register` beside the password's hash. Same answers as `RegisterHandler`; the typed bridge reads `S` as the route's request type. | stable |
| `Refuse(status int, body any) error` | The error a `Signup` form's `Validate() error`, or its register function, returns to answer with that status (400-599, else 400) and JSON body instead of borgo's; what it returns is a `*Refusal{Status, Body}`, exported with it. A form's `Validate` runs before the password is hashed. Since 1.1 a `Validate` that `BindValid` calls may return it too, and one that returns an `Invalid` is answered 422 with its fields. | stable |
| `SignupForm` | What `Signup` accepts: a struct embedding `Credentials` by value. The interface's method is unexported, so embedding is the way to satisfy it; the compiler also admits a pointer, an interface or an embedded `*Credentials`, and `Signup` refuses those by name where it is built, since a body of `null` would leave the promoted method a nil to call. | stable |
| `WithHashSlot(w http.ResponseWriter, r *http.Request, hash func()) bool` | Runs `hash` while holding one of the slots that `LoginHandler` and `Signup` do their hashing in, for a handler of your own that hashes or verifies a password: a password change, a confirmation before deleting an account. Reports `false` when the request was shed — a 503 with `Retry-After`, already written, once it has queued for five seconds — or the client left before its turn; in both cases, just return. | stable |
| `Authed(next http.HandlerFunc) http.HandlerFunc` | Guards an API route: 401 JSON without a valid session. `borgogen` sees through the wrapper, so the route keeps its types. | stable |
| `Credentials` | The `{username, password}` JSON body the login and register handlers decode. | stable |
| `ErrUserExists` | Sentinel for `Auth.Register`, answered as 409. | stable |
| `PasswordHasher` | Interface: `Hash(password) (string, error)`, `Verify(password, hash) bool`. | stable |
| `DefaultHasher() PasswordHasher` | Returns the PBKDF2-SHA256 hasher used when `Auth.Hasher` is nil. | stable |

`Auth.Principal` returns `any` in a struct that is otherwise generic over `U` — the one place in the Go API where a type is thrown away — and was provisional for that reason until 1.4, which kept the shape and made it stable. `DefaultHasher` was a package-level *variable* of interface type until 0.21, which meant any code in the process could reassign it and silently change hashing for every `Auth` that did not set `Hasher`; it is a function now, and to use another algorithm you set `Hasher` on the `Auth` you own.

### The database pool

New in 1.5.0. See [a pool that runs dry](database.md#a-pool-that-runs-dry).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `PoolConn(ctx context.Context, db *sql.DB, wait time.Duration) (*sql.Conn, error)` | New in 1.5.0. One connection of a `database/sql` pool, waiting at most `wait` for one: past it `ErrPoolBusy`, for a `503` with `Retry-After`, where `db.Conn` waits for as long as the request's context lives. Only the wait is bounded; close the connection to give it back. `wait <= 0` is no bound. See [a pool that runs dry](database.md#a-pool-that-runs-dry). | stable |
| `ErrPoolBusy` | New in 1.5.0. What `PoolConn` returns, wrapped with the wait and the pool's use, when no connection came free in time. A request whose own context ended first gets that error instead. | stable |

### Middleware and request values

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `With(r, key string, value any) *http.Request` | Returns `r` carrying `value` under `key` for the handlers behind the middleware that set it. Stays in the Go process. A derived request leaves its parent's values alone. See [middleware and authorization](middleware-and-authorization.md#handing-a-decision-on-with-value-forward). | stable |
| `Forward(r, key string, value any) *http.Request` | `With`, and the value also reaches the render service: `middleware.ts`, loaders and actions read it in `locals`. Must encode as JSON, and everything forwarded must fit in 16 KiB encoded; either failure answers `500` rather than rendering without it. | stable |
| `Value[T any](r, key string) (T, bool)` | Reads what `With` or `Forward` set. False when nothing was set or the value is not a `T`. | stable |
| `Limit(most int, per time.Duration, key func(*http.Request) string) func(http.HandlerFunc) http.HandlerFunc` | Wraps a handler so that one key is answered at most `most` times in `per`; past that it gets 429 with `Retry-After` until the window is over. `key` says what a request is counted under — `ByClient` when nil — and a request it returns `""` for is not counted. Counts are kept in this process, and each call to `Limit` keeps its own. Panics unless both numbers are positive. `borgogen` does not read through it: a route mounted as `Limit(...)(h)` keeps serving and its types are `unknown`. | stable |
| `ByClient(r *http.Request) string` | The key `Limit` counts by when given none: `ClientIP`'s answer, with an IPv6 address reduced to its /64. | stable |
| `LimitWith(o LimitOptions) func(http.HandlerFunc) http.HandlerFunc` | New in 1.4. `Limit` with its options named, and a `Store` the count is kept in: with a store every instance shares, a client meets the limit once. A store that fails, or takes more than two seconds over one `Take`, answers `503` with `Retry-After: 1` and logs the error with the request's id. Panics on a count or a window that is not positive, and on a `Store` without a valid `Name`. See [a count every instance shares](security.md#a-count-every-instance-shares-borgolimitwith). | stable |
| `LimitOptions{Most, Per, Key, Store, Name}` | New in 1.4. What `LimitWith` takes: the count and the window, the key (`ByClient` when nil), the store (a book of the call's own in memory when nil) and the limit's name in the store - letters, digits and `._-`, at most 64, required with a `Store`, the same on every instance that shares the count. | stable |
| `LimitStore` | New in 1.4. Interface: `Take(ctx, key string, most int, per time.Duration) (wait time.Duration, err error)` counts one for `key` in a fixed window of `per` opened by its first count, and says how long to wait - zero to go on. The check and the count are one step. `ctx` is the request's, with two seconds to answer in. | stable |
| `NewMemoryLimitStore() *MemoryLimitStore`, `MemoryLimitStore` | New in 1.4. A `LimitStore` in this process's memory, bounded as `Limit`'s book is; `Take` and `Forgive` never fail. One shared by several `LimitWith`s keeps their counts by `Name`. | stable |
| `Page[T]{Items, Next}`, `PageOf(rows, limit, position)`, `Cursor`, `NewCursor(position)`, `(Cursor).Open(&position)`, `ErrCursor`, `Paging(r, usual, most)`, `PageQuery{Limit, Cursor}`, `PageLimit(text, usual, most)`, `BadCursor(w)` | New in 2.0. [A list a page at a time](typed-bridge.md#a-list-a-page-at-a-time-borgopage): a page written `{"items": [...], "next": "..."}` with `items` never null, a position sealed with an HMAC so a client cannot change it, and the `limit` and `cursor` of a request read with bounds that are enforced, not clamped. borgogen types `Page[T]` as `{ items: Array<T>; next?: string }` and `Cursor` as `string`. | stable |
| `LimitForgiver` | New in 1.4. Interface a `LimitStore` may also satisfy: `Forgive(ctx, key string) error` gives back one count of the key in its current window, never below zero. `Auth.LimitStore` uses it to count failed sign-ins only. | stable |
| `Country(r *http.Request) string` | New in 1.3. The visitor's country, an ISO 3166-1 alpha-2 code in upper case, or `""` when nothing configured can tell: decided once per request from `BORGO_COUNTRY_HEADER`, believed only from a peer in `BORGO_TRUSTED_PROXIES`, and `BORGO_GEOIP_DB`. A handler a loader calls reads the page request's. Codes that name no country (`XX`, `T1`, `ZZ`, `EU`, `AP`, the private-use ranges but `XK`) are `""`. See [the visitor's country](middleware-and-authorization.md#the-visitors-country). | stable |
| `SetLanguage(r *http.Request, tag string) *http.Request` | New in 1.4. In an app whose `i18n.ts` has `localePrefix: "never"`, the app's choice of language for this request - a signed-in user's setting - before the cookie and `Accept-Language`; a tag that is not one of `languages`, nor the same language of another region, is ignored. Does nothing in any other app, and nothing on a request the render service stated a language for. See [an app without a language in its addresses](i18n.md#an-app-without-a-language-in-its-addresses). | stable |
| `SetTheme(r *http.Request, theme string, axes ...string) *http.Request` | New in 1.6. In an app with `theme.ts`, the app's choice of theme for this page - a signed-in user's setting - [before the visitor's cookie](theme.md#a-choice-kept-on-an-account), which it replaces on the answer; `axes` are `"density=compact"` each. What `theme.ts` does not have is ignored. Does nothing in any other app, nor for `/api`, a file or `/_theme`. | stable |
| `Language(r *http.Request) string` | New in 1.4. The language of the request under `localePrefix: "never"`: `SetLanguage`'s, else the cookie `i18n.ts` names, else `Accept-Language`, else `defaultLanguage`, always one of `languages`. A handler a loader calls reads its page's. `""` in any other app. | stable |
| `Site(r *http.Request) string` | New in 1.4. The id of the [site of `sites.ts`](sites.md#which-site-a-request-is-for) the request is for, as the front decided it from its `Host` - or `BORGO_SITE`, which pins one. A handler a loader calls reads its page's. `""` in an app without `sites.ts`. | stable |
| `SiteOrigin(r *http.Request) string` | New in 1.4. The origin of that site, `https://react.example.com`: what an absolute address a handler writes goes under, never the request's `Host`. `""` in an app without `sites.ts`. | stable |
| `UseMiddleware(mw func(http.Handler) http.Handler, matcher []string)` | Registers `api/middleware.go`'s `Middleware` and `Matcher`. borgogen generates the call. Panics on `nil`, on a second registration, after `Serve`, and on a matcher entry that could never match. | internal |
| `Export(name string, h ExportHandler)` | Registers a `//borgo:export` adapter. borgogen generates the call. | internal |
| `ExportHandler` | `func(ctx, args []json.RawMessage) (any, error)`: the adapter borgogen generates for one export. | internal |
| `ExportArity(name, want, got)`, `ExportArgument(name, index, err)` | The errors a generated adapter returns for a call that does not fit the function; answered `400`. | internal |

### Server-sent events

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `SSE(w, r) (*SSEStream, error)` | Prepares the response for SSE (headers, flush, deadlines cleared) and returns the stream. | stable |
| `SSEStream` | One open SSE response. | stable |
| `(*SSEStream).Send(event string, data any) error` | Writes one named event with a JSON payload. Rejects newlines in the event name. | stable |
| `(*SSEStream).Ping() error` | Writes a comment line so proxies do not close an idle stream. | stable |
| `(*SSEStream).Done() <-chan struct{}` | Closes on client disconnect, server shutdown, or `Close`. A stream handler must return when it fires. | stable |
| `(*SSEStream).Close()` | Ends the stream from the handler's side: fires `Done` and refuses every later `Send` and `Ping` with `ErrStreamClosed`. Idempotent, safe from any goroutine. For a handler that detached the request context and so has a stream no disconnect or shutdown will ever end. Writes nothing to the client. | stable |
| `ErrTooManyStreams` | What `SSE` returns, having answered 503, when the process already holds `BORGO_MAX_STREAMS` streams. | stable |
| `ErrStreamClosed` | What `Send` and `Ping` return after `Close`. A stream ended by disconnect or shutdown reports the connection's own error instead — watch `Done` for those. | stable |
| `SSEHub` | Broadcasts events to every connected client. | stable |
| `NewSSEHub() *SSEHub` | Constructor. | stable |
| `(*SSEHub).Publish(event string, data any)` | Sends to every subscriber; slow clients skip rather than block the publisher - or, on a hub that is kept, read late from its history. | stable |
| `(*SSEHub).Keep(opts KeepOptions)` | New in 2.0. Gives the hub a numbered history: every event carries an `id`, a browser that reconnects with `Last-Event-ID` is sent what it missed, or one `borgo-reset` event. Once, before the hub publishes or serves. See [a hub that can be resumed](realtime.md#a-hub-that-can-be-resumed). | stable |
| `(*SSEHub).Forget()` | New in 2.0. Cuts a kept hub's history and ends its open streams: what it holds is let go of, no id given before is honoured, and every reader's `EventSource` comes back through the route's guard, after a delay of its own of one to six seconds, and is reset once: N requests and N refetches for one call. For one account use `ForgetReaders`. Of this process; not handed to `FanOutForget`. | stable |
| `(*SSEHub).ServeHTTP(w, r)` | Streams hub events to one client. Register it as a route handler. | stable |
| `(*SSEHub).Subscribers() int` | How many clients are connected right now. | stable |
| `(*SSEHub).Close()` | Ends every stream on the hub and drops its subscribers. Idempotent. | stable |

### WebSocket topics

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Push[T any](topic, event string, data T) error` | Publishes to a WebSocket topic, in this process - a subscriber connected to another instance never sees it, unless a `FanOut` is set, in which case it is handed the event in place of the local sockets: since 0.30 the relay lives beside the handlers and a push is a call. An error names a topic no handshake could hold, a payload over the message limit, or a process with no relay; a topic nobody holds right now is delivered to nobody and is not an error. `borgogen` records `T` in the generated event map, typing the browser's `subscribe` callback. | stable |
| `PushEach[T any](topics []string, event string, data T) error` | New in 1.6. `Push` of one event on many topics, the data encoded once; a topic no socket of this process holds costs a map lookup. Every topic is judged before any is told. With a `FanOut` set each topic is handed to it, held here or not; the first that fails ends the call, and the topics after it are not told. | stable |
| `Coalesce(window func(topic, event string) time.Duration)` | New in 1.6. Which events of a busy topic may reach the sockets a few at a time, and how long one may wait: `0` is not at all, more than a second is a second. Registered once, before `Serve`. See [a busy topic](realtime.md#a-busy-topic). | stable |
| `Keep(pattern string, opts KeepOptions)` | New in 2.0. Gives every topic the pattern names - a topic, or the start of one followed by a star - a numbered history in the process: a subscription with `resume: true` that dials again is sent what it missed, whole, or told that it did not recover. Before `Serve`; a pattern, options or moment that cannot be is a panic with [BORGO_E2101](errors.md#borgo_e2101) to `E2103`. An app that keeps a topic calls `ForgetReaders`, `Forget` or `ForgetFor` at every revocation: [when someone loses access](realtime.md#when-someone-loses-access). See [a topic that can be resumed](realtime.md#a-topic-that-can-be-resumed). | stable |
| `KeepOptions` | `Events` (1 to 8192, the latest that are kept), `For` (how long an event is kept, and the numbering of a topic nobody holds), `Bytes` (of one topic: 1 MiB when zero, 2 MiB at most). | stable |
| `Forget(topics ...string) error` | New in 2.0. Cuts the history of the topics named: what is kept is let go of and nobody resumes across the moment. Called at every revocation that touches those topics, always: `Disconnect` ends the tokens of the sessions whose sockets it finds open and reaches no other. Also the way content that was deleted stops being replayed. A handshake in flight that asks for one of the topics is sent back to dial again; no other is. The cut is of this process; with a `FanOutForget` set it is handed to the bus as well, and the error is the bus's. | stable |
| `ReaderKey[T any](key func(session T) string)` | New in 2.0. Says once, before `Serve`, how a session names its account - a user id. With it a revocation is of the account on every device: `Disconnect` and `ForgetFor` mark the account of each socket they close, `ForgetReaders` revokes by key, an account is one entry among the readers remembered, and the replay of a minute is counted for the account. Only a hash of the key is kept or sent. Tokens stay made for the session. Twice, or after `Serve`, is a panic with [BORGO_E2106](errors.md#borgo_e2106). | stable |
| `ForgetReaders(keys ...string) error` | New in 2.0. For somebody who lost access. Ends every resume token of the accounts named by their `ReaderKey`, on every kept topic and hub and every device, and closes their sockets and their open streams of kept hubs. With a `FanOutForget` it does so on every instance; the error is the bus's. One entry for an account however often it is named, so it can sit behind an action a user repeats. Past `BORGO_REALTIME_KEEP_READERS` every token of the process ends. An error without a `ReaderKey`. | stable |
| `ForgetFor[T any](match func(session T) bool) int` | New in 2.0. The fallback of `ForgetReaders`, for an app that cannot name the accounts: one call for many accounts, never behind an action a user can repeat, in every instance, and `match` must not panic. For an account that lost access everywhere. Ends every resume token of the sessions `match` accepts, on every kept topic and kept hub, with or without a socket open, and closes their open sockets as `Disconnect` does, and their open streams of kept hubs; reports how many sockets. `match` is kept for a day and asked at each handshake or stream that comes back with a position and a session. 256 calls of a day are remembered; past that every token of the process ends and `borgo_ws_revocations_widened_total` counts it. A reader with no session is never matched. Of this process, and not handed to `FanOutForget`: call it in each instance. | stable |
| `FanOutForget(send func(cut json.RawMessage) error)` | New in 2.0. Sets where a revocation goes when this process is one of several: every `Forget`, and every `Disconnect` that closed a socket, hands `send` what it revoked - topic names and hashes of readers, under 4,000 bytes a message - after revoking it here. `nil` takes it away. [More than one instance](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget). | stable |
| `DeliverForget(cut json.RawMessage) error` | New in 2.0. Revokes in this process what another instance revoked: what the listening end of a `FanOutForget` calls with what the bus brought. An error, and nothing revoked, for anything that is not what `FanOutForget` handed on: a message over 4,000 bytes, or with `BORGO_REALTIME_BUS_KEY` set one that is not signed with it. | stable |
| `TopicCheck` | `func(r *http.Request, topic string) bool`: one topic on one request, the session readable with `GetSession`. | stable |
| `CanSubscribe(check TopicCheck)` | The check every topic a socket asks for must pass, once per topic at the handshake. A refused topic closes the socket with `4403` naming it. Registered once, before `Serve`. Without one, `borgo dev` admits everything and `borgo start` refuses everything, each saying so at startup. A check that panics refuses. | stable |
| `CanPublish(check TopicCheck)` | The check a browser's publish must pass, per message; without one, publishing follows `CanSubscribe` - so every socket a topic admits may send any event on it, the ones `Push` sends included. A refused message is dropped, the socket stays open. | stable |
| `Disconnect[T any](match func(session T, topics []string) bool) int` | Closes every socket whose session `match` accepts — the session its handshake read, decoded into `T` as `GetSession` decodes it, beside the topics it holds — and reports how many. A browser's `subscribe` redials at once and passes `CanSubscribe` again: call `Disconnect` after storing a change in who may hold what. A socket with no session, or one that does not decode into `T`, is never matched. Since 2.0, in an app that keeps topics, it also ends the resume tokens of the session of each socket it closes, and of nobody else; it reaches no session without an open socket, so a revocation also calls `Forget` or `ForgetFor`. | stable |
| `OnPublish(stamp PublishStamp)` | The one function every message a browser publishes passes through, after `CanPublish`: handed the socket's request, the topic, the event and the data as sent, it returns the data that is relayed in its place, or `false` to drop the message. Where the server puts its own word on a browser's event — who sent it, from the session. What it returns must be JSON a message can carry; a stamp that panics drops the message. | stable |
| `PublishStamp` | `func(r *http.Request, topic, event string, data json.RawMessage) (json.RawMessage, bool)`, what `OnPublish` takes. | stable |
| `Subscribers[T any](topic string) []T` | Who holds a topic now: the session of every socket subscribed to it, as its handshake read it, decoded into `T`. One entry per socket, in no order — somebody with two tabs is there twice — and none for a socket with no session or one that does not decode. | stable |
| `SubscriberCount(topic string) int` | New in 1.6. How many sockets of this process hold a topic now: `__count`, for the server to read. It says nothing of other instances: zero means nobody is listening here. | stable |
| `Realtime() http.Handler` | The relay as a handler, for an app that mounts borgo on a server of its own: mount it at `/ws`. One per process, configured from the environment; an environment it cannot read answers `500` with the reason. | stable |
| `FanOut(send func(topic, event string, data json.RawMessage) error)` | Sets where `Push` sends an event when this process is one of several: with one set, `Push` checks the event as it would at delivery, hands it to `send` with the data as JSON, returns what `send` returns, and delivers nothing itself. `nil` removes it. See [more than one instance](more-than-one-instance.md#websocket-topics-fanout-and-deliver). | stable |
| `Deliver(topic, event string, data json.RawMessage) error` | Gives an event to the sockets this process holds, and to no bus: what the listening end of a `FanOut` calls with what the bus brought. An error for data that is not JSON, a topic no handshake could hold, or a process with no relay. | stable |

`push.go` declares exactly one exported function for publishing. `PushT` was folded into it in 0.21 — see [finding 2](#duplicated-apis).

### Cache invalidation

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Revalidate(path string) error` | Drops, in this process, the cached copy of one page (query variants included; a trailing `*` drops a prefix). Under `borgo start` a call into the cache in the same process; in `borgo dev`, where nothing is cached, it changes nothing. An empty or blank path, or one not starting with `/`, is an error. | stable |
| `RevalidateTag(tag string) error` | Drops, in this process, every cached page whose `tags` export named the tag, compared without surrounding spaces. An empty or blank tag is an error. | stable |

| `Purge` | One invalidation on its way to a CDN: `ID` (new for each, a job key), `Kind` (`"path"`, `"prefix"` or `"tag"`) and `Value`. New in 1.4. | stable |
| `OnPurge(fn func(Purge))` | Hands every purge to `fn`, in a goroutine of its own, instead of borgo's queue in memory: the way to a job queue, or to a CDN the templates cannot describe. Registered before `Serve`; a later call panics. New in 1.4. | stable |
| `SendPurge(ctx, p Purge) error` | Sends the `BORGO_CDN_PURGE_*` requests for one purge, once each: `nil` when all were answered 2xx, a `jobs.Permanent` error naming the variable when no template covers the purge's kind, the error to retry on no answer, 408, 429 or 5xx, and a `jobs.Permanent` error on any other status. New in 1.4. | stable |

In an app with `sites.ts`, every cached copy also carries the tag `site:<id>` of its site: `RevalidateTag("site:react")` drops that site's copies and no other's, here and at a CDN ([the page cache and a CDN](sites.md#the-page-cache-and-a-cdn)).

With a purge configured ([behind a CDN](cdn.md#invalidation-out-to-the-cdn)), `Revalidate` and `RevalidateTag` also send the invalidation to the CDN, after they have returned. Both refuse an empty name. Under `borgo start` the cache is in the process the call runs in, and the call drops the copies there directly; under `borgo dev`, where nothing is cached, it changes nothing. See [cached pages](pages-and-routing.md#cached-pages).

### Images at run time

New in 1.4: [a picture named at run time](images.md#a-picture-named-at-run-time), answered by the front at `/_image` when `images.ts` turns `runtime` on.

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `ServeImagesFrom(store storage.Store, access ImageAccess)` | Lets `/_image` show pictures of `store` named `store:<key>`. Before `Serve`; a later call, a nil store or a nil `Allow` panics. With `images.ts`'s runtime off, the boot is refused. | stable |
| `ImageAccess{Allow, Shared}` | `Allow(r, key) bool`, asked on every request before the cache, a refusal answered 404; `Shared(key) bool`, whether a CDN and shared caches may keep the picture - nil keeps every one `private`. | stable |
| `RevalidateImage(src string) error` | Forgets every size made of the picture `src` names (`/…`, `images/…`, `store:…` or, since 2.0, the address of a picture of another site, which is fetched again on the next request) and purges its CDN tag `borgo-image:<tag>`. An empty or malformed `src` is an error; a no-op where runtime images are off. | stable |
| `ImageEncoder`, `RegisterImageEncoder(format, enc)` | An encoder of `"avif"` or `"webp"`, `func(w io.Writer, img image.Image, quality, effort int) error`. Registered before `Serve`. A format `images.ts` lists with no encoder refuses the boot. | stable |
| `ImageDecoder{Config, Decode, Magic, Sandboxed}`, `RegisterImageDecoder(format, dec)` | A decoder of `"avif"`; JPEG, PNG, GIF and WebP are read by borgo itself. `Sandboxed`, new in 2.0, says the decoder cannot reach outside itself whatever it is handed - Go code, or code run in WebAssembly - and only a decoder that says so is handed the bytes of [a picture of another site](images.md#a-picture-from-another-site); `imagecodec` says it when built with `-tags nodynamic`, or where no libavif of the host was loaded. | stable |

Module `github.com/LuigiDavideMicca/borgo/imagecodec` - a module of its own, so its third-party dependencies are no requirement of borgo's ([what it brings](images.md#the-encoders)) - imported for its side effect (`import _`), registers the AVIF and WebP encoders and the AVIF decoder: libavif with aom and libwebp compiled to WebAssembly and run in the binary, with no cgo. `borgo build`, `dev` and `export` compile with `-tags nodynamic`, which keeps the binary static. Stable.

### File storage: package `storage`

`github.com/LuigiDavideMicca/borgo/storage`, new in 1.4. See [file storage](storage.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Store` | `Put(ctx, key, r, size, PutOptions) (Info, error)`, `Open(ctx, key) (Object, error)`, `Stat(ctx, key) (Info, error)`, `Delete(ctx, key) error`, `Name() string`. Will not grow: a capability of some stores is an interface of its own. | stable |
| `PutOptions{ContentType, Max}`, `Info{Key, Size, ModTime, ContentType, ETag}`, `Object` | What `Put` is told, what a store knows of a file, and a file being read (`io.ReadSeekCloser` and `Info()`). | stable |
| `Signer`, `SignOptions{ContentType, Disposition}`, `MaxSignedTTL` | A store that signs an address a `GET` reads the file at until a time, at most seven days. | stable |
| `Disk{Dir}` | Files in a directory, opened through an `os.Root`: no link leads out, files `0600`, folders `0700`. Not a `Signer`. | stable |
| `NewS3(S3Config) (*S3, error)`, `S3Config{Endpoint, Bucket, Region, Prefix, AccessKeyID, SecretAccessKey, PathStyle, Client, SpoolDir}` | A bucket of an S3-compatible service, signed with AWS Signature Version 4, no client library. A `Signer`. | stable |
| `(*S3).Check(ctx) error`, `(*S3).Public(ctx) bool` | Whether the bucket is there and the keys may use it; whether it lists its contents to anybody. For the boot. | stable |
| `FromEnv() (Store, error)` | The store `BORGO_STORAGE` and the variables below name; an incomplete setting is an error naming each variable. | stable |
| `ValidKey(key) bool` | The only keys a store reads or writes: segments of letters, digits, `.`, `_`, `-`, none hidden. | stable |
| `ErrNotFound`, `ErrInvalidKey`, `ErrTooLarge`, `ErrUnsupported`, `ErrKeyConflict` | Compared with `errors.Is`. `ErrKeyConflict` is `Disk`'s alone: a `Put` of a key that is the folder of keys it holds, or lies under one - `a` beside `a/b` - or, on a disk that folds case, differs from a key it holds by case alone. | stable |

### Background jobs: package `jobs`

`github.com/LuigiDavideMicca/borgo/jobs`, new in 1.3: a queue on Postgres or, since 1.4, SQLite, through `database/sql` with whatever driver the app opened. See [background jobs](jobs.md). Provisional in 1.3, stable since 1.4, the shapes of `borgo_jobs` included: a change to `Schema` or `SchemaSQLite` waits for a major. 2.0 is one: the table has one more column, and [a table made by 1.x](jobs.md#a-table-made-by-1x) is upgraded by `SchemaUpgrade`. What 2.0 added to the API is provisional and marked so.

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Schema` | The `borgo_jobs` table and its indexes on Postgres, as SQL, for a migration of the app's own. | stable |
| `SchemaSQLite` | The same table on SQLite, its times as milliseconds since 1970. New in 1.4. | stable |
| `Backend`, `Postgres`, `SQLite` | The database a queue keeps its jobs in. New in 1.4. | stable |
| `ParseBackend(s string) (Backend, error)` | A `Backend` from configuration: `"postgres"`, `"sqlite"`, and `""` for Postgres; anything else is an error. New in 1.4. | stable |
| `New(db *sql.DB) *Queue` | A queue on `db`, nothing registered, on Postgres until `Backend` says otherwise. | stable |
| `Queue` | Fields read at `Start`: `Backend` (Postgres; read by `Enqueue` too, so set it first), `Poll` (1 s), `Reap` (1 min), `KeepDone` (7 days), `KeepDead` (30 days), `Logf` (`log.Printf`), and `Seal` and `Open`, both or neither, which turn a payload into what is stored and back. | stable |
| `(*Queue).Register(k Kind)` | Adds a kind. Panics on no `Name` or no `Run`, a `Visibility` no longer than the `Timeout`, a name twice, and after `Start`. | stable |
| `Kind{Name, Concurrency, Attempts, Backoff, MaxBackoff, Timeout, Visibility, Run}` | One kind of work. Zero values mean 1, 5, 10 s, 1 h, 1 min, and for `Visibility` - the visibility timeout, how long a claimed job is held before another process may take it back, new in 1.4 - the `Timeout` and 30 s. | stable |
| `Job{ID, Kind, Key, Payload, Attempt, Final}` | What `Run` is given: the payload opened, the run's number from 1, and whether it is the last. | stable |
| `(*Queue).Enqueue(ctx, ex Executor, kind, key, payload string) (bool, error)` | Writes a job, in `ex`'s transaction when `ex` is one; `false` when the kind already has the key. Refuses an empty key, an unregistered kind with `ErrUnknownKind`, and a `Backend` it does not know, before writing. Wakes the queue when `ex` is the `*sql.DB`. | stable |
| `Executor` | `ExecContext`: a `*sql.DB`, `*sql.Tx` or `*sql.Conn`. | stable |
| `ErrUnknownKind` | `Enqueue`'s refusal of a kind nobody registered. | stable |
| `(*Queue).Wake()` | Look for work now: after the commit of a transaction that enqueued. | stable |
| `(*Queue).Start(ctx) error` | Refuses no kinds, a `Seal` without an `Open` or the reverse, a `Backend` it does not know, a table that cannot be read, and on SQLite a database opened with no busy timeout; then claims and runs until `Stop`, or until `Serve` or `ServeContext` shuts down, which stops it after `BORGO_SHUTDOWN_DELAY`, within `BORGO_SHUTDOWN_TIMEOUT`. | stable |
| `(*Queue).Stop(ctx)` | Claims nothing more, waits for the runs until `ctx` is done, then cancels them and, two seconds later, gives back what has not finished, uncounted. Safe to call twice. | stable |
| `Permanent(err) error`, `IsPermanent(err) bool` | Marks a run's error as one a retry would repeat: the job is dead at once. | stable |
| `Backoff(base, max time.Duration, attempt int) time.Duration` | The wait after a failed attempt: `base` doubled per attempt after the first, at most `max`, then from half of that to all of it at random. | stable |
| `(*Queue).Counts(ctx) ([]Count, error)`, `Count{Kind, State, N}` | How many jobs each kind has in each state. Since 2.0 a job that waits for its time is counted as `scheduled` or `retrying`, not `ready`. | stable |
| `(*Queue).Dead(ctx, limit int) ([]Dead, error)`, `Dead{ID, Kind, Key, Attempts, LastError, CreatedAt, DiedAt}` | The dead jobs, the latest first, without their payload. | stable |
| `(*Queue).Retry(ctx, id int64) (bool, error)` | A dead job's attempts again, from now; `false` for an id that is not a dead job. | stable |
| `(*Queue).Discard(ctx, id int64) (bool, error)` | Deletes a dead job and frees its key; `false` for an id that is not a dead job. | stable |
| `SchemaUpgrade`, `SchemaUpgradeSQLite` | New in 2.0. The statement that turns 1.x's `borgo_jobs` into 2.0's: `alter table borgo_jobs add column history text not null default ''`. `Start` names it when the table lacks the column. | stable |
| `(*Queue).EnqueueAt(ctx, ex Executor, kind, key, payload string, at time.Time) (bool, error)` | New in 2.0. `Enqueue` for a job no process runs before `at`, compared with the database's clock; a time already past is now, the zero time is refused. Wakes nobody. | provisional |
| `(*Queue).EnqueueIn(ctx, ex Executor, kind, key, payload string, wait time.Duration) (bool, error)` | New in 2.0. `Enqueue` for a job that waits `wait`, counted on the database's clock from when the row is written. | provisional |
| `StateReady`, `StateScheduled`, `StateRetrying`, `StateRunning`, `StateDone`, `StateDead` | New in 2.0. The six states a job is shown in: `scheduled` and `retrying` are a `ready` row whose `run_at` is in the future, never run and run before. `Counts` reports them apart since 2.0; until then both were `ready`. | provisional |
| `(*Queue).List(ctx, ListOptions) (Page, error)`, `ListOptions{State, Kind, Limit, Before}`, `Page{Jobs, Next}`, `Info{ID, Kind, Key, State, Attempts, LastError, RunAt, CreatedAt, UpdatedAt, FinishedAt}`, `ErrUnknownState` | New in 2.0. One page of jobs, the newest first, by state and kind, without their payload; `Limit` 50, at most 500; `Next` is the following page's `Before`. | provisional |
| `(*Queue).Get(ctx, id int64) (Detail, bool, error)`, `Detail{Info, MaxAttempts, History}`, `Attempt{Attempt, At, Error}` | New in 2.0. One job and its failed runs, oldest first, the latest hundred; `false` when no job has the id. | provisional |
| `(*Queue).RunNow(ctx, id int64) (bool, error)` | New in 2.0. Makes a scheduled or retrying job due at once; `false` for any other. | provisional |
| `(*Queue).Cancel(ctx, id int64) (bool, error)` | New in 2.0. Deletes a job that is ready, scheduled or retrying, and frees its key; `false` for one that is running, done or dead. | provisional |
| `Admin{Queue, Allow}`, `(*Admin).Counts`, `List`, `Job`, `Retry`, `Discard`, `Cancel`, `RunNow` | New in 2.0. The functions above as handlers that answer JSON, each behind `Allow(r) bool`; nobody is let in when `Allow` is nil or panics (`403`). The four that change something take `POST` only. See [an admin page](jobs.md#an-admin-page). | provisional |
| `Scrub(s string) string` | What of an error is written: addresses cut to scheme and host, mailboxes to their domain, runs of 24 letters and digits taken out, whitespace folded, 500 characters. | stable |

### Sign-in through a provider: package `oidc`

`github.com/LuigiDavideMicca/borgo/oidc`, new in 1.4: OpenID Connect's authorization code flow with PKCE, onto borgo's session. Standard library only. See [signing in through a provider](auth-and-sessions.md#signing-in-through-a-provider-borgooidc).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Provider{Issuer, ClientID, ClientSecret, RedirectURL, Scopes, HTTP}` | One identity provider and this app as its client. `ClientSecret` empty is a public client; `Scopes` defaults to `openid email profile`, `openid` always included; `HTTP` defaults to a client with a ten-second timeout; without a `CheckRedirect` of its own, no redirect from https to http is followed. Discovery is read once an hour and must name the configured issuer and https doors; the keys are read once a day, and again for a token naming a key not seen, at most once in ten seconds. | stable |
| `(*Provider).Usable() error` | What is wrong with the settings, or nil: an issuer and a redirect address that are https, or http on this machine, and a client id. | stable |
| `(*Provider).AuthURL(ctx, state, nonce, verifier string) (string, error)` | Where to send the browser: the authorization endpoint with the code flow's parameters, the S256 challenge of `verifier` among them. | stable |
| `(*Provider).Exchange(ctx, code, verifier, nonce string) (Claims, error)` | The code turned into the id token's claims at the token endpoint - `client_secret_basic` unless the provider takes only `client_secret_post` - and checked by `Verify`. | stable |
| `(*Provider).Verify(ctx, token, nonce string, now time.Time) (Claims, error)` | Believes an id token only if the provider signed it (RS256 or ES256 on P-256, as the key allows; never `none` or HS256), for this client (`aud`, and `azp` when there are several), for this sign-in (`nonce`), within its time (`exp`, `iat`, `nbf`, a minute's leeway), naming somebody (`sub`). Every refusal `errors.Is` `ErrToken`. | stable |
| `(*Provider).EndSessionURL(ctx, idTokenHint, postLogout string) (string, error)` | The provider's sign-out address with `client_id`, the hint and the return address; `""` when the provider has none. | stable |
| `Challenge(verifier string) string` | The S256 code challenge of a PKCE verifier. | stable |
| `Claims{Subject, Issuer, Email, EmailVerified, Name, IDToken, Raw}` | What a believed token says: `Email` lower-cased and trimmed, a person's only when `EmailVerified`; `IDToken` the token itself; `Raw` every claim. | stable |
| `Flow[U]{Provider, SignIn, MaxAge, Next, Fail, FailURL, PostLogoutURL, LoggedOut, Cookie}` | The flow on borgo's session. `SignIn(ctx, r, Claims) (U, error)` says who the person is in the app, and the session is set to it for `MaxAge` (seven days). `Next` (`/`) is where a sign-in without a `next` goes; `Fail`, or a `303` to `FailURL?error=<code>`, or a `400`, is a failure; `PostLogoutURL` and `LoggedOut` are where `Logout` sends the browser; `Cookie` (`borgo_oidc`) names the cookie a sign-in in progress is kept in. | stable |
| `(*Flow[U]).Start(w, r)` | Sends the browser to the provider; `?next=` a path of this site. Sets the sign-in's cookie on the callback's path, for ten minutes. | stable |
| `(*Flow[U]).Callback(w, r)` | Spends the cookie, checks the state, exchanges the code, calls `SignIn`, sets the session, and redirects to `next`. | stable |
| `(*Flow[U]).Logout(w, r)` | Clears the session; sends the browser to the provider's sign-out with `PostLogoutURL` when both exist, else to `LoggedOut`. Mount it on `POST`. | stable |
| `Flow[U].Then func(w, r, who U, next string) (handled bool, err error)` | New in 1.5.0. Asked after `SignIn`: `true` when it answered the request itself - a second step of the app's - and the callback sets no session; `false` to go on as without it. See [a second step of the app's own](auth-and-sessions.md#a-second-step-of-the-apps-own). | stable |
| `(*Flow[U]).Finish(w, r, who U, next string) error` | New in 1.5.0. The end of a sign-in: the session set for `MaxAge`, a `303` to `next` (a path of this site, or `Next`). The callback ends with it; a second step calls it when passed. | stable |
| `(*Flow[U]).BackChannel(w, r)`, `Flow[U].SignOut`, `Flow[U].SeenLogout` | New in 1.5.0. The back-channel logout address, on `POST`: the form's `logout_token` believed by `VerifyLogout`, a `jti` seen before refused (`SeenLogout(ctx, id, until) (bool, error)`, in this process when unset), then `SignOut(ctx, Logout) error`. `200` with `no-store`, or `400` with `{"error":"invalid_request"}` / `{"error":"server_error"}`. See [back-channel logout](auth-and-sessions.md#signed-out-at-the-provider-back-channel-logout). | stable |
| `(*Provider).VerifyLogout(ctx, token string, now time.Time) (Logout, error)` | New in 1.5.0. Believes a logout token as Back-Channel Logout 1.0 §2.6 says: the signature as an id token's, `iss`/`aud`/`azp`/`iat`/`exp`, a `sub` or `sid`, the event `BackChannelEvent` in `events`, a `jti`, no `nonce`, a `typ` of `logout+jwt` or `JWT` when present. Refusals are `ErrToken`; the replay check is the caller's. | stable |
| `Logout{Issuer, Subject, SessionID, ID, IssuedAt, Expires}`, `BackChannelEvent` | New in 1.5.0. What a believed logout token names: a person, a session of theirs, or both; `ID` is its `jti`. | stable |
| `(*Provider).BackChannelLogout(ctx) (supported, withSession bool, err error)` | New in 1.5.0. The discovery document's `backchannel_logout_supported` and `backchannel_logout_session_supported`. | stable |
| `Claims.SessionID`, `Claims.Tokens`, `Tokens{AccessToken, RefreshToken, TokenType, Expiry, Scope}` | New in 1.5.0. The id token's `sid`; and what the token endpoint answered beside the id token, set by `Exchange`. Credentials, kept server-side. | stable |
| `(*Provider).Refresh(ctx, refreshToken string) (Tokens, error)` | New in 1.5.0. New tokens for a refresh token: a `*ProviderError` (`invalid_grant`) when the provider no longer stands behind the sign-in; the old refresh token kept when no new one is sent. | stable |
| `ErrUnavailable`, `ErrState`, `ErrToken`, `*ProviderError{Code, Description}` | What a failure is: the provider could not be reached at the start; a callback this browser did not begin; a refused id token; the provider's own `error=` on the callback. | stable |

### Sign-in through a SAML provider: package `saml`

Module `github.com/LuigiDavideMicca/borgo/saml`, new in 1.6 - a module of its own, so that its dependencies are no requirement of borgo's: SAML 2.0, the service provider's half, onto borgo's session. See [signing in through a SAML provider](auth-and-sessions.md#signing-in-through-a-saml-provider-borgosaml).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `New(Config) (*Provider, error)` | Checks the settings and reads the files they name; a metadata URL is read when somebody first signs in. | stable |
| `Config{EntityID, ACSURL, MetadataURL, MetadataFile, InsecureMetadata, KeyFile, CertFile, IdPInitiated, Store}` | This app's name and address at the provider, and where the provider's metadata is: a URL (https, unless `InsecureMetadata`) or a file. `KeyFile` and `CertFile`, PEM, RSA of 2048 bits or more, sign requests and open encrypted assertions. `IdPInitiated` takes a sign-in begun at the provider, which no browser is bound to. | stable |
| `Store` | `Seen(ctx, key, until) (bool, error)`, `Put(ctx, key, answer, until) error`, `Take(ctx, key) ([]byte, error)`: what a sign-in remembers between two requests. Unset, this process's memory, for one instance. | stable |
| `Flow[U]{Provider, SignIn, Then, MaxAge, Next, Fail, FailURL}` | The flow on borgo's session, as [`oidc.Flow`](#sign-in-through-a-provider-package-oidc)'s fields of the same names. `SignIn(ctx, r, Assertion) (U, error)`. The codes of `FailURL` are `unavailable`, `state`, `answer`, `refused`. | stable |
| `(*Flow[U]).Start(w, r)` | Sends the browser to the provider; `?next=` a path of this site. | stable |
| `(*Flow[U]).ACS(w, r)` | Where the provider has the browser post its answer: mount it with `borgo.HandleCrossSite` at `ACSURL`'s path. Checks the answer, keeps it two minutes, and sends the browser to `Callback`. | stable |
| `(*Flow[U]).Callback(w, r)` | On `GET` at `callback` beside `ACS`, in the same directory: matches the answer with the request this browser made, calls `SignIn` and `Then`, sets the session. | stable |
| `(*Flow[U]).Metadata(w, r)` | This app's metadata, for the provider. | stable |
| `(*Flow[U]).Finish(w, r, who U, next string) error` | The end of a sign-in that `Then` held: the session, and a `303` to `next`. | stable |
| `Assertion{Issuer, NameID, NameIDFormat, Attributes}`, `(Assertion).First(names ...string) string` | Who the provider vouched for; the first value of the first attribute named that has one. | stable |
| `ErrInvalid`, `ErrState`, `ErrUnavailable` | An answer that vouches for nobody; one that is not this browser's sign-in; the metadata or the store not answering. | stable |
| Package `saml/samltest` | An identity provider for tests: `New(entityID, ssoURL)`, `Metadata()`, `Post(Answer)`, `RequestID(location)`, and `AssertionXML`, `Response`, `Encoded` for a document made by hand. | experimental |

### Sign-in against a directory: package `ldap`

Module `github.com/LuigiDavideMicca/borgo/ldap`, new in 1.6 - a module of its own as well. See [signing in against a directory](auth-and-sessions.md#signing-in-against-a-directory-borgoldap).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `New(Config) (*Directory, error)` | Checks the settings; opens no connection. | stable |
| `Config{URL, StartTLS, Insecure, CAFile, BindDN, BindPassword, UserBase, UserFilter, UsernameAttr, EmailAttr, NameAttr, IDAttr, GroupAttr, GroupBase, GroupFilter, Nested, GroupName, Timeout, MaxConns}` | Where the directory is, the account that searches it, how people and their groups are found, and the limits. `{username}` and `{dn}` in a filter are escaped. | stable |
| `(*Directory).Authenticate(ctx, username, password string) (Person, error)` | Finds one person and checks the password by binding as them. | stable |
| `(*Directory).Close()` | Closes the connections kept for the next search. | stable |
| `Person{DN, ID, Username, Email, Name, Groups, GroupsKnown}` | Who the directory vouched for. `ID` is what outlives a rename: `entryUUID`, `objectGUID`, or the `IDAttr` named. | stable |
| `ErrInvalid`, `ErrUnavailable` | A name or password that signs nobody in; the directory not answering, or answering an error. | stable |

### Shared limits: package `limitpg`

`github.com/LuigiDavideMicca/borgo/limitpg`, new in 1.4: a `LimitStore` on Postgres, through `database/sql` with the app's driver, for `LimitWith` limits every instance on one database shares. See [a count every instance shares](security.md#a-count-every-instance-shares-borgolimitwith).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Schema` | The `borgo_limits` table and its index, for a migration of the app's own; can be run again. Changes only in a major. | stable |
| `New(db *sql.DB) *Store`, `Store` | The store. `Take` counts and decides in one statement, on the database's clock; a key is 1 to 512 bytes. Fields: `SweepEvery` (a minute) and `Logf` (`log.Printf`). | stable |
| `(*Store).Take(ctx, key string, most int, per time.Duration) (time.Duration, error)` | `LimitStore`'s. Never counts past `most`+1, so a client knocking past the limit neither moves the end of its window nor grows its count; sweeps the rows that are over in the background, at most once per `SweepEvery`. | stable |
| `(*Store).Forgive(ctx, key string) error` | `LimitForgiver`'s: one count of the key given back in its current window, never below zero. | stable |
| `(*Store).Sweep(ctx) (int64, error)` | Deletes the rows whose window is over; says how many. | stable |

### Mail: package `mail`

`github.com/LuigiDavideMicca/borgo/mail`, new in 2.0: letters through a mail server or a provider's API, sent after the request through package `jobs`. Standard library only; the root package does not import it. See [mail](mail.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Mailer` | `Send(ctx, m Message) error`: what every transport, `Queued` and `mailtest.Recorder` are. | provisional |
| `Message{From, To, Cc, Bcc, ReplyTo, Subject, Text, HTML, Headers, Attachments}`, `Attachment{Name, ContentType, Data}` | One letter: one address per entry, a body in text, HTML or both, more headers, files. JSON-tagged: it is what a queued letter's job carries. | provisional |
| `Compose(m Message) (Envelope, error)`, `Envelope{From, To, Data}` | Checks a message and writes it as it is sent: headers folded and encoded, bodies quoted-printable, attachments base64, lines ended CRLF, no `Bcc` in it. Refuses a line break or a control character in anything that becomes a header, an address `net/mail` does not read as one mailbox, a header of `Headers` the message already has. Every transport begins with it. | provisional |
| `ErrInvalid`, `ErrRejected` | A message that cannot be sent as it is; a server's or a provider's refusal for good. Neither is worth another try. | provisional |
| `SMTP{Addr, Security, Username, Password, From, Timeout, TLSConfig, LocalName}`, `(*SMTP).Usable() error`, `(*SMTP).Send` | A mail server. TLS by STARTTLS and required unless `Security` says `TLS` or `Plain`; `AUTH PLAIN`; thirty seconds for a send. A `5xx` answer is `ErrRejected`. | provisional |
| `Security`, `StartTLS`, `TLS`, `Plain` | How an SMTP connection is kept private; the zero value is `StartTLS`. | provisional |
| `HTTP{Provider, From, Client}`, `(*HTTP).Send`, `Provider` | A provider's API: `Provider.Request(ctx, m, e) (*http.Request, error)` makes the call, and the answer is read the same for all - `2xx` sent, `408`/`425`/`429`/`5xx` to try again, anything else `ErrRejected`. No redirect is followed; fifteen seconds. | provisional |
| `JSON{URL, Token}` | A `Provider` that posts the letter as one JSON object with a bearer token, each address written again from what was parsed. | provisional |
| `Dir{Path, From}` | The transport of a developer's machine: each letter an `.eml` file, mode 0600. | provisional |
| `Queue(q *jobs.Queue, db jobs.Executor, transport Mailer, o QueueOptions) *Queued`, `QueueOptions{Kind, Attempts, Backoff, MaxBackoff, Timeout, Concurrency}` | Registers the kind (`mail`) that sends letters through `transport`; before `q.Start`. Eight sends, a minute then doubled up to an hour, two at once. Panics without a queue, a database or a transport. | provisional |
| `(*Queued).Send(ctx, m) error`, `SendKeyed(ctx, ex jobs.Executor, key string, m) (bool, error)`, `SendAt(ctx, ex, key, m, at time.Time) (bool, error)`, `(*Queued).Sealed() bool` | Enqueues a letter: under a key of its own; in a transaction under the caller's key; for later. Refuses with `ErrInvalid` what no transport could send. `ErrRejected` and `ErrInvalid` from the transport make the job dead at once. `Sealed` says whether the queue has `Seal` and `Open`; one that has not warns once, at its first letter. | provisional |
| `Renderer`, `Rendered{Subject, Text, HTML}`, `SendTemplate(ctx, mailer, r, template string, props any, m Message) error` | The hook for letters written as components. Nothing in borgo implements `Renderer` in 2.0. | provisional |
| Package `mail/mailtest` | A `Mailer` for tests: `Recorder{From, Fail}` with `Send`, `Sent`, `To`, `Last`, `Reset`; `Links(m) []string`. | provisional |

### Password reset and confirming an address: package `account`

`github.com/LuigiDavideMicca/borgo/account`, new in 2.0, over `mail` and borgo's sessions. See [password reset and confirming an address](account.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Reset{Mailer, AllowPlaintextQueue, Store, URL, Lookup, SetPassword, SignIn, SecondFactor, MaxAge, Letter, TTL, Policy, Hasher, Limits}`, `(*Reset).Usable() error` | A reset by mail. A `Mailer` that is a `mail.Queue` with no `Seal` is refused unless `AllowPlaintextQueue`; `SecondFactor(ctx, id) (bool, error)`, optional, says which accounts a reset must not sign in. `Lookup(ctx, email) (id, address, found, err)` returns the address on record, which is where the letter goes; `SetPassword(ctx, id, hash)` stores the hash and ends the account's sessions; `SignIn(ctx, id) (any, error)`, optional, is the principal of the session a reset ends in. `TTL` an hour; `Policy` eight characters. | provisional |
| `(*Reset).Request(ctx, email string) error` | Sends the letter; nothing, and no error, for an address nobody has, one that is no address, and one written to three times this hour - the address as typed, or its account under any spelling. | provisional |
| `(*Reset).Complete(ctx, token, password string) (id string, err error)` | The token's shape, policy, hash, then the link taken and `SetPassword` on a context that outlives the request (thirty seconds), then the account's other reset links revoked. `ErrPassword` does not spend the link; `ErrToken` for a link that does nothing, before any hashing when it is not a token's shape. | provisional |
| `(*Reset).Revoke(ctx, id string) error`, `(*Verify).Revoke(ctx, id string) error` | Ends the account's outstanding reset or confirmation link: for a password or an address the app changes itself. | provisional |
| `(*Reset).RequestHandler` | `POST {"email"}`: `202 {"ok":true}` whatever the address, answered before the work; `400`, `405`, `429` after ten in a quarter of an hour from one client (`borgo.ByClient`: an IPv6 /64 is one), `503` when the limits' store fails. | provisional |
| `(*Reset).CompleteHandler` | `POST {"token","password"}`: `204` with the browser's session replaced - by the account's when `SignIn` is set and `SecondFactor` does not say otherwise, by none otherwise; `400 {"error":"invalid_token"}`; `422` with `fields.password`; `429`; `500`; `503`. | provisional |
| `(*Reset).Wait()`, `(*Verify).Wait()` | Returns when the letters the handlers answered for are sent or given up. | provisional |
| `Verify{Mailer, AllowPlaintextQueue, Store, URL, Confirmed, Who, Letter, TTL, Limits}`, `(*Verify).Usable() error` | The confirmation of an address. `Confirmed(ctx, id, email)` marks it; `Who(r) (id, email, ok)` says who is signed in, for `ResendHandler`. `TTL` a day. | provisional |
| `(*Verify).Send(ctx, id, email string) error`, `(*Verify).Confirm(ctx, token string) (id, email string, err error)` | Sends the letter, ending the link sent before; spends a link, calls `Confirmed`, and ends the account's reset link in the same store. | provisional |
| `(*Verify).ConfirmHandler`, `(*Verify).ResendHandler` | `POST {"token"}`: `204` or `400 {"error":"invalid_token"}`, `429` after twenty in a quarter of an hour. `POST`: `202`, `401` signed out, `404` without `Who`, `429` after three in an hour for one account. | provisional |
| `Store`, `Token{Purpose, Account, Email, Hash, Expires}`, `NewMemoryStore() *MemoryStore` | Where links are kept, by the SHA-256 of their token: `Put` replaces the link of the same purpose and account, `Take` deletes and returns in one statement, `Revoke(ctx, purpose, account)` deletes an account's. | provisional |
| `ErrToken`, `ErrPassword` | A link that does nothing, whichever way; a password the rule refuses. | provisional |

### Codes from an authenticator app: package `totp`

`github.com/LuigiDavideMicca/borgo/totp`, new in 2.0: RFC 6238 codes, each taken once, and recovery codes. Standard library only. See [codes from an authenticator app](totp.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Options{Algorithm, Digits, Period, Skew}` | How the codes are made; the zero value is SHA-1, six digits, thirty seconds, one step either side. `Digits` 6 to 8, `Period` whole seconds, `Skew` 1 to `MaxSkew`, or `-1` for the step of now alone. | provisional |
| `Algorithm`, `SHA1`, `SHA256`, `SHA512`, `MaxSkew` | The hash, spelled as the address spells it; the widest window, two steps. | provisional |
| `NewSecret() (string, error)` | Twenty random bytes in base32 without padding: how a secret is kept and how every function takes it. | provisional |
| `ParseSecret(s string) ([]byte, error)` | A secret's bytes; lower case, spaces, hyphens and trailing padding read; 10 to 128 bytes, else `ErrSecret`. | provisional |
| `Code(secret string, at time.Time, o Options) (string, error)` | The code of a moment: the phone, in a test. | provisional |
| `Match(secret, code string, now time.Time, o Options) (int64, error)` | The step of the window the code belongs to, or `ErrInvalid`; anything but the right number of digits refused before it is compared; every step compared in constant time. Remembers nothing. | provisional |
| `Verifier{Options, Store}`, `(*Verifier).Verify(ctx, user, secret, code string, now time.Time) error` | `Match`, then the step written through `Store`: a code is taken once, and none of an earlier step after it. `ErrInvalid`, `ErrReplayed`, `ErrUnavailable` (no store, or one that failed: the code is not taken), `ErrSecret`, `ErrOptions`. | provisional |
| `Store` | `Advance(ctx, user string, step int64) (bool, error)`: set the last step if `step` is greater, and say whether it did. One `update … where totp_step < $2`. | provisional |
| `NewMemoryStore() *MemoryStore`, `(*MemoryStore).Advance`, `(*MemoryStore).Forget(user string)` | A `Store` in the process's memory: tests, and one instance. | provisional |
| `URI(issuer, account, secret string, o Options) (string, error)` | The `otpauth://totp/Issuer:account?secret=…&issuer=…&algorithm=…&digits=…&period=…` address for a QR code; `ErrLabel` for an issuer or account that is empty, holds a colon or a control character, is not UTF-8, or is longer than 256 bytes. | provisional |
| `NewRecoveryCodes(n int) (codes, hashes []string, err error)`, `MaxRecoveryCodes` | `n` codes of 80 random bits (`abcd-efgh-ijkl-mnop`; ten for 0, at most 100) to show once, and their SHA-256 hashes to store. | provisional |
| `HashRecoveryCode(code string) string` | The stored hash of a code however it is typed; `""` for what is not one. | provisional |
| `UseRecoveryCode(code string, hashes []string) (index int, ok bool)` | Which stored hash is the typed code's, every hash compared in constant time; `-1, false` for none. Deleting it is the app's, and what makes it single use. | provisional |
| `ErrInvalid`, `ErrReplayed`, `ErrSecret`, `ErrOptions`, `ErrLabel`, `ErrUnavailable` | A code that is not the one; a right one used before; a secret that cannot be read; options that cannot be; an issuer or account the address cannot hold; the last step not read or written. | provisional |

### Passkeys: package `passkey`

`github.com/LuigiDavideMicca/borgo/passkey`, new in 2.0: WebAuthn, the relying party's half. Standard library only. See [passkeys](passkey.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Config{RPID, RPName, Origins, UserVerification, ResidentKey, Timeout, CrossOrigin, UsernamelessWithoutVerification}` | The relying party. A sign-in with no username requires the person verified unless the last is set. `RPID` a domain, no scheme or port; `Origins` compared exactly; `UserVerification` and `ResidentKey` default to `preferred`; `Timeout` five minutes; `CrossOrigin` takes an answer from another site's frame. | provisional |
| `(*Config).Usable() error` | What is wrong with the settings, or nil: origins https, or http on localhost, each on `RPID` or under it. Never an `ErrInvalid`. | provisional |
| `VerificationRequired`, `VerificationPreferred`, `VerificationDiscouraged` | The values of `UserVerification`; with `required`, an answer without the UV flag is refused. | provisional |
| `AlgES256` (-7), `AlgRS256` (-257) | The two algorithms offered and read. | provisional |
| `User{ID, Name, DisplayName}` | Who a credential is made for; `ID` 1 to 64 opaque bytes, not the email. | provisional |
| `Ceremony{Kind, Challenge, UserID, Expires, Allowed}` | What the server keeps between Begin and Finish, JSON-taggable; kept server-side or signed, spent once. | provisional |
| `(*Config).BeginRegistration(u User, exclude []Credential) (json.RawMessage, Ceremony, error)` | The options for `navigator.credentials.create`, as `parseCreationOptionsFromJSON` reads them: 32-byte challenge, ES256 then RS256, attestation `none`. | provisional |
| `(*Config).FinishRegistration(cer Ceremony, response []byte) (Credential, error)` | Checks `toJSON`'s answer (64 KB at most): type, challenge in constant time, expiry, origin, cross-origin, RP id hash, UP, UV when required, AT, BS only with BE, id 1 to 1023 bytes and the one named, key kind. The attestation statement is not verified, whatever its format. | provisional |
| `Credential{ID, PublicKey, Alg, SignCount, Transports, BackupEligible, BackedUp, UserVerified, AAGUID}` | A passkey as the app stores it; `PublicKey` is PKIX DER. | provisional |
| `(*Config).BeginLogin(allow []Credential) (json.RawMessage, Ceremony, error)` | The options for `navigator.credentials.get`; no `allow` is a sign-in with no username, asked with `userVerification: "required"`. With `allow`, the `Ceremony` keeps a hash of each id. | provisional |
| `ParseLogin(response []byte) (credentialID, userHandle []byte, err error)` | Which credential an answer names and the `User.ID` the authenticator kept, nothing checked: for finding the stored credential. | provisional |
| `(*Config).FinishLogin(cer Ceremony, stored Credential, response []byte) (Login, error)` | Checks an assertion against the stored credential: as a registration for `webauthn.get`, the id is the stored one and one of those the sign-in was begun for, UV when there was no username, BE unchanged, no attested credential, signature over authenticator data and the client data's hash (ECDSA ASN.1 or RSA PKCS #1 v1.5, SHA-256), counter. | provisional |
| `Login{CredentialID, UserHandle, SignCount, BackedUp, UserVerified}` | A believed sign-in; write `SignCount` and `BackedUp` back to the row. | provisional |
| `ErrInvalid`, `ErrChallenge`, `ErrUnsupported`, `ErrCloned` | Every refusal of a browser's answer is `ErrInvalid`; the other three are also `ErrInvalid`: no such ceremony, a key kind not read, a counter that did not move on (returned with the `Login` filled). | provisional |
| Package `passkey/passkeytest` | An authenticator and browser for tests: `Authenticator{Origin, Alg, UserVerified, BackupEligible, BackedUp, Counts, AAGUID, COSEKey, Before, After, Keys}` with `Create`, `Get`, `CreateResponse`, `GetResponse`; `Parts`, `Response.JSON()`, `Key`; builders `ClientData`, `AuthData`, `Attested`, `AttestationObject`, `COSEKey`, `Sign`, and CBOR `Int`, `Bytes`, `Text`, `Array`, `Map`; `Flag*` constants. | experimental |

### Scheduled jobs: `Cron` and package `cron`

New in 1.4. See [scheduled jobs](cron.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Cron(spec, name string, run func(ctx context.Context) error) *cron.Job` | Registers a job that `Serve` and `ServeContext` start once the port is bound and stop with the shutdown, under `BORGO_SHUTDOWN_TIMEOUT`. The job it returns is read when serving starts: set its other fields before. Panics on a spec `cron.Parse` refuses, a name that is not letters, digits and `_ . : -` or is taken, a nil `run`, and a call while serving. | stable |
| `cron.Job{Name, Spec, Location, Overlap, Missed, Timeout, Store, Run}` | One job. `Location` nil is UTC; `Overlap` `cron.Skip` (default) or `cron.Queue`; `Missed` `cron.Forget` (default) or `cron.RunOnce`; `Timeout` 0 is no limit; `Store` nil runs it in each process. | stable |
| `(cron.Job).Check() (*cron.Spec, error)` | The refusals of `Add` and `Cron`, and the parsed spec. | stable |
| `cron.Overlap`, `cron.Skip`, `cron.Queue` | A time that comes while the run before it goes on is skipped, or waits for it - one at most. | stable |
| `cron.Missed`, `cron.Forget`, `cron.RunOnce` | The times that passed while nothing could run them - or reached more than a minute late - are counted and not run, or run once, as the latest. | stable |
| `cron.Scheduled(ctx) time.Time` | The time of the schedule a run was started for; zero outside a run. | stable |
| `cron.Parse(spec string, loc *time.Location) (*cron.Spec, error)` | Five fields with lists, ranges, steps and names, `@hourly` `@daily` `@midnight` `@weekly` `@monthly` `@yearly` `@annually`, `@every <duration>` of a second or more counted from 1970, and a leading `CRON_TZ=` or `TZ=`. Refuses a schedule that never comes. `loc` nil is UTC. | stable |
| `(*cron.Spec).Next(after time.Time) time.Time` | The first time strictly after `after`; a time a clock change skips runs at the end of the gap, a repeated one at its first, and a spec whose hour is `*` counts real hours. `String()` and `Location()` give the spec back. | stable |
| `cron.New() *cron.Scheduler`, `(*Scheduler).Add(j Job) error`, `Start(ctx) error`, `Stop(ctx)` | A scheduler for a program that does not serve. `Add` refuses what `Check` does, a name twice and a call after `Start`; `Start` reads each store once and refuses a table that is not there; `Stop` waits until `ctx` is done, then cancels the runs, waits two seconds more and gives their leases back. A started scheduler is also stopped by `Serve`'s shutdown. `Logf` is a field, `log.Printf`. | stable |
| `cron.NewStore(db *sql.DB, d cron.Dialect) *cron.Store` | The `borgo_cron` table the instances share: each time run by one instance, a run's lease (30 s, renewed every 10) seen by all. Panics on a dialect that is neither `cron.Postgres` nor `cron.SQLite`, and since 1.5.0 on a nil `db` - a `NewStore` in `init()`, before `main` opened the pool: call it from `main`. | stable |
| `cron.SchemaPostgres`, `cron.SchemaSQLite` | The `borgo_cron` table, for a migration of the app's own. | stable |
| `/metrics`: `borgo_cron_runs_total{name,result}`, `borgo_cron_skipped_total{name,reason}`, `borgo_cron_running`, `borgo_cron_last_success_timestamp_seconds`, `borgo_cron_last_duration_seconds`, `borgo_cron_next_run_timestamp_seconds` | Written when a job has been started in the process. | stable |

### Packages: `Under` and the `Mounter`

New in 2.0, provisional. See [packages](packages.md#the-go-half).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Under(prefix string) *Mounter` | The place an app gives a package: a plain path under `/api`. Called in `main`, before `Serve`, and handed straight to the package's `Mount`. Panics on a prefix that is not one, or that is inside another package's. | provisional |
| `(*Mounter).Package(name)` | The package says its name, first. | provisional |
| `(*Mounter).Handle(pattern, h)` | A route under the prefix: `"GET /stats"`. Typed through the bridge and listed with the package's name. | provisional |
| `(*Mounter).HandleExport(name, h)` | A Go function the package's own pages call, under `<package>.<name>`. | provisional |
| `Export0(fn)`, `Export1(fn)`, `Export2(fn)`, `Export3(fn)` | An `ExportHandler` from a function of zero to three arguments, `func(ctx, ...) (R, error)`: handed to `HandleExport`, it is typed in `.borgo/go.ts` as `go.<package>.<name>`. | provisional |
| `(*Mounter).Middleware(mw)` | Middleware in front of the package's own routes and nothing else. | provisional |
| `(*Mounter).Migrations(fsys)` | The package's `.sql` files, handed to the app through `PackageMigrations`. | provisional |
| `(*Mounter).Kind(kind) string`, `(*Mounter).Jobs(q, kinds...)` | Job kinds registered as `<package>.<kind>` on the queue the app gave. | provisional |
| `(*Mounter).Cron(spec, name, run) *cron.Job` | `Cron` for a package: the job is `<package>.<name>`. | provisional |
| `(*Mounter).Command(name, run PackageCommandFunc)` | A command: `borgo <package> <name>`. | provisional |
| `(*Mounter).Ready(check)` | `Ready` under the package's name. | provisional |
| `MountedPackages() []MountedPackage` | Every package the app mounted and what each added. | provisional |
| `PackageMigrations() []migrate.Source` | The migrations the mounted packages handed over, for `migrate.Migrator.Sources`, each with the hash of the files the build read. | provisional |
| `PackageCommand(ctx, args, out) (code int, ran bool)` | Runs `package <name> <command>` when `args` ask for it; `main` calls it before `Serve`. | provisional |
| `PackageCommandFunc`, `MountedPackage`, `Mounter` | The types of the above. | provisional |
| `migrate.Source{Name, FS, Digest}`, `migrate.Migrator.Sources`, `migrate.ErrSource`, `migrate.Removed`, `migrate.TablePrefix(name)`, `migrate.Tables(fsys, dialect)`, `migrate.Digest(fsys)` | In package `migrate`: the migrations of mounted packages, run after the app's and recorded as `<name>/<file>`. A file is taken only when it is of the [grammar of a package's migrations](packages.md#migrations) - definitions of tables and indexes named `<name>_...` - and, when `Digest` is set, only when the files read are the ones the build hashed. | provisional |

### Migrations: package `migrate`

`github.com/LuigiDavideMicca/borgo/migrate`, new in 1.4. See [migrations](migrate.md).

| Symbol | What it is for | Stability |
| --- | --- | --- |
| `Up(ctx, db *sql.DB, fsys fs.FS, d Dialect) error` | Applies every migration of `fsys` the database has not recorded: `New(db, fsys, d).Up(ctx)`. | stable |
| `New(db, fsys, d) *Migrator`, `Migrator{DB, FS, Dialect, Table, Lock, Logf}` | The runner. `Table` `schema_migrations`; `Lock` 0 is `LockKey(Table)`; `Logf` nil is silent. | stable |
| `(*Migrator).Up(ctx) ([]string, error)` | Applies in the order of the numbers, each in a transaction with its record, a file of `CONCURRENTLY` statements or one that begins with `Outside` a statement at a time; returns the names applied. Takes a Postgres advisory lock, or SQLite's write lock per file. Fills the checksum of a record an older runner kept without one. | stable |
| `(*Migrator).Plan(ctx) ([]string, error)` | What `Up` would apply, with its refusals; changes nothing. | stable |
| `(*Migrator).Status(ctx) ([]Migration, error)`, `Migration{Name, State, AppliedAt, Outside}`, `State`: `Applied`, `Pending`, `Changed`, `Missing`, `Unchecked` | Where each migration stands; changes nothing. | stable |
| `(*Migrator).Command(ctx, args []string, out io.Writer) int` | `status` and `up [--dry-run]` for the app's `main`: exit 0, 1 when `status` finds what `Up` refuses or a command fails, 2 on a misuse. | stable |
| `ErrName`, `ErrChanged`, `ErrAhead`, `ErrTransaction`, `ErrConcurrently` | What `Up` refuses before applying anything, for `errors.Is`. | stable |
| `Dialect`, `Postgres`, `SQLite` | The database spoken to. | stable |
| `Outside` | `-- outside a transaction`, the first line of a file run a statement at a time. | stable |
| `Checksum(body []byte) string` | The sha256 of a file's text, CRLF read as LF, in hex: what is recorded. | stable |
| `LockKey(table string) int64` | The advisory lock a `Migrator` on `table` takes when `Lock` is 0. | stable |
| `Names(fsys, d) ([]string, error)` | The migrations in the order `Up` applies them, with the refusals of a file that need no database: for a test. | stable |

### Not exported, but worth knowing

`bindLimit` (1 MB), `sessionCookie` (`"borgo_session"`), `sessionCookieMaxLen` (4096), `gzipMinBytes` (1024), `sseWriteTimeout` (10 s), the PBKDF2 parameters, `hashSlots` (`max(1, GOMAXPROCS/2)` unless `BORGO_HASH_SLOTS` overrides it) and `hashWait` (5 s) are all unexported constants and variables. They are *behaviour* users can observe, so they are covered by [api stability](api-stability.md) as behaviour, but there is no symbol to import.

## TypeScript: `borgo-framework`

`packages/borgo/package.json` declares eleven importable entry points — the root, `/boundary`, `/cache`, `/client`, `/internal`, `/only-if-drawn`, `/refresh-runtime`, `/router`, `/runtime`, `/tailwind` and `/testing` — plus `./package.json`. Only the root is intended for application code, with `/only-if-drawn` for [`<OnlyIfDrawn>`](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn) (new in 2.0, with `BORGO_ENGINE=2`: what stands in it is rendered and sent only if the client component it was given to draws it on the server), `/cache` for [`cache()`](client-navigation.md#server-pages-borgo_engine2) (new in 2.0, experimental: one answer per request where borgo's renderer renders the page, a plain call elsewhere) and `/testing` for an app's tests ([testing your app](testing.md)); the others exist because generated code has to import from somewhere, and their names say so.

### `borgo-framework` — values

| Export | What it is for | Stability |
| --- | --- | --- |
| `redirect(to: string, status = 303)` | Builds a redirect `Response` for a loader, an action or `middleware.ts`. | stable |
| `definePackages(list, choices?)`, `definePackage(record)` | New in 2.0. [Packages](packages.md): the list `packages.ts` exports by default, in the order it applies, with what the app says of each (`under`, `over`); and the record of one package, copied, checked field by field and frozen. What the app accepts of its packages is a file, [`packages.lock.json`](packages.md#what-the-app-accepts), written by `borgo packages accept`. | provisional |
| `revalidate` (an export of `pages/_404.tsx`) | New in 1.4.1. The 404 page says its answer is the same for everybody: the front keeps one copy per site, language and theme and answers every address no route claims with it, status 404, without a render. Absent, the page is rendered for each request ([a 404 page kept for everybody](pages-and-routing.md#a-404-page-kept-for-everybody)). | stable |
| `cacheQuery` (a page export) | New in 1.4.1. With `revalidate`: the names of the query the page reads, `["page", "sort"]`, or `[]` for none. The shared copy is keyed on those and rendered with those alone; any other parameter a client appends is ignored. Absent, the query as sent is the key, and a page keeps 16 copies of its queries ([cached pages](pages-and-routing.md#cached-pages)). | stable |
| `languages` (a page export) | New in 1.2. With `revalidate`: the language tags a cached page is written in. One shared copy is kept for each, chosen from the visitor's `Accept-Language` and rendered with that header set to that copy's tag. | stable |
| `notFound()` | New in 1.2. What a loader, a layout's loader or `middleware.ts` returns for an address that matched a route but names nothing: the visitor gets `pages/_404.tsx` with status 404, as for an address no route matches. | stable |
| `navigate(to: string \| URL, options?: { replace?: boolean }): Promise<void>` | Browser only. Goes to a page from code as a clicked link would: props fetched, chunk loaded, history pushed or replaced, nothing reloaded. Where there is no client navigation to take — a page with `hydrate = false`, a static export, another origin — the browser goes there itself. Throws for a destination that is not http(s). | stable |
| `defineForm(schema)` | New in 1.4. A schema of a form's fields; `parse(request \| formData, messages?)` gives `{ ok: true, data }`, typed from the schema, or `{ ok: false, failure: { errors, values } }` for the action to return ([typed form input](pages-and-routing.md#typed-form-input)). | stable |
| `field` | New in 1.4. The fields of a schema: `text`, `email`, `url`, `number`, `checkbox`, `date`, `choice`, `choices`, `file`. | stable |
| `DEFAULT_FORM_MESSAGES` | New in 1.4. The English sentences a field's error is said in; `parse` takes replacements. | stable |
| `useActionPending(action?)` | New in 1.4. A React hook: `{ pending, action, formData, form }` while an enhanced form's action is on its way, idle on the server; given a name, pending for that action alone ([a form that is on its way](pages-and-routing.md#a-form-that-is-on-its-way)). | stable |
| `useHydrated(): boolean` | New in 1.3. A React hook: `false` on the server and while the browser hydrates the page, `true` after — and at once in a component first mounted after that. For what the two sides render differently, a time in the visitor's zone first of all: render what both agree on until it is `true` ([pages and routing](pages-and-routing.md#a-time-in-the-visitors-zone)). | stable |
| `revalidate(): Promise<void>` | Browser only. Runs the current page's loader again and renders what it returns in place, keeping scroll and the state of what stays mounted; reloads the page where nothing is hydrated. | stable |
| `next(init?)` | What `middleware.ts` returns to let the page through; `init.headers` are added to its response. | stable |
| `rewrite(path, init?)` | What `middleware.ts` returns to render another page of this app for the request, once, without changing the URL. Refused for the page itself, `/api`, `/__borgo`, or a path with a query. | stable |
| `resubscribe()` | New in 2.0. Browser only. Makes every subscription of the page forget its position and dial again: each is judged by `CanSubscribe` with the session the browser holds now and told `onOpen({ reconnected: true, recovered: false })`. For a page that changes who is signed in without a reload; needed for safety only where `CanSubscribe` does not read borgo's session. See [who is sent what](realtime.md#who-is-sent-what). | stable |
| `subscribe(topic, onEvent, options?)` | Opens a WebSocket channel on a topic, with reconnect and backoff. Returns a `Channel`. `options.onRefused(reason)` fires once when the relay refuses the socket — its origin, or a topic `CanSubscribe` said no to: the one close that will not change on a redial — and the channel is over. `options.onOpen({ reconnected, recovered })` fires each time the socket joins the topic, with `reconnected` true on every join after the first: where a page refetches what it missed. `options.resume`, new in 2.0, asks the relay for what was missed on a topic the app keeps with `borgo.Keep`, and `recovered` is true when it is delivered right after that `onOpen`, whole and in order, before anything new; it is false without `resume`, on a first join, and whenever the gap could not be replayed: see [a topic that can be resumed](realtime.md#a-topic-that-can-be-resumed). `options.shared`, new in 1.6, puts the subscription on one socket with the page's other shared ones: see [one socket for a page](realtime.md#one-socket-for-a-page). | stable |
| `Island({ name, props, client })` | Renders a hydration marker for a component in `islands/`. `client` is `"load"` or `"visible"`. | stable |
| `CsrfField()` | Renders the hidden CSRF input a `<form method="post">` needs. | stable |
| `registerServiceWorker(path = "/sw.js")` | Registers a service worker in production only; no-ops in dev, on the server and where unsupported. | stable |
| `ApiError` | Thrown by the api client for a non-2xx response. Carries `status`, `body` — the response's text, its first 2 kB, not an object — and a route-naming message. `json()` is the body parsed, or `undefined` when it is not JSON. `fields()`, new in 1.1, is the `fields` of a 422 written for a `borgo.Invalid`, as `Record<string, string>`, and `{}` for any other refusal. | stable |
| `ApiError.is(error, route, status)`, `ApiError.route`, `ApiErrors<K>`, `ApiErrorStatus<K>`, `ApiErrorOf<K, S>` | New in 2.0. [Typed errors](typed-bridge.md#typed-errors-what-a-route-refuses-with): whether a caught error is that route's refusal with that status, narrowing `json()` to the body the handler writes under it. The statuses offered are the ones borgogen read from the Go. | stable |
| `pages(fetchPage, { most? })`, `pageItems(fetchPage, { most? })`, `Page<T>` | New in 2.0. Async iterators over [a list served a page at a time](typed-bridge.md#a-list-a-page-at-a-time-borgopage): `fetchPage` is handed the cursor of the page to ask for, `undefined` for the first. A cursor answered twice, or more than `most` pages (1000), is an error. | stable |
| `GoError` | Thrown by a `//borgo:export` call: `exportName`, the Go error's text as `message`, and `status` — 200 for an error the function returned, 400 for a call that did not fit it, 500 for a contained panic. | stable |
| `api(route, options?)` | Browser only. The typed client a loader is handed, for the calls a hydrated page makes itself: same route map, same options, `ApiError` on anything that is not 2xx. Goes through the proxy with the `X-CSRF-Token` header on unsafe methods; no retries. Throws on the server, where the context's `api` is the one to use. | stable |
| `apiFetch(input, init?)` | `fetch` for browser calls to `/api/*`, attaching the `X-CSRF-Token` header on unsafe methods. Identical to `fetch` otherwise. Loaders and actions do not need it — their `api` client calls the api's internal listener, where the header check does not run. | stable |
| `CSRF_FIELD` (`"__borgo_csrf"`) | The hidden form field name, for a page form action. | stable |
| `CSRF_HEADER` (`"X-CSRF-Token"`) | The header name, for an unsafe `/api/*` request. | stable |
| `csrfCookieValue(header)` | Reads the CSRF token from a cookie header, treating conflicting duplicates as absent. Promoted from provisional in 0.21 — see [finding 4](#duplicated-apis). | stable |
| `defineI18n(config)` | New in 1.3. Declares, in `i18n.ts`, the site's `languages`, its `defaultLanguage`, the `pathnames` translated per language (next-intl's shape) and the `origin` alternates are written under. New in 1.4: `localePrefix`, `"always"` (the default) or `"never"`, [no language in any address](i18n.md#an-app-without-a-language-in-its-addresses), each request in the one chosen for it, and with it `cookie`, the name of the cookie a visitor's choice is kept in, `borgo_lang` by default, or `false`. New in 1.4 and stable: `detect`, `true` or `{ order?, countries? }`, under `"always"`: [an address with no language in it](i18n.md#an-address-with-no-language-in-it) is sent to the same page in the language the cookie, the country or `Accept-Language` names, and `cookie` is then the cookie it reads, never writes. Refuses a malformed table where it is written. Returns the configuration with `href(lang, key, params?)`, the address of a page in a language, typed by the keys ([a site in several languages](i18n.md)). | stable |
| `defineRedirects(entries)` | New in 1.3. Declares, in `redirects.ts`, the app's [redirect table](pages-and-routing.md#redirects): `{ from, to, status, override? }` per entry, `from` named as page files name an address and `to` reusing its params. Refuses a malformed entry where it is written; the build checks the list against the pages and itself. | stable |
| `defineHosts(hosts)` | New in 1.4. Declares, as `hosts` in `redirects.ts`, [the names the site moves](pages-and-routing.md#hosts): `{ redirects?: [{ from, to, status }], canonical?: { to, status } }`, `from` a host name or `*.example.com`, `to` an origin the request's path and query are put after. Refuses a malformed line, a name listed twice and a loop where it is written; the build checks it again. | stable |
| `defineCsp(additions)` | New in 1.4. Declares, as a page's or a layout's `csp` export, [the sources its documents add to the content security policy](security.md#a-pages-own-sources): `{ "frame-src": ["https://app.cal.com"], ... }`, ten directives, `'self'`, `https://` origins, `wss://` in `connect-src` and hashes in `script-src` and `style-src`. Refuses anything else where it is written; the build and the boot check it again. | stable |
| `defineFont(declaration)` | New in 1.3. Declares, in `fonts.ts`, a [family the app serves itself](fonts.md): `{ family, src: [{ path, weight?, style?, unicodeRange?, preload?, subset?, convert? }], display?, preload?, fallback?, adjustFallback?, variable?, card?, subset?, convert? }`; `subset`, new in 2.0, a unicode-range or `{ ranges?, text? }`, [the characters a file is cut to at build](fonts.md#cutting-a-font-to-its-characters); `convert`, new in 2.0, `false` to serve a `.ttf`, `.otf` or `.woff` as it is [rather than as a woff2](fonts.md#conversion); `card`, new in 1.4, `[{ path, weight, style? }]`, the static files a social card draws the family with, one per weight ([the files of a card](fonts.md#the-files-of-a-card)). Refuses a malformed declaration where it is written. Returns `{ family, className, variable, style, declaration }`: the class and the `style` set the family, `variable` is the custom property the build sets on `:root`. | stable |
| `defineSitemap(config)` | New in 1.3. Declares, in `sitemap.ts`, [the site's sitemap](sitemaps-and-feeds.md#the-sitemap): `{ origin?, routes?, exclude?, entries?, revalidate?, tags?, indexNow? }`, the pages without params listed on their own and `entries(context)` adding `{ path, languages?, alternates?, lastModified?, changeFrequency?, priority? }`. New in 2.0: an entry's `images?`, `videos?` and `news?`, [the image, video and news extensions](sitemaps-and-feeds.md#images-videos-and-news) of the protocol. New in 1.4: `indexNow: { key }`, the key served at `/<key>.txt` for [`borgo indexnow`](sitemaps-and-feeds.md#indexnow). Refuses a malformed configuration where it is written; entries are checked each time they are computed. | stable |
| `defineCard(card)` | New in 1.3. Declares, as a page's `card` export, [the image a link to the page shows](social-cards.md): `{ render, alt, size?, fonts?, origin?, revalidate?, tags? }`, `render` and `alt` called with the page's props and `{ params, lang, t, layouts }`. Refuses a malformed card where it is written. | stable |
| `defineRobots(config)` | New in 1.3. Declares, in `robots.ts`, what `/robots.txt` says: `{ rules, sitemap?, host? }`, Next's shape and output ([robots.txt](sitemaps-and-feeds.md#robotstxt)). | stable |
| `defineFeeds(config)` | New in 1.3. Declares, in `feeds.ts`, `{ origin?, feeds }`: RSS 2.0 or Atom feeds - and, new in 2.0, [JSON Feed 1.1](sitemaps-and-feeds.md#json-feed) with `format: "json"` - of `{ title, url, date, updated?, summary?, content?, author?, id? }` items, one per language for a path starting with `/[lang]`, linked from the head ([feeds](sitemaps-and-feeds.md#feeds)). | stable |
| `defineLlms(config)` | New in 1.4. Declares, in `llms.ts`, what [`/llms.txt`](sitemaps-and-feeds.md#llmstxt) says: `{ title, summary?, details?, sections, full?, origin?, revalidate?, tags? }`, `sections` a list of `{ title, links: [{ title, url, description?, content? }] }` or a function of `{ api, apiUrl }` returning one; `title`, `summary` and `details` a string or a function of the same context, async or not since 1.4.1; `full` adds `/llms-full.txt`. Refuses a malformed configuration where it is written; computed sections are checked each time. | stable |
| `defineImages(config)` | New in 1.3. Declares, in `images.ts`, how the build makes the files of `images/`: `{ widths?, avif?: { quality?, effort? }, webp?: { quality?, effort? }, jpeg?: { quality? }, png?: { compressionLevel? }, folders? }`, `folders` mapping a folder of `images/` to the same settings without `folders`. Refuses a setting it does not know, a number out of its range or not whole, and a ladder out of order or of more than 16 widths, where it is written; the build checks it again, and refuses a folder that holds no image ([the widths and the qualities](images.md#the-widths-and-the-qualities)). Since 2.0 also `crop?: { aspect: [w, h], focus?: { x, y } }`, at the top and in a folder (`false` in a folder leaves its images whole): every image cut to those proportions before its sizes are made; needs sharp ([a crop](images.md#a-crop)). | stable |
| `defineImages({ runtime })` | New in 1.4. `true` or `{ widths?, formats?, avif?, webp?, jpeg?, png?, maxPixels?, cacheSize?, maxAge?, remote? }`: turns `/_image` on, at those widths and formats, and `<Image>` with a string `src` ([the settings](images.md#the-settings)). Off when left out. | stable |
| `defineImages({ runtime: { remote } })` | New in 2.0. The other sites `/_image` may fetch a picture from: 1 to 64 addresses (`"https://media.example.com/uploads/"`) or patterns (`RemoteImagePattern`: `{ hostname, protocol?, port?, pathname?, query? }`), or `RemoteImages`: `{ patterns, maxBytes?, timeout?, revalidate? }`. Left out, nothing is fetched. A list that is not one stops the build with `BORGO_E4100`; an `<Image>` of an address off it fails the render with `BORGO_E4101` ([a picture from another site](images.md#a-picture-from-another-site)). | stable |
| `defineImages({ animationBudget })` | New in 2.0. A whole number of pixels, 1 to 100 billion: the frames of every animation one build makes, width by height by frames, added up; 2 billion when left out. Past it a `.gif` is left with a warning and a `.webp` stops the build, `BORGO_E4143`; what the cache holds is not counted ([an image that moves](images.md#an-image-that-moves)). | stable |
| `defineContent(config)` | New in 1.4. Declares, in `content.ts`, the app's [Markdown collections](content.md): `{ collections: { [name]: { dir, schema?, url?, languages?, exclude?, html?, search?, imageSizes?, remoteImages?, headingIds?, sort?, link? } } }`, `schema` a Standard Schema (zod, valibot, arktype) checking each file's frontmatter. Since 1.4.1 a collection may also say `file` (one Markdown file, in place of `dir`), `split` (one file as an entry per heading), `site` (the site of `sites.ts` it is on, so two sites may hold the same addresses), `externalLinks` (`{ rel?, target? }` of a link to another site), `code` (the html of a fenced block), `kind: "data"` with `items` (a [data collection](content.md#data-json-yaml-and-toml) of JSON, YAML and TOML files) and `references` (fields that name entries of another collection, checked at build). Refuses a setting it does not know, overlapping folders, a `url` with a param other than `slug` and a raw-HTML tag that runs code, where it is written; the build renders every file and refuses a frontmatter, a link or an image that does not hold, at its file and line. | stable |
| `content` | New in 1.4. What the build made of `content.ts`, read on the server - in a loader, an action, `sitemap.ts`, `feeds.ts` - from `.borgo/content.json`: `getCollection(name, { lang? })`, `getEntry(name, slug, { lang? })`, `searchIndex(name, { lang? })` (the address of the search index under `/assets`), `sitemap(name)` (sitemap entries), `feed(name, { lang?, limit?, origin? })` (feed items, newest first) and `llms(name, { lang? })` (links of `llms.ts`, the Markdown as their text). Since 1.4.1 each takes `site` in its query: a collection that is on other sites answers with no entry. Throws in the browser ([reading it in a loader](content.md#reading-it-in-a-loader)). | stable |
| `Image` | New in 1.3. A React component: an [image of `images/`](images.md) as a `<picture>` of the AVIF, WebP and fallback files the build made, `width` and `height` always written. Props: `src` (a static import of `images/`, required; a string is refused), `alt` (required), `sizes`, `width`, `height`, `priority` (eager, `fetchpriority="high"`, the AVIF preloaded), `placeholder` (`"blur"` or `"empty"`), `loading`; any other attribute goes to the `<img>`. Lazy and `decoding="async"` unless `priority`. Since 2.0: `art`, a list of at most 8 `{ media, src, width?, height?, sizes? }` written as `<source media>` ahead of `src`'s, each with its own box and its own preload ([another picture for another screen](images.md#another-picture-for-another-screen)); `focus`, a name or `{ x, y }` from 0 to 1, written as `object-fit: cover` and `object-position` ([a focal point](images.md#a-focal-point)); and an import that [moves](images.md#an-image-that-moves) is rendered with its still first frame under `(prefers-reduced-motion: reduce)`. | stable |
| `useLanguage()` | New in 1.3. A React hook, in an app with `i18n.ts`: `{ lang, alternates }`, the language the page is rendered in and its address in every language with `x-default`, on the server and in the browser, in a page and in an island. For a language switcher. | stable |
| `useT(namespace?)` | New in 1.3. A React hook, in an app with `i18n.ts`: `t(key, values)` over `messages/<lang>.json` of the page's language - `{name}`, `{n, number}`, `{d, date}`, `plural` and `select` - with `t.rich`, `t.raw` and `t.has`. On the server and in the browser, in a page and in an island; a key the file lacks is shown as itself ([messages](i18n.md#messages)). | stable |
| `definePwa(config)` | New in 1.6. Declares, in `pwa.ts`, [the app as it is installed](pwa.md): `{ name, icons, themeColor, background }` and `shortName?`, `description?`, `lang?`, `start?`, `id?`, `maskable?`, `categories?`, `shortcuts?`, `share?`, `desk?`, `phone?`, `manifest?`. Refuses any other option or value where it is written. | stable |
| `useLaunch(to?)` | New in 1.6. A React hook, in an app with `pwa.ts`, called once in the root layout: a link, a shortcut or a share that comes to the window already open goes through `navigate()` ([a launch](pwa.md#a-launch-into-the-open-window)). `to(url)` may return another address, or `null` to stay. | stable |
| `useInstall()` | New in 1.6. A React hook, in an app with `pwa.ts`: `{ way, install }`, how this browser installs the app - `"prompt"`, `"ios"`, `"mac"`, `"installed"` or `"none"` - and the install itself where it offered one ([asking to install](pwa.md#asking-to-install)). | stable |
| `openLink(link, { allow, hosts? })` | New in 1.6. The path a [link of the app's own](pwa.md#links-of-the-apps-own) opens, when it is one of the routes in `allow`, or `null`: never another origin's address. | stable |
| `defineTheme(config?)` | New in 1.4. Declares, in `theme.ts`, that the app is [painted in the visitor's theme](theme.md): `{ default?, themes?, axes?, migrateFrom?, sync? }`, `default` being `"light"`, `"dark"`, `"system"` (the default) or one of `themes`; new in 1.6, `themes`, the app's own by name, [dark between two hours](theme.md#a-theme-that-follows-the-hour) of the visitor's clock, and `axes`, [other choices painted on `<html>`](theme.md#density-contrast-and-other-axes), at most 32 combinations with the themes; since 1.4.1 `migrateFrom`, a `localStorage` key whose choice is carried into the cookie once, and `sync`, which repaints the other tabs ([both](theme.md#a-choice-kept-before-themets-and-other-tabs)), off unless set. Refuses any other option or value where it is written. | stable |
| `useTheme()` | New in 1.4. A React hook, in an app with `theme.ts`: `{ theme, setTheme }`, the theme the page is painted in - the server's word on the server, `<html>`'s in the browser - and the setter. New in 1.6: `resolved`, `"light"` or `"dark"`, `undefined` on the server and while hydrating when only the browser can say, and `axes`, the value of each axis. In a page and in an island; throws in an app without `theme.ts`. | stable |
| `setTheme(choice)` | New in 1.4. Browser only. A theme; since 1.6 also `null`, which goes back to the default and removes the cookie, or `{ density: "compact" }`, a value or `null` for an axis. Writes the `borgo_theme` cookie, sets `data-theme` and `color-scheme` on `<html>`, and renders every `useTheme()` of the page again; a word that is not a theme does nothing. | stable |
| `defineSites(config)` | New in 1.4. Declares, in `sites.ts`, [the sites one process serves](sites.md): `{ default?, sites: { [id]: { origin, hosts?, data?, analytics? } } }`. Refuses a name of two sites, an origin of two, hosts without the origin's own, data JSON does not carry as it is and an analytics attribute that is not `data-*`, `crossorigin`, `referrerpolicy` or `integrity`, where it is written; the build checks it again. Returns the table, browser-safe, with `get(id)`. | stable |
| `useSite<D>(): Site<D>` | New in 1.4. A React hook, in an app with `sites.ts`: `{ id, origin, data }` of the site the page is served for, on the server and in the browser, in a page, a layout and an island. Throws in an app without `sites.ts`. | stable |
| `ThemeToggle` | New in 1.4. A React component, in an app with `theme.ts`: a form of three buttons, `light`, `dark` and `system`, and one for each of `theme.ts`'s `themes`, the one in use `aria-pressed`. Without JavaScript it posts to `/_theme`; hydrated, it calls `setTheme` and posts nothing. Props: `labels?`, `label?`, `back?`, `className?` ([changing it](theme.md#changing-it)). | stable |
| `PackagesAdmin` | New in 2.0. A React component: the entries [packages](packages.md#entries-in-the-apps-conventions) add to an admin, as a `<nav>` of links - `<PackagesAdmin entries={admin} roles={user.roles} />`, with `admin` imported from `.borgo/admin.gen`, the list the build writes from `packages.ts`. An entry that asks for a `role` is drawn for a visitor whose `roles` (a name or a list) hold it; without `roles`, only the entries that ask for none. An `href` that is not a path of the app is never drawn, and nothing is drawn when no entry is left. Leaving an entry out hides a link and closes nothing: the page behind it is closed by the guard above its address. `className`, and `label` for the accessible name (`"Packages"`). |
| `defineEnv(schema, runtimeEnv?)` | Declares the app's [typed environment](environment.md) in `env.ts`: validated before the server binds, typed at the call site, client values allowlisted into the bundle by the `BORGO_PUBLIC_` prefix. | stable |
| `onClientError(handler: (error: unknown, info: unknown) => void)` | Registers the handler that is told of a failure React meets in the browser on a hydrated page: a page that threw while rendering and was caught by its boundary, an error nothing caught, an error React recovered from. One handler; a second call replaces the first. A handler that throws is ignored. | stable |
| `defineClient(config)` | New in 1.4. Declares, in `client.config.ts`, how the build bundles the [client entries](client-entries.md) of `client/`: `{ plugins?, define?, shared?, islands? }`, Bun bundler plugins run on `client/` and what it imports and never on a page, identifiers replaced by the code each value spells, and since 1.4.1 `shared`, the packages and the modules of the app (`"./widgets/store.ts"`) the entries and the pages' bundle load as [one module](client-entries.md#one-module-for-the-islands-and-the-entries-shared), and `islands: true`, which runs the plugins on [what the islands import](client-entries.md#a-component-of-another-framework-in-an-island-islands) too. Refuses another key, a plugin without a `name` and a `setup`, a value that is not a string, a name starting with `__BORGO_`, and any value of the environment - `process.env.*`, `Bun.env.*`, `import.meta.env.*` - which a define would freeze into a public file, where it is written. | stable |
| `href(route, params?, options?)` | New in 1.4. The address of a page of the app, from its route as its file names it - `"/blog/[slug]"` - and its params: each value one percent-encoded segment, a list for a catch-all, `options.query` and `options.hash` after the path. With `.borgo/page-routes.d.ts` in the program, `tsc` refuses a route no page has and a param missing, misspelt or of the wrong shape; without it, any string. Throws for a value that can be no segment - empty, `.`, `..`, or holding a slash ([links to pages](pages-and-routing.md#links-to-pages)). | stable |
| `onServerError(handler: (error: unknown, context: { request?: Request }) => void)` | Registers the handler that is told of a failure while a page is rendered on the server: a page or a loader that threw, a stream that failed after its first byte. The log line and the `500` are unchanged. One handler; a handler that throws is ignored. | stable |

### `borgo-framework` — types

| Export | What it is for | Stability |
| --- | --- | --- |
| `PackageRecord`, `Packages`, `PackagePages`, `PackageHeadTag`, `PackageAcceptance`, `PackageCollection`, `PackageAdminEntry`, `PackageDevPanel`, `PackageCommand` | New in 2.0. The shapes of [a package's record](packages.md#writing-a-package). | provisional |
| `ApiRoutes` | Empty interface the generated `.borgo/api-types.d.ts` augments with one entry per Go route. The seam of the typed bridge. | stable |
| `PageRoutes` | New in 1.4. Empty interface the generated `.borgo/page-routes.d.ts` augments with one key per address the router answers, `"/blog/[slug]": true`. What `href` is typed by. | stable |
| `AppTheme` | New in 1.6. Empty interface the generated `.borgo/page-routes.d.ts` augments with the names of `theme.ts`'s `themes` and the values of its `axes`. What `Theme`, `useTheme` and `setTheme` are typed by. | stable |
| `PageRoute`, `HrefParams<R>`, `HrefOptions`, `HrefArgs<R>` | New in 1.4. A key of `PageRoutes`, or `string` where none are declared; the params `href` takes for a route - a string or a number for `[name]`, a list of one or more for `[...name]`, an optional list for `[[...name]]`; `{ query?, hash? }`; and the arguments after the route. | stable |
| `WsEvents` | Empty interface mapping `"topic/event"` to a payload type. Filled by `borgo.Push` calls, or declared by hand for browser-published events. | stable |
| `LoaderContext` | `{ request, params, api, apiUrl, session, locals, once }` handed to a page's `loader`. `once(key, load)`, new in 1.1, gives every loader of the route that asks under one key the same promise: the first to ask starts the work. New in 1.3: `LoaderContext<"/docs/[...slug]">` types `params` from the route as its file names it; the bare `LoaderContext` keeps every value a string; `lang`, the page's language in an app with `i18n.ts`; and `t`, every message of it, keys shown as themselves where there are none; and `country`, the visitor's country as `borgo.Country` decided it, `""` when unknown and in a cached page's copy. New in 1.4: `theme`, in an app with `theme.ts`, the theme of the visitor's cookie or the default - in a cached page's copy, the copy's. | stable |
| `Site`, `SiteEntry`, `Sites`, `SitesConfig`, `SiteDeclaration`, `SiteAnalytics` | New in 1.4. A site as a page reads it, `{ id, origin, data }`; one site of the table, with its `hosts` and `analytics`; what `defineSites` returns and takes; one site as it is declared; and its analytics script, `{ src, attributes? }`. In an app with `sites.ts`, `site` is in `LoaderContext`, `ActionContext`, `HeadContext` (and so `CardContext`), `PageMiddlewareContext` and `SitemapContext` (and so `FeedContext` and `LlmsContext`), and a feed's `title` and `description` functions are told it. | stable |
| `Sitemap`, `SitemapConfig`, `SitemapEntry`, `SitemapContext`, `ChangeFrequency` | New in 1.3. The configuration of `sitemap.ts`, one of its entries, what `entries()` is called with (`{ api, apiUrl }`, calling as nobody), and the seven change frequencies. | stable |
| `SitemapImage`, `SitemapVideo`, `SitemapNews`, `SitemapVideoRestriction`, `SitemapVideoPlatform` | New in 2.0. What an entry's `images`, `videos` and `news` take: an image's address or `{ url }`; a video, `{ thumbnail, title, description, content?, player?, duration?, expires?, rating?, views?, published?, tags?, familyFriendly?, restriction?, requiresSubscription?, uploader?, platform?, live? }`, with its `{ relationship, countries }` and `{ relationship, platforms }`; and an article, `{ publication: { name, language? }, date, title }`. | stable |
| `Robots`, `RobotsConfig`, `RobotsRule` | New in 1.3. The configuration of `robots.ts` and one group of it. | stable |
| `Feeds`, `FeedsConfig`, `FeedDeclaration`, `FeedItem`, `FeedAuthor`, `FeedContext` | New in 1.3. The configuration of `feeds.ts`, one feed, one item, an author, and what `items()` is called with (`{ api, apiUrl, lang? }`). New in 2.0: `FeedFormat`, `"rss"`, `"atom"` or `"json"`. | stable |
| `Llms`, `LlmsConfig`, `LlmsSection`, `LlmsLink`, `LlmsContext` | New in 1.4. The configuration of `llms.ts`, one section, one link, and what `sections()` is called with (`{ api, apiUrl }`, calling as nobody). `title`, `summary` and `details` may be functions of the same context, checked on what they return. | stable |
| `Redirect`, `RedirectStatus` | New in 1.3. One entry of `redirects.ts`, and the four statuses it takes: `301`, `302`, `307`, `308`. New in 1.4 and stable: `keepQuery: false`, the request's query left behind ([redirects](pages-and-routing.md#redirects)). | stable |
| `Hosts`, `HostRedirect`, `TrailingSlash` | New in 1.4. What `defineHosts` takes, one of its lines, and `"never" \| "always"`, the values of `trailingSlash`. | stable |
| `Csp`, `CspDirective` | New in 1.4. What `defineCsp` takes, and the ten directives a page adds to. | stable |
| `Card`, `CardDeclaration`, `CardContext`, `CardSize` | New in 1.3. What `defineCard` takes and returns, the second argument of `render` and `alt`, and `{ width, height }`. | stable |
| `Font`, `FontDeclaration`, `FontSource`, `FontCardSource`, `FontDisplay`, `FontStyle`, `FallbackFont`, `FontSubset` | New in 1.3 (`FontCardSource` in 1.4, `FontSubset` in 2.0). What `defineFont` takes and returns, one file of a family, one file of its cards, the values of `display` and `style`, the three system faces a fallback is fitted on, and the characters a file is cut to. | stable |
| `ContentCollections` | New in 1.4. Empty interface an app augments with its collections, collection name -> the data of an entry, so `content` is typed: `declare module "borgo-framework" { interface ContentCollections extends CollectionsOf<typeof content> {} }` beside `defineContent`. | stable |
| `ContentDataEntry`, `ContentDataOf` | New in 1.4.1. An entry of a [data collection](content.md#data-json-yaml-and-toml), `{ collection, slug, id, file, data }`, and the type `CollectionsOf` marks such a collection with, so that `content.getCollection` returns it. | stable |
| `ContentFence`, `ContentSplit`, `ContentSplitHeading`, `ContentExternalLinks` | New in 1.4.1. What a collection's [`code`](content.md#code) is handed for a fenced block - `{ lang, title?, meta, info, code, html, group, index, file, line }` - the `{ level, entry? }` of [`split`](content.md#one-file-and-one-file-as-many-entries) and the heading its `entry` is handed, `{ text, raw, id, index, slug, data }`, and the `{ rel?, target? }` of [`externalLinks`](content.md#links). | stable |
| `Content`, `ContentConfig`, `CollectionConfig`, `CollectionsOf`, `ContentEntry`, `ContentQuery`, `ContentUrlContext`, `TocEntry`, `StandardSchemaV1` | New in 1.4. What `defineContent` takes and returns, one collection's settings, the data of each collection of a `defineContent` result, one entry - `{ collection, slug, lang?, file, url?, data, title, excerpt, html, toc, words, minutes, markdown, alternates }` - the `{ lang?, site? }` of a query, what a `url` function is called with, a heading of `toc` (`{ id, text, depth }`), and the [Standard Schema](https://standardschema.dev) interface a schema implements. | stable |
| `ImagesConfig`, `ImageSettings` | New in 1.3. What `defineImages` takes, and the settings of one folder: the same without `folders`. | stable |
| `ImageCrop`, `ImageArt`, `ImageFocus` | New in 2.0. The `crop` of `defineImages`, `{ aspect, focus? }`; one entry of `<Image art>`; and what `<Image focus>` takes. | stable |
| `StaticImage`, `ImageSource`, `ImageCandidate`, `ImageProps` | New in 1.3; since 1.4 `ImageProps.src` takes a string too, a picture named at run time ([images](images.md#a-picture-named-at-run-time)), stable. What an import of `images/` is - `{ src, width, height, sources, blurDataURL? }`, the image as it is seen and its files by format, AVIF and WebP first and the fallback last, each a list of `[url, width]` - and the props of `Image`. Every `*.jpg`, `*.jpeg`, `*.png`, `*.webp` and `*.avif` import is typed as `StaticImage` in an app that imports `borgo-framework`, and since 2.0 every `*.gif`. Since 2.0 `ImageSource.type` may be `"image/gif"`, the fallback of an image that moves, and `StaticImage` has `still?`, the sources of its first frame; a reader that lists the types it knows should take another as a file it does not show. | stable |
| `RouteParams<R>` | New in 1.3. The params of a route as its file names it: `RouteParams<"/docs/[...slug]">` is `{ slug: string[] }`, `[name]` a string, `[...name]` and `[[...name]]` a `string[]`. | stable |
| `Session` | The session Go verified, as loaders, actions and `middleware.ts` receive it. An app types it by augmenting the interface: `declare module "borgo-framework" { interface Session { userId: number } }`. | stable |
| `Locals` | What `api/middleware.go` forwarded with `borgo.Forward`, typed the same way. | stable |
| `PageMiddleware` | The type of `middleware.ts`'s `middleware`: `(request, { url, params, session, locals, country }) => next() \| rewrite() \| Response`, or a promise of one. | stable |
| `PageMiddlewareContext` | The second argument of a `PageMiddleware`. New in 1.3: `country`, optional in the type so a context built by hand in a test still compiles, and always set by borgo. | stable |
| `MiddlewareResult` | What `next()` and `rewrite()` return. | stable |
| `ActionContext` | The same shape without `once`, handed to a page's `action`. Takes the route like `LoaderContext`, since 1.3, and carries `country` like it. New in 1.4: `action?`, the name of the action that runs, `"default"` for a post without one. | stable |
| `Actions` | New in 1.4. A page's `actions` export: an object of actions by name. | stable |
| `Form`, `Field`, `FormSchema`, `FormValues`, `FormFailure`, `FormResult`, `FormMessages`, `TextOptions`, `NumberOptions`, `ChoiceOptions`, `ListOptions`, `FileOptions`, `ActionPending` | New in 1.4. The types of `defineForm`, `field` and `useActionPending`. | stable |
| `PrerenderContext` | `{ api, apiUrl }` handed to `prerenderPaths` during `borgo export`. New in 1.3: `lang`, for a page under `pages/[lang]/`, which is asked once per language. | stable |
| `Head` | `{ title?, meta?, links?, lang?, jsonLd? }`. New in 1.1: `lang`, the language tag written on `<html>` for this page, and `links`, the `<link>` elements that relate the page to others (`canonical`, `alternate`, `prev`, `next`, `author`, `license`, `help`, `me`) - one that loads code or a stylesheet is dropped. Since 1.4.1 also `icon`, `apple-touch-icon` and `manifest`, as paths of the site alone, which replace `index.html`'s links of the same `rel` ([the head](pages-and-routing.md#the-page-head)). New in 1.4: `jsonLd`, one object or a list, each written as a `<script type="application/ld+json">` with `<`, `>` and `&` escaped, and no nonce ([structured data](pages-and-routing.md#structured-data)). Will grow optional fields; growth is additive. | stable |
| `JsonLd` | New in 1.4. One object of `head.jsonLd`: `{ [key: string]: unknown }`, the shape schema.org describes. | stable |
| `HeadContext` | `{ layouts }`, the second argument of a `head` function: what the layouts around the page loaded, outermost first, `null` for a layout without a loader. New in 1.3: `t`, over the messages the page ships, and in an app with `i18n.ts` `lang`, and `alternates` for a page under `pages/[lang]/`. New in 1.4: `site`, in an app with `sites.ts`, and `origin`, the origin the app's addresses are written under - the site's, else `i18n.ts`'s, else `BORGO_ORIGIN`'s; left out when none names one, and never read from a request ([the origin of a page](pages-and-routing.md#the-origin-of-a-page)). | stable |
| `PwaConfig`, `InstallWay` | New in 1.6. What `definePwa` takes and returns, and the `way` of `useInstall`. | stable |
| `Theme`, `ThemeConfig`, `ThemeSettings`, `ThemeToggleProps` | New in 1.4. `"light" \| "dark" \| "system"`, what `defineTheme` takes and returns, and the props of `ThemeToggle`. | stable |
| `PackagesAdminProps`, `PackagesAdminEntry` | New in 2.0. The props of `PackagesAdmin`, and one entry of the generated list: `{ package, label, href, role? }`. |
| `I18n`, `I18nConfig`, `Pathnames` | New in 1.3. What `defineI18n` takes and returns. | stable |
| `Translate`, `Messages`, `TranslationValues`, `RichValues` | New in 1.3. The type of `t`, of a language's file, and of the values `t` and `t.rich` fill a message with. | stable |
| `ClientConfig`, `ClientPlugin` | New in 1.4. What `defineClient` takes, and a plugin of it: `{ name, setup(build) }`, the shape of a Bun bundler plugin. | stable |
| `HydrateMode` | `boolean \| "visible"`. | stable |
| `Channel<T>` | `{ publish(...), close() }` returned by `subscribe`. | stable |
| `SubscribeOptions` | `{ onRefused?, onOpen?, shared? }`, the third argument of `subscribe`. | stable |
| `Env<S>` / `EnvSchema` / `EnvSpec` / `EnvType` | The shapes behind `defineEnv`: the schema, one variable's spec, the built-in type names, the typed result. | stable |
| `IslandProps` | Props of `<Island>`. | stable |
| `ApiClient` | The typed `api(...)` function's type. | stable |
| `ApiOptions<K>` | `{ query?, headers?, timeout?, body, params }` — `body` and `params` become required when the route declares them. | stable |
| `ApiResponse<K>` / `ApiRequest<K>` | Response and request types for a route key. | stable |
| `ApiRouteKey` | The union of registered route patterns, or `string` when none are. | internal |
| `PageModule` | The shape of a `pages/*.tsx` module. | stable |
| `LayoutModule` | The shape of a `_layout.tsx` module. | stable |
| `LayoutProps<typeof loader>` | The props of a layout component: `children`, and what the layout's `loader` returns. Since 2.0 a second parameter names the layout's [slots](pages-and-routing.md#slots-a-layout-with-more-than-one-hole), each a `ReactNode` prop: `LayoutProps<typeof loader, "activity" \| "team">`. | stable |
| `Guard`, `GuardContext`, `GuardData` | 2.0. The type of `export const guard` on a page or a layout, what it is told, and the interface an app augments with what its guards hand down - read as `guarded` in loaders and actions. See [guards](middleware-and-authorization.md#guards-export-const-guard). | stable |
| `SlotModule` | 2.0. What a slot page exports: its component, and `loader`, `ErrorBoundary`, `Loading`. | stable |
| `Route` | A manifest entry: pattern, file, module, layouts, islands flag. | internal |
| `TopicEvents<T>` / `TopicEventName<T>` / `PublishArgs<T>` | Conditional-type machinery behind `subscribe`'s and `publish`'s typing. | internal |

`PageModule` and `LayoutModule` are public rather than internal because they *describe* the page contract users write against — but nothing forces a page to import them, and their field set will grow as the page model does: a minor may add an optional field, which is the rule for every type an app does not construct.

### `borgo-framework/client`

The calls behind the hooks, with no React: for a custom element, an entry of `client/`, a component of another framework. Browser-only. [Client entries](client-entries.md#borgo-without-react-borgo-frameworkclient) says what each reads and what an entry's own copy means.

| Export | What it is | Status |
|---|---|---|
| `apiFetch`, `subscribe`, `resubscribe`, `navigate`, `setTheme`, `href` | The functions of the root entry, the same objects. | stable |
| `csrfToken()` | The CSRF token of this browser, issued when the page had none. | stable |
| `t(key, values?)` | A message of the page's language, as `useT()` returns one; no `t.rich`. | stable |
| `language()` | `{ lang, alternates }`, as `useLanguage()`. | stable |
| `getTheme()` | `{ theme, resolved, axes }` or `null`, as `useTheme()`. | stable |
| `onTheme(listener)` | Told of every change of the look; returns what stops it. | stable |
| types `Channel`, `SubscribeOptions`, `HrefArgs`, `HrefOptions`, `HrefParams`, `PageRoute`, `Theme`, `ThemeAxes`, `ThemeChoice`, `ThemeLook`, `Translate`, `TranslationValues` | The types of the above. | stable |

### `borgo-framework/router`

Imported by the generated `.borgo/routes.gen.tsx` for `type Route`. Since 0.21 nothing here is reachable from the root entry: `filePathToPattern`, `matchRoute` and `resolveHead` were dropped from it ([finding 7](#duplicated-apis)) and `safeDecode` was never on it. The type re-exports below still name the same types the root entry exports.

| Export | What it is for | Stability |
| --- | --- | --- |
| `safeDecode(s)` | `decodeURIComponent` that returns the input unchanged on a malformed escape. | internal |
| `safeHeadAttrs(meta)` | Filters a `head.meta` entry down to the attribute pairs safe to render. | internal |
| `filePathToPattern`, `matchRoute`, `resolveHead` | File path → route pattern, pattern matching with params, and `head` resolution — shared between the build, the SSR server and the browser runtime. | internal |
| `safeLang(lang)`, `makeRouteBoundary(Component, createElement)` | What a `head.lang` may hold, or `null`; and the boundary every page is rendered in, built from the app's own React on both sides. | internal |
| `safeHeadLink(link)`, `shownRels(head)`, `shownRelOf(rel)`, `withoutShellLinks(html, rels)`, `canonicalPath(pathname)`, `loadRoute`, `guardRoute`, `splitLayoutData`, `LAYOUT_DATA` | The `head.links` filter, the one spelling of a path, and the loader and layout-data plumbing the server and the runtime share. | internal |
| `Route`, `PageModule`, `LayoutModule`, `LayoutProps`, `LoaderContext`, `ActionContext`, `PrerenderContext`, `Head`, `HeadContext`, `HydrateMode`, `Session`, `Locals` | Type re-exports. | see root entry |

**The subpath itself is internal.** It exists because generated code needs a stable specifier.

### `borgo-framework/runtime`

The browser runtime. Imported by the generated client entries (`.borgo/client.tsx`, `.borgo/islands-client.tsx`, `.borgo/client-routes.gen.ts`), never by application code.

| Export | What it is for | Stability |
| --- | --- | --- |
| `mount({ createElement, hydrateRoot, Component, routes, notFound })` | Hydrates the page and installs client navigation, form enhancement, prefetching, scroll restoration and (in dev) the fast-refresh channel. | internal |
| `mountIslands({ createElement, hydrateRoot, islands })` | Hydrates `<Island>` markers on a page that ships no page bundle. | internal |
| `redirectUrl(raw)` | Parses a redirect target, rejecting anything that is not `http:`/`https:`. | internal |
| `asProps(value)` | Coerces an untrusted loader payload to a props object. | internal |
| `propsPathEnabled()`, `devUpdatePlan(files, current)`, `actionOutcome(res)`, `tooLargeDetail(res)` | Whether the `?__borgo=props` path was compiled in; what a dev update does to the page on screen; how an action response is classified (`action`, `raw`, `too-large`, `unknown`); the detail text of a 413. | internal |
| `ClientPageModule`, `ClientRoute`, `MountOptions`, `MountIslandsOptions`, `ActionOutcome` | Types of the above. `ClientRoute` appears in generated code. | internal |

### `borgo-framework/internal`

Everything the generated client entries need and nothing an application should write by hand. The name is the contract: this subpath carries no stability promise and may change in any release.

| Export | What it is for | Stability |
| --- | --- | --- |
| `CSRF_COOKIE` (`"borgo_csrf"`) | The double-submit cookie's name, for the framework's own modules. Moved here from the root entry in 1.0: the names of borgo's two cookies are a wire contract, [written down below](#markers-params-and-headers-the-runtime-owns), not symbols an app imports; an app reads the token with `csrfCookieValue`. | internal |
| `browserEnv()` | The schema-less proxy the generated client shim of `env.ts` is built on. Moved here from the root entry in 1.0; the import the shim writes moved with it. | internal |
| `registerNavigator(navigator)`, `clientNavigator()` | How the mounted runtime hands `navigate()` and `revalidate()` its own navigation. | internal |
| `setClientErrorHandler(handler)`, `reportClientError(error, info)`, `setServerErrorHandler(handler)`, `reportServerError(error, context?)` | What `onClientError` and `onServerError` set, and how the runtime and the render service reach it. | internal |
| `registerCsrf(react: CsrfReact \| null)` | Installs the React functions (`createElement`, `createContext`, `useContext`) the CSRF context is built from; `null` clears the registration. The token itself travels through `withCsrf`, not through this call. | internal |
| `registerIslands(components, createElement)` | Registers the island components a `hydrate=false` page mounts, plus the app's own `createElement` — React is injected rather than imported so the framework never bundles a second copy. | internal |
| `withCsrf(element, token)` | Wraps a tree in the CSRF context `CsrfField` reads. | internal |
| `withSite(element, site)` | New in 1.4. Wraps a tree in the context `useSite` reads: the site of `sites.ts` the page is served for, on the server and in the browser. | internal |
| `withIslandWatch(element, onIsland)` | New in 1.4. Wraps a tree in the context `<Island>` reports itself to while it renders on the server, so a `hydrate = false` page gets the islands entry when its render drew an island anywhere in the tree. | internal |
| `csrfRuntime()`, `islandRegistry()` | The registries themselves, read by the server and the runtime across module boundaries. | internal |
| `unsafeMethod(method)` | Whether a method is state-changing, and so subject to the CSRF checks. The safe set is `GET`, `HEAD`, `OPTIONS` and `TRACE`, read by `apiFetch` and by the render service's form-action check; the Go front's `/api` check spells the same four. | internal |
| `CsrfReact` | Type of the React functions `registerCsrf` takes. | internal |
| `callExport<T>(name, args)` | What the generated `.borgo/go.ts` calls: a `POST` to `/__borgo/export/<name>` on the internal listener with this boot's key. Throws outside the render service. | internal |

### `borgo-framework/refresh-runtime`

| Export | What it is for | Stability |
| --- | --- | --- |
| `default` | Re-export of `react-refresh/runtime`, so the generated dev entry resolves it through borgo wherever the package manager put it. | internal |

### `borgo-framework/tailwind`

| Export | What it is for | Stability |
| --- | --- | --- |
| `default tailwind(options?: { sources?: string[] })` | New in 2.0. [Tailwind as a package](packages.md#tailwind): the record to list in `packages.ts`. Compiles `style.css` with the app's own `@tailwindcss/postcss`. | provisional |

### `borgo-framework/package.json`

Exported so `borgo doctor` can read the installed framework version. **internal**.

### Not exported at all

`makeApiClient` (`src/api.ts`) and everything in `build.ts`, `dev.ts`, `server.ts`'s internals, `util.ts`, `compress.ts`, `doctor.ts`, `deploy.ts`, `pwa.ts`, `pwa-build.ts`, `export.ts`, `overlay.ts` and `colors.ts` are private: those modules are not in `exports`, so they are unreachable from an app. This is correct and should stay that way.

## `create-borgo`

Published as a package with a single `bin`. It exposes no importable API — `src/cli.ts` is an executable, and `packages/create-borgo/package.json` declares no `exports`. **stable** as a command, no API surface.

## Environment variables

Read at runtime unless noted. Defaults in parentheses.

### Both halves

| Variable | Read by | What it does | Stability |
| --- | --- | --- | --- |
| `PORT` (`3000`) | Go, which binds it; the CLI, which resolves the topology | The public port, and the only one. | stable |
| `API_PORT` (`3501`) | Go, which binds it on `127.0.0.1` alone when a render service runs (`borgo start`, `borgo dev`) and, in an api-only app where it is the public port, on every interface or on the one `BORGO_HOST` names; the render service, to dial it | The API's internal listener, for loaders and form actions. The browser never reaches it — `/api/*` on the public port is the same mux in the same process. A value that is not a port number (0-65535, digits only) is refused before the Go server binds. | stable |
| `SESSION_SECRET` | Go | HMAC key for signed-cookie sessions. At least 32 bytes. Since 2.0, missing is **fatal at startup in production** for an app that uses sessions (what borgogen sees in `api/`, or `UsesSessions`), and a warning at every start under `borgo dev`; anything the boot did not see is logged at the first use of a session and fails session routes per request. **Shorter than 32 bytes is fatal at startup** for every app — see [sessions](auth-and-sessions.md#sessions). | stable |
| `SESSION_SECRET_PREVIOUS` | Go | The keys that signed before `SESSION_SECRET`, comma separated. A session one of them signed is still read; none of them ever signs. A key shorter than 32 bytes refuses the boot, naming its position in the list. See [rotating the key](deploy.md#rotating-the-session-key). | stable |
| `SESSION_SECURE` | Go and the render service | Adds `Secure` to the session and CSRF cookies, and `Strict-Transport-Security` to every response. The grammar is exactly Go's `strconv.ParseBool`, case-sensitive: `1`, `t`, `T`, `true`, `TRUE`, `True` mean on; `0`, `f`, `F`, `false`, `FALSE`, `False` mean off; unset means on when `BORGO_ORIGIN` is `https://…` and the app is not under `borgo dev`, off otherwise (from 1.4.2; before, unset was always off). Both halves read that alphabet and **refuse anything else at startup** — `yes`, `on`, `Yes` included — rather than reading it as "not secure". The same grammar governs every boolean switch below (`BORGO_CSRF`, `BORGO_SECURITY_HEADERS`, `BORGO_METRICS`, `BORGO_WS_ALLOW_NO_ORIGIN`). | stable |
| `NO_COLOR` | Go and the render service | Any value disables ANSI colour. | stable |
| `BORGO_MAX_BODY` (`33554432`) | Both, each for what it reads | Largest request body either half reads, in bytes, counted as the bytes arrive rather than taken from a header — so a chunked body is bounded like any other, and one that lies about its length is bounded by the smaller of what it declares and what it sends. The front applies it to `/api/*`, the render service to a form action. `0` means no limit. Refused at boot if it is not a whole number. | stable |
| `BORGO_CSRF` | Both, each for its own half | `0` disables both CSRF checks. Unset is on, under `borgo dev` too since 2.0 (in 1.x unset was off in dev, and `1` forced it). Unsafe `/api/*` requests are checked by the front, form actions by the render service, against the same cookie and the same rejection table. | stable |
| `BORGO_SECURITY_HEADERS` | Both | `0` drops the security headers and the CSP. Each half applies them to what it authors, and adds only what the other left empty. | stable |
| `BORGO_ASSET_ORIGIN` | Both: the render service writes the asset URLs under it, the front names it in the default CSP and answers `/assets` with `Access-Control-Allow-Origin: *` | An origin the build's files are served from, for a CDN pulling them from the app. An origin alone or the boot is refused; ignored by `borgo dev`. New in 1.4 - see [behind a CDN](cdn.md). | stable |
| `BORGO_VITALS` | Both: the render service writes the measuring script into every document, the front answers `POST /_vitals` and writes the histograms on `/metrics` | `1`/`true` measures LCP, INP, CLS, FCP and TTFB in visitors' browsers, by route pattern and device, with no personal data kept. Needs `BORGO_METRICS=1`, or the boot is refused; the boolean grammar. Not written by `borgo export`. New in 1.4 - see [web vitals from real visitors](deploy.md#web-vitals-from-real-visitors). | stable |
| `BORGO_VITALS_SAMPLE` (`1`) | Both: the script tosses it, the front refuses a value it could not | The share of page views that report, above `0` and at most `1`: `0.1` is one in ten. Anything else refuses the boot. New in 1.4. | stable |
| `BORGO_SITE` | Both: the front pins every request to the site, the render service and `borgo export` render it | In an app with [`sites.ts`](sites.md), the id of one site every request is for, whatever its `Host`: a deployment of one site of the table, a local run of another than the default, `borgo export` of one site. A value that is no site's id refuses the boot, and so does any value in an app without `sites.ts`. New in 1.4. | stable |
| `BORGO_CSP` | Both | `0` drops the CSP alone and `1` keeps borgo's own; any other value replaces the policy, with `{nonce}` substituted per render and, since 1.4, `{asset-origin}` by `BORGO_ASSET_ORIGIN` (dropped when it is unset), except a single bare word, which is refused at boot as a possible mistyped switch. The nonced policy is the render service's, since only it knows the nonce; the front applies the same policy without one to what it writes itself. | stable |

### Render service only

| Variable | What it does | Stability |
| --- | --- | --- |
| `API_URL` (`http://127.0.0.1:$API_PORT`) | Where the render service reaches the api - written as `127.0.0.1`, since the internal listener is bound to that address and a resolver preferring `::1` for `localhost` would be refused. | stable |
| `BORGO_RENDER_PORT` (a free port, picked at boot) | The loopback port the render service binds. Unset, `borgo start` and `borgo dev` pick a free one and set it on both halves from one place, so two apps on one machine never meet on it. Set, it is used as named, and a port that already answers on `127.0.0.1` refuses the boot: on Windows a second process binds a port another one listens on without an error, and takes its traffic. | stable |
| `BORGO_INTERNAL_KEY` | The per-boot key that authorises the front's requests to the render service, at least 32 bytes. Normally you never set it: the CLI mints 32 random bytes per boot and hands the same value to both halves. A value shorter than the floor is announced and replaced; a render service that has no usable key refuses to boot, because a loopback listener without one is a listener anyone on the box can drive. | stable |
| `BORGO_ORIGIN` | New in 1.4. The origin of last resort - a scheme and a host, `https://example.com` - for the sitemap, the feeds, `robots.txt`'s `Sitemap:` line, the cards and the `hreflang` alternates, where neither the file nor `i18n.ts` declares one, and what a page's `head` is told as [`origin`](pages-and-routing.md#the-origin-of-a-page): for an app whose address is known only where it runs. Read once at boot from the environment, never from a request. A value that is not a scheme and a host refuses the boot. See [an origin known only where the app runs](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs). | stable |
| `BUN_CONFIG_MAX_HTTP_REQUESTS` (`16384` under `borgo dev` and `borgo start`; `256`, bun's default, otherwise) | How many outbound calls the render service may have in flight — in practice, loader and action calls to the api. Read by bun at process start and unraisable afterwards. Event streams and websockets are the front's own inbound sockets and are not drawn from this pool. | stable |

`BORGO_METRICS` was `METRICS` before 0.21. The old name is not honoured, and not honouring it is the point: a bare `METRICS` is the most collidable variable borgo ever read, and an alias kept for compatibility would keep the collision alive.

`BUN_CONFIG_MAX_HTTP_REQUESTS` is bun's, not borgo's, but borgo is why you would set it. A process cannot raise it for itself once bun has booted, so `borgo start` re-execs itself with `16384` when nothing set it - or with `NODE_ENV=production` when that is unset - and `borgo dev` sets it, as do the two `borgo deploy init` targets that launch the app — the systemd unit and the compose file. The `caddy` and `nginx` targets are reverse-proxy configs and set no environment. Setting it yourself is still honoured: `start` keeps the value, and runs in one process rather than two when `NODE_ENV` is set too.

### The front (Go) only

| Variable | What it does | Stability |
| --- | --- | --- |
| `BORGO_RENDER_URL` | The render service the front forwards pages to. **Setting it is what makes the binary a front**: there is no flag. Unset, the binary is an api alone on its single listener, which is what an app embedding borgo without pages wants. `borgo start` and `borgo dev` set it to the loopback render port. Since 2.0 it may name a socket, `unix:/run/borgo/render.sock`, and `BORGO_LINK_DIR` alone makes the binary a front whose render service is on the directory's socket. | stable |
| `LISTEN_FDS`, `LISTEN_PID` | New in 2.0, set by systemd for a service with a `.socket` unit. The front serves on the socket handed over as descriptor 3 and opens no port; `PORT` and `BORGO_HOST` are not read. Refused at startup: a value that is not a number, more than one socket, Windows ([`BORGO_E3130`](errors.md#borgo_e3130)); a `LISTEN_PID` that is neither this process nor one that started it ([`BORGO_E3131`](errors.md#borgo_e3131)); a descriptor that is not a listening tcp socket ([`BORGO_E3132`](errors.md#borgo_e3132)). See [a restart that refuses nobody](deploy.md#a-restart-that-refuses-nobody). | stable |
| `BORGO_LINK_DIR` | New in 2.0. A directory both halves mount, in place of the two loopback ports: `render.sock` in it is the render service's, `api.sock` the front's internal listener, both mode `0600`, so the halves run as one user and can be two containers. Refused at startup: a path that is not an absolute path to a directory, a port in `BORGO_RENDER_URL` beside it, `borgo dev`, Windows ([`BORGO_E3120`](errors.md#borgo_e3120)); a directory group or others can write to ([`BORGO_E3121`](errors.md#borgo_e3121)); a socket path over 103 bytes ([`BORGO_E3122`](errors.md#borgo_e3122)); a socket another process serves ([`BORGO_E3123`](errors.md#borgo_e3123)). See [two containers](deploy.md#two-containers-the-split). | stable |
| `BORGO_INTERNAL_KEY_FILE` | New in 2.0. A file holding the key of the link on one line, 32 bytes or more: the operator's secret, the same in both containers, where no one command mints a key for both. Each half logs its fingerprint at boot. [`BORGO_E3124`](errors.md#borgo_e3124). | stable |
| `BORGO_FRONT_DOWN_EXIT` | New in 2.0, render service. A duration (`90s`, `2m`; ten seconds or more): under `borgo start --render` the process exits when the front's socket has not answered for that long. Unset, never. | stable |
| `BORGO_RENDER_TIMEOUT` (`30s`) | How long the front waits for the render service's response *headers* before answering 504. The body is then unbounded, so a streaming document and a websocket are not cut. | stable |
| `BORGO_TLS_CERT`, `BORGO_TLS_KEY` | New in 2.0. PEM files: the certificate chain and its private key. Set together, the public port answers https itself - TLS 1.2 or later, HTTP/1.1 and HTTP/2 - and refuses plain http; cookies are `Secure` and HSTS is sent without `SESSION_SECURE`. The files are read again when they change, and a pair that does not load keeps the one in memory ([`BORGO_E3114`](errors.md#borgo_e3114)). Refused at startup: one without the other ([`BORGO_E3110`](errors.md#borgo_e3110)), a pair that does not load ([`BORGO_E3111`](errors.md#borgo_e3111)), a key group or others can read ([`BORGO_E3112`](errors.md#borgo_e3112)), `SESSION_SECURE=0` beside them ([`BORGO_E3113`](errors.md#borgo_e3113)). See [TLS and HTTP/2 at the front](deploy.md#tls-and-http2-at-the-front). | stable |
| `BORGO_TLS_EXPIRY_READY` (`0`) | New in 2.0. `1` turns `/readyz` not-ready from 14 days before the certificate of `BORGO_TLS_CERT` ends. Unset, that is a metric (`borgo_tls_cert_not_after_seconds`) and a daily log line. | stable |
| `BORGO_TRUSTED_PROXIES` (loopback) | CIDRs or addresses whose `X-Forwarded-For` and `X-Forwarded-Proto` are believed. From anyone else those headers are the client's own claims and are rebuilt from the connection. Unset it trusts `127.0.0.0/8` and `::1/128`: a reverse proxy on the same machine. Before 1.5.0 unset also trusted `10/8`, `172.16/12`, `192.168/16` and `fc00::/7` - and Docker Desktop, rootless Docker and Podman hand every visitor over from a private address, so each visitor chose the address every limit counted them by. `private` is that set again, for a proxy on a private network that cannot be named more narrowly; since 1.7 it can also stand in a list, `private,203.0.113.7`; `none` trusts nobody; a list of your own proxies is better than all three. A private peer sending `X-Forwarded-For` that it does not name - unset, or, since 1.6, set to a list the proxy is not on - is said once in the log and counted in `borgo_untrusted_forwarded_requests_total`. A malformed entry is refused at boot naming the variable. | stable |
| `BORGO_COUNTRY_HEADER` | New in 1.3. The header the CDN or proxy in front writes the visitor's country in — `CF-IPCountry`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country` — read by `borgo.Country` from a peer in `BORGO_TRUSTED_PROXIES` and from nobody else. A value that is not a header name, a blank one, one of borgo's `X-Borgo-` names or one no handler can read (`Host`, the hop-by-hop names) refuses the boot. | stable |
| `BORGO_GEOIP_DB` | New in 1.3. A MaxMind DB country file — DB-IP Lite country or GeoLite2 Country — `borgo.Country` looks the client's address up in. Read whole at boot - by `CheckEnv` too - where a missing or unreadable file, or a database of a kind without a country, refuses it, and read again within thirty seconds of a change to its size or time; a changed file that cannot be read leaves the previous one answering. Never downloaded. | stable |
| `BORGO_COUNTRY_ORDER` (`header,geoip`) | New in 1.3. Which of the two sources is asked first; the other answers when the first says nothing. `geoip,header` or the default; anything else refuses the boot. | stable |
| `BORGO_METRICS` | `1` exposes `/metrics` on the public port, in Prometheus text format. | stable |
| `BORGO_METRICS_TOKEN` | With it set, `/metrics` answers a request carrying `Authorization: Bearer <token>` and answers `404` to every other request. Unset, `/metrics` answers a request that reached the port itself and answers `404` to one that came through a proxy: any request from a peer `BORGO_TRUSTED_PROXIES` names when that is set, and, when it is unset, one from a loopback or private peer carrying a header a proxy adds. Read on each request; no value is refused. | stable |
| `BORGO_HOST` | The address the public port listens on: an IP address, `127.0.0.1` for this machine alone. Unset, every interface. A value that is not an IP address — a host name included — refuses the boot. The internal listener is on `127.0.0.1` either way. | stable |
| `BORGO_ACCESS_LOG` | `1`/`true` writes one record per request on the public port when it ends: id, method, path, route pattern, status, bytes, duration, client address, and since 1.3 the country when a source of it is configured. The path never holds a route's parameter or the query: `/invite/[token]`, not the token ([deploy](deploy.md#request-ids-and-logs)). The boolean grammar above; anything else refuses the boot. | stable |
| `BORGO_LOG_FORMAT` (`text`) | `json` makes every line the Go process writes through `log` and `slog` a JSON object on stderr. Anything but `json` and `text` refuses the boot. Like the access log, it applies to an api served alone as it does to the front. | stable |
| `BORGO_HSTS` | Unset, `Strict-Transport-Security` follows `SESSION_SECURE`. `0`/`false` never sends it, `1`/`true` sends `max-age=31536000` whatever `SESSION_SECURE` says, and the header's own value — `max-age=<seconds>`, then `; includeSubDomains` and `; preload` if wanted — is sent as written. Anything else refuses the boot. | stable |
| `BORGO_PERMISSIONS_POLICY` | Sent as the `Permissions-Policy` header on every response that does not carry one. Unset, no such header. A value with a control character refuses the boot. | stable |
| `BORGO_HOSTS` | New in 1.4. `off` answers none of `redirects.ts`'s [hosts](pages-and-routing.md#hosts): a copy of the build under another name. Read at boot by the go front; another value, or a canonical name without a `to` where `BORGO_ORIGIN` is unset, refuses the boot. | stable |
| `BORGO_NOINDEX` | New in 1.3. `1`/`true` puts `X-Robots-Tag: noindex, nofollow` on every response of the public port, replacing one the app set, and answers `/robots.txt` with `Disallow: /`: a deployment search engines are not to list, a [staging copy](recipes.md#a-staging-copy-of-the-app). Independent of `BORGO_SECURITY_HEADERS`. The boolean grammar; anything else refuses the boot. | stable |
| `BORGO_MAX_URL` (`8192`) | New in 1.4.1. The longest request target, path and query as sent, the public port reads, in bytes: past it the answer is `414`, before the cache, the log or the render service see the request. `0` means no limit; a value that is not a whole number refuses the boot ([limits](security.md#request-limits-and-timeouts)). | stable |
| `BORGO_MAX_RENDERS` (`64`) | New in 1.4.1. Requests the render service is asked at once, a page's and the page cache's own alike: one more waits up to a second, as many as the limit may wait, and the rest are answered `503` with `Retry-After: 1`. Cached copies, files, the api and the monitors are served meanwhile. `0` means no limit. | stable |
| `BORGO_CACHE_BYTES` (`67108864`) | New in 1.4.1. The bytes the page cache keeps in memory, beside its 512 copies: past it the copy longest unread goes, a query's before a page's. `0` means no limit on the bytes. | stable |
| `BORGO_MAX_BODIES_PER_CLIENT` (`64`) | New in 1.4.2. Requests with a body - a form, an upload, an api call - one client address has being read or handled at once, by `ClientIP` with an IPv6 /64 as one, on every port borgo serves: the next is answered `429` with `Retry-After: 1` before a byte of its body is read, and its connection closed. `0` means no limit. | stable |
| `BORGO_MAX_CONNECTIONS_PER_CLIENT` (`1000`) | New in 1.4.1. Event streams (`borgo.SSE`) and websockets, together, one client address holds, by `ClientIP` with an IPv6 /64 as one: the next is answered `429` with `Retry-After`. `0` means no limit. 200 until 1.5.0: a chat behind an office's one public address holds a socket per tab. | stable |
| `BORGO_WS_HANDSHAKES_PER_CLIENT` (`1200`) | New in 1.5.0. Websocket handshakes one client address may open in a minute, by `ClientIP` with an IPv6 /64 as one; the next is answered `429` with `Retry-After` before a place is taken or a topic judged. `0` means no limit. | stable |
| `BORGO_WS_HANDSHAKES_PER_SESSION` (`120`) | New in 1.5.0. Websocket handshakes one session may open in a minute, whatever address they come from; past it, `429`. A handshake without a session is counted by its address alone. `0` means no limit. | stable |
| `BORGO_REALTIME_KEEP_BYTES` (`67108864`) | New in 2.0. Bytes of events every topic kept by `borgo.Keep` holds together, in the process; past it the largest histories are emptied first. `0` is no bound; a value that is not a whole number refuses the boot, [BORGO_E2104](errors.md#borgo_e2104). | stable |
| `BORGO_REALTIME_KEEP_TOPICS` (`10000`) | New in 2.0. Topics nobody holds that the process keeps a history for; past it the longest quiet is dropped. A topic a socket holds is not counted and never dropped. `0` is no bound. | stable |
| `BORGO_REALTIME_BUS_KEY` (unset) | New in 2.0. The key `FanOutForget` signs each revocation with and `DeliverForget` checks: the same in every instance, at least 32 bytes ([BORGO_E2105](errors.md#borgo_e2105) otherwise). For a bus that something other than the instances can write to. | stable |
| `BORGO_REALTIME_KEEP_READERS` (`65536`) | New in 2.0. Readers whose resume tokens a revocation ended, each remembered for a day. A reader is one however many of its sockets were closed. Past it a revocation cuts the topics of the sockets it closes, for everybody. `0` is no bound. | stable |
| `BORGO_RENDER_PROCESSES` (`1`) | New in 1.7. Render services `borgo start` runs behind the one front, 1 to 64: each is one event loop, so one core, and about 60 MB before the app's own. `BORGO_MAX_RENDERS`, unset, is 64 for each. One that ends takes the app with it, for the restart policy to start all of them again. Not under `borgo dev`. | stable |
| `BORGO_RENDER_DOWN_EXIT` | New in 1.4.1. A duration of ten seconds or more: the front exits when the render service has not answered its probe for that long, counted from its first answer, so that a restart policy starts both again. Unset or `0`: never. Not under `borgo dev`. | stable |
| `BORGO_MAX_INFLIGHT` (`1024`) | `/api/*` requests served at once on the public port; in an api served alone, every request but `/ws`, `/healthz` and `/readyz`. Past it a request is answered 503 with `Retry-After: 1` at once. Unset is `1024` (from 1.4.2; before, no limit), `0` means no limit; a value that is not a whole number refuses the boot. An event stream gives its place back. | stable |
| `BORGO_HANDLER_TIMEOUT` | How long an `/api/*` handler has, as a Go duration. When it passes, the request's context is cancelled, and a handler that returns having written nothing is answered 503. `0` or unset means no limit. | stable |
| `BORGO_SHUTDOWN_DELAY` (`0`) | How long the process goes on serving after a stop signal, with `/readyz` already answering 503, before the listeners close. A Go duration. | stable |
| `BORGO_IMAGE_CACHE` (`.borgo/cache/served-images`) | New in 1.4. The directory `/_image` keeps the pictures it made in, bounded by `images.ts`'s `runtime.cacheSize`. | stable |
| `BORGO_STORAGE`, `BORGO_STORAGE_DIR`, `BORGO_S3_ENDPOINT`, `BORGO_S3_BUCKET`, `BORGO_S3_REGION`, `BORGO_S3_PREFIX`, `BORGO_S3_ACCESS_KEY_ID`, `BORGO_S3_SECRET_ACCESS_KEY`, `BORGO_S3_PATH_STYLE` | New in 1.4. Read by `storage.FromEnv()` alone, when the app calls it: `disk` and its directory, or `s3` and the bucket ([file storage](storage.md#a-store)). | stable |
| `BORGO_CDN` | New in 1.4. `1`/`true` marks the shared pages for a CDN, `public, max-age=0, s-maxage=<revalidate>` with their tags in `Surrogate-Key`, `Cache-Tag` and `CDN-Tag`, and gives `private, no-store` to every response that says nothing of caching. See [behind a CDN](cdn.md). | stable |
| `BORGO_CDN_PURGE_PATH`, `_PREFIX`, `_TAG`, each with `_BODY`; `BORGO_CDN_PURGE_HEADER`, `BORGO_CDN_PURGE_ORIGIN` | New in 1.4. The requests `Revalidate` and `RevalidateTag` send to the CDN, as templates with `{url}`, `{host}`, `{path}` and `{tag}`; the header with the secret, never logged; the public origins `{url}` is built on. Refused at boot when malformed. See [behind a CDN](cdn.md#invalidation-out-to-the-cdn). | stable |
| `BORGO_MIRRORS`, `BORGO_MIRROR_KEY_<NAME>` | New in 1.4. On the origin: its [mirrors](mirror.md) as `name=origin` pairs, and each one's own key, 32 bytes minimum, never logged. A request with a listed key is that mirror's, and the visitor's address and scheme it states are believed; one naming a mirror with no listed key is refused `403`; `Revalidate` and `RevalidateTag` reach every mirror with its own key. Revoking is taking the entry out. | stable |
| `BORGO_MIRROR_KEY` | New in 1.4. On a mirror: its own key. Refused on an origin. | stable |
| `BORGO_MIRROR_OF`, `BORGO_MIRROR_SITE` | New in 1.4. Makes the binary a [mirror](mirror.md) of the origin named, for the site named: no route mounted, no render service; the site's host and scheme are what the origin is told. Refused under a render service. | stable |
| `BORGO_MIRROR_CACHE_DIR`, `BORGO_MIRROR_MEMORY` (64 MiB), `BORGO_MIRROR_DISK` (1 GiB), `BORGO_MIRROR_STALE_IF_ERROR` (`1h`), `BORGO_MIRROR_PURGE_ADDR` | New in 1.4. A mirror's copies on disk and the two budgets; how long past its window a copy answers while the origin cannot; a listener of its own for purges. | stable |
| `BORGO_SERVER_TIMING` | New in 1.4. `1`/`true` puts `Server-Timing` (`front`, `render`, `api`, `cache`) on every response of the public port; on under `borgo dev` unless `0`/`false`. The boolean grammar; anything else refuses the boot. See [traces and Server-Timing](deploy.md#traces-and-server-timing). | stable |
| `BORGO_OTEL_ENDPOINT`, `BORGO_OTEL_HEADERS`, `BORGO_OTEL_SERVICE` (`borgo`), `BORGO_OTEL_SAMPLE` (`1`) | New in 1.4. An OTLP/HTTP collector's traces address the spans of every sampled trace are sent to in OTLP JSON; `name=value` headers sent with each export, never logged; the `service.name`; the ratio of new traces recorded. An endpoint that is not `http(s)://` or carries credentials, a header without `=`, or a ratio outside 0 to 1 refuses the boot. | stable |
| `BORGO_CACHE_DIR` (`.borgo/cache/html`) | Where cached pages persist across restarts, keyed to the build that rendered them. | stable |
| `BORGO_WS_ALLOW_NO_ORIGIN` | `1`/`true` admits websocket clients sending no `Origin`. Browsers always send one, so this exists for non-browser clients — and it admits every other originless caller too. Read by Go since 0.30, where `/ws` is answered; the grammar is the boolean one above, and anything else refuses the boot. | stable |
| `BORGO_READ_HEADER_TIMEOUT` (`5s`) | Cap on reading request headers. | stable |
| `BORGO_IDLE_TIMEOUT` (`2m`) | Idle keep-alive reclaim, on both listeners. | stable |
| `BORGO_READ_TIMEOUT` (`60s` on the public port) | How long a request body may go without progress. A KiB that arrives moves the deadline forward, so an upload that keeps arriving is never cut, and one that goes silent - or trickles less than a KiB a timeout, a byte at a time (1.4.2; before, any byte moved it) - is. `0` turns it off; an api served alone defaults to `0`. | stable |
| `BORGO_WRITE_TIMEOUT` (`60s` on the public port) | How long a client may take over one write of a response: the deadline is armed before each write and once more when the handler returns, and never runs while the handler works. So a streaming render, a large file going to a slow link, and a handler that takes longer than the timeout before its first byte or after its last are never cut, and a client that stops reading is. An event stream clears it at its first byte and keeps its own: `SSE` bounds each of its writes at 10 seconds. `0` turns it off; an api served alone defaults to `0`. | stable |
| `BORGO_SHUTDOWN_TIMEOUT` (`10s`) | Grace period for in-flight requests, and since 1.3 for the runs of a started `jobs.Queue`; `0` waits indefinitely. | stable |
| `BORGO_MAX_SOCKETS` (`10000`) | WebSocket connections the relay holds at once. Past it a handshake is answered 503 with `Retry-After`, before `CanSubscribe` is asked. `0` means no limit; a value that is not a whole number is refused by `CheckEnv`. | stable |
| `BORGO_MAX_STREAMS` (`10000`) | Event streams `borgo.SSE` holds at once. Past it `SSE` answers 503 with `Retry-After` and returns `ErrTooManyStreams`. `0` means no limit. | stable |
| `BORGO_MAX_HIJACKED` (`1000`) | New in 2.0. Connections Go handlers took with `Hijack` and still hold, in the process. Past it `Hijack` answers `ErrTooManyHijacked` and the response is still there to answer on; one client address holds a tenth of it at most (`ErrTooManyFromClient`). A taken connection has left every deadline borgo owns, so the number is what bounds them. `0` means no limit; a value that is not a whole number is refused by `CheckEnv`. | stable |
| `BORGO_LOGIN_ATTEMPTS` (`10`) | Failed sign-ins `LoginHandler` takes from one address in a minute before answering 429, counted in the process or, since 1.4, in `Auth.LimitStore`. `0` turns the limit off, for an app that counts its own. A value that is not a whole number, or is negative, is refused by `CheckEnv`. | stable |
| `BORGO_HASH_SLOTS` (`max(1, GOMAXPROCS/2)`) | Password hashes that may run at once. A value that is not a positive integer is refused by `CheckEnv`, and so by `Serve` and `ServeContext`. | stable |

The five `BORGO_*_TIMEOUT` entries of 1.0, and `BORGO_HANDLER_TIMEOUT` and `BORGO_SHUTDOWN_DELAY` beside them, are Go duration strings; `BORGO_HASH_SLOTS` is a positive integer. A malformed duration or a non-positive slot count stops the boot before the startup banner, as an error `ServeContext` returns and `Serve` exits on — never a panic, so a program that embeds the api keeps its process and can act on the refusal. The slot count is read while the package initialises, before `main`: there it can only fall back to the default cap and log, and `CheckEnv` is where it becomes a value.

> **Where `BORGO_FRONT_READ_TIMEOUT` went.** It was the Bun front's socket deadline, and it needed `FRONT` in the name because one environment reached both halves and Go reads `BORGO_READ_TIMEOUT` and `BORGO_IDLE_TIMEOUT` as durations while bun read whole seconds — `=2m` configured one half and silently left the other on its default. The public port is Go's now, so the deadlines a client meets are the Go ones above, in Go's grammar, refused loudly when malformed. The render service has no deadline knob at all: its only client is the front, on loopback, and a deadline there would have bounded the response write too — which is what the *keep-warm* mechanism existed to work around, and it is deleted with it. Neither old name is honoured as an alias.

### Build, dev loop and internal

| Variable | What it does | Stability |
| --- | --- | --- |
| `BORGO_TAILWIND` | Set to `1` by `--tailwind` for child processes, so that the flag's one line is printed once. Decides nothing since 2.0. | internal |
| `BORGO_SOURCEMAP` | `1`, and only `1`, makes a production build write a source map per chunk into `dist/sourcemaps/`, named `<chunk as served>.map`, as `borgo build --sourcemap` does. Nothing served names or contains one. A build that asks for none empties that directory. Read by the build alone; not in dev. | stable |
| `BORGO_PARENT_PID` | How the CLI tells a child process whose death to exit with. The Go server refuses a value that is not a positive integer, and refuses to start at all if that process is already gone — silently running unwatched is the orphaned api this variable exists to prevent. | internal |
| `BORGO_SUPERVISOR_PID` | Set by `borgo start` on the copy of itself it re-execs to raise `BUN_CONFIG_MAX_HTTP_REQUESTS` or set `NODE_ENV`; the child polls it and exits when the supervisor does. | internal |
| `BORGO_RELOAD` | Marks a restart so the banner prints the short form. | internal |
| `BORGO_CRON` (on) | New in 1.4. `0` or `false`: this process serves and starts none of the jobs `borgo.Cron` registered - an instance kept out of the schedule. `borgo export` sets it on the api it runs. Refuses a value that is not a boolean. | stable |
| `BORGO_API_LOOPBACK` | Set to `1` by `borgo export` on the api it runs for the exported pages' loaders: an api alone then listens on `127.0.0.1` instead of every interface. | internal |
| `BORGO_EXPORT_I18N` | Set by `borgo export` on that api, under `localePrefix: "never"`: i18n.ts's languages, so `borgo.Language` in a handler a loader calls reads the language the export writes. Read only by an api on loopback. | internal |
| `BORGO_CHANGED` | Carries the changed file **set** into the dev fallback server — newline-separated, because a path may contain a comma or a space but not a newline. Two saves inside one debounce window announce both; carrying only the first meant the browser, which ignores an update naming a page other than the one on screen, could apply nothing at all. | internal |
| `BORGO_STATIC` | Set to `1` by `borgo export` for the build it drives, and substituted into the client bundle as a `define` rather than read at runtime — it is what compiles the `?__borgo=props` navigation path out of an exported site, where there is no server to ask for props. Not something to set by hand. | internal |
| `BORGO_DEV` | Set by the dev loop for `serve-entry.ts` and the Go binary. `borgo start` and `borgo export` take it out of their environment and say so: it does not reach a production server. | internal |
| `BORGO_DEV_SECRET` | Set by the dev loop for the render service: the secret it also writes in `.borgo/dev.json`, which [`errors.json` is read with](dev-experience.md#who-may-ask). | internal |
| `BORGO_DEBUG` | `1` is the `--debug` flag for a build that has no command line. Read by the build alone, and only `1` — it is not one of the boolean switches above. | internal |
| `BORGO_FORCE_PROMPT` | Test hook: forces `create-borgo`'s interactive path. | internal |
| `BORGO_FONT_SOURCE` | Test hook: an `http://127.0.0.1:<port>` server `borgo font` asks instead of Fontsource. Anything but a loopback origin is refused. | internal |
| `BORGO_SPAWN_TIMEOUT_MS` | Test hook: overrides the deadlines `create-borgo` gives the tools it spawns. | internal |
| `NODE_ENV` | A build-time `define` in client bundles; on the server, React picks its production or development build by it when first loaded, so `borgo start` sets `production` when it is unset, re-execing to do it. | internal |

`DB_PATH`, which appears in the deploy samples and the example app, is the *application's* variable, not borgo's.

## CLI

### `borgo`

Run from an app root — the directory holding `pages/`.

| Command | What it does | Stability |
| --- | --- | --- |
| `borgo dev` | Starts both servers, watches, fast-refreshes. | stable |
| `borgo build` | Runs `borgogen`, builds client assets into `public/assets/`, compiles the Go binary into `dist/`. | stable |
| `borgo start` | Runs from build output, supervising both processes. Rebuilds automatically if `public/assets` holds a dev build. Re-execs itself once with `BUN_CONFIG_MAX_HTTP_REQUESTS=16384` and `NODE_ENV=production` when either is unset, keeping a value that was given — the supervisor forwards signals and exits with the child's code. | stable |
| `borgo mirror` | New in 1.4. Runs `dist/api` alone as a [mirror](mirror.md) of the origin `BORGO_MIRROR_OF` names, without a render service; exits with its code. `cmd/borgo-mirror` is the same mirror with no app in it. | stable |
| `borgo export` | Static site into `dist/site/`. New in 1.4: `--language <tag>`, the one language an app whose `i18n.ts` has `localePrefix: "never"` is exported in; such an app is refused without it, and any other app with it. | stable |
| `borgo deploy init <caddy\|nginx\|systemd\|compose\|fly\|cloudrun>` | Writes a deploy config. `fly` and `cloudrun` are new in 1.7. | stable |
| `borgo deploy push <host>` | New in 2.0. Uploads the files git lists to a box over ssh, builds and starts them there with `docker compose`, keeps each push as a release, and starts the one before again when the new one does not come up healthy. Uploads tracked files only, never a file that holds secrets by its name, and refuses one that does by its bytes; `.borgodeployignore` names more to leave. Flags: `--path`, `--project`, `--dry-run`, `--allow-dirty`, `--include-untracked`, `--allow-secrets-in-tree`, `--adopt`, `--rollback`, `--to`, `--list`, `--keep`, `--wait`, `--preview`, `--preview-port`, `--preview-env`, `--remove`, `--port`, `--identity`, `--accept-new-host-key`, `--unlock`. Exits `0` when the box runs the release, `1` otherwise, with a code `BORGO_E8001`-`BORGO_E8018` ([deploy](deploy.md#borgo-deploy-push)). The layout on the box - `releases/`, `current`, `previous`, `starting`, `.deploy-lock/`, `.env` - is covered; the words it prints are not. | stable |
| `borgo pwa init` | Writes `pwa.ts` and a service worker, `public/sw.js`; in an app with a `public/manifest.webmanifest` of its own, that file instead of `pwa.ts`, as before 1.6. | stable |
| `borgo doctor` | Runs nineteen checks over the toolchain (bun, the bun borgo itself runs on - the one `borgo dev` and `borgo start` run the render service on - a bun shim shadowing it, a second bun in `~/.bun/bin` that is not the one on `PATH`, an `engines.bun` range in `package.json` borgo cannot read as a minimum, go, node, docker), the machine (both ports, disk space) and the project (api binary, generated types, `node_modules`, app deps, sharp for `images/`, satori and resvg for a `card`, write access, playwright browsers). Checks that do not apply return nothing; informational ones (node, docker, the shim, second-bun, render-bun and `engines.bun` notes) report without affecting the exit code. | stable |
| `borgo font add <family>`, `borgo font search <query>`, `borgo font list`, `borgo font remove <family>` | New in 1.3. Downloads a family from Fontsource - the files of `@fontsource/<id>` or `@fontsource-variable/<id>` from `cdn.jsdelivr.net`, the catalogue from `api.fontsource.org`, no other host - into `fonts/<id>/` with its licence, and appends its `defineFont` export to `fonts.ts`; searches the catalogue; lists the families of `fonts.ts` and their files; takes one out with its files. `add` takes `--weights 400,700` or `variable`, `--card-weights 400,700` (new in 1.4: static files for social cards, declared as `card`), `--styles`, `--subsets`, `--preload`, `--variable <--name>`, `--name`, `--dir` and `--force`; `remove` takes `--keep-files`. New in 2.0, `add <family> --url <https address>` downloads [one font file from an address](fonts.md#a-font-from-an-address) in place of the catalogue - `--weight 400` or `100-900`, `--style`, and `--allow-loopback` for a server on this machine - held to `https`, to hosts that resolve to public addresses, to three redirects and 8 MiB, and pins its sha256 in `fonts.lock.json`. Exits 1 on a refusal, a source it cannot reach, or a file the build would not serve, having written nothing. Never run by a build. See [downloading a font](fonts.md#downloading-a-font). | stable |
| `borgo indexnow` | New in 1.4. Sends the addresses of the deployed sitemap that are new or changed since its last run - every one with `--all` - to IndexNow, `https://api.indexnow.org/indexnow` or `--endpoint <https address>`, in batches of 10,000, under the key of `sitemap.ts`'s `indexNow`, after checking `<origin>/<key>.txt` answers it; remembers what it sent in `.borgo/indexnow.json`. `--dry-run` says what it would send and sends nothing. Exits 1 on a refusal. Never run by a build ([IndexNow](sitemaps-and-feeds.md#indexnow)). | stable |
| `borgo migrate status`, `borgo migrate up [--dry-run]` | New in 1.4. Builds the app into `.borgo/` and runs it with `migrate` and the arguments, with the environment `borgo dev` reads, and exits with its code: what [package `migrate`](migrate.md#the-command)'s `Command` answers, in an app whose `main` hands it the arguments. Refuses another subcommand or flag with 1 before building. | stable |
| `borgo openapi [--out <file>] [--title <text>] [--version <text>] [--server <url>]` | New in 2.0. Writes [an OpenAPI 3.1 document](typed-bridge.md#an-openapi-document-borgo-openapi) of the api from `.borgo/api-routes.json` and `.borgo/api-types.d.ts`, to standard output or to the file named. Exit `1` when borgogen has not written them, `2` for an argument it does not know. | stable |
| `borgo check [url]` | New in 1.4. Starts the production build with `borgo start` on `127.0.0.1` and free ports - or checks the app at `url` - crawls `/sitemap.xml` and every link of the site, and reports broken addresses, redirect chains, a sitemap entry that redirects, a missing canonical, hreflang, `og:title`, `og:image` or viewport; with the app's Playwright and Chromium, opens each page at 360, 393 and 430 pixels for overflow and CSP refusals. Flags: `--max-pages <n>` (500), `--widths <list>`, `--browser` (a skipped browser fails), `--no-browser`, `--strict` (warnings fail), `--json`; since 1.4.1 `--ignore <path>` (an address the reverse proxy answers, never asked for), `--site <id>`, `--host <name>` and `--all-sites` (which site of `sites.ts`), and a `fragment` warning for a link to a section that is not there, which `--fragments error|warn|off` makes an error or leaves unread. Exits 0 with nothing wrong, 1 with an error (or a warning under `--strict`), 2 when it cannot run. See [borgo check](testing.md#the-whole-site-borgo-check). | stable |
| `borgo i18n check` | New in 1.3. Compares every language's `messages/<lang>.json` with the default language's: keys and array positions, `{placeholders}` and `<tags>`, messages `t()` cannot read. Exits 1 on any. | stable |
| `borgo docs [words]` | New in 2.0. Prints the folder the package carries its docs in, `node_modules/borgo-framework/docs/`, and lists the pages; with words, the headings that hold all of them, by file and line. Exits `1` when no heading matches. | stable |
| `borgo routes` | New in 2.0. Prints the pages, the Go routes and the entries of `client/` from what the last build wrote: file, how each is served, layouts, guards and the client JavaScript a visit downloads. Builds nothing; exits `1` without a route table. `--json` prints [the report](dev-experience.md#the-json-report). | stable |
| `borgo upgrade` | New in 2.0. Prints what a release asks of the app, by file and line; `--write` makes the edits that are mechanical, `--check` exits `1` while anything is pending, `--json` prints [the report](dev-experience.md#borgo-upgrade), `--to <version>` names the release, `--confirm <step>` records what no file can show. Installs and migrates nothing. | stable |
| `borgo mcp` | New in 2.0. A Model Context Protocol server over stdio with seven read-only tools: `routes`, `packages`, `errors`, `doctor`, `check`, `docs_search`, `upgrade_plan`. No listener, no dependency. See [dev experience](dev-experience.md#borgo-mcp). | stable: the tools' names and arguments; each answer is its command's JSON |
| `borgo <package> <command>` | New in 2.0. Runs a command of a package the app lists in `packages.ts` or mounts in `main.go`: a TypeScript one in this process, a Go one in the app's binary. An unknown command exits `2` with the list. See [packages](packages.md#commands). | provisional |
| `borgo` / `borgo --help` / `-h` / `--version` / `-v` | Banner and usage; exits 0. An unknown command exits 1. | stable |

| Flag | Applies to | What it does | Stability |
| --- | --- | --- | --- |
| `--tailwind` | any command (parsed globally) | **Deprecated in 2.0**, and does nothing: a `style.css` whose first import is `@import "tailwindcss";` is compiled by Tailwind (the `@tailwindcss/postcss` plugin) on every command — see [styling](dev-experience.md#tailwind-opt-in). Still accepted, with one line saying so; remove it from your scripts. | deprecated |
| `--force` | `pwa init`, `deploy init` | Overwrites existing files. | stable |
| `--json` | `build`, `doctor`, `routes`, `check` | Prints the result as one JSON object on stdout; exit codes unchanged. On `build`, `doctor` and `routes` since 2.0, each [shape](dev-experience.md#cli-reference) with a `version`. | stable |
| `--sourcemap` | `build` | Writes a source map per chunk into `dist/sourcemaps/`, as `BORGO_SOURCEMAP=1` does; nothing served names one. | stable |
| `--debug` | `dev`, `build`, `start`, `export`, `doctor` | Prints the stack and the `cause` chain behind a build failure instead of the one-line report. `BORGO_DEBUG=1` does the same for a build with no command line, such as the dev loop's own rebuilds. | stable |

An argument a command does not know — a stray positional or an unknown `--option` — is refused before the command runs, with usage; a build that ignored it would exit 0 having done something other than what was asked.

The exit codes are part of the contract: `build` exits 1 if `borgogen` or `go build` fails, `start` exits with the api's own code if the api dies, `doctor` and `export` exit with their own status.

### `create-borgo`

| Form | What it does | Stability |
| --- | --- | --- |
| `bunx create-borgo@latest <name>` | Scaffolds a new app. In an interactive terminal it asks seven questions — template, Tailwind, linter, git, docker, vscode, and whether to install dependencies and start the dev server; anywhere else (CI, piped stdin) it takes the defaults without blocking. | stable |
| `--template <base\|minimal\|full\|site>`, `-t`, `--template=<x>` | Picks a template; default `base`. `site`, new in 1.4: a public website with no `api/` ([templates](getting-started.md#templates)). | stable |
| `--tailwind` / `--no-tailwind` | Wires Tailwind, or declines without prompting. Default off. | stable |
| `--linter <biome\|eslint\|none>`, `--linter=<x>` / `--no-linter` | Writes the chosen linter's config and the `lint` / `format` scripts. Default `none`. | stable |
| `--git` / `--no-git` | `git init` plus an initial commit. Default on. | stable |
| `--docker` / `--no-docker` | Keeps `Dockerfile`, `docker-compose.yml` and `.dockerignore`. Default on. | stable |
| `--vscode` / `--no-vscode` | Writes `.vscode/extensions.json` and `settings.json`. Default on. | stable |
| `--install` / `--no-install` | Runs `bun install` and `go mod tidy` after scaffolding. Default **on in a terminal, off everywhere else**, so a scaffold step in CI exits on its own. `--no-install` also settles `--start`: without dependencies the run prints the manual steps and exits. | stable |
| `--start` / `--no-start` | Installs, then hands over to the dev server. Same default rule as `--install`; `--start` in a script is honoured, because it is a request to block on a server. | stable |
| `--yes` / `-y` | Takes every default without opening stdin — the *terminal's* defaults when run in one, so `-y` in a terminal installs and starts too. | stable |
| `--help` / `-h` | Usage. | stable |

Every *on/off* option has a `--no-` twin (`--no-tailwind`, `--no-git`, `--no-docker`, `--no-vscode`, `--no-install`, `--no-start`). `--template` and `--linter` take a value instead, and only `--linter` has a `--no-` form (`--no-linter` means `none`). Install and start are one question at the prompt because they are one intent, and two flags because a script that wants the dependencies without a server that never exits has no other way to say so.

An unknown argument is an error, not a silently ignored token.

### `borgogen`

Invoked as `go tool borgogen`, wired through the app's `go.mod` `tool` directive. It takes no flags and reads the working directory. **stable** as a command; its *output* is a contract covered in [api stability](api-stability.md).

The names it writes into `.borgo/api-types.d.ts` are part of that output. A Go struct becomes an interface of the same name as `encoding/json` writes it; where it is read differently — every struct handed to `Bind`, since the decoder makes every property optional and nullable — it gets a second declaration under `<Name>$Request`, and where a pointer-receiver marshaler makes the written shape depend on position, a `<Name>$Addressable`. `$` cannot occur in a Go identifier, so neither suffix can collide with a type of yours. A Go type whose name is a TypeScript reserved word, or one of the two generics the file uses (`Array`, `Record`), is renamed with its package as a prefix — `type null struct{…}` in `api` comes out `ApiNull` — rather than emitted as a declaration that would break the whole file. The rules are in [the typed bridge](typed-bridge.md#the-request-side-what-the-decoder-accepts).

## File conventions

These are as much a public API as any function: an app depends on them, and changing one breaks builds.

### Directory layout

| Path | Meaning | Stability |
| --- | --- | --- |
| `pages/**/*.tsx` | Routes. `index.tsx` → `/`, `[id].tsx` → `:id`. Static segments beat dynamic ones. | stable |
| `pages/**/[...name].tsx`, `pages/**/[[...name]].tsx` | New in 1.3. Catch-all routes, the last segment only: one segment or more, and any number, as a `string[]`. Tried after every route without one ([catch-all routes](pages-and-routing.md#catch-all-routes)). | stable |
| `i18n.ts`, `pages/[lang]/**` | New in 1.3. With `i18n.ts` exporting `i18n = defineI18n(...)`, every page under `pages/[lang]/` is routed once per language at its translated address, fixed to that language. Without `i18n.ts`, `[lang]` is a param like any other. New in 1.4: with `localePrefix: "never"`, `pages/[lang]/` is refused and every page is in the language chosen for its request; with `detect`, an address no page answers and no language names is answered `307` to the same page in the visitor's language. | stable |
| `redirects.ts` | New in 1.3. Exports `redirects = defineRedirects([...])`, run at build from the app root and checked against the pages: the go front answers each entry before the page cache and the render service; `borgo export` writes it as `dist/site/_redirects` ([redirects](pages-and-routing.md#redirects)). New in 1.4: may export `hosts = defineHosts(...)`, the names the front sends to another origin ([hosts](pages-and-routing.md#hosts)), and `trailingSlash`, `"never"` (the default) or `"always"` ([the trailing slash](pages-and-routing.md#the-trailing-slash)); a file must export at least one of the three. | stable |
| `packages.ts` | New in 2.0. Its default export, made by `definePackages`, is the list of the app's [packages](packages.md) in the order they apply: read at build and by `borgo dev`, `doctor`, `routes`. Writes `.borgo/packages.json`, `.borgo/admin.gen.ts`, `.borgo/packages/<name>/*.d.ts` and a marked block of `AGENTS.md`. | provisional |
| `packages.lock.json` | New in 2.0. Written by `borgo packages accept`, at the app root, and committed: what the app accepts of each [package](packages.md#what-the-app-accepts) it lists - mount, layout, pages, the layouts they are behind, policy, head tags, settings, commands and the Go half. Every build compares it exactly with what the packages add. | provisional |
| `fonts.ts` | New in 1.3. Each export made by `defineFont` is a family: run at build from the app root, its files copied to `public/assets` under content-hashed names and served immutable, its `@font-face` rules and a fallback face fitted to its metrics written to `fonts-<hash>.css`, and that stylesheet and the preloads linked before the `</head>` of every document, `borgo export`'s included ([fonts](fonts.md)). Since 2.0 a `.ttf`, `.otf` or `.woff` is written as a woff2 and a file with a `subset` is cut to it, both kept in `.borgo/cache/fonts`, and a family of several weights or styles has a fallback face for each. | stable |
| `fonts.lock.json` | New in 2.0. Written by `borgo font add --url`, at the app root, and committed: `{ version: 1, files: { "<path>": { url, sha256, size } } }`, the bytes of each file downloaded from an address. Every build checks a file it names against its sum and stops on another ([a font from an address](fonts.md#a-font-from-an-address)). | stable |
| `images/` | New in 1.3. The app's images, imported where they are shown (`import hero from "@/images/hero.jpg"`): every `.jpg`, `.jpeg`, `.png`, `.webp` and `.avif` under it is made by the build, with the app's `sharp` dev dependency or, without it, by Bun (1.7, no AVIF), at the widths of `images.ts`, 64 to 2560 by default, in AVIF, WebP and its own kind, turned by its EXIF orientation and stripped of its metadata, into `public/assets` under content-hashed names, served immutable; the sizes are kept in `.borgo/cache/images`. An image imported from anywhere else stops the build ([images](images.md)). Since 2.0 a `.gif` under it is made too, and an animated GIF or WebP as an animated WebP and a GIF with its first frame still ([an image that moves](images.md#an-image-that-moves)); a `.gif` the build cannot make is a warning, not a failure. | stable |
| `content.ts` | New in 1.4. Exports `content = defineContent({ collections })`, run at build from the app root in a process of its own: every `.md` file under each collection's `dir` - a name starting with `_` or `.` left out - checked against its schema, rendered with marked, its code coloured by the app's `highlight.js` when it has one, its images beside it made by the image build, its links inside the site checked; written to `.borgo/content.json`, which the render service reads, and the search indexes to `public/assets` ([content in Markdown](content.md)). | stable |
| `images.ts` | New in 1.3. Exports `images = defineImages({ ... })`, run at build from the app root: the ladder of widths and the encoders' qualities for all of `images/` and for each folder of it, part of the key every image is cached under ([the widths and the qualities](images.md#the-widths-and-the-qualities)). | stable |
| `/og.png`, `/og/*` | New in 1.3, in an app where a page exports a `card`: the cards' addresses, answered by the render service ahead of the router, a `404` for anything that names no card or carries a query. The boot refuses a page, a file of `public/` or a redirect without `override` there ([social cards](social-cards.md#where-a-card-is-served)). | stable |
| `sitemap.ts`, `robots.ts`, `feeds.ts` | New in 1.3. Export `sitemap = defineSitemap(...)`, `robots = defineRobots(...)` and `feeds = defineFeeds(...)`, imported by the render service, which answers `/sitemap.xml` (and `/sitemaps/<n>.xml`), `/robots.txt` and each feed's path ahead of the router; the go front caches them under their `revalidate`; `borgo export` writes them into `dist/site`. The build refuses a file of `public/`, a page or a redirect without `override` at one of their addresses ([sitemap, robots.txt and feeds](sitemaps-and-feeds.md)). | stable |
| `llms.ts` | New in 1.4. Exports `llms = defineLlms(...)`, imported by the render service, which answers `/llms.txt`, and `/llms-full.txt` with `full`, ahead of the router; cached and exported as `sitemap.ts` is, and refused beside `public/llms.txt` the same way ([llms.txt](sitemaps-and-feeds.md#llmstxt)). | stable |
| `sites.ts` | New in 1.4. Exports `sites = defineSites({ ... })`, read at build from the app root: its names and origins go into `.borgo/site.json`, which the go front reads at boot to decide [which site a request is for](sites.md#which-site-a-request-is-for); the render service writes each site's files, cards, alternates and canonical addresses under its origin. With it, an origin in `i18n.ts`, `sitemap.ts`, `feeds.ts`, `llms.ts` or a `defineCard` is refused, and a page tag starting with `site:` refuses the boot. | stable |
| `pwa.ts` | New in 1.6. Exports `pwa = definePwa({ ... })`, run at build from the app root: `/manifest.webmanifest`, the head's tags for an installed app on a desk and on a phone, and the `--safe-*` and `--titlebar*` custom properties ([PWA](pwa.md)). Its addresses are checked against the pages and its icons against `public/`. A file with no `definePwa` in it is not read. | stable |
| `theme.ts` | New in 1.4. Exports `theme = defineTheme({ ... })`, run at build from the app root: every document's `<html>` carries `data-theme` and `color-scheme` from the visitor's `borgo_theme` cookie, `POST /_theme` sets the cookie for a form without JavaScript, and the go front keeps a cached page in one copy per theme ([light and dark](theme.md)). | stable |
| `messages/<lang>.json` | New in 1.3. The messages of each language of `i18n.ts`, in next-intl's shape. Read by the render service at boot; a file that is not JSON refuses it. | stable |
| `pages/**/_layout.tsx` | Layout for its directory and below; nests outermost-first. Must default-export a component taking `{ children }`. May export `card` (new in 1.3): the [social card](social-cards.md#a-layouts-card) of every page under it that has none of its own, drawn with the layout's props. May export `csp` (new in 1.4): sources [added to the policy](security.md#a-pages-own-sources) of every page under it. May export `viewTransition` (new in 1.4, stable): the word on [view transitions](client-navigation.md#view-transitions) of every page under it that says none; `true` in `pages/_layout.tsx` turns them on for the whole app. | stable |
| `pages/_404.tsx`, `pages/_500.tsx` | Not-found and error pages. | stable |
| `pages/**/_*.tsx` | Any file whose basename starts with `_` is special and is not routed. | stable |
| `islands/*.tsx` | Island components, default-exported, referenced by `<Island name="Counter" />`. | stable |
| `client/*` | New in 1.4. Each `.ts`, `.tsx`, `.js`, `.jsx` or `.mjs` file directly inside is a [client entry](client-entries.md), named after the file: bundled by the build apart from the pages, minified, content-hashed under `/assets/`, its source map inline in dev, and written into the head of the pages that name it in `scripts`. A file starting with `_` or `.`, a `.d.ts` and a folder below are modules the entries import. A name the build cannot use, two files with one name, or a name starting with `client`, `islands-client` or `refresh` stops the build. | stable |
| `client.config.ts` | New in 1.4. Exports `client = defineClient({ plugins, define, shared, islands })`, imported by the process that builds, at each build: the plugins and `define`s the entries of `client/` are bundled with ([plugins](client-entries.md#plugins-clientconfigts)). | stable |
| `api/*.go` | The Go API package. `api/borgo.gen.go` is generated; `*_test.go` is ignored by `borgogen`. | stable |
| `api/middleware.go` | By convention, where `func Middleware(http.Handler) http.Handler` and an optional `var Matcher []string` live; borgogen finds them anywhere in package `api`. See [middleware and authorization](middleware-and-authorization.md#apimiddlewarego). | stable |
| `middleware.ts` | The pages' middleware, at the app root: exports `middleware` and an optional `matcher`. A malformed one refuses the boot; a matcher naming `/api` or `/__borgo` refuses the build too. | stable |
| `.borgo/go.ts` | Generated when the api package declares a `//borgo:export`: `export const go = { ... }`, one typed stub per export; removed when there are none. | stable |
| `env.ts` | The app's [typed environment](environment.md), when it declares one: checked at boot, client values shipped by the build. | stable |
| `env/env.gen.go` | Generated from `env.ts` by `borgo build` and `borgo dev` when it declares a server variable: package `env`, a typed `Server`, `Load()` and `Must()`. Committed; removed when no server variable is left. See [the Go half](environment.md#the-go-half-reads-the-same-contract). | stable |
| `public/` | Served as-is. `public/assets/` is build output. | stable |
| `index.html` | The SSR shell. | stable |
| `style.scss` | Compiled to `public/assets/style.css` when present. | stable |
| `style.css` | Tailwind entry: compiled by Tailwind when its first import is `@import "tailwindcss";` (2.0; before, only with `--tailwind`). Beside a `style.scss`, or without that import, the build refuses it and says what to do. | stable |
| `.borgo/` | Generated (`build-output.json` records, since 1.4, the files each client entry needs): `api-types.d.ts`, `routes.gen.tsx`, `client-routes.gen.ts`, `islands.gen.ts`, `client.tsx`, `islands-client.tsx`, `refresh.ts` (dev only), `build-mode`, `build-incomplete` (present only while a build is running, or after one that died), `build-output.json`, `middleware.json`, since 1.5.0 `api-routes.json` (borgogen's record of each route, [what each route reads and answers](typed-bridge.md#what-each-route-reads-and-answers-api-routesjson)), the `build.lock` and `dev.lock` files, the dev api binary, and since 1.3 `cache/images`, the sizes the build made of `images/`; since 1.4 `indexnow.json`, what `borgo indexnow` sent. Everything but `api-types.d.ts` and, since 1.4, `page-routes.d.ts` is gitignored by the templates. | internal |
| `.borgo/page-routes.d.ts` | New in 1.4. Written by `borgo dev`, `borgo build` and `borgo export` from `pages/`: `PageRoutes` augmented with one key per routed address, in the brackets a page file names it by, a page of `pages/[lang]/` once per language at its translated address. Types alone; named in the templates' `tsconfig.json` ([links to pages](pages-and-routing.md#links-to-pages)). | stable |
| `dist/` | `borgo build` output (the Go binary), `borgo export` output (`dist/site/`), and the source maps of a build that asked for them (`dist/sourcemaps/`). | stable |

### Page module exports

| Export | Meaning | Stability |
| --- | --- | --- |
| `default` | The React component. Required — a page without one fails the build with a named error. | stable |
| `loader(ctx)` | Runs on the server; returns props or a `Response`. Stripped from client bundles. | stable |
| `action(ctx)` | Runs on a POST; returns props, `actionData` or a `Response`. Stripped from client bundles. | stable |
| `actions` | New in 1.4. Named actions: a POST to the page's address with `?/name` runs `actions[name]`, one without a name `action` or `actions.default` (not both). A name the page has none for is a 404. Stripped from client bundles ([named actions](pages-and-routing.md#named-actions)). | stable |
| `head` | `Head` object or `(props, { layouts }) => Head`. The second argument is new in 1.1. | stable |
| `ErrorBoundary` | Component taking `{ error, reset }`, shown in place of the page when rendering it throws in the browser. The layouts stay. Without one, a plain notice with a reload button. | stable |
| `hydrate` | `true`, `false` or `"visible"`. **Must be a literal** — it is read from the source text without executing the module. | stable |
| `prerender` | `true` opts a loader page into static export. | stable |
| `prerenderPaths(ctx)` | Lists param sets for a dynamic route during export. A catch-all's value is a list of segments, since 1.3. | stable |
| `revalidate` | Seconds a shared cached copy stays fresh - rendered with no session, and never for a page `middleware.ts` can reach, or `"manual"` for invalidation-only. Production only; a malformed value is named in the log and the page served fresh. | stable |
| `tags` | Array of tag names `borgo.RevalidateTag` drops the page by. Read only beside `revalidate`. | stable |
| `card` | New in 1.3. A card made with `defineCard`: drawn at `/og/<the page's path>.png` as nobody, cached by the front, written by `borgo export`, and named with `og:image` and `twitter:card` in the page's head under an absolute origin. Stripped from client bundles. A page `middleware.ts` or `api/middleware.go` guards has none ([social cards](social-cards.md)). | stable |
| `csp` | New in 1.4. Sources made with `defineCsp`, added to the content security policy of this page's documents alone, after a layout's. A client navigation to a page that adds other sources than the document on screen is a full load. Stripped from client bundles ([a page's own sources](security.md#a-pages-own-sources)). | stable |
| `scripts` | New in 1.4. A list of the names of [client entries](client-entries.md): each is loaded by the page's document, after those of its layouts, which may export `scripts` too. A name `client/` does not hold, or a value that is not a list of strings, refuses the boot. A client navigation from or to a page that loads one is a full page load. | stable |
| `viewTransition` | New in 1.4, opt-in. `true`: a client navigation between this page and another that says `true` runs inside a [view transition](client-navigation.md#view-transitions); `false` opts the page out under a layout that says `true`. Without it, the nearest layout that exports one decides, and without that there is none - an app that says nothing navigates as before. Read in the browser; a value that is not `true` or `false` refuses the boot. | stable |
| `messages` | New in 1.3, in an app with `i18n.ts`: the namespaces of `messages/<lang>.json` the browser is sent for this page, and its components render with. All of them when absent. | stable |

### Go directives

| Directive | Meaning | Stability |
| --- | --- | --- |
| `//borgo:route METHOD /path` | Mounts the following package-level handler. Must be the function's doc comment, no space after `//`, and the handler must be `func(http.ResponseWriter, *http.Request)` with no type parameters. | stable |
| `//borgo:route POST /path cross-site` | New in 1.6. The same, mounted with `borgo.HandleCrossSite`. | stable |
| `//borgo:type <GoType> <TSType>` | Overrides the TypeScript type generated for a named Go type. May sit anywhere in the `api` package. | stable |
| `//borgo:package name` | New in 2.0. In the doc comment of the function a [package](packages.md#writing-a-package) is mounted by: the package's name, which borgogen reads through `pkg.Mount(borgo.Under("/api/name"), options)` in `main.go` to type and list the package's routes. Writes `.borgo/api-packages.json`. | provisional |
| `//borgo:type <GoType>@<file.go>:<line> <TSType>` | The same, aimed at one specific declaration — for when a bare name is ambiguous. | stable |
| `//borgo:export` | Makes the following package-level function callable from the render service as `go.<name>` in `.borgo/go.ts`. It must be exported, not generic, not variadic, take a `context.Context` first, return `(T, error)` or `error`, and use types that cross as JSON; borgogen refuses anything else with the file and line. | stable |
| `//borgo:topic <pattern>` | Names the shape of a computed topic on the `borgo.Push` or `borgo.PushEach` call below it, or on the line the call starts on, one call per directive: literal text and `{name}` placeholders, no `/`, `,` or whitespace, at most 128 characters of literal text. The event lands in `WsEvents` as a template-literal key the client narrows on. On a literal topic, on no call, claimed twice, with a computed event, malformed, or colliding with another key of the same event on a different payload: the run fails naming the line. | stable |

A comment that *looks* like a route directive but is not attached to a handler produces a warning rather than silence — as does a directive in a file the build excludes.

`<GoType>` takes three spellings, and each resolves to **at most one** type:

- `pkgpath.Name` for an imported type (`gorm.io/gorm.DeletedAt`). Checked against what the `api` package imports; a path it does not import is left alone, since the type may still be reached through a helper package.
- a bare `Name` for a type the `api` package declares, or a predeclared one. It resolves to the **package-level** type if there is one, and to the sole function-local one if there is not.
- `Name@file.go:line` to name one declaration outright. This form picks out a function-local type of the `api` package, so pairing it with a dotted imported name is an error.

A bare name used to apply to *every* type of that name, so a directive meant for a package-level type silently rewrote each function-local `type resp struct{…}` that shared it. When a bare name is genuinely ambiguous borgogen now **fails the run**, listing every candidate and the spelling that settles it:

```
ambig.go:13:1: //borgo:type stamp is ambiguous: this api package declares 2 types
named stamp, at ambig.go:17, ambig.go:25. Name the one you mean as stamp@ambig.go:17
```

Failing is the point: a directive that is well formed and still does nothing reads as applied, and leaves you looking at the type it was meant to replace. For the same reason the run also fails on a malformed directive, on one naming a Go type the `api` package cannot refer to, and on two directives mapping one type to different TypeScript.

### Markers, params and headers the runtime owns

| Name | Where | Meaning | Stability |
| --- | --- | --- | --- |
| `data-borgo-island`, `data-borgo-props`, `data-borgo-client` | DOM | Island hydration markers. | internal |
| `data-borgo-visible` | DOM | Hydration trigger element for `hydrate = "visible"`. | stable |
| `data-borgo-pending`, `aria-busy="true"` | DOM | New in 1.4. On a form while its enhanced post is on its way. | stable |
| `/_image` | URL | New in 1.4. The front's resized pictures: `src`, `w` and `f`, nothing else. Never a page. | stable |
| `?/name` | URL | New in 1.4. The named action a post runs. | stable |
| `data-borgo-head` | DOM | Meta tags the client runtime owns and replaces. | internal |
| `data-borgo-entry` | DOM | On the `<script>` of each [client entry](client-entries.md) a document loads, naming it. The runtime reads it to tell a document that loaded one. New in 1.4. | internal |
| `data-borgo-native` | `<form>`, `<a>` | Opts a form out of enhanced submission; new in 1.6, a link out of client navigation and prefetching. | stable |
| `?__borgo=props` | URL | Asks a page for its loader props as JSON. The answer names the build that made it, and a tab running another build loads the page whole. | internal |
| `__borgo_from` | URL | Beside `?__borgo=props`: the address the browser is leaving, when a layout above that page has an interceptor for the page asked (2.0). The render service decides from its own table; the front never caches such a request. | internal |
| `data-borgo-error` | DOM | On the `<main role="alert">` of the default notice shown for a page that threw. | internal |
| `#borgo-announcer` | DOM | The visually hidden `aria-live` element the runtime writes the title into after a client navigation. | internal |
| `X-Borgo-Action`, `X-Borgo` | HTTP | Action request marker, and the response discriminator (`action` / `raw`). | internal |
| `X-Borgo-Cache` | HTTP | How a [cached page](pages-and-routing.md#cached-pages) answered: `miss`, `hit`, `stale` or `bypass`. Diagnostic — read it, do not build on it. | stable |
| `X-CSRF-Token` | HTTP | The double-submit token on an unsafe `/api/*` request. `apiFetch` attaches it. | stable |
| `X-Borgo-Language` | HTTP | The language the front decided for a request under `localePrefix: "never"`, from the front to the render service and from a loader's api call to the internal listener. Deleted from every request the public port receives; believed only behind the boot key; deleted from what the render service answers. New in 1.4. | internal |
| `X-Borgo-Site` | HTTP | The site of `sites.ts` the front decided for a request, from the front to the render service and from a loader's api call to the internal listener. Deleted from every request the public port receives; believed only behind the boot key and when it names a site of the table; deleted from what the render service answers. New in 1.4. | internal |
| `#borgo-site` | DOM | The `<script type="application/json">` a document of an app with `sites.ts` carries its site in, for `useSite` in the browser. New in 1.4. | internal |
| `#borgo-origin` | DOM | The `<script type="application/json">` a document that hydrates carries the app's origin in, in an app without `sites.ts` that has one: what `HeadContext`'s `origin` is in the browser. New in 1.4. | internal |
| `site:<id>` | Cache tag | In an app with `sites.ts`, on every cached copy and in its `Surrogate-Key`, `Cache-Tag` and `CDN-Tag`. New in 1.4. | stable |
| `X-Borgo-Country` | HTTP | The visitor's country, from the front to the render service and from a loader's api call to the internal listener. Deleted from every request the public port receives; believed only behind the boot key; deleted from what the render service answers, so it is on no response. New in 1.3. | internal |
| `X-Request-Id` | HTTP | On every response from the public port, and on the request as handlers and the render service see it. An inbound one is kept only from a peer in `BORGO_TRUSTED_PROXIES`, and only if it is at most 128 characters of letters, digits, `-`, `_`, `.` and `:`. | stable |
| `borgo_session`, `borgo_csrf` | Cookies | The two cookies borgo owns. | stable |
| `borgo_oidc` | Cookie | New in 1.4, set by `oidc.Flow`: a sign-in in progress, on the callback's path, for ten minutes; `Flow.Cookie` renames it. | stable |
| `borgo_saml` | Cookie | New in 1.6, set by `saml.Flow`: a sign-in in progress, on the callback's path, for ten minutes. | stable |
| `Traceparent`, `Tracestate` | HTTP | New in 1.4. Believed from a peer in `BORGO_TRUSTED_PROXIES`, replaced from anybody else; on the request a handler sees, this hop's; from the front to the render service, the hop's span; from a loader's api call to the internal listener, the same. | stable |
| `Server-Timing` | HTTP | New in 1.4, under `BORGO_SERVER_TIMING`: `front`, `render`, `api` and `cache` on a response of the public port. Diagnostic: the names may grow. | stable |
| `borgo_theme` | Cookie | New in 1.4, in an app with `theme.ts`: `light`, `dark` or `system`, read by the render service and by the go front, which picks the cached copy by it. | stable |
| `borgo_theme_<axis>` | Cookies | New in 1.6, one per axis of `theme.ts`: the value the visitor chose, read as `borgo_theme` is. | stable |
| `/_theme` | URL | New in 1.4, in an app with `theme.ts`: where `ThemeToggle`'s form posts without JavaScript, answered ahead of `middleware.ts` and every page, behind `api/middleware.go`. The build refuses a page, a redirect or a file of `public/` there. | stable |
| `data-theme` | `<html>` | New in 1.4, in an app with `theme.ts`: the theme the document is painted in, written by the server with `style="color-scheme:..."` and changed by `setTheme`. | stable |
| `data-resolved` | `<html>` | New in 1.6, in an app whose `theme.ts` has `themes`: `light` or `dark`, what the theme is drawn in now, written by the server where it knows and kept by a script in the head. | stable |
| `data-<axis>` | `<html>` | New in 1.6, one per axis of `theme.ts`: its value, written by the server and changed by `setTheme`. | stable |
| `/_vitals` | URL | New in 1.4, with `BORGO_VITALS` on: where the vitals script posts its report, answered by the go front ahead of the pages and of every middleware - `204`, or a `4xx` for what is not a report. Off, an address like any other. | stable |
| `/healthz`, `/readyz`, `/metrics`, `/ws`, `/api/*`, `/assets/*`, `/__borgo/*` | URL | Reserved paths. An app route must not claim them. `/healthz` and `/readyz` are the ones an app may claim, and only in an api served alone: behind the front, the front answers them before any route. `/readyz` is new in 1.1. | stable |

## Findings

The rest of this page is the audit, not the reference: what the surface got wrong, what it costs to fix, and what was decided. Entries marked **landed in 0.21** are done and the reference above already reflects them. The ones that were still open were **decided in 1.0**, and each says how; no finding here awaits a decision any more.

### Duplicated APIs

**1. `JSON[T]` and `WriteJSON` — two ways to write a JSON response.**
`JSON` is a one-line delegation to `WriteJSON`. `borgogen` reads the response type from both. `WriteJSON` is also the framework's own writer (used by `BindError`, `Authed`, every `Auth` handler), so it cannot simply vanish.
*Disposition taken in 2.0:* **`WriteJSON` is removed**, as its deprecation said it would be: `borgo.JSON(w, status, v)` is the same call, and `borgogen` stops an app that still calls the old name with the line to write instead ([upgrading](upgrading.md#20)). What follows is the record of how it got there.
*Disposition taken in 1.0:* **`WriteJSON` is deprecated, and the framework's own writer is unexported.** `WriteJSON` carries a `Deprecated:` comment naming `JSON` and `Error`, which editors and `staticcheck` show; it keeps working, and `borgogen` keeps reading it, until 2.0 — the first use of the [deprecation policy](api-stability.md#deprecation-policy). The docs, the templates and the example no longer call it. The original recommendation: **deprecate `WriteJSON` as public, keep it internal.** `JSON(w, status, v)` with `v` of interface type infers exactly what `WriteJSON` did, so the public replacement is a mechanical rename. Documentation should stop mentioning `WriteJSON` first.
*Migration cost:* low. A `sed` in application code; `borgogen` keeps recognising both through the deprecation window. Affects every app that followed an older tutorial, which is most of them — so this needs a full minor's warning.

**2. `Push` and `PushT` — same call, one with a visible type parameter. — landed in 0.21**
`PushT[T]` was `Push` with `T` exposed to static analysis, delegating straight to it: the same split as `JSON`/`WriteJSON`, with the opposite naming convention (see naming, below).
*Disposition taken:* **`Push` became generic and `PushT` was removed** — no deprecation window, since the alias existed only to carry the type parameter that `Push` now has. `Push[T any](topic, event string, data T) error` compiles unchanged at almost every existing call site, because Go infers `T` from the argument; a site passing an `any`-typed value still types as `T = any`.
*Migration:* rename `PushT` to `Push`. The one shape Go cannot infer is an untyped `nil` — write `Push[any](topic, event, nil)`. Calls that used to type as `any` may now type precisely, which *adds* information to the browser: an improvement, and a visible diff in generated files.

**3. `Cache` and `NoCache` — not actually duplicates. Keep both.**
It is tempting to collapse them into `Cache(w, 0)`, and it would be wrong: `Cache(w, 0)` emits `public, max-age=0`, which is cacheable-with-revalidation, while `NoCache` emits `no-store`, which forbids storage entirely. On a personalized page the difference is a data leak.
*Disposition taken in 1.0:* **both stay as they are, and `Cache` is stable with its variadic tail.** A second name for the two-argument form would be one more thing to learn for no call it makes possible, and an options struct is a break: neither is worth it.
*Migration cost:* zero (documentation only). Replacing the variadic with an options struct would be a breaking change; defer to 2.0 or add `CacheStale(w, maxAge, swr)` additively.

**4. `cookieValue` and `csrfCookieValue` — plus a third parser in `util.ts`. — landed in 0.21**
`cookieValue(header, name)` is a generic cookie reader exported from the package root and **referenced by nothing** — not by application code, not by the framework, not by tests. `csrfCookieValue(header)` is the one that is actually used, and it is deliberately different: conflicting duplicate cookies read as absent, matching the Go side's treatment of ambiguous session cookies. `hasCookie(header, name)` in `util.ts` parses the same string a third way (internal, not exported).
*Disposition taken:* **`cookieValue` was removed; `csrfCookieValue` is documented and promoted to stable.** `cookieValue`'s duplicate-tolerant behaviour is a footgun next to its neighbour. `csrfCookieValue` earned the promotion because an app doing hand-rolled `fetch` POSTs genuinely needs the token and `<CsrfField />` only covers `<form>`s.
*Migration cost:* effectively zero for removal — the symbol is undocumented and unused. Promoting `csrfCookieValue` is documentation.

**5. `Bind` and `BindMax` — justified duplication, keep.**
`Bind` is `BindMax` with the safe constant baked in. Keeping the default at the shorter name is the whole point.
*Disposition:* **keep.** *Cost:* zero.

**6. `isConnRefused` implemented twice.**
`packages/borgo/src/api.ts` defines a private copy; `packages/borgo/src/util.ts` exports another (`isConnRefused` in both). Same predicate, two chances to drift.
*Disposition taken in 1.0:* **one copy, in `api.ts`, which `util.ts` hands on.** The other direction, as first recommended, would have pulled a server-only module into the browser bundle now that `api()` ships there.
*Migration cost:* zero (no public surface involved).

**7. `filePathToPattern`, `matchRoute`, `resolveHead` are public on two paths. — landed in 0.21**
Re-exported from the root entry *and* reachable via `borgo-framework/router`. No application imports them from either.
*Disposition taken:* **dropped from the root entry**, and still exported from `/router`, where the generated routes file already reaches them. No deprecation note: the symbols were undocumented and no known caller existed.

**8. `SSEHub.Publish`, `Push`, and `Channel.publish` — three names for "send an event".**
Not redundant (SSE hub, Go→front WebSocket relay, browser→relay respectively) but confusing enough that users conflate them.
*Disposition:* **keep the names; fix the docs.** [realtime](realtime.md) should open with a three-line table saying which is which. *Cost:* documentation.

### Exports nobody outside the framework needs

The Go surface is clean: every exported Go symbol has an application-facing reason to exist. The TypeScript surface is not.

| Export | Entry point | Why it is exported | Disposition | Migration cost |
| --- | --- | --- | --- | --- |
| `cookieValue` | root | Nothing. Dead. | **removed in 0.21** | zero — unused, undocumented |
| `registerCsrf` | root | The generated client entry emitted `import { registerCsrf, registerIslands } from "borgo-framework"` | **moved to `borgo-framework/internal` in 0.21** | low — the generated string in `build.ts` changed; `.borgo/` is regenerated on every build |
| `registerIslands` | root | Same | **moved in 0.21** | same |
| `withCsrf` | root | Used by `runtime.ts` and `util.ts` across module boundaries | **moved in 0.21** | zero — cross-module only |
| `CSRF_COOKIE` | root | Internal constant | **moved to `borgo-framework/internal` in 1.0** | low — an app that imported it reads the token with `csrfCookieValue` instead |
| `browserEnv` | root | The generated client shim of `env.ts` imports it | **moved to `borgo-framework/internal` in 1.0** | zero — the shim is regenerated on every build |
| `CSRF_FIELD` | root | Internal constant, but arguably useful to an app building a form by hand | **kept, stable in 1.0** | zero |
| `CSRF_HEADER` | root | Same, for an app rolling its own `/api` fetch instead of using `apiFetch` | **kept, stable in 1.0** | zero |
| `filePathToPattern`, `matchRoute`, `resolveHead` | root + `/router` | Shared between build, server and runtime | **dropped from root in 0.21** | low |
| `safeDecode` | `/router` | Shared between router and server | **leave; mark the subpath internal** | zero |
| `mount`, `mountIslands`, `redirectUrl`, `asProps` | `/runtime` | Generated entries and unit tests | **leave; mark the subpath internal** | zero |
| `ApiRouteKey`, `TopicEvents`, `TopicEventName`, `PublishArgs` | root | Inference machinery for `api()` and `subscribe()` | **leave; mark internal in docs** | zero — removing them would break the public types that reference them |
| `Route` | root + `/router` | Manifest shape | **mark internal** | zero |
| `serve` | `/server` | Nothing imported the subpath | **subpath dropped in 0.21** | it was a breaking change to `exports`, taken before 1.0 rather than never |
| `default` | `/refresh-runtime` | Generated dev entry | **leave; mark internal** | zero |

The pattern is clear enough to state as a rule: **the root entry point should contain only what an application writes by hand.** Everything the generated code needs belongs on a subpath whose name says "not for you".

### Naming inconsistencies

**1. The typed-variant convention contradicted itself. — half landed in 0.21**
On the response side the *plain* name is the typed one (`JSON[T]`) and the untyped one is prefixed (`WriteJSON`). On the push side it used to be the reverse: `PushT` was the typed one and plain `Push` the untyped one, so a user who learned one learned the wrong lesson about the other.
*Rule chosen:* **the plain name is the typed one.** The push half landed with finding 2 — `Push` is now the generic one and there is no second name. The response half is finding 1 and still open.
*Cost:* the remaining half is finding 1's cost.

**2. `Push` (Go, WebSocket) vs `Publish` (Go, SSE hub) vs `publish` (TS, channel).**
Three verbs, and the two Go ones differ by transport rather than by intent.
*Disposition:* **keep.** Renaming `SSEHub.Publish` to `Push` would collide conceptually with `borgo.Push`, which is worse. Document instead.
*Cost:* documentation.

**3. Only one of the two cookies borgo owns has an exported name.**
`borgo_csrf` is `CSRF_COOKIE` in TypeScript; `borgo_session` is the unexported `sessionCookie` in Go and a string literal in `util.ts`. Two halves of one convention, exported asymmetrically.
*Disposition taken in 1.0:* **neither.** `CSRF_COOKIE` left the root entry (see above); both cookie names are a documented wire contract rather than an importable symbol.
*Cost:* zero.

**4. Environment variable prefixes are inconsistent.**
Most variables are `BORGO_*`; the exceptions are `PORT`, `API_PORT`, `API_URL`, `SESSION_SECRET`, `SESSION_SECURE` and `NO_COLOR`, plus bun's own `BUN_CONFIG_MAX_HTTP_REQUESTS`. Those are defensible — `PORT` and `NO_COLOR` are ecosystem conventions, `SESSION_*` is self-describing, and the bun one is not borgo's to rename. The two that were not defensible, `METRICS` and `DEV`, were prefixed in 0.21.
*Disposition taken:* **`METRICS` → `BORGO_METRICS` and `DEV` → `BORGO_DEV`, both in 0.21, neither with an alias.** An alias for `METRICS` was considered and rejected: honouring the old name would preserve the exact collision the prefix exists to end, and an app that wants metrics on an upgrade sets one variable. `BORGO_DEV` needed no alias either way — it is set only by borgo's own dev loop, so nothing outside the framework was reading it.

**5. "Route" means three different things.**
TypeScript `Route` is a *page*; Go's internal `route` and `ApiRouteKey` are *api endpoints*; `filePathToPattern` produces a page pattern while `Handle` takes an api pattern. The docs use "route" for both and rely on context.
*Disposition taken in 1.0:* **`Route` stays exported and is marked internal**, as the table above marks it; no rename. A new name for a type no application writes would be churn in every generated file.
*Cost:* zero if the type goes internal.

**6. Six casings of the brand token, all load-bearing.**
`//borgo:route`, `data-borgo-island`, `__borgo=props`, `X-Borgo-Action`, `borgo_session`, `BORGO_TAILWIND`. Each is idiomatic for its medium — Go directives, HTML attributes, query params, HTTP headers, cookies, env — so the inconsistency is real but correct.
*Disposition:* **freeze as-is at 1.0 and document the set.** These are wire contracts; renaming any of them breaks stored cookies, running proxies and existing HTML.
*Cost:* documentation only. Doing it later costs a major version.

### Gaps the audit found — all four landed in 0.21

Not duplication or naming, but things a 1.0 API should have and did not. Every one of them was additive, so all four shipped in 0.21 and are marked **stable** in the tables above:

- **No way to read borgo's version from Go.** → `borgo.Version`, kept honest by a test that reads `.release-please-manifest.json`.
- **`SSEHub` had no subscriber count and no `Close`.** → `(*SSEHub).Subscribers() int` and `(*SSEHub).Close()`, the latter idempotent.
- **The hash-slot semaphore was not configurable.** → `BORGO_HASH_SLOTS`, read once at package init; a value that is not a positive integer is logged there and refused by `CheckEnv`, rather than silently reinstating the default.
- **`Serve()` could not be composed or tested.** → `ServeContext(ctx) error` beside it, rather than changing `Serve`'s shape.

No gap of this kind is currently open, and finding 1 was closed in 1.0. 1.0 and the minors after it marked their additions **provisional** until they had been used outside the framework's own tests and example; 1.4 made every one of them stable, its own additions included - the [list](upgrading.md#everything-provisional-is-stable) is in upgrading.

## What this page is not

It is not permission to depend on everything listed. Anything marked internal will move without a deprecation cycle. If you find yourself needing an internal export to do something ordinary, that is a bug worth reporting — the fix is usually a new stable API, not a promise about the old one.

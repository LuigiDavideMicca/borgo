# Design note: API routes and server functions written in TypeScript

Status: **built**, for 2.0, as option B - option A without `seal` - with the departures below (`typescript.go`, `cmd/borgogen/tsroutes.go`; `route.ts`, `ts-routes.ts` and `route-serve.ts` in `packages/borgo/src`; documented in [routes in TypeScript](../typed-bridge.md#routes-in-typescript)). It covers rows D-4 and G2 of the 2.0 gap list. The rest of this page is the proposal as it was written on 24 December 2026: where it says `seal`, nothing was built, no token is signed, and the render service holds no secret. The lines it quotes are 1.7's.

What is built otherwise, and why:

- **A route is found by its whole declaration, not by its pattern.** The line the front sends has the guards in it: `POST /api/notes session=required limit=20/1m body=1048576`. A front of the last build cannot run a route that has been given a `permit` since: the line is not in the table, and the answer is `503`. The table is a `Map` private to its module; `Object.freeze` does nothing to a `Map`.
- **`permit`, `on` and the tenant** are said as a Go route says them, and refused by the same Go code. They came into the tree after this note. borgo makes no Go route state its permission, so it makes none written in TypeScript; tenancy holds for every `/api` request before the mux.
- **Places of their own.** Half of `BORGO_MAX_RENDERS`, so that slow routes leave the pages theirs. The note asked the question and had no answer to it.
- **`refuse(status, message)`** was not in the note. Without it a handler could answer `200` or `500` and nothing between.
- **Fields are required unless they are `optional`**, where a Go struct's are the other way about: a shape has no zero values to fall back to.
- **The address of the visitor and the request's id are not sent to the handler.** A limit by address is the front's, and nothing in the handler needed them. The trace is sent.
- **The answer's type is `"unknown"` in `.borgo/api-routes.json`.** TypeScript infers it, and borgogen does not run TypeScript. `api()` and the import have it whole; `borgo openapi diff` and the bridge do not see it change.
- **A call is one document.** The path and the wildcards go in the first line of the body, as JSON, and the client's bytes follow. In the query, as the note had it, a wildcard of 7,000 bytes that needs escaping was more than the render service's head takes.
- **What comes out is searched, too.** The note kept handlers from the browser by the way in: the file's stub. A route the build had not seen (an `import *`, a file that hands `route` on) had none. The reader now refuses every way but the plain import, `route.ts` is refused in every bundle, and each script made for a browser is searched for a mark that every route carries.
- **What is left of that: a name put together as the code runs.** `await import("borgo-framework" + "/server")` in a file of `api/` that a page imports passes the reader, and the module is asked for at run time and is in no script, so the search finds nothing: such a file ships as it is, as one that never names the module does in an app with no route. The route does not work, so nobody has one by accident. Refusing every file of `api/` in every bundle would close both, and break an app that shares a constant from there.
- **10,000 objects in a body**, counted by the front whatever the shape or `maxBody` say. Rows cost the render service their number times the shape's fields, which bytes do not bound.
- **No step of `borgo upgrade`.** A file of `api/*.ts` that does not import `borgo-framework/server` is left alone, so none that exists changes meaning.
- **In an app with such routes, nothing under `api/` reaches the browser** but the calls: another file of it, a `.go` or a `.json` too, stops the build.

What it costs, measured with `bench/ts-route.ts`: about 0.15 ms a call, and less than half the calls a second ([the figures](../../bench/README.md#a-route-in-typescript-beside-the-same-in-go)).

One constraint comes before the design. borgo 2.0 renders with its own engine, and one reason is to stay out of a class of vulnerability: a server that accepts a serialised call from the browser and *revives* it — references, promises, functions, bound arguments — through a general decoder. That decoder is where CVE-2025-55182 was: "unauthenticated remote code execution by exploiting a flaw in how React decodes payloads sent to React Server Function endpoints", CVSS 10.0, in `react-server-dom-webpack`, `-parcel` and `-turbopack`, and "even if your app does not implement any React Server Function endpoints it may still be vulnerable" (https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components, read 24 December 2026). Nothing below uses those packages or a decoder of that kind. A call is a JSON document, checked against a schema the route declares, at an address the build printed.

## What 1.x does, and why

"Can I write API routes in TypeScript? No, by design — the API side is Go. But loaders and actions run in Bun on the server, so server-side TypeScript … has a first-class home" (`docs/faq-and-troubleshooting.md:10-11`).

The reasons, as 1.x gives them:

- **The API is the front's own process.** A browser's `/api` call "never leaves the Go process" (`docs/architecture.md:352`); moving the API in-process made it four times faster than the same handler reached through Bun, "because a call that took fifty microseconds was paying a process hop" (`front.go:30-33`).
- **One typed bridge.** `borgogen` reads Go handlers and writes the types `api()` is checked against. The gap list refused TypeScript server functions for exactly this: "two RPC mechanisms is the 'server-client communication' pain", the third most reported pain of meta-frameworks in State of JS 2026 (as the gap list records it).
- **The checks live in Go.** CSRF (`csrf.go:99`, `:175`, mounted at `front.go:827`), the body cap (`borgo.go:167-198`), the in-flight bound (`guard.go:105`), rate limits (`hooks.go:47`, `:97`; `limit=` in `//borgo:route`, `cmd/borgogen/directive.go:14-31`), `api/middleware.go` (`middleware.go:55`), the session (`session.go`). Bun has never held `SESSION_SECRET` (`front.go:44-50`).

TypeScript on the server is not new, though. A page's `action` and named `actions` already run in the render service: posted to the page's address with `?/name`, looked up by own property only (`packages/borgo/src/util.ts:1938-1944`), behind a CSRF check (`util.ts:387`) and a counted body (`util.ts:1973`), and removed from the browser's bundle with `loader` (`packages/borgo/src/build.ts:3143`, `:3212`). What is missing is narrower than "TypeScript on the server": a typed endpoint that is not tied to a page and a form, that script can call and get JSON from, with the limits a Go route has.

## What would change for an app author

A file in `api/`, beside the Go ones:

```ts no-check
// api/notes.ts
import { route, shape, field } from "borgo-framework/server";
import { db } from "@/lib/db";

export const createNote = route("POST /api/notes", {
  input: shape({ title: field.text({ min: 1, max: 200 }), pinned: field.boolean() }),
  session: "required",        // 401 from the front, before this file is reached
  limit: "20/1m",             // the limit= of //borgo:route, enforced by the same code
  async handler({ input, session }) {
    const id = await db.notes.insert({ ...input, owner: session.userId });
    return { id };            // JSON, typed
  },
});
```

Called the way a Go route is called — it is in the same map:

```tsx no-check
import { api } from "@/lib/api";

const { id } = await api("POST /api/notes", { body: { title, pinned: false } });
//      ^ { id: number }                            ^ checked against the schema's type
```

Or imported, where colocation reads better. In the browser's bundle the import is a stub that makes the same call:

```tsx no-check
import { createNote } from "@/api/notes";

const { id } = await createNote({ title, pinned: false });
```

`borgo routes` lists it with the Go routes, marked `ts`, with its limit and whether it needs a session. A value the server fixed while rendering, which the browser must send back unchanged, is sealed explicitly:

```tsx no-check
// while rendering, on the server
const ticket = seal(addComment, { postId: post.id });
// in the browser
await addComment({ text }, { sealed: ticket });
// in the handler: sealed.postId is what the server wrote, or the call never arrived
```

## Options

### A (recommended): TypeScript routes that are API routes — same address space, same client, same front; a schema is mandatory; closures cannot exist; server values travel only when sealed

**How it works.**

- *Declared at build.* Every `export const x = route("METHOD /api/…", {…})` at the top level of a file in `api/*.ts` is a route. The build reads them, refuses anything else exported from those files, refuses a pattern a Go route has, and writes them into `.borgo/api-routes.json` and `.borgo/api-types.d.ts` beside the Go routes: `ApiRoutes["POST /api/notes"]` gets its body type from the schema and its response type from the handler's return. One bridge, two sources.
- *Mounted by the front.* At boot the front registers each pattern in the same `ServeMux` as the Go routes, before the registry is latched (`borgo.go:816`, `:1030`). The handler it registers is borgo's: it applies the route's `limit` with `borgo.Limit`/`LimitWith`, answers `401` when `session: "required"` and there is none, requires `Content-Type: application/json` on a request with a body, reads the body under the route's cap (1 MiB unless the route says otherwise, as `Bind`), and forwards to the render service's internal endpoint with the boot key, the verified session and the client's address — the three headers a page request already carries (`front.go:43-58`).
- *Everything in front of the mux applies unchanged, because it is the same mux:* `api/middleware.go`, the CSRF check and the foreign-origin rule, the in-flight bound, the security headers, the counters, the access log, the trace.
- *Run by the render service.* The internal endpoint looks the route up by its exact pattern in a table frozen at boot — a `Map`, not a property of a module — runs `JSON.parse` with no reviver, hands the value to the route's schema, and calls the handler with what the schema returned. The answer is `JSON.stringify` of the return value. A handler that throws is a `500` with a fixed sentence in production, reported to `onServerError`, as an action's is.
- *No input without a schema.* A route with a body declares `input`; one without takes no body, and a body sent to it is `400`. There is no "unchecked". `shape` and `field` are the vocabulary of [shared validation](shared-validation.md): strings, numbers, booleans, lists and objects of those, and nothing that is not JSON. Keys the schema does not name are dropped, and the object handed to the handler is built key by key from the schema, so `__proto__` and `constructor` in a body are two unknown keys.
- *Closures cannot be serialised, because there is nothing to close over.* `route()` is accepted only at module top level. A handler is a module-level function in a file that exists only on the server: the values it can see are the server's module scope, which never travels. A `route()` call inside a component, a loader or any function is a build error (`api/notes.ts:14: route() is called inside a function; a route is declared at the top of its file, and what it needs from a page is sent as input, or sealed`). There is no `.bind`.
- *A server value sent through the browser is sealed, by name.* `seal(route, value)` returns a token: the JSON of the value and an HMAC-SHA256 over the route's pattern, the session's identity, an expiry (an hour unless said) and that JSON. It is **signed, not encrypted** — the documentation says so in the first sentence: the browser can read it and cannot change it, move it to another route, another session, or past its expiry. The front verifies it before forwarding, as it verifies the session, and the handler receives `sealed` as a fact. The key is derived from `SESSION_SECRET` under a label of its own and handed to the render service at boot for signing; it cannot sign a session. Without `SESSION_SECRET`, `seal` throws where it is called.
- *The import stub.* When browser code imports from `api/*.ts`, the build replaces the module with one function per route that calls `api()` with the route's pattern. Nothing of the original module is bundled; an export that is not a route was already refused.

**Cost.** About 500 lines of TypeScript (`route`, the build's reading and refusals, the internal endpoint, `seal`, the stub), 350 of Go (the forwarding handler, mounting, token verification, the key derivation), 150 in `borgogen` and `borgo routes`/`borgo openapi` to carry the second source; tests at least as much again, most of it the attack list. Three weeks. No dependency. Measured for this note: an HMAC-SHA256 over 1 KiB costs 3.5 µs in Bun 1.5.0.

**Performance, and what stays equal.** With no `api/*.ts` the build writes no entry, the front mounts nothing, and no request takes a new branch: the gate is the 1.7 bench with the example app, which has none. A TypeScript route is the slow lane and the documentation says so: it pays the hop Go routes stopped paying (the front asking Bun for an 8 KiB answer measured about 20,000 a second, 32 at once, on this note's machine, so some fifty microseconds), and it runs on the event loop that renders pages, so a handler that computes for 50 ms holds every render behind it for 50 ms. `BORGO_RENDER_PROCESSES` is the lever; a route that is hot or heavy belongs in Go. The bench gains one TypeScript route beside the same route in Go, so the difference is a number in `bench/results` and not an adjective.

**Security surface, and how it is closed.** The surface is: one more way to reach code on the server. What does not change is who stands in front of it.

| Check | Go route today | TypeScript route |
| --- | --- | --- |
| CSRF token, foreign-origin rule | `csrfMiddleware`, `front.go:827` | the same middleware, the same mux |
| Body cap | `Bind`, 1 MiB; `BindMax` | read by the front under the route's cap before Bun sees a byte |
| In flight, per-client bodies | `guard.go:105`, `front_deadlines.go` | the same |
| Rate limit | `limit=` → `borgo.Limit` | `limit:` → `borgo.Limit`, same stores |
| Session | `GetSession` in the handler | `session: "required"` at the front; the verified payload handed over |
| App middleware | `api/middleware.go` by its matcher | the same matcher |
| Input | `Bind`, then the handler's own checks | the schema, always |

Beyond the table: only JSON is accepted, which a cross-site form cannot send; the route's method is its pattern's; an address is public and listed, so nothing relies on it being hard to guess (Next.js makes its action ids "encrypted, non-deterministic" and still says to "treat Server Actions as reachable via direct POST requests", https://nextjs.org/docs/app/guides/data-security, read 24 December 2026 — borgo skips the first half and keeps the second); the internal endpoint is on the render service's loopback listener behind the boot key, and the public port answers `404` to every `/__borgo/` name (`front.go:413`).

**Operations.** A TypeScript route is counted, logged and traced by the front under its pattern like any `/api` route; one new label, `runtime="ts"`, on the request counter. `borgo doctor` warns when a TypeScript route has no `limit` and no `session`. Failure mode: the render service down means these routes answer `503` while Go routes keep answering — said in the docs, visible in the metrics.

**What breaks from 1.x.** Nothing. `.ts` files in `api/` were ignored and now mean something: `borgo upgrade` lists any that exist. Upgrading line: *"A file in `api/*.ts` may declare routes with `route()`: typed by the same bridge, mounted by the same front, behind the same checks as Go routes. They run in the render service; Go remains the fast path."*

### B: A without `seal` — server values are refused outright

As A, and there is no token: anything the handler needs is `input`, authorised in the handler from the session. Smaller (about 150 lines less, no key derivation, no new use of `SESSION_SECRET`) and with one fewer thing to attack. The cost is paid by apps: a value the server already established while rendering — which post this form is under, a price that was shown — must be looked up and authorised again in the handler, which is the safer habit anyway. This is what TanStack Start does ("Server functions accept a single `data` parameter"; validation because "they cross the network boundary", https://tanstack.com/start/latest/docs/framework/react/guide/server-functions, read 24 December 2026).

### C: functions without addresses — `"use server"` as other frameworks have it

A function marked in place, called by a generated id, arguments and closures carried for it. Next.js encrypts the closed-over variables with a key per build and warns against relying on it; SvelteKit's remote functions serialise arguments with a general library and are "currently experimental" (https://svelte.dev/docs/kit/remote-functions, read 24 December 2026). This is the design the constraint at the top rules out: a second RPC mechanism beside the bridge, endpoints the app's author did not write down, and a decoder for values richer than JSON. Not recommended, and listed so that the refusal is on record with its reason.

### D: stay as 1.x

TypeScript on the server stays in loaders and actions. An app that needs an npm library behind an endpoint wraps it in a page action, or runs a second service.

## What the recommended option does not do

- **No values richer than JSON**, in or out: no `Date`, `Map`, `Set`, `BigInt`, class instance, promise, stream or function. A date is a string the schema checked.
- **No uploads.** `multipart/form-data` is not accepted; files go to Go's `Uploads.Receive`, or to a page action.
- **No event streams or WebSockets** from TypeScript: `borgo.SSE` and `Push` are Go's.
- **No cross-site routes** (`HandleCrossSite`), no `by=` or `store=` written in TypeScript: a limit names a Go function or store by the name `borgogen` resolves, or uses the defaults.
- **No form posts.** A `<form>` without JavaScript posts to a page action, as now. A route is called by script.
- **No session writes.** A handler reads the session; `SetSession` is Go's, because the secret is.
- **No call without the front.** A loader that calls a TypeScript route with `api()` pays two hops (Bun to Go to Bun) and passes every check; code two server-side callers share belongs in `lib/` and is imported.
- **It does not replace page actions,** and does not make them deprecated.

## Test plan

- The contract table above as a test table: each row asserted once against a Go route and once against a TypeScript route with the same pattern shape, through the public port.
- Build refusals, each with its sentence: `route()` not at top level, a non-route export, a pattern a Go route has, a pattern outside `/api/`, a schema that is not a `shape`, a handler whose return type is not JSON.
- Types: `api("POST /api/notes", …)` with a wrong body and a wrong use of the result fail `tsc`; the stub import has the same types.
- The schema at the door: unknown keys dropped, `__proto__`, a 10,000-deep array, a number where a string is declared, a string of 1 MiB under a field with `max: 200`.
- `seal`: verified; altered payload, altered signature, another route's token, another session's, expired, absent where required, present where not expected.
- The browser bundle of a page that imports a route: no string of the handler's source, no import of its dependencies (the test greps the output, as `SERVER_EXPORTS` tests do).
- The render service down: `503` for TypeScript routes, Go routes unaffected.
- `borgo routes`, `borgo openapi`, `borgo doctor` with both kinds.
- The bench pair, and the 1.7 gate.

## Attack list for the security round

1. Reach the internal endpoint from the public port: path tricks (`/x/../__borgo/fn`), encoded slashes, the `X-Borgo-Internal` header sent by a client, an HTTP/2 `:path`.
2. Call a route the front did not mount by naming its pattern to the internal endpoint with a stolen or guessed key; call a non-route export; call with a pattern that differs only in case, trailing slash, or encoding.
3. CSRF: a cross-site form post (`text/plain` body shaped like JSON), `fetch` with `no-cors`, a same-site sibling origin, a missing token with and without a session cookie.
4. Body: `Content-Length` lies, chunked bodies past the cap, a slow body, a body of deeply nested arrays to exhaust `JSON.parse`, duplicate keys, a 1 MiB string of escapes.
5. Prototype pollution through `input` and through `sealed`; a key named `then`; a schema field named `__proto__`.
6. `seal`: forge with a session token's key; replay across routes, sessions, sign-out, secret rotation; a token of megabytes; timing of the comparison.
7. Rate limit and session bypass: the same route reached through a loader's `api()` call; through HEAD or OPTIONS; through a method the pattern does not name.
8. Starving the renderer: 64 calls to a slow TypeScript route — do pages still answer, and what do `BORGO_MAX_RENDERS` and the render gate say?
9. Error leaks: a handler that throws an object with a database error inside; a schema error that echoes input.
10. The stub: can browser code import a non-route file from `api/` through a re-export in `lib/`?

## Size and dependencies

**Large.** It depends on [shared validation](shared-validation.md) for `shape`, which should land first. The routes themselves do not depend on the new renderer; the import stub does, lightly — it is one more rule in the build's browser graph, which the engine's two module graphs make a refusal rather than a convention. `seal` depends on nothing but `SESSION_SECRET`.

## The decision

**B** was chosen: what a handler needs is `input`, or comes from the verified session, and is looked up and authorised there.

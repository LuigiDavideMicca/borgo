# Design note: a component that is kept, and a kept page with live parts

Status: **approved; steps 1 to 8 of [nine](#how-it-would-be-built) are built, but for what they left out**: `keep`, its rule, its store and its purge, with client components and islands in it; `live`, and the kept page with live parts, behind a guard too. Answers to a navigation have their live parts too. Client components in a live part and [prerendering at the build](#made-at-build) are left out, with the reason; the image without a renderer is a plan. [For who writes an app](../kept-components.md). It covers row G6 of the 2.0 gap list: a component whose output is reused, and a page kept for everybody with parts drawn for one visitor. Both are for server pages (`hydrate = false`) with `BORGO_ENGINE=2`. The decisions are [at the end](#decisions).

The numbers were measured for this note on 29 December 2026 with Bun 1.5.0, Go 1.27.5 and React 19.3.1, on loopback, on a four-core i7-1165G7 with Windows **busy with other test runs**. Read the ratios, not the microseconds. The probes were small throwaway programs, not borgo.

## What 1.x does, and why

- **A page is kept whole or not at all.** `export const revalidate` keeps the copy in the Go front (`isr.go`), rendered from a request with nobody in it (`anonymised`), one render at a time for each key, purged by path and by tag here, at the CDN and at the mirrors (`purge.go`). One user menu in the layout, and the page cannot be kept.
- **Nothing smaller is kept.** `cache()` remembers within one request. [Performance](../performance.md) says it plainly: no component or fragment caching.
- **A page with a guard is never kept**, because the copy would be sent before the guard ran.
- **What may be kept is decided from the outside**: status, `Set-Cookie`, a form token, `X-Borgo-Private`. A page whose loader reads the session in a shared render gets nobody's session, and the logged-out version is kept without a word.

The reviews of tenancy and permissions left three lessons this design starts from: a key that lacks its tenant leaks; a purge must be compared with the moment a render *began*, not the moment it was stored; and an answer that turns private late must still be known to be private.

## What an app's author writes

One server-only module, two plain functions, called once at the top of a module.

```tsx no-check
import { keep, live } from "borgo-framework/keep";

// the same for everybody in one language, for a minute, or until "tasks" is purged
export const TopTasks = keep(
  "top-tasks",
  { revalidate: 60, tags: ["tasks"], per: ["language"] },
  async ({ limit }: { limit: number }, { api, t }) => {
    const tasks = await api("GET /api/tasks/top", { query: { limit } });
    return <ol aria-label={t("top")}>{tasks.map((x) => <li key={x.id}>{x.title}</li>)}</ol>;
  },
);

// drawn for this visitor at every request, also on a page that is kept
export const UserMenu = live("user-menu", { fallback: <a href="/login">Sign in</a> }, async (_, { session }) =>
  session ? <a href="/me">{session.name}</a> : <a href="/login">Sign in</a>,
);
```

```tsx no-check
// pages/index.tsx - kept for everybody; the menu, wherever it stands, is not
export const hydrate = false;
export const revalidate = 300;
export default () => <main><UserMenu /><TopTasks limit={10} /></main>;
```

| Option of `keep` | Meaning |
| --- | --- |
| `revalidate` | as on a page: seconds, or `"manual"` |
| `tags` | as on a page, or a function of the props: `({ id }) => ["task:" + id]` |
| `per` | what it may read besides its props: `"visitor"`, `"language"`, `"theme"`. The tenant and the site are not in the list: they are always in the key, and may always be read |
| `can` | actions, or a function of the props: `can: ["tasks.create"]`. Asked at **every** request, before the lookup; the answers are part of the key |

- **Everything else goes in as a prop**, and a prop is always in the key: `<TopTasks limit={10} country={country} />`.
- **A visitor's own value as a prop is correct, and a cost.** What a loader fetched is a prop like any other: `<Greeting name={me.name} />` is in the key, so nobody gets another's. It is also one copy for each visitor, pushed into the store by whoever comes. Pass what many visitors share.
- **The second argument has only what `per` declares**, with `site` or `tenant` always. `session` without `per: ["visitor"]` is a type error, and at run time a refusal.
- **`live` on a page that is not kept is an ordinary component.** So the page can start without `revalidate` and gain it later. That the kept part plus the live parts equals the whole render is a test, not a hope.
- **The name is part of the contract**: it is in the key, the error and the log line. Two components with one name stop the boot. `keep()` called while a request is being answered is refused, because it could close over that request.

**Against the others.**

| | What they do | What borgo takes, or does not |
| --- | --- | --- |
| Next, `use cache` | A directive; the key is the function, its arguments and the variables it closes over. `cookies()` inside throws, also through a helper, but on a dynamic route the build can pass and the server fail. A shared `Map` of promises is not seen: the build hangs until a timeout | Takes: props as key, nested lifetimes and tags that travel up, a shell sent first. Not: the directive, or closures captured in silence. A closure here can only be over the module |
| Next, static shell | The shell leaves at once, whatever does not complete needs `<Suspense>` | Same idea, but the hole is named by its author, and a guard may stand before the shell |
| Astro, server islands | Each island is a route of its own, fetched by a script; props travel encrypted in the URL; without JavaScript the fallback stays | Not taken: one request for the page, no script when the part is in time, props never leave the server |
| `Astro.cache` | `maxAge`, `swr` and tags on a response, through a provider | Tags and stale-while-revalidate borgo has; the page read does not say what the key holds |

## The rule, and how it is held

**The key declares the context. What reads the session, cookies, headers or permissions without declaring it is never stored, and is refused by name.** The tenant and the site borgo declares itself, in every key. Detection alone cannot hold such a rule: there is always one more way to read. So the design is **take away first, then detect**. The function runs in a render of its own (a *fill*), as nobody, with only what is in the key. If a read escapes detection, what it finds is nothing, and what is stored is the logged-out version. For a leak, the app itself must have put one visitor's data where all visitors can reach it.

### The key

`name + props + declared context + permission answers + tenant and site + form (document or navigation)`.

- **Props are written strictly**: null, booleans, finite numbers, strings, plain arrays and objects. A `Date`, `Map`, class instance, function, element or promise is refused with its path (`props.filter.since is a Date: pass its ISO string`). At most 2 KiB.
- **The component gets the props read back from the key, frozen.** What is not in the key cannot be read, whatever the caller passed.
- **The key is the string itself, not a hash**: no collision to reason about. A hash buys memory only, and the cap already bounds that.
- **`visitor` is everything of the visitor the fill is given**: the whole `Cookie` header, the session, `locals`. Hashed, so no cookie sits in the store. An app with its own session cookie is safe without telling borgo. The price: a cookie that changes at each request (some analytics do) makes every lookup a miss.
- **Tenant and site are always in the key** in an app that has them, so reading them needs no declaration. One function builds keys, and it **throws when the app has tenants or sites and the request's is not known**: no key, no lookup, no copy.
- **A visitor known in another way than by a cookie** - an `Authorization` header, a client certificate - is given to the fill by neither: the fill is nobody, and gets nobody's version. That can be the wrong page for them, never somebody else's. An app that signs in that way passes who it is from its middleware with `borgo.Forward`: that is `locals`, which `visitor` holds.
- **The address, country and user agent are never given**, to the component or to the api it calls. So a limit by client counts a fill as the render service's.

### A fill has a memory of its own

`cache()`, React's own `cache` and `ctx.once` remember a value for one request, and touch no door when they give it back. So:

- A page that called `getUser = cache(() => api("GET /api/me"))` before the kept component would hand it the visitor's own answer, or the promise of it still in flight. **A fill starts with an empty memory**, as nobody: `getUser()` asks again inside it, and the api says that the session was read.
- What a fill remembers is not given back to the visitor's render, nor to another fill.

### Every way to read, and what happens

| The read | Detected by |
| --- | --- |
| `ctx.session`, `ctx.locals`, `ctx.request`, `guarded` | the type; then a getter that refuses |
| `useLanguage`, `useTheme`, or any React context provided **above** the component | the one function the engine reads contexts through (`readCtx`). The fill has no provider from outside. The entry remembers each context it read and found unprovided; a hit under a provider of one of them is refused too |
| `can()`, `canEach()`, `denied()` | the permission scope: only the declared actions have an answer, any other is refused |
| **A helper**, however deep | nothing special: a helper has only the doors in this table |
| **An async context** (`AsyncLocalStorage`), the app's or a package's | the fill runs in the empty context taken at boot, so the store is `undefined`; and `getStore` is watched: if the caller's context has a value there, it is refused. A store set *inside* the fill works. The entry remembers stores found empty, as with contexts |
| **The app's own api**, by `ctx.api` or by `fetch` | no cookie and no session is sent, and a request of `ctx.api` says it is a fill. A plain `fetch` to the api's own port does not say it, so its answer carries no mark and is refused: call it with `ctx.api`. Go's `GetSession`, `Can`, `Language`, `Country`, `ClientIP` then mark the answer with what was read; the answer is held whole, so a late read is still said. `Set-Cookie`, `X-Borgo-Private`, `private`, `no-store` and `Vary: Cookie` also refuse, and so does an answer that carries no mark: nobody watched it, or it was longer than the 8 MiB that are held. A `Cookie` or `Authorization` header set by hand on a call to the own api is refused |
| **A route in TypeScript** (`api/*.ts`) | the same marks. Its `session` is a getter that says it was read, and `session: "required"` has read it. It is always reached through the front: called as a function on the server it throws, as before |
| **A Go function called by name** (the typed bridge) | it is given its arguments and no request, so it has no visitor to read |
| **Memory of the request**: `cache()`, `ctx.once` | nothing to detect: the fill's is its own, and starts empty |
| **A promise made outside**, given to `use()` or thrown | as a prop, refused by the key. Through a React context, refused as that context. At the top of a module, it is the module value of the next section |
| **A third-party package** | through the doors above: a React context, an async context, or its arguments |
| `CsrfField` | always refused in `keep`: a token is one visitor's |

#### Whose render it is

A promise of the platform goes on in the async context it was awaited in. An object with a `then` of its own, as packages that batch make them, calls back from the stack of **whoever settles it**: another visitor's request. A render that waited for one went on in that request, and `session`, `can()` and the key were that visitor's. Two things hold it now, and each holds alone:

- **Borgo's renderer goes back** to the async context its render began in, each time a part that waited is taken up, for every page and with or without `keep`. On a page react-dom draws, whose scheduling is not ours, what borgo keeps for a request is looked up through the page being drawn (`react-contexts.ts`), the fill it stands in too. A store of the app's own is not: there it holds what react-dom left in it.
- **An answer is given only where it is known, or in one case presumed, whose it is** (`request-store.ts`, `E4213` elsewhere). There are three such places: borgo's own renderer draws, which goes back to the page's context itself; react-dom draws a page borgo gave it, with the build borgo loads, whose tree says whose it is; no React render is in progress, as in a guard, a loader, an action or an api route. The third is a presumption: it holds for whatever is awaited there, and not for what another request calls back (below). (`renderToString` of that build is over before it returns, and is of whoever called it.) React says that a render is in progress by the dispatcher each renderer sets, `internals.A`. **A dispatcher borgo does not know is a render of nobody**, and so is what is awaited in it: another build of react-dom, a renderer of a package, a stream the app starts. Its tree is never read, because the page's context still holds there what the last page left in it. `other-renders.test.tsx` reads from the installed react-dom every way it has to draw, and fails for one nobody decided. A trial at start shows whether this React can be followed at all; an app with questions does not start on one that cannot. All that borgo keeps for a request is in a `RequestStore`, which has no `getStore()`; each raw read left is listed, with its reason, in `request-store-source.test.ts`.
- **`keep` asks the render, not the context.** Each render is given its owner, a page's request or a fill, and says it while it draws. A fill taken up in another context is refused; a page's kept component is drawn in place for the page's own request, and nothing is kept; a render with no owner is an error.

**What a fill is given is made of what its key is made of**: one object, `Facts`, read once from the request. A fill has no way to the request itself. The api was once told the language of the request while the key had the language of the page.

A refusal is **recorded on the fill, not only thrown**, so a `try/catch` or a `?? "nobody"` does not hide it. This was tried with a probe: a store read directly, after an `await`, in a timer, set by `enterWith`, and swallowed by a `catch` was recorded each time.

Two facts the probes found, which the build must respect:

- **A render started inside another render sees its contexts.** With today's engine a nested `renderToHtml` returned the outer provider's value; started from a microtask of its own it did not. A fill must begin from emptied contexts, and that test comes first.
- **`request.clone()` loses a watch put on the request's headers.** In the kept part of a page the loader's request is therefore built without the visitor's headers, never only watched.

### What cannot be detected

- **A value at the top of a module** (`let current`, a `Map` or a promise filled by a request). JavaScript gives no way to see it read. This is the one real leak left, and it leaks today without any cache.
- **`r.Header` and `r.Cookies()` read raw in a Go handler.** The cookie is absent, so the logged-out answer is kept: wrong perhaps, never another visitor's.
- **A package that keeps the request in a global of its own**: the same as the module value.
- **A batch that serves a fill and a visitor's page together**: a `DataLoader` at the top of a module asks for all with the session of the first. A promise made in the fill and settled from another context would show it, and is also what a healthy database pool does each time a request gives its connection to the next in line: to refuse one is to refuse the other. It is documented (`E4210`), and `ctx.once` is where a batch belongs.
- **A callback bound to a request** (`AsyncLocalStorage.snapshot`, `AsyncResource.bind`) that a fill calls: refused if it reads a store while the fill is being drawn, not seen after an `await`.
- **A plain callback of another request's**: `batch.then(() => can("x"))`, with no `await`, is run by whoever settles the batch, outside of any render, and is that one's code to JavaScript as well. An `await` of the same batch goes on in its own request. The `can` a loader, a component or a fill [is given](given-permissions.md) is its request's there too, and a copy that waits for one somebody kept in a variable is not seen.
- **An effect or a lifecycle method of a renderer made with `react-reconciler`** (`@react-pdf/renderer`, `ink`), in a document drawn on the server: `useEffect`, `useLayoutEffect`, `componentDidMount`. They run once the drawing is over, from a queue all documents of the process share, and React gives no sign of it. What asks there is answered as whoever runs the queue; asking while the document is drawn is refused. Ask before, and pass the answer, or the page's own `can`, as a prop.
- **A second copy of `react`**: it has internals of its own. One that is loaded by the time the app starts is followed too, and what it draws is nobody's; one loaded later, or packed inside the file of a package, is not seen, and what is asked in there is answered as if no render were in progress. The start and `borgo doctor` name the packages the app depends on, at any depth, that are given another one than the app's. So is a renderer that sets no dispatcher in `internals.A`; every one of React 19 does.
- **A render a fill starts itself.** What it reads of an async context, and any `fetch`, refuses the fill while it goes on where it began. Gone on with by another visitor's request it is no longer known whose it is. The fill was marked when the render began in it, and a value read in a render that is nobody's spoils the marked ones, and, while there is one, the fills beside it, which may be waiting for the same render. A marked one is then drawn in place for five seconds. A renderer whose documents share a queue may begin a fill's document in another visitor's turn, so a value read in one spoils every fill being drawn; the next visitor may have those. A page that draws an e-mail with react-dom spoils none.
- **A queue that starts each job from the end of the one before** (`bottleneck`, or one made by hand; `p-queue` and `p-limit` keep the right context). A render a fill puts in it begins in the turn of whoever was ahead: the fill is not marked, and what the render reads of an app's async context is that visitor's, as it is on a page without a cache, but kept. Read the value before queueing and pass it, or give the queue `AsyncResource.bind(job)`.
- **A render begun by a request, or by a fill that has ended, and kept in a module**, by hand or by a library that remembers promises, which a fill waits for: a value at the top of a module, the first case above, and borgo cannot tell it from an e-mail of that request's own.
- **In `borgo dev`, React calls a component once more** when a render is given up, for the stack of its error, as code of whoever gave it up. What it returns is thrown away.
- **A native addon, or a package holding its own copy of `getStore`** taken before borgo loaded: it finds nothing, and is not named.
- **A call to the app's own public address** (`fetch("https://this.site/api/me")`): it is a stranger's request and carries no mark. Without a cookie it is answered as nobody; a cookie or an `Authorization` header set by hand on it is refused.
- **The clock and `Math.random()`**: kept as they came out, as on a kept page.

Against the first and third, **`borgo dev` draws a kept component again when a different visitor asks for the same key, and compares**. Two outputs is an error that names both causes. It finds what a second visitor happens to show, not all there is. `borgo-framework/testing` gets the same comparison as a function.

**Two false alarms are certain.** An `api/middleware.go` that calls `GetSession` on every request marks every answer: it must skip a fill, and a small `borgo.IsFill(r)` says when. And a tracer that keeps its span in an async context (OpenTelemetry does) is a store with a value: a list of stores that do not count is needed, given at boot (`ignoreContext(storage)`). An allowance written by the author is the honest form; guessing is not.

### What a refusal looks like

```
BORGO_E4210  <top-tasks> (components/top-tasks.tsx) read the session, and does not declare it.
  through   GET /api/tasks/top, which called borgo.GetSession (api/tasks.go)
  so        its output was not kept
  fix       per: ["visitor"] if it differs for each visitor; or a handler that does not ask who is there;
            or live("top-tasks", ...) if it must be fresh for each request
```

- **`borgo dev` and tests**: an error, on the overlay.
- **Production**: the visitor still gets the page. The component is drawn again with the whole context, for this request only, and never kept; one log line per component and door. The refusal is remembered for a few seconds for that key, so it does not cost two draws each time. Never for the whole component: one visitor's props must not switch the cache off for all.
- **In the shared render of a kept page** a refusal means the page is not kept either.

**An error thrown inside a fill is never stored.** The visitor whose request began the fill gets that error. Those who waited for the same fill get another one, which names the component and nothing else: a message can carry what the first visitor's data said, and the next request tries again.

## Where the copies live

| | A. All in Go | B. All in Bun | **C. Pages in Go, components in Bun** |
| --- | --- | --- | --- |
| Page hit | no render process at all | a hop, and a render slot | no render process at all |
| Component hit | a request on loopback, asynchronous | a `Map`, in the middle of the draw | a `Map`, in the middle of the draw |
| Several render processes | one copy, one fill | a copy and a fill in each | components: a copy and a fill in each |
| Purge | one place | must reach every process | must reach every process |
| 1.x's page cache | stays | thrown away and rebuilt | stays |

| Measured | |
| --- | --- |
| Strict key and `Map` lookup, small props | 1.8 µs (1.4-2.3) |
| The same with 1.7 kB of props | 42 µs |
| SHA-256 on top of the small key | +0.9 µs |
| Bun asks Go for a 4 kB copy | 113 and 143 µs in two runs; four at once 189 and 234 µs |
| Drawing a list of 5 / 50 / 200 rows with borgo's engine | 7.5 / 86 / 248 µs |

**Recommended: C.** A copy in Go costs a component about **60 to 80 times** a lookup in the same process, and more than drawing fifty rows again. It would also make every hit asynchronous, so a page with ten kept components would wait where it now runs straight through. What B loses is worse: the page hit that needs no renderer. What C pays is one fill in each process; the default is one process, and the [setting](../api-reference.md) goes to 64. The table also says what `keep` is for: **the data behind the component, not the drawing.** Five rows from props are as cheap to draw as to look up, and the docs must say so.

### The purge

The same calls as today: `borgo.Revalidate`, `RevalidateTag`, the `In` forms for a tenant, `ForgetTenant`. Nothing new to call, and nothing pushed to Bun.

1. The front keeps a **purge number** and the last 1,024 purges, written by the same functions that drop pages, tenant scope included, before they return.
2. Every render request the front sends to a process that uses `keep` states the number.
3. A process that is behind asks the front for what it missed **before its first lookup**. No answer, a gap, or another front's log: it drops everything.
4. An entry carries the number known when its fill **began**. A purge drops every matching entry begun before it, and nobody joins a fill in flight that is older than a purge that matches.

The number and its log belong to the front's process, not to a build. After `borgo reload` the old build finishes its requests beside the new one, and both are told of the same purges.

So once `RevalidateTag("tasks")` has returned, no later request is given the old component, in any process. A purge during a fill: those already waiting get it, it is not stored. For ordinary requests the cost is one number in a header.

- **A path purges pages, a tag purges both.** `Revalidate("/tasks")` renders the page again, with its kept components as they are. `Revalidate("/*")` drops every component.
- **Tags and lifetimes travel up.** A kept page takes the tags of the components in it and the shortest time left among them, and is not stored if one of those tags was purged since its render began. A shared render never takes a stale component. CDN and mirrors get the page's full tag list as today.
- **`InvalidateTags`** compares with the tags a page declares in its file, before any render. A component's tag that a mutation should refresh in the browser must be declared on the page too.
- **Several instances**: each has its own cache, as today for pages ([more than one instance](../more-than-one-instance.md)).

### Limits

| | |
| --- | --- |
| Memory | 32 MiB in each render process, `BORGO_KEEP_BYTES`; a page with live parts counts in `BORGO_CACHE_BYTES` as now |
| Entries | 4,096; one entry at most 1 MiB; key at most 2 KiB |
| What a visitor can grow | their own keys, through props that come from the URL and through `per: ["visitor"]`. The component holding the most evicts its own oldest, and with tenants the tenant holding the most: a flood of one name does not empty the others |
| Stampede | one fill per key and process; the rest wait for it |
| Stale while revalidate | as pages: the old copy is served while one fill replaces it, five seconds' rest after a failure (a visitor who left before the end is none: the next who waits draws it). **Never** for a copy with `visitor` or `can` in its key, for the shared render of a kept page, or **with tenants**: the front's word for a tenant is good for as long as the request that carries it, so there an old copy is a miss |
| A fill that hangs | 30 seconds, as the render; it frees the key and is not stored |
| Reload to a new build | new processes, empty stores, an empty page cache. Nothing is shared between builds |

A `per: ["visitor"]` copy can outlive a role that was taken away, by at most `revalidate`; a session that ended is another key at once. Add `can` where the role matters: it is asked every time.

### What is stored

**Text cut where its ids stand**, so that `useId` is the page's own in each place it lands, and where its client components and islands stand. A kept component is drawn in its place, for each request and with one line of the log, when it holds an `<OnlyIfDrawn>`, an island of another framework inside one of React's, a client component with server children or one inside a `<Suspense>`, or stands inside a client component, a `<select>` or the head. An image in it is not preloaded, and the `<!-- -->` React writes between two texts is missing at its edges. In its place too is every one on the few pages react-dom draws while the renderer loads. A page kept with `revalidate` is not kept with such a component in it.

**The client components and islands**, of React and of the other frameworks, are kept as type and props and drawn anew each time by the engine's existing machinery, in the contexts of the page. So ids, tokens and the records at the end of the page are right in each page they land in. Their props are what the fill saw, and so fall under its rule. `useId` needs a prefix for each use: two separate renders both began at `_R_0_` in the probe. Refused in the first version, by name: a client component *with server children* inside `keep`, and `live` inside `keep`.

## A kept page with live parts

**Making the copy.** The front asks for the shared render as now. If the page drew a `live`, Bun answers in a framed form: first a list of the live parts (offsets, name, props), then the bytes. Bun finds the offsets by marks that hold a random word made for that one render, which no text of the page could know, and takes the marks out; each must be there once and in order. The front keeps the pieces between, each already compressed, and forgets the frame if a count does not fit. Only borgo's renderer writes this form; a page it hands to react-dom is not kept and says so. The status is 200 or nothing is kept.

**A request.** The app's Go middleware, redirects, language and theme come first, as now. Then:

1. The front mints the nonce, writes status and headers (`private, no-store`: never a CDN or a mirror), and **sends the kept part up to the first live part, at once**.
2. It asks Bun **once** for all the live parts: names and props from the store, never from the visitor, with this visitor's cookies, session, locals, tenant and nonce, behind the internal key.
3. A part ready within **100 ms** (one budget for the page, from the start of the request) is written **in its place, with no script**. A slower one leaves its fallback, and its content follows at the end as a `<template>` moved by a small script with the nonce: what a late `<Suspense>` part does today.

| Measured | |
| --- | --- |
| Go asks Bun for one small part, wall time | 102 and 153 µs in two runs (89-222); a 60 kB page over the same hop 122 and 158 µs |
| Joining compressed pieces, 64 kB page, two live parts | 11 µs, against 375 µs to compress it whole: **33 times** less |
| The same, 8 kB page | 7.4 µs against 59 µs: **8 times** less |
| Size against one ordinary gzip | +14% at 8.6 kB, +5% at 66 kB, +2.5% at 205 kB |

The answer is one valid gzip stream with its checksum computed again; Go's reader accepted it whole. Several gzip streams one after another are shorter to write and were cut short by Chromium in an earlier study. The hop is not what costs, then. What is saved is the loader and the draw of all the rest, and the first bytes no longer wait for the slowest query.

### The guard comes first

A page with a `guard`, or under a `middleware.ts`, may be kept **if and only if** its parts are asked with the verdict first. Bun runs the guards for this visitor and answers one line before any part. **Until that line arrives the front sends nothing**: no status, no header, no byte of the copy.

- Let in: headers, the cookies the guard set, then the kept part.
- Sent elsewhere or refused: that answer, with its real status and cookies, exactly as on a page that is not kept.
- No verdict (Bun down, busy, slow, a broken frame): 503 or the error page. **Never the copy.**

The shared render does not run the guard, and reading what the guard returned is refused there. So the copy holds what *everyone the guard lets in* may see; what differs among them belongs in a `live`.

### After the first bytes have gone

The status is sent. These are the consequences, not defects to hide:

| A live part | What happens |
| --- | --- |
| throws | its fallback stays, the page is whole, status 200; logged with the part's name, reported, counted |
| redirects, or returns a `Response` | **refused always**, in time or not, so it cannot work on a fast machine and fail on a slow one. The error says: put it in the guard, which runs before the first byte |
| calls an api that answers `Set-Cookie` | the part fails, and the error names the route. Losing a cookie in silence is a login that does not work. The guard may set cookies |
| draws a form with `CsrfField` | the token is this visitor's. The cookie is set as a late field's is today; a session that has no token yet is given the whole page, uncached, as now |
| reads a permission that has no answer | its fallback |
| is slow | in place within the budget, then late, then at the render's deadline its fallback |
| draws an island | its script is named by the part's frame and written once, with the nonce, before the end of the page. Its [row](renderer-threat-model.md#server-pages-borgo_engine2-what-of-the-layered-mode-is-reachable) goes in the table of that visitor's page, after those the copy has, and never into the copy |
| reads a React context the page may provide above it, or holds a client component | it cannot be drawn without its page: the first visitor sees its fallback, the copy is dropped, and from then on the page is drawn whole and not kept, with one line that names the reason |
| the visitor leaves | the request to Bun is aborted |
| Bun is down or full, no guard | the kept page with its fallbacks, 200, counted. This is new: today a page with one personal part is an error then |

`HEAD` runs the guard and asks for no parts. A crawler gets what everybody gets.

### Navigation by data

The [format](navigation-format.md) needed nothing new: a live part is its waiting part. The kept answer holds the lines up to the page's, under its own key (`navigationKey`); each part arrives as `["w", token, number, node]`, after the templates it brings, or as `["x", ...]` if it failed; the front writes the closing `["z", ...]`, because only it knows how many lines went. `X-Borgo-Who` is said per request and is in no copy.

- **The shared render** writes each live component as a part that waits and that it does not draw (`Left`, in `engine.js`), and learns its number. In front of the lines goes the frame of a document's copy, with the token, the count, and the templates the copy brought. The fallback is looked at as in a document. One that stands where nothing can follow - in the fallback of another part - has no number, and the answer is not kept.
- **The parts** are asked with the same question, behind the same guards, whose answer goes through `navigation.respond`. Each is drawn as an answer of its own under the copy's token, with ids of its own (`<token>l<number>`), whole, and its lines are taken from it. A template goes once.
- **The front** sends the header and the templates at once, and the page with the parts that are ready within 100 ms: the browser applies what came together before it paints, so a quick part never shows its fallback. A part that cannot be drawn apart (`["b", n]`), or a copy of another build, ends in `["load", ...]`: the document is right where the line could not be.
- **A kept component** in the shared render of an answer is asked of its store first, for the rule, the time and the tags, and then drawn in its place, since the store has HTML. So it is drawn once more for each copy of an answer. Nodes beside the HTML would save that one draw, and cost a second form of every copy: left out.

Measured on 30 December 2026, a page of 300 rows on loopback, medians of 30, in ms, on the same busy machine:

| Loader, live part | Before: kept part / live part | Now: kept part / live part | The document's |
| --- | --- | --- | --- |
| 0 ms, 0 ms | 3.0 / 3.0 | 1.4 / 1.4 | 1.5 / 1.5 |
| 20 ms, 0 ms | 23.5 / 23.4 | 1.2 / 1.2 | 1.4 / 1.4 |
| 200 ms, 0 ms | 203.5 / 203.5 | 1.4 / 1.4 | 1.5 / 1.5 |
| 200 ms, 300 ms | 503.4 / 503.4 | 101.4 / 302.5 | 101.6 / 302.7 |

## Made at build

- **Left out: the copy drawn at the build.** It would give one thing, that the first visitor of each page after a deploy does not wait for its loader; everybody after that has the copy as it is. It costs more than that is worth, and one of its costs is not a matter of lines:
  - *The build does not know the page's address.* The scheme and the host are in the key of a copy because they are in the page (`cacheKeyWith`), and a copy under a guessed host is either never found or, asked under another name, the canonical links of somebody else's site. Only an app with `sites.ts` says its origins.
  - *Its data is the build machine's.* A build in CI or in an image has no database, or another one, and the copy would be served as if it were the site's until its time is over; with `"manual"`, until somebody purges it.
  - The disk format is stamped with the headers the running front is configured with, which a build does not know either.

  In its place: the first visit draws the page, once for all who ask meanwhile, and the copies are on disk for the next start of the same build. If the first visit ever matters, the front asking itself for its pages when it starts has the address, the data and the headers, and needs no format: that is the way to try first.
- The plan was: **`revalidate` with `prerender = true`**, or a page that needs no api: `borgo build` draws the shared copy and writes it in the format the page cache already saves on disk, for each language, theme and site, with `prerenderPaths` for a dynamic route. `borgo start` finds it as a saved copy: the first visitor after a deploy waits for nothing. A page that fails there fails the build, by name. Only with `BORGO_ENGINE=2`: in 1.x the pair means something else to `borgo export` and must not begin to need an api at build. Not for tenants: the build does not know them.
- **`borgo export`** draws a `keep` in place, and without the rule: its api is no front's and marks nothing. A page that draws a `live` is refused by name, and the export fails: a static host has nobody to ask. Inside a `<Suspense>` too, whose fallback would otherwise be written in the file without a word.
- **An image without a renderer** does not exist yet; [the split](front-http2-tls-split.md) lists it as not built. The front could serve an app whose **every** page is prerendered with `"manual"`, with no live part, guard, `middleware.ts` or action. The build would say which page prevents it, and the start would refuse, not improvise. A purge there can only drop a copy nobody can draw again, so it must answer with an error. Last step, and the first to cut.

## Off unless used

- `borgo-framework/keep` not imported: `getStore` and `fetch` are not touched, no purge number is sent, no log of purges is kept, the frame is never asked for. Documents and bundles are the same bytes, held by a test that compares them.
- Imported: a watched `getStore` costs 21 ns instead of 12 outside a fill, and the empty context of a fill 87 ns.
- In `borgo dev` nothing is kept, whichever engine draws the page: a component is drawn once for what it reads and once in its place. Every door is checked but one: a React context read at its default. That one is reported by `borgo start`. `borgo check`, which crawls the production build, is where it should fail.

## Left out, on purpose

- **`children` through a kept component**, and `live` inside `keep`. Next lets children pass; it is the first thing to add.
- **A store of components shared among processes or instances**, or on disk. The numbers say no on one machine; between machines it is a cache server, which borgo does not have.
- **A kept part at a CDN or a mirror.** The page is private as a whole. A mirror could keep the pieces later, with the same frame.
- **A browser refreshing one live part**, and a client-side redirect from one.
- **Client components (`"use client"`) inside a live part.** An answer to a navigation could bring them, since its header names every client component of the page. A document could not without its table of boundaries, which has left when the part is drawn; and a page whose answer is kept and whose document is not would be a rule nobody can guess. The page is drawn whole for each request meanwhile, and the log says to use an island, which works in both.
- **A live part in the head, or inside `svg`, `math`, `select`, `textarea`, `title`**: refused, because a fallback there cannot be replaced.

## How it would be built

Each step can be merged alone, and does nothing for an app that does not use it. Lines are of product code; estimates, not measures.

| | Step | Lines | Its test |
| --- | --- | --- | --- |
| 1, built | The fill: key, scope, doors in Bun, refusals; `keep` that never stores | 550 | every row of the table of reads, each also swallowed and after an `await` |
| 2, built | The marks in Go, `IsFill`, and the purge log with its number | 350 | an answer that reads late; a gap in the log; a purge racing a lookup |
| 3, built | The store: limits, one fill, stale, tags and lifetimes that travel up | 350 | the output equals the uncached one; floods; purge at every moment of a fill |
| 4, built | Stored pieces in the engine; ids; islands and client components in `keep` | 250 | two uses on one page; the comparison with react-dom |
| 5, built | Live parts: the frame, the pieces in Go, one gzip, in place and late | 800 | kept part plus parts equals the whole render, over a corpus; cuts at every byte |
| 6, built | Guards with the verdict first | 200 | nothing leaves before the verdict, looked at on the socket |
| 7, built | Navigation answers, without client components in live parts | 350 | each answer read by the format's reference reader, and equal to its document |
| 8, built | `borgo export`; the comparison in dev; docs. Without prerendering at build | 350 | a live part inside a `<Suspense>` fails the export |
| 9 | The image without a renderer | 200 | every kind of page that must prevent it |

About **3,200 lines** without step 9, and as many of tests. Steps 1 to 4 are useful alone. Step 5 is the largest and the riskiest.

**Attack tests**, beside the ordinary ones:

- Two visitors, two tenants, two languages, two sites and two sets of permissions ask for every kept component of a test app in every order, and none finds a marker of another. The same with a purge, a reload and a killed process in the middle.
- Every door read through a helper, a package, a `catch`, a timer, a stream's tail; `fetch` with a hand-made cookie; a handler that asks after its first byte.
- Props built to collide: separators, `__proto__`, `-0`, lone surrogates, getters, a proxy, 2 KiB and one byte more.
- A visitor who sends the internal headers, the frame's marks in their own text, a purge number, or asks for the parts endpoint directly.
- A guarded kept page with Bun stopped, slow, or answering half a verdict: not one byte of the copy.
- A flood of props, of visitors and of tenants: memory within its limit, other names still kept.
- Each door closed one at a time in the code (a mutation): a test must fail.

**Files shared with `2.0/navigation`.** Both change `front.go`, `isr.go`, `isr_front.go`, `server.ts`, `util.ts`, `internal.ts`, `boundaries.ts`, `build.ts` and, most of all, `ssr-string/engine.js`, where that branch adds more than 600 lines. New code goes in files of its own: `keep.ts`, `keep-key.ts`, `keep-watch.ts`, `live.ts`, `purgelog.go`, `keepmark.go`, `isr_live.go`. Steps 1 to 3 touch the shared files in a few lines; steps 4, 5 and 7 should start after that branch is merged.

## What the review of steps 4 to 6 changed

- **The key of a guarded page and its guard read one query.** A copy is used, and made, only for a query and a path in the one form that both halves read alike (`plainQuery`); any other is a whole draw. `testdata/query-readings.json` holds what Bun reads of some two thousand queries, and Go is held to it.
- **A copy says it was made for a guard**, and a page that has one is answered from no other. The front looks for another start of the render service every two seconds, drops what was everybody's and is not any more, and purges it further out.
- **The shared render is told constants for the browser.** What reaches it is a list, with a test that names every header.
- **`no` and `old` are two answers.** `no` is one visitor's (a middleware that shows another page) and the copy stays. `old` is another build's, or a question that is not whole, and the copy goes.
- **A part that needs its page bars it for a minute**, not until the process ends.
- **Live parts have three places in four**, and the cookie of a form leaves with the form and not with the slowest part.
- **A late part whose markup would not end with its `<template>` is sent as a text** and parsed on its own (`staysIn`, which says no to whatever it does not know).
- **A guarded page with nothing live is asked once**, until its data or the build changes.

## Decisions

Taken on 29 December 2026.

1. **Two functions, `keep` and `live`, in `borgo-framework/keep`; no directive.** The names can change until step 1 is merged.
2. **Components in Bun, pages in Go, a purge number between them** (option C).
3. **Tenant and site are always in the key, and may be read without a word.** The first draft asked for the word too. The rule holds either way, because borgo declares them; so it must be impossible to make a key without them, which one function and its test hold.
4. **A refusal in production draws the component for that visitor, unkept, and logs it.** An error page would be stricter to notice and worse to receive; nothing is stored in either.
5. **A guarded page may be kept, with the verdict first**, as its own step.
6. **100 ms in place, then late.** Zero shows every fallback for a moment; no limit lets one slow query hold back the end of the page.
7. **A redirect or a cookie from a live part is always an error.** A client-side redirect would show a page before leaving it.
8. **Pages kept today, without `live`: a warning when the shared render reads the session, not a refusal.** They keep the logged-out version and leak nothing. Pages with live parts follow the rule in full from the first day.
9. **The two allowances, `borgo.IsFill(r)` and `ignoreContext(storage)`.** Without them a session-reading middleware or a tracer makes `keep` useless, and both are written down by the author.
10. **Steps 1 to 3 now, 4 to 8 after `2.0/navigation` is merged, 9 only if 2.0 has room.**

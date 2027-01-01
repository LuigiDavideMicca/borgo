# Upgrading

What this covers: every release that can change what an app or a deployment does, newest first, with what to check for each. A release that only adds things is not listed; the [changelog](../packages/borgo/CHANGELOG.md) has those. Read from the version you run up to the one you are installing.

[API stability](api-stability.md) says what a minor version may not do.

The four artifacts — the Go module, `borgo-framework`, `create-borgo` and `borgogen` — carry one version and are upgraded together:

```bash
go get github.com/LuigiDavideMicca/borgo/v2@latest && go mod tidy
bun add borgo-framework@latest
bun run build
```

Both halves at the same version: a scaffold from 1.0 on pins the Go module in `go.mod` to the version of `borgo-framework` in `package.json`, and an older one left it to `go mod tidy`.

`bun run build` regenerates `.borgo/api-types.d.ts`; commit it. A type error after an upgrade is usually the upgrade telling you something, and the sections below say what.

## 2.0

A major: it may break what it needs to, and [API stability](api-stability.md#what-a-major-may-do) says what it owes for each break - a line here with the edit that moves an app across, and a failure that names the fix.

**`bunx borgo upgrade` does the mechanical part.** Install 2.0 (`bun add borgo-framework@^2`), run `bunx borgo upgrade` in the app for the plan, then `bunx borgo upgrade --write`: it moves the Go module to [its new path](#the-go-path-ends-in-v2), renames `borgo.WriteJSON`, takes `--tailwind`, `--front-only` and `BORGO_CSRF=1` out of the scripts, moves the Tailwind import first, raises React, `borgo-framework` and the Go module in the manifests, and prints everything below that is left for a person, by file and line. [borgo upgrade](dev-experience.md#borgo-upgrade) has the rest.

### The Go path ends in /v2

The Go module is `github.com/LuigiDavideMicca/borgo/v2`. Go asks it of every module from its second major on, and takes no version of one major under the path of another: `github.com/LuigiDavideMicca/borgo` stays 1.x, its `@latest` is the last 1.x, and no `go get -u` crosses from one to the other. The name in the code is still `borgo`. The modules beside it carry the major after their own name: `borgo/imagecodec/v2`, `borgo/saml/v2` and `borgo/ldap/v2`; every other package is below the module: `borgo/v2/jobs`, `borgo/v2/oidc`.

What to do: `bunx borgo upgrade --write`, then `go mod tidy`. It rewrites `go.mod` (the `require` with its version, the `tool` line of borgogen, a `replace` that leads to a folder) and the import of every `.go` file of the app, tests and generated files too, and nothing else in them; run again, it finds nothing. It names, by file and line, what it leaves: a `replace` that leads to a version, a command in a `Dockerfile`, a script or a README that spells the path, and a `go.mod` in a folder of the app, which is moved by the same command run there. A file that was formatted as `gofmt` has it is so afterwards too: `/v2` sorts elsewhere among the imports. One that was not keeps its formatting.

**Two borgos in one build are refused.** To Go, 1.x and 2.x are two modules, and it links both without a word; a package made for 1.x would register its routes, jobs and migrations with a borgo that serves nothing. So `borgo build` and `borgo dev` stop with [`BORGO_E1006`](errors.md#borgo_e1006), naming the package and its version, and a binary built another way refuses to boot with [`BORGO_E1007`](errors.md#borgo_e1007). Install a version of the package made for borgo 2, or remove it; `go mod why -m github.com/LuigiDavideMicca/borgo` names what asks for it.

`borgo doctor` fails while `go.mod` and `borgo-framework` are of two majors. The scope name of the spans borgo exports is `github.com/LuigiDavideMicca/borgo`, as in 1.x: a dashboard that filters on it needs no edit.

### Tightened defaults and conventions

**An app that uses sessions does not start in production without `SESSION_SECRET`.** In 1.x it started, `/healthz` was green, and the first sign-in answered `500 {"error":"session write failed"}`. Now `borgo build` writes `borgo.UsesSessions("api/auth.go:12: borgo.SetSession")` into `api/borgo.gen.go` when `api/` uses `SetSession`, `GetSession`, `Authed`, `Auth`, `Signup`, `CheckSession` or the `oidc`, `saml` or `ldap` module, and the boot answers `borgo: this app uses sessions (api/auth.go:12: borgo.SetSession) and SESSION_SECRET is not set, so borgo refuses to start…`. Under `borgo dev` the same words are a warning and the app runs. An app with no sessions starts without a key as before.

What to do: set `SESSION_SECRET` to at least 32 random bytes in the environment of every deployment, or in `.env.production` — `openssl rand -base64 48`. A test binary of yours that calls `borgo.ServeContext` on the app's routes needs it too: `t.Setenv("SESSION_SECRET", "…32 bytes or more…")`. If the sessions are written in a package other than `api/`, nothing changes for the app until it calls `borgo.UsesSessions("where")` before `Serve`, which is worth doing. Commit the regenerated `api/borgo.gen.go`.

**The two cookies have another name over https.** `borgo_session` is `__Host-borgo_session` and `borgo_csrf` is `__Host-borgo_csrf` wherever they are `Secure`: a name no page of a sibling subdomain can set. Over plain http, `borgo dev` on localhost included, nothing changes. Nobody is signed out: a session of 1.x is read until it ends, and the bare names are read through all of 2.x and no longer in 3.0. **What to do**: nothing in the app; a CDN rule, a proxy or a test that looks for the cookie by name takes both. Going back from 2.0 to 1.x signs out who signed in on 2.0. A sign-in through OpenID Connect or SAML that is under way during the deploy begins again; its cookie is `__Host-borgo_oidc_…` or `__Host-borgo_saml_…` over https, the end of the name being the provider's. The cookie of an `oidc.Flow` is sealed since 2.0, so over plain http too a sign-in that 1.x began is refused once, and the second try works.

Two things a visitor may meet on the day, over https:

- **A form that was open during the upgrade is refused once** if the same browser has loaded another page since: the form holds the token of the old cookie, and the browser now has the new one. The answer is `403`, nothing was done, and reloading the page is enough.
- **During a rolling deploy, a visitor who signs in on an instance of 2.0 is signed out on one of 1.x**, which does not know the new cookie, and signed in again on the next answer of 2.0. So is one whose session 2.0 renews. Nothing is lost, and it is over when the last 1.x instance is gone. To spare them, start the new instances, wait for `/readyz` and move the balancer in one step, or have it keep a visitor on one instance for the length of the deploy.

**The CSRF check is on under `borgo dev`.** In 1.x it was off there unless `BORGO_CSRF=1`, so a form without its `<CsrfField />`, or a `fetch` to `/api` that changes something, worked through all of development and answered `403 invalid csrf token` on the first deploy. Now it answers that on your machine, and under `borgo dev` the answer goes on to say which it is and what to write: `POST /tasks: the form was posted with no __borgo_csrf field: put <CsrfField /> inside the <form>…`, or `POST /api/tasks: this request has no X-CSRF-Token header: it was not sent through apiFetch…`. Production answers the three words it always did, and nothing about what it accepts has changed.

What to do: put `<CsrfField />` (from `borgo-framework`) inside every `<form method="post">`, and replace `fetch` with `apiFetch` for every `POST`, `PUT`, `PATCH` and `DELETE` a page sends to `/api`. Both were already required in production. A script of yours that posts to a running `borgo dev` with a session cookie and no token — a seed script, a test with a cookie jar — is refused now as it would be in production: send the `X-CSRF-Token` header with the `borgo_csrf` cookie's value, or run that one with `BORGO_CSRF=0`. A `BORGO_CSRF=1` left in a dev script is harmless and can go.

**`borgo.WriteJSON` is removed.** It was deprecated in 1.0 for `borgo.JSON`, which is the same call with the response's type visible to the typed bridge. An app that still calls it does not build: `borgo build` and `borgo dev` stop with `api/notes.go:81: borgo.WriteJSON was removed in 2.0: write borgo.JSON(w, status, v)…`, once per call, in every package of the app.

What to do: rename each `borgo.WriteJSON(w, status, v)` to `borgo.JSON(w, status, v)` — the arguments do not change, and neither does what is written. Where the call answers a refusal that should stay out of the route's type, `borgo.Error(w, status, message)` is the one to use. In a shell: `grep -rl 'borgo\.WriteJSON(' --include='*.go' . | xargs sed -i 's/borgo\.WriteJSON(/borgo.JSON(/g'`. The generated types do not change: the bridge read both names alike.

**Tailwind is decided by the stylesheet, not by `--tailwind`.** A `style.css` in the app root whose first import is `@import "tailwindcss";` is compiled by Tailwind, by `dev`, `build`, `start` and `export` alike. In 1.x the flag had to be on all four scripts, and a command without it left the last build's stylesheet in place, or failed on a clean clone; that case now just works. `--tailwind` is still accepted everywhere, does nothing, and prints one line: `--tailwind does nothing since 2.0: a style.css whose first import is @import "tailwindcss"; is compiled by Tailwind on every command - remove it from the scripts of package.json [BORGO_E1005]`.

What to do: remove `--tailwind` from the scripts of `package.json`, when convenient. Two arrangements that the flag used to settle now stop the build, each with its way out in the message:

- `style.scss` **and** a Tailwind `style.css` in the app root (`the app has both style.scss and a style.css that imports "tailwindcss"…`): delete the one the app does not use. With the flag 1.x compiled `style.css`, without it `style.scss`.
- A `style.css` that was compiled under `--tailwind` and does not *begin* with the import — another `@import` stands first, or there is none (`style.css is the app's stylesheet, and its first import is not @import "tailwindcss";…`): move `@import "tailwindcss";` to the top of the file, above the other imports; or, if the app does not use Tailwind, rename the file to `style.scss`.

An app scaffolded by `create-borgo --tailwind` is in neither case and needs no edit.

**`Hijack` works in a Go handler, and refuses once the handler has written.** In 1.x none of borgo's response writers had a `Hijack`: `w.(http.Hijacker)` was false, while `http.NewResponseController(w).Hijack()` walked past them to the connection and took it whatever they held - a status, a cookie and a body that were staged and not yet sent were dropped without a word, and a later `Write` answered `nil`. In 2.0 the cast, the controller and the new `borgo.Hijack(w)` reach one guard. It answers `borgo.ErrCommitted` [`BORGO_E3101`] once a status was set, a byte written, the response flushed or a `Set-Cookie` staged; `borgo.ErrBodyUnread` for a request whose body was not read to its end; `borgo.ErrTooManyHijacked` past `BORGO_MAX_HIJACKED` (1,000 taken connections unless set) and `borgo.ErrTooManyFromClient` past one address's share of them; and an error that is `http.ErrServerClosed` during a shutdown. After a refusal the response is untouched. A connection that was taken is closed by the server's shutdown, where 1.x left it open, and a `Write` or a `Flush` on the old writer answers `http.ErrHijacked`. The relay's `/ws` is not counted against the new limit, and neither is an upgrade the front or a mirror passes on: both still send a `Set-Cookie` the app's middleware staged on their `101`. The connection `Hijack` returns is a wrapper: a `conn.(*net.TCPConn)` or `conn.(*tls.Conn)` in a handler fails, and `NetConn()` gives the one underneath.

What to do: `bunx borgo upgrade` names every `.Hijack` of the app's Go files, every upgrade made through a websocket library (`upgrader.Upgrade(`, `websocket.Accept(`) and every `ReverseProxy` in a file that imports `httputil`, by file and line, and leaves each to a person - whether a call comes after a write is the order of a handler's own statements. For each: take the connection before anything is written, handle the error, read a request body to its end first, and call [`borgo.OriginRefusal(r)`](realtime.md#taking-the-connection) before an upgrade a browser can reach. Then `bunx borgo upgrade --confirm 2.0/hijack-after-write`. A handler that hijacked on a second `http.Server` beside borgo's, as the 1.x FAQ advised, keeps working and can move under `borgo.Middleware`.

**One client address holds a share of the requests in flight, not all of them.** Of `BORGO_MAX_INFLIGHT` a quarter and eight more (264 of the default 1,024; past it `429`), and the same share of the render places (24 of 64; past it the request waits, then `503`). In 1.x one address could hold every place, which over HTTP/2 takes one connection. Nothing to do unless a proxy stands in front that `BORGO_TRUSTED_PROXIES` does not name - unset, only loopback is believed, so a proxy in another container needs `BORGO_TRUSTED_PROXIES=private`: then every visitor is that proxy's address and shares one share. Name it, which the sign-in limit and the rate limits needed already; the front logs a line when it sees forwarding headers from a peer it does not believe.

**`BORGO_PARENT_PID` is read by the front for one more thing.** It was the pid the Go process watches; with a `.socket` unit it is also the only process, beside the front itself, whose `LISTEN_PID` the front accepts. `borgo start` sets it; a supervisor of your own that starts the binary under socket activation sets `LISTEN_PID` to the binary's pid, as systemd does.

**A restart under systemd can keep the socket.** Nothing to do unless a `.socket` unit is added: then the front serves on the socket systemd hands it (`LISTEN_FDS`), and a restart refuses no connection. An environment that carries `LISTEN_FDS` for some other reason now stops the startup with [`BORGO_E3131`](errors.md#borgo_e3131) or [`BORGO_E3132`](errors.md#borgo_e3132) instead of being ignored: unset it. [A restart that refuses nobody](deploy.md#a-restart-that-refuses-nobody).

**The two halves can be two containers.** Nothing to do: with `BORGO_LINK_DIR` unset the halves are joined over loopback by a key minted per boot, as in 1.x. Set in both, it joins them by two sockets in a shared directory, with the key from `BORGO_INTERNAL_KEY_FILE`; `borgo start --front` and `--render` run one half each. [Two containers](deploy.md#two-containers-the-split).

**The front can answer https and HTTP/2 itself.** Nothing to do: it is off unless `BORGO_TLS_CERT` and `BORGO_TLS_KEY` are set, and a deployment behind Caddy or nginx changes nothing. With them set the public port speaks TLS only, the cookies are `Secure` and HSTS is sent whatever `SESSION_SECURE` was left at - `SESSION_SECURE=0` beside them is refused - and `borgo_http_requests_total` gains a `proto` label. [TLS and HTTP/2 at the front](deploy.md#tls-and-http2-at-the-front).

**`CONNECT`, `PRI` and a request-target of `*` are answered `400` by the front.** Nothing to do, unless a page or a handler was written for the path `*`, which they used to arrive as: none is reached by them now, on any port and on a mirror. `OPTIONS *` is answered by `net/http`, as before.

**A file on its way to a client is handed to the kernel where the connection allows it.** Nothing to do. `http.ServeFile`, `http.ServeContent` with an `*os.File`, `Uploads` downloads from its own folder and an asset of `public/` read from the disk use the kernel's copy on a clear HTTP/1.1 connection - not over TLS or HTTP/2, and not for a response the gzip writer compresses. The bytes and the headers are the same, and so is who is cut: the file goes down in pieces of 32 KiB, what one write of a copied download carried, and a reader that leaves a piece waiting for a whole `BORGO_WRITE_TIMEOUT` is cut as one that left a write waiting was. On Linux a piece that waits is offered to the kernel again a few times a second, because the kernel wakes a waiting writer only when a third of its send queue has gone - megabytes, with a file - and a reader slower than that, still reading, was cut as if it had stopped. No socket option is set for it. That is for a file on plain HTTP/1.1 over TCP alone, where the kernel sends it; over TLS, HTTP/2 and a unix socket a write has the whole timeout, as in 1.x. [Security](security.md) has the numbers: the lowest rate never cut, and what a slow download holds. One thing changes shape: an `io.Copy(w, src)` in a handler now finds a `ReadFrom` on borgo's writer, which for anything that is not such a file copies through the same `Write`s with a pooled buffer.

**A `.gif` in `images/` is made into sizes.** 1.x read `.jpg`, `.jpeg`, `.png`, `.webp` and `.avif` there and left a `.gif` alone; 2.0 makes it like the others, [animated or still](images.md#an-image-that-moves), and publishes the files in `public/assets`. Nothing fails for it: a GIF the build cannot make - broken, or past the limits of an animation - is a warning and no more. A GIF that was kept in `images/` for something else, and should not be published, moves out of the folder; one the app shows by its address belongs in `public/`. An animated `.webp`, which stopped the build in 1.x, is made too. `borgo upgrade` names each `.gif` of `images/` (`2.0/images-gif`) and edits nothing: there is nothing to change in an app that builds, and the step is closed with `--confirm 2.0/images-gif` once the files are meant to be there.

**`BORGO_WRITE_TIMEOUT` no longer cuts a handler that is slow.** Nothing to do. How long a client may take over one write of a response: the deadline is armed before each write and once more when the handler returns, and never runs while the handler works. In 1.7 the deadline was armed before each write and not again: a handler that wrote, then worked for longer than the timeout and returned, lost what net/http still held (the end of the body, or all of a response under 4 kB), and over HTTP/2, where the deadline is a timer on the stream, a handler that took longer than the timeout before its first byte had its stream reset. Both now send their whole response. A client that stops reading is cut as before.

### The headers a loader sees

`request.headers` of a loader, an action, a guard and `middleware.ts` no longer has `X-Borgo-Internal`, and neither does `r.Header` of an API handler a page calls. It is the key of the two processes, and code that handed its headers on - `fetch(url, { headers: request.headers })` - sent it along. A `fetch` to `apiUrl` that relied on it is answered 403: use `api`, or name the key, `{ "X-Borgo-Internal": process.env.BORGO_INTERNAL_KEY }`, on that call alone. The other names of borgo's are still there: `X-Borgo-Session` and `X-Borgo-Locals` hold what `ctx.session` and `ctx.locals` do, so do not hand the headers of a request to another host.

### Routes

`bunx borgo upgrade` lists all three for your app, by file and line, and rewrites none of them: which meaning a folder or an export has is yours to say. Each stays in the plan until you have: `bunx borgo upgrade --confirm 2.0/route-groups`, `2.0/slots`, `2.0/guard-export`. The refusals below carry codes: [`BORGO_E4004` to `BORGO_E4009`](errors.md#borgo_e4004).

**A folder of `pages/` whose name is in parentheses is a route group, and no longer a segment of the address.** `pages/(shop)/cart.tsx` was the page of `/(shop)/cart` in 1.x; in 2.0 it is the page of `/cart`, and `pages/(shop)/_layout.tsx` is a layout for the pages of that folder alone. This is what [route groups](pages-and-routing.md#route-groups) are: a second frame for a set of pages without a segment in their addresses, which 1.x could not express. Only a folder whose *whole* name is in parentheses changes: `pages/(x).tsx` and `pages/a(b)/c.tsx` route as before.

What says so: `borgo build` and `borgo dev` stop when the app's own code still names the old address in a string — `pages/(shop)/ is a route group since 2.0… pages/index.tsx:14: /(shop)/cart · write /cart` — once per place, by file and line; `tsc` refuses `href("/(shop)/cart")`, the route no longer being one; two files that become one address stop the build, naming both; and `borgo doctor` lists every folder that is a group, with one page and its address, for the app that had such a folder and no link to it.

What to do: to take the new meaning, replace `/(shop)/…` with the address without the folder wherever the build names it. Old links from outside can follow: `{ from: "/(shop)/[...rest]", to: "/[...rest]", status: 308 }` in `redirects.ts` — the `from` of a redirect is the one place the build lets the old address stand. To keep the pages where 1.x had them, rename the folder so that its name is not in parentheses, and send the old addresses there in `redirects.ts`: `{ from: "/(shop)/[...rest]", to: "/shop/[...rest]", status: 308 }`. No folder name keeps the address `/(shop)/…` itself; a single page keeps one as a file, `pages/(shop).tsx`.

**A folder of `pages/` named `(@name)` is a slot of the layout beside it, and no longer a segment of the address.** `pages/(@side)/index.tsx` was the page of `/(@side)` in 1.x; in 2.0 `(@side)/` is a [slot](pages-and-routing.md#slots-a-layout-with-more-than-one-hole) - a prop of `pages/_layout.tsx` named `side` - and its files are slot pages with no address. Only that spelling changes: a folder that starts with `@` without the parentheses is a segment as before - `pages/@luigi/index.tsx` is the page of `/@luigi` - and a file is a page whatever its name.

What says so: `borgo build` and `borgo dev` stop on a slot beside no `_layout.tsx` (`pages/(@side)/ is a slot of pages/_layout.tsx, and there is no such file…`), on a slot that has no page for one of the layout's routes and no `default.tsx`, and on a slot page that exports what only a page has (`head`, `action`, `revalidate`…); each message names the file and the case. An app whose folder passes all three builds with the address gone: `borgo doctor` lists every folder that is a slot. A slot written without the parentheses - `pages/dashboard/@team/`, the spelling of Next.js and of the first drafts of 2.0 - is no slot: its files are pages under `/dashboard/@team`. The build stops on an interceptor (`(.)name`, `(..)name`) inside such a folder and names the fix, renaming it to `pages/dashboard/(@team)/` (`BORGO_E4006`); of a `default.tsx` in one beside a `_layout.tsx` it says the same and goes on, since `/@handle/default` may be a page that is meant.

What to do: for pages at `/(@name)/…` as 1.x routed them, rename the folder so that it is not `(@name)` and send the old addresses there in `redirects.ts` (`{ from: "/(@name)/[...rest]", to: "/@name/[...rest]", status: 308 }`).

**`guard` is a reserved export of a page and of a layout.** A file of `pages/` that exports `guard` has it run as a [guard](middleware-and-authorization.md#guards-export-const-guard): before the loaders and actions of the page, or of every page under the layout, with a loader's context as its one argument; a `Response` it returns answers the request, an object it returns is handed to the loaders. The export is also taken out of the browser's bundle, as `loader` is. In 1.x the name meant nothing and a page could use it for anything.

What says so: a `guard` export that is not a function refuses the request with `the guard export of pages/x.tsx, or of a layout above it, must be a function`, and one that returns anything but a `Response`, an object or nothing with `a guard of pages/x.tsx returned a string…`. A function of that name written for another purpose cannot be told from a guard: `borgo doctor` lists every file of `pages/` that exports `guard`.

What to do: rename the export in each file `borgo doctor` lists, unless a guard is what it is. `grep -rnE 'export (const|function|async function) guard\b' pages/` finds them without borgo.

**`tags` is read on a page without `revalidate`.** It was ignored there; it now says when [a mutation](mutations.md) has the browser read the page again. A value that is not a list of names - an export of yours that means something else - is passed over without a word, and nothing is cached that was not.

**A page with `revalidate` is no longer told whose browser caused its render.** The copy everybody is given was drawn with the `User-Agent` and the `Accept` of the first visitor who asked. Both are constants now.

What says so: nothing. It shows only in a page that prints them, or draws one thing for a phone and another for a desk by the `User-Agent` - and that one gave everybody the first visitor's.

What to do: choose by the size of the screen in CSS, or by the `User-Agent` in the browser, or drop `revalidate`.

**`?__borgo=props` of a page that says `hydrate = false` holds no props.** In 1.x that address, and the JSON answer to a form posted by script (`X-Borgo-Action: 1`), held everything the page's loader and its layouts' had returned, though the page's document did not: a row's column that no component draws was a request away. Now `props` is `{}` in both; a redirect, a refusal and `actionData` are answered as before.

What to do: nothing for borgo's own client, which never asks for them. A script of yours that read a server page's props there asks an api route. And if such a loader returned columns nobody was meant to read, consider them read.

**A client that hangs up on slow pages waits for what it left running.** As in 1.x a loader goes on when its visitor has gone, with its `api()` calls: nothing is cancelled. Now each such request is counted until it is over, for the client that asked and for nobody else: with [24 of them](security.md#request-limits-and-timeouts) its next page waits a second, and is then a `503` with `Retry-After`. A page that was answered is not counted, whatever it left running. A proxy that `BORGO_TRUSTED_PROXIES` does not name makes all visitors one client, as for every other share: name it.

**One client has never all the places, on a small `BORGO_MAX_RENDERS` either.** With 11 or fewer the share was every place there was; now it is one fewer, 7 of 8. With a limit of 2 one client is drawn one page at a time, and asks for more by waiting a second at most: a load test from one address wants a higher limit. The routes of `api/*.ts` have half of the limit, by the same rule.

**What a page says to the cache is not in the browser's bundle any more**: `tags`, `revalidate`, `languages`, `cacheQuery` and `messages`. One stays where it is used: by the page itself, or by a component, another page or an island that imports it from the page - `import { languages } from "../pages/index"` works as it did. A file of `pages/` that is not a page is not touched.

What says so: the build names each page whose `tags` are still in the bundle since another file imports them, and each page that writes one of the five in a form it cannot take out - `export const { tags } = make()`, `export * from "../lib/cache"`, `tags.push(...)`. These are warnings, and such an app builds and runs as before.

What to do: nothing, unless a tag's name is private (`customer:acme`). Then have no client code import the page's `tags`, and write `export const tags = [...]` whole.

### Floors and dependencies

Go and Bun stay where 1.7 left them: the `go` directive is `go 1.27.5` and `engines.bun` is `>=1.5.0`, the newest stable release of each. What moves:

- **The React floor is 19.3.1.** `borgo-framework` declares the peer range `^19.3.1` for `react` and `react-dom`, where it was `^19.3.0`. React 19.3.1 changes nothing in React or React DOM themselves; it is the release that fixes an unauthenticated remote code execution in React's server components packages ([GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3), which 19.3.0 has), and one floor for every app is the one that is safe for all of them. What to do: `bun add react@^19.3.1 react-dom@^19.3.1`. `bunx borgo doctor` names an app that is short of it, with this command.
- **Sass 2.3 refuses a selector it used to warn about.** `borgo-framework` requires `sass-embedded` `^2.3.0`, and in Sass 2.3 two compound selectors with no space between them, as `[class]a`, are an error where they were a warning ([its release notes](https://github.com/sass/dart-sass/releases/tag/2.3.0)). A `style.scss` that has one stops compiling with `Adjacent compound selectors must be separated by whitespace` and the line it is on. Write `a[class]`.
- **Markdown is read by `marked` 18.4.4**, which fixes the reading of some GFM tables, autolinks and emphasis. A content page that leaned on one of those bugs renders as Markdown says it should; nothing to do unless a page looks different.
- **The Solid recipe names an override.** An app that followed [Widgets in Vue, Solid and Svelte](recipe-widgets.md) installed `babel-preset-solid`, which brings `parse5` 7 and its denial of service ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)); `bun audit` reports it. It is a parser run at build time on the app's own source. Add `"overrides": { "parse5": "^8.1.1" }` to `package.json` and `bun install`.
- **A queue says when its read of what is due is cut short.** Package `jobs` never looked at the error that ends such a read: a tick that lost its connection midway worked the kinds it had read and said nothing. It still works them, and logs `borgo jobs: what is due: …` through `Queue.Logf`. A new line in the log of an app whose database drops connections, and nothing to change.

A new app from `create-borgo` starts with these ranges. An app scaffolded earlier keeps the ones in its own `package.json`: only the two React lines above are required.

### The renderer

**borgo has a page renderer of its own, and it is opt-in.** With nothing set, `borgo start` renders every page with `react-dom/server`, exactly as 1.x did, and nothing of the new renderer runs. It is called [Intarsio](intarsio.md): `borgo build --intarsio`, or `"borgo": { "engine": "intarsio" }` in `package.json`, [turns it on](intarsio.md#turn-it-on), with server pages, and `borgo start` follows the build. `BORGO_SSR=borgo` at the build turns it on alone. It then writes the same HTML, byte for byte, faster ([what it is](architecture.md#the-page-renderer), [what it measures](performance.md#the-page-renderer)), and `react-dom/server` renders only the pages it does not take. The browser's side is React's own `hydrateRoot`, unchanged, and so are the bundles. What to do: nothing; to try it, `borgo dev --intarsio`. To go back, remove what you set, or write the default out: **`BORGO_SSR=react` is 1.x**, for every page, and stays for the life of 2.x. Any other value stops `borgo build` and `borgo start` ([BORGO_E2004](errors.md#borgo_e2004)). It is not the default in 2.0, and will not be until what it costs a boot and what it does to the slowest requests under load are settled ([performance](performance.md#the-page-renderer)). [`BORGO_ENGINE=2`](client-navigation.md#server-pages) alone brings it for the pages that export `hydrate = false`, which are its to render as server pages, and for no other page. What can be seen from an app that turns it on:

- **A page's components can run twice in one request.** When the renderer meets something it does not implement — a `<title>` or a stylesheet with `precedence` inside a component, a `<form action={fn}>`, a whole `<html>` document — `react-dom/server` renders the page from the start, and the route is remembered for a while: 30 seconds after a first time, twice as long after each one that follows, an hour at most, and then the renderer is given the page again (the log names the page once, `BORGO_E4202`). A render with a side effect — a counter, a log line, a write — does it twice on that first request. React asks for pure renders already; this is one more place that shows an impure one.
- **A streamed page's late chunks may arrive in another order, cut at other places.** The bytes of the shell and of each boundary are the same; a boundary is written whole when it completes, where `react-dom/server` may also flush parts of one. A test that compares the raw stream of a page with `<Suspense>` should compare the final DOM.
- **A page that exports `hydrate = false` and streams is rendered by `react-dom/server`.** If a `Suspense` part of such a page is still waiting when its shell is ready, the page is `react-dom/server`'s, as in 1.x: with no client code, nothing could render a part the renderer turned out not to take after the shell was sent. A `hydrate = false` page whose parts are all there by then is the renderer's. On a page that hydrates, that rare part is rendered by the browser (`BORGO_E4203`).
- **Spreading data onto an element is as dangerous as it was.** Like `react-dom/server`, the renderer writes an `on*` attribute given as a string to a custom element, and a lower-case `formaction="javascript:…"`; it writes only an element's own props, so a `"__proto__"` key in spread JSON adds nothing. A stricter mode is [proposed, not made](design/renderer-threat-model.md#attribute-names).
- **It is on only for the React it was compared with, 19.3.1.** With another version pages render with `react-dom/server` and the log says so once at the first page. Nothing breaks on a React upgrade; the speed comes back with the borgo release that names that version.
- **`borgo dev` uses it too, when the app asks for it, and your components run more often there.** In a second process, which `borgo dev` starts and ends, `react-dom` draws each page once more after it was sent, for its warnings and to compare the two: [the second drawing](intarsio.md#the-second-drawing), which `BORGO_DEV_COMPARE=0` turns off. That process loads your app too, and what your app would write or send there, by anything Bun has built in, goes nowhere.

**`borgo-framework` depends on `oxc-parser`, a native module.** It is the parser of the static-segment transform, pinned to `0.164.0`, and it is installed with every app, used or not: about 6 MB, of which one binary for the platform (Linux x64 and arm64 for glibc and for musl, macOS arm64 and x64, Windows x64). It has no install script. What to do: nothing, in most apps. An image built with `bun install --production` keeps it, which is right. If the install runs with `--omit=optional` or `--no-optional`, or `node_modules` is copied between operating systems or from glibc to musl, the binary is missing: nothing fails, `borgo doctor` says so, and `BORGO_SSR_STATIC=1` then prints `the static-segment transform is off for this process` and changes nothing.

**`BORGO_SSR_STATIC=1` is an option of that renderer**, and concerns only an app that sets it beside `BORGO_SSR=borgo` (at `borgo build` and at `borgo start`): host JSX that is only rendered is a string on the server, not an element. The transform compiles an element only where the file shows that it goes into what a component returns and nowhere else, and leaves as written whatever a component could read — a child or a prop of a component, an element in a variable, an object or a closure, one returned by a helper — so `cloneElement`, `React.Children` and Radix's `asChild` see what they saw. The one thing it cannot see is another module calling an exported component as a plain function (`Card(props)` instead of `<Card />`) and then reading or cloning the elements it returns: render it as a tag. `.borgo/ssr-segments.json` is its cache; an image must carry it with the rest of `.borgo/`, as the templates' Dockerfile does.

**Server pages are new and opt-in.** The same line of `package.json`, `"borgo": { "engine": "intarsio" }`, renders `hydrate = false` pages as [server pages](client-navigation.md#server-pages): islands with an id scope each (which fixes `useId` in more than one island of such a page), and `cache()` from the new entry `borgo-framework/cache`. With it, a module that begins with `"use client"` and is imported by such a page is a [client component of it](client-navigation.md#use-client-in-a-server-page): rendered on the server, sent with its props, live in the browser. What to do: nothing; without the engine no document and no bundle changes, and `BORGO_ENGINE=2` at the build asks for server pages [and leaves the others as they are](client-navigation.md#what-goes-without-the-engine). When you do turn it on, read what a client component is passed before you pass it: props are sent as written (pass the three fields it shows, not the record), and server children are sent [whether or not it draws them](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn).

**Going between server pages without a document is opt-in too.** `"navigation": true` beside the engine, `BORGO_NAVIGATION=1` as a variable, [changes the page on screen](client-navigation.md#going-between-server-pages-without-a-document) into the next one and keeps the layout they share, but for the text in its forms that post, unless they say [`data-borgo-keep`](client-navigation.md#a-form-that-posts-is-drawn-anew-at-another-address). What to do: nothing; without it links between server pages load documents as before. An app with sessions of its own reads what it has to tell borgo before setting it.

**`"borgo"` in `package.json` is borgo's now.** It holds `engine` and `navigation`, and any other key or value under that name stops the command ([BORGO_E2005](errors.md#borgo_e2005)). What to do: nothing, unless your `package.json` already has a key called `borgo` of your own: give it another name.

**A component can be kept, and it is opt-in** ([the guide](kept-components.md)). `keep` of the new entry [`borgo-framework/keep`](api-reference.md#borgo-frameworkkeep) makes a server component whose output is used again, for its props and what it declares to read, until its time or `RevalidateTag`. What to do: nothing; an app that does not import it runs none of it, and its pages and bundles are the same bytes. If you use it: a middleware in `api/` that reads the session of every request must skip the calls [`borgo.IsFill`](api-reference.md#cache-invalidation) names, and a kept component that reads what it does not declare is not kept, with a line that says why ([`BORGO_E4210`](errors.md#borgo_e4210)). `live`, of the same entry, makes a part of a page with `revalidate` each visitor's. In an app that has one, a page with `hydrate = false`, `revalidate` and a guard is no longer refused at start: its loader is run once with no session, and the page is kept only if it has a live part. With `BORGO_NAVIGATION=1` a link to such a page [is answered from its copy too](kept-components.md#going-between-pages-by-data). `borgo export` stops at a page that draws a live part, and names it, since a file has nobody to ask; and `borgo build` draws no page ahead of its first visitor.

**A server component can ask your api.** [`useApi()`](typed-bridge.md#in-a-server-component), called at the top of a component of a page that exports `hydrate = false`, gives it the client its page's loader has. A page moves [one at a time](pages-and-routing.md#the-page-that-hydrates-whole), and need not. What to do: nothing; an app that does not call it ships the same bytes, and the imported `api()` goes on throwing on the server, now with a message that names it.

**`api()` takes a path of your api and nothing else.** A key whose path does not begin with exactly one `/` is refused before anything is sent, in a loader, a component and the browser. `api("GET @host/x")` was sent to that host until now, from a loader with the visitor's cookie. What to do: nothing, if your routes are written as they are declared; if you build a key from what a visitor sends, pass it in `params`.

**A guard, a loader and an action are handed `can`, `canEach` and `denied`**, for an app that says who may do what in Go ([permissions](permissions.md)). What to do: nothing in an app; a test that writes a `LoaderContext` or an `ActionContext` by hand no longer type-checks without the three, and `loaderContext()` of [`borgo-framework/testing`](testing.md#typescript-borgo-frameworktesting) gives them.

### CLI and tooling

**`borgo start --front-only` is removed.** The flag ran the Bun front alone against an API on another host. Since 0.30 the Go binary is the front and the render service runs behind it on loopback, so the flag has been refused with an explanation ever since; 2.0 takes it out. Passing it stops `borgo start` before anything runs, exit `1`:

```text
--front-only was removed in borgo 2.0 - the go binary answers the public port and the render service runs behind it on loopback, so the two halves run together: start the app with `borgo start`, without the flag, on one host [BORGO_E1002]
```

What to do: `grep -rn -- "--front-only" Dockerfile docker-compose.yml package.json deploy/ *.service` and delete the flag where it is found. `borgo start` on one host is the whole command; [deploy](deploy.md) has the shapes it is run in.

**The compose file borgo writes publishes the app on this machine alone.** `"127.0.0.1:3000:3000"` where 1.x wrote `"3000:3000"`: in `borgo deploy init compose` and in the `docker-compose.yml` of the `base`, `full` and `minimal` templates, as the `site` template already did. Published on every interface, the port was reachable from outside past the host's firewall (docker's rule comes before `ufw`'s), around the proxy that adds TLS. An app that exists keeps its file: an upgrade edits no compose file and changes nothing of who reaches the port. It breaks one thing - a file written anew (`borgo deploy init compose --force`, or a new app) on a host that was reached at `http://host:3000` with no proxy on the machine no longer answers there.

What to do: `bunx borgo upgrade` names each line of a compose file that publishes a port on every interface (`2.0/compose-port`). With a proxy on the same machine, make it `"127.0.0.1:3000:3000"`; with none, or one on another machine, leave it, and in a newly written file take the address out as its comment says. Then `bunx borgo upgrade --confirm 2.0/compose-port`. [Deploy](deploy.md#docker-one-container-recommended) has the reasons.

Not breaks, and nothing to do for them:

- **`borgo dev` says what each rebuild took.** The line `ready in` now counts from the command to an app that answers, with its steps - a line of the shape `ready in 9.8s (codegen 410ms, go build 7.9s, api start 520ms, bundle 610ms, render start 380ms)` - where it was the render service's own start alone, and every save ends in a line of the same shape: `api rebuilt in 2.1s (codegen 300ms, go build 1.3s, api restart 480ms)`. [Performance](performance.md#the-dev-loop) names the steps. A script that waits for `ready in` in the output of `borgo dev` still finds it, once, when the app answers.
- **The error overlay shows the place in your source**: the message with its causes, the file and line with the code around it - for an error in the browser too, read back through the dev build's source map -, a button that opens it in the editor (`BORGO_EDITOR`, `EDITOR`, or `code -g`), one that copies the error as text for a coding agent, and a hydration mismatch as a diff. The same records are at `GET /__borgo/dev/errors.json`, read with the secret `borgo dev` writes in `.borgo/dev.json`, which also says where the running session is. All of it is `borgo dev`'s alone, and answers the developer alone - this machine, a loopback name, no proxy in between, and a secret only the developer's pages and that file hold: [who may ask](dev-experience.md#who-may-ask). A page that fails still shows a phone on your network what failed, without the source.
- **`borgo dev` writes source maps**, into `.borgo/sourcemaps/`: a folder that is already ignored, and nothing served names one. The JavaScript a dev build serves is byte for byte what it was.
- **Failures have codes.** A refusal that names its fix ends in a code, as `[BORGO_E1002]` above: stable for the major, in the `--json` reports as `code`, in the error overlay, and explained in [error codes](errors.md). The words around it stay free to change, so a script that matched a message matches the code from now on.
- **[`borgo deploy push <host>`](deploy.md#borgo-deploy-push)** is new: the app to a box over ssh, built and started there with `docker compose`, a release per push, with `--dry-run`, `--rollback` and `--preview`. Nothing changes for a deploy made by hand, and a first push into the folder of one takes its containers and volumes over, because the compose project is named the same; the secrets stay in the `.env` already on the box.
- **[`borgo reload`](deploy.md#a-new-build-without-a-restart)** moves a running server to a new build of its pages without closing the port. A change to the Go side still needs a restart, and `borgo reload` says so. Two things come with it even if you never run it. `borgo build` in a folder a server has served from keeps the files of the builds that were served, two at most, where 1.x swept them (all on record, with a line that says so, when it cannot read `.borgo/served.json`); a folder nobody serves from, such as an image's, is swept as before. And the Go binary is built with `-buildvcs=false`, so that it changes only when the Go code does: `debug.ReadBuildInfo()` names no commit any more. An app that reads it sets `GOFLAGS=-buildvcs=true`, and then every commit is another binary, which needs a restart.
- **New commands**: [`borgo routes`](dev-experience.md#borgo-routes), [`borgo docs`](dev-experience.md#the-docs-on-disk), [`borgo upgrade`](dev-experience.md#borgo-upgrade) and [`borgo mcp`](dev-experience.md#borgo-mcp), the app answering an editor or an agent over stdio; and two that are [provisional](api-stability.md), [`borgo audit`](security.md#borgo-audit) - the mistakes borgo knows by name in what the app declares, commits and ships, with `borgo-audit.json` for the ones accepted in writing - and [`borgo openapi diff`](typed-bridge.md#comparing-two-documents-borgo-openapi-diff), two OpenAPI documents compared for a client of the first, which fails closed: exit 1 on a breaking change **and on one it could not judge** (`--allow-unknown` opts out), 2 when it could not compare. `borgo audit` started inside a folder trusts it, as every bun command there does: to look at a project you do not trust, run `borgo audit <path>` from another folder, which reads it as text and starts nothing; **`--json`** on `borgo doctor`, `borgo build`, `borgo routes` and `borgo upgrade`, each a versioned shape.
- **`borgo start` and `borgo export` ignore `BORGO_DEV`, and say so.** It is `borgo dev`'s own switch; left in a shell, a `.env` or a unit, it reached the Go binary and the front of a production server ran as dev's - the dev channel open, every realtime topic open with no `CanSubscribe`, a missing `SESSION_SECRET` a warning, the session cookie not `Secure` by default, no page cache. Both commands now take it out of their environment before anything starts and print a line naming it. Take it out of wherever it is set.
- **`borgo upgrade --confirm <step>` writes `borgo-upgrade.json`** in the app root, a file to commit: which of the steps no file can show - a key set on the host, a migration run - somebody has done.
- **A new entry, `borgo-framework/client`**: [the calls behind the hooks with no React](client-entries.md#borgo-without-react-borgo-frameworkclient), for a custom element or an entry of `client/`. Nothing moves for an existing import: the root entry hands on the same functions. And a call of `api()` that leaves out what its route needs is told what, in the names `tsc` quotes.
- **An entry of `client/` may export `onPage`**, [and is then called with each page it is on](client-entries.md#an-entry-that-stays-onpage). One of 1.x that happens to export that name is called now, once per document: rename the export.
- **The npm package carries its docs**, `node_modules/borgo-framework/docs/`: the tarball goes from about 0.47 MB to about 2.2 MB, the engine included.
- **`create-borgo` writes an `AGENTS.md`**. An app made earlier has none; nothing reads the file but a coding agent.
- **`.borgo/routes.gen.tsx` exports one more name**, `layoutFiles`: each page's layout files, outermost first. Generated, and read by `borgo routes`.

### Data to migrate

**Before this step, the way back.** An app that runs its migrations at the start cannot go back to its 1.x release once 2.0 has run one. 1.x's `migrate` refuses a database that records a file it does not have - `migrate: the database was migrated by a newer build` (`migrate.ErrAhead`) - and the app does not start. Two things bring it back: a backup taken before the deploy, which loses what was written since, or a bridge release, which loses nothing.

A **bridge release** is the app still on 1.x with one thing more: the migration files the 2.0 release brings, the same bytes under the same names. Deploy it first. It applies them, and 1.x goes on working on the table below as it did. Then deploy 2.0, which finds nothing left to apply; if it has to go, the bridge starts on the same database. It holds for as long as 2.0 has run no migration the bridge lacks, so keep others out of that first release: a file of the app's own that 1.x code cannot live with, and the migrations of a package, which are recorded as `<package>/<file>` and 1.x has no place for.

**The `borgo_jobs` table gains two columns and a table beside it.** An app that uses [package `jobs`](jobs.md) runs these statements, in a migration of its own, **before** it deploys 2.0:

```sql
alter table borgo_jobs add column history text not null default '';
alter table borgo_jobs add column waiting integer not null default 0;
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
```

It is `jobs.SchemaUpgrade` on Postgres and `jobs.SchemaUpgradeSQLite` on SQLite, which says `integer` for the two `bigint`. Why: the runs of a job that failed are kept in `history`, one line each, for [a jobs page](jobs.md#an-admin-page) to show - 1.x kept the last error alone - and the rest is what [a job that waits for others](jobs.md#a-job-that-waits-for-others) is kept in. An app that enqueues no such job runs them all the same: `Start` asks for them. They are one migration, run once: a second run stops at the first statement. A table that has `history` already, from a 2.0 built before jobs could wait for others, takes the four statements that follow the first; `Start` says which a table lacks - `history`, the rest, or `borgo_job_deps` alone when a run stopped half way - and `borgo upgrade` does not take a migration that adds `history` alone for the whole of it.

- **Enqueue no job after another until no 1.x process shares the table.** `EnqueueAfter` and `EnqueueGraph` are for when the deploy is over. A 1.x process never claims a job that waits, but it knows nothing of one: its `Retry` makes a job that was cancelled for another ready to run, and its sweep can delete a finished job that another still waits for. 2.0 refuses to run the first and puts it back; a second 1.x process would not.
- **The order is the migration first, the deploy after.** A 1.x process works on the upgraded table as it did - it never names the columns, and the defaults fill them - so the two versions can share the table for as long as a rolling deploy takes. The reverse order does not work: 2.0's `Start` refuses a table without them, naming the statements, and runs nothing.
- **Nothing in the table is lost or run twice for it.** The jobs waiting, the ones 1.x had begun and the dead ones are run, retried and swept as they would have been; a test of borgo's builds a 1.x table, fills it as 1.7 does, and holds 2.0 to this. On Postgres 11 or later, and on SQLite, the statements rewrite no row, and the new index has no row in it.
- **A new app** copies `jobs.Schema` or `jobs.SchemaSQLite` as before: they have all of it.

**`Counts` tells a job that waits from one that is due.** A job whose `run_at` is in the future was counted as `ready`; it is now `scheduled`, if it never ran, or `retrying`, if a run of it failed and the next one waits. A dashboard or an alert that reads `ready` as "everything not yet run" adds the two, and `waiting` in an app that enqueues jobs after others; one that reads it as "the backlog a worker could take now" has become right. Nothing fails where it is not changed: a number is smaller, and an alert on it stays quiet. `bunx borgo upgrade` names each line that reads `"ready"` of it, in Go and in the pages (`2.0/jobs-counts`). The rows did not change: both are `state = 'ready'` in the table, and a query of yours on `state` reads what it read.

**`jobs.Dead` has a `Tenant`.** A struct of your own with the fields `Dead` had in 1.x, and a conversion of one into the other - `DeadJob(d)` - stops compiling: give yours `Tenant string` after its `Key`, or write the fields out. `bunx borgo upgrade` names the line (`2.0/jobs-dead`).

### New packages

Four packages beside the core, each to import or not: the root package imports none of them, and an app that uses none carries none. All are provisional - usable, and still free to change in a minor with a note here - and all are the standard library alone.

- **[Package `mail`](mail.md)**: a `Mailer`, a mail server or a provider's API as transports, letters sent through the queue, `.eml` files in development, a recorder for tests. An app that sends mail with a library of its own changes nothing.
- **[Package `account`](account.md)**: a password reset by mail and the confirmation of an address, as functions and handlers. The [recipe](recipe-password-reset.md) that builds a reset by hand still works.
- **[Package `totp`](totp.md)**: codes from an authenticator app, and recovery codes.
- **[Package `passkey`](passkey.md)**: WebAuthn, the relying party's half.
- **A job for later**, in [package `jobs`](jobs.md#a-job-for-later): `EnqueueAt` and `EnqueueIn`. And [what a jobs page asks](jobs.md#an-admin-page) - `List`, `Get`, `RunNow`, `Cancel`, and `jobs.Admin`, the same as handlers behind a check of yours. Provisional.

### React comes when an island wants it

On a page with `hydrate = false`, `client="visible"` used to put off the hydration and not the download: React came with the page. Now it comes when the first island is within half a screen of the window, and with the page only where an island is `"load"`. Nothing to change in the app.

What to check: a page whose islands are all `client="visible"`. A first visit that goes offline before it scrolls to one finds the server's HTML there and no more, until the network is back; an app with a [service worker](pwa.md) that has installed has the files already. The same goes for a page that was open when the site was deployed again in a new container: React's file of its build is gone, and what it had not reached stays HTML until it is loaded again. Where that matters, [keep the files of the build before](deploy.md#files-of-the-build-before) beside the new ones. A test that waited for React's file on such a page scrolls to the island first. `client="idle"` on an island of React's, which the types refused and which was taken for `"load"`, is what it says.

The `"use client"` components of a server page can wait in the same way, and do so only if [each of them says it](client-navigation.md#react-only-when-a-component-is-near). A `"use client"` file of the app that already exports something named `hydrate` for a purpose of its own stops a build with `BORGO_ENGINE=2`: give it another name.

### The marker of an island

On a page with `hydrate = false`, `<Island>` no longer writes its props and `client` in the DOM. They stand once, in a table at the end of the page, and the island is mounted from there: in 1.x a `<div data-borgo-island="…" data-borgo-props="…">` that came with a user's sanitised HTML mounted that island too. `data-borgo-props` is gone everywhere, `data-borgo-client` from the marker on such a page, and `data-borgo-island` stays, as the name alone. A page that names its islands with `<Island>` needs no edit.

What to do, in an app that reads or writes these attributes itself (they were always internal): `grep -rn 'data-borgo-\(props\|client\)' --include='*.ts*' --include='*.js' --include='*.css' --include='*.scss' .` A test or a script that read an island's props from its marker reads them from what it was given, or from an attribute the island's own component writes; one that waited for `[data-borgo-client="visible"]` looks for the island by name, or by its own markup; CSS on `[data-borgo-island="Name"]` works as before. Markup of your own that posed as a marker, to have borgo mount an island in it, does nothing now: use `<Island>`.

The table has a key, random and new at each render, so two renders of a page with islands are no longer the same bytes. A script that compares them leaves `data-borgo-key`, `data-borgo-islands` and `data-borgo-loader` out. Two runs of `borgo export` still write the same files: there the key is made of the page's own bytes. (So is the token of the boundary comments, with `BORGO_ENGINE=2`.) A page without islands is what it was.

A page of yours that inserts stored markup with a script, on a page that is kept (`revalidate`) or exported: do it after `load`, or drop `data-*` from it as a sanitiser does. The key is the same for everybody there, and markup that has it can leave an island without its events ([the case](design/renderer-threat-model.md#server-pages-borgo_engine2-what-of-the-layered-mode-is-reachable)).

### Islands of other frameworks

Provisional, and off unless `client.config.ts` lists `adapters`: [an island written in Svelte, Vue or Solid](adapter-islands.md), drawn by the server. Nothing changes for an app without the key: a `.vue` or `.svelte` file it has in `islands/` is read by nobody, as before. With it, such a file directly inside `islands/` is an island, and one that shares its name with a `.tsx` stops the build. The file `.borgo/page-routes.d.ts` then types `<Island name props>` for these islands; React's stay as they were.

### React Compiler

Provisional, and off unless the app has a `react-compiler.json`: [React Compiler](react-compiler.md) for the components that file names, which `borgo compiler` proposes. Nothing changes for an app without it.

### Packages

New in 2.0, and provisional: [packages](packages.md) - a `packages.ts` at the app root that lists code written elsewhere, each package adding pages under a mount, settings, accepted additions to the policy, head tags, and a Go half mounted in `main.go` with `pkg.Mount(borgo.Under("/api/name"), options)`. An app that lists none is unchanged, with five exceptions:

- **Tailwind is a package the app lists.** A `style.css` that imports `"tailwindcss"` is compiled by `tailwind()` of `borgo-framework/tailwind`, named in `packages.ts`; without that line the build stops and prints the file to write ([BORGO_E9015](errors.md#borgo_e9015)). `bunx borgo upgrade --write` writes `packages.ts` for an app that has none, and `packages.lock.json` beside it (step `2.0/tailwind-package`); in an app that has one it says where to add the line. `bunx create-borgo --tailwind` writes both files.
- **What the app accepts of its packages is a file, `packages.lock.json`.** The build compares it with what the listed packages add and stops on any difference ([BORGO_E9012](errors.md#borgo_e9012)): after adding a package, updating one, or adding the Tailwind line by hand, run `bunx borgo packages accept` and commit the file. [What the app accepts](packages.md#what-the-app-accepts).
- **Tailwind compiles through `@tailwindcss/postcss` alone.** 1.x fell back to running `@tailwindcss/cli` when the PostCSS plugin was not installed; 2.0 does not. An app with only the CLI installs the plugin - `bun add -d @tailwindcss/postcss postcss` - which the same step names, and the build's refusal names too.
- **A `packages.ts` at the app root is read.** An app that had a file of that name for a purpose of its own renames it: the build stops on a default export that `definePackages` did not make ([BORGO_E9001](errors.md#borgo_e9001)), and the step `2.0/tailwind-package` lists the file.

- **The types borgo writes need their lines of `tsconfig.json`.** An app made before 1.4 has no line for `.borgo/page-routes.d.ts`, and `tsc` said nothing: `href()` took any string. `bunx borgo upgrade --write` adds what is missing (step `2.0/generated-types`), and `borgo doctor` fails until it is there ([BORGO_E6027](errors.md#borgo_e6027)). The next `tsc` may then name links to pages that are not there.
- **The types a package writes need a line of `tsconfig.json`.** They are under `.borgo/packages/`, which `"**/*"` does not reach: `".borgo/packages/**/*.d.ts"` in `include`. New apps have it; `bunx borgo upgrade --write` adds it to an app with a `packages.ts` (step `2.0/package-types`), and `borgo doctor` fails while packages write types the config does not include ([BORGO_E6025](errors.md#borgo_e6025)).

- **`borgo build --json` and `borgo routes --json` gain a `packages` key**, the build's block as data; `version` stays `1` in both. A reader that lists the keys it expects gains one to expect.
- **`borgo <package> <command>` needs a build on record.** The word is looked for among the names `borgo build` or `borgo dev` wrote to `.borgo/`, read as data; `packages.ts` is imported for a word that is one of them and for no other.

- **A dependency cannot register with borgo by being imported.** In 1.x any Go package could call `borgo.Handle`, `HandleCrossSite`, `UseMiddleware`, `Export`, `Cron` or `Ready` - from its `init()`, without the app writing a line. 2.0 records who registered each thing and refuses to start when it was a package outside the app's own module that the app did not mount ([BORGO_E9067](errors.md#borgo_e9067), naming the package, its file and line). What to do: for a dependency that registers on purpose, add `borgo.AllowRegistrations("example.com/dep")` in `main()`, before `borgo.Serve`; for one written as a package, mount it. The step `2.0/registration-owners` names the imports made for their `init()` alone, and is closed with `bunx borgo upgrade --confirm 2.0/registration-owners` once the app starts. Code of the app's own module is unaffected. [Who registered what](packages.md#who-registered-what).
- **A package declares its own folder.** `root: new URL(".", import.meta.url)` in the record is required as soon as it names `pages.dir`, `agents`, a collection or a dev panel ([BORGO_E9022](errors.md#borgo_e9022)); what it names must be inside it, and two packages do not share a root or nest them - one module that exported two packages from one folder gives each a folder of its own. The lock gains `root`: `borgo packages accept` once.
- **A package's bundler plugin declares the kinds of file it compiles.** `bundler: [{ name, kinds: [".svelte"], setup }]`: `kinds` is required ([BORGO_E9007](errors.md#borgo_e9007)), a kind borgo compiles itself is refused, and two plugins for one kind are refused ([BORGO_E9021](errors.md#borgo_e9021)). The plugin is handed files of those kinds wherever they are imported from and the files of its own package, and no longer any other file under `node_modules` or outside the app. The lock's `adds` entry becomes `bundler: <name> (<kinds>)`: `borgo packages accept` once.
- **The process-wide hooks have an owner too.** `OnPublish`, `OnPanic`, `OnPurge`, `ServeImagesFrom`, `RegisterImageEncoder` and `RegisterImageDecoder` called by a dependency - an error reporter that sets `OnPanic` in its `init()`, a codec package of a third party - stop `Serve` like a route would ([BORGO_E9067](errors.md#borgo_e9067)) until the app names the dependency with `borgo.AllowRegistrations`. Calls from the app's own module and borgo's `imagecodec` are unaffected.
- **Smaller refusals that are new.** `under` naming a folder with no `_layout.tsx` at or above it ([BORGO_E9018](errors.md#borgo_e9018)); a dev panel whose `entry` is not a file of the package ([BORGO_E9009](errors.md#borgo_e9009)); a mounted pattern with a `.` or `..` segment ([BORGO_E9044](errors.md#borgo_e9044)); `borgo.AllowRegistrations` with a host alone ([BORGO_E9069](errors.md#borgo_e9069)); a package named `tailwind`, `pg` or `sqlite`, and in Go every name `definePackage` already refused (`admin`, `auth`, `test`...). An app layout's `csp` now applies to a package mounted under it with `layout: "own"`.
- **`admin` entries in `packages.lock.json` are objects**, `{ "href", "label", "role" }`: a lock written before shows each entry as changed once - `borgo packages accept`.
- **A package is mounted where borgogen reads.** `pkg.Mount(borgo.Under(...))` goes in the app's main package or `api/`. A binary that mounts a package from elsewhere and has no generated list stops at `Serve` ([BORGO_E9068](errors.md#borgo_e9068)), and a package whose `m.Migrations` is handed anything but its one embedded directory of `.sql` files stops the build ([BORGO_E9075](errors.md#borgo_e9075)). `packages.lock.json` gains `go.migrationsHash`: run `borgo packages accept` once.
- **`api/borgo.gen.go` names the app's module, in every app.** borgogen writes `borgo.ExpectMounted("<module>")` as the first registration of the file, also in an app that mounts no package, and writes the file for an app that registers nothing else. Commit the regenerated file. The module must be the one the binary is built from: a generated file copied from another app stops `Serve` ([BORGO_E9069](errors.md#borgo_e9069)).
- **More of the process-wide setters have an owner, and three are closed after `Serve`.** `CheckSession`, `FanOut`, `CanSubscribe`, `CanPublish`, `Coalesce`, `NewCounter`, `NewGauge`, `NewGauges` and `NewHistogram` called by a dependency stop `Serve` ([BORGO_E9067](errors.md#borgo_e9067)) until the app names it with `borgo.AllowRegistrations` - a metrics or realtime helper of a third party that registered by itself is the case to look for. `OnPanic`, `FanOut` and `Ready` now panic when called after `Serve`, as `Handle` does: an app that set or cleared one of them while serving (`FanOut(nil)` at shutdown) calls it before `Serve` instead. `NewCounter`, `NewGauge`, `NewGauges` and `NewHistogram` called after `Serve` panic when the caller is not the app's own code: an app that makes a metric the first time a handler needs it does so as before, and a dependency makes its metrics before `Serve`, where they are judged. Clearing a hook with `nil` is recorded like setting it.
- **`packages.lock.json` is format 2; run `borgo packages accept` once.** A lock written by an earlier 2.0 pre-release (`"version": 1`) stops the build with [BORGO_E9012](errors.md#borgo_e9012). The command now prints everything it accepts before writing it - read that list. Apps made by `create-borgo` or moved by `borgo upgrade` get the new format written for them.
- **`packages.lock.json` says more of settings, collections and notes; run `borgo packages accept` once.** `settings` is a list of `{ name, type, optional, default }` and `content` a list of `{ name, dir or file, kind, url, site }` where each was a list of names, and `agents` is new: a sha256 of the package's notes as the build copies them into `AGENTS.md`. `go.cronSpecs` is new too: the schedule of each scheduled job of a package, as written. So an update of a package that changes a default, reads a collection from another folder, gives it other addresses or writes its notes again stops the build ([BORGO_E9012](errors.md#borgo_e9012)) where it passed. A format 2 lock written by an earlier 2.0 pre-release is compared, and shows each of these lines as a difference once. The default of a setting is now text of the lock, and one that holds a character that is not shown as it is - a tab, a no-break space - is refused ([BORGO_E9023](errors.md#borgo_e9023)). A package's notes may be 8192 characters, the number the build always held; the guide said 4000. The notes are read by every build, where they were read only in an app with an `AGENTS.md`: an `agents` that names a file that is not there, or is not the package's, stops the build in every app ([BORGO_E9008](errors.md#borgo_e9008)).
- **Stricter records.** A bundler plugin's `name` is lower-case letters, digits and `-`, and its `kinds` may not be ones bun compiles by itself (`.yaml`, `.toml`, `.txt`, `.md`, `.html`, `.wasm` and the like). An admin `label` or `role` and a dev panel's `title` hold no control, bidirectional or zero-width character, and no space but the plain one: a no-break space, a variation selector after an emoji (`U+FE0F`) and the other characters Unicode says are shown as nothing are refused with the rest ([BORGO_E9023](errors.md#borgo_e9023)). `packages.lock.json` holds no empty line and no run of more than 80 spaces outside a string ([BORGO_E9012](errors.md#borgo_e9012)); the file `borgo packages accept` writes has neither. `constructor` and `prototype` are reserved package names, in TypeScript and in Go. `defineOwnPackage` (never public) is removed.
- **`borgo.AllowRegistrations("github.com/acme")` panics**: on github.com, gitlab.com, bitbucket.org, codeberg.org, gitea.com and git.sr.ht an allowance names the repository, `github.com/acme/health`. An app whose module is named `something.test` is no longer taken for a test binary, and is held to the generated list of its mounts like any other.
- **A package's root is narrower, and the lock names the package at it.** A root that is one of the app's own folders (`pages`, `islands`, `lib`, `content`, `public`, `api`, `.borgo`, `dist`...) or inside one is refused, and under `node_modules` a root is exactly `name` or `@scope/name` ([BORGO_E9022](errors.md#borgo_e9022)): a record written in a package's `dist/` names the top with `new URL("..", import.meta.url)`. `packages.lock.json` gains `rootPackage`, the name in the `package.json` at the root; the server's start is held to that name and no longer to the path, so an image with a copied `node_modules` starts.
- **A package's migrations at run time are held to the build's hash, before they run.** `api/borgo.gen.go` carries `MigrationsHash` for each package that migrates; `borgo.PackageMigrations()` hands it to the migrator, which compares it with the bytes it read from `m.Migrations` before sending anything ([BORGO_E9077](errors.md#borgo_e9077)) - under `./app migrate up` too - and `Serve` compares once more. A generated file written before this, or one that does not name a package that hands over migrations, is refused the same way: build again. `migrate.Source` has a third field, `Digest`; a `Source` written by hand leaves it empty and is not held.
- **A package's migration file is held to a grammar of its own, and defines tables and indexes only.** This does not concern an app of 1.x, which had no packages, nor the app's own migrations, which are unchanged. For a package written against an earlier build of 2.0, the file is taken only when all of it is of the [grammar](packages.md#migrations), and what that leaves out is more than before ([BORGO_E9076](errors.md#borgo_e9076) gives the file, the line and what stands there):
  - **No `INSERT`, `UPDATE` or `DELETE`**, on the package's own tables either. A seed or a backfill moves to the package's Go code, run with the handle the app gave it (from its `Mount`, a job or a command).
  - **No foreign key to a table of the app's** ([BORGO_E9050](errors.md#borgo_e9050)); keep the id in a plain column. A key between two tables of the package stays.
  - **Names are bare and carry the prefix**: tables, indexes and named constraints (`constraint analytics_views_pk primary key (...)`). A table name in quotes is refused; a column may be quoted (`"order"`).
  - **One action in an `ALTER TABLE`, one name in a `DROP`**, no `CASCADE`, no `ALTER INDEX`, no `IF EXISTS` on `ALTER TABLE`.
  - **A file alters, indexes, references and drops only what the package's files created**, read in their order ([BORGO_E9050](errors.md#borgo_e9050)): a first file that begins with `ALTER TABLE` or `DROP TABLE` on a table the package never created is refused, whatever the table's name begins with, and so is a statement on a table the package dropped or renamed earlier. **No `IF NOT EXISTS`** on `CREATE TABLE` and `CREATE INDEX`: write the plain `CREATE`. The lock's `tables` now lists the name a table is renamed to as well.
  - **Comments are `--` to the end of the line.** No `/* */`, no `$tag$` quote, no `E'...'`, no backslash, and plain ASCII everywhere - in strings and comments too.
  - **Types and functions are closed lists**: `timestamp(3)` and `character varying(80)` become `timestamp` and `varchar(80)`; `replace`, `min`, `max`, `cast`, `date_trunc` and `printf` are no longer callable, and `now`/`gen_random_uuid` are Postgres's while `datetime`/`strftime`/`unixepoch` are SQLite's.
  - **No generated column**, no `TEMP` or `UNLOGGED` table, no `USING` or `CONCURRENTLY` on an index, no `-- outside a transaction` first line.

  The files are sent to the database a statement at a time, written out from the tokens that were read. The build reads them with the same grammar, so a file `migrate` would refuse stops `borgo build` ([BORGO_E9075](errors.md#borgo_e9075)). Package names are also reserved more widely than in the first builds of this surface.

What to check after adding a package: the diff of `packages.lock.json`, the block `borgo build` prints for it, and `borgo doctor`, which fails on a package built for another borgo.

**Two kinds of file are refused when they are read**, on either engine and with or without a gate. A migration for Postgres that holds `COPY .. FROM STDIN` ([BORGO_E9080](errors.md#borgo_e9080)): with rows after it, 1.x failed on it with a syntax error at the first row, and without rows it waited for as long as its context lasted; now it is refused up front, with what to write instead - `INSERT` statements, or `COPY .. FROM` a file the server can read. And a migration that ends inside a `/*` comment that is never closed ([BORGO_E9081](errors.md#borgo_e9081)): Postgres refused such a file itself, SQLite ran what stood before the comment; both refuse it now.

**On SQLite a gated migration is sent one statement at a time** and each statement's effect is compared with its kind ([BORGO_E9082](errors.md#borgo_e9082), [what stands behind a gate](migrate.md#what-stands-behind-a-gate)). Only with `Migrator.Gate` or `migrate up --fail-on`, both new in 2.0: an app that sets no gate has its SQLite files sent whole, as in 1.x. One message changed for every app on SQLite: when a migration fails and SQLite then answers the `ROLLBACK` with an error - it had already ended the transaction itself, or the file's text did - the error now carries that answer and says the database may not be as it was; 1.x threw the answer away.

**On Postgres a migration is sent one statement at a time**, where 1.x sent the app's own file in one piece. Each statement is prepared and run alone, so Postgres refuses a piece in which it reads a second command ([BORGO_E9079](errors.md#borgo_e9079)) instead of running a statement the runner's reader did not see. A file that 1.x applied applies as before unless the reader cuts it at another place than Postgres does - then it is refused, and that is the point. Two things differ for a file that is read alike by both: an error names the statement it happened at; and **`standard_conforming_strings` is on while a migration runs**, set by the runner for each file and reset after one that runs outside a transaction - a database that has it off, and files that rely on a backslash escaping a quote in an ordinary `'...'` string, must write those strings as `E'...'`. SQLite files are sent whole, as before.

**Migrations can be checked before they run**, provisional. For an app that asks for nothing, `status` and the gate-less `up` behave as in 1.x, with one change on Postgres in how a file is sent, below. New: `borgo migrate check` reads the pending files and says which statements are destructive, which lock a large table and which the release still running cannot live with, and tries them on a copy of a SQLite database; `migrate.Migrator.Gate` and `migrate up --fail-on` make the runner refuse such a file unless a comment line directly above the statement acknowledges it ([BORGO_E9078](errors.md#borgo_e9078)) - only when set; `borgo migrate backup <file>` writes a SQLite backup and proves it restores. `borgo deploy push` is unchanged and runs none of this. [Checking before a deploy](migrate.md#checking-before-a-deploy) has it all. One thing to know if you wrap `borgo migrate`: it now accepts the subcommands `check` and `backup` where it refused them, and `migrate.Command` answers them where it printed the usage with exit `2`. Two more for a script around it. **`borgo migrate` exits `2` for a misuse and `4` when it could not build or run the app's binary** (no Go, a build that fails), where 1.x exited `1` for both: `1` is now only the app's own answer - `status` with something pending, `up` or `check` refused. And **the reader that refuses a `COMMIT` in a migration reads each engine its own way**: a backslash escapes a quote only in Postgres's `E'...'`, a `$tag$` quotes only on Postgres, a trigger has a body only on SQLite. In 1.x all three were read on both engines, so a SQLite file could hide a `COMMIT` - or any statement - behind `e'\'`, and a Postgres file behind a trigger on a table called `begin`. A file that was written that way is now refused for the `COMMIT` it holds; a file that was not is read as before.

Also new, for an app that mounts a package in Go: `migrate.Migrator.Sources`, and the `package` field of a route in `.borgo/api-routes.json`. `borgo mcp` has a seventh tool, `packages`.
### Assets and content

One thing here changes what an app of 1.7 serves, the first line; the rest are what the limits pages of 1.x said was not there.

- **A `.ttf`, `.otf` or `.woff` of `fonts.ts` is served as a woff2.** 1.x copied the file as it was; 2.0 [writes the same font as a woff2](fonts.md#conversion), a third of the size of a `.ttf`, under a new `/assets/` name ending in `.woff2`, with `format('woff2')` in the stylesheet and `font/woff2` in the preload. The page is drawn as before and nothing has to be edited: the links the build writes name the new file. What can notice is something of yours that names the old one - a `<link rel="preload">` written by hand, a rule of a CDN or a proxy by extension. For those, add `convert: false` to the entry, or to the family, and the file is served as 1.x served it. A file the build cannot write as a woff2 stops the build with [BORGO_E4120](errors.md#borgo_e4120), which names the same setting. `bunx borgo upgrade` lists each such file of `fonts.ts` by line; `bunx borgo upgrade --confirm 2.0/font-conversion` closes it. A `.woff2` is served as it was, byte for byte.
- **A family of several weights or styles has a fallback face for each.** 1.x wrote one `'<Family> Fallback'` face, fitted to the upright nearest 400. 2.0 writes one per weight and style the family declares, under the same name, [each fitted to its own file](fonts.md#the-fallback-face) and drawn in the system face's bold or italic. The stack, the class and the custom property are the ones 1.x wrote, and a family of one face has the rule it had, byte for byte; the stylesheet of a family of several is longer and its hashed name changes. Nothing to edit.
- **[`subset`](fonts.md#cutting-a-font-to-its-characters)** of `defineFont` cuts a file to the characters it names at build, and **[`borgo font add --url`](fonts.md#a-font-from-an-address)** downloads one font file from an `https` address, once, and pins its bytes in `fonts.lock.json`, which every build then checks. `borgo font add Inter --weight 400`, a misspelling of `--weights` that 1.x answered `unknown option`, is now answered with what `--weight` is for; it is refused as before.

- **[A picture from another site](images.md#a-picture-from-another-site)**: `runtime.remote` of `images.ts` lists the sites `/_image` may fetch a picture from, and `<Image src="https://…">` shows one resized. An app that lists none fetches nothing, as before; the message of an `<Image>` given an address of another site now names the setting.

### Realtime

- **`borgo.Keep` gives a topic a numbered history; a subscription with `resume: true` is told at each reconnect whether it recovered what it missed.** Topics that are not kept, and subscriptions that do not ask, are byte for byte as before: no `seq` in the envelope, nothing new in the handshake. `onOpen` is handed `recovered` beside `reconnected`, `false` wherever nothing was replayed. An `SSEHub` is kept with `hub.Keep`. [A topic that can be resumed](realtime.md#a-topic-that-can-be-resumed).
- **The event name `__joined` is the relay's own**, as `__count` always was: it is the relay's word to a subscription that resumes. 1.x relayed an event of that name like any other; 2.0 answers a `borgo.Push` of it with an error and drops one a browser publishes. `bunx borgo upgrade` names each line of the app that writes it (`2.0/realtime-joined`) and edits none: the name is the app's to choose, here and where it is listened for. During a rolling deploy from 1.x a member can still publish the name through an instance not yet upgraded; a 2.0 page does not take it for the relay's word, which carries a mark no publish can, so `recovered` is safe to rely on before the rollout ends.
- **An app that keeps topics makes one more call wherever it revokes.** `borgo.Disconnect` closes the sockets it finds and ends the resume tokens of their sessions, and of nobody else. It does not reach a session with no socket open - the same person on another device. So every handler that stores that somebody may no longer read something ends their tokens: `borgo.ForgetReaders(userID)` in an app that declared a `borgo.ReaderKey`, which is one call and reaches every instance; without a key, `borgo.Forget(topics...)` for the topics it touches, or `borgo.ForgetFor(match)` when the account lost access everywhere. Always, not only when a socket may have been down. An app that keeps nothing changes nothing. [When someone loses access](realtime.md#when-someone-loses-access).
- **`Forget` and `Disconnect` reach one process.** With several instances, set `borgo.FanOutForget` and call `borgo.DeliverForget` from the listener of the bus that already carries the app's events; `ForgetReaders` crosses the bus whole, `ForgetFor` is called in each instance, and a bus that something other than the instances can write to is given `BORGO_REALTIME_BUS_KEY`. [Revocations](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget).
- **A page that changes who is signed in without a reload calls `resubscribe()`** - needed for safety only where `CanSubscribe` does not read borgo's session.

### The typed bridge

Regenerate and commit first: `go tool borgogen` (or `bun run build`) rewrites `.borgo/api-types.d.ts`, and a CI step that diffs it against the committed copy fails until the new one is committed. What changed in it, and what each change asks of an app:

- **Every route says what it refuses with.** An entry of `ApiRoutes` gains `errors: { 404: Refusal; … }`, [the bodies borgogen could read by status](typed-bridge.md#typed-errors-what-a-route-refuses-with), and `ApiError.is(error, route, status)` narrows a caught error to one of them. Nothing to edit: code that reads `.status`, `.message`, `.body`, `json()` and `fields()` off an `ApiError` compiles as it did. `ApiError` gains a public `route`; a subclass of yours that declares its own `route` of another type fails `tsc` with `TS2416`, and the edit is to rename the subclass's field.

- **A route that was `unknown` may now have a type.** borgogen follows [four things it used to stop at](typed-bridge.md#honest-limits): an encoder kept in a variable, a method of another package of the module, a helper that is handed the writer inside a struct, and `borgo.JSON(w, status, any(v))`. A call whose result was cast to a type of your own - `(await api("GET /api/report")) as Report` - compiled against `unknown` whatever `Report` was, and now fails with `TS2352` when `Report` is not what the handler writes. The edit: delete the cast and use the generated type, or correct the hand-written one; the handler was always writing what the error now shows.
- **borgogen says what it could not follow.** Lines beginning `borgogen: note:` are new in the output of `borgo dev` and `bun run build`; they fail nothing. A script that treated any output of borgogen on standard error as a failure should match `borgogen: warning:` or the exit code instead.
- **`//borgo:route` takes attributes after the path.** A word after the path that is not `cross-site`, `limit=`, `by=`, `store=`, `permit=` or `on=` was refused before 2.0 as a malformed pattern and is refused now as an unknown attribute, with the same file and line; no directive that generated in 1.7 reads differently in 2.0. New: [`limit=5/1m`](typed-bridge.md#a-limit-on-the-directive), which replaces `borgo.Handle(pattern, borgo.Limit(…)(h))` where the types of `h` matter. The route mounted by hand keeps working.
- **`check:"…"` tags on a struct given to `BindValid` are enforced by Go and generated for the browser** as [`rules(route)`](typed-bridge.md#rules-written-once-check-tags); a `422` made by them has `codes` beside the `fields` it always had. A struct without them is read as before. The tag's name is the one thing to look for: a form that already carries `check:"…"` for a library of your own now stops borgogen, with [`BORGO_E7015`](errors.md#borgo_e7015) or [`BORGO_E7016`](errors.md#borgo_e7016), the file and the line. Rename that library's tag, or say the same in borgo's words. The parameters of a `//borgo:export` function are held to theirs too, with a `GoError` of `status` 422.
- **The api, the render service and the browser's bundle state [which bridge they were built with](typed-bridge.md#two-builds-that-meet).** Nothing to change for `borgo start` or one container. With the halves in two containers, deploy both from one build: a pair whose api differs is served for a minute and then answers pages `503`. `api()` sends one header more, `X-Borgo-Bridge`; a proxy or a test that lists the headers it lets through needs the name.
- **`ApiError.body` of a `422` is the whole body, up to 1 MB,** where it was the first 2 kB, so that a long form's `fields()` are all there.
- **An argument of a `//borgo:export` function is refused when its text holds a NUL character (U+0000)**, a `GoError` with `status` 400 naming the field, as every bound body has been since 1.5. An export that was handed one on purpose - a key made of two parts, binary in a string - takes it as `[]byte`, which crosses as base64.
- **API routes may be written in TypeScript**, in `api/*.ts`: [routes in TypeScript](typed-bridge.md#routes-in-typescript). Go stays the fast path, and an app that writes none is built and answered as before. An app that writes one has two things to look at. *Its Dockerfile*: the ones `create-borgo` wrote before 2.0 leave `api/` out of the image, and the render service now reads `api/*.ts` from there; take `api|` out of the `case` and add the line `api) mkdir /out/api && cp -r api/. /out/api && find /out/api -name '.*' -prune -exec rm -rf {} + && find /out/api -name '*.go' -delete && find /out/api -type d -empty -delete ;; \` above it, as the templates have it now. Without it the render service does not start: it cannot find `../api/notes`. *Code of the browser that imports another file of `api/`*, a `.json` too: it stops the build from then on ([`BORGO_E4159`](errors.md#borgo_e4159)); move that file to `lib/`.
- **A promise rejected with nobody waiting no longer ends `borgo start`.** `void mail.send(...)` in a loader or an action, and the mail refused: in 1.x the render process ended with exit code 1, and the site with it. It is now logged once, told to `onServerError`, and the process goes on, with one render process or several; past 20 at once, one in ten seconds is told, and the log says how many were not. An uncaught exception still ends it, and so does a rejection while the app starts. What to check: code that rejects on purpose to be restarted, such as a database connection lost after the start; call `process.exit(1)` there.
- **New, with nothing to change:** [`borgo openapi`](typed-bridge.md#an-openapi-document-borgo-openapi), and [`borgo.Page`, `borgo.Cursor` and `borgo.Paging`](typed-bridge.md#a-list-a-page-at-a-time-borgopage) with `pages()` on the TypeScript side. An `api` package that declares its own type named `Page` or `Cursor` is untouched: the generator's special reading is of `borgo.Page` and `borgo.Cursor` alone.

`.borgo/api-routes.json` gains `file`, `line`, `errors`, `limit`, `rules` and `notes` per route, and `bridge` beside them. They are additions, so `version` stays `1` and a reader written for 1.5 reads the file as before.

## 1.7

New, and off unless asked for: [several render processes](deploy.md#more-than-one-core-for-the-pages) behind one front, and the configs of [Fly and Cloud Run](deploy.md#switched-off-when-idle-fly-cloud-run) from `borgo deploy init`.

### The floor moves to Bun 1.5.0

`borgo-framework` and `create-borgo` declare `engines.bun` `>=1.5.0`, and the CI runs exactly that version. Go and React stay where they were.

An app that runs 1.6 on Bun 1.5 has one reason to upgrade soon. The build refuses an entry of `client/` that reaches `api/`, a page or `middleware.ts`; on Bun 1.5 it no longer saw what a plugin's *virtual* module imports, so a compiled `.vue` or `.svelte` file that imported server code could put it in the browser's bundle without a word. Plugins that load the file under its own path were not affected, nor was any app on Bun 1.4.

What Bun 1.5 changes for an app's own code, beside borgo's:

- **A top-level `await` that nothing can settle ends the program** with exit code 13, where it used to wait. An `env.ts` or an `i18n.ts` that does this is named in the error at once.
- **In a `Bun.build` of your own**, the default is a production build, and `onResolve` with `namespace: "file"` no longer sees the imports of virtual modules.
- **In `bun test`**, `.resolves` and `.rejects` need an `await`.

[Bun's own list](https://bun.com/blog/bun-v1.5#upgrading-to-1-5) has the rest.

What to do: `bun upgrade`, or in an image `oven/bun:1.5` and `oven/bun:1.5-slim` in place of the `1.4` tags of your `Dockerfile`: a file scaffolded earlier names them, and `borgo` does not rewrite it. `bunx borgo doctor` says which bun runs the app.

### An alias of a plugin that leads to server code

In `client.config.ts`, a plugin whose `onResolve` answers a name of its own - `@server/x`, say - with a file of `api/`, of `pages/` or with `middleware.ts` got it into the bundle of `client/`, on any Bun. The build now reads the bundler's record of what it took in and refuses it, with the import that led there. An app this stops was sending that file to every browser: if it held a secret, change the secret.

### What a page keeps for the server

Three ways a page's server code could reach the browser are closed, all of them older than this release:

- **`env.ts` shipped whole** - names and defaults of the server's variables, never the values set in the environment - when the build ran in a directory spelled differently from its real path: `c:\app` for `C:\app`, or a link. If a default in your `env.ts` is a secret, change it.
- **A page with `node_modules` in its path**, or in the path of the app itself, kept its loader and what it imports.
- **`export const { loader, action } = make()`** was left in the bundle, and the build now refuses it: write each export on its own. A call at the top of a page that only its loader reads still goes to the browser, as it must, and the build now says so.

### Names that are part text and part param

A page called `[id].json.tsx` or `u-[id].tsx` was routed as something else, and the build now says it. In `redirects.ts`, `from: "/img/[name].png"` redirected every address under `/img/` and is refused.

### .env.production

`borgo build`, `start`, `export` and `mirror`, run with no `NODE_ENV`, took their values from `.env.development`, or from `.env` over `.env.production`: Bun reads the files before borgo starts, and takes no `NODE_ENV` for development. They now read what production reads. Check that `.env.production` has all it needs, if the app has one of the two files; a value the shell sets still wins. With `NODE_ENV=production` in the shell, as in the Dockerfile borgo writes, nothing changes.

### borgo export

A `public/admin/index.html` no longer takes the place of the page `/admin`, nor `public/index.html` that of the home page: the server answers both with the page, and the export now does too, and names the file it leaves out.

With `trailingSlash = "always"` the exported sitemap listed the home page alone, and now lists every page exported. On Windows and macOS an export of two addresses that differ only by case, `/tags/About` and `/tags/about`, is refused: one file held both.

### revalidate() and forms

- **`revalidate()` with no server to answer leaves the page on screen.** It handed the address to the browser, which showed its own error page, or loaded the page again on a `502`: either way what was typed in a form was lost. The same goes for `503` and `504`. A `500` still loads the page whole.
- **A form sent from a tab opened before a deploy** no longer hands the new build's data to the old build's page. The page is loaded again; when the action answered with something, such as a form's errors, the answer is shown on the page as it was.

### Cached pages, and the limit of renders

- **A page that answers `5xx` keeps its last good copy**, and is asked again after 5 seconds. The copy was dropped, and the page left uncached for its whole window; one with `revalidate = "manual"` until somebody invalidated it.
- **A page rendering while it is invalidated is not shared with a CDN or a mirror.** Its purge had left already, so they could keep the page from before it for the whole window.
- **Links to a page with `cacheQuery`** are client navigations like the others: its props came back as a document, and every link to it loaded the page whole.
- **A form up to 64 KiB is received before its render starts**, and one that stalls is answered `408`. The larger bodies one client is still sending hold at most a quarter of `BORGO_MAX_RENDERS`; the next waits a second, then gets `429`. Behind a proxy that `BORGO_TRUSTED_PROXIES` does not name all visitors share that quarter: name the proxy.
- **A request to upgrade counts towards `BORGO_MAX_RENDERS`** until it is answered. `/ws` is not one of these.
- **Purges and spans of the last requests are sent** while the process stops. A CDN that does not answer can hold the exit until `BORGO_SHUTDOWN_TIMEOUT`, and the last batch of spans has 5 seconds after the last request: leave room for both in the supervisor's own timeout.

### Sessions, sign-in and websockets

- **`RenewSession` writes nothing on a request `WithSession` answered for.** A request with a token, from a browser with an old cookie, had the token's identity written into that browser's cookie.
- **`BORGO_WS_HANDSHAKES_PER_SESSION` counts each session**, as documented, and not all of a principal's together: one person's devices no longer use up each other's allowance.
- **oidc**: a redirect of the provider from https to http is refused, unless `Provider.HTTP` has a `CheckRedirect` of its own.
- **saml**: the 90 seconds allowed for clocks that differ hold at the end of an answer too, and not only at its start.

### cron and jobs

- **A database away as a time comes no longer loses that time**: the claim is asked again for up to a minute, or until the next time. One given up is counted in `borgo_cron_skipped_total{reason="missed"}`, by each instance that gave it up.
- **A clock set back no longer stops a job for as long as it was wrong.** Up to a minute nothing changes. Past it the schedule goes on from the new time, and times that ran on the wrong clock run again as they come: a job that must not repeat a run keys it on `cron.Scheduled`. In the `Store`, a time more than ten minutes ahead of the database's clock is taken for a wrong clock's, so keep the instances' clocks closer than that.
- **Under `Queue`, a time that waits for another instance's run** is left to the others when its instance stops.
- **A panic in a `Queue`'s `Open`** is that job's failed attempt, and no longer the end of the process.

### Pictures

A GIF whose first frame covers a part of the canvas was stretched over all of it. The sizes `/_image` already made stay as they are until its cache is emptied or the file changes.

### llms.ts

`details` with a heading written as a line of text over `===` or `---` is refused, as one with `#` was. A blank line before the `---` makes it a rule.

### Types of values that write themselves

borgogen knows `MarshalJSONTo`, `UnmarshalJSONFrom` and `AppendText`, which `encoding/json` calls since Go 1.27. A type with one of the first two is now `unknown` in TypeScript, and one with the last is `string`: a type error after `borgo build` shows where the old type was not what is sent.

### What .borgo/api-routes.json says of a route

- **`session` is what a request without one meets.** A route that calls a function of yours which only looks the user up, `currentUser(r) (User, bool)`, and answers a guest too was written `required`, and is now `optional`; registered with `borgo.HandleCrossSite` it stopped the build, and no longer does. One that refuses in the `else` of `if ok`, behind another condition - `id == "" || !ok` - or by calling `borgo.Authed(h)(w, r)` was written `optional` or `none`, and is now `required`.
- **`status` and `response`** no longer count a branch the constants handed to a helper rule out, nor a deferred write as if it came first. A route whose success is in a shape borgogen does not read is `unknown`, where it was typed as the body of its own refusal: a type error after `borgo build` shows where the old type was used.

What to check: an app that builds its OpenAPI document or its own access rules from the file, by comparing it before and after.

### Images without sharp

An app with an `images/` folder and no `sharp` had a warning and no sizes. The build now makes them [with Bun](images.md#the-encoder), in WebP and the image's own kind, and an import of one works. An app that has sharp builds what it built before.

What to check, only in an app without sharp: `ls images/`. If the folder is not for the site, move it: its images are now written under `/assets/`, at names that carry a hash of their content.

## 1.6

No signature changed and nothing is deprecated: an app on 1.5 upgrades without touching its code. What an app or a deployment can notice is below.

What an action or a handler reads:

- **A line break in a form reaches the action as `\r\n`, with JavaScript as without.** A `method="post"` form that borgo sends itself, in the default urlencoded encoding, posted a textarea's line breaks as `\n`; the same form without JavaScript, or with `enctype="multipart/form-data"`, posted `\r\n`, as browsers do. It is now `\r\n` in every case. An action that splits text on `"\n"`, counts its characters or compares it with a stored copy reads both: `text.split(/\r\n|\n/)`, or `text.replaceAll("\r\n", "\n")` before storing it. `field.text({ max })` counts a line break as one character either way.
- **`Uploads.Receive` refuses a NUL character in a text field**, `400` naming the field through `BindError`, and keeps none of the form's files. `Bind` and `BindMultipart` have since 1.5.0.

What a client is answered, and what is counted:

- **A store that fails during `Uploads.Receive` is a `500`.** `BindError` answered it `400` with the store's own words, a bucket's address among them; the words are in the log now.
- **`/_image` answers `503` with `Retry-After` when the store does not answer**, where it was a `404` or a `500`. A picture that is not there is a `404` as before.
- **Requests cut short are counted.** A response that ended in `http.ErrAbortHandler` - a client gone half way, an upstream that broke - was missing from the access log, `/metrics` and the traces, and is in them with the status it had begun with: a rate drawn from them may rise a little. A `103` no longer stands for the status of the answer after it.
- **A private proxy that `BORGO_TRUSTED_PROXIES` does not name is counted and said once in the log with the variable set too**, where only an unset one was. `BORGO_TRUSTED_PROXIES=none` stays silent.

What the build writes:

- **The Go binary has no debugger information.** `borgo build` and `borgo export` link with `-ldflags=-s`: it is about a third smaller (examples/tasks: 42.9 MB to 29.3 MB) and links faster. Panics name functions, files and lines as before, and profiles still work; the symbol table and the DWARF a debugger such as delve reads are gone. `borgo dev` still builds with both; `GOFLAGS=-ldflags=` keeps them in a production build, and an app whose `GOFLAGS` already names `-ldflags` builds as it did.
- **A production build no longer writes `public/sw.js`.** The copy with its `BUILD` line stamped is `.borgo/public/sw.js`, and that is what `/sw.js` answers under `borgo start`, in an export, behind a mirror and in an image: nothing to do. The stamp an earlier build left in a committed `public/sw.js` is harmless. A server of your own that serves `public/` from the disk in front of borgo takes `sw.js` from `.borgo/public/`, or its worker is never replaced; the configurations of `borgo deploy init` proxy it.
- **`pwa.ts` at the root of the app is a file borgo reads**, when `definePwa` is in it, and it must then export `pwa`; one without it is the app's own and is left alone. An app that keeps its `public/manifest.webmanifest` changes nothing. One that moves to [`pwa.ts`](pwa.md) deletes that file and the `<link rel="manifest">` of `index.html`, and keeps its `id`, so that the apps already installed stay the same app. `borgo pwa init` writes `pwa.ts` in place of the manifest, except in an app that has one.

What borgogen writes:

- **A refusal written through a helper leaves the route's type.** `fail(w, http.StatusNotFound, "no such task")`, where `fail` calls `borgo.JSON(w, status, ...)`, no longer adds its body to the route's response, as a constant status in `borgo.JSON` itself never did. The type only gets narrower, and the interface is still declared. Code that asserted the refusal on the answer (`data as Refusal`) may stop compiling: it read a body the client never returned. Catch the `ApiError` instead.
- **The statuses in `.borgo/api-routes.json` are the ones the route answers.** A body written after `w.WriteHeader(403)` is no longer a `200`, and borgo's own handlers called from yours are recorded.
- **Its warnings are shown.** `borgo build` and `borgo dev` threw them away when the types were written all the same: a pattern registered twice, a directive attached to nothing.

An app scaffolded earlier can take one thing by hand: the generated Dockerfiles leave `sass-embedded` out of the image, 54 MB less. It is the last lines of the `RUN mkdir /out` step of [a new one](../packages/create-borgo/templates/base/Dockerfile).

## 1.5.0

Security fixes from an attack round on piazza, a chat built on borgo: [the security matrix](design/security-tests.md#9-found-in-the-attack-round-of-150) has each property and the test that holds it. **Check one thing before upgrading: where your reverse proxy runs.** If it is in another container, or on the host in front of the app's container, or on another machine, it is no longer believed unless `BORGO_TRUSTED_PROXIES` names it. The rest needs no change; what an app can notice is below, each with the variable that moves it.

- **`X-Forwarded-For` is believed from loopback alone when `BORGO_TRUSTED_PROXIES` is unset.** Before, unset also believed every private address - `10/8`, `172.16/12`, `192.168/16`, `fc00::/7` - and a private address is not always a proxy: Docker Desktop, rootless Docker, Podman, and docker-proxy carrying IPv6 onto an IPv4 bridge hand every visitor over from the bridge's gateway, so each visitor wrote the address the sign-in limit, `borgo.Limit` and the per-client limits counted them by - unlimited password guesses with a header. A proxy on the same machine as the app (`borgo start`, systemd) is on loopback and needs nothing. A proxy that reaches the app over a private network - Caddy on the host in front of a container, Caddy in the same compose file, a load balancer on the LAN - needs its address or network named: `BORGO_TRUSTED_PROXIES=172.16.0.0/12` covers docker's default networks, and `BORGO_TRUSTED_PROXIES=private` is the old rule in one word. Unnamed, every visitor is counted as the proxy - one sign-in limit for everybody - and the scheme it forwards is not believed, so behind TLS every websocket is refused as cross-origin. The boot banner says the default changed while the variable is unset, and the first request a private address forwards is said in the log, once, and counted in `borgo_untrusted_forwarded_requests_total`. `borgo deploy init compose` writes the line, commented. See [reverse proxy](deploy.md#reverse-proxy).
- **One client address holds 1000 event streams and websockets**, where it held 200: a chat behind an office's one public address holds a socket per tab. `BORGO_MAX_CONNECTIONS_PER_CLIENT` still moves it.
- **Websocket handshakes have a rate**: 1200 a minute from one client address and 120 a minute from one session; the next is answered `429` with `Retry-After`, before any topic is asked of `CanSubscribe`, and `subscribe()` redials later as it does after any failed dial. `BORGO_WS_HANDSHAKES_PER_CLIENT` and `BORGO_WS_HANDSHAKES_PER_SESSION` move them, `0` removes either. An app that opens many sockets per page - one `subscribe()` per room of a long list - should check its busiest user: twenty tabs of six subscriptions is 120.
- **A refused `/ws` handshake is a short line in the log, once in a while.** The topic it quotes is cut at 64 characters and the line at 300; one client address gets one line in ten seconds and the process ten a second; the rest are counted in `borgo_ws_refusals_unlogged_total`. A log filter that counted refusals by their lines counts that metric instead. The `400` a malformed handshake is answered with quotes the topic cut the same way.
- **A NUL character (U+0000) in text is refused at binding.** `borgo.Bind`, `BindMax`, `BindValid` and `BindMultipart` answer it `400` through `BindError`, naming the field - `field "title" contains a NUL character (U+0000), which no text field accepts` - and a text field of `defineForm` refuses it with its `pattern` message. Binary in a JSON body goes in a `[]byte` (base64) or a `json.RawMessage`, which are not looked at. An app that stored such text never could on Postgres; one on SQLite that did - a client that sent it on purpose - gets a `400` now.
- **The csrf token a page carries is masked**, a different string in every response, against BREACH; the check accepts it and the token as it is, so pages open across the upgrade keep working. A test that read `__borgo_csrf` from a page and compared it with the `borgo_csrf` cookie fails: post it back instead, or compare after unmasking (`"m"` + hex pad + hex token XOR pad). [BREACH](security.md#breach-the-token-in-a-compressed-page).

New, and off unless used:

- **`Auth.OnLogout`** ends a session the app keeps on the server, before `LogoutHandler` clears the cookie: a borgo session is a signed cookie the server keeps no copy of, and a sign-out without it ends the session in that browser alone. [Ending a session on the server](auth-and-sessions.md#ending-a-session-on-the-server-onlogout).
- **`borgo.PoolConn`** takes a connection of a `database/sql` pool waiting at most so long, and `ErrPoolBusy` past it: a route that holds the pool no longer stops every other route with no end. [A pool that runs dry](database.md#a-pool-that-runs-dry).

From the frictions an app on borgo recorded:

- **`cron.NewStore(nil, …)` panics** where it is called. It used to keep the nil, and `Serve` refused to start with "a Store with no database": a job given a store in `init()`, before `main` opened the pool, as [the cron docs](cron.md#one-run-across-every-instance) used to show. Register such a job from `main`, after the pool is open and before `borgo.Serve`.
- **borgogen writes `.borgo/api-routes.json`** beside `api-types.d.ts`: each route's query parameters, success statuses and whether it needs a session ([what each route reads and answers](typed-bridge.md#what-each-route-reads-and-answers-api-routesjson)). `api-types.d.ts` is unchanged. A `.gitignore` that lists `.borgo/` files one by one, rather than `.borgo/*` as the templates do, gains a file to ignore.
- **`oidc.ErrToken` reads "the token is not believed"**, where it said "the id token", since it now refuses logout tokens too. `errors.Is` is unchanged; a test that compared the message needs the new one.
- **Added, nothing to do**: `borgo.LogContext(ctx)`; `Uploads.Prefix`, `SaveAs`, `SaveContext` and `SaveReaderContext`, and keys with a suffix (`<key>.640`) taken by `Serve`, `ServePreview`, `SignedURL` and `Remove`; in `oidc`, `Flow.Then` and `Finish` for a second step after the provider, back-channel logout (`Provider.VerifyLogout`, `Flow.BackChannel`, `Claims.SessionID`, `Provider.BackChannelLogout`), and the provider's tokens (`Claims.Tokens`, `Provider.Refresh`).

## 1.4.2

A patch of security fixes, from an attack round on the live 1.4 sites: [the security matrix](design/security-tests.md#8-found-in-the-attack-round-of-142) has each property and the test that holds it. Upgrade if an app's forms use `field.number()`: one request could hold its render service for minutes. Nothing else needs a change to upgrade; what an app can notice is below, each with the variable that moves it.

- **Go 1.27.5 is the floor.** Built with 1.27.4, an app reaches six denials of service of the standard library that 1.27.5 fixes - in `mime/multipart`, which `Bind` and uploads read, `encoding/json`, IDNA, and `httputil.ReverseProxy`, which the front uses toward the render service. Install Go 1.27.5 or newer; `go get github.com/LuigiDavideMicca/borgo@latest && go mod tidy` raises your `go.mod`, and a `golang:1.27` image pulled before December needs `docker build --pull`.
- **A number field of a form reads at most 256 characters**, with a pattern that has one way to match: a megabyte of digits with a letter at its end held the render service for minutes. A number longer than that is refused as not a number, which no `<input type="number">` sends.
- **A slow client is cut.** A body's read deadline moves for a KiB of progress, where any byte moved it: an upload that keeps arriving is never cut, and a body that trickles less than a KiB in `BORGO_READ_TIMEOUT` (60 s) is, as a silent one always was.
- **One client address has 64 requests with a body in flight**, on every port; the next is answered `429` with `Retry-After: 1` before its body is read. `BORGO_MAX_BODIES_PER_CLIENT` moves the number, `0` removes it. Behind a proxy that `BORGO_TRUSTED_PROXIES` does not name, every visitor is the proxy's address: name the proxy.
- **`BORGO_MAX_INFLIGHT` is 1024 when unset**, where unset meant no limit: past it an api request is answered `503` at once. `0` is no limit as before. With any limit set, api requests used to be counted under `/api/*` on `/metrics`; they are counted under their pattern again.
- **An unset `SESSION_SECURE` follows `BORGO_ORIGIN`**: when the origin is `https://…` and the app is not under `borgo dev`, the session and csrf cookies are `Secure` and every response carries `Strict-Transport-Security`, as `SESSION_SECURE=1` does. An app served over https that never set it gets the cookies it should have had; one that must not - an https origin reached over plain http on purpose - sets `SESSION_SECURE=0`.
- **The page cache's directory is the owner's alone** - `0700`, its copies `0600` - and one an earlier release left open is closed at boot, said once in the log. A process of another user that read `BORGO_CACHE_DIR` cannot.
- **`borgo deploy init caddy` writes timeouts**: `read_header 10s` and `idle 2m`, in a global block at the top of the file. A Caddyfile written by an earlier release has none; add the block ([reverse proxy](deploy.md#reverse-proxy)).

Two documents changed with the fixes: the [Umami counter recipe](recipes.md) drops the `Access-Control-Allow-Origin: *` Umami sends and adds `nosniff` - a Caddyfile made from it gains three lines - and [`BindMultipartMax`](api-reference.md) says what no cap means on a public route.

## 1.4.1

A patch: fixes, the completions of 1.4's own features that the first sites built on it asked for, and the bounds a hardening audit of those sites found missing. Nothing to do to upgrade, and no API changes meaning. What an app can notice is below - first the bounds, which are on by default, each with the variable that moves it - then what is new and off unless used.

**The bounds, on by default.** Each was found by asking a live 1.4 site for what no page of it has; [security](security.md#request-limits-and-timeouts) has the reasoning.

- **An address longer than 8 KiB is answered `414`**, path and query together, before anything else reads the request. `BORGO_MAX_URL` moves the limit; `0` removes it. An app that puts kilobytes of state in a query string - a long filter, a signed blob - should check its longest.
- **The render service is asked for 64 requests at once.** One more waits up to a second, and past that a page request is answered `503` with `Retry-After: 1`, as an api request past `BORGO_MAX_INFLIGHT` is. Cached pages, files and the api are served meanwhile. An app whose pages are slow by design - each waits seconds on something - and that serves more than 64 of them at once sets `BORGO_MAX_RENDERS` higher, or `0` for no limit as before.
- **The page cache holds 64 MiB**, beside its 512 copies, and **a page keeps 16 copies of its queries**: `/news?page=1` to `?page=16` are cached as before, and the seventeenth takes the place of the one longest unread - where it used to take the place of any page. A cached list with more pages than that says which names it reads, `export const cacheQuery = ["page"]`, and is bounded by the cache alone; [cached pages](pages-and-routing.md#the-query-of-a-cached-page). `BORGO_CACHE_BYTES` moves the bytes, and `0` counts none. A [mirror](mirror.md) follows the same two rules for its own copies.
- **One client address holds 200 event streams and websockets**, together; the next is answered `429`. `BORGO_MAX_CONNECTIONS_PER_CLIENT` moves the number, and `0` removes it. Behind a proxy that `BORGO_TRUSTED_PROXIES` does not name, every visitor is the proxy's address, and the 200 are everybody's together: name the proxy. A site in that state is told - one line in the log, the first time a public address is seen forwarding for several clients, and `borgo_untrusted_forwarded_requests_total` on `/metrics` - since the same has always been true of its sign-in limit and of `borgo.Limit`.
- **`/metrics`, `/healthz` and `/readyz` answer on exactly those addresses.** `/healthz/` is now an address like any other - redirected to `/healthz` - where it was the monitor. A probe written with a trailing slash follows the redirect or loses it: write the address as it is.
- **A source map under `public/` is not served in production** - `.js.map`, `.mjs.map`, `.css.map`. The build never put its own there; one copied in by hand answered `200`.
- **In an app with `api/middleware.go`, a file of `public/` is served under the name it has on disk**, on a disk that folds case too. `/Logo.PNG` for `public/logo.png` is a 404 there, where a Mac or a Windows server answered it - and answered a guarded file past its `Matcher` the same way.
- **A file of `/assets/` that the build did not write is a plain `404`** from the front, not the app's 404 page.
- **`/_theme` answers `405` to a `GET`**, as [theme.md](theme.md#the-form-post) said; it went on to the router.
- **Lines of the log changed.** The page cache's notes name the route - `https://example.com/posts/:slug (asked as /posts/hello): declares revalidate but …` - and never the query; they are said once per route. `render service did not answer` is one line a second with a count. A filter that matched the old lines by an address with its query matches nothing now.
- **Four more names are dropped from a client's request at the door**: `X-Borgo-Internal`, `X-Borgo-Session`, `X-Borgo-Locals` and `X-Borgo-Shared`, which `api/middleware.go` and a handler could read as the client sent them - nothing of borgo believed them - and `X-Real-IP` from a peer that is no trusted proxy no longer reaches a loader.

With `BORGO_RENDER_DOWN_EXIT=90s`, off unless set, the front exits when the render service has stayed down that long, so that a restart policy starts both again: a container that is only "unhealthy" is never restarted by Docker.

The other things an app can notice:

- **`borgo check` reports a link to a section that is not there**, as a `fragment` warning: `/docs/start#install` where the page has no element with the id `install`. A warning fails a run under `--strict`, so a CI that was green may name links it never looked at; they are broken links, and the fix is theirs - `--fragments=off` is there for the run that cannot wait, and `--fragments=error` for the one that wants them refused without `--strict`. [borgo check](testing.md#the-whole-site-borgo-check).
- **An `icon`, `apple-touch-icon` or `manifest` link of a page's `head` is written.** 1.4 dropped it, though [sites.md](sites.md) said a site's favicon belongs there. A head that names one, as a path of the site, now replaces `index.html`'s links of the same `rel` in that document. An app whose `head` carried such a link all along gets it honoured: check that it is the one you want. [The page head](pages-and-routing.md#the-page-head).
- **A fenced block of Markdown with a `key=value` in its info string** - ` ```tsx fw=react ` - carries it on its `<pre>`, `data-fw="react"`. The html of such an entry of [`content.ts`](content.md#code) changes by that attribute; a fence with a language and a title alone is written as before.
- **The access log names `/metrics`, `/healthz`, `/readyz`, `/_vitals` and `/ws` by their own names.** In an app with a parameter at the root - `pages/[slug].tsx` - 1.4 wrote them as `path=/[slug]`, the page that would have matched. A query that counted that page by `path` loses the monitor's requests from its count, which is the count it wanted.
- **A compose file is YAML first.** The templates and `site/deploy` now write every `${VAR:?message}` inside double quotes: unquoted, a message with `: ` in it is a mapping inside a value and `docker compose` refuses the file. A compose file made from an older template parses as it did - its messages have no colon - but quote the line before you edit the message. [Deploy](deploy.md).

What is new, each where it is documented:

- [`borgo check`](testing.md#the-whole-site-borgo-check): `--ignore <path>` for an address the reverse proxy answers and the app does not, such as a counter at `/_u/`; `--site <id>`, `--host <name>` and `--all-sites` for the sites of one process, without `BORGO_SITE` and a restart.
- [`content.ts`](content.md): a collection of one `file`; `split`, one file as an entry per heading; `site`, a collection of one site of `sites.ts`, so that two sites may each have a `/docs/getting-started`; `externalLinks`, the `rel` and `target` of a link to another site; `code`, the html of a fenced block; `kind: "data"`, a [collection of JSON, YAML and TOML files](content.md#data-json-yaml-and-toml) as entries, with `items` for a file that is a list; and `references`, fields that name entries of another collection, checked at build. A Windows checkout's `\r\n` never reaches an entry - it did not in 1.4 either, and a test now holds it there.
- [`client.config.ts`](client-entries.md#one-module-for-the-islands-and-the-entries-shared): `shared`, the packages and the modules of the app the islands and the entries of `client/` load as one module; and [`islands: true`](client-entries.md#a-component-of-another-framework-in-an-island-islands), which compiles what an island imports - a `.svelte` or `.vue` component - with the plugins of the file.
- [`theme.ts`](theme.md#a-choice-kept-before-themets-and-other-tabs): `migrateFrom`, a choice an older toggle kept in `localStorage` carried into the cookie once, and `sync`, a choice repainting the visitor's other tabs.
- [`llms.ts`](sitemaps-and-feeds.md#llmstxt): `title`, `summary` and `details` may be async functions, as `sections` could.
- [`pages/_404.tsx`](pages-and-routing.md#a-404-page-kept-for-everybody) may export `revalidate`: the front then keeps one copy of the 404 page and answers every address no route claims with it, without a render. A `_404.tsx` that already exported `revalidate` - it did nothing - is kept from 1.4.1 on: check that it shows no address and no visitor.

## 1.4

A minor under the [stability policy](api-stability.md). What it adds is stable, and changes nothing for an app that does not use it; and what earlier minors shipped as provisional is stable from 1.4 on ([below](#everything-provisional-is-stable)). What an upgrade can notice is below: first what any app can see, then the files and exports borgo reads from 1.4 on, then what a deployment turns on, then the packages and commands it adds.

### Everything provisional is stable

Nothing is provisional in 1.4. Every API, convention, command and variable that 1.0, 1.1, 1.2, 1.3 or 1.4 itself marked provisional is stable from this release, under the [stability policy](api-stability.md): its name, its shape and its meaning hold through 1.x, and a change to one is a deprecation, not a migration note. Nothing changes at run time; what changes is the promise. They are:

- **Go**: `Ready`, `RequestID`, `Log`, `OnPanic`, `NewCounter` and `Counter`; `Error`, `BindValid`, `Invalid` and `OrNil`; `(*Uploads).ServePreview`, `SaveReader` and `ErrUploadTooLarge`; `RenewSession` and `WithSession`; package `borgotest`; `Auth.Principal`, `Auth.Rehash`, `Auth.OnEvent`, `AuthEvent`, `AuthEventKind` and `Rehasher`; `ClientIP`, `Limit` and `ByClient`; `Country`, `SetLanguage` and `Language`; `ErrTooManyStreams`; `Disconnect`, `OnPublish`, `PublishStamp`, `Subscribers`, `FanOut` and `Deliver`; `Purge`, `OnPurge` and `SendPurge`; and package `jobs` whole - `Schema` and the `borgo_jobs` table, `New`, `Queue` and its methods, `Kind`, `Job`, `Executor`, `ErrUnknownKind`, `Permanent`, `IsPermanent`, `Backoff`, `Count`, `Dead` and `Scrub`. Its tables, `borgo_jobs` on Postgres and SQLite, change only in a major.
- **TypeScript**: `navigate`, `revalidate`, `useHydrated`, `notFound`, the browser's `api` and `ApiError.fields()`; `LoaderContext`'s `once`, typed `params`, `lang`, `t`, `country` and `theme`, and `PageMiddlewareContext`'s `country`; a page's `languages` export; `defineI18n`, `useLanguage`, `useT` and the types `I18n`, `I18nConfig`, `Pathnames`, `Translate`, `Messages`, `TranslationValues`, `RichValues`; `defineRedirects`, `defineHosts` and `Redirect`, `RedirectStatus`, `Hosts`, `HostRedirect`, `TrailingSlash`; `defineCsp`, `Csp` and `CspDirective`; `defineFont` and its types; `defineSitemap`, `defineRobots`, `defineFeeds`, `defineLlms` and their types, `indexNow` included; `defineCard` and its types; `defineImages`, `Image` and their types; `defineContent`, `content` and their types; `defineTheme`, `useTheme`, `setTheme`, `ThemeToggle` and their types; `defineClient`, `ClientConfig` and `ClientPlugin`; `onClientError`, `onServerError` and `ErrorBoundary`; `RouteParams`, `HeadContext`, `LayoutModule`, `PageModule` and `LayoutProps`.
- **Files and conventions**: catch-all routes, `[...name]` and `[[...name]]`; `i18n.ts`, `pages/[lang]/`, `messages/<lang>.json` and `localePrefix`; `redirects.ts`, its `hosts` and `trailingSlash`; `fonts.ts`; `images/` and `images.ts`; `sitemap.ts`, `robots.ts`, `feeds.ts` and `llms.ts`; a page's and a layout's `card`, `csp` and `scripts`, and the `/og/` addresses; `content.ts`; `theme.ts`, the `borgo_theme` cookie, `POST /_theme` and `data-theme`; `client/` and `client.config.ts`; the access log's `kind` and its names (a minor may still add one, which a reader takes as `other`); `X-Request-Id` as the internal listener reads it.
- **Commands**: `borgo mirror`, `borgo font`, `borgo indexnow`, `borgo i18n check`, `borgo export --language`, `borgo build --sourcemap`, and `create-borgo --template site`.
- **Variables**: `SESSION_SECRET_PREVIOUS`, `BORGO_ORIGIN`, `BORGO_ASSET_ORIGIN`, `BORGO_COUNTRY_HEADER`, `BORGO_GEOIP_DB`, `BORGO_COUNTRY_ORDER`, `BORGO_METRICS_TOKEN`, `BORGO_HOST`, `BORGO_ACCESS_LOG`, `BORGO_LOG_FORMAT`, `BORGO_HSTS`, `BORGO_PERMISSIONS_POLICY`, `BORGO_HOSTS`, `BORGO_NOINDEX`, `BORGO_MAX_INFLIGHT`, `BORGO_HANDLER_TIMEOUT`, `BORGO_SHUTDOWN_DELAY`, `BORGO_CDN` and the `BORGO_CDN_PURGE_*` templates, the `BORGO_MIRROR*` variables, `BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS`, `BORGO_LOGIN_ATTEMPTS` and `BORGO_SOURCEMAP`.

What to check: nothing. An app that pinned borgo to a patch range to be safe from a provisional change can take minors again.

### A request's traceparent is borgo's, and the logs carry a trace id

Every request on the public port is part of a [W3C trace](deploy.md#traces-and-server-timing) now, whether or not anything collects it. A `traceparent` from a peer `BORGO_TRUSTED_PROXIES` believes is kept as the trace; from anybody else it is replaced, and its `tracestate` deleted, as an `X-Request-Id` is. The `Traceparent` header a handler reads is this hop's - the trace, and a span id of borgo's - not the one the client sent, and a call a loader or an action makes carries the trace to the internal listener. The access log has one more field, `trace_id`, and `borgo.Log(r)` writes `trace_id` beside `request_id`.

What to check: a handler that read `Traceparent` to pass a browser's own trace on sees borgo's instead, which is the browser's only through a trusted proxy. A log pipeline that refused records with fields it does not know.

### Server-Timing under borgo dev

`borgo dev` puts a `Server-Timing` header on every response - `front`, `render`, `api` and `cache` - which the browser's developer tools show beside each request. Production does not, unless `BORGO_SERVER_TIMING=1`; `BORGO_SERVER_TIMING=0` turns it off in dev too. A value that is not a boolean refuses the boot, like the other switches, and so do `BORGO_OTEL_ENDPOINT`, `BORGO_OTEL_HEADERS` and `BORGO_OTEL_SAMPLE` when malformed.

What to check: a variable of one of those names already set for a purpose of its own.

### An island inside a component is found on every page that draws it

A `hydrate = false` page gets the islands entry when its render draws an `<Island>`, wherever it sits: the page, a layout, or a component of either. Up to 1.3 the build decided it by reading the page's own file and its layouts' files for the text `<Island`, so an island written inside a component - a theme toggle in the header component a layout renders - got the entry only on pages that happened to name an island themselves, and was dead markup everywhere else, with no warning.

What to check: a `hydrate = false` page that renders such an island now loads `/assets/islands-client-*.js`, and its islands work; one that only named `<Island` in a comment or a string, and draws none, no longer loads it. Nothing to change in the app. `borgo export` notes a page as zero js by the same rule.

### A sitemap.ts or feeds.ts without an origin builds, and the boot refuses it instead

`sitemap.ts`, `feeds.ts` and the cards can take their origin from [`BORGO_ORIGIN`](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs) where the app runs, for an app whose address only its host knows. So `borgo build` no longer fails on a `sitemap.ts` or a `feeds.ts` that names no origin, in an app whose `i18n.ts` names none either: it says so in one line, and the boot refuses the app where `BORGO_ORIGIN` is not set, naming the file. An origin the app declares wins over the variable, so an app that declares one serves the same bytes as before.

What to check: a CI step that counted on the build failing over a missing origin now has to boot the app to see it, or look for the build's line `names no origin`. A `BORGO_ORIGIN` already set in a deployment for a purpose of its own is read by borgo from 1.4 on: a value that is not a scheme and a host refuses the boot.

### An app without api/ has the api types of no routes

`borgo dev`, `borgo build` and `borgo export` write `.borgo/api-types.d.ts` in an app that has no `api/` directory too: an empty `ApiRoutes`, which is what borgogen writes for an api without routes. Up to 1.3 they left the file as it was, so an app made from a template whose `api/` was then deleted, or a site copied from another app, kept declaring that app's routes - the template's `GET /api/hello` - and a loader's call to one of them typechecked and answered 404. A `.borgo/go.ts` and a `.borgo/middleware.json` left by an api that is gone are removed with it. `borgo doctor` names such a file, in an app not yet rebuilt.

What to check: in an app with no `api/`, the next build changes the committed `.borgo/api-types.d.ts`; commit it, and a `tsc` error where a loader called a route nothing serves is the point. New apps get `bun run typecheck`, which is `go tool borgogen && tsc --noEmit`, so a committed copy older than the Go cannot hide a type error; an existing app can add the same script.

### An I18n built by hand needs localePrefix and cookie

`I18n`, what `defineI18n` returns, has two more fields: `localePrefix`, `"always"` for every site 1.3 knew, and `cookie`, `""` for them. Code that writes an `I18n` object by hand - a test's stand-in for `i18n.ts`, say - stops compiling until it adds both, or calls `defineI18n`, which fills them. Nothing changes at run time for an `i18n.ts` without `localePrefix`.

What to check: `bunx tsc --noEmit`.

### borgo doctor checks the bun borgo runs on, and dev and start name one below the floor

`borgo doctor` has a nineteenth check, `render bun`: the version and path of the bun it is itself running on, which is the one `borgo dev` spawns the render service with (`process.execPath`) and `borgo start` serves pages on. It fails when that bun is below the floor, whatever `bun --version` answers in the shell, and notes when the two differ. On Windows a bin shim could run `~/.bun/bin/bun.exe` at 1.4.2 while the shell's `bun` was an npm shim at 1.4.5, and every check passed. `borgo dev` and `borgo start` print one line at boot in that case, and carry on. The `--tailwind` build of an app with only `@tailwindcss/cli` runs it with the same bun, not the first one `PATH` names.

What to check: a CI step that runs `borgo doctor` and fails on its exit code fails where the bun running it is below the floor, which was always the bun serving the app.

### borgo start warns when a client variable is not what the build froze

`borgo build` records in `.borgo/build-output.json` a fingerprint of every `BORGO_PUBLIC_` value it froze into the bundle, and `borgo start` compares the environment it boots in against it: a variable whose value differs, or one declared or removed since the build, is named in one warning at boot, which says to build with the environment the app starts with. The server renders a client variable from its own environment while the browser hydrates with the frozen one, so such a page failed to hydrate with React's error #418 and nothing else said why. The boot is not refused.

What to check: a deployment that builds in one environment and starts in another - a CI image built without the production values - sees the warning, and the hydration errors it explains. A build from before 1.4 recorded nothing, and is not compared until it is rebuilt.

### A production boot names an origin that is plain http or this machine

`borgo start` prints one line per origin when `BORGO_ORIGIN`, or the `origin` of `i18n.ts`, `sitemap.ts`, `feeds.ts` or `llms.ts`, is plain `http` or names `localhost`, `127.0.0.1` or `[::1]`: the sitemap, the feeds and the cards would send every reader there. The boot is not refused, since a copy on a private network may mean it.

What to check: a log alert that fires on any line at boot, for a staging copy at such an origin.

### A complete document leaves with a Content-Length, in one piece

A document whose render has nothing pending when React hands it over - no Suspense boundary waiting on data, which is most pages - is sent as one body with a `Content-Length`, gzipped in one call for a client that accepts gzip, instead of streamed in chunks. The HTML is byte for byte what the stream sent; a page with a boundary still pending streams exactly as before. A `HEAD` of such a page now carries the same `Content-Length` its `GET` does.

What to check: nothing in an app. A proxy or a test that expected `Transfer-Encoding: chunked` on every document sees a length on most of them.

### A document names its page's scripts in modulepreload links

A production document of a page that hydrates carries `<link rel="modulepreload">` tags in its head for the chunks its page needs - the entry's imports, the page's own chunk and that chunk's imports - so the browser fetches them beside the entry instead of one after another. They carry the nonce the page's scripts carry. A `hydrate = false` page carries none, a `hydrate = "visible"` page only the entry's. `.borgo/build-output.json` records the chunk graph under `modules`; a build from before 1.4, which has no such record, serves documents without the links until it is rebuilt.

What to check: a test that compares a document's head byte for byte, or counts its `<link>` tags, sees the new ones.

### The rest of public/ is served from memory

Files of `public/` the build did not write - a favicon, `robots.txt`, fonts and images you put there - are read into memory at boot as the build's outputs always were: each up to 1 MiB, after the build's outputs, under the same 64 MiB budget, which a large `public/` can now fill. Every request still checks the file on disk, and a file replaced or deleted is served from disk or answered 404 as before; the cache policy of such a file stays `no-cache`. The boot line says `held in memory: N vouched by the build, M others` where it said `N vouched by the build held in memory`.

On Windows, where checking a file costs tens of microseconds, a check that found a held file unchanged is taken as still true for 100 ms: a file replaced or deleted there is noticed up to 100 ms late. Elsewhere every request checks.

A file the check cannot tell apart is served from memory until a restart: one replaced in place by another of the same length with the same modification time, which is what `cp -p`, `rsync -t`, `tar` and docker's `COPY` produce when they carry the date across. Up to 1.3 that held for the build's outputs only; now it holds for every file of `public/` up to 1 MiB.

What to check: a log alert that matched the old boot line; the resident memory of an instance with many small files in `public/`, which now holds them; a deploy that changes files of `public/` in place under a running instance, which should restart it, as a deploy of a new build does.

### A cached page kept on disk is keyed to the policy too

The copies the page cache keeps under `BORGO_CACHE_DIR` carry the headers of their render, the `Content-Security-Policy` included, and were keyed to the build alone: a restart that changed `BORGO_CSP` served them under the policy they were stored with until each was rendered again. From 1.4 the key also holds `BORGO_CSP`, `BORGO_SECURITY_HEADERS` and `BORGO_ASSET_ORIGIN`. A deployment that sets none of them keeps its copies across the upgrade.

What to check: a deployment that sets one of them renders its cached pages once more after the upgrade, as after a build; nothing to change.

### Three answers that said 503 or 500 say what happened

A page request whose head - the request line and headers - is over the 16 KiB the render service reads is answered `431` by the front, before the hop; `/api/*` keeps the public port's own limit. Up to 1.3 it crossed the hop, and past some 40 KiB it was a `503` saying the page service was unavailable, with a log line saying the render service did not answer. A visitor who leaves before the page answers is recorded `499` in the access log and `borgo_http_requests_total`, with no log line, where it was a `503` and that same line. And a body that is not a form - a JSON post, a multipart one without its boundary - posted to a page with an action is a `400`, where the action's `request.formData()` threw and the visitor got the `_500` page and the log a stack trace.

What to check: an alert on the render service's `503`s, or on the line `render service did not answer`, fires less, and only for the render service; a dashboard of error rates sees `499` and `431` where it counted `503`.

### The Go module requires golang.org/x/image, and builds with -tags nodynamic

borgo's module requires `golang.org/x/image`, which the front decodes WebP and scales pictures with, and nothing else outside the standard library. The AVIF and WebP codecs are a module of their own, `github.com/LuigiDavideMicca/borgo/imagecodec`, which only an app that requires it takes on. `go get github.com/LuigiDavideMicca/borgo@latest && go mod tidy` writes the new sums; an app that points `replace` at a checkout of borgo needs the same `go mod tidy`, or `go build` stops on a missing `go.sum` entry. `borgo build`, `borgo dev` and `borgo export` add `-tags nodynamic` to the tags `GOFLAGS` names: it changes nothing in an app without `imagecodec`, and keeps one with it a static binary.

The codecs' module is released with borgo, under the tag `imagecodec/v1.4.0` beside `v1.4.0`: `go get github.com/LuigiDavideMicca/borgo/imagecodec@v1.4.0` requires it at the same version as borgo, and the two are upgraded together.

What to check: a Dockerfile or CI step that runs `go build` itself, rather than `borgo build`, for an app that imports `imagecodec` should pass `-tags nodynamic` too; the binary says at boot when it was built without it.

### Uploads may store in a bucket, and BindError names two of its refusals

`borgo.Uploads` has a `Store` field: set, the files go to a [`storage.Store`](storage.md) - a bucket of an S3-compatible service, or a directory - with the same sniffing, keys and headers; unset, `Dir` as before. `storage.FromEnv()` reads the store from `BORGO_STORAGE`, `BORGO_STORAGE_DIR` and the `BORGO_S3_*` variables, which nothing else reads. `Receive` reads a form as it streams and `SignedURL` hands out an address that expires. `BindError` now answers `ErrUploadTooLarge` `413` and `ErrUploadType` `415`, where it answered both `400`.

What to check: a handler that passed one of those two errors to `BindError` and tested for `400` sees the new status.

### An llms.ts at the root is read

An app with a file named `llms.ts` at its root - borgo did not read one before 1.4 - has it imported by `borgo build`, `borgo dev` and `borgo export`, and its `llms` export is now [answered at `/llms.txt`](sitemaps-and-feeds.md#llmstxt), and at `/llms-full.txt` with `full: true`, ahead of the pages: a `[slug]` page or a catch-all that answered `/llms.txt` before no longer does. A file of that name kept for another purpose fails the build saying what it must export; rename it. The build also refuses `public/llms.txt` beside `llms.ts`, a page written for one of its addresses and a redirect from one without `override`, and `feeds.ts` refuses a feed at either address whether or not `llms.ts` exists.

What to check: `ls llms.ts public/llms.txt`. Without `llms.ts` nothing changes, and `public/llms.txt` is served as before.

### A content.ts at the root is read

An app with a file named `content.ts` beside `index.html` has it run by `borgo build`, `borgo dev` and `borgo export`, as [Markdown collections](content.md): it must export `content = defineContent({ collections })`, every Markdown file of its folders is rendered, and a frontmatter, a link or an image that does not hold stops the build. Up to 1.3 a file of that name was the app's own business, imported by whoever imported it.

What to check: an app that already has a `content.ts` for something else - a hand-written content module, as the borgo site's `content.gen.ts` once was - renames it before upgrading, or the build refuses it for not exporting `content`. `borgo-framework` gains one dependency, `marked`, which has none of its own; `highlight.js` is an optional peer the build loads when the app has it. `borgo dev` now also restarts the render service when a `.md` file or an image of a collection's folder changes.

### A client/ folder and a client.config.ts at the root are read

Each file directly inside `client/` is a [client entry](client-entries.md): `borgo build`, `borgo start` when it rebuilds, `borgo export` and `borgo dev` bundle it, and a page or a layout that exports `scripts` gets the entries it names in its head. Up to 1.3 a `client/` folder was the app's own business and nothing read it, nor a page's `scripts` export, nor `client.config.ts`.

What to check: an app that already has a `client/` folder at its root - a second app, a folder of scripts bundled by hand - now has its files bundled, and a build that cannot compile one, or finds a name it cannot use, stops; move the folder, or rename it. A page or a layout that exports something called `scripts` for a purpose of its own now names entries with it, and the boot refuses a name `client/` does not hold. An app that bundled a widget into `public/` by hand and loaded it from `index.html` can move it to `client/` and name it in `scripts`: it is then hashed, under the nonce, rebuilt by `borgo dev`, and loaded only where a page asks for it. A `.jsx`, `.vue` or `.svelte` file anywhere, and any file of `client/`, now makes `borgo dev` rebuild.

### theme.ts is a file borgo reads

A `theme.ts` at the root of the app is read by `borgo build` and `borgo dev` from 1.4 on, like `fonts.ts` and `i18n.ts`: an export named `theme` must be what [`defineTheme`](theme.md) returns, or the build stops naming the file. One without an export of that name stops it too: `defineTheme` is what the file is for. With it, every document carries `data-theme` and a `color-scheme` style on `<html>`, `POST /_theme` is answered ahead of the pages, and a cached page is kept in one copy per theme, its answers saying `Vary: Cookie`. `/_theme` is then borgo's: the build refuses a page that answers there exactly, a redirect from it and a file `public/_theme`, and a `[slug]` page steps aside for it.

What to check: an app that already has a `theme.ts` of its own - a palette, say - renames the file. An app that adopts it and painted the theme from a head script drops the script: the attribute is on `<html>` before it would run.

### A page's `csp` export is read

A page or a `_layout.tsx` that exports `csp` [adds those sources to the content security policy](security.md#a-pages-own-sources) of its documents, checked when the app builds and when the server boots. Up to 1.3 the export meant nothing to borgo. An app that already exported a `csp` of its own, for a purpose of its own, now has it read: a value that is not an object of directives fails the build, or the boot, naming the file. Rename it.

What to check: nothing, in an app whose pages export no `csp`. A page that does is served with a wider policy than the pages beside it, and a client navigation into it or out of it is a load of the whole document - see [a policy is a document's](security.md#a-pages-own-sources).

### The build writes .borgo/page-routes.d.ts, and href is typed by it

`borgo dev`, `borgo build` and `borgo export` write one more file, `.borgo/page-routes.d.ts`: every address the pages answer, as the keys [`href`](pages-and-routing.md#links-to-pages) is checked against. Types alone - nothing of it reaches a bundle. New apps name it in `tsconfig.json` and commit it beside `api-types.d.ts`.

What to check: an existing app that wants its links checked adds `".borgo/page-routes.d.ts"` to the `include` of `tsconfig.json` and `!.borgo/page-routes.d.ts` to `.gitignore`, under `.borgo/*`. Without it nothing changes: `href` takes any string. A CI step that diffs `.borgo/` after a build sees the new file.

### head may carry structured data

`Head` has a field more, `jsonLd`: one object or a list, each [written as a `<script type="application/ld+json">`](pages-and-routing.md#structured-data) in the head, by the server and after a client navigation, with `<`, `>` and `&` escaped and no nonce. Up to 1.3 the field was not read; a `head` that returned one, untyped, for a purpose of its own now has it written into the page.

What to check: nothing, in an app whose `head` returns no `jsonLd`. One that wrote its JSON-LD into the page body, or into `index.html` with a script of its own, can move it here and drop the copy, or the page carries it twice.

### redirects.ts may say the hosts and the trailing slash

`redirects.ts` may export [`hosts`](pages-and-routing.md#hosts) and [`trailingSlash`](pages-and-routing.md#the-trailing-slash) beside `redirects`, and needs only one of the three: a file that exported `hosts` or `trailingSlash` of its own, for a purpose of its own, now has them read and checked, and fails the build if they are not borgo's shape. Rename them.

With neither, the addresses are answered as in 1.3: `/about/` gets a `308` to `/about`. Two things change underneath. A request for a page with a trailing slash that arrives before anything has read the route table - the first after a boot of the render service - has the front read it then, before `api/middleware.go` runs, where the page request after the middleware would have: the same one read, once per boot. And while the render service cannot be read - starting, or down - that redirect is a `307`, not a `308`: the table may say the site spells its pages with a slash, and a browser keeps a `308` it would then loop against. A redirect that only changes how a path is escaped - `/ab%6Fut` - is still a `308`.

What to check: a reverse proxy that redirected `www.` or another name, or added or stripped a trailing slash, can leave it to borgo - see [what you can remove from your reverse proxy](deploy.md#what-you-can-remove-from-your-reverse-proxy).

### An i18n.ts may put no language in its addresses

`localePrefix: "never"` in `i18n.ts` is new: [no language in any address](i18n.md#an-app-without-a-language-in-its-addresses), each request's decided by the front from `borgo.SetLanguage`, the cookie and `Accept-Language`, and read by `borgo.Language(r)` in Go. An `i18n.ts` without it answers as in 1.3, with one change underneath: a request header `X-Borgo-Language` is now borgo's, the way the front tells the render service and the api the language it decided, and a client's own is deleted before the app reads it, on every app.

What to check: an app or a proxy that sent a header of that name for a purpose of its own renames it. `borgo export` of an app with `"never"` needs `--language`.

### sites.ts is a file borgo reads

A `sites.ts` at the root of the app is read by `borgo build` and `borgo dev` from 1.4 on: an export named `sites` must be what [`defineSites`](sites.md) returns, or the build stops naming the file, and with it the app serves [more than one site from one process](sites.md), each under its own names and origin, read by `useSite()` in a component and `borgo.Site(r)` in Go. An app without one answers as before, with one change underneath, on every app: a request header `X-Borgo-Site` is now borgo's, the way the front tells the render service and the api the site it decided, and a client's own is deleted before the app reads it. `BORGO_SITE` is read by the front, the render service and `borgo export`; set in an app without `sites.ts`, it refuses the boot.

What to check: an app that already has a `sites.ts` of its own exporting `sites` renames the export or the file, and one that set `BORGO_SITE` for a purpose of its own renames the variable. An app that adopts it drops the `origin` of `i18n.ts`, `sitemap.ts`, `feeds.ts`, `llms.ts` and its `defineCard`s, which the build then refuses, and its reverse proxy passes the browser's `Host` on - a name no site answers under is answered `421`, or sent to the default site by `hosts.canonical`. [The recipe](sites.md#a-recipe-six-containers-of-one-image-become-one-process) moves the smart-state family's six containers into one.

### An i18n.ts may send an address with no language to one

`detect` in `i18n.ts`, under `localePrefix: "always"`, sends [an address with no language in it](i18n.md#an-address-with-no-language-in-it) - `/about`, `/` - to the same page in the visitor's language, by the cookie, the country and `Accept-Language`, with a `307`. Without it those addresses answer as in 1.3: a page of their own, or a 404. `cookie` is now taken under `"always"` too, as the cookie `detect` reads; without `detect` it is refused as before. With `detect`, a page's `x-default` alternate, in the head and in the sitemap, is the address with no language - `/about` - as next-intl writes it; without it, the default language's as before.

What to check: an app that adopts it can delete the root page and the `middleware.ts` that sent `/` to a language by hand.

### A redirect may leave the query behind

An entry of `redirects.ts` may say `keepQuery: false`, and the request's query is then not carried to `to`. An entry without it answers as before, the query appended. A static export writes the line into `_redirects` as before, where the static host's own rule for the query applies.

### sitemap.ts may name an IndexNow key

`sitemap.ts` takes [`indexNow: { key }`](sitemaps-and-feeds.md#indexnow): the render service then answers `/<key>.txt` with the key, ahead of the pages, and `borgo indexnow` tells the engines that take part which addresses of the deployed sitemap changed. Without it nothing is answered there and nothing is sent.

### images.ts may turn on /_image, and <Image> takes a string

`images.ts`'s `runtime` setting, off unless set, has the go front answer [`/_image`](images.md#a-picture-named-at-run-time) and `<Image>` take a picture named at run time: `"/photos/a.jpg"`, `"images/team/a.jpg"` or `"store:<key>"`. `/_image` is a reserved address from 1.4 whether it is on or not: off, it is a `404` the front answers, not a page. The build writes `.borgo/images.json` and `.borgo/images-runtime.gen.ts`, and the generated client entries import the second; both are under `.borgo/`, which apps already ignore. The pictures `/_image` makes are kept in `.borgo/cache/served-images`, or the directory `BORGO_IMAGE_CACHE` names.

What to check: nothing for an app that sets no `runtime`. One that does, and lists AVIF or WebP (the default), imports `_ "github.com/LuigiDavideMicca/borgo/imagecodec"` in `main.go`, or the boot is refused naming it; see [the encoders](images.md#the-encoders) for what they cost.

### A page may export actions, and a post to ?/name runs one of them

A page's [`actions`](pages-and-routing.md#named-actions) export is read, and stripped from the browser's bundle like `action`: a post to the page's address with `?/name` runs `actions[name]`. A page with `action` and no `actions` answers as before for every post, a query of `?/...` included. A page that exports `actions` for a purpose of its own - a list of labels, say - now has it read as its actions, and a post to it without a name answers `404` unless `actions` holds a `default`: rename the export. `defineForm`, `field` and `useActionPending` are new, and change nothing for an app that does not call them. An enhanced form carries `aria-busy="true"` and `data-borgo-pending` while its post is on its way.

What to check: `grep -rn "export const actions" pages/`.

### View transitions on client navigation, off unless asked for

1.4 can run a client navigation inside `document.startViewTransition`, so that the `@view-transition` rule, `view-transition-name` and the `::view-transition-*` animations an app wrote for its zero-JS pages animate its hydrated pages too. It is [opt-in](client-navigation.md#view-transitions): an app that says nothing navigates exactly as before. `export const viewTransition = true` in `pages/_layout.tsx` turns it on for every page, in a layout for the pages under it, and `false` on a page or a layout takes a subtree back out. A value that is not `true` or `false` refuses the boot.

What to check: nothing, to keep navigating as before. The generated `.borgo/client.tsx` now hands the runtime React's `flushSync`, a diff in a CI step that compares `.borgo/`. An app that turns transitions on and called `document.startViewTransition` around `navigate()` itself drops that call: two transitions, one inside the other, skip each other.

### A CDN in front: three settings, off unless set

1.4 adds [behind a CDN](cdn.md): `BORGO_ASSET_ORIGIN`, `BORGO_CDN` and the `BORGO_CDN_PURGE_*` templates. An app that sets none of them answers as it did in 1.3: a cached page still goes out `private, no-store`, and `borgo.Revalidate` still drops the app's copies and nothing else.

`BORGO_CDN` is a switch and not a default because it changes what `Revalidate` promises. With it on, a CDN may keep a `revalidate` page for its window, so the call makes the page new at the CDN only where a purge reaches it, and within `s-maxage` otherwise; and every response that leaves without a `Cache-Control` - an `/api` answer, a 404 - is given `private, no-store`, which a browser also reads. Set it together with a purge template, and check the routes that relied on saying nothing.

`BORGO_ASSET_ORIGIN` changes the default CSP to name the origin, and the client entry, stylesheet, fonts and `<Image>` files to load from it. A `BORGO_CSP` of your own is not rewritten: write `{asset-origin}` where the origin belongs, or the page loads no script.

### A mirror: a second front near the visitors, off unless set

1.4 adds [a mirror](mirror.md): `borgo mirror` with `BORGO_MIRROR_OF` and its own `BORGO_MIRROR_KEY` on a second server, `BORGO_MIRRORS` and a `BORGO_MIRROR_KEY_<NAME>` per mirror on the origin. An origin with none set answers as it did, except that three request headers no client should send - `X-Borgo-Mirror-Key`, `X-Borgo-Mirror-Client` and `X-Borgo-Mirror-Proto` - are now deleted before the app reads them. With `BORGO_MIRRORS` set, a request naming any of them without the key of a listed mirror is refused `403`, and a mirror's request is given the edge decision of `BORGO_CDN` whether `BORGO_CDN` is on or not; a visitor asking the origin directly is not.

### Traces to a collector, off unless set

1.4 sends the spans of every sampled trace to an [OpenTelemetry collector](deploy.md#traces-and-server-timing) when `BORGO_OTEL_ENDPOINT` names one's OTLP/HTTP traces address, with `BORGO_OTEL_HEADERS`, `BORGO_OTEL_SERVICE` and `BORGO_OTEL_SAMPLE` beside it: the standard library alone, nothing added to the app's dependencies. Unset, nothing leaves the process. A span carries the route, the path as the access log writes it, the status, the kind, the request id and the cache's state; never the query, a header or a body.

### Web Vitals from real visitors, off unless set

1.4 adds [`BORGO_VITALS`](deploy.md#web-vitals-from-real-visitors) and `BORGO_VITALS_SAMPLE`: with them on, every document carries a script of under 2 kB that measures LCP, INP, CLS, FCP and TTFB in the visitor's browser and posts them once to `POST /_vitals`, and `/metrics` writes them as histograms by route pattern and device, and by site in an app with `sites.ts`. A deployment that sets neither answers as it did: no script, and `/_vitals` is an address like any other. One that sets `BORGO_VITALS_SAMPLE` alone to a value that is not a share - above 0, at most 1 - is refused at boot.

What to check: `BORGO_METRICS=1` beside it, which it needs; a page of the app's own at `/_vitals`, which the front now answers first; a policy of your own in `BORGO_CSP` that names no `{nonce}` in `script-src`, under which the inline script is blocked and reports nothing. Turning it on renders the cached pages once more, as the copies on disk are kept per setting. A dashboard that counts the access log's `kind` meets a twelfth name, `vitals`.

### Signing in through a provider, a shared limit, and borgo check

Three additions that change nothing until an app uses them:

- package [`borgo/oidc`](auth-and-sessions.md#signing-in-through-a-provider-borgooidc): sign-in through an OpenID Connect provider - code flow, PKCE, state and nonce, the id token checked against the provider's keys - onto borgo's session, with `Flow`'s `Start`, `Callback` and `Logout` handlers. An app that wrote its own, as piazza did, can move to it.
- [`borgo.LimitWith`](security.md#a-count-every-instance-shares-borgolimitwith) with a `LimitStore`: a limit whose count lives where every instance reads it - `limitpg` on Postgres, with its `borgo_limits` table, or a store of the app's own. `borgo.Limit` is unchanged. `Auth.LimitStore` puts the sign-in limit in the same store; unset, `LoginHandler` counts in the process as before.
- [`borgo check`](testing.md#the-whole-site-borgo-check): the production build crawled for broken links, redirect chains, a missing canonical, hreflang or og tag and viewport, and, with Playwright in the app, opened at 360, 393 and 430 pixels for pages wider than the screen and refusals of the policy. Exit codes for CI: 0, 1, 2.

[A design note](design/plugins.md) says how a package would add pages, api routes, migrations, jobs, admin screens and settings to an app; nothing of it is built.

### Package jobs is stable, and runs on SQLite

[Package `jobs`](jobs.md) is promoted from provisional to stable: its API and the shape of `borgo_jobs` change only in a major from now on. A queue on Postgres works as it did; nothing to change. What is new:

- **`Queue.Backend`**, `jobs.Postgres` by default or [`jobs.SQLite`](jobs.md#on-sqlite), with its table `jobs.SchemaSQLite` and `jobs.ParseBackend` to read the choice from configuration. `Start` on SQLite refuses a database opened with no busy timeout.
- **`Kind.Visibility`**, the visibility timeout: how long a claimed job is held before a sweep may take it back. Unset it is what 1.3 held a job for, the `Timeout` and thirty seconds. `Register` panics on one no longer than the `Timeout`, which only a kind that sets it can meet.

What to check: an app on SQLite that ran its own table and goroutine because `jobs` was Postgres's can move onto the queue; nothing makes it.

### borgo.Cron runs work on a schedule

1.4 adds [scheduled jobs](cron.md), stable: `borgo.Cron(spec, name, run)` and package `cron`. A job registered runs in the process that serves, from when the port is bound to the shutdown, which gives a run the same `BORGO_SHUTDOWN_TIMEOUT` as the requests; with a store - a `borgo_cron` table, `cron.SchemaPostgres` or `cron.SchemaSQLite`, in a migration of yours - each time runs in one instance only. `BORGO_CRON=0` keeps a process out of the schedule: it serves, and starts none of the jobs. An app that registers none starts nothing, and `/metrics` is as it was.

What to check: an app that ran a ticker goroutine for the same work can drop it; the times are UTC unless the job names a zone, where a `time.Ticker` counted from the boot. A deployment that alerts on `/metrics` gets six `borgo_cron_*` series per job.

### Package migrate, and borgo migrate

1.4 adds [package `migrate`](migrate.md), stable: the runner the `full` template copies into an app, as a package, for Postgres and SQLite, with an advisory lock on Postgres, checksums, and files that build an index `CONCURRENTLY` run outside a transaction. And `borgo migrate status` and `borgo migrate up [--dry-run]`, which build the app and run it with `migrate` and the arguments: they do something only in an app whose `main` hands those to `migrate.Command`.

The `full` template uses it: a new app's `db/db.go` calls `migrate`, and its `main` answers `migrate status` and `migrate up`; `db/migrate.go` and its test are gone.

What to check: nothing, unless you move onto it. An app made from the `full` template before 1.4 moves by replacing its `db.Migrate` call with `migrate.Up(ctx, db, dir, migrate.SQLite)` and deleting `db/migrate.go`; the table it kept is read as it is. An app with a runner of its own that kept no checksum - piazza's - has a `checksum` column added to its table by the first `Up`, filled from the files as they are then: [from an older runner](migrate.md#from-an-older-runner).

### Templates

`create-borgo` has a fourth template, `site` - `bunx create-borgo@latest my-site --template site` - for a public website rather than an app: home, about and a blog, every page zero-JS and cached by the front, `theme.ts` with a toggle that works without JavaScript, a font of its own, a card per page, `sitemap.ts`, `robots.ts`, an Atom feed and `deploy/Caddyfile`, and no `api/`; its address, `BORGO_ORIGIN`, goes in `.env`. The other three change only by what the entries above say: every new app names `.borgo/page-routes.d.ts` in its `tsconfig.json` and has `bun run typecheck`, the `base` and `full` templates write every page's canonical address and a shared link's preview through `lib/head.ts`, under the [`origin` a head is told](pages-and-routing.md#the-origin-of-a-page) - `BORGO_ORIGIN`, which the scaffold writes into `.env` for development and their `docker-compose.yml` asks the server for - so that a new app passes `borgo check --strict` and no file of it has an address to edit before a deploy; and the `full` template runs its migrations through package `migrate`. An app made from one before 1.4 keeps working as it is.

## 1.3

A minor under the [stability policy](api-stability.md). It adds [package `jobs`](jobs.md), a background job queue on Postgres, provisional, which changes nothing for an app that does not import it, and [the visitor's country](middleware-and-authorization.md#the-visitors-country), which is `""` everywhere until a source is configured, and [`BORGO_NOINDEX`](recipe-staging-copy.md) for a copy search engines are not to list, which does nothing unset; and [`borgo font`](fonts.md#downloading-a-font), a command that downloads a font into the app when you run it - a build still fetches nothing. It raises the three floors, which every machine and image that builds an app has to meet; three things a deployment can notice without asking for it, eight a build can, and one `borgo dev` does differently:

### The floors move to Bun 1.4.5, Go 1.27.4 and React 19.3

`borgo-framework` declares `engines.bun` `>=1.4.5` and the peer range `^19.3.0` for `react` and `react-dom`; the Go module's directive is `go 1.27.4`. All three stay inside the major the app already runs, as the [stability policy](api-stability.md#the-npm-packages) allows a minor to do, and the CI floor column runs exactly these versions.

What they bring to an app:

- **Go 1.27.2 to 1.27.4** are security releases for code an api runs: six `net/http` server fixes in 1.27.2 (HTTP/2 crash and memory and CPU exhaustion, a desync after `CONNECT`, no limit on the ranges of a `Range` header) and a `mime/multipart` header limit bypass that `Bind`'s multipart parsing reaches; the distrust of the eMudhra intermediates in `crypto/x509` in 1.27.3; and in 1.27.4 a race in `http.MaxBytesReader`, the reader `Bind` caps every body with. [Go release history](https://go.dev/doc/devel/release).
- **Bun 1.4.1 to 1.4.5**: a streamed response is cancelled when the client goes away, malformed `Range` headers are refused, `fetch()` checks TLS against the address rather than a `Host` header (1.4.1); a pipelined batch is answered in one write, an idle server uses far less CPU, file bytes are no longer sent ahead of the headers on Linux, and stricter TLS name matching (1.4.3); `idleTimeout: 0`, which borgo's render service sets for its streams, means never again instead of about 256 seconds (1.4.4); and 1.4.5 is a security release (BoringSSL, llhttp, TLS, DNS). [Bun's blog](https://bun.com/blog).
- **React 19.1 to 19.3**: suspense boundaries revealed in batches while a page streams, as on the client, and held for fonts still loading (19.2); no false hydration mismatch on `nonce` attributes, which borgo puts on every script of the document (19.3); and `<Activity>`, `useEffectEvent` and `browser()` for your components. [React's changelog](https://github.com/facebook/react/blob/main/CHANGELOG.md).

What to do: `bun upgrade`, install Go 1.27.4 or newer, and `bun add react@^19.3 react-dom@^19.3`; then `go get github.com/LuigiDavideMicca/borgo@latest && go mod tidy` raises the `go` line of your `go.mod` by itself. `bunx borgo doctor` names whichever of the three is short. A Dockerfile from a borgo template builds on `golang:1.27` and `oven/bun:1.4-slim`, tags that already point at these releases, but a machine that pulled them earlier keeps its old copy: build once with `docker build --pull`. The `golang` images set `GOTOOLCHAIN=local`, so a stale one stops at `go: go.mod requires go >= 1.27.4` instead of fetching a newer Go.

### The access log writes the route, not the address

With `BORGO_ACCESS_LOG=1`, the `path` of a record is the address as the app's routes name it: `/invite/[token]` where it used to be `/invite/8f3a…`, because an address that carries a token put the token in the log. A file of `public/` keeps its name, and an address no route names keeps its first segment, `/wp-admin/[...]`. [Deploy](deploy.md#request-ids-and-logs) has the whole rule.

What to check: a dashboard or a query that counted visits by the `path` field now sees one line per route where it saw one per address. That is what the `route` field already gave; the address itself is no longer written anywhere by borgo, and a reverse proxy's own log is where it is, if you need it.

### A client navigation sends one more request, and the log says what each was

Once a client navigation has put a page on screen at a new address, the runtime sends `GET /that/page?__borgo=view`, which the go front answers `204` without rendering, and the props it fetches on hover carry `X-Borgo-Prefetch: 1`. Each record of the access log has a new field, `kind` - `document`, `props`, `prefetch`, `view`, `action`, `api`, `websocket`, `asset`, `redirect`, `monitor` or `other` - [listed in Deploy](deploy.md#request-ids-and-logs).

What to check: the note goes through `api/middleware.go` like the page's props do, so a rate limit or a counter of its own there sees one more request per navigation; and a proxy's log, or a dashboard built on borgo's, sees a `204` per page view where there was none. A count of visits made from the access log counted a client navigation's props, a hover never followed and a form's refresh in place as visits: [counting visits](recipe-counting-visits.md) counts `document` and `view` instead, and says what that leaves out.

### The scripts of index.html carry the nonce

Every `<script>` tag in `index.html` is served with the response's CSP nonce, the client entry included, so an inline script of your own runs under the default policy. A document's bytes change by one attribute per script tag; a test that compared a rendered page byte for byte, or a policy that allowed an inline script of `index.html` by its hash, still works - a hash is computed over the script's text, not its tag. See [your own scripts in index.html](security.md#your-own-scripts-in-indexhtml).

### A file named with `[...name]` is a catch-all

`pages/docs/[...slug].tsx` and `pages/docs/[[...slug]].tsx` are [catch-all routes](pages-and-routing.md#catch-all-routes) now. Under 1.2 the same names were routed as the literal text, `/docs/[...slug]`, an address nobody types, so an app that has such a file was not serving it to anyone; from 1.3 the page answers every address under `/docs` that no other route takes, with `params.slug` a list. A catch-all anywhere but the last segment fails the build, and two files that route one address - `pages/a.tsx` beside `pages/a/index.tsx` - are a warning where they were silent: one of the two was never reached, then as now.

What to check: `grep -rlF '[...' pages/` finds the files whose meaning changed. Nothing else routes differently: every route without a catch-all is tried in the order 1.2 tried it, before any catch-all.

### An i18n.ts at the root is read

An app with a file named `i18n.ts` at its root - borgo did not read one before 1.3 - has it imported by `borgo build`, `borgo dev` and `borgo export`, and every page under `pages/[lang]/` routed once per language: `/:lang/about` becomes `/en/about` and `/it/about`, and any other first segment is a 404. With it, `messages/<lang>.json` are read at boot - a file that is not JSON refuses the boot - and a page that hydrates carries its language's messages in the document. A file of that name kept for another purpose fails the build with a message saying what it must export, `i18n = defineI18n(...)`: rename it.

What to check: `ls i18n.ts`. Without the file nothing changes, and `pages/[lang]/` is a param as it was.

### A redirects.ts at the root is read

An app with a file named `redirects.ts` at its root - borgo did not read one before 1.3 - has it imported by `borgo build`, `borgo dev` and `borgo export`, and its `redirects` export is now [a redirect table](pages-and-routing.md#redirects) the go front answers. A file of that name kept for another purpose, a table a `middleware.ts` read for instance, fails the build with a message saying what the export must be: rename it, or move its entries to the new shape, `{ from, to, status }`, and delete the middleware that served them.

What to check: `ls redirects.ts`. Without the file nothing changes, and the route table the front reads from the render service carries an empty list.

### A fonts.ts at the root is read

An app with a file named `fonts.ts` at its root - borgo did not read one before 1.3 - has it imported by `borgo build`, `borgo dev` and `borgo export`, and each of its exports that [`defineFont`](fonts.md) made is a family the build copies, links and preloads. A `fonts.ts` that exports none of them fails the build with a message saying what it must export: an app that kept something else under that name, a list of families its own components read for instance, renames it or moves it to `defineFont`.

What to check: `ls fonts.ts`. Without the file nothing changes: no file is added to `public/assets` and no link to a page.

### A sitemap.ts, robots.ts or feeds.ts at the root is read

An app with a file named `sitemap.ts`, `robots.ts` or `feeds.ts` at its root - borgo did not read them before 1.3 - has it imported by `borgo build`, `borgo dev` and `borgo export`, and its `sitemap`, `robots` or `feeds` export is now [answered at `/sitemap.xml`, `/robots.txt` or the feed's path](sitemaps-and-feeds.md), ahead of the pages: a `[slug]` page or a catch-all that answered `/robots.txt` before no longer does. A file of that name kept for another purpose - a script that wrote `public/sitemap.xml` at build, say - fails the build saying what it must export; rename it. The build also refuses `public/sitemap.xml` beside `sitemap.ts`, `public/robots.txt` beside `robots.ts`, a page written for one of these addresses and a redirect from one without `override`. With `feeds.ts`, every document gets a `<link rel="alternate">` per feed of its language in its head.

What to check: `ls sitemap.ts robots.ts feeds.ts`. Without the files nothing changes: `public/robots.txt` is served as before, and no page gains a link.

### An images/ folder at the root is read

An app with a folder named `images/` at its root - borgo did not read one before 1.3 - has every `.jpg`, `.jpeg`, `.png`, `.webp` and `.avif` in it made by `borgo build`, `borgo dev` and `borgo export` into [the sizes `<Image>` shows](images.md), about thirty files per image in `public/assets`, with [sharp](images.md#the-encoder) as a dev dependency. Without sharp the build warns and goes on; with it, a file of the folder that is not a still image of its kind, larger than 100 million pixels or 50 MiB, or a symbolic link, stops the build by name. An image imported from a page was refused by the build before 1.3, beside its page or anywhere else; it is still refused anywhere but `images/`, now with a message saying where it goes.

What to check: `ls images/ images.ts`. Without the folder nothing changes. With one the app keeps for another purpose, move it, or expect the warning and, once sharp is installed, its files published under `/assets/`. An `images.ts` at the root is read by the build as well, for [the widths and the qualities](images.md#the-widths-and-the-qualities): one that does not export `images = defineImages(...)` stops the build, so a file of that name the app keeps for something else is renamed. A Dockerfile from a template before 1.3 copies `.borgo` into the runtime image, and with it the build's cache of sizes, files that are already in `public/assets`: add `&& rm -rf /out/.borgo/cache` after the copy, as the 1.3 templates do.

### A page's `card` export is read

A page or a `_layout.tsx` that exports something named `card` - borgo did not read the name before 1.3 - has it taken as [its social card](social-cards.md), a layout's for every page under it without one of its own: it must be made with `defineCard`, or the boot refuses naming the page, and it is taken out of the browser's bundle with `loader`. A page that exported a component called `card` for another page to import renames it.

With one such page, `/og.png` and every address under `/og/` are the cards': the render service answers them ahead of the router, and the boot refuses a page, a file of `public/` or a redirect without `override` there. Drawing them needs `satori` and `@resvg/resvg-wasm` in the app's `dependencies`; without them the boot says so.

What to check: `grep -rlE "export (const|function) card\b" pages/`. Without a card nothing changes: no address is taken and no meta is written.

### A context built by hand needs `t` and `country`

`LoaderContext` and `ActionContext` gained `t`, a page's messages, and `country`, the visitor's country. A loader is untouched; a test that hands one an object literal typed `LoaderContext` no longer compiles until the literal has both. `loaderContext()` and `actionContext()` from `borgo-framework/testing` fill them, `country` with `""` or the one given: `loaderContext({ country: "IT" })`. `PageMiddlewareContext` has it too, optional, so a test that calls `middleware` with a context of its own compiles as it did. `HeadContext`, the second argument of a `head` function, gained `t` too: a test that calls `head` with a context of its own gives it one, `loaderContext().t` for instance.

A request that reaches the public port with a header named `X-Borgo-Country` has it deleted before anything reads it, as `X-Borgo-Peer` always was: it is the name the front states the country under.

### borgo dev reads the env files again

`borgo dev` restarts the Go front and the render service when `.env`, `.env.local` or `.env.development` changes, with the variables read again; under 1.2 an edit there reached nothing until the session was restarted, and a malformed value left the app down under a "ready" line. Now a process that refuses to start is named as the reason the app is not running, nothing says "ready" until it is, and the save that fixes it starts it. A variable the shell set still wins over the files, as it does in Bun, and the session says so when it hides an edit. Nothing to change: a script that rewrites an env file while a session runs now restarts that session's two processes.

### Adopting the visitor's country

Behind a CDN that reports it, name its header: `BORGO_COUNTRY_HEADER=CF-IPCountry` behind Cloudflare, and the CDN's addresses in `BORGO_TRUSTED_PROXIES` unless the default covers the hop in front of borgo. Without one, or as well, `BORGO_GEOIP_DB` names a country database the machine keeps current — [how to get one](middleware-and-authorization.md#a-geoip-database), and its attribution. Code that read `CF-IPCountry` or `X-Vercel-IP-Country` from the request itself reads `country`, or `borgo.Country(r)` in Go: the header a client can send is the one the front believes only from a proxy.

### Adopting the job queue

An app that wants it copies `jobs.Schema` into a migration of its own, registers its kinds and calls `Start` before `borgo.Serve`; [background jobs](jobs.md) has the rest. Postgres only. A program that stopped its queue itself after `ServeContext` returned may keep the call: `Stop` after the shutdown has stopped the queue does nothing.

## 1.2

A minor under the [stability policy](api-stability.md). One thing an app can notice without asking for it:

### The CSRF cookie is issued to a browser that has a use for it

Before 1.2 every page rendered for one visitor set `borgo_csrf`, the 404 page included. From 1.2 it is set with a document that renders a `<CsrfField />`, to a browser that holds a session, and by the browser itself the first time `apiFetch` or `api()` makes an unsafe call or a form is reached by a client navigation. A site without forms sets no cookie.

What replaces the cookie for the visitor who holds none is [a check of the request's origin](security.md#a-form-from-another-origin): a form posted from another origin is refused with `403` on page routes and on `/api`, judged by the browser's own headers.

What to check:

- **Code that reads the cookie by hand.** `csrfCookieValue(document.cookie)` may now be empty on a page that rendered no `<CsrfField />`. `apiFetch` and `api()` issue the token when it is missing; a hand-rolled `fetch` that needs it should go through `apiFetch`.
- **A form another site posts to you.** An identity provider's `form_post` response or a payment page's return is refused, where before it was refused only for a browser that held the cookie. [The security guide](security.md#a-form-from-another-origin) lists the ways around it; the simplest is to have the third party return with a `GET`.
- **A proxy that rewrites `Host`.** Over plain http the check compares `Origin` with the host asked for: a proxy that passes another `Host` to the app makes the app's own forms look foreign. Over https a current browser's `Sec-Fetch-Site` decides first and the proxy does not matter; Safari before 16.4 does not send it and falls back to the comparison. `borgo deploy init` writes proxies that keep the host.
- **A form without a `<CsrfField />`.** It used to be refused after the first page view, cookie in hand. It now works for a visitor with no token and no session and is refused once they have either: add the field.
- **A test that asserted the cookie** on a page without a form. It now fails.

## 1.1

A minor under the [stability policy](api-stability.md): what 1.0 marked stable is unchanged, and everything this release adds is marked provisional in the [API reference](api-reference.md). No file an app is made of changes, and no environment variable an app already sets changes meaning.

Most of the release is additive and does nothing until asked for: `/readyz` and `borgo.Ready`, `BORGO_SHUTDOWN_DELAY`, the access log and `BORGO_LOG_FORMAT`, `borgo.RequestID` and `borgo.Log`, `SESSION_SECRET_PREVIOUS`, `borgo.WithSession`, `links` in a page's `head`, the [test helpers](testing.md) `borgotest` and `borgo-framework/testing`, `borgo.Limit`, `borgo.OnPanic`, `Auth.OnEvent` and `Auth.Rehash`, `borgo.RenewSession`, `borgo.NewCounter` and the new series on `/metrics`, `borgo.BindValid` and `borgo.Invalid`, `ApiError.fields()`, `Uploads.ServePreview`, `once` on a loader's context, the second argument of a `head` function and `head.lang`, the `ErrorBoundary` export, `onClientError` and `onServerError`, `BORGO_SOURCEMAP`, `BORGO_HOST`, `BORGO_HSTS`, `BORGO_PERMISSIONS_POLICY`, `BORGO_MAX_INFLIGHT`, `BORGO_HANDLER_TIMEOUT`, `borgo.FanOut` and `borgo.Deliver`. An app that uses none of them is not touched by them.

The rest can be noticed without asking. In order of how likely each is:

### Code that may stop compiling

**A `LoaderContext` built by hand needs `once`.** The context a loader is handed gained a field. A loader is untouched; a test that calls one with an object literal typed `LoaderContext` no longer compiles until the literal has it:

```ts
import type { LoaderContext } from "borgo-framework";

declare const rest: Omit<LoaderContext, "once">;

// a stand-in that shares nothing, which is all a single loader under test needs
const context: LoaderContext = { ...rest, once: async (_key, load) => load() };
```

Nothing else in the release narrows a type or removes a name.

### Behaviour a deployment can run into

**`/metrics` answers `404` to a request that came through a trusted proxy.** With `BORGO_METRICS=1`, what a proxy forwarded came from outside, and is told there is no such page. With `BORGO_TRUSTED_PROXIES` set, that is every request from a peer the list names; unset, every request from a loopback or private peer that carries a header a proxy adds, `X-Forwarded-For` among them. A scraper that reaches the port itself, carrying none, is answered as before. If yours goes through the reverse proxy, or scrapes from an address the list you set names, it now gets a `404`: set `BORGO_METRICS_TOKEN` and send it as `Authorization: Bearer`, after which the token is the only rule. See [health and metrics](deploy.md#health-and-metrics).

**The sign-in limit counts an IPv6 address by its /64.** Ten failed sign-ins a minute used to be per address, and one IPv6 customer line holds a /64 of them. Now the whole /64 shares one count, as an IPv4 address always did. Visitors on one IPv6 network — an office, a mobile carrier that hands a /64 to many — share an allowance they did not share before; `BORGO_LOGIN_ATTEMPTS` is the number to raise if that is your audience.

**Every response carries `Cross-Origin-Opener-Policy: same-origin-allow-popups`.** A page from another origin that opens a page of your app no longer shares a window handle with it: `window.opener` is `null` on your side. Windows your own pages open are unaffected, which is why the value is not `same-origin`. An app that is meant to be opened as a popup by other sites, and answers them through `window.opener`, sets the header itself on that route — `unsafe-none` — since a header already on the response is left alone. See [security](security.md#security-headers).

**An inbound `X-Request-Id` is replaced unless a trusted proxy sent it.** Every request on the public port now has an id, on the response and on the request your handler reads. A handler that read a client's own `X-Request-Id` header now reads borgo's, unless the peer is a proxy borgo trusts — one `BORGO_TRUSTED_PROXIES` names or, with it unset, any loopback or private address — and the value is a plain id.

**`/readyz` is the front's.** The path is answered before any page, as `/healthz` is. A page at `pages/readyz.tsx` is no longer reachable.

**`borgo.Push` refuses the event name `__count`.** It is the relay's own event, sent when a topic's subscribers change, and a browser's publish of it was already dropped. A `Push` of it now returns an error where it used to be delivered.

### Behaviour a page can run into

**Every page is rendered inside an error boundary.** A page that throws while rendering in the browser used to leave an empty document; it now shows a notice with a reload button, or the page's own `ErrorBoundary` export, and the layouts stay. Two consequences. A boundary of your own placed in a layout no longer sees a page's rendering error, because borgo's boundary is nearer to the page: export `ErrorBoundary` from the page for what is shown, and register `onClientError` for what is reported. And an end-to-end test that waited for a blank page after a crash waits for `[data-borgo-error]` instead. See [a page that throws in the browser](pages-and-routing.md#a-page-that-throws-in-the-browser).

**Focus moves to the heading after a client navigation.** The first `<h1>` in the rendered tree — or the first `<main>` — is focused once the new page is on screen, and the title is announced to screen readers. What may be visible: the browser's focus ring on that heading, a `tabindex="-1"` attribute on it that a DOM snapshot will now contain, and a visually hidden `#borgo-announcer` element at the end of `<body>`. Code that moved focus itself after a navigation runs beside this and should be removed or checked; there is no switch. A page in which an input already holds the focus is left alone. See [client navigation](client-navigation.md#what-a-navigation-tells-the-keyboard-and-the-screen-reader).

**A tab open across a deploy loads its next page whole.** The props a client navigation fetches now carry the name of the build that made them, and a tab running another build hands the address to the browser instead of rendering new data with old components. The visitor sees one full page load, and state held in memory by a layout is lost with it, where before they saw a client transition that might have rendered wrongly. The `?__borgo=props` answer gained a `build` field for this; it is internal, and nothing should have been reading it.

### Templates

Nothing to take from a fresh scaffold. The generated `.borgo/client.tsx` changed — it hands React's `Component` to the runtime, for the boundary — and `bun run build` regenerates it.

### Checklist

- [ ] `bun run build`, and give any hand-built `LoaderContext` in tests a `once`
- [ ] the Prometheus scraper reaches `/metrics` directly and from an address that is not a named proxy, or sends `BORGO_METRICS_TOKEN`
- [ ] no page of yours is opened by another origin and reads `window.opener`
- [ ] no handler relies on an `X-Request-Id` the client chose
- [ ] no page lives at `/readyz`
- [ ] error reporting that relied on a boundary in a layout moved to `onClientError`
- [ ] the heading's focus ring after a navigation looks intended
- [ ] behind a load balancer: its health check moved to `/readyz`, and `BORGO_SHUTDOWN_DELAY` covers its probe interval

## 1.0

The first release under the [stability policy](api-stability.md). What the [API reference](api-reference.md) marks stable does not break within 1.x; what it marks provisional is new in this release and may still change in a minor, and each such change will be listed here.

Nothing here changes the topology or the files an app is made of. Most apps upgrade with no edit. The changes, in order of how likely each is to be noticed:

### Code that may stop compiling

**The login, register and signup routes have types.** `api("POST /api/login", ...)` and the routes mounted on `RegisterHandler` and `borgo.Signup` returned `unknown` and accepted any body. They now answer with what your `Auth.Principal` returns and take `borgo.Credentials` (or your signup form). A caller that passed something that is not a string compiled before and does not now — typically a form field read without a conversion, passed as the `body`:

```ts
declare const form: FormData;

// before: compiled, and sent a File if the field was one
const before = { username: form.get("username"), password: form.get("password") };
// after
const after = { username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") };
```

A cast you wrote around the answer (`as Me`) is now redundant and can go. See [auth and sessions](auth-and-sessions.md#borgoauth-login-logout-register) for when the type is read and when it stays `unknown`.

**Two exports moved off the root entry.** `CSRF_COOKIE` and `browserEnv` were exported from `borgo-framework` and are generated code's business, not an app's. They are now on `borgo-framework/internal`. An app that imported either was reaching into the framework; `CSRF_FIELD` and `csrfCookieValue`, which an app may need, stay where they were.

**`borgo.WriteJSON` is deprecated.** It still works. `borgo.JSON` is the typed writer the bridge reads, and `borgo.Error` writes a refusal; `staticcheck` will point at the remaining calls.

### Behaviour a deployment can run into

**Sign-in attempts are limited.** `LoginHandler` answers `429` with `Retry-After` to an address that has failed too often: 10 failed sign-ins a minute by default, `BORGO_LOGIN_ATTEMPTS` to change it, `0` to turn it off. The address is the peer, or what a proxy you trust forwarded — set [`BORGO_TRUSTED_PROXIES`](deploy.md) if yours is not on loopback or a private range, or every visitor behind it shares one count. A login form should show the 429 as "try again in a minute", not as wrong credentials.

**Open connections are counted.** WebSockets and SSE streams are capped per process, 10 000 each by default (`BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS`). Past the cap a new one is answered `503` with `Retry-After` and the client's own reconnect tries again. A deployment that legitimately holds more raises the number; one that never came near it sees nothing.

**`Strict-Transport-Security` is sent** when `SESSION_SECURE` says the site is HTTPS: `max-age=31536000`, without `includeSubDomains`. If part of the same host must still answer plain HTTP, know that browsers will stop requesting it over HTTP.

**A cached page has a size limit.** A page with `revalidate` whose document is larger than 8 MiB is rendered for each request and not kept, and the response carries `X-Borgo-Shared-Too-Large`.

**An `Auth` without `Lookup`** used to answer a sign-in by panicking. It now answers `500` and says what is missing.

### Behaviour a page can run into

**A handler passed to `subscribe` that throws is no longer swallowed.** The exception reaches the page — the console, your error reporting — where before the event was dropped in silence. Code that relied on that silence has a bug it can now see.

**`subscribe` keeps the last 100 publishes** made while the socket is down, not all of them. A tab that was offline for an hour no longer replays the hour.

**`subscribe` reconnects with jitter.** Each wait is between half of its step and the whole of it (0.5–1 s, 1–2 s, … up to 30 s), so the clients a restart dropped do not come back in one wave. A test that pinned the exact delays pins a range now.

**A bare `<a href="#">`** is left to the browser. It used to refetch the page's props.

**A page reached through a rewrite** hydrates as the page that was rendered, not the one its address matches. If you worked around a hydration mismatch after a `middleware.ts` rewrite, the workaround can go.

### Templates

A project scaffolded before 1.0 keeps its own `Dockerfile`, which copies a fixed list of directories into the image. If your app has a directory besides `components/`, `islands/` and `lib/` that pages import from, the image builds and the page fails on its first request: take the copy step from a fresh `bunx create-borgo@latest`, which copies everything except Go's sources and the build's own files.

### Checklist

- [ ] `bun run build`, and fix what `tsc` now says about the login and signup calls
- [ ] no import of `CSRF_COOKIE` or `browserEnv` from `borgo-framework`
- [ ] the login form shows a 429 as a wait, not as a wrong password
- [ ] `BORGO_TRUSTED_PROXIES` names your proxy if it is not on loopback or a private range
- [ ] `BORGO_MAX_SOCKETS` / `BORGO_MAX_STREAMS` raised if you hold more than 10 000 of either
- [ ] no part of the host needs plain HTTP, now that HSTS is sent

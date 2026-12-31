# Error codes

A failure borgo names carries a code, `BORGO_E####`. The code is stable: it means the same thing in every release of a major, it is in the `--json` reports and in [the error overlay](dev-experience.md#the-error-overlay), and it has a section here. The words of a message are not part of that promise - they may get clearer in any release - so a script, a test or an agent matches the code and never the text.

`bunx borgo docs BORGO_E1001` finds a section from a terminal. Where a code is printed: at the end of the message, in square brackets, or on the line under it; as `code` in what `borgo build --json`, `borgo doctor --json` and `borgo upgrade --json` print and in [`/__borgo/dev/errors.json`](dev-experience.md#the-errors-as-json); and in the overlay, beside the kind of error.

The first digit says where a failure belongs: `1` what 2.0 removed or left without effect, `2` a boot refused, for its environment or for what the app's Go asks of it, `3` what the front refused - from `3001` a request the CSRF check turned away, from `3101` the front's own network: a connection a Go handler asked for, TLS, the link between the two halves, an inherited socket, `4` a build refused or warned for what the app declares, `5` a command run where it cannot run, `6` a check of `borgo doctor`, `7` a `//borgo:route` directive borgogen cannot read, `8` a `borgo deploy push` that was refused or did not go through, `9` a [package](packages.md) - its record, its mounting in Go, or what the app has not accepted of it. A code is never given to another failure.

## BORGO_E1001

A Go file calls `borgo.WriteJSON`, which 2.0 removed. Raised by the code generation of `borgo build` and `borgo dev`, once per call, with file and line. Write `borgo.JSON(w, status, v)`, the same arguments; `bunx borgo upgrade --write` makes the edit. [Upgrading](upgrading.md#tightened-defaults-and-conventions).

## BORGO_E1002

`borgo start` was given `--front-only`, which 2.0 removed. The Go binary answers the public port and the render service runs behind it, so the two halves start together: remove the flag. [Upgrading](upgrading.md#cli-and-tooling).

## BORGO_E1003

The app has both `style.scss` and a `style.css` that imports Tailwind. In 1.x `--tailwind` chose between them; since 2.0 the stylesheet decides and two cannot. Delete the one the app does not use. [Upgrading](upgrading.md#tightened-defaults-and-conventions).

## BORGO_E1004

`style.css` is the app's only stylesheet and its first import is not `@import "tailwindcss";`. Put that import first, above the others, or rename the file to `style.scss` if the app does not use Tailwind. [Tailwind](dev-experience.md#tailwind-opt-in).

## BORGO_E1005

A command was given `--tailwind`. It is accepted so that the scripts of 1.x run, and does nothing: a `style.css` whose first import is `@import "tailwindcss";` is compiled by Tailwind on every command. A notice, not a failure. Remove the flag from the scripts; `bunx borgo upgrade --write` does. [Upgrading](upgrading.md#tightened-defaults-and-conventions).

## BORGO_E1006

A Go file of the app, or a package it uses, imports another major of borgo: `github.com/LuigiDavideMicca/borgo`, the path of 1.x, where 2.0 is `github.com/LuigiDavideMicca/borgo/v2`. Raised by the code generation of `borgo build` and `borgo dev`. To Go the two are two modules: it builds both into one binary and says nothing, and what a package registers with the other one - routes, jobs, migrations - is served by nobody. A file of the app is named by file and line, and `bunx borgo upgrade --write` moves it. A package is named with its version: install one made for borgo 2, or remove it; one of your own, in a module beside the app, is moved by the same command in its folder.

The same code says that the two halves of the app are of two majors, as after `bun add borgo-framework@^2` alone: `borgo build`, `borgo export` and `borgo dev` say it when `go.mod` requires the 1.x path and not the other, and `borgo start` when the binary in `dist/` was built with it. Run `bunx borgo upgrade --write`, then `go mod tidy`, then `borgo build`. Where there is a doubt nothing is said, and the app goes on: in a workspace (`go.work`), for a 1.x that a `replace` points elsewhere or that only a package brought (`// indirect`), and for a version of `borgo-framework` that names no release, such as `0.0.0`. [Upgrading](upgrading.md#the-go-path-ends-in-v2).

## BORGO_E1007

The binary was built with two majors of borgo, and the boot refuses. The same as [BORGO_E1006](#borgo_e1006), found in what Go wrote into the binary, for a build that did not go through borgogen. `go mod why -m github.com/LuigiDavideMicca/borgo` names what brings the other one in. [Upgrading](upgrading.md#the-go-path-ends-in-v2).

## BORGO_E2001

The app uses sessions and `SESSION_SECRET` is not set, so the production boot refuses rather than answer the first sign-in with a `500`. Set it to 32 random bytes or more in the environment of the deployment: `openssl rand -base64 48`. [Auth and sessions](auth-and-sessions.md).

## BORGO_E2002

A variable that `env.ts` declares is missing or not valid; the message lists each with what was expected. Set them, or mark one `optional` or give it a `default`. [Environment](environment.md).

## BORGO_E2003

`env.ts` declares a variable in a way it cannot be declared: a client variable without the `BORGO_PUBLIC_` prefix or a server one with it, a name that is borgo's own, one declared on both sides, a default its own validator refuses. The message names the variable. [Environment](environment.md).

## BORGO_E2004

`BORGO_SSR` is set to something that names no renderer, and `borgo build` and `borgo start` stop rather than pick one. `BORGO_SSR=borgo` asks for borgo's own page renderer, which is opt-in; `BORGO_SSR=react`, or no variable at all, is `react-dom/server` for every page, as in 1.x. The value `string` of the previews is spelled `borgo`. [The page renderer](performance.md#the-page-renderer).

## BORGO_E2005

`"borgo"` in `package.json` says something that is not a setting: another key than `engine` and `navigation`, an engine that is neither `"intarsio"` nor `"react"`, or `"navigation": true` without `"engine": "intarsio"`. The message names what was found. Write `"borgo": { "engine": "intarsio" }`, with `"navigation": true` beside it if you want it, or take the key out. [Turning Intarsio on](intarsio.md#turn-it-on).

## BORGO_E2006

`borgo start` was told of another engine than the one its build was made with: a variable that says something else, or `--intarsio` on a build made without it. A start follows its build, so it needs neither. Take the variable the message names out of the environment of `borgo start`, or run `borgo build` with it. One variable is not refused: `BORGO_SSR=react` starts a build of Intarsio's with `react-dom`'s pages, [without building again](intarsio.md#back-to-react-dom). [Turning Intarsio on](intarsio.md#a-start-follows-its-build).

## BORGO_E2007

`.borgo/engine.json` is damaged, or it is missing from a build that had it: `borgo build` writes there which engine it was made with, and `borgo start` does not guess when it cannot read it. Run `borgo build` again. If the file came with an image or a copy, copy the whole of `.borgo/` from one build. A build made by a pre-release of 2.0 has no such file: build again. [Turning Intarsio on](intarsio.md#a-start-follows-its-build).

## BORGO_E2101

`borgo.Keep` was given a pattern that names no topic a history can be kept for: empty, `*` alone - every topic of the app, the ones written for one person among them - a star that is not the last character, or a start no topic can have (a comma, padding, more than 128 characters, bytes that are not UTF-8). A pattern is a topic, or the start of one followed by one star: `"feed"`, `"room:*"`. The process stops where `Keep` is called. [Realtime](realtime.md#a-topic-that-can-be-resumed).

## BORGO_E2102

`borgo.Keep`, or `Keep` of an `SSEHub`, was given options outside what can be kept: `Events` from 1 to 8192, `For` longer than nothing, `Bytes` from 0 (which is 1 MiB) to 2 MiB. The bounds are those of one socket's queue: a whole history is replayed to one subscriber. [Realtime](realtime.md#a-topic-that-can-be-resumed).

## BORGO_E2103

`borgo.Keep` was called twice with one pattern, or after `borgo.Serve` - events were already going out without a number; or `Keep` of an `SSEHub` was called twice, or after the hub published or served a stream. Call it once, in `init()` or where the hub is made. [Realtime](realtime.md#a-topic-that-can-be-resumed).

## BORGO_E2104

`BORGO_REALTIME_KEEP_BYTES`, `BORGO_REALTIME_KEEP_TOPICS` or `BORGO_REALTIME_KEEP_READERS` is not a whole number, zero or more. They bound what every kept topic of the process holds together, and the readers whose tokens were ended that it remembers - 64 MiB, 10,000 topics and 65,536 readers unset, `0` for no bound - and the boot refuses a value it cannot read rather than run with a bound nobody chose. [Realtime](realtime.md#what-bounds-a-history).

## BORGO_E2105

`BORGO_REALTIME_BUS_KEY` is set and shorter than 32 bytes. It signs the revocations instances hand each other over the app's bus, and a short key is a searchable one. Set the same value of 32 bytes or more in every instance - `openssl rand -base64 48` - or leave it unset in all. [More than one instance](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget).

## BORGO_E2106

`borgo.ReaderKey` was called twice, or after `borgo.Serve`. An account has one key, and sockets joined before it was declared are remembered by their session alone, which a revocation by key would not find. Declare it once, in `init()` or before calling `Serve`. [Realtime](realtime.md#when-someone-loses-access).

## BORGO_E3001

A form was posted to an `/api` route by a page of another origin. Said under `borgo dev`; production answers `403 invalid csrf token`. If the other origin is yours, mount the route `cross-site` and check the caller; behind a proxy, the proxy is changing the `Host`. [Security](security.md).

## BORGO_E3002

A request carries a session and no `borgo_csrf` cookie, with a body a form can send. Post the form to its page, with `<CsrfField />` inside, or send it with `apiFetch`. [Security](security.md).

## BORGO_E3003

A request carries two `borgo_csrf` cookies that disagree, which reads as no token: another app on the same host or on a parent domain set one. Clear the cookies of the host. [Security](security.md).

## BORGO_E3004

A form was posted straight to an `/api` route, which a form cannot do: it cannot set the `X-CSRF-Token` header. Post it to its page - `<form method="post">` with `<CsrfField />`, handled by the page's `action` - or send it from a script with `apiFetch`. [Security](security.md).

## BORGO_E3005

A request to `/api` that changes something has no `X-CSRF-Token` header: it was sent with `fetch`. Replace it with `apiFetch`, or the typed `api()`. [Security](security.md).

## BORGO_E3006

The `X-CSRF-Token` header does not match the `borgo_csrf` cookie: written by hand, or read before the cookie changed. Let `apiFetch` read it at the moment of the call. [Security](security.md).

## BORGO_E3007

A page's form was posted with no `__borgo_csrf` field. Put `<CsrfField />` inside the `<form>`. [Security](security.md).

## BORGO_E3008

The `__borgo_csrf` field of a page's form does not match the `borgo_csrf` cookie: the page was rendered before the cookie changed. Reload the page and post again; a field written by hand is replaced by `<CsrfField />`. [Security](security.md).

## BORGO_E3009

A page's form was posted by a page of another origin, which a page's `action` never takes. Behind a proxy, the proxy is changing the `Host`. [Security](security.md).

## BORGO_E3101

A Go handler asked to take its connection - `w.(http.Hijacker).Hijack()`, `http.NewResponseController(w).Hijack()` or `borgo.Hijack(w)` - after the response had begun: a status was set, a byte of body written, the response flushed, or a `Set-Cookie` staged in the header. The call returns `borgo.ErrCommitted` and the response is as it was: it completes as if nobody had asked. In 1.x the same call through `ResponseController` succeeded and dropped the status, the cookie and the body without a word. Take the connection before anything is written, and delete a cookie that is not meant to be sent. [Taking the connection](realtime.md#taking-the-connection).

## BORGO_E3102

A Go handler asked to take the connection of a request that has a body it did not read to its end. The bytes still on the connection would be the first the handler's protocol reads - a body chosen by the client, read as a frame. The call returns `borgo.ErrBodyUnread` and the response can still be answered. Read `r.Body` until `io.EOF` first, or answer the request without taking it. [Taking the connection](realtime.md#taking-the-connection).

## BORGO_E3103

A Go handler asked to take its connection while the process already held `BORGO_MAX_HIJACKED` of them (1,000 unless set; `0` is no limit). A taken connection has left every deadline borgo owns, so their number is what bounds them. The call returns `borgo.ErrTooManyHijacked`; answer `503`. If the number is right for the app, raise the limit; if it is not, a handler is keeping connections it should have closed - `borgo_hijacked_connections` on `/metrics` says how many are held. [Taking the connection](realtime.md#taking-the-connection).

## BORGO_E3104

A Go handler asked to take its connection while its server was shutting down. The server closes what its handlers took as it stops, and a connection taken after that would be one nothing closes. The call returns an error that is `http.ErrServerClosed`; answer the request, or let it end. [Taking the connection](realtime.md#taking-the-connection).

## BORGO_E3105

A Go handler asked to take its connection while the client's address already held its share: a tenth of `BORGO_MAX_HIJACKED` in connections handlers took (100 of the default 1,000), or `BORGO_MAX_CONNECTIONS_PER_CLIENT` with the relay's sockets and the event streams of the same address counted in. The call returns `borgo.ErrTooManyFromClient` and the response can still be answered; answer `429`. Without this bound one address could hold every place under `BORGO_MAX_HIJACKED`. [Taking the connection](realtime.md#taking-the-connection).

## BORGO_E3110

One of `BORGO_TLS_CERT` and `BORGO_TLS_KEY` is set and the other is not. The two turn TLS on together: one names the certificate chain, the other its private key. Refused at boot, because the alternative is a port served in the clear by a deployment that asked for https. Set both, or neither. [TLS at the front](deploy.md#tls-and-http2-at-the-front).

## BORGO_E3111

`BORGO_TLS_CERT` and `BORGO_TLS_KEY` do not load as a certificate and its private key: a file is missing or is not a file, is not PEM, or the key is another certificate's. The message carries what `crypto/tls` said and never the key. Refused at boot. [TLS at the front](deploy.md#tls-and-http2-at-the-front).

## BORGO_E3112

The file of `BORGO_TLS_KEY` is readable by its group or by others, so every process of theirs on the machine can read the private key. Refused at boot, on every system but Windows, where the mode of a file says nothing. `chmod 600` the file, owned by the user borgo runs as; a secret mounted by Docker or Kubernetes takes a `mode: 0400`. [Security](security.md#tls-at-the-front).

## BORGO_E3113

`SESSION_SECURE` is `0` or `false` while `BORGO_TLS_CERT` is set. The public port answers https only, and a session cookie without `Secure` would still be sent by the browser over plain http to whatever answers port 80 of the same name. Refused at boot; unset `SESSION_SECURE`, which is on by itself when the front serves TLS. [Security](security.md#tls-at-the-front).

## BORGO_E3114

The certificate files changed on disk and what they hold now does not load - a renewal caught half written, a file that is not a certificate, a key whose mode was opened, a pair that is not valid today. Nothing is refused: the certificate in memory goes on being served, the line is written to the log once a minute for as long as it is true, and the files are read again when they change. Look at what the renewal wrote. [TLS at the front](deploy.md#tls-and-http2-at-the-front).

## BORGO_E3120

`BORGO_LINK_DIR` names the directory that joins the front to the render service, and it cannot be used as written: the path is not absolute, does not exist or is not a directory; `BORGO_RENDER_URL` names a port beside it, which is a second answer to where the render service is; it is set under `borgo dev`, which joins its own halves over loopback; or the system is Windows, where a file's mode does not say who may open it, so nothing would keep other users out of the sockets. Create the directory (`mkdir -m 700`), owned by the user both halves run as, and name it by its absolute path in both; on Windows, and for one container, unset it - the loopback ports of 1.x are still the default. [Two containers](deploy.md#two-containers-the-split).

## BORGO_E3121

The directory of `BORGO_LINK_DIR` is writable by its group or by others. Whoever can create a file there can put a socket of their own where one half expects the other's, and is handed the key of the link with the first request. `chmod 700` (or `750`, `755`: readable is allowed), owned by the user both halves run as. [Two containers](deploy.md#two-containers-the-split).

## BORGO_E3122

`<BORGO_LINK_DIR>/render.sock` or `api.sock` is longer than 103 bytes, which is what a socket's address holds on macOS and the BSDs (Linux holds 107). The kernel would answer "invalid argument" and name neither the path nor the limit. Name a shorter directory - `/run/borgo` is what the documentation uses. The same limit holds for a `unix:` address in `BORGO_RENDER_URL`.

## BORGO_E3123

A socket of the link could not be bound. Either a process already answers on it - a second front, or a second render service, started on the same `BORGO_LINK_DIR`: the file is left alone and this one does not start - or something that is not a socket has the name, and is somebody's file that borgo does not remove. A socket file left behind by a process that was killed is not this error: a dial of it is refused, and it is replaced. One whose dial neither answers nor is refused within a second is: a process holds it, stopped (`SIGSTOP`, a debugger, a frozen cgroup) or with its queue full, and its socket is not removed under it. So is a front whose lock (`api.sock.lock`) another front holds, and a render service that finds, while it runs, that `render.sock` is no longer the file it made - it exits. Give each deployment a directory of its own, and keep it for the two sockets alone.

## BORGO_E3124

`BORGO_INTERNAL_KEY_FILE` names a file that holds no usable key: `BORGO_LINK_DIR` is not set (the file is the link's alone: with both halves under one `borgo start` the key is minted at every boot, so unset the variable), or it is missing or is not a regular file, it holds more than one line, the line is shorter than 32 bytes, or `BORGO_INTERNAL_KEY` is set to a different key beside it. The key is what each half checks on every request of the other, the same in both containers: `openssl rand -base64 48 > key`, mounted in both as a secret. At boot each half prints the first eight hex digits of the key's SHA-256, so that two halves holding different keys are read off two log lines. [Two containers](deploy.md#two-containers-the-split).

## BORGO_E3125

The front dialled the render service's socket and the process that answered runs as another user. On Linux the kernel says who listens (`SO_PEERCRED`), whatever the file's mode and whoever renamed what; on macOS and the BSDs the owner of the socket file is read instead. The connection is closed before anything is written on it - the first thing the front would have said is the key - the page is answered `503`, and the line is logged once a minute. Somebody replaced `render.sock`: look at who can write to the directory of `BORGO_LINK_DIR` and at what else mounts it. Both halves run as one user; a render service started as another is this error too.

## BORGO_E3126

The render service that answers this front was built from an `api/` with other routes, shapes or rules than the ones in this binary, so a page's loader may read a field the api no longer sends. The line has both [bridges](typed-bridge.md#two-builds-that-meet), this binary's first. For a minute the pages are served as before, which is the time a deploy takes to replace one half and then the other; past it they are answered `503`, `/readyz` answers `503` with `"failed":["bridge"]`, and this process goes on serving `/api` and the files - to whoever still reaches it: a balancer that follows `/readyz` takes the instance out whole, api included. It clears by itself within a second of the two being of one build again. If it does not, one half was never replaced: deploy both from one `borgo build`. A `dist/api` copied by hand beside another build's `.borgo` and `public/assets` is the usual way there.

## BORGO_E3130

`LISTEN_FDS` is set and cannot be followed: it is not a number, it is more than `1` - borgo has one public port and serves one handed socket, so the `.socket` unit has one `ListenStream=` - or the system is Windows, where no service manager hands a process a socket by descriptor. Unset `LISTEN_FDS` and `LISTEN_PID` and the port is opened by the process itself, from `PORT`. [A restart that refuses nobody](deploy.md#a-restart-that-refuses-nobody).

## BORGO_E3131

`LISTEN_FDS` is set, and `LISTEN_PID` names neither this process nor the `borgo start` that started it as its front (its parent, which says so in `BORGO_PARENT_PID`; no other ancestor is accepted). systemd sets the two for the service it starts; anywhere else they are leftovers - exported in a shell, inherited by a process started by hand - and descriptor 3 here is whatever this process happens to have open, never served on. Under systemd the unit's `ExecStart` is `borgo start` or the binary itself, with no wrapper in between: a shell script that starts borgo must `exec` it. Otherwise unset both.

## BORGO_E3132

The two variables say a socket was handed over as descriptor 3, and what is there is something else: not open, not a socket, not a stream socket, not of the internet family, or not listening. Nothing is served on it. The `.socket` unit wants one `ListenStream=` naming a tcp port (`ListenStream=443`, or `127.0.0.1:3000` behind a proxy); a unix socket, a datagram socket and `Accept=yes` are not what the front serves on.

## BORGO_E3140

A `//borgo:route` in `api/*.go` declares a guard - `permit=` or `limit=` - that this binary was built without: `api/borgo.gen.go`, which mounts them, is older than the directive. The route would answer everybody, so nothing is served. Run `borgo build` (or `borgo dev`), which writes the file again, not `go build` alone. `borgo check` says the same of the app's folder. The comparison needs the sources beside the process: an image that holds the binary alone is not covered. [Permissions](permissions.md#a-guard-the-build-did-not-write).

## BORGO_E3141

The front asked the render service for a route of `api/*.ts` and it has none with that pattern, those guards and those rules of its input. The two are of different builds: a deploy half way, or an image that holds `dist/` of one build and `api/` or `.borgo/` of another. The route is answered `503` and the Go routes go on. Run `borgo build` and start both halves from what it wrote; an image holds `api/*.ts` beside `.borgo/`, see [Upgrading](upgrading.md#the-typed-bridge). [Routes in TypeScript](typed-bridge.md#routes-in-typescript).

## BORGO_E4001

`client.config.ts` is not what the build can read: a key it does not know, `plugins` that is not a list of Bun plugins, a `define` borgo owns, a `shared` package named twice. The message names the key. [Client entries](client-entries.md).

## BORGO_E4002

A page file has a `[...param]` or `[[...param]]` segment that is not the last of its path. Move the catch-all to the end. [Pages and routing](pages-and-routing.md).

## BORGO_E4003

Two page files route the same address, such as `docs/[slug].tsx` and `docs/[path].tsx`: only one of them is ever reached. A warning; the build goes on. Delete or rename one. [Pages and routing](pages-and-routing.md).

## BORGO_E4004

Two page files are the page of one address because a folder in parentheses is a route group and no part of the address: `pages/(shop)/about.tsx` and `pages/about.tsx` are both `/about`. The build stops. Move or delete one of the two. [Pages and routing](pages-and-routing.md).

## BORGO_E4005

A folder of `pages/` named `(@name)` is a slot of the layout beside it, and this one is not what a slot can be: no `_layout.tsx` beside it, a name that is no prop name or is `children`, a slot, a layout or an error page inside it, no page for a route and no `default.tsx`, two files for one place, or a slot page that exports what only a page may. The message names the file and the case. A folder that is a segment of an address is spelled without the parentheses: `pages/@luigi/` is `/@luigi`. [Pages and routing](pages-and-routing.md).

## BORGO_E4006

An interceptor - `(.)name` or `(..)name` in a slot - is not written where, or for what, one can stand: the marker is not the first thing in the slot, `(...)` is used, `(..)` goes above `pages/`, no page has the address it intercepts, two files intercept one page in one slot, the page it intercepts says `hydrate = false` and the app is not built with [`BORGO_ENGINE=2` and `BORGO_NAVIGATION=1`](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1) - or is, and every page under the layout hydrates - or it is in a folder `@name` - a slot written without its parentheses, which is a segment of an address: rename the folder to `(@name)`. The message names the file and the case. [Pages and routing](pages-and-routing.md).

## BORGO_E4007

A folder in parentheses is a route group since 2.0 and no part of its pages' addresses, and a file of the app still names the address the folder had in 1.x. The build stops and lists each place, by file and line, with what to write. To keep the old address, rename the folder so that its name is not in parentheses. `bunx borgo upgrade` lists the same. [Upgrading](upgrading.md).

## BORGO_E4008

The `guard` export of a page, or of a layout above it, is not a function. Since 2.0 `guard` is a name borgo reads: it runs before the route's loaders and actions. Export a function, or rename an export that was the app's own. [Middleware and authorization](middleware-and-authorization.md).

## BORGO_E4009

A layout's loader returned a key that is the name of one of the layout's slots, and both would be the same prop. Rename the key or the slot folder. [Pages and routing](pages-and-routing.md).

## BORGO_E4100

`runtime.remote` of `images.ts` is not a list of addresses pictures may be fetched from: a line that is no address or pattern, a wildcard wider than one site's names (`*.com`), a scheme other than `https` or `http`, a number out of its range. Raised where `defineImages` is called and by the build; the message names the line. Write each as `"https://media.example.com"`, `"https://media.example.com/uploads/"` or `{ hostname: "*.example.com" }`. [Images](images.md#a-picture-from-another-site).

## BORGO_E4101

An `<Image>` names a picture of another site - a `src` that starts with `https://` or `http://` - that `runtime.remote` of `images.ts` does not list, or that is not spelled the one way `/_image` takes an address. Raised where the page is rendered, so the page fails instead of showing a picture that answers `400`. Add the site to `runtime.remote`, or write the address as a URL is written: lower-case scheme and host, the path percent-encoded. [Images](images.md#a-picture-from-another-site).

## BORGO_E4110

The `images` of an entry `entries()` of `sitemap.ts` returned are not what the image extension takes: not a list, an empty one or one of more than 1000, an address that is neither a path of the site nor an `http(s)` address, a path with a query, or an object with anything but `url`. Raised when the sitemap is computed, so `/sitemap.xml` answers `500` with the entry named in the log, and `borgo export` fails. Write each image as `"/photos/a.jpg"`, `"https://cdn.example.com/a.jpg"` or `{ url }`. [Sitemap](sitemaps-and-feeds.md#images-videos-and-news).

## BORGO_E4111

A video of an entry of `sitemap.ts` is not what the video extension takes; the message names the field. A video needs `thumbnail`, a `title` of at most 100 characters, a `description` of at most 2048, and `content` or `player`; the optional fields are held to the protocol's ranges, and a field that is not one of them - `thumbnail_loc` for `thumbnail` - is refused rather than left out. Raised when the sitemap is computed. [Sitemap](sitemaps-and-feeds.md#images-videos-and-news).

## BORGO_E4112

The `news` of an entry of `sitemap.ts` is not what the news extension takes: it is `{ publication: { name, language }, date, title }`, the language two or three letters, `zh-cn` or `zh-tw`. Also raised for an entry outside `pages/[lang]/` that names no language, for one listed in several languages that names one, and for a sitemap with more than 1000 articles: give `news` to the articles of the last two days only. Raised when the sitemap is computed. [Sitemap](sitemaps-and-feeds.md#images-videos-and-news).

## BORGO_E4120

A `.ttf`, `.otf` or `.woff` of `fonts.ts` cannot be made into the WOFF2 the build serves, or the WOFF2 made of it did not read back as a whole font: the file is damaged, or built in a way the converter does not take. The message names the file and what was wrong with it. Add `convert: false` to that file's entry to serve it as it is, as 1.x did, or give its `.woff2`. [Fonts](fonts.md#conversion).

## BORGO_E4121

A `subset` in `fonts.ts` names no character the file has: a range of another script, or a text the font does not cover. A subset is cut from what the file holds; it adds nothing. Name characters of the font, or leave `subset` out. [Fonts](fonts.md#cutting-a-font-to-its-characters).

## BORGO_E4122

A file with a `subset` cannot be cut for certain: its outlines are CFF (most `.otf` files), it is a colour or bitmap font, or it substitutes glyphs through tables the build does not follow (AAT, Graphite, MATH, or a GSUB lookup of a kind it does not read). The build refuses rather than publish a font with a hole in it; the message says which. Leave `subset` out for that file, or give a file that is cut already, with its `unicodeRange`. [Fonts](fonts.md#cutting-a-font-to-its-characters).

## BORGO_E4123

A file that `borgo font add --url` downloaded has other bytes than the ones `fonts.lock.json` recorded: it was replaced, edited or damaged. The message gives both sums and the address it came from. Restore the file from the repository; if the change is meant, run `borgo font add --url` again with `--force`, which pins the new bytes. [Fonts](fonts.md#a-font-from-an-address).

## BORGO_E4124

`fonts.lock.json` is not what `borgo font add --url` writes: not JSON, not version 1, or an entry without its `url`, `sha256` and `size`. Restore it from the repository, or delete it and add the fonts again. [Fonts](fonts.md#a-font-from-an-address).

## BORGO_E4125

`borgo font add --url` refused the address before or while asking it: not `https`, a name and password in it, a host that resolves to this machine or to a private network, a redirect to any of those, or more than three redirects. A font is downloaded from a public `https` address; one of a private network is copied by hand into `fonts/`. [Fonts](fonts.md#a-font-from-an-address).

## BORGO_E4126

The address answered something that is not one whole font: an error status, more than 8 MiB, a page of HTML, a font collection, or bytes the build's own check of a font file refuses. Nothing was written. Give the address of the `.woff2`, `.woff`, `.ttf` or `.otf` file itself - a stylesheet address of a font service is CSS, not a font. [Fonts](fonts.md#a-font-from-an-address).

## BORGO_E4140

`images.ts` sets `crop`, for all of `images/` or for a folder, and the app has no sharp: Bun's own encoder, which makes the sizes without it, cuts no image. The build stops rather than publish the image whole, in other proportions than the page reserved. `bun add -d sharp`, or take `crop` out. [Images](images.md#a-crop).

## BORGO_E4141

An animated GIF or WebP of `images/` has more than 1000 frames, more than 100 million pixels over all its frames (width by height by frames), or lasts more than 300 seconds. Read from the file's own blocks, before a frame is decoded. Stops the build for a `.webp`; said as a warning for a `.gif`, of which no sizes are made, so importing it fails. Shorten it or make it smaller, or serve it as a video from `public/`. [Images](images.md#an-image-that-moves).

## BORGO_E4142

An image of `images/` is animated and the app has no sharp: Bun's own encoder writes no animation. A warning; no sizes are made of the file, so importing it fails. `bun add -d sharp`, or keep the animation in `public/`. [Images](images.md#an-image-that-moves).

## BORGO_E4143

The animations of `images/` that this build would have to make are, together, more pixels over their frames than a build makes: 2 billion - twenty of the largest animation - or `animationBudget` of `images.ts`. Each is within [what one animation may be](images.md#an-image-that-moves); the sum is the hours of an encoder a folder of them asks for. Like `BORGO_E4141`, a `.gif` is a warning and is left, and a `.webp` stops the build. What a build made stays in the cache and is not counted again: build once more, raise `animationBudget`, or keep the files in `public/`. [Images](images.md#an-image-that-moves).

## BORGO_E4150

With `BORGO_ENGINE=2`, a page that says `hydrate = false` is rendered from server components, and a module that begins with `"use client"` is where the browser's part starts. The build stops when it cannot make such a module a boundary: the page, one of its layouts or one of its slots itself begins with `"use client"` (a page of client components is a page without `hydrate = false`), or the module is CommonJS, whose exports the build cannot read (a package that ships an ES build is taken by that one; otherwise import it from a module of the app that begins with `"use client"`), or the app has no `oxc-parser`, which reads the modules, or a client component's file exports `hydrate` as something else than [`export const hydrate = "visible"`](client-navigation.md#react-only-when-a-component-is-near), written out. The message names the file. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4151

A server component gave a client component (a module that begins with `"use client"`) a prop that cannot be written into the document and read back in the browser: a function, a symbol, a bigint, a number JSON cannot write, `undefined` in a list, an instance of a class (a `Date`, a `Map`, a promise, one of the app's own), an object that holds itself, or data nested more than 128 levels deep (plain React renders such a prop; here it is the page's error — a limit of this engine, kept as a bound on what one prop may cost). The message names the prop by its path, `props.items[2].onClick of <Menu>`. Text, numbers, booleans, `null`, lists and plain objects of those cross; an element crosses as markup the server rendered. Pass the data and let the client component make the function or the object from it. A key named `__proto__` in the data is left out, on the server and in the browser, as React's server components leave it out. The page answers as any page whose render threw. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4152

`<OnlyIfDrawn>` was drawn by a server component. It guards the children a server component passes to a client component — they are then rendered and sent only where that component draws them — and for that it stands among the children of a client component: as the prop itself, `<Gate allowed={ok}><OnlyIfDrawn><Secrets /></OnlyIfDrawn></Gate>`, beside a sibling, in a list, in a Fragment, inside an element or under a server component that is itself among those children. With no client component around it, it would guard nothing and what it holds would be sent, so the page fails instead. Move it into the children of the component that decides. [Client navigation](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn).

## BORGO_E4153

A line of `borgo dev`, once per component and page, not a failure. A client component was given server children — `children`, or an element in any other prop — and did not draw them while the server rendered it. They were rendered and sent all the same - the markup they hold inside a `<template>` after the component, and what of each child is its first level (its tag, its props, a text that is all it holds) in the page's script - so that it can show them later without asking the server: a closed dialog, the tabs that are not selected. Anyone who views the page's source reads them. If that is what you meant, nothing is wrong. If the component is a gate — a paywall, a role check, a feature flag — it hides nothing: decide on the server what to pass (`{user.admin ? <Secrets /> : null}`), or wrap the children in `<OnlyIfDrawn>`, and they are neither rendered nor sent unless drawn. In production nothing is logged; `BORGO_SSR_STATS` counts it per route as `undrawn`. [Client navigation](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn).

## BORGO_E4154

A line of the server's log, once per page and reason, not a failure. A page with `"use client"` boundaries was rendered by `react-dom/server` where the page renderer was asked for: the renderer is off (`BORGO_E4201`), the page uses something it does not take (`BORGO_E4202` names it), `BORGO_SSR=react` is set, or the server was started without `BORGO_ENGINE=2` on a build made with it (the line then says `BORGO_SSR=react` too: it is what an unset variable means). The page is the same page — the same markup, the same props sent, every boundary answers — and the browser hydrates it as it does a page of the page renderer; what is lost is the speed of that renderer. Not printed under `borgo dev` unless it draws with [Intarsio](intarsio.md), nor for the first pages of a process, rendered while the page renderer loads. `BORGO_SSR_STATS` counts it per route as `handedBack`. [Client navigation](client-navigation.md#one-page-whatever-renders-it).

## BORGO_E4155

A warning of `borgo build` and `borgo dev` with `BORGO_ENGINE=2`, not a failure. A component written in a module without `"use client"` is a client component of a server page because a client module exports it again (`"use client"; export { UserRow } from "./UserRow"`), and a server module of the same page also imports it straight from the module that wrote it. It is one value, and a boundary is known by its value: the direct use is rendered as a boundary too, and the props it is passed there — a whole database record, say — are sent to the browser, or refused with `BORGO_E4151`, although nothing in that server module imports a client module. Import the component from the client module everywhere, or write `"use client"` at the top of the module that defines it. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4156

With `BORGO_ENGINE=2`, a client component of a server page — a module that begins with `"use client"`, or a module it imports — imports `Island` from `borgo-framework`. An `<Island>` is a component hydrated alone on a page that is otherwise not hydrated; what a client component draws is hydrated with it already, and the entry of a server page registers no islands for its boundaries, so in the browser the island would fail or be hydrated twice. The build stops and names the file. Inside a client component, import the component and render it directly, without `<Island>`; an `<Island>` stays where a server component draws it. An import written `import * as borgo from "borgo-framework"` is not read for it. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4157

A module that reaches a browser bundle imports `borgo-framework/permissions`: a page that hydrates calls `can()` in its component, a `"use client"` module or an island imports it, a file of `client/` does. The check belongs to the server, and a browser's user can edit whatever a browser runs. The build names the file. Ask in the page's `guard` or `loader` — both are taken out of the browser's bundle, and the import goes with them — and hand the component the answer; or ask in a server component of a [server page](client-navigation.md#server-pages-borgo_engine2). [Permissions](permissions.md).

## BORGO_E4158

A question about a [permission](permissions.md) - with the `can` a loader, an action, a guard, a kept component or a route is given, with that of `usePermissions()`, or with the one of `borgo-framework/permissions` - whose answer nobody waits for, or nobody reads: `if (can("x"))`, `const ok = can("x")` and then `if (ok)`, `const isAdmin = () => can("x")` and then `if (!isAdmin())`, `rows.filter((r) => can("x", r.id))`, `await denied("x")` as a statement. `can` answers a promise, and a promise is truthy, so each of these lets everybody through. So does the list `canEach` answers, read as one yes or no, `if (await canEach("x", ids))`, and the one `Promise.all` does. So is a question in an async callback of `forEach`, which waits for nobody: what it throws refuses nothing. Also `requires()` called inside a loader, where it only makes a guard, and a question asked as the module loads, which would be about whichever request came first. The line names the file, the line and the column. Write `await can("x")`, or keep the promise and await it where it is read; for several, `const [a, b] = await Promise.all([...])`; for a list, `const may = await canEach("x", ids)` and filter by it. Said by `borgo build`, `borgo dev` and `borgo check`. [What is followed and what is not](permissions.md#a-question-has-to-be-awaited).

## BORGO_E4159

Code for the browser reaches a file of `api/` that declares no route, or `borgo-framework/server` itself. In an app with routes in TypeScript a page may import a file of routes, and is given one call for each; every other file under `api/` is the server's, and the build stops rather than send it to a visitor - also when the import goes through a file of `lib/`. The message names the file. Move what both sides need to `lib/`.

The same code when a script made for the browser *would hold a route of api/ as the server runs it*: the build searched what it had made and found one, handler and all. Something reaches `borgo-framework/server` by a way that is not a plain import - a copy of the file, a bundler plugin of the app that rewrites it. Nothing of that build is published. [Routes in TypeScript](typed-bridge.md#routes-in-typescript).

## BORGO_E4160

An [island of another framework](adapter-islands.md) cannot be built. The message says which of these it is: an entry of `adapters` in `client.config.ts` that is not an adapter (`svelte` for `svelte()`), two adapters for one ending, a package the framework needs that is missing or older than the adapter takes, two files of `islands/` that would be one island, or a name an island cannot have.

## BORGO_E4161

An `<Island>` of [another framework](adapter-islands.md) was given a prop that is not data. Its props are written into the document and read back by the browser, so a function, a `Date`, a `Map`, a class instance, a React element, a `bigint` or `NaN` would arrive as something else or not at all. The message names the prop. Pass what it is made of - a date as its ISO string, a handler not at all: the island has its own.

## BORGO_E4162

A line of the server's log. An island of [another framework](adapter-islands.md) threw while it was rendered on the server. The page was sent with that island empty, and the browser mounts it from nothing. The error follows the line, and `onServerError` is told of it. If the component cannot be rendered without a window, draw it with `client="only"`.

## BORGO_E4163

A warning of the build. A module an island of [another framework](adapter-islands.md#on-the-server) is made of holds something at its top that changes: a `$state`, a `ref()`, a `writable()`, a `createSignal()`, a `let` one of its functions assigns. In the browser a module belongs to one visitor. On the server it is one for all of them, and what a page writes there while it is drawn is in the next visitor's page. Make it inside the component, or pass it as a prop. If it is written only in the browser, by a click or an effect, nothing is wrong. The warning is a help and not a guard: [most ways of making such state](adapter-islands.md#on-the-server) it does not see.

## BORGO_E4170

[`react-compiler.json`](react-compiler.md#turning-it-on) is not what the build can read: it is not JSON, it has a key that is neither `compile` nor `memo`, a list of names is not a list, or a file is not written as its path from the app's root with `/` and its `.ts` or `.tsx`. The message says which. Correct the file, or remove it: without it React Compiler is off.

## BORGO_E4171

[`react-compiler.json`](react-compiler.md#turning-it-on) names a file that is not there, a function its file does not have at its top, or one that cannot be what is asked: neither a component nor a hook, `async`, already in `memo`, or, for `memo`, called as a function in its own file or read above the line it is written on. Usually the function was renamed or moved. The message has each one, and the names the file does have. `borgo build` stops; `borgo dev` says it and builds without that name. Write the new name, take the old one out, or run `borgo compiler` to see what it would name.

## BORGO_E4172

A warning of the build. React Compiler was asked for this function, by name or by a `"use memo"` in it, and does not take it: the message says the line and why, in the compiler's words. The function stays as it is written and works as it did, with nothing gained. Change what the message names - a ref read while drawing, a `finally` without a `catch` - or take the name out of `react-compiler.json`. [What it does not take](react-compiler.md#limits).

## BORGO_E4173

The app asks for [React Compiler](react-compiler.md) and does not have it: the package `oxc-transform-react` is not installed, is of a minor borgo was not tested with, or did not load, which happens when it was installed without optional dependencies or for another platform. Run the line the message gives, `bun add -d oxc-transform-react@0.164.0`. The package is needed where the app is built, not where it runs. To do without it, remove `react-compiler.json`, or leave in it only `memo`.

## BORGO_E4174

A warning of the build. [`react-compiler.json`](react-compiler.md) names a file that no page, island or client component brings to a browser: what is named in it is compiled for nobody. The page that used it exports `hydrate = false` now, the import is gone, or the component is drawn by the server alone. Take the file out of `react-compiler.json`.

## BORGO_E4180

A warning of `borgo dev` and `borgo build`, with either engine. A page that says `hydrate = false`, or `pages/_500.tsx`, draws a component that needs the browser: it calls `useState`, `useReducer`, `useEffect`, `useMutation` or another hook of state or effects, it is a class component with `setState` or `componentDidMount`, or it puts a function on an element, as in `<button onClick={...}>`. React draws the component on the server and the browser is sent no code of it, so the page looks right and the button does nothing. The line gives the file, the place, the component and the pages that draw it. In `borgo dev` every build says the lines again, those of a page that was not touched as well, until they are mended; the page itself says each of them once in a tab.

- **With [Intarsio](intarsio.md)**, move the part that needs the browser to a file that begins with `"use client"`, and render it from the page.
- **With the default engine**, make it an [island](client-navigation.md#islands). There `"use client"` does nothing by itself.
- **Or let the page hydrate**: delete `export const hydrate = false`.
- **In `_500.tsx`**, which is never hydrated, use a link or a form.

It is a warning and not an error because the page is right as far as it goes: a component written for a page that hydrates may be shown on this one as a picture of itself. Nothing is said of a component that also reaches the browser by a page that hydrates, an island or a client component, of the hooks that work on a server (`useId`, `useMemo`, `useContext`, `use`, ...), of a state whose setter is not taken, of a handler that is only passed on (`onClick={props.onClick}`), or of the components of a package. A function given to a client component is [another mistake](#borgo_e4151).

A wrong warning costs more than a missing one, so where the source leaves a doubt nothing is said. Not caught: a handler in a spread (`<button {...props}>`) or one that may be nothing (`onClick={busy ? undefined : save}`), React taken apart inside of a function (`const { useState } = React` in a component), a component picked by a computed name (`all[kind]`), and one loaded by a `lazy()` whose `import()` has a `.then`.

## BORGO_E4201

The page renderer was asked for (`BORGO_SSR=borgo`, or `BORGO_ENGINE=2` for its server pages) and is off for this process: every page renders with `react-dom/server`, as in 1.x and as without the variable. Printed once at boot with the reason: a React the renderer was not compared on, a React whose internals are not shaped as it expects, or a test page it did not render byte for byte like `react-dom/server`. Pages are correct and merely not faster. Install a React the release names, or take `BORGO_SSR=borgo` away (`BORGO_SSR=react` beside `BORGO_ENGINE=2`) to stop the line. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4202

A page was handed back to `react-dom/server`: it uses something the page renderer does not take, named in the line (a `SuspenseList`, a hoisted `<title>`, a function as a form's `action`, a tree deeper than the stack, …). The page is correct. Its components ran twice in that request; the route then goes straight to `react-dom/server` and is tried again later — after 30 seconds the first time, twice as long after each refusal that follows it, an hour at most, and from 30 seconds again once the renderer has rendered the route — because what was refused may have come from one request's data. Printed once per page and cause; `BORGO_SSR_STATS` counts every time under `refusals`. Never printed by an app that did not turn the renderer on (`BORGO_SSR=borgo`, or `BORGO_ENGINE=2` for its server pages). [The page renderer](performance.md#the-page-renderer).

## BORGO_E4203

The page renderer met something it does not take after the first bytes of a page were sent, inside a `Suspense` boundary that finished late. That response left the boundary to the browser, which renders it as it renders a boundary that failed on the server; the page's `onError` heard it, so a shared copy is not stored. The route is `react-dom/server`'s for ten minutes or more before it is tried again. A page that exports `hydrate = false` never gets here: with nothing in the browser to render the part, such a page is rendered by `react-dom/server` whenever a part of it is still waiting when its shell is ready. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4204

`BORGO_SSR_STATIC=1` is set and the static-segment transform is off for this process: its parser, `oxc-parser`, could not be loaded (a platform it has no binary for, an install without optional dependencies) or a file could not be transformed. Page modules load as written and render as without the variable. Install with optional dependencies on the platform that runs the app. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4210

A component made with `keep()` of `borgo-framework/keep` read something that is not in its key: the session, a cookie, a permission, a React context the page provides around it, an async context that holds a value of the request; or the app's api answered it with what is one visitor's, or with a cookie; or a `can` it was not given was asked in it, one that somebody kept in a variable, or that of another page whose callback it ran; or a prop cannot be part of a key. A copy of it would be shown to others, so none is kept. The line names the component, its file, what it read, through which call, and what to write instead. Under `borgo dev` it is the error of the page. In production the page is served: the component is drawn in its place for that request, as if `keep` were not there, and the line is logged once for each component and cause. A page kept with `revalidate` that has such a component in it is not kept either.

What to do is one of four things. Declare it, `per: ["visitor"]`, `"language"` or `"theme"`, or `can` for a permission: it is then part of the key, and each has a copy of its own. Pass it as a prop. Call a handler that does not ask who is there. Or do not keep that component. An `api/middleware.go` that reads the session of every request marks every answer: [`borgo.IsFill`](api-reference.md#cache-invalidation) says which calls to skip the **read** for. Never skip the **refusal**: `if !borgo.IsFill(r) { requireSession(w, r) }` answers a protected route to nobody, and that answer is then kept for everybody. A middleware that lets a request through only with a session goes on answering `401` to a fill that has none. An async context that says nothing of the visitor, a tracer's, is allowed with `ignoreContext(storage)`.

"Asked … with a can it was not given, … or ran the callback of a page that did" has two causes. A `can` kept in a variable of a module is a mistake: take the one the component is given. A component that settles a batch other pages wait in is none: they are answered, this copy is not kept, and one drawn when nobody waits is. A batch that gives each page a promise, in place of a list of functions it calls, runs nothing of theirs.

"Waited for something that another request settled" is a component that waits, with `use()` or as a child, for an object with a `then` of its own that a package shares between requests. Wait for a promise made in the component.

**What no message can tell you: a batch shared by several visitors.** A `DataLoader` made once at the top of a module gathers the keys of every request that is waiting and asks for them all with the session of whichever came first. A kept component that awaits it may be given, and keep, what was read as somebody else. So may any page, kept or not; a copy makes it last. Make one for each request, as DataLoader's own documentation asks: in a kept component with `ctx.once("loader", () => new DataLoader(...))`. The same holds for any value at the top of a module that a request fills, and for a callback a package bound to a request (`AsyncLocalStorage.snapshot`, `AsyncResource.bind`) and calls after an `await`.

So does a queue that starts a job from the end of the one before it, as `bottleneck` does: the job runs as part of the request that was ahead, and an e-mail a kept component renders in there reads that visitor's async context. Read what the job needs before it is queued and pass it, or queue `AsyncResource.bind(job)`.

## BORGO_E4211

A call of `keep()` that cannot be. Its name is not letters, digits, `_`, `.`, `/` and `-` (64 at most), or another component of the app has it: a name is in the key of its copies, so two components may not share one. Its `revalidate` is no positive number and not `"manual"`, its `tags` are no names, its `per` holds something else than `visitor`, `language` and `theme`. The app runs without `BORGO_ENGINE=2`, whose server pages it is for. Or a kept component is drawn by a render that is no page's of borgo's: it cannot be said who it is for. Or it is called while requests are being answered: call it at the top of a module that a page imports, never inside a component, a loader or a function. The message names the component and the module.

## BORGO_E4212

A module that reaches a browser bundle imports `borgo-framework/keep`: a page that hydrates, a layout such a page shares, a `"use client"` module, an island or a file of `client/`. A component is kept on the server, for the [server pages](client-navigation.md#server-pages-borgo_engine2) of `BORGO_ENGINE=2`. The build names the file. Draw the kept component in a page that exports `hydrate = false`, outside of its client components.

## BORGO_E4213

Something asked whose page is being drawn - `can()` or `usePermissions()` of [`borgo-framework/permissions`](permissions.md), a component made with `keep()` - where borgo cannot tell, and an answer could be another visitor's. It is refused instead. Borgo can tell in a page it draws, and in code that is in no React render: a guard, a loader, an action, an api route. The message says which of these it is.

## BORGO_E4214

A component made with `live()` answered with a `Response`, a redirect most of the time, or called a route of the api that set a cookie. A live component of a kept page is drawn when the page's status and headers have left, so neither can reach the browser. Its fallback is shown, the rest of the page is whole, and the message names the component and, for a cookie, the route. The same component on a page that is not kept is refused in the same way, so that it does not work on one page and fail on another.

- To send a visitor elsewhere, do it in the page's `guard`: it is asked before the first byte, on a kept page too.
- To set a cookie, call that route from the `guard`, or from the browser.

## BORGO_E4215

A page that exports `revalidate` and shows a component made with `live()` is drawn for each request and not kept. Nobody is shown anything wrong; the page costs a whole render each time. The message says why:

- **The rest of the page read its visitor**: the session, a cookie, the country, or a route of the api that read the session. That part is everybody's. Read it in a live component.
- **The live component needs its page**: it holds a client component or an `<OnlyIfDrawn>`, or it reads a React context that something on the page may provide. The first visitor who meets it is shown the fallback, or by a [navigation by data](client-navigation.md#going-between-server-pages-without-a-document-borgo_navigation1) has the document loaded, and for the next minute the page is drawn whole for each request. Then it is kept again, since it may have been one visitor's branch that needed it. Use an `<Island>` for what runs in the browser, and pass the value of a context as a prop.
- **Its fallback could not be replaced**: it stands inside a client component, the `<head>`, an `<svg>`, a `<select>`, or the fallback holds an island.
- **Its props cannot be kept with the page**: they are what a kept component's may be - text, numbers, booleans, null, arrays and plain objects.
- **`borgo export`** refuses the page, since a file has nobody to ask, and publishes nothing. Take the component out of that page, or give the page `revalidate`: it is then left out of the export, and served by `borgo start`.

## BORGO_E4216

A page that exports `revalidate`, and shows no component made with `live()`, read the session while the copy of it was drawn that everybody is given. Nobody is signed in there, so whoever is signed in may see the page of who is not. A loader that copies its whole context, as `({ params, ...rest })` or `{ ...ctx }`, has read the session too, as far as borgo can tell: if it does nothing with it, take what it needs by name and the warning goes. Nothing of a visitor is in the copy, and the page is kept as before: this is a warning, once for each page. Read the session in a [live component](kept-components.md#live-a-part-of-a-kept-page-that-is-each-visitors), or in the browser; or drop `revalidate`, and the page is drawn for each request.

## BORGO_E4217

[`useApi()`](typed-bridge.md#in-a-server-component) gives a server component the client of its page's visitor. Where it cannot be said whose page it is, or where the browser would run the same code, it throws instead of answering. The message says which of these it is:

- **"where no component is being drawn"**: it was called after an `await`, in a callback, or in a function that no component calls. Call it on the first line of the component and keep what it returns: `const api = useApi()`.
- **"is called in a function that is handed to ..."** and **"is called after an await"**: the same, found by `borgo build`, `borgo dev` and `borgo check` in the source, with the file, the line and the column. The first may answer as another visitor, so it is not left for the page to find out. Move the call to the top of the component, and use `api` in the function.
- **"outside of a server page"**: the page does not export `hydrate = false`. The browser draws such a page too, and has no visitor's session to hand out. Ask in the page's `loader`, and use what it returns.
- **"in a client component or an island"**: the same reason, inside a server page. Ask in the server component above it and pass the answer as a prop, or call the imported `api()` from an event or an effect.
- **"in a render the app started itself"**: an e-mail, a PDF or a fragment drawn from inside a page. Ask before that render, and pass it the answer.
- **"is no GET"**: a page may be drawn more than once, for one visit, so a component only reads. Write in an [action](pages-and-routing.md#form-actions), in the loader, or in the browser. Until it is moved, nothing is sent.
- **"when the page it was given for was over"**: the client was kept in a variable of a module, or handed to something that outlives the page. It carries the session of that page's visitor. Call `useApi()` in each component that asks.
- **"with the client of another page"**, a line of the log: the same mistake, made while the other page is still being drawn, by a page that `revalidate` keeps for everybody. What the client answers is one visitor's, so that copy is not kept.

## BORGO_E4218

A component under `<Suspense>` asked a route of your api with [`useApi()`](typed-bridge.md#in-a-server-component), and the answer set a cookie. The first part of the page had already been sent, and the headers with it, so the browser does not get that cookie. The component has its answer, and the page is drawn. The line names the page, the route and the name of the cookie. Ask that route in the page's `loader` or `guard`, which run before the first byte; or do not set a cookie in the answer to a `GET`. A component that is not under `<Suspense>` is drawn before the headers leave, and its cookies reach the browser as a loader's do.

## BORGO_E4220

`borgo dev` with [Intarsio](intarsio.md): the page Intarsio drew is not the page `react-dom` draws, and the two must be the same. The line names the page and the place, and shows both sides. This is a fault of borgo's and not of your page: please report it, with the component. Until it is put right, `BORGO_SSR=react` draws the app's pages with `react-dom`. The flag `--intarsio` is heard before the variable, so leave the flag out. Said once per place, until you save a file. Not said of a component that gives something else each time it runs, such as the hour. `BORGO_DEV_COMPARE=0` turns the comparison off. [The second drawing](intarsio.md#the-second-drawing).

- **A render your code starts itself**, for an e-mail or a fragment: any stream or prerender of `react-dom`, `renderToString` of `react-dom/server.node`, a renderer of a package. It is no page of borgo's, and one that waits may go on in the request of somebody else. Ask before it, and pass the answer as a prop: `const may = await can("tasks.delete", id)`, then `renderToReadableStream(<Mail may={may} />)`. The `can` a loader is given, or `usePermissions()` of the page, may be passed itself: it is that request's wherever it is called. A render in which nothing asks is as it was, in a component, a loader, an action or an api route. `renderToString` of `react-dom/server` is over before it returns, belongs to whoever calls it, and may ask.
- **A React that borgo cannot follow**: at start borgo draws a small page with `react-dom/server` that waits and is gone on with from elsewhere, and looks whether it can still tell whose it is. If it cannot, an app that imports `borgo-framework/permissions` or `borgo-framework/keep` does not start, and the message names the version of React. In one that imports them later, when it is already running, each question is refused, and so is every page that exports `hydrate = false` and that `react-dom/server` would draw. Use the version of React that `borgo-framework` names in its `package.json`.
- **A second React**, a line of the log at start, and a failure of [`borgo doctor`](dev-experience.md): a package is installed with a copy of its own. Borgo refuses what that copy draws if it was loaded when the app started. If it is loaded later borgo does not see it draw, and a question asked in there may be answered with another visitor's. Install one version for all, with `overrides` in `package.json`.
- **Two Reacts, or two builds of `react-dom/server`, that both draw pages of borgo's in one process**, which no app does by itself: only code that uses the internals of `borgo-framework` can. Borgo follows the first and refuses the other: its questions, and its pages that export `hydrate = false` in an app that asks. The log says it once. The pages of the first go on as they were. A test that loads React anew in one process and starts the server again is such a case: give each start a process of its own.

Two things borgo cannot see, and does not refuse, because JavaScript and React give no sign of them. In both, ask before and hand the answer over, or use the `can` you [are given](permissions.md#at-each-door), which looks nobody up.

- A callback with no `await`: in `batch.then(() => can("x"))` the function is run by whoever settles the batch, maybe another visitor's request. `await batch`, then ask.
- An effect or a lifecycle method (`useEffect`, `useLayoutEffect`, `componentDidMount`) of a document that `@react-pdf/renderer`, `ink` or another renderer made with `react-reconciler` draws on the server. They run after the drawing, in a queue all requests share. Pass the answer to the document as a prop.

## BORGO_E5001

`borgo upgrade` was run outside the root of a borgo app: no `borgo-framework` in `package.json` and no borgo module in `go.mod`. Run it where `package.json` is. [borgo upgrade](dev-experience.md#borgo-upgrade).

## BORGO_E5002

`borgo audit` was run where it cannot read an app: no `package.json` that names `borgo-framework`, or a file given with `--env` that is not there. Run it in the app's root. The command exits `2`, apart from the `1` of a finding. [borgo audit](security.md#borgo-audit).

## BORGO_E5003

`borgo audit --accept` was refused, or `borgo-audit.json` cannot be read. An acceptance names a finding the app has now, as the report prints it - `config/compose-port-public@docker-compose.yml`, the id and the file - and says why with `--reason "<text>"`. The file is `{ "version": 3, "accepted": { "<id>@<file>": { "reason": "...", "date": "...", "salt": "<32 hex>", "count": 1, "pins": ["<16 hex>"] } } }`, as `--accept` writes it, and the command exits `2`; one that does not parse, or an entry with no count, more pins than its count or a field `--accept` does not write, is refused rather than read as "nothing accepted". `--accept` is also refused for a folder audited from outside: an acceptance is written in the project itself. [Accepting a finding](security.md#accepting-a-finding).

## BORGO_E5005

`borgo audit <path>` was given a path that is, or passes through, a link: a symbolic link, a junction or a mount point at one of the names the path adds below the folder the command was started in. The message names it. Which folder a run audits, and whether it is taken as your own, is decided from the text of the path you typed; a link at one of its names would let the tree you are looking at decide both - send the reads to another folder or to a share, or make its own folder pass for yours. Audit the folder the link points to by its own path. The command exits `2` and reads nothing. [What it executes, and whom it asks](security.md#what-it-executes-and-whom-it-asks).

## BORGO_E5006

`borgo reload` was refused and nothing changed: the server answers with the build it had, and the command exits `1`. The line above says why, one of these.

- **`dist/api` is not the program that is running**, or **the new build has another api**. Something changed in Go, or in the routes `api/*.ts` declares, and both are in the Go binary, which a reload does not replace. Restart `borgo start`.
- **The build here is not whole**, **a borgo build is running, or was stopped before its end**, or **the last build failed at its Go side**. Run `borgo build` to its end, then reload. After two builds at once, one of them killed, that is one more build, and it is asked for.
- **The new pages do not start.** A page, or something it imports, throws while it is loaded; the message is there, and the stack is in the server's log. The old pages never stopped.
- **Another borgo build has run since, or is running.** The files changed while the new processes were starting: reload again.
- **Another reload is under way.** One at a time.
- **The front and the render service are two commands**, or **`BORGO_LINK_DIR` is set.** There is no reload there: [what to do instead](deploy.md#what-a-reload-does-not-do).

[A new build without a restart](deploy.md#a-new-build-without-a-restart).

## BORGO_E5007

`borgo reload` found no server to ask, and exits `1`. A `borgo start` that serves this folder listens on `.borgo/control/reload.sock`: run the command in the app's root, on the machine or in the container that serves it. If the server is up and there is no socket, the reason is in its log at startup. If another server on the same folder has just ended, the one that is left takes the socket within 15 seconds, and says so in its log.

When the message says the folder belongs to somebody else, or is open to other users, nothing was sent. The folder is made by `borgo start` for its own user alone; run `borgo reload` as that user (`sudo -u www-data bunx borgo reload`), or as root. [Who may reload](deploy.md#who-may-reload).

If it says the server ended the call without an answer, the server stopped or was killed during the reload. A service manager starts it again, on the new build. `borgo_build_info` in `/metrics` names the one it serves.

## BORGO_E5004

A file given to `borgo openapi diff` is not a document it can compare: it is not there, is over 16 MiB, parses neither as JSON nor as YAML, writes a key twice, in JSON or in YAML (a contract is not read by picking one), is not OpenAPI 3.x - a Swagger 2.0 document is converted first, by the tool of your choice - or has a `paths`, a path item, an operation, a body or a schema of the wrong JSON type, which is named. The command exits `2`; `1` is a breaking change or one it could not judge, and `2` is also a comparison that stopped at one of its bounds. [borgo openapi diff](typed-bridge.md#comparing-two-documents-borgo-openapi-diff).

## BORGO_E6001

`react` or `react-dom` is older than the floor `borgo-framework` asks for. `borgo doctor` prints the command: `bun add react@^19.3.1 react-dom@^19.3.1`. [Upgrading](upgrading.md#floors-and-dependencies).

## BORGO_E6002

bun is missing from PATH, does not answer, or is older than the floor. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6003

The bun the render service would run is missing or older than the floor. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6004

The bun on PATH is a shim that starts another bun. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6005

A second bun of another version is on PATH. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6006

engines.bun of package.json cannot be read, or asks for less than borgo does. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6007

go is missing from PATH, does not answer, or is older than the floor. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6008

A node on PATH that a tool may pick in place of bun. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6009

docker is missing or its server does not answer. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6010

The public port is not a port, or is in use. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6011

The api's internal port is not a port, or is in use. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6012

The disk has too little free space for an install and a build. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6013

The dev api binary cannot be replaced: a process holds it. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6014

The generated api types are missing or older than a file of api/. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6015

The dependencies are not installed. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6016

The installed react, react-dom or borgo tooling does not fit this borgo. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6017

images/ is used and no image encoder is installed. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6018

A page declares a card and the card renderer is not installed. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6019

A folder the build writes into is not writable. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6020

The browsers of Playwright are not installed. `bunx borgo doctor` prints what it found and the command that fixes it; a check that is a note and not a failure never counts towards the exit code. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6021

A folder of `pages/` is in parentheses. A note: since 2.0 it is a route group, and its pages answer at the address without it. `bunx borgo doctor` names the folders and an address that moved; `bunx borgo upgrade` lists every file. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6022

A folder of `pages/` is named `(@name)`. A note: since 2.0 it is a slot of the layout beside it and no part of an address. `bunx borgo doctor` names the folders; rename one that was meant as a segment. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6023

A page or a layout exports `guard`. A note: since 2.0 it runs before the loaders and actions of the page, or of every page under the layout, and is not sent to the browser. Rename an export that was the app's own. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6024

A package of packages.ts is built for a range of borgo this one is outside of. `borgo doctor` read packages.ts and one of its packages declares a `borgo` range that does not hold this version. Install a version of the package made for this borgo, or take its line out of packages.ts. The same package stops `borgo build` with [BORGO_E9011](#borgo_e9011). [Packages](packages.md#versions).

## BORGO_E6025

Packages write types under .borgo/packages/ and tsconfig.json does not include them. A package's `.d.ts` files are written to `.borgo/packages/<name>/`, and TypeScript reads them when `tsconfig.json` has `".borgo/packages/**/*.d.ts"` in `include`, as the templates do since 2.0. `bunx borgo upgrade --write` adds the line (step `2.0/package-types`). [Packages](packages.md#entries-in-the-apps-conventions).

## BORGO_E6026

The page renderer was asked for (`BORGO_SSR=borgo`, or `BORGO_ENGINE=2`) and would step aside at `borgo start`. A note, never printed for an app that did not ask: the installed React is not one the renderer was compared on, so every page renders with `react-dom/server` as in 1.x; or `BORGO_SSR_STATIC=1` is set and `oxc-parser` has no binary for this platform, so page modules load as written. Nothing is broken; `bunx borgo doctor` prints the versions it wants. [The page renderer](performance.md#the-page-renderer).

## BORGO_E6027

tsconfig.json does not include the types borgo writes under .borgo/. TypeScript passes over a folder whose name starts with a dot, whatever `"**/*"` says, so `.borgo/api-types.d.ts` (the api's routes) and `.borgo/page-routes.d.ts` (the pages', since 1.4) are read only where `include` names them. Without them nothing fails: `api()` and `href()` take any string, and a route that does not exist passes the check. `borgo doctor` asks the TypeScript of the app which files it reads, so an `exclude`, and the config an `extends` or a `references` names, count: `".borgo"` alone reads nothing, for a name with a dot in it is a file's to TypeScript. `bunx borgo upgrade --write` adds the lines (step `2.0/generated-types`) where that is enough for them to be read, and says what to write by hand where it is not. [The typed bridge](typed-bridge.md).

## BORGO_E6028

A route of `api/*.ts` has no `limit`, no `session: "required"` and no `permit`. It runs in the process that renders the pages, so a stranger who calls it often enough slows them; `BORGO_MAX_RENDERS` bounds how many run at once, and a limit bounds one caller. A note, not a failure: a route may be meant for everybody. [Routes in TypeScript](typed-bridge.md#routes-in-typescript).

## BORGO_E7001

A `//borgo:route` directive writes one attribute twice, as two `limit=`. Keep one. [Typed bridge](typed-bridge.md).

## BORGO_E7002

An attribute of a `//borgo:route` directive is not written the way it is read, as `limit` with no `=`. The message says how the attribute is written. [Typed bridge](typed-bridge.md).

## BORGO_E7003

A `//borgo:route` directive has an attribute borgogen does not know. The message lists the ones there are: `limit=`, `by=`, `store=`, `cross-site`. [Typed bridge](typed-bridge.md).

## BORGO_E7004

A `//borgo:route` directive has `by=` or `store=` and no `limit=`: they say how a limit counts, and there is none. Add `limit=N/duration` or remove them. [Typed bridge](typed-bridge.md).

## BORGO_E7005

The `limit=` of a `//borgo:route` directive is not `N/duration`: `N` a positive whole number, the duration as Go writes one - `limit=5/1m`. [Typed bridge](typed-bridge.md).

## BORGO_E7006

The `by=` of a `//borgo:route` directive does not name a `func(*http.Request) string` declared in the package. [Typed bridge](typed-bridge.md).

## BORGO_E7007

The `store=` of a `//borgo:route` directive does not name a variable of the package that is a `borgo.LimitStore`. [Typed bridge](typed-bridge.md).

## BORGO_E7008

A `//borgo:route` marked `cross-site` is not a `POST`, the one method another site's form can send. [Security](security.md).

## BORGO_E7009

A `cross-site` route is guarded by a session, and a route open to other sites is lent none: it would refuse every request. Drop the guard and check the caller in the handler, or drop `cross-site`. [Security](security.md).

## BORGO_E7010

The `permit=` of a `//borgo:route` directive names no action the api package declares, or its `on=` is missing, names no wildcard of the path, or is given to an action that is on nothing in particular. `permit=` takes the Go variable, not the name in quotes: `permit=DeleteTask on=id`. A `cross-site` route takes none: it is lent no session. [Permissions](permissions.md).

## BORGO_E7011

An app has one function that decides, with `//borgo:permit` right above it and the signature `func(ctx context.Context, who borgo.Subject, action borgo.Action, resource string) (bool, error)`. `//borgo:permit-each` marks the same decision for many resources at once, `func(ctx context.Context, who borgo.Subject, action borgo.Action, resources []string) ([]bool, error)`, and wants the first beside it. The run stops when one has another shape, when there are two of one, when the directive is attached to no function, when a mounted package brings one, and when actions are declared that nothing decides about. [Permissions](permissions.md).

## BORGO_E7012

An action is a package-level variable of `api/`, made with a constant name that no other action has: `var DeleteTask = borgo.NewActionOn("tasks.delete")`. One made inside a function, in a map or with a computed name could not be mounted, nor typed in TypeScript. [Permissions](permissions.md).

## BORGO_E7013

An app with [tenants](tenancy.md) has one function that says whose a host is, with `//borgo:tenant` right above it and the signature `func(ctx context.Context, host string) (borgo.Tenant[Public, Private], error)`, and at most one with `//borgo:tenant-by-id`, which takes the id and answers the same type. The run stops when one has another shape, when there are two of one, when the directive is attached to no function or a mounted package brings one - and when `api/`, `main.go`, a command under `cmd/` that imports `api/` or a package of yours they import calls `borgo.Push`, `borgo.Revalidate` or another function that names no tenant: the message names the one that takes a context. [Many customers from one app](tenancy.md).

## BORGO_E7014

An app with [tenants](tenancy.md) uses `borgo/jobs` in `api/` or in a package it imports, or calls `borgo.InTenant` there, in `main.go` or in a command under `cmd/` that imports `api/`, and no function of `api/` carries `//borgo:tenant-by-id`. Work with no request names its tenant by id, and without the function a tenant that was removed would be worked for as if it were still there. Write it beside the one under `//borgo:tenant`, answering the same type: `func(ctx context.Context, id string) (borgo.Tenant[Public, Private], error)`, with `borgo.ErrNoTenant` for an id nobody has any more. At run time the same is an error of `InTenant`, and a job waits to be tried again. [Work with no request](tenancy.md#work-with-no-request).

## BORGO_E7015

A `check:"..."` tag asks for something the vocabulary does not have: a rule of another name, a value that is not one (`max=ten`), a rule that means nothing on the field's type (`max` on a bool, `email` on a number), or a tag on a type nothing is checked in - a map, an array, a `time.Time`, a field that is not in the JSON, or one that `encoding/json` reads differently from one version to the next (the option `embed`, an odd character in the name). A form is read here, and what a `//borgo:export` function takes. The message names the type, the field and the tag. The run stops, because a rule that is skipped in silence is one somebody believes in; in a binary that was built without `borgogen`, the first request to the route is answered `500` and the log has the same sentence. [The rules, and what they apply to](typed-bridge.md#rules-written-once-check-tags).

## BORGO_E7016

A struct with `check` tags is read by `borgo.Bind`, `borgo.BindMax`, `borgo.BindMultipart` or `borgo.BindMultipartMax`, none of which looks at the tags: everything the form promises would be a decoration. Bind it with `borgo.BindValid`, or take the tags away. The message has the file and the line, also where the call is in a helper. A multipart form has no tags in 2.0: its handler checks what it was sent. The same call where `borgogen` does not see the type - through a generic helper, in another module's code - is answered `500` by the binary, with this in the log. [The rules, and what they apply to](typed-bridge.md#rules-written-once-check-tags).

## BORGO_E7017

A file of `api/*.ts` that imports `borgo-framework/server` holds something the build cannot take as a route. Such a file exports routes and types, and nothing else; each route is `export const name = route("METHOD /api/...", { ... })` at the top of the file, and its pattern, its guards and its `input` are written there - the build reads them and runs nothing, so a value that is computed, spread or imported is not one it can read. The module is imported by its own names, with a plain `import { route } from "borgo-framework/server"`: no `import *`, `import()`, `require` or `as`, no file that hands them on, and in `api/` the module's name in no other text. `route()` in a function, in `lib/`, in `pages/` or in a folder below `api/` is refused with the same code. The message has the file and the line. [Routes in TypeScript](typed-bridge.md#routes-in-typescript).

## BORGO_E7018

A route of `api/*.ts` has the pattern of another route, in Go or in TypeScript. One address has one handler: the message has both places, take one away. [Routes in TypeScript](typed-bridge.md#routes-in-typescript).

## BORGO_E8001

`borgo deploy push` was run in a folder that is not in a git repository, or in one with no commit. A push uploads the files git tracks, so that what runs on the box is a commit and what git ignores stays on this machine: `git init`, commit, and push again. [Deploy](deploy.md#borgo-deploy-push).

## BORGO_E8002

`borgo deploy push` was run on a tree with changes that are not committed; the message lists them, and no connection was made. Commit or stash them, or pass `--allow-dirty` to push the files as they are, in a release marked `-dirty`. Files git does not track are not changes and do not travel; with `--include-untracked` they do, and count as changes. [Deploy](deploy.md#borgo-deploy-push).

## BORGO_E8003

A host, a `--path`, a `--project`, a `--preview` name or a release given to `borgo deploy push` is not one it puts into a command on the box: each is held to letters, digits, dots, dashes and underscores, and a host never starts with a dash. Refused before a connection is made; the message says which and how it is written. [Deploy](deploy.md#what-reaches-the-box).

## BORGO_E8004

The app has no compose file or no `Dockerfile`, or - for a preview - a compose file whose app service and port the command cannot read. A push builds and starts the app with `docker compose` on the box: `bunx borgo deploy init compose` writes the file, and both are committed. [Deploy](deploy.md#borgo-deploy-push).

## BORGO_E8005

The key the host presents is not known to this machine, or is not the one it is known by, and nothing was pushed. For a new box, connect once by hand and compare the fingerprint with the box's own, or pass `--accept-new-host-key`; for a changed key, find out why before removing the old one. No flag skips the check. [Deploy](deploy.md#the-key-of-the-box).

## BORGO_E8006

ssh could not reach the host or sign in to it, and nothing was pushed. A push signs in with a key ssh finds by itself and never asks for a password: `ssh <host>` must work from the same terminal without a prompt. [Deploy](deploy.md#the-key-of-the-box).

## BORGO_E8007

The host has no `docker`, no `docker compose`, or - for a preview - a compose plugin older than 2.24. Install Docker Engine with the compose plugin on the box. [Deploy](deploy.md#borgo-deploy-push).

## BORGO_E8008

Another push to the same folder of the host is running, or one ended without finishing: its lock is still there, and this push changed nothing. The message says since when. A lock is never taken over by itself: if nobody else is pushing, `--list` shows what the box holds and `borgo deploy push <host> --unlock` removes the lock. [Deploy](deploy.md#a-push-step-by-step).

## BORGO_E8009

The release was built and started, and did not come up healthy within `--wait` seconds. It was stopped and the release before it started again - the message says whether that worked - so the site runs what it ran before; a first release with nothing before it is stopped. The last lines of what docker said are in the message. [Deploy](deploy.md#when-a-release-does-not-come-up).

## BORGO_E8010

A file of the app cannot be put into the archive a push sends: a path longer than the archive takes, one with a backslash or a control character, a link that leads out of the app, a link whose way to its file passes through another link, or more than 512 MiB in all - something large that is tracked and the box does not need, to name in `.borgodeployignore`. [Deploy](deploy.md#what-is-uploaded).

## BORGO_E8011

`borgo deploy push --rollback` found no release to go back to: none before the one that runs, or none by the name `--to` gave. `--list` shows what the box keeps. [Deploy](deploy.md#going-back).

## BORGO_E8012

A step of a push - preparing the folder, the upload, the build - failed on the host before anything running was changed; the release it was making is removed and the message carries the last lines of what the box said. Fix what it names and push again. [Deploy](deploy.md#a-push-step-by-step).

## BORGO_E8013

The connection to the host ended in the middle of a step of a push - ssh exit 255, or the step stopped at its time limit - and the box never said how the step ended. Nothing is concluded from that: no release was deleted, nothing was stopped, and the lock is left so that no other push builds on a state nobody has looked at. `borgo deploy push <host> --list` shows the releases, which is current and whether a switch was cut short; `--unlock` removes the lock, and a new push or `--rollback` then puts the box in a known state. [Deploy](deploy.md#when-the-connection-dies) has a table of what each point leaves.

## BORGO_E8014

A file that would travel holds what reads as a secret - a private key block, an AWS access key id, a token of GitHub, Slack or Stripe, a service account's key file - and nothing was pushed. The message names the file and the line, never the bytes. Move the secret to the box's `.env`; name a file that only looks like one in `.borgodeployignore`; or pass `--allow-secrets-in-tree`. [Deploy](deploy.md#what-is-uploaded).

## BORGO_E8015

A preview was asked for and the compose file names something two copies of it would have in common - a volume with `external:` or `name:`, a folder of the box mounted for writing, a `container_name:`, an `env_file:` by an absolute path, or parts this command cannot read through - so the copy would read and write the site's own; or `--preview-env` names a file that is not on the box. Nothing was started. [Deploy](deploy.md#a-preview-copy).

## BORGO_E8016

The compose file mounts a folder beside itself for the app to write in (`./data:/data`). On the box that folder would be inside one release: empty at the next push, deleted when the release is pruned. Refused before a connection; give the data a named volume or an absolute path of the box. A relative mount marked `:ro` is a file of the release and is taken. [Deploy](deploy.md#what-is-uploaded).

## BORGO_E8017

The folder of the push already holds a deployment this command did not make - a compose file, a `Dockerfile` or a `package.json` in the folder itself, or running containers of the same compose project - and it has no release yet. A push would replace those containers. Nothing was pushed: look at what is there, and push again with `--adopt` to take it over, or with another `--path` and `--project` if it is another app. [Deploy](deploy.md#a-folder-that-already-holds-a-deployment).

## BORGO_E8018

The lock of a running push was removed under it - an `--unlock` from elsewhere - and the push stopped at its next step without touching anything more: nothing was deleted or switched. `--list` shows what the box holds. [Deploy](deploy.md#a-push-step-by-step).

## BORGO_E8019

A push runs two programs of this machine, `ssh` to reach the box and `git` to list the files, and one of them could not be started; nothing was pushed. Either the name is not in `PATH` - install the OpenSSH client, or git - or, on Windows, `ssh` leads to a `.cmd` or `.bat` script put there by a package manager: the commands of a push hold characters `cmd.exe` reads as its own, so they are never handed to one, and the message names the file that was found. Put a real `ssh.exe` ahead of it in `PATH` - Windows has one in `C:\Windows\System32\OpenSSH` - and push again. [Deploy](deploy.md#a-push-step-by-step).

## BORGO_E9001

packages.ts is not a list made by definePackages, or does not load. `packages.ts` must `export default definePackages([...])`, each entry a record made by `definePackage` (or by a package's own function), named once, in the order they apply. Also raised when the file throws while it loads, when a name is listed twice, and when `accept` is handed something that is not a record. [Packages](packages.md#packagests).

## BORGO_E9002

A package's record has a field borgo does not know, or no valid name. A record holds only the fields of the contract; a field outside it is refused, with the reason when the field names something a package may not do (a `middleware`, a `setup`, `routes` of its own in TypeScript). The name is lower-case letters, digits and `-`, and is not one borgo keeps for its own commands. [Packages](packages.md#what-a-package-cannot-do).

## BORGO_E9003

The pages of a package are not declared as a folder, a mount and a layout. `pages` is `{ dir, mount, layout? }`: an absolute folder (`new URL("./pages", import.meta.url)`), a mount that is a plain path with no parameter, and `layout` `"app"` or `"own"`. Two packages cannot be mounted one inside the other. [Packages](packages.md#pages).

## BORGO_E9004

A setting of a package is not declared the way env.ts declares one, or lacks the package's prefix. `settings` are server variables in the shape of `env.ts`, each named `<PACKAGE>_...` in capitals, with no `validate` function. A package cannot declare a variable of the app's, nor one sent to the browser. [Packages](packages.md#settings).

## BORGO_E9005

A package asks the content security policy for more than origins. What a package may add to the policy is a list of origins per directive: `https://stats.example.com`. A wildcard, a scheme, a keyword such as `'unsafe-inline'` and `'none'` are refused - only the app's own `csp.ts` can say those. [Packages](packages.md#the-content-security-policy).

## BORGO_E9006

A head tag of a package is not one of the tags a package may add. `head()` returns data, never markup: a `script` with a `src` (no inline body), a `link`, or a `meta`, with the attributes the type lists. A script or a stylesheet of another origin must be of an origin the package's own `csp` declares. [Packages](packages.md#head-tags).

## BORGO_E9007

The style or bundler transform of a package is not what the contract takes. `style` is a function from the stylesheet's text to text, and it must return a string. `bundler` is a list of Bun plugins, each with `kinds` - the kinds of file it compiles, `[".svelte"]`, none of them one borgo compiles itself (scripts, stylesheets, json, pictures) - and each registering with a `filter` of its own; a plugin never sees a page of a package or a server module. [Packages](packages.md#the-three-transforms).

## BORGO_E9008

An entry a package adds to content, the sitemap, feeds, llms, admin, types or agents is not in its shape. Each of these is data in the shape the convention already has: `content` collections named for the package, `sitemap`/`feeds`/`llms` functions returning entries, `admin` entries with a label and an address, `types` as `.d.ts` files by name, `agents` as a Markdown file. The message names the field and the entry. [Packages](packages.md#entries-in-the-apps-conventions).

## BORGO_E9009

A dev panel of a package is not declared with an id, a title and an entry, or its module does not build. `dev.panels` entries are `{ id, title, entry }`, the entry a module whose default export is `(root, panel) => void`. Panels exist under `borgo dev` alone. [Packages](packages.md#dev-panels).

## BORGO_E9010

A command of a package is not a function under a plain name. `commands` maps a name - lower-case letters, digits and `-` - to a function taking the arguments. It is run as `borgo <package> <name>`. [Packages](packages.md#commands).

## BORGO_E9011

A package is built for a range of borgo this one is outside of. The record's `borgo` field is a version range and this borgo is not in it: the build stops rather than run a package against a contract it was not written for. Install a version of the package made for this borgo. A range borgo cannot read is refused with the same code. [Packages](packages.md#versions).

## BORGO_E9012

What the packages of the app add is not what packages.lock.json accepted. `packages.lock.json` holds what the app takes of each package it lists: the mount, the layout and every address of its pages, the app's layouts above them, its additions to the content security policy, its head tags as written, its settings with their types and defaults, its commands, its collections with their folders and addresses, a hash of its notes for coding agents, and the prefix, routes, tables, jobs, scheduled jobs and commands of its Go half. The build computes the same from the packages and compares; one difference in either direction - a package that adds what the file does not have, a file that takes what no package adds - stops the build with one line per difference. Read them, then run `borgo packages accept`, which writes the file; commit it with the change that caused it. [Packages](packages.md#what-the-app-accepts).

The same code is given for a file that cannot be compared at all: one in another format (`"version"` is not 2), or one that is not the text borgo writes for what it says - a key written twice, a character written as an escape, a key beside `version` and `packages`. In each case `borgo packages accept` prints everything the packages add and writes the file again.

## BORGO_E9013

The folder of pages a package mounts holds something a package cannot bring. A package's folder holds pages and layouts. Slots (`(@name)`), interceptors, `_404`/`_error` pages and an empty or missing folder are refused, and so is a mount with `layout: "app"` under an app layout that has slots. [Packages](packages.md#pages).

## BORGO_E9014

A page of a package and a page of the app, or of another package, answer the same address. Nothing overrides anything: two pages at one address stop the build, naming both files. Move the package's mount in `packages.ts`, or the app's page. [Packages](packages.md#collisions).

## BORGO_E9015

style.css imports Tailwind and packages.ts does not list the tailwind package. Since 2.0 Tailwind is a package: `import tailwind from "borgo-framework/tailwind"` and `tailwind()` in `definePackages([...])`. `borgo upgrade --write` writes the file for an app that has none. Also raised when `@tailwindcss/postcss` or `postcss` is not installed. [Upgrading](upgrading.md#packages).

## BORGO_E9016

`borgo <package> <command>` names a command the package does not have. The message lists the commands the package has. A command of its Go half is known once `borgo build` or `borgo dev` has written `.borgo/api-packages.json`. [Packages](packages.md#commands).

## BORGO_E9017

A package's record at boot is not the record the build checked. The build writes into the manifest what it checked of each record: mount, layout, policy, head tags, settings, commands. The server computes the same from `packages.ts` when it starts and refuses to serve when one differs - a package that answers one thing to the build and another to the server, or a `packages.ts` edited after the build. A manifest that does not say what the build checked - one written by an earlier tree - is refused the same way: a list of packages is never served on trust. Build again; `borgo packages` says what a new build would ask the app to accept. [Packages](packages.md#what-the-app-accepts).

## BORGO_E9018

A layout of the app stands above a package's mount and cannot be put in front of the package's pages. A package's pages stand behind every layout of the app whose addresses hold the mount, route groups included. When those layouts are not one chain - two groups side by side, or a layout under `[param]` or `[lang]` whose guard reads what a package's page does not have - the build stops instead of leaving a guard out. Mount the package elsewhere, or say which folder's layouts frame it: `definePackages([...], { cms: { under: "(private)/admin" } })`. The layouts left out are recorded in `packages.lock.json` as `notBehind`. [Packages](packages.md#guards).

## BORGO_E9019

A page of a package would take an address a dynamic page of the app, or of another package, also answers. A static address wins over `[param]` and `[...rest]`: a package mounted at `/admin/cms` would answer in place of the app's `pages/[section]/[id].tsx`, and that page's guard would not run. Refused, naming both, unless the app lists its own page: `definePackages([...], { cms: { over: ["pages/[section]/[id].tsx"] } })`, recorded in `packages.lock.json`. Between two packages it is always refused. [Packages](packages.md#collisions).

## BORGO_E9020

A page or a layout of a package exports a csp that adds what the package's record does not declare. A mounted file is a page, and a page may export `csp`; on a package's page that export adds to the policy of the package's addresses, outside `packages.lock.json`. So it may hold only what the record's own `csp` holds - origins the app accepted - or close a directive with `'none'`. Declare the origin in the record, `csp: { "connect-src": ["https://stats.example.com"] }`, and accept it with `borgo packages accept`. Raised by the build for a file it can read, and by the server before it listens for every page and layout as loaded. [Packages](packages.md#the-content-security-policy).

## BORGO_E9021

Two bundler plugins of the app's packages declare the same kind of file. A plugin says which kinds it compiles (`kinds: [".svelte"]`) and is handed every file of those kinds, wherever it is imported from; two plugins for one kind would each answer for the same module, and the first in the list would win without a word. Take one of the two packages out of `packages.ts`, or use the option the package has for another kind. [Packages](packages.md#the-three-transforms).

## BORGO_E9022

The root of a package is not a folder of its own, or what the package names of its files is outside it. A record says which folder is the package's with `root: new URL(".", import.meta.url)`; its pages, its notes, its collections and its dev panels are inside it. Refused: a root that is not a folder that is there, the app's own folder or one above it, a folder borgo reads as the app's (`pages`, `islands`, `lib`, `content`, `public`, `client`, `api`, `.borgo`, `dist`...) or one inside it, under `node_modules` anything but one installed package's folder (`name` or `@scope/name` after the last `node_modules`), the root of another package or a folder inside one - links followed - and a record that names files and declares no root. For the author of the package to fix; an app that meets it on an update pins the previous version. [Packages](packages.md#the-packages-own-folder).

## BORGO_E9023

Something a package adds - the name of one of its pages' files, its root, the default of a setting, the folder or the address of a collection, a route, a table or a job of its Go half - holds a character that is not shown as it is: a control character, one that changes the direction text is shown in (U+202E and its kin), or one with no width. `packages.lock.json` is read by a person before it is accepted, in an editor and in the terminal where `borgo packages accept` prints it, and such a character makes one address read as another. The error names the package and writes the character as an escape. Rename what carries it. The record's own text - an admin label, a panel's title, a plugin's name - is held to the same rule where the record is made ([BORGO_E9008](#borgo_e9008), [BORGO_E9009](#borgo_e9009), [BORGO_E9007](#borgo_e9007)).

## BORGO_E9040

borgo.Under was given a prefix that is not a place for a package. A package's place is a plain path under `/api`, with no trailing slash and no `{wildcard}`: `borgo.Under("/api/analytics")`. [Packages](packages.md#the-go-half).

## BORGO_E9041

Two packages are mounted at prefixes one inside the other. Each package has a prefix of its own; one that is, holds or is inside another's is refused. [Packages](packages.md#the-go-half).

## BORGO_E9042

The name a package gives its Mounter is not a package's name, or the Mounter already has one. `m.Package("analytics")`: lower-case letters, digits and `-`, a letter first, said once per Mount. [Packages](packages.md#the-go-half).

## BORGO_E9043

A package is mounted twice. Its tables, jobs and commands have one owner: call the package's `Mount` once. [Packages](packages.md#the-go-half).

## BORGO_E9044

A pattern or a handler given to Mounter.Handle is not valid. The pattern is `"METHOD /path"`, the path starting at the package's prefix: `"GET /"`, `"POST /collect"`. The handler is not nil. [Packages](packages.md#the-go-half).

## BORGO_E9045

A package was mounted after borgo.Serve. What a package adds is mounted when serving starts: call its `Mount` in `main`, before `borgo.Serve`. Nothing is loaded while the app runs. [Packages](packages.md#what-a-package-cannot-do).

## BORGO_E9046

A name a package gives a job, a cron entry, a command, an export or a readiness check is not valid, or a value it hands over is nil. Lower-case letters, digits and `-`, a letter first; the package's name is put before it (`analytics.rollup`). [Packages](packages.md#the-go-half).

## BORGO_E9047

`./app package <name> <command>` names a package that is not mounted, or a command it does not have. The Go half of `borgo <package> <command>`. The package is mounted in `main.go` before `borgo.PackageCommand` is reached. [Packages](packages.md#commands).

## BORGO_E9050

A migration of a package names a table, an index or a constraint that is not the package's. A package's migrations create only names that start with its own prefix (`analytics_`), written bare - not in quotes, with no schema before them - and alter, index, reference and drop only the tables and indexes its own files created, read in their order: a table that was there before them is not the package's, whatever its name begins with, and neither is one the package dropped or renamed since. The table a foreign key references is held to the same rule: a key to a table of the app's can stop the app's own deletes, and is refused. The message gives the file, the line and the name. `migrate` refuses the file before running any of it. [Packages](packages.md#migrations).

## BORGO_E9051

The migration sources of a package are not named, or are handed over twice. `migrate.Source{Name, FS}`: the package's name, once. [Packages](packages.md#migrations).

## BORGO_E9052

Two sources of migrations have table prefixes one inside the other. A package's migrations own the tables that start with its name (`my_`); `my` and `my-cms` would both own `my_cms_*`. One of the two takes another name. Raised by `migrate status` and before `Up` runs anything. [Packages](packages.md#migrations).

## BORGO_E9053

A source of migrations has a name that is not a package's to take. Names borgo, the database or nearly every app already uses - `borgo`, `schema`, `public`, `pg`, `sqlite`, `user`, `session`... - are reserved: a package under one would own tables that are not its own. [Packages](packages.md#migrations).

## BORGO_E9060

borgo.Under is given a prefix borgogen cannot read. The prefix is one constant string, so that the package's routes are typed and listed: `borgo.Under("/api/name")`. [Packages](packages.md#the-go-half).

## BORGO_E9061

borgo.Under is not handed straight to a package's Mount function. Write the call as `pkg.Mount(borgo.Under("/api/name"), options)`: a Mounter kept in a variable, or handed to a closure or a method, cannot be read. [Packages](packages.md#the-go-half).

## BORGO_E9062

The function a package is mounted by has no //borgo:package directive, or one with a bad name. `//borgo:package name` in the doc comment of the package's `Mount`. [Packages](packages.md#writing-a-package).

## BORGO_E9063

The name a package says to its Mounter is not the name of its directive, or is never said. The first line of `Mount` is `m.Package("name")`, the name of the `//borgo:package` directive. [Packages](packages.md#writing-a-package).

## BORGO_E9064

A pattern a package gives m.Handle cannot be read. A mounted route is typed and listed by its pattern: write it as a constant, `m.Handle("GET /path", handler)`. [Packages](packages.md#writing-a-package).

## BORGO_E9065

A package is mounted twice in main.go. Call its `Mount` once. The same mistake at boot is [BORGO_E9043](#borgo_e9043). [Packages](packages.md#the-go-half).

## BORGO_E9066

An exported function of the app and a mounted package would both be `go.<name>` in `.borgo/go.ts`: the functions a package exports are called as `go.<package>.<name>`, and the app has an export of the package's name. Rename the app's export. [Packages](packages.md#the-go-half).

## BORGO_E9067

A route, a middleware, an export, a schedule or a readiness check was registered by a Go package that is not the app's and is not a mounted package. The same holds for the hooks a process has one of - `OnPublish`, `OnPanic`, `OnPurge`, `ServeImagesFrom`, an image encoder or decoder, `CheckSession`, `FanOut`, `CanSubscribe`, `CanPublish`, `Coalesce` - for a metric made with `NewCounter`, `NewGauge`, `NewGauges` or `NewHistogram`, and for whoever takes a hook away with `nil`. At `Serve`, borgo reads who registered each thing from the call stack. Code of the app's own module may register anything; a mounted package registers through its `Mounter`; anything else - a dependency whose `init()` calls `borgo.Handle` - stops the boot, naming the package and the file and line. Mount it with `pkg.Mount(borgo.Under(...))`, or, for a dependency the app trusts to register by itself, say so in `main`: `borgo.AllowRegistrations("example.com/dep")`. [Packages](packages.md#who-registered-what).

## BORGO_E9068

What a mounted package registered is not what the build read of it - or the binary mounts a package and has no list from the build at all: the mounting is written somewhere borgogen does not read (it reads the app's main package and `api/`), or the generated `api/borgo.gen.go` is not linked in. borgogen reads a package's `Mount` and writes what it registers into `api/borgo.gen.go` (`borgo.ExpectMounted`); at `Serve` the same is compared with what the package did register - routes, exports, job kinds, schedules, commands. A package that registers through a helper the build cannot read, or only when an option is set, differs. Register in `Mount` itself, under constant names; then build again. [Packages](packages.md#who-registered-what).

## BORGO_E9069

`borgo.Under`, `borgo.AllowRegistrations` or `borgo.ExpectMounted` was called by code that is not the app's. Where a package is mounted, and which dependency may register by itself, are the app's lines in `main.go`: a dependency cannot mount itself or allow itself. The app is the module the binary was built from, as Go records it in the binary - not what a caller says: an `ExpectMounted` that names another module, or a second one made from outside the app's module, is refused too. [Packages](packages.md#who-registered-what).

## BORGO_E9070

A route of a package and a route of the app, or of another package, answer the same requests. `GET /api/analytics/stats` and the app's `GET /api/{section}/stats` both match one request, and Go's mux would hand it to the more specific one - the package's. Move the package's prefix, or say the app means it: `borgo.Under("/api/analytics", borgo.Over("GET /api/{section}/stats"))`. [Packages](packages.md#the-go-half).

## BORGO_E9071

A mounted package has a name that is not a package's to take. `m.Package(name)` refuses the reserved names - borgo's own, the commands', and those whose tables or settings would be the app's (`session`, `user`, `schema`...). [Packages](packages.md#packagests).

## BORGO_E9072

Two mounted packages have table prefixes one inside the other. `my` and `my-cms` would both own `my_cms_*`: one of the two takes another name. [Packages](packages.md#migrations).

## BORGO_E9073

A name a package registers is computed, or is not in its shape. An export, a schedule, a command or a job kind of a package is written as a constant string in `Mount`: borgogen writes it into generated TypeScript, Go and JSON, and the boot compares what it read with what was registered. A name built at run time, or with characters outside its shape, stops the build. [Packages](packages.md#the-go-half).

## BORGO_E9074

Two packages mounted in main.go have table prefixes one inside the other. The build's reading of [BORGO_E9072](#borgo_e9072): one of the two takes another name. [Packages](packages.md#migrations).

## BORGO_E9075

A mounted package hands its Mounter migrations the build cannot read, or ones `migrate` would refuse. borgogen reads a package's migrations from the one directory of `.sql` files it embeds (`//go:embed migrations/*.sql`), with the grammar `migrate` holds them to ([BORGO_E9076](#borgo_e9076), [BORGO_E9050](#borgo_e9050)), and writes their number, their tables and a hash of the files into `packages.lock.json`. A package that calls `m.Migrations` with files from anywhere else - two embedded directories, a directory read at run time, a file system built in code - would create tables no lock mentions, so the run stops. Embed the migrations from one directory and hand that to `m.Migrations`. [Packages](packages.md#migrations).

## BORGO_E9076

A migration of a package holds something that is not of the grammar of a package's migrations. The message gives the file, the line and what stands there. A package's `.sql` file is taken only when all of it is of a short, closed grammar: definitions of the package's own tables and indexes (`CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE`, `DROP TABLE`, `DROP INDEX`), in plain ASCII, with `--` comments, single-quoted strings, a fixed list of column types and a fixed list of functions an expression may call. Everything else is refused, whatever it would do, legal SQL included: a statement that reads or writes a row (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), a trigger, a view, a function, a generated column, a `/* */` comment, a `$tag$` quote or any `$`, a parameter, a backslash, `E'...'` and its like, a quoted table name, a character outside ASCII, `IF NOT EXISTS` on a `CREATE` (a table that is there already is not the package's). A package that needs more - rows to write, a query - does that work in its Go code. The app's own migrations are not read this way. [Packages](packages.md#migrations).

## BORGO_E9077

The migrations a package hands over at run time are not the files the build read. borgogen reads a package's migrations from the directory it embeds and writes their number, their tables and their hash into `packages.lock.json`; it also writes the hash into `api/borgo.gen.go`, and `borgo.PackageMigrations()` hands it to the migrator with the files. Before anything is sent to the database, `migrate` computes the same hash over the bytes it has just read from the `fs.FS` the package handed to `m.Migrations` - the bytes it is about to run - and refuses the package on a difference; `Serve` compares once more, and a difference stops the boot: the package built its files in code, handed over another directory than the one it embeds, or the generated file is older than the migrations. The same refusal, for every package, when `borgo.ExpectMounted` was called from outside the app's module or names another module than the binary's: the hash is the generated file's to say, and a package that says it for itself is not believed. A package hands over its one embedded directory as it is; after a change to the files, build again. [Packages](packages.md#migrations).

## BORGO_E9078

A pending migration is of a class the app's gate refuses, and no line above the statement acknowledges it. The app set `migrate.Migrator.Gate`, or ran `migrate up --fail-on <classes>`, and [the reading of the pending files](migrate.md#what-a-pending-file-does) found a statement of one of those classes - `destructive`, `blocking`, `incompatible` or `unknown` - or a statement it could not read, which a gate does not let through as if it had been judged, or a migration that is a symbolic link. The message names each file, the line and the statement. No migration was applied, the files before it included. Read what `borgo migrate check` says of the file; then either change the migration - [expand first, contract in a later release](migrate.md#deploys-in-steps) - or acknowledge the finding on purpose, in a comment line directly above its statement - it covers that statement and no other: `-- borgo: destructive, <the reason>`, or `-- borgo: unknown, <what the statement does>` for one that could not be read. An app that sets no gate never sees this code.

## BORGO_E9079

Postgres reads more than one command in what the migration runner read as one statement, and refused it. The runner sends a migration to Postgres one statement at a time, each as a prepared statement, and Postgres does not prepare a text that holds two commands (`cannot insert multiple commands into a prepared statement`). So the runner's reader and the database part on where a statement of this file ends - at a quote, a comment or a function body on or after the line the message names - and what the reader took for one statement holds another that nobody read. Nothing of that piece ran; in a transaction the file was rolled back, and a file that runs outside one keeps the statements before the piece. Write the text so that both read it alike - a string closed on the line it opens on, one statement per semicolon, no semicolon inside a string continued over lines - and report the text: the reader is wrong there, and this refusal is what stood between the file and the database. 1.x sent the app's own files whole and Postgres ran whatever it found in them. [Where a statement ends](migrate.md#what-a-pending-file-does).

## BORGO_E9080

A migration for Postgres holds `COPY .. FROM STDIN`, whose rows no migration runner sends. In a dump, the lines after `COPY t FROM stdin;` are the rows, up to `\.`, and it is `psql` that sends them down the connection; they are not SQL. The runner sends a migration one statement at a time, and a server that is given `COPY .. FROM STDIN` waits for rows on a connection that will send none - for as long as the context lasts, with the migration lock held. So the file is refused when it is read, before anything is sent, whether or not rows follow the line. Write the rows as `INSERT` statements (`pg_dump --inserts` writes a dump that way), or `COPY .. FROM '<a file the server can read>'`. `COPY .. TO` and `COPY .. FROM` a file or a program are not refused. Before 2.0 such a file failed too: with a syntax error at its first row, or, without rows, by waiting. [Migrations](migrate.md#what-a-pending-file-does).

## BORGO_E9081

A migration ends inside a `/*` comment that is never closed: the file was cut off, or a `*/` was lost in an edit - on Postgres, where comments nest, also a `/*` inside a comment that is closed only once. Postgres refuses such a text with `unterminated /* comment` when it is sent whole; SQLite reads the comment to the end of the file and runs what stood before it. The runner refuses the file on both when it reads it, before anything is sent: what was meant to follow the comment is not known. Close the comment or take it out. [Migrations](migrate.md#what-a-pending-file-does).

## BORGO_E9082

Under a gate, SQLite did in one statement of a migration what a statement of that kind does not do, and the file was refused. No SQLite driver refuses a text that holds two statements, so on SQLite a gate is backed by the effect instead: with `migrate.Migrator.Gate` set, or `migrate up --fail-on`, the runner sends the app's file one statement at a time, as its reader read them, and after each looks at the objects of the schema and of the temporary schema (`sqlite_master`, `sqlite_temp_master`), the count of rows changed (`total_changes()`), how many times the schema changed (`PRAGMA schema_version`) and whether the transaction is still its own. An `INSERT`, `UPDATE`, `DELETE` or `REPLACE` changes rows and no schema; a `CREATE` makes the one object it names and takes nothing away; a `DROP` takes the object it names and what hangs on it; an `ALTER TABLE` touches the table it names; each of those three changes a schema once; anything else changes nothing. This statement did more - a table is gone after a `CREATE TRIGGER`, rows changed under a `SELECT`, the schema changed three times under one `CREATE VIEW` because a table was dropped and made again - so SQLite read more in the text than the gate did, most likely a second statement behind a quote, a comment or a byte the two read differently, and nobody had judged that statement. The message names the file, the line, and what changed.

What the message says of the database is one of three things. **The file was rolled back**: the database is as it was. **The text ended the transaction** - a `COMMIT`, an `END` or a `ROLLBACK` that the gate did not read: what ran before it is permanent and could not be rolled back, nothing more of the file was sent, and the file is not recorded; look at the database before anything else is run on it. **The file runs `-- outside a transaction`**: nothing was rolled back but a transaction the statement itself left open, what ran stays, the rest was not sent, the file is not recorded.

Write the text as one plain statement per semicolon and report it: the reader is wrong there. A migration that does such a thing on purpose - an `UPDATE` of `sqlite_master` under `PRAGMA writable_schema`, a `PRAGMA schema_version = ..`, a virtual table whose module keeps tables borgo does not know - is not one a gate can vouch for: run it without the gate. An app that sets no gate never sees this code; its files are sent whole, as before. [What stands behind a gate](migrate.md#what-stands-behind-a-gate).

# Error codes

A failure borgo names carries a code, `BORGO_E####`. The code is stable: it means the same thing in every release of a major, it is in the `--json` reports and in [the error overlay](dev-experience.md#the-error-overlay), and it has a section here. The words of a message are not part of that promise - they may get clearer in any release - so a script, a test or an agent matches the code and never the text.

`bunx borgo docs BORGO_E1001` finds a section from a terminal. Where a code is printed: at the end of the message, in square brackets, or on the line under it; as `code` in what `borgo build --json`, `borgo doctor --json` and `borgo upgrade --json` print and in [`/__borgo/dev/errors.json`](dev-experience.md#the-errors-as-json); and in the overlay, beside the kind of error.

The first digit says where a failure belongs: `1` what 2.0 removed or left without effect, `2` a boot refused for its environment, `3` what the front refused - from `3001` a request the CSRF check turned away, from `3101` the front's own network: a connection a Go handler asked for, TLS, the link between the two halves, an inherited socket, `4` a build refused or warned for what the app declares, `5` a command run where it cannot run, `6` a check of `borgo doctor`, `7` a `//borgo:route` directive borgogen cannot read, `8` a `borgo deploy push` that was refused or did not go through. A code is never given to another failure.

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

## BORGO_E2001

The app uses sessions and `SESSION_SECRET` is not set, so the production boot refuses rather than answer the first sign-in with a `500`. Set it to 32 random bytes or more in the environment of the deployment: `openssl rand -base64 48`. [Auth and sessions](auth-and-sessions.md).

## BORGO_E2002

A variable that `env.ts` declares is missing or not valid; the message lists each with what was expected. Set them, or mark one `optional` or give it a `default`. [Environment](environment.md).

## BORGO_E2003

`env.ts` declares a variable in a way it cannot be declared: a client variable without the `BORGO_PUBLIC_` prefix or a server one with it, a name that is borgo's own, one declared on both sides, a default its own validator refuses. The message names the variable. [Environment](environment.md).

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

## BORGO_E3130

`LISTEN_FDS` is set and cannot be followed: it is not a number, it is more than `1` - borgo has one public port and serves one handed socket, so the `.socket` unit has one `ListenStream=` - or the system is Windows, where no service manager hands a process a socket by descriptor. Unset `LISTEN_FDS` and `LISTEN_PID` and the port is opened by the process itself, from `PORT`. [A restart that refuses nobody](deploy.md#a-restart-that-refuses-nobody).

## BORGO_E3131

`LISTEN_FDS` is set, and `LISTEN_PID` names neither this process nor the `borgo start` that started it as its front (its parent, which says so in `BORGO_PARENT_PID`; no other ancestor is accepted). systemd sets the two for the service it starts; anywhere else they are leftovers - exported in a shell, inherited by a process started by hand - and descriptor 3 here is whatever this process happens to have open, never served on. Under systemd the unit's `ExecStart` is `borgo start` or the binary itself, with no wrapper in between: a shell script that starts borgo must `exec` it. Otherwise unset both.

## BORGO_E3132

The two variables say a socket was handed over as descriptor 3, and what is there is something else: not open, not a socket, not a stream socket, not of the internet family, or not listening. Nothing is served on it. The `.socket` unit wants one `ListenStream=` naming a tcp port (`ListenStream=443`, or `127.0.0.1:3000` behind a proxy); a unix socket, a datagram socket and `Accept=yes` are not what the front serves on.

## BORGO_E4001

`client.config.ts` is not what the build can read: a key it does not know, `plugins` that is not a list of Bun plugins, a `define` borgo owns, a `shared` package named twice. The message names the key. [Client entries](client-entries.md).

## BORGO_E4002

A page file has a `[...param]` or `[[...param]]` segment that is not the last of its path. Move the catch-all to the end. [Pages and routing](pages-and-routing.md).

## BORGO_E4003

Two page files route the same address, such as `docs/[slug].tsx` and `docs/[path].tsx`: only one of them is ever reached. A warning; the build goes on. Delete or rename one. [Pages and routing](pages-and-routing.md).

## BORGO_E4004

Two page files are the page of one address because a folder in parentheses is a route group and no part of the address: `pages/(shop)/about.tsx` and `pages/about.tsx` are both `/about`. The build stops. Move or delete one of the two. [Pages and routing](pages-and-routing.md).

## BORGO_E4005

A folder of `pages/` whose name starts with `@` is a slot of the layout beside it, and this one is not what a slot can be: no `_layout.tsx` beside it, a name that is no prop name or is `children`, a slot, a layout or an error page inside it, no page for a route and no `default.tsx`, two files for one place, or a slot page that exports what only a page may. The message names the file and the case. For pages at the address 1.x gave the folder, rename it so that its name does not start with `@`. [Pages and routing](pages-and-routing.md).

## BORGO_E4006

An interceptor - `(.)name` or `(..)name` in a slot - is not written where, or for what, one can stand: the marker is not the first thing in the slot, `(...)` is used, `(..)` goes above `pages/`, no page has the address it intercepts, two files intercept one page in one slot, or the page it intercepts says `hydrate = false`. The message names the file and the case. [Pages and routing](pages-and-routing.md).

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

## BORGO_E5001

`borgo upgrade` was run outside the root of a borgo app: no `borgo-framework` in `package.json` and no borgo module in `go.mod`. Run it where `package.json` is. [borgo upgrade](dev-experience.md#borgo-upgrade).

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

A folder of `pages/` starts with `@`. A note: since 2.0 it is a slot of the layout beside it and no part of an address. `bunx borgo doctor` names the folders; rename one that was meant as a segment. [borgo doctor](dev-experience.md#borgo-doctor).

## BORGO_E6023

A page or a layout exports `guard`. A note: since 2.0 it runs before the loaders and actions of the page, or of every page under the layout, and is not sent to the browser. Rename an export that was the app's own. [borgo doctor](dev-experience.md#borgo-doctor).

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

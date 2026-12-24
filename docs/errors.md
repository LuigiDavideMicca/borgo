# Error codes

A failure borgo names carries a code, `BORGO_E####`. The code is stable: it means the same thing in every release of a major, it is in the `--json` reports and in [the error overlay](dev-experience.md#the-error-overlay), and it has a section here. The words of a message are not part of that promise - they may get clearer in any release - so a script, a test or an agent matches the code and never the text.

`bunx borgo docs BORGO_E1001` finds a section from a terminal. Where a code is printed: at the end of the message, in square brackets, or on the line under it; as `code` in what `borgo build --json`, `borgo doctor --json` and `borgo upgrade --json` print and in [`/__borgo/dev/errors.json`](dev-experience.md#the-errors-as-json); and in the overlay, beside the kind of error.

The first digit says where a failure belongs: `1` what 2.0 removed or left without effect, `2` a boot refused for its environment, `3` a request the CSRF check refused, `4` a build refused or warned for what the app declares, `5` a command run where it cannot run, `6` a check of `borgo doctor`, `7` a `//borgo:route` directive borgogen cannot read, `8` borgo's page renderer stepping aside for `react-dom/server`. A code is never given to another failure.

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

## BORGO_E6024

The page renderer would step aside at `borgo start`. A note: the installed React is not one the renderer was compared on, so every page renders with `react-dom/server` as in 1.x; or `BORGO_SSR_STATIC=1` is set and `oxc-parser` has no binary for this platform, so page modules load as written. Nothing is broken; `bunx borgo doctor` prints the versions it wants. [The page renderer](performance.md#the-page-renderer).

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

The page renderer is off for this process, and every page renders with `react-dom/server`, as in 1.x. Printed once at boot with the reason: a React the renderer was not compared on, a React whose internals are not shaped as it expects, or a test page it did not render byte for byte like `react-dom/server`. Pages are correct and merely not faster. Install a React the release names, or set `BORGO_SSR=react` to stop the line. [The page renderer](performance.md#the-page-renderer).

## BORGO_E8002

A page was handed back to `react-dom/server`: it uses something the page renderer does not take, named in the line (a portal, a hoisted `<title>`, a function as a form's `action`, a tree deeper than the stack, …). The page is correct. Its components ran twice in that request; the route then goes straight to `react-dom/server` and is tried again later — after 30 seconds the first time, twice as long after each refusal that follows, an hour at most — because what was refused may have come from one request's data. Printed once per page and cause; `BORGO_SSR_STATS` counts every time under `refusals`. [The page renderer](performance.md#the-page-renderer).

## BORGO_E8003

The page renderer met something it does not take after the first bytes of a page were sent, inside a `Suspense` boundary that finished late. That response left the boundary to the browser, which renders it as it renders a boundary that failed on the server; the page's `onError` heard it, so a shared copy is not stored. The route is `react-dom/server`'s for ten minutes or more before it is tried again. A page that exports `hydrate = false` never gets here: with nothing in the browser to render the part, such a page is rendered by `react-dom/server` whenever a part of it is still waiting when its shell is ready. [The page renderer](performance.md#the-page-renderer).

## BORGO_E8004

`BORGO_SSR_STATIC=1` is set and the static-segment transform is off for this process: its parser, `oxc-parser`, could not be loaded (a platform it has no binary for, an install without optional dependencies) or a file could not be transformed. Page modules load as written and render as without the variable. Install with optional dependencies on the platform that runs the app. [The page renderer](performance.md#the-page-renderer).

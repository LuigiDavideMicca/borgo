# Error codes

A failure borgo names carries a code, `BORGO_E####`. The code is stable: it means the same thing in every release of a major, it is in the `--json` reports and in [the error overlay](dev-experience.md#the-error-overlay), and it has a section here. The words of a message are not part of that promise - they may get clearer in any release - so a script, a test or an agent matches the code and never the text.

`bunx borgo docs BORGO_E1001` finds a section from a terminal. Where a code is printed: at the end of the message, in square brackets, or on the line under it; as `code` in what `borgo build --json`, `borgo doctor --json` and `borgo upgrade --json` print and in [`/__borgo/dev/errors.json`](dev-experience.md#the-errors-as-json); and in the overlay, beside the kind of error.

The first digit says where a failure belongs: `1` what 2.0 removed or left without effect, `2` a boot refused for its environment, `3` a request the CSRF check refused, `4` a build refused or warned for what the app declares, `5` a command run where it cannot run, `6` a check of `borgo doctor`, `7` a `//borgo:route` directive borgogen cannot read, `8` a `borgo deploy push` that was refused or did not go through, `9` borgo's page renderer stepping aside for `react-dom/server`. A code is never given to another failure.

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

With `BORGO_ENGINE=2`, a page that says `hydrate = false` is rendered from server components, and a module that begins with `"use client"` is where the browser's part starts. The build stops when it cannot make such a module a boundary: the page, one of its layouts or one of its slots itself begins with `"use client"` (a page of client components is a page without `hydrate = false`), or the module is CommonJS, whose exports the build cannot read (a package that ships an ES build is taken by that one; otherwise import it from a module of the app that begins with `"use client"`), or the app has no `oxc-parser`, which reads the modules. The message names the file. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4151

A server component gave a client component (a module that begins with `"use client"`) a prop that cannot be written into the document and read back in the browser: a function, a symbol, a bigint, a number JSON cannot write, `undefined` in a list, an instance of a class (a `Date`, a `Map`, a promise, one of the app's own), an object that holds itself, or a key named `__proto__`. The message names the prop by its path, `props.items[2].onClick of <Menu>`. Text, numbers, booleans, `null`, lists and plain objects of those cross; an element crosses as markup the server rendered. Pass the data and let the client component make the function or the object from it. The page answers as any page whose render threw. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4152

`<OnlyIfDrawn>` was drawn by a server component. It guards the children a server component passes to a client component — they are then rendered and sent only where that component draws them — and for that it stands directly in the prop: `<Gate allowed={ok}><OnlyIfDrawn><Secrets /></OnlyIfDrawn></Gate>`. Inside another element (`<Gate><div><OnlyIfDrawn>…`) or with no client component around it, it would guard nothing and what it holds would be sent, so the page fails instead. Move it up to be the prop itself; several children may stand in one `<OnlyIfDrawn>`, and a list may hold several. [Client navigation](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn).

## BORGO_E4153

A line of `borgo dev`, once per component and page, not a failure. A client component was given server children — `children`, or an element in any other prop — and did not draw them while the server rendered it. They were rendered and sent all the same - the markup they hold inside a `<template>` after the component, and what of each child is its first level (its tag, its props, a text that is all it holds) in the page's script - so that it can show them later without asking the server: a closed dialog, the tabs that are not selected. Anyone who views the page's source reads them. If that is what you meant, nothing is wrong. If the component is a gate — a paywall, a role check, a feature flag — it hides nothing: decide on the server what to pass (`{user.admin ? <Secrets /> : null}`), or wrap the children in `<OnlyIfDrawn>`, and they are neither rendered nor sent unless drawn. In production nothing is logged; `BORGO_SSR_STATS` counts it per route as `undrawn`. [Client navigation](client-navigation.md#server-children-are-sent-whether-or-not-they-are-drawn).

## BORGO_E4154

A line of the server's log, once per page and reason, not a failure. A page with `"use client"` boundaries was rendered by `react-dom/server` where the page renderer was asked for: the renderer is off (`BORGO_E4201`), the page uses something it does not take (`BORGO_E4202` names it), or `BORGO_SSR=react` is set. The page is the same page — the same markup, the same props sent, every boundary answers — but `react-dom/server` renders a page as one tree, so the browser renders each boundary anew in place of the server's markup instead of hydrating it: a little more work at load, and a state the markup alone held (what was typed into an uncontrolled input before the script ran) starts over. Not printed under `borgo dev`, where every page is rendered this way, nor for the first pages of a process, rendered while the page renderer loads. `BORGO_SSR_STATS` counts it per route as `handedBack`. [Client navigation](client-navigation.md#one-page-whatever-renders-it).

## BORGO_E4155

A warning of `borgo build` and `borgo dev` with `BORGO_ENGINE=2`, not a failure. A component written in a module without `"use client"` is a client component of a server page because a client module exports it again (`"use client"; export { UserRow } from "./UserRow"`), and a server module of the same page also imports it straight from the module that wrote it. It is one value, and a boundary is known by its value: the direct use is rendered as a boundary too, and the props it is passed there — a whole database record, say — are sent to the browser, or refused with `BORGO_E4151`, although nothing in that server module imports a client module. Import the component from the client module everywhere, or write `"use client"` at the top of the module that defines it. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4156

With `BORGO_ENGINE=2`, a client component of a server page � a module that begins with `"use client"`, or a module it imports � imports `Island` from `borgo-framework`. An `<Island>` is a component hydrated alone on a page that is otherwise not hydrated; what a client component draws is hydrated with it already, and the entry of a server page registers no islands for its boundaries, so in the browser the island would fail or be hydrated twice. The build stops and names the file. Inside a client component, import the component and render it directly, without `<Island>`; an `<Island>` stays where a server component draws it. An import written `import * as borgo from "borgo-framework"` is not read for it. [Client navigation](client-navigation.md#use-client-in-a-server-page).

## BORGO_E4201

The page renderer is off for this process, and every page renders with `react-dom/server`, as in 1.x. Printed once at boot with the reason: a React the renderer was not compared on, a React whose internals are not shaped as it expects, or a test page it did not render byte for byte like `react-dom/server`. Pages are correct and merely not faster. Install a React the release names, or set `BORGO_SSR=react` to stop the line. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4202

A page was handed back to `react-dom/server`: it uses something the page renderer does not take, named in the line (a `SuspenseList`, a hoisted `<title>`, a function as a form's `action`, a tree deeper than the stack, …). The page is correct. Its components ran twice in that request; the route then goes straight to `react-dom/server` and is tried again later — after 30 seconds the first time, twice as long after each refusal that follows it, an hour at most, and from 30 seconds again once the renderer has rendered the route — because what was refused may have come from one request's data. Printed once per page and cause; `BORGO_SSR_STATS` counts every time under `refusals`. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4203

The page renderer met something it does not take after the first bytes of a page were sent, inside a `Suspense` boundary that finished late. That response left the boundary to the browser, which renders it as it renders a boundary that failed on the server; the page's `onError` heard it, so a shared copy is not stored. The route is `react-dom/server`'s for ten minutes or more before it is tried again. A page that exports `hydrate = false` never gets here: with nothing in the browser to render the part, such a page is rendered by `react-dom/server` whenever a part of it is still waiting when its shell is ready. [The page renderer](performance.md#the-page-renderer).

## BORGO_E4204

`BORGO_SSR_STATIC=1` is set and the static-segment transform is off for this process: its parser, `oxc-parser`, could not be loaded (a platform it has no binary for, an install without optional dependencies) or a file could not be transformed. Page modules load as written and render as without the variable. Install with optional dependencies on the platform that runs the app. [The page renderer](performance.md#the-page-renderer).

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

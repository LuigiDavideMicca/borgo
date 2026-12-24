# Error codes

A failure borgo names carries a code, `BORGO_E####`. The code is stable: it means the same thing in every release of a major, it is in the `--json` reports and in [the error overlay](dev-experience.md#the-error-overlay), and it has a section here. The words of a message are not part of that promise - they may get clearer in any release - so a script, a test or an agent matches the code and never the text.

`bunx borgo docs BORGO_E1001` finds a section from a terminal. Where a code is printed: at the end of the message, in square brackets, or on the line under it; as `code` in what `borgo build --json`, `borgo doctor --json` and `borgo upgrade --json` print and in [`/__borgo/dev/errors.json`](dev-experience.md#the-errors-as-json); and in the overlay, beside the kind of error.

The first digit says where a failure belongs: `1` what 2.0 removed or left without effect, `2` a boot refused for its environment, `3` a request the CSRF check refused, `4` a build refused or warned for what the app declares, `5` a command run where it cannot run, `6` a check of `borgo doctor`, `7` a `//borgo:route` directive borgogen cannot read. A code is never given to another failure.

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

A package of packages.ts is built for a range of borgo this one is outside of. `borgo doctor` read packages.ts and one of its packages declares a `borgo` range that does not hold this version. Install a version of the package made for this borgo, or take its line out of packages.ts. The same package stops `borgo build` with [BORGO_E9011](#borgo_e9011). [Packages](packages.md#versions).

## BORGO_E6025

Packages write types under .borgo/packages/ and tsconfig.json does not include them. A package's `.d.ts` files are written to `.borgo/packages/<name>/`, and TypeScript reads them when `tsconfig.json` has `".borgo/packages/**/*.d.ts"` in `include`, as the templates do since 2.0. `bunx borgo upgrade --write` adds the line (step `2.0/package-types`). [Packages](packages.md#entries-in-the-apps-conventions).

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

The style or bundler transform of a package is not what the contract takes. `style` is a function from the stylesheet's text to text, and it must return a string. `bundler` is a list of Bun plugins, each with a `filter` that says which client modules it reads; a plugin never sees a page of another package or a server module. [Packages](packages.md#the-three-transforms).

## BORGO_E9008

An entry a package adds to content, the sitemap, feeds, llms, admin, types or agents is not in its shape. Each of these is data in the shape the convention already has: `content` collections named for the package, `sitemap`/`feeds`/`llms` functions returning entries, `admin` entries with a label and an address, `types` as `.d.ts` files by name, `agents` as a Markdown file. The message names the field and the entry. [Packages](packages.md#entries-in-the-apps-conventions).

## BORGO_E9009

A dev panel of a package is not declared with an id, a title and an entry, or its module does not build. `dev.panels` entries are `{ id, title, entry }`, the entry a module whose default export is `(root, panel) => void`. Panels exist under `borgo dev` alone. [Packages](packages.md#dev-panels).

## BORGO_E9010

A command of a package is not a function under a plain name. `commands` maps a name - lower-case letters, digits and `-` - to a function taking the arguments. It is run as `borgo <package> <name>`. [Packages](packages.md#commands).

## BORGO_E9011

A package is built for a range of borgo this one is outside of. The record's `borgo` field is a version range and this borgo is not in it: the build stops rather than run a package against a contract it was not written for. Install a version of the package made for this borgo. A range borgo cannot read is refused with the same code. [Packages](packages.md#versions).

## BORGO_E9012

What the packages of the app add is not what packages.lock.json accepted. `packages.lock.json` holds what the app takes of each package it lists: the mount, the layout and every address of its pages, the app's layouts above them, its additions to the content security policy, its head tags as written, its settings, commands, collections, and the prefix, routes, tables, jobs, schedules and commands of its Go half. The build computes the same from the packages and compares; one difference in either direction - a package that adds what the file does not have, a file that takes what no package adds - stops the build with one line per difference. Read them, then run `borgo packages accept`, which writes the file; commit it with the change that caused it. [Packages](packages.md#what-the-app-accepts).

## BORGO_E9013

The folder of pages a package mounts holds something a package cannot bring. A package's folder holds pages and layouts. Slots (`@name`), interceptors, `_404`/`_error` pages and an empty or missing folder are refused, and so is a mount with `layout: "app"` under an app layout that has slots. [Packages](packages.md#pages).

## BORGO_E9014

A page of a package and a page of the app, or of another package, answer the same address. Nothing overrides anything: two pages at one address stop the build, naming both files. Move the package's mount in `packages.ts`, or the app's page. [Packages](packages.md#collisions).

## BORGO_E9015

style.css imports Tailwind and packages.ts does not list the tailwind package. Since 2.0 Tailwind is a package: `import tailwind from "borgo-framework/tailwind"` and `tailwind()` in `definePackages([...])`. `borgo upgrade --write` writes the file for an app that has none. Also raised when `@tailwindcss/postcss` or `postcss` is not installed. [Upgrading](upgrading.md#packages).

## BORGO_E9016

`borgo <package> <command>` names a command the package does not have. The message lists the commands the package has. A command of its Go half is known once `borgo build` or `borgo dev` has written `.borgo/api-packages.json`. [Packages](packages.md#commands).

## BORGO_E9017

A package's record at boot is not the record the build checked. The build writes into the manifest what it checked of each record: mount, layout, policy, head tags, settings, commands. The server computes the same from `packages.ts` when it starts and refuses to serve when one differs - a package that answers one thing to the build and another to the server, or a `packages.ts` edited after the build. Build again; `borgo packages` says what a new build would ask the app to accept. [Packages](packages.md#what-the-app-accepts).

## BORGO_E9018

A layout of the app stands above a package's mount and cannot be put in front of the package's pages. A package's pages stand behind every layout of the app whose addresses hold the mount, route groups included. When those layouts are not one chain - two groups side by side, or a layout under `[param]` or `[lang]` whose guard reads what a package's page does not have - the build stops instead of leaving a guard out. Mount the package elsewhere, or say which folder's layouts frame it: `definePackages([...], { cms: { under: "(private)/admin" } })`. The layouts left out are recorded in `packages.lock.json` as `notBehind`. [Packages](packages.md#guards).

## BORGO_E9019

A page of a package would take an address a dynamic page of the app, or of another package, also answers. A static address wins over `[param]` and `[...rest]`: a package mounted at `/admin/cms` would answer in place of the app's `pages/[section]/[id].tsx`, and that page's guard would not run. Refused, naming both, unless the app lists its own page: `definePackages([...], { cms: { over: ["pages/[section]/[id].tsx"] } })`, recorded in `packages.lock.json`. Between two packages it is always refused. [Packages](packages.md#collisions).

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

A migration of a package touches a table or an index that is not the package's. A package's migrations create, alter and drop only names that start with its own prefix (`analytics_`), written bare so that they can be checked. `migrate` refuses the file before running any of it. [Packages](packages.md#migrations).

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

A route, a middleware, an export, a schedule or a readiness check was registered by a Go package that is not the app's and is not a mounted package. At `Serve`, borgo reads who registered each thing from the call stack. Code of the app's own module may register anything; a mounted package registers through its `Mounter`; anything else - a dependency whose `init()` calls `borgo.Handle` - stops the boot, naming the package and the file and line. Mount it with `pkg.Mount(borgo.Under(...))`, or, for a dependency the app trusts to register by itself, say so in `main`: `borgo.AllowRegistrations("example.com/dep")`. [Packages](packages.md#who-registered-what).

## BORGO_E9068

What a mounted package registered is not what the build read of it. borgogen reads a package's `Mount` and writes what it registers into `api/borgo.gen.go` (`borgo.ExpectMounted`); at `Serve` the same is compared with what the package did register - routes, exports, job kinds, schedules, commands. A package that registers through a helper the build cannot read, or only when an option is set, differs. Register in `Mount` itself, under constant names; then build again. [Packages](packages.md#who-registered-what).

## BORGO_E9069

`borgo.Under`, `borgo.AllowRegistrations` or `borgo.ExpectMounted` was called by code that is not the app's. Where a package is mounted, and which dependency may register by itself, are the app's lines in `main.go`: a dependency cannot mount itself or allow itself. Also raised when `ExpectMounted` is called twice. [Packages](packages.md#who-registered-what).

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

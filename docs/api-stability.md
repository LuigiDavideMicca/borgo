# API stability

What borgo's version number promises, what counts as breaking it, and what happens when something has to change anyway.

This is the policy borgo commits to. It was written for 1.0 and rewritten for 2.0, the first major, because a rule of the first version could not be kept: it let a major remove only what two minors had already warned about, which left 2.0 able to remove one function. A major that cannot change anything is not a major. The rule now is the one under [what a major may do](#what-a-major-may-do): inside a major nothing stable breaks; a major breaks what it needs to, and pays for each break with a migration.

The catalogue of what is covered — every symbol, with a stable, provisional, deprecated or internal marker (provisional marked nothing from 1.4 to 2.0, which ships its new packages with it) — is [the API reference](api-reference.md).

## One version number, four artifacts

borgo ships as four things that must agree:

| Artifact | Where it lives | How it is versioned |
| --- | --- | --- |
| `github.com/LuigiDavideMicca/borgo/v2` | the repository root | resolves the `vX.Y.Z` git tag |
| `borgo-framework` | `packages/borgo` | npm, same `X.Y.Z` |
| `create-borgo` | `packages/create-borgo` | npm, same `X.Y.Z` |
| the `borgo` CLI | `bin` of `borgo-framework` | same package, so the same version |

They move together. release-please maintains one release PR from conventional commits, which writes the one version into both `package.json` files and `borgo.Version`; merging it tags `vX.Y.Z`, and both npm packages are published by hand from that tag; the Go module resolves the same tag because it lives at the repository root. There is no combination of "Go module 1.4 with `borgo-framework` 1.2" that we test or support.

**The Go path carries the major.** Go asks it of every module from its second major on: 1.x is `github.com/LuigiDavideMicca/borgo`, 2.x is `github.com/LuigiDavideMicca/borgo/v2`, and the two are different modules to it. So `go get -u` never moves an app across a major, and `@latest` of the path without `/v2` stays at the last 1.x. The modules of their own in the same repository end in it too, after their name: `github.com/LuigiDavideMicca/borgo/imagecodec/v2`, `…/borgo/saml/v2` and `…/borgo/ldap/v2`, tagged `imagecodec/vX.Y.Z`, `saml/vX.Y.Z` and `ldap/vX.Y.Z` beside borgo's own tag.

The practical consequence: **a breaking change to any one of the four is a major bump for all four.** A Go-only rename does not get to be cheap because the npm packages were untouched.

## Semantic versioning, as applied here

- **Major (`3.0.0`)** — any breaking change to any covered surface, as defined below.
- **Minor (`2.4.0`)** — new APIs, new conventions, new CLI commands and flags, new environment variables, new deprecation warnings. Anything additive.
- **Patch (`2.4.1`)** — bug fixes, performance work, documentation, and behaviour changes that bring the implementation into line with documented intent.

The commit types map onto that directly: `feat:` produces a minor, `fix:` and `perf:` produce a patch, and a `!` or a `BREAKING CHANGE:` trailer produces a major. During 0.x, `bump-minor-pre-major` was set, so a breaking change landed as a minor — which is exactly why 0.x was not the stability promise.

## What counts as a breaking change

Each surface breaks differently. All five of these are contracts.

### The Go module

Breaking:

- Removing or renaming an exported symbol, or changing its signature.
- Adding a required field or a method to an exported interface (`PasswordHasher` gaining a method breaks every app that implements it).
- Changing the meaning of a return value — for example, making `GetSession` report `true` for an expired session.
- Changing an HTTP status a documented handler produces: `LoginHandler` answering 400 instead of 401, `RegisterHandler` answering 200 instead of 201, `Authed` answering 403 instead of 401.
- Changing a wire format both halves rely on: the session cookie envelope, the password hash string format, the SSE frame shape, the relay's websocket frames.
- Tightening a default such that previously working apps stop working — dropping `Bind`'s cap from 1 MB, say. (2.0 made one such change under [what a major may do](#what-a-major-may-do): an *absent* `SESSION_SECRET` is fatal at boot in production for an app that uses sessions. An app with no sessions still boots without one, because it is a legitimate app; a `SESSION_SECRET` that is set but shorter than 32 bytes was fatal at boot already, for every app: a searchable key is not a weaker secret, it is no secret.)

Not breaking:

- Adding a new exported function, type or struct field — `(*SSEStream).Close()` and `ErrStreamClosed`, `Middleware`, `CheckEnv` and `ServeContext` all arrived this way, beside what existed.
- Adding an optional field to a struct users construct with field names (which is how `Auth` is documented and used).
- Loosening a limit, or making an error message clearer.
- Anything about unexported symbols.

### The npm packages

Breaking:

- Removing or renaming a **stable** export from `borgo-framework`.
- Changing the shape of `LoaderContext`, `ActionContext` or `PrerenderContext` in a way that invalidates existing loaders.
- Narrowing an accepted type, or widening a returned one, such that a previously compiling app stops compiling. **A change that turns green `tsc` red is breaking, even if the runtime behaviour is identical.**
- Removing an entry from `exports` in `package.json`.
- Raising the minimum Bun or React version to a new major. `engines.bun`, `peerDependencies` and the `go` directive are part of the contract. The `go` directive is held to the rule under [floors](#floors), which is not the rule 1.x had.

Not breaking:

- Adding an export, an optional property, or a new overload that accepts strictly more — `subscribe` gaining an optional third argument (`{ onRefused }`) is the model: every existing call still compiles.
- Changing anything reachable only through `borgo-framework/internal`, `/router`, `/runtime`, `/refresh-runtime` or `/package.json`, all of which are internal. `/internal` most of all: it exists because generated code has to import `registerCsrf`, `registerIslands` and `withCsrf` from somewhere, and its name is the whole disclaimer.
- Making an inferred type *more* precise, where the extra precision only rejects code that was already wrong. (This one is a judgement call. If it turns real apps red, it is breaking regardless of who was right.)
- Raising a floor as [floors](#floors) allows.

### Floors

A floor is the oldest Bun, React and Go an app may run borgo on. Raising one locks somebody out, so it is done for a reason that is written down, and never silently.

- **Bun and React:** a minor may raise the floor inside their major (Bun within its major, React within 19). A new major of either is a major of borgo.
- **Go:** a minor may raise the `go` directive to a newer Go minor **when the Go team no longer supports the one it names**. Go keeps two minors alive; under the 1.x rule, which forbade a new Go minor outside a major, a borgo major that lived longer than a year would have left every app on a Go without security fixes. A minor does not raise it earlier than that, and a patch never does.
- In every case the new floor is a release the CI floor column runs, [upgrading](upgrading.md) names it with what to do, and `borgo doctor` names a machine that is short of it.
- **Security is the one reason a patch may raise a floor:** when the release an app is allowed to run has a published advisory in something borgo uses, and a fixed release exists, the floor moves to the fixed one.

### The CLI

Breaking:

- Removing a command or a flag, or changing what one does.
- Changing an exit code. `borgo build` exiting non-zero on failure is what CI pipelines branch on.
- Changing an output path: `public/assets/`, `dist/`, `dist/site/`.
- Requiring a flag that used to be optional.

Not breaking:

- New commands, new flags, new subcommands — `--debug`, or one more check in `borgo doctor`.
- Changing what the banner or the build table looks like.

### Generated output

`borgogen` and the build write files that other files import. That makes their *interface* a contract, even though nobody writes them by hand:

Breaking:

- Changing the module specifier generated code imports from, without keeping the old one working.
- Changing the exported names or types of `.borgo/routes.gen.tsx`, `.borgo/client-routes.gen.ts`, `.borgo/api-types.d.ts` or, since 1.4, `.borgo/page-routes.d.ts` — `routes`, `notFound`, `serverError`, the `ApiRoutes`, `WsEvents` and `PageRoutes` augmentations, and how a page's address is spelled as a key of `PageRoutes`.
- Changing how a Go type maps to a TypeScript type, where the new mapping fails to compile against existing app code.
- Since 1.5.0, removing a field of `.borgo/api-routes.json`, or changing what one means, without raising its `version`. Adding a field is not breaking; neither is a fact the analysis learns to see that it left out before.
- Since 2.0, removing a key of what `borgo routes --json`, `borgo doctor --json`, `borgo build --json` or `borgo upgrade --json` print, or changing what one means, without raising the `version` the report carries. Adding a key is not breaking, and neither is a check `borgo doctor` gains. `borgo audit` and `borgo openapi diff`, new in 2.0, are provisional: their reports carry a `version` too, and their flags, ids and rules may still change in a minor, with a note in upgrading.
- Changing the generated file *paths*, which apps commit, `.gitignore` and diff in CI.

Not breaking:

- The exact formatting: whitespace, key order, comment wording, the header line. CI compares regenerated output against the committed copy, so formatting changes do produce a diff and a `chore:` commit — that is a repository chore, not a user-facing break.
- A *more precise* mapping that only rejects bodies the server already refused, or accepts ones it already took — the same judgement call as the npm rule above, and held to the same test: if it turns a real app red, it is breaking regardless.

The worked example, because it is the most recent one: request types. A struct handed to `Bind` used to render as the same interface as the response, with every field required. `encoding/json` requires none of them — an absent or `null` field is not an error — so the type refused `{}`, a body the server accepts. The fix renders the request side as `<Name>$Request` with every property optional and nullable, and is **breaking by this page's own rule**: a caller that constructed its body inline compiles unchanged, but one that declared a variable of the old type name (`const body: TaskCreate = …`) does not, and a green `tsc` turned red. It shipped as a `fix!:` with a `BREAKING CHANGE:` trailer, which under `bump-minor-pre-major` lands as a 0.x minor. After 1.0, the same change is a major — the generated *names* are part of the contract, and `$Request` and `$Addressable` are the two suffixes it reserves. What borgo will not do is leave a type that lies in the direction that costs a compile error for a request that works; the [typed bridge](typed-bridge.md#the-request-side-what-the-decoder-accepts) lists the seven places the request type still cannot be exact, and each is pinned by a test so that a change in either direction is noticed rather than believed.

### File conventions

The conventions in the [reference](api-reference.md#file-conventions) are the framework's real API for most users. Changing one is breaking:

- Renaming or re-scoping a directory (`pages/`, `islands/`, `api/`, `public/`).
- Changing what a special filename means, or which names are special.
- Changing route derivation: how `[id]` maps to `:id`, how `index` collapses, how static and dynamic segments are ordered against each other.
- Changing the meaning of a page export, or making `hydrate` accept something it previously rejected — or reject something it accepted.
- Changing directive syntax (`//borgo:route`, `//borgo:type`) or its attachment rules.
- Changing a cookie name, a reserved URL path, or a `data-borgo-*` attribute that persists in server-rendered HTML.

Adding a new convention — a new special filename, a new optional page export — is a minor.

A convention may start provisional, like an API, and be promoted when it has been used for real. 1.4 promoted every convention and every API that was provisional, its own additions included - [the list](upgrading.md#everything-provisional-is-stable) is in upgrading - so what follows is stable and covered by this page like the rest, in every part it names. New in 1.3: [catch-all routes](pages-and-routing.md#catch-all-routes) (`[...name]` and `[[...name]]`, their order against each other, and the `string[]` a page receives), and [a site in several languages](i18n.md): `i18n.ts`, `pages/[lang]/`, `defineI18n`, `useLanguage`, the alternates written into the head, `messages/`, `useT` and the ICU subset `t()` reads, and `borgo i18n check`. And [the redirect table](pages-and-routing.md#redirects): `redirects.ts`, `defineRedirects` and the shape of an entry, the checks the build makes, where the front answers it, the `redirect` field of the access log, and the `_redirects` file `borgo export` writes. And [fonts](fonts.md): `fonts.ts`, `defineFont` and the shape of a declaration, what it returns, the names the build gives the files and the stylesheet, the rules it writes, how the fallback face is measured and fitted, where the links go in the head, and the `borgo font` commands, their flags and what they write. And [images](images.md): the `images/` folder, `Image` and its props, `StaticImage` and the shape of the record an import is, `images.ts`, `defineImages` and the settings it takes, their defaults and their ranges, how a folder's settings apply, the formats, the names the files are given, what the build strips, turns and refuses, the cache in `.borgo/cache/images`, and sharp as the encoder. And [sitemap, robots.txt and feeds](sitemaps-and-feeds.md): `sitemap.ts`, `robots.ts` and `feeds.ts`, `defineSitemap`, `defineRobots` and `defineFeeds` and the shapes they take, which pages are listed on their own, how an entry of `pages/[lang]/` is named and expanded and when `x-default` is written, the `/sitemaps/<n>.xml` parts, the bytes of `robots.txt`, the elements each feed format is written with, the head links, where these addresses sit against pages, files and redirects, the policy they are cached under, and what `borgo export` writes and leaves out. And [social cards](social-cards.md): a page's `card` export and a layout's, `defineCard` and the shape it takes, the `/og/` addresses, the metas written into the head and when they step aside, what a card may draw and the limits it is held to, the policy it is cached under, and the renderer - satori and resvg, the app's dependencies, whose ranges a minor may move. A file named with `[...name]` was routed as its literal text before 1.3, an address nobody typed; giving the name a meaning is a new convention, not a changed one. As an API: [the visitor's country](middleware-and-authorization.md#the-visitors-country): `borgo.Country`, `country` in the contexts of loaders, actions and `middleware.ts`, `BORGO_COUNTRY_HEADER`, `BORGO_GEOIP_DB` and `BORGO_COUNTRY_ORDER`, which codes count as no country, the order the sources are asked in, the `country` field of the access log, and what a cached page's copy reads. And [what kind of request a record of the access log was](deploy.md#request-ids-and-logs): the `kind` field and its names - twelve since 1.4 added `vitals` - what decides each, the `X-Borgo-Prefetch: 1` the client runtime marks a prefetch with and the `?__borgo=view` note it sends for a page it shows, and the `204` the front answers the note with. A minor may add a name, which is not a break: a reader that meets one it does not know should take it as `other`, never as a page view. New in 1.4: [an app without a language in its addresses](i18n.md#an-app-without-a-language-in-its-addresses) - `localePrefix` and `cookie` of `defineI18n`, the order a request's language is decided in, `borgo.SetLanguage` and `borgo.Language`, and how a cached page is kept per language there; [the files a card draws a family with](fonts.md#the-files-of-a-card) - `card` of `defineFont`, how the face nearest a weight is picked, and `borgo font add --card-weights`; [llms.txt](sitemaps-and-feeds.md#llmstxt) - `llms.ts`, `defineLlms` and the shape it takes, and the markdown it writes; and [IndexNow](sitemaps-and-feeds.md#indexnow) - `indexNow` of `defineSitemap`, the key file, `borgo indexnow`, its flags and `.borgo/indexnow.json`. Also since 1.4, [the theme](theme.md): `theme.ts`, `defineTheme` and the option it takes, `useTheme`, `setTheme` and `ThemeToggle` and its props, the `borgo_theme` cookie and its attributes, the `data-theme` and `color-scheme` written on `<html>`, `POST /_theme` and what it answers, and the copies per theme the go front keeps of a cached page, with their `Vary: Cookie`. Also new in 1.4: [a page's own sources](security.md#a-pages-own-sources) - the `csp` export of a page and a layout, `defineCsp`, the directives and sources it takes, how they are merged into the policy, and the full load a client navigation becomes between documents of different policies; and the `hosts` and `trailingSlash` exports of `redirects.ts` - `defineHosts` and the shape of a line, how a `Host` is matched, which requests are never moved, and which addresses `"always"` spells with a slash.

New in 1.4: [client entries](client-entries.md) - the `client/` folder and which of its files are entries, the names an entry may have, a page's and a layout's `scripts` export and the order the entries are loaded in, `client.config.ts`, `defineClient` and the shape it takes, the tags written into the head and the `data-borgo-entry` attribute, how an entry is bundled (its own `Bun.build`, `publicPath` `/assets/`, an inline source map in dev), its record in `.borgo/build-output.json`, and a client navigation from or to a page with entries being a full page load.

## What the promise does not cover

Deliberately outside the guarantee, in any release:

- **Internal exports.** Everything marked internal in [the reference](api-reference.md), including all of `borgo-framework/internal`, `/router`, `/runtime` and `/refresh-runtime`, and every unexported Go symbol. These move without notice — `registerCsrf` and `registerIslands` already did once, from the root entry to `/internal` in 0.21.
- **[Intarsio](intarsio.md), turned on by `--intarsio` or `"borgo"` in `package.json`.** New in 2.0 and opt-in. Stable: the flag, the keys `engine` and `navigation` with their values, that `borgo start` follows its build, and that an app which does not ask gets the bytes `react-dom/server` writes. Not stable: the file `.borgo/engine.json`, when `borgo dev` draws a page a second time, and what it says of it.
- **The inside of the page renderer.** New in 2.0 and opt-in, what renders the pages under `--intarsio` or `BORGO_SSR=borgo`: the files under `borgo-framework/src/ssr-string` (`engine.js`, `transform.js`, `static-runtime.js`, `index.ts`, `switches.ts`, `pinned.js`), the names `__ssrS`, `__ssrT` and `__ssrM` the transform writes into a server module, the file `.borgo/ssr-segments.json`, the three variables `BORGO_SSR`, `BORGO_SSR_STATIC` and `BORGO_SSR_STATS` and the shape of the stats file, which pages it hands back to `react-dom/server`, and the set of React versions it is pinned to. What is covered is the result: with or without it, a document is the bytes `react-dom/server` writes for that page, except the order and the cut of the late chunks of a streamed page.
- **Server pages (`BORGO_ENGINE=2`) and `borgo-framework/cache`.** New in 2.0 and behind a switch. Stable: that `cache(fn)` returns a function with `fn`'s signature that may answer a repeated call of one request from memory, and that an app which never sets the variable is unaffected. Not stable yet: the variable's name and values, the `data-borgo-iid` attribute, the file `.borgo/island-scope`, and which pages the mode covers.
- **Navigation between server pages (`BORGO_NAVIGATION=1`).** New in 2.0, behind a switch beside `BORGO_ENGINE=2`. Stable: that an app which never sets the variable is unaffected, and that a navigation shows the page of its address, by data or as a document. Not stable, and not meant to be: the answer to `?__borgo=nav`, its headers, the names of its files in `/assets/`, `.borgo/navigation.json`, `window.__BORGO_NAV__`. Not stable yet: which navigations are by data, and the reasons `borgo_navigation_documents_total` counts.
- **`borgo-framework/keep`.** New in 2.0, behind `BORGO_ENGINE=2`. Stable: that a component reading what it does not declare is never kept, and that an app which does not import it is unaffected. And that nothing of a kept page behind a guard is sent before the guard has answered. Not stable yet: the names, the options, what a kept component and a [live part](kept-components.md) may hold, and how the two processes speak of them.
- **[React Compiler](react-compiler.md).** New in 2.0, provisional. Stable: that an app without `react-compiler.json` is unaffected, that the server never runs compiled code, and that a function the compiler does not take stays as it is written. Not stable yet: the shape of `react-compiler.json`, the package that compiles and the version borgo takes, the code that comes out, and what `borgo compiler` proposes and prints.
- **[Islands of another framework](adapter-islands.md).** New in 2.0, provisional. Stable: that an app without `adapters` in `client.config.ts` is unaffected, that a page draws one with `<Island>`, and that its props are data. Not stable yet: the shape of an adapter (`borgo-framework/adapters`), the options of the three borgo has, the files `.borgo/adapters/`, `.borgo/adapters.gen.ts`, `.borgo/adapter-islands.*` and `.borgo/island-props/`, the attributes `data-borgo-iid`, `data-borgo-key`, `data-borgo-at`, `data-borgo-islands` and `data-borgo-loader`, and `self.__borgoIslands`.
- **`"use client"` boundaries in server pages.** New in 2.0, behind `BORGO_ENGINE=2`. Stable: that an app which never sets the variable is unaffected, and what may be passed to a client component. Stable too: `<OnlyIfDrawn>`, and that a provider in a client component reaches the client components among its server children. Not stable yet: the markers in the document (`<!--~b1.token-->`, `<!--~s0.token-->`) and their token, `self.__b`, the files `.borgo/boundaries.gen.ts`, `.borgo/boundaries.json` and `.borgo/b-*.tsx`, the names of the entries in `/assets/`, `borgo-framework/boundary`, the keys `undrawn` and `handedBack` of `BORGO_SSR_STATS`, and whether a boundary is hydrated or rendered anew when `react-dom/server` rendered the page.
- **Exact generated formatting.** Whitespace, ordering, comments and the file header in generated files.
- **Log lines.** Wording, colour, ordering and the presence of any particular startup, build or warning message. Do not parse them; `/healthz` and `/metrics` exist for machines.
- **Console output shape.** The startup route table, the build asset table, `borgo doctor`'s report layout. The exit codes are covered; the text is not.
- **Error message text.** The words of a message may get clearer in any release. Two things inside a message are covered, because they are what a program compares: sentinel errors (`ErrUserExists`, `ErrNoSessionSecret`), compared with `errors.Is`, and, since 2.0, [error codes](errors.md) - a `BORGO_E####` keeps its meaning for the whole major, is not reused, and is in the `--json` reports as `code`. A failure that has no code yet may gain one in a minor.
- **Timing and internal tuning.** Pool sizes, buffer thresholds, the hash-slot count, backoff schedules, prefetch delays and cache TTLs in the client runtime. Documented defaults for *user-visible* behaviour — `Bind`'s 1 MB, the 7-day session, the timeouts with environment variables — are covered.
- **Dependencies' own APIs.** React, Bun and Go's standard library are yours to track; borgo pins ranges but does not re-promise their surfaces.
- **The example app, the templates' application code, and anything under `examples/`.** Templates are a starting point, not a library.
- **Provisional APIs**, by definition: a minor may change one with a migration note. 1.4 made every one of its time stable; 2.0 ships new packages marked so, and [the package surface](packages.md#stability) itself (`packages.ts`, `definePackage`, `borgo.Under` and the `Mounter`) - [`mail`](mail.md), [`account`](account.md), [`totp`](totp.md), [`passkey`](passkey.md), and what it added to [`jobs`](jobs.md) and to [`migrate`](migrate.md#checking-before-a-deploy) (`check`, the gate, `backup`) - until they have been used for real. The table `jobs` works on is not provisional: its shape changes only in a major, whatever reads it.

Stable since 1.4, from their first release or promoted to it: package [`jobs`](jobs.md), new in 1.3 and provisional then, with its new `Backend` and `Visibility`; [scheduled jobs](cron.md) - `borgo.Cron`, package `cron` and the series it writes on `/metrics`; and package [`migrate`](migrate.md) with `borgo migrate`. The shapes of their tables are covered too: `jobs.Schema`, `jobs.SchemaSQLite`, `cron.SchemaPostgres` and `cron.SchemaSQLite` change only in a major, and `migrate`'s `schema_migrations` - its columns, and the tables of older runners it reads - with them. What they write to the log is not covered, like every log line; the error values they compare with `errors.Is` are. `limitpg`'s `borgo_limits` table is held to the same rule.

## What a major may do

A major breaks what it needs to. It may remove or rename a stable API, change what a convention means, tighten a default, change route derivation, a directive, a generated name, a wire format or a reserved name, and raise any floor. It does not need the thing to have been deprecated first: waiting two minors to announce a removal that the next release is built around helps nobody.

What a major owes in exchange, for **every** break, with no exception:

1. **A line in [upgrading](upgrading.md)**, under the major's heading: what changed, why, and the exact edit that moves an app across. The list is complete: a break that is not on it is a bug, and is fixed as one.
2. **A failure that names the fix.** An app that still uses the old form fails at `borgo build`, at boot or in `tsc` with a message that says what to write instead. A break never shows up as different behaviour in production with nothing said. Where a silent change of meaning cannot be turned into an error, `borgo doctor` reports each place it applies.
3. **[`borgo upgrade`](dev-experience.md#borgo-upgrade)** makes the edit itself wherever it is mechanical, and lists what it left for a person, by file and line.
4. **The previous major gets the warning where it can.** If the last minor of the old major can name the replacement without changing behaviour, it does. This is a courtesy, not a gate: a major is not held back for it.

What a major does not do: break something for tidiness. Each break on the list carries its reason, and "the old name was ugly" is not one.

Data at rest is held to a stricter rule than code: a session cookie, a password hash, a row of `jobs`, `cron`, `schema_migrations` or `borgo_limits` written by the last release of the old major is read by the new one, or is migrated by a step the upgrade guide names. An upgrade does not sign every visitor out or lose a queue unless the guide says so in its first lines.

## Deprecation policy

Inside a major, nothing stable disappears. The sequence there:

1. **Deprecated.** The API is documented as deprecated, with a named replacement and a concrete migration, in the release notes and in [the reference](api-reference.md). It keeps working exactly as before.
2. **Warned.** The release that deprecates it, or the next minor, emits a warning that names the replacement — a `//` `Deprecated:` doc comment on the Go side (which `go vet` and every editor surface) and a one-time runtime log line where a comment is not enough; a `@deprecated` JSDoc tag on the TypeScript side, which turns the symbol strikethrough in an editor. Behaviour is unchanged.
3. **Removed in a major**, under [what a major may do](#what-a-major-may-do).

The warning must always name the replacement and must be actionable without reading the source. A deprecation with no replacement is not a deprecation; it is a removal, and it waits for the major.

Security fixes are the one exception, and a narrow one: if an API cannot be made safe without changing it, it changes in a patch, with the reason published. This has not happened and we would rather it did not.

## Support policy

What the sections above add up to, said once:

- **A release keeps the documented API of the one before it in the same major.** What [the reference](api-reference.md) marks stable does not break before the next major, so the upgrade from any 2.x to a later 2.x is the upgrade this page describes: additions, and deprecation warnings.
- **Fixes land on the latest minor of the current major.** A bug fix or a security fix is a patch release of it. Earlier minors are not patched separately, and do not need to be: moving to the latest minor is the non-breaking upgrade the first point promises, and [upgrading](upgrading.md) lists what each one can change.
- **The previous major is not patched once the new one is out**, except for a security fix during the time the upgrade guide gives for moving, which it states in its first lines. The way forward from 1.x is 2.0, by [its guide](upgrading.md).
- **The four artifacts are supported at one version**, as [above](#one-version-number-four-artifacts): a mix of versions is not a configuration that fixes are made for.
- **Versions before 0.30 are not supported**; an app on one reaches a supported version through [0.30's guide](migration-0.30.md).

This page makes no promise measured in time — no support window, no release schedule. The promises are about what a version number means.

## When borgo will not add what you need

[VISION.md](../VISION.md) lists what is permanently out of scope — an ORM, a job broker, email in the core, a scheduler of its own, a Redis abstraction, GraphQL, cloud SDKs, a CMS, a plugin system that changes the app, magic configuration. That list is not going to shrink - what 2.0 added beside it is [packages](packages.md), a provisional contract by which code written elsewhere adds to an app and never changes it - so the question worth answering here is what you do instead.

**Reach for the platform underneath.** borgo is deliberately thin over things that already exist. The Go side is `net/http` — any middleware, any client library, any `database/sql` driver works unchanged, and `borgo.Handle` takes an ordinary `http.HandlerFunc`, so wrapping it is composition, not a plugin. The render service is Bun and React; a loader is an async function that can call anything.

**Put it beside borgo, not inside it.** A broker is a separate process; borgo's [queue](jobs.md) is a table. A scheduler of its own is a `time.Ticker` in `main.go`, or cron; borgo's [`borgo.Cron`](cron.md) is a function on a schedule. Email is [a package beside the core](mail.md), or one library call in a handler. None of these need to know borgo exists, which is precisely why borgo does not need to know they do.

**Own the seam yourself if it is on the seam.** If what you need genuinely spans Bun and Go — a new kind of typed bridge, a different session encoding — that is the one category where an external library cannot help, and it is worth an issue. It may be in scope. Bring the use case and the cost, in the terms [VISION.md](../VISION.md) sets out: does it move work out of the request path, materially remove a class of mistakes, or live somewhere no library can reach?

**Fork the file.** The framework is small enough that reading and changing the source is the supported extension mechanism, and it is stated as such. If you need a different gzip threshold or a different cookie policy, the code that decides it is a few dozen lines in one file. That is a feature of the design, not a failure of it.

**And if you have to leave, leaving is cheap.** No proprietary component protocol, no bespoke module graph, no platform lock-in: pages are React, handlers are `net/http`, the build is one `Bun.build` call. Whatever borgo will not give you, it also will not hold onto.

## Reporting a stability problem

If a release breaks you and this page says it should not have, that is a bug and it takes priority over the feature it shipped with. Open an issue with the version you moved from and to, and the smallest thing that stopped working. See [reporting a bug](faq-and-troubleshooting.md#reporting-a-bug).

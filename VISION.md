# borgo's vision

This file is for people who work *on* borgo, not people who build *with* it. Users get [the README](README.md) and [the docs](docs/README.md). Contributors get this: the principles the codebase already lives by, why each one is grounded in how borgo actually works, and the list of things that will not be added no matter how often they are asked for.

Read it before opening a pull request that adds a feature. Every principle below has cost someone a rewrite at least once.

## The principles

### 1. Move work out of the request path

Anything that can be decided at build time, at boot, or once per process must not be decided per request.

This is not an aspiration, it is how the code is shaped. `borgogen` derives the entire type bridge at build time so no request pays for it. The route manifest, the client manifest and the island registry are generated `.tsx` files, not directory scans. `borgo build` precompresses assets to `.gz`/`.br` so serving one is a file read and a header, not a compression. `gzip.Writer`s and HMAC session signers are pooled in `sync.Pool` because a deflate window is ~800 KB and rebuilding one per response dwarfs everything else in a handler. `borgo.Serve` snapshots the route registry into its mux exactly once — which is why `Handle` panics if it is called afterwards, rather than quietly accepting a route nobody will serve.

The corollary is the review question: *what does this cost per request?* If the answer is "a little", the feature needs to earn it.

### 2. Prefer code generation over runtime reflection

`borgogen` is `go/ast` + `go/types`. There is no `reflect` in the type bridge, no decorators, no runtime route registry built by scanning a directory. The generated `.borgo/api-types.d.ts` and `api/borgo.gen.go` are ordinary files a human can read, diff and blame — and CI does exactly that, failing if regenerating them produces a diff.

Generation also makes the framework's blind spots *visible*. A response written through a helper in another module types as `unknown` in TypeScript, and the escape hatch is a `//borgo:type` directive you can see. Reflection would have guessed, and guessed silently.

### 3. Prefer conventions over configuration

There is no `borgo.config.js`. There never will be. `pages/` are routes, `islands/` are islands, `api/` is Go, `public/` is served, `index.html` is the shell, `_layout.tsx` / `_404.tsx` / `_500.tsx` are special because their names say so, and `export const hydrate` is read *statically from the source text* precisely so the convention cannot depend on running the page.

What configuration exists is environment variables, and they describe facts about the deployment (which port, which secret, where the api lives), not choices about behaviour. A knob that changes what the framework *does* is a convention that was not decided firmly enough.

### 4. Keep the public API small

The root Go package exports about two hundred names. The npm package has one entry point every app imports, and a few beside it for those that need them (`/keep`, `/cache`, `/testing`, the adapters). That is the whole surface, and [the reference](docs/api-reference.md) lists all of it in one file.

Every export is a promise that outlives the release it shipped in. An unexported helper can be rewritten on a Tuesday; an exported one is a support obligation for the rest of the major. When a change can be made without adding a name, make it without adding a name.

### 5. Ship a complete framework, not a framework plus twenty required plugins

An app scaffolded with `create-borgo` can serve pages, call typed Go routes, sign sessions, hash passwords, defend form actions against CSRF, stream server-sent events, relay WebSocket topics, compress its own responses, export itself statically, generate its deploy configs and diagnose its own environment — with one dependency in the Go module that reaches the binary, the Go project's own `golang.org/x/image`, and four in the npm package.

The point is not minimalism for its own sake. It is that a framework whose "getting started" ends with choosing between four session libraries has moved its hardest decisions onto its users. Everything in the list above is something nearly every app needs and nearly every app would otherwise get subtly wrong.

### 6. Every feature must justify its runtime and maintenance cost

Features arrive with numbers. The gzip middleware buffers the first kilobyte because below that the gzip header eats the saving. The response-header snapshot in that middleware is documented as two allocations and ~0.3 µs per response, "under a percent of serving a real request", because someone measured it before shipping it. Login hashing is admitted through a semaphore sized at half of `GOMAXPROCS`, because one PBKDF2 verify costs ~140 ms of CPU and unauthenticated login traffic is otherwise a denial-of-service vector.

A feature proposal that cannot state its cost has not been finished yet.

### 7. The core stays boring, predictable and stable

Go handlers are `func(http.ResponseWriter, *http.Request)` registered on `net/http` method patterns — the standard library's own router is the authority on pattern syntax and conflicts. Pages are plain React components. There is no bespoke async model, and no protocol between the server and the browser but HTML, JSON and React's own hydration.

2.0 added an exception that has to keep earning its place: [Intarsio](docs/intarsio.md), a page engine of borgo's own. It stays inside three limits. It is off until an app asks. Its output is compared byte for byte with `react-dom/server`, which draws whatever the engine does not take. And in the browser the components run on React itself. A change that breaks one of the three is a change to this file first.

Boring means a Go developer can read `borgo.go` in an afternoon, and a React developer already knows how a page works. It also means most bugs are in *your* code, which is where you can fix them.

### 8. Security is a default, not an option

CSRF enforcement is on in production without anyone opting in. Session cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` behind one env var. A request carrying two session cookies is treated as having none, because "first cookie wins" is a session-fixation attack. A failed login verifies a dummy hash so a missing user costs the same as a wrong password. `Bind` caps bodies at 1 MB by default and you must ask for more.

Every one of those is a default someone would have failed to set. Any feature that makes the safe path the longer path is the wrong shape.

### 9. Fail loudly at the boundary, quietly in the request path

`Handle` panics at registration for a malformed pattern, with the file and line of the offending call. A malformed `BORGO_*_TIMEOUT` panics at boot, before the startup banner prints. A missing `SESSION_SECRET` warns at startup instead of surfacing as per-request 500s while `/healthz` stays green.

Once requests are flowing, the polarity flips: a panicking handler becomes a 500 with the abandoned response's headers cleared, an unencodable SSE payload is logged and dropped rather than disconnecting every subscriber, and a slow client skips messages instead of blocking the publisher. Mistakes should be impossible to miss at startup and impossible to escalate at runtime.

### 10. Two processes, one front door — the deployment shape is part of the design

The shape is one container or one box: a Go front that is also the API, a Bun render service behind it on loopback, a reverse proxy or a platform's own in front. `borgo start` supervises both, and the Go side watches `BORGO_PARENT_PID` so a force-killed supervisor on Windows — which delivers no signal — cannot leave an orphan holding the port.

A platform that stops the container when nobody asks for it keeps that shape, and `borgo deploy init` writes its file. Edge and function-per-request targets do not, and are not on the roadmap: they are not merely unimplemented; they contradict a shape the rest of the framework depends on.

### 11. Types are end to end, or honest about not being

The typed bridge covers what static analysis can prove and says `unknown` where it cannot. CI actively asserts the *negative* cases — that a wrong request body, a wrong WebSocket payload and a wrong published event all fail `tsc`. A type system that only proves the happy path is decoration.

### 12. The tool tells you what it did

Startup prints the mounted route table. `borgo build` prints every asset with its gzipped size and the Go binary's size. `borgo doctor` explains what is wrong *and* how to fix it. Output that a user has to interpret is a bug report waiting to be filed.

## Out of scope

The following will not be added to borgo's core:

- **An ORM.** Use `database/sql`, `sqlc`, GORM, whatever fits. The core imposes no database and no schema, which is what lets `borgo.Auth` be mechanics rather than policy.
- **A job broker.** 1.3 ships [package `jobs`](docs/jobs.md), and it is meant to stay small: rows of a table in the app's own database - Postgres, or since 1.4 SQLite - enqueued in the transaction of the change that causes them, retried with a growing wait, stopped with the server, run at least once. It is a package an app imports or does not - the root package knows nothing of it - built on `database/sql` alone. What stays out: a broker or a server of its own, any database but those two, priorities, ordering, rate limits, exactly-once runs and workflows of steps.
- **Email sending in the core.** The root package sends no mail and imports nothing that does. 2.0 ships [package `mail`](docs/mail.md) beside it, as `jobs` is beside it: a `Mailer`, a mail server or a provider's HTTP API as transports, letters sent through the queue, and the refusal of anything a visitor could write a header with. An app that sends none carries none of it. What stays out: a provider SDK, templates kept anywhere but in the app, bounces and complaints, lists and campaigns, signing with DKIM.
- **A scheduler of its own.** 1.4's [`borgo.Cron`](docs/cron.md) runs a function on a cron schedule inside the process that serves, and with a store in the app's own database runs each time once across instances. What stays out: a scheduler process, a schedule kept anywhere but in the code, and runs on machines that do not register the job.
- **Functions the browser calls by an invented id** (`"use server"`). 2.0 has [server components](docs/client-navigation.md#server-pages-borgo_engine2) and [routes written in TypeScript](docs/typed-bridge.md): a route has a name, a method and a declared shape, and what comes from a browser is read as JSON and checked. What stays out: a decoder that turns a browser's bytes into calls and objects of the server.
- **A Redis abstraction.**
- **GraphQL.**
- **A Prisma wrapper**, or any other adapter for a specific data tool.
- **Cloud provider SDKs.**
- **A CMS.**
- **A plugin system that changes the app.** No hooks around the app's pages, loaders, handlers or HTML, no auto-discovery, nothing loaded while the app runs, no registry. What 2.0 has instead is a narrow contract for code with several consumers, [packages](docs/packages.md): a package *adds* - pages under a mount the app chooses and behind the app's guards, routes under a prefix, tables with its own prefix, jobs, settings, origins - through the conventions the app already has, only when two files the app owns name it (`packages.ts` and `main.go`), in the order written there. What each one adds is accepted by the app in a third file, `packages.lock.json`, compared exactly by every build, and a Go dependency that registers anything without being mounted stops the boot; `borgo build` prints what each one adds. It can transform three things: the stylesheet, the head as data, and client modules through bundler plugins. That contract is a second public surface, with the stability obligations of the first, which is why it is this small and why it will not grow hooks. It is not a sandbox: a package is a dependency that runs with the app's privileges, and the docs say so.
- **Magic configuration.** No config file that changes framework behaviour, no auto-detection of tooling (Tailwind is a package the app lists in `packages.ts`, never sniffed from `node_modules`), no behaviour that depends on which files happen to exist beyond the documented conventions.

### The rule behind the list

A feature belongs in borgo's core only if it does at least one of these:

1. **Makes the runtime more efficient** — it removes work from the request path, or from the build, in a way an application author could not do for themselves.
2. **Materially improves the developer experience** — it eliminates a whole class of mistakes or a whole category of boilerplate, not one afternoon of typing.
3. **Is fundamental to the full-stack model** — it lives on the seam between Bun and Go, where an external library cannot reach: the typed bridge, session cookies both halves can verify, the WebSocket relay, CSRF that spans an SSR render and a form post.

Anything else is a library someone can write, publish and version on their own schedule — and should. That is not a rejection of the idea; it is a statement about where it belongs. An app that needs more of a queue than `jobs` does - a broker, priorities, a schedule - is better served by a queue library that does nothing else than by a queue that ships inside a web framework and moves at the framework's release cadence.

The list above is not a mood. It is what keeps principles 1, 4, 6 and 7 affordable. Every item on it, added, would be a permanent tax on the ones that make borgo worth using.

## When you disagree

Open an issue before the pull request. A principle that no longer matches the codebase is a bug in this file, and it should be fixed here first — deliberately, with the reasoning written down — rather than eroded one merge at a time.

See also: [CONTRIBUTING.md](CONTRIBUTING.md) for how to work on the repo, [docs/api-stability.md](docs/api-stability.md) for what a major promises, and [docs/api-reference.md](docs/api-reference.md) for the surface that promise covers.

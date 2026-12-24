# Packages

What this covers: how an app takes code somebody else wrote - a package that adds pages, routes, tables, jobs, settings, a stylesheet transform, head tags - and how to write one. Provisional in 2.0: see [the stability of this surface](#stability).

A package adds to an app; it never changes what the app already has. Everything it adds is declared in one of two files the app owns, [`packages.ts`](#packagests) and `main.go`, and [`borgo build` prints it](#what-the-build-prints). Nothing is found in `node_modules`, nothing is loaded while the app runs, and an installed package that neither file names does nothing at all.

The example on this page is in the repository: [`examples/analytics`](../examples/analytics), a package with both halves, and [`e2e/fixtures/packages`](../e2e/fixtures/packages), an app that uses it.

## packages.ts

A file at the app root, beside `env.ts` and `csp.ts`. Its default export is the list of the app's packages, **in the order they apply**:

```ts no-check
// packages.ts
import { accept, definePackages } from "borgo-framework";
import tailwind from "borgo-framework/tailwind";
import analytics from "borgo-example-analytics";

export default definePackages([
  tailwind(),
  accept(analytics({ mount: "/analytics", script: "https://stats.example.com/s.js" }), {
    csp: { "script-src": ["https://stats.example.com"], "connect-src": ["https://stats.example.com"] },
  }),
]);
```

Each entry is a record a package's function returns. The order is the order of the array and nothing else decides it: style transforms run first to last, each on what the one before returned; head tags are written first to last; bundler plugins are handed to the bundler first to last, after the app's own of `client.config.ts`; entries added to the sitemap, the feeds and `llms.txt` come after the app's, in the list's order. There is no priority field and no "before"/"after".

A name is listed once. The file is read by `borgo build`, `borgo dev` (again on every change), `borgo doctor`, `borgo routes` and [`borgo mcp`](dev-experience.md#borgo-mcp).

## What the build prints

After the assets, one block per package, with everything it adds to this build:

```
  + package analytics 0.1.0 - for borgo ^2.0.0
      pages     /analytics (inside the app's layout)
      csp       { "connect-src": ["https://stats.example.com"], "script-src": ["https://stats.example.com"] } (accepted in packages.ts)
      head      <meta name="analytics:collect" content="/api/analytics/collect" data-borgo-package="analytics"> <script src="https://stats.example.com/s.js" defer ...></script>
      style     transforms the app's stylesheet
      settings  ANALYTICS_SITE, ANALYTICS_KEEP_DAYS
      routes    POST /api/analytics/collect, GET /api/analytics/stats
      tables    analytics_* (migrations 0001_views.sql)
      jobs      analytics.rollup
      cron      analytics.nightly 0 3 * * *
      commands  borgo analytics where, borgo analytics prune
```

The same record is in `.borgo/packages.json` (the TypeScript half) and `.borgo/api-packages.json` (what `main.go` mounts, read by borgogen); under `borgo build --json` the block is printed on stderr with the rest of what a person reads, and the two files are what a tool reads. Read the block when a package is added and when it is updated: it is the whole of what the package does to the app that borgo can see. What it cannot see is said under [what a package can reach](#what-a-package-can-reach).

## Versions

A record says which borgo it was written for: `borgo: "^2.0.0"`. A package whose range this borgo is outside of stops `borgo build` ([BORGO_E8011](errors.md#borgo_e8011)) and fails `borgo doctor` ([BORGO_E6024](errors.md#borgo_e6024)), by name. Ranges are the comparators of semver that packages use: `^`, `~`, `>=`, `<`, `x`, spaces for "and", `||` for "or", and `*`.

## Pages

A package mounts a folder of pages under a prefix the app chooses:

```ts no-check
pages: { dir: new URL("./pages", import.meta.url), mount: "/analytics", layout: "app" }
```

- The folder is routed like `pages/`: `index.tsx`, `[id].tsx`, `_layout.tsx`, loaders, actions, `head`. A package's layouts frame the package's pages alone.
- **The app's guards stand in front of every mounted page.** The layouts of the app above the mount's address - `pages/_layout.tsx`, and `pages/admin/_layout.tsx` for a mount at `/admin/cms` - run their `guard` and their loader before anything of the package does, exactly as for a page of the app's at that address. A package cannot mount in front of, around or outside a guard: where its pages are is the app's line in `packages.ts`, and the guards above that address are the app's files.
- `layout: "app"` (the default) draws the package's pages inside those layouts. `layout: "own"` draws them outside the app's frame - a full-screen editor - and the app's layouts above the address still run their guards and loaders; they render nothing.
- `borgo routes` shows a mounted page with its package: `analytics: index.tsx`, with the chain of layouts and guards it runs behind.
- The server exports of a package's page are taken out of the browser's bundle like an app page's.

What the folder cannot hold: slots (`@name`), interceptors, `_404.tsx` and `_error.tsx` - those are the app's ([BORGO_E8013](errors.md#borgo_e8013)).

### Collisions

Two pages at one address stop the build, naming both files ([BORGO_E8014](errors.md#borgo_e8014)) - a package's page and the app's, or two packages'. Nothing overrides anything, in either direction. Two packages cannot be mounted one inside the other.

## Settings

```ts no-check
settings: { ANALYTICS_SITE: { type: "string", default: "example" }, ANALYTICS_KEEP_DAYS: { type: "number", default: 90 } }
```

Server variables in the shape of [`env.ts`](environment.md), each named with the package's name as a prefix. They are checked at boot with the app's own - a missing one refuses the boot by name - and are in the Go `env` package the build writes. A package cannot declare a variable that is sent to the browser, nor one outside its prefix.

## The content security policy

A package that loads something from another origin says so:

```ts no-check
csp: { "script-src": ["https://stats.example.com"], "connect-src": ["https://stats.example.com"] }
```

Only origins. A wildcard, a scheme (`https:`, `data:`), a keyword (`'unsafe-inline'`, `'unsafe-eval'`) and `'none'` are refused ([BORGO_E8005](errors.md#borgo_e8005)); those belong to the app's own [`csp.ts`](security.md).

**The app accepts every origin, in writing.** The build stops until `packages.ts` wraps the package in `accept(...)` with the same origins ([BORGO_E8012](errors.md#borgo_e8012)), and prints the line to write. When an update of the package asks for one more origin, the build stops again: a policy never widens because a dependency was bumped. Accepting more than the package asks is refused too, so the file never claims more than is in force.

## Head tags

```ts no-check
head: ({ dev }) => [
  { tag: "meta", name: "analytics:collect", content: "/api/analytics/collect" },
  { tag: "script", src: "https://stats.example.com/s.js", defer: true, data: { site: "example" } },
]
```

Data, never markup: a `script` with a `src` and no body, a `link`, a `meta`. borgo writes the tags - escaped, with the request's nonce on a script, marked `data-borgo-package="name"` - into every document, after the app's own head. They are computed once at boot, not per request. A script or stylesheet of another origin must be of an origin the package's own `csp` declares ([BORGO_E8006](errors.md#borgo_e8006)), so a head tag can never load what the app has not accepted.

## The three transforms

A package can transform exactly three things, and each is a function with a narrow input:

| Transform | Input | Output |
|---|---|---|
| `style(css, { dev, file })` | the app's stylesheet, as text | the stylesheet |
| `head({ dev })` | nothing of the request | [tags as data](#head-tags) |
| `bundler` | client modules matching each plugin's `filter` | Bun plugins, as in [`client.config.ts`](client-entries.md#plugins-clientconfigts) |

There is no fourth. A package cannot transform a page's HTML, a response, a loader's data, a server module or a route. A bundler plugin without a `filter` is refused ([BORGO_E8007](errors.md#borgo_e8007)), and a plugin is not shown the pages of another package.

## Entries in the app's conventions

Each adds to a file the app may already have, after the app's own entries:

| Field | Adds |
|---|---|
| `content` | data collections, named for the package (`analytics`, `analytics-notes`), read with [`content`](content.md) like the app's. Never merged into a collection the app has |
| `sitemap` | entries of [`sitemap.xml`](sitemaps-and-feeds.md), in the app's own shape |
| `feeds` | feeds, under names of the package's |
| `llms` | a section of [`llms.txt`](sitemaps-and-feeds.md), titled with the package's name |
| `admin` | `{ label, href, role? }` entries, written to `.borgo/admin.gen.ts` for the app to draw where it wants: `import { admin } from "../.borgo/admin.gen"` |
| `types` | `.d.ts` files, written under `.borgo/packages/<name>/`. The app's `tsconfig.json` names them, as it names the other generated types: `".borgo/packages/**/*.d.ts"` in `include` |
| `agents` | a Markdown file, written into a block of the app's `AGENTS.md` between `<!-- borgo:packages:begin -->` and `<!-- borgo:packages:end -->` |

The `sitemap`, `feeds` and `llms` entries are served when the app has the convention's file; a package adds to a sitemap, it does not create one.

## Dev panels

```ts no-check
dev: { panels: [{ id: "analytics", title: "Views", entry: new URL("./panel.ts", import.meta.url) }] }
```

Under `borgo dev` alone, a corner of the page lists the packages' panels; a panel's module is loaded when its tab is opened and draws into a shadow root: `export default (root: HTMLElement, panel: { id, title }) => void`. A production build has neither the script nor the modules.

## Commands

`borgo <package> <command>` runs a command of a package the app lists:

```bash
bunx borgo analytics where     # a TypeScript command, from the record's `commands`
bunx borgo analytics prune     # a Go command, registered with m.Command
```

A TypeScript command is `(args) => number | void`, run in the CLI's process. A Go command runs in the app's own binary, built and started as `./app package analytics prune`, which `main.go` hands to `borgo.PackageCommand`. A name borgo uses for a command of its own is not a package's name. An unknown command lists the ones there are ([BORGO_E8016](errors.md#borgo_e8016)).

## The Go half

A package's Go code is mounted by a call in `main.go`, before `borgo.Serve`:

```go
analytics.Mount(borgo.Under("/api/analytics"), analytics.Options{DB: db, Queue: queue, Dialect: migrate.SQLite})

migrations := migrate.New(db, appMigrations, migrate.SQLite)
migrations.Sources = borgo.PackageMigrations()
// ...
if code, ran := borgo.PackageCommand(ctx, os.Args[1:], os.Stdout); ran {
	os.Exit(code)
}
borgo.Serve()
```

`borgo.Under(prefix)` is the place the app gives the package: a plain path under `/api`. Through the `*borgo.Mounter` it returns, the package registers:

| Method | What |
|---|---|
| `Package(name)` | its name, said first |
| `Handle("GET /stats", h)` | a route under the prefix, typed through [the bridge](typed-bridge.md) and listed by `borgo routes` under the full pattern, with the package's name |
| `HandleExport(name, borgo.Export1(fn))` | a Go function its own pages call, typed in `.borgo/go.ts` as `go.<package>.<name>(...)` when written with `borgo.Export0` to `Export3`; a handler written by hand is listed, untyped |
| `Middleware(mw)` | middleware in front of **its own routes and nothing else** |
| `Migrations(fsys)` | `.sql` files, handed to the app through `borgo.PackageMigrations()` |
| `Jobs(queue, kinds...)`, `Kind(name)` | job kinds, registered as `<package>.<kind>` on the queue the app gave it |
| `Cron(spec, name, run)` | a scheduled job named `<package>.<name>` |
| `Command(name, run)` | a command: [`borgo <package> <name>`](#commands) |
| `Ready(check)` | a readiness check, under the package's name in `/readyz` |

Importing a package mounts nothing; a `Mount` after `borgo.Serve` panics ([BORGO_E8045](errors.md#borgo_e8045)); two packages at prefixes one inside the other, or one package mounted twice, panic at boot. The app's own routes are never behind a package's middleware, and the app's `api/middleware.go` stands in front of a package's routes as in front of its own.

borgogen reads the mounting from `main.go`: the call must be written as `pkg.Mount(borgo.Under("/api/name"), options)`, with a constant prefix ([BORGO_E8060](errors.md#borgo_e8060) to [BORGO_E8066](errors.md#borgo_e8066) say what cannot be read).

### Migrations

The app runs a package's migrations, in its own `migrate` call, after its own files: `migrations.Sources = borgo.PackageMigrations()`. They are recorded in the app's table as `<package>/<file>`, and `borgo migrate status` shows them so. A package's file may create, alter and drop only tables and indexes whose names start with the package's prefix (`analytics_`); one that names anything else is refused before any of it runs ([BORGO_E8050](errors.md#borgo_e8050)). Postgres and SQLite files are told apart as the app's are.

What the check reads is `CREATE`, `ALTER` and `DROP` of tables and indexes, with bare names; a quoted name is refused because it cannot be checked. It does not read the targets of `INSERT`, `UPDATE` or `DELETE`, views, triggers, function bodies or dynamic SQL: it catches a mistake, and is no barrier against a package that means harm. The records of a package the app no longer mounts are shown as `removed` by `borgo migrate status` and do not stop `Up`; its tables stay until the app drops them.

## What a package cannot do

By contract, and each refused where it would be written:

- **Be found.** No scan of `node_modules`, no `borgo` field of a `package.json`, no `init()` that registers. Two lines the app writes, or nothing.
- **Be loaded while the app runs.** No plugin folder, no upload, no registry. What runs is what the build compiled.
- **Touch what the app has.** Not its pages, loaders, actions, handlers, layouts, middleware or HTML. There is no hook to wrap, reorder or rewrite them, and a record field that names one is refused ([BORGO_E8002](errors.md#borgo_e8002)).
- **Stand outside the app's guards**, or put middleware in front of the app's routes.
- **Widen the policy** by itself, or with a wildcard.
- **Use a table, a setting, a job kind or a command outside its own name.**

## What a package can reach

A package is third-party code that the app compiles and runs. The contract above is about what borgo does on a package's behalf; it is not a sandbox, and no claim on this page should be read as one.

- **At build**, `packages.ts` imports the package and runs its function; `style`, `content`, `types`, bundler plugins and TypeScript commands run in the build's process, with the build's file system, environment and network.
- **At render**, a package's pages, loaders and `head` function run in the render service with the app's: same process, same environment variables, same access to the app's API.
- **In Go**, a mounted package runs in the app's binary with whatever `Options` the app hands it - typically the database handle. The prefix rule on migrations is a check on the `.sql` files; a query in the package's Go code is not checked.
- **In the browser**, a package's page code and any script its head tags load run in the app's origin.

So: install a package as you would any dependency that runs with the app's privileges. What this surface adds over a plain dependency is that the *framework-level* effects - addresses, policy, head, tables, jobs, commands - are declared, printed, diffable in review, and refused when undeclared. Pin versions, read the build's block when it changes, and keep the lockfile under review.

## Tailwind

Tailwind v4 is the first package, and ships with borgo: `borgo-framework/tailwind`. Its record has one field that matters, `style`, which runs the app's `style.css` through `@tailwindcss/postcss` - the app's own installed copy. `tailwind({ sources: [...] })` adds folders outside the app to what Tailwind scans. A `style.css` that imports `"tailwindcss"` in an app that does not list the package stops the build ([BORGO_E8015](errors.md#borgo_e8015)); `bunx create-borgo --tailwind` writes the file, and `borgo upgrade --write` writes it for an app of 1.x.

## Writing a package

A package is an npm package, a Go package, or both under one name.

```ts
// index.ts
import { definePackage, type PackageRecord } from "borgo-framework";

export default function analytics(options: { mount?: string } = {}): PackageRecord {
  return definePackage({
    name: "analytics",
    version: "0.1.0",
    borgo: "^2.0.0",
    pages: { dir: new URL("./pages", import.meta.url), mount: options.mount ?? "/analytics" },
    settings: { ANALYTICS_SITE: { type: "string", default: "example" } },
  });
}
```

```go no-check
// analytics.go
//go:embed migrations/*.sql
var migrations embed.FS

// Mount registers the package under the place the app gave it.
//
//borgo:package analytics
func Mount(m *borgo.Mounter, o Options) {
	m.Package("analytics")
	m.Migrations(sub(migrations, "migrations"))
	m.Handle("GET /stats", stats(o.DB))
	m.Command("prune", prune(o.DB))
}
```

- The record is validated by `definePackage` when the app's `packages.ts` loads: every field, with a message that names it.
- Take the mount, the origins and anything else that is the app's to decide as options. Never read the app's files.
- `//borgo:package name` on `Mount` and `m.Package("name")` as its first line are one name, the name of the record.
- Publish pages as source (`.tsx`): the app's build compiles them with the app's React.
- A client component of a package that is published compiled, marked `"use client"`, is the server-components engine's to honour, not this surface's.

## Stability

Provisional in 2.0, under [the rules for provisional features](api-stability.md): the record's fields, the Mounter's methods, the two JSON files and the printed block may change in a minor, with a line in [Upgrading](upgrading.md). What will not change is the list under [what a package cannot do](#what-a-package-cannot-do): no later borgo adds a hook that lets a package rewrite, wrap or reorder what the app has.

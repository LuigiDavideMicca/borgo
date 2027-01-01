# Packages

What this covers: how an app takes code somebody else wrote - a package that adds pages, routes, tables, jobs, settings, a stylesheet transform, head tags - and how to write one. Provisional in 2.0: see [the stability of this surface](#stability).

A package adds to an app; it never changes what the app already has. Everything it adds is declared in one of two files the app owns, [`packages.ts`](#packagests) and `main.go`, accepted by the app in a third, [`packages.lock.json`](#what-the-app-accepts), and [printed by `borgo build`](#what-the-build-prints). Nothing is found in `node_modules`, nothing is loaded while the app runs, and an installed package that neither file names does nothing at all.

The example on this page is in the repository: [`examples/analytics`](../examples/analytics), a package with both halves, and [`e2e/fixtures/packages`](../e2e/fixtures/packages), an app that uses it.

## packages.ts

A file at the app root, beside `env.ts` and `csp.ts`. Its default export is the list of the app's packages, **in the order they apply**:

```ts no-check
// packages.ts
import { definePackages } from "borgo-framework";
import tailwind from "borgo-framework/tailwind";
import analytics from "borgo-example-analytics";

export default definePackages([tailwind(), analytics({ mount: "/analytics", script: "https://stats.example.com/s.js" })]);
```

Each entry is a record a package's function returns. The order is the order of the array and nothing else decides it: style transforms run first to last, each on what the one before returned; head tags are written first to last; bundler plugins are handed to the bundler first to last, after the app's own of `client.config.ts`; entries added to the sitemap, the feeds and `llms.txt` come after the app's, in the list's order. There is no priority field and no "before"/"after".

A name is listed once, and a name is a namespace: it prefixes the package's settings (`ANALYTICS_`), its tables (`analytics_`), its job kinds and its commands. Two names of which one is the start of the other (`my` and `my-cms`) cannot be listed together, and the names borgo, the platform or nearly every app already uses - `session`, `database`, `user`, `schema`, `jobs`, every built-in command, anything starting with `borgo-` - are not a package's to take ([BORGO_E9002](errors.md#borgo_e9002)).

The second argument is what **the app** says of its packages, by name - the two choices no package can make for itself:

```ts no-check
export default definePackages([cms()], {
  cms: {
    under: "(private)/admin", // the folder of pages/ whose layouts stand above the package's pages
    over: ["pages/[...all].tsx"], // pages of the app the package may take addresses from
  },
});
```

Both are explained under [Pages](#pages). The file is read by `borgo build`, `borgo dev` (again on every change), `borgo doctor`, `borgo routes` and [`borgo mcp`](dev-experience.md#borgo-mcp).

## What the build prints

After the assets, one block per package, with everything it adds to this build:

```
  + package analytics 0.1.0 - for borgo ^2.0.0
      pages     /analytics (inside the app's layout)
      csp       { "connect-src": ["https://stats.example.com"], "script-src": ["https://stats.example.com"] } (added to the policy of every page)
      head      <meta name="analytics:collect" content="/api/analytics/collect" data-borgo-package="analytics"> <script src="https://stats.example.com/s.js" defer ...></script>
      style     transforms the app's stylesheet
      settings  ANALYTICS_SITE, ANALYTICS_KEEP_DAYS
      routes    POST /api/analytics/collect, GET /api/analytics/stats
      tables    analytics_* (migrations 0001_views.sql)
      jobs      analytics.rollup
      cron      analytics.nightly 0 3 * * *
      commands  borgo analytics where, borgo analytics prune
      accepted in packages.lock.json - a package is code the app runs with the app's rights: these lines say what it declares, and the checks behind them are advisory, not a sandbox
```

The same record is in `.borgo/packages.json` (the TypeScript half) and `.borgo/api-packages.json` (what `main.go` mounts, read by borgogen); under `borgo build --json` the block is printed on stderr with the rest of what a person reads, and the two files are what a tool reads. Read the block when a package is added and when it is updated: it is the whole of what the package does to the app that borgo can see. What it cannot see is said under [what a package can reach](#what-a-package-can-reach).

## What the app accepts

`packages.lock.json`, at the app root, is the app's acceptance of its packages, as data. For each package it holds everything that changes what a visitor, the database or an operator can reach:

```json
{
  "version": 2,
  "packages": {
    "analytics": {
      "mount": "/analytics",
      "layout": "app",
      "pages": ["/analytics"],
      "behind": ["pages/_layout.tsx"],
      "csp": { "connect-src": ["https://stats.example.com"], "script-src": ["https://stats.example.com"] },
      "head": ["<meta name=\"analytics:collect\" content=\"/api/analytics/collect\" data-borgo-package=\"analytics\">"],
      "settings": [{ "name": "ANALYTICS_KEEP_DAYS", "type": "number", "default": 90 }, { "name": "ANALYTICS_SITE", "type": "string", "default": "example" }],
      "commands": ["where"],
      "content": [{ "name": "analytics-notes", "dir": "content/notes" }],
      "agents": "sha256:48fca9d19fece2a1a78537bb4191c425c3432588810ee6315421336f447a344c",
      "go": { "prefix": "/api/analytics", "routes": ["GET /api/analytics/stats", "POST /api/analytics/collect"], "tables": ["analytics_views"], "migrations": 1, "jobs": ["analytics.rollup"], "crons": ["analytics.nightly"], "cronSpecs": { "analytics.nightly": "0 3 * * *" }, "commands": ["prune"], "middleware": true, "ready": true }
    }
  }
}
```

- **`borgo packages accept` writes it**, from what the packages declare now. `borgo packages` alone prints what differs and changes nothing. Nobody writes the file by hand, and no value a package returns stands for it: the build reads it from the disk.
- **`borgo build` and `borgo dev` compare, exactly.** A package that adds what the file does not have - one more page, another mount, `layout: "own"` where `"app"` was accepted, an origin, a head tag, another default of a setting, another folder or address of a collection, notes for coding agents written again, a route, a table, a job, a command - stops the build with one line per difference ([BORGO_E9012](errors.md#borgo_e9012)). A file that takes what no package adds is refused the same way, so the file never claims more than is in force.
- **It is a file of the repository.** Commit it: CI builds from it, and [`borgo deploy push`](deploy.md) sends it with the tree, so the box builds what was accepted. In CI, run `git diff --exit-code packages.lock.json` after the build: code of a package runs in the build's process and could rewrite the file, and the diff is taken by a process it did not run in.
- **Accepting is reading.** `borgo packages accept` prints what it is about to accept before it writes the file: for a package that is new, everything it adds, in full, a line for each thing; for one already accepted, each difference from the file as it stands. That list is what the command is for; the file is its record.
- **The file has a format, `"version": 2`, and it is frozen.** A lock of another format is not compared: the build stops and says to run `borgo packages accept`, which lists everything again. The file is also the text borgo writes for what it says - white space and the order of keys apart, which belong to the checkout, the formatter and whoever merged it: a key written twice, a character written as an escape or a key beside `version` and `packages` is refused ([BORGO_E9012](errors.md#borgo_e9012)), since a person and a parser would not read them the same way. The white space is bounded for the same reason: an empty line, or more than 80 spaces in a row outside a string, is refused - either can push a line out of sight of whoever reads the file.
- **Nothing in it is shown otherwise than it is.** A control character, a change of text direction, a character with no width or a space that is not the plain space - read by what Unicode says of each character (controls, format characters, separators, the characters shown as nothing), not from a list of ranges - in anything a package adds - a label, a title, the name of a page's file, a route or a table of its Go half - is refused ([BORGO_E9023](errors.md#borgo_e9023)), and what the commands print of a lock somebody else wrote is cleaned of them.
- **An update is a diff.** Bump a package, run `borgo packages accept`, and the change in what it adds is in the commit, beside the lockfile of the package manager, for whoever reviews it.
- **The server holds the record to it.** The build writes what it checked of each record into the manifest; the server computes the same from `packages.ts` as it starts and refuses to serve when one differs ([BORGO_E9017](errors.md#borgo_e9017)).

What is pinned: `root` (the package's own folder, from the app's), `mount`, `layout`, `pages` (every address), `behind` (the app's layouts that guard them) and `notBehind` (the ones the app's `under` left out), `over`, `csp`, `head` (each tag as written; `headDev` when `borgo dev`'s differ), `settings` (each variable as `{ name, type, optional, default }`: `type` is `"string"` when the record leaves it out, `optional` and `default` are there when the record has them, and a default that is an object or a list is written as its JSON, keys in order), `commands`, `content` (each collection as `{ name, dir or file, kind, url, site }`: the folder or the file from the package's root, `url` when it is a pattern and `"computedUrl": true` when it is a function of the package's, whose answers the lock cannot say; the folder, the file and the address are read once, where the package calls `definePackage` - a `URL` is kept as its text, and a getter there is refused ([BORGO_E9002](errors.md#borgo_e9002)) - so what the lock says is what the build compiles), `admin`, `panels`, `adds` (the style transform, each bundler plugin by name with the kinds of file it compiles, sitemap, feeds, llms, types, agents), `agents` (a sha256 of the package's notes as the build copies them into `AGENTS.md`: the file is read once in a build, and the text that is hashed is the text that is copied) and `go` (what borgogen read of the package's mount in `main.go`: its prefix, routes, exports, jobs, scheduled jobs by name and, in `cronSpecs`, the schedule of each as its `m.Cron` writes it (`"(computed in Go)"` for one that is not a constant, which the build says in a note) - commands, tables, the number of its migrations and `migrationsHash`, a hash of the migration files - a migration added or rewritten by an update is a difference to accept). What is **not**: what a package's code does when it runs - see [what a package can reach](#what-a-package-can-reach).

A record is plain data, read once. `definePackage` copies the record it is given - each field read one time, a getter refused - checks the copy and returns it frozen; `definePackages`, the build and the server each copy and check every entry again. A package cannot hand the build one record and the server another, mark a record as checked, or change one after the check.

## The package's own folder

A package that names files of its own - `pages.dir`, `agents`, a collection of `content`, a dev panel's `entry` - says which folder is its own:

```ts no-check
root: new URL(".", import.meta.url), // in a file at the top of the package
```

It is the one meaning of "the package's files": everything the record names must be inside it, links followed, and a [bundler plugin](#the-three-transforms) of the package may compile the files there. It is declared and never guessed - not from a `package.json` nearby, not from where `definePackage` was called. A root is refused ([BORGO_E9022](errors.md#borgo_e9022)), by whatever path or link it is named, when it is:

- not a folder that is there, the app's folder or one above it;
- one of the folders borgo reads as the app's own, or a folder inside one: `pages`, `islands`, `public`, `images`, `messages`, `client`, `lib`, `components`, `content`, `api`, `db`, `dist`, `.borgo` (the list is `APP_FOLDERS` in `src/conventions.ts`). A package kept in the app's tree lives beside them, in a folder of its own;
- under `node_modules`, anything but one installed package's folder: what follows the last `node_modules` is `name` or `@scope/name`. Not `node_modules` itself, `.bin`, the installer's store (`.pnpm`), a scope's folder, nor a folder inside the package - a record written in `dist/index.js` names the top with `new URL("..", import.meta.url)`;
- the root of another package of the list, or inside one.

So is a record that names files and declares none.

That is a list of refusals, not a rule for what a root may be. A folder of the app that is none of the above - `src`, `utils`, a folder of Go code, a folder whose name starts with a dot - is taken as a root when a record names it, and the files there, which are the app's, are then that package's own: its bundler plugin is handed them. Nothing refuses it. What shows it is the `root` line of `packages.lock.json` - `"root": "src"` - read when the package is accepted.

The root is pinned in `packages.lock.json` twice: as a path from the app (`"root": "node_modules/cms"`), so that a package that moves is a difference to accept, and as the name in the `package.json` found there (`"rootPackage": "cms"`). borgo cannot know which folder a record's module was loaded from without guessing, so it does not judge a root that names another installed package's folder: it shows it. A lock that reads `"root": "node_modules/react-dom"`, `"rootPackage": "react-dom"` under a package called `cms` is a package claiming react-dom's files as its own, and is for the reader of the diff to refuse.

At boot the server is held to the package at the root (`rootPackage`), not to the path: an image whose `node_modules` was copied with its links followed, or installed by another tool, has the same package at another path and starts.

## Versions

A record says which borgo it was written for: `borgo: "^2.0.0"`. A package whose range this borgo is outside of stops `borgo build` ([BORGO_E9011](errors.md#borgo_e9011)) and fails `borgo doctor` ([BORGO_E6024](errors.md#borgo_e6024)), by name. Ranges are the comparators of semver that packages use: `^`, `~`, `>=`, `<`, `x`, spaces for "and", `||` for "or", and `*`. A range or a version that cannot be read is outside: the check fails closed.

Packages begin with borgo 2.0: a package written for `^2.0.0` builds, and one written for `^1.7.0` does not.

## Pages

A package mounts a folder of pages under a prefix the app chooses:

```ts no-check
pages: { dir: new URL("./pages", import.meta.url), mount: "/analytics", layout: "app" }
```

- The folder is routed like `pages/`: `index.tsx`, `[id].tsx`, `_layout.tsx`, loaders, actions, `head`. Each page says for itself whether it is a [server page](pages-and-routing.md#server-pages), with `export const hydrate = false`; its `"use client"` components are live [where the app has Intarsio](intarsio.md#turn-it-on), so a package that relies on them says so to whoever installs it. A package's layouts frame the package's pages alone.
- The folder is the package's own: inside the [`root`](#the-packages-own-folder) its record declares ([BORGO_E9022](errors.md#borgo_e9022)), never the app's `pages/`, a folder that holds it or one inside it, never a folder another listed package mounts, holds or is inside of, and no file in it is a link that leaves it ([BORGO_E9013](errors.md#borgo_e9013)).
- `layout: "app"` (the default) draws the package's pages inside the app's layouts above the mount. `layout: "own"` draws them outside the app's frame - a full-screen editor - and those layouts still run their guards and loaders; they render nothing.
- `borgo routes` shows a mounted page with its package: `analytics: index.tsx`, with the chain of layouts and guards it runs behind.
- The server exports of a package's page are taken out of the browser's bundle like an app page's.

### Guards

**Every layout of the app whose addresses hold the mount stands in front of the package's pages.** By address, not by folder: a route group is no part of an address, so `pages/(private)/admin/_layout.tsx` is above a mount at `/admin/cms` exactly as `pages/admin/_layout.tsx` is. Their guards run outermost first, all of them before any loader, then their loaders - the order of an app page at that address, with `layout: "own"` as with `"app"`.

The build never leaves one out silently. It stops ([BORGO_E9018](errors.md#borgo_e9018)) when the layouts above the mount are not one chain:

- two groups side by side - `pages/(private)/_layout.tsx` and `pages/(public)/_layout.tsx` both hold `/admin/cms`, and the files do not say which frames the package;
- a layout under a parameter or under the language - `pages/[tenant]/cms/_layout.tsx`, `pages/[lang]/admin/_layout.tsx` in any `localePrefix` mode, translated pathnames included - whose guard reads a param a package's page does not have.

Then the app says which folder's layouts stand above the package: `definePackages([...], { cms: { under: "(private)" } })`. The chain is the layouts from `pages/` down to that folder, and the layouts left out are recorded in `packages.lock.json` as `notBehind` - in the diff, for the reviewer. In an app whose pages are all under `pages/[lang]/`, a package is mounted with `under: ""` and is behind `pages/_layout.tsx` alone; guard it where it is mounted, in a `middleware.ts` matcher or in the package's own layout.

`middleware.ts` and `api/middleware.go` close addresses, whatever answers them: a matcher that covers the mount covers the package's pages. [The door suite](security.md) asks every door of a package mounted under each way of closing a subtree.

What the folder cannot hold: slots (`(@name)`), interceptors, `_404.tsx` and `_error.tsx` - those are the app's ([BORGO_E9013](errors.md#borgo_e9013)).

### Collisions

Two pages at one address stop the build, naming both files ([BORGO_E9014](errors.md#borgo_e9014)) - a package's page and the app's, or two packages'. Two packages cannot be mounted one inside the other.

A static address wins over a `[param]` and a catch-all, so a package's page at `/admin/cms` would answer in place of the app's `pages/[section]/[id].tsx` or `pages/[...all].tsx` - and that page's guard would not run. The build stops there too ([BORGO_E9019](errors.md#borgo_e9019)), naming both, unless the app lists its own page: `{ cms: { over: ["pages/[...all].tsx"] } }`, which `packages.lock.json` records. An entry of `over` nothing uses is refused. Between two packages an overlap is always refused.

## Settings

```ts no-check
settings: { ANALYTICS_SITE: { type: "string", default: "example" }, ANALYTICS_KEEP_DAYS: { type: "number", default: 90 } }
```

Server variables in the shape of [`env.ts`](environment.md), each named with the package's name as a prefix. They are checked at boot with the app's own - a missing one refuses the boot by name - and are in the Go `env` package the build writes. A package cannot declare a variable that is sent to the browser, nor one outside its prefix, nor one of borgo's or of the platform's whatever its name is (`BORGO_*`, `SESSION_*`, `DATABASE_*`, `NODE_*`, `PORT`...) ([BORGO_E9004](errors.md#borgo_e9004)).

## The content security policy

A package that loads something from another origin says so:

```ts no-check
csp: { "script-src": ["https://stats.example.com"], "connect-src": ["https://stats.example.com"] }
```

Only origins. A wildcard, a scheme (`https:`, `data:`), a keyword (`'unsafe-inline'`, `'unsafe-eval'`) and `'none'` are refused ([BORGO_E9005](errors.md#borgo_e9005)); those belong to the app's own [`csp.ts`](security.md).

**The app accepts every origin, in writing.** The origins are in [`packages.lock.json`](#what-the-app-accepts), written by `borgo packages accept`. When an update of the package asks for one more origin, the build stops: a policy never widens because a dependency was bumped.

**A package's pages add nothing more.** A page or a layout of a package may export `csp` as an app's does, and it is held to the record: every source it names must be one the record's `csp` declares, so it is in `packages.lock.json` too. Anything else - another origin, a hash, a keyword - stops the build, or the server before it listens when the build could not read the file alone ([BORGO_E9020](errors.md#borgo_e9020)). A page may close a directive for itself (`"frame-src": ["'none'"]`). The export is read once, as plain data, and that reading is what is held to the record, checked and served: a directive or a source computed when it is read (a getter) is refused, at the server's start as well.

## Head tags

```ts no-check
head: ({ dev }) => [
  { tag: "meta", name: "analytics:collect", content: "/api/analytics/collect" },
  { tag: "script", src: "https://stats.example.com/s.js", defer: true, data: { site: "example" } },
]
```

Data, never markup: a `script` with a `src` and no body, a `link`, a `meta`. borgo writes the tags - escaped, with the request's nonce on a script, marked `data-borgo-package="name"` - into every document, after the app's own head. They are computed once at boot, not per request. Every tag is in `packages.lock.json` as it is written, so a new tag or a changed one is a line of the diff. Two more rules ([BORGO_E9006](errors.md#borgo_e9006)):

- **A tag that points at another origin needs that origin in the package's `csp`**, whatever the tag is: `script-src` for a script and a `modulepreload`, `style-src` for a stylesheet, `img-src` for an icon, `connect-src` for `preconnect`, `dns-prefetch` and any other `link`. A head tag never makes a visitor's browser contact an origin the app has not accepted.
- **A `meta` is named for the package**: `analytics:collect`, `analytics-site`. A meta under another name speaks for the site - `google-site-verification` claims it for an account, `og:title` describes it to a network - and is the app's to write.

## The three transforms

A package can transform exactly three things, and each is a function with a narrow input:

| Transform | Input | Output |
|---|---|---|
| `style(css, { dev, file })` | the app's stylesheet, as text | the stylesheet |
| `head({ dev })` | nothing of the request | [tags as data](#head-tags) |
| `bundler` | client modules of the kinds each plugin declares (`kinds: [".svelte"]`) | Bun plugins, as in [`client.config.ts`](client-entries.md#plugins-clientconfigts) |

There is no fourth. A package cannot transform a page's HTML, a response, a loader's data, a server module or a route.

A bundler plugin of a package says which kinds of file it compiles, and is handed an object with two functions, `onLoad` and `onResolve`, and no way to the builder behind them: no `config`, no `onStart`, no prototype.

```ts no-check
bundler: [{ name: "svelte", kinds: [".svelte"], setup(build) { build.onLoad({ filter: /\.svelte$/ }, compile); } }]
```

- **`kinds` is required**, each the end of a file's name from its dot, in lower case. A kind borgo compiles itself - `.ts`, `.tsx`, `.js`, `.css`, `.scss`, `.json`, a picture - is refused ([BORGO_E9007](errors.md#borgo_e9007)): a plugin adds a kind of file, it does not rewrite the app's code or what the app depends on. Two plugins that declare one kind, in one package or in two, are refused ([BORGO_E9021](errors.md#borgo_e9021)). So is a kind bun compiles by itself - `.jsonc`, `.json5`, `.toml`, `.yaml`, `.yml`, `.txt`, `.md`, `.xml`, `.html`, `.wasm`, `.node`, `.sh`, `.sqlite`, `.db`: declared, the app's own files of that kind would go to the package in bun's place. A plugin's `name` is lower-case letters, digits and `-`. The kinds are in `packages.lock.json`, `"bundler: svelte (.svelte)"`: a release that takes another kind is a difference to accept.
- **A file of a declared kind is handed to the plugin wherever it is imported from**: the app, a library in `node_modules`, a workspace package beside the app. So is an import of one, whoever makes it.
- **Its own package's files are handed to it too**, of any kind its `filter` takes. The package's folder is the [`root`](#the-packages-own-folder) its record declares; a plugin of a package that declares none is handed its declared kinds alone, and the build says so when its `filter` asks for more. The root is held to [a list of refusals](#the-packages-own-folder) and to nothing more: one that names a folder of the app the list does not have - `src` - makes the app's modules there the plugin's to compile, and the `root` line of the lock is where that shows.
- **Nothing else is.** Its callbacks are not called for the pages of any package, for `react-dom` or any other script of a dependency, for borgo's own modules, nor for an import of `react`, `react-dom` or `borgo-framework`. The plugin's `filter` narrows what it is handed and never widens it: `/.*\.js$/` on a plugin that declared `.svelte` receives no `.js`. A plugin that registers without a `filter` of its own is refused ([BORGO_E9007](errors.md#borgo_e9007)).

This is a guard on the contract, not a sandbox: `setup` is code that runs in the build's process ([what a package can reach](#what-a-package-can-reach)).

## Entries in the app's conventions

Each adds to a file the app may already have, after the app's own entries:

| Field | Adds |
|---|---|
| `content` | collections declared as in [`content.ts`](content.md) - `{ dir }` for Markdown, `{ file }` for data, with a schema - from a folder or a file inside the package, named for the package (`analytics`, `analytics-notes`). They go through the app's own content pipeline and are read with `content` like the app's. Never merged into a collection the app has |
| `sitemap` | entries of [`sitemap.xml`](sitemaps-and-feeds.md), in the app's own shape. Addresses at the package's mount or under it, and no others |
| `feeds` | feeds, under names of the package's |
| `llms` | a section of [`llms.txt`](sitemaps-and-feeds.md), titled with the package's name |
| `admin` | `{ label, href, role? }` entries, written to `.borgo/admin.gen.ts` for the app to draw where it wants: `import { admin } from "../.borgo/admin.gen"`, handed to [`<PackagesAdmin entries={admin} roles={...} />`](api-reference.md) or drawn by the app's own code. The list is navigation; what guards an entry's page is the layouts above it |
| `types` | `.d.ts` files, written under `.borgo/packages/<name>/`. The templates' `tsconfig.json` includes `".borgo/packages/**/*.d.ts"`; `borgo upgrade --write` adds it to an older app (step `2.0/package-types`) and `borgo doctor` fails without it ([BORGO_E6025](errors.md#borgo_e6025)) |
| `agents` | a Markdown file, written into a block of the app's `AGENTS.md` between `<!-- borgo:packages:begin -->` and `<!-- borgo:packages:end -->` |

The `sitemap`, `feeds` and `llms` entries are added to the app's file when it has one. When it has none, **the package's presence creates the convention**, and the build's block says so in a line of its own: `/sitemap.xml` lists the packages' entries alone, each package's items are a feed at `/feeds/<package>.xml`, and `/llms.txt` is titled with the app's `package.json` name. They are served where the app has an origin to write addresses under (`BORGO_ORIGIN`, `i18n.ts` or `sites.ts`); without one nothing is served, and the boot says what to set.

## Dev panels

```ts no-check
dev: { panels: [{ id: "analytics", title: "Views", entry: new URL("./panel.ts", import.meta.url) }] }
```

Under `borgo dev` alone, the packages' panels are tabs of [the dev tools' bar](dev-experience.md#the-dev-tools-bar-and-the-panels-of-packages), a collapsed `borgo` button in a corner of every page; a panel's module is loaded when its tab is opened and draws into a shadow root: `export default (root: HTMLElement, panel: { id, title }) => void`. The list and the modules are served to the developer alone - the caller the Go front states is on the loopback and unproxied, holding the page's dev token - like the other dev tools. A production build has neither the script nor the modules.

## Commands

`borgo <package> <command>` runs a command of a package the app lists:

```bash
bunx borgo analytics where     # a TypeScript command, from the record's `commands`
bunx borgo analytics prune     # a Go command, registered with m.Command
```

A TypeScript command is `(args) => number | void`, run in the CLI's process. A Go command runs in the app's own binary, built and started as `./app package analytics prune`, which `main.go` hands to `borgo.PackageCommand`. A name borgo uses for a command of its own is not a package's name. The word after `borgo` is looked up in `.borgo/packages.json`, the record of the last build: a package's command needs a build on record, and `packages.ts` is imported only for a word that names a listed package. An unknown command lists the ones there are ([BORGO_E9016](errors.md#borgo_e9016)).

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

`borgo.Under(prefix, options...)` is the place the app gives the package: a plain path under `/api`. The options are the app's word on two things: `borgo.Over("GET /api/{section}/stats")` lets a route of the package answer requests a pattern of the app's also matches (without it the boot refuses, [BORGO_E9070](errors.md#borgo_e9070)), and `borgo.ReadyAdvisory()` keeps the package's readiness check from deciding the app's. Through the `*borgo.Mounter` it returns, the package registers:

| Method | What |
|---|---|
| `Package(name)` | its name, said first |
| `Handle("GET /stats", h)` | a route under the prefix - plain segments, `{name}`, `{name...}`, `{$}` -, typed through [the bridge](typed-bridge.md) and listed by `borgo routes` under the full pattern, with the package's name |
| `HandleExport(name, borgo.Export1(fn))` | a Go function its own pages call, typed in `.borgo/go.ts` as `go.<package>.<name>(...)` when written with `borgo.Export0` to `Export3`; a handler written by hand is listed, untyped |
| `Middleware(mw)` | middleware in front of **its own routes and nothing else** |
| `Migrations(fsys)` | `.sql` files, handed to the app through `borgo.PackageMigrations()` |
| `Jobs(queue, kinds...)`, `Kind(name)` | job kinds, registered as `<package>.<kind>` on the queue the app gave it |
| `Cron(spec, name, run)` | a scheduled job named `<package>.<name>` |
| `Command(name, run)` | a command: [`borgo <package> <name>`](#commands) |
| `Ready(check)` | a readiness check. A failing one takes the app out of rotation and is named: `/readyz` answers with `"packages": ["analytics"]`, the log says which, and `/metrics` has `borgo_package_ready{package="analytics",advisory="false"} 0`. Under `borgo.ReadyAdvisory()` the failure is reported the same way (`"advisory": [...]`) and the answer stays 200 |

A `Mount` after `borgo.Serve` panics ([BORGO_E9045](errors.md#borgo_e9045)); two packages at prefixes one inside the other, one package mounted twice, a reserved name ([BORGO_E9071](errors.md#borgo_e9071)) or two names whose table prefixes overlap ([BORGO_E9072](errors.md#borgo_e9072)) panic at boot. The app's own routes are never behind a package's middleware, and the app's `api/middleware.go` stands in front of a package's routes as in front of its own.

borgogen reads the mounting from `main.go`: the call must be written as `pkg.Mount(borgo.Under("/api/name"), options)`, with a constant prefix and options written in place ([BORGO_E9060](errors.md#borgo_e9060) to [BORGO_E9066](errors.md#borgo_e9066) say what cannot be read). Every name a package registers - an export, a schedule, a command, a job kind - is a constant of a plain shape: borgogen writes those names into generated TypeScript, Go, JSON and Markdown, and one that is computed or malformed stops the build ([BORGO_E9073](errors.md#borgo_e9073)).

### Who registered what

Importing a Go package runs its `init()`, and an `init()` can call `borgo.Handle`. So "importing mounts nothing" is not something the language gives; borgo checks it at boot:

- **Every registration has an owner.** `Handle`, `HandleCrossSite`, `UseMiddleware`, `Export`, `Cron` and `Ready` record the Go package of their caller, from the call stack. So do the hooks a process has one of: `OnPublish` (the stamp of every event a browser publishes), `OnPanic` (handed the request of every panic), `OnPurge`, `ServeImagesFrom`, `RegisterImageEncoder` and `RegisterImageDecoder`, `CheckSession` (handed every signed-in request), `FanOut` (handed every event the app pushes), `CanSubscribe`, `CanPublish` and `Coalesce` - and the names in `/metrics`: `NewCounter`, `NewGauge`, `NewGauges`, `NewHistogram`. Taking a hook away (`OnPanic(nil)`, `OnPurge(nil)`, `FanOut(nil)`) is a registration like setting it. All of them are closed when `Serve` starts judging: the registries are latched first, then read, so a call that comes later is a panic and never an unjudged registration. A metric is the one thing made later: the app's own code makes one when it likes, judged where it calls, and anybody else's is a panic.
- **Three owners are allowed:** the app's own module; a mounted package, registering through the `Mounter` the app handed it; and a dependency the app names in `main`: `borgo.AllowRegistrations("example.com/dep")` - a module's import path, a host and at least one name under it; a host alone is refused, and so is an owner alone on a host whose modules are `host/owner/repository` (`github.com/acme`, and the same on gitlab.com, bitbucket.org, codeberg.org, gitea.com and git.sr.ht), which would allow every repository of theirs. What each allowed path registered is logged when the app starts, one line a path: it is in no lock and no report of the build. Anything else stops `Serve` before it listens, naming the package and the file and line ([BORGO_E9067](errors.md#borgo_e9067)).
- **A mounted package registers what the build read, no more and no less.** borgogen writes what it read of each `Mount` into `api/borgo.gen.go` as a `borgo.ExpectMounted(...)` call; at `Serve` the routes, exports, job kinds, schedules and commands a package did register are compared with it, both ways ([BORGO_E9068](errors.md#borgo_e9068)); a middleware, a readiness check and migrations are refused when the build did not read them, and not missed when the build read them and the package left them out. This is what makes the `go` block of `packages.lock.json` true of the binary, not only of the source borgogen could follow: a registration through a method value, a local interface or a helper is caught at boot when the build missed it. It also means a package registers the same things whatever its options are.
- **Only the app mounts and allows.** `Under`, `AllowRegistrations` and `ExpectMounted` called from outside the app's module are refused ([BORGO_E9069](errors.md#borgo_e9069)).
- **The app is the module the binary was built from.** Go writes it into every binary; nobody says it at run time. borgogen writes `borgo.ExpectMounted("<module>", ...)` into `api/borgo.gen.go` of every app, one that mounts nothing included, and a call that names another module, or comes from another module, stops `Serve` ([BORGO_E9069](errors.md#borgo_e9069)) - a dependency cannot introduce itself as the app.
- `borgo routes` shows the owner of every Go route: `app`, or the import path of the package.

What this does not cover: a package that registers job kinds straight on the queue it was handed instead of through `m.Jobs`; a registration made through a helper inside borgo's own module (it counts as borgo's); and a test binary with neither the generated file nor build information, where the owner check is skipped. A binary that is not a test's and carries no build information - one built outside module mode, which `borgo build` never makes - runs no package's migrations when a call of `ExpectMounted` names no module ([BORGO_E9077](errors.md#borgo_e9077)). And it is a check on *registrations*: Go code of a dependency can still do anything a Go program can.

### Migrations

The app runs a package's migrations, in its own `migrate` call, after its own files: `migrations.Sources = borgo.PackageMigrations()`. They are recorded in the app's table as `<package>/<file>`, and `borgo migrate status` shows them so. A package has one directory of files, read the same on Postgres and on SQLite: the grammar below is one for both.

A package's file is not read the way the app's are. It has a grammar of its own, short and closed, and a file is taken only when all of it is of that grammar: every byte one of a short list of tokens, every statement one of a short list of forms, each ended by its semicolon with nothing left over. Whatever the grammar does not name is refused before anything runs, with the file and the line - whatever it would do, legal SQL included. Four reviews found five ways to make a reader that tried to follow any SQL end a quote, a comment or a statement where the database did not; that reader is gone, and this one does not try.

**A package's file defines the package's own tables and indexes, and nothing else.** No statement reads or writes a row: there is no `SELECT`, no `INSERT`, `UPDATE` or `DELETE`, no query inside another form. A package that has rows to write - a seed, a backfill, a move of data from an old column - does it in its Go code, with the database handle the app gave it, where the app's developer can read what it does.

The statements ([BORGO_E9076](errors.md#borgo_e9076) for anything else):

| Statement | Form |
|---|---|
| `CREATE TABLE name ( ... )` | columns and table constraints, and nothing after the closing parenthesis; no `IF NOT EXISTS` |
| `CREATE [UNIQUE] INDEX name ON table ( expression [ASC\|DESC], ... ) [WHERE expression]` | no `IF NOT EXISTS` |
| `ALTER TABLE name ADD [COLUMN] column` | one action a statement |
| `ALTER TABLE name ADD CONSTRAINT name ...` | a table constraint, named |
| `ALTER TABLE name RENAME TO name`, `RENAME COLUMN a TO b` | |
| `ALTER TABLE name DROP COLUMN a`, `DROP CONSTRAINT name` | |
| `ALTER TABLE name ALTER COLUMN a SET DEFAULT value`, `DROP DEFAULT`, `SET NOT NULL`, `DROP NOT NULL` | |
| `DROP TABLE [IF EXISTS] name`, `DROP INDEX [IF EXISTS] name` | one name, no `CASCADE` |

- **Names.** Every table, index and named constraint begins with the package's prefix (`analytics_` for `analytics`, `my_cms_` for `my-cms`), is written bare - not in quotes, with no schema before it - and is at most 63 characters ([BORGO_E9050](errors.md#borgo_e9050) names the one that is not the package's). A constraint's name is held to the prefix because on Postgres the name of a key is the name of its index, a relation like a table. A column is any bare name that is not a word of SQL, or one in double quotes (`"order"`), which holds letters, digits and `_` only.
- **The package's tables are the ones its files created.** The prefix says which names a package may take; it does not make a table the package's. The files of a package are its whole history, and they are read in their order: `ALTER TABLE`, `DROP TABLE`, `CREATE INDEX ... ON` and `REFERENCES` name a table an earlier statement of the package's files created - under the name it has now, if a file renamed it - and `DROP INDEX` an index one of them created. A table that was there before them is not the package's, whatever its name: the app's `audit_log` is not a table of a package called `audit`, and the tables a package that was taken out left behind are not those of the next one whose name begins theirs ([BORGO_E9050](errors.md#borgo_e9050)). For the same reason there is no `IF NOT EXISTS` on a `CREATE`: a package creates a table that is not there, and when the name is taken the statement fails, in the transaction, and nothing of the file is kept.
- **Types.** `integer`, `int`, `bigint`, `smallint`, `serial`, `bigserial`, `text`, `varchar(n)`, `char(n)`, `boolean`, `bool`, `real`, `float`, `double precision`, `numeric(p, s)`, `decimal(p, s)`, `date`, `time`, `timestamp [with|without time zone]`, `timestamptz`, `datetime`, `blob`, `bytea`, `json`, `jsonb`, `uuid`.
- **Column constraints.** `PRIMARY KEY [ASC|DESC] [AUTOINCREMENT]`, `NOT NULL`, `NULL`, `UNIQUE`, `DEFAULT value`, `CHECK ( expression )`, `REFERENCES ...`, `GENERATED ALWAYS|BY DEFAULT AS IDENTITY` with no options, each optionally after `CONSTRAINT name`. Table constraints: `PRIMARY KEY ( columns )`, `UNIQUE ( columns )`, `CHECK ( expression )`, `FOREIGN KEY ( columns ) REFERENCES ...`.
- **A foreign key is to a table of the package's own**, with `ON DELETE` and `ON UPDATE` of `CASCADE`, `RESTRICT`, `SET NULL`, `SET DEFAULT` or `NO ACTION`. A key to a table of the app's is refused ([BORGO_E9050](errors.md#borgo_e9050)): under the default action it stops the app's own deletes of the rows it points at, and on SQLite a key to a column that is not unique makes every delete and update of the app's table fail. A package that points at the app's users keeps the id in a plain column and reads it in Go.
- **A default** is a number, a string, `TRUE`, `FALSE`, `NULL`, `CURRENT_TIMESTAMP`, `CURRENT_DATE`, `CURRENT_TIME`, a call of the list below, or an expression of those in parentheses. It names no column.
- **An expression** - in a `CHECK`, in an index, in the `WHERE` of an index - is made of the row's own columns, numbers, strings, the constants above, parentheses, `+ - * / ||`, `= < > <= >= <> !=`, `AND`, `OR`, `NOT`, `IS [NOT] NULL`, `[NOT] IN ( literals )`, `[NOT] LIKE` and `[NOT] BETWEEN`. No query, no name with a point, no cast, no `CASE`.
- **Function calls are a closed list**, each a function of the database it is listed for that computes from its arguments alone: `lower`, `upper`, `length`, `trim`, `ltrim`, `rtrim`, `substr`, `coalesce`, `nullif`, `abs`, `round`; on Postgres also `now` and `gen_random_uuid`; on SQLite also `ifnull`, `datetime`, `date`, `time`, `strftime`, `julianday`, `unixepoch` and `instr`. Any other name before a parenthesis is refused, and so is a listed one in quotes or with a schema.
- **No generated column** (`GENERATED ALWAYS AS ( ... ) STORED`, SQLite's `AS ( ... )`), no trigger, view, rule, function, sequence, type or extension, no `TEMP` or `UNLOGGED` table, no `INHERITS`, `LIKE`, `PARTITION`, `WITHOUT ROWID`, `STRICT`, no `USING` or `CONCURRENTLY` on an index, no `COLLATE`, no transaction statement, no `PRAGMA` or `SET`.

The tokens, for the whole file: names and words in ASCII letters, digits and `_`; numbers as digits, or digits, a point and digits; strings in single quotes, with `''` for a quote inside; column names in double quotes; `( ) , ; .` and the operators above, with a space between two operators; white space as spaces, tabs and line ends (LF or CRLF); and comments from `--` to the end of the line. Nothing else is a token: no `/* */` comment, no `$tag$` quote and no `$` at all, no parameter (`$1`, `?`, `:name`, `@name`), no backslash anywhere, no letter directly before a quote (`E'...'`, `X'...'`, `U&'...'`), no `[name]` or `` `name` ``, no number followed by a letter (`1from` is two words to Postgres before 15), no control character, no carriage return without a line feed and none inside a string (a file's digest reads CRLF as LF, and in a string the two are two values) - and no character outside ASCII, in a string and in a comment too: a letter that looks like another, a space that is not a space and a mark that changes the direction text is shown in have no place in a file a person reviews. The one exception is the byte order mark an editor may write before the first line.

**What is checked is what runs.** The database is not handed the file. It is handed each statement the grammar read, written out again from its tokens with a space between two, without comments and without its semicolon, one statement at a time, each prepared alone, inside the migrator's transaction (a package's file never runs outside it: the line `-- outside a transaction` is refused in one). A byte of the file that was not read as a token of an accepted statement does not reach the database.

**The files in the lock are the files that run.** The build reads a package's migrations from the directory it embeds - with this same grammar, so a file `migrate` would refuse stops the build ([BORGO_E9075](errors.md#borgo_e9075)) - and `packages.lock.json` carries their number, their tables and a hash of them. The same hash goes into `api/borgo.gen.go`, and from there, with `borgo.PackageMigrations()`, to the migrator: before anything is sent, `migrate` computes the hash of the bytes it has just read from the `fs.FS` the package handed to `m.Migrations` - the bytes it then parses and sends, read once - and refuses the package when it is not the build's ([BORGO_E9077](errors.md#borgo_e9077)). This holds for `./app migrate up`, which never reaches `Serve`, as for a boot; `Serve` makes the comparison once more. The hash is the app's to say: it is taken from the generated file of the app's own module and from nothing else, and when a package of another module has called `borgo.ExpectMounted` itself - to vouch for files of its own - no package's migrations run at all. A `migrate.Source` written by hand, and a binary with no generated list (a test's), carry no hash and are not held.

**Postgres 13 and later, SQLite 3.35 and later**, the versions [jobs](jobs.md) ask for. No token of the grammar is read differently by a version of either in that range: the one spelling that was (`1from`) is no token. The grammar is one for both databases, and a form one of them does not have - SQLite has no `ALTER COLUMN`, `ADD CONSTRAINT` or `DROP CONSTRAINT`, and no identity column - is that database's error when the file runs, inside the transaction.

Two package names whose prefixes overlap (`my_` and `my_cms_`) are refused ([BORGO_E9052](errors.md#borgo_e9052)), and so are reserved names ([BORGO_E9053](errors.md#borgo_e9053)).

**What this check is, and what it is not.** It is a grammar that takes what it names and refuses the rest: a `.sql` file of a package runs only if every statement is one of the forms above, on the package's own names, written in tokens both databases read the same way. So a mistake - and an attack through a migration file - is a refusal before anything runs, as far as borgo's reading goes: it is borgo's reader and not the database's parser, it has been wrong before, and that is why it now takes so little. It is not a database sandbox, and `packages.lock.json` is not a guarantee of one: `borgo migrate status` and the build's block say "advisory, not a sandbox" for this reason. A package's Go code runs in the app's process with the database handle the app gave it, and can run any statement without a file. A package the app does not trust with its database is not made safe by it. What the allowed forms still let a package do to the app: take a name that begins with its prefix before the app does, and fill the disk with its own tables. The records of a package the app no longer mounts are shown as `removed` by `borgo migrate status` and do not stop `Up`; its tables stay until the app drops them.

## What a package cannot do

By contract, and each refused where it would be written:

- **Be found.** No scan of `node_modules`, no `borgo` field of a `package.json`. Two lines the app writes, or nothing.
- **Be loaded while the app runs.** No plugin folder, no upload, no registry. What runs is what the build compiled.
- **Touch what the app has, through borgo.** Not its pages, loaders, actions, handlers, layouts, middleware or HTML. There is no hook to wrap, reorder or rewrite them, and a record field that names one is refused ([BORGO_E9002](errors.md#borgo_e9002)).
- **Stand outside the app's guards** without the app's word in `packages.ts`, recorded in `packages.lock.json`; or take an address from a page of the app's.
- **Change what it adds without a diff.** Mount, layout, pages, policy, head tags, settings, commands, routes, tables, jobs: each is in `packages.lock.json`, and a difference stops the build. The tables are the ones its migration files create or rename one to - and those are the only tables its files may alter or drop - and the files are held to the lock by their hash before they run ([Migrations](#migrations)).
- **Use a setting, a job kind or a command outside its own name.**
- **Decide what the app fetches for its images or its fonts.** The sites `/_image` may fetch from (`runtime.remote` of [`images.ts`](images.md)) and the sources of [`fonts.ts`](fonts.md) and `fonts.lock.json` are files of the app; a record has no field for either, and one that names them is refused. A font or an image a package's head tag loads from another origin is an origin of its `csp`, in `packages.lock.json`.

## What a package can reach

A package is third-party code that the app compiles and runs. The contract above is about what borgo does on a package's behalf, and about making every framework-level effect a line of a reviewed file. **It is not a sandbox, and nothing on this page should be read as one.** What the checks do not constrain:

- **At build.** `packages.ts` imports the package, which runs the package's module and its function with the build's file system, environment and network. So do `style`, `head`, `content`, `types`, the `setup` of a bundler plugin and TypeScript commands. Code that runs there can read `.env`, write any file - `packages.lock.json` and the app's pages included - and patch the process it runs in. The record checks (frozen copies, re-validation, the lock) hold against a package that *declares* something else than it was accepted for; they do not hold against code that rewrites the checker.
- **Commands that execute package code**, each time they run: `borgo build`, `borgo dev`, `borgo start` (the render service imports `packages.ts`), `borgo export`, `borgo mirror`, `borgo routes`, `borgo doctor`, `borgo mcp` (its `packages` and `routes` tools), `borgo packages`, `borgo packages accept`, and `borgo <package> <command>`. An unknown word after `borgo` is looked up in `.borgo/packages.json`, which is data; `packages.ts` is imported only when the word is the name of a listed package.
- **At render.** A package's pages, layouts and loaders run in the render service with the app's: same process, same environment variables, same access to the app's API. A package's `head` function runs once at boot.
- **In Go.** A mounted package runs in the app's binary with whatever `Options` the app hands it - typically the database handle. The checks on its migrations are advisory ([Migrations](#migrations)); a query in its Go code is not checked at all.
- **In the browser.** A package's page code, and any script its head tags load from an accepted origin, run in the app's origin, with the visitor's session.
- **Dev panels** are modules of the package, built and served under `borgo dev` to the developer alone.
- **`AGENTS.md`.** A package's notes are copied into the app's `AGENTS.md`, in a block that says whose words they are. They are a file of the package (a link out of it is refused), at most 8192 characters, with characters a reader does not see - controls, zero-width and bidirectional marks, whatever Unicode says is shown as nothing - taken out, and a space that is not the plain space written as one. A hash of that text is in `packages.lock.json` (`agents`), so notes an update of the package writes again stop the build until the app accepts them; the words themselves are in the diff of `AGENTS.md`. They are still text written by a third party that a coding tool may read as guidance: review the block as you review the package.

So: install a package as you would any dependency that runs with the app's privileges. What this surface adds over a plain dependency is that the *framework-level* effects - addresses, guards, policy, head, settings, tables, jobs, commands - are declared, accepted in a file, diffable in review, and refused when they differ. Pin versions, read the diff of `packages.lock.json` when it changes, and keep both lockfiles under review.

## Tailwind

Tailwind v4 is the first package, and ships with borgo: `borgo-framework/tailwind`. Its record has one field that matters, `style`, which runs the app's `style.css` through `@tailwindcss/postcss` - the app's own installed copy. The pages of the app's packages, which are outside the app or under `node_modules`, are added to what Tailwind scans by the build; `tailwind({ optimize: false })` leaves the production stylesheet unminified. A `style.css` that imports `"tailwindcss"` in an app that does not list the package stops the build ([BORGO_E9015](errors.md#borgo_e9015)); `bunx create-borgo --tailwind` writes the file, and `borgo upgrade --write` writes it for an app of 1.x.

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
    root: new URL(".", import.meta.url),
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

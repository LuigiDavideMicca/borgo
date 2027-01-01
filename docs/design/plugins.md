# Design note: packages that add to an app

Status: superseded. 2.0 built this surface, with changes: the guide is [packages.md](../packages.md) and the decisions as made are in [design/packages.md](packages.md). What follows is the earlier note, kept as it was written.

Status then: a design, not built. Nothing on this page exists in 1.4, and no app should write code against it. It is here so that the first package that needs it - a CMS built for borgo - is built against a surface decided in advance, and so that the commitments below can be argued with before they are made.

## The problem

[VISION.md](../VISION.md) says borgo has no plugin system, and gives the reason: a plugin API is a second public surface with every stability obligation of the first. That holds for a single app, where the extension mechanism is reading the source and changing it. It does not hold for code that has to be shared between apps without being copied into each one.

A CMS is the case that forces the question. To be "installed" into a borgo app it has to add, at least:

- **pages** - an editor at `/admin/*`, and a preview route;
- **api routes** - the Go handlers the editor calls, typed through the bridge like the app's own;
- **migrations** - the tables it keeps its content, drafts and media in;
- **jobs** - scheduled publishing, image variants, purges;
- **admin screens** - its own, and a place in a navigation other packages share;
- **settings** - what the app configures it with: where media goes, who may edit.

Today each of these is possible by hand: copy the pages into `pages/admin/`, the handlers into `api/`, the SQL into the app's migrations. The copy then never receives a fix. The jobs package, the migration runner the `full` template scaffolds, and piazza's OIDC sign-in (now `borgo/oidc`) all went through that copy first. A package that is imported instead of copied is the fix; the question is how little framework it takes.

## What a package is

A **package** is an npm package and a Go module, published by whoever writes it, that an app names in one file and wires in one function call. It is installed with `bun add` and `go get`, at build time, like any dependency. It is not a plugin in the sense VISION.md rules out:

- **nothing is loaded at run time.** There is no plugin directory, no upload, no registry and no marketplace. What runs is what the build compiled.
- **nothing is implicit.** A package does nothing because it is installed: the app names it in `packages.ts` and calls its `Mount` in `main.go`. Removing those two lines removes it.
- **nothing is hooked.** A package cannot change how borgo renders, routes, caches or answers a page of the app's. It adds routes, pages, tables, jobs and settings of its own, under names it owns, and that is the whole surface. There is no `transformHtml`, no middleware it can slip in front of the app's, no override of a core handler.
- **a package is trusted like the app.** It runs in the app's process with the app's privileges: installing one is the same decision as adding any dependency. borgo makes what a package adds visible (below); it does not sandbox it.

## The surface

### The TypeScript half: `packages.ts`

One file at the app root, read by the build like `i18n.ts` or `content.ts`:

```ts no-check
import { definePackages } from "borgo-framework";
import cms from "@acme/borgo-cms";

export default definePackages([
  cms({ mount: "/admin", collections: "./collections" }),
]);
```

A package's default export is a function of its options that returns a `definePackage({...})` record:

```ts no-check
export default function cms(options: CmsOptions) {
  return definePackage({
    // the namespace everything below is owned under: [a-z][a-z0-9-]*
    name: "cms",
    // the borgo versions it is built for; the build refuses a borgo outside it
    borgo: "^1.5.0",
    // pages: a directory of the package, mounted under a prefix
    pages: { dir: new URL("./pages", import.meta.url), mount: options.mount, layout: "own" },
    // what the package's pages need of the policy, listed by `borgo doctor`
    csp: { "img-src": ["blob:"] },
    // client entries of its own, as client/ declares them for the app
    client: { dir: new URL("./client", import.meta.url) },
    // settings, declared like env.ts: typed in TS and Go, refused at boot
    settings: { CMS_MEDIA_DIR: env.string().default("media") },
    // a link in the admin navigation every package shares
    admin: [{ label: "Content", href: options.mount, role: "editor" }],
    // addresses the package adds to the app's sitemap, feeds and llms.txt
    sitemap: async (ctx) => [...],
  });
}
```

- **Pages** are mounted under the prefix the app gives, and become entries of the route table like the app's own: the same loaders, actions, layouts, `revalidate`, `csp` and `card`. `layout: "own"` gives them the package's root layout instead of the app's, which an admin screen wants; `"app"` puts them inside the app's. A route of a package that collides with a route of the app or of another package is a build error that names both files - never a silent winner.
- **Client entries and CSP additions** use the conventions that exist for the app ([client entries](../client-entries.md), [a page's own sources](../security.md#a-pages-own-sources)), scoped to the package's pages.
- **Settings** are declared with the same schema `env.ts` uses, and generated into the app's typed env (TS) and env package (Go) with the package's prefix: the app sets `CMS_MEDIA_DIR` like any variable, and a missing required one refuses the boot. Settings an editor changes at run time are the package's own table, not this mechanism.
- **Admin navigation** is a list the build collects from every package into `.borgo/admin.gen.ts`: label, address and role. Whoever draws the admin shell - the CMS, or the app - reads it. borgo draws nothing.
- **Sitemap, feeds and llms.txt** take entries a package returns, beside the app's own, through the same callbacks `sitemap.ts`, `feeds.ts` and `llms.ts` already have.

### The Go half: `Mount`

The Go module of a package exports one function the app calls before `borgo.Serve`:

```go no-check
func main() {
	db := openDB()
	queue := jobs.New(db)
	cms.Mount(borgo.Under("/api/cms"), cms.Options{DB: db, Queue: queue})
	borgo.Serve()
}
```

- **Routes.** `borgo.Under(prefix)` returns a small `Mounter` with `Handle`, `HandleExport` and `Middleware`: `borgo.Handle` with every pattern under the prefix, and the routes recorded as the package's. `borgogen` reads a package's handlers as it reads the app's (a `//borgo:package cms` directive in the module tells it where to look), so `api("GET /api/cms/entries")` is typed in the app's loaders. A package never registers in `init()`: importing it mounts nothing.
- **Migrations.** A package exports its migrations as an `fs.FS` and the importable migration runner (`borgo/migrate`, planned for 1.5) runs them with the app's, recorded under the package's name in the migrations table: `cms` version 3 is not the app's version 3. A package's tables are named `<name>_*`.
- **Jobs.** A package exports its `jobs.Kind`s and `Mount` registers them on the queue it is given; their names are `<name>.<kind>`. A package that needs a schedule uses the scheduler jobs is planned to get, like the app.
- **Guards.** The package's routes and pages are behind `api/middleware.go` and `middleware.ts` like everything else: the app decides who reaches `/admin`. A package names the roles it expects (`editor`, `admin`); the app maps its own session to them with one function it passes in the options. borgo has no user schema and the package does not impose one.

### What the app can see

- `borgo build` prints each package with its version, its routes, its pages, its tables and its CSP additions, the way it prints the app's routes.
- `borgo doctor` lists the packages and flags one whose `borgo` range the installed borgo is outside of.
- `borgo check` crawls package pages like any other.
- The access log and the metrics name a package's routes by their patterns, like the app's.

## Stability commitments

When this is built, these are the promises it ships with - under the [stability policy](../api-stability.md), like every other stable surface:

1. **One version with borgo.** The package surface - `definePackages`, `definePackage` and the shape of its record, `borgo.Under` and `Mounter`, the `//borgo:package` directive, the migration and job namespacing, `.borgo/admin.gen.ts` - is covered by borgo's semver from its first release. A minor may add an optional field; it may not remove or change one.
2. **Names a package owns stay its own.** The namespace a package declares owns its route prefix, its `<name>_*` tables, its `<name>.*` job kinds, its `<NAME>_*` settings and its cookies. borgo will not take a name inside a package's namespace, and the build refuses two packages with one name.
3. **A package states the borgo it is built for**, and the build refuses one whose range the installed borgo is outside of, with both versions in the message, rather than letting an incompatible package fail at run time.
4. **Nothing a package does can change the app's own routes.** A collision is a build error. No later borgo will add a hook that lets a package rewrite, wrap or reorder the app's pages, handlers or middleware: that is the line between this surface and a plugin system, and it is part of the promise.
5. **No run-time loading, ever.** No registry, no upload, no install from an admin screen. A package reaches production through the app's lockfile and build, where it is reviewed like any dependency.

## What stays out

- A general plugin API: hooks into the render pipeline, the router or the build's bundler beyond what `client.config.ts` already offers the app.
- A marketplace or registry. npm and Go modules are the distribution.
- Packages that ship a database driver or a queue of their own: they take the app's `*sql.DB` and `*jobs.Queue`.
- Packages in other languages, or loaded over the network.

## Open questions

- **Typed bridge across modules.** `borgogen` reads source under `api/`. Reading a dependency's source from the module cache works, but needs the package's module path resolved from `go.mod`: the directive above is one answer, a generated `borgo.gen.go` shipped with the package another.
- **The admin shell.** Whether borgo ships a minimal guarded `/admin` layout that reads `admin.gen.ts`, or leaves it entirely to the CMS. The second is smaller; the first lets two unrelated packages share one admin without the CMS.
- **Content collections at run time.** A CMS needs `content.ts` collections backed by its tables as well as by Markdown. That is a change to content, not to this surface, and comes first.
- **Removing a package.** Its tables stay: the migration runner never drops what a package made. Whether `borgo` should offer a command that lists the tables of packages no longer named in `packages.ts` is open.

## Recommendation

Build the surface in the order the CMS needs it, and no further: `borgo/migrate` first (useful alone), then `borgo.Under` and package routes in `borgogen`, then `packages.ts` with pages and settings, then the admin list. Ship each step with the CMS using it in a real app before it is documented as an API, and write the stability commitments above into [api stability](../api-stability.md) when the first piece is released.

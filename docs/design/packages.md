# Design: packages

Status: built in 2.0, provisional. The guide is [packages.md](../packages.md); this note records the decisions and the threat model behind it. It replaces the earlier note, [packages that add to an app](plugins.md), which was written before anything existed.

## The problem, and the line

[VISION.md](../../VISION.md) refused a plugin system because a plugin API is a second public surface with the obligations of the first. What forced the question is code with several consumers - a CMS, an analytics page, an auth provider - that must add pages, routes, tables and jobs to an app it does not own. The alternative to a contract is every such project inventing its own installation steps.

The line drawn: **a package adds, and never changes.** There are no hooks around the app's pages, loaders, handlers or HTML, and there will be none. Everything a package adds goes through a convention the app already has (routing, `env.ts`, the policy, `migrate`, `jobs`, `cron`), so a package's page is a page and a package's migration is a migration.

## The API

TypeScript, `borgo-framework`:

```ts
definePackage(record: PackageRecord): PackageRecord      // validates every field, freezes
definePackages(list: PackageRecord[]): Packages          // the default export of packages.ts
accept(pkg: PackageRecord, said: { csp: Csp }): PackageRecord

type PackageRecord = {
  name: string;                       // lower case, digits, -
  version?: string;
  borgo: string;                      // the range of borgo it was written for
  pages?: { dir: string | URL; mount: string; layout?: "app" | "own" };
  settings?: Record<string, EnvSpec>; // <NAME>_..., server only
  csp?: Csp;                          // origins only
  head?: (ctx: { dev: boolean }) => PackageHeadTag[];
  style?: (css: string, ctx: { dev: boolean; file: string }) => string | Promise<string>;
  bundler?: ClientPlugin[];           // each with a filter
  content?: Record<string, (ctx: { dev: boolean }) => PackageContentEntry[] | Promise<PackageContentEntry[]>>;
  sitemap?: (ctx) => SitemapEntry[];  feeds?: (ctx) => Record<string, Feed>;  llms?: (ctx) => LlmsLink[];
  types?: () => Record<string, string>;
  admin?: { label: string; href: string; role?: string }[];
  dev?: { panels: { id: string; title: string; entry: string | URL }[] };
  commands?: Record<string, (args: string[]) => number | void | Promise<number | void>>;
  agents?: string | URL;
};
```

Go, package `borgo`:

```go
func Under(prefix string) *Mounter
func (m *Mounter) Package(name string) *Mounter
func (m *Mounter) Handle(pattern string, h http.HandlerFunc)
func (m *Mounter) HandleExport(name string, h ExportHandler)
func (m *Mounter) Middleware(mw func(http.Handler) http.Handler)
func (m *Mounter) Migrations(fsys fs.FS)
func (m *Mounter) Kind(kind string) string
func (m *Mounter) Jobs(q *jobs.Queue, kinds ...jobs.Kind)
func (m *Mounter) Cron(spec, name string, run func(ctx context.Context) error) *cron.Job
func (m *Mounter) Command(name string, run PackageCommandFunc)
func (m *Mounter) Ready(check func(ctx context.Context) error)
func MountedPackages() []MountedPackage
func PackageMigrations() []migrate.Source
func PackageCommand(ctx context.Context, args []string, out io.Writer) (code int, ran bool)
func Export0[R any](fn func(ctx context.Context) (R, error)) ExportHandler // and Export1, Export2, Export3
```

and `migrate.Migrator.Sources []migrate.Source{Name, FS}`.

## Order

The order of the array in `packages.ts`, and nothing else. Style transforms compose first to last; head tags are written first to last after the app's; bundler plugins follow the app's own; added entries follow the app's. No priorities, no dependencies between packages, no "before/after": an order that has to be explained by a solver is one nobody can review. In Go, the order is the order of the calls in `main.go`.

## Collisions

Every collision is a refusal, never an override, in both directions:

| Between | Refused by |
|---|---|
| two packages of one name | `definePackages`, E8001; in Go, E8043/E8065 |
| a package's page and an app's or another package's, at one address (after i18n localisation) | the build, E8014 |
| two mounts, one inside the other | E8003; in Go, E8041 |
| a package's collection and one of `content.ts` | E8008 |
| a setting outside the package's prefix | E8004 |
| a table or index outside the package's prefix | `migrate`, E8050 |
| a package named like a command of borgo's | E8002 |

Job kinds, cron names, exports and readiness checks cannot collide: the Mounter puts the package's name before each.

## Guards

The rule that needed the most care: a package's page must run behind the app's guards, and the app must not have to trust the package for that to hold. A package's page is routed as if its files were in the app's `pages/` at the mount address, so the chain of app layouts above that address is computed by the same code that computes it for an app page; their guards and loaders run first. Under `layout: "own"` those layouts are replaced by gates that run the guard and the loader and render their children only. A package's layouts are added below, and apply to the package's files alone. A package has no way to name a layout chain, skip one or add a guard to an app page; where it is mounted is the app's line.

Refused rather than guessed: a mount with `layout: "app"` under an app layout that has slots (the slot would have no page for the package's addresses), and slots, interceptors and error pages inside a package.

## What is forbidden, and how it is enforced

| Forbidden | Enforced by |
|---|---|
| auto-discovery | nothing reads `node_modules` or `package.json` for packages; the only inputs are `packages.ts` and the `Under` calls of `main.go` |
| runtime loading | the list is frozen at build; `Under` and every Mounter method panic after `Serve` (E8045) |
| touching the app's pages, loaders, handlers, HTML | no field exists for it; unknown fields are refused, the tempting ones (`middleware`, `setup`, `hooks`, `transformHtml`, `routes`) with the reason (E8002) |
| a fourth transform | the three are fields; head tags are data, validated and escaped by borgo |
| middleware on the app's routes | `Mounter.Middleware` wraps handlers registered through the same Mounter |
| widening the policy silently | `accept` in `packages.ts`, compared origin by origin at build (E8012); wildcards, schemes and keywords refused (E8005) |
| a head tag loading an unaccepted origin | a tag's origin must be in the package's own `csp` (E8006), which must be accepted |

## Threat model

A package is third-party code. What it can reach:

- **At build**: everything the build can. `packages.ts` is imported in the build's process; `style`, `content`, `types`, `bundler` plugins and TypeScript commands are the package's functions, run there. No sandbox is claimed.
- **At render**: everything the render service can - the environment, the app's API through the loader context, the file system.
- **In Go**: everything the binary can, plus what `Options` hands it. The table-prefix check reads `.sql` files; Go code holding `*sql.DB` is not constrained by it.
- **In the browser**: the app's origin - its cookies that are not `HttpOnly`, its DOM, its `fetch` to the app's API with the user's session.

So the contract does not make an untrusted package safe, and the documentation says so in those words. What it does:

1. **No ambient authority from installation.** A package in `node_modules` that the app does not list has no effect. A transitive dependency cannot become a package.
2. **Framework-level effects are declared and printed.** Addresses, policy additions, head tags, tables, job kinds, cron entries and commands appear in the build's block and in two JSON files, so a review of an update is a diff.
3. **The policy cannot widen without the app's hand.** An update that asks for a new origin stops the build. This is the one place where the browser enforces the contract for us: a package script that tries to send data to an origin nobody accepted is blocked by the policy the app already had.
4. **The guard chain is not the package's to arrange.**
5. **Blast radius of mistakes** (as opposed to malice) is bounded by names: a package's migration cannot drop the app's table by accident, its job kinds cannot shadow the app's.

Supply-chain statements: borgo adds no registry, no install step and no postinstall of its own; packages arrive through npm and Go modules, pinned by `bun.lock` and `go.sum`, with those ecosystems' guarantees and no more. `borgo doctor` fails on a version range the running borgo is outside of. A package's `agents` file is written into `AGENTS.md` inside a marked block that says who wrote it, since that text is read by tools that act on it.

Residual risks, stated: a malicious package can exfiltrate through the app's own origin (a loader that posts to the app's API, a Go handler that writes anywhere); a build-time function can read the build machine's secrets; `commands` run with the developer's shell privileges. None of these is new with this surface - any dependency has them - and none is mitigated by it.

## What is left to other blocks

- **`"use client"` in `node_modules`** (compiled client components of a published package) belongs to the server-components engine. The seam is in `packages/borgo/src/build.ts`: `packagePageKey`/`registerPackagePages` name a package's files to the build, and `appTranspile` is where a package's page is compiled as source today.
- **An `adapter` field** (deployment targets) is not part of the record; `definePackage` refuses it by name.

## Decisions an owner may revisit

- Go mounts are under `/api` only; pages are mounted in TypeScript. One package name spans both halves, but the two mounts are separate lines in two files.
- `layout: "app"` is the default.
- Head tags are static per boot: no per-request head from a package.
- Panels are a corner of the page of their own under `borgo dev`, not tabs inside the error overlay.
- Package collections are data collections (no Markdown rendering from a package).

# Design: packages

Status: built in 2.0, provisional. The guide is [packages.md](../packages.md); this note records the decisions and the threat model behind it. It replaces the earlier note, [packages that add to an app](plugins.md), which was written before anything existed.

## The problem, and the line

[VISION.md](../../VISION.md) refused a plugin system because a plugin API is a second public surface with the obligations of the first. What forced the question is code with several consumers - a CMS, an analytics page, an auth provider - that must add pages, routes, tables and jobs to an app it does not own. The alternative to a contract is every such project inventing its own installation steps.

The line drawn: **a package adds, and never changes.** There are no hooks around the app's pages, loaders, handlers or HTML, and there will be none. Everything a package adds goes through a convention the app already has (routing, `env.ts`, the policy, `migrate`, `jobs`, `cron`), so a package's page is a page and a package's migration is a migration.

## The API

TypeScript, `borgo-framework`:

```ts
definePackage(record: PackageRecord): PackageRecord      // a frozen copy, each field read once and checked
definePackages(list: PackageRecord[], choices?: PackageChoices): Packages   // the default export of packages.ts

// what the app says of a package, by name: never a field of the record
type PackageChoices = Record<string, { under?: string; over?: string[] }>;

type PackageRecord = {
  name: string;                       // lower case, digits, -
  version?: string;
  borgo: string;                      // the range of borgo it was written for
  root?: string | URL;                // the package's own folder; required by a record that names files
  pages?: { dir: string | URL; mount: string; layout?: "app" | "own" };
  settings?: Record<string, EnvSpec>; // <NAME>_..., server only
  csp?: Csp;                          // origins only
  head?: (ctx: { dev: boolean }) => PackageHeadTag[];
  style?: (css: string, ctx: { dev: boolean; file: string }) => string | Promise<string>;
  bundler?: PackageBundlerPlugin[];   // each with the kinds of file it compiles
  content?: Record<string, PackageCollection>; // a collection of content.ts, its dir or file inside the package
  sitemap?: (ctx) => SitemapEntry[];  feeds?: (ctx) => Record<string, Feed>;  llms?: (ctx) => LlmsLink[];
  types?: () => Record<string, string>;
  admin?: { label: string; href: string; role?: string }[];
  dev?: { panels: { id: string; title: string; entry: string | URL }[] };
  commands?: Record<string, (args: string[]) => number | void | Promise<number | void>>;
  agents?: string | URL;
};
```

and one file, `packages.lock.json`, written by `borgo packages accept` and compared by every build: per package `mount`, `layout`, `pages`, `behind`, `notBehind`, `over`, `csp`, `head`, `headDev`, `settings`, `commands`, `content`, `admin`, `panels`, `adds`, `agents`, `go`.

Go, package `borgo`:

```go
func Under(prefix string, options ...MountOption) *Mounter
func Over(patterns ...string) MountOption   // the app's routes a package's may answer in place of
func ReadyAdvisory() MountOption             // a failing check is reported, and does not decide /readyz
func AllowRegistrations(importPaths ...string) // dependencies that may register with borgo by themselves
func ExpectMounted(appModule string, packages ...MountedPackage) // written by borgogen into api/borgo.gen.go, of every app
func RouteOwner(pattern string) string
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
| two packages of one name | `definePackages`, E9001; in Go, E9043/E9065 |
| a package's page and an app's or another package's, at one address (after i18n localisation) | the build, E9014 |
| two mounts, one inside the other | E9003; in Go, E9041 |
| two packages whose folders of pages are the same, or one inside the other | the build, E9013 |
| a package's collection and one of `content.ts` | E9008 |
| a setting outside the package's prefix | E9004 |
| a table, index or constraint outside the package's prefix, a foreign key to a table of the app's | `migrate`, E9050 (advisory) |
| anything in a package's migration file that is not of its grammar: a statement that is not a definition of a table or an index, a call outside the list, a token outside the list | `migrate` and the build, E9076 (advisory) |
| a package's route and an app route that match one request | the boot, E9070, unless `borgo.Over(pattern)` |
| a package's page and a dynamic page of the app (or of another package) that answers the same address | the build, E9019, unless the app lists its page in `over` |
| two package names of which one starts the other | `definePackages`, E9001 |
| a package named like a command of borgo's, or like a namespace borgo, the platform or most apps use | E9002 |
| a setting of borgo's or of the platform's, under any package name | E9004 |

Job kinds, cron names, exports and readiness checks cannot collide: the Mounter puts the package's name before each.

## Guards

The rule that needed the most care: a package's page must run behind the app's guards, and the app must not have to trust the package for that to hold.

The first build of this computed the chain by folder name, as if the package's files were in `pages/<mount>/`, and a review showed what that misses: a layout in a route group (`pages/(private)/admin/_layout.tsx`) and one under `[lang]` are above the address and not above that folder. The chain is now computed **by address**: every layout of the app is turned into the prefix of addresses it frames (groups dropped, `[param]` as any segment, `[lang]` as each language's prefix in the app's `localePrefix` mode, plus the prefixes its pages have after a translation of pathnames), and each one whose prefix holds the mount is a candidate.

- Candidates that are plain folders and groups, each inside the next: that is the chain.
- Candidates not nested (two groups), or a candidate with a parameter or the language: **refused**, E9018. A guard is never left out by inference. The app pins a folder with `under`, the chain is the layouts from `pages/` to that folder, and every candidate left out is written to `packages.lock.json` (`notBehind`).

Every layout counts, not only those that export `guard` or `loader`: reading exports would make the rule depend on a re-export the reader misses.

Under `layout: "own"` those layouts are replaced by gates: the layout's `guard` as a guard and its loader as a loader that answers a `Response` or nothing, so the router runs them exactly where it runs an app page's - every guard of the chain, outermost first, before any loader. (The first build ran each gate's guard and loader together, which started an outer layout's loader before an inner guard.)

`test/authz-doors*.test.ts` and `e2e/authz-doors.e2e.ts` mount a package under each way of closing a subtree, in both layouts, and ask every door.

Refused rather than guessed: a mount with `layout: "app"` under an app layout that has slots, and slots, interceptors and error pages inside a package.

## The record is data, and the acceptance is a file

Three decisions, each from a finding of the review:

1. **No marks.** The first build marked a checked record and an accepted one with `Symbol.for` properties, which any module can set. There is now no registry and no mark that stands for a check: `definePackage` returns a null-prototype, deep-frozen copy made by reading each own field once through its descriptor (a getter is refused); `definePackages`, `readPackages` (build) and `packagesRuntime` (boot) each copy and validate every entry again. Functions (`head`, `style`, commands...) are kept by reference - they are code, and code is not what this constrains.
2. **The acceptance is `packages.lock.json`, generated, exact.** `accept(pkg, { csp })` in `packages.ts` was the app's hand on one thing; the review asked for all of what a visitor can reach, and a hand-written literal of all of it would be copied from the build's refusal without being read. A generated file moves the reading to where reading happens, the diff of a commit, and a package cannot write into it from a record. The comparison is exact in both directions.
3. **The boot is held to the build.** The manifest carries the canonical text of what was checked of each record; the server recomputes it and refuses to start on a difference (E9017). `head()` returning one thing at build and another at boot is this case. A list of packages with no such text beside it is refused too: the first server read the text off the manifest's address instead of the module, got nothing, and skipped the comparison, and the test that covered it handed the text over by hand. The test now starts the render service on a real build. And `head` is called once where it is compared: the boot resolves each package's tags one time and hands the same array to the comparison and to the document, and a build asks once per mode and writes the lock, the manifest and `.borgo/packages.json` from that answer - a function that answers by turns has one turn.

Chosen against: an `accept(pkg, { mount, layout, csp, ... })` call. It keeps the acceptance in a file a package's function could be asked to help produce, grows with every field, and for the Go half has to be written twice.

## What is forbidden, and how it is enforced

| Forbidden | Enforced by |
|---|---|
| auto-discovery | nothing reads `node_modules` or `package.json` for packages; the only inputs are `packages.ts` and the `Under` calls of `main.go` |
| auto-discovery in Go, where importing runs `init()` | every registration records its caller's package from the stack; at `Serve` one that is not the app's module, a mounted package or an allowed import path is refused (E9067), and a mounted package's registrations must equal what borgogen read (E9068) |
| runtime loading | the list is frozen at build; `Under` and every Mounter method panic after `Serve` (E9045) |
| touching the app's pages, loaders, handlers, HTML | no field exists for it; unknown fields are refused, the tempting ones (`middleware`, `setup`, `hooks`, `transformHtml`, `routes`) with the reason (E9002) |
| a fourth transform | the three are fields; head tags are data, validated and escaped by borgo |
| middleware on the app's routes | `Mounter.Middleware` wraps handlers registered through the same Mounter |
| widening anything silently - mount, layout, pages, policy, head, settings, commands, routes, tables, jobs | `packages.lock.json`, compared exactly at build (E9012) and, for the record, at boot (E9017) |
| a wildcard, a scheme or a keyword in the policy | E9005 |
| a page or a layout of a package widening the policy of its own addresses with a `csp` export | held to the record's `csp`, at build and at boot (E9020) |
| a head tag pointing at an unaccepted origin, or a meta that speaks for the site | E9006 |
| a bundler plugin reaching the builder, the app's own modules or the framework | a facade with two guarded functions (E9007) |
| pages, or notes for `AGENTS.md`, that are not files of the package | real paths, E9013 and E9008 |

## Threat model

A package is third-party code. What it can reach:

- **At build**: everything the build can. `packages.ts` is imported in the build's process; the package's module body, `style`, `head`, `content`, `types`, `bundler` setups and TypeScript commands run there. No sandbox is claimed. Code that runs there can rewrite `packages.lock.json`, the app's files or the checker itself.
- **At render**: everything the render service can - the environment, the app's API through the loader context, the file system.
- **In Go**: everything the binary can, plus what `Options` hands it. The checks on `.sql` files are advisory; Go code holding `*sql.DB` is not constrained.
- **In the browser**: the app's origin - its cookies that are not `HttpOnly`, its DOM, its `fetch` to the app's API with the user's session.

So the contract does not make an untrusted package safe, and the documentation says so in those words. The gate constrains **declarations**; it does not constrain **code**. What it does:

1. **No ambient authority from installation.** A package in `node_modules` that the app does not list has no effect on the TypeScript half.
2. **Framework-level effects are declared, accepted and diffable.** An honest package that changes its mount, asks for an origin, adds a page, a tag, a route or a table in an update cannot do so without a line of `packages.lock.json` changing. This is the main value: most supply-chain harm through a framework's extension point is an update that widens quietly.
3. **The policy cannot widen without the app's hand**, and no head tag can point a browser at an origin outside it. This is the one place where the browser enforces the contract: a package script that sends data to an origin nobody accepted is blocked by the policy.
4. **The guard chain is not the package's to arrange**, and is never shortened by inference.
5. **A package's declaration cannot be two things** - one to the check, another to the build or the boot.
6. **Blast radius of mistakes** (as opposed to malice) is bounded by names.

Which commands execute package code is listed in the guide, because "I only ran `borgo routes`" is a reasonable thing to believe is safe and is not. The CLI imports `packages.ts` for an unknown word only when `.borgo/packages.json` - data - lists a package of that name.

Supply-chain statements: borgo adds no registry, no install step and no postinstall of its own; packages arrive through npm and Go modules, pinned by `bun.lock` and `go.sum`, with those ecosystems' guarantees and no more. A package's `agents` file is copied into `AGENTS.md` inside a marked block that says who wrote it, read from inside the package only, with invisible and bidirectional characters removed; it remains third-party text that tools may act on.

Residual risks, stated: a malicious package can exfiltrate through the app's own origin (a loader that posts to the app's API, a Go handler that writes anywhere); a build-time function can read the build machine's secrets and rewrite any file, the lock included; `commands` run with the developer's shell privileges; a bundler plugin's `setup` is arbitrary code even though the object it is handed is narrow. None of these is new with this surface - any dependency has them - and none is mitigated by it.

## The second review

A second review, after the fixes of the first, found the checks sound and their joints not: a comparison that was never reached, a reader and a database that disagreed, an owner taken on the caller's word. What changed, by finding:

- **The migration reader is held to the database** (N-4). A package's file is cut into statements the way its database cuts it, and sent as those statements, one at a time, each prepared alone - so the statements checked are the statements that run, and on Postgres a text that is one statement to the reader and two to the server is an error. Sent whole, as the app's files still are, the server's own lexer decided what ran: `b$a$; drop table users; ... b$a$` (a `$` inside a name is no dollar quote) and a `--` comment ended by a bare carriage return each ran a statement nobody read. Function calls are an allowed list: the stricter of the two choices, taken because the example package and every form of the documentation still pass. An app's own migrations are read and sent exactly as before.

- **One folder of pages, one package** (N-6). A route's chain of layouts is found from its file, by the mounted folder that holds it; two packages of one vendor with `pages/` and `pages/cms/` put the second behind the layouts above the first one's mount, while the lock recorded the guard that was left out. Equal and nested folders are refused.

- **A package's page cannot widen the policy** (N-3). A mounted file is a page, pages export `csp`, and the lock pinned the record's `csp` alone. Chosen: refuse what the record does not declare, over a second `pagesCsp` key in the lock - one place to read. Enforced twice because the build reads a declaring file in a process of its own and some files do not load there: the server checks every loaded module before it binds.

- **Who the app is comes from the binary** (N-5). `ExpectMounted` took the app's module from its first caller and was generated only for an app that mounts something, so in an app that mounts nothing a dependency's `init()` could call it with its own module, allow the real app's packages, and register. The app's module is now the main module of the binary's build information; the argument counts only where a binary has none. borgogen writes the call into every app, and a second call is no longer a panic - a test binary links several generated files - but is held at `Serve` to the same rule: made by the app's module, naming the app's module.

- **The hooks a process has one of are owned** (N-8). `OnPublish`, `OnPanic`, `OnPurge`, `ServeImagesFrom` and the image codec registrations record their caller and fall under the rule of routes: a dependency's `init()` that takes the publish stamp or the panic hook stops `Serve`.

- **A bundler plugin compiles the kinds it declares, and its own package** (N-7). `onLoad` was called for every file under `node_modules` and every file outside the app's folder - `react-dom`, a workspace package, borgo's client modules for the entries of `client/` - and a test asserted it. A plugin now declares its kinds in the record (`kinds: [".svelte"]`); the facade hands it a file of a declared kind wherever it is imported from - the app, a third library, a workspace package, which is what a Svelte or Vue island package needs - and a file of its own package - the `root` its record declares - and nothing else, whatever regexp it registers. A kind borgo compiles itself cannot be declared (E9007), one kind has one plugin (E9021), and the kinds are in the lock beside the plugin's name. The plugins are narrowed for the entries of `client/` as for the pages' bundle. The first fix of this finding confined a plugin to the app's own files and was too strict: a `.svelte` file of a component library was left uncompiled.

- **A mount the build did not read stops the boot, and a package's migration files are pinned** (N-9). A package mounted from `internal/boot` was in no lock and no report; a binary that mounts and carries no generated list now refuses to serve (E9068; a test binary is exempt, it has no generated file). `m.Migrations` with files the build cannot find stops borgogen (E9075) where it used to say nothing, and the `go` block of the lock carries `migrationsHash` beside the count.

- **An admin entry is an object in the lock** (N-10): `{ href, label, role }`, where it was one string in which `Users` for the role `admin` and `Users (admin)` for everybody read the same.

- **The smaller points** (N-11). The lock's text keeps a key named `__proto__`; a sitemap, feed or llms entry with `%2e`, `%2f`, `%5c` or `%25` in its path is refused like a literal `..`; the gate that stands for an app layout above a package with `layout: "own"` carries the layout's `csp` beside its guard and loader; `under` must name a folder with a `_layout.tsx` at it or above it (or `""`); group folders are read by the router's own function; a dev panel's `entry` is a file of the package; `Mounter.Handle` refuses a `.` or `..` segment; `AllowRegistrations` takes a module's import path, never a host alone, and what each allowed path registered is logged at boot; `tailwind`, `pg` and `sqlite` are reserved, and the names Go refuses and the names `definePackage` refuses are one list, which a test on each side reads from the other.

- **A package's own folder is declared, never found** (N-7, the correction). `root: new URL(".", import.meta.url)` in the record is what "the package's own files" means wherever a line is drawn: what a bundler plugin compiles besides its declared kinds, and where `pages.dir`, `agents`, a collection's folder and a dev panel's `entry` must be. Two readings were tried first and removed. The nearest `package.json` above a file is a guess about somebody's layout. The call stack of `definePackage` does not name the package: a package's function ends in `return definePackage(...)`, a tail call, and the engine drops its frame - and matching the record's name against the imports of `packages.ts` let a package take another's folder by taking its name. A root is an existing folder, links and junctions followed, compared by path segments and without regard to case on Windows; it is not the app's folder nor one above it, not a `node_modules` folder, and not the root of another package nor inside one (E9022). A record that names files and declares no root is refused; a plugin of a package with no root compiles its declared kinds alone and the build says so when its filter asks for more. The root is in the lock, as a path from the app's folder.

## The third review

A third review found the same fault three times over - a value checked in one reading and used in another - and a reader of SQL that was still not its database. What changed:

- **A package's migration file is refused where it cannot be proved read** (T-1, T-2). The reader had ended a quote where the database did not for the third and fourth time: `$é$` is a dollar tag to Postgres and was none to the reader, and `e'\''` is an escape to Postgres alone. Both spellings are fixed, and the chase is over: a package's file that holds what the two databases, or a setting of one, read differently is refused with its line (E9076) before the list of statements is asked - bytes outside ASCII, backslashes, backquotes, control characters and a `$` that opens no ASCII-tagged quote outside strings and comments; a NUL, bad UTF-8, a lone carriage return, a backslash in a plain string, `U&` quotes, nested comments, `[name]`, `` `name` `` and anything unclosed anywhere. Legal SQL is refused by this, on purpose. The forms the review asked about were already outside the list and now have a test each: `INHERITS`, `ALTER TABLE ... INHERIT`, `LIKE other`, `PARTITION OF`, `ATTACH PARTITION`, triggers, rules, views, `OWNER TO`, `GRANT`, `REVOKE`, policies, `CREATE TABLE AS`. A foreign key onto a table of the app stays allowed: its cascade runs on the declaring table, which is the package's.

- **A csp is read once** (T-3). `checkCsp` returns a frozen copy made from the property descriptors, refuses a directive or a source that is a getter, and `cspOf` keeps one such copy per module: the copy a package's record is held to is the one that is checked, merged and sent. The same pattern elsewhere: the entries a package adds to the sitemap, the feeds and llms.txt were read field by field, some twice (`typeof item.summary`, then `item.summary`) - each entry is now copied once as data; `gateLayout` read an app layout's `guard` and `csp` twice. Found sound: the record's own fields (`kinds`, `admin`, `settings`, the mount) are a frozen copy since the first review, and `head` is asked once since the second. A page's `guard` and `hydrate` are not held to anything in a record, so there is no first reading to differ from.

- **The migrations in the lock are the migrations that run** (T-5). The build hashed a directory it found by a comment (`//go:embed`), and the boot kept whatever `fs.FS` reached `m.Migrations`; the two were never compared. `migrate.Digest` is now the one function both use: borgogen writes its result into the lock and into the generated `MountedPackage{MigrationsHash}`, and `Serve` computes it over the Mounter's own `fs.FS` and refuses a difference (E9077). The check is on bytes and names, so a package cannot pass it with other files; it does not make the guess by comment any smarter, it makes a wrong guess a refusal.

- **A root is a folder that can be a package's own** (T-4). The rules of the root refused the app, what is above it and `node_modules` itself, and took `islands/`, `.borgo/`, `node_modules/.bin`, a scope's folder, pnpm's store and `node_modules/react-dom`. Now: never one of the folders borgo reads as the app's (one list, `APP_FOLDERS` in `src/conventions.ts`, which the check of a miscased folder reads too) nor inside one; under `node_modules`, exactly `name` or `@scope/name` after the last `node_modules`. The last case - a root naming another real package's folder - cannot be judged without knowing where the record's module was loaded from, and that is the guess that was taken out (a tail call drops the frame). So it is shown: the lock carries `rootPackage`, the name in the `package.json` at the root, beside the path. The boot's comparison holds `rootPackage` and not the path, which is what survives an image built by copying `node_modules`.

- **The registries are closed before they are judged** (T-6). The owners were checked at the top of `Serve` and the registries latched when the mux was built, after the environment was parsed; a goroutine of a dependency that registered in between was mounted and never judged. The latch is now set first - routes, exports, middleware, codecs, hooks, and the scheduled jobs' own - then the check runs, and a refusal or a run that stops before it mounts opens them again. A route's owner is written in the same hold of the lock that takes the route, so no route is ever in the registry with nobody to answer for it. `Mounter.HandleExport` had no latch at all, and has one.

- **The rest of the process-wide setters are owned** (T-7). `CheckSession`, `FanOut`, `CanSubscribe`, `CanPublish`, `Coalesce` and the metric constructors record their caller; `OnPanic`, `FanOut` and `Ready` have the latch the others had; a hook cleared with `nil` is a registration. Every exported function of package `borgo` that writes a package-level variable was listed again. Left without an owner, each for a reason: `Realtime()` makes the process's one relay if there is none and returns it - the relay `Serve` would make, from the same environment, and it replaces nothing; `UsesSessions` can only make the boot ask for `SESSION_SECRET`; `ClientIP` fills a cache of the environment; `Under`, `AllowRegistrations` and `ExpectMounted` are held by rules of their own (E9041, E9069).
- **The smaller points** (T-8). A binary is a test's when package `testing` says so, not when the path of its main package ends in `.test` - which a module named `shop.test` does. `defineOwnPackage` is gone: it was an export of a module any file imports by its path, so the mark it gave was anybody's; under the name `tailwind` a record is now a name, a range and a `style`, and the build asks `tailwind.ts` - which keeps the functions it made in a set of its own, exported by nobody - whether the `style` is one of them. Control, bidirectional and zero-width characters are refused in the record's own text and, at the lock, in every string and key of a surface (E9023); what is printed of a lock is cleaned. `constructor` and `prototype` joined the one list of reserved names. The kinds bun compiles by itself are not kinds a plugin declares. An allowance on a forge names a repository. `borgo packages accept` prints what it accepts before it writes it. The boot's comparison no longer includes the path of the root (it went with T-4: `bootText`), so an image whose `node_modules` was copied with links followed starts.
- **The lock's format is 2, and frozen.** `rootPackage`, `root`, `go.migrationsHash`, the admin entries as objects, the settings and the collections as objects with their values, and `agents`, the hash of a package's notes (the fifth review), are all in it. Another `version` is a refusal that names `borgo packages accept`; nothing is migrated in place, because moving a lock to a new format without a person reading it would be accepting on their behalf. The file must also be the text borgo writes for what it parses to, white space and key order apart.

## The fourth review

A fourth review found a fifth way through the reader of SQL, and one mechanism of the third that did not do what it said. What changed:

- **The reader of a package's SQL is gone, and a grammar stands in its place** (F-1 to F-4). The reader tried to follow any SQL closely enough to prove a statement harmless, and was wrong five times in four reviews: the last time it took a `CREATE TABLE` with a column called `function` and one of the type `atomic` for a function's body, joined the statements after it to that one, and let an `UPDATE` of the app's `users` pass as a word after `DO`. A reader of that kind is a deny-list of everything SQL can say, in two dialects, and is never finished. `migrate/grammar.go` is the opposite: a tokenizer that knows twenty-odd tokens and refuses every other byte, and a recursive-descent parser of five statements that consumes each one to its semicolon and refuses whatever is left over. Nothing is skipped, no statement can hold another, and nothing is merged. What the grammar leaves out is deliberate and wide - every statement that reads or writes a row, block comments, dollar quotes, every prefix before a quote, every parameter, every byte outside ASCII - because each of those was a place where the two databases, or a setting of one, read a text differently. The database is handed the tokens that were read, written out again, never the file's text: a comment and every byte that was no token of an accepted statement do not reach it. The reader of the app's own files (`statements.go`) is unchanged but for the fault itself: a body is `CREATE [OR REPLACE] FUNCTION|PROCEDURE` by position, and no longer "the word function among the first few".
- **No rows in a migration file.** `INSERT`, `UPDATE` and `DELETE` on the package's own tables were allowed forms, and were where F-2, F-3 and F-4 lived: every way to read a table of the app's needs an expression evaluated over rows. A file that only defines tables has no such place. The cost is real - a package's seed or backfill is Go code now - and is the same line the rest of the design draws: what a package does to data is code the app's developer reads, not a file borgo claims to have checked.
- **A foreign key is to the package's own tables** (F-5). The third review kept keys to the app's tables because a cascade runs on the declaring table; the fourth showed what they do to the referenced one: the default action stops the app's deletes, and on SQLite a key to a column that is not unique makes every write of the app's table fail. By the rule that a package's file names only the package's own names, the table after `REFERENCES` is held to the prefix like any other. Constraint names are held to it too (on Postgres a key's name is its index's, a relation of the schema), and an identity column takes no options (`SEQUENCE NAME` would name one).
- **The digest goes with the files to the migrator** (G-1). The third review's comparison was made at `Serve`; an app migrates before it serves, and `./app migrate up` never serves. `migrate.Source` carries the digest the build wrote, `borgo.PackageMigrations()` fills it from the generated list, and `Migrator` compares it with the bytes it has just read - once, the same bytes it parses and sends - before anything reaches the database. With a generated list that does not name the package, nothing of it runs. `Serve` still compares.
- **The build reads migrations with the migrator's grammar.** `migrate.Tables` is that grammar, and its refusal stops the build (E9075) instead of leaving the lock with no tables for a file that could never run.
- **The smaller points.** The metric constructors are latched at `Serve` like every other registration, for every caller but the app's own module, which is judged at the call and makes a metric when it likes, as in 1.x (G-2). A feed item's date is copied into a `Date` of borgo's own through `Date.prototype.getTime`, so a subclass's `toISOString` writes nothing into a feed (G-4). `borgo packages accept` prints a new package as lines (G-5). The white space of the lock is bounded: no empty line, no run of more than 80 spaces outside a string (G-7). The characters refused as unseen are read from Unicode's properties, not from ranges (G-8).

Not changed, and why, is under the stated limits: G-6. G-3 was not changed then either, and was closed after the fifth review, below.

## The fifth review

- **The digest is the app's word or nobody's** (P-1). `PackageMigrations()` read the digest from whoever had called `ExpectMounted`, and who that was is judged at `Serve` - which `./app migrate up` never reaches. A package of another module that made the call itself, in its `init()`, supplied the digest of files of its own: always when the build had read none (`m.Migrations` through a method value), and whenever its `init()` ran before the generated file's, which Go decides by import path. Its files then ran, and were recorded, before anybody refused the caller. `PackageMigrations()` now asks who called, as `Serve` does: one call from outside the app's module, or for another module than the binary's, and every source carries a digest no files have. Seen in a binary of its own (`TestABinaryWhosePackageVouchesForItsOwnMigrationsRunsNone`).
- **A package's tables are the ones its files created** (P-2). Ownership was the prefix and nothing else, so the app's `audit_log` was a table of a package named `audit` - to drop, to rename away and replace, to alter - and the lock, which lists what `CREATE TABLE` names, showed none of it; likewise the tables a package that was taken out left behind, for the next one whose name begins theirs. The fourth review's note said telling them apart needed a live database. It does not: a package's files are its whole history. The grammar now reads them in their order with one set between them - the tables and indexes created, following renames and drops - and `ALTER TABLE`, `DROP TABLE`, `CREATE INDEX ... ON`, `REFERENCES` and `DROP INDEX` take a name of that set and no other (E9050). `IF NOT EXISTS` is no form any more: with it, `create table if not exists audit_log (...)` made the app's table one the file "created". A table of the app's with a name the package then creates makes the `CREATE` fail, in the transaction. `migrate.TablesOf` is the same reading, so the build refuses what `Up` would.
- **A `Mounter` asks and writes in one hold** (the fourth review's G-3). Every method takes `mounts.mu` first and keeps it from the question - has serving begun - to the writing of what it adds; `routesMu`, the crons' lock and the owners' are taken under it, never the other way. The boot closes the registries and then reads the packages' lists under `mounts.mu`: a call is in what it reads, or a panic.

## Stated limits

What the checks do not do, said here so that nobody reads them as doing it:

- **What an allowed dependency registers is said at boot, not by the build.** `borgo.AllowRegistrations("example.com/dep")` trusts a module with borgo's own functions. What it then registers is decided when its code runs; borgogen reads the app's packages and the packages it mounts, not every dependency, so the build's report and the lock cannot list it. The boot logs one line per allowed path with everything it registered. Reading it at build time would mean running the dependency or reading all of its source for calls that may be conditional - the first is what the build must not do, the second would print a list that looks complete and is not.
- **A mounting outside the app's main package and `api/` is refused, not read.** borgogen does not follow `internal/boot`; a package mounted there stops `Serve` (E9068) in an app with a generated file, since it is not in the list, and in a binary without one. Reading every package of the app for mountings was the alternative; one place to look is worth more to a reviewer than the freedom to mount anywhere.
- **A test binary is not held to the generated list.** `go test` links no `main`, so a package mounted by a test with no `ExpectMounted` is let through; the rule is for binaries that serve. A test binary is one where `testing.Testing()` is true.
- **The forges are a list.** `AllowRegistrations` asks for three segments on six hosts it knows; on any other host two are enough, because there a module is often `host/name` (`gopkg.in/yaml.v3`, `go.uber.org/zap`) and borgo cannot tell an owner from a module without asking the network. A self-hosted forge is not in the list.
- **The kinds bun compiles are a list too**, read from bun 1.5's loaders and probed with a build. A loader a later bun adds is not refused until the list has it.
- **A copy of `tailwind.ts` is not borgo's.** The set of functions it made belongs to the module instance; an app that loaded two copies of borgo would have its `tailwind()` refused by the other copy's build. One borgo an app is the supported layout.
- **Key order in the lock is not held.** A lock whose keys were reordered by a merge reads as the same lock; only what a parser and a reader would take differently is refused.
- **The lock is not read before `packages.ts` is imported.** The review suggests reading the lock's bytes in CI before any package code runs. Left out: code that runs in the build's process can rewrite the checker as well as the file, so the earlier read moves the line without closing it; the protection for CI is a clean checkout and `git diff --exit-code packages.lock.json` after the build, which the guide now says.
- **`//go:linkname` and other ways to forge a caller were not compiled against.** The owner of a registration is read from the stack; a dependency that gives its function a symbol in the app's package with a linker directive was judged plausible by the review and is not tested here. It needs `unsafe`-grade source in a dependency, which the threat model already places outside what a declaration check can hold.
- **borgo's own `tailwind` declares no root.** It names no file of its own, so none is required; and a root is pinned in the lock as a path from the app, which for borgo is wherever borgo is installed - `create-borgo` and `borgo upgrade` write that package's lock as a fixed text before anything is installed, and a root would make the first build of every new Tailwind app a refusal.
- **The root in the lock is a path from the app, links followed.** With an installer that keeps packages in a store whose folder names carry the version (pnpm, bun's isolated installs), the path changes with every update of the package, and `borgo packages accept` is asked for each time. That is noise bought for the guarantee that a package which moves is seen. Writing the store's segment without its version (`.pnpm/kit@*/node_modules/kit`) was weighed and left out: a store holds two versions of one package side by side, and the two folders would read as one line of the lock - the one thing the line is there to tell apart. The noise is at `accept` only: the server's start is not held to the path.
- **A root that names another installed package's folder is shown, not refused.** `rootPackage` in the lock says which package is there; nothing in the build can say whether the record came from it.
- **A declared kind is a suffix, not a parser's verdict.** A plugin that declared `.svelte` is handed `x.svelte` of any package, a dependency's included: that is the feature, and it is why the kinds are in the lock. What its `setup` does with the file is code of the package.

- **The grammar of a package's migrations is not the database's parser.** It is a tokenizer and five forms written for this purpose, and what it takes is sent as its own tokens, a statement at a time. Sending a statement at a time makes a disagreement an error on Postgres; on SQLite a driver may run every statement of a text it is handed, so there the grammar's own cut is the whole barrier - which is why the grammar has no token that could carry a semicolon but a string and a quoted name, both read alike by the two databases. A package's Go code holding `*sql.DB` is not read at all.
- **The list of callable functions is a list of names.** A database where one of those names was redefined in a schema ahead of `pg_catalog` on the search path, or an app that registered a function of that name on its SQLite connection, calls that definition; a package's file cannot create one.
- **A package may take any name that begins with its prefix that is free.** `analytics_` is the package's whole namespace, on both databases, for what it creates. A table of the app's that begins with a mounted package's prefix is not the package's - its files alter and drop only what they created (the fifth review, P-2) - but nothing tells the app that a package's later file will want a name the app has since taken: that `CREATE` fails when it runs. The prefixes of two packages are held apart (E9052, E9072).
- **The tables in the lock are the ones the files create or rename one to.** A file that renames or drops a table it created earlier leaves the old name in the list: the list is every name a table of the package's has had, in order, not the schema that results.
- **A root is refused by a list of folders, not accepted by a rule** (G-6). A package whose root is a folder of the app that borgo has no name for - `src`, `utils`, a Go package's folder, a dot-folder - is taken, and its bundler plugin is then handed that folder's modules. The lock shows the root (`"root": "src"`, and no `rootPackage` unless a `package.json` is there), which is the protection there is; the guide says so where it lists the refusals and where it says what a plugin is handed. Asking for a `package.json` at a root inside the app's tree would close it and would also refuse a package kept as a plain folder of the app; that is the owner's call.
- **A schedule that is computed is not in the lock** (the fifth review). `go.cronSpecs` holds the schedule of each of a package's scheduled jobs as its call of `m.Cron` writes it, so an update that moves a nightly job to every minute is a difference. A schedule that is not a constant - read from an option the app hands the package - is written as `(computed in Go)`, with a note from the build: the lock then says that nobody holds it, and a change of it shows no difference.
- **A setting's default, a collection's folder and its address are pinned; what code computes is not.** A collection whose `url` is a function reads `"computedUrl": true`: the lock says that the package decides the addresses, not which. A collection's schema, its `exclude`, `sort`, `link` and `code` are not there either.
- **The notes in the lock are a hash, and the build's alone.** The lock says that a package's notes changed, not what they say: the words are in the diff of the app's `AGENTS.md`, which exists only in an app that has that file. The hash is no part of what the server checks as it starts: that is the record, and the notes are a file the build reads.
- **A root's case is the disk's** (the fifth review). The comparison folds case on Windows alone. On a volume of another system that does not tell `Pages` from `pages` - macOS by default - the list of the app's folders holds because both sides are compared as `realpath` answers, which is the spelling on the disk whatever was asked for, and because a folder of the list that exists is compared by that spelling too. A test shows it on any such volume with the fold switched off. A `realpath` that fails falls back to the path as it was said; a root is a folder that is there, so that is a folder the process cannot read.

## What is left to other blocks

- **`"use client"` in `node_modules`** (compiled client components of a published package) belongs to the server-components engine. The seam is in `packages/borgo/src/build.ts`: `packagePageKey`/`registerPackagePages` name a package's files to the build, and `appTranspile` is where a package's page is compiled as source today.
- **An `adapter` field** (deployment targets) is not part of the record; `definePackage` refuses it by name.

## Decisions an owner may revisit

- Go mounts are under `/api` only; pages are mounted in TypeScript. One package name spans both halves, but the two mounts are separate lines in two files.
- `layout: "app"` is the default.
- Head tags are static per boot: no per-request head from a package.
- The acceptance is a generated lock rather than a call in `packages.ts`; an app in CI must commit `packages.lock.json`.
- Every app layout above a mount counts, whether or not it exports a guard; an app with all its pages under `pages/[lang]/` mounts packages with `under: ""`.
- A package's metas must carry its name; a package cannot write `og:` or verification metas at all.
- A bundler plugin of a package is never shown the app's own `.ts`/`.tsx`/`.css` modules, nor any file that is neither the app's own nor its own package's. (A record whose root is a folder of the app's that borgo has no name for is the exception, and is in the stated limits.)
- In the repository before the 2.0 release commit, the tree counts as `2.0.0` for package ranges.

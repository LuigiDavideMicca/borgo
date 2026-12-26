# What `borgo upgrade` does for 2.0

One row per break of 2.0, for the `borgo upgrade` command to be written from: how the old form is found in an app, and what the command does about it — the rewrite, where it is mechanical, or the line it prints for a person, by file and line. [Upgrading](../upgrading.md#20) is the same list said to people; a break that is in one and not in the other is a bug.

The command is `packages/borgo/src/upgrade.ts`, and each row below is one file of `packages/borgo/src/upgrade/steps/`, named in the last section. A later block that breaks something adds a row here, a paragraph to Upgrading, and a step file: `export default` a `Step` - `{ id, from, to, title, docs, detect(app), apply?(app, findings), commands?(findings) }`. `detect` returns findings, each `{ file, line, message, manual }`; `apply` is handed the ones that are not manual, all at once, and must be safe to run on its own result. Every `detect` runs before any `apply`, on the tree as it was found.

## Tightened defaults and conventions

| Break | Detection | Rewrite | Left for a person |
|---|---|---|---|
| An app that uses sessions refuses a production boot without `SESSION_SECRET` | After `borgogen` has run, `api/borgo.gen.go` contains `UsesSessions(`; and none of `.env`, `.env.production`, the compose file, `fly.toml` or the unit `borgo deploy init` wrote names `SESSION_SECRET` | None: a key is not something a command writes into a deployment. In a scaffold with no `.env` at all, offer to write one with a fresh key, as `create-borgo` does | "This app uses sessions (*the place `UsesSessions` names*): set `SESSION_SECRET` (`openssl rand -base64 48`) wherever it is deployed, or the boot refuses." Also: any `_test.go` that calls `borgo.ServeContext` or `borgo.CheckEnv` without a `t.Setenv("SESSION_SECRET"`, by file and line |
| The CSRF check is on under `borgo dev` | (a) a `.tsx` under `pages/`, `islands/` or `lib/` with a `<form` whose `method` is `post` (any case) and no `<CsrfField` between it and its `</form>`; (b) a call `fetch(` whose first argument is a string or template starting `/api` and whose options name a `method` other than `GET`/`HEAD`; (c) `BORGO_CSRF=1` in a script of `package.json` or a `.env*` file | (a) insert `<CsrfField />` as the first child of the form and add the import from `borgo-framework`; (b) rename `fetch` to `apiFetch` and add the import; (c) remove the assignment | A `<form>` built by a component of the app's own (the tag is not in the file that sets `method`), a `fetch` whose address or method is computed, and any shell or test script that posts to the dev server with a cookie jar: listed by file and line |
| `borgo.WriteJSON` is removed | A selector `X.WriteJSON` in any `.go` file of the app's module, where `X` is the name the file imports `github.com/LuigiDavideMicca/borgo` under (what `borgogen`'s `refuseRemoved` finds, syntax only) | Rename the selector to `X.JSON`; arguments unchanged. `gofmt` the file | Nothing: the bridge read both names alike, so `.borgo/api-types.d.ts` does not change |
| Tailwind is decided by the first import of `style.css`; `--tailwind` does nothing | (a) `--tailwind` in a script of `package.json`, a `Dockerfile`, a CI file or a unit; (b) `style.scss` and a `style.css` that imports `tailwindcss` both in the app root; (c) a `style.css` with no `style.scss` beside it whose first import is not `tailwindcss` (the test is `importsTailwind` in `packages/borgo/src/build.ts`) | (a) remove the flag from `package.json` scripts. (c) when the file has `@import "tailwindcss"` further down: move that line above the other imports. (b) when every script of `package.json` that runs `borgo dev`, `build`, `start` or `export` had `--tailwind` before step (a): the app is Tailwind's, and `style.scss` is set aside as `style.scss.borgo-1x` - renamed, never deleted, and never over a name that is taken | (a) the flag in files other than `package.json`, by file and line. (b) with no script that had the flag, or with some that had it and some that did not: which of the two stylesheets to keep. (c) with no Tailwind import anywhere in the file: add the import, or rename to `style.scss` |

## Routes

| Break | Detection | Rewrite | Left for a person |
|---|---|---|---|
| A folder of `pages/` whose whole name is in parentheses is a route group, no segment of the address | A directory under `pages/` matching `^\([^()]+\)$` that holds, at any depth, a `.tsx` whose basename does not start with `_` (`routeGroups` in `packages/borgo/src/router.ts`). The places that name the old address: `groupAddressRefs` in `packages/borgo/src/build.ts`, which is what stops the build | Ask once per folder which meaning is wanted. *Group*: in every string `groupAddressRefs` finds, drop the folder's segment (its `write` field). *Segment, as 1.x*: rename the folder to the name without parentheses (`git mv`), rewrite the same strings to the new address, and append `{ from: "/(name)/[...rest]", to: "/name/[...rest]", status: 308 }` to `redirects.ts`, creating the file from the template when there is none | Addresses put together at run time (`"/" + section + "/cart"`), links in content files and in the database, and links from other sites: listed as "not read". When the rename lands on a folder that exists, or the group makes two files one address: both files, for a person to choose |
| A folder of `pages/` whose name starts with `@` is a slot of the layout beside it, no segment of the address | A directory under `pages/` whose name starts with `@` and that holds a `.tsx` at any depth (`checkSlots` in `packages/borgo/src/doctor.ts`; `planSlots` in `packages/borgo/src/build.ts` is what stops the build) | Ask once per folder which meaning is wanted. *Slot*: nothing to rewrite. *Segment, as 1.x*: rename the folder to the name without the `@` (`git mv`), rewrite the string literals that name `/@name/…` to the new address, and append `{ from: "/@name/[...rest]", to: "/name/[...rest]", status: 308 }` to `redirects.ts` | An address that must stay `/@name` (profiles): the move to `pages/[handle].tsx` changes the page's params and is the app's to write; addresses put together at run time |
| `guard` is a reserved export of a page and of a layout: run before the route's loaders and actions, and taken out of the browser's bundle | A `.tsx` under `pages/` matching `export (const|let|var|function|async function) guard` or `export { … guard … }`, comments stripped (`GUARD_EXPORT` in `packages/borgo/src/doctor.ts`, what `borgo doctor` lists) | None by default: the export may be meant as a guard. With `--rename-guard`, rename the export and its uses in the same file to `guardOf` | Every file found, by file and line, with the question "is this a guard?"; and every import of `guard` from a file of `pages/` in another file, which the rename breaks |

## Typed bridge

| Break | Detection rule | Rewrite, or manual step |
| --- | --- | --- |
| `ApiError` has a public `route: string` | a class that `extends ApiError` and declares a member named `route` (`tsc`: `TS2416` on the member) | manual: rename the subclass's member; listed with file and line |
| A route typed `unknown` in 1.7 has a type in 2.0 (stored encoder, cross-package method, writer held in a struct, `any(v)`) | after regenerating: an `as <Type>` applied to the result of an `api("…")` call whose `ApiRoutes` entry changed from `response: unknown` between the committed and the regenerated `api-types.d.ts` (`tsc`: `TS2352` at the cast) | manual: delete the cast or correct the hand-written type; listed with file, line, the route and its new response type |
| `.borgo/api-types.d.ts` gains `errors` per route | the committed file differs from what `go tool borgogen` writes | rewrite: run borgogen, leave the file staged for the commit |
| `borgogen: note:` lines on standard error | a script in `package.json` or a CI workflow that greps borgogen's output for `borgogen:` | manual: match `borgogen: warning:` or the exit code; listed with file and line |
| `borgo.Handle(pattern, borgo.Limit(n, d, nil)(h))` with constant `n` and `d` leaves `h` untyped (not a break: an offered rewrite) | a `borgo.Handle` call whose handler is `borgo.Limit(<int literal>, <constant duration>, nil)(<identifier>)` with `<identifier>` a function of `api` | rewrite on confirmation: delete the call, put `//borgo:route <pattern> limit=<n>/<d>` on the function; a `Limit` with a key function or kept in a variable shared by two routes is left, listed with file and line |

## Removed flags, floors and data

| Break | Detection | Rewrite | Left for a person |
|---|---|---|---|
| `borgo start --front-only` is removed | `--front-only` in a script of `package.json`, a `Dockerfile`, a compose file, a CI workflow, a unit or a shell script | Remove the flag from `package.json` scripts | The flag in any other file, by file and line |
| The compose file borgo writes publishes the app on `127.0.0.1` alone (`deploy init compose`, the `base`, `full` and `minimal` templates) | A compose file of the app (`(docker-)compose*.y(a)ml`, at any depth) with an entry of a `ports:` list, block or inline, of the shape `host:container` with no address before it | None: the file is the app's, and who reaches its port is not the upgrade's to change | Each such line, pending until `--confirm 2.0/compose-port`: `127.0.0.1:` before it with a proxy on the same machine, left as it is with none |
| The React floor is 19.3.1 | `react` or `react-dom` in `package.json` with a range whose lowest version is below it | Rewrite the range to `^19.3.1`; print `bun install` | A range with no version in it (a tag, a URL); `babel-preset-solid` with no `overrides.parse5` |
| The `borgo_jobs` table gains a column | A Go file of the app imports `…/borgo/jobs` | None: a migration is the app's to write and to run | The statement, until a `.sql` or `.go` file of the app has `add column history` or `jobs.SchemaUpgrade`; after that, a reminder to run it before the deploy, closed with `--confirm 2.0/jobs-history` |
| The manifests name 2.0 | `borgo-framework` in `package.json` and the `require` of the Go module in `go.mod`, below the target | Rewrite both; print `bun install`, `go mod tidy`, `bun run typecheck`, `bun run build` | Nothing |
| `AGENTS.md` carries the block of the version | The text between the two markers differs from this version's | Replace it, in the file's own line endings | Markers that are missing one of the pair, doubled or out of order. An app with no `AGENTS.md` is left without one |

## What the command does differently from the rows above, and why

- **`borgo.WriteJSON`: the file is not passed through `gofmt`.** The rename replaces the bytes of the identifier, at the offset the Go parser gives, so the file keeps its line endings and its formatting; `JSON` is shorter than `WriteJSON` and nothing gofmt aligns can follow a call's name on its line.
- **The CSRF rewrites (a) and (b) are not made.** Inserting `<CsrfField />` and renaming `fetch` to `apiFetch` need a TSX parser, and the package has none it can rely on at run time. Both are found by pattern and listed by file and line; only (c), `BORGO_CSRF=1`, is rewritten.
- **`SESSION_SECRET`: no `.env` is offered.** The command asks nothing. Where the app uses sessions is read from the Go files when `api/borgo.gen.go` does not say yet - an app that 2.0 has not built.
- **The stylesheet, a case the table did not have**: the scripts pass `--tailwind`, `style.scss` exists, and `style.css` imports Tailwind but not first. 1.x compiled `style.css`; 2.0 would compile `style.scss` and ignore the other without a word. The command moves the import and sets `style.scss` aside, as in (b).
- **The routes: nothing is rewritten, and nothing is asked.** The table has the command ask, once per folder, which meaning is wanted, and rename the folder or the export on the answer. The command asks nothing, and a rename of a folder of `pages/` or of an export moves addresses and imports a pattern cannot follow. The three steps - `2.0/route-groups`, `2.0/slots`, `2.0/guard-export` in `2.0-87-routes.ts` - list every folder and every file, by file and line: the addresses the build would stop on (`groupAddressRefs`, the same finder; two files a group makes one address; a slot beside no layout) as manual findings that go when the file is mended, and the question itself - is this a group, a slot, a guard? - as a finding that stays until `--confirm <step>`. There is no `--rename-guard`.

## The step files

| Step id | File |
|---|---|
| `2.0/write-json` | `2.0-10-write-json.ts`, with `go-facts.go.txt`, the Go helper it builds |
| `2.0/tailwind-flag` | `2.0-20-tailwind-flag.ts` |
| `2.0/stylesheet` | `2.0-30-stylesheet.ts` |
| `2.0/front-only` | `2.0-40-front-only.ts` |
| `2.0/compose-port` | `2.0-45-compose-port.ts`: each published port with no address of a compose file, by line; writes nothing, closed with `--confirm` |
| `2.0/csrf-dev` | `2.0-50-csrf-dev.ts` |
| `2.0/session-secret` | `2.0-60-session-secret.ts` |
| `2.0/react-floor` | `2.0-70-react-floor.ts` |
| `2.0/jobs-history` | `2.0-80-jobs-history.ts` |
| `2.0/typed-bridge` | `2.0-85-typed-bridge.ts`: the subclass of `ApiError` that declares `route`, types a 1.x borgogen wrote (the command to run is in the finding: the upgrade runs no generator), and a `grep` for `borgogen:` in a script or a workflow. The cast on a route that is no longer `unknown` and the offered `borgo.Limit` rewrite are not detected: the first needs two generations of the types to compare, the second is not a break |
| `2.0/route-groups`, `2.0/slots`, `2.0/guard-export` | `2.0-87-routes.ts`: three steps from one file, each closed with its own `--confirm` |
| `2.0/font-conversion` | `2.0-92-font-conversion.ts`: each `.ttf`, `.otf` and `.woff` of `fonts.ts`, by line; writes nothing, closed with `--confirm` |
| `2.0/images-gif` | `2.0-93-images-gif.ts`: each `.gif` of `images/`; writes nothing, closed with `--confirm` |
| `agents-block` | `80-agents-block.ts` (every upgrade) |
| `versions` | `90-versions.ts` (every upgrade) |

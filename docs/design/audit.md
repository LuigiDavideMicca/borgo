# Design note: `borgo audit` and `borgo openapi diff`

Status: **built**, for 2.0, both provisional (`packages/borgo/src/audit.ts`, `packages/borgo/src/openapi-diff.ts`; documented in [security](../security.md#borgo-audit) and [the typed bridge](../typed-bridge.md#comparing-two-documents-borgo-openapi-diff)). It covers two lines of the 2.0 plan: "`borgo audit`: vulnerable dependencies, insecure configuration, exposed secrets, a wide CSP, remote images, unsupported versions" and "API contracts: a comparison between two OpenAPI documents that reports the breaks".

## Part one: `borgo audit`

### What it is, and what it is not

A linter for the mistakes borgo knows by name. It reads the app's files and says, for each known mistake it finds, where it is and what to write in its place. It is not a scanner: it runs no code of the app, opens no connection, and knows nothing of a vulnerability nobody has written a rule for. A clean run says "none of the mistakes on the list", and the docs carry the list of what is not on it.

### The line between doctor and audit

`borgo doctor` answers **will it run**: this machine's bun, go, ports, disk, installed dependencies, generated types. Every one of its checks is about the place the command is run in.

`borgo audit` answers **is it safe to expose**: what the app declares, commits and ships. Every one of its checks reads a file that travels with the app, and none asks the machine anything.

Where the two touch, the split is by what is read:

| Subject | doctor | audit |
| --- | --- | --- |
| bun, go | the ones on this machine's `PATH`, by running them | the floors the app declares and the images it ships on: `engines.bun`, the `go` line of `go.mod`, `FROM` of the Dockerfile |
| react, borgo | what is installed in `node_modules` | the ranges `package.json` asks for, and the two halves of borgo named by `package.json` and `go.mod` |
| `SESSION_SECRET` | nothing | a value written in a file that is short or a placeholder. An absent one is the boot's own refusal ([BORGO_E2001](../errors.md#borgo_e2001)) and is not said twice |
| packages | a range this borgo is outside of | the origins a package adds to the policy, from the lock |

Audit imports doctor's `parseVersion`, `versionAtLeast` and `declaredFloor`, and the floors themselves (`FLOORS`, exported from `doctor.ts` for this): there is one copy of each number.

### What is read

Everything is a file under the app's root, read as text, through an injectable `AuditEnv` as doctor's checks read through `DoctorEnv`:

- **The environment a production server is started from**, as far as files say it: `.env`, `.env.production`, `.env.local`, `.env.production.local`, the `environment:` of the compose file's services, and a file named with `--env <file>` (an environment file kept outside the tree). The process environment of whoever runs the command is **not** read: a CI job's environment is not the server's, and the same tree must give the same report.
- `docker-compose.yml` / `compose.yaml` (parsed with `Bun.YAML`, as `deploy-compose.ts` does), `Dockerfile`, `package.json`, `go.mod`, `packages.lock.json`.
- **What the last build wrote**: `.borgo/images.json` (the resolved `runtime.remote`) and `public/assets/` (the client bundle). `images.ts` is code, and audit runs none: without a build the group says "not checked", it does not guess from the source text.
- **git**, in one's own project only, for two questions: which files are tracked (`git ls-files`), and whether an environment file is ignored (`git check-ignore`). Both are local, and both are started the way the next section says.

### What audit executes: two modes

**The threat model, and why it changed.** Audit is written for one's own app, and "look at a project before running it" is the obvious second use of a command with this name. Two reviews showed what serving both uses with one code path costs: git reading the folder's config and opening the files it names (on Windows a path on a share is a sign-in to a host the folder chose), the tools of `--deps` reading the folder's registry settings, bun itself loading the folder's `bunfig.toml` and `.env` before borgo starts. The second version answered each with a recogniser - a reader of `.npmrc`, of `bunfig.toml`, of `.env` as bun reads it, of git's config - that decided whether the folder was steering a tool. The second review found twelve spellings the readers missed. **Recognising hostile spellings is a race lost one spelling at a time**, so the design is now two modes with nothing between them, and the recognisers are deleted:

| | own project (`trust: "own"`) | untrusted folder (`trust: "untrusted"`) |
| --- | --- | --- |
| decided by | no path, or a path that as text is cwd or an ancestor of cwd | any other path, with no link at a name it adds |
| trust | as `bun` and `git` run there: whole | none |
| child processes | git, hardened; with `--deps`, `bun audit`, `govulncheck`, `go env` | none, whatever the flags |
| paths | `inside()`: no absolute path; a link is followed only when it stays inside | `inside()`: no absolute path; no link followed, nothing but the root resolved |
| `--deps` | the developer's own configuration and environment, two settings of go pinned, and the report says who was asked | not started: not checked, exit 1 |
| `borgo-audit.json` | applied | counted, not applied |
| `--accept` | writes | refused (`BORGO_E5003`) |

The value is decided once, in `typedRoot(cwd, given)` (`child-env.ts`), and given to `realAuditEnv(root, { trust })`; nothing later asks where the command was started.

**The typed path is text.** The third review found the one place the design still trusted the folder: the path the user types. `borgo audit repo/apps/web` with `web` a junction read another folder (or a share) as the audited one, and `borgo audit pr/app` with `app` a junction back to the caller's folder was taken as the caller's own project - git and `bun audit` started, and a clean verdict came back for a folder that was not the one named. Both came from deciding by `realpath`. The rule now: no path is cwd, own. A given path is normalised against cwd as text; if that text is cwd or an ancestor of cwd it is own (those names are the user's own way to where they stand, links of theirs included, and none is walked). Every other given path is untrusted, and each name it adds below the last folder it shares with cwd is read with `lstat` and, on Windows, `readlink` - calls on the name itself - before anything else: a link is refused with `BORGO_E5005`, naming the component. **What is still resolved, and why:** in the untrusted mode, nothing - the root is the approved text, and `inside()` walks below it by name. In the own mode, the root and a link met inside it are resolved (`realpathSync`), to tell a link that stays inside the project from one that leaves: the project is trusted, and the question is only what to read. `gitWorkTree`, own mode only, resolves a `gitdir:` that is not a share. Not defended: a folder that changes between the walk and a read (a name swapped for a link by a process running at the same time).

**Started above the audited folder.** bun reads `bunfig.toml` and `.env` of the folder a command is started in, and of no folder above it (checked on 1.5.0: a preload in the parent does not run from a sub-folder). So `cd their-repo && borgo audit apps/web` has run their-repo's preload before borgo's first line, and no rule of audit's can undo it. When the audited root is below cwd and cwd holds a `bunfig.toml`, a `.env*` or a `package.json`, the report says so, names the preload, and the line is `asked` - exit 1 - unless `--trust-cwd`. Fail closed: this is the hostile monorepo. For the same reason, in the own mode started below the root, the preload that "already ran" is the one of the folder the command was started in, not the root's.

**The walk's one rule (fourth review).** The walk that replaced git had four cheap ways to end on `ok: true` over unread tokens: a NUL in a comment made a file "binary", a name `pathRefused` refuses (`con.yaml`, `src/aux/`) was passed over though the system had listed it, `dist/` and `build/` were left out by name, and a folder that could not be listed, a file that could not be opened, a FIFO or a root that yielded no file were all silent. Each was a separate `continue`. Now there is one sink - `skip(path, reason, asked = true)` in `realAuditEnv` - and every "not read" of the walk and of the reader goes through it: counted, named with its reason, in `notRead` of the JSON (every one: a cap there was a place to park a file past it) and one line a reason in the text - folders each by path, files counted - and `asked` unless the caller says otherwise. Two callers do: `node_modules` and the VCS folders, and `binaryKind()`, a closed list (png, jpeg, gif, webp, pdf, zip, gzip, woff, woff2, ico, wasm, sqlite, ELF, PE, Mach-O) that needs the ending of the name **and** the first bytes to agree - the first bytes alone would be a way out, since `GIF89a=1` is a line of a shell script and of an environment file. Everything else is read whole up to 8 MiB as bytes (the shapes are ASCII; UTF-16 is decoded first), and over that is `asked`. `pathRefused` is for text a file of the folder wrote; a name `readdir` or git listed goes through `listedRefused` (absolute, a drive, `..`, and on Windows a colon) and is opened by its `\\?\` path, so a device's name is a file's. A run from outside that opened no file is `asked`. Rejected: reading `node_modules` (the bounds would be spent there on every run, and it is what `--deps` is for); skipping by first bytes alone; a streamed scan past 8 MiB (a second reader to keep right for a file that is said and fails the run anyway).

**The first bytes never decide alone (fifth review).** One step after the read the same hole was open: `utf16Kind` took `FF FE` or `FE FF`, or zeros in every other place of the first 512 bytes, as proof of UTF-16, and the file was then searched in that reading only - a mark and a newline in front of an ordinary script gave `ok: true` over its tokens, while bun loaded the same `.env.production`. `readings(bytes)` now gives every search the bytes as they are, always, and for a file with a mark or one NUL anywhere three more: UTF-16 little-endian, big-endian (which is also little-endian text with one byte in front) and the bytes without mark and NULs. Findings are told apart by kind and by the printable text of their line, so a token is reported once. A reader that needs one text (`decodeChecked`, behind `readFile`) takes UTF-16 only when no three bytes of plain ASCII stand in a row anywhere in the file; otherwise it hands on every reading, one after the other - a line reader and the search of what is served meet whatever any of them holds, a JSON or YAML parser fails - and the file is named and `asked` (not under `public/`, where a binary is no fault). UTF-16 text with CJK characters beside ASCII can have three such bytes and is then `asked` too: strict, and the fix is to save it as UTF-8. Rejected: a share of NULs over windows of the file - any threshold is one more first-bytes rule. A parser's `catch` no longer reads as "absent": a compose file that does not parse is `asked` and named (an empty one parses, and says nothing), and so are `packages.lock.json` and `.borgo/images.json`.

**No shape can hold a run (fifth review).** The Twilio rule written as one pattern with two open runs was cubic on a line of SIDs. The SID is now the shape and the token is looked for in the 300 characters that follow on its line and the next (`Around.after`). `audit-readings.test.ts` times every shape, alone and through the search itself, on a megabyte of each hostile line - its own prefix repeated, each character class - against a budget of 250 ms a shape, so a pattern of that kind fails the tests before it ships; and `tokenShape` looks at the run's clock between shapes and every 64 candidates, ending as `asked` "ran out of time in <file>". A single `exec` cannot be interrupted: the timing test is what stands between a bad pattern and a hung run.

**Own only by the exact text (fourth review).** `typedRoot` compared with `path.relative`, which folds case on Windows: on a folder that tells case apart (a WSL mount, a directory with the case-sensitive flag) `..\APP` beside `app` is another folder, and it was trusted. The comparison is now of the two texts after `resolve`; a path equal only when folded is untrusted and the report says "to audit your own project run borgo audit inside it" (`caseOnly`).

**The folder started in, wherever it is (fourth review).** The line of the third review fired only when the folder started in was above the audited one. bun loads the `bunfig.toml` and `.env` of the folder it is started in whatever is audited from there, so the line is now written for every run from outside whose starting folder holds one of bun's files, and the text of such a run does not say "nothing started".

**From outside, without git.** The checks of tracked files were named as not done, and a folder whose only faults were theirs exited 0. They need no git: `git.present()` is a walk of the folder - no link followed, 20,000 files, 40 levels; what it leaves out is in the paragraph above - and `secretChecks` reads that list in place of git's, with findings worded "present in the folder; whether git tracks it was not checked". Hitting a bound is `asked`. `secrets/env-present` and `secrets/file-present` (medium) stand in for the two checks whose point was the history. A regular file with `nlink > 1` is not read from outside and is `asked`: a hard link is another file's content under this folder's name. "My folder, a colleague's branch" is the first mode and trusted: the advice is to audit from outside what one does not trust.

**The untrusted mode is checked by reading, and by a test that fails on a counter-example.** `realAuditEnv` takes its disk calls as a layer (`FsLayer`). The tests of the mode (`audit-modes.test.ts`) run every hostile fixture of both reviews with a layer that fails on any path outside the folder and on any name resolved but the root, and with `Bun.spawn` and `Bun.spawnSync` replaced by functions that fail: no child and no outside path, for every fixture. The rules:

- `git.tracked` and `git.ignored` answer null with the reason; `which` and `exec` answer null before `Bun.which` or `Bun.spawnSync` is reached; `gitWorkTree` is not called, so `.git` is never opened.
- `inside(path)` is the one way to a file and has no branch for an absolute path, in either mode. `pathRefused(path)` (`child-env.ts`) refuses by the text - empty, a NUL, absolute, two leading slashes, a drive letter, a colon in a name, a device name of Windows, a `..` - **before any call on the disk**: the second review's N2 was a `realpathSync` on a share made before the refusal. What is left is walked a name at a time: `lstat`, and on Windows `readlink`, which read the name itself. A link or junction is refused without being resolved. (Resolving a name asks the place it leads to; only the root, which the user typed, is resolved.)
- `--env` is read by `readUserFile`, a different function with a different name: the user's path may be anywhere, and no string from the folder reaches it.
- The acceptance file is parsed, matched against the findings, and only counted.
- No variable of the caller is read for the folder: audit.ts does not read `process.env` at all.

**The own mode trusts, and says so.** One module holds what is started, `child-env.ts`: `gitWorkTree` (is this a repository audit will start git in), `hardenedGit` (the one way audit starts git), `gitEnv` (git's environment: a list of names from the caller's, with `HOME` and `USERPROFILE` from `os.userInfo()` - the system's record - and no `GIT_*` or `XDG_CONFIG_HOME` ever), `programOutside` (a program found on a `PATH` without the folder). Deleted with the recognisers: `allowedEnv`, `withoutAppEnv`, `dotenvValues` and the comparison "did this value come from the app's `.env`" - a `.env` parsed otherwise than bun parses it was the same lost race. `deploy push` is as on the release branch: it runs in the developer's own repository and trusts it, and this branch's partial filter of its git's environment is reverted - half a defence that reads as a whole one is worse than none.

The hardening of git is kept because it is cheap and harmless, not because it is a wall: the repository's config can still name files for git to open (`core.excludesFile`, `include.path`), which is what trusting the folder means.

What was checked about git, for the two subcommands used (git 2.54; `git help config`, `ls-files`, `check-ignore`):

| Setting | Can it start a program for `ls-files` / `check-ignore`? | What audit does |
| --- | --- | --- |
| `core.fsmonitor` | yes: the hook runs when the index is read (a test runs it for real) | `-c core.fsmonitor=false` |
| an alias named `ls-files` | no: git ignores an alias that hides a command of its own | nothing needed; the test keeps one in the fixture |
| `core.pager`, `pager.<cmd>` | only with a terminal, and neither command pages by default | `--no-pager`, `core.pager=cat`, no terminal |
| `core.hooksPath`, hooks | no hook belongs to either command | `core.hooksPath=<null device>` all the same |
| `filter.*`, `diff.*.textconv`, `merge.*.driver` | no: neither command converts content | nothing |
| `core.sshCommand`, `core.gitProxy`, `credential.helper`, `core.askPass` | no: nothing is fetched | switched off all the same, with `protocol.allow=never` |
| `include.path`, `includeIf` | they add config, which the command line overrides for the keys above | nothing more |
| `trace2.*` | read from the system and global config only, never the repository's | `GIT_TRACE*` is not in the environment |
| a bare repository inside the folder, or the folder being one | git would read its `config` | `safe.bareRepository=explicit`, and git is not started where `gitWorkTree` finds `HEAD`, `objects` and `refs` |
| `.git` as a file with `gitdir:` elsewhere | git would read that place's `config` | refused unless inside the folder, or a work tree / submodule entry that names the folder back; one on a share is refused by its text, unasked |
| `GIT_CONFIG_COUNT`, `GIT_DIR`, `GIT_EXEC_PATH`, `GIT_SSH*`, `GIT_ASKPASS`, `GIT_EXTERNAL_DIFF`, `PAGER` | yes, from the caller's shell or the app's `.env` | none is passed: `gitEnv` is a list of names, and no `GIT_*` is on it |

`GIT_CONFIG_NOSYSTEM` and `GIT_CONFIG_GLOBAL` are left alone: the user's own global config is where `safe.directory` lives, and it is the user's - an fsmonitor they chose there is still switched off by the command line. A repository git takes as another user's is refused by git itself, hardened or not (exit 128, "dubious ownership"; tested with git's own `GIT_TEST_ASSUME_DIFFERENT_OWNER`, since a folder of another owner cannot be made without an administrator), and the run then says the tracked files were not read - it is never a clean answer. The repository's `core.worktree` and `core.excludesFile` are honoured: they change which names are listed and ignored - and git opens the files they name, wherever they are - and every name git lists is then read through `inside()`, which reads no absolute one.

For `--deps`: the tools are started with the developer's environment and the project's configuration, as typed by hand. Deleted: `registryRedirects` (the reader of `.npmrc`, `bunfig.toml` and `.env` that kept `bun audit` from a registry the folder named), `--deps-trust-config` (it had no meaning left: one mode trusts the configuration, the other starts nothing), and the pins of `GOPROXY`, `GOSUMDB`, `GOVULNDB`, `GOFLAGS`, `GOWORK`, `GOENV` - what audit no longer pretends to control it does not pin. Kept, `GO_SET`: `GOTOOLCHAIN=local`, because a `toolchain` line would otherwise download a go and run it, and `CGO_ENABLED=0`, because a C build has no place in an audit. In exchange the report names who was asked (`asked`): for go the list of vulnerabilities from govulncheck's own `config` message and the values of `go env GOPROXY GONOSUMDB GOPRIVATE GOFLAGS`; for bun, which reports no host, the lines of the project's `.npmrc` and `bunfig.toml` that mention a registry, verbatim less credentials, or the default. That is text shown to a person and decides nothing. Rejected: running `bun audit` in a temporary copy of `package.json` and `bun.lock` - it would send the names of a private registry's packages to the public one.

**What cannot be done from inside.** bun loads `bunfig.toml` (preload) and `.env` of the working directory before the first line of any script. On 1.5.0: `--no-env-file` stops the second only; `--config=<empty file>` with it stops both; a script started through its `#!/usr/bin/env bun` line, as `borgo` is, can carry neither. So the own mode trusts the folder, and a preload found there is reported (`config/bunfig-preload`), with "already ran" when the command was started at the root.

**What a run ends on.** `NotChecked.asked` marks what the run was told to do and could not: a file over the size its readers stop at (2 MiB; a padded file was a check switched off with exit 0), a tool of `--deps` that did not answer or was not started. Any such line makes `ok` false. The green last line is for a run with no finding, nothing accepted and nothing unchecked; otherwise the line counts them.

### The groups

Seven, the names `--only` and `--skip` take: `config`, `secrets`, `csp`, `images`, `versions`, `code`, `deps`. The checks, with their ids and severities, are the table of [the docs](../security.md#what-it-checks); the reasoning that is not obvious:

- **config.** Each rule is one variable with one dangerous value: `BORGO_DEV` on, `BORGO_CSRF` off, `SESSION_SECURE` off, a `BORGO_TRUSTED_PROXIES` that holds `0.0.0.0/0` or `::/0`. The compose check reads published ports: a service that is not the app (a database) published on every interface is high, the app's own port is low - with nothing in front of it that is the design, behind a proxy it is a way round the proxy.
- **secrets.** Three questions. *Did a server value reach the browser?* Every value of an environment file whose name is not `BORGO_PUBLIC_*` and that is long enough to be one (12 characters) is searched for in `public/assets/`, and so are the names of the secrets borgo itself reads. It is CI's sentinel check, run with the app's real values. *Is a secret committed?* Tracked files are held to `secretFileReason` and `sniffSecret` of `deploy-secrets.ts`, the same lists `borgo deploy push` refuses by. *Is one about to be?* An environment file git neither tracks nor ignores. Beyond the known shapes there is one rule by name: `NAME=value` in a tracked configuration file where the name says secret (`SECRET`, `TOKEN`, `PASSWORD`, `API_KEY`, `PRIVATE_KEY`) and the value is long, mixed, and not a placeholder or a reference. No file is judged by entropy alone.
- **csp.** The policy audited is the one the app would send: `BORGO_CSP` where a file sets it, read through `cspSetting` (the function the render service reads it with), and `CSP_DEFAULT` where none does - audited too, so that the default cannot drift past its own linter. Its `style-src 'unsafe-inline'` and `img-src data: blob:` are decisions [the security page](../security.md#content-security-policy) explains. A page's `csp` export is read as text and never run: the origins written out are listed, one in clear text is a finding, and an export with no source written in it is said under `notChecked`. Importing the page to evaluate it was rejected: it runs the app's code.
- **images.** `runtime.remote` as resolved: `http`, `*.` patterns, and hosts that are a private or loopback address or a name no public resolver answers. The front refuses a private address at fetch time whatever the pattern says, so these are medium: a pattern that cannot work, or one somebody expects to.
- **versions.** Only declarations, see the table above.
- **deps.** Audit has no vulnerability database and does not grow one. By default the group says `not checked: run with --deps`. With `--deps` it runs `bun audit --json` and `govulncheck -json ./...` where they are installed and folds what they answer into the report; a tool that is missing, fails or answers something unread is said, by name, under `notChecked`. Those tools talk to their registries on their own terms (package names and versions); audit itself sends nothing anywhere.

### A secret is never printed

No finding carries a value. A finding about a value shows the file, the line, the variable's name where it has one, and a mask: the class its length is in, and no character of the value (the first version showed two; a token's prefix is a guess's first step). `sniffSecret` already returns the kind and the line and never the bytes. A test puts known secrets in a fixture and searches every output - text, JSON, the acceptance file - for them and for their first eight characters.

### The report

Text in doctor's style; `--json` prints one object, version `1`:

```text
{
  version: 1,
  ok: boolean,                 // nothing at or above --fail-on that is not accepted, and nothing asked that was not done
  failOn: "high" | "medium" | "low",
  counts: { high, medium, low, info, accepted, acceptedBy: { high, medium, low, info }, notChecked },
  findings: Array<{
    id: string,                // "config/dev-switch": stable, the name --accept takes
    group: string,
    severity: "high" | "medium" | "low" | "info",
    file?: string, line?: number,
    message: string,
    fix: string,
    accepted?: { reason: string, date: string },
  }>,
  notChecked: Array<{ group: string, what: string, why: string, standing?: true, asked?: true }>,
  groups: { ran: string[], notRun: string[] },
  trust: "own" | "untrusted",
  asked: string[],             // --deps: who the tools asked
  acceptance?: { applied: false, wouldAccept: number },
}
```

Four severities: `high` (exposed now, or will be), `medium` (a protection off or weakened), `low` (worth a look), `info` (listed, never counted). Exit `0`; `1` when a finding that is not accepted is at or above `--fail-on` (default `high`) or a `notChecked` line is `asked`; `2` when the command could not run - the codes of `borgo openapi diff` and `borgo check`, so that CI can tell "unsafe" from "did not run" (the first version answered `1` for both).

**Finding ids are not `BORGO_E` codes.** A code names a refusal: something borgo would not do. A finding is an observation about the app, there are forty of them, and `--only`, `--accept` and a person read `csp/script-unsafe-inline` better than a number; `borgo upgrade` names its steps the same way (`2.0/session-secret`). The command's own refusals have codes: `BORGO_E5002` and `BORGO_E5003`.

### Accepting a finding

`borgo audit --accept <id>[@<file>] --reason "<text>"` writes `borgo-audit.json` in the app root, a file to commit, as `borgo upgrade --confirm` writes `borgo-upgrade.json` (and through the same `containedPath`, so nothing is written through a link):

```json
{ "version": 3, "accepted": { "config/compose-port-public@docker-compose.yml": { "reason": "no proxy: the front is the public port", "date": "2026-12-27", "salt": "<32 hex, random, this acceptance's own>", "count": 1, "pins": ["<16 hex>"] } } }
```

A finding with a file is accepted for that file only - `id@file`, never the id alone - so the acceptance of one place does not hide the next. And it is of what was found: each acceptance holds a pin per finding, `sha256(salt, id, file, evidence)` cut to 16 hex, where the evidence is text with no secret in it (the policy, the name, the image, the kind of token) and never a line number. A finding whose pin is not there is open again and says an acceptance was there. Where the evidence is a secret value, the pin takes one byte of `scrypt(value, salt)` and nothing else of it: enough to see 255 replaced secrets of 256, too little to confirm a guess - a committed file must not be an oracle for a short secret. Rejected: a full hash of the value (an offline oracle), and no binding to the value at all (a real key in place of an accepted test key would stay accepted). A reason is required. An accepted finding stays in the report, marked, and out of the exit code. `count` is required and is of every finding of the key, the ones a file holds past the five listed included (five accepted and a sixth added is a reopened acceptance); pins are matched one to one, and there are never more of them than the count - an entry with 256 pins would accept any secret. An entry with a field `--accept` does not write, or a date that is not text, is refused with the file. A key written twice in the JSON is read as `JSON.parse` reads it, the last one: the file is the developer's own and is applied in their own project only.

**One salt an acceptance, not one a file.** Version 2 of the file had a single salt at the top: two branches that each created the file got two salts, and after the merge one side's pins were all void. Version 3 gives each acceptance its own, so the only shared line is the version and a merge is "keep both entries". Version 2 is refused: no release carried it. The pin of `secrets/env-tracked` is of the file's content (its first MiB), which every clone holds anyway: accepting "this tracked env file holds no secret" does not accept the next line added to it.

### Token shapes, and where each comes from

| Kind | Pattern | What the vendor's page states | Page |
| --- | --- | --- | --- |
| AWS access key id | `AKIA` / `ASIA` + 16 upper-case alphanumerics | prefix stated; the length is the example's (the API says 16 to 128 word characters) | https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html |
| AWS secret access key | 30 or more base64 characters after a name `aws_secret_access_key` | no format is published: the example has 40; read only beside its name | https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html |
| Google API key | `AIza` + exactly 35 of `[0-9A-Za-z_-]` wherever it is written whole (an argument, an item of a list, a line by itself); `AIza` + 30 or more of another length only beside a name of a key or as what a name is set to. Not: the `apiKey` of a Firebase web configuration or the `current_key` of a google-services file (in a file that holds the rest of one), a Maps script, embed or static map address, reCAPTCHA | by the example only (39 characters); no rule is published. A browser key of Firebase or Maps is public by design; a key in a call to a Maps web service (geocode, places) or under a server's name is not | https://docs.cloud.google.com/docs/authentication/api-keys |
| GitHub tokens | `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` + 36; `github_pat_` + 82. Where the last six of the 36 are the CRC-32 of the first thirty in base 62, the finding says the checksum holds, and no placeholder rule applies to it; where they are not, it is reported as before unless it reads as a placeholder | prefixes stated; the lengths are not, and installation tokens (`ghs_`) are moving to a longer form that + 36 misses. The checksum is from GitHub's own account of the format (2021), written here from memory of it and **not checked against an issued token**: it can only add certainty to a finding, never remove one | https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github |
| GitLab tokens | `glpat-` (and `gldt-`, `glrt-`, `glcbt-`, `glptt-`, `glsoat-`) + 20 or more | prefixes stated; 20 stated for `glpat-` only. An instance may set its own prefix: not found then | https://docs.gitlab.com/security/tokens/ |
| Slack tokens | `xoxb-`, `xoxp-`, `xoxa-`, `xoxr-`, `xoxs-` | `xoxb-` and `xoxp-` stated; the other three are of retired kinds of app and are on no current page | https://docs.slack.dev/authentication/tokens/ |
| Slack webhook | `https://hooks.slack.com/services/T…/B…/…` | by the example | https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/ |
| Stripe live keys | `sk_live_`, `rk_live_` | prefixes stated; no length | https://docs.stripe.com/keys |
| Stripe webhook secret | `whsec_` + 24 or more | prefix stated; no length | https://docs.stripe.com/webhooks |
| npm token | `npm_` + 30 or more alphanumerics | prefix and alphabet (base62) stated; no length | https://blog.github.com/changelog/2021-09-23-npm-has-a-new-access-token-format/ |
| SendGrid key | `SG.` + 22 + `.` + 43 | three parts and 69 characters in all stated; the 22/43 split is the one that adds up to it | https://www.twilio.com/docs/verify/email |
| `sk-` API key | `sk-`, an optional short lower-case label or two, then 40 or more of `[A-Za-z0-9_-]` with digits and both cases. With the label `proj`, `ant`, `svcacct`, `admin` or `or`: anywhere. Without: where it is written whole (not after `.`, `/` or `#`, not the stem of a file's name) and either reads as random - at most two `-`/`_`, and the class of character (digit, lower, upper) changing at four of ten neighbours or more, where a name made of words changes at two - or has the name of a key before it on its line | no vendor publishes it: a shape seen in use, kept as a guess and named as one. The measure of randomness keeps the classes of a stylesheet, story ids and the names of locale files out without asking for a name beside a real key: a random value fails it about three times in a thousand | none |
| JSON web token | three base64url parts, the first two beginning `eyJ`; not one whose payload has an `exp` in the past or the role `anon` | stated (JWS compact serialization); an encrypted one, of five parts, is not found | https://www.rfc-editor.org/rfc/rfc7519.html , https://www.rfc-editor.org/rfc/rfc7515.html |
| Private key block | `-----BEGIN … PRIVATE KEY-----`, with no placeholder's word after it on its line | stated for `PRIVATE KEY` and `ENCRYPTED PRIVATE KEY`; the RSA, EC and OPENSSH labels are older conventions of OpenSSL and OpenSSH | https://www.rfc-editor.org/rfc/rfc7468.html |
| Database address with a password | `postgres://user:password@host` and the same for mysql, mariadb, mongodb(+srv), redis(s), amqp(s), mssql | the URI form of each driver; kept quiet when the password is a placeholder, a reference, shorter than 8 or equal to the user; and, to `localhost` or a loopback address, when the password is a developer's word or holds the user's name | not read again this time: libpq "Connection URIs", MongoDB "Connection strings" |
| Docker access token | `dckr_pat_` + 27 or more | not on Docker's page of access tokens: the prefix is the one its tokens are seen with, kept as a guess | none (https://docs.docker.com/security/access-tokens/ shows no token) |
| DigitalOcean token | `dop_v1_`, `doo_v1_`, `dor_v1_` + 40 or more alphanumerics | prefixes stated; no length or alphabet | https://www.digitalocean.com/blog/updated-api-tokens-new-management-features |
| age secret key | `AGE-SECRET-KEY-1` + 50 or more bech32 characters | stated: 32 bytes in Bech32 under that prefix (58 characters) | https://raw.githubusercontent.com/C2SP/C2SP/main/age.md |
| Telegram bot token | 6 to 10 digits, `:`, 30 to 45 of `[A-Za-z0-9_-]` with digits and both cases, in a file that speaks of Telegram or of a bot's token; in any file, 8 to 10 digits, `:AA` and 33 more | by the example only; the page states no length and no `AA` - that form is the one the tokens are seen in, a guess named as one | https://core.telegram.org/bots/api |
| Azure storage key | `AccountKey=` + 86 to 88 base64 characters | stated: the connection string's form, and a key of 512 bits | https://learn.microsoft.com/en-us/azure/storage/common/storage-configure-connection-string |
| Web address with a password | `https://user:password@host`, and `http://` | the URI form (userinfo); kept quiet exactly as the database address is - a placeholder, a reference (`$`, `{`, `<`, `%`), shorter than 8, equal to the user, a developer's word to a loopback address. A key alone before the `@` (a Sentry DSN) has no password and is none | https://www.rfc-editor.org/rfc/rfc3986.html (section 3.2.1), not read again this time |
| Twilio account SID with its auth token | `AC` + 32 lower-case hex, and a run of exactly 32 lower-case hex standing alone later on the same line or on the next | the SID alone is an account's name and is not reported; the pair is what signs in. Both lengths are the ones the two are seen with, **written from memory and not read on Twilio's pages**: a guess named as one | none read |
| Mailgun key | `key-` + exactly 32 lower-case hex, written whole (not after a letter, a digit, `-`, `_`, `.`, `/` or `#`) | the form of Mailgun's older private keys, **from memory, not read on Mailgun's pages**; its newer keys have no prefix and are not found | none read |

The pages were read on 27 December 2026. Where a page states a prefix and no length, the length here is a lower bound under the one the vendor's example has, so that a token of another length is still one; the rows with no page are guesses, and are said to be.

The first six of these with a prefix, and the key file names, are `deploy-secrets.ts`'s - one list for what `deploy push` refuses and what audit reports; the others are audit's own (`TOKEN_SHAPES`), so that a push is not refused on a shape that is wrong more often. Left out because they match too much: Stripe test keys, a bare 64-character hex string, a Twilio `SK` key, a Twilio auth token with no account SID within a line of it (a bare 32 hex is every MD5), a Cloudflare token. A named value is also read in a Dockerfile's `ENV NAME value`, the form with a space - one name and one value on the line, nothing after. A file named as a key by its extension is not one when `pemIsPublicOnly` says so of its bytes: every PEM block in it is whole and is a public key, a certificate or a certificate request, and the words `PRIVATE KEY` are nowhere in it; a file with no block (the binary form, an empty file, one cut short) stays what its name says. Every match of a shape in a file is tried (a first one that fails its rule does not hide the next), and in every shape a value that is written to stand for one is passed over: a run of eight `x`, `X`, `0`, `*`, `#`, `.` or `?`, a word of a placeholder, or one of the examples the vendors' pages print. On 188 ordinary lines of a repository - cache keys, digests, lockfiles, stylesheets, a README's placeholders - this gave 40 findings before these rules and none after; the price is in "What it does not find".

### Rejected

- **Reading the process environment.** It is what a server reads, and on a server it is the truth; but the report would change with the shell it is run from, and in CI it would audit CI. `--env <file>` is the explicit form.
- **Importing `images.ts`, `env.ts` or the pages.** `borgo routes` does; a security command that runs the tree it judges is a worse trade, and the build's records say the same things.
- **`SESSION_SECRET` missing as a finding.** No file can show it: the key is set on the host. The boot refuses, by its code.
- **TLS key file permissions.** borgo reads no key: TLS ends in the proxy in front ([front-http2-tls-split](front-http2-tls-split.md)). A key *committed* is found by the secrets group.
- **An entropy scan of the tree.** Every lockfile, hash and minified bundle is high-entropy; the false positives train people to ignore the command.
- **A vulnerability list of borgo's own**, or calling an advisory API directly: a second copy of what `bun audit` and `govulncheck` maintain, stale the day after a release.
- **`borgo doctor --security`.** Doctor's exit code gates "can I work here"; a missing `frame-ancestors` should not fail that.

The compose port check is written as one function over the parsed file, `publishedPorts(text)`, so that the reader of branch `2.0/compose-port` and this one can become one when both are merged; that branch was not present where this was built.

## Part two: `borgo openapi diff`

`borgo openapi diff <old> [<new>]` compares two OpenAPI 3.x documents - JSON or YAML, borgo's own or anybody's - and classifies each change for **a client written against the old one**. Without `<new>`, the new document is the app's own as `borgo openapi` would print it now, which makes the CI line one command against the file kept in git. A subcommand, as `borgo packages accept` and `borgo migrate status` are.

### The rule

A request travels from the client: the new api must take everything the old one took. A response travels to it: the new api must answer nothing the old one could not. So the same change has opposite verdicts on the two sides, and every schema is compared with its direction.

Four classes: `breaking`, `non-breaking`, `unknown` (the comparison could not tell, and says why), `info` (authentication and limits: a change a client should hear of, which the document alone cannot call a break). The table of rules is in [the docs](../typed-bridge.md#the-rules).

### What it will not pretend

- **`allOf`, `oneOf`, `not`, `if`/`then`/`else`, `patternProperties`, `discriminator`**: where the two sides are the same after their references are followed, nothing is said; where they differ, the verdict is `unknown`. `anyOf` alone is compared as a set of alternatives, since it is how borgo writes a union.
- **A `$ref` that is not local** (`other.yaml#/…`, a URL) is never opened: the same text on both sides is "unchanged", anything else `unknown`. No file but the two named is read, and nothing is fetched.
- **Cycles**: a pair of schemas already being compared is not compared again.
- **Bounds and patterns** tightened in a request are a break; loosened in a response, or a `pattern` or `format` changed anywhere, are `unknown`.
- **Meaning.** A field that keeps its name and type and changes what it means is not in the document.

A document is refused over 16 MiB, and a comparison stops, saying so as `incomplete` and exiting 2, after 200,000 schema steps, 64 levels, or 30 seconds (`--timeout <seconds>`): a hostile file costs a bounded time, and a comparison that stopped is not a verdict.

Exit `0` for no break and nothing it could not judge, `1` for a break or an `unknown` (`--allow-unknown`: a break only), `2` when a document cannot be read, the arguments are wrong, or the comparison stopped at a bound: a comparison cut short is never `0` - so CI can tell "the api broke" from "the check did not run". A tool for contracts fails closed: `unknown` failing by default was chosen after a review found changes the comparer could not judge passing a pipeline; `--strict`, which the first draft had for this, was removed before release. There is a fifth class, `incomplete`, for the place a comparison stopped.

### Rejected

- **`borgo openapi --against <file>`**: one flag on a command that prints a document makes a command with two outputs.
- **Renaming detection** (a removed field and an added one of the same type): a guess.
- **Flattening `allOf`** to compare it as an object: right for the simple cases and wrong, without a word, for the rest.

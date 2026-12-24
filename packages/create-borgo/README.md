# create-borgo

Scaffolds a new [borgo](https://github.com/LuigiDavideMicca/borgo) app: file-based React pages server-rendered by Bun, API routes written in Go, and a TypeScript client generated *from the Go source* — self-hosted on any box you control. In an interactive terminal the first command offers to install and start for you, so the rest of the block is what happens either way:

```bash
bunx create-borgo@latest my-app
cd my-app
bun install
go mod tidy
bun run dev
```

Four templates:

- `base` *(default)* — a guided tour: a loader-backed page, a form action, a zero-JS page with an island, live server-sent events from a goroutine.
- `minimal` — bare bones: one page, one Go route.
- `full` — a working app skeleton: notes CRUD, register/login/logout with sessions and CSRF, a protected page, SSE refresh and a typed WebSocket channel (SQLite with migrations, ready to swap for the database you run).
- `site` — a public website, not an app: home, about and a blog from one content module, every page zero-JS and cached by the front, painted light or dark from the first byte with a toggle that works without JavaScript, one self-served font, images made at build, a social card per page, `sitemap.ts`, `robots.ts`, an Atom feed, and `deploy/Caddyfile`. No `api/`; its address, `BORGO_ORIGIN`, goes in `.env`.

Pick one with `--template` (`-t`); in an interactive terminal `create-borgo` asks, anywhere else (CI, piped stdin) it takes the defaults below without blocking.

## Options

Every question has a flag, so nothing has to be answered interactively. Every *on/off* question also has a `--no-` twin; the two that take a value do not — there is no `--no-template`, and `--no-linter` is spelled that way but simply means `--linter none`.

| Question | Flags | Interactive default | Non-interactive |
| --- | --- | --- | --- |
| template | `-t`, `--template <base\|minimal\|full\|site>` | `base` | `base` |
| tailwind | `--tailwind` / `--no-tailwind` | no | no |
| linter | `--linter <biome\|eslint\|none>` / `--no-linter` | `none` | `none` |
| git | `--git` / `--no-git` | yes | yes |
| docker | `--docker` / `--no-docker` | yes | yes |
| vscode | `--vscode` / `--no-vscode` | yes | yes |
| install | `--install` / `--no-install` | yes | no |
| start | `--start` / `--no-start` | yes | no |

`--yes` (`-y`) takes every default without asking a thing — in a terminal that includes installing and starting.

- **install** and **start** — one question in the prompt, two flags. Both default to on in a terminal and off anywhere else, so a scaffold step in CI exits on its own. `--install` runs `bun install` and `go mod tidy`; `--start` implies `--install` and then blocks on `bun run dev`, in a script too — it is a request for a server, and it gets one. `--no-install` also answers start: without dependencies there is nothing to start, so the manual steps are printed instead.

- **tailwind** — the scaffold arrives wired for Tailwind v4: the deps, a `style.css`, and the `--tailwind` flag appended to the four scripts that compile CSS — `dev`, `build`, `start` and `export`. `doctor` does not take it and does not get it.
- **linter** — `biome` writes `biome.json`; `eslint` writes a flat `eslint.config.js` plus `.prettierrc`. Either way you get the same two scripts, `bun run lint` and `bun run format`, and a fresh scaffold passes its own lint.
- **git** — `git init` plus an initial commit, so the scaffold is undoable from the first second. Skipped when the target is already inside a repository.
- **docker** — keeps the multi-stage `Dockerfile`, `docker-compose.yml` and `.dockerignore`.
- **vscode** — `.vscode/extensions.json` recommends the Go extension plus the ones matching your Tailwind and linter choices. `settings.json` follows the linter answer: with `biome` or `eslint` it turns format-on-save on and names the formatter those extensions provide; with `none` it turns format-on-save **off** for everything except Go, because nothing would format a `.ts` or `.tsx` file and a silent no-op on every save is worse than an honest setting.

```bash
bunx create-borgo@latest my-app --template full --tailwind --linter biome
bunx create-borgo@latest ci-app --yes --no-git --no-docker
```

Every template gets an `AGENTS.md`: what a coding agent needs before it writes in a borgo app — what borgo is, the conventions that differ from other React frameworks (API routes in Go with `//borgo:route`, loaders and actions, `<CsrfField />`, the typed `api()`), the commands to run and check, and where the docs of the installed version are, `node_modules/borgo-framework/docs/`. The part between `<!-- borgo:agents:begin -->` and `<!-- borgo:agents:end -->` is borgo's, and an upgrade rewrites it; what you write outside the markers is yours.

The `base`, `full` and `site` templates get `BORGO_ORIGIN=http://localhost:3000` in `.env`: the address every page's canonical link and a shared link's preview are written under in development - and, in `site`, the sitemap, the feed and the cards. The server sets its own, in its environment; no file of the app has an address to edit before a deploy.

The `full` template also gets a `.env` with a fresh `SESSION_SECRET` (48 CSPRNG bytes, generated per scaffold; `.env` is gitignored and dockerignored in every template): `bun run` loads it and borgo hands it to the Go binary, so sessions work out of the box and no key ever sits in the source. Keep it out of the repository; `borgo deploy init systemd` reads it from the same file.

Requires Bun >= 1.5.0 and Go >= 1.27.5 — `bun run doctor` checks both, plus Docker, permissions and the Bun shim. Every scaffold ships pages, a Go `api/` package with `//borgo:route` handlers and pregenerated api types (so the typed client works before the first dev run) — see the [repository README](https://github.com/LuigiDavideMicca/borgo) for the full picture.

---

Built by [Luigi Micca](https://luigimicca.com).

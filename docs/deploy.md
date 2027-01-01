# Deploying borgo

Everything between `borgo build` and traffic: container and bare-metal layouts, reverse proxy configs, [static export](#static-export), caching, health and readiness checks, logs, and the full environment reference. You need this page once, when the app first ships — and the `borgo deploy init` templates write most of it for you.

A borgo app in production is two processes: the Go binary, which answers the public port and runs your API, and the Bun render service behind it on loopback. `borgo start` is the one thing your supervisor — Docker, systemd, compose — starts and stops; it holds the pair together and exits if either dies.

One wrinkle worth knowing before you read a `ps` listing: bun sizes its outbound fetch pool when the process boots and cannot raise it afterwards, and React chooses its build by `NODE_ENV` when it is loaded, so when either `BUN_CONFIG_MAX_HTTP_REQUESTS` or `NODE_ENV` is unset `borgo start` re-execs itself once with both set. You then see three processes — the supervisor `borgo start`, the child that actually runs the render service, and the Go binary the child spawned. The supervisor is the pid a service manager signals; it forwards `SIGINT`/`SIGTERM` to the child and exits with the child's code, and the child exits if the supervisor disappears. Set both yourself and there is no re-exec and no third process. Every config on this page that *starts* the app does exactly that — the template `Dockerfile`, the compose file and the systemd unit. The Caddyfile and the nginx `site.conf` do not: they are reverse proxies, they launch nothing, and they set no environment at all. Behind one of those both variables belong in whatever actually starts the app — a unit file, a container, your shell — or you leave them unset and let `borgo start` re-exec.

## borgo deploy init

The command writes this page's blessed config for a target into your project, templated with the app's name (from `package.json`) and ports (`PORT`/`API_PORT` **as your `.env` sets them**, defaulting to 3000/3501). It never overwrites an existing file unless you pass `--force`, and it prints the next command to run.

The ports come from the app's `.env`, deliberately, and not from the shell you ran the command in: a `PORT` exported for something else that afternoon would otherwise be baked into the unit file, the compose file and the proxy in front of them, giving you a deployment that works from one terminal with nothing in any of the three files to say why. A `.env` that names no port, or names something that is not one, gets 3000/3501.

```bash
bunx borgo deploy init <caddy|nginx|systemd|socket|tls|compose|split|fly|cloudrun> [--force]
```

| Target | Writes | It is | Then |
| --- | --- | --- | --- |
| `caddy` | `Caddyfile` | reverse proxy with a 1 MiB body cap, the forwarding headers, and `tls internal` so it runs offline as written | `caddy run --config Caddyfile`; to go live, set your domain and delete `tls internal` |
| `nginx` | `site.conf` | the same, spelled out: websocket upgrades, `proxy_buffering off` for SSE, long read timeout | set domain and certs, link into `sites-enabled/` |
| `systemd` | `borgo.service` | a hardened unit running `bun run start`, reading its secrets from the app's `.env` | copy to `/etc/systemd/system/`, `systemctl enable --now` |
| `socket` | `borgo.socket` | since 2.0: the public port as a systemd socket beside the unit, so [a restart refuses nobody](#a-restart-that-refuses-nobody) | copy both to `/etc/systemd/system/`, `systemctl enable --now` the two |
| `tls` | `borgo-tls.conf` | since 2.0: a drop-in for the unit that makes [the front answer https itself](#tls-and-http2-at-the-front) - the two certificate paths and, without a socket unit, port 443 and the one capability it takes | put the certificate and its key in place, copy to `/etc/systemd/system/<app>.service.d/tls.conf`, `systemctl daemon-reload`, restart |
| `compose` | `docker-compose.yml` | build, ports, `NODE_ENV` and `BUN_CONFIG_MAX_HTTP_REQUESTS`, restart policy, a `/healthz` healthcheck, a required `SESSION_SECRET` if the app already signs sessions, and a `DB_PATH` with a `/data` volume - written live for an app with `db/migrations/`, commented out otherwise | `docker compose up -d` |
| `split` | `docker-compose.split.yml` | since 2.0: [the two halves in two containers](#two-containers-the-split) of one image, joined by a directory of sockets and a key in a secret file; the port, the session key and the database handled as in `compose`, all three on the front | `openssl rand -base64 48 > borgo_key`, `docker compose -f docker-compose.split.yml up -d` |

Which one? **One box, Docker installed** → `compose` and you are done. **One box, no Docker** → `systemd`, plus `caddy` or `nginx` in front for TLS. **A proxy already terminates TLS for other apps** → just `caddy`/`nginx` to add the site. The generated files are a starting point in your repo, not managed state — edit them freely; `deploy init` never touches them again without `--force`.

## borgo deploy push

New in 2.0. The deploy the [README](../README.md#deploying) spells out - the app's tree copied to a box, `docker compose up` there - as one command, with every push kept as a release so that a bad one is undone:

```bash
bunx borgo deploy push deploy@box.example.com --dry-run   # what would change, and nothing changed
bunx borgo deploy push deploy@box.example.com             # push, build, start, wait for healthy
bunx borgo deploy push deploy@box.example.com --rollback  # the release before, again
```

It wraps what was already documented and puts nothing new on the server: the box needs `sh`, `tar` and Docker with the compose plugin, which a box that ran the manual deploy has. There is no agent, no registry and no account. The app needs the `Dockerfile` of the scaffold and a compose file ([`borgo deploy init compose`](#borgo-deploy-init)), both committed.

| Option | What it does | Default |
| --- | --- | --- |
| `<host>` | The box, as ssh names it: `box`, `deploy@box.example.com`, or an alias of `~/.ssh/config`. | required |
| `--path <folder>` | The app's folder on the box. | `/srv/<name of package.json>` |
| `--project <name>` | The compose project. | the last segment of `--path`, which is the name a `docker compose up` run by hand in that folder gave it - so a push takes over the containers and keeps the volumes of a deployment made by hand |
| `--dry-run` | Reads the box and prints what a push would change; changes nothing. | off |
| `--allow-dirty` | Pushes a tree with uncommitted changes, in a release marked `-dirty`. | refused |
| `--include-untracked` | Uploads the files git neither tracks nor ignores as well, each printed by name; the release is marked `-dirty`, so `--allow-dirty` is needed with it. | they stay here |
| `--allow-secrets-in-tree` | Pushes although a tracked file's bytes [read as a secret](#what-is-uploaded). | refused |
| `--adopt` | Takes over [a deployment the folder already holds](#a-folder-that-already-holds-a-deployment) and this command did not make. | refused |
| `--rollback`, `--to <release>` | Starts the release before the one that runs, or the one named. | |
| `--list` | The releases the box keeps, the current and the previous marked. | |
| `--keep <n>` | Releases kept on the box; the one that runs and the one before it always are. | 5 |
| `--wait <seconds>` | How long a release has to come up healthy before it is given up on. | 120 |
| `--preview <name> --preview-port <port>` | A [copy beside the site](#a-preview-copy), on a port of its own. `--preview-env <file on the box>` names its environment file; `--remove` takes the copy away. | |
| `--port <n>`, `--identity <file>` | ssh's port and key file, when `~/.ssh/config` does not say. | ssh's |
| `--accept-new-host-key` | Takes the key a box presents for the first time. See [the key of the box](#the-key-of-the-box). | off |
| `--unlock` | Removes the lock of a push that [ended without finishing](#when-the-connection-dies), whoever left it. | |

The exit code is `0` when the box runs the release, and `1` for every refusal and failure, each with a [code](errors.md#borgo_e8001) from `BORGO_E8001` to `BORGO_E8019`.

### What is uploaded

The files git **tracks** in the app's folder, as they are on disk. What git ignores stays - `node_modules`, `.borgo`, `dist`, `public/assets`, a local database - and so does a file git neither tracks nor ignores: a note, a scratch script, a key dropped in the folder an hour ago are not part of the app until they are added, and a push names each one it left (`not uploaded, git does not track it: …`). `--include-untracked` sends them too, each printed by name, in a release marked `-dirty`. git is asked for each list by its own flags, so a `status.showUntrackedFiles=no` of the machine changes nothing. The build happens on the box, in the image, as the `Dockerfile` says.

A tree with uncommitted changes is refused before a connection is made ([`BORGO_E8002`](errors.md#borgo_e8002)), with the changes listed: what runs on the box is then a commit, and the release is named by it - `20261224101500-3f2a9c1e07`, the time and the commit. `--allow-dirty` pushes the files as they are and marks the release `-dirty`.

**Never uploaded**, whatever git says of them, each named in the output with the reason:

- environment files: `.env`, `.env.*` (except `.env.example`, `.sample`, `.template`, `.dist`), `*.env`, `.envrc`;
- where tools keep sign-ins: `.npmrc`, `.yarnrc`, `.netrc`, `.git-credentials`, `.pgpass`, `.my.cnf`, `.htpasswd`, `.pypirc`, `.docker/config.json`, and anything under a folder named `.aws`, `.ssh`, `.gnupg`, `.azure` or `.kube`;
- keys: a file named `id_…` without an extension (`id_ed25519`, `id_ecdsa_sk`), and `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`, `*.ppk`, `*.kdbx`;
- credentials by name: `credentials.json`, `*-credentials.json`, `service-account*.json`, `client_secret*.json`, `secret.json`/`secrets.yml` and the like, `*.tfstate`, `*.tfvars`;
- data: `*.sqlite`, `*.sqlite3`, `*.db`, with their `-wal`, `-shm` and `-journal`;
- `.git/` and `.borgo/` anywhere, the second being the build's and the dev server's own.

`borgo-upgrade.json` does travel: it is a file the app commits, and holds no secret.

**Refused, by what a file holds.** The first megabyte of every file that would travel is read for the few things that are a secret almost every time: a private key block (`-----BEGIN … PRIVATE KEY-----`), an AWS access key id, a GitHub, Slack or Stripe live token, a service account's key file. One found ends the push before a connection, naming the file and the line and never the bytes ([`BORGO_E8014`](errors.md#borgo_e8014)). A fixture or a page of docs that only looks like one is named in `.borgodeployignore`, or the check is passed over with `--allow-secrets-in-tree`. It is a net with wide holes: a password in a config file has no shape to find, and the rule stays that secrets live in the box's `.env`.

**`.borgodeployignore`**, in the app's folder, names more that stays: one pattern a line as `.gitignore` writes them - `#` a comment, `notes/` a folder, `/scripts/local.sh` from the root, `*.psd`, `docs/**/draft-*.md`. A line beginning with `!` does the opposite for one of the names above: `!data/seed.sqlite` ships a database the app is built with.

**The secrets stay where the manual deploy put them**: one file, `<path>/.env` on the box, copied there by hand once (`scp .env deploy@box.example.com:/srv/my-app/.env`) and never by a push. `docker compose` is run with `--env-file <path>/.env`, so the `${SESSION_SECRET:?…}` of the compose file is filled from it, and the file is in no release folder - so in no build context and no image, whatever `.dockerignore` says. A compose file that names `env_file: .env` on a service means the release's own folder, where there is none: write it `env_file: ../../.env`, or use the interpolation the scaffold uses. A push that finds no `.env` on the box says so and goes on; a compose file that requires a secret then stops at the build, before anything running is touched.

Volumes belong to the compose project, not to a release: a named volume (`data:/data`) is the same one for every push. A mount written relative to the compose file (`./data:/data`) would be a folder of one release - empty at the next push, deleted when the release is pruned - so a compose file that has one for the app to write in is **refused before a connection** ([`BORGO_E8016`](errors.md#borgo_e8016)): give the data a named volume, or an absolute path of the box (`/srv/my-app/data:/data`, which is where a deployment made by hand kept its `./data`). A relative mount that is read only (`./Caddyfile:/etc/caddy/Caddyfile:ro`) is a file of the release and stays as written. The compose file is read as YAML; one that uses `include:` or `extends:` is read as far as the file itself goes.

### A folder that already holds a deployment

A box deployed by hand has the tree in `/srv/my-app` itself and containers under the project `my-app`. A first push there would replace those containers with its own. It does not do that unasked: when the folder has no release of this command and holds a compose file, a `Dockerfile` or a `package.json` of its own - or the project already has running containers, which is also what another app under the same project name looks like - the push stops with [`BORGO_E8017`](errors.md#borgo_e8017) and says what it found. `--dry-run` shows the same. `--adopt` takes it over: the containers are replaced by the release's, the project's named volumes are kept because the project is the same, and the old files stay where they are, to be deleted by hand once the new layout runs.

### A push, step by step

On the box the app's folder looks like this:

```
/srv/my-app/
  .env                      # yours, by hand, once
  current                   # a line: the release that runs
  previous                  # a line: the one --rollback goes to
  releases/
    20261223174200-9b1d04aa7c/
    20261224101500-3f2a9c1e07/
  .deploy-lock/             # while a push runs: its owner's token, and since when
  starting                  # only during a switch: the release being started
```

1. **Read and lock.** The box is asked what it runs and keeps, and a lock is taken: a folder holding a token this push made and the time. A second push to the same folder meanwhile is refused and changes nothing ([`BORGO_E8008`](errors.md#borgo_e8008)). Every later step carries the token and does nothing when the lock is not its own ([`BORGO_E8018`](errors.md#borgo_e8018)); the lock is removed by its owner alone, so a push that is refused or fails never takes away another's. A lock is never taken over or timed out by itself: one left behind is removed with `--unlock`, by a person who has looked.
2. **Upload.** The files travel as one archive over the ssh connection and are unpacked into `releases/<id>.part`, which is renamed to `releases/<id>` when whole. A release folder is complete or is not there.
3. **Build.** `docker compose build` in the new release. The site still runs the old one; a build that fails removes the new release and ends the push with nothing changed ([`BORGO_E8012`](errors.md#borgo_e8012)).
4. **Start.** `starting` is written with the release's name, then `docker compose up -d --remove-orphans --wait`: compose replaces the container and waits until its healthcheck passes - the one `borgo deploy init compose` writes asks `/healthz` for `"status":"ok"`. Only then are `previous` and `current` rewritten, each by a rename, and `starting` removed: `current` never names a release that did not come up, and a switch that was cut short is seen for what it is.
5. **Tidy.** Releases past `--keep` are removed, oldest first, and the lock is released. Whatever list the command sends, the box deletes a release only after reading `current`, `previous` and `starting` at that moment, and leaves alone one that any of them names.

Every step is printed, docker's own output included. The switch at step 4 is compose's: the old container is stopped and the new one started, so there are a few seconds in which the port does not answer - the same as the manual deploy. For none at all, run two instances and switch the proxy, [as below](#shutdown-and-zero-downtime-redeploys).

### When the connection dies

Every script the box runs ends by saying how it ended, in a line of its own, and the command acts on those lines alone. An answer without one - ssh exit 255, or the step stopped at its 45-minute limit - is a connection that ended, and **nothing is concluded from it**: no release is deleted, nothing is stopped, the lock is left, and the push ends with [`BORGO_E8013`](errors.md#borgo_e8013). What the box holds then depends on where it happened:

| The connection ends, or the client is killed… | The box holds | `--list` | The next push | `--rollback` |
| --- | --- | --- | --- | --- |
| before ssh signs in | nothing new | as before | goes | as before |
| after the lock, before the upload | the lock | as before, and the lock with its time | refused, `BORGO_E8008`, until `--unlock`; then goes | refused until `--unlock`; then as before |
| in the middle of the upload | the lock; `releases/<id>.part`, half a release | does not show the half | after `--unlock`: removes the half, then goes | cannot name the half |
| after the upload | the lock; a whole release nothing names | shows it, unmarked | after `--unlock`: goes; the extra release is pruned in its turn | `--to <id>` can start it |
| during the build | the same; the site runs what it ran | the same | the same | the same |
| after `up`, before a pointer is written | the lock; containers of the new release; `current` still the old; `starting` = the new | the new release marked "a switch to it was cut short" | after `--unlock`: starts its own release, writes every pointer, removes `starting` | after `--unlock`: starts the release `current` names again, removes `starting` |
| between `previous` and `current` | the same, and `previous` = the old | the same | the same | the same |
| after `current` is written | the lock; the new release runs and is current; nothing pruned | the new release as current | after `--unlock`: goes, and prunes | after `--unlock`: goes back to the one before |
| during the tidying | the lock, perhaps; old releases not yet removed | all of them | after `--unlock`: goes, and prunes | as usual |
| during a `--rollback`, at any of the points above | as for a push at that point | the same | the same | the same |

In every row the release that runs, the one `current` names, the one `previous` names and one a cut-short switch was starting are still on the box: a delete asked of the box is checked there against all three. The steps are short scripts in a shell that the dropped connection takes down with it; whether `docker compose` finishes what it had begun is docker's, which is why the row for "after `up`" says *may*. `packages/borgo/test/deploy-push-states.test.ts` has a test for each row.

### When a release does not come up

If the new container is not healthy within `--wait` seconds, the push stops it and starts the release that was current again, with the same wait, and ends with [`BORGO_E8009`](errors.md#borgo_e8009) saying which of the two things happened: the site runs what it ran before, or - if the old release did not start either - it may be down, and the message says where to look. The failed release is removed; `current` was never moved. A first release with nothing before it is stopped.

What this does not undo: a database migration the new release applied at boot before it failed. A migration that the old code cannot live with is not made safe by any deploy tool; write them [so that the release before still runs](migrate.md#deploys-in-steps). The push runs no migration and no check of one: [`borgo migrate check`](migrate.md#checking-before-a-deploy) reads the pending files before you push - what they destroy, what they lock, what the release still running cannot live with - and an app that sets `migrate.Migrator.Gate` refuses such a file at boot before applying anything, which the push sees as a release that did not come up. Before a migration that removes something, [`migrate backup`](migrate.md#a-backup-proved-to-restore) takes a SQLite backup and proves it restores.

### Going back

`--rollback` starts the release named in `previous` - built again from its kept tree, which docker's cache makes quick - waits for it to be healthy, and swaps `current` and `previous`, so a second `--rollback` goes forward again. `--to <release>` names any release `--list` shows. With nothing to go back to it is [`BORGO_E8011`](errors.md#borgo_e8011).

### A dry run

`--dry-run` connects once, reads, and prints exactly what a push would do: the release's name, every file that is new (`+`), changed (`~`) or gone (`-`) against the release that runs - compared by the hash of each file, from the manifest every release carries - the files left out as secrets, the commands the box would run in order, the releases that would be removed, and what it would warn about (no `.env` on the box, a lock held). It also prints each file git does not track, each file left here by name, each file that reads as a secret, and whether the push would be refused - for a lock, a secret, or a folder to adopt. It writes nothing, takes no lock and runs no docker command but `docker ps`, to count the project's containers on a box that has no release yet.

### A preview copy

A second copy of the app on the same box, for a branch to be looked at before it is merged:

```bash
bunx borgo deploy push deploy@box.example.com --preview pr-42 --preview-port 3101
bunx borgo deploy push deploy@box.example.com --preview pr-42 --remove
```

It is a push like any other - releases, health, rollback, `--dry-run` - into `<path>/previews/pr-42/`, under a compose project of its own (`my-app-preview-pr-42`), so its containers and its volumes, the database among them, are its own and the site's are not touched. Three things are different, each written into a small compose file the release carries (`.borgo-deploy/preview.yml`):

- **Its port** is `127.0.0.1:<preview-port>` in place of the app's own: on loopback, for the proxy in front to give a name and a password to. The [staging recipe](recipe-staging-copy.md) has the Caddy lines.
- **`BORGO_NOINDEX=1`**, so no search engine lists it, and **`BORGO_HOSTS=off`**, so the hosts of `redirects.ts` do not send its visitors to the live site.
- **Its own `SESSION_SECRET`**, made on the box the first time, in `previews/pr-42/.env`: a session of the site is not a session of the copy. It is generated there and never crosses the connection.

**What the copy must not share.** A second project of the same compose file has its own volumes only when the file lets compose name them. Before a preview is started the file is read, and the push is refused ([`BORGO_E8015`](errors.md#borgo_e8015)), naming each line, when it has: a volume with `external:` or a fixed `name:`, or a `driver_opts.device`; a folder of the box mounted for writing (`/srv/my-app/data:/data`), or a mount whose source has a `$`, a `~` or a `..` in it; a `container_name:`; `volumes_from:`; an `env_file:` by an absolute path; or `include:`/`extends:`, which this reading cannot follow. The site itself is pushed with such a file as before.

**Its environment** is `previews/pr-42/.env` and nothing else: the site's `.env` is not given to the copy, so a `DATABASE_URL` in it does not point the copy at the site's database - that is the accident this is for. What the copy needs is written into its own file by hand, or kept in a file of the box named with `--preview-env /srv/my-app/preview.env`, which must exist ([`BORGO_E8015`](errors.md#borgo_e8015)) and is then the only environment file compose is given. Naming the site's own `.env` there is allowed, and is said aloud in the output.

**Its project name** is the site's with `-preview-<name>` after it, whole: a name past compose's 63 characters is refused, never cut - cut, two previews, or a preview and the site, could be one project.

`--remove` stops the copy with `docker compose -p <project> down`, removes the volumes that carry that project's label - the ones compose made for it - and removes its folder. It never runs `down -v`. A preview needs compose 2.24 or later for the port. `BORGO_PUBLIC_*` values are the build's, so a preview that needs other ones needs them in its tree. Nothing makes previews by itself: a CI job that runs these two lines on a pull request opening and closing is the "preview deployment".

### The key of the box

The push runs the system's `ssh` and nothing else: there is no ssh code in borgo. Keys, the agent, jump hosts and aliases are ssh's, from `~/.ssh/config`. Three things are fixed on its command line, over whatever a config file says:

- **`BatchMode=yes`**: ssh never asks for a password or a passphrase, so none is typed into anything borgo relays. Sign-in is by key - loaded in the agent, or named by `--identity`. If `ssh <host>` asks you something, a push fails with [`BORGO_E8006`](errors.md#borgo_e8006).
- **`StrictHostKeyChecking=yes`**: the box must present the key this machine knows it by. An unknown key or a changed one ends the push before anything is sent ([`BORGO_E8005`](errors.md#borgo_e8005)). For a new box, connect once by hand and compare the fingerprint with the one the box prints for itself; or pass `--accept-new-host-key`, which takes the key presented now on trust, says so in the output, and holds the box to it from then on. A changed key is never accepted by a flag. There is no option that turns the check off, and a `StrictHostKeyChecking no` in your config does not apply to a push.
- **`ForwardAgent=no`** and no forwarded ports: the box is handed nothing of this machine.

No password, key or token is an argument of the command, so none is in a process list or a shell history, and none is printed.

### What reaches the box

The commands the box runs are fixed text with a few values in them: the path, the project, the preview's name and port, the release. Each is held to letters, digits, dots, dashes and underscores before a connection is made ([`BORGO_E8003`](errors.md#borgo_e8003)) - a host cannot begin with a dash and be read as an option, and a path cannot carry a `;`, a space or a `$`. What the box says back - the names of its releases, the manifest of the current one - is read as text from another machine: a name that is not a release's is ignored, and none is ever put into a command.

The user that signs in needs to write the app's folder and run `docker`. Membership of the `docker` group is root on that box in practice; a deploy user that has it should have nothing else, and a key of its own.

### Limits

- **One box per push.** Several boxes are several pushes; there is no fleet, no balancer and no order between them.
- **A few seconds without an answer at each switch**, as with the manual deploy; none needs two instances and a proxy.
- **Built on the box.** The build uses the box's CPU and memory while the site runs; a small box that cannot afford it builds the image elsewhere and pulls it, by hand.
- **A dropped connection** leaves the lock and whatever the step had done, on purpose: [the table](#when-the-connection-dies) says what, for each point, and `--list`, `--unlock` and a new push or `--rollback` put the box in a known state.
- **The compose file is read here, not on the box.** `docker compose config` there would also resolve `include:`, `extends:` and variables; this command reads the file as written and refuses a preview it cannot read through.
- **Database migrations are not rolled back** - [check them before](migrate.md#checking-before-a-deploy) - and secrets are not managed: `.env` on the box is yours.
- **Not for `systemd`, Fly or Cloud Run**: those have their own deploy, in the sections below.

## Docker, one container (recommended)

Every scaffolded app ships a multi-stage `Dockerfile` and a `docker-compose.yml` (missing one? `borgo deploy init compose` writes one, and `--force` overwrites what is there):

```bash
docker compose up -d
```

**The port is published on this machine alone** since 2.0: `"127.0.0.1:3000:3000"` in the compose file of every template and in the one `borgo deploy init compose` writes, where 1.x wrote `"3000:3000"`. The app speaks plain http and belongs behind a proxy that adds TLS ([`borgo deploy init caddy`](#reverse-proxy) or nginx, on the same machine); a port docker publishes on every address is reachable from outside past the host's firewall - the rule docker writes comes before `ufw`'s - so the 1.x line left the app reachable around its proxy, with headers nobody had cleaned. `http://localhost:3000` on the machine still answers, and the healthcheck is not concerned: it runs inside the container. With really no proxy in front - a private network, a load balancer on another machine - the opt-out is the one line the file's comment names: `"3000:3000"`, every interface, as before; then nothing stands between a network and the app's plain http, and the firewall that keeps the port for the load balancer alone is the cloud's or `iptables`' `DOCKER-USER` chain, not `ufw`.

The builder image compiles the Go binary (static, `CGO_ENABLED=0`) and the client assets; the runtime image is `oven/bun:1.5-slim` with the app sources the SSR server needs, production `node_modules`, and `dist/`. `NODE_ENV` and `BUN_CONFIG_MAX_HTTP_REQUESTS` are set in the Dockerfile, so the compose file carries only what the *app* needs.

Two of those are worth setting deliberately, because the failure modes are quiet:

```yaml
environment:
  # 32 characters minimum, or the Go binary refuses to boot
  SESSION_SECRET: "${SESSION_SECRET:?missing - openssl rand -base64 48}"
  DB_PATH: /data/app.db   # with a matching volume, below
volumes:
  - data:/data
```

The quotes around `${SESSION_SECRET:?...}` are not decoration: a compose file is YAML first, and a message with a colon and a space in it - `${KEY:?set KEY in .env: openssl rand -hex 32}` - is, unquoted, a mapping inside a value, which `docker compose` refuses with `mapping values are not allowed in this context`. Every interpolation with a message or a default is written inside double quotes, in the templates, in what `borgo deploy init compose` writes and on these pages, and a test parses each of them.

The image never sees `.env` - `.dockerignore` keeps it out, on purpose. So a `BORGO_PUBLIC_` value of [`env.ts`](environment.md), read when the image builds, comes from the build's own environment (`docker build --build-arg` with an `ARG` line, or a default in `env.ts`), and a server variable reaches the container only through the compose file's `environment:` block.

`borgo deploy init compose` writes neither of those on spec. It reads your `.env` first, and only writes the `SESSION_SECRET` line when the app *already* has a usable key there — as the required form above, interpolated by compose from that same `.env`, which the image itself never receives (`.dockerignore` excludes it). An app that signs nothing gets no line at all, because a line the app does not need is a line that overrides the key it does: a real environment variable beats `.env` in bun, so a stub here silently invalidates every session the app ever issued. The `DB_PATH` and volume block is written **commented out** unless the app has `db/migrations/`, the way the `full` template keeps its database: a mount docker creates root-owned is a permission error waiting for the first app that uses it, so it is written live only for an app that has something to keep. The scaffolded `Dockerfile` already creates `/data` owned by the image's user, and `/data/uploads` inside it for [`borgo.Uploads`](typed-bridge.md#storing-and-serving-borgouploads), so uncommenting the block is the whole change when you do have something to store. Mount a volume at one of those two: docker gives a named volume the owner of the directory it lands on, and one mounted at a path the image does not have is created root-owned, where the app cannot write. The scaffolded templates match: `base` and `minimal` have neither a database nor sessions and their compose files say so, and `full` signs sessions and keeps users and notes in SQLite, so its compose file requires `SESSION_SECRET` — reading the random one `create-borgo` wrote into `.env` — and puts the database on a volume at `/data` (`DB_PATH=/data/app.db`); see [the database](database.md).

The two ways `SESSION_SECRET` can be wrong both stop the start since 2.0. **Missing**, in an app whose `api/` uses sessions: `borgo.Serve` refuses to start and names the variable, so the container restart-loops with the reason on stderr. (An app with no sessions starts without one; one that writes sessions only outside `api/` still boots and fails its session routes per request, closed — see [cookies and sessions](security.md#cookies-and-sessions).) **Set but shorter than 32 bytes**: the same refusal, in every app.

## Two containers: the split

One container runs both halves, as the generated `Dockerfile` and compose file do, and that stays the deployment to start from. Since 2.0 the halves can also be two containers of one pod or one compose project, joined by a directory both mount. `bunx borgo deploy init split` writes the compose file as `docker-compose.split.yml`, beside the one-container file and without touching it:

```yaml
# docker-compose.split.yml, for an app on port 3000 with no sessions and no database
services:
  front:
    build: .
    command: ["/app/dist/api"]            # what borgo start --front runs
    user: "1000:1000"
    ports: ["127.0.0.1:3000:3000"]      # this machine alone: see below
    environment: { PORT: "3000", BORGO_LINK_DIR: /run/borgo, BORGO_INTERNAL_KEY_FILE: /run/secrets/borgo_key }
    volumes: [link:/run/borgo]
    secrets: [borgo_key]
    restart: unless-stopped
  render:
    build: .
    command: ["bun", "/app/node_modules/.bin/borgo", "start", "--render"]
    user: "1000:1000"
    environment: { NODE_ENV: production, BORGO_LINK_DIR: /run/borgo, BORGO_INTERNAL_KEY_FILE: /run/secrets/borgo_key, BORGO_FRONT_DOWN_EXIT: 90s, BUN_CONFIG_MAX_HTTP_REQUESTS: "16384" }
    volumes: [link:/run/borgo]
    secrets: [borgo_key]
    restart: unless-stopped
volumes:
  link: { driver_opts: { type: tmpfs, device: tmpfs, o: "uid=1000,gid=1000,mode=0700" } }
secrets:
  borgo_key: { file: ./borgo_key }        # openssl rand -base64 48 > borgo_key
```

**One image, started twice.** Both services build the scaffolded `Dockerfile`, whose image holds both halves, and each starts its own: the front is `dist/api` and nothing else, the render service is `borgo start --render` by the path the image has it at (`borgo` is not on the image's `PATH`). `1000` is the `bun` user of the `oven/bun` image the `Dockerfile` ends on (`docker compose -f docker-compose.split.yml run --rm render id` says so, or says what to write instead), and it is written three times - on each half and in the volume's options - because it has to be the same in all three. Two smaller images - a front with the Go binary and what it reads beside it (`public/`, `.borgo/`, the app's own files) and no Bun in it, a render image with Bun and the build and no Go - are yours to write, with `image:` in place of `build:`; borgo generates neither.

**The port is published on this machine alone.** `127.0.0.1:3000:3000`, for the proxy in front of it: a port docker publishes on every address is reachable past the host's firewall (the rule docker writes comes before `ufw`'s), and as written this one speaks plain http. When the front holds the certificate itself ([TLS and HTTP/2 at the front](#tls-and-http2-at-the-front)) and there is no proxy, drop the address and publish it as `443:3000`. The healthcheck follows by itself: it reads the same two variables as the front, and with both set it asks `https://127.0.0.1` - without checking the certificate, which names the domain and not `127.0.0.1`; that is acceptable for a probe that never leaves the container, and for nothing else. A front image of your own with another probe has to make the same choice: asked in plain http a TLS port answers `400`, and the container is marked `unhealthy` while it serves.

**What the generated file adds for the app.** The front also gets the `/healthz` check of the one-container file (it runs `bun`, which the shared image has and a front image of your own would not), and whatever the app keeps is the front's alone, since the Go half signs the sessions and opens the database: the required `SESSION_SECRET` line when the `.env` holds a key, and `DB_PATH` with the `/data` volume when the app has `db/migrations/`. The render service gets neither. The command writes no key: `borgo_key` is made on the box with the line above, and `deploy init split` adds it to `.gitignore` and `.dockerignore`, because it stands beside a `Dockerfile` that copies the directory. Compose mounts a secret file as it is on the host, owner and mode, so user `1000` has to be able to read it.

**What `BORGO_LINK_DIR` does.** The render service listens on `<dir>/render.sock` and on no port; the front's internal listener - the one loaders and form actions call the api on - is `<dir>/api.sock` and no longer `127.0.0.1:$API_PORT`; and the front finds the render service on the socket without being told (`BORGO_RENDER_URL` stays unset, or names a socket as `unix:/run/borgo/render.sock`). Nothing listens on a routable address, and the key and the session header never cross a network: the property the loopback ports gave one container is kept, moved from "loopback" to "a directory only these two can open".

**What closes the directory.**

- *Its owner and its mode.* A directory that belongs to anybody but the user the half runs as, or root, is refused at startup, and so is one writable by group or others ([`BORGO_E3121`](errors.md#borgo_e3121)): whoever owns it or can create a file in it can stand a socket of their own in a half's place - two halves running as root in a directory a host user made is the case. A socket named by `BORGO_RENDER_URL=unix:...` is in a directory too, and it is held to the same rule. The directories above it are not looked at: keep it under one only root writes to (`/run`).
- *One of each.* The front takes a lock beside its socket (`api.sock.lock`, `flock`) before it looks at the socket and holds it for as long as it listens, so two fronts started on one directory cannot both find the file stale and remove each other's: the second is refused ([`BORGO_E3123`](errors.md#borgo_e3123)), and the kernel drops the lock with the process, however it ended. A socket file is removed only when a dial of it is refused; one that does not answer within a second belongs to a process that is stopped or busy and is left to it, the startup refused. The render service has no `flock` in Bun: it applies the same rule to the dial, and checks every five seconds that `render.sock` is still the file it made - if somebody bound over it, it says so and exits, for the orchestrator to restart.
- *Who answers.* On Linux the front asks the kernel which user listens on `render.sock` each time it connects (`SO_PEERCRED`) and closes the connection, with nothing sent, when it is not its own ([`BORGO_E3125`](errors.md#borgo_e3125)) - which also meets a socket replaced while the front runs. On macOS and the BSDs, and in the render service on every system (Bun reads no peer credentials), the owner of the socket file is read instead, by path.
- *The mode of each socket*, `0600` from the moment it exists. Connecting to a socket needs write permission on it, so **both halves run as the same user** - the `user:` lines above - and nobody else on the machine connects. Mount the volume in these two containers and in no other: a third container with the same user id that mounts it is inside.
- *The key*, still checked on every request in both directions. The socket is not the key: a request over `api.sock` without it is answered `403` and logged.

**The key is the operator's.** With one command, `borgo start` mints a key per boot and hands it to both halves. Two containers have no common parent, so each reads the same secret file: `BORGO_INTERNAL_KEY_FILE`, one line, 32 bytes or more ([`BORGO_E3124`](errors.md#borgo_e3124)). The file's mode is not checked - a container's secret is mounted world-readable inside a container that holds one user. Each half prints the key's fingerprint at boot, the first eight hex digits of its SHA-256, so two halves holding different keys are read off two log lines instead of off a page of `403`.

**`borgo start --front` and `borgo start --render`** each run one half, and refuse to start without the directory and a key. `--front` is the Go binary and nothing else, so a front image needs no Bun and can run `dist/api` directly with the same environment. Neither flag is `borgo start` as it always was; with `BORGO_LINK_DIR` set and no flag, one command still supervises both halves, joined by the sockets.

**Supervision is the orchestrator's.** Each container exits on its own failure. The front leaves when the render service has not answered for `BORGO_RENDER_DOWN_EXIT`; the render service leaves when the front's socket has not answered for `BORGO_FRONT_DOWN_EXIT` (`90s`, `2m`; unset is never). A render container stopped on its own drains nothing: stop the front first, which drains the requests in flight while the render service still answers them.

**At boot and after a crash.** A socket file left by a process that was killed is replaced. One that somebody answers on is another process's and is never unlinked under it, and a file that is no socket is refused and left ([`BORGO_E3123`](errors.md#borgo_e3123)). The path of each socket is at most 103 bytes ([`BORGO_E3122`](errors.md#borgo_e3122)).

**What to watch.** The render container has no `/metrics`; the front reports the link: `borgo_render_link_errors_total` counts dials of `render.sock` that failed, beside the `503`s the pages got. Deploy both from one build: when the two containers are of builds whose api differs, the front logs [`BORGO_E3126`](errors.md#borgo_e3126), and if that lasts more than a minute it answers pages, and `/readyz`, with `503` - so a balancer that follows `/readyz` stops sending it the api's requests too - [until they match](typed-bridge.md#two-builds-that-meet). While pages are kept, the front asks the render service every two seconds which start it is of, so that a page that [has a guard now](kept-components.md#when-a-page-gets-a-guard) is known to have one though every answer comes from the cache.

**Limits.** Not on Windows, where a file's mode says nothing about who opens it: `BORGO_LINK_DIR` is refused there and the loopback ports remain ([`BORGO_E3120`](errors.md#borgo_e3120)). Not under `borgo dev`. One render socket per directory, so not with `BORGO_RENDER_PROCESSES` above 1. And not across hosts: a socket is a file, and two machines do not share one - reaching a render service on another host would still mean a key on the wire and a listener on a routable address, which is still neither designed nor tested. A loader that builds its own url from `apiUrl` keeps working: in the split it is a name (`http://api.sock.borgo.invalid`) that the render service's `fetch` sends down the socket.

`borgo start --front-only`, which before 0.30 ran the Bun front against a remote API, is gone in 2.0: passing it stops `borgo start` with a line that says so.

A [mirror](mirror.md) is not a split: it is a second front, on another server, that keeps what the origin shares and forwards the rest to the origin over https; the origin still runs both halves together. Scale by running more of them behind your reverse proxy, each with its own public port; nothing in a borgo process is shared between instances anyway — the SSE hub, the topic relay and the page cache are per-process, which the [realtime](realtime.md#honest-limits) page states as a limit in its own right. Sessions are signed cookies, so they work on any instance. [More than one instance](more-than-one-instance.md) goes through each of those, and what an app does about it.

## More than one core for the pages

The Go front uses every core of the machine. The render service is one event loop, and so one core: enough for most apps, since a [cached page](pages-and-routing.md#cached-pages), a file and the api never reach it. An app that renders many pages for each visitor alone, on a machine with cores to spare, can run more of them:

```bash
BORGO_RENDER_PROCESSES=4 bun run start
```

The example app, gzip pages that nothing caches, on a laptop with 8 threads that the load generator shares:

| Render processes | `/`, its tasks read from the api | `/hydration`, no api call |
| --- | --- | --- |
| 1 | 2,774 pages a second, p99 24 ms | 3,451, p99 21 ms |
| 2 | 4,176, p99 19 ms | 6,311, p99 13 ms |
| 4 | 4,323, p99 20 ms | 8,112, p99 12 ms |

The second process gives 1.5 and 1.8 times the pages. From there `/` stops: what is left of it is the api, the database and a machine with nothing to spare. So start from two, measure your own pages, and keep the cores the front and the database need. Each process more took about 95 MB under this load.

The front gives each request to the process with the fewest in flight. Three things to know:

- **Module state is each process's own.** A `Map` a component or a loader fills is filled once per process, and two requests of one visitor may meet two of them. State belongs in Go, or in the database, as it did.
- **They live and die together.** One that ends takes `borgo start` with it, and a restart policy brings all of them back.
- **It is not [more than one instance](more-than-one-instance.md).** There is one front, so one page cache, one relay, one set of limits and nothing to share.

`borgo dev` runs one, whatever the variable says.

## Switched off when idle: Fly, Cloud Run

An app few people visit can run on a platform that stops its container when nobody asks for it and starts it at the next request. It is the image this page builds, with nothing of the platform's in it. borgo writes the platform's file:

```bash
bunx borgo deploy init fly        # fly.toml
bunx borgo deploy init cloudrun   # cloudrun.yaml
```

Each says beside every line why it is there. These are the ones to know about:

| | Fly | Cloud Run |
| --- | --- | --- |
| Who the visitor is | the proxy writes the app's **own** address last in `X-Forwarded-For`. Name it in `BORGO_TRUSTED_PROXIES` (`fly ips list`), or every visitor counts as one | the front end's address is named; the log says so if another one appears |
| Work after the answer: a cached page rendered again, purges, traces | goes on until the machine stops | needs instance-based billing, which the file sets; with the other kind the cpu is taken away between requests |
| An open event stream or websocket | keeps the machine on, and billed | the same, and it is cut after an hour at most; the client opens it again |
| The disk | a volume, held by one machine | memory: use Postgres and a [bucket](storage.md) |

Whichever it is:

- **The first visitor after a pause waits for the start.** What borgo takes of that is [below](#cold-start-measured); the platform's own share comes on top.
- **`borgo.Cron` and `jobs` need an instance that is on.** `deploy init` looks for them in the app, and keeps one on when it finds them.
- **The page cache starts empty**, and so does everything else held in memory. With more than one instance, [each has its own](more-than-one-instance.md).

What stays refused is one invocation per request, the function platforms: the event streams, the relay, the page cache and the supervised shutdown all assume a process that outlives a request. [Why](why.md#why-containers-and-no-functions) has the argument.

## Cold start, measured

From `docker run` to the first `200` of the example's home page, rendered with rows from its SQLite database: **about 0.5 s**, the median of two rounds of five on Docker Desktop, on the same laptop. Making the container is part of it: the render service says it is ready 0.24 s after the container starts. A platform adds its own share, which is not borgo's: finding a machine, and fetching the image where it is not there yet.

## TLS and HTTP/2 at the front

Since 2.0 the front can answer https itself, with no proxy in front of it. It is off unless both variables are set:

```sh
BORGO_TLS_CERT=/etc/borgo/fullchain.pem   # the certificate and its chain, PEM
BORGO_TLS_KEY=/etc/borgo/privkey.pem      # its private key, PEM, readable by the service's user only
PORT=443
```

Under the unit of [systemd, no Docker](#systemd-no-docker), `bunx borgo deploy init tls` writes them as a drop-in, `borgo-tls.conf`, to copy to `/etc/systemd/system/<app>.service.d/tls.conf`:

```ini
# borgo-tls.conf
[Service]
Environment=BORGO_TLS_CERT=/etc/borgo/fullchain.pem
Environment=BORGO_TLS_KEY=/etc/borgo/privkey.pem
# unless the app's .env names a port: that file is read after these lines and wins
Environment=PORT=443
# a port below 1024 as www-data, put back into the bounding set the unit empties
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
# of the ports below 1024, 443 and no other (systemd 249 or later); a PORT
# below 1024 in the app's .env gets a SocketBindAllow= line of its own
SocketBindAllow=tcp:443
SocketBindDeny=1-1023
```

The last five lines are for a service that opens the port itself. Beside [a socket unit](#a-restart-that-refuses-nobody) the drop-in is the two paths alone: the port is the socket's (set it to 443 there), systemd opens it, and the service needs no capability - run `deploy init tls` after `deploy init socket`, with `--force` over a drop-in written before. No certificate and no key is ever written by the command: the file names two paths.

**The capability reaches both halves.** systemd gives `AmbientCapabilities=` to the process it starts, which is Bun, and everything that process starts inherits it: the render service holds `CAP_NET_BIND_SERVICE` for as long as it runs, though the Go front alone opens the port (`grep Cap /proc/<pid>/status` on the unit's processes says so: `CapEff: 0000000000000400` on each). It is the one capability the unit has, and all it allows is listening on a port below 1024 - which a render service made to run somebody else's code could then do on this machine. Bun has no call that gives a capability up, and the front is its child, not its parent. So the drop-in limits what the capability is good for: `SocketBindAllow=tcp:443` with `SocketBindDeny=1-1023` lets the unit's processes bind 443 and no other port below 1024 - port 80 from inside the unit is refused with `Operation not permitted`, tried on systemd 259 - and leaves the ports from 1024 up and the unix sockets as they were. It needs systemd 249 or later on cgroup v2 (`systemctl --version`) and the kernel's cgroup BPF hooks. Without them the unit starts all the same, without the limit - the state described above - and only the journal says so: an older systemd logs `Unknown key name` for the lines, and one that cannot load the limit (some containers, a kernel built without the hooks) logs a warning. `systemctl show <app> -p SocketBindAllow -p SocketBindDeny` shows what is set; a bind of port 80 as the unit's user from inside it shows whether it holds. The limit also means what it says for the app: a port below 1024 other than 443 fails to bind with `EPERM` until a `SocketBindAllow=tcp:<port>` line names it. `borgo deploy init tls` reads the app's `.env` and writes that line for a `PORT` below 1024 it finds there, as a number (`PORT=080` gives `tcp:80`) and only from a line that is `PORT=<digits>` and nothing more - `export PORT=81`, quotes, spaces or a comment after the value are read by systemd's `EnvironmentFile=` in its own way, so for those it adds no line and says so - and prints both facts when it writes the file; code of the app that opened a listener of its own below 1024 - a redirect on port 80 - is refused, which is the aim. **Beside a socket unit nobody holds the capability at all**, because systemd opens the port: that is the deployment to prefer for https at the front - `borgo deploy init socket` first, `ListenStream=443` in `borgo.socket`, then `borgo deploy init tls` - and the drop-in with the capability is for a host where a socket unit is not wanted.

With them the public port speaks TLS and nothing else, HTTP/1.1 and HTTP/2 on the one port; a plain `http://` request to it is answered `400`. With neither set the server is built by the same lines as in 1.x and no request takes a new branch. One alone is refused at startup ([`BORGO_E3110`](errors.md#borgo_e3110)).

**What it is.** Go's `crypto/tls` with its defaults and a floor of TLS 1.2: no cipher list of borgo's own, so the suites and curves are the ones the Go release in `go.mod` ships and they move with it. HTTP/2 is the standard library's, negotiated by ALPN; unencrypted HTTP/2 (h2c) is not enabled on any port. No client certificates, no ACME: the certificate comes from files, and whatever renews them - certbot, acme.sh, your platform's secret mount - stays what it is.

**Renewal needs no restart.** The two files are looked at when a handshake arrives, at most once a second, and read again when the size or the modification time of either changed (a symlink is followed, so the swap certbot makes is seen). The new pair is served from the next handshake on; connections already open keep theirs. A pair that does not load - a certificate without its key, half a file caught mid-write, a certificate already ended while the one held is still good - is **not** served: the one in memory stays, and the log says so once a minute until the files are right ([`BORGO_E3114`](errors.md#borgo_e3114)). At startup there is nothing to fall back on, and a pair that does not load refuses the boot ([`BORGO_E3111`](errors.md#borgo_e3111)); a certificate that loads and has already ended is served with a warning, since refusing would turn a lapsed renewal into an outage of the whole port.

**The key file** is refused at startup when group or others can read it ([`BORGO_E3112`](errors.md#borgo_e3112)): `chmod 600`, owned by the user the service runs as. On Windows the mode says nothing about who can read a file and is not checked.

**Cookies and HSTS follow.** With the two variables set, an unset `SESSION_SECURE` means `1` - under `borgo dev` too - so session and CSRF cookies carry `Secure` and `Strict-Transport-Security` is sent (`BORGO_HSTS` still overrides it). With the halves in two containers the certificate is set in the front's alone: the front says on every request of the link that it serves TLS, and the render service puts `Secure` on the CSRF cookie it mints from the first one - nothing to set twice. `SESSION_SECURE=0` beside them is refused ([`BORGO_E3113`](errors.md#borgo_e3113)). The scheme the app sees is the connection's: `https`, whatever anybody writes in `X-Forwarded-Proto` - on a connection that is TLS at the front no header changes it, a named proxy's included. And with `BORGO_TRUSTED_PROXIES` unset the public port believes no forwarding header at all, loopback included, and says so at boot: the default trust in loopback is for a proxy on the same machine, and here there is none - only tunnels and sidecars nobody named, whose `X-Forwarded-For` would otherwise be every limit by client. A CDN or a balancer in front of the TLS port is named in `BORGO_TRUSTED_PROXIES` as always, and is then believed for the client's address. The internal listener is not the public port: the render service's word for the visitor is believed there as before.

**Port 80 is not borgo's.** Nothing redirects `http://` to `https://`: the process has one public port. After the first visit HSTS does it in the browser; for the first, a redirect at the load balancer or a three-line unit of any web server on port 80 is still needed, and so is the `http-01` challenge if that is how the certificate is renewed.

**WebSockets and event streams.** `/ws` is unchanged: a browser opens `wss://` over HTTP/1.1 on a connection of its own, on the same port. A websocket handshake that arrives as an HTTP/2 request is answered `426` - Go's server does not offer websockets over HTTP/2 - and `borgo.Hijack` answers an error that is `http.ErrNotSupported` there: a stream has no connection to take. `borgo.SSE` and `subscribe` over HTTP/2 are streams of one connection, and stop counting against the browser's six connections per origin.

**Limits on HTTP/2.** One connection carries a hundred requests at once, so a limit that used to need a hundred connections needs one. Since 2.0 one client address holds a share of `BORGO_MAX_INFLIGHT` and of the render places and never all of them - a quarter and eight more: 264 of the default 1,024 requests in flight (the next is answered `429`), 24 of the default 64 renders and never the last one, however low the limit (the next waits for one of its own, then `503`). The share is above anything one browser has in flight; an office behind one address shares it, and a proxy that `BORGO_TRUSTED_PROXIES` does not name - unset, only loopback is believed; a proxy in another container is on a private address, which `private` names - makes every visitor that one address. Everything counted per request is counted per stream: `BORGO_MAX_INFLIGHT`, `BORGO_HANDLER_TIMEOUT`, `BORGO_MAX_BODY`, `BORGO_MAX_BODIES_PER_CLIENT`, the rate limits, and the read and write deadlines, which move with a stream's progress as they do with a connection's. On top of them: 100 concurrent streams a connection (`SETTINGS_MAX_CONCURRENT_STREAMS`), frames of 16 KiB, a header-compression table of 4 KiB, the headers of one request capped at 64 KiB for both protocols on this port (`net/http`'s default is 1 MiB, which a hundred streams a connection would each be allowed; a plain port keeps 1 MiB), a ping after 30 s of silence that closes the connection when unanswered for 15 s, and a write that makes no progress for 30 s closes the connection. A client that opens and resets streams in a loop is disconnected by `net/http` (`GOAWAY`, `ENHANCE_YOUR_CALM`). None of these has a variable: they are the values written here.

**What to watch.** On `/metrics`: `borgo_tls_handshakes_total`, `borgo_tls_handshake_errors_total{reason}` (`eof`, `timeout`, `plain_http`, `version`, `cipher`, `certificate`, `reset`, `other`), `borgo_tls_cert_not_after_seconds` (alert on `- time() < 14 * 86400`), `borgo_tls_cert_reloads_total`, `borgo_http2_errors_total`, and `borgo_http_requests_total` gains the label `proto` (`1.1`, `2`) - only with TLS on, so the series of a deployment that does not use it keep their names. The access log gains `proto` the same way. From 14 days before the certificate ends the log says so once a day; `/readyz` stays ready unless `BORGO_TLS_EXPIRY_READY=1`, which turns it not-ready (`tls-certificate`) for those 14 days - only for a platform where a not-ready instance is replaced by one with a newer certificate, since everywhere else it takes a working site out of rotation two weeks early.

**Behind a proxy as well?** Leave the variables unset and let the proxy terminate TLS, as in the next section: that is still the simpler deployment, it is what `borgo deploy init caddy` writes, and nothing about it changed. HTTP/2 in Go is not free on the server side - on one connection it serves fewer requests a second than HTTP/1.1 over TLS on many - and what it buys is in the browser, on a real network. An api served alone (`borgo.Serve` with no render service) and a [mirror](mirror.md) read the same two variables.

## Reverse proxy

Only the public port needs to be reachable — the Go front answers `/api/*` itself, serves the files, answers `/ws` itself, and forwards the pages to the render service. Compression is built-in — static assets are precompressed to `.gz`/`.br` at build time, dynamic responses are gzipped on the fly — so the proxy should not compress again (no `encode` directive in Caddy, `gzip off` is nginx's default). `borgo deploy init caddy` (or `nginx`) writes these configs into your project — `Caddyfile` and `site.conf` respectively — templated with your app's name and port; an existing file is never overwritten unless you pass `--force`. Caddy gives you TLS in one block, and the rest of it is the policy nginx has to spell out longhand:

```caddy
{
    servers {
        # caddy has no timeouts of its own: a client that sends its headers
        # a line every few seconds is kept for as long as it likes. a body is
        # borgo's to bound, by its progress and by how many one address sends
        timeouts {
            read_header 10s
            idle 2m
        }
    }
}

example.com {
    # local CA, no ACME, no network. delete when the domain above is real.
    tls internal
    # borgo.Bind reads at most 1 MiB; a route that takes more uses
    # borgo.BindMax, and this line has to be raised with it.
    request_body {
        max_size 1MiB
    }
    reverse_proxy localhost:3000 {
        # written from the peer, never from what the client sent
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
    }
}
```

nginx needs the upgrade headers for WebSockets, SSE left unbuffered, and the forwarding headers it does not add on its own — the same body cap and the same two headers, so that the two files describe one app and not two:

```nginx
# at http level, which is where sites-enabled is included from: `Connection:
# upgrade` belongs on a request that asked to upgrade and on no other. A fixed
# value sends it on every proxied request, which stops nginx from keeping the
# upstream connection alive and hands borgo a hop-by-hop header to strip. The
# empty branch makes nginx omit the header entirely on ordinary requests.
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      '';
}

server {
    listen 443 ssl;
    server_name example.com;
    server_tokens off;

    # borgo.Bind reads at most 1 MiB; a route that takes more uses
    # borgo.BindMax, and this line has to be raised with it.
    client_max_body_size 1m;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        # written from the peer, never from what the client sent
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

**`tls internal` is why the file runs offline, and it is the line you delete.** Caddy's automatic HTTPS has no local mode to fall back to: a site block naming `example.com` with no `tls` directive is not a placeholder waiting to be filled in, it is a real ACME order placed against Let's Encrypt, for a domain you do not own, from your account — and Caddy retries that failure for thirty days while serving nothing. Rate limits are counted per requesting account, so the bill for trying our example arrives at your name. So the generated `Caddyfile` issues from Caddy's own local CA and reaches no network at all: `caddy run --config Caddyfile` works as written, and the first run offers to add that CA to your trust store (decline it and your browser warns; nothing else changes). Going live is two edits in adjacent lines — your domain in place of `example.com`, and delete `tls internal` — after which Caddy obtains and renews a public certificate on its own. Leave the line in on a real domain and you serve a certificate no browser trusts, which is loud, local and one line from fixed; that is the failure this default prefers. `caddy adapt` shows which of the two you have: with the line, the adapted config carries `"issuers":[{"module":"internal"}]`; without it, no `tls` app at all, which is Caddy's way of saying *the public default*.

**The body cap is the app's, not a number.** `borgo.Bind` reads at most 1 MiB and answers `413` above it (`borgo.BindError` picks the status); a route that legitimately takes more declares it with `borgo.BindMax`, and then the proxy line moves with it. A proxy that lets more through does not make the app accept more — it only moves the refusal one hop later, into a Go handler, where nothing in the proxy's logs explains it. `BORGO_MAX_BODY` (32 MB) is a different ceiling: the most the Go front will *read* on the public port, not what a handler will decode. It is counted byte by byte as the body arrives, so how the body is framed does not change where the refusal happens.

**Neither header is the client's to write.** borgo believes `X-Forwarded-For` and `X-Forwarded-Proto` from a peer in `BORGO_TRUSTED_PROXIES` and from nobody else — and from that peer it believes them: the client address in your logs and the scheme a WebSocket `Origin` is compared against come from those headers. Both generated configs write `X-Real-IP` and `X-Forwarded-For` from the peer they read the request from — `$remote_addr` in nginx, `{remote_host}` in Caddy — and neither appends to, or passes through, what arrived. An inbound `X-Real-IP` is a header anyone on the internet can send, and nothing downstream can tell it from a real one; `$proxy_add_x_forwarded_for`, which nginx used to use here, keeps the client's invention as the *first* entry of the chain, which is the entry most code reads.

**Where the proxy runs decides what to set.** On the same machine as a borgo started by `borgo start` or systemd, the proxy is on loopback and is believed with nothing set. The app in a container is another matter: a proxy on the host reaches it from the docker bridge's gateway, and one in the same compose file from its own address on the compose network - both private addresses, and since 1.5.0 a private address is not believed unless `BORGO_TRUSTED_PROXIES` names it (`172.16.0.0/12` covers docker's default networks, `private` every private range). Unnamed, every visitor is counted as the proxy - one sign-in limit for all of them - and the first such request says so in the log. The generated compose files publish the container's port on `127.0.0.1:3000:3000`, so nobody reaches the app around a proxy on the same machine; a proxy on another machine needs the port on an address it can reach - [the opt-out](#docker-one-container-recommended) - and a firewall that lets that proxy in and nobody else.

Behind a proxy that is not this one — a CDN, a load balancer, another nginx — `$remote_addr` is that proxy and the headers describe *it*, not the client. Then, and only then, tell your proxy which hop to trust: `set_real_ip_from` plus `real_ip_header` in nginx, `trusted_proxies` in Caddy — and name that hop in `BORGO_TRUSTED_PROXIES`.

A CDN in front also says where the visitor is — `CF-IPCountry`, `CloudFront-Viewer-Country` — and `BORGO_COUNTRY_HEADER` names the header for [`borgo.Country`](middleware-and-authorization.md#the-visitors-country). Both generated configs pass request headers through as they arrived, so that one reaches borgo from the CDN; it is believed because the proxy is trusted, which is why the origin must answer the CDN alone. Without a CDN, `BORGO_GEOIP_DB` names a country database on the machine: in a container, mount it read-only beside the app (`-v /srv/geo:/geo:ro`, `BORGO_GEOIP_DB=/geo/country.mmdb`) and renew it on the host.

Behind https, set `SESSION_SECURE=1` so session cookies carry the `Secure` attribute. Responses marked with `borgo.Cache` carry ordinary `Cache-Control` headers — see [Caching](#caching) below.

**The public port listens on every interface unless `BORGO_HOST` names one.** With the proxy on the same machine, `BORGO_HOST=127.0.0.1` makes the app reachable through the proxy and no other way, whatever the firewall says: a request that skipped the proxy would also have skipped its body cap and its TLS. The value is an IP address. A host name is refused at boot — `borgo: BORGO_HOST="localhost" is not an IP address` — because a name is resolved once, at start, and the port would listen on whichever of its addresses came first. Leave it unset in a container: a published port reaches the container on its own interface, not on its loopback, and the healthcheck `deploy init compose` writes probes `127.0.0.1`. The api's internal listener is on `127.0.0.1` whatever this is set to.

### What you can remove from your reverse proxy

Redirects between names and spellings were the proxy's because borgo had no word for them. From 1.4 it has, in [`redirects.ts`](pages-and-routing.md#hosts), and a proxy that only moves names can lose those blocks:

```caddyfile
# before: three site blocks, two of them redirects
www.example.com {
    redir https://example.com{uri} permanent
}
example.dev, www.example.dev {
    redir https://example.com{uri} permanent
}
example.com {
    reverse_proxy localhost:3000
}

# after: one block serving every name; redirects.ts says where each goes
example.com, www.example.com, example.dev, www.example.dev {
    reverse_proxy localhost:3000
}
```

```ts
// redirects.ts
import { defineHosts } from "borgo-framework";

export const hosts = defineHosts({
  redirects: [
    { from: "www.example.com", to: "https://example.com", status: 308 },
    { from: "example.dev", to: "https://example.com", status: 308 },
    { from: "*.example.dev", to: "https://example.com", status: 308 },
  ],
});
```

The names still have to reach borgo: the proxy holds their certificates, so each one stays in its site block - or `server_name` - and only the `redir` goes. A `rewrite` or `redir` that adds or strips a trailing slash goes too, for [`trailingSlash`](pages-and-routing.md#the-trailing-slash), and so does one that sends an old path to a new one, for [the table](pages-and-routing.md#redirects). What borgo answers is in the access log, with the `to` it sent each request to, and in the tests the app already has.

What stays with the proxy: TLS and the http to https redirect - borgo is told the scheme by the proxy and never sees the plain request - the body cap, the forwarding headers above, and anything that is not about this one app, such as a name another app is served under. The hosts are read at boot from `.borgo/site.json`, so they hold from the first request, `/api` and the files included. A move during a rollout is a `307` until it is right - a `308` or a `301` is kept by every browser that saw it.

## Static export

`borgo export` prerenders every statically exportable page into `dist/site/`: plain HTML next to the built assets, precompressed siblings included. Pages that ask for no data export as-is. A page whose components ask the api with [`useApi()`](typed-bridge.md#in-a-server-component), or that has a loader, opts in with `export const prerender = true`, and is left out, by name, when it does not: what they ask for is asked once, at export time and as nobody, against a temporary api process, so exporting needs the Go toolchain just like `borgo build` (borgogen runs, a scratch api binary is compiled and booted on an ephemeral port). Do not opt in a page that shows what is each visitor's: a file is one for everybody. Dynamic routes list their param sets:

```tsx
// pages/tasks/[id].tsx
import type { PrerenderContext } from "borgo-framework";

export const hydrate = false;
export const prerender = true;
export const prerenderPaths = async ({ api }: PrerenderContext) => {
  const { tasks } = await api("GET /api/tasks");
  // a nil Go slice is null on the wire, so the generated type is
  // Array<Task> | null - see the typed bridge
  return (tasks ?? []).map((task) => ({ id: task.ID }));
};
```

A server page is exported with the code of its client components and islands, and with none where it has none; pages that hydrate whole carry their chunks and hydrate against the exported props (client-side navigation falls back to plain page loads — there is no server to ask for props). A `pages/_404.tsx` exports as `dist/site/404.html` — the filename most static hosts pick up as their error page automatically. A page `middleware.ts` can reach is skipped, since a static host would serve it without the guard, and the line printed for it names the matcher entry that reaches it. So is `404.html` when the matcher can reach an address no page answers: the 404 page guards nothing itself, but under `borgo start` such an address meets the guard before it, and a static host would serve `404.html` there with no guard at all. Its line names the entry too - an entry with a parameter or a catch-all (`/w/:slug/:path*`) always can, a fixed one (`/billing`) when no page lives there - and no `404.html` is written, so the host's own not-found page answers missing addresses. There is no switch to export it anyway: serve the app with `borgo start` to keep the guard, or take out of the matcher a fixed entry that names no page. Everything else is skipped, with the reason printed.

Any static file server can host the result — for nginx the one-liner is `try_files`, plus `error_page` for the exported 404:

```nginx
server {
    listen 80;
    root /srv/my-app/dist/site;
    error_page 404 /404.html;
    location / { try_files $uri $uri/index.html =404; }
}
```

[`sitemap.ts`, `robots.ts` and `feeds.ts`](sitemaps-and-feeds.md#borgo-export) are written as `dist/site/sitemap.xml`, `robots.txt` and each feed at its path; an address the sitemap lists that the export has no page for is left out of it, and said.

[`redirects.ts`](pages-and-routing.md#redirects) is written as `dist/site/_redirects`, in the format Netlify and Cloudflare Pages read: `/blog/:slug /articles/:slug 301`, a catch-all as `*` and `:splat`, an entry with `override` forced with `!` since those hosts serve an existing file first. A `_redirects` of your own in `public/` is kept, after the table. The `hosts` and `trailingSlash` of `redirects.ts` are not written there: a static host has its own settings for the names it answers to and for the slash, and those are the ones to set. A form that posts to `/_theme`, which [theme.ts](theme.md#borgo-export)'s `<ThemeToggle />` writes, has no server to answer it either. Check on your host that the query string is carried, and that a `[...name]` - one segment or more - is not also matched by the bare prefix, which `*` may be. A host that reads no such file needs the table written in its own terms; for nginx, a `location` per entry:

```nginx
location = /about-us { return 308 /about$is_args$args; }
location ~ ^/projects/([^/]+)$ { return 308 /work/$1$is_args$args; }
```

The [fonts](fonts.md) of `fonts.ts` are in `dist/site/assets` with the chunks, under names that change with their bytes, and every exported page links them: a host can serve all of `/assets/` with a year of `Cache-Control`.

So are the sizes of the [images](images.md) of `images/`, every file each exported page's `<picture>` names, under the same kind of name.

An exported site is pages only: [form actions](pages-and-routing.md#form-actions), [SSE and WebSocket topics](realtime.md) need the running borgo servers (`borgo start`). Which pages ship JavaScript is as under `borgo start`: [what reaches the browser](client-navigation.md).

## Caching

`borgo.Cache(w, 5*time.Minute)` sets `Cache-Control: public, max-age=300` (optional second argument adds `stale-while-revalidate`); `borgo.NoCache(w)` sets `no-store` for anything personalized. A reverse proxy in front turns these headers into actual caching — enable `proxy_cache` in nginx or `cache` in Caddy plugins if you want the proxy to serve them.

A CDN in front - the build's files from its nodes, the shared pages kept there too, a purge on every `borgo.Revalidate` - is [behind a CDN](cdn.md): three variables, off unless set, with ready-made settings for Bunny and Cloudflare.

Rendered HTML has its own cache: pages that export `revalidate` are rendered once and shared — see [cached pages](pages-and-routing.md#cached-pages). Two deployment notes belong here. The copies persist under `.borgo/cache/html` (`BORGO_CACHE_DIR` moves it), keyed to the build that rendered them, so a restart on the same build boots warm and a redeploy sweeps them — mount the directory as a volume if you want the warmth to survive a container replacement, and nothing breaks if you do not. And the cache is per instance: `borgo.Revalidate`/`RevalidateTag` drop copies in the process they are called in — the cache lives in the Go front, beside your handlers — so with several instances behind a load balancer each holds its own copies and the invalidation reaches only the instance whose handler made the call — keep `revalidate` windows short in that layout, or invalidate against each instance.

## systemd, no Docker

Build on the server (`bun install && bun run build`) - and after every rebuild [`borgo reload`](#a-new-build-without-a-restart), or `systemctl restart` the unit when Go changed, since a running `borgo start` keeps serving the build it has - then drop in a unit — `borgo deploy init systemd` writes this file as `borgo.service`, with your app's name and ports filled in:

```ini
[Unit]
Description=my-app (borgo app)
After=network.target

[Service]
WorkingDirectory=/srv/my-app
# absolute path is systemd's rule, not borgo's: check yours with `command -v bun`.
# the official installer writes ~/.bun/bin/bun, which is not readable by User=
# below - copy or symlink it somewhere system-wide, or point this line at it.
ExecStart=/usr/local/bin/bun run start
Environment=NODE_ENV=production
Environment=PORT=3000
# the api's listener, loopback-only: the render service beside it calls
# this for every loader. Set it to keep it off a port something else wants
Environment=API_PORT=3501
# secrets stay in the app's gitignored .env and never in this file. the
# leading dash tolerates its absence; what the file sets wins over the
# Environment= lines above, which is why the ports come from it too.
EnvironmentFile=-/srv/my-app/.env
# bun's outbound fetch pool defaults to 256 and is fixed at boot: it
# ceilings how many loader calls the render service can have in flight
Environment=BUN_CONFIG_MAX_HTTP_REQUESTS=16384
Restart=on-failure
User=www-data

NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
ProtectKernelModules=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
SystemCallArchitectures=native
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
# nothing here needs a capability: not root, and the port is above 1024.
CapabilityBoundingSet=
UMask=0077
# the app writes only under its own directory; anywhere else it writes
# (a database, a cache) has to be listed here too, or the write fails.
ReadWritePaths=/srv/my-app

[Install]
WantedBy=multi-user.target
```

**The unit holds no key.** It used to: with no `SESSION_SECRET` in your `.env`, `deploy init` wrote a real 48-character one straight into `borgo.service`, in your project directory, next to the `.env` that `create-borgo` goes out of its way to gitignore *and* dockerignore — and in neither ignore file itself. One `git add .` commits it; one `docker build` bakes it into a layer; `systemctl show` prints it to anyone who can run it. So the key lives in the `.env` and the unit is told to read that file, which is what `EnvironmentFile=` is for. The leading `-` means "start anyway if it is not there", so an app that signs nothing needs no file at all. `deploy init systemd` also adds `borgo.service` to `.gitignore` and `.dockerignore`, because the file is deployment-local either way — the host's paths, the host's user — and because it is the file you would hand-edit if you ever did want an `Environment=` line of your own.

Nothing else about the unit varies with the machine it was generated on: both branches used to differ by a comment block and a live key, and an artefact that changes with its surroundings is one whose review tells you nothing about the next one.

If the app has no key yet, the command prints one for you to append to `.env` — a terminal is not a file anything commits. It has to be 32 characters or more: shorter is not a weak key but a refusal, and `borgo.Serve` exits at startup rather than signing with it, so the unit would restart-loop instead of serving.

**And it is hardened.** A public service running as `www-data` with no `[Service]` restrictions at all scored **9.0 UNSAFE** under `systemd-analyze security`; the set above brings the same unit to **3.2 OK**. None of it costs the app anything it does — it renders pages, proxies to a local api, and writes only under its own directory. Two lines are worth knowing before you edit:

- `ProtectSystem=strict` makes the entire filesystem read-only, so `ReadWritePaths=` names the one place the app may write. Storing a database or a cache anywhere else? Add that path there, or the write fails with `EROFS`.
- `MemoryDenyWriteExecute` is deliberately **not** in the list. Bun JITs, and it would stop the service from starting at all.

Check your own edits with `systemd-analyze verify ./borgo.service` and `systemd-analyze security --offline=true ./borgo.service` before you copy the file into `/etc/systemd/system/`.

Do not drop the `BUN_CONFIG_MAX_HTTP_REQUESTS` or the `NODE_ENV` line when you edit the unit. Without either, `borgo start` re-execs itself to set it, which works but gives systemd a supervisor process in front of the server for no reason; with it, the unit is one process tree with the pool already sized.

`borgo start` exits when the Go process dies, and `Restart=on-failure` brings both back.

## Health and metrics

Point the uptime monitor at `/healthz` on the public port — it returns `{status, uptime, render}`, the Go front probing the render service behind it with a short timeout whose answer is shared for a second. The answer is always HTTP 200: `status` is `"ok"` or `"degraded"` and `render` is `"reachable"` or `"down"`, so a monitor that only checks the status code will never fire — match on the body. The api needs no probe of its own: it is the process answering.

`borgo deploy init compose` writes exactly that check into the file, because `restart: unless-stopped` only ever sees the process *exit*: a Go front that is alive and answering `"degraded"` is a container docker considers perfectly fine. These are the values it writes, and they are the values on this page on purpose — two numbers that drift apart are worse than one:

```yaml
healthcheck:
  # /healthz answers 200 even when the render service is down - the
  # state is in the body. bun is the runtime image's own binary, so no
  # curl needed.
  # with BORGO_TLS_CERT and BORGO_TLS_KEY set in this container the
  # probe asks https by itself, without checking the certificate: it
  # asks 127.0.0.1, which no certificate names - never do that for an
  # address a network is on the way to. A redirect is not followed: it is
  # an error, so the answer is this container's or nobody's
  test: ["CMD", "bun", "-e", "const s=process.env.BORGO_TLS_CERT&&process.env.BORGO_TLS_KEY;fetch((s?'https':'http')+'://127.0.0.1:3000/healthz',{redirect:'error',...(s?{tls:{rejectUnauthorized:false}}:{})}).then(r=>r.text()).then(t=>process.exit(t.includes('\"status\":\"ok\"')?0:1)).catch(()=>process.exit(1))"]
  interval: 30s
  timeout: 5s
  start_period: 20s
  retries: 3
```

`start_period` is the app's boot budget: failures inside it do not count against `retries`. Know what this buys and what it does not — docker marks the container **unhealthy** and stops there. It does not restart it, and neither does `restart: unless-stopped`, which reacts to exits only. What the state does do is show up in `docker ps`, gate a `depends_on: {condition: service_healthy}`, and give an orchestrator (Swarm, Kubernetes, a compose-aware watchdog) something true to act on.

### Readiness: /readyz

`/healthz` says the process is alive and says it with `200` whatever else is true, because a monitor reads its body. A load balancer does not read bodies. `/readyz`, on the same port, is for the balancer — a status that means *send me requests* or *do not*:

| Answer | When |
| --- | --- |
| `200 {"status":"ready"}` | the render service is reachable and every check the app registered passes |
| `503 {"failed":["database","render"],"status":"unready"}` | a registered check failed, or the render service did not answer; `failed` names which, sorted, with `render` last |
| `503 {"status":"draining"}` | the process has been told to stop — see [shutdown](#shutdown-and-zero-downtime-redeploys) |

It names what failed and never why: the endpoint answers anyone, and the reason is in the log, written once when a check starts failing (`borgo: not ready: database: …`) and once when it passes again, not once per probe.

A check is the app's, registered before `Serve`:

```go
// pingDatabase stands for your driver's ping, db.PingContext(ctx) with database/sql
func pingDatabase(ctx context.Context) error { return nil }

func init() {
	borgo.Ready("database", pingDatabase)
}
```

- **It runs when `/readyz` is probed**, so it is a ping and not a query. The checks run side by side and each has two seconds: one that has not answered by then counts as failed and is not waited for, so a database that is down still gets the balancer its `503` in time. Probes that arrive while a check is running wait on that one run and do not start another. A check that panics has failed.
- **Register only what this instance cannot serve without.** A failing check takes the instance out of rotation. A mail relay or a search index the app can do without for a while is not a readiness check; with one instance, a check on anything optional turns a degraded app into an unreachable one.
- **An api served alone** has no render service to wait for: its `/readyz` reports the registered checks and draining, and nothing else.

Point the balancer's health check at `/readyz` and keep the uptime monitor on `/healthz`: the first decides where requests go, the second tells somebody.

Set `BORGO_METRICS=1` and the Go front also serves `/metrics` in Prometheus text format, hand-rolled, zero dependencies:

- `borgo_http_requests_total{route, status}` — counter by route pattern and status code
- `borgo_http_request_duration_seconds{route, le}` — histogram, buckets `0.005 0.025 0.1 0.5 1 5`
- `borgo_process_uptime_seconds` — gauge

Route labels are the matched route *pattern*, not each concrete URL — and the pattern is the router's colon form, so `pages/tasks/[id].tsx` is labelled `route="/tasks/:id"`, never `/tasks/[id]` and never `/tasks/7`. After 100 distinct routes new ones fold into `route="other"`, so cardinality stays bounded.

Since 1.1 the page also says how close the process is to its limits, which is what an alert is written against:

- `borgo_http_requests_in_flight` — gauge: requests being served now, open streams included
- `borgo_websocket_connections`, `borgo_websocket_connections_max` — gauges: sockets the relay holds, and `BORGO_MAX_SOCKETS` (`0` for no limit)
- `borgo_event_streams`, `borgo_event_streams_max` — gauges: streams `borgo.SSE` holds, and `BORGO_MAX_STREAMS`
- `borgo_hijacked_connections`, `borgo_hijacked_connections_max` — gauges, since 2.0: connections Go handlers [took](realtime.md#taking-the-connection) and have not closed, and `BORGO_MAX_HIJACKED`. They have no deadline of borgo's, so a number that only grows is a handler that does not close what it takes
- `borgo_tls_handshakes_total`, `borgo_tls_handshake_errors_total{reason}`, `borgo_tls_cert_not_after_seconds`, `borgo_tls_cert_reloads_total`, `borgo_http2_errors_total` — since 2.0, only when [the front serves TLS](#tls-and-http2-at-the-front); `borgo_http_requests_total` then carries `proto` (`1.1` or `2`)
- `borgo_live_pages_total`, `borgo_live_parts_total{result}` — counters, since 2.0, only once one was served: visits answered with a kept page and its [live parts](kept-components.md), and those parts by how each came, `in_place`, `late` or `failed`. A `failed` one showed its fallback and is in the log
- `borgo_hijacks_total{result}` — counter, since 2.0: each attempt of a handler to take its connection, by how it ended: `ok`, `committed`, `body`, `cap`, `client`, `shutdown`, `unsupported`
- `borgo_api_requests_in_flight`, `borgo_overload_refusals_total`, `borgo_handler_timeouts_total` — the [in-flight cap and the handler timeout](#a-cap-on-requests-in-flight-and-a-time-for-a-handler): requests counted against the cap now, requests refused past it, handlers that ran past their time
- `borgo_panics_total` — counter: handlers that panicked and were answered `500`
- `borgo_navigation_documents_total{reason}` — counter, since 2.0, only with `BORGO_NAVIGATION`: navigations of a tab that loaded a document where data could have done, as the tab reports them. `cold`: a page the tab had not shown, clicked at once, by rule. `build`: a tab older than the deploy. `hydrate`, `entry`, `address`, `elsewhere`: the page is not one that comes as data. `network`, `answer`: no answer, or not one of borgo's, such as a proxy's error page. `error`, `truncated`: the page failed, or its answer broke off. `over`: a page that opens over the one on screen, where the layout does not show the slot it goes in. Any other word names what could not be drawn from the data ([the list](design/navigation-format.md#6-when-a-document-is-loaded-instead)): one that keeps rising is worth reporting. Every client can send it
- `borgo_build_info{build}` — gauge, since 2.0: always `1`; the label is the build of the pages being served
- `borgo_reloads_total{result}` — counter, since 2.0: [reloads](#a-new-build-without-a-restart) the front was asked for, `served` or `refused`. One that was refused earlier, by the checks of the build or because the new pages did not start, never reached the front: it is in the log and in the command's exit code
- `borgo_bridge_skew_total{route}` — counter, since 2.0: api calls from a page, or a render service, [built with another bridge](typed-bridge.md#two-builds-that-meet). It rises at a deploy that changed the api and stops when the last old tab is gone. Every client can send the header, so a rise with no deploy behind it is somebody's script
- `borgo_login_refusals_total` — counter: sign-ins answered `429` by the attempt limit
- `borgo_ws_handshake_refusals_total` — counter: websocket handshakes answered `429` past `BORGO_WS_HANDSHAKES_PER_CLIENT` or `BORGO_WS_HANDSHAKES_PER_SESSION` (1.5.0)
- `borgo_ws_refusals_unlogged_total` — counter: refused `/ws` handshakes whose log line was not written - one line a client in ten seconds, ten a second in all (1.5.0)
- `borgo_ws_kept_topics`, `borgo_ws_kept_bytes` — gauges, since 2.0: the topics [`borgo.Keep`](realtime.md#a-topic-that-can-be-resumed) holds a history for, and the bytes of their events, against `BORGO_REALTIME_KEEP_TOPICS` and `BORGO_REALTIME_KEEP_BYTES`
- `borgo_ws_resumes_total{result}` — counter, since 2.0: subscriptions that came back with a position, by how it ended - `recovered`, `too_old`, `epoch`, `token`, `cut`, `too_large`. Many `too_old` say the history is too short for the app's reconnects; `epoch` after a deploy is every client refetching once
- `borgo_ws_replayed_events_total`, `borgo_ws_replayed_bytes_total`, `borgo_ws_kept_evicted_topics_total`, `borgo_ws_kept_evicted_bytes_total` — counters, since 2.0: what resumes were sent again, and what was let go of to stay within the bounds of the process
- `borgo_ws_revocations_widened_total` — counter, since 2.0: revocations by `borgo.Disconnect` that cut the history of a whole topic because they could not be kept for one reader - a socket with no session, or more than `BORGO_REALTIME_KEEP_READERS` readers (65,536) disconnected within a day - and the `borgo.ForgetFor` calls past the 256 a day that are remembered, each of which ends every token of the process
- `borgo_sse_resumes_total{result}` — counter, since 2.0: streams of a kept `SSEHub` that came back with a `Last-Event-ID`, `recovered` or `reset`
- `borgo_go_goroutines`, `borgo_go_heap_bytes` — gauges from the Go runtime
- `borgo_image_remote_fetches_total{result}`, `borgo_image_remote_bytes_total` — counters, since 2.0 and only once a [picture of another site](images.md#a-picture-from-another-site) was fetched: the fetches `/_image` made by how they ended (`ok`, `not_modified`, `refused`, `not_found`, `denied` for a `401`, `403` or `451`, `failed`, `too_large`, `not_image`, `timeout`, `busy`, and `limited` for a visitor past the fetches one visitor gets) and the bytes they brought. `refused` rising is a name on the list that resolves where pictures are not fetched from, or a redirect off the list: worth an alert

Since 1.4, an app with [scheduled jobs](cron.md#metrics) has `borgo_cron_runs_total`, `borgo_cron_skipped_total`, `borgo_cron_running`, `borgo_cron_last_success_timestamp_seconds`, `borgo_cron_last_duration_seconds` and `borgo_cron_next_run_timestamp_seconds` too, labelled by the job's `name`.

An app adds counters of its own, written out after borgo's:

```go
var ordersPlaced = borgo.NewCounter("orders_placed_total", "orders that reached payment")

func placeOrder(w http.ResponseWriter, r *http.Request) {
	ordersPlaced.Inc()
	w.WriteHeader(http.StatusAccepted)
}
```

A name is lower-case letters, digits and underscores. One that starts with `borgo_`, or is made twice, panics when the package initialises, where a typo is cheap. `Add` ignores a negative number: a counter does not go down.

New in 1.6, a number that does go down is a gauge, read when `/metrics` is, and a time is a histogram, which is what a p95 is asked of:

```go
// called once, from main
func registerGauges(pool *sql.DB, queue *jobs.Queue) {
	// a number this process holds in memory
	borgo.NewGauge("db_connections_in_use", "connections of the pool in use", func() int64 {
		return int64(pool.Stats().InUse)
	})

	// one number per value of a label
	borgo.NewGauges("jobs_waiting", "jobs ready to run, per kind", "kind", func(ctx context.Context) (map[string]int64, error) {
		counts, err := queue.Counts(ctx)
		if err != nil {
			return nil, err
		}
		waiting := map[string]int64{}
		for _, c := range counts {
			if c.State == "ready" {
				waiting[c.Kind] = int64(c.N)
			}
		}
		return waiting, nil
	})
}

// the upper bounds, in the unit the name says
var importTook = borgo.NewHistogram("import_duration_seconds", "how long an import took", 1, 5, 30, 120, 600)

func runImport(ctx context.Context, importFiles func(context.Context) error) error {
	defer func(began time.Time) { importTook.Observe(time.Since(began).Seconds()) }(time.Now())
	return importFiles(ctx)
}
```

`histogram_quantile(0.95, rate(import_duration_seconds_bucket[1h]))` is what 95 imports in a hundred stayed under, as finely as the bounds are set. `Observe` allocates nothing and may be called from anywhere; a value that is not a number, or is infinite, is ignored.

A gauge's function is called by each scrape and may be called from several goroutines. The gauges are read together and have two seconds between them: one that fails, panics or takes longer is left out of the page that time - a number that is not known is not `0` - with a line in the log at most once a minute, and the rest of `/metrics` is written. One that ran past its time is not called again until it returns. A labelled gauge is for a small set: past 100 values the largest 99 are named and the rest are summed under `other`. A number read from a database every instance shares, as `jobs_waiting` is, is the same on all of them: take `max` over the instances, not `sum`.

**`/metrics` is not for the internet to read.** It lists every route of the app and what each is doing. Without a token, the rule is that a scraper which reaches the port itself is answered and a request that came through a proxy is answered `404`, as if metrics were off. What borgo takes for a proxy depends on whether you named yours:

- **`BORGO_TRUSTED_PROXIES` set**: every request from a peer the list names is refused, whatever it carries. You said those are the proxies, so what comes from one of them came from outside.
- **`BORGO_TRUSTED_PROXIES` unset**: a proxy may still be on loopback or a private network - since 1.5.0 its headers are not believed there unless named, but it is still forwarding the internet - and a scraper on the same network is a private peer too. What tells the two apart is what a proxy adds: a request from such a peer is refused if it carries `X-Forwarded-For`, `Forwarded`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-Port`, `X-Real-IP`, `Via` or one of the client-address headers the CDNs write, and answered if it carries none.

That covers the layouts on this page, where the proxy is on loopback or a private range and writes `X-Forwarded-For`. Two cases it does not cover. A proxy that adds no header of its own cannot be told from a scraper. And a request from an address the list does not trust is answered, since it is not a proxy's: on a port the internet reaches directly, `/metrics` is public. For either, and for a scraper whose own address is in the list you set, use a token:

```bash
BORGO_METRICS_TOKEN="$(openssl rand -hex 32)"
```

With a token set, `/metrics` answers a request carrying `Authorization: Bearer <token>` — Prometheus's `authorization` block with `credentials` sends exactly that — and answers `404` to every other, wherever it came from.

### Web Vitals from real visitors

What the server measures is how long it took to answer. What a visitor waits for is what their browser did with the answer: when the largest thing on the page was painted, how far the page jumped while it loaded, how long a tap took to show. `BORGO_VITALS=1` measures those in the browsers of the people using the site, and writes them on `/metrics` beside the rest:

```bash
BORGO_METRICS=1
BORGO_VITALS=1
# optional: one page view in ten reports; unset, every one
BORGO_VITALS_SAMPLE=0.1
```

The render service writes a script of under 2 kB into the head of every document - a page that hydrates and a page that ships no JavaScript alike - under the document's [nonce](security.md#content-security-policy). It measures the five metrics [web.dev](https://web.dev/articles/vitals) defines, the way the `web-vitals` library does and without it:

| Metric | What it is | Good up to | Poor past |
| --- | --- | --- | --- |
| LCP | when the largest image or text block was painted, until the visitor first pressed a key or a pointer | 2.5 s | 4 s |
| INP | how long the slowest interaction took to paint, near the 98th percentile: one interaction in fifty is left out as an outlier | 200 ms | 500 ms |
| CLS | how far the page moved under the visitor, the largest burst of layout shifts not caused by their own input | 0.1 | 0.25 |
| FCP | when anything was first painted | 1.8 s | 3 s |
| TTFB | when the first byte of the document arrived | 0.8 s | 1.8 s |

A prerendered page is measured from the moment it was shown. When the page is first hidden - the tab switched, the browser closed, another page loaded in its place - the script posts what it has, once, to `POST /_vitals` on the page's own origin: a `fetch` with `keepalive`, which outlives the page, and with `credentials: "omit"`, so no cookie goes with it. It sends the path the page was loaded at, the numbers, and the device: `mobile` where the main pointer is coarse and cannot hover - a phone, a tablet - and `desktop` otherwise, read from the screen and never from the user agent. A page view the sample leaves out runs nothing past the toss of a coin.

The front answers `/_vitals` itself, as it answers `/metrics`: ahead of the pages and of `api/middleware.go`. A name `redirects.ts`'s `hosts` moves is redirected first, as its pages are. It takes a report of at most 1 KiB, `204` with nothing in it, and refuses with a `4xx` what is not one: another method (`405`), a request a browser says came from another site, `Sec-Fetch-Site` other than `same-origin` or, where the browser sends none, an `Origin` that is not the host asked for (`403`), a larger body (`413`), more than 30 reports in a minute from one client (`429` with `Retry-After`; an IPv6 address counted by its `/64`), and a body that is not a path and numbers within reason - a time is at most two minutes, a CLS at most 100 - (`400`). Each report is filed under the route pattern of the page its path is, the label the request series use, `route="/blog/:slug"`, or `other` for an address no page answers; after 100 patterns the rest fold into `other` too, as the request series do. The path itself is never written down.

On `/metrics`, one histogram per metric, by `route` and `device`, times in seconds. In an app with [`sites.ts`](sites.md) each series has a `site` label as well, the id of the site the report's request was for, decided from its `Host` as every request's is: a site's pages are measured apart from another's, and the ids are the table's, so the label is as bounded as `sites.ts`. Without `sites.ts` there is no `site` label, and the series are the ones above.

- `borgo_web_vitals_lcp_seconds`, `borgo_web_vitals_inp_seconds`, `borgo_web_vitals_fcp_seconds`, `borgo_web_vitals_ttfb_seconds`, and `borgo_web_vitals_cls`, which has no unit
- `borgo_web_vitals_reports_total` — counter: reports taken
- `borgo_web_vitals_refused_total{reason}` — counter: reports refused, as `method`, `cross_site`, `too_large`, `rate_limited` or `malformed`

The buckets hold both thresholds of each metric, so the share of good page views is one bucket over the count, exactly, and the 75th percentile web.dev rates a site by is a `histogram_quantile` away:

```promql
# the share of page views with a good LCP, per route, phones only
sum by (route) (rate(borgo_web_vitals_lcp_seconds_bucket{le="2.5",device="mobile"}[1d]))
  / sum by (route) (rate(borgo_web_vitals_lcp_seconds_count{device="mobile"}[1d]))

# the 75th percentile of INP, per route
histogram_quantile(0.75, sum by (route, le) (rate(borgo_web_vitals_inp_seconds_bucket[1d])))
```

A page with no interaction reports no INP, and a browser that cannot measure a metric - one without the Largest Contentful Paint or the Event Timing API - reports none of it rather than a zero, so each histogram counts the page views that measured it. Sampling cuts the counts, not the shape: with `BORGO_VITALS_SAMPLE=0.1` the counts are a tenth of the page views and the shares are the same.

**Nothing personal is kept.** No cookie is sent or set, no user agent is read, and the address of the visitor is not stored: the rate limit counts by a hash of it under a key made at each boot and never written anywhere, for one minute. A report is a path, a device class and five numbers, and the path becomes a route pattern before anything is counted. It cannot tell you which visitor had the slow page - only that some did, where, and on what kind of device.

**Where it works.** Under the default policy and one of your own: the script is inline and carries the document's nonce, and the report goes to the page's own origin, which `connect-src 'self'` allows. In a copy [a CDN keeps](cdn.md#the-csp-of-a-page-a-cdn-keeps), the script's text holds no nonce and never changes, so it is allowed by its hash as borgo's other inline scripts are; and `/_vitals` is the front's own, never cached, `Cache-Control: no-store`. Through a [mirror](mirror.md) a report goes on to the origin, which counts it. A cached page is kept with the script it was rendered with: `BORGO_VITALS` and `BORGO_VITALS_SAMPLE` are part of the key the copies on disk are kept under, so turning it on renders the pages again. `borgo export` writes no script, since a static host has nobody at `/_vitals` to take the reports; measure an exported site where it is served from.

`BORGO_VITALS=1` without `BORGO_METRICS=1` refuses the boot - the numbers would be counted for nobody - and so does a `BORGO_VITALS_SAMPLE` that is not a number above 0 and at most 1. Off, `/_vitals` is an address like any other, and a page there answers as before.

### Request ids and logs

Every request on the public port has an id. It is on the response as `X-Request-Id` - a cache in front that stores an answer replays the id of the request that filled it - on the request as your handler and the render service see it, and in Go as `borgo.RequestID(r)`. A proxy borgo believes may name the request itself: an inbound `X-Request-Id` from a peer in `BORGO_TRUSTED_PROXIES` is kept, if it is at most 128 characters of letters, digits, `-`, `_`, `.` and `:`, so the id in borgo's log is the one in the proxy's. From anybody else it is replaced — a caller who can choose the id can write another request's name into your log.

`borgo.Log(r)` is the default `slog` logger with that id on every record, so what a handler logs can be found from the header a user quotes back:

```go
// chargeCard stands for your payment provider's call
func chargeCard(ctx context.Context, order string) error { return nil }

func charge(w http.ResponseWriter, r *http.Request) {
	order := r.PathValue("id")
	if err := chargeCard(r.Context(), order); err != nil {
		borgo.Log(r).Error("charge failed", "order", order, "err", err)
		// the id a user can quote back, and the one the line above carries
		borgo.Error(w, http.StatusBadGateway, map[string]string{"error": "payment failed", "request": borgo.RequestID(r)})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
```

Most of what an app logs has no request at hand: a goroutine a handler started, a job it queued, a sweep. `borgo.LogContext(ctx)` is the same logger read from a context - the request's id and trace id when the context came from one, nothing when it did not - so a line written after the handler returned is found from the request's all the same:

```go
// notifyCustomer stands for a call that may outlast the request
func notifyCustomer(ctx context.Context, order string) error { return nil }

func paid(w http.ResponseWriter, r *http.Request) {
	order := r.PathValue("id")
	// WithoutCancel: the ids stay, and the request's end does not stop it
	go func(ctx context.Context) {
		if err := notifyCustomer(ctx, order); err != nil {
			borgo.LogContext(ctx).Error("notify failed", "order", order, "err", err)
		}
	}(context.WithoutCancel(r.Context()))
	w.WriteHeader(http.StatusAccepted)
}
```

Two switches, both off unless set:

- **`BORGO_ACCESS_LOG=1`** writes one record per request when it ends: `request_id`, `trace_id` (since 1.4, [below](#traces-and-server-timing)), `method`, `path`, `route` (the pattern the metrics use), `kind` (what the request was, below), `status`, `bytes`, `duration_ms` and `client` (what `borgo.ClientIP` reads), `country` (what [`borgo.Country`](middleware-and-authorization.md#the-visitors-country) decided, when `BORGO_COUNTRY_HEADER` or `BORGO_GEOIP_DB` is set), and for an answer of [`redirects.ts`](pages-and-routing.md#redirects) `redirect`, the `to` of the entry as the file writes it, and since 2.0 `hijacked: true` for a request whose handler [took the connection](realtime.md#taking-the-connection) - its `status` is `101`, and its `bytes` and `duration_ms` are of the request, not of what followed, unless the handler served the connection before it returned: the record is then written when the connection ends. Never the query, and the path as the app's routes name it, so that a token in either stays out of the log: a request for `/invite/8f3a…` is written `/invite/[token]`, one for `/api/files/42` is written `/api/files/[id]`, whatever answered it — the page, a `405`, a redirect to the canonical spelling, a refusal of `api/middleware.go`. A file of `public/` is written as it was asked for. An address no route names keeps its first segment only, `/wp-admin/[...]`, because the rest is something a client typed and nothing the app gave out; while the render service has not yet handed the front its table of pages, an address outside `/api` is written `/[...]`.

  `kind` is one of twelve names, decided by the shape of the request and by what answered it, never by anything personal:

  | `kind` | the request |
  |---|---|
  | `document` | a `GET` or `HEAD` of a page's address: the page, a copy from the cache, a not-found page, or whatever the app's middleware answered in its place |
  | `props` | the client runtime asking for a page's data, `?__borgo=props`, to navigate to it |
  | `prefetch` | the same asked ahead of a click that may not come - a link hovered, focused or touched, marked `X-Borgo-Prefetch: 1` - or a document the browser fetched ahead on its own, `Sec-Purpose: prefetch` |
  | `view` | the client runtime's note that it put a page on screen at a new address, `GET /page?__borgo=view`; answered `204` by the front with nothing rendered, for any address a page could be at - a rewrite of `middleware.ts` shows a page where the table of pages has none, so the front does not check |
  | `action` | any other method to a page's address: a form, sent in place or by the browser |
  | `api` | anything under `/api`, and every request of an api served alone |
  | `websocket` | `/ws`, when the relay answers it |
  | `asset` | a file of `public/` or of the build |
  | `redirect` | an answer of `redirects.ts`, or the redirect to a page's one spelling |
  | `monitor` | `/healthz`, `/readyz`, `/metrics` |
  | `vitals` | a report of [web vitals](#web-vitals-from-real-visitors), `/_vitals`, with `BORGO_VITALS` on; new in 1.4 |
  | `other` | anything else: an address refused before it was routed, a name the two processes keep between themselves |

  A page view is a `document` answered `200` or `304`, or a `view` answered `204`; [counting visits](recipe-counting-visits.md) says exactly what that leaves out. The kind of a request for a page - the first five - is decided before the app's middleware runs, so a refusal of it - a redirect to `/login` - keeps the kind of what was refused, and the `status` says it was refused.
- **`BORGO_LOG_FORMAT=json`** makes every line the Go process writes through `log` or `slog` — borgo's own, the app's, `borgo.Log(r)`, the access log — one JSON object per line on stderr. `text`, the default, leaves logging as the app set it up. Any other value refuses the boot.

Three things about their reach. An api served alone is observed as the front's public port is: each request gets its id, and both switches apply. The call a loader or an action makes to the api arrives on the internal listener carrying the id of the page request it belongs to, so `RequestID` in a handler reached that way is the page request's, and what `borgo.Log(r)` writes there carries it. And the render service's own output — the stack of a page that threw — is not reformatted by `BORGO_LOG_FORMAT`; [`onServerError`](pages-and-routing.md#reporting-errors) is how those reach a collector.

A handler that panics is logged with its stack and answered `500`, as before. `borgo.OnPanic` registers the one function that is also told, on the request's goroutine before the `500` is written — the place to hand the error to whatever pages somebody, and return:

```go
func init() {
	borgo.OnPanic(func(r *http.Request, v any, stack []byte) {
		borgo.Log(r).Error("panic", "path", r.URL.Path, "value", v)
	})
}
```

### Traces and Server-Timing

New in 1.4. Every request on the public port is part of a [W3C trace](https://www.w3.org/TR/trace-context/), whether or not anything collects it:

- **The trace is the proxy's, or a new one.** A `traceparent` from a peer in `BORGO_TRUSTED_PROXIES` - a load balancer, a CDN, a gateway that traces - is believed, and its `tracestate` passed on; from anybody else both are replaced, as an `X-Request-Id` is, since a caller who chooses the trace id can join another request's trace. A `traceparent` that is not one by the standard's rules starts a new trace.
- **The front is a span of it**, named by the route as the metrics name it (`GET /posts/[slug]`, `GET /api/tasks/{id}`), never by the address. **The hop to the render service is another**, whose id the render service passes on: each api call a loader or an action makes arrives on the internal listener as a child of it, a span of its own. On the request your handler sees, the `Traceparent` and `Tracestate` headers are this hop's, so a client that copies them on carries the trace to the next service; `borgo.Traceparent(r)` is the same value, for a call you build yourself:

```go
func fetchRates(w http.ResponseWriter, r *http.Request) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, "https://rates.example/today", nil)
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "no request"})
		return
	}
	// the rates service's span is a child of this request's
	req.Header.Set("traceparent", borgo.Traceparent(r))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		borgo.Log(r).Error("rates", "err", err)
		borgo.Error(w, http.StatusBadGateway, map[string]string{"error": "no rates"})
		return
	}
	defer res.Body.Close()
	w.WriteHeader(http.StatusNoContent)
}
```

- **The trace id is in the logs**: `trace_id` in every access-log record, on every record `borgo.Log(r)` writes, and `borgo.TraceID(r)` in a handler - the same 32 hex digits a collector files the trace under.

**`BORGO_SERVER_TIMING`** puts a [`Server-Timing`](https://developer.mozilla.org/docs/Web/HTTP/Headers/Server-Timing) header on every response of the public port, which the browser's developer tools show beside the request: `front;dur=` the time in the go front until the headers went out, `render;dur=` the hop to the render service until its headers came back, `api;dur=` the api's part - the handler of an `/api` route, or the sum of the calls a page's loaders made - and `cache;desc=` the page cache's state (`hit`, `stale`, `miss`, `bypass`). On under `borgo dev`; off in production unless `BORGO_SERVER_TIMING=1`, since how long each part of a page took is something a visitor needs no more than a competitor does; `0` turns it off in dev too. The header is added as the response leaves and is never kept in the page cache, and never written on an answer a cache in front may store - one that leaves `public` or with `s-maxage`: a build's file, a shared page under `BORGO_CDN` - which would replay one visitor's timing to the next.

**OpenTelemetry.** `BORGO_OTEL_ENDPOINT` names an [OTLP/HTTP](https://opentelemetry.io/docs/specs/otlp/#otlphttp) collector's traces address - `http://otel-collector:4318/v1/traces` - and borgo sends it the spans above, in OTLP's JSON encoding, with the standard library alone: no SDK is added to the app. `BORGO_OTEL_HEADERS` (`Authorization=Bearer%20<token>`, comma separated, percent-decoded) goes with every export, and is never logged; `BORGO_OTEL_SERVICE` is the `service.name` (`borgo`); `BORGO_OTEL_SAMPLE`, a ratio from 0 to 1 (`1`), is how many new traces are recorded - a trace a believed proxy began keeps the decision its `traceparent` carries. Spans are sent in batches, every two seconds or 512 spans, from a queue of 4096; a full queue drops spans and a collector that is down loses them, each said in the log at most once a minute, and neither ever holds a request. The last batch is sent when the last request has ended, and has five seconds. A span carries the method, the route, the path as the access log writes it, the status, the kind, the request id and the cache's state: never the query, a header or a body.

## A cap on requests in flight, and a time for a handler

Two limits on the app's own handlers, both off unless asked for.

**`BORGO_MAX_INFLIGHT`** is how many api requests are served at once. Past it a request is answered `503` with `Retry-After: 1` and `{"error":"the server is at its limit, try again in a moment"}` at once, instead of joining a queue that makes every request slow and the process large: a database with a hundred connections is not helped by a thousand handlers waiting for one. Set it near what the slowest thing behind the handlers can take.

**`BORGO_HANDLER_TIMEOUT`** is how long a handler has, as a Go duration (`10s`). When it passes, the request's context is cancelled — a query or an outgoing call made with `r.Context()` returns — and if the handler returns having written nothing, the client is answered `503` with `{"error":"this took too long, and was stopped"}`. A warning with the method and path is logged either way. A handler that ignores its context is not stopped: nothing in Go can stop one, and the answer it writes late is still its own.

What they cover is `/api/*` on the public port — in an api served alone, every route but `/healthz` and `/readyz`: an api at its limit is busy, not dead, and its probes say so. Pages are not counted: a render is bounded by `BORGO_RENDER_TIMEOUT`. Neither are the calls loaders and actions make on the internal listener, nor `/ws`. An event stream opened with `borgo.SSE` gives its place back and stops its clock when it starts, and has `BORGO_MAX_STREAMS` as a limit of its own. Both numbers are on [`/metrics`](#health-and-metrics) as `borgo_overload_refusals_total` and `borgo_handler_timeouts_total`.

## Source maps

A production build is minified, and a stack from a visitor's browser names positions in it. Build with `borgo build --sourcemap`, or with `BORGO_SOURCEMAP=1` in the environment, and a source map is written for every chunk, into `dist/sourcemaps/`, each named after the chunk as it is served plus `.map`:

```bash
BORGO_SOURCEMAP=1 bun run build
ls dist/sourcemaps    # client-mj57jw9b.js.map, one per chunk
```

A source map is the app's source. Left beside the chunks it would be served to anyone who asked for `chunk.js.map`, so the maps are moved out of `public/assets`, the build writes no `sourceMappingURL` comment, and nothing served names one. `dist/sourcemaps` is for whoever reads a stack from production: hand that directory to the error collector at deploy time, or keep it with the release. A build that asks for none empties the directory, because what the previous build left would be maps of other chunks under names that look current. The variable turns it on only as `1`, and neither it nor the flag does anything in dev, where the code is not minified.

## Where the push key went

Through 0.2x `borgo.Push` was a request from the Go process to the front server, and `BORGO_PUSH_KEY` authenticated it across hosts, with a page of rules about cleartext. Since 0.30 the relay is in the Go process and a push is a call: there is no request, no key, and nothing for a key to protect. `BORGO_PUSH_KEY` and `BORGO_PUSH_INSECURE` refuse the boot by name if still set, so a deployment carried over with them cannot run on a rule that no longer exists. `FRONT_URL` is no longer borgo's: nothing reads it.

## Environment reference

These are borgo's own variables. Your application's variables get the same discipline — declared, typed, refused at boot by name — through [`env.ts`](environment.md).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | the public port, bound by the go binary — the only port a browser reaches |
| `API_PORT` | `3501` | the api's internal listener, on `127.0.0.1` alone, for loaders and form actions (an api-only app, with no render service, answers on it on every interface, or on the one `BORGO_HOST` names); a value that is not 0-65535 is refused before the server binds |
| `API_URL` | `http://127.0.0.1:$API_PORT` | where the render service reaches the api |
| `BORGO_RENDER_URL` | set by `borgo start` | the render service the front forwards pages to. Setting it is what makes the binary a front; unset, it is an api alone on its single listener |
| `BORGO_RENDER_PORT` | a free port | the loopback port the render service binds. Unset, `borgo start` picks a free one at boot and configures both halves from it; set, a port that already answers on `127.0.0.1` refuses the boot |
| `BORGO_INTERNAL_KEY` | minted per boot | the key that authorises the front's requests to the render service, 32 bytes minimum. Normally never set by hand: the CLI mints one per boot for both halves. A render service without a usable one refuses to boot |
| `BORGO_ORIGIN` | unset | render service: the origin - `https://example.com`, a scheme and a host only - the sitemap, the feeds, the cards and the `hreflang` alternates are written under when the app declares none, and what a page's `head` is told as [`origin`](pages-and-routing.md#the-origin-of-a-page) for its canonical link, for an app whose public address is known only where it runs. Read once at boot from the environment, never from a request's `Host`; a declared origin wins. A value that is not a scheme and a host is refused at startup - see [an origin known only where the app runs](sitemaps-and-feeds.md#an-origin-known-only-where-the-app-runs) |
| `BORGO_COUNTRY_HEADER` | unset | the header the CDN or proxy in front writes the visitor's country in (`CF-IPCountry`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country`), believed only from a peer in `BORGO_TRUSTED_PROXIES` — see [the visitor's country](middleware-and-authorization.md#the-visitors-country). A name that is not a header name, a blank one, one of borgo's own `X-Borgo-` names or one no handler can read (`Host`, the hop-by-hop names) is refused at startup |
| `BORGO_GEOIP_DB` | unset | a MaxMind DB country file (DB-IP Lite or GeoLite2 Country), looked up with the client's address; read at startup, where a missing or unreadable file, or one with no country in it, is refused, and read again within thirty seconds of a change. Never downloaded by borgo |
| `BORGO_COUNTRY_ORDER` | `header,geoip` | which of the two is asked first; `geoip,header` is the other order, anything else is refused at startup |
| `BORGO_TLS_CERT`, `BORGO_TLS_KEY` | unset | 2.0: the certificate chain and its private key, PEM files. Set together, the public port answers https itself, HTTP/1.1 and HTTP/2, and plain http is refused; the files are read again when they change. One alone, a pair that does not load, or a key group or others can read refuses the startup. [TLS and HTTP/2 at the front](#tls-and-http2-at-the-front) |
| `BORGO_TLS_EXPIRY_READY` | `0` | 2.0: `1` makes `/readyz` answer not-ready from 14 days before the certificate ends. Unset, the end is a metric and a daily log line |
| `BORGO_TRUSTED_PROXIES` | loopback | CIDRs or addresses whose `X-Forwarded-For` and `X-Forwarded-Proto` are believed. Behind nginx or Caddy on the same machine nothing is needed; behind one in another container, on the docker bridge's gateway or on another host, name it - a TLS terminator whose `X-Forwarded-Proto` is not believed has every websocket origin compared against `http`, and every visitor is counted as the proxy. `private` trusts loopback and the private ranges, the default before 1.5.0; since 1.7 it can also stand in a list, `private,203.0.113.7`; `none` trusts nobody. A private peer forwarding while it is unset is said once in the log |
| `SESSION_SECRET` | unset | HMAC key for signed-cookie sessions, **32 bytes minimum**. Unset is fatal at startup in production for an app whose `api/` uses sessions (2.0), a warning under `borgo dev`, and nothing for an app without sessions. Set but shorter than 32 is fatal at startup for every app: `borgo.Serve` refuses to bind |
| `SESSION_SECRET_PREVIOUS` | unset | the keys that signed before `SESSION_SECRET`, comma separated: a session one of them signed is still read, and none of them signs. A key shorter than 32 bytes is refused at startup, by its position in the list — see [rotating the session key](#rotating-the-session-key) |
| `SESSION_SECURE` | unset | `1`/`true` adds `Secure` to the session and csrf cookies, and `0`/`false` does not; unset follows `BORGO_ORIGIN` - on when it is https, outside `borgo dev` (1.4.2). A value that is neither is refused at startup by both halves, rather than read as "not secure" |
| `BORGO_CSRF` | unset | `0` disables both csrf checks (form actions on the render service, unsafe `/api/*` requests on the front). Unset is on, under `borgo dev` too since 2.0 |
| `BORGO_METRICS` | unset | `1` exposes `/metrics` (Prometheus text) on the public port |
| `BORGO_METRICS_TOKEN` | unset | set, `/metrics` answers `Authorization: Bearer <token>` and `404`s every other request; unset, it answers a request that reached the port itself and `404`s one that came through a proxy — see [health and metrics](#health-and-metrics). Any value is a token: none is refused |
| `BORGO_VITALS` | unset | `1`/`true` measures [web vitals in visitors' browsers](#web-vitals-from-real-visitors): a script in every document, `POST /_vitals`, and histograms on `/metrics`. Needs `BORGO_METRICS=1`, or the boot is refused |
| `BORGO_VITALS_SAMPLE` | `1` | the share of page views that report, above `0` and at most `1`; anything else refuses the boot |
| `BORGO_ACCESS_LOG` | unset | `1`/`true` writes one record per request on the public port, when it ends. A value that is not a boolean is refused at startup |
| `BORGO_LOG_FORMAT` | `text` | `json` makes every line the Go process logs a JSON object on stderr. Anything but `json` or `text` is refused at startup: `invalid value "yaml" (want "json" or "text"; unset means text)` |
| `BORGO_SERVER_TIMING` | on under `borgo dev`, off otherwise | `1`/`true` puts a `Server-Timing` header (`front`, `render`, `api`, `cache`) on every response of the public port; `0`/`false` keeps it off in dev too. A value that is not a boolean is refused at startup - see [traces and Server-Timing](#traces-and-server-timing) |
| `BORGO_OTEL_ENDPOINT` | unset | an OTLP/HTTP collector's traces address, `http://collector:4318/v1/traces`, the spans of every sampled trace are sent to in OTLP JSON. An address that is not `http(s)://`, or carries credentials, is refused at startup |
| `BORGO_OTEL_HEADERS` | unset | `name=value` pairs, comma separated and percent-decoded, sent with every export: the collector's token. Never logged; a pair without `=` is refused at startup |
| `BORGO_OTEL_SERVICE` | `borgo` | the `service.name` the spans are filed under |
| `BORGO_OTEL_SAMPLE` | `1` | the ratio of new traces recorded, from `0` to `1`; a trace a trusted proxy began keeps its own decision. Anything else is refused at startup |
| `BORGO_HOST` | every interface | the IP address the public port listens on; `127.0.0.1` for this machine alone. A host name, or anything else that is not an IP address, is refused at startup |
| `BORGO_CACHE_DIR` | `.borgo/cache/html` | where [cached pages](pages-and-routing.md#cached-pages) persist across restarts. The front owns the cache; swept at boot when the build changed |
| `BORGO_IMAGE_CACHE` | `.borgo/cache/served-images` | where [`/_image`](images.md#a-picture-named-at-run-time) keeps the pictures it made, bounded by `images.ts`'s `runtime.cacheSize` |
| `BORGO_STORAGE`, `BORGO_STORAGE_DIR` and the `BORGO_S3_*` variables | unset | read by `storage.FromEnv()` alone, in an app that calls it: a directory, or a bucket of an S3-compatible service - [file storage](storage.md#a-store) lists them |
| `BORGO_ASSET_ORIGIN` | unset | an origin, `https://cdn.example.com`, the build's files are written under, for a CDN that pulls them from the app; read by both halves at startup, ignored by `borgo dev`, refused at startup if it is not an origin alone - see [behind a CDN](cdn.md#the-files-of-the-build) |
| `BORGO_CDN` | unset | `1`/`true` tells a CDN it may keep the shared pages (`public, s-maxage`, the tag headers) and makes every response that says nothing of caching `private, no-store` - see [behind a CDN](cdn.md#pages-a-cdn-may-keep) |
| `BORGO_CDN_PURGE_PATH`, `BORGO_CDN_PURGE_PREFIX`, `BORGO_CDN_PURGE_TAG` and their `_BODY` | unset | the request a `borgo.Revalidate` or `RevalidateTag` sends to the CDN, as a template; `BORGO_CDN_PURGE_HEADER` is the header carrying its secret, never logged, and `BORGO_CDN_PURGE_ORIGIN` the public origins `{url}` is built on. A malformed template, a url that is not `https://` (or `http://` to this machine), or a placeholder it cannot fill refuses the boot - see [invalidation out to the CDN](cdn.md#invalidation-out-to-the-cdn) |
| `BORGO_MIRRORS` | unset | on the origin: its [mirrors](mirror.md), `name=origin` pairs separated by commas (`mad=https://mad.example.com`), `https://` or `http://` to this machine. A request that carries one's key is that mirror's, whose statement of the visitor's address and scheme is believed; one that names a mirror with no listed key is refused `403`; `borgo.Revalidate` and `RevalidateTag` reach every one. Refused at startup when malformed - see [the link to the origin](mirror.md#the-link-to-the-origin) |
| `BORGO_MIRROR_KEY_<NAME>` | unset | on the origin: the key of the mirror `BORGO_MIRRORS` names `<name>`, 32 bytes minimum, never logged, its own and no other's. Missing, short or shared with another mirror refuses the boot |
| `BORGO_MIRROR_KEY` | unset | on a mirror: its own key, the value of its `BORGO_MIRROR_KEY_<NAME>` on the origin. Refused on an origin, where each mirror has its own |
| `BORGO_MIRROR_OF` | unset | makes the binary a [mirror](mirror.md) of the origin it names (`https://origin.example.com`, or `http://` to this machine): no route of the app mounted, no render service. Refused under `borgo start`; `borgo mirror` starts it |
| `BORGO_MIRROR_SITE` | required with `BORGO_MIRROR_OF` | the site the mirror serves, `https://www.example.com`: the host and scheme the origin is told on every request, whatever the request said |
| `BORGO_MIRROR_CACHE_DIR` | unset | where a mirror keeps its copies on disk across restarts; unset, in memory alone |
| `BORGO_MIRROR_MEMORY`, `BORGO_MIRROR_DISK` | `67108864`, `1073741824` | the bytes of copies a mirror holds in memory and on disk, a whole number at least 1048576 |
| `BORGO_MIRROR_STALE_IF_ERROR` | `1h` | how long past its window a mirror answers with a copy while the origin cannot, when the origin's answer named no `stale-if-error` (duration string) |
| `BORGO_MIRROR_PURGE_ADDR` | unset | an `ip:port` a mirror takes purges on, alone; its public port then answers the purge path `404` |
| `BORGO_SECURITY_HEADERS` | unset | `0` drops the security headers *and* the CSP — see [security](security.md#changing-the-policy) |
| `BORGO_CSP` | unset | `0` drops the CSP alone and `1` keeps borgo's own; any other value replaces the policy, with `{nonce}` substituted per request and `{asset-origin}` by `BORGO_ASSET_ORIGIN`. A single bare word is refused at startup |
| `BORGO_HSTS` | follows `SESSION_SECURE` | `0`/`false` never sends `Strict-Transport-Security`; `1`/`true` sends `max-age=31536000` even without `SESSION_SECURE`; the header's own value, `max-age=<seconds>` with `; includeSubDomains` and `; preload` if wanted, is sent as written. Anything else is refused at startup — see [security](security.md#security-headers) |
| `BORGO_PERMISSIONS_POLICY` | unset | sent as written in a `Permissions-Policy` header on every response that carries none. Unset, no such header. A control character in the value is refused at startup |
| `BORGO_TENANT_TTL` | `30s` | New in 2.0, in an app with [tenants](tenancy.md): how long the answer to whose a host is, is believed. |
| `BORGO_TENANT_ASK_KEY` | unset | New in 2.0: at least 32 bytes, what a proxy that issues certificates on demand says to [`/_tenant/ask`](tenancy.md#a-customers-own-domain). |
| `BORGO_SITE` | unset | New in 1.4, in an app with [`sites.ts`](sites.md): the id of the one site every request is for, whatever its `Host` - a deployment of one site of the table, a local run of another than the default, `borgo export` of one site. Read at boot by the go front, the render service and `borgo export`; a value that is no site's id refuses the boot, and so does any value in an app without `sites.ts` |
| `BORGO_HOSTS` | unset | New in 1.4. `off` (or `0`/`false`) answers none of `redirects.ts`'s [hosts](pages-and-routing.md#hosts), lines or canonical name: a copy of the build served under another name, a staging copy. Read at boot by the go front, with `.borgo/site.json`; another value is refused at startup, and so is a canonical name without a `to` where `BORGO_ORIGIN` is not set - see [a staging copy](recipe-staging-copy.md) |
| `BORGO_NOINDEX` | unset | `1`/`true` for a deployment search engines are not to list, a staging copy or a preview: every response on the public port carries `X-Robots-Tag: noindex, nofollow`, replacing one the app set, and `/robots.txt` answers `Disallow: /` whatever `public/` or `robots.ts` holds. Independent of `BORGO_SECURITY_HEADERS`; not applied by `borgo export`. A value that is not a boolean is refused at startup - see [a staging copy](recipe-staging-copy.md) |
| `BORGO_MAX_BODY` | `33554432` (32 MB) | most either half will read of a request body, in bytes, counted as it arrives; `0` means no limit |
| `BORGO_RENDER_TIMEOUT` | `30s` | how long the front waits for the render service's response headers before answering `504`. The body is then unbounded, so streaming renders and websockets are not cut |
| `BORGO_WS_ALLOW_NO_ORIGIN` | unset | `1`/`true` admits websocket clients that send no `Origin` header. Browsers always send one, so this is for non-browser clients — and it re-admits **every** originless caller with them, which is the whole hole it opens. Read by the Go front since 0.30, with the grammar of every other boolean: anything else refuses the boot |
| `BUN_CONFIG_MAX_HTTP_REQUESTS` | `16384` under `borgo dev` and `borgo start`; `256` (bun's default) otherwise | render service: how many outbound calls it may have in flight, which in practice means the calls of components, loaders and actions to the api. Event streams and websockets are the front's own inbound sockets and do not draw on it. `borgo dev` sets it, every config borgo generates that *launches* the app sets it (Dockerfile, compose, systemd — not the caddy/nginx proxy configs, which set no environment), and `borgo start` re-execs itself to set it when nothing else did. Read at process start — exporting it afterwards has no effect, which is why the re-exec exists |
| `BORGO_READ_HEADER_TIMEOUT` | `5s` | cap on reading request headers (slow-header clients), on the public port and the internal one |
| `BORGO_IDLE_TIMEOUT` | `2m` | idle keep-alive reclaim (duration string) |
| `BORGO_READ_TIMEOUT` | `60s` on the public port, `0` for an api alone | how long a request body may go without progress (duration string); each read moves it, so a slow upload that keeps arriving is not cut |
| `BORGO_WRITE_TIMEOUT` | `60s` on the public port, `0` for an api alone | how long a client may take over one write of a response: armed before each write and once more when the handler returns, never while the handler works; a streaming render or a slow handler is not cut, and an event stream keeps its own. With https at the front it also bounds the TLS handshake when it is the smallest of the three timeouts: net/http gives a handshake the shortest of `BORGO_READ_HEADER_TIMEOUT` (5s), `BORGO_READ_TIMEOUT` and this one, so a value under 5s shortens the handshake allowance with it |
| `BORGO_SHUTDOWN_TIMEOUT` | `10s` | grace period for in-flight requests, and the runs of a [job queue](jobs.md#shutdown) and of the [scheduled jobs](cron.md#shutdown), on shutdown; `0` waits indefinitely |
| `BORGO_SHUTDOWN_DELAY` | `0` | how long the process goes on serving after a stop signal, with `/readyz` already at `503`, before the listeners close (duration string) |
| `BORGO_CRON` | on | `0`/`false`: this process serves and starts none of the jobs [`borgo.Cron`](cron.md) registered, an instance kept out of the schedule. A value that is not a boolean refuses the boot |
| `BORGO_MAX_URL` | `8192` | bytes of a request's path and query; a longer one is answered `414` at the door. `0` is no limit |
| `BORGO_MAX_RENDERS` | `64` | requests the render service is asked at once; the rest wait a second or are answered `503` with `Retry-After`, while cached pages, files and the api are served. `0` is no limit |
| `BORGO_CACHE_BYTES` | `67108864` | bytes the page cache keeps in memory. `0` is no limit on the bytes |
| `BORGO_MAX_CONNECTIONS_PER_CLIENT` | `1000` | event streams and websockets one client address holds; the next is answered `429`. `0` is no limit. 200 before 1.5.0 |
| `BORGO_WS_HANDSHAKES_PER_CLIENT` | `1200` | websocket handshakes one client address opens in a minute; the next is answered `429` with `Retry-After`. `0` is no limit |
| `BORGO_WS_HANDSHAKES_PER_SESSION` | `120` | websocket handshakes one session opens in a minute, from any address; past it `429`. `0` is no limit |
| `BORGO_REALTIME_KEEP_BYTES` | `67108864` | bytes of events the topics kept by `borgo.Keep` hold together; past it the largest are emptied first. `0` is no bound |
| `BORGO_REALTIME_KEEP_TOPICS` | `10000` | topics nobody holds that the process keeps a history for; past it the longest quiet is dropped. `0` is no bound |
| `BORGO_REALTIME_BUS_KEY` | unset | with several instances and [revocations on a bus](more-than-one-instance.md#revocations-fanoutforget-and-deliverforget) that others can write to: the key every revocation is signed with, the same in every instance, 32 bytes minimum, never logged. Shorter refuses the boot. Unset, a revocation is taken from whoever can publish on the bus |
| `BORGO_REALTIME_KEEP_READERS` | `65536` | readers whose resume tokens a revocation ended, each remembered for a day - about 150 bytes each. Past it a revocation cuts the topics of the sockets it closes for every reader, and `borgo_ws_revocations_widened_total` counts it. `0` is no bound |
| `BORGO_RENDER_PROCESSES` | `1` | how many [render services](#more-than-one-core-for-the-pages) `borgo start` runs, 1 to 64 |
| `BORGO_SSR` | unset | New in 2.0, and opt-in. Unset, or `react`: every page is rendered by `react-dom/server`, as 1.x did. `borgo`: pages are rendered by [borgo's own renderer](architecture.md#the-page-renderer), the same bytes and faster, and by `react-dom/server` only what it does not take; removing the variable is the way back. Any other value stops the command ([BORGO_E2004](errors.md#borgo_e2004)). Read by `borgo dev`, `build`, `export` and `check`; `borgo start` [follows its build](intarsio.md#a-start-follows-its-build). The short way to turn the renderer on, `--intarsio` or a line of `package.json`, and which of them is heard: [Intarsio](intarsio.md#turn-it-on) |
| `BORGO_SSR_STATIC` | unset | `1`, beside `BORGO_SSR=borgo`, at `borgo build`, which `borgo start` follows; nothing under `borgo dev`: the app's `.tsx` and `.jsx` are loaded through the static-segment transform in the render processes, from the cache the build left in `.borgo/ssr-segments.json`. More pages per second for [a slower boot](performance.md#the-page-renderer) |
| `BORGO_ENGINE` | unset | New in 2.0. `2`, at `borgo build`, which `borgo start` follows, and at `borgo dev`: pages that export `hydrate = false` are rendered as [server pages](client-navigation.md#server-pages) — each island under an id scope of its own, no hydration separators, `cache()` per request, and a module that begins with [`"use client"`](client-navigation.md#use-client-in-a-server-page) is hydrated where a server component draws it. The islands entry grows by one line (76 bytes on the example). Server pages are the work of [borgo's renderer](architecture.md#the-page-renderer): with `BORGO_SSR` unset this variable brings it for the pages that export `hydrate = false`, and for those alone (a page that hydrates stays `react-dom/server`'s); with `BORGO_SSR=react` it brings nothing, and those pages render as without it, boundaries excepted. A start whose build was made without it says so and renders as without. With `BORGO_SSR=borgo` it is what [`--intarsio`](intarsio.md#turn-it-on) says |
| `BORGO_NAVIGATION` | unset | New in 2.0. `1` beside `BORGO_ENGINE=2`, at `borgo build`, which `borgo start` follows (in `package.json`: [`"navigation": true`](intarsio.md#turn-it-on)): a link between two server pages asks for the values of the next page and [changes the one on screen](client-navigation.md#going-between-server-pages-without-a-document), keeping the layouts they share. The build writes one more client file, 13 kB gzip, fetched when the page is at rest or a link is come to, and never by a page with nothing hydrated. Does nothing under `borgo dev`, in a static export, or at a start whose build was made without it. In an app with sessions of its own, read there what to tell borgo first |
| `BORGO_DEV_COMPARE` | on where `borgo dev` draws with Intarsio | New in 2.0. `0`/`false` turns off [the second drawing](intarsio.md#the-second-drawing): `react-dom` no longer draws each page once more, in a process of its own, for its warnings and to compare. Any other value than `1`/`true` stops `borgo dev`. Nothing outside `borgo dev` |
| `BORGO_SSR_STATS` | unset | New in 2.0. A path: each render process writes `<path>.<pid>.json`, the renders of each route by renderer and the routes handed back to `react-dom/server`, with why, how often and until when |
| `LISTEN_FDS`, `LISTEN_PID` | unset | 2.0: systemd's, never set by hand: with a `.socket` unit the front serves on the socket handed over as descriptor 3 and opens no port. [A restart that refuses nobody](#a-restart-that-refuses-nobody) |
| `BORGO_LINK_DIR` | unset | 2.0: a directory both halves mount, in place of the two loopback ports: the render service listens on `render.sock` in it, the front's internal listener on `api.sock`, both mode `0600`. Refused when it is not an absolute path to a directory, when group or others can write to it, under `borgo dev` and on Windows. [Two containers](#two-containers-the-split) |
| `BORGO_INTERNAL_KEY_FILE` | unset | 2.0: a file with the key of the link on one line, 32 bytes or more - the same secret in both containers of a split. Read only with `BORGO_LINK_DIR`: without it the startup is refused. A different key in `BORGO_INTERNAL_KEY` beside it is refused |
| `BORGO_FRONT_DOWN_EXIT` | never | 2.0, render service: a duration, `90s`: with `borgo start --render`, the process exits when the front's socket has not answered for that long |
| `BORGO_RENDER_DOWN_EXIT` | never | a duration, `90s`: the front exits when the render service has not answered for that long, for the restart policy to start both again |
| `BORGO_MAX_INFLIGHT` | 1024 | api requests served at once; the next is answered `503` with `Retry-After`. `0` is no limit. A value that is not a whole number is refused at startup: `invalid value "many" (want a whole number of requests; 0 means no limit, unset is 1024)` |
| `BORGO_HANDLER_TIMEOUT` | no limit | how long an api handler has before its context is cancelled (duration string; `0` is no limit) |
| `BORGO_HASH_SLOTS` | `max(1, GOMAXPROCS/2)` | password hashes that may run at once. One costs ~140 ms of cpu, so the cap is what keeps a login flood from starving every other route. A value that is not a positive integer is refused at startup rather than ignored |
| `NO_COLOR` | unset | disable ANSI colors in logs |

Every timeout is a Go duration string now (`5s`, `2m`; `0` disables one) and a malformed value fails loudly at boot, naming the variable — `BORGO_SHUTDOWN_DELAY` and `BORGO_HANDLER_TIMEOUT` included: `borgo: BORGO_SHUTDOWN_DELAY: invalid duration "soon" (want e.g. "5s"; "0" disables)`. `BORGO_MAX_BODY` is the one plain number, in bytes, and it is refused the same way rather than replaced by the default — that changed in 0.21, and the direction matters because `0` means *no limit*. The booleans — `SESSION_SECURE`, `BORGO_CSRF`, `BORGO_METRICS`, `BORGO_ACCESS_LOG`, `BORGO_SERVER_TIMING`, `BORGO_SECURITY_HEADERS`, `BORGO_NOINDEX`, `BORGO_WS_ALLOW_NO_ORIGIN` — share one grammar on both halves: `1`/`true` and `0`/`false` in Go's `strconv.ParseBool` spellings (`t`/`f`/`True` included); anything else is refused at boot naming the variable, and a control character such as the `\r` a Windows-authored `.env` carries is shown in the refusal rather than swallowed. `DB_PATH` in the samples above is the app's own variable, not the framework's.

> **Where `BORGO_FRONT_READ_TIMEOUT` and `BORGO_API_TIMEOUT` went.** Both belonged to the Bun front server, which stopped answering the public port in 0.30. The first is `BORGO_READ_TIMEOUT`, in Go's grammar; the second has no successor, because `/api/*` no longer crosses a process boundary. Neither old name is honoured as an alias, and the collision that made the first one spell out `FRONT` — one environment reaching two halves that parsed the same name differently — cannot happen now that one half reads every deadline.

Four more exist for the build, not the runtime: `BORGO_SOURCEMAP=1` asks a production build for [source maps](#source-maps); `BORGO_TAILWIND=1` is the mark `--tailwind` leaves for its child processes, so that its one line is said once: since 2.0 neither decides anything (see [styling](dev-experience.md#styling)); `BORGO_STATIC=1` is what `borgo export` sets for the build it drives, and it is substituted into the client bundle rather than read at runtime, which is what compiles the props-fetching navigation path out of an exported site; and `BORGO_PARENT_PID` is how the CLI tells the Go api whose death to exit with (`BORGO_SUPERVISOR_PID` is the same trick pointing the other way, set on the copy of itself `borgo start` re-execs). `BORGO_RELOAD` and `BORGO_CHANGED` are internal to the dev loop — the latter carries the whole set of changed files, newline-separated.

## Shutdown and zero-downtime redeploys

`borgo.Serve` traps `SIGINT` and `SIGTERM`. On either, `/readyz` turns to `503` at once; after `BORGO_SHUTDOWN_DELAY`, which is `0` unless set, the server stops accepting new connections, lets in-flight requests finish, and ends every open event stream immediately through a shutdown hook — `borgo.SSE`'s own and any the front proxies from the render service alike — so a long-lived stream does not hold the process hostage for the whole grace period. Anything still open when `BORGO_SHUTDOWN_TIMEOUT` expires is cut. `0` is the one value that does not cut: it waits for the last ordinary request however long it takes, which is why the streams are ended regardless of it. A [job queue](jobs.md#shutdown) started in the process, and the [scheduled jobs](cron.md#shutdown), stop at the same moment as the listeners, and their runs get the same grace as the requests. The [purges](cdn.md) still waiting for a CDN or a mirror are sent within it too: a CDN that does not answer can hold the exit until the grace ends.

**`BORGO_SHUTDOWN_DELAY` is the time a balancer takes to notice.** A balancer that probes every five seconds goes on sending requests to an instance for up to that long after it was told to stop, and with no delay those requests meet a closed port. With `BORGO_SHUTDOWN_DELAY=10s`, a process that receives the stop signal turns `/readyz` to `503 {"status":"draining"}`, logs that it is draining, and serves everything as before for ten seconds — the balancer's probe fails and it stops sending — and only then closes the listeners and waits for what is in flight. Set it a little above the probe interval times the number of failures the balancer needs. The supervisor's own patience has to cover the sum of the delay and `BORGO_SHUTDOWN_TIMEOUT`: `docker stop` kills after 10 seconds unless `stop_grace_period` (compose) or `-t` says otherwise, so a delay of 10 seconds beside the default grace of 10 needs more than 20 there, and systemd's `TimeoutStopSec` is the same limit under another name. A listener that fails during the delay ends it, and a process whose launcher died does not drain at all: whoever would have waited is gone.

`borgo start` exits with the Go binary it launched, the Go binary exits when `borgo start` does, and both exit if their launcher dies — a force-killed deploy script cannot leave a process holding port 3000. One gap is Bun's own: a `SIGTERM` that lands in the first few tens of milliseconds, before Bun has run any of `borgo start`, ends it with the default 143 and no Go binary to stop — none was launched yet.

**A rebuild is not a redeploy: run [`borgo reload`](#a-new-build-without-a-restart) or restart after one.** `borgo start` resolves the document and the built asset names *once, at boot* — `index.html` is read into the shell it serves and the hashed filenames come from the record that build wrote — and neither is consulted again. Run `bun run build` (or `borgo build`) while a `borgo start` is live and the running process keeps serving the old document; the new bytes are on disk and nothing is using them. Since 2.0 the chunks that document names stay on disk beside the new ones, until a reload or a restart has moved the server on and one more build has run; 1.x swept them, and the pages of a server left running lost their scripts. `borgo reload`, or a restart, reads both afresh. The reverse case is handled for you: a `borgo start` that finds no route manifest, a build that did not finish, or a file the build recorded that is missing from `public/assets`, empty, or of another length than recorded, builds before it serves and prints on stdout the cause it verified and how long the build took. So does one that finds assets left by `borgo dev` or `borgo export`, which are unfit to serve for different reasons. The check covers every chunk the record names, not only the entries.

### A new build without a restart

Since 2.0 a running `borgo start` can be moved to a new build of its pages. The port never closes, and no request is dropped.

```bash
git pull
bun run build       # the server goes on with the build it has
bun run reload      # and moves to the new one (the script is `borgo reload`)
```

```text
  · serving build 7f3a91c2, in 410ms
  · 3 answers of the build before still on the way, from the processes that began them

  ✓ done
```

What happens, in order. The running `borgo start` checks the build on disk. It starts new render processes on it, as many as `BORGO_RENDER_PROCESSES` asks for, and waits until each has loaded every page. Then the front takes them all at once: pages, files, redirects, languages, themes, sites, image settings and the table of cached pages move together. A request that began before goes on with the processes and the files it began with, and those processes end when the last such request has its answer.

**Everything that can fail comes before the move.** A build that is not whole, a page that throws while it is loaded, a build with another api or another Go binary: the reload is refused with one line that says why, the command exits `1`, and the server goes on as it was. [`BORGO_E5006`](errors.md#borgo_e5006) has the list. A server killed in the middle of a reload leaves nothing running; the service manager starts it again, on the new build.

**What a visitor sees.** Nothing. A page on its way arrives whole. An event stream, a websocket and a long call to `/api` are the front's and stay open. A tab that was open keeps working: the files of its build stay on disk, code it loads later included, and its next navigation loads the page whole, from the new build. The files go one generation later: after the next reload, the next build removes them. A build made while no server ever ran here keeps nothing, as before.

Which builds were served is in `.borgo/served.json`, written by the server and readable by every user, so the build may be another user's. When a build finds that file and cannot read it, or finds something else in it, it keeps every build on record and prints a line that says so. The other way round it cannot help you: a server that may not write in `.borgo` leaves no record, or an old one, and the next build may remove the files it is serving. Such a server says so in its log at startup, and has no socket for `borgo reload` either. Give its user the right to write in `.borgo`, or replace the whole folder and restart. Where the files are read-only, as in a container with a read-only root, the log says nothing of it: no build runs there, a new one comes as a new container, and `borgo reload` answers with that.

**What it costs.** Until the old build's last answer, memory holds the render processes of both. The page cache starts empty, as after a restart: the copies of the old build are not served by the new one, so the first request for each cached page renders it. The [design note](design/reload-without-restart.md#what-it-takes) has the measurements. An app that never reloads pays some tens of nanoseconds a request.

A visitor who reads a page very slowly holds the old build, and its memory, until the page is over or the next reload. That reload then waits its full time for them, as said below.

#### What a reload does not do

- **It does not change Go.** `api/*.go`, `api/middleware.go`, the front, and the list of routes in `api/*.ts` are in the binary. When any of them changed the reload is refused and says to restart; [a socket held by systemd](#a-restart-that-refuses-nobody) makes that a restart that refuses nobody. The code of a route in `api/*.ts` does change with a reload, as long as the routes stay the same.
- **It does not read the environment again.** The new processes get the environment the server was started with, and a `.env` that was edited needs a restart. A variable that is [compiled into the browser's code](environment.md) and has another value in the new build is refused: one half of the page would say one thing and one half another.
- **It does not build, and does not go back.** To go back, check out the version before, build, and reload.
- **It does not reach the first process.** A fresh `borgo start` renders pages itself. After the first reload it only supervises, but what a page's module started there with no end, such as a `setInterval`, goes on until the restart. Work like that belongs in [a cron](cron.md) or in Go.
- **Files with a fixed name are read as they are.** `public/robots.txt`, a picture in `public/`, the service worker: they are one file for both builds, and the new one is served from the build on, as it always was. The same holds for a file a loader reads from the disk itself.
- **It does not work with the halves apart.** With [two containers](#two-containers-the-split), or with `BORGO_LINK_DIR` set at all, there is one socket for one render service, and neither half can start processes for the other. `borgo reload` says so and exits `1`. Replace the render container instead: the front finds the new one on the same socket, and answers `503` for pages in between. In Docker, with one container, the image is the build: replace the container.
- **It reaches one server.** With [several instances](more-than-one-instance.md), each needs a folder of its own, and is reloaded by the command run in that folder. Of two servers on one folder, the one that was there first answers. The second says so in its log, asks again every few seconds, 15 at most, and answers from when the first has ended. Two containers with one folder on a shared volume are not supported: where a socket cannot be reached from the other container, the second takes the first one's for a dead one and replaces it.

If the build before is still finishing an answer when the next reload comes, that reload waits for it, up to `BORGO_SHUTDOWN_TIMEOUT` (a minute when it is `0`), and then cuts what is left. There are never more than two builds in memory. A stop during that time changes nothing for those answers: they have until `BORGO_SHUTDOWN_TIMEOUT`, like all the others.

#### Who may reload

The user the server runs as, and root. `borgo start` makes the folder `.borgo/control` for that user alone (`0700`), with a socket in it. `borgo reload` says one fixed word on it and prints what comes back. Nothing else can be said there: no path, no address, no command. What is served is what is in the app's folder, so whoever can reload could already change the site by writing there and waiting for a restart.

```bash
sudo -u www-data bunx borgo reload    # the server runs as www-data
```

`borgo start` makes no socket, and says so in its log, when `.borgo` can be written in by every user of the machine, or when something that is not borgo's is in the folder's place. The app is served all the same. `borgo reload` sends nothing to a folder that is not the user's own or is open to others.

On Windows file modes mean nothing. The folder gets an access list of one entry instead, its owner, and no entry of the folders above; borgo reads the list back, and makes no socket when the disk does not keep one (FAT, some network shares). Administrators of the machine can take any file over, there as everywhere. If the server runs elevated, the owner may be the group of administrators and not the one user.

### Files of the build before

A page that is open when a new version goes up still asks for files of its own build: the code of the next page, and since 2.0 [React, for an island it has not reached](client-navigation.md#islands) or for [client components that wait to be near](client-navigation.md#react-only-when-a-component-is-near). Their names change with their bytes, so the new build does not have them. What happens then depends on how the site is deployed:

| How | The files of the build before |
| --- | --- |
| `borgo build` in the app's folder, then `borgo reload` or a restart | stay, one build back: nothing to do |
| `docker compose up`, [`borgo deploy push`](#borgo-deploy-push), any new image | go with the old container: the image has the files of its own build and no others |
| a [CDN](cdn.md) in front of `/assets/` | those it was asked for before stay as long as it keeps them; one nobody asked for is gone |
| a [service worker](pwa.md) | a visitor who has it installed has the files of its build already |

Without them nothing breaks loudly. A navigation loads the page whole, from the new build. An island that was not live yet stays the server's HTML, its links and its native forms working, and the console says `the islands of this page could not be loaded` (`the client components of this page`, for those that wait); a reload of the page cures it.

To keep them with a new image, put the old build's `public/assets` beside the new one's: only the files the new one does not have, never one in place of another (`cp -n`), since `precache.json` has the same name in both. borgo serves what it finds in that folder, and a file the build did not record is sent with `no-cache` instead of a year. One build back is enough for most sites.

### A restart that refuses nobody

Since 2.0, on one box under systemd, the public socket can be systemd's instead of the process's. A `.socket` unit opens it and hands it to the service; the socket stays open while the service restarts, and connections that arrive in between wait in its queue instead of being refused:

`bunx borgo deploy init socket` writes the unit, and `bunx borgo deploy init systemd` run after it (with `--force` over a unit written before) writes the service that goes with it:

```ini
# borgo.socket
[Socket]
ListenStream=3000

[Install]
WantedBy=sockets.target
```

```ini
# borgo.service - what changes when borgo.socket stands beside it, for an app named my-app
[Unit]
Requires=my-app.socket
After=network.target my-app.socket
```

and its start line becomes `/usr/local/bin/bun /srv/my-app/node_modules/.bin/borgo start` in place of `bun run start`. That is not a detail: systemd hands the socket to the process it starts and names it in `LISTEN_PID`, and borgo takes the socket only as that process. `bun run start` is a process of its own that starts `borgo start` as its child, so under it the socket is refused at startup ([`BORGO_E3131`](errors.md#borgo_e3131)) - a start script that does more than `borgo start` has to do the rest elsewhere (`ExecStartPre=`).

Copy the two to `/etc/systemd/system/` under the app's name, `systemctl enable --now my-app.socket my-app`, and from then on `systemctl restart my-app` drops no connection. Nothing is configured in borgo: systemd sets `LISTEN_FDS=1` and `LISTEN_PID`, the front finds the socket as descriptor 3 and serves on it in place of opening `PORT` - `PORT` and `BORGO_HOST` are then not read, the address is the unit's - and `borgo start` passes the descriptor on to the front it starts. TLS at the front works on it as on a port of its own, and `borgo mirror` under a `.socket` unit serves on its socket the same way.

What the front checks before it serves on a descriptor it did not open: that `LISTEN_PID` names this process, or its parent when that is the `borgo start` handing the socket on - no further ancestor, so a wrapper script between systemd and borgo is refused: `exec` from it ([`BORGO_E3131`](errors.md#borgo_e3131)), that there is exactly one ([`BORGO_E3130`](errors.md#borgo_e3130)), and that descriptor 3 is a socket, a stream socket, tcp, and listening ([`BORGO_E3132`](errors.md#borgo_e3132)). Anything else refuses the startup: a port is never opened beside a socket that was asked for and could not be used.

On the way out the order changes: after `BORGO_SHUTDOWN_DELAY` the front closes its copy of the listener, serves what it had already accepted for 100 ms more, and only then shuts down. Without the wait, a connection accepted a moment before the shutdown has its request read a moment after and is closed unanswered - one to seven requests per restart when measured, none in five runs with it. On a port of the process's own the order is as before: closing that listener early would refuse exactly the connections that, on a handed socket, wait for the successor.

Limits: Linux with systemd (or anything that speaks its protocol); one socket; a request the old process is still answering when `BORGO_SHUTDOWN_TIMEOUT` ends is cut as before; and a websocket or an event stream is closed by the restart and reconnects to the new process - what is not refused is the connection that arrives during it. Two services started on one socket by mistake both accept on it, and nothing in either can tell.

For a redeploy with no dropped requests on anything else, run two instances and switch the proxy between them:

```bash
# start the new version on a second port
PORT=3001 API_PORT=3502 bun run start &
# wait until it is ready: /readyz answers 200 only when the render service
# is reachable and every check the app registered passes
until curl -fs -o /dev/null http://localhost:3001/readyz; do sleep 0.5; done
# point the proxy at :3001, reload it, then stop the old instance
systemctl reload caddy
kill -TERM "$OLD_PID"
```

Until the old instance has ended, `borgo reload` in this folder goes to the old one. The new one takes over within 15 seconds after that, and writes a line in its log when it has: wait for that line before the next `borgo reload`.

`/readyz` and not `/healthz`: the second answers 200 even while the render service is down, reporting `"status":"degraded"` in a body `curl -f` does not read. See [readiness](#readiness-readyz). With `BORGO_SHUTDOWN_DELAY` set and the proxy probing `/readyz` itself, the `kill` alone is the switch: the old instance fails its probe, serves until the proxy has stopped sending, and exits.

A tab that was open across the deploy holds the old build's components. Since 1.1 the props a client navigation fetches name the build that made them, and a tab on another build loads the next page whole instead of rendering new data with old code — see [when the client cannot cope](client-navigation.md#when-the-client-cannot-cope).

With a single instance and a supervisor that restarts on exit, the window is the shutdown grace plus the boot time — usually under a second, but not zero. Docker's default `docker stop` grace is 10 seconds, which matches `BORGO_SHUTDOWN_TIMEOUT`'s default; lower one if you lower the other.

## Rotating the session key

`SESSION_SECRET` signs every session cookie, so replacing it used to sign everybody out. `SESSION_SECRET_PREVIOUS` names the keys that signed before it, comma separated: a cookie one of them signed is still read, and none of them ever signs. A rotation that signs nobody out:

1. **Generate the new key**: `openssl rand -base64 48`.
2. **Move the current key to `SESSION_SECRET_PREVIOUS` and set the new one as `SESSION_SECRET`**, in the same change to the environment:

   ```bash
   SESSION_SECRET="<the new key>"
   SESSION_SECRET_PREVIOUS="<the key that was SESSION_SECRET>"
   ```

3. **Restart.** Sessions signed with the old key keep working. Every session written from now on — a sign-in, a [`RenewSession`](auth-and-sessions.md#a-session-that-lasts-while-it-is-used) — is signed with the new one.
4. **Take the old key out** once the longest session it signed has run out: `Auth.MaxAge`, seven days by default, or the longest `maxAge` the app passes to `SetSession`. Until then the old key still opens sessions, which is the point of keeping it and the reason not to keep it longer.

**If the key leaked, skip the list.** Set a new `SESSION_SECRET`, leave the leaked key out of `SESSION_SECRET_PREVIOUS`, restart: every session is over, and signing everybody out is the one thing that helps.

A previous key is held to the same rule as the current one: if it is shorter than 32 bytes it refuses the boot — `borgo: SESSION_SECRET_PREVIOUS: key 2 is 12 bytes, and a key is at least 32 …` — naming its position and never its value. Spaces around a key are dropped, and a key cannot contain a comma, which the output of `openssl rand -base64` never does. With several instances the two keys have to reach every instance before any of them signs with the new one; [more than one instance](more-than-one-instance.md#sessions-and-the-key) has the order.

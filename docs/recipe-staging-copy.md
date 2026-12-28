# A staging copy of the app

A second instance of the same app, where a change is looked at before it reaches the real one: its own address, its own database, its own secrets, a password in front, and nothing a search engine lists. borgo's part is one setting, `BORGO_NOINDEX=1`; the rest is the deployment.

**The same image, run twice.** Each copy is a container of its own with its own volume or database, its own environment, and a port of its own on loopback for the proxy:

```yaml
services:
  app:
    image: ghcr.io/you/app:${APP_TAG:-latest}
    env_file: .env.production
    environment:
      DB_PATH: /data/app.db
    volumes:
      - data:/data
    ports:
      - "127.0.0.1:3000:3000"
    restart: unless-stopped

  staging:
    image: ghcr.io/you/app:${STAGING_TAG:-latest}
    env_file: .env.staging
    environment:
      DB_PATH: /data/app.db
      BORGO_NOINDEX: "1"
      # the same build: redirects.ts's hosts would send this copy's visitors
      # to the live names. Or leave canonical's to out and set BORGO_ORIGIN
      BORGO_HOSTS: "off"
    volumes:
      - staging-data:/data
    ports:
      - "127.0.0.1:3001:3000"
    restart: unless-stopped

volumes:
  data:
  staging-data:
```

What has to differ between the two environment files, and why:

- **The names it moves.** `redirects.ts`'s [hosts](pages-and-routing.md#hosts) are the build's, so the staging copy would send a visitor under a live name - or, with a `canonical` name, every visitor - to the live site. `BORGO_HOSTS=off` answers none of them on this copy. A `canonical` written without a `to` is `BORGO_ORIGIN` instead, which each copy sets to its own address, and then the staging copy keeps its moves, to its own name.
- **`SESSION_SECRET`.** With the same key a session cookie of one copy is a session on the other, and staging is where people try things.
- **The database.** Its own file, its own Postgres database (`DATABASE_URL`), never a second name for production's: a migration under test runs against it. Copy data across on purpose when you need it, with whatever in it that names real people taken out.
- **What reaches people.** Letters from staging go to you, not to the addresses in its data: a `CONTACT_TO` of your own, and a mail server that keeps what it is sent instead of delivering it - [Mailpit](https://mailpit.axllent.org) beside the container is one - or a provider's sandbox key. The same for push keys and webhooks.
- **`BORGO_PUBLIC_*` values are not in this list.** They are frozen into the client bundle at build ([environment](environment.md#where-the-values-come-from-honestly)), so one image carries one set: a copy that needs other client values needs its own build.

**Search engines.** `BORGO_NOINDEX=1` puts `X-Robots-Tag: noindex, nofollow` on every answer of the public port - pages, files of `public/`, the api, a redirect, a `404` - replacing one the app wrote, and answers `/robots.txt` with `Disallow: /` whatever `public/` holds, whose own file names the production sitemap. The two do different work. The header is what keeps a page out of an index, and an engine reads it only on a page it fetched; `Disallow` keeps the crawlers that read robots.txt - most search engines and the crawlers of AI companies - from fetching anything. An address on the copy that some other site links to can still be listed without its content, which is why the header is on everything and not only on pages. It is independent of `BORGO_SECURITY_HEADERS`, and `borgo export` does not apply it: a static copy is served by another server, which sets the header itself.

**A password in front.** `noindex` is a request, honoured by those who honour it; what keeps the copy to the people meant to see it is the proxy asking for a password before anything reaches the app:

```caddy
staging.example.com {
	basic_auth {
		# a user, and the hash `caddy hash-password` prints for the password
		preview <the hash>
	}
	reverse_proxy 127.0.0.1:3001
}
```

The browser asks once and sends the credentials with every request to the host after that. A crawler gets `401` for every address, `/robots.txt` included: behind the password, `noindex` and `Disallow` are for the day the password is shared or taken away. The app sees an `Authorization` header it does not read; its own sign-in works as on production, behind it. `basic_auth` is the directive's name from Caddy 2.8; before it, `basicauth`. In nginx it is `auth_basic` and a file `htpasswd` writes. The password is the only thing keeping staging private: share it as you would any other, and change it when someone leaves.

**Deploying a branch to it.** CI builds the image as it does for production, tags it with the commit, and has the server run that tag in the `staging` service. A push to a branch named `staging`, in GitHub Actions:

```yaml
name: staging
on:
  push:
    branches: [staging]

# one deploy at a time: two pushes would race on the server's .env
concurrency:
  group: staging
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/you/app:${{ github.sha }}
      - name: run it
        env:
          SSH_KEY: ${{ secrets.STAGING_SSH_KEY }}
          KNOWN_HOSTS: ${{ secrets.STAGING_KNOWN_HOSTS }}
        run: |
          mkdir -p ~/.ssh
          printf '%s\n' "$KNOWN_HOSTS" > ~/.ssh/known_hosts
          printf '%s\n' "$SSH_KEY" > ~/.ssh/staging && chmod 600 ~/.ssh/staging
          ssh -i ~/.ssh/staging deploy@staging.example.com "${{ github.sha }}"
```

On the server, the key that CI holds runs one script and nothing else - `command="/srv/app/deploy-staging.sh",restrict` before it in `~deploy/.ssh/authorized_keys` - and the script is handed the commit as `SSH_ORIGINAL_COMMAND`:

```bash
#!/bin/sh
set -eu
tag="$SSH_ORIGINAL_COMMAND"
case "$tag" in *[!0-9a-f]* | "") echo "not a commit: $tag" >&2; exit 1 ;; esac
cd /srv/app
# pulled before anything names it: a commit with no image stops here
STAGING_TAG="$tag" docker compose pull staging
# kept in .env, which compose reads, so a later `docker compose up` runs the same tag;
# rewritten whole, so a file without a final newline is not glued to the new line,
# and in place, so it keeps its owner and its mode
touch .env
{ grep -v '^STAGING_TAG=' .env || true; printf 'STAGING_TAG=%s\n' "$tag"; } > .env.next
cat .env.next > .env && rm .env.next
docker compose up -d staging
```

- **A private repository's image is private too.** An image pushed with `GITHUB_TOKEN` takes the repository's visibility, so the server pulls it after a `docker login ghcr.io` once, with a token that can read packages and nothing else.
- **`docker compose up -d staging` touches nothing else.** Production keeps running whatever its own tag says, and is deployed by its own job, from `main`.
- **The host key is a secret of the repository**, written to `known_hosts`, so the job talks to your server and no other; `ssh-keyscan` from the job itself would believe whoever answered.
- **The key for staging is not the key for production**, and with `command=` and `restrict` it cannot open a shell, forward a port or run anything but the script, whatever CI is made to send.
- **One copy per branch** - a preview of every pull request at an address of its own - is the same idea with a service per branch and a wildcard host in the proxy. It is more to keep running than one `staging`, and most sites need the one.

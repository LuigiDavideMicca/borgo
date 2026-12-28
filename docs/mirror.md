# A mirror near the visitors

What this covers: running a second, small server near the visitors of a borgo app, which answers from its own copies what the app shares with everybody and passes everything else on to the app. How it decides what to keep, how the app and the mirror recognise each other, how a purge reaches it, how a visitor is sent to the nearest one, what it costs, and when not to run one. A mirror is new in 1.4, its variables and its behaviour alike.

None of it is needed to run borgo. An app that sets none of these variables answers exactly as it did before.

## What a mirror is

The app runs where its database is - the *origin*. A visitor far from it pays the round trip on every request. [A CDN](cdn.md) answers part of that with someone else's servers, which terminate TLS and see the traffic. A mirror answers the same part with a server of your own:

```
visitor (Madrid) --> mirror (a VM in Madrid)  --https + key-->  origin (Helsinki)
                     keeps: /assets, shared pages,               renders, answers /api,
                     cards, sitemaps, feeds                      holds the database
                     passes on: everything else
```

It is the Go front of the app started in another mode: no render service, no `/api`, no handler of the app mounted. It keeps what the origin marks shareable and forwards the rest - signed-in pages, form actions, `/api`, `?__borgo=props`, `/ws`, event streams - as a reverse proxy.

Only the shareable part gets faster. A page that exports [`revalidate`](pages-and-routing.md#cached-pages), the build's files, social cards, sitemaps and feeds come from the mirror; everything personal still makes the trip, now with one short hop more in front of it. For an app that is mostly signed in, [moving the origin](cdn.md#before-a-cdn-where-the-server-is) is the better answer.

## What it keeps

The rules are the ones [`BORGO_CDN`](cdn.md#pages-a-cdn-may-keep) writes, read off the origin's own answers, so there is one decision and two readers of it. A mirror keeps an answer when the origin said, in the words a shared cache reads, that it may:

- `public` with `s-maxage` (a shared page) or `max-age` (a file of `/assets`, which says `immutable` for a year);
- a picture of [`/_image`](images.md#what-_image-answers), passed to the origin and kept by the same words: one of `public/`, `images/` or the store that `Shared` says is everybody's, given `s-maxage` - a year for one of the store where the purge reaches the mirror, `maxAge` otherwise - and dropped by `borgo.RevalidateImage`'s tag purge. A private picture of the store is forwarded and never kept;
- status `200`, no `Set-Cookie`, no `Vary` other than `Accept-Encoding`, not a range;
- and never when it says `private`, `no-store` or `no-cache` in any form, or a `Cache-Control` the mirror cannot read whole.

So a page [`api/middleware.go`](middleware-and-authorization.md) stands in front of, a page in several languages chosen by `Accept-Language`, a page whose nonce could not be traded for hashes, the loader data of a client navigation, a 404 and every `/api` answer the handler did not mark with `borgo.Cache` all come back `private` from the origin, and the mirror keeps none of them.

The origin gives a mirror that decision whether `BORGO_CDN` is on or not: a request that carries the mirror's key is told what a CDN would be told. A visitor who reaches the origin directly still gets a shared page `private, no-store` unless `BORGO_CDN` is set. A `revalidate = "manual"` page is given to a mirror only while every purge reaches the mirrors (below), and kept there a day at most.

What a request must be to be answered from a copy, or to fill one:

- `GET` or `HEAD`; a `HEAD` is answered from a `GET`'s copy and never fills one.
- No `Authorization`, no `Range`, no upgrade, no `?__borgo`, and a path in its one spelling - `/api` included, so `//api/x` is never a second key for `/api/x`.
- To *fill* a copy, no `Cookie` at all. A visitor with cookies is answered from the copies there are and otherwise forwarded with their cookies, and what the origin answers them is never kept. Whatever a cookieless request is answered is what anybody would be; a visitor's answer is theirs.
- Not a visitor with a session cookie and no csrf cookie: the origin renders that visitor a page of their own to mint the token a form needs, and the mirror sends them there.
- Over the scheme of the site (`BORGO_MIRROR_SITE`): an `http` request to an `https` site is forwarded and not kept.

The key of a copy is the path in its [one spelling](architecture.md#one-spelling-per-page) and the query as the request wrote it, with the coding it was sent in. The host is not in it, because the mirror tells the origin the host of `BORGO_MIRROR_SITE` on every request it may keep, and keeps copies of one site. A request for another name - the bare domain the site moved away from - is forwarded under its own name, so the origin's [host redirects](pages-and-routing.md#hosts) answer it, and is never kept. A path in another spelling is forwarded too, and the origin's `308` passes through and is never kept: the spelling is the origin's to decide, `trailingSlash` of `redirects.ts` included, so a copy is keyed on the one spelling, or on it with its trailing slash where the site wants one - and `Revalidate("/about")` reaches the copy of `/about/` all the same. The origin's `Content-Security-Policy`, the one each page adds to, is kept with the copy and answered as it was.

A copy is served for its `s-maxage` (or `max-age`), less what `Age` said it had already lived. Then, for its `stale-while-revalidate`, the old copy is answered at once while one request in the background fetches the next. Past that, the next request goes to the origin, and if the origin cannot be reached or answers 5xx, the old copy is answered for as long as `stale-if-error` allows - the origin's own, or `BORGO_MIRROR_STALE_IF_ERROR` (`1h`) when it says none. With no copy to give, the visitor gets a short page saying the site is not answering, `502` (`504` on a timeout), `Retry-After: 5`, never kept.

That last rule is what keeps one mistake of the app's from being everybody's: [`borgo.Cache`](api-reference.md) on an `/api` route that reads the session says `public` of an answer that is somebody's. A mirror - like a CDN - keeps what `public` says it may, and it is only because a fill never carries a cookie that the copy is the signed-out answer rather than a visitor's. Do not mark anything that depends on the session with `borgo.Cache`: behind a mirror or a CDN, that answer is shared.

Misses of one address that arrive together share one fetch. The first goes to the origin; the others wait for it, at most `BORGO_RENDER_TIMEOUT` (`30s`), and are answered from the copy it left. Nothing else of the first one's answer is handed to them: when the origin answered something the store does not keep - a private page, an error - or the wait ran out, each of them asks the origin for its own, as if it had been alone. A burst on a page that has just gone out of the store is one request to the origin, and a burst on a private page is never answered with one visitor's page.

Every answer says what the mirror did in `X-Borgo-Mirror`: `hit`, `stale`, `miss` (asked the origin, kept the answer if it could), `bypass` (asked the origin, not a request a copy may answer) or `error`. The tag headers the origin writes (`Surrogate-Key`, `Cache-Tag`, `CDN-Tag`) are kept with the copy and taken off the answer.

The copies are held in memory, up to `BORGO_MIRROR_MEMORY` (64 MiB), and with `BORGO_MIRROR_CACHE_DIR` on disk as well, up to `BORGO_MIRROR_DISK` (1 GiB). Each copy is charged its body and, besides it, its headers and about a kilobyte of bookkeeping, to memory always and to the disk with its file, so a flood of tiny answers fills the budget as surely as a few large ones; and at most 65536 copies are held whatever their size. The least recently used copy goes first when a budget is full.

What a stream of made-up queries can do is bounded too: one path holds at most 64 copies, its query variants and codings together, and a new one pushes out that path's least recently used variant, never another path's copy - a copy of a query before the page's own. Since 1.4.1 a page keeps at most 16 copies of queries it never declared, as [the origin's cache does](pages-and-routing.md#the-query-of-a-cached-page), and a page that exports `cacheQuery` is keyed on those names here too: the origin tells its mirrors which they are, on the answers it gives them, and a mirror asks the origin with those pairs alone. An answer is held in memory until it has been read whole, so one is not kept when it is larger than 32 MiB or a quarter of `BORGO_MIRROR_MEMORY`, when 64 fills are already under way, or when the fills under way already hold half of `BORGO_MIRROR_MEMORY`; it is passed on to the visitor either way. At most 8 refreshes run in the background; past that, a stale copy waits for the next request to be refreshed.

A purge that arrives while a fetch is under way wins: a fetch that began before a purge naming its address does not put back what the purge dropped.

On disk each copy is a file of its own, written aside, synced and renamed into place, and sealed with an HMAC under a key derived from `BORGO_MIRROR_KEY`. At boot the mirror reads back every copy whose seal holds, whose target is a path of the origin, whose headers it would still keep and whose copy has not ended, and removes the files of its own name that fail any of that. A file of any other name is left alone. A new key is a cold store: the old files no longer verify and are removed. The directory is made the owner's alone (`0700`) at boot where the system has modes; on Windows give it an ACL that admits the account the mirror runs as and nobody else.

## The link to the origin

Each mirror has a key of its own, at least 32 bytes (`openssl rand -base64 48`): `BORGO_MIRROR_KEY` on the mirror, and the same value on the origin under the mirror's name. The origin lists its mirrors by name in `BORGO_MIRRORS`, and keeps each key in a variable of its own, never in the list, so a list that is printed or logged holds no secret:

```bash
# on the origin
BORGO_MIRRORS=mad=https://mad.example.com,fra=https://fra.example.com
BORGO_MIRROR_KEY_MAD=<mad's key>
BORGO_MIRROR_KEY_FRA=<fra's key>
```

A name is lowercase letters, digits and `_`, and its key variable is `BORGO_MIRROR_KEY_` and the name in capitals. A mirror listed without its key, a key shorter than 32 bytes, one name twice, two mirrors with the same key - the origin could not tell them apart - and a `BORGO_MIRROR_KEY` on the origin itself, which is a mirror's variable, are refused at boot by the variable's name, never its value.

Every request a mirror forwards carries its key in `X-Borgo-Mirror-Key`, with what the mirror knows of the visitor:

- `X-Borgo-Mirror-Client`, the visitor's address, read by the mirror under its own [`BORGO_TRUSTED_PROXIES`](deploy.md#environment-reference) - the peer, or what a proxy in front of the mirror that it trusts wrote in `X-Forwarded-For`;
- `X-Borgo-Mirror-Proto`, the scheme the visitor used, by the same rule.

The origin compares the key with every listed one in constant time - all of them, whichever matched - before anything else reads the request. With the key of a listed mirror, the request is that mirror's: its name is recorded (the origin's access log writes it as `via_mirror`), the stated address becomes the request's own - `borgo.ClientIP`, the access log, [`borgo.Country`](middleware-and-authorization.md#the-visitors-country) from a GeoIP file and the login limit all see the visitor - and the stated scheme is the one the page is rendered for. The forwarding headers a proxy would state (`X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `X-Request-Id`, the `BORGO_COUNTRY_HEADER`) are deleted from a mirror's request, so the mirror's word is the only one, whatever address it states. A request that names any of the mirror headers with a key no listed mirror has, or with none, is refused `403` and logged without what it sent. An origin with no `BORGO_MIRRORS` deletes the three names and believes nothing.

Revoking a mirror is taking its entry out of `BORGO_MIRRORS` (and its key variable) and restarting the origin: from then on its requests are refused and it is sent no purge, and the other mirrors go on as before.

The mirror reaches the origin over `https` (`http` only to its own machine, for a test or a tunnel), because the key and every visitor's cookies travel with the requests. The origin is a fixed origin in `BORGO_MIRROR_OF`: nothing in a request can send the mirror anywhere else, and a redirect the origin answers is passed to the visitor, not followed. The mirror never logs the key, and neither does the origin.

`/metrics` on the origin is never answered to a mirror's request, which is a request from outside however it arrived.

## Purges

`borgo.Revalidate` and `borgo.RevalidateTag` on the origin drop its own copies at once and send the same invalidation to every mirror of `BORGO_MIRRORS`, after the call has returned. Each is `POST <mirror>/__borgo/mirror/purge` with that mirror's own key in `X-Borgo-Mirror-Key` and the purge as a body, `{"id":"…","kind":"tag","value":"posts"}`. They go through the same queue in memory as the [CDN purges](cdn.md#invalidation-out-to-the-cdn) - retried after about a second and then twice as long up to a minute, six attempts, at most 256 waiting - and every mirror is tried even when another failed; a retry sends to all of them again, and a purge twice is a purge. The CDN's secret is never sent to a mirror. [`OnPurge`](cdn.md#invalidation-out-to-the-cdn) replaces the queue for mirrors too: its function is handed every purge, and `borgo.SendPurge` sends it to the templates and the mirrors.

A mirror drops what the purge names by the origin's own rules: a path with its query variants, `/blog/*` with `/blog` and everything under it, a tag in the spelling the origin wrote on the copy. A mirror that missed a purge - down, unreachable for the whole minute of retries - keeps the copy until its `s-maxage`, a day for a manual page.

The purge endpoint answers a request without the right key `404`, as if it did not exist, and says so in the log at most once in ten seconds, with how many were refused. By default it is on the mirror's public port, behind the same TLS as the site. `BORGO_MIRROR_PURGE_ADDR=10.0.0.2:8081` moves it to a listener of its own - a private network between the two servers, say - and the public port then answers it `404` to everybody; the origin's `BORGO_MIRRORS` names that listener (behind TLS of its own: a purge is sent over `https`, or `http` to the origin's own machine only).

## Running one

A mirror is the app's own image or binary, started with `borgo mirror` instead of `borgo start`. It needs the binary the build wrote (`dist/api`) and nothing else of the app: no render service is started, no handler is mounted, no `SESSION_SECRET` is read. `cmd/borgo-mirror` is the same mirror with no app compiled in, for those who would rather not have the app's code on the second server:

```bash
go install github.com/LuigiDavideMicca/borgo/v2/cmd/borgo-mirror@latest
```

On the mirror:

```bash
BORGO_MIRROR_OF=https://origin.example.com      # the origin, by a name that never resolves to a mirror
BORGO_MIRROR_SITE=https://www.example.com       # the site the visitors ask for
BORGO_MIRROR_KEY=<this mirror's key>
BORGO_MIRROR_CACHE_DIR=/var/cache/borgo-mirror  # optional: copies survive a restart
```

On the origin:

```bash
BORGO_MIRRORS=mad=https://mad.example.com
BORGO_MIRROR_KEY_MAD=<the same key>
```

Two names matter. Visitors ask for `www.example.com`, which DNS sends to the nearest server (below). The mirror asks the origin by a name of its own, `origin.example.com`, that always resolves to the origin: if `BORGO_MIRROR_OF` resolved to a mirror, the mirror would ask itself. It refuses that twice: at boot it asks the origin's `/healthz` with its key, and refuses to start when the answer is a mirror's `508`; and any request that arrives with its key is answered `508` and logged. An origin that cannot be reached at boot is not refused - the mirror serves its copies and its error page until it can. The origin's certificate must cover the origin's name, since that is the name the mirror's TLS asks for; the `Host` it sends is the site's. With Caddy on the origin, list both names on the site's block:

```caddy
www.example.com, origin.example.com {
    reverse_proxy localhost:3000 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
    }
}
```

And the mirror is a site of its own name, so its certificate covers `www.example.com` too: Caddy on the mirror gets one by the HTTP challenge once DNS sends some visitors there, or use the DNS challenge when the GeoDNS answer for the mirror's own region is not where Let's Encrypt asks from.

With Docker compose, the same image as the origin, a different command:

```yaml
services:
  mirror:
    image: ghcr.io/you/app:1.4.0       # the image the origin runs
    command: ["bunx", "borgo", "mirror"]
    restart: unless-stopped
    environment:
      BORGO_MIRROR_OF: https://origin.example.com
      BORGO_MIRROR_SITE: https://www.example.com
      BORGO_MIRROR_KEY: "${BORGO_MIRROR_KEY:?missing - this mirror's key, BORGO_MIRROR_KEY_<NAME> on the origin}"
      BORGO_MIRROR_CACHE_DIR: /data/mirror
      BORGO_HOST: 0.0.0.0
    volumes:
      - mirror:/data
    ports:
      - "127.0.0.1:3000:3000"          # caddy on the host terminates tls
    healthcheck:
      test: ["CMD", "bun", "-e", "fetch('http://127.0.0.1:3000/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 30s
      timeout: 5s
volumes:
  mirror:
```

The image's user owns `/data`, so the cache directory under it is writable. Caddy on the mirror's host is the reverse proxy of [deploy](deploy.md#reverse-proxy), pointed at `localhost:3000`; the mirror believes its `X-Forwarded-For` and `X-Forwarded-Proto` because it is on loopback, which `BORGO_TRUSTED_PROXIES` trusts unless told otherwise.

A small VM is enough to start with: the mirror renders nothing, it holds copies and copies bytes. Measure it under your own traffic before sizing it down further.

### Health, metrics and logs

- `/healthz` is public, as it is on the origin, and says `"mode":"mirror"`, whether the origin answers its own `/healthz` (`"origin":"reachable"` or `"down"`, asked at most once a second), and how many copies it holds and how many bytes in memory and on disk. Degraded when the origin is down.
- `/readyz` is `200` while the mirror serves, and `503` while it drains after a stop signal (`BORGO_SHUTDOWN_DELAY`). An origin that is down does not make it unready: that is what the stale copies and the error page are for, and taking the mirror out of DNS for it sends its visitors to the same origin.
- `/metrics`, with `BORGO_METRICS=1` and the same access rule as the origin's - on a mirror reached from the internet, set `BORGO_METRICS_TOKEN`, since without it a request that reached the port itself may read it - counts `borgo_mirror_requests_total` by `result` (`hit`, `stale`, `miss`, `bypass`, `error`), `borgo_mirror_purges_total`, `borgo_mirror_purged_copies_total`, and the store's `borgo_mirror_cache_entries`, `borgo_mirror_cache_memory_bytes` and `borgo_mirror_cache_disk_bytes`.
- The access log (`BORGO_ACCESS_LOG=1`) writes `kind` `mirror` for an answer from a copy, fresh or stale, and a `mirror` field with the result on the line of every request it answered from a copy or forwarded. The origin's own access log names the visitor as the client, and the mirror in `via_mirror`.

## Sending visitors to the nearest server

A mirror is useful only if the visitors near it reach it. Three ways, each with its trade:

- **GeoDNS with health checks.** The site's name answers a different address by where the resolver is. [Bunny DNS](https://bunny.net/dns/) does it with its *smart records*, by region or by latency - check what its monitoring of an address covers before relying on it to take a dead one out; [AWS Route 53](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-latency.html) does it with *latency* or *geolocation* records and health checks of its own. The visitor talks to your servers alone, which is the point of a mirror. The costs: DNS is answered by the resolver's location, not the visitor's (a public resolver far away sends them to the wrong place, though most send the client's subnet); a server that dies stays in answers until the health check notices and the record's TTL runs out, so keep the TTL short (60 seconds); and each server needs a certificate for the site's name.
- **A mirror per region under its own name**, `es.example.com`. Nothing from DNS, and nothing to go wrong in it, and the worst for links: a page shared from one region names that region.
- **A CDN in front instead.** If a third party terminating TLS is acceptable, [a CDN](cdn.md) is many servers someone else runs, with routing that already works; a mirror is worth its upkeep when it is not.

Costs, as orders of magnitude rather than prices - check the provider's page: a small VM is a few euros a month (Hetzner, Netcup, OVH all have one in Europe); a DNS zone with latency or geographic records is under a euro a month plus well under a euro per million queries at Route 53, and Bunny prices its DNS per million queries too; the certificate is free from Let's Encrypt. The real cost is the second server to patch, monitor and keep at the same version as the origin.

## Privacy

A mirror is a server you run, so nobody new sees the traffic: TLS ends at the mirror, and from the mirror to the origin it is TLS again. What changes is where the traffic is: the visitors near the mirror are seen in the country of the mirror, its logs hold their addresses (the access log, if on, and the logs of the proxy in front), and the copies on its disk are pages that were already public. Say on the privacy page where the servers are. A DNS provider with geographic records sees which resolvers ask for the site's name, as any DNS provider does.

What a mirror holds that matters: its key. Whoever holds it can state any visitor address to the origin as that mirror, and empty that mirror's copies - not another mirror's, whose key is its own. Keep it out of the image, in the environment of the two servers. A mirror that is compromised is revoked by taking it out of `BORGO_MIRRORS`; a key that leaked is rotated on that mirror and under its name on the origin, and until both have the new one the origin refuses the mirror, loudly. A mirror holds no `SESSION_SECRET` and verifies no session; it shares only what the origin already marked as the same for everybody.

## When not to run one

- The app is mostly signed in, or mostly `/api` and actions: the mirror adds a hop and saves nothing. Move the origin closer instead.
- The visitors are mostly in one region: put the origin there.
- Realtime is the point: `/ws` and event streams are forwarded, so they still end at the origin, a hop further away.
- There is nobody to run a second server: an unpatched mirror is a liability, and a down one is an outage for the visitors DNS sends to it until the health check takes it out.
- The pages change with every request and have no `revalidate`: there is nothing to keep.

Measure first: the round trip from where the visitors are to the origin, and how many of their requests are for shared pages and files. If it is 30 milliseconds and a third of the requests, a mirror is a lot of upkeep for little.

## Limits

- One mirror keeps one site: the host the origin is told is `BORGO_MIRROR_SITE`'s. An origin with [several sites](sites.md#the-page-cache-and-a-cdn) is one mirror per site that needs one.
- `/ws` and event streams are passed through, not terminated near the visitor.
- A purge that fails for a minute of retries is lost; the copy goes at its `s-maxage`. `OnPurge` with a [job queue](jobs.md) keeps them.
- A visitor with a session and no csrf cookie, and every request with `Authorization`, go to the origin.
- A `HEAD` with no copy is forwarded and fills nothing.
- Adding or revoking a mirror is a restart of the origin: the list is read at boot.

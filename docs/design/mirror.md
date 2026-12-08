# Design note: a mirror

Status: built in 1.4, provisional. [A mirror near the visitors](../mirror.md) is the operator's page; this note keeps the reasoning, and the answers below say what was decided.

## What was built, against the questions

- **One mirror or several, and how a visitor reaches one.** Several, each listed in the origin's `BORGO_MIRRORS` for purges. Reaching the nearest is left to DNS: GeoDNS with health checks, a name per region, or a CDN instead; the operator's page weighs them.
- **Copies on disk.** Yes, with `BORGO_MIRROR_CACHE_DIR`: each copy in a file of its own, read back at boot when it has not ended. Not keyed to the origin's build id: a copy ends by its own window and by purges, and the build's files are named by their content.
- **A burst of misses.** One fetch per address: the others wait for it and are answered from the copy, or ask for their own when it left none.
- **The same binary or a program of its own.** Both: `borgo mirror` starts the app's binary as a mirror, mounting nothing of the app, and `cmd/borgo-mirror` is the mirror with no app compiled in.
- **The nonce.** Not re-minted at the mirror. The mirror keeps what the origin marked for a shared cache, which is the copy whose nonce the origin already traded for the hashes of its scripts; a page that cannot make that trade is `private` and the mirror forwards it. One decision, made at the origin, read by the CDN and the mirror alike - the mirror does not need to understand a page to keep it.
- **Languages.** Not kept: a page in several languages is `private` from the origin, as for a CDN. The mirror could key on `Accept-Language`, and does not, so that the origin's one decision stays the only one.
- **`/ws` and event streams.** Passed through to the origin, not terminated at the mirror.
- **What an operator sees.** The mirror's own `/healthz` (origin reachability, copies held) and `/metrics` (`borgo_mirror_*`), and `kind` `mirror` in its access log. The origin's log names the visitor, not the mirror.
- **Trust.** Not `BORGO_TRUSTED_PROXIES`: a key per mirror, `BORGO_MIRROR_KEY` on the mirror and `BORGO_MIRROR_KEY_<NAME>` on the origin, checked before anything reads the request, so one mirror is revoked alone and the origin knows which one asked. Past it, the visitor's address and scheme the mirror states are believed, and nothing a proxy would state is.

The note as it was written before any of it was built follows.

## The problem

A borgo app runs where its database is. A visitor far from that server pays the round trip on every request: about 80 to 90 milliseconds from Spain to Helsinki, before anything is rendered. [Behind a CDN](../cdn.md) answers part of it - the build's files, and the pages that export `revalidate` - with a third party in the path, which terminates TLS and sees the traffic. A mirror would answer the same part with a second borgo process the owner runs, on a server near the visitors.

## The idea

A *mirror* is the front of a borgo app with no api and no render service of its own: a cache that pulls from the origin.

```
visitor (Madrid) --> mirror (Nuremberg, or a VPS in Madrid) --> origin (Helsinki)
                     keeps: /assets, shared pages, cards        renders, answers /api,
                     forwards: everything else                   holds the database
```

- `/assets/*`: fetched from the origin once and kept; the names are content hashes, so a copy is never wrong.
- A page the origin marks shareable (the same rule `BORGO_CDN` uses: `revalidate`, not behind `api/middleware.go`, one language) is kept for its `s-maxage` and replayed with a fresh nonce, as the origin's own cache does - the mirror is borgo, so it can re-mint the nonce where a CDN cannot.
- Everything else - `/api`, form actions, signed-in pages, `?__borgo=props`, `/ws`, event streams - is forwarded to the origin as a reverse proxy, untouched.
- `borgo.Revalidate` and `borgo.RevalidateTag` on the origin reach the mirror as a purge: the mirror would be one more target of the `BORGO_CDN_PURGE_*` templates, or be told on a channel of its own.

Started as the same binary with one variable naming the origin it mirrors, and a key shared with the origin for the purges and for the facts the origin must believe from it.

## What it would buy

- The CDN's gain for the shareable part, without a third company terminating TLS for the site.
- The page cache's guarantees at the edge, which a CDN cannot give: a nonce per answer, the `Set-Cookie` and residue refusals, the one-spelling rule before the key is built, and `Vary: Accept-Language` honoured - a page in several languages could be kept at the mirror, which no common CDN does.
- One more instance of the same software rather than a vendor's configuration to learn and to keep in step.

## What it would cost

- A second server to run, patch, monitor and pay for, with its own TLS certificate, and a mirror that is down is an outage for the visitors it serves unless DNS routes around it. A CDN is many servers someone else runs.
- Only the shareable part is faster. A signed-in page, an action or an `/api` call still makes the trip to the origin, now with one more hop in front of it (a few milliseconds near the visitor, but not zero). For an app that is mostly signed in, moving the origin is the better answer.
- Trust between the two: the mirror forwards requests and the origin must know the visitor's address and scheme. `BORGO_TRUSTED_PROXIES` already covers that if the mirror is listed; a mirror that is compromised can then state any address. The forwarded traffic between them must be TLS.
- Purges become a distributed problem: a purge that fails to reach one mirror leaves it stale until `s-maxage`. The queue of `purge.go` (or a job queue) is where that would be retried.
- Sessions: the mirror holds no `SESSION_SECRET`, so it cannot tell a signed-in request from a forged cookie. It does not need to - it shares only what the origin marked shareable, which is the same for everybody - but any future feature that wanted the mirror to act on a session would need the key, and the key on a second server is a second place to lose it.

## Open questions

1. One mirror or several, and how a visitor reaches the nearest: GeoDNS, an anycast address, or a mirror per country under its own name? The last one is the only one that needs nothing from DNS, and the worst for links.
2. Does the mirror keep copies on disk across restarts, as the origin does (`BORGO_CACHE_DIR`), keyed to the origin's build id it learns from the answers?
3. Is a mirror the same binary as the app, with the api unused, or a small program of its own? The same binary keeps the cache code in one place; a separate one has nothing to leak from the app.
4. Should the mirror also serve as the place `/ws` and event streams terminate, relaying to the origin? That moves the realtime round trip near the visitor too, and it is a much larger design (the relay is per process today: see [more than one instance](../more-than-one-instance.md)).
5. How does an operator see what the mirror holds: the origin's `/metrics` names, a mirror's own, or both?
6. Is the measured gain worth it for the sites in view? A test with the site behind Bunny first, then the same pages through a mirror on a small VPS in Madrid, both measured from Spain, would answer that before any of this is built.

## Recommendation

Not before the CDN setup of 1.4 has run on a real site and been measured. If the measurement shows the shareable pages are what visitors mostly request and TLS termination by a third party is the objection, build the smallest mirror: `/assets` and shared pages kept, everything else proxied, purged through the existing templates. Leave realtime and sessions out of it.

# Many customers from one app

One app, many customers, each under a name of its own - `acme.example.com`, `www.acme-shop.it` - with a configuration and a look of its own, and nothing of one ever answered to another. This note is the design: the model, what must hold, who is assumed to attack it, what is refused, and every place borgo keeps something, with how it is separated. The guide is [tenancy](../tenancy.md).

## The model

A **tenant** is data of the app's, not input of the build. The app has one Go function that says whose a host name is:

```go no-check
//borgo:tenant
func Tenants(ctx context.Context, host string) (borgo.Tenant[Config, Secrets], error)
```

1. The host is the request's own, normalised: lower case, no port, no trailing dot, an IDN in its `xn--` form. The function answers a tenant, `borgo.ErrNoTenant`, or any other error.
2. A `Tenant` is an **ID** that never changes and is never given to anybody else, an **Origin**, a **Public** configuration that reaches the browser, a **Private** one that never leaves the Go process, a **Theme** of CSS custom properties and a **MailFrom**.
3. The front asks once per request, after `redirects.ts`'s hosts and the monitors and before the app's middleware, the files, the page cache and the render. What it learns is held in memory and goes with the request; nothing later asks again.
4. Everything borgo keeps is under the tenant of the context it was written in. The key is built inside borgo, in one place (`internal/tenant`), and no handler writes it.
5. `borgo.InTenant(ctx, id)` and `borgo.AcrossTenants(ctx, why)` are the two ways a program with no request says for whom it works. With neither, whatever needs a tenant is an error.

An app without the function has none of this: no header, no wrapper, no key changed.

### Why not sites.ts

[`sites.ts`](../sites.md) answers another question. Its sites are a handful, written by the developer, checked by the build and known at boot: their files, feeds and shells are made once, and a mistake refuses the build. A tenant signs up at three in the morning, is suspended, moves its domain. Making `sites.ts` dynamic would take from sites what the build proves of them; and what a site shares on purpose - one session key, one storage, one queue, one set of topics - is exactly what a tenant must not share. So the *carriage* is one and the *source* is two: the render service is told a tenant where it is told a site, and the per-site shells, sitemaps, feeds, cards and heads are the same code asked for a tenant.

An app has one or the other. Both would be two answers to "whose origin is this page written under", so the boot refuses it. The names of the product itself - its landing page, the operator's admin - are a tenant the function answers like any other.

## Invariants

- **I1. Decided once, in Go, from the Host.** No header, query, cookie, path or body chooses a tenant. `X-Borgo-Tenant` is deleted at the door; `X-Forwarded-Host` is not read, from anybody: a proxy passes the Host on, as for sites.
- **I2. Unknown is 404, undecided is 503.** Neither renders, neither is cached by anything further out, and neither ever becomes another tenant or a default one.
- **I3. By construction.** A key borgo writes holds the tenant. A new store without a decision turns a test red on both halves: `TestTenantStoresAreDecided` decides by type, over every module of the repository, what can keep, and `tenant-stores.test.ts` looks for the module-level variables of the render half; the decisions are in `testdata/tenant-stores.txt` and `packages/borgo/test/tenant-stores.txt`. Neither sees what a function keeps in a variable of its own for the life of the process.
- **I4. Missing is an error.** Work outside a request names one tenant or says it is across them. No function reads "no tenant" as "all".
- **I5. A session is of one tenant.** Its signature covers the tenant, so a cookie moved, copied or tossed from another is a cookie nobody signed.
- **I6. The private configuration stays in Go.** The render service is never sent it, so no loader can hand it on by mistake.
- **I7. Nothing without the function.** An app that has none sends the same bytes and allocates the same.

## Who attacks

- **A visitor** who writes any Host and any header. Invented names cost one line of a bounded memory each and, past a budget, wait for one another; known tenants keep answering from a memory of their own, which no invented name can evict.
- **A customer** - signed in, an administrator of their own tenant - who wants to read or change another's: sends their cookie, a job id, an upload key, a topic or an id of theirs to another's host; fills a shared limit; attaches a domain that is somebody else's.
- **A page of a sibling subdomain**, which shares the registrable domain, and so SameSite, and may toss a cookie with `Domain=.example.com`.
- **Time**: a domain that moves from A to B, a tenant removed with a tab open, a queue full of its jobs, an answer still in flight when the change is made.
- **Not** an attacker: the app's own code, and the operator.

## The lookup

The answer is kept for `BORGO_TENANT_TTL` (30 seconds), a refusal for a third of it, an error not at all. Two memories: 10,000 names that have a tenant, 10,000 that have none, the oldest going first. One question per name is in flight at a time, and the function has 3 seconds. A visitor within its budget does not wait in the slow lane with a question a flood began: it asks its own, which takes that one's place.

Whether a name is invented is known only by its answer, so nobody is refused for asking; what is bounded is the outcome. A name that has a tenant costs its asker nothing. One that has none counts against the address it came from, and past 120 in a minute what that address asks about names never seen goes through a slow lane: 4 at once, one every 20 ms, the newest first, 400 waiting, which is what it begins in the 8 seconds a question waits. Everybody else's goes through another, 32 at once with 2,048 waiting. A name that had a tenant - its answer has aged, or `ForgetTenant` named it - has a third lane, 32 at once, that no invented name enters. `/_tenant/ask` has a slow lane of its own. A question that had no turn in 8 seconds is undecided, a 503. So a restart with a thousand tenants and nothing in memory answers them all, and a flood reaches the app's store 50 times a second at worst.

Behind a proxy that `BORGO_TRUSTED_PROXIES` does not name, every visitor is one address: a flood then makes the first request of a tenant never seen wait, and a flood faster than the slow lane can make it a 503. The boot says so, and the log when an address passes its budget.

`borgo.ForgetTenant(idOrHost)` drops what is known, in this process at once and in the others through `borgo.FanOutTenants`, the bus every other thing of [several instances](../more-than-one-instance.md) uses. With an id it drops the tenant's page copies too, here and at the CDN. Each call has a number, and an answer of the lookup carries the one before it was asked for: whatever is about to be kept for longer than a request - the answer itself, a page's copy, a header that lets a CDN keep one, a websocket that joins, an event stream that opens - compares the two, and one of before is not kept. Then what is open for an answer of before is closed, sockets and streams, by id or by the name it was opened under, and comes back to be judged afresh. Without a bus the other instances learn at the end of the TTL. The numbers of the last 10,000 names are kept: an answer from before the last one let go of may have been of that name, and is asked for again, while what is open ends for its own name alone, however many are forgotten.

## Every store, and what separates it

The scope is `tenant:<id>`. "Own" is a store that exists once per tenant.

| What borgo keeps | Separated by |
| --- | --- |
| Page cache, ISR, refusals, renders in flight, copies on disk | scope in the key; the copy is rendered under the tenant's origin. When it names none, that is the name it was looked up by, with no port but the server's own on `localhost` and under `borgo dev`, and the name is in the key. The room is shared, 512 copies and `BORGO_CACHE_BYTES`, and the copy that goes is one of the tenant that holds the most: nobody evicts another's by filling their own |
| The kept 404 page | the same key |
| Tags | a page's tag is stored and sent as `tenant:<id>/<tag>`, beside `tenant:<id>` |
| CDN | the shared answer's surrogate keys are those tags; a path or a prefix is purged as the tenant's tag, since borgo does not know every name a tenant has |
| Mirrors | an app with tenants lets a mirror keep no page |
| `redirects.ts`, route table, asset index, compiled policies, `pwa.ts`, the OpenAPI document, messages, `content/` | shared: the build's, the same for everybody |
| Pictures of `public/` and remote pictures at another size | shared: made from the build's files, or from an address fetched as nobody. One the middleware guards is not kept for others |
| Prefetched and visited pages in a tab | the browser's, per origin; an answer of another tenant than the document's reloads the page |
| Session cookie | the tenant is in what is signed; `__Host-` over https, where a tenant's bare `borgo_session` is not read |
| Session check memo, permission answers, open pages | live as long as one request |
| CSRF cookie | `__Host-` over https, and not signed: the browser itself makes one where no page did; a post another origin's page made is refused before the token is read |
| Sign-in attempts, `borgo.Limit`, `LimitWith`, account limits | scope in the key |
| Connections, bodies being sent, renders in flight, websocket handshakes per client | shared: they protect the machine from one client, whatever name it uses |
| Uploads, `storage.Disk`, `storage.S3` | folder `tenants/<id>/`, a signed URL's included |
| Realtime relay: topics, counts, histories, resume tokens, revocations | one relay per tenant |
| `SSEHub` | one hub per tenant inside it |
| `ForgetFor` calls remembered, open streams of kept hubs | by tenant: a revocation is asked of, and ends, one tenant's; across them only with `AcrossTenants` |
| `FanOut`, `FanOutForget` messages | the scope travels with them |
| Jobs, graphs of jobs, the mail queue | scope in the row's key: the run has the tenant, and the admin's reads see one tenant |
| Cron locks and history | shared: a schedule is the app's. Its run has no tenant until it names one |
| Reset and confirmation links | the tenant is in the token's hash |
| TOTP steps | scope in `MemoryStore`; the app's table is the app's |
| Passkeys | the RP id and the origin are the tenant's; `Config.For(ctx)` |
| OIDC and SAML sign-ins in progress | sealed for the tenant and the client; [below](#what-one-request-writes-and-another-redeems) |
| LDAP connections | shared: they hold no answer; a directory per tenant is a `Directory` per tenant |
| Mail sender | the tenant's `MailFrom` when the letter names none |
| Sitemap, robots.txt, feeds, `llms.txt`, cards, canonical links | written under the tenant's origin, made on request |
| Metrics, vitals, traces | shared: the operator's, never answered to a tenant. A tenant per label would be a series per customer |
| Access log | names the tenant of each request |
| Migrations, leases, deploy state | shared: the app's |
| Lookup memory | keyed by host |
| When a tenant was forgotten, and the open event streams | by id and by host |
| In the render service: shell with the theme, files, feeds, cards, languages of a tenant | made from what the front stated of the tenant and kept under that text, 512 at most |
| In the render service: a card that failed to be drawn | the same text is in the key |

## What one request writes and another redeems

A thing written by one request and spent by another is where a tenant of the first can become a tenant of the second. The rule: **whose it is, and which provider's, are in the key or the signature, and in the value where there is one, and whoever redeems it compares**. A provider - an identity provider, a directory - belongs to a customer, whose administrator can make it say anything, the name of another customer's app included; so what one provider vouched for is worth nothing at another, whatever the two have in common.

`internal/sealed` - which package `saml`, a module of its own, reaches through package `modules` - signs what is left in a cookie, with a key made from `SESSION_SECRET`: a purpose, the tenant, the client of the provider, an end. A cookie alone is no proof of who wrote it, since a page of a sibling subdomain can set one.

| What is written | Where | Bound to, and compared at |
| --- | --- | --- |
| SAML: the request a browser waits for (`borgo_saml`, a cookie) | `saml/flow.go:191` | sealed: tenant, `EntityID`, `ACSURL`, 10 minutes. Opened at `saml/flow.go:265` |
| SAML: the accepted answer, waiting for its browser | `saml/flow.go:246` | key: tenant, `EntityID`, `ACSURL`, token. Value: the same three, compared at `saml/flow.go:292` |
| SAML: the assertions already used | `saml/saml.go:479` | key: tenant, `EntityID`, `ACSURL`, issuer, id: a provider spends only its own ids |
| SAML: `RelayState` | nowhere | never read, never sent |
| SAML: the name the answer is posted under | `saml/flow.go:116` | in an app with tenants the host must be the one of `ACSURL`: an app that picks the wrong provider signs nobody in |
| SAML: logout | none | borgo has no SAML logout |
| OIDC: state, nonce, verifier (`borgo_oidc`, a cookie) | `oidc/flow.go:229` | sealed: tenant, issuer, client, callback, 10 minutes. The value has the tenant too, compared at `oidc/flow.go:252` |
| OIDC: what `Then` keeps between `Callback` and `Finish` | `oidc/flow.go:302` | the app's: a session of its own is of its tenant |
| OIDC: logout tokens already used | `oidc/flow.go:434` | key: tenant, issuer, client, id |
| LDAP | nothing | a name and a password are answered in the request that brought them |
| Reset and confirmation links | `account/account.go:199` | the kept hash holds the tenant; the row's own is compared at `account/account.go:245` |
| Invitations, links to sign in with | none | borgo has none; an app that makes one puts the tenant in its row |
| Passkey challenge (`passkey.Ceremony`) | `passkey/passkey.go:283` | value: tenant and `RPID`, compared at `passkey/passkey.go:423`; and the browser signs the RP id and the origin |
| TOTP enrolment | nothing | the secret is handed to the app, which keeps it in a session or a row of its own |
| TOTP step already used | `totp/totp.go:406` | key: tenant, user |
| Session | `session.go:300` | signature: tenant |
| CSRF token (`__Host-` over https, so no sibling can set it; not signed, since the browser makes one where no page did) | `csrf.go:88` | the cookie against the field, on one host |
| A signed address of storage | `storage/storage.go:135` | the folder `tenants/<id>/` is in what is signed |
| A page's cursor | `page.go:110` | a position in a list and not a permission: the query it goes into is the app's, and asks for the tenant |
| Resume tokens of a stream | `sse_keep.go:43` | a random mark of the one relay that wrote it, and there is a relay per tenant |
| Proof of a domain | `tenants_domains.go:42` | tenant and name |

A sign-in that was on its way to a provider when an app is upgraded to 2.0 begins again: its cookie was not sealed.

## The app's own tables

borgo has no ORM and does not own them, so it cannot separate them, and says so. It gives the patterns with their SQL ([tenancy](../tenancy.md#your-own-tables)); `tenantpg.Tx(ctx, db, fn)`, a transaction with `borgo.tenant` set in it for row level security, local to the transaction so a pooled connection carries nothing on; and `borgotest.Tenants`, which makes the same request as two tenants and fails when an answer holds the other's data.

## Custom domains

- **Whose it is.** `borgo.DomainProof(tenantID, host)` is a TXT record, `_borgo.<host>`, whose value is an HMAC of the tenant and the name; `borgo.CheckDomain` looks it up. Bound to the tenant, so a record made for A proves nothing for B. The app marks the row verified, and its function answers verified names only.
- **TLS** is the proxy's. `GET /_tenant/ask?domain=...`, with the key as a password (`http://ask:KEY@...` in the proxy's setting) or as `key=`, answers a proxy that issues certificates on demand: 200, 404, 503. It exists only when `BORGO_TENANT_ASK_KEY` is set, and to a caller without the key or from a peer that is not a [declared proxy](../deploy.md#reverse-proxy) it is the 404 of any unknown address, whatever the domain: no oracle. It uses the lookup and its memories, under a bound of its own.
- **Not done**: borgo issues no certificate, does not watch a domain after it was verified (a customer who lets it lapse should be asked again), and cannot see a DNS record that still points here after the customer left.

## Refused, and why

- **A tenant from a path, a header or a claim.** `/t/acme/...` shares one origin: cookies, storage, service workers and script between customers. No key separates that.
- **`sites.ts` and tenants in one app**: two answers to one question.
- **A default tenant**, and the last known answer when the store is down: both are a wrong tenant at the worst moment.
- **The private configuration in a loader.** What a loader needs of it is an API call or an export away.
- **`borgo.Push`, `Revalidate`, `RevalidateTag` and the others that take no context**, in an app with tenants: an error of borgogen, wherever `api/`, a command that has it in - `main.go`, `cmd/` - or a package of the app's own module they reach names one, and one at run time - the only guard in a package of another module, behind a build tag, an interface or reflection - that names the one that takes it (`PushIn`, `RevalidateIn`). Finding the tenant by goroutine would be guessing.
- **`borgo export`**: a static host has no lookup.
- **A tenant per metric label, a rate per tenant, a quota, turns between tenants' jobs**: useful, and not isolation. Turns need the tenants that have a job due at every claim: a second look at the index for each tenant, or a window over the jobs due that every worker then competes for. A kind of its own for what is urgent does it with neither.

## Not covered

- The app's queries, its own caches, its package variables and its files opened by path.
- An id given again to another customer: old sessions, files and jobs would be theirs. Use the primary key and never a slug.
- The body of an answer already being written when a tenant is removed: a page that streams, a file, a long answer of `/api`. An event stream is ended, the app's own through `borgo.SSE` included.
- A tenant that is gone from the app's store and that nobody named to `ForgetTenant`: its open sockets and streams end when the answer about their name has aged and the next request under it is answered otherwise. With no such request they stay until they close; a look at every open name each TTL would be a query for each.
- One tenant that makes the machine slow for the others.
- A browser's own storage of a domain that moved, a service worker or `localStorage` of the customer before: borgo cannot tell those browsers from others, and `borgo.ClearSiteData` is for an app that can.

# Many customers from one app

How one borgo app serves many customers, each under a name of its own - `acme.example.com`, `www.acme-shop.it` - with its own configuration and look: how the app says whose a host is, what pages, handlers and jobs read of the tenant, what borgo keeps apart by itself, how work across tenants is written, the patterns for the app's own tables, and how a customer's own domain is attached. New in 2.0. The design, with who is assumed to attack it and every store borgo keeps, is [design/tenancy.md](design/tenancy.md).

## Tenants or sites

[`sites.ts`](sites.md) is for a handful of sites the developer writes and the build checks. Tenants are for customers: rows of the app's own database, that sign up, change their configuration, move their domain and leave while the app runs.

| | [`sites.ts`](sites.md) | tenants |
| --- | --- | --- |
| Where the list is | a file, read by the build | the app's database, asked while it runs |
| A new one | a build and a deploy | a row |
| A mistake in one | refuses the build | that tenant is a 503, the others go on |
| Sessions, uploads, topics, limits, jobs | one of each, for every site | one per tenant |
| A name nobody has | the default site | a 404 |
| `borgo export` | yes | no: a folder of files answers every host alike |

An app has one or the other, and the build refuses both. The product's own names - its landing page, the operator's admin - are a tenant like the others: a row, `id: "www"`, and pages that look at `tenant.id`.

## Whose a host is

One function of `api/`, marked `//borgo:tenant`:

```go no-check
package api

type Brand struct {
	Name string `json:"name"`
	Logo string `json:"logo"`
}

type Keys struct {
	StripeAccount string
}

//borgo:tenant
func TenantByHost(ctx context.Context, host string) (borgo.Tenant[Brand, Keys], error) {
	return tenantWhere(ctx, "id = (select tenant_id from domains where host = $1 and verified_at is not null)", host)
}

//borgo:tenant-by-id
func TenantByID(ctx context.Context, id string) (borgo.Tenant[Brand, Keys], error) {
	return tenantWhere(ctx, "id = $1", id)
}

func tenantWhere(ctx context.Context, where, value string) (borgo.Tenant[Brand, Keys], error) {
	var t borgo.Tenant[Brand, Keys]
	var colour string
	err := db.QueryRowContext(ctx, "select id, origin, name, logo, stripe_account, colour from tenants where "+where, value).
		Scan(&t.ID, &t.Origin, &t.Public.Name, &t.Public.Logo, &t.Private.StripeAccount, &colour)
	if errors.Is(err, sql.ErrNoRows) {
		return t, borgo.ErrNoTenant
	}
	t.Theme = map[string]string{"--brand": colour}
	return t, err
}
```

`host` arrives in lower case, with no port and no trailing dot, an international name in its `xn--` form. The function answers one of three things:

- **a tenant**: the request is its own, from the first middleware to the last log line;
- **`borgo.ErrNoTenant`**: nobody's name, a `404` that never reaches the app;
- **any other error**: it could not be decided. A `503` with `Retry-After`, never another tenant and never a default one, and nothing of it is kept.

The fields of a `borgo.Tenant`:

- **`ID`** is what everything is kept under: `a-z`, `0-9` and hyphens, 64 at most. It never changes, and is **never given again to another customer** - old sessions, files and jobs would be theirs. Use the primary key, not the name in the address.
- **`Origin`** is the scheme and host every absolute address is written under: canonical links, the sitemap, feeds, cards, the links of letters. Left empty, it is the name the request was made under, without a port, and each name of the tenant keeps copies of its own. An app opened by hand on another port than 80 or 443, other than on `localhost`, says its `Origin`.
- **`Public`** is any type `encoding/json` writes. It is in every document of the tenant: **nothing secret goes here**. With the theme, 3 KiB at most.
- **`Private`** never leaves the Go process. No loader is sent it.
- **`Theme`** is CSS custom properties, written last in the head: `:root{--brand:#aa0011}`. A value that names an address or closes the rule is refused.
- **`MailFrom`** is the sender of a letter that names none.

`//borgo:tenant-by-id` answers the same for an id. An app that uses [jobs](jobs.md) or `borgo.InTenant` needs it, and its build is refused without: a tenant that was removed must be found missing, not worked for.

The answer is kept in memory for `BORGO_TENANT_TTL`, 30 seconds unless set, and a refusal for a third of that. After a change, say so:

```go no-check
borgo.ForgetTenant("acme")               // by ID: its configuration, its kept pages, its CDN copies, its sockets and event streams
borgo.ForgetTenant("shop.acme.example")  // by host: whose name it is
```

A domain that moves from one tenant to another needs the host; a tenant removed needs its id and its hosts. With [more than one instance](more-than-one-instance.md), give `borgo.FanOutTenants` the bus and `borgo.DeliverTenants` what arrives on it, or the others learn at the end of the TTL. What is open under a name, a websocket or an event stream, ends when `ForgetTenant` is called, or else when the answer has aged and the next request under that name finds it nobody's or another's: a name nobody asks for again keeps what is open. A configuration that changes with no `ForgetTenant` shows on fresh pages after the TTL, and on kept ones when their `revalidate` is over. A tab that is open meanwhile loads its next page whole, as the new tenant's - or meets the 404.

## Reading the tenant

In a component, on the server and in the browser, `useTenant()`; in a loader, an action, a guard, a `head`, `middleware.ts`, a card and the functions of `sitemap.ts`, `feeds.ts` and `llms.ts`, `tenant`. Its `data` has the type of the Go function's `Public`, written by borgogen:

```tsx no-check
// pages/index.tsx
import { useApi, useTenant } from "borgo-framework";

export const hydrate = false;
export const revalidate = 300;

async function Products() {
  const api = useApi(); // asks as this page's tenant
  const { products } = await api("GET /api/products");
  return (
    <ul>
      {(products ?? []).map((one) => (
        <li key={one.id}>{one.name}</li>
      ))}
    </ul>
  );
}

export default function Shop() {
  const { data } = useTenant();
  return (
    <main>
      <h1 style={{ color: "var(--brand)" }}>{data.name}</h1>
      <Products />
    </main>
  );
}
```

Call it at the top of the component, never in a callback: `batch.then(() => useTenant())` is run by whoever settles the batch, and in another visitor's page it answers with that visitor's tenant. Take the tenant first, and use it in the callback.

In Go, from a request or from any context of it:

```go no-check
t, ok := borgo.TenantOf(r)                          // ID, Origin, MailFrom
t, ok = borgo.TenantFrom(ctx)
brand, ok := borgo.TenantConfig[Brand](ctx)
keys, ok := borgo.TenantSecrets[Keys](ctx)
```

An `/api` route a page calls is asked for the page's tenant. A component calls it with [`useApi()`](typed-bridge.md#in-a-server-component), a loader with its `api`: a bare `fetch` to the internal address names no tenant and is answered `421`.

[Permissions](permissions.md) see it: `who.Tenant()` in the function under `//borgo:permit`, so that an administrator of one tenant is nobody at another.

## What is kept apart

By borgo, in the key, with nothing for a handler to remember: page copies and their tags, here and at a [CDN](cdn.md); sessions (one of `acme` is nobody at `globex`, copied by hand or not); sign-in attempts and [limits](security.md); [uploads and storage](storage.md), in a folder `tenants/<id>/`; [topics, resume tokens and event streams](realtime.md); [jobs](jobs.md) and letters waiting to go; reset and confirmation links; passkeys, whose name is the tenant's; the sitemap, the feeds and the cards. [Every store, one by one](design/tenancy.md#every-store-and-what-separates-it).

A page of one tenant is never another's even when a page forgets to say it depends on one.

One for everybody, since the build makes it: the pages and their code, `public/`, `redirects.ts`, `theme.ts`, the messages of `i18n.ts`, the collections of `content/`, the app a phone installs with `pwa.ts` - its name and its icons are the product's - and the OpenAPI document `borgo openapi` writes.

**A customer's own sign-in provider.** With [OpenID Connect or SAML](auth-and-sessions.md) each tenant has a provider of its own, and so a `Provider` and a `Flow` of its own, made from its private configuration, with its own name in `RedirectURL` or `ACSURL`. A provider's administrator can make it vouch for any address and for any app: what one tenant's provider signed is spent at that tenant and at no other, the one table `saml.Config.Store` keeps for the whole app included. In `SignIn`, look the person up inside the tenant - `where tenant_id = $1 and email = $2` - as with every other query.

**Calls that take a context.** Some functions are called with no request in sight. In an app with tenants they need to be told, and the ones that cannot be are refused by borgogen:

| Instead of | Call |
| --- | --- |
| `borgo.Push`, `PushEach` | `borgo.PushIn(ctx, topic, event, data)`, `PushEachIn` |
| `borgo.Revalidate`, `RevalidateTag` | `borgo.RevalidateIn(ctx, path)`, `RevalidateTagIn(ctx, tag)` |
| `borgo.Subscribers`, `SubscriberCount`, `Forget` | `SubscribersIn`, `SubscriberCountIn`, `ForgetIn` |
| `borgo.Disconnect`, `ForgetFor`, `ForgetReaders` | `DisconnectIn(ctx, match)`, `ForgetForIn(ctx, match)`, `ForgetReadersIn(ctx, keys...)` |
| `hub.Publish`, `hub.Subscribers`, `hub.Forget` on an `SSEHub` | `hub.PublishIn`, `hub.SubscribersIn`, `hub.ForgetIn` |
| `Config` of [passkeys](auth-and-sessions.md) | `config.For(ctx)` |

Each ends or reads what is of the tenant of `ctx`. **With `borgo.AcrossTenants(ctx, why)`** `DisconnectIn`, `ForgetForIn`, `ForgetReadersIn`, `RevalidateIn`, `RevalidateTagIn` and the hub's three act on every tenant; a push and a topic's history are one tenant's, always. The name without `In` does nothing in an app with tenants, and is an error or a line in the log at run time as well: account 7 of one customer is not account 7 of another. borgogen refuses it however it is written, a value handed on included, in `api/`, in `main.go`, in the commands under `cmd/` that import `api/`, and in every package of your own module that these import. A command that does not import `api/` has no tenants, and there the plain names are right.

What borgogen does not see: a package of another module, a file a build tag leaves out, a command kept somewhere else than `main.go` and `cmd/`, and a call through an interface or by reflection. There the refusal at run time is the guard - the call does nothing, for anybody - so look at the log of the first requests.

## Work with no request

A job runs with the tenant it was queued with: `Enqueue` reads it from the context, and the run's context has it back, configuration included. When the tenant is gone by then the job is given up, not run for nobody; when the lookup is down it is tried again.

Jobs of one kind are taken in the order they are due, whoever they are of: one letter of `globex` behind 400 rows of an import of `acme`, at 20 ms each and one at a time, waited 10 seconds. borgo makes no turns between customers. Give what somebody waits for a [kind](jobs.md#kinds) of its own, which has its own places, and let a long import queue its next piece when one is done instead of all of them at once.

A schedule, a command and an operator's page name whom they work for:

```go no-check
ctx, err := borgo.InTenant(ctx, "acme")       // one, by id

all := borgo.AcrossTenants(ctx, "the nightly invoices")   // every tenant, said out loud
```

A context with neither is an error, `borgo.ErrTenantMissing`, wherever a tenant is needed. It never means "all".

## Your own tables

borgo has no ORM: your tables and your queries are yours, and **nothing here can add a missing `where tenant_id =` to one**. What helps, from the least to the most:

**The tenant in every key.** Not only a column: in the primary key, in every unique key and in every foreign key, so a row cannot point at another tenant's.

```sql
create table projects (
  tenant_id text not null references tenants (id) on delete cascade,
  id        bigint generated always as identity,
  slug      text not null,
  primary key (tenant_id, id),
  unique (tenant_id, slug)
);
create table tasks (
  tenant_id  text not null,
  id         bigint generated always as identity,
  project_id bigint not null,
  title      text not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, project_id) references projects (tenant_id, id) on delete cascade
);
```

A `unique (slug)` without it tells one customer which names another has.

**Row level security**, in Postgres: the database adds the condition itself, to every query, the forgotten one included.

```sql
alter table tasks enable row level security;
alter table tasks force row level security;
create policy tasks_of_the_tenant on tasks
  using (tenant_id = current_setting('borgo.tenant', true))
  with check (tenant_id = current_setting('borgo.tenant', true));
```

`borgo/tenantpg` opens the transaction that sets it:

```go no-check
err := tenantpg.Tx(r.Context(), db, func(tx *sql.Tx) error {
	return tx.QueryRowContext(r.Context(), "select count(*) from tasks").Scan(&n)
})
```

The setting is local to the transaction, so a connection that goes back to the pool carries nothing to the next request, behind PgBouncer too. Never `set borgo.tenant = ...` on a connection of a pool. A policy does not bind a superuser, a role with `BYPASSRLS`, nor the table's owner without `force`: `tenantpg.Check(ctx, db, "tasks", "projects")`, at boot or in a test, says when that is so. Work across tenants is another role, with a policy of its own.

Three things it does not guard: the function you hand to `Tx` can change the setting itself, and so can any SQL it runs that a visitor wrote part of; a savepoint inside it keeps the tenant, while a second `Tx` is another connection and another transaction; and a view reads its tables as the view's owner, past the policies when the owner is not bound, unless it is made `with (security_invoker = true)` - `Check` looks at tables, not at views.

**A schema per tenant** makes a copy or a removal one command, and has a cost: every migration runs once per customer, the catalogue grows with them, and a `search_path` left on a pooled connection is another tenant's data. Set it with `set local` in a transaction. It suits tens of customers with much data each, not thousands. **A database per tenant** is the strongest separation and the most to operate; the pool is then yours to choose from `borgo.TenantOf(r)`.

Whatever you keep in a package variable - a cache, a map - is everybody's until the tenant is in its key.

The table of [account links](account.md) is a table of yours too: the token's hash holds the tenant, so a link works for its own alone. Where two tenants may have an account with the same id, put `tenant_id` in the table's unique key as well, or asking for a link at one ends the link of the other.

**Prove it.** `borgotest.Tenants` asks one thing as two tenants, twice over, and fails when an answer holds the other's words, whatever its status, and when it is not a `2xx` with words of its own: a `401` to both would prove nothing.

```go no-check
borgotest.Tenants(t, http.HandlerFunc(api.Tasks), func() *http.Request {
	return borgotest.Request(t, "GET /api/tasks", nil)
}, map[string][]string{"acme": {"Buy anvils"}, "globex": {"Paint the dome"}})
```

`borgotest.InTenant(t, r, id)` is one request of one tenant.

## A customer's own domain

1. The customer writes the name in the app. Show them the record to add: `borgo.DomainRecord(host)` is its name, `_borgo.shop.acme.example`, and `borgo.DomainProof(tenantID, host)` its value. Both put upper case and a last dot right, and answer an error for what is no domain: a whole address, a bare `com`. The proof is of this tenant and this name: one made for a customer proves nothing for another, and nobody can claim a name whose DNS they do not hold.
2. `borgo.CheckDomain(ctx, tenantID, host)` looks it up: `true` when the record is there. Then mark the row verified and call `borgo.ForgetTenant(host)`. The function under `//borgo:tenant` answers **verified names only**.
3. The customer points the name at your proxy.
4. The proxy needs a certificate for it. borgo issues none for customers' names; a proxy that makes them on demand asks first whether the name is yours. Set `BORGO_TENANT_ASK_KEY`, 32 bytes at least, and point it at `/_tenant/ask`:

```text
{
	on_demand_tls {
		ask http://ask:{$BORGO_TENANT_ASK_KEY}@127.0.0.1:3000/_tenant/ask
	}
}
https:// {
	tls {
		on_demand
	}
	reverse_proxy 127.0.0.1:3000
}
```

It answers `200`, `404` or `503`, to a caller with the key that is a [declared proxy](deploy.md#reverse-proxy). To anybody else it is the `404` of any address that is not there, whatever name is asked about. Caddy makes a header of what stands before the `@`, so the key is in no request line and no access log on the way. It is still in Caddy's own setting, and Caddy writes that address in its log when a name is refused: treat that log as you treat the setting. Make the key of letters and digits, or percent-encode it. A proxy that can send no header says `?key=...` instead.

The proxy must pass the `Host` on as it came. `X-Forwarded-Host` is read from nobody.

**When a name goes from one customer to another**, a browser that was there before still has the first one's `localStorage` and service worker. borgo cannot know which browsers those are. For the names that moved, and for as long as a visitor of before may come back, call this in `api/middleware.go`:

```go no-check
if movedLately(r.Host) {
	borgo.ClearSiteData(w, r)
}
```

It sends `Clear-Site-Data: "storage"` once to each browser, over https alone. Three limits. Requests that leave together before the first answer is back are each told to clear, so what the new customer's page has just written to `localStorage` can go once with the rest: a page should not count on what it wrote in the first seconds of a first visit. A service worker that answers from its own cache keeps the header away until something it lets through comes back - at the latest its own script, which a browser asks for again within a day of use, so the middleware must cover that path. And not every browser honours the header.

**What borgo does not do**: watch a domain after it was verified - ask again now and then, since a name that lapses is somebody else's to register; or notice a customer whose DNS still points at you after they left.

Two tenants under one domain, `acme.example.com` and `globex.example.com`, are one site to a browser. borgo's cookies are host-only and signed for their tenant, and a post from a sibling's page is refused, with a CSRF cookie it planted as well: where a request comes from is looked at first. Over https the names are `__Host-borgo_session` and `__Host-borgo_csrf`, which no sibling can set, and a tenant reads no other: a visitor whose session was made before the app had tenants, or by borgo 1.x, signs in again. Over plain http the names are `borgo_session` and `borgo_csrf`, which a sibling can set, and so sign a visitor in as somebody else or out. **An app that lets a customer write script into their pages** should give each a domain on the [public suffix list](https://publicsuffix.org), as hosting services do.

## When it goes wrong

- **Every page is a `404` "nothing is served under that name"**: the function answered `ErrNoTenant` for this host. Behind a proxy, check that it passes the `Host`. `localhost` and `127.0.0.1` are nobody's either: under `borgo dev` open `http://acme.localhost:3000`, which every browser takes to this machine, and answer for `acme.localhost`.
- **A `503`**: the function failed or took more than 3 seconds; the log has the reason, once.
- **The log says an address asks for names no tenant has**: a scanner, or your own proxy that `BORGO_TRUSTED_PROXIES` does not name. Declare the proxy, or every visitor shares the budget a stranger spends.
- **A `ErrTenantMissing`** in the log of a schedule or a command: say for whom with `borgo.InTenant` or `borgo.AcrossTenants`.
- **A monitor**: `/healthz` and `/readyz` are answered under any name.

# Middleware and authorization

`borgo.Authed` answers one question: is there a session. Everything past that — a role, a workspace, a page only some users may open, a login endpoint that must not be hammered — needs code that runs before the handler, the page or the cached copy it protects. This page covers the three places that code lives, what each one stands in front of, and the bridge that lets TypeScript ask Go before deciding.

## Where each decision runs

A request on the public port meets them in this order:

1. The Go front answers its own names first: `/healthz`, `/readyz`, `/metrics`, and a `404` for the names the two processes use between themselves. No middleware runs on these — a middleware that answered a health probe `403` would restart the container in a loop.
2. A page path with a second spelling is redirected to its one spelling (`/app/` to `/app`, dot segments and doubled slashes resolved). `/api` is exempt.
3. **`api/middleware.go`** runs, for the paths its `Matcher` covers: before the `/api/*` handlers, the public files, the page cache and the render service. A WebSocket handshake on `/ws` passes through it as well.
4. The request is answered: by the api handler in the same process, a file, a line of [`redirects.ts`](pages-and-routing.md#redirects), a cached page, or the render service.
5. In the render service, **`middleware.ts`** runs for the pages its `matcher` covers, before the page's action, its loader and its document - and before [`/sitemap.xml`, `/robots.txt` and the feeds](sitemaps-and-feeds.md#where-they-are-answered), which the render service answers ahead of the router.
6. Still in the render service, the **`guard` exports** of the route run: each layout's above the page, outermost first, then the page's own, one after the other, before any loader or action of the route ([guards](#guards-export-const-guard), 2.0).
7. Every read of the session along the way — `borgo.GetSession`, `borgo.Authed`, the `session` handed to `middleware.ts` and to loaders — first passes **`borgo.CheckSession`**, when the app registered one.

Loaders reach the api on its internal listener, and `api/middleware.go` guards that listener too, so a loader meets the rule a browser meets. `//borgo:export` functions are the one deliberate exception, [explained below](#calling-go-borgoexport).

| Place | Written in | Stands in front of | Decides from |
| --- | --- | --- | --- |
| `api/middleware.go` | Go | api routes, public files, cached pages, pages, `/ws` handshakes, loaders' api calls | the request, `borgo.GetSession`, [`borgo.Country`](#the-visitors-country) |
| `middleware.ts` | TypeScript | a page's document, the props a client navigation fetches, its form actions | `session`, `locals`, `params`, `url`, `country` |
| a `guard` export | TypeScript | the pages under a layout, or one page: document, props, actions | what a loader is told, and what the guards above handed down |
| `borgo.CheckSession` | Go | every read of the session | when the session was issued, and its data |

Which one: a rule about the api, or about everything the app serves, belongs in `api/middleware.go`. A rule about pages that wants the page's URL parameters or a redirect to a login page belongs in `middleware.ts`, or — when it is a rule about a folder of pages, and wants to hand what it found to their loaders — in a [`guard`](#guards-export-const-guard) on that folder's layout. A rule that takes a session away belongs in `CheckSession`. They compose — the Go middleware can decide a role once and [forward it](#handing-a-decision-on-with-value-forward) to `middleware.ts`.

"Who may do this" is usually asked in more than one of these places. Since 2.0 the app writes that decision once, in Go, and each place asks it: [permissions](permissions.md).

## `api/middleware.go`

One function with the shape every Go developer already writes, and an optional list of the paths it covers:

```go
// the paths this middleware stands in front of; without Matcher, everything
var Matcher = []string{"/api/admin/*", "/admin/*"}

func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		me, ok := borgo.GetSession[Me](r)
		if !ok || !isAdmin(me.Username) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, borgo.Forward(r, "role", "admin"))
	})
}

func isAdmin(username string) bool { return username == "ada" }
```

borgogen finds `Middleware` and `Matcher` in package `api` and registers them in `borgo.gen.go` beside the routes; nothing else wires them. What holds:

- **One middleware.** Several concerns are composed inside the file — `return limited(admin(next))` — where their order is visible. A second registration panics at boot.
- **The matcher grammar is `Revalidate`'s.** `/admin` is that path; `/admin/*` is the path and everything below it; `/admin*` is a prefix, so it covers `/administrators` too. Entries are matched on the cleaned path, so `/api//admin` and `/api/x/../admin` cannot slip past `/api/admin/*`. Entries are written decoded — `/città`, not `/citt%C3%A0` — because the path they are compared with is. An entry that could never match — not absolute, a `*` anywhere but the end, a query string, a percent-encoded character, a path that is not clean — is refused at boot with its value, because a matcher that silently matched nothing would be a guard that guards nothing.
- **A panic is a `500`.** The middleware runs inside its own recover, and the handler behind it is not reached by falling through.
- **The same rule on every door Go has.** The public port, the internal listener the loaders call, and an api served alone with no pages all put the middleware in front of the mux.

### Handing a decision on: With, Value, Forward

What the middleware decided, the handler behind it reads instead of deciding again:

```go
func workspace(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, borgo.With(r, "workspace", 42))
	})
}

func projects(w http.ResponseWriter, r *http.Request) {
	id, ok := borgo.Value[int](r, "workspace")
	if !ok {
		http.Error(w, "no workspace", http.StatusBadRequest)
		return
	}
	borgo.JSON(w, http.StatusOK, map[string]int{"workspace": id})
}
```

- **`With` stays in the Go process. `Forward` also crosses** to the render service: `middleware.ts` and every loader and action of the page see the value in `locals`. Forwarding is explicit because the rest of the request context — a database handle, a logger — cannot cross, and a call that names the value shows in the code what does.
- **A forwarded value must encode as JSON, and all of them together must fit in 16 KiB** once encoded. Either failure answers `500` and is logged: a page is never rendered without the decision it was meant to carry. Forward an id, not a record.
- **`Value[T]` is false** when nothing was set, and when what was set is not a `T` — `Value[int64]` does not read an `int`.
- **A request derived with `With` leaves its parent alone**: what the request it came from reads does not change.

On the TypeScript side, `locals` and `session` are typed by the app, once:

```ts
declare module "borgo-framework" {
  interface Locals {
    role?: string;
  }
}
```

## `middleware.ts`

At the root of the app, beside `pages/`:

```ts
import { next, redirect, rewrite, type PageMiddleware } from "borgo-framework";

export const matcher = ["/app/:path*", "/w/:slug/:path*"];

export const middleware: PageMiddleware = (_request, { session, locals, params, url }) => {
  if (!session) return redirect(`/login?next=${encodeURIComponent(url.pathname)}`);
  if (params.slug && locals.role !== "admin") return rewrite("/forbidden");
  return next({ headers: { "Cache-Control": "private, no-store" } });
};
```

- **Three doors, one decision.** A page is reached three ways: its document, the props a client navigation fetches, and the `POST` of its form action. The middleware runs once per request, before any loader or action, on all three — a guard on two doors of three is not a guard. A redirect reaches a client navigation and an enhanced form as a navigation, not as a `303` the runtime could not follow.
- **What it returns.** `next()`, optionally with headers for the response; `redirect(to)`; `rewrite(path)`, which renders another page of this app for this request, once, without changing the browser's URL; or any `Response`. A rewrite takes a path inside the app, without a query, and not to the page itself. Anything else thrown or returned is an error for that request.
- **`session` is what Go verified**, after `CheckSession`, or `null`. The render service never holds `SESSION_SECRET` and never reads the cookie to decide who is asking. `locals` is what `api/middleware.go` forwarded.
- **The matcher.** `/account` is that page. `:name` matches one segment and lands decoded in `params`; `:name*`, only as the last segment, matches the rest of the path — including nothing, so `/app/:path*` covers `/app` itself. Without a `matcher`, every page is covered. Static segments match the way the router matches them, as written or decoded, so `/città` guards the page a browser requests as `/citt%C3%A0`; an entry written percent-encoded is refused. An entry ending in `/` is refused too, because the Go front redirects every other spelling of a page to one.
- **Never on `/api`.** An entry naming `/api` or `/__borgo` refuses the build and the boot: the api is guarded in `api/middleware.go`, and asking the render service for permission on every api call would put back the hop the Go front removed. The other mistakes — no `middleware` function, a `matcher` that is not an array, an empty one, an entry the grammar does not allow — refuse the boot with the file's name.
- **A page the matcher can reach is never shared from the cache.** A page that exports `revalidate` under the guard renders for each request instead: a cached copy is served before any middleware runs, so caching it would serve the guarded page to whoever asks. The exception is a server page with a [live part](kept-components.md#a-kept-page-behind-a-guard), new in 2.0: there the guard answers for each visitor before a byte of the copy is sent. For the same reason `borgo export` skips every page the matcher can reach: a static host runs no middleware. The same holds for `api/middleware.go`, whose `Matcher` borgogen reads into `.borgo/middleware.json`: a page path it covers is not exported, a Go middleware with no `Matcher` covers every page, and one whose `Matcher` is not a list of string literals - computed, or changed in `init` - leaves export unable to tell, so it exports no page.

## Guards: `export const guard`

*New in 2.0.* `middleware.ts` is one file with one list of addresses. A rule that belongs to a folder of pages is written where the folder is, on its `_layout.tsx`, and covers whatever is put under it:

```tsx
// pages/(app)/_layout.tsx
import { redirect, type Guard, type LayoutProps } from "borgo-framework";

declare module "borgo-framework" {
  interface GuardData {
    user: { id: number; name: string };
  }
}

export const guard: Guard = async ({ session, request }) => {
  if (!session) return redirect(`/login?next=${encodeURIComponent(new URL(request.url).pathname)}`);
  return { user: { id: Number(session.userId), name: String(session.name ?? "") } };
};

export default function App({ children }: LayoutProps) {
  return <div className="app">{children}</div>;
}
```

```tsx
// pages/(app)/settings.tsx - under the layout, so behind its guard
import type { ActionContext, LoaderContext } from "borgo-framework";

export const hydrate = false;

// what the guard handed down reaches the page through its loader
export function loader({ guarded }: LoaderContext) {
  return { name: guarded.user.name };
}

export async function action({ guarded, request }: ActionContext) {
  const form = await request.formData();
  return { saved: `${guarded.user.id}:${form.get("name")}` };
}

export default function Settings({ name }: { name: string }) {
  return <h1>{name}</h1>;
}
```

- **Where.** On a `_layout.tsx`, for every page under it — with a [route group](pages-and-routing.md#route-groups), a set of pages that share no segment of their addresses — and on a page, for that page.
- **The order is the nesting.** The guards of a route run one after the other: the outermost layout's first, then each layout's under it, then the page's. The next is not started until the one before has let the request through. They run after `middleware.ts` and `api/middleware.go`, and before anything of the route is loaded: no loader of the page or of any layout has started, and no action has run, when a guard answers. This is the difference from a [layout's loader that answers](pages-and-routing.md#a-layout-with-data), which decides what is shown while the page's loader has already asked the api.
- **What it returns.** A `Response` — `redirect(to)`, `new Response("forbidden", { status: 403 })`, `notFound()` — answers in the route's place. Nothing lets the request through. An object lets it through and is handed down: every guard under it, every loader of the route and its actions read the sum as `guarded`, typed by the `GuardData` interface. A guard cannot change what another handed down. `GuardData` is one interface for the app, as `Session` is: a key that only the guards of one folder hand down is declared optional, or the pages outside that folder read a type that promises it. Anything else returned, and a `guard` that is not a function, is an error that names the page.
- **Three doors, and the prefetch.** The guards run for the page's document, for the props a client navigation or a prefetch on hover fetches, and before a form action — the page's own guard included, and also where neither the page nor a layout has a loader. A redirect reaches a client navigation and an enhanced form as a navigation. There is no path on which a loader or an action of the route runs without its guards having passed.
- **A page shown over another.** An [intercepted navigation](pages-and-routing.md#a-page-shown-over-the-page-one-came-from) runs the rules of both pages, each as its own document would: first those of the page being left, by a request for its address - every guard and loader above it and its own, with its `params`, and a `once()` and a `guarded` of their own - then the target's. When the page being left refuses, by a `Response` or an error, nothing is shown over it and the target is opened as any other page; when the target does, its `Response` is the answer. `middleware.ts` is asked about the address being left too, and an address `api/middleware.go` covers is never intercepted from.
- **It is told what a loader is told**: `request`, `params`, `api`, `session`, `locals`, `once`, `lang`, `t`, `country`, `site`, and `guarded` so far. Before an action it reads a request of its own, with the visitor's headers and without the body, which stays the action's to read.
- **Never shared, never exported.** A page behind a guard that exports `revalidate` is rendered for each request, and says so at boot; `borgo export` leaves it out, and says why. A kept copy and a file on a static host are both served without the guard having run. The exception is a server page with a [live part](kept-components.md#a-kept-page-behind-a-guard), new in 2.0: there the guard answers for each visitor before a byte of the copy is sent.
- **It stays on the server.** The export and what only it imports are taken out of the browser's bundle, as a loader is.
- **`_404.tsx` and `_500.tsx`.** The 404 page is under `pages/_layout.tsx`, so a guard there runs for an address no page answers as well. The error page is drawn without its layouts, and without running its own `loader`, when a guard above it — or its own — answers or fails: it is a guard in front of every loader of the route, that one included.
- **`borgo routes`** lists them in the GUARDS column, in the order they run: `middleware.ts [/app/:path*], pages/(app)/_layout.tsx guard`.

A guard is not a second place to load the page's data: it runs before everything and in sequence, so each one adds its time to every request of its subtree. Keep it to the question "may this request go on", and what answering it already fetched.

## Calling Go: `//borgo:export`

`middleware.ts` and loaders often need an answer only Go has — is this user a member of that workspace — and an api route written just for that is an endpoint the browser can reach as well. An export is a Go function the render service calls by name:

```go
type Member struct {
	Role string `json:"role"`
}

//borgo:export
func Membership(ctx context.Context, userID int64, slug string) (*Member, error) {
	if slug == "" {
		return nil, errors.New("no workspace named")
	}
	return &Member{Role: "admin"}, nil
}
```

borgogen writes a typed stub for each export into `.borgo/go.ts`, named after the Go function with its first letter lowered:

```ts no-check
// no-check: .borgo/go.ts exists only in an app that declares an export
import { go } from "@/.borgo/go";
import { GoError, next, redirect, type PageMiddleware } from "borgo-framework";

export const matcher = ["/w/:slug/:path*"];

export const middleware: PageMiddleware = async (_request, { session, params }) => {
  if (!session) return redirect("/login");
  try {
    const member = await go.membership(session.userId as number, params.slug!);
    return member ? next() : redirect("/");
  } catch (error) {
    if (error instanceof GoError && error.status === 200) return redirect("/");
    throw error;
  }
};
```

- **The shape is checked by borgogen**, which stops with the file and line: a package-level, exported, non-generic, non-variadic function; `context.Context` first; returning `(T, error)` or `error`; parameters and result that cross as JSON — no channels, no functions.
- **Answered on the internal listener only**, behind the key minted for this boot, at `/__borgo/export/<Name>`. On the public port every `/__borgo/` name is a `404`, and outside the render service the call throws before it is made.
- **Not behind `api/middleware.go`, on purpose.** That middleware judges browsers by their cookies; the caller here is the render service, authenticated by the key. The function receives what it needs to decide as arguments, and decides — pass the user id from the verified `session`, never from something the browser sent.
- **Errors arrive as `GoError`.** An error the function returned has `status` 200 and the Go error's text as its message; arguments that do not fit the function — a `.borgo/go.ts` older than the running binary — are 400; since 2.0 one that the [`check` tags](typed-bridge.md#rules-written-once-check-tags) of its parameter refuse is 422, with the error's `fields` and `codes`; a panic is contained, logged with its stack, and 500. A `nil` result is `null`.
- **An api served alone has no internal listener**, so its exports are registered and unreachable.
- **What a call costs** is one request over loopback to the render service and its answer, for each request the matcher takes. It was measured before the feature was built and found small beside a render; the figures were not kept with the committed results, so none is quoted here. Measure it on your own machine if a route is hot enough to care.

## Taking a session away

A role removed in the database stays in a session cookie until the cookie expires, unless the app registers a check. `borgo.CheckSession` runs before either middleware sees the session: a revoked session is `null` in `middleware.ts` and in loaders, and `borgo.GetSession` answers false in Go. [Revoking sessions](auth-and-sessions.md#revoking-sessions) has the example and its rules.

## Rate limiting

One limit is borgo's own: `LoginHandler` stops listening to an address that has failed ten times in a minute — `BORGO_LOGIN_ATTEMPTS` changes the number, `0` turns it off — and answers it `429` with `Retry-After` until the minute is over, before reading the body and long before a hash. Every other limit is the app's. For one route, `borgo.Limit(most, per, key)` around its handler is all it takes — a fixed window per client, `429` with `Retry-After` past it; [security](security.md#rate-limiting-a-route-borgolimit) has its rules, one of which is that borgogen does not read a route's types through it. For a limit that spans routes, or that needs a rule `Limit` does not have, `api/middleware.go` is where it goes, composed with the rest of the file. Here, accounts created per address:

```go
var logins = struct {
	sync.Mutex
	window time.Time
	hits   map[string]int
}{hits: map[string]int{}}

func limited(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || path.Clean(r.URL.Path) != "/api/register" {
			next.ServeHTTP(w, r)
			return
		}
		client := borgo.ClientIP(r)
		logins.Lock()
		if time.Since(logins.window) > time.Minute {
			logins.window, logins.hits = time.Now(), map[string]int{}
		}
		logins.hits[client]++
		over := logins.hits[client] > 10
		logins.Unlock()
		if over {
			w.Header().Set("Retry-After", "60")
			http.Error(w, "too many accounts from this address", http.StatusTooManyRequests)
			return
		}
		next.ServeHTTP(w, r)
	})
}
```

- **The `Matcher` has to cover `/api/register`** for this to run at all - and every concern composed in this file runs on every path the `Matcher` covers, so each one checks the path it is about, as `limited` does: an `admin` check composed beside it would otherwise stand in front of every sign-up.
- **The map starts over every minute**, so it cannot grow past one minute of distinct clients.
- **`borgo.ClientIP(r)` is the address to count by**, not `r.RemoteAddr` and never the first entry of `X-Forwarded-For`. `borgo.ByClient(r)` is the same address with an IPv6 one reduced to its /64, which is what borgo's own limits count by: a single IPv6 customer otherwise has a whole /64 of addresses to spend. Behind a reverse proxy the peer is the proxy, and every client would share one budget; the header's first entry is whatever the client typed. `ClientIP` is the peer unless the peer is a proxy `BORGO_TRUSTED_PROXIES` believes, and then the last address in the header that is not one of them — the one your outermost proxy wrote. A form posted through a page's action counts the same: the front restates the address it saw on the api call the action makes.
- **It is per process.** Several instances behind a load balancer each keep their own count, as `borgo.Limit` and the sign-in limit do: see [more than one instance](more-than-one-instance.md#limits-counted-in-memory). A count the instances share is [`borgo.LimitWith`](security.md#a-count-every-instance-shares-borgolimitwith) with a store, which a middleware can call too: wrap the handler it guards, as a route would.

## The visitor's country

A language to send a visitor to, a currency, a notice for one market: decisions that want to know where a request comes from. borgo decides it once per request, on the server, and hands it to every place above that decides. New in 1.3.

```go
func prices(w http.ResponseWriter, r *http.Request) {
	currency := "USD"
	switch borgo.Country(r) {
	case "IT", "DE", "FR", "ES":
		currency = "EUR"
	}
	borgo.JSON(w, http.StatusOK, map[string]string{"currency": currency})
}
```

```ts
import { redirect, type PageMiddleware } from "borgo-framework";

export const matcher = ["/"];

export const middleware: PageMiddleware = (_request, { country }) =>
  redirect(country === "IT" ? "/it" : "/en", 307);
```

- **Where it is read.** `borgo.Country(r)` in a Go handler and in `api/middleware.go`; `country` in the context of `middleware.ts`, of a loader and of an action. A handler a loader calls reads the country of the page request the call belongs to, as `ClientIP` reads its address.
- **What it holds.** An ISO 3166-1 alpha-2 code in upper case — `IT`, `US` — or `""` when nothing configured can tell. A value that names no country is `""`: Cloudflare's `XX` (unknown) and `T1` (Tor), `ZZ`, `EU`, `AP`, and the codes ISO leaves to private use, `AA`, `QM` to `QZ` and `XA` to `XZ` — except `XK`, which Cloudflare and MaxMind both use for Kosovo and which is kept. A lower-case `it` is `IT`.
- **Nothing configured, nothing decided.** Without the settings below, the country is `""` everywhere, and nothing is read or looked up.

### Where the country comes from

Two sources, set on the Go process, either or both:

| Variable | What it does |
| --- | --- |
| `BORGO_COUNTRY_HEADER` | The header the CDN or proxy in front writes: `CF-IPCountry` behind Cloudflare, `CloudFront-Viewer-Country` behind CloudFront, `X-Vercel-IP-Country` behind Vercel, or the name you gave a header of your own — Fastly writes none by default, and a line of VCL such as `set req.http.X-Country = client.geo.country_code;` makes one. |
| `BORGO_GEOIP_DB` | A GeoIP database file on this machine, `.mmdb`: [DB-IP Lite country](#a-geoip-database) or MaxMind's GeoLite2 Country. Looked up with the address `borgo.ClientIP` reads. |
| `BORGO_COUNTRY_ORDER` | `header,geoip`, the default, or `geoip,header`: which source is asked first. The second answers when the first has nothing to say — no header, a header naming no country, an address the database does not have. |

A header name borgo uses itself, `X-Borgo-…`, one a request never carries to a handler - `Host`, `Connection`, `Proxy-…` and the other hop-by-hop names - a blank value, or one that is not a header name, refuses the boot; so does a database file that is missing, cannot be read, or is not a country database (an ASN file, say), and an order that is neither of the two. `CheckEnv` reads the file as `Serve` does.

**The header is believed only from a proxy you trust.** A request whose peer is not in `BORGO_TRUSTED_PROXIES` has its country header ignored, as its `X-Forwarded-For` is: anybody who reaches the port can write `CF-IPCountry: IT`. With a database configured as well, such a request is answered from the database. What the trusted proxy forwards is its business, so behind Cloudflare the origin must answer Cloudflare alone — the firewall allowing only [Cloudflare's ranges](https://www.cloudflare.com/ips/), or a tunnel — or a visitor who finds the origin's address sends their own header through your nginx. A proxy that writes the header itself from the client's address, Fastly's line above, has nothing to lock down.

### A GeoIP database

borgo reads the file and never downloads one: what reaches the machine, and when, is the operator's.

- **DB-IP Lite country** needs no account. A new file is published each month at `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz`, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): the site that uses it says so, with a link — `<a href="https://db-ip.com">IP Geolocation by DB-IP</a>` on a page a visitor can reach, an about or a privacy page.
- **GeoLite2 Country** is MaxMind's: free, behind an account and a license key, under the GeoLite2 End User License Agreement, which asks for its own attribution and for a file no older than thirty days. `geoipupdate`, MaxMind's tool, keeps it current.

```bash
# monthly, from cron: download beside the file in use, then rename over it
month=$(date -u +%Y-%m)
curl -fsSL "https://download.db-ip.com/free/dbip-country-lite-$month.mmdb.gz" | gunzip > /srv/app/geo/country.mmdb.new
mv /srv/app/geo/country.mmdb.new /srv/app/geo/country.mmdb
```

The file is read whole at boot — a country file is a few megabytes — and read again when its size or modification time changes, looked at no more than every thirty seconds, so a renamed file is in use half a minute later with no restart. Rename the new file over the old one rather than writing into it: a file caught halfway is not read, the old one goes on answering, and the log says so once. The log never names an address or a country.

### Cached pages and the country

A [cached page](pages-and-routing.md#cached-pages) is rendered once, for nobody, and served to everybody: the copy's loader reads `country` as `""`, whoever the visitor is, and the render service logs once that the page did so. A page whose output depends on the country does not export `revalidate`, or decides elsewhere:

- **in `middleware.ts`**, which a cached copy never skips, because a page its matcher reaches is [never shared](#middlewarets) — the redirect above, or a rewrite to the page of the right market;
- **in `api/middleware.go`**, which runs before the cache answers;
- **in the browser**, from an api route a component calls, when the page around it can be the same for every visitor.

A redirect that depends on the country is a `307`, never a `308`: a permanent one is kept by the browser, and by every cache between it and the server, for a visitor whose country is not the one it was given for.

### Where it goes, and where it does not

The country is decided on the server, from what reached it, and the browser is never sent it: not in a header, not in the document — unless the app renders it. Between the two halves it travels under borgo's own name, set by the Go front after deleting any client's spelling of it, and believed by the render service and by the internal listener only behind the boot key, as the session is. With [`BORGO_ACCESS_LOG=1`](deploy.md#request-ids-and-logs) and a source configured, each record carries `country`, for counting visits by country.

 One `api/middleware.go` middleware and one `middleware.ts`; composition happens inside them.
- **`middleware.ts` never runs on `/api`.** The api is Go's, and its guard is `api/middleware.go`.
- **`api/middleware.go` sees the `/ws` handshake, not the topics.** Which topics an accepted socket may hold is `borgo.CanSubscribe`'s decision, per topic and with the session — see [who may hold a topic](realtime.md#who-may-hold-a-topic).
- **Exports skip the app's middleware by design**, and trust the render service that holds the key.
- **What the examples keep in memory is per process** — the limiter's counts, a revocation cutoff. Several instances need a store they share.
- **Forwarded values are capped at 16 KiB** in total, encoded.
- **The country is a country.** Not a region, a city or a time zone: a country database answers nothing finer, and borgo reads nothing else from it. Not a language either — a visitor in Switzerland may want any of four.
- **A cached copy is the same in every country.** There is no copy per country; the page decides in `middleware.ts` or is not cached.
- **A database is judged by its label.** A file whose type names no country - an ASN file - is refused; one that calls itself a Country, City, Enterprise or Location database is believed, and if it holds no countries it answers `""` for everyone. Files of other vendors that write the MaxMind format under another label are refused.

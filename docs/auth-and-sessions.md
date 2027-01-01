# Auth and sessions

Mechanics, not policy: borgo gives you signed-cookie sessions, password hashing behind a swappable interface, ready-made login/logout/register handlers over a user provider *you* supply, a hook that is told what those handlers saw, guards for both sides of the bridge, and CSRF protection for form actions and for browser calls that change something through `/api/*`. It imposes no database and no user schema — those stay in your hands. Signing in through a provider is three packages beside the core, each onto the same session: [`borgo/oidc`](#signing-in-through-a-provider-borgooidc), [`borgo/saml`](#signing-in-through-a-saml-provider-borgosaml) and [`borgo/ldap`](#signing-in-against-a-directory-borgoldap).

The complete flow — register, login, protected page, logout — is wired in `examples/tasks` (`api/users.go`, `pages/login.tsx`, `pages/register.tsx`, `pages/account.tsx`).

## Sessions

Sessions are a JSON payload HMAC-signed with `SESSION_SECRET`, stored in an http-only cookie — no server-side storage, expiry signed in. Behind https set `SESSION_SECURE=1` (or `true`; the grammar is Go's `strconv.ParseBool`, case-sensitive, and a value it cannot read — `yes`, `on` — stops the boot rather than issuing an insecure cookie):

```go no-check
type Session struct{ User string `json:"user"` }

borgo.SetSession(w, Session{User: user}, 24*time.Hour)

session, ok := borgo.GetSession[Session](r) // false when missing, tampered or expired
borgo.ClearSession(w)                       // logout
```

The render service forwards the browser's cookies on every api call a server component, a loader or an action makes, so Go sees the session during SSR — and forwards `Set-Cookie` headers coming back from Go to the browser, so an action that calls a login route actually logs the browser in. A cookie Go sets is also carried by the later calls of the same loader or action, so an action that registers and then saves something does both as the new user.

Four behaviors worth knowing before you design around them:

- **An app that uses sessions does not start without `SESSION_SECRET`, and a short one is refused for everybody.** `borgo build` and `borgo dev` read `api/`: where it uses `SetSession`, `GetSession`, `Authed`, `Auth`, `Signup`, `CheckSession` or one of the `oidc`, `saml` and `ldap` modules, the generated `api/borgo.gen.go` says so with `borgo.UsesSessions("api/auth.go:12: borgo.SetSession")`, and since 2.0 `Serve` refuses to start in production with no key: `borgo: this app uses sessions (api/auth.go:12: borgo.SetSession) and SESSION_SECRET is not set, so borgo refuses to start…`. Under `borgo dev` the same words are a warning at every start, and the app runs. An app with no session anywhere in `api/` boots without a key as it always did. If the sessions are written in another package of the app, which borgogen does not read, nothing is declared and the old behaviour holds — a line logged once at the first session use, `SetSession` returning `ErrNoSessionSecret`, login and register answering `500 {"error":"session write failed"}` under a green `/healthz`, and no session verifying, so nothing can be forged against the missing key; call `borgo.UsesSessions("…")` yourself before `Serve` to have the refusal there too. With a secret **shorter than 32 bytes**, `Serve` stops instead of starting whatever the app uses: that length is searchable offline from one captured cookie, and the rest of the framework treats such a value as no secret at all.
- **The principal rides in the cookie**, so keep it small — a username, an id, a role. `SetSession` returns an error rather than writing a cookie the browser would silently drop for exceeding 4 KB, and that error is worth surfacing: a dropped cookie looks exactly like a successful login that did not stick.
- **Logging in replaces any existing session**, so a session fixed on a victim before login cannot survive it.
- **Two valid `borgo_session` cookies are treated as none**, whatever their values. A sibling subdomain can plant a duplicate; guessing which one to trust is how an attacker chooses your session for you. See [security](security.md#duplicate-cookies-are-treated-as-no-cookie).

### Revoking sessions

A signed cookie is valid until it expires, unless the app says otherwise. `borgo.CheckSession` registers one check that Go runs on every session whose signature and expiry verified, before anything reads it: `GetSession`, `borgo.Authed`, and the session the front hands the render service for loaders and `middleware.ts`. Answer `false` and the request has no session. The cookie is not rewritten, so a revocation takes effect on the next request — and so does lifting one. A WebSocket or an event stream already open is not a request: it was judged at its handshake and keeps its topics until it closes, so tell it to go yourself if that is too late, as `examples/tasks` does with a push on the user's own topic.

The cheapest revocation needs no session store, because every session records when it was issued: "log me out everywhere" is one timestamp per user.

```go
// when each user last asked to be logged out everywhere
var revokedBefore sync.Map // username -> time.Time

func init() {
	borgo.CheckSession(func(r *http.Request, s borgo.SessionInfo) bool {
		var me Me
		if json.Unmarshal(s.Data, &me) != nil {
			return false
		}
		cutoff, revoked := revokedBefore.Load(me.Username)
		return !revoked || s.IssuedAt.After(cutoff.(time.Time))
	})
}

func logoutEverywhere(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[Me](r)
	if !ok {
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
		return
	}
	revokedBefore.Store(me.Username, time.Now())
	borgo.ClearSession(w)
	w.WriteHeader(http.StatusNoContent)
}
```

The same shape takes a role away: store the moment it changed, and every session issued before it stops working on its next request instead of at its expiry.

- **It runs once per request** under `borgo.Serve`, however many times the request reads the session: the app's middleware, the handler and the hand-off to the render service share one answer, so a check that queries a database queries it once. An embedder calling `GetSession` on its own server runs the check on every read.
- **A panic is no session**, logged with its stack. A revocation store that is down does not hand revoked sessions back.
- **`IssuedAt` is to the millisecond.** A session written by a borgo before 0.30 carries no issue time and reads as the Unix epoch, so any cutoff revokes it.
- **Inside the check, `GetSession` answers with the session being checked**, unchecked, rather than recursing into the check; `s.Data` is the same bytes.
- **The map above is per process.** Behind several instances the cutoffs belong in a store they share, or a revocation holds only on the instance that recorded it.

Register the check in `init()`, beside your routes: after `Serve` it panics, as a late route does. Without a check nothing changes and nothing is paid.

### A session that lasts while it is used

A session lasts for the `maxAge` it was written with, counted from the sign-in: seven days later, somebody in the middle of their work is signed out. `borgo.RenewSession` is the other policy — a session that stays alive while somebody is using it and ends a fixed time after they stop. When the session the request carries was issued more than `olderThan` ago, it writes the session again, to last `maxAge` from that moment, and it reports whether it wrote one. Call it from `api/middleware.go`, before the handler:

```go
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// an hour old or more: written again, to end eight hours from now
		borgo.RenewSession[Me](w, r, time.Hour, 8*time.Hour)
		next.ServeHTTP(w, r)
	})
}
```

`maxAge` is the idle timeout. `olderThan` is how often a cookie is written: long enough that not every response carries a `Set-Cookie`, and well under `maxAge`, so that a session cannot run out between two renewals. Give `Auth.MaxAge` the same eight hours, or the first session outlives the policy.

- **`T` is the whole session.** The session is decoded into `T` and written back from it, so a field `T` does not declare is gone after the first renewal. Use the type your `Principal` returns.
- **A renewal is a new session.** Its `IssuedAt` is the moment of the renewal, so a [revocation cutoff](#revoking-sessions) still works, and a limit on the time since sign-in needs that time stored in the session data: nothing else remembers it.
- **A session `CheckSession` refuses is not renewed.** It is not read at all.
- **Only the browser's own session is renewed.** On a request `WithSession` answered for, nothing is written, whatever cookie came beside the token.
- **It signs with the current key.** After a [key rotation](deploy.md#rotating-the-session-key) the sessions in use move to the new key on their own, one renewal each.
- **It has to run before the response starts**, since it sets a cookie. A session that cannot be written — no `SESSION_SECRET`, a cookie over 4 KB — is logged and reported as `false`.

### A session that did not come in a cookie

An api that scripts and other services call is opened with a token in a header, and its handlers are the ones your pages use: they ask `GetSession` who is calling. `borgo.WithSession` lets `api/middleware.go` answer that for a request it has authenticated its own way.

```go
// whose token the Authorization header carries: a lookup of your own,
// against the hashes you keep
func lookupToken(r *http.Request) (Me, bool) {
	return Me{}, false
}

func Tokens(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			bot, found := lookupToken(r)
			if !found {
				http.Error(w, "unknown token", http.StatusUnauthorized)
				return
			}
			// every handler behind reads bot from GetSession
			r = borgo.WithSession(r, bot)
		}
		next.ServeHTTP(w, r)
	})
}
```

- **The claim is yours.** borgo checks no signature and does not ask `CheckSession`: call it only once you know who this is. Store a hash of each token, never the token, and compare in constant time.
- **It is that request's alone.** No cookie is written, and the next request is asked again.
- **It comes before the cookie.** A request that carries both a token and a session cookie is the token's.
- **A token request needs no CSRF token.** The [check](#csrf-protection-for-actions-and-api-calls) is for requests a browser sends with cookies it attached by itself; a client that sends no cookie is not one of those.
- **Use the type your handlers read.** The value is encoded as JSON and decoded by `GetSession[T]`, as a cookie's session is.

## Password hashing

`borgo.DefaultHasher()` returns PBKDF2-HMAC-SHA256 with OWASP parameters (600,000 iterations, 16-byte random salt), from the standard library's `crypto/pbkdf2`. The choice, honestly: argon2id is the state of the art, but it lives in `golang.org/x/crypto`, and the Go runtime's zero-dependency guarantee is part of what borgo is. PBKDF2 at these parameters is an OWASP-recommended configuration and FIPS-approved; if your threat model wants argon2id, the hasher is one small interface away:

```go
type PasswordHasher interface {
    Hash(password string) (string, error)
    Verify(password, hash string) bool
}
```

Set `Auth.Hasher` to your own implementation and nothing else changes. Hashes embed their parameters (`pbkdf2$600000$<salt>$<key>`), so stored passwords keep verifying if defaults evolve — within bounds: a stored hash asking for parameters far beyond the defaults is rejected outright, because deriving the key it demands is minutes of CPU per attempt.

Verifying is not replacing: a hash made with yesterday's parameters keeps yesterday's cost until somebody stores a new one, and the only moment the password is known is a sign-in. `Auth.Rehash` is for that moment. When the stored hash verifies and the hasher says it is out of date, `LoginHandler` hashes the verified password afresh and hands the new hash to your function:

```go
// saveHash stands for an update of the user's row
func saveHash(ctx context.Context, username, hash string) error { return nil }

var rehashing = borgo.Auth[User]{
	Lookup: lookupUser,
	Rehash: saveHash,
}
```

"Out of date" is for the hasher to say. A hasher that also has `NeedsRehash(hash string) bool` — the `borgo.Rehasher` interface — is asked, and the default one answers `true` for a PBKDF2 hash with fewer iterations than it uses today, and `false` for anything that is not a PBKDF2 hash, which is not its to judge. A hasher of your own that verifies two formats, the one you are leaving and the one you are moving to, says `true` for the old one and the table migrates as people sign in. Without `Rehash` old hashes keep verifying and are never replaced. An error from `Rehash` is logged and the sign-in stands: the old hash is still there, and still right. The second hash runs in the same [slot](#password-hashing) as the verification, so a migration does not raise the number of hashes running at once.

Hashing is deliberately expensive, which makes it a resource to protect. `LoginHandler` runs at most `max(1, GOMAXPROCS/2)` verifications at once — `BORGO_HASH_SLOTS` overrides that, read once at package init — and sheds the rest with `503` and a `Retry-After` after five seconds of queueing, so a burst of login attempts cannot starve every other route on the server. A failed lookup still runs a verification against a dummy hash — one built with *your* hasher, so swapping in argon2id does not reintroduce a timing oracle — which keeps "no such user" and "wrong password" indistinguishable in both the response and the clock.

The cap only covers the hashes borgo runs. A handler of your own that hashes — a password change, which verifies the old one and hashes the new — sits outside it unless it takes a slot too, and that is what `borgo.WithHashSlot` is for:

```go
func passwordMatches(w http.ResponseWriter, r *http.Request, current, stored string) (matches, answered bool) {
	if !borgo.WithHashSlot(w, r, func() {
		matches = borgo.DefaultHasher().Verify(current, stored)
	}) {
		return false, true // shed with a 503, or the client is gone
	}
	return matches, false
}
```

One slot per hash, taken and released around it: holding a slot across a database call would spend the cap on waiting.

## borgo.Auth: login, logout, register

`borgo.Auth[U]` turns a user provider into handlers. You supply `Lookup` (and optionally `Register`); the framework does the verification, the hashing, and the session:

```go no-check
var auth = borgo.Auth[User]{
    // username -> user + stored password hash. any error answers 401.
    Lookup: func(ctx context.Context, username string) (User, string, error) {
        var user User
        err := db.DB.First(&user, "username = ?", username).Error
        return user, user.Hash, err
    },
    // optional: creates the user from an already-hashed password.
    // return borgo.ErrUserExists for a taken username -> 409.
    Register: func(ctx context.Context, username, hash string) (User, error) {
        user := User{Username: username, Hash: hash}
        return user, db.DB.Create(&user).Error
    },
    // what the session stores - keep it minimal, it rides in a cookie
    Principal: func(u User) any { return Me{Username: u.Username} },
}

func init() {
    borgo.Handle("POST /api/login", auth.LoginHandler)
    borgo.Handle("POST /api/logout", auth.LogoutHandler)
    borgo.Handle("POST /api/register", auth.RegisterHandler)
}
```

- `LoginHandler` decodes `{username, password}` (`borgo.Credentials`), verifies against the stored hash, starts the session and responds with the principal as JSON. Empty fields are a 400 before any lookup; wrong password and unknown user are both a 401 `{"error": "invalid credentials"}` — and a failed lookup still runs a hash verification, so usernames cannot be enumerated by timing. An address that fails ten times in a minute is answered `429` with `Retry-After` until the minute is over, before its body is read: `BORGO_LOGIN_ATTEMPTS` changes the number, and [rate limiting](middleware-and-authorization.md#rate-limiting) says what that does and does not cover. Since 1.1 an IPv6 address is counted by its /64: one customer line holds a whole /64, and counted address by address it had as many allowances as it cared to use.
- `RegisterHandler` hashes the password, calls `Register`, starts the session, responds 201. `borgo.ErrUserExists` becomes a 409; with no `Register` configured the route answers 404.
- `LogoutHandler` clears the cookie, responds 204 — and before that, since 1.5.0, calls `OnLogout` when the `Auth` has one. See [ending a session on the server](#ending-a-session-on-the-server-onlogout).

These handlers can report what they see: set `OnEvent` on the `Auth` and it is called for every sign-in, failed sign-in, sign-in refused by the limit, sign-out and new account, with the kind, the username as typed, the client's address and the time. It is where an audit log or a "new sign-in" mail starts; [security](security.md#an-audit-trail-authonevent) has the kinds and the rules.

These routes are typed like the ones you write. `Principal` returns `any`, so the type is not in its signature; `borgogen` reads it where it is, in the source: the `Auth` declared as a package-level literal, and the values its `Principal` returns — or the user type itself when there is no `Principal`. `api("POST /api/login", ...)` then resolves to that shape, a union when `Principal` returns more than one type, and takes `borgo.Credentials` as its body. Where the source does not say, the response stays `unknown` rather than being guessed. That is when the `Auth` is built by a function or is exported, a return is already an interface, or the value is used in any way that could change its `Principal` - assigned to, copied, its address kept or handed to a function of yours. Keep it an unexported package-level `var`. Mounting its handlers and passing it to `borgo.Signup` are fine: those uses are read.

### Ending a session on the server: OnLogout

A borgo session is a signed cookie and nothing else. The server keeps no copy of it, so `LogoutHandler` on its own ends it in the browser that asked and nowhere else: a copy of the cookie taken before — from a shared computer, a stolen backup, a browser left signed in — goes on verifying until `MaxAge` runs out. A "sign out" button that the user trusts to end a session on a machine they no longer control needs the app to remember that the session ended, and to refuse it in [`CheckSession`](#revoking-sessions).

`OnLogout` is where the app writes it down. `LogoutHandler` calls it with the session the request carries, signature and expiry verified, before the cookie is cleared:

```go no-check
type Me struct {
	Username string `json:"username"`
	// a random id minted at sign-in: what the revocation is keyed on
	SID string `json:"sid"`
}

var ended sync.Map // sid -> struct{}; a table the instances share, in a real app

var auth = borgo.Auth[User]{
	Lookup: lookupUser,
	Principal: func(u User) any {
		return Me{Username: u.Username, SID: newSessionID()}
	},
	OnLogout: func(r *http.Request, s borgo.SessionInfo) error {
		var me Me
		if err := json.Unmarshal(s.Data, &me); err != nil {
			return err
		}
		ended.Store(me.SID, struct{}{})
		return nil
	},
}

func init() {
	borgo.CheckSession(func(r *http.Request, s borgo.SessionInfo) bool {
		var me Me
		if json.Unmarshal(s.Data, &me) != nil {
			return false
		}
		_, gone := ended.Load(me.SID)
		return !gone
	})
}
```

- **It runs only when there is a session**: a request with no cookie, or one whose signature does not verify, is answered 204 with nothing to end. A session `CheckSession` already refuses is still handed over; ending it twice is harmless.
- **An error, or a panic, keeps the session**: it is logged, the answer is `503` with `Retry-After: 1`, the cookie is not cleared and no `logout` event is reported. A sign-out that did not reach the store has not happened, and the browser that asked can ask again.
- **A socket or a stream already open** was judged at its handshake: close the ones of that session yourself, as for any [revocation](#revoking-sessions).
- **Without a session id**, `s.IssuedAt` is enough for "sign out everywhere": store a cutoff per user, as in [revoking sessions](#revoking-sessions), and every session issued before it ends.

An app with no `OnLogout` behaves as before 1.5.0. A session as a signed cookie is a choice that saves a query on every request; it is also why a sign-out is only as complete as the list the app keeps.

### A signup form of your own shape: borgo.Signup

`RegisterHandler` takes `{username, password}` and nothing else, and no signup form anybody ships stops there. `borgo.Signup` is the same handler over a body of your own: any struct that embeds `borgo.Credentials`, so the framework finds the username and the password, and the rest is yours. It is decoded as `borgo.Bind` decodes it, and handed to your function beside the hash of its password. Set `Principal`: without it the whole user is the session and the body of the login and register responses, hash included - signed, not encrypted, and readable by the browser:

```go
type Account struct{ Username, Email, Hash string }

// what the session holds and the login answers with: never the hash
type AccountSession struct {
	Username string `json:"username"`
}

type SignupBody struct {
	borgo.Credentials
	Email string `json:"email"`
}

var accounts = borgo.Auth[Account]{
	Lookup: func(ctx context.Context, username string) (Account, string, error) {
		a, err := findAccount(ctx, username)
		return a, a.Hash, err
	},
	Principal: func(a Account) any { return AccountSession{Username: a.Username} },
}

// the form reaches register whole; the password reaches it hashed
func register(ctx context.Context, form SignupBody, hash string) (Account, error) {
	a := Account{Username: form.Username, Email: form.Email, Hash: hash}
	return a, saveAccount(ctx, a)
}

func init() {
	borgo.Handle("POST /api/register", borgo.Signup(&accounts, register))
}

// your store
func findAccount(ctx context.Context, username string) (Account, error) { return Account{}, nil }
func saveAccount(ctx context.Context, a Account) error             { return nil }
```

The answers are `RegisterHandler`'s, which is `Signup` over `Credentials` alone: an empty username or password is a 400 before any hashing, `ErrUserExists` a 409, a missing `SESSION_SECRET` a 500 before the store is written, too many parallel hashes a 503 with `Retry-After`; on success the session starts and the principal comes back with a 201. What the app validates beyond that it answers in its own words. Give the form a `Validate() error` method and it is asked before the password is hashed, so a refused form costs no PBKDF2; return `borgo.Refuse(status, body)` - from `Validate`, or from your register function for an email already registered - and that status and JSON body are the answer, `field` and all. Any other error from `Validate` is a `400` with its message; any other from register is a `500` `registration failed`. The typed bridge reads the form as the route's request type, so a misspelled field in `api("POST /api/register", { body })` fails `tsc`. Embedding by value is the way in, deliberately: a form that spelled its own `password` field would leave the framework hashing nothing, and a form that reaches `Credentials` through a pointer or an interface is refused when `Signup` is built, since a body of `null` would leave it nothing to call. A form holding a `borgo.File` is refused there too, and by borgogen: the body is JSON, which carries no upload, only fields the client wrote, so take an avatar in a route of its own that reads it with `borgo.BindMultipart`.

Defaults: 7-day sessions (`MaxAge`), `DefaultHasher()` (`Hasher`), the user itself as principal (`Principal`), no `Rehash` and no `OnEvent`. The first three are fields, not policy — and `Hasher` is the only way to change hashing, deliberately: `DefaultHasher` is a function, so no code in the process can reassign the default out from under an `Auth` that did not ask for it.

## Guarding api routes: borgo.Authed

```go
borgo.Handle("GET /api/me", borgo.Authed(currentUser))
```

Without a valid session the request is answered `401 {"error": "unauthenticated"}` and the handler never runs. borgogen sees through the wrapper, so the route keeps its generated TypeScript types. Need the principal inside the handler? `borgo.GetSession[Me](r)` as usual — `Authed` only checks validity, it does not impose a session type.

For anything beyond a boolean gate (roles, ownership), write the three-line wrapper yourself — handlers are ordinary `http.HandlerFunc`s — or put the rule in [`api/middleware.go`](middleware-and-authorization.md#apimiddlewarego) once, in front of every route its matcher covers:

```go no-check
func admin(h http.HandlerFunc) http.HandlerFunc {
    return func(w http.ResponseWriter, r *http.Request) {
        if s, ok := borgo.GetSession[Me](r); !ok || s.Role != "admin" {
            http.Error(w, "forbidden", http.StatusForbidden)
            return
        }
        h(w, r)
    }
}
```

## Guarding pages: middleware.ts

**The pattern for protected pages is `middleware.ts`** at the root of the app: one file that runs before the document, the props of a client navigation and the form actions of every page its matcher covers, with the session Go already verified. [Middleware and authorization](middleware-and-authorization.md#middlewarets) has all of it:

```tsx
import { next, redirect, type PageMiddleware } from "borgo-framework";

export const matcher = ["/account"];

export const middleware: PageMiddleware = (_request, { session }) => (session ? next() : redirect("/login"));
```

What the page then draws of the visitor, a component asks the api for. The call carries the visitor's session, so the route needs nothing in the request to know who it is:

```tsx no-check
// pages/account.tsx
import { useApi } from "borgo-framework";

export const hydrate = false;

async function SignedInAs() {
  const api = useApi();
  const me = await api("GET /api/me");
  return <p>Signed in as {me.username}.</p>;
}

export default () => (
  <main>
    <h1>Account</h1>
    <SignedInAs />
  </main>
);
```

A component cannot redirect, and is not given the session itself: `useApi()` is the client and no more. Three places are: `middleware.ts`, a [`guard`](middleware-and-authorization.md#guards-export-const-guard) on a page or a layout, and a loader, so a rule only one page has can live in its loader:

```tsx
import { redirect, type LoaderContext } from "borgo-framework";

export const hydrate = false;

export async function loader({ session }: LoaderContext) {
  if (!session) return redirect("/login");
  return {};
}
```

A check in a loader covers that page as it is drawn and nothing else: the page's action needs a check of its own, which is the gap `middleware.ts` and a `guard` close. The data stays guarded where it lives either way — `borgo.Authed` or `api/middleware.go` answers the api call, from a component, a loader or a browser.

On a page that is [kept and sent to everybody](kept-components.md#live-a-part-of-a-kept-page-that-is-each-visitors), who is signed in belongs in a `live` part, which is given the `session`. It cannot set a cookie, so a login that is refreshed or ended there has to be done elsewhere.

## Login and logout as form actions

[Form actions](pages-and-routing.md#form-actions) work without client JavaScript, and `Set-Cookie` forwarding makes them the natural login flow:

```tsx
import { ApiError, redirect, type ActionContext } from "borgo-framework";

export async function action({ request, api }: ActionContext) {
  const form = await request.formData();
  try {
    await api("POST /api/login", {
      // a form field may be a file: the route takes strings, and its type says so
      body: { username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return { error: "wrong username or password" };
    throw error;
  }
  return redirect("/account");
}
```

Go sets the session cookie on the api response; the render service forwards it on the action's redirect; the browser lands on `/account` logged in. Logout is the same shape: an action calling `POST /api/logout`, a redirect, done.

## CSRF protection for actions and api calls

Every `<form method="post">` needs `<CsrfField />` inside it:

```tsx
import { CsrfField } from "borgo-framework";

export const hydrate = false;

export default function NewTask() {
  return (
    <form method="post">
      <CsrfField />
      <input name="title" />
      <button>Add</button>
    </form>
  );
}
```

The render service issues a `borgo_csrf` cookie with the page, the field carries the same token back, and a mismatch is answered `403` before the action runs — a cross-site form cannot read the cookie, so it cannot produce the field. The check arms for any browser that holds the token, which is what closes login-CSRF; cookie-less clients are unaffected.

That covers forms. The other half of the obligation is browser calls to `/api/*` that change something — `POST`, `PUT`, `PATCH`, `DELETE` — which carry the same token in an `X-CSRF-Token` header instead of a field, because an api body is JSON and has no field to put it in. Use `apiFetch` and it is attached for you. The check is on under `borgo dev` too, since 2.0, so a bare `fetch` that changes something is answered `403` on your machine as it is in production:

```ts
import { apiFetch } from "borgo-framework";

await apiFetch("/api/logout", { method: "POST" });
```

A sign-out like this one, by the app's own call, leaves the page where it is, and what the browser holds for the reader who left with it: the changes of [`useMutation`](mutations.md) without an answer, and the positions of [`subscribe`](realtime.md#who-is-sent-what). Where the page does not go elsewhere with a load or a redirect, call `resubscribe()` after it, and `revalidate()` for the page's own data; the same after a sign-in. After an action that answers with a redirect the changes are forgotten already, and the subscriptions are not. What was [fetched ahead](client-navigation.md#prefetching) for a link is dropped by the call itself; with a bare `fetch` it is not, and `revalidate()` is what drops it.

```ts
import { apiFetch, resubscribe, revalidate } from "borgo-framework";

if ((await apiFetch("/api/logout", { method: "POST" })).ok) {
  resubscribe();
  await revalidate();
}
```

A loader or an action calling `api("POST /api/logout")` needs nothing: that client calls the api's internal listener, and the header check guards the public port, not that listener. [Security](security.md#csrf-protection) has the exact scope, the mechanics and the environment overrides.

## Signing in through a provider: borgo/oidc

Package `github.com/LuigiDavideMicca/borgo/v2/oidc`, new in 1.4, signs somebody in through an identity provider that speaks OpenID Connect - Google, Microsoft Entra, Okta, Keycloak, Authentik, an organisation's own - and onto borgo's session. It is the authorization code flow with PKCE, a state and a nonce per sign-in, and an id token whose signature, issuer, audience, time and nonce are all checked before a word of it is believed. Standard library only; it began as piazza's sign-in through a provider.

```go
type Member struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

// findOrCreate stands for the app's own: an account by the provider's
// issuer and subject, or a new one
func findOrCreate(ctx context.Context, issuer, subject, email string) (Member, error) {
	return Member{ID: issuer + "|" + subject, Email: email}, nil
}

var sso = &oidc.Flow[Member]{
	Provider: &oidc.Provider{
		Issuer:       "https://accounts.example.com",
		ClientID:     "borgo-app",
		ClientSecret: "from the environment",
		RedirectURL:  "https://app.example.com/api/sso/callback",
	},
	SignIn: func(ctx context.Context, r *http.Request, c oidc.Claims) (Member, error) {
		if !c.EmailVerified {
			return Member{}, errors.New("the provider has not verified this address")
		}
		return findOrCreate(ctx, c.Issuer, c.Subject, c.Email)
	},
	FailURL:       "/login",
	PostLogoutURL: "https://app.example.com/",
}

func init() {
	if err := sso.Provider.Usable(); err != nil {
		log.Fatal(err)
	}
	borgo.Handle("GET /api/sso/start", sso.Start)
	borgo.Handle("GET /api/sso/callback", sso.Callback)
	borgo.Handle("POST /api/sso/logout", sso.Logout)
}
```

A link to `/api/sso/start?next=/projects` sends the browser to the provider; it comes back to the callback, which exchanges the code, checks the token, asks `SignIn` who this is in the app, and sets the session to what it answers with `borgo.SetSession`, for `MaxAge` (seven days when unset). `GetSession[Member]` reads it from then on, [`CheckSession`](#revoking-sessions) can revoke it and `RenewSession` keep it alive, like a session a password made.

- **Find an account by `Claims.Issuer` and `Claims.Subject`**, the provider's one stable name for a person. An address can change hands; `Claims.Email` names somebody only when `Claims.EmailVerified` is true, and is lower-cased. `Claims.Raw` holds every claim of the token - groups, a tenant - and `Claims.IDToken` the token itself, a credential to keep server-side or not at all.
- **What is remembered between the two halves** - the state, the nonce, the PKCE verifier and `next` - is a cookie of the browser that began the sign-in, `HttpOnly`, `SameSite=Lax`, for ten minutes. Over https it is `Secure`, on `/`, and named `__Host-borgo_oidc_` and ten characters that are the provider's, so that a sign-in with Google in one tab and one with GitHub in another do not end each other; over plain http it is `borgo_oidc` on the callback's path. `Cookie` gives it a name of yours, with `__Host-` before it over https: give two Flows two names. It is spent by the callback whatever happens. A link to the callback carrying somebody else's code signs nobody in: there is no cookie, or its state is another.
- **`next` is a path of this site** or `Next` (`/` when unset): never `//host`, `/\host`, an absolute address or a control character.
- **A failure** calls `Fail` when set; otherwise it is a `303` to `FailURL?error=<code>` - `unavailable` (the provider's discovery could not be read), `state`, `provider` (the provider sent `error=`, `access_denied` when the person said no), `token` (the id token was refused), `refused` (anything else: the token endpoint's refusal, `SignIn`'s error, the session's) - or, with neither set, a `400`. The error `Fail` is given is `ErrUnavailable`, `ErrState`, a `*ProviderError`, an error that `errors.Is` `ErrToken`, or the one that happened.
- **The token**: RS256 or ES256 (P-256) as the key the token names allows, never what the token proposes instead - `none` and `HS256` are refused before a key is looked at. RSA keys under 2048 bits and EC points not on the curve are not keys. The issuer must be the provider's own, the audience must include `ClientID` (and `azp` must be `ClientID` when there are several), `exp` must be ahead and `iat` and `nbf` not, with a minute's leeway, the nonce must be this sign-in's, and `sub` must name somebody.
- **Discovery and keys are cached.** `/.well-known/openid-configuration` is read once an hour, and its `issuer` must be the one configured, its doors https (or http on this machine). The keys are read once a day, and again when a token names a key nobody has seen - a provider that turns its keys is followed - but not more than once in ten seconds, so a token naming keys that do not exist cannot have the server ask the provider on every request.
- **The client says who it is** with `client_secret_basic`, the standard's default, unless the provider lists only `client_secret_post`; with no `ClientSecret` it is a public client, its id in the form and PKCE alone.
- **`Logout` ends the session** and, when `PostLogoutURL` is set and the provider has an `end_session_endpoint`, sends the browser there with `client_id` and `post_logout_redirect_uri`, so the provider signs it out too; otherwise to `LoggedOut` (`/`). Mount it on `POST`: a link that signs somebody out is one any page can make them follow, and on `POST` borgo's [CSRF check](#csrf-protection-for-actions-and-api-calls) stands in front of it.
- **`Provider.Usable()`** says what is wrong with the settings: an issuer and a redirect address that are https, or http on this machine, a client id. Call it at boot and refuse to start, as above.
- **Limit the two doors** like any route an anonymous browser can call: `borgo.Limit(30, time.Minute, nil)` around `Start` and `Callback` costs a person nothing.

`Provider` is also usable without `Flow`, for an app that keeps the half-way state its own way: `AuthURL(ctx, state, nonce, verifier)`, `Exchange(ctx, code, verifier, nonce)`, `Verify(ctx, token, nonce, now)`, `EndSessionURL(ctx, idTokenHint, postLogout)`, `Challenge(verifier)`, and since 1.5.0 `Refresh(ctx, refreshToken)`, `VerifyLogout(ctx, token, now)` and `BackChannelLogout(ctx)`.

### A second step of the app's own

An app that asks something of its own after the provider - a code by mail, a key - gives the flow a `Then`, new in 1.5.0. It is asked after `SignIn`, with who the person is and `next`, the path the sign-in was going to, already checked to be one of this site. `false` lets the callback set the session and redirect, as it does without `Then`; `true` says `Then` answered the request itself, and nothing more is written. The provider's word is then half a sign-in: `Then` keeps it the app's way - a short cookie, a row - and sends the browser to the second step, which calls `Finish(w, r, who, next)` when it is passed: the session set for `MaxAge` and the browser sent to `next`, as the callback would have.

```go
// needsCode and holdForCode stand for the app's own second step: whether
// this member has one, and keeping the half-done sign-in until it is passed
func needsCode(m Member) bool                                      { return false }
func holdForCode(w http.ResponseWriter, m Member, next string) error { return nil }

func init() {
	sso.Then = func(w http.ResponseWriter, r *http.Request, m Member, next string) (bool, error) {
		if !needsCode(m) {
			return false, nil
		}
		if err := holdForCode(w, m, next); err != nil {
			return false, err // handed to Fail
		}
		// next is kept with the rest, for Finish once the code is right
		http.Redirect(w, r, "/login/code", http.StatusSeeOther)
		return true, nil
	}
}
```

An error from `Then` is a failure, as `SignIn`'s is.

### Signed out at the provider: back-channel logout

A provider that speaks [OpenID Connect Back-Channel Logout 1.0](https://openid.net/specs/openid-connect-backchannel-1_0.html) - Keycloak, Auth0, Okta among others; Entra ID does not - calls an address of the app's the moment somebody signs out there, or is disabled, with a `logout_token`: a JWT signed with the keys of the id tokens. New in 1.5.0, `Provider.VerifyLogout(ctx, token, now)` believes one as section 2.6 of the specification says - signed by the provider (RS256 or ES256 as the key allows, never `none`), its `iss`, `aud`, `azp`, `iat` and `exp` checked as an id token's and `iat` and `exp` both there, a `sub` or a `sid` or both, the back-channel logout event in `events`, a `jti`, and **no `nonce`**, which tells an id token and a logout token apart whoever signed them; a `typ` in the header, when there is one, is `logout+jwt` or `JWT`. Every refusal is an `ErrToken`. What it gives back is a `Logout`: `Subject`, `SessionID`, the token's `ID` and its times.

`Flow.BackChannel` is the address, for an app on `Flow`:

```go
// signOutEverywhere stands for the app's own: borgo's session is a cookie
// the server keeps no list of, so ending one is a mark CheckSession reads
func signOutEverywhere(ctx context.Context, issuer, subject, sessionID string) error { return nil }

func init() {
	sso.SignOut = func(ctx context.Context, l oidc.Logout) error {
		// SessionID "" is every session of the person; otherwise that one
		return signOutEverywhere(ctx, l.Issuer, l.Subject, l.SessionID)
	}
	borgo.Handle("POST /api/sso/backchannel", sso.BackChannel)
}
```

Register its address with the provider as the client's back-channel logout URI. It reads the form's `logout_token`, believes it by `VerifyLogout`, refuses a token whose `jti` it has seen, and hands it to `SignOut`; it answers `200` with `Cache-Control: no-store` when the sessions were ended, and `400` with `{"error":"invalid_request"}` for a token it does not believe - `{"error":"server_error"}` when `SignOut` failed - as section 2.8 asks, with the reason in the log and not in the answer. The caller is the provider's server, with no cookie and no browser's headers: borgo's [CSRF check](#csrf-protection-for-actions-and-api-calls) lets it through as it lets any client that holds no cookie of the app's, and nothing needs exempting.

- **Which session.** `Claims.SessionID`, new in 1.5.0, is the id token's `sid`: kept beside the app's session at sign-in, it is what a logout token naming a session is matched against, so one sign-out at the provider ends that session and not every one the person has.
- **Replays.** A logout token seen twice is refused. `SeenLogout` is the memory: unset, the flow keeps the ids in this process until each token's time is over, which holds for one instance; an app of several gives a function on the store they share. A token whose `SignOut` failed stays seen in a `SeenLogout` of the app's, so make `SignOut` reliable rather than counting on the provider's second try.
- **Whether the provider can.** `Provider.BackChannelLogout(ctx)` says what its discovery document says: whether it calls back at all, and whether its tokens name the session - for an admin page that says if a sign-out at the provider reaches the app.

An app that keeps its own `Start` and `Callback` uses `VerifyLogout` alone, and its own answers.

### Asking the provider again

New in 1.5.0, `Claims.Tokens` holds what the token endpoint answered beside the id token: `AccessToken`, `RefreshToken` - most providers give one only when `offline_access` is among the `Scopes`, or the client is set up for it - `TokenType`, `Expiry` and `Scope`. They are credentials: keep them server-side, or not at all. `Provider.Refresh(ctx, refreshToken)` asks the provider for new ones, hours or days after a sign-in - the way to ask whether it still stands behind it. A provider that disabled the person, or ended their session there, refuses with a `*ProviderError`, `invalid_grant` as a rule, and the app signs them out; any other error is the provider not answering, which says nothing about the person. The refresh token given back is the old one when the provider sends no new one.

## Signing in through a SAML provider: borgo/saml

New in 1.6. Many organisations sign their people in with SAML 2.0 and not with OpenID Connect: Entra ID, Okta, ADFS, Keycloak and Google Workspace all speak it. `github.com/LuigiDavideMicca/borgo/saml/v2` is the app's half, onto borgo's session, in the shape of [`oidc.Flow`](#signing-in-through-a-provider-borgooidc). Where the provider speaks both, take OpenID Connect: it is the simpler of the two, and needs nothing outside the standard library.

It is a Go module of its own, so that what it brings - `gosaml2` and `goxmldsig` for the XML signatures, `etree` - is required by the apps that import it and by nobody else:

```sh
go get github.com/LuigiDavideMicca/borgo/saml/v2@latest
```

```go no-check
var provider, providerErr = saml.New(saml.Config{
	EntityID:    "https://app.example.com/api/saml/metadata",
	ACSURL:      "https://app.example.com/api/saml/acs",
	MetadataURL: "https://idp.example.com/metadata",
})

var sso = &saml.Flow[Member]{
	Provider: provider,
	SignIn: func(ctx context.Context, r *http.Request, a saml.Assertion) (Member, error) {
		return findOrCreate(ctx, a.Issuer, a.NameID, a.First("email", "mail"))
	},
	FailURL: "/login",
}

func init() {
	if providerErr != nil {
		log.Fatal(providerErr)
	}
	borgo.Handle("GET /api/saml/metadata", sso.Metadata)
	borgo.Handle("GET /api/saml/start", sso.Start)
	borgo.HandleCrossSite("POST /api/saml/acs", sso.ACS)
	borgo.Handle("GET /api/saml/callback", sso.Callback)
}
```

Give the provider the address of `/api/saml/metadata`, or its two values by hand: the entity ID and the ACS address. A link to `/api/saml/start?next=/projects` then begins a sign-in.

**Why there is one route more than with OpenID Connect.** The provider has the browser *post* its answer, from the provider's own page. borgo's [CSRF check](security.md#a-route-other-sites-may-post-to) refuses a form another site posted, so `ACS` is mounted with `borgo.HandleCrossSite`; and a browser sends no `SameSite=Lax` cookie with such a post, so `ACS` can check what the answer says and not whose browser brought it. It keeps the answer for two minutes under a random token and sends the browser to `callback`, beside it in the same directory. There the cookie `Start` left is read, and the answer must be to the request this browser made. Without that second half anybody could post *their own* answer into a visitor's browser, and have the visitor work in their account.

- **Find an account by `Issuer` and `NameID`**, and have the provider send a persistent `NameID`. One whose `NameIDFormat` is `transient` is another at every sign-in; one that is an email address changes hands when the address does. `Attributes` holds what else was sent, by name and by friendly name; `First("email", "mail")` is the first value of the first that has one.
- **What an answer must be**: signed, whole or its one assertion, by a certificate of the provider's metadata; from that issuer, for this `EntityID`, sent to this `ACSURL`; within its time, with 90 seconds for clocks that differ; never used before. What is read is what the signature covered. SHA-1, RSA v1.5 key transport and triple DES are refused, in the document and in what came encrypted, and so is a document type.
- **How big it may be**: 512 KiB, and a thousand elements, which a person in some 450 groups reaches. Entra ID sends 150 groups at most; elsewhere, have the provider send the groups the app uses.
- **The metadata** is read when somebody first signs in and again every day; the last copy serves while the provider does not answer. An answer signed by a key the copy does not have has it read again, not more than once in five minutes, so a provider that turned its certificate is followed. The address must be https and stays https through redirects: it names the certificate that signs everybody in. `MetadataFile` reads a file instead, once.
- **`KeyFile` and `CertFile`** are this app's RSA key and certificate: requests are then signed, and assertions encrypted to it are opened. Optional: TLS already keeps the answer from the network.
- **`next`** is a path of this site or `Next`, as with `oidc.Flow`. The `RelayState` the provider posts is not read.
- **A sign-in begun at the provider's portal** answers no request, so nothing ties it to a browser: it is refused unless `IdPInitiated` is on. With it on, anybody with an account at the provider can sign a visitor in as themselves. A tile that links to `/api/saml/start` does the same job without that.
- **A failure** calls `Fail` when set; otherwise it is a `303` to `FailURL?error=<code>`: `unavailable` (the metadata or the store), `state` (not this browser's sign-in, or one that waited too long), `answer` (it vouches for nobody), `refused` (`SignIn`'s error, `Then`'s, the session's); or a `400`. The reason is in the server's log. The error is `saml.ErrUnavailable`, `ErrState`, `ErrInvalid`, or the one that happened.
- **`Then` and `Finish`** hold a sign-in for a second step of the app's, as [with `oidc.Flow`](#a-second-step-of-the-apps-own).
- **Limit the doors**: `borgo.Limit(30, time.Minute, nil)` around `Start`, `ACS` and `Callback`. An office signs in from one address: count accordingly.

There is no single logout: a sign-out ends the app's session and not the provider's.

### Several instances: Config.Store

What a sign-in must remember between two requests - the assertions already used, the answer waiting for its browser - is kept in the process when `Store` is unset. That holds for **one** instance. An app of several gives a `Store` on the database they share, three methods over one table:

```go no-check
// create table saml_store (key text primary key, answer bytea, until timestamptz not null)
type store struct{ db *sql.DB }

func (s store) Seen(ctx context.Context, key string, until time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `insert into saml_store (key, until) values ($1, $2) on conflict do nothing`, key, until)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 0, err
}

func (s store) Put(ctx context.Context, key string, answer []byte, until time.Time) error {
	_, err := s.db.ExecContext(ctx, `insert into saml_store (key, answer, until) values ($1, $2, $3)`, key, answer, until)
	return err
}

func (s store) Take(ctx context.Context, key string) (answer []byte, err error) {
	err = s.db.QueryRowContext(ctx, `delete from saml_store where key = $1 and until > now() returning answer`, key).Scan(&answer)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return answer, err
}
```

`Seen` and `Take` are one statement each on purpose: a read and then a write lets two requests at the same moment both through. Rows past `until` can go, in a [cron job](jobs.md) of yours. An error from the store refuses the sign-in.

### Testing it: saml/samltest

`github.com/LuigiDavideMicca/borgo/saml/v2/samltest` is an identity provider for tests. It signs, and encrypts, what a test asks for, the answers an attacker would make included:

```go no-check
idp, _ := samltest.New("https://idp.test/metadata", "https://idp.test/sso")
os.WriteFile(file, idp.Metadata(), 0o600) // Config.MetadataFile

// after GET /api/saml/start
request, _ := samltest.RequestID(res.Header.Get("Location"))
answer, _ := idp.Post(samltest.Answer{
	Audience: "https://app.example.com/api/saml/metadata", Recipient: "https://app.example.com/api/saml/acs",
	InResponseTo: request, NameID: "ada", SignAssertion: true,
})
// POST it to /api/saml/acs as SAMLResponse, and follow the redirect with the cookie Start set
```

## Signing in against a directory: borgo/ldap

New in 1.6. `github.com/LuigiDavideMicca/borgo/ldap/v2` checks a name and a password against an LDAP directory - OpenLDAP, Active Directory, FreeIPA. It is a module of its own too, for `go-ldap`:

```sh
go get github.com/LuigiDavideMicca/borgo/ldap/v2@latest
```

There is no flow, since there is no other site: a form of the app's own asks for the name and the password, and its handler asks the directory.

```go no-check
var directory, directoryErr = ldap.New(ldap.Config{
	URL:          "ldaps://dc.example.com",
	BindDN:       "cn=app,ou=services,dc=example,dc=com", // the account that searches
	BindPassword: os.Getenv("DIRECTORY_PASSWORD"),
	UserBase:     "ou=people,dc=example,dc=com",
	UserFilter:   "(uid={username})", // Active Directory: (sAMAccountName={username})
	GroupAttr:    "memberOf",
})

func login(w http.ResponseWriter, r *http.Request) {
	in, err := borgo.Bind[borgo.Credentials](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	person, err := directory.Authenticate(r.Context(), in.Username, in.Password)
	switch {
	case errors.Is(err, ldap.ErrInvalid):
		borgo.JSON(w, http.StatusUnauthorized, map[string]string{"error": "wrong name or password"})
		return
	case err != nil:
		borgo.Log(r).Error("the directory", "err", err)
		borgo.JSON(w, http.StatusServiceUnavailable, map[string]string{"error": "try again later"})
		return
	}
	// person.ID is the key of the account: it outlives a new name or address
	borgo.SetSession(w, Member{ID: person.ID, Email: person.Email}, 7*24*time.Hour)
	w.WriteHeader(http.StatusNoContent)
}

func init() {
	if directoryErr != nil {
		log.Fatal(directoryErr)
	}
	borgo.Handle("POST /api/login", borgo.Limit(10, time.Minute, nil)(login))
}
```

- **The password is checked by the directory**, by a bind as the person on a connection of its own. An empty one is refused before that: a directory takes such a bind as anonymous and says yes.
- **The connection is encrypted**: `ldaps://`, or `ldap://` with `StartTLS`. Plain `ldap://` is refused unless `Insecure` says it is a lab. The certificate is checked, against `CAFile` when the directory's authority is not one the system trusts; a StartTLS the server declines ends there, before any password is sent.
- **What is typed is data**: escaped before it goes into a filter. A name that finds two people signs in neither, and an account Active Directory has disabled signs in nobody.
- **A name nobody has costs what a wrong password costs**, so the time an answer takes does not say which names exist. Your handler should give the two one answer as well, as above.
- **Referrals are not followed**: point `URL` at a server that holds the people - in a forest of several domains, its global catalog.
- **A sign-in has a limit**: `Timeout` (10 seconds) for one exchange, three times that for all of it, and `MaxConns` (4) at work at once with the others waiting.
- **Nothing here counts wrong passwords.** Put `borgo.Limit` on the route, as above; the directory's own lockout is per account, and somebody guessing at one locks its owner out.
- **Groups** come from the person's `GroupAttr`, from a search (`GroupBase` with `GroupFilter`, `(member={dn})`), or both; `Nested` counts Active Directory's groups within groups. `Person.Groups` names them by common name, or by DN with `GroupName: "dn"` - the one to use where people may make groups of their own, since two groups can share a common name.

## Password reset and confirming an address

New in 2.0, [package `account`](account.md): a reset by mail and the confirmation of an address, as functions and as the handlers an app mounts - tokens hashed at rest, good once and for a limited time, an answer that says nothing about who has an account, limits, and a new session after a reset. The letters go through [package `mail`](mail.md). Provisional.

## A second step, and passkeys

New in 2.0, and provisional, two packages that hold no handlers and keep nothing: the arithmetic and the checks, with the order to do things in on their pages.

- [Package `totp`](totp.md): the six digits of an authenticator app as a second step after the password, each code taken once, and recovery codes. With a provider, [`Flow.Then`](#a-second-step-of-the-apps-own) is where the step goes.
- [Package `passkey`](passkey.md): WebAuthn, the relying party's half - registering a passkey and signing in with one, with or without a username.

## What the framework protects, and what you still owe

borgo gives you the mechanics. These remain your decisions, and none of them are hard — but nothing here will do them for you:

- **Password policy.** Nothing enforces a minimum length or checks a breach list. `DefaultHasher()` makes a weak password expensive to crack, not safe.
- **Lockout, and limits on anything but sign-in.** `LoginHandler` counts failures by address — ten a minute, `BORGO_LOGIN_ATTEMPTS` — and answers `429` past them, which slows one address guessing at any account. It does not count per account, on purpose: that is a way for anybody to lock somebody else out. With more than one instance, `Auth.LimitStore` keeps that count where every instance reads it ([a count every instance shares](security.md#a-count-every-instance-shares-borgolimitwith)). A guesser with many addresses is a matter for your proxy or your own store — `OnEvent` is where such a store hears of each failure — and every other route is limited only if you say so: [`borgo.Limit`](security.md#rate-limiting-a-route-borgolimit) on the route, or the recipe in [rate limiting](middleware-and-authorization.md#rate-limiting).
- **Registration abuse.** No captcha and no duplicate-signup throttling; confirming an address is [package `account`](account.md#confirming-an-address), and what an unconfirmed account may do is your rule. `RegisterHandler` answers `409` on a taken username, which is an existence oracle you accept in exchange for a usable signup form — mask it if your threat model cannot.
- **Whether to have a password reset, a confirmed address, a second factor, passkeys.** None of them is in `borgo.Auth`, and since 2.0 each is a package beside it, to import or not: [below](#password-reset-and-confirming-an-address). Which of them an account needs, what a reset may bypass and what an unconfirmed account may do are product decisions, and stay yours. A change of address is a flow of your own over the same pieces. Signing in through an identity provider is [`borgo/oidc`](#signing-in-through-a-provider-borgooidc) or [`borgo/saml`](#signing-in-through-a-saml-provider-borgosaml), against a directory [`borgo/ldap`](#signing-in-against-a-directory-borgoldap); who the person is in your app, and whether they may have an account, stays yours.
- **Session revocation is a check you write.** Sessions are self-contained signed cookies, so borgo keeps no list to delete from: without [`CheckSession`](#revoking-sessions) a stolen cookie is valid until it expires, and a sign-out ends it only in the browser that signed out unless [`OnLogout`](#ending-a-session-on-the-server-onlogout) writes it down. The check is where you choose what revocation costs — a map, a cache, a query. Replacing `SESSION_SECRET` still logs everyone out at once, unless the old key is listed in `SESSION_SECRET_PREVIOUS`, which is how a key is [rotated](deploy.md#rotating-the-session-key) without signing anyone out.

The trade that buys: no session store, no lookup per request, and a server that can be restarted or replicated without anybody being logged out.

## Caching

Not auth, but usually decided together: `borgo.Cache(w, 5*time.Minute)` for anything public, `borgo.NoCache(w)` for anything personalized — see [caching in the deploy guide](deploy.md#caching). A response that carries `Set-Cookie` is made `private` whichever order the handler calls the two in: `Cache` checks for a cookie as it runs, and `SetSession`/`ClearSession` run the same guard, as does the middleware `borgo.Serve` installs when the headers commit. The order only matters on a mux borgo does not own — wrap it in `borgo.Middleware` and the guarantee comes with it.

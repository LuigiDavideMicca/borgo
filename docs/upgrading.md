# Upgrading

What this covers: every release that can change what an app or a deployment does, newest first, with what to check for each. A release that only adds things is not listed; the [changelog](../packages/borgo/CHANGELOG.md) has those. Read from the version you run up to the one you are installing.

Before 1.0 a minor version could break an app, and each breaking change is listed here with its fix. From 1.0 on, [API stability](api-stability.md) says what a minor version may not do.

The four artifacts — the Go module, `borgo-framework`, `create-borgo` and `borgogen` — carry one version and are upgraded together:

```bash
go get github.com/LuigiDavideMicca/borgo@latest && go mod tidy
bun add borgo-framework@latest
bun run build
```

Both halves at the same version: a scaffold from 1.0 on pins the Go module in `go.mod` to the version of `borgo-framework` in `package.json`, and an older one left it to `go mod tidy`.

`bun run build` regenerates `.borgo/api-types.d.ts`; commit it. A type error after an upgrade is usually the upgrade telling you something, and the sections below say what.

## 1.0

The first release under the [stability policy](api-stability.md). What the [API reference](api-reference.md) marks stable does not break within 1.x; what it marks provisional is new in this release and may still change in a minor, and each such change will be listed here.

Nothing here changes the topology or the files an app is made of. Most apps upgrade with no edit. The changes, in order of how likely each is to be noticed:

### Code that may stop compiling

**The login, register and signup routes have types.** `api("POST /api/login", ...)` and the routes mounted on `RegisterHandler` and `borgo.Signup` returned `unknown` and accepted any body. They now answer with what your `Auth.Principal` returns and take `borgo.Credentials` (or your signup form). A caller that passed something that is not a string compiled before and does not now — typically a form field read without a conversion, passed as the `body`:

```ts
declare const form: FormData;

// before: compiled, and sent a File if the field was one
const before = { username: form.get("username"), password: form.get("password") };
// after
const after = { username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") };
```

A cast you wrote around the answer (`as Me`) is now redundant and can go. See [auth and sessions](auth-and-sessions.md#borgoauth-login-logout-register) for when the type is read and when it stays `unknown`.

**Two exports moved off the root entry.** `CSRF_COOKIE` and `browserEnv` were exported from `borgo-framework` and are generated code's business, not an app's. They are now on `borgo-framework/internal`. An app that imported either was reaching into the framework; `CSRF_FIELD` and `csrfCookieValue`, which an app may need, stay where they were.

**`borgo.WriteJSON` is deprecated.** It still works. `borgo.JSON` is the typed writer the bridge reads, and `borgo.Error` writes a refusal; `staticcheck` will point at the remaining calls.

### Behaviour a deployment can run into

**Sign-in attempts are limited.** `LoginHandler` answers `429` with `Retry-After` to an address that has failed too often: 10 failed sign-ins a minute by default, `BORGO_LOGIN_ATTEMPTS` to change it, `0` to turn it off. The address is the peer, or what a proxy you trust forwarded — set [`BORGO_TRUSTED_PROXIES`](deploy.md) if yours is not on loopback or a private range, or every visitor behind it shares one count. A login form should show the 429 as "try again in a minute", not as wrong credentials.

**Open connections are counted.** WebSockets and SSE streams are capped per process, 10 000 each by default (`BORGO_MAX_SOCKETS`, `BORGO_MAX_STREAMS`). Past the cap a new one is answered `503` with `Retry-After` and the client's own reconnect tries again. A deployment that legitimately holds more raises the number; one that never came near it sees nothing.

**`Strict-Transport-Security` is sent** when `SESSION_SECURE` says the site is HTTPS: `max-age=31536000`, without `includeSubDomains`. If part of the same host must still answer plain HTTP, know that browsers will stop requesting it over HTTP.

**A cached page has a size limit.** A page with `revalidate` whose document is larger than 8 MiB is rendered for each request and not kept, and the response carries `X-Borgo-Shared-Too-Large`.

**An `Auth` without `Lookup`** used to answer a sign-in by panicking. It now answers `500` and says what is missing.

### Behaviour a page can run into

**A handler passed to `subscribe` that throws is no longer swallowed.** The exception reaches the page — the console, your error reporting — where before the event was dropped in silence. Code that relied on that silence has a bug it can now see.

**`subscribe` keeps the last 100 publishes** made while the socket is down, not all of them. A tab that was offline for an hour no longer replays the hour.

**`subscribe` reconnects with jitter.** Each wait is between half of its step and the whole of it (0.5–1 s, 1–2 s, … up to 30 s), so the clients a restart dropped do not come back in one wave. A test that pinned the exact delays pins a range now.

**A bare `<a href="#">`** is left to the browser. It used to refetch the page's props.

**A page reached through a rewrite** hydrates as the page that was rendered, not the one its address matches. If you worked around a hydration mismatch after a `middleware.ts` rewrite, the workaround can go.

### Templates

A project scaffolded before 1.0 keeps its own `Dockerfile`, which copies a fixed list of directories into the image. If your app has a directory besides `components/`, `islands/` and `lib/` that pages import from, the image builds and the page fails on its first request: take the copy step from a fresh `bunx create-borgo@latest`, which copies everything except Go's sources and the build's own files.

### Checklist

- [ ] `bun run build`, and fix what `tsc` now says about the login and signup calls
- [ ] no import of `CSRF_COOKIE` or `browserEnv` from `borgo-framework`
- [ ] the login form shows a 429 as a wait, not as a wrong password
- [ ] `BORGO_TRUSTED_PROXIES` names your proxy if it is not on loopback or a private range
- [ ] `BORGO_MAX_SOCKETS` / `BORGO_MAX_STREAMS` raised if you hold more than 10 000 of either
- [ ] no part of the host needs plain HTTP, now that HSTS is sent

## 0.30

The topology changed: the Go binary answers the public port and the Bun process renders behind it. An app's code is untouched; a deployment has five places to check. The release has [a guide of its own](migration-0.30.md).

## Before 0.30

Versions before 0.30 are not supported and have no upgrade path other than through 0.30: follow [its guide](migration-0.30.md) first, then this page.

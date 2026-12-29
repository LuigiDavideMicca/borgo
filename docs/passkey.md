# Passkeys

What this covers: signing somebody in with a passkey - a fingerprint, a face or a PIN on their phone or laptop, or a security key - in place of a password or beside one. It is WebAuthn, the server's half: the options a browser is given, and the checks of what it answers. It is package `github.com/LuigiDavideMicca/borgo/v2/passkey`, new in 2.0, [provisional](api-stability.md): its names may still change in a minor, with a migration note.

A passkey is a key pair the authenticator makes for one site. The private key never leaves it; the app stores the public one, and a sign-in is a signature over a challenge the server chose. There is nothing to phish and nothing in the database worth stealing. The package is the standard library alone, as the rest of borgo: no dependency came with it.

## The two ceremonies

Each is two requests, with the browser's `navigator.credentials` between them:

| | First request | In the browser | Second request |
| --- | --- | --- | --- |
| **Registration** | `BeginRegistration` writes the options and a `Ceremony` | `navigator.credentials.create` | `FinishRegistration` checks the answer and returns the `Credential` to store |
| **Sign-in** | `BeginLogin` writes the options and a `Ceremony` | `navigator.credentials.get` | `ParseLogin` names the credential; `FinishLogin` checks the answer against the stored one |

The `Ceremony` is what the server remembers between the two: the challenge, which ceremony it is for, when it is over, the account a registration was begun for, and the credentials a sign-in was begun for (a hash of each). Keep it where the browser cannot change it, and spend it once.

## The relying party

One `Config` for the app, made at start:

```go
var passkeys = &passkey.Config{
	RPID:    "example.com",
	RPName:  "Example",
	Origins: []string{"https://app.example.com"},
	// the passkey is the only factor here: the person is verified, at
	// registration too, so that no passkey is made that could not sign in
	UserVerification: passkey.VerificationRequired,
}

func checkPasskeys() error { return passkeys.Usable() }
```

- **`RPID`** is the domain the passkeys belong to: the app's host or a parent of it, with no scheme and no port. A credential is bound to it for good. **Change it and every passkey of every account is lost**, so choose the registrable domain - `example.com`, not `app.example.com` - unless another app under it must not be able to use them.
- **`Origins`** is every origin the app is served from, as a browser writes it: scheme, host, and a port when it is not the default. They are compared exactly. In development, `RPID: "localhost"` and `Origins: []string{"http://localhost:3000"}`: browsers allow WebAuthn over http there and nowhere else.
- **`UserVerification`** is `passkey.VerificationPreferred` unless set. With `passkey.VerificationRequired`, an answer whose authenticator did not verify the person - only touched, no fingerprint and no PIN - is refused: set it when the passkey is the only factor, as on this page. Left at preferred, a passkey may be registered that only knows it was touched: good as a second step after a password, and refused at a sign-in with no username.
- **A sign-in with no username requires verification whatever this says.** `BeginLogin(nil)` asks for `"required"` and `FinishLogin` refuses an answer without it: the passkey is then all there is, and an authenticator that verifies nobody would be the account for whoever picked it up. `UsernamelessWithoutVerification: true` takes it anyway, for an app that has decided holding the device is enough.
- **`ResidentKey`** (`"preferred"`) asks the authenticator to keep the account, which is what lets somebody sign in without typing a username. **`Timeout`** (five minutes) is how long a ceremony may take. **`CrossOrigin`** takes an answer given inside a frame of another site's, which is refused otherwise.

`Usable` says what is wrong with the settings; the four functions call it too, and what it returns is not an `ErrInvalid`: it is the app's mistake, not the browser's.

## The tables

The schema is the app's, as [everywhere in borgo](database.md). A credential is a row, found by its id; an account may have several, one per device or one synced among them:

```sql
create table passkeys (
    id              bytea primary key,
    user_id         bigint not null references users (id) on delete cascade,
    public_key      bytea not null,
    alg             integer not null,
    sign_count      bigint not null default 0,
    transports      text not null default '',
    backup_eligible boolean not null,
    backed_up       boolean not null,
    created_at      timestamptz not null default now(),
    last_used_at    timestamptz
);

-- 16 random bytes made with the account: what an authenticator keeps in
-- place of the email, and hands back at a sign-in without a username
alter table users add column passkey_handle bytea unique;

-- a ceremony in progress, for the minutes it lasts
create table passkey_ceremonies (
    id      text primary key,
    data    text not null,
    expires timestamptz not null
);
```

The handle is `User.ID`: 1 to 64 bytes that name the account and say nothing about it. Not the email and not the row's number: an authenticator shows it to nobody, and hands it to anyone who holds the device.

## Where the ceremony is kept

A sign-in has no session yet, and [the session](auth-and-sessions.md#sessions) is one cookie that a ceremony should not overwrite, so these examples keep the ceremony in a row and its name in a cookie of its own. The name is the challenge: it is random, it is no secret - the browser is sent it anyway - and the cookie is what ties the ceremony to this browser.

```go
func keepCeremony(ctx context.Context, conn *sql.DB, w http.ResponseWriter, cer passkey.Ceremony) error {
	data, err := json.Marshal(cer)
	if err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, `insert into passkey_ceremonies (id, data, expires) values ($1, $2, $3)`,
		cer.Challenge, string(data), cer.Expires); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name: "passkey_ceremony", Value: cer.Challenge, Path: "/api/passkeys",
		Expires: cer.Expires, HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode,
	})
	return nil
}

// spent as it is read: a second answer to the same ceremony finds nothing
func takeCeremony(ctx context.Context, conn *sql.DB, w http.ResponseWriter, r *http.Request) (passkey.Ceremony, bool) {
	var cer passkey.Ceremony
	c, err := r.Cookie("passkey_ceremony")
	if err != nil {
		return cer, false
	}
	http.SetCookie(w, &http.Cookie{Name: "passkey_ceremony", Path: "/api/passkeys", MaxAge: -1, HttpOnly: true, Secure: true})
	var data string
	if err := conn.QueryRowContext(ctx, `delete from passkey_ceremonies where id = $1 returning data`, c.Value).Scan(&data); err != nil {
		return cer, false
	}
	return cer, json.Unmarshal([]byte(data), &cer) == nil
}
```

`Secure` keeps the cookie off http: drop it on `localhost`. Rows nobody came back for are swept by a [scheduled job](cron.md): `delete from passkey_ceremonies where expires < now()`.

An app with one instance and no wish for a table can keep ceremonies in a map under a mutex; one whose users are always signed in when they register can keep that ceremony in the session. What does not work is handing the ceremony to the browser unsigned, or accepting it twice.

## Registering a passkey

Somebody signed in adds a passkey to their account. Both routes need a session, and answer `401` without one:

```go
var conn *sql.DB

type who struct {
	ID int64 `json:"id"`
}

func storedPasskeys(ctx context.Context, userID int64) ([]passkey.Credential, error) {
	rows, err := conn.QueryContext(ctx, `select id, public_key, alg, sign_count, transports, backup_eligible, backed_up
	    from passkeys where user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []passkey.Credential
	for rows.Next() {
		var c passkey.Credential
		var transports string
		if err := rows.Scan(&c.ID, &c.PublicKey, &c.Alg, &c.SignCount, &transports, &c.BackupEligible, &c.BackedUp); err != nil {
			return nil, err
		}
		c.Transports = strings.Fields(transports)
		out = append(out, c)
	}
	return out, rows.Err()
}

//borgo:route POST /api/passkeys/register/begin
func beginPasskey(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[who](r)
	if !ok {
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
		return
	}
	var u passkey.User
	if err := conn.QueryRowContext(r.Context(), `select passkey_handle, email from users where id = $1`, me.ID).Scan(&u.ID, &u.Name); err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	// what the account already has: an authenticator that holds one of them
	// says so instead of making a second
	have, err := storedPasskeys(r.Context(), me.ID)
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	options, cer, err := passkeys.BeginRegistration(u, have)
	if err == nil {
		err = keepCeremony(r.Context(), conn, w, cer)
	}
	if err != nil {
		borgo.Log(r).Error("passkey begin", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	borgo.JSON(w, http.StatusOK, options)
}

//borgo:route POST /api/passkeys/register/finish
func finishPasskey(w http.ResponseWriter, r *http.Request) {
	me, ok := borgo.GetSession[who](r)
	if !ok {
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
		return
	}
	answer, err := borgo.Bind[json.RawMessage](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	cer, ok := takeCeremony(r.Context(), conn, w, r)
	if !ok {
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "start again"})
		return
	}
	// the ceremony was begun for one account, and is finished by the same
	// one: a ceremony begun as somebody else - before signing out and in, or
	// in another tab - must not add a passkey to this account
	var handle []byte
	if err := conn.QueryRowContext(r.Context(), `select passkey_handle from users where id = $1`, me.ID).Scan(&handle); err != nil || !bytes.Equal(cer.UserID, handle) {
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "start again"})
		return
	}
	cred, err := passkeys.FinishRegistration(cer, answer)
	if err != nil {
		// which check failed is for the log: the person is told only that it did
		borgo.Log(r).Warn("passkey refused", "err", err)
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "that passkey could not be added"})
		return
	}
	if _, err := conn.ExecContext(r.Context(), `insert into passkeys (id, user_id, public_key, alg, sign_count, transports, backup_eligible, backed_up)
	    values ($1, $2, $3, $4, $5, $6, $7, $8)`, cred.ID, me.ID, cred.PublicKey, cred.Alg, cred.SignCount,
		strings.Join(cred.Transports, " "), cred.BackupEligible, cred.BackedUp); err != nil {
		// the primary key refuses a credential somebody already registered
		borgo.Error(w, http.StatusConflict, map[string]string{"error": "that passkey is already registered"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
```

In the browser, the options go through `parseCreationOptionsFromJSON` and the credential comes back through `toJSON`: both are the platform's, and the JSON between them is exactly what this package writes and reads.

```ts no-check
import { apiFetch } from "borgo-framework";

export async function addPasskey() {
  const begun = await apiFetch("/api/passkeys/register/begin", { method: "POST" });
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(await begun.json());
  // throws NotAllowedError when the person cancels, InvalidStateError when
  // this authenticator already holds a passkey of the account
  const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential;
  const finished = await apiFetch("/api/passkeys/register/finish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credential.toJSON()),
  });
  return finished.ok;
}
```

What `FinishRegistration` checks before it returns a credential: the answer is to a registration (`webauthn.create`) and carries this ceremony's challenge, compared in constant time, before the ceremony's end; its origin is one of `Origins`, exactly, and not a frame of another site's; the authenticator answered for the hash of `RPID`; somebody was present, and verified when that is required; a credential backed up is one eligible for it; the credential's id is 1 to 1023 bytes and the one the answer names; its key is one of the two kinds below.

**An attestation is not checked.** The options ask for `"none"`, which is what a browser then sends; an authenticator that sends a statement anyway - `packed`, `apple`, `tpm` - has it stepped over, unread and unbelieved. So the `AAGUID` on the credential is the model the authenticator says it is, with nobody vouching for it: good for showing "iCloud Keychain" beside a passkey, and for nothing that matters.

## Signing in

No session yet, so the routes are open, and what protects them is the ceremony - and [a limit on both](#the-errors), `begin` included. With `BeginLogin(nil)` the options name no credential and the authenticator offers the accounts it holds for the site - a sign-in with no username, for which the person must be verified:

```go
//borgo:route POST /api/passkeys/login/begin
func beginPasskeyLogin(w http.ResponseWriter, r *http.Request) {
	options, cer, err := passkeys.BeginLogin(nil)
	if err == nil {
		err = keepCeremony(r.Context(), conn, w, cer)
	}
	if err != nil {
		borgo.Log(r).Error("passkey begin", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	borgo.JSON(w, http.StatusOK, options)
}

//borgo:route POST /api/passkeys/login/finish
func finishPasskeyLogin(w http.ResponseWriter, r *http.Request) {
	// one answer for every failure: which part was wrong is nobody's business
	refused := func(why string, err error) {
		borgo.Log(r).Warn("passkey sign-in refused", "why", why, "err", err)
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "that passkey did not sign you in"})
	}
	answer, err := borgo.Bind[json.RawMessage](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	cer, ok := takeCeremony(r.Context(), conn, w, r)
	if !ok {
		refused("no ceremony", nil)
		return
	}
	// which credential the answer names: nothing is believed yet
	id, _, err := passkey.ParseLogin(answer)
	if err != nil {
		refused("unreadable", err)
		return
	}
	stored := passkey.Credential{ID: id}
	var userID int64
	if err := conn.QueryRowContext(r.Context(), `select user_id, public_key, alg, sign_count, backup_eligible from passkeys where id = $1`, id).
		Scan(&userID, &stored.PublicKey, &stored.Alg, &stored.SignCount, &stored.BackupEligible); err != nil {
		refused("unknown credential", err)
		return
	}
	login, err := passkeys.FinishLogin(cer, stored, answer)
	if err != nil {
		refused("not proven", err)
		return
	}
	// the counter and the backup state, as they are now. The counter only
	// goes forward: of two sign-ins checked against the same stored count,
	// the second finds the row moved on and is refused, which is the check
	// FinishLogin made, made again where the two cannot both pass. A counter
	// of 0 is an authenticator that keeps none
	res, err := conn.ExecContext(r.Context(), `update passkeys set sign_count = $2, backed_up = $3, last_used_at = now()
	    where id = $1 and (sign_count < $2 or $2 = 0)`, id, login.SignCount, login.BackedUp)
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		refused("the counter moved on meanwhile", nil)
		return
	}
	if err := borgo.SetSession(w, who{ID: userID}, 7*24*time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
```

```ts no-check
import { apiFetch } from "borgo-framework";

export async function signInWithPasskey() {
  const begun = await apiFetch("/api/passkeys/login/begin", { method: "POST" });
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(await begun.json());
  const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential;
  const finished = await apiFetch("/api/passkeys/login/finish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credential.toJSON()),
  });
  if (finished.ok) location.assign("/");
}
```

What `FinishLogin` checks: the ceremony, the origin and the relying party as at a registration, for `webauthn.get`; that the answer names the stored credential it was handed, and - for a sign-in begun with a list of credentials - one of that list; that the person was verified, when the sign-in had no username or the app requires it; that the credential's eligibility for backup is what it was when it was made, which never changes on a real one; and the signature, with the stored key, over the authenticator's data and the hash of the client data exactly as they were sent - ECDSA over P-256 or RSA PKCS #1 v1.5, both with SHA-256.

**Whose credential it is, is the app's.** The package knows no accounts: the row says which user the credential belongs to, and the session is set to that user. When the sign-in was begun for one account - a passkey as the second step after a password, with `BeginLogin(theirCredentials)` - the `Ceremony` remembers those credentials and `FinishLogin` refuses any other, so another account's passkey does not pass the step; check that the row's `user_id` is that account all the same, since it costs one comparison and the row is what the session is made from. `login.UserHandle` is the `User.ID` the authenticator kept, for an app that would rather find the account by it; it is covered by no signature on its own, so the credential's row is what decides.

**After every sign-in, write back `SignCount` and `BackedUp`.** The first is the next sign-in's comparison; the second says whether losing this device loses the passkey. Write the count only forward - `where sign_count < $2 or $2 = 0` - and refuse the sign-in when no row changed: `FinishLogin` compared against the count the handler read, and two requests that read the same one would otherwise both pass.

### A counter that went back

An authenticator may count its signatures. When either the stored count or the new one is not zero and the new one is not greater, `FinishLogin` returns an error that is `passkey.ErrCloned` - and `ErrInvalid`, so that code which refuses every error refuses this too. The signature was good: the same private key is being used from two places, or the authenticator is broken. Refuse it and tell the account's owner. The `Login` is returned filled beside this one error, for an app that decides otherwise.

Synced passkeys - iCloud Keychain, Google Password Manager - keep no counter: it is 0 for good, and this check never speaks.

## The errors

| Error | What it is |
| --- | --- |
| `ErrInvalid` | Every refusal of what a browser sent. The text after it names the check, for the log. |
| `ErrChallenge` | No ceremony, one that is over, one of the other kind, or a challenge that is not its own. An `ErrInvalid` too. |
| `ErrUnsupported` | A key that is not ES256 on P-256 or RS256 of 2048 to 8192 bits. An `ErrInvalid` too. |
| `ErrCloned` | A good signature whose counter did not move on. An `ErrInvalid` too, and the one error that comes with a `Login`. |

An error that is none of them is the app's: settings `Usable` refuses, or a stored public key that cannot be read.

Answer every refused sign-in alike, as above. A refused answer costs the server a hash and at most one signature check, and every `begin` keeps a ceremony for whoever asked: [`borgo.Limit`](security.md#rate-limiting-a-route-borgolimit) on both sign-in routes - `login/begin` as much as `login/finish`, since it is the one a stranger can call without having anything - bounds what can be asked for. The registration routes are behind a session; a limit by user there costs nothing.

```go no-check
borgo.Handle("POST /api/passkeys/login/begin", borgo.Limit(20, time.Minute, nil)(beginPasskeyLogin))
borgo.Handle("POST /api/passkeys/login/finish", borgo.Limit(20, time.Minute, nil)(finishPasskeyLogin))
```

## CSRF

The four routes are `POST`s under `/api/`, so [borgo's check](security.md#api-routes) covers them like any other: `apiFetch` and the typed client send the token. The check arms on the `borgo_csrf` cookie and not on a session, so the two sign-in routes, called by somebody who has none yet, are covered as well. WebAuthn brings a defence of its own beside it: the browser writes the page's origin into what the authenticator signs, and an origin that is not in `Origins` is refused.

## What the authenticator is asked for

`BeginRegistration` offers two algorithms, in this order: **ES256** (ECDSA, P-256, SHA-256), which nearly every passkey is, and **RS256** (RSA PKCS #1 v1.5, SHA-256), for Windows Hello on hardware without the first. A key of any other kind is refused with `ErrUnsupported`, as is an RSA key under 2048 bits and a point that is not on the curve.

The public key is stored as PKIX DER in `Credential.PublicKey`, with `Credential.Alg` beside it: what `crypto/x509` reads, should anything else need it.

What an authenticator sends is CBOR, and the package reads it with a small reader of its own that takes only what an authenticator writes: integers, strings, arrays, maps, with the lengths they declare. A tag, a float, a length left open, a number written longer than it needs to be, a map with a key twice, nesting past eight levels, more than 1024 items: refused. Nothing is allocated for a length the input is too short to hold, and the whole answer is 64 KB at most. The reader and both `Finish` functions are fuzzed.

Base64 is base64url without padding, as `toJSON` writes it; padded, or in the standard alphabet, is refused.

## Testing it: passkey/passkeytest

`passkeytest.Authenticator` is a device and the browser in front of it, for tests: it makes real keys and signs real answers, so a test goes from the options your route sends to the session it sets.

```go no-check
auth := &passkeytest.Authenticator{Origin: "https://app.example.com", UserVerified: true}

options, cer, _ := passkeys.BeginRegistration(user, nil)
answer, _ := auth.Create(options) // navigator.credentials.create(...).toJSON()
cred, err := passkeys.FinishRegistration(cer, answer)

options, cer, _ = passkeys.BeginLogin(nil)
answer, _ = auth.Get(options) // navigator.credentials.get(...).toJSON()
login, err := passkeys.FinishLogin(cer, cred, answer)
```

`Before` changes what is about to be signed - the origin, the challenge, the flags, the counter - and `After` what was signed, for the tests of what your routes must refuse. It is experimental: it changes with what tests need.

## What it is not

- **No attestation.** No statement is verified, no chain of certificates is followed, and the FIDO Metadata Service is not read: the app cannot require a make of authenticator. That is what a consumer sign-in wants, and not what a bank's compliance rule does.
- **No Ed25519**, and no curve but P-256: `ErrUnsupported`. Neither is offered in the options, so no browser sends one.
- **No extensions.** None is asked for, and what an authenticator sends is stepped over: no `prf`, no `largeBlob`, no `credProps`.
- **No handlers and no table.** The routes and the schema above are the app's, as they are for [the queue's admin page](jobs.md#an-admin-page): where a ceremony is kept and what a user is differ too much between apps to guess.
- **No related origins**, and no origins that are not web ones: an Android app's `android:apk-key-hash:` origin is not one `Usable` takes.
- **No autofill code** beyond the snippets: `mediation: "conditional"` works with these options as they are, and the input and its `autocomplete="username webauthn"` are the page's.
- **Not account recovery.** Somebody who loses every device needs another way in - a second passkey, a password, a recovery code - and choosing it is the app's.

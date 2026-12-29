# Codes from an authenticator app

What this covers: the second step of a sign-in that a phone answers - the six digits an authenticator app shows, which change every thirty seconds - with enrolment, the check at sign-in, a code taken once, and recovery codes for a phone that is lost. It is package `github.com/LuigiDavideMicca/borgo/v2/totp`, new in 2.0, [provisional](api-stability.md): the standard library alone, RFC 6238 over RFC 4226. For the first step see [auth and sessions](auth-and-sessions.md); for a key in place of a code, a passkey.

The package keeps nothing. A person's secret, the step of the last code taken from them and the hashes of their recovery codes are columns of the app's own tables, and the routes are the app's too: what is here is the arithmetic, the checks around it, and the order to do things in.

## What the app keeps

Three things per person, beside the password:

```sql
alter table users add column totp_secret text;                    -- null until enrolled
alter table users add column totp_on     boolean not null default false;
alter table users add column totp_step   bigint not null default -1;

create table recovery_codes (
    user_id bigint not null references users (id) on delete cascade,
    hash    text not null,
    primary key (user_id, hash)
);
```

- **`totp_secret`** is what the phone and the app share. It is a password the server has to keep readable, which a hash cannot be: seal it with a key the app holds, if it can, so that a copy of the database is not a copy of every second step.
- **`totp_on`** turns the second step on, and only after the person has shown that their phone has the secret: see [enrolment](#enrolment).
- **`totp_step`** is the step of the last code taken. It starts at `-1`, below every step there is.

## Enrolment

Make a secret, show it, and turn the second step on when the person types a code made from it - not before, or somebody who closed the page before scanning is locked out of their account:

```go
// what the app keeps, as the columns above. PLACEHOLDERS for your queries
type member struct {
	ID       string
	Username string
	Secret   string
	On       bool
}

func currentMember(r *http.Request) (member, bool)                         { return member{}, false }
func halfSignedIn(r *http.Request) (member, bool)                          { return member{}, false }
func saveSecret(ctx context.Context, id, secret string) error              { return nil }
func turnOn(ctx context.Context, id string, recoveryHashes []string) error { return nil }

type enrolment struct {
	// for a QR code drawn in the page, and for a person who types it instead
	URI    string `json:"uri"`
	Secret string `json:"secret"`
}

//borgo:route POST /api/account/totp
func beginTOTP(w http.ResponseWriter, r *http.Request) {
	me, ok := currentMember(r)
	if !ok || me.On {
		borgo.Error(w, http.StatusConflict, map[string]string{"error": "already on"})
		return
	}
	secret, err := totp.NewSecret()
	if err == nil {
		err = saveSecret(r.Context(), me.ID, secret)
	}
	var uri string
	if err == nil {
		uri, err = totp.URI("Example", me.Username, secret, totp.Options{})
	}
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not start"})
		return
	}
	// the answer holds the secret: nothing keeps a copy
	w.Header().Set("Cache-Control", "no-store")
	borgo.JSON(w, http.StatusOK, enrolment{URI: uri, Secret: secret})
}
```

- **`totp.NewSecret()`** is twenty random bytes in base32, which is how it is stored and how every function here takes it.
- **`totp.URI(issuer, account, secret, options)`** is the `otpauth://totp/Issuer:account?secret=…` address an authenticator app enrols from, usually drawn as a QR code. The issuer is the app's name as the phone will list it; the account tells a person which of their accounts this is. Neither may be empty or hold a colon: `totp.ErrLabel`.
- **Draw the QR code yourself, in the page.** The address holds the secret: sent to somebody's QR code service, it is theirs. Show the secret as text too, for the person who cannot scan.
- **The same `Options` at enrolment and at sign-in.** The zero value - SHA-1, six digits, thirty seconds - is what every authenticator app does, and what some do whatever the address says. `SHA256`, `SHA512`, seven or eight digits and another period are there for the apps you have tried them with: an app that ignores the parameter shows SHA-1's codes, and every one is refused.

The person types the first code, and that turns it on. The code is checked by the same `Verifier` the sign-in uses, so it is taken once like any other, and cannot be used again to sign in:

```go
var codes = totp.Verifier{Store: steps{}}

type confirmation struct {
	Code string `json:"code"`
}

type recovery struct {
	// shown once, now, and never again
	Codes []string `json:"codes"`
}

//borgo:route POST /api/account/totp/confirm
func confirmTOTP(w http.ResponseWriter, r *http.Request) {
	me, ok := currentMember(r)
	body, err := borgo.Bind[confirmation](r)
	if !ok || err != nil || me.On || me.Secret == "" {
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "nothing to confirm"})
		return
	}
	if err := codes.Verify(r.Context(), me.ID, me.Secret, body.Code, time.Now()); err != nil {
		answerCode(w, r, err)
		return
	}
	shown, hashes, err := totp.NewRecoveryCodes(10)
	if err == nil {
		err = turnOn(r.Context(), me.ID, hashes)
	}
	if err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not turn it on"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	borgo.JSON(w, http.StatusOK, recovery{Codes: shown})
}

// one answer for a code that is wrong and one that was used: which of the
// two it was is for the log
func answerCode(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, totp.ErrInvalid), errors.Is(err, totp.ErrReplayed):
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "that code is not valid"})
	case errors.Is(err, totp.ErrUnavailable):
		w.Header().Set("Retry-After", "1")
		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable, retry in a moment"})
	default:
		borgo.Log(r).Error("totp", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not check the code"})
	}
}
```

Turning it off, or enrolling a new phone, asks for a code or the password again: a session left open on a shared machine should not be enough to take the second step away.

## A code taken once

A code is right for thirty seconds, and for the step before and the step after, so for a minute and a half in all. Without a memory, whoever read it over a shoulder, or off a phishing page that passed it on, signs in with it too. `Verifier` takes each code once: it writes the step the code belongs to through its `Store`, and refuses any code of that step or an earlier one from then on.

The store is one method, so that it can be one statement:

```go
// PLACEHOLDER: the app's database
var conn *sql.DB

type steps struct{}

func (steps) Advance(ctx context.Context, user string, step int64) (bool, error) {
	res, err := conn.ExecContext(ctx, `update users set totp_step = $2 where id = $1 and totp_step < $2`, user, step)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}
```

- **Compare and set, not read and then write.** Two requests carrying one code arrive together; with a `select` and then an `update`, both read the old step and both pass. The `where totp_step < $2` lets the database decide, and one of them changes no row.
- **`user` is the row's id**, the one the secret was read from - never a name a visitor typed that nothing checked.
- **A store that fails refuses the code**, with `totp.ErrUnavailable` wrapping its error, and so does a `Verifier` with no store at all. A code nobody could mark as taken is not taken.
- **`totp.NewMemoryStore()`** is a store in the process's memory, for tests and for an app that is one process. A restart forgets it, and with it the last thirty seconds; [more than one instance](more-than-one-instance.md) cannot share it.
- **One code, one sign-in.** A person who signs in twice within thirty seconds waits for the next code the second time. That is the rule working.

`Verify` answers `nil` for a pass and nothing else. Its errors: `ErrInvalid` for a code that is wrong, out of its window, or not six digits; `ErrReplayed` for a right one that was taken already; `ErrUnavailable` for the store; `ErrSecret` and `ErrOptions` for what is the app's to fix. A person is told the same for the first two.

**The window.** `Options.Skew` is how many steps either side of now are still taken: `1` when unset, for a phone whose clock is off and a person who types slowly; at most `totp.MaxSkew`, two; `-1` for the step of now alone. Each step more is one more code that is right at any moment. The server's own clock has to be right: one that is a minute off refuses everybody.

## At sign-in

The password is the first step and proves half. The session - the cookie that says who somebody is - is set after the code, never between the two: a session set after the password and "upgraded" later is a sign-in with one step for every route that forgets to ask which kind it is.

So after the password the app keeps *who is half signed in* its own way - a short signed cookie, a row with a random id, ten minutes at most - and sends the browser to the page that asks for the code. With [`borgo.Auth`](auth-and-sessions.md#borgoauth-login-logout-register) that means a login handler of the app's own in front of the code step, for the members who have one; with a provider, it is what [`oidc.Flow.Then`](auth-and-sessions.md#a-second-step-of-the-apps-own) is for: `Then` holds the sign-in, and the handler below ends with `Finish` in place of `SetSession`.

```go
type codeForm struct {
	Code string `json:"code"`
}

// shared by every instance in production: limitpg.New(db)
var codeLimits borgo.LimitStore = borgo.NewMemoryLimitStore()

// PLACEHOLDER: one letter a day to the account's address, through package
// mail with the day in the key so that it is one - "somebody who knows your
// password is guessing codes: change it"
func warnOwner(ctx context.Context, userID string) {}

//borgo:route POST /api/login/code
func loginCode(w http.ResponseWriter, r *http.Request) {
	// who passed the first step, from the app's own record of it
	half, ok := halfSignedIn(r)
	body, err := borgo.Bind[codeForm](r)
	if !ok || err != nil {
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "sign in again"})
		return
	}
	// five tries in five minutes for one account, wherever they come from
	wait, err := codeLimits.Take(r.Context(), "totp:"+half.ID, 5, 5*time.Minute)
	if err != nil {
		w.Header().Set("Retry-After", "1")
		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable, retry in a moment"})
		return
	}
	if wait > 0 {
		w.Header().Set("Retry-After", fmt.Sprint(int(wait.Seconds())+1))
		borgo.Error(w, http.StatusTooManyRequests, map[string]string{"error": "too many tries, retry later"})
		return
	}
	// and twenty in a day. Whoever is here has the password already, and the
	// first limit alone is patient guessing: past twenty the step is closed
	// for the account until tomorrow, and its owner is told why
	day, err := codeLimits.Take(r.Context(), "totp-day:"+half.ID, 20, 24*time.Hour)
	if err != nil {
		w.Header().Set("Retry-After", "1")
		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable, retry in a moment"})
		return
	}
	if day > 0 {
		warnOwner(r.Context(), half.ID)
		w.Header().Set("Retry-After", fmt.Sprint(int(day.Seconds())+1))
		borgo.Error(w, http.StatusTooManyRequests, map[string]string{"error": "too many tries today: use a recovery code, or try tomorrow"})
		return
	}
	if err := codes.Verify(r.Context(), half.ID, half.Secret, body.Code, time.Now()); err != nil {
		answerCode(w, r, err)
		return
	}
	// both steps passed: now, and only now, the session
	if err := borgo.SetSession(w, map[string]string{"username": half.Username}, 7*24*time.Hour); err != nil {
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "could not sign in"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
```

**Count the tries.** Six digits are a million codes, and three of them are right at any moment: unlimited, a script finds one in minutes. The package does not count, because the count belongs in the store every instance shares: [`borgo.LimitStore`](security.md#a-count-every-instance-shares-borgolimitwith), by account as above - not by address alone, which an attacker has many of. [`borgo.LimitWith`](security.md#a-count-every-instance-shares-borgolimitwith) around the route, keyed by the half sign-in, does the same with the `429` written for you. A limit that cannot be counted refuses, as everywhere in borgo. And end the half sign-in after a few wrong codes, so that the password has to be typed again.

**A short window is not enough: cap the day, and say so.** Five tries in five minutes reads as strict and is 1,440 tries a day, 43,200 a month, each with three right codes in a million: about one chance in eight of getting in within a month, for somebody who has the password and a script with patience - which is exactly who reaches this step. The second limit above is what closes it: twenty tries a day is 600 a month and under one chance in five hundred. When it is reached the account's second step is closed until the next day, recovery codes aside, and the owner gets a letter: a code step under that many wrong tries means the password is known to somebody else, and the person who can fix that is the one who is not being asked. The lockout is by account, so somebody who knows a password can keep its owner from signing in with a code for as long as they keep trying: the letter is what ends that, and the recovery codes are the way in meanwhile.

## Recovery codes

A phone is lost, reset, or left at home. `totp.NewRecoveryCodes(n)` makes `n` codes - ten for `0` - for the person to keep somewhere that is not the phone, each good once in place of a code:

- **`codes`** is what the person is shown, once, at enrolment: `abcd-efgh-ijkl-mnop`, sixteen letters and digits. They are read back in capitals or not, with spaces or hyphens or neither.
- **`hashes`** is what the app stores, and all it stores: one SHA-256 of each. A code is 80 random bits, which nobody guesses at any speed; the slow hash a password needs, because people choose passwords, would buy nothing here.

```go
// one statement that says whether it deleted: two requests with one code
// do not both pass
func spendRecovery(ctx context.Context, userID, typed string) (bool, error) {
	hash := totp.HashRecoveryCode(typed)
	if hash == "" {
		return false, nil
	}
	res, err := conn.ExecContext(ctx, `delete from recovery_codes where user_id = $1 and hash = $2`, userID, hash)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}
```

- **Single use is the delete.** The package has nothing to delete from: a code is good once because its hash is gone before the person is signed in, by a statement that says whether a row went.
- **`totp.UseRecoveryCode(typed, hashes)`** is the other way to ask, for an app that keeps the hashes in one column and has them in hand: the index of the hash that is the typed code's, or `-1` and `false`, every hash compared in constant time. Delete that one, with the same care.
- **The same limit as the codes**, on the same key: a recovery code is tried at the door the code is tried at.
- **Say how many are left**, and offer new ones: `NewRecoveryCodes` again, the new hashes stored over the old. Tell the person by mail when one is used.

## Testing it

`totp.Code(secret, at, options)` is what the phone would show at a moment, and every function takes the time as an argument, so a test needs no phone and no sleep:

```go no-check
secret, _ := totp.NewSecret()
v := totp.Verifier{Store: totp.NewMemoryStore()}
now := time.Date(2027, 1, 4, 9, 0, 0, 0, time.UTC)
code, _ := totp.Code(secret, now, totp.Options{})

err := v.Verify(ctx, "ada", secret, code, now)  // nil
err = v.Verify(ctx, "ada", secret, code, now)   // totp.ErrReplayed
```

`totp.Match(secret, code, now, options)` is the check without the memory: the step the code belongs to, or `ErrInvalid`. `Verifier` is built on it.

borgo's own tests hold the vectors of both RFCs, for all three algorithms, and fuzz what reads a secret, a code, a recovery code and the address.

## What it is not

- **Not a sign-in.** It has no handlers, sets no session and keeps no table: the half sign-in between the two steps, the routes and the pages are the app's, in the order [above](#at-sign-in).
- **Not a rate limiter.** Without [a count of the tries](security.md#rate-limiting-a-route-borgolimit), six digits are no second step at all.
- **Not proof against a phishing page that passes the code on at once.** A code taken once stops the second use, not the first. What stops the first is a key bound to the site's own address: a passkey.
- **Not codes by SMS or by mail**, which are a different thing with the same six digits: a secret sent over a channel, where this one never travels after enrolment.
- **Not HOTP**, the counter without the clock, though it is what the codes are made of.
- **Not a QR code.** `URI` is the text; drawing it is a few lines of the page's own, or a library's - on your server or in the browser, and nowhere else.

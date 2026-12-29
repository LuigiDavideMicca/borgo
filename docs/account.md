# Password reset and confirming an address

What this covers: the two letters an account needs - the one that lets somebody who forgot a password set a new one, and the one that confirms an address is theirs - with tokens that are random, hashed at rest, good once and for a limited time, an answer that says nothing about who has an account, limits on who may ask and how often, and a new session after a reset. It is package `github.com/LuigiDavideMicca/borgo/v2/account`, new in 2.0, [provisional](api-stability.md), over [package `mail`](mail.md) and borgo's [sessions](auth-and-sessions.md#sessions).

The package keeps nothing of its own. The accounts, their addresses and their passwords are the app's; so is the one small table the links are kept in.

## The links

A link carries a token: 32 random bytes, 43 characters. What is stored is its SHA-256, so a copy of the table opens no account, and the token is in the letter and nowhere else. A link is `account.Store`'s to keep:

```sql
create table account_tokens (
    hash       text primary key,
    purpose    text not null,
    account    text not null,
    email      text not null,
    expires_at timestamptz not null,
    unique (purpose, account)
);
```

```go
type tokenStore struct{ db *sql.DB }

// in place of any other of the same purpose and account: asking again ends
// the link asked for before
func (s tokenStore) Put(ctx context.Context, t account.Token) error {
	_, err := s.db.ExecContext(ctx, `insert into account_tokens (hash, purpose, account, email, expires_at)
		values ($1, $2, $3, $4, $5)
		on conflict (purpose, account) do update set hash = excluded.hash, email = excluded.email, expires_at = excluded.expires_at`,
		t.Hash, t.Purpose, t.Account, t.Email, t.Expires)
	return err
}

// one statement: of two requests with one link, one takes it
func (s tokenStore) Take(ctx context.Context, purpose, hash string) (account.Token, bool, error) {
	t := account.Token{Purpose: purpose, Hash: hash}
	err := s.db.QueryRowContext(ctx, `delete from account_tokens where purpose = $1 and hash = $2 and expires_at > now()
		returning account, email, expires_at`, purpose, hash).Scan(&t.Account, &t.Email, &t.Expires)
	if errors.Is(err, sql.ErrNoRows) {
		return account.Token{}, false, nil
	}
	return t, err == nil, err
}

// every link of the account's, for this purpose: none is not an error
func (s tokenStore) Revoke(ctx context.Context, purpose, accountID string) error {
	_, err := s.db.ExecContext(ctx, `delete from account_tokens where purpose = $1 and account = $2`, purpose, accountID)
	return err
}
```

- **`Put` replaces.** One link per purpose and account: the second letter ends the first one's link.
- **`Take` deletes and returns, in one statement.** That is what makes a link work once, under any number of requests at once. The package checks the time and the purpose again on what the store returns.
- **`Revoke` deletes the account's links of one purpose.** It is what [ends a link](#ending-a-link-revoke) when the account changes some other way.
- **A link made for one thing does nothing for the other.** The purposes are `reset` and `confirm`.
- **Rows past their time** are deleted when their account asks again; a [scheduled job](cron.md) that deletes `where expires_at < now()` sweeps the rest.

`account.NewMemoryStore()` is a `Store` in the process's memory: for tests, and for one instance that can lose its links at a restart.

## A password reset

```go
// the app's own pieces: PLACEHOLDERS
func findAccount(ctx context.Context, email string) (id, address string, found bool, err error) {
	return "", "", false, nil
}
func storePasswordAndEndSessions(ctx context.Context, id, hash string) error { return nil }

func mountReset(conn *sql.DB, mailer mail.Mailer) error {
	reset := &account.Reset{
		Mailer:      mailer,
		Store:       tokenStore{conn},
		URL:         "https://app.example/reset-password",
		Lookup:      findAccount,
		SetPassword: storePasswordAndEndSessions,
	}
	if err := reset.Usable(); err != nil {
		return err
	}
	borgo.Handle("POST /api/password/forgot", reset.RequestHandler)
	borgo.Handle("POST /api/password/reset", reset.CompleteHandler)
	return nil
}
```

Two handlers, and a page of yours between them: the letter's link opens `URL` with `?token=…`, the page asks for the new password and posts both to `CompleteHandler`.

| Handler | Asks | Answers |
| --- | --- | --- |
| `RequestHandler` | `POST {"email"}` | `202 {"ok":true}`, whatever the address; `400` for a body that is not that; `429` with `Retry-After` for a client that asked ten times in a quarter of an hour |
| `CompleteHandler` | `POST {"token","password"}` | `204`; `400 {"error":"invalid_token"}`; `422 {"error":"invalid","fields":{"password":"…"}}`; `429`; `500` when the password could not be stored |

Both answer `405` to anything but a `POST`, and `503` with `Retry-After` when the limits' store fails or, for `CompleteHandler`, the hashing is saturated. As routes of the app they are under its [CSRF check](auth-and-sessions.md#csrf-protection-for-actions-and-api-calls).

### Nothing is said about who has an account

- **The answer is the same** - status, body, headers - for an address with an account, one without, and something that is not an address.
- **So is the time it takes.** `RequestHandler` answers first and does the work after: the lookup, the row, the letter. How long the mail server took is no part of the answer. What fails after it is logged, with the request's id and without the address: the error goes through [`jobs.Scrub`](jobs.md), since a mail server's refusal names the mailbox it refused.
- **The letter goes to the address on record, never to the one typed.** `Lookup` returns it. Two spellings a database takes for equal - by case, by a collation - are not always one mailbox, and the link must not go to whoever found the other spelling.
- **`reset.Request(ctx, email)`** is the same work as a function, for a handler of your own. It takes as long as the letter takes: answer first, as `RequestHandler` does, or the timing tells.

### Limits

Counted in `Limits` - a [`borgo.LimitStore`](security.md#a-count-every-instance-shares-borgolimitwith), `limitpg`'s for instances that share one - or in the process's memory when it is nil:

- **A client asks ten times in a quarter of an hour**, then `429`. A client is what [`borgo.ByClient`](security.md#rate-limiting-a-route-borgolimit) says it is, as for every limit of borgo's: an IPv4 address, or an IPv6 /64 - one customer line, whichever of its addresses each request comes from.
- **One address is written to three times an hour, whoever asks**, silently: the fourth request is answered like the first and sends nothing. A form anybody can fill is not a way to fill somebody's inbox. The address is counted by a hash of it: the limits' store is not a list of who was asked about.
- **So is one account, however its address is spelled.** The count above is of what was typed, and a database may find one account under many spellings - by case, by a `+tag` it ignores. After `Lookup` the letter is counted against the account's id too: three an hour, all spellings together.
- **A client tries ten links in a quarter of an hour.** Guessing a token is not a matter of tries - there are 2^256 - but each try costs a password hash, and those are [bounded](auth-and-sessions.md#password-hashing) for sign-ins too. What has not the shape of a token is refused before anything is hashed.
- **In memory, the count of letters is never full for a new address.** It holds fifty thousand addresses and accounts; past that the oldest count is let go to make room, so no number of requests for other addresses stops the letter of somebody who needs one. What that gives away is the oldest address's count, at the price of fifty thousand requests that each count against the client that sent them. In a `Limits` store of your own there is no such end: that is the table's to bound.
- **A store that fails lets nobody through**: `503`, as `borgo.LimitWith`.

### Setting the password

`CompleteHandler` checks the password against `Policy` first - eight characters at least unless you say otherwise - and a password it refuses does not spend the link. A token that has not the shape of one is refused before that, at no cost. Then it hashes, with the app's hasher and in one of the [slots](auth-and-sessions.md#password-hashing) sign-ins hash in, before it looks at the link: a link that does nothing costs what a good one costs. The slot is held for the hashing alone. Then the link is taken, and `SetPassword` is called - the two on a context that does not end with the request, with thirty seconds: a browser that goes away between them does not leave a link spent and a password unchanged. A request that was over before the link was looked at spends nothing.

**`SetPassword` stores the hash and ends every session the account has.** The second half is the point of many a reset - somebody else knows the password - and it is yours because the sessions are: with borgo's signed cookies it is [a cutoff](auth-and-sessions.md#revoking-sessions) written beside the hash, in the same transaction, and compared in `CheckSession`:

```go no-check
func storePasswordAndEndSessions(ctx context.Context, id, hash string) error {
	_, err := conn.ExecContext(ctx,
		`update users set password_hash = $2, sessions_valid_from = now() where id = $1`, id, hash)
	return err
}
```

**Then the browser's own session is replaced.** Whatever session the request carried is not kept - it may be another account's, or this one's from before. With `SignIn` set, which says what the account's session holds as `Auth.Principal` does, the answer carries a new session, issued after the cutoff; without it the cookie is cleared and the person signs in with the new password. If `SetPassword` fails the answer is `500`, nothing is signed in, and the link is spent: the person asks for another.

**A session made by a reset was made with one thing: a link read in a mailbox.** For an account that signs in with a second step - [a code](totp.md), [a passkey](passkey.md) - `SignIn` would be a way past that step for whoever reads the mail. Leave `SignIn` nil in such an app, or set `SecondFactor`, which says whether an account has one: when it says yes, or cannot say, the password is set and no session is made - the person signs in the usual way, second step included.

### Ending a link: Revoke

A reset link in an inbox is a key, and it must not fit after the lock was changed for a reason. The package ends links itself where it can see the change:

- **A reset that went through** ends every other reset link of the account.
- **An address confirmed** by `Verify` ends the account's reset link, when the two share a `Store`: it went to the address before.
- **Asking again** replaces the link asked for before.

What it cannot see is the app's to say. Call `reset.Revoke(ctx, id)` wherever the app changes what a link would open: a password changed from a settings page, an address changed, an account closed or suspended. `verify.Revoke(ctx, id)` does the same for a confirmation link.

```go no-check
func changePassword(ctx context.Context, id, hash string) error {
	if err := storePasswordAndEndSessions(ctx, id, hash); err != nil {
		return err
	}
	return reset.Revoke(ctx, id)
}
```

### The letter

A short one in English unless `Letter` writes yours: it is given the address and the link, and returns a `mail.Message`. The sender is the transport's `From`.

A reset letter is a key to the account until it is used. Sent through [`mail.Queue`](mail.md#after-the-request-mailqueue) it waits in the `borgo_jobs` table, link and all: set the queue's `Seal` and `Open` first. **Through a queue without them the package sends nothing**: `Usable` says so at boot, and so does every send. `AllowPlaintextQueue: true`, on `Reset` and on `Verify`, is the way to say that whoever can read that table - or a backup of it - may read the links; nothing else turns the refusal off. The page at `URL` should send the token nowhere but to `CompleteHandler`: no analytics script on it, no link away from it before the form is sent. borgo's default `Referrer-Policy` already keeps the query string from other sites.

## Confirming an address

```go
func markConfirmed(ctx context.Context, id, email string) error { return nil } // a PLACEHOLDER
func whoIsSignedIn(r *http.Request) (id, email string, ok bool) { return "", "", false }

func mountVerify(conn *sql.DB, mailer mail.Mailer) (*account.Verify, error) {
	verify := &account.Verify{
		Mailer:    mailer,
		Store:     tokenStore{conn},
		URL:       "https://app.example/confirm",
		Confirmed: markConfirmed,
		Who:       whoIsSignedIn,
	}
	if err := verify.Usable(); err != nil {
		return nil, err
	}
	borgo.Handle("POST /api/email/confirm", verify.ConfirmHandler)
	borgo.Handle("POST /api/email/resend", verify.ResendHandler)
	return verify, nil
}
```

- **`verify.Send(ctx, id, email)`** sends the letter: call it after a sign-up - from the register function of [`borgo.Signup`](auth-and-sessions.md#a-signup-form-of-your-own-shape-borgosignup), say - and after a change of address. The app knows the account, so nothing is hidden: an error says the letter did not go, and `mail.ErrInvalid` that the address cannot be written to. A link sent before for the account stops working.
- **`ConfirmHandler`** takes `POST {"token"}` from the page the link opens: `204`, or `400 {"error":"invalid_token"}`. A `POST` and not the link itself: a mail program that opens every link of a letter to look at it would spend the link before its reader does.
- **`Confirmed(ctx, id, email)`** is given the address the link was sent to. Compare it with the account's address now: an account whose address changed since is not confirmed by an old letter.
- **`ResendHandler`** sends it again to whoever `Who` says is signed in: `202`, `401` when nobody is, `429` after three in an hour for one account, `404` without a `Who`.
- A link works for a day (`TTL`), and once.

What an unconfirmed account may do is the app's rule: nothing here refuses a sign-in.

## Testing it

With [`mailtest.Recorder`](mail.md#in-a-test-mailtestrecorder) as the `Mailer` and `account.NewMemoryStore()` as the `Store`, a test asks for a reset, reads the link out of the letter with `mailtest.Links`, and posts its token - the whole flow, with no mail server and no database. `reset.Wait()` returns when the letters `RequestHandler` answered for are sent: call it before reading the recorder.

## What it is not

- **Not a user table.** No schema of accounts, no "change my address" flow, no admin screens.
- **Not a rule about unconfirmed accounts**, and not a captcha: a sign-up form that sends a letter to any address typed into it is limited by what you put in front of it - [`borgo.Limit`](security.md#rate-limiting-a-route-borgolimit) at least.
- **No reset by SMS, no security questions.**
- **No second factor.** A reset here sets a password; if the account has [codes from an authenticator](totp.md) or a [passkey](passkey.md), whether a reset may bypass them is the app's decision, and the safe one is that it may not.
- **The letters are in English** unless `Letter` writes them.

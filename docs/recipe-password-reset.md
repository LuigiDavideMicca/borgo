# Password reset by mail

Since 2.0 this is [package `account`](account.md), with the letters sent by [package `mail`](mail.md): use those. What follows is the same reset built by hand from the core alone - the hashing, the form validation and the limiter - for an app that wants no package for it, or wants to see what one does. The parts that are yours: a table of reset requests, and a way to send a message.

Three rules make a reset safe, and the code below keeps each:

- **The token is stored hashed.** A copy of the table must not open any account, so the table holds the SHA-256 of the token and the mail holds the token.
- **A token works once**, and stops working after half an hour.
- **Asking for a reset says nothing about who has an account.** The answer is the same for a username nobody has.

```go
// ResetStore is a table of yours, one row per request: the digest of a
// token, whose it is, and when it stops working.
type ResetStore interface {
	// Issue mints a token, stores its SHA-256, and returns the token.
	// "" and no error for a username nobody has.
	Issue(ctx context.Context, username string, expires time.Time) (token string, err error)
	// Redeem deletes the row a token names and reports whose it was: false
	// for a token it does not hold, or one past its time.
	Redeem(ctx context.Context, token string, now time.Time) (username string, ok bool, err error)
	SetPassword(ctx context.Context, username, hash string) error
}

var resets ResetStore

// sendResetMail is a PLACEHOLDER. borgo sends no mail: call your provider here.
func sendResetMail(ctx context.Context, username, link string) error { return nil }

type ResetRequest struct {
	Username string `json:"username"`
}

func requestReset(w http.ResponseWriter, r *http.Request) {
	body, err := borgo.Bind[ResetRequest](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	token, err := resets.Issue(r.Context(), body.Username, time.Now().Add(30*time.Minute))
	if err != nil {
		borgo.Log(r).Error("reset: issue", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
		return
	}
	if token != "" {
		// your own address, never the request's Host header
		link := "https://app.example.com/reset?token=" + token
		if err := sendResetMail(r.Context(), body.Username, link); err != nil {
			borgo.Log(r).Error("reset: mail", "err", err)
		}
	}
	// the same answer whether or not the username exists
	w.WriteHeader(http.StatusAccepted)
}

type ResetForm struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

func (f ResetForm) Validate() error {
	bad := borgo.Invalid{}
	if f.Token == "" {
		bad["token"] = "the link is incomplete"
	}
	if len(f.Password) < 12 {
		bad["password"] = "at least 12 characters"
	}
	return bad.OrNil()
}

func completeReset(w http.ResponseWriter, r *http.Request) {
	form, err := borgo.BindValid[ResetForm](r)
	if err != nil {
		borgo.BindError(w, err)
		return
	}
	// hashed before the token is spent, in one of the slots sign-in uses: a
	// request shed with 503 has not used up its link
	var hash string
	var hashErr error
	if !borgo.WithHashSlot(w, r, func() { hash, hashErr = borgo.DefaultHasher().Hash(form.Password) }) {
		return
	}
	if hashErr != nil {
		borgo.Log(r).Error("reset: hash", "err", hashErr)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
		return
	}
	username, ok, err := resets.Redeem(r.Context(), form.Token, time.Now())
	if err == nil && ok {
		err = resets.SetPassword(r.Context(), username, hash)
	}
	switch {
	case err != nil:
		borgo.Log(r).Error("reset: complete", "err", err)
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "try again in a moment"})
	case !ok:
		// 422 {error, fields}, the shape the form already reads
		borgo.BindError(w, borgo.Invalid{"token": "this link has expired or was already used"})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func init() {
	// three requests an hour from one client: each one is a mail somebody receives
	borgo.Handle("POST /api/password-reset", borgo.Limit(3, time.Hour, nil)(requestReset))
	borgo.Handle("POST /api/password-reset/complete", borgo.Limit(10, time.Hour, nil)(completeReset))
}
```

The store's two operations are where the first two rules live. They are yours and are not compiled here; the shape is:

```go no-check
// crypto/rand, crypto/sha256, encoding/base64, encoding/hex
func newToken() (token, digest string, err error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	token = base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	return token, hex.EncodeToString(sum[:]), nil
}

// Redeem is one statement, so two requests with one token cannot both win:
//
//	delete from password_resets where digest = $1 and expires > $2 returning username
```

- **`Redeem` and `SetPassword` belong in one transaction** where the store has them: as written, a password that fails to save has still spent the link.
- **A token is 32 random bytes, so SHA-256 is enough.** A password needs a slow hash because it can be guessed; a random token cannot, and a plain digest lets the row be found by it.
- **A reset should end the sessions that came before it.** Record the moment in the cutoff your [`CheckSession`](auth-and-sessions.md#revoking-sessions) reads, as "log out everywhere" does: whoever knew the old password is otherwise still signed in.
- **The mail is sent on the request here**, which makes a request for a real account slower than one for nobody, and that difference can be measured. Hand the send to a [job](jobs.md) once the reset matters to somebody: enqueued with the request's row, it is retried when the mail provider is down, and the answer takes the same time either way.
- **Both routes are wrapped in `borgo.Limit`**, so borgogen leaves their types `unknown` and warns: [why](security.md#rate-limiting-a-route-borgolimit). The limit counts per instance.
- **The page that opens the link** reads `token` from its URL in a loader and posts it back with the new password; `error.fields()` on the `ApiError` holds what `Validate` or the expired link said.

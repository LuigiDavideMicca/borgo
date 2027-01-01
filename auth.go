package borgo

import (
	"context"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// PasswordHasher hashes and verifies passwords. The default is PBKDF2-SHA256
// from the standard library (OWASP parameters), chosen so the runtime keeps
// zero dependencies; swap in argon2id via this interface if your threat model
// asks for it.
type PasswordHasher interface {
	Hash(password string) (string, error)
	Verify(password, hash string) bool
}

// Rehasher is what a PasswordHasher may also be: one that can tell a hash it
// would no longer produce - fewer rounds than today's, another algorithm -
// from a current one. With it and Auth.Rehash, a user's hash is replaced the
// next time they sign in, which is the only moment the password is known.
// The default hasher is one: a hash with fewer iterations than it uses now
// needs it.
type Rehasher interface {
	NeedsRehash(hash string) bool
}

// NeedsRehash reports a pbkdf2 hash made with fewer iterations than this
// build makes them with. What is not a pbkdf2 hash at all is not this
// hasher's to judge.
func (pbkdf2Hasher) NeedsRehash(hash string) bool {
	parts := strings.Split(hash, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	iterations, err := strconv.Atoi(parts[1])
	return err == nil && iterations < pbkdf2Iterations
}

const (
	pbkdf2Iterations = 600_000
	pbkdf2SaltLen    = 16
	pbkdf2KeyLen     = 32
	// Verify derives with the parameters the stored hash asks for, so a row
	// carrying a 32 KB key costs 106 s of cpu per attempt here (x1140 a real
	// verify) while holding one of the few hash slots, and an iteration count
	// with enough digits never returns at all. Nothing borgo writes comes
	// near these bounds; past them the stored hash is junk, not a credential.
	pbkdf2MaxIterations = 10_000_000
	pbkdf2MinKeyLen     = 16
	pbkdf2MaxKeyLen     = 64
)

type pbkdf2Hasher struct{}

// DefaultHasher returns the PBKDF2-SHA256 hasher used when Auth.Hasher is nil.
// Hashes embed their parameters ("pbkdf2$<iterations>$<salt>$<key>"), so
// stored passwords keep verifying if the defaults change.
//
// It is a function and not a package variable on purpose: a variable of
// interface type can be reassigned by any code in the process, silently
// changing password hashing for every Auth that did not set its own Hasher.
// The value is stateless, so each call returns an equivalent hasher. To use a
// different algorithm, set Auth.Hasher on the Auth you own.
func DefaultHasher() PasswordHasher { return pbkdf2Hasher{} }

func (pbkdf2Hasher) Hash(password string) (string, error) {
	salt := make([]byte, pbkdf2SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, pbkdf2Iterations, pbkdf2KeyLen)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	return fmt.Sprintf("pbkdf2$%d$%s$%s", pbkdf2Iterations, enc.EncodeToString(salt), enc.EncodeToString(key)), nil
}

func (pbkdf2Hasher) Verify(password, hash string) bool {
	parts := strings.Split(hash, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	iterations, err := strconv.Atoi(parts[1])
	if err != nil || iterations < 1 || iterations > pbkdf2MaxIterations {
		return false
	}
	enc := base64.RawURLEncoding
	salt, err := enc.DecodeString(parts[2])
	if err != nil {
		return false
	}
	want, err := enc.DecodeString(parts[3])
	// the key length drives the cost, and a truncated key is not a credential
	if err != nil || len(want) < pbkdf2MinKeyLen || len(want) > pbkdf2MaxKeyLen {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, iterations, len(want))
	if err != nil {
		return false
	}
	return hmac.Equal(got, want)
}

// ErrUserExists signals from Auth.Register that the username is taken; the
// RegisterHandler answers it with 409 instead of 500.
var ErrUserExists = errors.New("user already exists")

// Credentials is the JSON body the login and register handlers decode.
type Credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (c Credentials) signupCredentials() Credentials { return c }

// SignupForm is the body a Signup handler decodes: a struct that embeds
// Credentials by value, so the username and the password are where the
// framework looks for them and the rest of the form is the app's. The method
// is unexported on purpose - embedding borgo.Credentials is the way in, and
// a form that spells its own password field would leave the framework
// hashing nothing. The compiler admits a little more than that (a pointer,
// an interface, an embedded *Credentials); Signup refuses those by name
// where it is built, since a nil among them is a panic per request.
type SignupForm interface{ signupCredentials() Credentials }

var credentialsType = reflect.TypeFor[Credentials]()

// embedsCredentialsByValue reports whether t is Credentials or a struct that
// embeds it by value, at any depth of value embedding
func embedsCredentialsByValue(t reflect.Type) bool {
	if t == credentialsType {
		return true
	}
	if t.Kind() != reflect.Struct {
		return false
	}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		// a pointer or an interface embedded is refused by the recursion
		if f.Anonymous && embedsCredentialsByValue(f.Type) {
			return true
		}
	}
	return false
}

// Auth wires an app-supplied user provider to ready-made login, logout and
// register handlers over the signed-cookie session. Mechanics, not policy:
// borgo imposes no database and no user schema - Lookup and Register are
// yours, the session stores whatever principal you choose.
type Auth[U any] struct {
	// Lookup returns the user and its stored password hash for a username.
	// Any error is answered as invalid credentials, so a missing user is
	// indistinguishable from a wrong password.
	Lookup func(ctx context.Context, username string) (U, string, error)
	// Register creates a user from a username and an already-hashed password.
	// Optional: without it RegisterHandler answers 404. Return ErrUserExists
	// for a taken username.
	Register func(ctx context.Context, username, hash string) (U, error)
	// Principal maps the user to what the session stores. Optional: the
	// default stores the user itself. Keep it minimal - it rides in a cookie.
	Principal func(u U) any
	// MaxAge is the session lifetime, default 7 days.
	MaxAge time.Duration
	// Hasher verifies (and, on register, creates) password hashes.
	// Default: DefaultHasher().
	Hasher PasswordHasher
	// Rehash stores a new hash for a user whose stored one the Hasher says
	// is out of date - see Rehasher. Optional: without it old hashes keep
	// verifying and are never replaced. Called after a sign-in succeeded,
	// with the password just verified hashed afresh; an error is logged and
	// the sign-in stands.
	Rehash func(ctx context.Context, username, hash string) error
	// OnEvent is told of every sign-in, failure, refusal, sign-out and new
	// account these handlers see: the audit log, the "new sign-in" mail, a
	// lockout of the app's own. Optional. It runs on the request's
	// goroutine, before the response is written.
	OnEvent func(r *http.Request, e AuthEvent)
	// LimitStore is where LoginHandler counts the failed sign-ins of an
	// address - BORGO_LOGIN_ATTEMPTS in a minute - when it is to be shared:
	// limitpg's store, for instances on one database. Optional: nil is the
	// process's own count, as before 1.4. A store that fails refuses the
	// sign-in with 503 and Retry-After: 1, as LimitWith does. A store that is
	// also a LimitForgiver counts failures only; one that is not counts
	// every sign-in.
	LimitStore LimitStore
	// OnLogout ends the session on the server, for an app that keeps its
	// sessions there: LogoutHandler calls it with the session the request
	// carries - signature and expiry verified, whatever CheckSession says of
	// it - before the cookie is cleared, and only when there is one.
	// Optional.
	//
	// A borgo session is a signed cookie and nothing else: the server keeps
	// no copy, so clearing the cookie ends it in this browser only. A copy
	// taken before - a stolen cookie, a browser left signed in elsewhere -
	// verifies until MaxAge runs out. To end it everywhere the app keeps
	// what it needs to refuse it - a session id in the principal and a table
	// of revoked ids, or a cutoff per user compared with IssuedAt - writes
	// it here, and refuses it in CheckSession.
	//
	// An error, or a panic, is logged and answered 503 with Retry-After: 1,
	// and the cookie is kept: a sign-out that did not reach the store has not
	// happened, and the browser that asked can ask again.
	OnLogout func(r *http.Request, s SessionInfo) error

	dummyOnce sync.Once
	dummy     string
}

func (a *Auth[U]) hasher() PasswordHasher {
	if a.Hasher != nil {
		return a.Hasher
	}
	return DefaultHasher()
}

func (a *Auth[U]) principal(u U) any {
	if a.Principal != nil {
		return a.Principal(u)
	}
	return u
}

func (a *Auth[U]) maxAge() time.Duration {
	if a.MaxAge > 0 {
		return a.MaxAge
	}
	return 7 * 24 * time.Hour
}

// dummyHash is verified on failed lookups, so a missing user costs the same
// time as a wrong password and usernames cannot be enumerated by timing. It
// comes from the configured hasher: a hash in another format would fail its
// format check instantly, reopening the timing side channel.
func (a *Auth[U]) dummyHash() string {
	a.dummyOnce.Do(func() {
		a.dummy, _ = a.hasher().Hash("borgo-timing-equalizer")
	})
	return a.dummy
}

// One password hash costs ~140 ms of cpu at OWASP iteration counts, so
// unauthenticated login traffic is a cpu exhaustion vector: a handful of
// parallel attempts is enough to starve every other route. Half the cores
// keeps the rest of the api answering while logins queue.
var hashSlots = newHashSlots()

// newHashSlots sizes the semaphore at package init, where a malformed
// BORGO_HASH_SLOTS cannot be refused to anybody: init runs before main, so a
// panic here kills a binary whose only tie to borgo is an import. It falls back
// to the default cap instead - too lax on its own, since a typo would silently
// reinstate the exhaustion vector the cap exists to close, which is why the
// refusal is logged from here and re-read by CheckEnv.
func newHashSlots() chan struct{} {
	n, err := hashSlotCount()
	if err != nil {
		log.Print(err)
	}
	return make(chan struct{}, n)
}

// defaultHashSlots is the cap when BORGO_HASH_SLOTS is unset.
func defaultHashSlots() int { return max(1, runtime.GOMAXPROCS(0)/2) }

// hashSlotCount reads BORGO_HASH_SLOTS, the number of password hashes that may
// run at once. It is read once, when the package is initialised, because the
// semaphore it sizes is created there. A box tuned for login throughput raises
// it; a box that must keep every other route responsive under a login flood
// lowers it. A value that is not a positive integer is returned as a refusal
// alongside the default cap.
func hashSlotCount() (int, error) {
	v := os.Getenv("BORGO_HASH_SLOTS")
	if v == "" {
		return defaultHashSlots(), nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		return defaultHashSlots(), fmt.Errorf(
			"borgo: BORGO_HASH_SLOTS: invalid value %q (want a positive integer; unset uses max(1, GOMAXPROCS/2) = %d)",
			v, defaultHashSlots(),
		)
	}
	return n, nil
}

var noLookupSaid sync.Once

// hashWait is how long a request queues for a slot before being shed; a var
// so tests need not wait it out.
var hashWait = 5 * time.Second

// WithHashSlot runs hash while holding one of a bounded number of slots, so a
// flood of sign-ins cannot pin every core in 600,000 rounds of PBKDF2. It
// reports false - having already answered the request with 503 and a
// Retry-After - when the queue is too long, and when the client hung up
// before its turn came.
//
// LoginHandler and RegisterHandler hold a slot already. This is exported for
// the handler you wrote yourself: an app whose sign-up form carries more than
// a username and a password cannot use RegisterHandler, and hashing outside a
// slot drops the protection silently.
//
//	var hash string
//	if !borgo.WithHashSlot(w, r, func() {
//	    hash, err = borgo.DefaultHasher().Hash(password)
//	}) {
//	    return
//	}
func WithHashSlot(w http.ResponseWriter, r *http.Request, hash func()) bool {
	timer := time.NewTimer(hashWait)
	defer timer.Stop()
	select {
	case hashSlots <- struct{}{}:
		defer func() { <-hashSlots }()
		hash()
		return true
	case <-r.Context().Done():
		return false
	case <-timer.C:
		w.Header().Set("Retry-After", "1")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "too many sign-in attempts in flight, retry"})
		return false
	}
}

func readCredentials(w http.ResponseWriter, r *http.Request) (Credentials, bool) {
	creds, err := Bind[Credentials](r)
	if err != nil {
		BindError(w, err)
		return Credentials{}, false
	}
	if creds.Username == "" || creds.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username and password required"})
		return Credentials{}, false
	}
	return creds, true
}

// LoginHandler verifies the posted {username, password} against Lookup and
// starts a session with the principal, responding with it as JSON. Under more
// parallel attempts than the box can hash it answers 503 with Retry-After,
// and an address that failed BORGO_LOGIN_ATTEMPTS times in a minute - ten,
// unset - is answered 429 with Retry-After until the minute is over.
func (a *Auth[U]) LoginHandler(w http.ResponseWriter, r *http.Request) {
	// before the body is read and long before a hash: an address that has
	// used up its failures costs nothing more until its minute is over, and
	// the right password waits with the wrong ones
	// by /64 for an IPv6 address: a customer line is a whole /64
	from := ByClient(r)
	if answered, limited := refuseSignIn(w, r, a.LimitStore, from); answered {
		if limited {
			a.event(r, AuthLoginLimited, "")
		}
		return
	}
	creds, ok := readCredentials(w, r)
	if !ok {
		// a form that says nothing is not a guess
		forgiveSignIn(r, a.LimitStore, from)
		return
	}
	// an Auth with no Lookup has nobody to sign in: said once and answered,
	// where it used to be a nil call, a panic and a 500 for every attempt
	if a.Lookup == nil {
		noLookupSaid.Do(func() {
			log.Printf("borgo: Auth.LoginHandler was mounted on an Auth with no Lookup: every sign-in is refused until it has one")
		})
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "sign-in is not configured"})
		forgiveSignIn(r, a.LimitStore, from)
		return
	}
	user, hash, err := a.Lookup(r.Context(), creds.Username)
	// an account with no password of its own, made through a provider, has an
	// empty hash: nobody signs in to it here
	known := err == nil && hash != ""
	if !known {
		// verify a hash that cannot match rather than returning early, so a
		// missing user costs the same as a wrong password
		hash = a.dummyHash()
	}
	var verified bool
	var renewed string
	if !WithHashSlot(w, r, func() {
		verified = a.hasher().Verify(creds.Password, hash)
		// in the same slot: the one moment the password is known, and a
		// second hash is the same work as the first
		if verified && known && a.Rehash != nil {
			if judge, ok := a.hasher().(Rehasher); ok && judge.NeedsRehash(hash) {
				renewed, _ = a.hasher().Hash(creds.Password)
			}
		}
	}) {
		// shed by the server, not failed by the client
		forgiveSignIn(r, a.LimitStore, from)
		return
	}
	if !known || !verified {
		// counted by address, not by account: a count per account is a way
		// for anybody to lock somebody else out. Counted already, when the
		// attempt was let in
		a.event(r, AuthLoginFailed, creds.Username)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid credentials"})
		return
	}
	forgiveSignIn(r, a.LimitStore, from)
	if renewed != "" {
		// a store that fails, or panics, does not undo a right password
		func() {
			defer func() {
				if v := recover(); v != nil {
					log.Printf("borgo: Auth.Rehash for %q panicked: %v - the old hash stays", creds.Username, v)
				}
			}()
			if err := a.Rehash(r.Context(), creds.Username, renewed); err != nil {
				log.Printf("borgo: Auth.Rehash for %q: %v - the old hash stays", creds.Username, err)
			}
		}()
	}
	principal := a.principal(user)
	if err := SetSession(w, principal, a.maxAge()); err != nil {
		log.Printf("borgo: session write failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "session write failed"})
		return
	}
	a.event(r, AuthLogin, creds.Username)
	writeJSON(w, http.StatusOK, principal)
}

// LogoutHandler ends the session: OnLogout, when the app keeps its sessions
// on the server, and then the cookie, answering 204.
func (a *Auth[U]) LogoutHandler(w http.ResponseWriter, r *http.Request) {
	if a.OnLogout != nil {
		// the session as signed, not as CheckSession judges it: one the app
		// revoked already is the app's to see again, and harmless to revoke
		// twice. The middleware's SessionAs is not a cookie and is not ended
		// here
		if envelope, ok := verifiedEnvelope(r); ok {
			if err := a.revoke(r, SessionInfo{IssuedAt: time.UnixMilli(envelope.Iat), Data: envelope.Data}); err != nil {
				log.Printf("borgo: Auth.OnLogout: %v - the session stays, and the sign-out is answered 503", err)
				w.Header().Set("Retry-After", "1")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sign-out did not complete, try again"})
				return
			}
		}
	}
	a.event(r, AuthLogout, "")
	ClearSession(w)
	w.WriteHeader(http.StatusNoContent)
}

// revoke runs OnLogout, a panic read as the error it is
func (a *Auth[U]) revoke(r *http.Request, s SessionInfo) (err error) {
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("panicked: %v", v)
		}
	}()
	return a.OnLogout(r, s)
}

// RegisterHandler hashes the posted password, creates the user through
// Register and starts a session, responding 201 with the principal. A taken
// username is a 409, which tells the caller the name exists: pair it with a
// generic message in the ui if that matters to you.
func (a *Auth[U]) RegisterHandler(w http.ResponseWriter, r *http.Request) {
	if a.Register == nil {
		http.NotFound(w, r)
		return
	}
	Signup(a, func(ctx context.Context, c Credentials, hash string) (U, error) {
		return a.Register(ctx, c.Username, hash)
	})(w, r)
}

// Signup returns a register handler for a body of the app's own shape: any
// struct embedding Credentials, decoded as Bind decodes it and handed to
// register beside the hash of its password. A signup form with an email, a
// display name or an invitation code is one struct away, and the typed
// bridge reads that struct as the route's request type:
//
//	type SignupBody struct {
//		borgo.Credentials
//		Email string `json:"email"`
//	}
//
//	borgo.Handle("POST /api/register", borgo.Signup(&auth, func(ctx context.Context, form SignupBody, hash string) (User, error) {
//		return users.Create(ctx, form.Username, form.Email, hash)
//	}))
//
// The handler answers as RegisterHandler does - which is Signup over
// Credentials alone: an empty username or password is a 400 before any
// hashing, ErrUserExists a 409, a missing SESSION_SECRET a 500 before the
// store is written, more parallel hashes than the box can take a 503 with
// Retry-After - and on success it starts the session and responds 201 with
// the principal. What the app validates beyond that it says in its own
// words: the check tags of the form are enforced as BindValid enforces them,
// and then a form with a Validate() error method is asked before the password
// is hashed, and an error from it, or a Refuse from register - an email
// already registered - answers with the status and body the app chose; any
// other error from Validate is a 400 with its message, and from register a
// 500 "registration failed". Before 0.30 every refusal of the app's was
// that 500, and an email taken said "username taken" (found rebuilding
// piazza on 0.30).
func Signup[U any, S SignupForm](a *Auth[U], register func(ctx context.Context, form S, hash string) (U, error)) http.HandlerFunc {
	if a == nil {
		panic("borgo.Signup: auth is nil")
	}
	if register == nil {
		panic("borgo.Signup: register is nil")
	}
	// the constraint admits more than the embedding by value that is meant:
	// a pointer to a form, an interface, a struct embedding *Credentials all
	// carry the promoted method through a pointer a body of `null` or `{}`
	// leaves nil, and the first such request would panic (found by the
	// verifier of this step). Refused where Signup runs, in init, by name
	if t := reflect.TypeFor[S](); !embedsCredentialsByValue(t) {
		panic("borgo.Signup: the form " + t.String() + " must be a struct embedding borgo.Credentials by value, not through a pointer or an interface")
	}
	// Signup reads JSON, which carries no upload - a File would hold only
	// what the client wrote into its fields - and the typed client
	// sends a form holding one as multipart (found by the verifier of phase 5)
	if t := reflect.TypeFor[S](); holdsFile(t, map[reflect.Type]bool{}) {
		panic("borgo.Signup: the form " + t.String() + " holds a borgo.File, and a JSON body carries no upload - only the fields the client wrote; take the upload in a route of its own that reads it with borgo.BindMultipart")
	}
	if err := planOf(reflect.TypeFor[S]()).err; err != nil {
		panic("borgo.Signup: " + err.Error())
	}
	return func(w http.ResponseWriter, r *http.Request) {
		form, err := bindTagged[S](r)
		if err != nil {
			BindError(w, err)
			return
		}
		creds := form.signupCredentials()
		if creds.Username == "" || creds.Password == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username and password required"})
			return
		}
		// before the hash: a refused form must not cost a PBKDF2. Asked through
		// a pointer, so a Validate on *Form counts too - through the value it
		// was skipped without a word (found by the verifier of this step)
		if v, ok := any(&form).(interface{ Validate() error }); ok {
			if err := v.Validate(); err != nil {
				if !writeValidation(w, err) {
					writeRefusal(w, err, http.StatusBadRequest, map[string]string{"error": err.Error()})
				}
				return
			}
		}
		var hash string
		if !WithHashSlot(w, r, func() { hash, err = a.hasher().Hash(creds.Password) }) {
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "hashing failed"})
			return
		}
		// refuse before writing to the user store: creating an account we then
		// cannot issue a session for leaves the caller with a 500 and a username
		// that answers "taken" on the retry
		if sessionSecret() == "" {
			log.Print("borgo: register refused: " + ErrNoSessionSecret.Error())
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "session write failed"})
			return
		}
		user, err := register(r.Context(), form, hash)
		if refusal := (*Refusal)(nil); errors.As(err, &refusal) {
			writeRefusal(w, err, 0, nil)
			return
		}
		if errors.Is(err, ErrUserExists) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "username taken"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "registration failed"})
			return
		}
		principal := a.principal(user)
		if err := SetSession(w, principal, a.maxAge()); err != nil {
			log.Printf("borgo: session write failed: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "session write failed"})
			return
		}
		a.event(r, AuthRegistered, creds.Username)
		writeJSON(w, http.StatusCreated, principal)
	}
}

// Authed guards an api route: without a valid session the request is answered
// 401 as JSON and the handler never runs. borgogen sees through the wrapper,
// so the route keeps its generated types. Pages are guarded in middleware.ts
// or in their loader - see docs/auth-and-sessions.md.
func Authed(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !hasValidSession(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
			return
		}
		next(w, r)
	}
}

func hasValidSession(r *http.Request) bool {
	_, ok := GetSession[json.RawMessage](r)
	return ok
}

// Refusal is an answer the app chose for a request it will not serve: the
// status and the JSON body Signup writes for it. Make one with Refuse.
type Refusal struct {
	Status int
	Body   any
}

func (r *Refusal) Error() string { return fmt.Sprintf("refused with %d", r.Status) }

// Refuse is the error a Signup form's Validate, or its register function,
// returns to answer with its own status and body - a 400 naming the field,
// a 409 for an email already registered - instead of borgo's. A status
// outside 400-599 is a 400.
func Refuse(status int, body any) error {
	if status < 400 || status > 599 {
		status = http.StatusBadRequest
	}
	return &Refusal{Status: status, Body: body}
}

func writeRefusal(w http.ResponseWriter, err error, status int, body any) {
	if refusal := (*Refusal)(nil); errors.As(err, &refusal) {
		status, body = refusal.Status, refusal.Body
	}
	// a Refusal built by hand skips Refuse's check
	if status < 400 || status > 599 {
		status = http.StatusBadRequest
	}
	writeJSON(w, status, body)
}

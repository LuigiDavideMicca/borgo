package borgo

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// ---------------------------------------------------------------------------
// a limit an app can put on a route of its own

// ByClient is the key Limit counts by when given none: who sent the request,
// as ClientIP reads it, with an IPv6 address counted by its /64 - one
// customer line holds a whole /64, and counted by address it would hold
// eighteen quintillion separate allowances.
func ByClient(r *http.Request) string { return clientKey(ClientIP(r)) }

// clientKey is the address a limit is counted under
func clientKey(address string) string {
	ip := net.ParseIP(address)
	if ip == nil || ip.To4() != nil {
		return address
	}
	return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
}

// Limit wraps a handler so that one key is answered at most `most` times in
// `per`; past that it gets 429 with Retry-After until the window is over.
// key says what a request is counted under - ByClient when nil - and a
// request it returns "" for is not counted.
//
//	borgo.Handle("POST /api/contact", borgo.Limit(5, time.Minute, nil)(sendContact))
//	borgo.Handle("POST /api/export", borgo.Limit(3, time.Hour, byUser)(export))
//
// The count is this process's own: with more than one instance behind a
// balancer each keeps its own, and the limit a client meets is the sum.
// Each call to Limit is its own book: two routes wrapped by one value share
// a count, two calls do not. LimitWith with a Store keeps the count where
// every instance reads it.
func Limit(most int, per time.Duration, key func(*http.Request) string) func(http.HandlerFunc) http.HandlerFunc {
	if most <= 0 || per <= 0 {
		panic("borgo.Limit: a limit is a positive count in a positive duration")
	}
	return LimitWith(LimitOptions{Most: most, Per: per, Key: key})
}

// LimitStore keeps the counts of a limit. Take counts one for key in a
// window of per that begins with the key's first count, and reports how
// long the caller must wait when the key had already been counted most
// times in the window it is in - zero when the request may go on. The check
// and the count are one step: two callers cannot both take the last one.
//
// NewMemoryLimitStore is this process's memory; package
// github.com/LuigiDavideMicca/borgo/v2/limitpg is a table in Postgres, which
// every instance on that database shares. Any other store - SQLite, Redis -
// is a type with this one method.
type LimitStore interface {
	Take(ctx context.Context, key string, most int, per time.Duration) (wait time.Duration, err error)
}

// LimitOptions is a limit as LimitWith takes it.
type LimitOptions struct {
	// at most this many requests of one key in Per: both positive
	Most int
	Per  time.Duration
	// what a request is counted under: ByClient when nil; "" is not counted
	Key func(*http.Request) string
	// where the counts are kept: nil is a book of this call's own, in this
	// process's memory, which is what Limit is
	Store LimitStore
	// the limit's name in the Store, which keeps two limits of one store
	// apart: required with a Store, and the same on every instance that is
	// to share the count. Letters, digits and "._-", at most 64
	Name string
}

// LimitWith is Limit with its options named, and a Store to keep the count
// in. With a Store shared by every instance - limitpg on the database they
// share - a client meets the limit once, however many instances there are:
//
//	limits := limitpg.New(db)
//	borgo.Handle("POST /api/contact", borgo.LimitWith(borgo.LimitOptions{
//		Most: 5, Per: time.Minute, Store: limits, Name: "contact",
//	})(sendContact))
//
// A Store that fails is not a reason to let everybody in, nor to take the
// server down with it: the request is answered 503 with Retry-After: 1, and
// the error is logged with the request's id. It panics on a count or a
// window that is not positive, and on a Store without a Name.
func LimitWith(o LimitOptions) func(http.HandlerFunc) http.HandlerFunc {
	if o.Most <= 0 || o.Per <= 0 {
		panic("borgo.LimitWith: a limit is a positive count in a positive duration")
	}
	key := o.Key
	if key == nil {
		key = ByClient
	}
	store, prefix := o.Store, ""
	if store == nil {
		store = NewMemoryLimitStore()
	} else {
		if !validLimitName(o.Name) {
			panic(fmt.Sprintf("borgo.LimitWith: a limit in a Store needs a Name of letters, digits and ._- (at most 64), not %q", o.Name))
		}
		prefix = o.Name + ":"
	}
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			// borgo asking the middleware again is no request of anybody's
			if IsReplay(r) {
				next(w, r)
				return
			}
			k := key(r)
			if k == "" {
				next(w, r)
				return
			}
			wait, err := takeWithin(r.Context(), store, prefix+k, o.Most, o.Per)
			if err != nil {
				Log(r).Error("borgo: the limit's store failed; the request is refused", "limit", o.Name, "err", err)
				w.Header().Set("Retry-After", "1")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable, retry in a moment"})
				return
			}
			if wait > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
				writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many requests, retry in a moment"})
				return
			}
			next(w, r)
		}
	}
}

func validLimitName(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

// MemoryLimitStore is a LimitStore in this process's memory: the book Limit
// keeps, bounded as Limit's is, with the keys still under their limit let
// go of first when it is full.
type MemoryLimitStore struct {
	mu    sync.Mutex
	books map[memoryLimitShape]*attemptLimiter
	now   func() time.Time
}

type memoryLimitShape struct {
	most int
	per  time.Duration
}

// NewMemoryLimitStore is an empty store in this process's memory.
func NewMemoryLimitStore() *MemoryLimitStore {
	return &MemoryLimitStore{books: map[memoryLimitShape]*attemptLimiter{}, now: time.Now}
}

// Take is LimitStore's. It never fails.
func (s *MemoryLimitStore) Take(_ context.Context, key string, most int, per time.Duration) (time.Duration, error) {
	if most <= 0 || per <= 0 {
		return 0, fmt.Errorf("borgo: a limit is a positive count in a positive duration, not %d in %s", most, per)
	}
	shape := memoryLimitShape{most, per}
	s.mu.Lock()
	book := s.books[shape]
	if book == nil {
		book = &attemptLimiter{most: most, per: per, now: s.now, book: map[string]*attemptWindow{}}
		s.books[shape] = book
	}
	s.mu.Unlock()
	return book.take(key), nil
}

// take counts one for the key, or reports how long it must wait: the check
// and the count under one lock, so two requests cannot both take the last
func (l *attemptLimiter) take(key string) time.Duration {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	defer l.expire(now)
	w := l.book[key]
	if w != nil && now.Before(w.until) {
		if w.failed >= l.most {
			return w.until.Sub(now)
		}
		w.failed++
		return 0
	}
	if !l.makeRoom(now) {
		// full of keys that are being held: a new one waits with them,
		// rather than every count being forgotten to let it in
		return l.per
	}
	l.open(key, now).failed = 1
	return 0
}

// expireStep is how many ended windows one request lets go of at most: more
// than the one it can add, so the book keeps up with any flood, and never
// the whole book on one request's time
const expireStep = 64

// open starts a window for the key, with the lock held
func (l *attemptLimiter) open(key string, now time.Time) *attemptWindow {
	w := &attemptWindow{until: now.Add(l.per)}
	l.book[key] = w
	l.queue = append(l.queue, queuedWindow{key, w})
	return w
}

// expire lets go of the oldest windows that are over, with the lock held. A
// queued window the key no longer holds was replaced or evicted: dropped
// from the queue, never deleting the window that replaced it.
func (l *attemptLimiter) expire(now time.Time) {
	for n := 0; n < expireStep && l.head < len(l.queue); n++ {
		q := l.queue[l.head]
		if now.Before(q.window.until) {
			break
		}
		l.queue[l.head] = queuedWindow{}
		l.head++
		if l.book[q.key] == q.window {
			delete(l.book, q.key)
		}
	}
	if l.head >= 1024 && l.head*2 >= len(l.queue) {
		l.queue = append(l.queue[:0], l.queue[l.head:]...)
		l.head = 0
	}
}

// requeue drops from the queue what the book no longer holds, after a sweep
// of a full book: evicted keys would otherwise stay queued for a whole window
func (l *attemptLimiter) requeue() {
	kept := l.queue[:0]
	for _, q := range l.queue[l.head:] {
		if l.book[q.key] == q.window {
			kept = append(kept, q)
		}
	}
	clear(l.queue[len(kept):])
	l.queue, l.head = kept, 0
}

// makeRoom is called with the lock held, before a key is added: whether
// there is room for it. A full book lets go of the windows that are over,
// then of the keys still under their limit - and never of a key that is
// being held, which is what emptying the book did: whoever could name
// fifty thousand keys cleared everybody's count, their own included
// (found by the verifier of 1.1).
func (l *attemptLimiter) makeRoom(now time.Time) bool {
	if len(l.book) < attemptBookCap {
		return true
	}
	// going through fifty thousand keys under the lock, once per request,
	// would be the cheapest way to stop the server: a book found full is
	// full for the next second
	if now.Sub(l.swept) < time.Second {
		return false
	}
	l.swept = now
	defer l.requeue()
	for k, old := range l.book {
		if !now.Before(old.until) {
			delete(l.book, k)
		}
	}
	if len(l.book) < attemptBookCap {
		return true
	}
	for k, old := range l.book {
		if old.failed < l.most {
			delete(l.book, k)
		}
	}
	return len(l.book) < attemptBookCap
}

// forgive gives back one of a key's count: an attempt that turned out not
// to be a failure.
func (l *attemptLimiter) forgive(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if w := l.book[key]; w != nil && w.failed > 0 {
		w.failed--
	}
}

// ---------------------------------------------------------------------------
// a panic is somebody's alert

var panicHook struct {
	mu sync.RWMutex
	f  func(r *http.Request, v any, stack []byte)
}

// OnPanic registers what is told when a handler panics, besides the log
// line and the 500 borgo already writes: the place to send the error to
// whatever pages somebody. One hook; a second call replaces the first. It
// runs on the request's goroutine before the 500 is written, so it should
// hand the error on and return.
//
// Called before Serve, like UseMiddleware; nil takes the hook away.
func OnPanic(f func(r *http.Request, v any, stack []byte)) {
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic("borgo.OnPanic: called after borgo.Serve: who is told of a panic is settled when serving starts; call it in init() or before calling Serve")
	}
	panicHook.mu.Lock()
	panicHook.f = f
	panicHook.mu.Unlock()
	// it is handed the request of every panic, cookies and all: whose it is
	// is held to the rule of routes at Serve (owners.go). Taking it away is
	// a registration like any other - the app's reporter gone is the app's
	// to decide
	recordOwner("panic hook", "OnPanic", "")
}

// reportPanic calls the hook, which must not be able to turn one panic into
// two
func reportPanic(r *http.Request, v any, stack []byte) {
	panicHook.mu.RLock()
	f := panicHook.f
	panicHook.mu.RUnlock()
	if f == nil {
		return
	}
	defer func() {
		if again := recover(); again != nil {
			log.Printf("borgo: the OnPanic hook panicked: %v\n%s", again, debug.Stack())
		}
	}()
	f(r, v, stack)
}

// ---------------------------------------------------------------------------
// what happened at the door

// AuthEventKind names what an AuthEvent reports.
type AuthEventKind string

const (
	// a sign-in that set a session
	AuthLogin AuthEventKind = "login"
	// a wrong password, or a username nobody has
	AuthLoginFailed AuthEventKind = "login_failed"
	// refused before the password was looked at: the address had used up
	// its failures
	AuthLoginLimited AuthEventKind = "login_limited"
	AuthLogout       AuthEventKind = "logout"
	// a new account, through RegisterHandler or Signup
	AuthRegistered AuthEventKind = "registered"
)

// AuthEvent is what Auth.OnEvent is told. Username is what was typed, which
// for a failure may be nobody's - and may be a password typed in the wrong
// box: treat it as data to store carefully, not to print.
type AuthEvent struct {
	Kind     AuthEventKind
	Username string
	// the address ClientIP reads for the request
	Client string
	At     time.Time
}

func (a *Auth[U]) event(r *http.Request, kind AuthEventKind, username string) {
	if a.OnEvent == nil {
		return
	}
	defer func() {
		if v := recover(); v != nil {
			log.Printf("borgo: Auth.OnEvent panicked on %s: %v\n%s", kind, v, debug.Stack())
		}
	}()
	a.OnEvent(r, AuthEvent{Kind: kind, Username: eventName(username), Client: ClientIP(r), At: time.Now()})
}

// eventName is a username as an event carries it. For a failed sign-in it
// is whatever the client sent, and it is on its way to a log: cut to a
// length a name could have, and without the control characters that would
// let it write lines of its own there.
func eventName(username string) string {
	const most = 256
	if len(username) > most {
		username = strings.ToValidUTF8(username[:most], "")
	}
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, username)
}

// ---------------------------------------------------------------------------
// a session that lasts while it is used

// RenewSession writes the session again when the one the request carries was
// issued more than olderThan ago, so that it now lasts maxAge from this
// moment: a session that stays alive while somebody is using it and ends
// maxAge after they stop. It reports whether it wrote one. Called from the
// app's middleware, on requests that mean somebody is there:
//
//	borgo.RenewSession[Me](w, r, time.Hour, 8*time.Hour)
//
// With maxAge as the idle timeout and olderThan well under it, a cookie is
// written about once per olderThan and not on every request. A session
// CheckSession refuses is not renewed: it is not read at all. Nor is one
// WithSession gave the request: that is who this request is, a token's as a
// rule, and not who the browser that sent it signed in as.
func RenewSession[T any](w http.ResponseWriter, r *http.Request, olderThan, maxAge time.Duration) bool {
	// GetSession would answer the one WithSession gave, and the age below is
	// the cookie's beside it: one person's browser was handed another's session
	if _, as := sessionAs(r); as {
		return false
	}
	session, ok := GetSession[T](r)
	if !ok {
		return false
	}
	envelope, ok := verifiedEnvelope(r)
	if !ok || time.Since(time.UnixMilli(envelope.Iat)) < olderThan {
		return false
	}
	if err := SetSession(w, session, maxAge); err != nil {
		log.Printf("borgo: RenewSession: %v", err)
		return false
	}
	return true
}

// limitStoreTimeout is how long a LimitStore has to answer one Take. A store
// that does not - a database nothing reaches, a pool with no connection left
// - would otherwise hold every limited request for as long as its client
// waits; past this the request is refused 503, as for a store that failed.
const limitStoreTimeout = 2 * time.Second

func takeWithin(ctx context.Context, store LimitStore, key string, most int, per time.Duration) (time.Duration, error) {
	ctx, cancel := context.WithTimeout(ctx, limitStoreTimeout)
	defer cancel()
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return 0, err
	}
	return store.Take(ctx, scope+key, most, per)
}

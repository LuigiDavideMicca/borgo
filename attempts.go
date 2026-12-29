package borgo

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Who is asking, and how often they have been wrong. The hash slots bound
// what a flood of sign-ins costs the server; they do nothing for the account
// being guessed at, which the login handler left to "count failures yourself
// or limit it at the proxy" - and most apps did neither.

var (
	clientTrustOnce sync.Once
	clientTrust     []*net.IPNet
)

// ClientIP is the address a request came from, for whatever counts or logs
// by it: the peer, unless the peer is a proxy BORGO_TRUSTED_PROXIES believes
// - then the last address in X-Forwarded-For that is not one of them, which
// is the one the outermost trusted proxy wrote. A header sent by anybody
// else is that sender's own claim and is not read: the first entry of
// X-Forwarded-For, the usual thing to take, is whatever the client typed.
//
// Unset, BORGO_TRUSTED_PROXIES trusts loopback and the private ranges, as
// the front does; a value it cannot read trusts nobody here, and is refused
// at boot by Serve.
func ClientIP(r *http.Request) string {
	noteRead(r.Context(), "address")
	return clientIP(r)
}

// clientIP is ClientIP for borgo's own: a limit and a log line put nothing of
// the address in an answer
func clientIP(r *http.Request) string {
	clientTrustOnce.Do(func() {
		// an unreadable list fails closed: no header is believed
		clientTrust, _ = trustedProxies()
		clientDirect = tlsDirect()
	})
	// the front serves TLS itself and no proxy was named: a request that
	// arrived on the TLS port is its peer's, whatever it says. One on the
	// internal listener is the render service's, restating the visitor
	if clientDirect && r.TLS != nil {
		return clientAddress(r, nil)
	}
	return clientAddress(r, clientTrust)
}

// clientDirect is tlsDirect, read once with clientTrust
var clientDirect bool

// processTrust is the proxies this process believes, read once
func processTrust() []*net.IPNet {
	clientTrustOnce.Do(func() {
		clientTrust, _ = trustedProxies()
		clientDirect = tlsDirect()
	})
	return clientTrust
}

func clientAddress(r *http.Request, trusted []*net.IPNet) string {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = r.RemoteAddr
	}
	if !peerTrusted(r.RemoteAddr, trusted) {
		return peer
	}
	// every X-Forwarded-For line, in order: a proxy may append a line of its
	// own instead of extending the one it received
	chain := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(chain) - 1; i >= 0; i-- {
		hop := strings.TrimSpace(chain[i])
		if hop == "" {
			continue
		}
		// some gateways write the client with its port
		if host, _, err := net.SplitHostPort(hop); err == nil {
			hop = host
		}
		// not an address at all: the chain stops meaning anything here
		if net.ParseIP(hop) == nil {
			return peer
		}
		if !peerTrusted(hop, trusted) {
			return hop
		}
	}
	return peer
}

const (
	defaultLoginAttempts = 10
	loginAttemptWindow   = time.Minute
	// past this many addresses the book is swept, and emptied if a sweep
	// does not help: memory is bounded before the limit is exact
	attemptBookCap = 50_000
)

type attemptWindow struct {
	failed int
	until  time.Time
}

// attemptLimiter counts failures per key in fixed windows. most <= 0 is off.
type attemptLimiter struct {
	mu   sync.Mutex
	most int
	per  time.Duration
	now  func() time.Time
	book map[string]*attemptWindow
	// when a full book was last gone through: not again within the second
	swept time.Time
	// the windows in the order they end, which is the order they began:
	// queue[head:] is what is left to let go of
	queue []queuedWindow
	head  int
}

type queuedWindow struct {
	key    string
	window *attemptWindow
}

// loginAttempts is the process's one book of failed sign-ins, by address
var loginAttempts = newLoginAttempts()

func newLoginAttempts() *attemptLimiter {
	most, _ := loginAttemptCount()
	return &attemptLimiter{most: most, per: loginAttemptWindow, now: time.Now, book: map[string]*attemptWindow{}}
}

// loginAttemptCount reads BORGO_LOGIN_ATTEMPTS: how many failed sign-ins one
// address gets in a minute. Unset is ten; 0 turns the limit off, for an app
// that counts its own. Anything else is refused by CheckEnv.
func loginAttemptCount() (int, error) {
	v := os.Getenv("BORGO_LOGIN_ATTEMPTS")
	if v == "" {
		return defaultLoginAttempts, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return defaultLoginAttempts, fmt.Errorf(
			"borgo: BORGO_LOGIN_ATTEMPTS: invalid value %q (want a whole number of failed sign-ins per minute and per address; 0 turns the limit off, unset is %d)",
			v, defaultLoginAttempts,
		)
	}
	return n, nil
}

// wait is how long the key must wait before it is listened to again: zero
// or less while it has failures left, or its window is over.
func (l *attemptLimiter) wait(key string) time.Duration {
	if l.most <= 0 {
		return 0
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.book[key]
	if w == nil || w.failed < l.most {
		return 0
	}
	return w.until.Sub(now)
}

// failed records one failure for the key.
func (l *attemptLimiter) failed(key string) {
	if l.most <= 0 {
		return
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	defer l.expire(now)
	w := l.book[key]
	if w == nil || !now.Before(w.until) {
		if !l.makeRoom(now) {
			return
		}
		w = l.open(key, now)
	}
	w.failed++
}

// refuseAttempt counts an attempt for the key, and past the limit answers
// 429 with the wait and reports that it did. Counted here, before the
// password is looked at, and given back with forgive when it was right:
// counted only after a failure, two hundred guesses sent together were all
// checked before the first of them had failed (found by the verifier of
// 1.1).
func (l *attemptLimiter) refuseAttempt(w http.ResponseWriter, key string) bool {
	if l.most <= 0 {
		return false
	}
	wait := l.take(key)
	if wait <= 0 {
		return false
	}
	refuseLogin(w, wait)
	return true
}

// refuseLogin is the 429 of an address that has used up its sign-ins
func refuseLogin(w http.ResponseWriter, wait time.Duration) {
	seconds := int(wait/time.Second) + 1
	loginRefusals.Add(1)
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many failed sign-in attempts from this address, retry in a moment"})
}

// loginLimitKey is the key a sign-in is counted under in Auth.LimitStore:
// a name LimitWith's grammar cannot spell without the borgo. prefix, so an
// app's limit in the same store does not share it by accident
const loginLimitKey = "borgo.login:"

// LimitForgiver is a LimitStore that can give back one count of a key: an
// attempt that turned out not to be a failure. Auth.LimitStore uses it to
// count failed sign-ins only; with a store that lacks it, every sign-in an
// address makes is counted, the right ones too. MemoryLimitStore and
// limitpg's Store have it.
type LimitForgiver interface {
	Forgive(ctx context.Context, key string) error
}

// Forgive is LimitForgiver's: one count of key given back, in every window
// this store keeps for it. It never fails.
func (s *MemoryLimitStore) Forgive(_ context.Context, key string) error {
	s.mu.Lock()
	books := make([]*attemptLimiter, 0, len(s.books))
	for _, b := range s.books {
		books = append(books, b)
	}
	s.mu.Unlock()
	for _, b := range books {
		b.forgive(key)
	}
	return nil
}

// refuseSignIn counts a sign-in before its password is looked at, in the
// Auth's LimitStore when it has one and in the process's book otherwise,
// and answers when the address has used up its failures - 429 - or the
// store could not be asked - 503, as LimitWith answers. It reports whether
// it answered, and whether that was the limit
func refuseSignIn(w http.ResponseWriter, r *http.Request, store LimitStore, from string) (answered, limited bool) {
	scope, err := tenant.Scope(r.Context())
	if err != nil {
		Log(r).Error("borgo: a sign-in is for no tenant, and is refused", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return true, false
	}
	if store == nil {
		limited = loginAttempts.refuseAttempt(w, scope+from)
		return limited, limited
	}
	if loginAttempts.most <= 0 {
		return false, false
	}
	wait, err := takeWithin(r.Context(), store, loginLimitKey+from, loginAttempts.most, loginAttemptWindow)
	if err != nil {
		Log(r).Error("borgo: the sign-in limit's store failed; the sign-in is refused", "err", err)
		w.Header().Set("Retry-After", "1")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable, retry in a moment"})
		return true, false
	}
	if wait > 0 {
		refuseLogin(w, wait)
		return true, true
	}
	return false, false
}

// forgiveSignIn gives back the count of a sign-in that was not a failure
func forgiveSignIn(r *http.Request, store LimitStore, from string) {
	scope, err := tenant.Scope(r.Context())
	if err != nil {
		return
	}
	if store == nil {
		loginAttempts.forgive(scope + from)
		return
	}
	if f, ok := store.(LimitForgiver); ok && loginAttempts.most > 0 {
		// not the request's own end: a browser that submits twice drops the
		// first request, whose password was as right as the second's. And
		// within the time Take has, or a store that stopped answering holds
		// the sign-in for as long as its client waits
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), limitStoreTimeout)
		defer cancel()
		if err := f.Forgive(ctx, scope+loginLimitKey+from); err != nil {
			Log(r).Warn("borgo: the sign-in limit's store could not give a count back", "err", err)
		}
	}
}

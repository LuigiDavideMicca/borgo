// Package totp is the second step of a sign-in that a phone answers: the
// six digits an authenticator app shows, which change every thirty seconds
// and are worked out from a secret the app and the phone both hold and the
// time. It is RFC 6238 over RFC 4226, with what the RFCs leave to whoever
// checks the code: a code is taken once, a window of one step either side
// for a clock that is off, and recovery codes for a phone that is lost.
//
// Code and Match are the arithmetic. Verifier is the check an app makes at
// sign-in: Match, and then the step the code belongs to written through a
// Store, so that a code somebody read over a shoulder, or off the wire, is
// worth nothing a second time. NewSecret and URI are the enrolment, and
// NewRecoveryCodes and UseRecoveryCode the way back in without the phone.
//
// The package keeps nothing itself: the secret, the last step and the
// hashes of the recovery codes are columns of the app's own user table. It
// does not count attempts either, and six digits want counting: put the
// route that takes a code behind borgo.LimitWith, by user.
//
// It is the standard library alone, like the rest of borgo.
package totp

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"log"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Algorithm is the hash the code is made with, spelled as an authenticator
// app reads it in the address URI gives.
type Algorithm string

const (
	// what every authenticator app does, and some do nothing else: the
	// default. HMAC-SHA1 is not what was broken in SHA-1
	SHA1 Algorithm = "SHA1"
	// read by fewer apps: an app that ignores the parameter shows SHA-1's
	// codes, and every one of them is refused. Try the apps your users have
	SHA256 Algorithm = "SHA256"
	SHA512 Algorithm = "SHA512"
)

// MaxSkew is the widest window Options takes: two steps either side of now.
// Each step more is one more code that is right at any moment.
const MaxSkew = 2

// Options is how the codes are made. The zero value is what authenticator
// apps expect when they are told nothing: SHA-1, six digits, thirty
// seconds. What is shown to the phone at enrolment and what is checked at
// sign-in have to be the same Options.
type Options struct {
	// SHA1 when empty
	Algorithm Algorithm
	// 6, 7 or 8; 6 when zero
	Digits int
	// how long a code lasts: whole seconds, thirty of them when zero
	Period time.Duration
	// how many steps before and after now a code is still taken, for a
	// phone whose clock is off and a person who types slowly: 1 when zero,
	// at most MaxSkew, and -1 for the step of now alone
	Skew int
}

var (
	// ErrInvalid is a code that is not the one: wrong, out of its window,
	// or not a code at all. What the person is told is the same for all
	// three.
	ErrInvalid = errors.New("totp: the code is not valid")
	// ErrReplayed is a right code that was taken before, or one older than
	// the last one taken. Tell the person what ErrInvalid tells them; it is
	// a sentinel of its own for the log, where it means somebody has a code
	// they should not have, or a form was sent twice.
	ErrReplayed = errors.New("totp: the code was used before")
	// ErrSecret is a secret that is not base32, or is shorter than ten
	// bytes or longer than 128.
	ErrSecret = errors.New("totp: the secret cannot be read")
	// ErrOptions is Options, or another argument of the app's own, that
	// cannot be: a bug of the app's, never something a visitor typed.
	ErrOptions = errors.New("totp: the options cannot be used")
	// ErrLabel is an issuer or an account URI cannot write: empty, with a
	// colon, with a control character, not UTF-8, or longer than 256 bytes.
	ErrLabel = errors.New("totp: the issuer or the account cannot be written in the address")
	// ErrUnavailable is a Verifier with no Store, or one whose Store did
	// not answer: the code is not taken, since nobody could say it was not
	// taken before.
	ErrUnavailable = errors.New("totp: the last step could not be read or written")
)

const (
	// RFC 4226 asks for 128 bits and recommends 160; ten bytes is what the
	// oldest authenticator apps made, and what some users' secrets still are
	minSecret = 10
	maxSecret = 128
	// a code as it may be typed: eight digits, and room for the spaces
	maxCodeInput = 32
	maxLabel     = 256
)

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewSecret is a new secret: twenty random bytes, as RFC 4226 recommends,
// in base32 without padding, which is how it is kept, shown to a person who
// cannot scan, and given to Code, Match, Verify and URI. It is a password
// the server has to keep readable: seal it at rest if the app can.
func NewSecret() (string, error) {
	key := make([]byte, 20)
	if _, err := rand.Read(key); err != nil {
		return "", err
	}
	return b32.EncodeToString(key), nil
}

// ParseSecret is the bytes of a secret written in base32, as NewSecret
// writes it or as a person copies it: lower case, spaces, tabs, new lines
// and hyphens between the groups, and padding at the end are all read.
// Anything else is ErrSecret.
func ParseSecret(s string) ([]byte, error) {
	// longer than the longest secret however it is spaced
	if len(s) > 4*maxSecret {
		return nil, fmt.Errorf("%w: it is too long", ErrSecret)
	}
	clean := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '-':
		case c >= 'a' && c <= 'z':
			clean = append(clean, c-'a'+'A')
		default:
			clean = append(clean, c)
		}
	}
	clean = []byte(strings.TrimRight(string(clean), "="))
	// one, three or six characters past a group of eight hold no whole byte:
	// the decoder lets them by, and a secret cut short in the copying is not
	// the secret
	switch len(clean) % 8 {
	case 1, 3, 6:
		return nil, fmt.Errorf("%w: it is not base32", ErrSecret)
	}
	key, err := b32.DecodeString(string(clean))
	if err != nil {
		// not the decoder's words: they quote the input, and the input is a secret
		return nil, fmt.Errorf("%w: it is not base32", ErrSecret)
	}
	if len(key) < minSecret || len(key) > maxSecret {
		return nil, fmt.Errorf("%w: %d bytes, and it takes from %d to %d", ErrSecret, len(key), minSecret, maxSecret)
	}
	return key, nil
}

type resolved struct {
	hash   func() hash.Hash
	alg    Algorithm
	digits int
	// seconds
	period int64
	skew   int64
}

func (o Options) resolve() (resolved, error) {
	r := resolved{alg: o.Algorithm, digits: o.Digits, skew: int64(o.Skew)}
	switch o.Algorithm {
	case "", SHA1:
		r.alg, r.hash = SHA1, sha1.New
	case SHA256:
		r.hash = sha256.New
	case SHA512:
		r.hash = sha512.New
	default:
		return r, fmt.Errorf("%w: the algorithm %q is not SHA1, SHA256 or SHA512", ErrOptions, o.Algorithm)
	}
	if r.digits == 0 {
		r.digits = 6
	}
	if r.digits < 6 || r.digits > 8 {
		return r, fmt.Errorf("%w: %d digits, and a code has 6, 7 or 8", ErrOptions, o.Digits)
	}
	period := o.Period
	if period == 0 {
		period = 30 * time.Second
	}
	if period < time.Second || period%time.Second != 0 {
		return r, fmt.Errorf("%w: a period of %v is not whole seconds", ErrOptions, o.Period)
	}
	r.period = int64(period / time.Second)
	switch {
	case o.Skew == 0:
		r.skew = 1
	case o.Skew == -1:
		r.skew = 0
	case o.Skew < -1 || o.Skew > MaxSkew:
		return r, fmt.Errorf("%w: a skew of %d steps, and it is 1 to %d, or -1 for none", ErrOptions, o.Skew, MaxSkew)
	}
	return r, nil
}

func (r resolved) step(at time.Time) (int64, error) {
	unix := at.Unix()
	if unix < 0 {
		return 0, fmt.Errorf("%w: the time is before 1970", ErrOptions)
	}
	return unix / r.period, nil
}

// hotp is RFC 4226's code of a counter: the HMAC, four of its bytes chosen
// by its last one, and of that number the last digits
func hotp(key []byte, counter uint64, digits int, alg Algorithm) string {
	h := sha1.New
	switch alg {
	case SHA256:
		h = sha256.New
	case SHA512:
		h = sha512.New
	}
	return hotpWith(h, key, counter, digits)
}

func hotpWith(h func() hash.Hash, key []byte, counter uint64, digits int) string {
	mac := hmac.New(h, key)
	var c [8]byte
	binary.BigEndian.PutUint64(c[:], counter)
	mac.Write(c[:])
	sum := mac.Sum(nil)
	at := sum[len(sum)-1] & 0x0f
	n := binary.BigEndian.Uint32(sum[at:at+4]) & 0x7fffffff
	mod := uint32(1)
	for range digits {
		mod *= 10
	}
	s := strconv.FormatUint(uint64(n%mod), 10)
	return strings.Repeat("0", digits-len(s)) + s
}

// Code is the code of secret at a moment: what the phone shows then. An app
// has little use for it outside its tests, which is where it stands in for
// the phone.
func Code(secret string, at time.Time, o Options) (string, error) {
	r, err := o.resolve()
	if err != nil {
		return "", err
	}
	key, err := ParseSecret(secret)
	if err != nil {
		return "", err
	}
	step, err := r.step(at)
	if err != nil {
		return "", err
	}
	return hotpWith(r.hash, key, uint64(step), r.digits), nil
}

// digitsOf is a code as typed, without its spaces, or false for what is not
// one: read before any arithmetic, so that only digits of the right number
// are ever compared
func digitsOf(code string, digits int) (string, bool) {
	if len(code) > maxCodeInput {
		return "", false
	}
	code = strings.ReplaceAll(code, " ", "")
	if len(code) != digits {
		return "", false
	}
	for i := 0; i < len(code); i++ {
		if code[i] < '0' || code[i] > '9' {
			return "", false
		}
	}
	return code, true
}

// Match says which step of the window around now the code belongs to, or
// ErrInvalid. The code is read as a person types it, spaces and all, and
// anything but the right number of digits is refused before it is compared
// with anything. Every step of the window is worked out and compared, in
// constant time, whichever one matches.
//
// Match remembers nothing: the same code matches again until its window is
// over. Verifier is Match with a memory, and what a sign-in uses.
func Match(secret, code string, now time.Time, o Options) (int64, error) {
	r, err := o.resolve()
	if err != nil {
		return 0, err
	}
	key, err := ParseSecret(secret)
	if err != nil {
		return 0, err
	}
	current, err := r.step(now)
	if err != nil {
		return 0, err
	}
	typed, ok := digitsOf(code, r.digits)
	if !ok {
		return 0, ErrInvalid
	}
	found, at := 0, int64(0)
	for step := current - r.skew; step <= current+r.skew; step++ {
		// the first steps after 1970 have nothing before them
		if step < 0 {
			continue
		}
		same := subtle.ConstantTimeCompare([]byte(hotpWith(r.hash, key, uint64(step), r.digits)), []byte(typed))
		// the latest step that matches, should two steps share a code
		at = int64(subtle.ConstantTimeSelect(same, 1, 0))*step + int64(subtle.ConstantTimeSelect(same, 0, 1))*at
		found |= same
	}
	if found != 1 {
		return 0, ErrInvalid
	}
	return at, nil
}

// Store remembers, for each user, the step of the last code taken. It is
// one method so that it can be one statement: a row that is read and then
// written lets two requests carrying the same code both pass between the
// read and the write.
type Store interface {
	// Advance sets the user's last step to step if step is greater than
	// the one kept, or if none is kept, and says whether it did. In SQL,
	// with a column that starts at -1:
	//
	//	update users set totp_step = $2 where id = $1 and totp_step < $2
	//
	// and true when one row changed.
	Advance(ctx context.Context, user string, step int64) (bool, error)
}

// Verifier checks the code of a sign-in, and takes each code once.
type Verifier struct {
	// how the codes are made: the Options URI was given at enrolment
	Options Options
	// where each user's last step is kept. Required: without it Verify
	// refuses every code with ErrUnavailable
	Store Store
}

// Verify takes the code if it is right for secret around now and no code of
// that step or a later one was taken for user before. user is whatever
// names the account in the Store, and never what a visitor typed unchecked:
// the id of the row the secret was read from.
//
// The errors are ErrInvalid, for a code that is not the one; ErrReplayed,
// for one that was, once already; ErrUnavailable, wrapping the Store's own
// error, when the step could not be written - the code is not taken then;
// and ErrSecret or ErrOptions for what is the app's to fix. Only nil is a
// pass.
//
// A step can be taken once, so a person who signs in twice within thirty
// seconds waits for the next code the second time.
func (v *Verifier) Verify(ctx context.Context, user, secret, code string, now time.Time) error {
	if user == "" {
		return fmt.Errorf("%w: Verify needs the user the code is for", ErrOptions)
	}
	step, err := Match(secret, code, now, v.Options)
	if err != nil {
		return err
	}
	if v.Store == nil {
		return fmt.Errorf("%w: the Verifier has no Store", ErrUnavailable)
	}
	fresh, err := v.Store.Advance(ctx, user, step)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	if !fresh {
		return ErrReplayed
	}
	return nil
}

// MemoryStore is a Store in this process's memory: for tests, and for an
// app that runs as one process and accepts that a restart forgets the last
// steps, which lets a code taken in the thirty seconds before it be taken
// once more. An app with a database keeps the step in its user table.
type MemoryStore struct {
	mu   sync.Mutex
	last map[string]int64
}

// NewMemoryStore is a MemoryStore that remembers nobody yet.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{last: map[string]int64{}}
}

// Advance is Store's.
func (m *MemoryStore) Advance(ctx context.Context, user string, step int64) (bool, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return false, err
	}
	user = scope + user
	m.mu.Lock()
	defer m.mu.Unlock()
	if last, kept := m.last[user]; kept && step <= last {
		return false, nil
	}
	m.last[user] = step
	return true, nil
}

// Forget drops what is kept for a user: one whose account is deleted, or
// who enrols again.
//
// In an app with tenants it is ForgetContext, which knows whose the user is.
func (m *MemoryStore) Forget(user string) {
	if err := m.ForgetContext(context.Background(), user); err != nil {
		log.Printf("totp: MemoryStore.Forget forgot nobody: %v", err)
	}
}

// ForgetContext is Forget for a user of the tenant of ctx.
func (m *MemoryStore) ForgetContext(ctx context.Context, user string) error {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return err
	}
	user = scope + user
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.last, user)
	return nil
}

// escape is a value of the address as authenticator apps read it: a space
// is %20 and never a plus, which more than one of them shows as a plus
func escape(s string) string {
	return strings.ReplaceAll(url.QueryEscape(s), "+", "%20")
}

func label(s string) bool {
	if s == "" || len(s) > maxLabel || !utf8.ValidString(s) || strings.TrimSpace(s) == "" {
		return false
	}
	for _, c := range s {
		// the colon is what parts the issuer from the account
		if c == ':' || unicode.IsControl(c) {
			return false
		}
	}
	return true
}

// URI is the address an authenticator app enrols from, usually drawn as a
// QR code: otpauth://totp/Issuer:account?secret=…&issuer=…&algorithm=…&digits=…&period=…,
// the Key URI format. issuer is the app's name as the phone will list it,
// account whatever tells a person which of their accounts this is: a user
// name, an address. Neither may be empty or hold a colon, which is what
// parts them: ErrLabel.
//
// The address holds the secret. It goes to the person enrolling, on a page
// nothing caches, and nowhere else: not to a log, and not to somebody
// else's QR code service.
func URI(issuer, account, secret string, o Options) (string, error) {
	r, err := o.resolve()
	if err != nil {
		return "", err
	}
	if !label(issuer) || !label(account) {
		return "", ErrLabel
	}
	key, err := ParseSecret(secret)
	if err != nil {
		return "", err
	}
	return "otpauth://totp/" + url.PathEscape(issuer) + ":" + url.PathEscape(account) +
		"?secret=" + b32.EncodeToString(key) +
		"&issuer=" + escape(issuer) +
		"&algorithm=" + string(r.alg) +
		"&digits=" + strconv.Itoa(r.digits) +
		"&period=" + strconv.FormatInt(r.period, 10), nil
}

// Package account is the two letters an account needs: the one that lets
// somebody who forgot a password set a new one, and the one that confirms an
// address is theirs. Each carries a link with a token in it, and the rules
// that make such a link safe are kept here once: the token is random and
// long, only its hash is stored, it works one time and for a limited time,
// and asking for a reset says nothing about who has an account.
//
// Reset and Verify are each a struct of the app's own pieces - how an
// account is found, how its password is stored, where the letters go - with
// the functions that do the work and the handlers an app mounts, in the
// manner of borgo.Auth's. The letters go through a mail.Mailer; the session
// that follows a reset is borgo's.
package account

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	netmail "net/mail"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/mail"
)

var (
	// ErrToken is a link that does nothing: never made, used already, past
	// its time, made for something else. One error for all of them - which
	// it was is nobody's to learn.
	ErrToken = errors.New("account: the link is not valid, or no longer")
	// ErrPassword is a new password the rule refuses. The link is not spent.
	ErrPassword = errors.New("account: the password does not pass the rule")
)

// Token is a link as it is kept: never the token itself, which is in the
// letter and nowhere else.
type Token struct {
	// what it is for: "reset" or "confirm". A link made for one does
	// nothing for the other
	Purpose string
	// whose it is: the account's id, as the app spells it
	Account string
	// the address it was sent to: what a confirmation confirms
	Email string
	// the hex SHA-256 of the token: 64 characters
	Hash string
	// when it stops working
	Expires time.Time
}

// Store keeps the links that were sent and not used yet. It is a table of
// the app's - the docs give it - or, for one instance and for tests, a
// MemoryStore.
type Store interface {
	// Put keeps a token, in place of any other of the same purpose and
	// account: asking again ends the link asked for before.
	Put(ctx context.Context, t Token) error
	// Take deletes the token with this purpose and hash and returns it;
	// false when there is none, or it is past its time. One statement -
	// delete ... returning - so that of two requests with one link, one
	// takes it.
	Take(ctx context.Context, purpose, hash string) (Token, bool, error)
	// Revoke deletes every token of this purpose and account; none is not
	// an error.
	Revoke(ctx context.Context, purpose, account string) error
}

// MemoryStore is a Store in this process's memory.
//
// In an app with tenants a link is kept with the tenant of the context, as a
// table of the app's keeps it with a tenant_id.
type MemoryStore struct {
	mu     sync.Mutex
	tokens map[string]Token // the tenant's scope + purpose + NUL + hash
	now    func() time.Time
}

// NewMemoryStore is an empty MemoryStore.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{tokens: map[string]Token{}, now: time.Now}
}

// Put is Store's.
func (s *MemoryStore) Put(ctx context.Context, t Token) error {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, old := range s.tokens {
		// the ones past their time go too: nothing else sweeps this map
		if of, _ := tenant.Split(key); tenant.ScopeOf(of) != scope && scope != "" && old.Expires.After(s.now()) {
			continue
		}
		if old.Purpose == t.Purpose && old.Account == t.Account || !old.Expires.After(s.now()) {
			delete(s.tokens, key)
		}
	}
	s.tokens[scope+t.Purpose+"\x00"+t.Hash] = t
	return nil
}

// Take is Store's.
func (s *MemoryStore) Take(ctx context.Context, purpose, hash string) (Token, bool, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return Token{}, false, err
	}
	key := scope + purpose + "\x00" + hash
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tokens[key]
	if !ok {
		return Token{}, false, nil
	}
	delete(s.tokens, key)
	if !t.Expires.After(s.now()) {
		return Token{}, false, nil
	}
	return t, true, nil
}

// Revoke is Store's.
func (s *MemoryStore) Revoke(ctx context.Context, purpose, account string) error {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, t := range s.tokens {
		if t.Purpose == purpose && t.Account == account && strings.HasPrefix(key, scope) {
			delete(s.tokens, key)
		}
	}
	return nil
}

func (s *MemoryStore) all() []Token {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Token, 0, len(s.tokens))
	for _, t := range s.tokens {
		out = append(out, t)
	}
	return out
}

const (
	purposeReset   = "reset"
	purposeConfirm = "confirm"
	// 32 random bytes, in base64url without padding
	tokenBytes = 32
	tokenChars = 43
)

func newToken() (token, hash string, err error) {
	raw := make([]byte, tokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	token = base64.RawURLEncoding.EncodeToString(raw)
	return token, hashToken(token), nil
}

// hashToken is what a token is looked up by: the SHA-256 of its 32 bytes,
// or "" for anything that is not a token's shape - which is then not
// looked up at all. The lookup is by a hash of what was typed, so how long
// it takes says nothing about the tokens that exist.
func hashToken(token string) string {
	if len(token) != tokenChars {
		return ""
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(raw) != tokenBytes {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// hashIn is a token's hash as it is kept: in an app with tenants, with whose
// it is inside, so that a link of one is no link at another's name even where
// the app's table forgot to ask whose the row is
func hashIn(ctx context.Context, hash string) (string, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil || scope == "" {
		return hash, err
	}
	sum := sha256.Sum256([]byte(scope + hash))
	return hex.EncodeToString(sum[:]), nil
}

// under is an address of Reset.URL and Verify.URL as the tenant of ctx has it:
// the page is the same, and the name is the tenant's own
func under(ctx context.Context, what, raw string) (string, error) {
	if !tenant.On() {
		return raw, nil
	}
	t := tenant.From(ctx)
	if t == nil {
		return "", tenant.ErrNone
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	origin, err := url.Parse(t.Origin)
	if err != nil || origin.Host == "" {
		return "", fmt.Errorf("account: the link of %s is under the tenant's own name, and nothing says what it is for %s: a letter sent outside a request needs //borgo:tenant-by-id and an Origin", what, t.ID)
	}
	u.Scheme, u.Host = origin.Scheme, origin.Host
	return u.String(), usableURL(what, u.String())
}

func take(ctx context.Context, store Store, purpose, token string, now time.Time) (Token, error) {
	hash := hashToken(token)
	if hash == "" {
		return Token{}, ErrToken
	}
	hash, err := hashIn(ctx, hash)
	if err != nil {
		return Token{}, err
	}
	t, ok, err := store.Take(ctx, purpose, hash)
	if err != nil {
		return Token{}, fmt.Errorf("account: the store of links: %w", err)
	}
	// the store is not taken at its word on the time, the purpose, nor on
	// which link it found, where it says: the hash holds the tenant
	if !ok || t.Purpose != purpose || !t.Expires.After(now) || t.Hash != "" && t.Hash != hash {
		return Token{}, ErrToken
	}
	return t, nil
}

func linkTo(base, token string) string {
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	return base + sep + "token=" + token
}

func usableURL(what, raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Fragment != "" {
		return fmt.Errorf("account: %s needs a URL, the address of the page the link opens", what)
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return fmt.Errorf("account: the URL of %s is https, or http on this machine: a link that opens an account does not travel in the clear", what)
	}
	return nil
}

// oneAddress is what was typed, as an address to look up and write to:
// trimmed, and nothing but a mailbox. False for anything else
func oneAddress(s string) (string, bool) {
	s = strings.TrimSpace(s)
	a, err := netmail.ParseAddress(s)
	if err != nil || a.Name != "" || a.Address != s || len(s) > 254 {
		return "", false
	}
	return s, true
}

// limits is the count kept for one of the structs: the app's store, or one
// in this process's memory made the first time it is needed
type limits struct {
	once   sync.Once
	memory borgo.LimitStore
	// the letters per address and per account, when the app gave no store
	letters book
}

// letter counts one letter for a key that names who it is to - an address,
// an account - and says whether it may go. In the app's store when there is
// one; otherwise in a book of this process's that is never full for a new
// key: borgo's own memory store, full of keys that are held, makes a new one
// wait with them, which is right for a client and wrong here - whoever asked
// three times each for enough addresses would have stopped everybody's
// letter.
func (l *limits) letter(ctx context.Context, store borgo.LimitStore, key string, now time.Time) (bool, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return false, err
	}
	key = scope + key
	if store != nil {
		wait, err := store.Take(ctx, key, lettersPerAddress, lettersWindow)
		return wait <= 0, err
	}
	return l.letters.take(key, now), nil
}

// book counts lettersPerAddress per key in lettersWindow, for bookCap keys
// at most. When it is full the oldest window goes, over or not: what is lost
// is the count of the key that has been in it longest, and a key that is
// counted again starts from nothing - so that making one address's count
// forgotten costs bookCap requests for other addresses, each of them counted
// against the client that sent it.
type book struct {
	mu      sync.Mutex
	windows map[string]*window
	queue   []queued
}

type window struct {
	n     int
	until time.Time
}

type queued struct {
	key string
	w   *window
}

const bookCap = 50_000

func (b *book) take(key string, now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.windows == nil {
		b.windows = map[string]*window{}
	}
	if w := b.windows[key]; w != nil && now.Before(w.until) {
		if w.n >= lettersPerAddress {
			return false
		}
		w.n++
		return true
	}
	// the windows that are over, from the oldest; then, while there is no
	// room, the oldest whatever it is. A queued window its key no longer
	// holds was replaced: only the queue forgets it
	for len(b.queue) > 0 {
		head := b.queue[0]
		if b.windows[head.key] == head.w {
			if now.Before(head.w.until) && len(b.windows) < bookCap {
				break
			}
			delete(b.windows, head.key)
		}
		b.queue[0] = queued{}
		b.queue = b.queue[1:]
	}
	w := &window{n: 1, until: now.Add(lettersWindow)}
	b.windows[key] = w
	b.queue = append(b.queue, queued{key, w})
	return true
}

func (l *limits) take(ctx context.Context, store borgo.LimitStore, key string, most int, per time.Duration) (time.Duration, error) {
	if store == nil {
		l.once.Do(func() { l.memory = borgo.NewMemoryLimitStore() })
		store = l.memory
	}
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return 0, err
	}
	return store.Take(ctx, scope+key, most, per)
}

// the key of an address in the limits' store: its hash, so that the store
// is not a list of the addresses somebody asked about
func addressKey(email string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(email)))
	return hex.EncodeToString(sum[:16])
}

// after runs work once the answer is written: what a request for a letter
// costs - a lookup, a write, a mail server - is then no part of how long its
// answer took
type after struct {
	wg    sync.WaitGroup
	once  sync.Once
	slots chan struct{}
}

func (a *after) run(r *http.Request, what string, work func(ctx context.Context) error) {
	a.once.Do(func() { a.slots = make(chan struct{}, 32) })
	logger := borgo.Log(r)
	select {
	case a.slots <- struct{}{}:
	default:
		// thirty-two letters under way, and the limits let this one in all
		// the same: it is dropped, and said, rather than queued without end
		logger.Error("borgo account: too many letters under way; this one is not sent", "what", what)
		return
	}
	a.wg.Add(1)
	go func() {
		defer a.wg.Done()
		defer func() { <-a.slots }()
		defer func() {
			if p := recover(); p != nil {
				logger.Error("borgo account: panic", "what", what, "panic", fmt.Sprint(p))
			}
		}()
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), time.Minute)
		defer cancel()
		if err := work(ctx); err != nil {
			logger.Error("borgo account: "+what, "err", scrubbed(err))
		}
	}()
}

// turns gives the letters of one account their turn. A letter is two steps -
// its link is stored, which ends the link before it, and then it is sent -
// and two letters for one account that took those steps at once could leave
// in the other order: the one that arrives last would then carry a link that
// is already over. One account's letters go one at a time, in this process;
// the letters of different accounts do not wait for each other.
type turns struct {
	mu   sync.Mutex
	held map[string]*turn
}

type turn struct {
	slot    chan struct{}
	waiting int
}

// take waits for the account's turn and returns what gives it back, or the
// context's error when it ended first.
func (t *turns) take(ctx context.Context, account string) (func(), error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return nil, err
	}
	account = scope + account
	t.mu.Lock()
	if t.held == nil {
		t.held = map[string]*turn{}
	}
	x := t.held[account]
	if x == nil {
		x = &turn{slot: make(chan struct{}, 1)}
		t.held[account] = x
	}
	x.waiting++
	t.mu.Unlock()
	leave := func() {
		t.mu.Lock()
		if x.waiting--; x.waiting == 0 {
			delete(t.held, account)
		}
		t.mu.Unlock()
	}
	select {
	case x.slot <- struct{}{}:
		return func() { <-x.slot; leave() }, nil
	case <-ctx.Done():
		leave()
		return nil, ctx.Err()
	}
}

// scrubbed is an error as it is logged: what failed is a mail server, a
// provider or the app's own code, and any of them may name the mailbox. The
// log of an app is not where the people who asked for a reset are listed
func scrubbed(err error) string { return jobs.Scrub(err.Error()) }

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		borgo.Error(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
		return false
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
	if err != nil || json.Unmarshal(raw, v) != nil {
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "bad_request"})
		return false
	}
	return true
}

// limited answers 429 or 503 itself, and says whether it did
func limited(w http.ResponseWriter, r *http.Request, l *limits, store borgo.LimitStore, key string, most int, per time.Duration) bool {
	wait, err := l.take(r.Context(), store, key, most, per)
	if err != nil {
		// a store that fails is not a reason to let everybody in
		borgo.Log(r).Error("borgo account: the limit's store failed; the request is refused", "err", err)
		w.Header().Set("Retry-After", "1")
		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "unavailable"})
		return true
	}
	if wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
		borgo.Error(w, http.StatusTooManyRequests, map[string]string{"error": "too_many_requests"})
		return true
	}
	return false
}

func accepted(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	borgo.JSON(w, http.StatusAccepted, map[string]bool{"ok": true})
}

// sealedOrSaid refuses a mailer that would keep the letter readable: a
// mail.Queue - anything that answers Sealed - whose queue has no Seal
func sealedOrSaid(what string, m mail.Mailer, allowed bool) error {
	if q, ok := m.(interface{ Sealed() bool }); ok && !q.Sealed() && !allowed {
		return fmt.Errorf("account: the Mailer of %s is a queue that keeps its letters in the borgo_jobs table as they are, and this letter carries a link that opens the account: set the queue's Seal and Open, or set AllowPlaintextQueue to say that whoever reads that table may read the links", what)
	}
	return nil
}

// Reset is a password reset by mail.
type Reset struct {
	// where the letter goes: a transport, or mail.Queue - with the queue's
	// Seal and Open set, since the letter is a key to the account: through
	// a queue without them nothing is sent, and Usable says why. Required
	Mailer mail.Mailer
	// AllowPlaintextQueue lets the letter go through a mail.Queue that is
	// not sealed. It is then in the borgo_jobs table, link and all, until it
	// is sent - and for as long as the queue keeps a finished or a dead job
	// - for whoever can read that table or a backup of it: within the hour
	// the link works, that is the account
	AllowPlaintextQueue bool
	// where the links are kept, hashed. Required
	Store Store
	// the page of the app the link opens, which asks for the new password
	// and posts it with the token to CompleteHandler: the link is this
	// address with ?token= added. https, or http on this machine. Required
	URL string
	// Lookup finds the account an address belongs to: its id, the address
	// the account has on record, and false when nobody has that address -
	// which is not an error. What it is given is trimmed, and otherwise as
	// it was typed: compare it as the app stores addresses. The letter goes
	// to the address on record and never to the one typed: two spellings a
	// database takes for equal are not always one mailbox, and the link
	// must not go to whoever found the other spelling. Required
	Lookup func(ctx context.Context, email string) (id, address string, found bool, err error)
	// SetPassword stores the new hash for the account AND ends every
	// session it has: whoever knew the old password - the reason for many a
	// reset - is signed out with it. With borgo's sessions that is a cutoff
	// written here and compared in CheckSession. In one transaction, when
	// the two are in one database. Required
	SetPassword func(ctx context.Context, id, hash string) error
	// SignIn says what the session of the account holds, as Auth.Principal
	// does: when set, CompleteHandler ends with a new session of the
	// account's. Nil, the browser is left signed out, and the person signs
	// in with the new password.
	//
	// A session made here was made with one thing: a link read in a mailbox.
	// For an account that signs in with a second step - a code from package
	// totp, a passkey - that is a way past the step, for whoever reads the
	// mail. Leave SignIn nil in such an app, or set SecondFactor
	SignIn func(ctx context.Context, id string) (any, error)
	// SecondFactor says whether the account signs in with a second step.
	// When it is set and says true - or cannot say: an error is taken for
	// true - CompleteHandler makes no session whatever SignIn is: the
	// password is set, and the person signs in the usual way, second step
	// included. Nil, no account is taken to have one
	SecondFactor func(ctx context.Context, id string) (bool, error)
	// the session's life when SignIn is set: seven days
	MaxAge time.Duration
	// Letter writes the letter, for an app that wants its own words: it is
	// given the address and the link. The From is the transport's. Nil, a
	// short letter in English
	Letter func(email, link string) mail.Message
	// how long a link works: an hour
	TTL time.Duration
	// Policy refuses a new password by returning what is wrong with it, for
	// the person to read. Nil: eight characters at least, and no more than
	// 1024 bytes
	Policy func(password string) error
	// borgo.DefaultHasher when nil: the one the app's Auth uses
	Hasher borgo.PasswordHasher
	// where the limits are counted: limitpg's store, for instances that
	// share one. Nil, this process's memory
	Limits borgo.LimitStore

	limits limits
	after  after
	turns  turns
	now    func() time.Time
}

func (x *Reset) clock() time.Time {
	if x.now != nil {
		return x.now()
	}
	return time.Now()
}

// Usable says what is missing, or nil: at boot.
func (x *Reset) Usable() error {
	switch {
	case x.Mailer == nil:
		return errors.New("account: a Reset needs a Mailer")
	case x.Store == nil:
		return errors.New("account: a Reset needs a Store")
	case x.Lookup == nil:
		return errors.New("account: a Reset needs a Lookup")
	case x.SetPassword == nil:
		return errors.New("account: a Reset needs a SetPassword, which stores the hash and ends the account's sessions")
	}
	if err := sealedOrSaid("a Reset", x.Mailer, x.AllowPlaintextQueue); err != nil {
		return err
	}
	return usableURL("a Reset", x.URL)
}

func (x *Reset) ttl() time.Duration {
	if x.TTL > 0 {
		return x.TTL
	}
	return time.Hour
}

func (x *Reset) policy(password string) error {
	if x.Policy != nil {
		if err := x.Policy(password); err != nil {
			return fmt.Errorf("%w: %s", ErrPassword, err.Error())
		}
		return nil
	}
	if len([]rune(password)) < 8 {
		return fmt.Errorf("%w: at least eight characters", ErrPassword)
	}
	if len(password) > 1024 {
		return fmt.Errorf("%w: at most 1024 bytes", ErrPassword)
	}
	return nil
}

// how many reset letters one address is sent in an hour, whoever asks: a
// form that anybody can fill must not be a way to fill somebody's inbox
const (
	lettersPerAddress = 3
	lettersWindow     = time.Hour
)

// Request sends the reset letter to the account the address belongs to,
// and does nothing - without an error - when nobody has it, when it is not
// an address, and when that address, or the account it belongs to under any
// spelling, was written to three times this hour.
// An error is the app's own failing: the lookup, the store, the mailer.
//
// It takes as long as the letter takes. RequestHandler answers first and
// calls this after; a handler of the app's own that calls it before it
// answers tells, by how long it took, whether there was an account.
func (x *Reset) Request(ctx context.Context, email string) error {
	if err := x.Usable(); err != nil {
		return err
	}
	page, err := under(ctx, "Reset", x.URL)
	if err != nil {
		return err
	}
	email, ok := oneAddress(email)
	if !ok {
		return nil
	}
	if ok, err := x.limits.letter(ctx, x.Limits, "borgo.account.reset.to:"+addressKey(email), x.clock()); err != nil {
		return fmt.Errorf("account: the limit's store: %w", err)
	} else if !ok {
		return nil
	}
	id, onRecord, found, err := x.Lookup(ctx, email)
	if err != nil {
		return fmt.Errorf("account: lookup: %w", err)
	}
	if !found {
		return nil
	}
	if onRecord == "" {
		return errors.New("account: Lookup found an account and gave no address for it: the letter is not sent to the one that was typed")
	}
	email = onRecord
	// and by the account, which is what the three letters are for: the
	// count above is of what was typed, and one account may be found by
	// many spellings
	if ok, err := x.limits.letter(ctx, x.Limits, "borgo.account.reset.account:"+addressKey(id), x.clock()); err != nil {
		return fmt.Errorf("account: the limit's store: %w", err)
	} else if !ok {
		return nil
	}
	token, hash, err := newToken()
	if err != nil {
		return err
	}
	if hash, err = hashIn(ctx, hash); err != nil {
		return err
	}
	// stored and sent in one turn of the account's: the letter that leaves
	// last is the one whose link works
	done, err := x.turns.take(ctx, id)
	if err != nil {
		return err
	}
	defer done()
	if err := x.Store.Put(ctx, Token{Purpose: purposeReset, Account: id, Email: email, Hash: hash, Expires: x.clock().Add(x.ttl())}); err != nil {
		return fmt.Errorf("account: the store of links: %w", err)
	}
	link := linkTo(page, token)
	var m mail.Message
	if x.Letter != nil {
		m = x.Letter(email, link)
	} else {
		m = mail.Message{
			Subject: "Reset your password",
			Text: "Somebody - you, we hope - asked to set a new password for the account with this address.\n\n" +
				"Open this link to choose one:\n\n" + link + "\n\n" +
				"It works once, for " + spell(x.ttl()) + ". If it was not you, do nothing: the password stays as it is.\n",
		}
	}
	if len(m.To) == 0 {
		m.To = []string{email}
	}
	if err := x.Mailer.Send(ctx, m); err != nil {
		// a link nobody was sent is not left to work
		x.Store.Take(context.WithoutCancel(ctx), purposeReset, hash)
		return err
	}
	return nil
}

func spell(d time.Duration) string {
	switch {
	case d%time.Hour == 0 && d == time.Hour:
		return "one hour"
	case d%time.Hour == 0:
		return strconv.Itoa(int(d/time.Hour)) + " hours"
	}
	return strconv.Itoa(int(d/time.Minute)) + " minutes"
}

// Complete sets a new password with the token of a link: the account's id,
// ErrPassword for a password the rule refuses - the link is not spent - and
// ErrToken for a link that does nothing. The password is hashed before the
// link is looked at, so a link that does nothing costs what a good one
// costs; SetPassword failing is its error, and the link is spent: the person
// asks for another.
//
// Once the link is taken the work no longer follows ctx: a browser that goes
// away between the two must not leave a link spent and a password unchanged.
// The store and SetPassword are given a context that is not cancelled with
// the request, and thirty seconds. A ctx that is over before the link is
// looked at spends nothing.
func (x *Reset) Complete(ctx context.Context, token, password string) (string, error) {
	if err := x.Usable(); err != nil {
		return "", err
	}
	// what cannot be a token is refused before anything that costs: a
	// password is not hashed for a guess that has not the shape of one
	if hashToken(token) == "" {
		return "", ErrToken
	}
	if err := x.policy(password); err != nil {
		return "", err
	}
	hash, err := x.hash(password)
	if err != nil {
		return "", err
	}
	return x.finish(ctx, token, hash)
}

func (x *Reset) hash(password string) (string, error) {
	hasher := x.Hasher
	if hasher == nil {
		hasher = borgo.DefaultHasher()
	}
	hash, err := hasher.Hash(password)
	if err != nil {
		return "", fmt.Errorf("account: hash: %w", err)
	}
	return hash, nil
}

// how long the store and SetPassword have, once the link is being taken
const finishTimeout = 30 * time.Second

// finish spends the link and stores the hash, as one thing that is not left
// half done because the request ended
func (x *Reset) finish(ctx context.Context, token, hash string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), finishTimeout)
	defer cancel()
	t, err := take(ctx, x.Store, purposeReset, token, x.clock())
	if err != nil {
		return "", err
	}
	if err := x.SetPassword(ctx, t.Account, hash); err != nil {
		return "", fmt.Errorf("account: set the password: %w", err)
	}
	// no other link of the account's outlives the reset: one asked for while
	// this one was being used, or kept by a store that does not replace. The
	// password is set either way, so a store that fails here is not the
	// reset's failure
	x.Store.Revoke(ctx, purposeReset, t.Account)
	return t.Account, nil
}

// Revoke ends the reset link the account has outstanding, if any. Call it
// wherever the app changes what a link would open without this package:
// a password changed from the settings page, an address changed, an account
// closed or suspended. A link in an inbox is a key, and it must not fit a
// lock that was changed for a reason. Complete does it itself, and Verify's
// Confirm does when the two share a Store.
func (x *Reset) Revoke(ctx context.Context, id string) error {
	if x.Store == nil {
		return errors.New("account: a Reset needs a Store")
	}
	if err := x.Store.Revoke(ctx, purposeReset, id); err != nil {
		return fmt.Errorf("account: the store of links: %w", err)
	}
	return nil
}

// RequestHandler asks for a reset: POST {"email": "..."}. It answers 202
// {"ok":true} whatever the address - one with an account, one without, not
// an address at all - and before anything is looked up or sent, so that
// neither the answer nor the time it takes says who has an account; what
// fails after is logged. 400 for a body that is not that JSON, 405 for
// anything but a POST, 429 with Retry-After for a client that asked ten
// times in a quarter of an hour, 503 when the limits' store fails. One
// address is written to three times an hour at most, silently.
func (x *Reset) RequestHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if limited(w, r, &x.limits, x.Limits, "borgo.account.reset.ip:"+borgo.ByClient(r), 10, 15*time.Minute) {
		return
	}
	accepted(w)
	x.after.run(r, "reset letter", func(ctx context.Context) error { return x.Request(ctx, body.Email) })
}

// Wait returns when every letter RequestHandler answered for is sent or
// given up: for a test, and for a shutdown that would rather not cut one.
func (x *Reset) Wait() { x.after.wg.Wait() }

// CompleteHandler sets the new password: POST {"token": "...", "password":
// "..."}. 204 when it is set: the account's other sessions are ended by
// SetPassword, and this browser's is replaced - by the account's own when
// SignIn is set, by none otherwise. 400 {"error":"invalid_token"} for a link
// that does nothing, 422 {"error":"invalid","fields":{"password":"..."}}
// for a password the rule refuses, 429 for a client that tried ten times in
// a quarter of an hour, 503 when the hashing is saturated or the limits'
// store fails, 500 when the password could not be stored.
func (x *Reset) CompleteHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if limited(w, r, &x.limits, x.Limits, "borgo.account.complete.ip:"+borgo.ByClient(r), 10, 15*time.Minute) {
		return
	}
	if hashToken(body.Token) == "" {
		w.Header().Set("Cache-Control", "no-store")
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "invalid_token"})
		return
	}
	if err := x.policy(body.Password); err != nil {
		refusePassword(w, err)
		return
	}
	var id, hash string
	err := x.Usable()
	// in one of the slots sign-ins hash in: a flood of resets is no more a
	// way to pin every core than a flood of sign-ins is. The slot is held
	// for the hashing alone: the store and SetPassword are a database's
	// time, and a slow one must not be what refuses every sign-in
	if err == nil {
		if !borgo.WithHashSlot(w, r, func() { hash, err = x.hash(body.Password) }) {
			return
		}
	}
	if err == nil {
		id, err = x.finish(r.Context(), body.Token, hash)
	}
	w.Header().Set("Cache-Control", "no-store")
	switch {
	case errors.Is(err, ErrToken):
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "invalid_token"})
		return
	case errors.Is(err, ErrPassword):
		refusePassword(w, err)
		return
	case err != nil:
		borgo.Log(r).Error("borgo account: reset", "err", scrubbed(err))
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "unavailable"})
		return
	}
	// whatever session this browser carried is not kept past a reset: it
	// may be another account's, or this one's from before
	signedIn := false
	signIn := x.SignIn != nil
	if signIn && x.SecondFactor != nil {
		second, err := x.SecondFactor(r.Context(), id)
		if err != nil {
			borgo.Log(r).Error("borgo account: whether the account has a second factor; no session is made", "err", scrubbed(err))
		}
		signIn = err == nil && !second
	}
	if signIn {
		principal, err := x.SignIn(r.Context(), id)
		if err == nil {
			maxAge := x.MaxAge
			if maxAge <= 0 {
				maxAge = 7 * 24 * time.Hour
			}
			err = borgo.SetSession(w, principal, maxAge)
		}
		if err != nil {
			// the password is set: the person signs in with it
			borgo.Log(r).Error("borgo account: the session after a reset", "err", scrubbed(err))
		}
		signedIn = err == nil
	}
	if !signedIn {
		borgo.ClearSession(w)
	}
	w.WriteHeader(http.StatusNoContent)
}

func refusePassword(w http.ResponseWriter, err error) {
	why := strings.TrimPrefix(err.Error(), ErrPassword.Error()+": ")
	borgo.Error(w, http.StatusUnprocessableEntity, map[string]any{"error": "invalid", "fields": map[string]string{"password": why}})
}

// Verify confirms that an address is its account's.
type Verify struct {
	// as Reset's. Required
	Mailer mail.Mailer
	Store  Store
	// as Reset's: a confirmation link in a table that can be read confirms
	// an address for whoever read it
	AllowPlaintextQueue bool
	// the page of the app the link opens, which posts the token to
	// ConfirmHandler. Required
	URL string
	// Confirmed marks the address as confirmed for the account. It is given
	// the address the link was sent to: an account whose address changed
	// since is not confirmed by an old letter, if this compares them.
	// Required
	Confirmed func(ctx context.Context, id, email string) error
	// Who says whose request it is, for ResendHandler: the account's id,
	// the address to confirm, and false when nobody is signed in. Nil,
	// ResendHandler answers 404
	Who func(r *http.Request) (id, email string, ok bool)
	// Letter writes the letter, given the address and the link. Nil, a
	// short letter in English
	Letter func(email, link string) mail.Message
	// how long a link works: a day
	TTL time.Duration
	// as Reset's
	Limits borgo.LimitStore

	limits limits
	after  after
	turns  turns
	now    func() time.Time
}

func (v *Verify) clock() time.Time {
	if v.now != nil {
		return v.now()
	}
	return time.Now()
}

// Usable says what is missing, or nil: at boot.
func (v *Verify) Usable() error {
	switch {
	case v.Mailer == nil:
		return errors.New("account: a Verify needs a Mailer")
	case v.Store == nil:
		return errors.New("account: a Verify needs a Store")
	case v.Confirmed == nil:
		return errors.New("account: a Verify needs a Confirmed")
	}
	if err := sealedOrSaid("a Verify", v.Mailer, v.AllowPlaintextQueue); err != nil {
		return err
	}
	return usableURL("a Verify", v.URL)
}

// Send sends the letter that confirms email is the account's: after a
// sign-up, after a change of address. The app knows the account, so there is
// nothing to hide: an error says the letter did not go, and mail.ErrInvalid
// that the address cannot be written to. A link sent before for the account
// stops working.
func (v *Verify) Send(ctx context.Context, id, email string) error {
	if err := v.Usable(); err != nil {
		return err
	}
	page, err := under(ctx, "Verify", v.URL)
	if err != nil {
		return err
	}
	email = strings.TrimSpace(email)
	token, hash, err := newToken()
	if err != nil {
		return err
	}
	if hash, err = hashIn(ctx, hash); err != nil {
		return err
	}
	ttl := v.TTL
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	link := linkTo(page, token)
	var m mail.Message
	if v.Letter != nil {
		m = v.Letter(email, link)
	} else {
		m = mail.Message{
			Subject: "Confirm your address",
			Text: "Open this link to confirm that this address is yours:\n\n" + link + "\n\n" +
				"It works once, for " + spell(ttl) + ". If you did not ask for it, do nothing.\n",
		}
	}
	if len(m.To) == 0 {
		m.To = []string{email}
	}
	// stored and sent in one turn of the account's: the letter that leaves
	// last is the one whose link works
	done, err := v.turns.take(ctx, id)
	if err != nil {
		return err
	}
	defer done()
	if err := v.Store.Put(ctx, Token{Purpose: purposeConfirm, Account: id, Email: email, Hash: hash, Expires: v.clock().Add(ttl)}); err != nil {
		return fmt.Errorf("account: the store of links: %w", err)
	}
	if err := v.Mailer.Send(ctx, m); err != nil {
		v.Store.Take(context.WithoutCancel(ctx), purposeConfirm, hash)
		return err
	}
	return nil
}

// Confirm spends the token of a link and calls Confirmed: the account's id
// and the address the link was sent to, or ErrToken.
func (v *Verify) Confirm(ctx context.Context, token string) (id, email string, err error) {
	if err := v.Usable(); err != nil {
		return "", "", err
	}
	t, err := take(ctx, v.Store, purposeConfirm, token, v.clock())
	if err != nil {
		return "", "", err
	}
	if err := v.Confirmed(ctx, t.Account, t.Email); err != nil {
		return "", "", fmt.Errorf("account: confirm: %w", err)
	}
	// the account's address is this one now: a reset link that went to the
	// one before it - in the same store, as a Reset beside this keeps it -
	// stops working
	v.Store.Revoke(ctx, purposeReset, t.Account)
	return t.Account, t.Email, nil
}

// Revoke ends the confirmation link the account has outstanding, if any:
// for an account that is closed, or whose address changed again before the
// first change was confirmed and no new letter is sent.
func (v *Verify) Revoke(ctx context.Context, id string) error {
	if v.Store == nil {
		return errors.New("account: a Verify needs a Store")
	}
	if err := v.Store.Revoke(ctx, purposeConfirm, id); err != nil {
		return fmt.Errorf("account: the store of links: %w", err)
	}
	return nil
}

// ConfirmHandler confirms an address: POST {"token": "..."}, from the page
// the link opens. A POST and not the link itself: a mail program that opens
// every link of a letter to look at it would spend the link before its
// reader does. 204, 400 {"error":"invalid_token"}, 429 for a client that
// tried twenty times in a quarter of an hour, 500 when Confirmed failed.
func (v *Verify) ConfirmHandler(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if limited(w, r, &v.limits, v.Limits, "borgo.account.confirm.ip:"+borgo.ByClient(r), 20, 15*time.Minute) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	_, _, err := v.Confirm(r.Context(), body.Token)
	switch {
	case errors.Is(err, ErrToken):
		borgo.Error(w, http.StatusBadRequest, map[string]string{"error": "invalid_token"})
	case err != nil:
		borgo.Log(r).Error("borgo account: confirm", "err", scrubbed(err))
		borgo.Error(w, http.StatusInternalServerError, map[string]string{"error": "unavailable"})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// ResendHandler sends the confirmation again to whoever is signed in, as
// Who says: POST, no body. 202 {"ok":true}, answered before the letter is
// sent; 401 when nobody is signed in; 404 without a Who; 429 for an account
// that asked three times this hour.
func (v *Verify) ResendHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		borgo.Error(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
		return
	}
	if v.Who == nil {
		borgo.Error(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		return
	}
	id, email, ok := v.Who(r)
	if !ok {
		borgo.Error(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if limited(w, r, &v.limits, v.Limits, "borgo.account.confirm.to:"+addressKey(id), lettersPerAddress, lettersWindow) {
		return
	}
	accepted(w)
	v.after.run(r, "confirmation letter", func(ctx context.Context) error { return v.Send(ctx, id, email) })
}

// Wait returns when every letter ResendHandler answered for is sent or
// given up.
func (v *Verify) Wait() { v.after.wg.Wait() }

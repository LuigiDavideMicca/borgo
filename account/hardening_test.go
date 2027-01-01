package account

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/jobs"
	"github.com/LuigiDavideMicca/borgo/v2/mail"
)

// a customer line is a whole /64: a client that sends each request from
// another address of its own prefix is one client all the same
func postFrom(h http.HandlerFunc, remote, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/x", strings.NewReader(body))
	r.RemoteAddr = remote
	rec := httptest.NewRecorder()
	h(rec, r)
	return rec
}

func TestOneIPv6PrefixIsOneClient(t *testing.T) {
	w := newWorld(t)
	w.verify.Who = nil
	for name, tc := range map[string]struct {
		h    http.HandlerFunc
		body string
		most int
	}{
		"request":  {w.reset.RequestHandler, `{"email":"nobody@example.org"}`, 10},
		"complete": {w.reset.CompleteHandler, `{"token":"x","password":"a new long password"}`, 10},
		"confirm":  {w.verify.ConfirmHandler, `{"token":"x"}`, 20},
	} {
		refused := 0
		for i := 0; i < tc.most+6; i++ {
			got := postFrom(tc.h, fmt.Sprintf("[2001:db8:1:2::%x]:4000", i+1), tc.body)
			if got.Code == http.StatusTooManyRequests {
				refused++
			}
		}
		if refused != 6 {
			t.Errorf("%s: %d of %d requests from one /64 were refused, not 6", name, refused, tc.most+6)
		}
		// another line is another client
		if got := postFrom(tc.h, "[2001:db8:1:3::1]:4000", tc.body); got.Code == http.StatusTooManyRequests {
			t.Errorf("%s: the neighbour's /64 is refused with it", name)
		}
	}
	w.reset.Wait()
}

type countingHasher struct{ n atomic.Int64 }

func (c *countingHasher) Hash(p string) (string, error) { c.n.Add(1); return "hashed:" + p, nil }
func (c *countingHasher) Verify(p, h string) bool       { return h == "hashed:"+p }

// what is not a token's shape is refused before a password is hashed: the
// hash is the one thing here that costs, and it is not spent on a guess that
// cannot be right
func TestWhatIsNotATokenCostsNoHash(t *testing.T) {
	w := newWorld(t)
	h := &countingHasher{}
	w.reset.Hasher = h
	for _, token := range []string{"", "x", strings.Repeat("a", 42), strings.Repeat("a", 44), strings.Repeat("!", 43)} {
		if _, err := w.reset.Complete(context.Background(), token, "a new long password"); err != ErrToken {
			t.Fatalf("%q: %v", token, err)
		}
		if got := post(w.reset.CompleteHandler, `{"token":"`+token+`","password":"a new long password"}`); got.Code != http.StatusBadRequest {
			t.Fatalf("%q: %d", token, got.Code)
		}
	}
	if n := h.n.Load(); n != 0 {
		t.Fatalf("%d passwords were hashed for tokens that could not be one", n)
	}
}

// the count of letters per address is a book with an end: filled with fifty
// thousand addresses nobody has, it still lets the letter of somebody who
// has one go
func TestABookFullOfOtherAddressesDoesNotStopALetter(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	// three times each: a key that is held is one borgo's own book of limits
	// does not let go of to make room
	for n := 0; n < 3; n++ {
		for i := 0; i < 50_000; i++ {
			if err := w.reset.Request(ctx, fmt.Sprintf("flood-%d@attacker.example", i)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := w.reset.Request(ctx, "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	if n := len(w.out.Sent()); n != 1 {
		t.Fatalf("%d letters: the account's own was not sent", n)
	}
	// and the address that is in the book is still held to its three
	for i := 0; i < 5; i++ {
		w.reset.Request(ctx, "ada@example.org")
	}
	if n := len(w.out.Sent()); n != 3 {
		t.Fatalf("%d letters to one address", n)
	}
}

// a store that sees the browser go away the moment the link is taken
type goneAfterTake struct {
	Store
	gone context.CancelFunc
}

func (g goneAfterTake) Take(ctx context.Context, purpose, hash string) (Token, bool, error) {
	t, ok, err := g.Store.Take(ctx, purpose, hash)
	g.gone()
	return t, ok, err
}

// the link is spent and the password is not yet stored: a browser that goes
// away in between must not leave the one without the other
func TestABrowserThatLeavesDoesNotBurnTheLink(t *testing.T) {
	for _, through := range []string{"Complete", "CompleteHandler"} {
		w := newWorld(t)
		ctx := context.Background()
		w.reset.Request(ctx, "ada@example.org")
		letter, _ := w.out.Last()
		token := tokenIn(t, letter, "https://app.example/reset")
		reqCtx, gone := context.WithCancel(ctx)
		w.reset.Store = goneAfterTake{w.store, gone}
		var seen error
		var deadline bool
		called := false
		w.reset.SetPassword = func(ctx context.Context, id, hash string) error {
			called, seen = true, ctx.Err()
			_, deadline = ctx.Deadline()
			return ctx.Err()
		}
		if through == "Complete" {
			if id, err := w.reset.Complete(reqCtx, token, "a new long password"); err != nil || id != "user-1" {
				t.Fatalf("%s: %q %v", through, id, err)
			}
		} else {
			r := httptest.NewRequest("POST", "/x", strings.NewReader(`{"token":"`+token+`","password":"a new long password"}`)).WithContext(reqCtx)
			r.RemoteAddr = "203.0.113.9:1234"
			rec := httptest.NewRecorder()
			w.reset.CompleteHandler(rec, r)
			if rec.Code != http.StatusNoContent {
				t.Fatalf("%s: %d %s", through, rec.Code, rec.Body)
			}
		}
		if !called || seen != nil || !deadline {
			t.Fatalf("%s: SetPassword called %v, on a context that was %v, with a deadline %v", through, called, seen, deadline)
		}
		gone()
	}
	// a browser that left before the link was looked at spends nothing
	w := newWorld(t)
	w.reset.Request(context.Background(), "ada@example.org")
	letter, _ := w.out.Last()
	token := tokenIn(t, letter, "https://app.example/reset")
	left, gone := context.WithCancel(context.Background())
	gone()
	if _, err := w.reset.Complete(left, token, "a new long password"); err == nil {
		t.Fatal("a reset for nobody went through")
	}
	if _, err := w.reset.Complete(context.Background(), token, "a new long password"); err != nil {
		t.Fatalf("the link was spent for a browser that had left: %v", err)
	}
}

// the slots are for hashing: a database that is slow to store the password
// holds none of them, or a few slow resets would be every sign-in refused
func TestStoringThePasswordHoldsNoHashSlot(t *testing.T) {
	w := newWorld(t)
	n := 2*runtime.NumCPU() + 2
	w.reset.Lookup = func(_ context.Context, email string) (string, string, bool, error) {
		return "id-of-" + email, email, true, nil
	}
	var storing atomic.Int64
	release := make(chan struct{})
	w.reset.SetPassword = func(context.Context, string, string) error {
		storing.Add(1)
		<-release
		return nil
	}
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		email := fmt.Sprintf("u%d@example.org", i)
		if err := w.reset.Request(context.Background(), email); err != nil {
			t.Fatal(err)
		}
		letter, _ := w.out.Last()
		token := tokenIn(t, letter, "https://app.example/reset")
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			postFrom(w.reset.CompleteHandler, fmt.Sprintf("198.51.100.%d:1", i+1), `{"token":"`+token+`","password":"a new long password"}`)
		}(i)
	}
	deadline := time.Now().Add(30 * time.Second)
	for storing.Load() < int64(n) && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	got := storing.Load()
	close(release)
	wg.Wait()
	if got != int64(n) {
		t.Fatalf("%d of %d resets were storing at once: the others waited for a hash slot held by a database call", got, n)
	}
}

// three letters an hour is for the account, not for each way its address
// can be spelled: a database that takes ada+1@ and ada+2@ - or Ada@ and
// ada@ - for one account must not make its inbox a target
func TestOneAccountIsWrittenToThreeTimesHoweverItIsSpelled(t *testing.T) {
	w := newWorld(t)
	w.reset.Lookup = func(_ context.Context, email string) (string, string, bool, error) {
		if strings.HasPrefix(email, "ada") && strings.HasSuffix(email, "@example.org") {
			return "user-1", "ada@example.org", true, nil
		}
		return "", "", false, nil
	}
	for i := 0; i < 40; i++ {
		if err := w.reset.Request(context.Background(), fmt.Sprintf("ada+%d@example.org", i)); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(w.out.Sent()); n != 3 {
		t.Fatalf("%d letters to one account in an hour, by forty spellings of its address", n)
	}
}

// a store that keeps every link it is given, as a table with no unique
// index on the account would
type keepAll struct {
	mu     sync.Mutex
	tokens []Token
}

func (k *keepAll) Put(_ context.Context, t Token) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.tokens = append(k.tokens, t)
	return nil
}

func (k *keepAll) Take(_ context.Context, purpose, hash string) (Token, bool, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for i, t := range k.tokens {
		if t.Purpose == purpose && t.Hash == hash {
			k.tokens = append(k.tokens[:i], k.tokens[i+1:]...)
			return t, true, nil
		}
	}
	return Token{}, false, nil
}

func (k *keepAll) Revoke(_ context.Context, purpose, account string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	kept := k.tokens[:0]
	for _, t := range k.tokens {
		if t.Purpose != purpose || t.Account != account {
			kept = append(kept, t)
		}
	}
	k.tokens = kept
	return nil
}

// a reset link that is in an inbox when the password or the address changes
// some other way is a key that still fits
func TestALinkIsRevokedWhenTheAccountChanges(t *testing.T) {
	ctx := context.Background()
	ask := func(w *world) string {
		t.Helper()
		if err := w.reset.Request(ctx, "ada@example.org"); err != nil {
			t.Fatal(err)
		}
		letter, _ := w.out.Last()
		return tokenIn(t, letter, "https://app.example/reset")
	}
	// the app changed the password itself, and says so
	w := newWorld(t)
	token := ask(w)
	if err := w.reset.Revoke(ctx, "user-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := w.reset.Complete(ctx, token, "a new long password"); err != ErrToken {
		t.Fatalf("after Revoke: %v", err)
	}
	// another account's link is not touched
	token = ask(w)
	w.reset.Revoke(ctx, "user-2")
	if _, err := w.reset.Complete(ctx, token, "a new long password"); err != nil {
		t.Fatalf("revoking another account's: %v", err)
	}

	// an address confirmed - a new one, after a change - ends the reset link
	// that went to the address before it
	w = newWorld(t)
	token = ask(w)
	if err := w.verify.Send(ctx, "user-1", "ada@new.example"); err != nil {
		t.Fatal(err)
	}
	letter, _ := w.out.Last()
	if _, _, err := w.verify.Confirm(ctx, tokenIn(t, letter, "https://app.example/confirm")); err != nil {
		t.Fatal(err)
	}
	if _, err := w.reset.Complete(ctx, token, "a new long password"); err != ErrToken {
		t.Fatalf("after the address changed: %v", err)
	}
	// and Verify revokes its own
	if err := w.verify.Send(ctx, "user-1", "ada@new.example"); err != nil {
		t.Fatal(err)
	}
	letter, _ = w.out.Last()
	if err := w.verify.Revoke(ctx, "user-1"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := w.verify.Confirm(ctx, tokenIn(t, letter, "https://app.example/confirm")); err != ErrToken {
		t.Fatalf("a confirmation after Revoke: %v", err)
	}

	// a reset that went through leaves no other link of the account's, even
	// in a store that kept them all
	w = newWorld(t)
	all := &keepAll{}
	w.reset.Store = all
	first := ask(w)
	second := ask(w)
	if _, err := w.reset.Complete(ctx, second, "a new long password"); err != nil {
		t.Fatal(err)
	}
	if _, err := w.reset.Complete(ctx, first, "the attacker's password"); err != ErrToken {
		t.Fatalf("an older link after a reset: %v", err)
	}
}

// a link in a mailbox is one factor: an account that signs in with two is
// not signed in by it
func TestAResetDoesNotSignInPastASecondFactor(t *testing.T) {
	for name, tc := range map[string]struct {
		second   func(context.Context, string) (bool, error)
		signedIn bool
	}{
		"none declared": {nil, true},
		"has none":      {func(context.Context, string) (bool, error) { return false, nil }, true},
		"has one":       {func(context.Context, string) (bool, error) { return true, nil }, false},
		"cannot tell":   {func(context.Context, string) (bool, error) { return false, context.DeadlineExceeded }, false},
	} {
		w := newWorld(t)
		w.reset.SignIn = func(_ context.Context, id string) (any, error) { return me{ID: id}, nil }
		w.reset.SecondFactor = tc.second
		w.reset.Request(context.Background(), "ada@example.org")
		letter, _ := w.out.Last()
		got := post(w.reset.CompleteHandler, `{"token":"`+tokenIn(t, letter, "https://app.example/reset")+`","password":"a new long password"}`)
		if got.Code != http.StatusNoContent || w.hashes["user-1"] == "" {
			t.Fatalf("%s: %d %s", name, got.Code, got.Body)
		}
		r := httptest.NewRequest("GET", "/", nil)
		for _, c := range got.Result().Cookies() {
			if c.MaxAge >= 0 {
				r.AddCookie(c)
			}
		}
		if who, ok := borgo.GetSession[me](r); ok != tc.signedIn {
			t.Fatalf("%s: signed in %v as %+v", name, ok, who)
		}
	}
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// what fails after the answer is logged, and a mail server's refusal names
// the mailbox: the log is not a list of who asked for a reset
func TestTheLogDoesNotNameWhoAsked(t *testing.T) {
	var log lockedBuffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(old)
	w := newWorld(t)
	w.out.Fail = func(mail.Message) error {
		return errors.New("mail: rejected: RCPT TO: 550 5.1.1 <ada@example.org>: Recipient address rejected")
	}
	if got := post(w.reset.RequestHandler, `{"email":"ada@example.org"}`); got.Code != http.StatusAccepted {
		t.Fatal(got.Code)
	}
	w.reset.Wait()
	w.verify.Who = func(*http.Request) (string, string, bool) { return "user-1", "ada@example.org", true }
	if got := post(w.verify.ResendHandler, ``); got.Code != http.StatusAccepted {
		t.Fatal(got.Code)
	}
	w.verify.Wait()
	said := log.String()
	if strings.Count(said, "550") != 2 {
		t.Fatalf("the two failures are not both in the log: %s", said)
	}
	if strings.Contains(said, "ada@") {
		t.Fatalf("the log names the mailbox: %s", said)
	}
}

// the jobs table, as far as an enqueue goes: what was written to it
type written struct {
	mu   sync.Mutex
	rows []string
}

func (w *written) ExecContext(_ context.Context, _ string, args ...any) (sql.Result, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.rows = append(w.rows, fmt.Sprint(args...))
	return driver.RowsAffected(1), nil
}

// a reset letter is a key to the account, and a queued letter is a row of a
// table until it is sent: through a queue that keeps it as it is, neither
// letter goes unless the app says in so many words that it may
func TestALinkIsNotQueuedInTheClear(t *testing.T) {
	ctx := context.Background()
	w := newWorld(t)
	table := &written{}
	q := jobs.New(nil)
	queued := mail.Queue(q, table, w.out, mail.QueueOptions{})
	w.reset.Mailer, w.verify.Mailer = queued, queued

	if err := w.reset.Usable(); err == nil || !strings.Contains(err.Error(), "Seal") || !strings.Contains(err.Error(), "AllowPlaintextQueue") {
		t.Fatalf("a Reset over a queue that is not sealed: %v", err)
	}
	if err := w.verify.Usable(); err == nil || !strings.Contains(err.Error(), "AllowPlaintextQueue") {
		t.Fatalf("a Verify over a queue that is not sealed: %v", err)
	}
	if err := w.reset.Request(ctx, "ada@example.org"); err == nil {
		t.Fatal("a reset letter was queued in the clear")
	}
	if err := w.verify.Send(ctx, "user-1", "ada@example.org"); err == nil {
		t.Fatal("a confirmation was queued in the clear")
	}
	if len(table.rows) != 0 || len(w.store.all()) != 0 {
		t.Fatalf("%d rows written, %d links kept", len(table.rows), len(w.store.all()))
	}

	// said in so many words
	w.reset.AllowPlaintextQueue, w.verify.AllowPlaintextQueue = true, true
	if err := w.reset.Request(ctx, "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	if err := w.verify.Send(ctx, "user-1", "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	if len(table.rows) != 2 || !strings.Contains(table.rows[0], "https://app.example/reset?token=") {
		t.Fatalf("%v", table.rows)
	}

	// sealed, it goes with nothing said
	w = newWorld(t)
	table = &written{}
	q = jobs.New(nil)
	q.Seal = func(_, _, p string) (string, error) { return "sealed", nil }
	q.Open = func(_, _, p string) (string, error) { return p, nil }
	queued = mail.Queue(q, table, w.out, mail.QueueOptions{})
	w.reset.Mailer, w.verify.Mailer = queued, queued
	if err := w.reset.Request(ctx, "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	if err := w.verify.Send(ctx, "user-1", "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	if len(table.rows) != 2 || strings.Contains(table.rows[0], "token=") {
		t.Fatalf("%v", table.rows)
	}
}

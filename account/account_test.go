package account

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/mail"
	"github.com/LuigiDavideMicca/borgo/v2/mail/mailtest"
)

type me struct {
	ID string `json:"id"`
}

type world struct {
	out     *mailtest.Recorder
	store   *MemoryStore
	reset   *Reset
	verify  *Verify
	mu      sync.Mutex
	hashes  map[string]string // id -> password hash
	ended   map[string]int    // id -> times its sessions were ended
	checked map[string]string // id -> confirmed address
	now     time.Time
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Setenv("SESSION_SECRET", "a-test-secret-that-is-long-enough-to-sign")
	w := &world{out: &mailtest.Recorder{}, store: NewMemoryStore(), hashes: map[string]string{}, ended: map[string]int{}, checked: map[string]string{}, now: time.Now()}
	clock := func() time.Time { w.mu.Lock(); defer w.mu.Unlock(); return w.now }
	w.store.now = clock
	w.reset = &Reset{
		Mailer: w.out, Store: w.store, URL: "https://app.example/reset",
		Lookup: func(_ context.Context, email string) (string, string, bool, error) {
			// as a database with a case-insensitive column finds it
			if strings.EqualFold(email, "ada@example.org") {
				return "user-1", "ada@example.org", true, nil
			}
			if email == "broken@example.org" {
				return "", "", false, errors.New("the database is away")
			}
			if email == "norecord@example.org" {
				return "user-9", "", true, nil
			}
			return "", "", false, nil
		},
		SetPassword: func(_ context.Context, id, hash string) error {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.hashes[id] = hash
			w.ended[id]++
			return nil
		},
		Hasher: plainHasher{},
		now:    clock,
	}
	w.verify = &Verify{
		Mailer: w.out, Store: w.store, URL: "https://app.example/confirm",
		Confirmed: func(_ context.Context, id, email string) error {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.checked[id] = email
			return nil
		},
		now: clock,
	}
	return w
}

func (w *world) later(d time.Duration) { w.mu.Lock(); w.now = w.now.Add(d); w.mu.Unlock() }

// a hasher that costs nothing: these tests are not about PBKDF2
type plainHasher struct{}

func (plainHasher) Hash(p string) (string, error) { return "hashed:" + p, nil }
func (plainHasher) Verify(p, h string) bool       { return h == "hashed:"+p }

func tokenIn(t *testing.T, m mail.Message, base string) string {
	t.Helper()
	for _, link := range mailtest.Links(m) {
		if strings.HasPrefix(link, base+"?") {
			u, err := url.Parse(link)
			if err != nil {
				t.Fatal(err)
			}
			return u.Query().Get("token")
		}
	}
	t.Fatalf("no link to %s in %+v", base, m)
	return ""
}

func TestAResetIsALetterWithALinkThatWorksOnce(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	if err := w.reset.Request(ctx, " Ada@Example.org "); err != nil {
		t.Fatal(err)
	}
	// to the address the account has, not to the spelling that was typed
	letter, ok := w.out.Last()
	if !ok || len(letter.To) != 1 || letter.To[0] != "ada@example.org" || letter.Subject == "" {
		t.Fatalf("%+v", w.out.Sent())
	}
	token := tokenIn(t, letter, "https://app.example/reset")
	if len(token) < 43 {
		t.Fatalf("a token of %d characters", len(token))
	}
	// at rest there is a hash of it, and nothing that opens an account
	for _, kept := range w.store.all() {
		if strings.Contains(kept.Hash, token) || kept.Hash == "" || kept.Account != "user-1" || kept.Purpose != "reset" {
			t.Fatalf("%+v", kept)
		}
	}
	// a password the rule refuses does not spend the link
	if _, err := w.reset.Complete(ctx, token, "short"); !errors.Is(err, ErrPassword) {
		t.Fatalf("%v", err)
	}
	id, err := w.reset.Complete(ctx, token, "a new long password")
	if err != nil || id != "user-1" || w.hashes["user-1"] != "hashed:a new long password" || w.ended["user-1"] != 1 {
		t.Fatalf("%q %v %v %v", id, err, w.hashes, w.ended)
	}
	if _, err := w.reset.Complete(ctx, token, "another long password"); !errors.Is(err, ErrToken) || w.hashes["user-1"] != "hashed:a new long password" {
		t.Fatalf("the link worked twice: %v", err)
	}
}

func TestALinkThatIsNotTheOneIsRefused(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	fresh := func() string {
		w.out.Reset()
		if err := w.reset.Request(ctx, "ada@example.org"); err != nil {
			t.Fatal(err)
		}
		letter, _ := w.out.Last()
		return tokenIn(t, letter, "https://app.example/reset")
	}
	token := fresh()
	// a token may begin with any letter, this one too
	other := "B"
	if token[0] == 'B' {
		other = "C"
	}
	for name, bad := range map[string]string{"empty": "", "another": strings.Repeat("A", 43), "cut": token[:20], "longer": token + "A",
		"one character off": other + token[1:], "huge": strings.Repeat("x", 100000), "not base64": "!!!" + token[3:]} {
		if _, err := w.reset.Complete(ctx, bad, "a new long password"); !errors.Is(err, ErrToken) {
			t.Errorf("%s: %v", name, err)
		}
	}
	// an hour and a minute later it is over
	w.later(61 * time.Minute)
	if _, err := w.reset.Complete(ctx, token, "a new long password"); !errors.Is(err, ErrToken) {
		t.Fatalf("an old link: %v", err)
	}
	// asking again ends the link asked for before
	first := fresh()
	second := fresh()
	if _, err := w.reset.Complete(ctx, first, "a new long password"); !errors.Is(err, ErrToken) {
		t.Fatalf("the earlier of two links: %v", err)
	}
	// a link that confirms an address does not reset a password, nor the reverse
	if err := w.verify.Send(ctx, "user-1", "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	letter, _ := w.out.Last()
	confirm := tokenIn(t, letter, "https://app.example/confirm")
	if _, err := w.reset.Complete(ctx, confirm, "a new long password"); !errors.Is(err, ErrToken) {
		t.Fatalf("a confirmation link reset a password: %v", err)
	}
	if _, _, err := w.verify.Confirm(ctx, second); !errors.Is(err, ErrToken) {
		t.Fatalf("a reset link confirmed an address: %v", err)
	}
	if len(w.hashes) != 0 {
		t.Fatalf("a password was set: %v", w.hashes)
	}
	// each of them still works for what it is
	if _, err := w.reset.Complete(ctx, second, "a new long password"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := w.verify.Confirm(ctx, confirm); err != nil {
		t.Fatal(err)
	}
}

func TestOneLinkUsedByManyAtOnceWorksForOne(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	w.reset.Request(ctx, "ada@example.org")
	letter, _ := w.out.Last()
	token := tokenIn(t, letter, "https://app.example/reset")
	var worked atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := w.reset.Complete(ctx, token, "a new long password"); err == nil {
				worked.Add(1)
			} else if !errors.Is(err, ErrToken) {
				t.Errorf("%v", err)
			}
		}()
	}
	wg.Wait()
	if worked.Load() != 1 || w.ended["user-1"] != 1 {
		t.Fatalf("%d of 40 worked, %d resets", worked.Load(), w.ended["user-1"])
	}
}

func TestAnAddressNobodyHasIsNoLetterAndNoError(t *testing.T) {
	w := newWorld(t)
	if err := w.reset.Request(context.Background(), "nobody@example.org"); err != nil {
		t.Fatal(err)
	}
	if err := w.reset.Request(context.Background(), "not an address"); err != nil {
		t.Fatal(err)
	}
	if len(w.out.Sent()) != 0 || len(w.store.all()) != 0 {
		t.Fatalf("%v %v", w.out.Sent(), w.store.all())
	}
	if err := w.reset.Request(context.Background(), "broken@example.org"); err == nil {
		t.Fatal("a lookup that failed was not said")
	}
	// an account found with no address on record: nothing goes to the typed one
	if err := w.reset.Request(context.Background(), "norecord@example.org"); err == nil || len(w.out.Sent()) != 0 || len(w.store.all()) != 0 {
		t.Fatalf("%v %v", err, w.out.Sent())
	}
}

func post(h http.HandlerFunc, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/x", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = "203.0.113.9:1234"
	for _, c := range cookies {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	h(w, r)
	return w
}

func TestAskingSaysNothingOfWhoHasAnAccount(t *testing.T) {
	w := newWorld(t)
	// the mail server is slow: a letter takes as long as the test lets it
	release := make(chan struct{})
	w.out.Fail = func(mail.Message) error { <-release; return nil }
	began := time.Now()
	known := post(w.reset.RequestHandler, `{"email":"ada@example.org"}`)
	unknown := post(w.reset.RequestHandler, `{"email":"nobody@example.org"}`)
	malformed := post(w.reset.RequestHandler, `{"email":"not an address"}`)
	failing := post(w.reset.RequestHandler, `{"email":"broken@example.org"}`)
	// answered before the letter was sent: how long the answer takes says
	// nothing of whether there was a letter to send
	if time.Since(began) > 10*time.Second {
		t.Fatalf("the answers waited for the mail server: %v", time.Since(began))
	}
	for name, got := range map[string]*httptest.ResponseRecorder{"unknown": unknown, "malformed": malformed, "failing": failing} {
		if got.Code != known.Code || got.Body.String() != known.Body.String() || got.Header().Get("Content-Type") != known.Header().Get("Content-Type") {
			t.Errorf("%s is told apart: %d %q against %d %q", name, got.Code, got.Body, known.Code, known.Body)
		}
	}
	if known.Code != http.StatusAccepted {
		t.Errorf("%d", known.Code)
	}
	close(release)
	w.reset.Wait()
	if len(w.out.Sent()) != 1 {
		t.Fatalf("%d letters", len(w.out.Sent()))
	}
	for _, bad := range []string{``, `{`, `[]`, `{"email":7}`, `{"email":"` + strings.Repeat("a", 5000) + `"}`} {
		if got := post(w.reset.RequestHandler, bad); got.Code != http.StatusBadRequest {
			t.Errorf("%q: %d", bad, got.Code)
		}
	}
	r := httptest.NewRequest("GET", "/x", nil)
	rec := httptest.NewRecorder()
	w.reset.RequestHandler(rec, r)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d", rec.Code)
	}
}

func TestAskingIsLimitedByAddressAndByClient(t *testing.T) {
	w := newWorld(t)
	// one address is written to three times an hour, whoever asks - and the
	// fourth asking is answered like the first
	for i := 0; i < 5; i++ {
		r := httptest.NewRequest("POST", "/x", strings.NewReader(`{"email":"ada@example.org"}`))
		r.RemoteAddr = "203.0.113." + string(rune('1'+i)) + ":99"
		rec := httptest.NewRecorder()
		w.reset.RequestHandler(rec, r)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("request %d: %d", i, rec.Code)
		}
	}
	w.reset.Wait()
	if n := len(w.out.Sent()); n != 3 {
		t.Fatalf("%d letters to one address in an hour", n)
	}
	// one client asks ten times in a quarter of an hour, for any address
	codes := map[int]int{}
	for i := 0; i < 14; i++ {
		codes[post(w.reset.RequestHandler, `{"email":"nobody@example.org"}`).Code]++
	}
	if codes[http.StatusAccepted] != 10 || codes[http.StatusTooManyRequests] != 4 {
		t.Fatalf("%v", codes)
	}
	// a store of limits that fails lets nobody through
	w.reset.Wait()
	w.reset.Limits = failingLimits{}
	if got := post(w.reset.RequestHandler, `{"email":"ada@example.org"}`); got.Code != http.StatusServiceUnavailable || got.Header().Get("Retry-After") == "" {
		t.Fatalf("%d", got.Code)
	}
	if got := post(w.reset.CompleteHandler, `{"token":"x","password":"a new long password"}`); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("%d", got.Code)
	}
}

type failingLimits struct{}

func (failingLimits) Take(context.Context, string, int, time.Duration) (time.Duration, error) {
	return 0, errors.New("the store is away")
}

func TestTheHandlerSetsThePasswordAndEndsTheSession(t *testing.T) {
	w := newWorld(t)
	w.reset.Request(context.Background(), "ada@example.org")
	letter, _ := w.out.Last()
	token := tokenIn(t, letter, "https://app.example/reset")
	body := func(token, password string) string {
		raw, _ := json.Marshal(map[string]string{"token": token, "password": password})
		return string(raw)
	}
	// the browser is signed in as somebody: after the reset that session is not kept
	old := httptest.NewRecorder()
	if err := borgo.SetSession(old, me{ID: "somebody-else"}, time.Hour); err != nil {
		t.Fatal(err)
	}
	if got := post(w.reset.CompleteHandler, body(token, "short"), old.Result().Cookies()...); got.Code != http.StatusUnprocessableEntity || !strings.Contains(got.Body.String(), `"password"`) {
		t.Fatalf("%d %s", got.Code, got.Body)
	}
	if got := post(w.reset.CompleteHandler, body("wrong"+token[5:], "a new long password")); got.Code != http.StatusBadRequest || !strings.Contains(got.Body.String(), `"invalid_token"`) {
		t.Fatalf("%d %s", got.Code, got.Body)
	}
	got := post(w.reset.CompleteHandler, body(token, "a new long password"), old.Result().Cookies()...)
	if got.Code != http.StatusNoContent || w.hashes["user-1"] != "hashed:a new long password" || w.ended["user-1"] != 1 {
		t.Fatalf("%d %s %v", got.Code, got.Body, w.hashes)
	}
	cleared := false
	for _, c := range got.Result().Cookies() {
		if c.Name == "borgo_session" && c.MaxAge < 0 {
			cleared = true
		}
	}
	if !cleared {
		t.Fatalf("the session of the browser that reset was kept: %v", got.Result().Cookies())
	}
	if again := post(w.reset.CompleteHandler, body(token, "a new long password")); again.Code != http.StatusBadRequest {
		t.Fatalf("twice: %d", again.Code)
	}

	// with SignIn, the reset ends in a session of the account's own
	w.reset.SignIn = func(_ context.Context, id string) (any, error) { return me{ID: id}, nil }
	w.reset.Request(context.Background(), "ada@example.org")
	letter, _ = w.out.Last()
	got = post(w.reset.CompleteHandler, body(tokenIn(t, letter, "https://app.example/reset"), "yet another password"), old.Result().Cookies()...)
	if got.Code != http.StatusNoContent {
		t.Fatalf("%d %s", got.Code, got.Body)
	}
	r := httptest.NewRequest("GET", "/", nil)
	for _, c := range got.Result().Cookies() {
		if c.MaxAge >= 0 {
			r.AddCookie(c)
		}
	}
	if who, ok := borgo.GetSession[me](r); !ok || who.ID != "user-1" {
		t.Fatalf("signed in as %+v %v", who, ok)
	}
	// SetPassword failing is said, and nothing is signed in
	w.reset.SetPassword = func(context.Context, string, string) error { return errors.New("the database is away") }
	w.reset.Request(context.Background(), "ada@example.org")
	letter, _ = w.out.Last()
	got = post(w.reset.CompleteHandler, body(tokenIn(t, letter, "https://app.example/reset"), "yet another password"))
	if got.Code != http.StatusInternalServerError || len(got.Result().Cookies()) != 0 {
		t.Fatalf("%d %v", got.Code, got.Result().Cookies())
	}
}

func TestAnAddressIsConfirmedByItsLinkOnce(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	if err := w.verify.Send(ctx, "user-1", "ada@example.org"); err != nil {
		t.Fatal(err)
	}
	letter, _ := w.out.Last()
	token := tokenIn(t, letter, "https://app.example/confirm")
	if letter.To[0] != "ada@example.org" {
		t.Fatalf("%+v", letter)
	}
	if got := post(w.verify.ConfirmHandler, `{"token":"`+token[:10]+`"}`); got.Code != http.StatusBadRequest || len(w.checked) != 0 {
		t.Fatalf("%d", got.Code)
	}
	if got := post(w.verify.ConfirmHandler, `{"token":"`+token+`"}`); got.Code != http.StatusNoContent || w.checked["user-1"] != "ada@example.org" {
		t.Fatalf("%d %v", got.Code, w.checked)
	}
	if got := post(w.verify.ConfirmHandler, `{"token":"`+token+`"}`); got.Code != http.StatusBadRequest {
		t.Fatalf("twice: %d", got.Code)
	}
	// a day and a minute later a link is over
	w.verify.Send(ctx, "user-2", "bob@example.org")
	letter, _ = w.out.Last()
	w.later(24*time.Hour + time.Minute)
	if _, _, err := w.verify.Confirm(ctx, tokenIn(t, letter, "https://app.example/confirm")); !errors.Is(err, ErrToken) {
		t.Fatalf("%v", err)
	}
	// an address that cannot be written to is said, to the app that asked
	if err := w.verify.Send(ctx, "user-3", "x\r\nBcc: eve@example.org"); !errors.Is(err, mail.ErrInvalid) {
		t.Fatalf("%v", err)
	}
	// the letter not sent leaves no link behind
	w.out.Fail = func(mail.Message) error { return errors.New("away") }
	before := len(w.store.all())
	if err := w.verify.Send(ctx, "user-4", "dan@example.org"); err == nil || len(w.store.all()) != before {
		t.Fatalf("%v, %d links", err, len(w.store.all()))
	}
}

func TestResendIsForWhoIsSignedInAndIsLimited(t *testing.T) {
	w := newWorld(t)
	w.verify.Who = func(r *http.Request) (string, string, bool) {
		if r.Header.Get("X-User") == "" {
			return "", "", false
		}
		return r.Header.Get("X-User"), "ada@example.org", true
	}
	call := func(user string) int {
		r := httptest.NewRequest("POST", "/x", nil)
		r.RemoteAddr = "203.0.113.9:1"
		if user != "" {
			r.Header.Set("X-User", user)
		}
		rec := httptest.NewRecorder()
		w.verify.ResendHandler(rec, r)
		return rec.Code
	}
	if code := call(""); code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", code)
	}
	codes := map[int]int{}
	for i := 0; i < 5; i++ {
		codes[call("user-1")]++
	}
	w.verify.Wait()
	if codes[http.StatusAccepted] != 3 || codes[http.StatusTooManyRequests] != 2 || len(w.out.Sent()) != 3 {
		t.Fatalf("%v, %d letters", codes, len(w.out.Sent()))
	}
	// only the latest link works
	sent := w.out.Sent()
	if _, _, err := w.verify.Confirm(context.Background(), tokenIn(t, sent[0], "https://app.example/confirm")); !errors.Is(err, ErrToken) {
		t.Fatalf("%v", err)
	}
	if _, _, err := w.verify.Confirm(context.Background(), tokenIn(t, sent[2], "https://app.example/confirm")); err != nil {
		t.Fatal(err)
	}
	w.verify.Who = nil
	if code := call("user-1"); code != http.StatusNotFound {
		t.Fatalf("no Who: %d", code)
	}
}

// Two letters for one account, asked for at once, with a mail server that
// holds the first until the second has reached it - or, when the second waits
// its turn as it must, for a moment: whichever letter leaves last carries the
// link that works, and the other one's is over.
func TestOfTwoLettersAtOnceTheLastToLeaveHasTheLinkThatWorks(t *testing.T) {
	ctx := context.Background()
	slowFirst := func(w *world) {
		var calls atomic.Int32
		second := make(chan struct{})
		w.out.Fail = func(mail.Message) error {
			switch calls.Add(1) {
			case 1:
				select {
				case <-second:
				case <-time.After(300 * time.Millisecond):
				}
			case 2:
				close(second)
			}
			return nil
		}
	}
	twice := func(send func() error) {
		t.Helper()
		var wg sync.WaitGroup
		errs := make([]error, 2)
		for i := range errs {
			wg.Add(1)
			go func() { defer wg.Done(); errs[i] = send() }()
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Run("confirmation", func(t *testing.T) {
		w := newWorld(t)
		slowFirst(w)
		twice(func() error { return w.verify.Send(ctx, "user-1", "ada@example.org") })
		sent := w.out.Sent()
		if len(sent) != 2 {
			t.Fatalf("%d letters", len(sent))
		}
		if _, _, err := w.verify.Confirm(ctx, tokenIn(t, sent[0], "https://app.example/confirm")); !errors.Is(err, ErrToken) {
			t.Fatalf("the first letter's link: %v", err)
		}
		if _, _, err := w.verify.Confirm(ctx, tokenIn(t, sent[1], "https://app.example/confirm")); err != nil {
			t.Fatalf("the last letter's link: %v", err)
		}
	})
	t.Run("reset", func(t *testing.T) {
		w := newWorld(t)
		slowFirst(w)
		twice(func() error { return w.reset.Request(ctx, "ada@example.org") })
		sent := w.out.Sent()
		if len(sent) != 2 {
			t.Fatalf("%d letters", len(sent))
		}
		if _, err := w.reset.Complete(ctx, tokenIn(t, sent[0], "https://app.example/reset"), "a new long password"); !errors.Is(err, ErrToken) {
			t.Fatalf("the first letter's link: %v", err)
		}
		if _, err := w.reset.Complete(ctx, tokenIn(t, sent[1], "https://app.example/reset"), "a new long password"); err != nil {
			t.Fatalf("the last letter's link: %v", err)
		}
	})
}

func TestWhatIsNotSetIsSaidAtBoot(t *testing.T) {
	w := newWorld(t)
	if err := w.reset.Usable(); err != nil {
		t.Fatal(err)
	}
	if err := w.verify.Usable(); err != nil {
		t.Fatal(err)
	}
	for name, r := range map[string]*Reset{
		"no mailer": {Store: w.store, URL: "https://a.example/r", Lookup: w.reset.Lookup, SetPassword: w.reset.SetPassword},
		"no store":  {Mailer: w.out, URL: "https://a.example/r", Lookup: w.reset.Lookup, SetPassword: w.reset.SetPassword},
		"no url":    {Mailer: w.out, Store: w.store, Lookup: w.reset.Lookup, SetPassword: w.reset.SetPassword},
		"http url":  {Mailer: w.out, Store: w.store, URL: "http://a.example/r", Lookup: w.reset.Lookup, SetPassword: w.reset.SetPassword},
		"no lookup": {Mailer: w.out, Store: w.store, URL: "https://a.example/r", SetPassword: w.reset.SetPassword},
		"no set":    {Mailer: w.out, Store: w.store, URL: "https://a.example/r", Lookup: w.reset.Lookup},
	} {
		if r.Usable() == nil {
			t.Errorf("%s is usable", name)
		}
		if err := r.Request(context.Background(), "ada@example.org"); err == nil {
			t.Errorf("%s: asked all the same", name)
		}
	}
	if (&Verify{Mailer: w.out, Store: w.store, URL: "https://a.example/c"}).Usable() == nil {
		t.Error("a Verify with no Confirmed is usable")
	}
	local := &Reset{Mailer: w.out, Store: w.store, URL: "http://localhost:3000/reset", Lookup: w.reset.Lookup, SetPassword: w.reset.SetPassword}
	if err := local.Usable(); err != nil {
		t.Errorf("http on this machine: %v", err)
	}
}

func TestTheMemoryStoreKeepsOneLinkPerPurposeAndAccount(t *testing.T) {
	s := NewMemoryStore()
	ctx := context.Background()
	exp := time.Now().Add(time.Hour)
	s.Put(ctx, Token{Purpose: "reset", Account: "a", Hash: "h1", Expires: exp})
	s.Put(ctx, Token{Purpose: "reset", Account: "a", Hash: "h2", Expires: exp})
	s.Put(ctx, Token{Purpose: "confirm", Account: "a", Hash: "h3", Expires: exp})
	s.Put(ctx, Token{Purpose: "reset", Account: "b", Hash: "h4", Expires: time.Now().Add(-time.Second)})
	if _, ok, _ := s.Take(ctx, "reset", "h1"); ok {
		t.Error("the earlier link of the account was kept")
	}
	if _, ok, _ := s.Take(ctx, "confirm", "h2"); ok {
		t.Error("a link was taken for another purpose")
	}
	if tok, ok, _ := s.Take(ctx, "reset", "h2"); !ok || tok.Account != "a" {
		t.Error("the link is gone")
	}
	if _, ok, _ := s.Take(ctx, "reset", "h2"); ok {
		t.Error("taken twice")
	}
	if _, ok, _ := s.Take(ctx, "reset", "h4"); ok {
		t.Error("a link past its time was taken")
	}
	if _, ok, _ := s.Take(ctx, "confirm", "h3"); !ok {
		t.Error("another purpose's link went with it")
	}
}

func FuzzToken(f *testing.F) {
	f.Add("")
	f.Add(strings.Repeat("A", 43))
	f.Add("../../etc/passwd")
	f.Add("%00\x00\r\n")
	f.Fuzz(func(t *testing.T, token string) {
		w := &Reset{Store: NewMemoryStore(), Mailer: &mailtest.Recorder{}, URL: "https://a.example/r", Hasher: plainHasher{},
			Lookup:      func(context.Context, string) (string, string, bool, error) { return "", "", false, nil },
			SetPassword: func(context.Context, string, string) error { t.Fatal("a password was set"); return nil }}
		if _, err := w.Complete(context.Background(), token, "a new long password"); !errors.Is(err, ErrToken) {
			t.Fatalf("%q: %v", token, err)
		}
		// whatever is typed, what is looked up is a hash of fixed shape, or nothing
		if h := hashToken(token); h != "" && len(h) != 64 {
			t.Fatalf("%q hashes to %q", token, h)
		}
	})
}

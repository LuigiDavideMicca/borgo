package account

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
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

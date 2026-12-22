package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLoginOfAnAccountWithNoPasswordCostsAHash(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 40))
	hasher := &seenHasher{}
	a := &Auth[string]{Hasher: hasher, Lookup: func(_ context.Context, name string) (string, string, error) { return name, "", nil }}
	for _, password := range []string{"guess", "borgo-timing-equalizer"} {
		hasher.verified = ""
		r := httptest.NewRequest("POST", "/api/login", strings.NewReader(`{"username":"ada","password":"`+password+`"}`))
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		a.LoginHandler(rec, r)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("answered %d", rec.Code)
		}
		if hasher.verified == "" {
			t.Error("the password was checked against nothing, which takes no time")
		}
	}
}

type seenHasher struct{ verified string }

func (*seenHasher) Hash(p string) (string, error) { return "hash:" + p, nil }

func (h *seenHasher) Verify(p, hash string) bool {
	h.verified = hash
	return hash == "hash:"+p
}

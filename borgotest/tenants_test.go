package borgotest

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// said is a testing.TB that keeps what fails
type said struct {
	testing.TB
	errors []string
}

func (s *said) Errorf(f string, a ...any) { s.errors = append(s.errors, fmt.Sprintf(f, a...)) }
func (s *said) Helper()                   {}

func TestTenantsFindsAnAnswerThatHoldsAnothersData(t *testing.T) {
	tenant.Set(true)
	defer tenant.Set(false)
	rows := map[string]string{"acme": "ACME-1", "globex": "GLOBEX-1"}
	marks := map[string][]string{"acme": {"ACME-1"}, "globex": {"GLOBEX-1"}}
	ask := func() *http.Request { return Request(t, "GET /api/rows", nil) }
	var kept string
	for name, c := range map[string]struct {
		h     http.HandlerFunc
		wrong int
	}{
		"right": {func(w http.ResponseWriter, r *http.Request) {
			of, _ := borgo.TenantOf(r)
			io.WriteString(w, rows[of.ID])
		}, 0},
		"a query with no tenant_id": {func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, rows) }, 4},
		"a cache under one key": {func(w http.ResponseWriter, r *http.Request) {
			if kept == "" {
				of, _ := borgo.TenantOf(r)
				kept = rows[of.ID]
			}
			io.WriteString(w, kept)
		}, 4},
		"in a header": {func(w http.ResponseWriter, r *http.Request) {
			of, _ := borgo.TenantOf(r)
			w.Header().Set("X-Last", "ACME-1")
			io.WriteString(w, rows[of.ID])
		}, 2},
		"401 to everybody": {func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }, 4},
		"500 to everybody": {func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }, 4},
		"a 400 with both": {func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(400)
			fmt.Fprint(w, rows)
		}, 8},
		"nothing at all": {func(w http.ResponseWriter, r *http.Request) {}, 4},
	} {
		got := &said{TB: t}
		Tenants(got, c.h, ask, marks)
		if len(got.errors) != c.wrong {
			t.Errorf("%s: %d failures, want %d: %q", name, len(got.errors), c.wrong, got.errors)
		}
	}
}

func TestAHandlerUnderTestSignsASessionOfItsTenant(t *testing.T) {
	tenant.Set(true)
	defer tenant.Set(false)
	t.Setenv("SESSION_SECRET", "0123456789012345678901234567890123456789")
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := borgo.SetSession(w, 1, time.Hour); err != nil {
			t.Error(err)
		}
	})
	a := Do(t, h, InTenant(t, Request(t, "POST /api/login", nil), "acme"))
	r := Request(t, "GET /api/me", nil).WithContext(context.Background())
	r.AddCookie(a.Cookie("borgo_session"))
	if _, ok := borgo.GetSession[int](InTenant(t, r, "acme")); !ok {
		t.Error("no session at its own tenant")
	}
	if _, ok := borgo.GetSession[int](InTenant(t, r, "globex")); ok {
		t.Error("a session at another's")
	}
}
